import { codexBridge, getModelConfig, usesApiKey } from './ai-models.mjs'
import { hdmiPairs } from './hdmi-layout.mjs'
import { setHdmiSelection } from './hdmi-app.mjs'
import { readSignalLayout } from './signal-layout.mjs'
import { resolveSignalMode, signalModes } from './signal-modes.mjs'
import { signalVerdicts, simulateSignal } from './signal-channel.mjs'
import { buildSignal, findSignalsNeedingAi, identifyLocalSignals, identifySignals, loadSignalInventory, possibleHdmiEndpoints, protocolLabels,
  signalKey } from './signal-identification.mjs'

const get = id => document.getElementById(id)
const protocol = get('protocol'), mode = get('mode'), signal = get('signal')
const chart = get('chart'), kind = get('chart-kind')
const chartOrientation = get('chart-orientation')
const option = (value, label) => new Option(label, value)
let snapshot, result
let localCandidates = []
let aiCandidates = []
let manualCandidates = []
let remoteConfig, pendingKeyScope
let foregroundBusy = false
let identifying = false
const format = (value, unit, decimals = 2) => Number.isFinite(value) ? `${value.toFixed(decimals)} ${unit}` : '未确认'
const orientationLabel = side => side + ' 组插向'
const orientationVerdict = side => orientationLabel(side.orientation) + ' ' + side.verdict
const findingsFor = side => [...side.limits, ...side.problems, ...(side.conditions ?? [])]
const candidates = () => [...new Map([...localCandidates, ...aiCandidates, ...manualCandidates]
  .map(item => [signalKey(item), item])).values()]
const activeCandidate = () => candidates().find(item => signalKey(item) === signal.value)

function busy(value) {
  foregroundBusy = value
  get('reload').disabled = value || identifying
  get('signal-fields').disabled = value || !candidates().length
  get('manual-fields').disabled = value || !snapshot
  get('identify-key').disabled = get('identify-run').disabled = value || identifying
  get('identify-selection').disabled = value || identifying || !snapshot?.selected.length
}

function status(text, error = false) {
  get('status').textContent = text
  get('status').dataset.error = String(error)
}

function identificationStatus(text, error = false) {
  const output = get('identify-status')
  output.hidden = !text
  output.textContent = text
  output.dataset.error = String(error)
}

function clear() {
  result = null
  get('report').hidden = true
  get('mode-comparison').hidden = true
}

function signalLabel(item) {
  const label = item.pair ? `${item.pair.connector} · ${item.pair.lane}` : item.endpoints.join(' / ')
  const tag = item.source === 'manual' ? '〔手动〕' : item.source === 'local' ? '〔本地〕' : ''
  return `${tag}${item.nets.join(' / ')}${label ? ' · ' + label : ''}`
}

function updateProtocol(keepSignal, keepMode, preserveReport = false) {
  const sameProtocol = candidates().filter(item => item.protocol === protocol.value)
  signal.replaceChildren(...sameProtocol.map(item => option(signalKey(item), signalLabel(item))))
  if (sameProtocol.some(item => signalKey(item) === keepSignal)) signal.value = keepSignal
  if (!sameProtocol.length) signal.replaceChildren(option('', '识别或手动添加信号后选择'))
  if (!preserveReport) updateSignal(keepMode)
}

function showCandidates(preferred, previousCandidate) {
  const available = candidates()
  const selected = available.find(item => signalKey(item) === preferred) ??
    available.find(item => snapshot?.selected.length && snapshot.selected.every(net => item.nets.includes(net))) ?? available[0]
  const previous = protocol.value
  const present = new Set(available.map(item => item.protocol))
  protocol.replaceChildren(...Object.entries(protocolLabels).filter(([id]) => present.has(id)).map(([id, label]) => option(id, label)))
  if (!selected) protocol.replaceChildren(option('', '当前没有已识别的接口'))
  protocol.value = selected?.protocol ?? ''
  updateProtocol(selected ? signalKey(selected) : undefined, previous === protocol.value ? mode.value : undefined,
    Boolean(selected && selected === previousCandidate))
}

