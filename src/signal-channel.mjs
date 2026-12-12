import { makeEye, prepare, transfer } from './hdmi-channel.mjs'
import { appendLoadedLine, channelCases, localizedLoads, returnCoverage, returnGeometry, RETURN_SEARCH_MM, viaParts } from './channel-discontinuities.mjs'
import { microstripParameters } from './microstrip.mjs'

const C0 = 299792458
const db = pair => 20 * Math.log10(Math.max(1e-10, Math.hypot(...pair)))

export const signalVerdicts = {
  works: '预计能用（选中走线初筛）',
  fails: '预计不能用（选中走线初筛）',
  conditional: '满足所列条件时预计能用',
  unknown: '数据不足，无法判断能否使用',
}

function assemble(layout, differential, scenario, candidate) {
  const { stress } = scenario
  const parts = [{ type: 'C', value: (stress ? 0.30 : 0.12) * 1e-12 }]
  const sections = [], loading = []
  let lengthMm = 0, delay = 0, skew = 0
  for (const [i, span] of layout.spans.entries()) {
    const loads = localizedLoads(span, differential, stress, { height: layout.height, scenario })
    loading.push(...loads.map(({ part, ...item }) => ({ ...item, at: lengthMm + item.at })))
    let spanDelay = 0, offset = 0
    for (const line of span.lines) {
      const { section, width } = line
      const cross = microstripParameters(width, section)
      if (!cross || !Number.isFinite(cross.ohms)) throw new Error('走线截面超出微带模型范围。')
      const coupling = height => differential ? 2 * (1 - 0.48 * Math.exp(-0.96 * line.gap / height)) : 1
      const ordinary = coupling(section.height) * cross.ohms
      const changed = line.ground ? null : returnGeometry(line, stress)
      const z0 = changed ? Math.max(ordinary, coupling(changed.height) * changed.ohms) * changed.multiplier : ordinary
      const effectiveEr = changed?.effectiveEr ?? cross.effectiveEr
      const td = Math.sqrt(effectiveEr) * 1e-3 / C0
      sections.push({ startMm: lengthMm, lengthMm: line.length, ohms: line.ground ? ordinary : null,
        estimatedOhms: z0, layer: span.layer, reference: span.section.reference, net: line.ref, lateralMm: line.lateral })
      appendLoadedLine(parts, { type: 'line', length: line.length, z0, td, er: section.er, effectiveEr,
        width: width * 1e-3, thickness: section.thickness * 1e-3 }, loads, offset)
      lengthMm += line.length
      offset += line.length
      spanDelay += line.length * td
    }
    delay += spanDelay
    if (differential) skew += (span.pLength - span.nLength) * spanDelay / span.length
    const joint = layout.joints[i]
    if (!joint) continue
    if (joint.via) parts.push(...viaParts(joint.via, layout.height, span.section.er, scenario))
    else {
      const resistive = joint.series[0].type === 'R'
      const values = joint.series.map(item => item.value)
      const r = resistive ? values.reduce((total, item) => total + item, 0) : values.length * (stress ? 0.07 : 0.03)
      const l = values.length * (resistive ? (stress ? 0.32 : 0.14) : (stress ? 0.65 : 0.25)) * 1e-9
      const c = resistive ? 0 : 1 / values.reduce((total, item) => total + 1 / item, 0)
      parts.push({ type: 'series', r, l, c })
    }
  }
  if (['usb2', 'usb3', 'lvds'].includes(candidate.protocol)) {
    parts.push({ type: 'L', value: (stress ? 1.6 : 0.65) * 1e-9 })
  }
  parts.push({ type: 'C', value: (stress ? 0.50 : 0.17) * 1e-12 })
  return { parts, sections, lengthMm, delay, skew, loading }
}

