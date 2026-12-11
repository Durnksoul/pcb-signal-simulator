import { estimateImpedance, layerName, loadImpedanceBoard, readImpedanceGeometry, readSection } from './impedance.mjs'
import { currentBoard } from './pcb.mjs'

const get = id => document.getElementById(id)
const status = get('status')
const mode = get('mode')
const positive = get('positive')
const negative = get('negative')
const layer = get('layer')
const reference = get('reference')
const fields = ['height', 'thickness', 'er']
const profiles = {
  sd: { target: 50 },
  hdmi: { pair: true, target: 100 },
  usb: { pair: true, target: 90 },
  ethernet: { pair: true, target: 100 },
  single: {},
  pair: { pair: true },
}
let snapshot
let geometry
let suggested

function message(content, error = false) {
  status.textContent = content
  status.dataset.error = String(error)
}

function clearGeometry() {
  geometry = undefined
  for (const id of ['geometry', 'section-form', 'report']) get(id).hidden = true
}

function clearForNetworkChange() {
  clearGeometry()
  message('读取所选网络以更新走线和端点。')
}

function configureMode() {
  const pair = Boolean(profiles[mode.value].pair)
  get('positive-label').textContent = pair ? 'P 网络' : '网络'
  get('negative-field').hidden = !pair
  negative.disabled = !pair
  negative.required = pair
  clearForNetworkChange()
}

async function loadNetworks() {
  clearGeometry()
  snapshot = undefined
  get('net-list').replaceChildren()
  get('network-fields').disabled = true
  get('reload').disabled = true
  message('正在读取 PCB 网络…')
  try {
    if (typeof eda === 'undefined') throw new Error('请在嘉立创 EDA 专业版的 PCB 编辑页打开。')
    snapshot = await loadImpedanceBoard(eda)
    for (const input of [positive, negative]) {
      if (!snapshot.names.includes(input.value)) input.value = ''
    }
    const options = document.createDocumentFragment()
    for (const net of snapshot.names) options.append(new Option(net, net))
    get('net-list').replaceChildren(options)
    get('board').textContent = `${snapshot.board.name || '当前 PCB'} · ${snapshot.names.length} 个网络`
    get('network-fields').disabled = !snapshot.names.length
    message(snapshot.names.length ? '选择 PCB 网络，再读取走线。' : '当前 PCB 上没有可选网络。')
  } catch (error) {
    get('board').textContent = '未读取 PCB'
    message(String(error?.message || error), true)
  } finally {
    get('reload').disabled = false
  }
}

function fillSection() {
  const selectedLayer = Number(layer.value)
  suggested = readSection(geometry.stackup, selectedLayer)
  reference.value = suggested.reference || ''
  reference.readOnly = Boolean(suggested.reference)
  for (const field of fields) get(field).value = suggested[field] ?? ''
  get('confirm').checked = false
  get('report').hidden = true
  get('stack-note').textContent = fields.every(field => suggested[field] > 0)
    ? '已带入 PCB 叠层数据。请按实际打样叠层复核，确认参考层为连续地。'
    : 'PCB 叠层参数不完整。请按实际打样叠层补齐空项，确认参考层为连续地。'
}

function netSummary({ net, lines, endpoints, excluded }) {
  const length = lines.reduce((sum, line) => sum + line.length, 0)
  const layerNames = [...new Set(lines.map(line => layerName(line.layer)))].join('、')
  const extra = excluded
    ? `圆弧 ${excluded.Arc}，折线 ${excluded.Polyline}，过孔 ${excluded.Via}，焊盘 ${excluded.Pad + excluded.ComponentPad}`
    : '缺少圆弧、折线、过孔或焊盘的统计'
  const pins = endpoints.length ? endpoints.join('；') : 'PCB 网表未读到端点，请核对原理图'
  return `${net} · ${lines.length} 个直线段 / ${length.toFixed(2)} mm${layerNames ? ` · ${layerNames}` : ''} · ${extra}。端点：${pins}。`
}

mode.addEventListener('change', configureMode)
positive.addEventListener('input', clearForNetworkChange)
negative.addEventListener('input', clearForNetworkChange)
layer.addEventListener('change', fillSection)
get('section-form').addEventListener('input', () => { get('report').hidden = true })
get('reload').addEventListener('click', loadNetworks)

