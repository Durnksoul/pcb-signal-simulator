import test from 'node:test'
import assert from 'node:assert/strict'
import { channelCases, localizedLoads, returnCoverage } from '../src/channel-discontinuities.mjs'
import { esdModel, routeConditions } from '../src/signal-components.mjs'
import { collectSpanMarks, readCopperPath } from '../src/signal-route.mjs'
import { sampleSpan } from '../src/hdmi-layout.mjs'
import { hdmiPortDecision } from '../src/hdmi-mode.mjs'
import { prepare, transfer } from '../src/hdmi-channel.mjs'
import { resolveSignalMode } from '../src/signal-modes.mjs'
import { simulateSignal } from '../src/signal-channel.mjs'

const section = { reference: 'GND2', height: 0.21, thickness: 0.035, er: 4.4 }
const line = (layer, a, b) => ({ layer, a, b, width: 4 })
const pad = (parentId, layerId, x, y) => ({
  parentId, layerId, num: '1', center: { x, y }, defaultPadShapeAspect: ['RECT', 12, 16, 0],
})

test('copper joins off-center pads, via annuli and a loaded physical stub', () => {
  const side = { net: 'RX', lines: [line(1, [0, 0], [100, 0]), line(2, [102, 0], [200, 0]),
    line(2, [150, 0], [150, 20])], vias: [{ point: [100, 0], d: 16, hole: 8 }],
    pads: [pad('source', 1, -3, 0), pad('sink', 2, 203, 0), pad('resistor', 2, 150, 20)] }
  const parts = new Map([['R1', { ref: 'R1', value: '4.7k', pins: [{ net: 'RX', number: '1' }, { net: 'GND', number: '2' }] }]])
  const route = readCopperPath(side, { source: 'U1', sink: 'CN1', resistor: 'R1' }, parts)
  assert.deepEqual(route.terminals.map(item => item.ref), ['U1', 'CN1'])
  assert.equal(route.steps.filter(step => step.via).length, 1)
  assert.equal(route.steps.filter(step => step.a).reduce((sum, step) => sum + step.length, 0), 200)
  const block = route.steps.slice(2)
  const span = { ...sampleSpan([block], section, []), section }
  const marks = collectSpanMarks([block], span, [], sampleSpan)
  assert.equal(marks.length, 1)
  assert.equal(marks[0].ref, 'R1')
  assert.equal(marks[0].branch.length, 0.508)
  assert.equal(marks[0].load.value, 4700)
})

test('coincident copper within tolerance is a shared trace and does not create a false loop', () => {
  const side = { net: 'MDI', lines: [line(1, [0, 0], [30, 0]), line(1, [30, 0], [60, 0]),
    line(1, [30, 0], [33, 0.005])], vias: [], pads: [pad('source', 1, 0, 0), pad('sink', 1, 60, 0)] }
  const route = readCopperPath(side, { source: 'U1', sink: 'L1' }, new Map())
  assert.equal(route.steps.length, 3)
  assert.ok(route.steps.every(step => !step.startMarks.length && !step.endMarks.length))
})

test('the Type-C unused pin is an open stub in either orientation, including its through via', () => {
  const side = { net: 'D+', lines: [line(1, [0, 0], [100, 0]), line(1, [100, 0], [150, 0]),
    line(2, [100, 0], [140, 0])], vias: [{ point: [100, 0], d: 16, hole: 8 }],
    pads: [pad('source', 1, 0, 0), { ...pad('sink', 1, 150, 0), num: 'A6' },
      { ...pad('sink', 2, 140, 0), num: 'B6' }] }
  const refs = { source: 'M1', sink: 'USB6' }
  const parts = new Map()
  const a = readCopperPath(side, refs, parts, { ref: 'USB6', pin: 'A6', openPin: 'B6' })
  const b = readCopperPath(side, refs, parts, { ref: 'USB6', pin: 'B6', openPin: 'A6' })
  const [aStub] = a.steps[0].endMarks
  const [bStub] = b.steps[0].endMarks
  assert.deepEqual(a.terminals.map(item => item.pin), ['1', 'A6'])
  assert.deepEqual(b.terminals.map(item => item.pin), ['1', 'B6'])
  assert.equal(aStub.pin, 'B6')
  assert.equal(bStub.pin, 'A6')
  assert.equal(aStub.lines[0].via, side.vias[0])
  assert.equal(bStub.lines.length, 1)
  assert.equal(b.steps[1].via, side.vias[0])
  assert.throws(() => readCopperPath({ ...side, pads: side.pads.slice(0, 2) }, refs, parts,
    { ref: 'USB6', pin: 'A6', openPin: 'B6' }), /悬空焊盘/)

  const trace = { section, width: 0.15, length: 1, ground: true }
  const via = { section, via: { spacing: null, d: 0.4, hole: 0.2, antipad: 0.64, returnDistance: 1 } }
  const scenario = channelCases.stress
  const modeled = lines => localizedLoads({ marks: [{ ...aStub, leg: 0, at: 0, branch: { length: 1, lines } }] },
    true, true, { height: 1.6, scenario })[0]
  const withVia = modeled([via, trace])
  const withoutVia = modeled([trace])
  assert.equal(withVia.viaCount, 1)
  assert.equal(withVia.pin, 'B6')
  assert.deepEqual(withVia.part.lines.map(item => item.type), ['C', 'L', 'C', 'line'])
  assert.notDeepEqual(transfer(prepare([withVia.part], scenario), 2e9, 90).s21,
    transfer(prepare([withoutVia.part], scenario), 2e9, 90).s21)
})

