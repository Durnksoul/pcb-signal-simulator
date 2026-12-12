const key = 'signal-simulation.local-ai'
export const codexBridge = { base: 'http://127.0.0.1:33784/v1', header: 'X-PCB-Codex', autoModel: 'auto', timeoutMs: 180000 }
export const explanationInstructions = '你是 PCB 信号完整性结果解读助手。解释给定的板内仿真数值，保持工程筛查结论并明确适用范围。用简短中文回答，避免推测未提供的数据。'
const providers = {
  lmstudio: { base: 'http://127.0.0.1:1234/v1', models: '/models', chat: '/chat/completions' },
  ollama: { base: 'http://127.0.0.1:11434', models: '/api/tags', chat: '/api/chat' },
  openai: { base: 'https://api.openai.com/v1', models: '/models', chat: '/chat/completions', remote: true },
  responses: { base: 'https://api.openai.com/v1', models: '/models', chat: '/responses', remote: true },
  claude: { base: 'https://api.anthropic.com/v1', models: '/models', chat: '/messages', remote: true },
  codex: { base: codexBridge.base, models: '/models', chat: '/pcb' },
}

export const defaultBase = provider => providers[provider]?.base || ''
export const usesApiKey = provider => providers[provider]?.remote === true
export const needsModelConsent = provider => usesApiKey(provider) || provider === 'codex'
const localProviders = ['lmstudio', 'ollama']
const isLocal = provider => localProviders.includes(provider)
const localOllamaTag = name => typeof name === 'string' && !/(?:^|[/:._-])cloud(?:$|[/:._-])/i.test(name)
const isTextModel = (name, type) => typeof name === 'string' && name.trim() &&
  !/^(?:embed|embedding|rerank|reranker)$/i.test(type ?? '') &&
  !/(?:^|[/:._-])(?:embed|embedding|rerank|reranker)(?:$|[/:._-])/i.test(name)

function normalize(config) {
  if (config?.provider === 'off') return { provider: 'off', base: '', model: '' }
  if (!config || !Object.hasOwn(providers, config.provider)) return { provider: 'auto', base: '', model: '' }
  const { provider } = config
  if (provider === 'codex') return { provider, base: codexBridge.base,
    model: String(config.model || codexBridge.autoModel).trim() || codexBridge.autoModel }
  const preset = providers[provider]
  const legacyBase = preset.remote || !config.port ? preset.base : preset.base.replace(/:\d+/, `:${Number(config.port)}`)
  let url
  try {
    url = new URL(String(config.base || legacyBase).trim())
  } catch {
    throw new Error('请填写有效的 API 地址。')
  }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  const http = url.protocol === 'http:' || url.protocol === 'https:'
  if (!http || url.username || url.password || url.search || url.hash) {
    throw new Error('API 地址须为 HTTP(S) 基础地址，请把密钥填在专用输入框。')
  }
  if (preset.remote ? url.protocol !== 'https:' : !loopback) {
    throw new Error(preset.remote ? '联网 API 地址须使用 HTTPS。' : '本机模型地址须指向回环地址。')
  }
  let path = url.pathname.replace(/\/+$/, '')
  path = provider === 'ollama' ? path.replace(/\/api(?:\/(?:chat|tags))?$/i, '') :
    path.replace(/\/(?:chat\/completions|responses|messages|models)$/i, '') || '/v1'
  if (provider === 'claude' && !/\/v\d+$/i.test(path)) path += '/v1'
  return { provider, base: url.origin + path, model: String(config.model || '').trim() }
}

export async function getModelProfiles(api) {
  const stored = await api.sys_Storage.getExtensionUserConfig(key)
  const selected = normalize(stored?.selected ?? stored)
  const profiles = {}
  for (const provider of Object.keys(providers)) {
    const saved = stored?.profiles?.[provider]
    if (saved?.provider === provider) profiles[provider] = normalize(saved)
  }
  if (Object.hasOwn(providers, selected.provider)) profiles[selected.provider] = selected
  const lastLocal = isLocal(selected.provider) ? selected.provider : stored?.lastLocal
  return { selected, profiles, lastLocal }
}

