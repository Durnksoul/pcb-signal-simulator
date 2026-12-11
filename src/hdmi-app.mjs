import { loadHdmiPairs, readHdmiLayout } from './hdmi-layout.mjs'
import { exportHdmiSpice, simulateHdmi } from './hdmi-channel.mjs'
import { layerName } from './impedance.mjs'
import { explainWithFallback, getModelConfig, usesApiKey } from './ai-models.mjs'

const get = id => document.getElementById(id)
const selector = get('pair')
const report = get('report')
const chart = get('chart')
const kind = get('chart-kind')
const reload = get('reload')
const fieldset = get('pair-fields')
let snapshot
let active
let remoteReview

function clearRemoteReview() {
  get('review-key').value = ''
  get('remote-review').hidden = true
  remoteReview = undefined
}

function message(text, error = false) {
  get('status').textContent = text
  get('status').dataset.error = String(error)
}

function busy(value) {
  reload.disabled = value
  fieldset.disabled = value || !snapshot?.pairs.length
}

async function refresh() {
  report.hidden = true
  get('port-report').hidden = true
  active = undefined
  clearRemoteReview()
  snapshot = undefined
  busy(true)
  message('正在读取 PCB 网络与选中走线…')
  try {
    if (typeof eda === 'undefined') throw new Error('请在嘉立创 EDA 专业版 PCB 编辑页中打开。')
    snapshot = await loadHdmiPairs(eda)
    get('board').textContent = snapshot.board.name || '当前 PCB'
    selector.replaceChildren(new Option('选择 HDMI 差分对', ''), ...snapshot.pairs.map((pair, index) =>
      new Option(`${pair.connector} · ${pair.lane} · ${pair.p} / ${pair.n}`, String(index))))
    if (snapshot.selected) {
      selector.value = String(snapshot.pairs.indexOf(snapshot.selected))
      await solvePair(snapshot.selected)
    } else {
      message(snapshot.pairs.length ? '选择一组差分对，或先在 PCB 画布选中同一对的走线。' :
        '没有从 PCB 网表找到可识别的 HDMI Type A 差分对。', !snapshot.pairs.length)
    }
  } catch (error) {
    message(String(error?.message || error), true)
  } finally {
    busy(false)
  }
}

async function solvePair(pair) {
  active = undefined
  clearRemoteReview()
  report.hidden = true
  get('port-report').hidden = true
  busy(true)
  message('正在读取整条通道与参考铜皮…')
  try {
    const layout = await readHdmiLayout(eda, snapshot, pair)
    message('正在计算差分通道…')
    // Let the editor paint the progress line before the local numerical work starts.
    await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)))
    const result = simulateHdmi(layout, pair.lane)
    active = { pair, layout, result }
    render()
    message('已完成板内通道估算。')
  } catch (error) {
    message(String(error?.message || error), true)
  } finally {
    busy(false)
  }
}

async function solvePort(pair) {
  clearRemoteReview()
  const candidates = snapshot.pairs.filter(item => item.connector === pair.connector)
  report.hidden = true
  get('port-report').hidden = true
  busy(true)
  try {
    const results = []
    for (const lane of ['CLK', 'D0', 'D1', 'D2']) {
      message(`正在计算 ${pair.connector} 的 ${lane} 通道…`)
      const selected = candidates.find(item => item.lane === lane)
      if (!selected) {
        results.push({ lane, decision: 'unknown', verdict: '未识别到差分对' })
        continue
      }
      try {
        const layout = await readHdmiLayout(eda, snapshot, selected)
        await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)))
        const result = simulateHdmi(layout, lane)
        results.push({ lane, decision: result.decision, verdict: result.verdict })
      } catch (error) {
        results.push({ lane, decision: 'unknown', verdict: String(error?.message || error) })
      }
    }
    const outcome = results.some(item => item.decision === 'fails') ? '预计不能用' :
      results.every(item => item.decision === 'works') ? '预计能用' : '数据不足，无法判断能否使用'
    get('port-verdict').textContent = `${pair.connector} · ${outcome}`
    get('port-results').replaceChildren(...results.map(({ lane, verdict }) => {
      const item = document.createElement('li')
      item.textContent = `${lane} · ${verdict}`
      return item
    }))
    get('port-report').hidden = false
    message('已完成整个 HDMI 口的板内初筛。')
  } finally {
    busy(false)
  }
}

