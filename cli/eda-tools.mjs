import { loadHdmiPairs, readBoardGeometry, readHdmiLayout } from '../src/hdmi-layout.mjs'
import { simulateHdmi } from '../src/hdmi-channel.mjs'
import { hdmiComparisonModes, hdmiPortDecision, resolveHdmiMode, tmdsUnavailable } from '../src/hdmi-mode.mjs'
import { loadSignalNets } from '../src/signal-nets.mjs'
import { readSignalLayout } from '../src/signal-layout.mjs'
import { resolveSignalMode, signalModes, signalProtocols } from '../src/signal-modes.mjs'
import { signalVerdicts, simulateSignal } from '../src/signal-channel.mjs'
import { loadSignalInventory, identificationInput } from '../src/signal-identification.mjs'

function summarizeChannel({ result, layout, pair }, plotData) {
  const cases = Object.fromEntries(Object.entries(result.cases).map(([name, value]) => [name, {
    lengthMm: value.length,
    nyquistLossDb: value.loss,
    nyquistReflectionDb: value.s11,
    upperLossDb: value.upperLoss,
    loss3GHzDb: value.loss3,
    clockLossDb: value.clockLoss,
    ...(result.mode.nyquistMHz === 742.5 ? { loss742MHzDb: value.loss, reflection742MHzDb: value.s11 } : {}),
    ...(result.mode.clockMHz === 148.5 ? { clockLoss148MHzDb: value.clockLoss } : {}),
    eyeHeight: value.eye?.height,
    eyeWidthUi: value.eye?.width,
  }]))
  const sections = result.cases.typical.order.filter(section => Number.isFinite(section.ohms))
  const longest = sections.reduce((best, section) => (!best || section.length > best.length ? section : best), null)
  return {
    lane: pair.lane, connector: pair.connector, source: layout.source, p: pair.p, n: pair.n,
    decision: result.decision, verdict: result.verdict, upperLossMHz: result.upperLossMHz, cases,
    referencedSpans: result.summary,
    returnPath: result.coverage, loading: result.loading, conditions: result.conditions, limits: result.limits,
    layerChangesPerTrace: layout.vias.length,
    longestImpedanceSection: longest ? { lengthMm: longest.length, ohms: longest.ohms, layer: longest.layer } : null,
    ...(plotData ? { plotData: {
      stressSweep: result.cases.stress.sweep,
      stressEye: result.cases.stress.eye?.traces.filter((_, i) => i % 5 === 0),
      impedance: sections.map(section => ({ startMm: section.from, lengthMm: section.length, ohms: section.ohms })),
    } } : {}),
  }
}

// Runs inside an official EDA CLI session and dispatches fixed read-only operations.
export async function run(api, args) {
  if (args.operation === 'inventory') {
    const snapshot = await loadSignalInventory(api)
    if (snapshot.routingError) throw new Error(snapshot.routingError)
    const input = identificationInput(snapshot)
    return { board: { id: snapshot.board.uuid, name: snapshot.board.name }, selected: snapshot.selected,
      routedNetworkCount: input.names.length, ...JSON.parse(input.input) }
  }
  if (args.operation === 'signals' || args.operation === 'analyze-signal') return runSignal(api, args)
  const snapshot = await loadHdmiPairs(api)
  const board = { name: snapshot.board.name, id: snapshot.board.uuid }
  if (args.operation === 'pairs') return { board, pairs: snapshot.pairs }
  if (args.operation !== 'analyze') throw new Error('Unknown PCB operation.')
  if (typeof args.connector !== 'string' || !args.connector.trim() ||
      !['CLK', 'D0', 'D1', 'D2', 'ALL'].includes(args.lane)) {
    throw new Error('Pass a connector from the pairs operation and a lane of CLK, D0, D1, D2 or ALL.')
  }
  const candidates = snapshot.pairs.filter(pair => pair.connector === args.connector)
  if (!candidates.length) throw new Error(`No HDMI connector ${args.connector} was found on the active PCB.`)
  const modes = args.mode === 'ALL' ? hdmiComparisonModes() : [resolveHdmiMode(args.mode)]
  const scope = 'PCB-only HDMI TMDS screening, simulated, no hardware measurement'
  const lanes = args.lane === 'ALL' ? ['CLK', 'D0', 'D1', 'D2'] : [args.lane]
  let geometry
  const ready = modes.some(mode => mode.supported) ? await Promise.all(lanes.map(async lane => {
    const pair = candidates.find(item => item.lane === lane)
    if (!pair) return { lane, detail: 'No matching pair was identified.' }
    try {
      geometry ??= readBoardGeometry(api)
      const layout = await readHdmiLayout(api, snapshot, pair, geometry)
      return { lane, pair, layout }
    } catch (error) {
      return { lane, detail: String(error?.message || error) }
    }
  })) : []
  const results = modes.map(mode => {
    if (!mode.supported) return { mode, decision: 'unknown', verdict: 'TMDS 预计不能用', channels: [], detail: tmdsUnavailable }
    const plotData = args.plotData === true && lanes.length === 1 && args.mode !== 'ALL'
    const channels = ready.map(({ lane, pair, layout, detail }) => {
      try {
        if (!layout) throw new Error(detail)
        const result = simulateHdmi(layout, lane, mode, plotData)
        return summarizeChannel({ result, layout, pair }, plotData)
      } catch (error) { return { lane, decision: 'unknown', detail: String(error?.message || error) } }
    })
    const decision = channels.length === 1 ? channels[0].decision : hdmiPortDecision(channels)
    return { mode, decision, channels, verdict: signalVerdicts[decision] }
  })
  return { board, scope, ...(args.mode === 'ALL' ? { modes: results } : results[0]) }
}

async function runSignal(api, args) {
  const snapshot = await loadSignalNets(api)
  const board = { name: snapshot.board.name, id: snapshot.board.uuid }
  const scope = 'PCB-only, per-route signal-integrity screening, simulated, no compliance or hardware validation'
  if (args.operation === 'signals') {
    if (args.protocol !== undefined && !Object.hasOwn(signalProtocols, args.protocol)) throw new Error('Unknown protocol.')
    return { board, candidates: snapshot.candidates.filter(item => !args.protocol || args.protocol === item.protocol),
      selected: snapshot.selected, protocols: signalProtocols }
  }
  const candidate = snapshot.candidates.find(item => item.protocol === args.protocol && item.id === args.signal)
  if (!candidate) throw new Error('Pass the protocol and signal (candidate id) returned by the signals operation.')
  const modes = args.mode === 'ALL' ? signalModes(candidate.protocol, candidate.role).map(item =>
    resolveSignalMode(candidate.protocol, item.id, candidate.role)) : [resolveSignalMode(candidate.protocol, args.mode, candidate.role)]
  let layout, layoutError
  try {
    layout = await readSignalLayout(api, snapshot, candidate)
  } catch (error) { layoutError = error }
  const results = modes.map(mode => {
    try {
      if (layoutError) throw layoutError
      return simulateSignal(layout, candidate, mode, args.plotData === true && args.mode !== 'ALL')
    } catch (error) { return { mode, decision: 'unknown', verdict: signalVerdicts.unknown,
      detail: String(error?.message || error) }
    }
  })
  return { board, candidate, scope, ...(args.mode === 'ALL' ? { modes: results } : results[0]) }
}