function solveCase(channel, scenario, candidate, mode, target, plotData) {
  const { stress } = scenario
  const prepared = prepare(channel.parts, scenario, candidate.nets.length)
  const cmos = candidate.protocol === 'rgmii'
  const f = mode.frequencyMHz * 1e6
  const termination = cmos ? { sourceOhms: stress ? 38 : 24, loadF: (stress ? 8 : 4) * 1e-12 } :
    stress ? { sourceOhms: 0.9 * target, loadOhms: 1.1 * target } : undefined
  const response = transfer(prepared, f, target, termination)
  const loss = -db(response.s21)
  const reflection = db(response.s11)
  const harmonic = mode.waveform === 'clock' ? transfer(prepared, 3 * f, target, termination) : null
  const clockHarmonicLossDb = harmonic ? -db(harmonic.voltage ?? harmonic.s21) : null
  const ui = mode.rateMHz ? 1e-6 / mode.rateMHz : null
  const risePs = mode.edgePs?.[Number(stress)] ?? (cmos ? (stress ? 900 : 580) : Math.min(stress ? 325 : 230, ui * 1e12 * 0.30))
  const evaluateEye = ['nrz', 'cmos'].includes(mode.waveform)
  const recoverClock = candidate.protocol === 'usb3'
  const timing = { ui, risePs, eyeBandwidth: Math.min(24e9, 8 / ui), recoverClock, fixedPhase: !recoverClock, symmetricMask: true, plotData }
  const eye = evaluateEye ? makeEye(prepared, timing, target, termination) : null
  // With matched ends the passive reciprocal channel has the same S21 in both directions.
  const reverseEye = eye && candidate.protocol === 'usb2' ?
    (termination ? makeEye([...prepared].reverse(), { ...timing, plotData: false }, target, termination) : eye) : null
  const referenceEqualizedEye = eye && candidate.protocol === 'usb3' && mode.rateMHz === 5000 ?
    makeEye(prepared, { ...timing, eq: true, plotData: false }, target, termination) : null
  if (![loss, reflection, ...(clockHarmonicLossDb === null ? [] : [clockHarmonicLossDb]),
    ...[eye, reverseEye, referenceEqualizedEye].filter(Boolean).flatMap(item => [item.height, item.width])].every(Number.isFinite)) {
    throw new Error('通道仿真没有得到有限结果。')
  }
  return { prepared, loss, reflection, clockHarmonicLossDb, eye, reverseEye, referenceEqualizedEye,
    risePs: evaluateEye ? risePs : null, clockAmplitude: db(response.voltage ?? response.s21) }
}

function passesEye(eye) {
  return !eye || (eye.height >= 0.70 && eye.width >= 0.55)
}

function compactCase({ loss, reflection, clockHarmonicLossDb, eye, reverseEye, referenceEqualizedEye }) {
  const metrics = item => item ? { height: item.height, width: item.width } : null
  return { lossDb: loss, reflectionDb: reflection, clockHarmonicLossDb,
    eye: metrics(eye), reverseEye: metrics(reverseEye), referenceEqualizedEye: metrics(referenceEqualizedEye) }
}

