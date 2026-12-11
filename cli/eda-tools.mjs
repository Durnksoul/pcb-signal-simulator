import { loadHdmiPairs, readHdmiLayout } from '../src/hdmi-layout.mjs'
import { simulateHdmi } from '../src/hdmi-channel.mjs'
import { resolveHdmiMode, tmdsUnavailable } from '../src/hdmi-mode.mjs'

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
  const mode = resolveHdmiMode(args.mode)
  const scope = 'PCB-only HDMI TMDS screening, simulated, no hardware measurement'
  if (!mode.supported) return { board, mode, decision: 'unknown', channels: [], scope, detail: tmdsUnavailable }
  const lanes = args.lane === 'ALL' ? ['CLK', 'D0', 'D1', 'D2'] : [args.lane]
  const channels = []
  for (const lane of lanes) {
    const pair = candidates.find(item => item.lane === lane)
    if (!pair) {
      channels.push({ lane, decision: 'unknown', detail: 'No matching pair was identified.' })
      continue
    }
    try {
      const layout = await readHdmiLayout(api, snapshot, pair)
      const result = simulateHdmi(layout, pair.lane, mode)
      channels.push(summarizeChannel({ result, layout, pair }, args.plotData === true && lanes.length === 1))
    } catch (error) {
      channels.push({ lane, decision: 'unknown', detail: String(error?.message || error) })
    }
  }
  const decision = channels.some(channel => channel.decision === 'fails') ? 'fails' :
    channels.every(channel => channel.decision === 'works') ? 'works' : 'unknown'
  return { board, mode, decision, channels, scope }
}