function render() {
  const { layout, pair, result } = active
  const values = [result.cases.typical, result.cases.stress]
  get('verdict').textContent = `${result.verdict} · 1080p60 8-bit`
  get('action-result').textContent = ''
  get('summary').textContent = `${layout.source} → ${layout.connector} · ${pair.lane} · ${values[0].length.toFixed(2)} mm · ${layout.vias.length} 次换层/线 · 未实测`
  const rows = [
    ['742.5 MHz 插入损耗', item => `${item.loss.toFixed(2)} dB`],
    ['742.5 MHz 反射 Sdd11', item => `${item.s11.toFixed(1)} dB`],
    ['3 GHz 插入损耗', item => `${item.loss3.toFixed(2)} dB`],
  ]
  if (pair.lane !== 'CLK') rows.push(['模拟眼高', item => `${(item.eye.height * 100).toFixed(0)}%`],
    ['眼宽（半理想摆幅）', item => `${item.eye.width.toFixed(2)} UI`])
  else rows.unshift(['148.5 MHz 时钟插入损耗', item => `${item.clockLoss.toFixed(2)} dB`])
  get('metrics').replaceChildren(...rows.map(([title, read]) => {
    const tr = document.createElement('tr')
    for (const text of [title, ...values.map(read)]) tr.insertCell().textContent = text
    return tr
  }))
  const benchmark = values[0].order.some(line => line.benchmark)
  get('limitations').textContent = `分段传输线及过孔等效电路。${benchmark ? '匹配的截面使用已有二维场解校准。' : ''}` +
    '100 Ω 端口，PRBS15 及 200/300 ps 模拟边沿。数据通道初筛门限为眼高 ≥70%、眼宽 ≥0.55 UI、742.5 MHz 损耗 ≤3 dB。时钟门限为 148.5 MHz 损耗 ≤3 dB。收发器、线缆及串扰仍影响实机表现。'
  const parts = result.summary.map(span => `${layerName(span.layer)} ${span.length.toFixed(2)} mm · ${span.reference} ` +
    `· 地铜覆盖 ${span.length ? (100 * span.ground / span.length).toFixed(1) : '0'}%${span.nets.length ? ` · ${span.nets.join(' / ')}` : ''}`)
  if (layout.vias.length) parts.push('最近地过孔距离 ' + layout.vias.map(via => via.returnDistance === null ? '未读到' :
    `${via.returnDistance.toFixed(2)} mm`).join(' / '))
  if (layout.esdAt !== null) parts.push(`ESD5344D 电容模型 · 距源端 ${layout.esdAt.toFixed(2)} mm`)
  get('coverage').replaceChildren(...parts.map(text => {
    const li = document.createElement('li')
    li.textContent = text
    return li
  }))
  kind.options[0].disabled = pair.lane === 'CLK'
  kind.value = pair.lane === 'CLK' ? 'z' : 'eye'
  report.hidden = false
  renderChart()
  get('verdict').setAttribute('tabindex', '-1')
  get('verdict').focus()
}

function renderChart() {
  if (!active || report.hidden) return
  const { cases } = active.result
  const declarations = getComputedStyle(document.documentElement)
  const color = name => declarations.getPropertyValue(name).trim()
  const w = Math.round(chart.clientWidth), h = chart.clientHeight
  if (w < 150 || h < 50) return
  const dpi = window.devicePixelRatio || 1
  chart.width = w * dpi
  chart.height = h * dpi
  const ctx = chart.getContext('2d')
  ctx.scale(dpi, dpi)
  ctx.font = '12px Microsoft YaHei, Segoe UI, sans-serif'
  const left = 54, right = w - 16, top = 10, bottom = h - 32
  function axes(min, max, ticks, unit) {
    const y = v => bottom - (v - min) / (max - min) * (bottom - top)
    ctx.strokeStyle = color('--line')
    ctx.fillStyle = color('--muted')
    ctx.textBaseline = 'middle'
    for (const tick of ticks) {
      ctx.beginPath()
      ctx.moveTo(left, y(tick))
      ctx.lineTo(right, y(tick))
      ctx.stroke()
      ctx.fillText(String(tick), 4, y(tick))
    }
    ctx.fillText(unit, left, h - 9)
    return y
  }
  function line(data, y, stroke, alpha = 1) {
    ctx.strokeStyle = stroke
    ctx.globalAlpha = alpha
    ctx.beginPath()
    for (const [index, [xn, value]] of data.entries()) {
      const x = left + xn * (right - left)
      if (index === 0) ctx.moveTo(x, y(value))
      else ctx.lineTo(x, y(value))
    }
    ctx.stroke()
    ctx.globalAlpha = 1
  }
  let note
  const title = { eye: '数据眼图', z: '沿程阻抗估算', s21: '插入损耗 Sdd21', s11: '反射 Sdd11' }[kind.value]
  if (kind.value === 'eye') {
    const y = axes(-1.2, 1.2, [-1, -0.5, 0, 0.5, 1], '横轴 · 2 UI')
    for (const trace of cases.stress.eye.traces) line(trace.map((value, i) => [i / (trace.length - 1), value]), y, '#3784d9', 0.18)
    note = '较保守参数，1.485 Gb/s。纵轴为归一化差分摆幅。'
  } else if (kind.value === 'z') {
    const order = cases.typical.order.filter(item => item.ohms !== undefined)
    const max = Math.max(150, Math.ceil(Math.max(...order.map(item => item.ohms)) / 50) * 50)
    const y = axes(0, max, [0, 50, 100, max], '横轴 · 沿走线距离')
    for (const item of order) line([[item.from / cases.typical.length, item.ohms],
      [(item.from + item.length) / cases.typical.length, item.ohms]], y, '#3784d9')
    const sorted = [...order].sort((a, b) => b.length - a.length)
    note = sorted.length ? `最长均匀段约 ${sorted[0].ohms.toFixed(1)} Ω。100 Ω 为参考；断开的部分缺少连续地铜截面。` : '没有可估算的连续地铜截面。'
  } else {
    const reflection = kind.value === 's11'
    const y = reflection ? axes(-60, 0, [-60, -45, -30, -15, 0], '横轴 · 10 MHz – 6 GHz（对数）') :
      axes(-12, 0, [-12, -9, -6, -3, 0], '横轴 · 10 MHz – 6 GHz（对数）')
    for (const [result, stroke] of [[cases.typical, '#3784d9'], [cases.stress, '#bf6e31']]) {
      line(result.sweep.map((sample, i) => [i / (result.sweep.length - 1), Math.max(reflection ? -60 : -12, sample[kind.value])]), y, stroke)
    }
    note = '蓝色为典型参数，橙色为较保守参数。纵轴为 dB。'
  }
  get('chart-title').textContent = title
  chart.setAttribute('aria-label', `${title}。${note}`)
  get('chart-note').textContent = note
}