function simulateChannel(layout, candidate, mode, plotData) {
  const differential = candidate.nets.length === 2
  const target = candidate.protocol === 'pcie' && candidate.role === 'clock' ? 100 : mode.targetOhms
  const channel = assemble(layout, differential, channelCases.stress, candidate)
  const typicalChannel = assemble(layout, differential, channelCases.typical, candidate)
  const stress = solveCase(channel, channelCases.stress, candidate, mode, target, plotData)
  const typical = solveCase(typicalChannel, channelCases.typical, candidate, mode, target, false)
  const { eye, loss, reflection, clockHarmonicLossDb, risePs } = stress
  const ground = returnCoverage(layout.spans)
  const known = channel.sections.filter(section => section.ohms !== null)
  const lengthInRange = known.filter(section => Math.abs(section.ohms - target) <= 0.15 * target)
    .reduce((total, section) => total + section.lengthMm, 0)
  const longest = known.reduce((best, item) => !best || item.lengthMm > best.lengthMm ? item : best, null)
  const vias = layout.joints.filter(joint => joint.via).map(joint => joint.via)
  const branchVias = layout.spans.flatMap(span => span.marks ?? [])
    .flatMap(mark => mark.branch?.lines ?? []).filter(line => line.via).map(line => line.via)
  const allVias = [...vias, ...branchVias]
  const series = layout.joints.filter(joint => joint.series).flatMap(joint => joint.series)
  const coverage = 1 - ground.openingMm / channel.lengthMm
  const groundThresholdMm = Math.min(0.5, 0.05 * channel.lengthMm)
  const unconfirmedReferences = new Map()
  for (const section of channel.sections.filter(item => item.ohms === null && item.lateralMm == null)) {
    const ref = section.reference || '未识别参考层'
    unconfirmedReferences.set(ref, (unconfirmedReferences.get(ref) ?? 0) + section.lengthMm)
  }
  const unconfirmedGround = [...unconfirmedReferences].map(([reference, lengthMm]) => ({ reference, lengthMm }))
  const skewUi = differential ? Math.abs(channel.skew) * 1e6 *
    (mode.waveform === 'clock' ? mode.frequencyMHz : mode.rateMHz) : null
  const limits = [
    [ground.unresolvedMm + ground.branchUnresolvedMm > groundThresholdMm,
      `主线 ${ground.unresolvedMm.toFixed(2)} mm、支线 ${ground.branchUnresolvedMm.toFixed(2)} mm 的开口在距走线 ${RETURN_SEARCH_MM} mm 内未找到可核对的地铜` +
      `（${unconfirmedGround.map(item => item.reference).join('、') || '支线参考层'}），超过 ${groundThresholdMm.toFixed(2)} mm 门限。`],
    [allVias.some(via => via.returnDistance === null && via.antipad === null),
      '有换层过孔缺少可核对的回流孔和避空。'],
    [layout.loading.length, '这些中途焊盘或器件缺少寄生模型：' + layout.loading.join('、') + '。'],
    [layout.joints.some(joint => joint.mismatched), '差分两侧串联器件数值不同，缺少模式转换模型。'],
    [layout.sharedSataWithoutEndpoint, 'USB/SATA 复用网络未接到可确认的 SATA 接口。'],
    [mode.highRate, '此高速档位需要收发器均衡和器件、过孔的详细模型。'],
    [mode.lanes > 1, `此档位需要 ${mode.lanes} 条数据通道，当前只复核了所选通道。`],
  ].filter(([applies]) => applies).map(([, reason]) => reason)
  const deviceLimit = layout.bridge && candidate.protocol === 'dphy' && mode.rateMHz > 1000
  const maskFailed = !passesEye(eye) || !passesEye(stress.reverseEye)
  const nominalPass = passesEye(typical.eye) && passesEye(typical.reverseEye)
  const equalizerPass = stress.referenceEqualizedEye && passesEye(stress.referenceEqualizedEye)
  const marginMissing = maskFailed || candidate.protocol === 'usb3' && loss > 3
  const marginal = marginMissing && (nominalPass && typical.loss <= 3 || equalizerPass)
  const lossExceeded = mode.waveform === 'clock' ?
    stress.clockAmplitude < -3 || !['dphy', 'rgmii'].includes(candidate.protocol) && clockHarmonicLossDb > 3 : loss > 3
  const skewExceeded = skewUi !== null && skewUi > (mode.waveform === 'clock' ? 0.05 : 0.10)
  const problems = [
    [deviceLimit, '端点 GM8775C 超过 1 Gb/s/通道上限。'],
    [lengthInRange < 0.8 * (channel.lengthMm - ground.openingMm), '已知截面超过 20% 长度偏离目标阻抗 ±15%。'],
    [skewExceeded, '差分线内的估算时延差超过初筛阈值。'],
    [loss > 3, '评估频点的板内插损大于 3 dB。'],
    [clockHarmonicLossDb !== null && clockHarmonicLossDb > 3, '时钟三次谐波衰减大于 3 dB。'],
    [maskFailed, '保守模型的归一化眼高或眼宽低于 70% 或 0.55 UI。'],
  ].filter(([applies]) => applies).map(([, reason]) => reason)
  const conditions = [...(layout.conditions ?? [])]
  if (allVias.some(via => via.incompleteClearance || via.antipad === null || via.returnDistance === null || via.returnDistance > 3)) {
    conditions.push('部分换层处避空不完整或最近回流过孔超过 3 mm，已按近似值计算，需核对这些换层的实际回流。')
  }
  const openBranchLengths = channel.loading.filter(load => load.pin).map(load => load.lengthMm)
  if (candidate.typeC && mode.id === 'high' && openBranchLengths.some(length => length > 2.5)) {
    conditions.push('最长 Type-C 开路支线为 ' + Math.max(...openBranchLengths).toFixed(2) +
      ' mm，超过 2.5 mm 布局参考值，需实测该插向的高速余量。')
  }
  if (layout.magnetics && mode.id === '10' && candidate.protocol === 'ethernet') {
    conditions.push('G2406S 资料列出 100/1000BASE-T。10BASE-T 需确认磁性器件和 PHY 支持。')
  }
  if (marginal) conditions.push(equalizerPass ?
    '5 Gb/s 参考均衡能恢复初筛眼图，需核对实际收发器均衡、ESD 电容及接收端余量。' :
    '典型模型达到门限，须确认实际保护器件、回流和端点参数接近典型模型，并验证眼图余量。')
  const decision = deviceLimit ? 'fails' : limits.length ? 'unknown' :
    skewExceeded || (lossExceeded || maskFailed) && !marginal ? 'fails' : conditions.length ? 'conditional' : 'works'
  const sweepStartMHz = Math.max(0.01, Math.min(10, mode.frequencyMHz / 10))
  const sweepEndMHz = 3 * mode.frequencyMHz
  const sweep = plotData ? Array.from({ length: 121 }, (_, i) => {
    const frequencyMHz = sweepStartMHz * (sweepEndMHz / sweepStartMHz) ** (i / 120)
    const sample = transfer(stress.prepared, frequencyMHz * 1e6, target)
    return { frequencyMHz, s21: db(sample.s21), s11: db(sample.s11) }
  }) : undefined
  return { decision, verdict: signalVerdicts[decision], mode, targetOhms: target,
    endpoints: layout.endpoints, lengthMm: channel.lengthMm, pLengthMm: layout.spans.reduce((sum, span) => sum + span.pLength, 0),
    nLengthMm: differential ? layout.spans.reduce((sum, span) => sum + span.nLength, 0) : null,
    viaCount: vias.length, vias, ...(branchVias.length ? { branchVias } : {}),
    series, delayPs: channel.delay * 1e12, skewPs: differential ? Math.abs(channel.skew) * 1e12 : null,
    lossDb: loss, reflectionDb: reflection, clockHarmonicLossDb, risePs,
    impedanceOhms: longest?.ohms ?? null, groundCoverage: coverage, unconfirmedGround, groundThresholdMm,
    returnPath: ground, loading: channel.loading, conditions, limits, problems,
    cases: { typical: { ...compactCase(typical), loading: typicalChannel.loading }, stress: compactCase(stress) },
    eye: eye ? { height: eye.height, width: eye.width, ...(plotData ? { traces: eye.traces } : {}) } : null,
    ...(plotData ? { sweep, sections: channel.sections, sweepStartMHz, sweepEndMHz } : {}),
  }
}

