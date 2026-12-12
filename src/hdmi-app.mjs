import { readBoardGeometry, readHdmiLayout } from './hdmi-layout.mjs'
import { exportHdmiSpice, simulateHdmi } from './hdmi-channel.mjs'
import { layerName } from './microstrip.mjs'
import { commonRefreshRates, hdmiComparisonModes, hdmiPortDecision, resolutions, resolveHdmiMode, tmdsUnavailable } from './hdmi-mode.mjs'
import { signalVerdicts } from './signal-channel.mjs'
import { explainWithFallback, getModelConfig, needsModelConsent, usesApiKey } from './ai-models.mjs'

const get = id => document.getElementById('hdmi-' + id)
const report = get('report')
const chart = get('chart')
const kind = get('chart-kind')
const fieldset = get('pair-fields')
const resolution = get('resolution')
const refreshRate = get('refresh-rate')
const customRefresh = get('custom-refresh')
const pixelClock = get('pixel-clock')
const colorFormat = get('color-format')
const colorDepth = get('color-depth')
const modeInfo = get('mode-info')
let mode
let snapshot
let chosenPair
let onBusyChange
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

function setBusy(value) {
  fieldset.disabled = value || !chosenPair
  onBusyChange?.(value)
}

const frequencyText = mhz => mhz >= 1000 ? `${Number((mhz / 1000).toFixed(3))} GHz` : `${Number(mhz.toFixed(3))} MHz`

function updateMode() {
  const custom = refreshRate.value === 'custom'
  get('custom-refresh-field').hidden = !custom
  customRefresh.disabled = !custom
  try {
    mode = resolveHdmiMode({ resolution: resolution.value, color: colorFormat.value, depth: Number(colorDepth.value),
      refreshHz: custom ? customRefresh.valueAsNumber : Number(refreshRate.value),
      pixelClockMHz: pixelClock.value === '' && !pixelClock.validity.badInput ? undefined : pixelClock.valueAsNumber })
    const source = { cta: 'CTA 标称时序', rb2: 'CVT-RBv2 估算', edid: '手填像素时钟' }[mode.timingSource]
    const link = mode.link === 'tmds-scdc' ? 'TMDS 高速模式 · 两端需支持 SCDC 和扰码' :
      mode.supported ? 'TMDS' : '数据不足，无法判断能否使用。' + tmdsUnavailable
    const caveat = mode.color === 'y420' ? ' · 两端及 EDID 需支持 4:2:0' : ''
    modeInfo.textContent = `${source} · 像素时钟 ${frequencyText(mode.pixelClockMHz)} · ` +
      `TMDS 所需速率 ${Number(mode.requiredTmdsLaneGbps.toFixed(4))} Gb/s/通道 · ${link}${caveat}`
    modeInfo.dataset.error = String(!mode.supported)
  } catch (error) {
    mode = undefined
    modeInfo.textContent = String(error?.message || error)
    modeInfo.dataset.error = 'true'
  }
  get('pair-analysis').disabled = get('port-analysis').disabled = !mode?.supported
}

function invalidateReport() {
  active = undefined
  clearRemoteReview()
  report.hidden = true
  get('port-report').hidden = true
  get('comparison').hidden = true
}

export function setHdmiSelection(boardSnapshot, pair, onBusy) {
  invalidateReport()
  snapshot = boardSnapshot
  chosenPair = pair
  onBusyChange = onBusy
  fieldset.disabled = !pair
  message('')
}

async function solvePair(pair) {
  const selectedMode = mode
  if (!selectedMode?.supported) return
  invalidateReport()
  setBusy(true)
  message('正在读取整条通道与参考铜皮…')
  try {
    const layout = await readHdmiLayout(eda, snapshot, pair)
    message('正在计算差分通道…')
    // Let the editor paint the progress line before the local numerical work starts.
    await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)))
    const result = simulateHdmi(layout, pair.lane, selectedMode)
    active = { pair, layout, result }
    render()
    message('已完成板内通道估算。')
  } catch (error) {
    message('数据不足，无法判断能否使用。' + String(error?.message || error), true)
  } finally {
    setBusy(false)
  }
}