reload.addEventListener('click', refresh)
selector.addEventListener('change', () => {
  clearRemoteReview()
  report.hidden = true
  if (selector.value && !fieldset.disabled) void solvePair(snapshot.pairs[Number(selector.value)])
})
get('pair-form').addEventListener('submit', event => {
  event.preventDefault()
  if (selector.value && !fieldset.disabled) void solvePair(snapshot.pairs[Number(selector.value)])
})
get('port-analysis').addEventListener('click', () => {
  if (selector.value && !fieldset.disabled) void solvePort(snapshot.pairs[Number(selector.value)])
  else message('请先选择一个差分对，确定要判断的 HDMI 口。', true)
})

async function review(shown, config, apiKey) {
  const button = get('ai-review')
  const output = get('action-result')
  button.disabled = true
  output.textContent = '正在请求模型解读…'
  try {
    const { result, pair } = shown
    const data = Object.fromEntries(Object.entries(result.cases).map(([name, channel]) => [name, {
      lengthMm: channel.length, loss742MHzDb: channel.loss, loss3GHzDb: channel.loss3,
      eyeHeight: channel.eye?.height, eyeWidthUI: channel.eye?.width,
    }]))
    const answer = await explainWithFallback(eda, config, { decision: result.verdict, mode: '1080p60 8-bit PCB-only', lane: pair.lane, data }, apiKey)
    if (active === shown) output.textContent = `${answer.model} · ${answer.text}`
  } catch (error) {
    if (active === shown) output.textContent = String(error?.message || error)
  } finally {
    button.disabled = false
  }
}

get('ai-review').addEventListener('click', async () => {
  const button = get('ai-review')
  const shown = active
  if (!shown) return
  clearRemoteReview()
  get('action-result').textContent = ''
  button.disabled = true
  try {
    const config = await getModelConfig(eda)
    if (active !== shown) return
    if (!usesApiKey(config.provider)) {
      await review(shown, config)
      return
    }
    remoteReview = { shown, config }
    get('review-destination').textContent = `填写密钥后，摘要将发送到 ${new URL(config.base).host} 的 ${config.model}。留空使用本机模型。`
    get('remote-review').hidden = false
    get('review-key').focus()
  } catch (error) {
    if (active === shown) get('action-result').textContent = String(error?.message || error)
  } finally {
    button.disabled = false
  }
})

get('remote-review').addEventListener('submit', event => {
  event.preventDefault()
  if (!remoteReview || remoteReview.shown !== active) return
  const { shown, config } = remoteReview
  const credential = get('review-key').value
  clearRemoteReview()
  void review(shown, config, credential)
})

get('spice-export').addEventListener('click', async () => {
  if (!active) return
  try {
    const netlist = exportHdmiSpice(active.layout)
    const saved = await eda.sys_FileSystem.saveFile(new Blob([netlist], { type: 'text/plain' }), `hdmi-${active.pair.lane}.cir`)
    get('action-result').textContent = saved === false ? '未保存网表。' : '已提交 SPICE 网表。用于无损扫频复核。'
  } catch (error) {
    get('action-result').textContent = String(error?.message || error)
  }
})
kind.addEventListener('change', renderChart)
window.addEventListener('resize', renderChart)
void refresh()