export function simulateSignal(layout, candidate, mode, plotData = true) {
  if (!layout.orientations) return simulateChannel(layout, candidate, mode, plotData)
  const outcomes = layout.orientations.map(({ orientation, layout: route, detail }) => {
    try {
      if (!route) throw new Error(detail)
      return { orientation, ...simulateChannel(route, candidate, mode, plotData) }
    } catch (error) {
      return { orientation, mode, decision: 'unknown', verdict: signalVerdicts.unknown,
        limits: [String(error?.message || error)], conditions: [], problems: [] }
    }
  })
  const severity = { works: 0, conditional: 1, unknown: 2, fails: 3 }
  const worstFirst = (a, b) => severity[b.decision] - severity[a.decision] ||
    Math.min(a.eye?.width ?? 1, a.cases?.stress.reverseEye?.width ?? 1) -
    Math.min(b.eye?.width ?? 1, b.cases?.stress.reverseEye?.width ?? 1) || b.lossDb - a.lossDb
  const ranked = [...outcomes].sort(worstFirst)
  const display = ranked.find(item => Number.isFinite(item.lengthMm)) ?? ranked[0]
  const { decision, verdict } = ranked[0]
  const orientations = outcomes.map(({ sweep, sections, eye, ...summary }) =>
    ({ ...summary, eye: eye ? { height: eye.height, width: eye.width } : null }))
  const alternate = outcomes.find(item => item !== display && item.sweep)
  const alternatePlot = alternate && {
    orientation: alternate.orientation, lengthMm: alternate.lengthMm, risePs: alternate.risePs, eye: alternate.eye,
    sections: alternate.sections, sweep: alternate.sweep, sweepStartMHz: alternate.sweepStartMHz,
    sweepEndMHz: alternate.sweepEndMHz, targetOhms: alternate.targetOhms,
  }
  return { ...display, decision, verdict, displayOrientation: display.orientation, orientations,
    ...(alternatePlot ? { alternatePlot } : {}) }
}