async function solvePort(pair) {
  const selectedMode = mode
  if (!selectedMode?.supported) return
  invalidateReport()
  const candidates = snapshot.pairs.filter(item => item.connector === pair.connector)
  setBusy(true)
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
        const result = simulateHdmi(layout, lane, selectedMode, false)
        results.push({ lane, decision: result.decision, verdict: [result.verdict, ...result.limits, ...result.conditions].join(' · ') })
      } catch (error) {
        results.push({ lane, decision: 'unknown', verdict: String(error?.message || error) })
      }
    }
    const outcome = signalVerdicts[hdmiPortDecision(results)]
    get('port-verdict').textContent = `${pair.connector} · ${outcome}`
    get('port-mode').textContent = `${selectedMode.label} · 板内通道初筛 · 未实测`
    get('port-results').replaceChildren(...results.map(({ lane, verdict }) => {
      const item = document.createElement('li')
      item.textContent = `${lane} · ${verdict}`
      return item
    }))
    get('port-report').hidden = false
    message('已完成整个 HDMI 口的板内初筛。')
  } finally {
    setBusy(false)
  }
}

async function comparePortModes() {
  const pair = chosenPair
  if (!pair) return
  invalidateReport()
  setBusy(true)
  const rows = get('comparison-rows')
  rows.replaceChildren()
  try {
    const presets = hdmiComparisonModes({ color: colorFormat.value, depth: Number(colorDepth.value) })
    if (mode && !presets.some(item => item.label === mode.label && item.pixelClockMHz === mode.pixelClockMHz)) presets.push(mode)
    const geometry = readBoardGeometry(eda)
    const candidates = snapshot.pairs.filter(item => item.connector === pair.connector)
    const inputs = await Promise.all(['CLK', 'D0', 'D1', 'D2'].map(async lane => {
      try {
        const selected = candidates.find(item => item.lane === lane)
        if (!selected) throw new Error('未识别到差分对。')
        return { lane, layout: await readHdmiLayout(eda, snapshot, selected, geometry) }
      } catch (error) { return { lane, detail: String(error?.message || error) } }
    }))
    await geometry
    get('comparison').hidden = false
    for (const timing of presets) {
      message('正在计算 ' + timing.label + '…')
      await new Promise(resolve => setTimeout(resolve, 0))
      const row = rows.insertRow()
      row.insertCell().textContent = timing.label
      if (!timing.supported) {
        row.insertCell().textContent = 'TMDS 预计不能用'
        row.insertCell().textContent = tmdsUnavailable
        continue
      }
      const channels = inputs.map(({ lane, layout, detail }) => {
        try {
          if (!layout) throw new Error(detail)
          return { lane, ...simulateHdmi(layout, lane, timing, false) }
        } catch (error) { return { lane, decision: 'unknown', limits: [String(error?.message || error)], conditions: [] } }
      })
      row.insertCell().textContent = signalVerdicts[hdmiPortDecision(channels)]
      const conditions = [...new Set(channels.flatMap(item => item.conditions))]
      const details = channels.flatMap(item => item.decision === 'works' || item.decision === 'conditional' ? [] :
        [`${item.lane} ${item.decision === 'fails' ? '低于初筛门限' : item.limits.join(' ')}`])
      row.insertCell().textContent = [...details, ...conditions].join(' · ') || '三条数据线及一条时钟均达到板内初筛门限。'
    }
    message('已完成整个 HDMI 口的常用档位初筛。')
  } catch (error) {
    message(String(error?.message || error), true)
  } finally { setBusy(false) }
}

