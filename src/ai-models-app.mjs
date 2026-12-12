import { codexBridge, connectCodex, defaultBase, getModelProfiles, listModels, saveModelConfig, usesApiKey } from './ai-models.mjs'

const get = id => document.getElementById(id)
const provider = get('provider')
const model = get('model')
const base = get('base')
const apiKey = get('api-key')
const load = get('list')
const fields = get('model-fields')
const current = () => ({ provider: provider.value, base: base.value, model: model.value })
let profiles = {}

function message(text, error = false) {
  get('status').textContent = text
  get('status').dataset.error = String(error)
}

function updateControls() {
  const remote = usesApiKey(provider.value)
  const codex = provider.value === 'codex'
  model.disabled = load.disabled = ['off', 'auto'].includes(provider.value)
  base.disabled = codex || model.disabled
  get('codex-connect').hidden = !codex
  get('api-key-field').hidden = !remote
  apiKey.disabled = !remote
  base.placeholder = defaultBase(provider.value)
  get('api-note').textContent = codex ?
    '先启动本机 Codex 桥接，再连接 ChatGPT 账号。保存后，扩展会自动把本地规则无法确认的候选网名和引脚关系发送给 Codex。模型留空使用默认模型。' : remote ?
    '可用服务商的 HTTPS 地址或兼容网关。密钥只用于当次识别或解读，留空使用本机 AI。' :
    '自动模式优先使用此前保存的本机模型，也会查找本机运行的 LM Studio 和 Ollama。';
}

provider.addEventListener('change', () => {
  get('models').replaceChildren()
  const previous = profiles[provider.value]
  base.value = previous?.base || defaultBase(provider.value)
  model.value = previous?.model || ''
  apiKey.value = ''
  updateControls()
})

get('codex-connect').addEventListener('click', async () => {
  fields.disabled = true
  try {
    const state = await connectCodex(eda)
    if (state.connected) message('Codex 已登录 ChatGPT 账号。可以保存选择并开始识别。')
    else if (state.pending) message('Codex 正在等待浏览器登录。完成后可点击「读取模型列表」检查连接。')
    else message('已发起 Codex 官方浏览器登录。完成后可点击「读取模型列表」检查连接。')
  } catch (error) {
    message(String(error?.message || error), true)
  } finally { fields.disabled = false }
})

load.addEventListener('click', async () => {
  fields.disabled = true
  get('models').replaceChildren()
  const credential = apiKey.value
  apiKey.value = ''
  message('正在读取 API 模型列表…')
  try {
    const models = await listModels(eda, current(), credential)
    get('models').replaceChildren(...models.map(name =>
      new Option(provider.value === 'codex' && name === codexBridge.autoModel ? 'Codex 默认模型' : name, name)))
    if (!model.value && models.length === 1) model.value = models[0]
    message(provider.value === 'codex' ? 'Codex 已连接。可使用默认模型或手填账号支持的模型 ID。' :
      models.length ? `已读到 ${models.length} 个模型。可在模型 ID 输入框中选择。` : '服务未返回模型。可以手填模型 ID。')
  } catch (error) {
    message(String(error?.message || error), true)
  } finally {
    fields.disabled = false
  }
})

get('model-form').addEventListener('submit', async event => {
  event.preventDefault()
  fields.disabled = true
  try {
    const config = await saveModelConfig(eda, current())
    if (config.model) profiles[config.provider] = config
    apiKey.value = ''
    message(config.provider === 'off' ? '已关闭 AI 识别和解读。' : config.provider === 'auto' ? '已启用本机 AI 自动选择。' :
      config.provider === 'codex' ? '已选择 Codex。打开「高速信号初筛」后可发起识别。' : `已选择 ${config.model}。`)
  } catch (error) {
    message(String(error?.message || error), true)
  } finally {
    fields.disabled = false
  }
})

updateControls()
fields.disabled = true
void (async () => {
  try {
    const { selected: saved, profiles: known } = await getModelProfiles(eda)
    profiles = known
    provider.value = saved.provider
    base.value = saved.base
    model.value = saved.model
    updateControls()
  } catch (error) {
    message(String(error?.message || error), true)
  } finally {
    fields.disabled = false
  }
})()