get('network-form').addEventListener('submit', async event => {
  event.preventDefault()
  if (!snapshot || get('network-fields').disabled) return
  clearGeometry()
  get('network-fields').disabled = true
  get('reload').disabled = true
  message('正在读取走线、端点和叠层…')
  try {
    const selected = profiles[mode.value].pair ? [positive.value, negative.value] : [positive.value]
    geometry = await readImpedanceGeometry(eda, snapshot, selected)
    get('network-summary').replaceChildren(...geometry.networks.map(network => {
      const item = document.createElement('li')
      item.textContent = netSummary(network)
      return item
    }))
    get('geometry').hidden = false
    if (!geometry.layers.length) {
      message(selected.length === 1
        ? '所选网络没有可用的外层直线段。'
        : 'P/N 没有共用的外层直线走线层。', true)
      return
    }
    layer.replaceChildren(...geometry.layers.map(id => new Option(layerName(id), String(id))))
    fillSection()
    get('section-form').hidden = false
    message('请核对原理图端点和叠层，然后估算阻抗。')
  } catch (error) {
    message(String(error?.message || error), true)
  } finally {
    get('network-fields').disabled = false
    get('reload').disabled = false
  }
})

get('section-form').addEventListener('submit', async event => {
  event.preventDefault()
  if (!geometry || get('section-fields').disabled) return
  get('report').hidden = true
  get('section-fields').disabled = true
  get('network-fields').disabled = true
  get('reload').disabled = true
  try {
    await currentBoard(eda, snapshot.board)
    const selectedLayer = Number(layer.value)
    const ground = reference.value.trim()
    if (!ground || !get('confirm').checked) throw new Error('请核对并填写连续参考地所在的铜层。')
    const section = Object.fromEntries(fields.map(field => [field, get(field).valueAsNumber]))
    const { rows, covered, omitted } = estimateImpedance(geometry, selectedLayer, section)
    const profile = profiles[mode.value]
    get('gap-heading').hidden = !profile.pair
    get('report-rows').replaceChildren(...rows.map(({ width, gap, length, ohms }) => {
      const tr = document.createElement('tr')
      const values = profile.pair ? [width.toFixed(3), gap.toFixed(3)] : [width.toFixed(3)]
      for (const value of [...values, length.toFixed(2), ohms.toFixed(1)]) tr.insertCell().textContent = value
      return tr
    }))
    const sources = fields.map(field => section[field] === suggested[field] ? 'PCB' : '手填')
    const referenceSource = ground === suggested.reference ? 'PCB 相邻铜层，已人工核对' : '手填，已人工核对'
    const target = profile.target ? ` · 参考目标 ${profile.target} Ω` : ''
    const model = profile.pair ? 'Hammerstad–Jensen + TI 边耦合近似' : 'Hammerstad–Jensen'
    get('report-meta').textContent = `${snapshot.board.name || '当前 PCB'} (${snapshot.board.uuid}) · 读取于 ${geometry.capturedAt.toLocaleString('zh-CN')} · 扩展 v${__EXTENSION_VERSION__} · ${layerName(selectedLayer)} → ${ground} (${referenceSource})。介质 ${section.height.toFixed(4)} mm (${sources[0]})、铜厚 ${section.thickness.toFixed(4)} mm (${sources[1]})、Dk ${section.er} (${sources[2]})。${model}${target}。`
    const lengths = geometry.networks.map(({ net, lines }) => `${net} ${lines.reduce((sum, line) => sum + (line.layer === selectedLayer ? line.length : 0), 0).toFixed(2)} mm`)
    const omittedText = omitted > 0 ? ` · 超出计算范围 ${omitted.toFixed(2)} mm` : ''
    get('coverage').textContent = `估算覆盖 ${covered.toFixed(2)} mm · 所选层直线合计 ${lengths.join(' / ')}${omittedText}。`
    get('report').hidden = false
    get('report-title').setAttribute('tabindex', '-1')
    get('report-title').focus()
    message('已完成所列线段的阻抗估算。')
  } catch (error) {
    message(String(error?.message || error), true)
  } finally {
    get('section-fields').disabled = false
    get('network-fields').disabled = false
    get('reload').disabled = false
  }
})

void loadNetworks()