export async function getModelConfig(api) {
  return (await getModelProfiles(api)).selected
}

export async function saveModelConfig(api, config) {
  const selected = normalize(config)
  const explicit = Object.hasOwn(providers, selected.provider)
  if (explicit && !selected.model) throw new Error('请选择或填写模型 ID。')
  if (explicit && !isTextModel(selected.model)) throw new Error('请选择能生成文本的对话模型。')
  if (selected.provider === 'ollama' && !localOllamaTag(selected.model)) {
    throw new Error('请选择已下载到本机的 Ollama 模型。')
  }
  const { profiles, lastLocal } = await getModelProfiles(api)
  if (explicit) profiles[selected.provider] = selected
  const saved = await api.sys_Storage.setExtensionUserConfig(key, {
    selected, profiles, lastLocal: isLocal(selected.provider) ? selected.provider : lastLocal ?? '',
  })
  if (saved === false) throw new Error('嘉立创 EDA 未保存模型配置。')
  return selected
}

async function request(api, config, path, apiKey, payload) {
  const data = payload === undefined ? undefined : JSON.stringify(payload)
  const headers = data === undefined ? {} : { 'Content-Type': 'application/json' }
  if (config.provider === 'codex') headers[codexBridge.header] = '1'
  if (usesApiKey(config.provider)) {
    const credential = String(apiKey || '').trim()
    if (!credential || /[\r\n]/.test(credential)) throw new Error('请填写有效的 API Key。')
    if (config.provider === 'claude') {
      headers['x-api-key'] = credential
      headers['anthropic-version'] = '2023-06-01'
      if (new URL(config.base).hostname === 'api.anthropic.com') headers['anthropic-dangerous-direct-browser-access'] = 'true'
    } else {
      headers.Authorization = `Bearer ${credential}`
    }
  }
  let response
  try {
    response = await api.sys_ClientUrl.request(config.base + path,
      data === undefined ? 'GET' : 'POST', data, { headers })
  } catch {
    throw new Error(config.provider === 'codex' ?
      '连接本机 Codex 桥接失败。请先运行 npm run codex:bridge，并允许扩展外部交互。' :
      '连接 API 失败。请检查地址、扩展的外部交互权限及 API 的跨域设置。')
  }
  if (!response?.ok) {
    if (config.provider === 'codex') {
      const body = await response?.json().catch(() => undefined)
      throw new Error(body?.error || '本机 Codex 桥接请求失败。请在 AI 模型设置中检查连接。')
    }
    const notes = { 401: '请检查 API Key', 403: '请检查密钥或模型权限', 404: '请检查 API 基础地址或模型 ID', 429: '已达到限流或额度上限' }
    const hint = notes[response?.status]
    throw new Error(`API 请求失败${response?.status ? `（HTTP ${response.status}）` : ''}${hint ? `，${hint}` : ''}。`)
  }
  try {
    return await response.json()
  } catch {
    throw new Error('API 返回了无法读取的 JSON。')
  }
}

export function connectCodex(api) {
  return request(api, normalize({ provider: 'codex' }), '/login', undefined, {})
}

export async function listModels(api, config, apiKey) {
  const selected = normalize(config)
  if (!Object.hasOwn(providers, selected.provider)) return []
  const url = providers[selected.provider].models
  const models = []
  const cursors = new Set()
  let query = ''
  for (let i = 0; i < 10; i++) {
    const result = await request(api, selected, url + query, apiKey)
    const names = selected.provider === 'ollama' ? result.models?.filter(row =>
      !row.remote_host && !row.remote_model && localOllamaTag(row.name || row.model) &&
      isTextModel(row.name || row.model, row.type)).map(row => row.name || row.model) :
      result.data?.filter(row => isTextModel(row.id, row.type)).map(row => row.id)
    if (!Array.isArray(names)) throw new Error('模型服务返回了未知的模型列表格式，可以手填模型 ID。')
    models.push(...names.filter(name => typeof name === 'string' && name.trim()))
    if (selected.provider !== 'claude' || !result.has_more || typeof result.last_id !== 'string' || cursors.has(result.last_id)) break
    cursors.add(result.last_id)
    query = '?after_id=' + encodeURIComponent(result.last_id)
  }
  return [...new Set(models)].sort()
}