function updateSignal(keepMode = mode.value) {
  const item = activeCandidate()
  get('generic-controls').hidden = !item || item.protocol === 'hdmi'
  get('hdmi-panel').hidden = !item?.pair
  if (item?.pair) {
    const component = snapshot.partsByRef.get(item.pair.connector)
    const portPairs = hdmiPairs([component]).filter(pair => snapshot.routed.has(pair.p) && snapshot.routed.has(pair.n) &&
      pair.lane !== item.pair.lane)
    setHdmiSelection({ ...snapshot, pairs: [item.pair, ...portPairs] }, item.pair, busy)
  } else setHdmiSelection()
  const presets = signalModes(item?.protocol, item?.role)
  mode.replaceChildren(...presets.map(item => option(item.id, item.label)))
  if (presets.length) mode.value = presets.some(item => item.id === keepMode) ?
    keepMode : resolveSignalMode(item.protocol, undefined, item.role).id
  updateMode()
}

function updateMode() {
  clear()
  const selected = activeCandidate()
  if (!selected || selected.protocol === 'hdmi') {
    get('mode-note').textContent = selected?.reserved ? '当前信号的布线或端点不完整。' : ''
    return
  }
  const resolved = resolveSignalMode(protocol.value, mode.value, selected.role)
  const timing = `评估频点 ${Number(resolved.frequencyMHz.toFixed(3))} MHz。`
  const note = selected?.reserved ? ' 当前网络可能仅有引脚预留。' : ''
  const lanes = resolved.lanes ? ` 此档位需要 ${resolved.lanes} 条数据通道，本次检查一条。` : ''
  get('mode-note').textContent = timing + note + lanes
}

async function refresh() {
  const previousBoard = snapshot?.board
  const previousManuallyAdded = manualCandidates
  snapshot = undefined
  localCandidates = []
  aiCandidates = []
  manualCandidates = []
  remoteConfig = undefined
  pendingKeyScope = undefined
  get('identify-remote').hidden = get('manual-panel').hidden = true
  get('identify-key').value = ''
  identificationStatus('')
  busy(true)
  showCandidates()
  status('正在读取 PCB 网络…')
  try {
    snapshot = await loadSignalInventory(eda)
    get('board').textContent = snapshot.board.name || '当前 PCB'
    if (previousBoard && previousBoard.uuid === snapshot.board.uuid &&
        previousBoard.parentProjectUuid === snapshot.board.parentProjectUuid) {
      for (const item of previousManuallyAdded) {
        try {
          manualCandidates.push(buildSignal(snapshot, { protocol: item.protocol, p: item.nets[0], n: item.nets[1],
            role: item.role, connector: item.pair?.connector }, 'manual'))
        } catch {
          // A net or connector was removed from the board since it was added.
        }
      }
    } else {
      get('manual-form').reset()
      get('manual-panel').open = false
    }
    get('manual-panel').hidden = false
    get('manual-net-options').replaceChildren(...snapshot.names.map(net => option(net, net)))
    get('manual-status').textContent = ''
    updateManualFields()
    if (snapshot.routingError) {
      showCandidates()
      throw new Error(snapshot.routingError)
    }
    localCandidates = identifyLocalSignals(snapshot).candidates
    showCandidates()
    status(localCandidates.length ? `本地识别已列出 ${localCandidates.length} 条候选，可直接选择档位初筛。` :
      '本地规则未找到可核对的候选。')
    const config = await getModelConfig(eda)
    if (config.provider === 'off') return
    const codex = config.provider === 'codex'
    const requiresKey = usesApiKey(config.provider)
    remoteConfig = config
    get('identify-key-field').hidden = !requiresKey
    get('identify-selection').hidden = false
    get('identify-run').textContent = codex ? '用 Codex 复核整板' : '用所选 AI 复核整板'
    get('identify-destination').textContent = codex ?
      '本地无法确认的候选会自动交给 Codex。本次只测一组时，可先在 PCB 上选线再打开面板。' :
      requiresKey ? `可将识别范围内的网名、位号、型号和引脚关系发送给 ${new URL(config.base).host} 的 ${config.model}。` :
        '本地规则无法确认的候选会自动交给所选本机模型。'
    get('identify-remote').hidden = false
    const scope = findSignalsNeedingAi(snapshot, localCandidates)
    if (scope.length && !requiresKey) void runIdentification(config, '', { scope })
    else if (scope.length) {
      pendingKeyScope = scope
      get('identify-run').textContent = '用所选 AI 补认'
      identificationStatus(`有 ${scope.length} 个待识别网络。当前服务需要填写本次请求的 API Key。`)
    }
  } catch (error) {
    if (!snapshot) get('board').textContent = ''
    status(String(error?.message || error), true)
  } finally {
    busy(false)
  }
}

