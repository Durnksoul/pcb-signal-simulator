import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtemp, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { codexBridge, explanationInstructions } from '../src/ai-models.mjs'
import { decodeSignalRows } from '../src/signal-identification.mjs'
import { codexRecognitionInstructions, expandCodexRecognition, prepareCodexRecognition } from './codex-recognition.mjs'

const host = '127.0.0.1'
const port = 33784
const maxBody = 140000
const modelPattern = /^[a-z\d][a-z\d._-]{0,80}$/i
const editorOrigins = new Set(['https://pro.lceda.cn', 'https://pro.easyeda.com'])
const fail = (status, message) => Object.assign(new Error(message), { status })

function command(binary, args, { cwd, input = '', timeoutMs = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = '', stderr = '', bytes = 0
    const timer = setTimeout(() => {
      child.kill()
      reject(fail(504, 'Codex 请求超时。请检查网络或稍后重试。'))
    }, timeoutMs)
    function collect(chunk, assign) {
      bytes += Buffer.byteLength(chunk)
      if (bytes > 2_000_000) {
        child.kill()
        reject(fail(502, 'Codex 返回的数据过大。'))
      } else assign(chunk)
    }
    child.stdout.setEncoding('utf8').on('data', chunk => collect(chunk, value => { stdout += value }))
    child.stderr.setEncoding('utf8').on('data', chunk => collect(chunk, value => { stderr += value }))
    child.on('error', () => {
      clearTimeout(timer)
      reject(fail(503, '未找到或无法启动官方 Codex 程序。请把 Codex 加入 PATH，或设置 PCB_CODEX_BIN 后重启桥接。'))
    })
    child.on('close', code => {
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    })
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
}

export function readCodexAnswer({ code, stdout, stderr }) {
  let answer = '', reason = stderr
  for (const line of stdout.split(/\r?\n/)) {
    let event
    try { event = JSON.parse(line) } catch { continue }
    if (event.type === 'item.completed' && event.item?.type === 'agent_message' && typeof event.item.text === 'string') {
      answer = event.item.text.trim()
    }
    if (event.type === 'error' || event.type === 'turn.failed') reason += event.message ?? event.error?.message ?? ''
  }
  if (code !== 0 || !answer) {
    if (/usage.?limit|rate.?limit|too many requests|\b429\b/i.test(reason)) {
      throw fail(429, 'Codex 用量暂时受限，请在 ChatGPT 查看可用额度。')
    }
    if (/unauthenticated|unauthorized|not logged in|\b401\b/i.test(reason)) {
      throw fail(401, '请重新连接 Codex 的 ChatGPT 账号。')
    }
    throw fail(502, 'Codex 未返回有效结果。请检查模型是否可用，或选择 Codex 默认模型后重试。')
  }
  return answer
}

function codexRuntime(binary) {
  let login
  return {
    async status() {
      const { code, stdout, stderr } = await command(binary, ['login', 'status'])
      return { connected: code === 0 && /logged in using chatgpt/i.test(stdout + stderr),
        pending: Boolean(login) }
    },
    async login() {
      if (login) return
      const child = spawn(binary, ['login'], { windowsHide: true, stdio: 'ignore' })
      login = child
      child.once('close', () => { if (login === child) login = undefined })
      child.once('error', () => { if (login === child) login = undefined })
      await new Promise((resolve, reject) => {
        child.once('spawn', resolve)
        child.once('error', () => reject(fail(503, '无法启动 Codex 的官方浏览器登录。')))
      })
    },
    async infer({ model, input, task }) {
      const cwd = await mkdtemp(join(tmpdir(), 'pcb-codex-'))
      const args = ['exec', '--ephemeral', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check',
        '--sandbox', 'read-only', '--color', 'never', '--json', '--disable', 'shell_tool',
        '--disable', 'multi_agent_v2', '-c', 'mcp_servers={}', '-c', 'web_search="disabled"',
        '-c', 'approval_policy="never"', '-c', 'project_doc_max_bytes=0', '-c', 'model_reasoning_effort="low"']
      if (model !== codexBridge.autoModel) args.push('--model', model)
      args.push('-')
      try {
        const recognition = task === 'identify' ? prepareCodexRecognition(JSON.parse(input)) : null
        const instructions = recognition ? codexRecognitionInstructions : explanationInstructions
        const prompt = instructions + '\n仅根据下文提供的数据作答。不要调用工具。\n数据 JSON\n' + (recognition?.input ?? input)
        const answer = readCodexAnswer(await command(binary, args, { cwd, input: prompt, timeoutMs: codexBridge.timeoutMs }))
        if (!recognition) return answer
        try { return expandCodexRecognition(answer, recognition.review) }
        catch (error) { throw fail(502, error.message) }
      } finally {
        await rmdir(cwd).catch(() => {})
      }
    },
  }
}

async function requestJson(request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] ?? '')) {
    throw fail(415, '请输入 JSON 请求。')
  }
  if (Number(request.headers['content-length']) > maxBody) throw fail(413, '待识别的 PCB 数据超出本次请求范围。')
  let size = 0
  const chunks = []
  for await (const chunk of request) {
    size += chunk.length
    if (size > maxBody) throw fail(413, '待识别的 PCB 数据超出本次请求范围。')
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  catch { throw fail(400, '请求的 JSON 格式无效。') }
}

