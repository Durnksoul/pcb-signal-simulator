import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { createCodexBridge, readCodexAnswer } from '../cli/codex-bridge.mjs'
import { expandCodexRecognition, prepareCodexRecognition } from '../cli/codex-recognition.mjs'

test('Codex bridge checks login before routing PCB jobs and accepts its completed answer', async t => {
  let connected = false, logins = 0, calls = 0
  const reply = '{"signals":[["usb2",1,2,"data"]]}'
  const runtime = {
    status: async () => ({ connected, pending: false }),
    login: async () => { logins++ },
    infer: async job => {
      calls++
      assert.equal(job.task, 'identify')
      return reply
    },
  }
  const server = createCodexBridge(runtime)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const base = `http://127.0.0.1:${server.address().port}`
  const headers = { 'X-PCB-Codex': '1', 'Content-Type': 'application/json' }
  const job = { task: 'identify', model: 'auto', input: JSON.stringify({ nets: [], components: [], namingHints: [] }) }
  const post = (path, body = {}) => fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) })
  assert.equal((await fetch(base + '/v1/status')).status, 403)
  assert.equal((await fetch(base + '/v1/status', { headers: { ...headers, Origin: 'https://unrelated.example' } })).status, 403)
  assert.equal((await fetch(base + '/v1/status', { headers: { ...headers, Origin: base } })).status, 200)
  const preflight = await fetch(base + '/v1/pcb', { method: 'OPTIONS', headers: { Origin: 'https://pro.lceda.cn' } })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://pro.lceda.cn')
  assert.equal((await post('/v1/pcb', job)).status, 401)
  assert.equal(calls, 0)
  assert.equal((await post('/v1/login')).status, 200)
  assert.equal(logins, 1)
  connected = true
  assert.equal((await post('/v1/pcb', null)).status, 400)
  assert.deepEqual(await (await fetch(base + '/v1/models', { headers })).json(), { data: [{ id: 'auto' }] })
  assert.deepEqual(await (await post('/v1/pcb', job)).json(), { text: reply, model: 'auto' })
  assert.equal(calls, 1)
  assert.deepEqual(await (await post('/v1/pcb', job)).json(), { text: reply, model: 'auto', cached: true })
  assert.equal(calls, 1)
  const changed = { ...job, input: JSON.stringify({ nets: [[1, 'USB_P', []]], components: [], namingHints: [] }) }
  assert.deepEqual(await (await post('/v1/pcb', changed)).json(), { text: reply, model: 'auto' })
  assert.equal(calls, 2)
})

test('Codex event parsing accepts agent messages and maps failures without exposing raw output', () => {
  const delta = JSON.stringify({ type: 'item.completed', item: { type: 'reasoning', text: 'not an answer' } })
  const final = JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '{"signals":[]}' } })
  assert.equal(readCodexAnswer({ code: 0, stdout: delta + '\n' + final, stderr: '' }), '{"signals":[]}')
  assert.throws(() => readCodexAnswer({ code: 2, stdout: '', stderr: 'raw error 401 sensitive detail' }), {
    status: 401, message: '请重新连接 Codex 的 ChatGPT 账号。',
  })
})

test('compact Codex replies expand approved hints and preserve newly found pairs', () => {
  const raw = { nets: [[1, 'USB2_HOST1_DP', []], [2, 'USB2_HOST1_DM', []], [3, 'PHY_MCLK', []],
    [4, 'BOARD_P', []], [5, 'BOARD_N', []]], components: [['J1', 'USB-A USB-A']], namingHints: [['usb2', 1, 2], ['rgmii', 3]] }
  const { review, input } = prepareCodexRecognition(raw)
  assert.deepEqual(review[1], [2, 'rgmii', 3, null, 'reference'])
  assert.deepEqual(JSON.parse(input).components, [['J1', 'USB-A']])
  assert.deepEqual(JSON.parse(input).nets, raw.nets)
  const oldRows = [['usb2', 1, 2, 'data'], ['dphy', 4, 5, 'data']]
  const compact = '{"accept":[1,1],"extra":[["dphy",4,5,"data"]]}'
  assert.deepEqual(JSON.parse(expandCodexRecognition(compact, review)).signals, oldRows)
  assert.deepEqual(JSON.parse(expandCodexRecognition(JSON.stringify({ signals: oldRows }), review)).signals, oldRows)
  assert.throws(() => expandCodexRecognition('{"accept":[3],"extra":[]}', review), /无效的候选号/)
})
