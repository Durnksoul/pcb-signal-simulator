import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSignal, identificationInput, identifySignals, loadSignalInventory, readIdentifiedSignals } from '../src/signal-identification.mjs'
import { simulateSignal } from '../src/signal-channel.mjs'
import { resolveSignalMode } from '../src/signal-modes.mjs'

const board = { uuid: 'fixture-board', parentProjectUuid: 'fixture-project' }
const components = {
  U1: { props: { Designator: 'U1', DeviceName: 'USB and display controller' }, pinInfoMap: {
    D1: { number: '1', net: 'USB2_HOST1_DP' }, D2: { number: '2', net: 'USB2_HOST1_DM' },
    A: { number: '3', net: 'BOARD_20' }, B: { number: '4', net: 'BOARD_21' },
    TX1: { number: '5', net: 'HDMITX0P' }, TX2: { number: '6', net: 'HDMITX0N' },
    PCI: { number: '7', net: 'PCIE_RXP' }, PCIN: { number: '8', net: 'PCIE_RXN' },
    VCC: { number: '9', net: 'VCC_3V3' },
  } },
  J1: { props: { Designator: 'J1', DeviceName: 'USB Type A' }, pinInfoMap: {
    D1: { number: '3', net: 'USB2_HOST1_DP' }, D2: { number: '2', net: 'USB2_HOST1_DM' },
  } },
  J2: { props: { Designator: 'J2', DeviceName: 'HDMI receptacle' }, pinInfoMap: {
    P: { number: '7', net: 'HDMITX0P' }, N: { number: '9', net: 'HDMITX0N' },
  } },
  J3: { props: { Designator: 'J3', DeviceName: 'MIPI CSI camera', Value: 'FPC' }, pinInfoMap: {
    P: { number: '2', name: 'CSI_D0_P', net: 'BOARD_20' }, N: { number: '3', name: 'CSI_D0_N', net: 'BOARD_21' },
  } },
}
const nets = [...new Set(Object.values(components).flatMap(part => Object.values(part.pinInfoMap).map(pin => pin.net)))]

function fixture() {
  return {
    dmt_Pcb: { getCurrentPcbInfo: async () => board },
    pcb_Net: { getAllNetsName: async () => nets, getNetlist: async () => JSON.stringify({ components }) },
    pcb_SelectControl: { getAllSelectedPrimitives: async () => [{ getState_Net: () => 'USB2_HOST1_DP' }] },
    pcb_PrimitiveLine: { getAll: async () => nets.filter(net => !net.startsWith('PCIE')).map(net => ({ getState_Net: () => net })) },
    pcb_PrimitiveArc: { getAll: async () => [] },
    sys_Storage: { getExtensionUserConfig: async () => undefined },
  }
}

test('model can identify USB, HDMI, and a camera pair with generic net names', async () => {
  const inventory = await loadSignalInventory(fixture())
  const { names, hints, input } = identificationInput(inventory)
  const id = name => names.indexOf(name) + 1
  const result = readIdentifiedSignals(inventory, names, hints, JSON.stringify({ signals: [
    ['usb2', id('USB2_HOST1_DP'), id('USB2_HOST1_DM'), 'data'],
    ['hdmi', id('HDMITX0P'), id('HDMITX0N'), 'data'],
    ['dphy', id('BOARD_20'), id('BOARD_21'), 'data'],
  ] }))
  assert.deepEqual(result.candidates.map(item => item.protocol), ['usb2', 'hdmi', 'dphy'])
  assert.equal(result.candidates[1].pair.connector, 'J2')
  assert.equal(result.candidates[1].pair.lane, 'D0')
  assert.equal(result.skipped, 0)
  assert.match(input, /CSI_D0_P/)
  assert.doesNotMatch(input, /PCIE_RX|VCC_3V3|fixture-board/)
})

test('the model cannot invent nets or mispair known USB nets', async () => {
  const inventory = await loadSignalInventory(fixture())
  const { names, hints } = identificationInput(inventory)
  const id = name => names.indexOf(name) + 1
  const result = readIdentifiedSignals(inventory, names, hints, JSON.stringify({ signals: [
    ['usb2', id('USB2_HOST1_DP'), id('BOARD_21'), 'data'],
    ['pcie', 100, 101, 'data'],
    ['usb2', id('USB2_HOST1_DM'), id('USB2_HOST1_DP'), 'data'],
  ] }))
  assert.deepEqual(result, { candidates: [], skipped: 3 })
  assert.throws(() => readIdentifiedSignals(inventory, names, hints, 'unstructured answer'), /无法|没有返回/)
})