async function runIdentification(config, credential, { selectedOnly = false, scope } = {}) {
  const current = snapshot
  if (!current || identifying) return
  let deadline
  identifying = true
  busy(foregroundBusy)
  identificationStatus(scope ? `AI 正在补充识别 ${scope.length} 个待确认网络…` :
    selectedOnly ? 'AI 正在识别选中的网络…' : 'AI 正在复核整板的高速信号…')
  try {
    const detected = await Promise.race([
      identifySignals(eda, current, config, credential, { selectedOnly, scope }),
      new Promise((_, reject) => {
        deadline = setTimeout(() => reject(new Error('等待模型识别超时。可重试或手动添加。')),
          config.provider === 'codex' ? codexBridge.timeoutMs + 15000 : 90000)
      }),
    ])
    if (snapshot !== current) return
    const previous = activeCandidate()
    const localKeys = new Set(localCandidates.map(signalKey))
    const additions = scope ? detected.candidates.filter(item => !localKeys.has(signalKey(item))) : detected.candidates
    aiCandidates = scope || selectedOnly ? [...new Map([...aiCandidates, ...additions].map(item => [signalKey(item), item])).values()] : additions
    showCandidates(signal.value, previous)
    busy(foregroundBusy)
    const note = detected.skipped ? `另有 ${detected.skipped} 条模型建议未通过网表核对。` : ''
    const source = detected.cached ? '复用本机上次的 Codex 识别结果，未发起新请求。' : ''
    identificationStatus(additions.length ? `${source}${detected.model} 识别到 ${additions.length} 条信号。${note}` :
      'AI 没有识别到可核对的已布线高速信号。可手动添加。' + note)
  } catch (error) {
    identificationStatus(String(error?.message || error), true)
  } finally {
    clearTimeout(deadline)
    identifying = false
    busy(foregroundBusy)
  }
}

function manualValues() {
  return { protocol: get('manual-protocol').value, role: get('manual-role').value,
    p: get('manual-p').value.trim(), n: get('manual-n').value.trim(), connector: get('manual-hdmi').value }
}

function updateManualFields() {
  const { protocol: selected, p, n, connector } = manualValues()
  const single = selected === 'rgmii'
  const hdmi = selected === 'hdmi'
  get('manual-p-label').querySelector('span').textContent = single ? 'PCB 网络' : '正端 P 网络'
  get('manual-n-label').hidden = get('manual-n').disabled = single
  get('manual-hdmi-label').hidden = get('manual-hdmi').disabled = !hdmi
  get('manual-role-label').hidden = !['dphy', 'lvds', 'pcie', 'rgmii'].includes(selected)
  get('manual-reference').hidden = get('manual-reference').disabled = !single
  if (!single && get('manual-role').value === 'reference') get('manual-role').value = 'data'
  const ports = hdmi && snapshot ? possibleHdmiEndpoints(snapshot, p, n) : []
  get('manual-hdmi').replaceChildren(...(ports.length ? ports.map(pair => option(pair.connector, `${pair.connector} · ${pair.lane}`)) :
    [option('', '先选择 P、N 网络')]))
  if (ports.some(pair => pair.connector === connector)) get('manual-hdmi').value = connector
}

async function analyze(event) {
  event.preventDefault()
  if (!snapshot) return
  const candidate = activeCandidate()
  if (!candidate || candidate.protocol === 'hdmi') return
  const timing = resolveSignalMode(candidate.protocol, mode.value, candidate.role)
  busy(true)
  clear()
  status('正在还原走线并计算通道…')
  try {
    const layout = await readSignalLayout(eda, { ...snapshot, candidates: [candidate] }, candidate)
    result = simulateSignal(layout, candidate, timing)
  } catch (error) {
    result = { verdict: signalVerdicts.unknown, limits: [String(error?.message || error)], problems: [] }
  } finally {
    busy(false)
    status('')
  }
  render(candidate, timing)
}