async function askModel(api, config, system, input, apiKey, maxTokens, task) {
  const selected = normalize(config)
  if (!Object.hasOwn(providers, selected.provider) || !selected.model) throw new Error('请先在「AI 模型」菜单选择并保存模型。')
  if (!isTextModel(selected.model)) throw new Error('请选择能生成文本的对话模型。')
  if (selected.provider === 'ollama' && !localOllamaTag(selected.model)) throw new Error('请选择已下载到本机的 Ollama 模型。')
  const messages = [{ role: 'system', content: system }, { role: 'user', content: input }]
  const common = { model: selected.model, stream: false }
  const path = providers[selected.provider].chat
  let content, cached
  if (selected.provider === 'codex') {
    const data = await request(api, selected, path, undefined, { model: selected.model, task, input })
    content = data.text
    cached = data.cached === true
  } else if (selected.provider === 'claude') {
    const data = await request(api, selected, path, apiKey, { ...common, system, messages: messages.slice(1), max_tokens: maxTokens })
    content = data.content?.filter(block => block.type === 'text').map(block => block.text).join('\n')
  } else if (selected.provider === 'responses') {
    const data = await request(api, selected, path, apiKey, { ...common, instructions: system, input, store: false, max_output_tokens: maxTokens })
    content = data.output_text || data.output?.flatMap(item => item.content || [])
      .filter(block => block.type === 'output_text').map(block => block.text).join('\n')
  } else if (selected.provider === 'ollama') {
    const data = await request(api, selected, path, apiKey, { ...common, messages, options: { temperature: 0.2, num_predict: maxTokens } })
    content = data.message?.content
  } else {
    const limit = new URL(selected.base).hostname === 'api.openai.com' ?
      { max_completion_tokens: maxTokens, store: false } : { max_tokens: maxTokens }
    const data = await request(api, selected, path, apiKey, { ...common, messages, ...limit })
    content = data.choices?.[0]?.message?.content
  }
  if (typeof content !== 'string' || !content.trim()) throw new Error('所选模型没有返回有效文本。')
  return { text: content.trim(), ...(cached ? { cached: true } : {}) }
}

async function useSelectedModel(api, config, apiKey, perform) {
  const choice = normalize(config)
  if (choice.provider === 'off') throw new Error('AI 已关闭。请在「AI 模型」菜单启用。')
  const run = async selected => ({ model: selected.provider === 'codex' ?
    selected.model === codexBridge.autoModel ? 'Codex 默认模型' : `Codex · ${selected.model}` : selected.model,
    provider: selected.provider, ...await perform(selected) })
  if (isLocal(choice.provider) || choice.provider === 'codex' || (usesApiKey(choice.provider) && String(apiKey || '').trim())) {
    return run(choice)
  }
  const { profiles, lastLocal } = await getModelProfiles(api)
  const order = [...new Set([lastLocal, ...localProviders])].filter(isLocal)
  for (const provider of order) {
    const saved = profiles[provider]
    const local = saved ?? { provider, base: defaultBase(provider), model: '' }
    let model
    try {
      const available = await listModels(api, local)
      model = available.includes(local.model) ? local.model : available[0]
    } catch {
      // One unavailable loopback service does not prevent using the other one.
      continue
    }
    if (model) return run({ ...local, model })
  }
  throw new Error('未找到可用的本机对话模型。请在 LM Studio 或 Ollama 准备可生成文本的模型并启动本机服务。也可手动添加信号。')
}

export async function explainResult(api, config, report, apiKey) {
  const { text } = await askModel(api, config, explanationInstructions, JSON.stringify(report), apiKey, 1500, 'explain')
  return text.slice(0, 3000)
}

export function explainWithFallback(api, config, report, apiKey) {
  return useSelectedModel(api, config, apiKey, async selected => ({ text: await explainResult(api, selected, report, apiKey) }))
}

export function identifyWithFallback(api, config, system, input, apiKey) {
  return useSelectedModel(api, config, apiKey, selected => askModel(api, selected, system, input, apiKey, 6000, 'identify'))
}