function render() {
  const { layout, pair, result } = active
  const selectedMode = result.mode
  const values = [result.cases.typical, result.cases.stress]
  get('verdict').textContent = `${result.verdict} · ${selectedMode.label}`
  get('action-result').textContent = ''
  get('summary').textContent = `${layout.source} → ${layout.connector} · ${pair.lane} · ${values[0].length.toFixed(2)} mm · ${layout.vias.length} 次换层/线 · 未实测`
  const rows = pair.lane === 'CLK' ? [
    [`${frequencyText(selectedMode.clockMHz)} 时钟插入损耗`, item => `${item.clockLoss.toFixed(2)} dB`],
  ] : [
    [`${frequencyText(selectedMode.nyquistMHz)} 插入损耗`, item => `${item.loss.toFixed(2)} dB`],
    [`${frequencyText(selectedMode.nyquistMHz)} 反射 Sdd11`, item => `${item.s11.toFixed(1)} dB`],
    [`${frequencyText(result.upperLossMHz)} 插入损耗`, item => `${item.upperLoss.toFixed(2)} dB`],
    ['模拟眼高', item => `${(item.eye.height * 100).toFixed(0)}%`],
    ['眼宽（半理想摆幅）', item => `${item.eye.width.toFixed(2)} UI`],
  ]
  get('metrics').replaceChildren(...rows.map(([title, read]) => {
    const tr = document.createElement('tr')
    for (const text of [title, ...values.map(read)]) tr.insertCell().textContent = text
    return tr
  }))
  const benchmark = values[0].order.some(line => line.benchmark)
  get('limitations').textContent = `分段传输线及过孔等效电路。${benchmark ? '匹配的截面使用已有二维场解校准。' : ''}` +
    `100 Ω 端口，PRBS15 及 ${values.map(item => item.risePs.toFixed(0)).join('/')} ps 假设边沿。` +
    `数据门限为眼高 ≥70%、眼宽 ≥0.55 UI、${frequencyText(selectedMode.nyquistMHz)} 损耗 ≤3 dB。` +
    `时钟门限为 ${frequencyText(selectedMode.clockMHz)} 损耗 ≤3 dB。收发器、线缆及串扰仍影响实机表现。`
  const parts = result.summary.map(span => `${layerName(span.layer)} ${span.length.toFixed(2)} mm · ${span.reference} ` +
    `· 地铜覆盖 ${span.length ? (100 * span.ground / span.length).toFixed(1) : '0'}%${span.nets.length ? ` · ${span.nets.join(' / ')}` : ''}`)
  if (layout.vias.length) parts.push('最近地过孔距离 ' + layout.vias.map(via => via.returnDistance === null ? '未读到' :
    `${via.returnDistance.toFixed(2)} mm`).join(' / '))
  parts.push(`主线回流开口 ${result.coverage.openingMm.toFixed(2)} mm · 支线回流开口 ${result.coverage.branchOpeningMm.toFixed(2)} mm`)
  for (const load of result.loading) {
    parts.push(`${load.ref ? load.ref + ' ' : ''}${load.model} · 距源端 ${load.at.toFixed(2)} mm` +
      `${load.lengthMm ? ' · 支线 ' + load.lengthMm.toFixed(3) + ' mm' : ''}` +
      `${load.capacitancePf ? ' · 典型等效 ' + load.capacitancePf.toFixed(2) + ' pF' : ''}`)
  }
  parts.push(...result.limits, ...result.conditions)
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
  const { cases, mode: selectedMode, sweepMaxMHz } = active.result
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
    note = `较保守参数，${Number(selectedMode.requiredTmdsLaneGbps.toFixed(4))} Gb/s/通道。纵轴为归一化差分摆幅。`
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
    const axisLabel = `横轴 · 10 MHz – ${frequencyText(sweepMaxMHz)}（对数）`
    const y = reflection ? axes(-60, 0, [-60, -45, -30, -15, 0], axisLabel) :
      axes(-12, 0, [-12, -9, -6, -3, 0], axisLabel)
    for (const [result, stroke] of [[cases.typical, '#3784d9'], [cases.stress, '#bf6e31']]) {
      line(result.sweep.map((sample, i) => [i / (result.sweep.length - 1), Math.max(reflection ? -60 : -12, sample[kind.value])]), y, stroke)
    }
    note = '蓝色为典型参数，橙色为较保守参数。纵轴为 dB。'
  }
  get('chart-title').textContent = title
  chart.setAttribute('aria-label', `${title}。${note}`)
  get('chart-note').textContent = note
}