async function compareModes() {
  const candidate = activeCandidate()
  if (!snapshot || !candidate || candidate.protocol === 'hdmi') return
  const modes = signalModes(candidate.protocol, candidate.role).map(item =>
    resolveSignalMode(candidate.protocol, item.id, candidate.role))
  busy(true)
  clear()
  status('正在读取走线、回流和器件…')
  const table = get('mode-comparison-rows')
  table.replaceChildren()
  get('mode-comparison-signal').textContent = signalLabel(candidate)
  try {
    let layout, reason
    try { layout = await readSignalLayout(eda, { ...snapshot, candidates: [candidate] }, candidate) }
    catch (error) { reason = String(error?.message || error) }
    get('mode-comparison').hidden = false
    for (const timing of modes) {
      status('正在计算 ' + timing.label + '…')
      await new Promise(resolve => setTimeout(resolve, 0))
      const row = table.insertRow()
      row.insertCell().textContent = timing.label
      try {
        if (!layout) throw new Error(reason)
        const answer = simulateSignal(layout, candidate, timing, false)
        row.insertCell().textContent = answer.verdict
        const evidence = side => findingsFor(side).join(' ') ||
          `保守模型插损 ${format(side.lossDb, 'dB')}${side.eye ? '，眼宽 ' + format(side.eye.width, 'UI') : ''}。`
        row.insertCell().textContent = answer.orientations ?
          answer.orientations.map(side => orientationVerdict(side) + '。' + evidence(side)).join(' ') : evidence(answer)
      } catch (error) {
        row.insertCell().textContent = signalVerdicts.unknown
        row.insertCell().textContent = String(error?.message || error)
      }
    }
    status('已完成各档位的板内初筛。')
  } finally { busy(false) }
}