test('manual entry remains usable without routes or a model', async () => {
  const api = fixture()
  api.pcb_PrimitiveArc.getAll = async () => { throw new Error('API unavailable') }
  const inventory = await loadSignalInventory(api)
  assert.ok(inventory.routingError)
  const manual = buildSignal(inventory, { protocol: 'pcie', p: 'PCIE_RXP', n: 'PCIE_RXN' }, 'manual')
  assert.equal(manual.reserved, true)
  assert.equal(manual.source, 'manual')
  const hdmi = buildSignal(inventory, { protocol: 'hdmi', p: 'HDMITX0P', n: 'HDMITX0N', connector: 'J2' }, 'manual')
  assert.equal(hdmi.pair.pPin, '7')
  assert.throws(() => buildSignal(inventory, { protocol: 'hdmi', p: 'HDMITX0P', n: 'HDMITX0N',
    connector: 'J3' }, 'manual'), /接口位号/)
})

test('selected remote formats send recognition to their own endpoints', async () => {
  const variants = [
    ['openai', '/chat/completions', { choices: [{ message: { content: '{"signals":[]}' } }] }],
    ['responses', '/responses', { output_text: '{"signals":[]}' }],
    ['claude', '/messages', { content: [{ type: 'text', text: '{"signals":[]}' }] }],
  ]
  for (const [provider, endpoint, reply] of variants) {
    const api = fixture()
    const inventory = await loadSignalInventory(api)
    api.sys_ClientUrl = { request: async (url, method, body, { headers }) => {
      assert.equal(url, 'https://model.example/v1' + endpoint)
      assert.equal(method, 'POST')
      assert.equal(JSON.parse(body).model, 'fixture-model')
      const credential = provider === 'claude' ? headers['x-api-key'] : headers.Authorization
      assert.match(credential, /fixture-key$/)
      return { ok: true, json: async () => reply }
    } }
    const detected = await identifySignals(api, inventory, { provider, base: 'https://model.example/v1',
      model: 'fixture-model' }, 'fixture-key')
    assert.deepEqual(detected, { candidates: [], skipped: 0, model: 'fixture-model' })
  }
})

test('blank API key uses loopback without contacting the configured remote host', async () => {
  const api = fixture()
  const inventory = await loadSignalInventory(api)
  const visited = []
  api.sys_ClientUrl = { request: async (url, method, body, { headers }) => {
    visited.push(url)
    assert.equal(new URL(url).hostname, '127.0.0.1')
    assert.equal(headers.Authorization, undefined)
    return { ok: true, json: async () => method === 'GET' ? { data: [
      { id: 'text-embedding-model' }, { id: 'my-local-model' },
    ] } :
      { choices: [{ message: { content: '{"signals":[]}' } }] } }
  } }
  const detected = await identifySignals(api, inventory, { provider: 'openai', base: 'https://model.example/v1', model: 'remote' }, '')
  assert.equal(detected.model, 'my-local-model')
  assert.equal(visited.length, 2)
})

test('screening reports the unconfirmed reference length and its decision threshold', () => {
  const section = { reference: 'POW3', height: 0.21, thickness: 0.035, er: 4.4 }
  const line = { section, width: 0.13, gap: 0.14 }
  const span = { layer: 2, section, length: 20, pLength: 20, nLength: 20, lines: [
    { ...line, length: 19, ground: true, ref: 'GND' },
    { ...line, length: 1, ground: false, ref: '' },
  ] }
  const layout = { spans: [span], joints: [], endpoints: [], loading: [] }
  const mode = resolveSignalMode('ethernet', '1000', 'data')
  const result = simulateSignal(layout, { protocol: 'ethernet', nets: ['LAN_A+', 'LAN_A-'] }, mode, false)
  assert.equal(result.decision, 'unknown')
  assert.equal(result.groundCoverage, 0.95)
  assert.equal(result.groundThresholdMm, 0.5)
  assert.deepEqual(result.unconfirmedGround, [{ reference: 'POW3', lengthMm: 1 }])
  assert.match(result.limits.join(' '), /1\.00 mm.*POW3.*0\.50 mm/)
})
