import { readPcbSnapshot } from './pcb-board.mjs'

// Each matcher provides the P-side family, the polarity token to swap, and optional lane classification.
const pairRules = [
  [/^(?:USB[\w.]*[_-])(?:SS)?(?:TX|RX)\d*[_-]?(P)(?:\/SATA\d*_(?:TX|RX)\d*_?P)?$/i, 'usb3',
    name => name.replace(/P(?=\/|$)/gi, 'N')],
  [/^USB[\w.]*[_-](?:D)?(P)(?:(?:_|-)(?:PORT|CONN))?$/i, 'usb2',
    name => name.replace(/P(?=(?:[_-](?:PORT|CONN))?$)/i, 'M')],
  [/^USB[\w.]*?D\+$/i, 'usb2', name => name.slice(0, -1) + '-'],
  [/^SATA[\w.]*[_-](?:TX|RX)\d*[_-]?P$/i, 'sata', name => name.slice(0, -1) + 'N'],
  [/^(?:MIPI_)?(?:CSI|DSI)\w*?[_-](?:D|CLK|MC|CK|DATA)\d*[_-]?P\d*$/i, 'dphy',
    name => name.replace(/P(?=\d*$)/i, 'N'), /(?:CLK|MC|CK)\d*[_-]?P\d*$/i],
  [/^GM8775C_(?:D[0-3]|CLK)P$/i, 'dphy', name => name.slice(0, -1) + 'N', /CLKP$/i],
  [/^(?:\w+_)?LVDS\w*?[_-](?:CLK|Y|D|TX)\d*[_-]?P$/i, 'lvds',
    name => name.slice(0, -1) + 'N', /CLK\d*[_-]?P$/i],
  [/^(?:E?DP)\w*?[_-](?:TX_?)?(?:D|LANE|ML)?\d+[_-]?P$/i, 'dp', name => name.slice(0, -1) + 'N'],
  [/^PCI[_-]?E\w*?[_-](?:TX|RX|(?:REF)?CLK)\d*[_-]?P$/i, 'pcie',
    name => name.slice(0, -1) + 'N', /CLK\d*[_-]?P$/i],
  [/^(?:\w+_)?MDIP\d+(?:_\w+)?$/i, 'ethernet', name => name.replace(/MDIP(?=\d)/i, 'MDIN')],
  [/^(?:LAN|ETH|MDI)\w*[_-][A-D0-3]\+$/i, 'ethernet', name => name.slice(0, -1) + '-'],
]

const rgmiiRule = /^(?:PHY\d*|RGMII\d*|(?:G?MAC|ETH)\d*)[_-]([RT]X[_-]?(?:D[0-3]|EN|DV|CTL|C(?:LK)?))$/i

export function usb2TypeCPorts(components) {
  return components.flatMap(part => {
    if (!/TYPE[-_ ]?C|USB[-_ ]?C(?!ONN)/i.test(part.model)) return []
    const pins = new Map(part.pins.map(pin => [String(pin.number).toUpperCase(), pin.net]))
    const p = pins.get('A6'), n = pins.get('A7')
    return p && n && p !== n && p === pins.get('B6') && n === pins.get('B7') ?
      [{ ref: part.ref, nets: [p, n] }] : []
  })
}

export async function loadSignalNets(api) {
  const snapshot = await readPcbSnapshot(api)
  return { ...snapshot, candidates: classifySignals(snapshot.names, snapshot.components) }
}

export function classifySignals(names, components) {
  const byName = new Map(names.map(name => [name.toUpperCase(), name]))
  const endpoints = new Map(names.map(name => [name, new Set()]))
  const typeCPorts = usb2TypeCPorts(components).filter(({ nets }) => nets.every(net => endpoints.has(net)))
  const typeCNets = new Set(typeCPorts.flatMap(({ nets }) => nets))
  for (const part of components) for (const pin of part.pins) endpoints.get(pin.net)?.add(part.ref)
  const make = (protocol, p, n, role, shared) => {
    const nets = n ? [p, n] : [p]
    return { id: p, protocol, nets, role, shared,
      endpoints: [...new Set(nets.flatMap(net => [...endpoints.get(net)]))].sort(),
      reserved: nets.some(net => endpoints.get(net).size < 2) }
  }
  const candidates = []
  for (const name of names) {
    for (const [pattern, protocol, opposite, clock] of pairRules) {
      if (!pattern.test(name)) continue
      const negative = byName.get(opposite(name).toUpperCase())
      if (!negative || negative === name) continue
      if (protocol === 'usb2' && (typeCNets.has(name) || typeCNets.has(negative))) continue
      const shared = protocol === 'usb3' && /\/SATA/i.test(name)
      candidates.push(make(protocol, name, negative, clock?.test(name) ? 'clock' : 'data', shared))
      if (shared) candidates.push(make('sata', name, negative, 'data', true))
      break
    }
    const rgmii = rgmiiRule.exec(name)
    if (/^(?:PHY|RGMII|ETH)\d*[_-](?:MCLK|REF[_-]?CLK|CLK125)$/i.test(name)) {
      candidates.push(make('rgmii', name, null, 'reference', false))
    }
    if (rgmii) {
      const bus = rgmii[0].slice(0, -rgmii[1].length)
      // Generic PHY_TX/RX labels also occur on MII/RMII. Require a four-bit bus for PHY aliases.
      if (!/^PHY/i.test(bus) || names.some(net => net.toUpperCase() === (bus + rgmii[1][0] + 'XD3').toUpperCase())) {
        candidates.push(make('rgmii', name, null, /[RT]X[_-]?C(?:LK)?$/i.test(rgmii[1]) ? 'clock' : 'data', false))
      }
    }
  }
  for (const { ref, nets: [p, n] } of typeCPorts) {
    if (candidates.some(candidate => candidate.protocol === 'usb2' && candidate.nets[0] === p && candidate.nets[1] === n)) continue
    const unique = typeCPorts.filter(port => port.nets.includes(p) || port.nets.includes(n)).length === 1
    candidates.push({ ...make('usb2', p, n, 'data', false), ...(unique ? { typeC: ref } : {}) })
  }
  return candidates
}