test('a measured USB Type-C orientation cannot hide an unresolved opposite orientation', () => {
  const line = { section, width: 0.15, gap: 0.14, length: 10, ground: true }
  const route = { spans: [{ section, length: 10, pLength: 10, nLength: 10, lines: [line] }],
    joints: [], endpoints: [], loading: [] }
  const result = simulateSignal({ orientations: [{ orientation: 'A', layout: route },
    { orientation: 'B', detail: '缺少 B 组焊盘' }] },
    { protocol: 'usb2', nets: ['D+', 'D-'], typeC: 'USB6' }, resolveSignalMode('usb2', 'high', 'data'), true)
  assert.equal(result.decision, 'unknown')
  assert.equal(result.displayOrientation, 'A')
  assert.ok(result.eye.traces.length)
  assert.deepEqual(result.orientations.map(item => item.decision), ['works', 'unknown'])
  assert.deepEqual(result.orientations[1].limits, ['缺少 B 组焊盘'])
})

test('flow-through ESD pads on both legs contribute one paired capacitance', () => {
  const esd = esdModel({ partNumber: 'C907837' })
  const span = { marks: [[7, 0], [7, 1], [7.85, 0], [7.85, 1]]
    .map(([at, leg]) => ({ at, leg, ref: 'D1', branch: null, esd })) }
  const typical = localizedLoads(span, true, false)
  const stress = localizedLoads(span, true, true)
  assert.equal(typical.length, 1)
  assert.equal(typical[0].capacitancePf, 0.35)
  assert.equal(stress[0].capacitancePf, 0.75)
  assert.ok(Math.hypot(...transfer([stress[0].part], 5e9, 90).s21) <
    Math.hypot(...transfer([typical[0].part], 5e9, 90).s21))
})

test('local openings participate in the channel while missing nearby reference triggers an unknown verdict', () => {
  const mode = resolveSignalMode('ethernet', '1000', 'data')
  const candidate = { protocol: 'ethernet', nets: ['LAN_P', 'LAN_N'], role: 'data' }
  const lines = [
    { section, width: 0.15, gap: 0.14, length: 10, ground: true, lateral: 0, ref: 'GND' },
    { section, width: 0.15, gap: 0.14, length: 2, ground: false, lateral: 0.55 },
  ]
  const span = { section, length: 12, pLength: 12, nLength: 12, lines }
  const layout = { spans: [span], joints: [], endpoints: [], loading: [] }
  assert.equal(returnCoverage(layout.spans).openingMm, 2)
  assert.equal(simulateSignal(layout, candidate, mode, false).decision, 'works')
  lines[1].lateral = null
  assert.equal(simulateSignal(layout, candidate, mode, false).decision, 'unknown')
})

test('RGMII finds a PHY delay strap through the series resistor and does not assume firmware state', () => {
  const parts = new Map([
    ['U1', { ref: 'U1', model: 'RTL8211F-CG', pins: [{ net: 'RX_D1', number: '25' }] }],
    ['R1', { ref: 'R1', value: '22Ω', pins: [{ net: 'RX_D1', number: '1' }, { net: 'RXD1', number: '2' }] }],
    ['R2', { ref: 'R2', value: '4.7k', pins: [{ net: 'RXD1', number: '1' }, { net: 'GND', number: '2' }] }],
  ])
  const { conditions } = routeConditions({ protocol: 'rgmii', id: 'PHY_RXCLK', role: 'clock' }, ['U1', 'CN1'], parts)
  assert.match(conditions[0], /RXDLY.*下拉.*固件.*1\.5–2 ns/)
  assert.equal(hdmiPortDecision(['works', 'works', 'works', 'conditional'].map(decision => ({ decision }))), 'conditional')
})