function verifyInput(value) {
  const { task, input, model } = value ?? {}
  if (!['identify', 'explain'].includes(task) || typeof model !== 'string' || !modelPattern.test(model) ||
      typeof input !== 'string' || !input || input.length > 96000) {
    throw fail(400, '请提供有效的识别任务、模型名称和 PCB 数据。')
  }
  let data
  try { data = JSON.parse(input) } catch { throw fail(400, 'PCB 数据的 JSON 格式无效。') }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw fail(400, 'PCB 数据须为 JSON 对象。')
  if (task === 'identify' && !['nets', 'components', 'namingHints'].every(key => Array.isArray(data[key]))) {
    throw fail(400, '缺少 PCB 已布线网名或网表数据。')
  }
  return { task, input, model }
}

export function createCodexBridge(runtime) {
  let busy = false
  const resolvedSignals = new Map()
  const server = createServer(async (request, response) => {
    function send(status, value) {
      response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      response.end(JSON.stringify(value))
    }
    try {
      const address = server.address()
      const { origin } = request.headers
      const authority = `${host}:${address.port}`
      const allowedOrigin = origin === `http://${authority}` || editorOrigins.has(origin)
      if (request.headers.host !== authority || (origin && !allowedOrigin)) {
        throw fail(403, '此端口仅接受本机 PCB 信号仿真扩展的请求。')
      }
      if (origin) {
        response.setHeader('Access-Control-Allow-Origin', origin)
        response.setHeader('Vary', 'Origin')
      }
      if (origin && request.method === 'OPTIONS') {
        response.writeHead(204, {
          'Access-Control-Allow-Methods': 'GET, POST',
          'Access-Control-Allow-Headers': `Content-Type, ${codexBridge.header}`,
          'Access-Control-Allow-Private-Network': 'true',
        })
        return response.end()
      }
      if (request.headers[codexBridge.header.toLowerCase()] !== '1') {
        throw fail(403, '此端口仅接受本机 PCB 信号仿真扩展的请求。')
      }
      const endpoint = request.method + ' ' + request.url
      if (endpoint === 'GET /v1/status') return send(200, await runtime.status())
      if (endpoint === 'POST /v1/login') {
        await requestJson(request)
        const state = await runtime.status()
        if (!state.connected && !state.pending) {
          resolvedSignals.clear()
          await runtime.login()
        }
        return send(200, state)
      }
      if (endpoint === 'GET /v1/models') {
        if (!(await runtime.status()).connected) throw fail(401, '请在 AI 模型设置中连接 Codex 的 ChatGPT 账号。')
        return send(200, { data: [{ id: codexBridge.autoModel }] })
      }
      if (endpoint !== 'POST /v1/pcb') throw fail(404, '未知的 PCB Codex 接口。')
      if (busy) throw fail(409, '本机 Codex 正在处理另一条 PCB 请求。')
      busy = true
      try {
        const job = verifyInput(await requestJson(request))
        if (!(await runtime.status()).connected) throw fail(401, '请在 AI 模型设置中连接 Codex 的 ChatGPT 账号。')
        const key = job.task === 'identify' ? createHash('sha256').update(JSON.stringify([job.model, job.input])).digest('hex') : null
        if (key && resolvedSignals.has(key)) return send(200, { text: resolvedSignals.get(key), model: job.model, cached: true })
        const answer = await runtime.infer(job)
        if (key) {
          try {
            const rows = decodeSignalRows(answer)
            if (rows.length && rows.every(row => Array.isArray(row) && row.length === 4)) {
              if (resolvedSignals.size >= 8) resolvedSignals.delete(resolvedSignals.keys().next().value)
              resolvedSignals.set(key, answer)
            }
          } catch {
            // Return the original response so the extension can display its parsing error.
          }
        }
        send(200, { text: answer, model: job.model })
      } finally {
        busy = false
      }
    } catch (error) {
      send(error.status || 500, { error: error.status ? error.message : '本机 Codex 桥接请求失败。' })
    }
  })
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const binary = process.env.PCB_CODEX_BIN || (process.platform === 'win32' ? 'codex.exe' : 'codex')
  const server = createCodexBridge(codexRuntime(binary))
  server.on('error', error => {
    console.error(`Codex 本机桥接启动失败（${error.code}）。请检查 ${host}:${port} 是否已被占用。`)
    process.exitCode = 1
  })
  server.listen(port, host, () => console.log(`Codex 本机桥接已启动。${host}:${port}`))
}