function render(candidate, timing) {
  const measured = Number.isFinite(result.lengthMm)
  get('report').hidden = false
  get('verdict').textContent = result.verdict
  const ends = measured ? ` · ${result.endpoints.map(items => items.join(' / ')).join(' ↔ ')}` : ''
  const displayed = measured && result.displayOrientation ? ' · 下表采用 ' + orientationLabel(result.displayOrientation) : ''
  get('route').textContent = timing.label + ' · ' + candidate.nets.join(' / ') + ends + displayed
  const metrics = measured ? [
    ['走线长度', result.nLengthMm === null ? format(result.lengthMm, 'mm') :
      'P ' + format(result.pLengthMm, 'mm') + ' / N ' + format(result.nLengthMm, 'mm')],
    ['过孔换层次数（每线）', String(result.viaCount)],
    ...(result.series.length ? [['串联器件', result.series.map(item => item.ref).join('、')]] : []),
    ['最长均匀段阻抗', format(result.impedanceOhms, 'Ω') + ` / 目标 ${result.targetOhms} Ω`],
    ['参考地覆盖率', format(100 * result.groundCoverage, '%', 1)],
    ['回流开口（主线 / 支线）', format(result.returnPath.openingMm, 'mm') + ' / ' + format(result.returnPath.branchOpeningMm, 'mm')],
    ...(result.vias.length ? [['最近回流过孔距离', result.vias.map(item => format(item.returnDistance, 'mm')).join(' / ')]] : []),
    ...(result.loading.length ? [['ESD / 支线', result.loading.map(item =>
      `${[item.ref, item.pin, item.model].filter(Boolean).join(' ')}${item.lengthMm ? ' ' + format(item.lengthMm, 'mm', 3) : ''}` +
      `${item.viaCount ? ' · ' + item.viaCount + ' 个换层过孔' : ''}` +
      `${item.capacitancePf ? ' · ' + format(item.capacitancePf, 'pF') : ''}（距输入 ${format(item.at, 'mm')}）`).join('；')]] : []),
    ['传播时延', format(result.delayPs, 'ps')],
    ...(result.skewPs === null ? [] : [['P/N 时延差', format(result.skewPs, 'ps')]]),
    ['评估频点插入损耗 / 反射', format(result.lossDb, 'dB') + ' / ' + format(result.reflectionDb, 'dB')],
    ...(result.clockHarmonicLossDb === null ? [] : [['时钟三次谐波衰减', format(result.clockHarmonicLossDb, 'dB')]]),
    ...(result.eye ? [['保守模型眼高 / 眼宽', format(100 * result.eye.height, '%', 1) + ' / ' + format(result.eye.width, 'UI')],
      ['典型模型眼高 / 眼宽', format(100 * result.cases.typical.eye.height, '%', 1) + ' / ' + format(result.cases.typical.eye.width, 'UI')]] : []),
    ...(result.cases.stress.reverseEye ? [['反向眼宽（USB 2.0）', format(result.cases.stress.reverseEye.width, 'UI')]] : []),
    ...(result.cases.stress.referenceEqualizedEye ? [['参考均衡保守眼宽', format(result.cases.stress.referenceEqualizedEye.width, 'UI')]] : []),
  ] : []
  get('metrics-table').hidden = !measured
  get('metrics').replaceChildren(...metrics.map(([label, value]) => {
    const row = document.createElement('tr')
    row.insertCell().textContent = label
    row.insertCell().textContent = value
    return row
  }))
  const findings = result.orientations ? result.orientations.flatMap(side => {
    const branches = side.loading?.filter(item => item.pin) ?? []
    const open = branches.map(item => `${item.pin} 开路 ${format(item.lengthMm, 'mm')}（${item.viaCount} 个换层过孔）`)
    return [orientationVerdict(side) + '。' + (open.length ? open.join('、') + '。' : ''), ...findingsFor(side)]
  }) : findingsFor(result)
  get('findings').replaceChildren(...findings.map(text => {
    const item = document.createElement('li')
    item.textContent = text
    return item
  }))
  const notes = [
    '结论只针对选中 PCB 路径和档位。收发器、线缆和协议工作状态需另行验证。',
    ...(candidate.protocol === 'rgmii' ? ['RGMII 使用假定驱动与接收负载。固件设置需按列出的条件确认。'] : []),
    ...(candidate.protocol === 'ethernet' ? ['MDI 只评估当前 PCB 铜线段。磁性器件、网线和复杂线码未纳入。'] : []),
    ...(candidate.protocol === 'dphy' ? ['D-PHY 只估算 HS 差分传输。LP 状态和数据相对时钟的时序需另行验证。'] : []),
  ]
  get('scope').textContent = notes.join(' ')
  get('plots').hidden = !measured
  if (measured) {
    get('chart-orientation-field').hidden = !result.alternatePlot
    chartOrientation.replaceChildren(...[result.displayOrientation, result.alternatePlot?.orientation].filter(Boolean)
      .sort().map(side => option(side, orientationLabel(side))))
    chartOrientation.value = result.displayOrientation ?? ''
    kind.replaceChildren(...[
      ...(result.eye ? [['eye', '归一化眼图']] : []),
      ['z', '沿程阻抗'], ['s21', '插入损耗'], ['s11', '反射'],
    ].map(([id, label]) => option(id, label)))
    draw()
  }
  get('verdict').focus()
}