function modeChanged(event) {
  if (event.target === resolution || event.target === refreshRate || event.target === customRefresh) pixelClock.value = ''
  invalidateReport()
  updateMode()
  message(mode?.supported ? '档位已更新，请运行仿真。' : modeInfo.textContent, !mode?.supported)
}

for (const input of [resolution, refreshRate, colorFormat, colorDepth]) input.addEventListener('change', modeChanged)
for (const input of [customRefresh, pixelClock]) input.addEventListener('input', modeChanged)
resolution.replaceChildren(...Object.entries(resolutions).map(([id, preset]) => new Option(preset.label, id)))
resolution.value = '1080p'
refreshRate.replaceChildren(...commonRefreshRates.map(rate => new Option(`${rate} Hz`, String(rate))), new Option('自定义', 'custom'))
refreshRate.value = '60'
updateMode()

get('pair-form').addEventListener('submit', event => {
  event.preventDefault()
  if (chosenPair && !fieldset.disabled) void solvePair(chosenPair)
})
get('port-analysis').addEventListener('click', () => {
  if (chosenPair && !fieldset.disabled) void solvePort(chosenPair)
  else message('请先选择一个差分对，确定要判断的 HDMI 口。', true)
})
get('compare-modes').addEventListener('click', () => {
  if (!fieldset.disabled) void comparePortModes()
})

async function review(shown, config, apiKey) {
  const button = get('ai-review')
  const output = get('action-result')
  button.disabled = true
  output.textContent = '正在请求模型解读…'
  try {
    const { result, pair } = shown
    const data = Object.fromEntries(Object.entries(result.cases).map(([name, channel]) => [name, {
      lengthMm: channel.length, nyquistLossDb: channel.loss, upperLossDb: channel.upperLoss, clockLossDb: channel.clockLoss,
      eyeHeight: channel.eye?.height, eyeWidthUI: channel.eye?.width,
    }]))
    const answer = await explainWithFallback(eda, config, { decision: result.verdict, mode: result.mode,
      scope: 'PCB-only', upperLossMHz: result.upperLossMHz, lane: pair.lane, data }, apiKey)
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
    if (!needsModelConsent(config.provider)) {
      await review(shown, config)
      return
    }
    remoteReview = { shown, config }
    get('review-key-field').hidden = !usesApiKey(config.provider)
    get('review-destination').textContent = config.provider === 'codex' ? '本次仿真摘要将发送给 Codex 解读。' :
      `填写密钥后，摘要将发送到 ${new URL(config.base).host} 的 ${config.model}。留空使用本机模型。`
    get('remote-review').hidden = false
    get(usesApiKey(config.provider) ? 'review-key' : 'review-submit').focus()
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
    const selectedMode = active.result.mode
    const netlist = exportHdmiSpice(active.layout, selectedMode)
    const name = `hdmi-${selectedMode.width}x${selectedMode.height}-${selectedMode.refreshHz}hz-${active.pair.lane}.cir`
    const saved = await eda.sys_FileSystem.saveFile(new Blob([netlist], { type: 'text/plain' }), name)
    get('action-result').textContent = saved === false ? '未保存网表。' : '已提交 SPICE 网表。用于无损扫频复核。'
  } catch (error) {
    get('action-result').textContent = String(error?.message || error)
  }
})
kind.addEventListener('change', renderChart)
window.addEventListener('resize', renderChart)