function draw() {
  if (!result?.sweep || get('plots').hidden) return
  const plot = result.alternatePlot && chartOrientation.value === result.alternatePlot.orientation ? result.alternatePlot : result
  const hints = {
    eye: `横轴为 2 UI。纵轴为归一化摆幅，假设驱动上升沿 ${format(plot.risePs, 'ps', 0)}。`,
    z: `横轴为走线距离 0–${format(plot.lengthMm, 'mm')}。空白处缺少确认的参考地。`,
    s21: `横轴为 ${format(plot.sweepStartMHz, 'MHz')} 到 ${format(plot.sweepEndMHz, 'MHz')}（对数）。纵轴为 dB。`,
    s11: `横轴为 ${format(plot.sweepStartMHz, 'MHz')} 到 ${format(plot.sweepEndMHz, 'MHz')}（对数）。纵轴为 dB。`,
  }
  const key = kind.value
  const title = kind.selectedOptions[0].textContent
  get('chart-title').textContent = title
  get('chart-note').textContent = hints[key]
  chart.setAttribute('aria-label', title + '。' + hints[key])
  const w = chart.clientWidth, h = chart.clientHeight, dpi = window.devicePixelRatio || 1
  if (w < 100 || h < 50) return
  chart.width = w * dpi
  chart.height = h * dpi
  const ctx = chart.getContext('2d')
  ctx.scale(dpi, dpi)
  const left = 44, right = w - 12, top = 14, bottom = h - 15
  const css = getComputedStyle(document.documentElement)
  const limit = key === 'z' ? Math.max(plot.targetOhms * 1.5, ...plot.sections.map(item => item.ohms ?? 0)) : 0
  const [min, max] = key === 'eye' ? [-1.4, 1.4] : key === 'z' ? [0, Math.ceil(limit / 50) * 50] :
    key === 's21' ? [-30, 0] : [-60, 0]
  const x = fraction => left + fraction * (right - left)
  const y = value => bottom - (Math.min(max, Math.max(min, value)) - min) / (max - min) * (bottom - top)
  ctx.font = '12px Segoe UI'
  ctx.textBaseline = 'middle'
  for (let i = 0; i <= 4; i++) {
    const value = min + i * (max - min) / 4
    ctx.strokeStyle = css.getPropertyValue('--line')
    ctx.fillStyle = css.getPropertyValue('--muted')
    ctx.fillText(String(Number(value.toFixed(2))), 4, y(value))
    polyline([[0, value], [1, value]])
  }
  function polyline(points) {
    ctx.beginPath()
    ctx.moveTo(x(points[0][0]), y(points[0][1]))
    for (const [fraction, value] of points.slice(1)) ctx.lineTo(x(fraction), y(value))
    ctx.stroke()
  }
  ctx.strokeStyle = css.getPropertyValue('--accent')
  if (key === 'eye') {
    ctx.globalAlpha = 0.18
    for (const trace of plot.eye.traces) polyline(trace.map((value, i) => [i / (trace.length - 1), value]))
    ctx.globalAlpha = 1
  } else if (key === 'z') {
    for (const item of plot.sections) if (item.ohms !== null) polyline([
      [item.startMm / plot.lengthMm, item.ohms],
      [(item.startMm + item.lengthMm) / plot.lengthMm, item.ohms],
    ])
  } else polyline(plot.sweep.map((sample, i) => [i / (plot.sweep.length - 1), sample[key]]))
}

get('reload').addEventListener('click', refresh)
get('signal-form').addEventListener('submit', analyze)
get('compare-modes').addEventListener('click', compareModes)
chartOrientation.addEventListener('change', draw)
protocol.addEventListener('change', () => updateProtocol())
mode.addEventListener('change', updateMode)
signal.addEventListener('change', () => updateSignal())
get('identify-remote').addEventListener('submit', event => {
  event.preventDefault()
  if (!remoteConfig) return
  const credential = get('identify-key').value
  get('identify-key').value = ''
  const selectedOnly = event.submitter?.id === 'identify-selection'
  void runIdentification(remoteConfig, credential, { selectedOnly, scope: selectedOnly ? undefined : pendingKeyScope })
})
get('manual-protocol').replaceChildren(...Object.entries(protocolLabels).map(([id, label]) => option(id, label)))
get('manual-protocol').value = 'usb2'
get('manual-protocol').addEventListener('change', updateManualFields)
get('manual-p').addEventListener('input', updateManualFields)
get('manual-n').addEventListener('input', updateManualFields)
get('manual-form').addEventListener('submit', event => {
  event.preventDefault()
  if (!snapshot) return
  try {
    const candidate = buildSignal(snapshot, manualValues(), 'manual')
    const key = signalKey(candidate)
    if (!candidates().some(item => signalKey(item) === key)) manualCandidates.push(candidate)
    showCandidates(key)
    get('manual-panel').open = false
    get('manual-status').textContent = ''
    busy(false)
  } catch (error) {
    get('manual-status').textContent = String(error?.message || error)
  }
})
kind.addEventListener('change', draw)
window.addEventListener('resize', draw)
void refresh()
