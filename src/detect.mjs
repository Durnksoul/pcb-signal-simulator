const usb = /(?:^|_)(?:USB(?:2_0|3_[012])?\d*|USBC\d*|USB_C\d*)(?:_|$)/
const ethernet = /(?:^|_)(?:ETH\d*|LAN\d*|RJ45|PHY)(?:_|$)/
const hdmi = /(?:^|_)HDMI\d*(?:_|$)/
const mdi = /(?:^|_)(?:MDI_?[0-3A-D]?|TRD_?[0-3A-D]|BI_D[A-D])(?:_|$)/
const tm = /(?:^|_)(?:TMDS|FRL)(?:_|$)/
const txRx = /(?:^|_)(?:SS_?)?(?:TX|RX)_?[0-4]?(?:_|$)/
const mdiTxRx = /(?:^|_)(?:TX|RX|TD|RD)_?[0-4]?(?:_|$)/
const singlePortPhy = /\b(?:LAN8720\w*|LAN8742\w*|DP83848\w*|DP83825\w*|RTL8201\w*|RTL8211\w*|KSZ8081\w*|KSZ9031\w*|W5500\w*|CH397\w*)\b/i

export const profiles = {
  USB2: { title: 'USB 2.0', ohms: 90 },
  USB_SS: { title: 'USB SuperSpeed', ohms: 90 },
  ETH_MDI: { title: '以太网 MDI', ohms: 100 },
  HDMI_TMDS: { title: 'HDMI TMDS', ohms: 100 },
  HDMI_FRL: { title: 'HDMI FRL', ohms: null },
  UNKNOWN: { title: '待确认', ohms: null },
}

function normalized(name) {
  return name.trim().toUpperCase().replace(/[\s./:]+/g, '_')
}

function polarity(name) {
  const net = normalized(name)
  let match = net.match(/^(.+?)[_-]?D(?:ATA)?[_-]?([PM])(?:_(.+))?$/)
  if (match && usb.test(net)) return [match[1].replace(/_$/, '') + '_D' + (match[3] ? '_' + match[3] : ''), match[2] === 'P', true]
  if (/^(?:DP|DM|D\+|D-)$/.test(net)) return ['D', net === 'DP' || net === 'D+', true]
  match = net.match(/^(.+?)(?:[_-](POS|NEG|PLUS|MINUS|P|N)|([+-]))(?:_(.+))?$/)
  if (!match) {
    match = net.match(/^(.*?(?:TX|RX|TD|RD|CLK|CK|MDI|TRD|DATA|FRL|BI_D)[_0-9A-D]*?)([PN])(?:_(.+))?$/)
      || net.match(/^(.*?(?:^|_)D_?[0-3])([PN])(?:_(.+))?$/)
    if (!match) return null
    return [match[1] + (match[3] ? '_' + match[3] : ''), match[2] === 'P', false]
  }
  return [match[1] + (match[4] ? '_' + match[4] : ''), /^(?:P|POS|PLUS|\+)$/.test(match[2] || match[3]), false]
}

function connectorKind(component) {
  if (!/^(?:J|CN|CON|X|P)\d/i.test(component.ref)) return null
  if (/HDMI/i.test(component.model)) return 'HDMI'
  if (/\b(?:RJ[- ]?45|8P8C|MAGJACK)\b/i.test(component.model)) return 'ETH'
  if (/USB|TYPE[ -]?C/i.test(component.model)) return 'USB'
  return null
}

function protocol(stem, component, usbData, fromPin) {
  if (hdmi.test(stem) || tm.test(stem) || (component?.kind === 'HDMI' && fromPin)) {
    if (/(?:^|_)(?:FRL|LANE)_?[0-3](?:_|$)/.test(stem)) return 'HDMI_FRL'
    if (/(?:^|_)(?:TMDS|CLK|CK|D(?:ATA)?_?[0-2]|TX_?[0-2]|RX_?[0-2])(?:_|$)/.test(stem)) return 'HDMI_TMDS'
  }
  if ((usb.test(stem) || (component?.kind === 'USB' && fromPin) || /(?:^|_)SS_?(?:TX|RX)/.test(stem))) {
    if (txRx.test(stem)) return 'USB_SS'
    if (usbData || /(?:^|_)D(?:_|$)/.test(stem)) return 'USB2'
  }
  if (mdi.test(stem) || ((ethernet.test(stem) || (fromPin && (component?.kind === 'ETH' || component?.phy))) && mdiTxRx.test(stem))) return 'ETH_MDI'
  return 'UNKNOWN'
}

function namedPort(stem, profile, numberedUsb) {
  const family = profile.startsWith('USB') ? 'USB' : profile.startsWith('ETH') ? '(?:ETH|LAN)' : 'HDMI'
  const match = stem.match(new RegExp('(?:^|_)(' + family + ')(?:_PORT_?|_?)([0-9]+)(?:_|$)'))
  if (!match) return ''
  if (match[1] === 'USB' && /^[23]$/.test(match[2]) && !numberedUsb && !match[0].includes('PORT')) return ''
  return (profile === 'ETH_MDI' ? 'ETH' : match[1]) + match[2]
}

function classify(evidence, connected, numberedUsb) {
  const known = [...new Set(evidence.map(entry => entry.profile).filter(value => value !== 'UNKNOWN'))]
  if (known.length !== 1) return { profile: 'UNKNOWN', className: '' }
  const profile = known[0]
  const prefix = profile.split('_')[0].replace('USB2', 'USB')
  const suffix = profile === 'USB2' ? 'USB2' : profile.split('_')[1]
  const ports = [...connected].filter(component => component.kind === prefix)
  const names = [...new Set(evidence.map(({ stem }) => namedPort(stem, profile, numberedUsb)).filter(Boolean))]
  const phys = [...connected].filter(component => component.phy)
  if (ports.length > 1 || names.length > 1 || (profile === 'ETH_MDI' && !ports.length && !names.length && phys.length > 1)) return { profile, className: '' }
  let group = names[0] || (ports.length === 1 ? prefix + '_' + ports[0].ref : '')
  if (!group && profile === 'ETH_MDI' && phys.length === 1) group = 'ETH_' + phys[0].ref
  return { profile, className: group ? group + '_' + suffix : '' }
}

export function parseNetlist(raw, liveNames) {
  const data = JSON.parse(String(raw).replace(/^\uFEFF/, ''))
  const components = data?.components || data?.component
  if (!components || typeof components !== 'object') throw new Error('网表中没有可读取的器件连接')
  const names = new Set(liveNames)
  return Object.entries(components).map(([id, item]) => {
    const props = item.props || {}
    const ref = props.Designator || id
    const model = [props.DeviceName, props.FootprintName, props.Name, props.Value, props['Manufacturer Part']].filter(Boolean).join(' ')
    const pins = Object.values(item.pinInfoMap || {}).filter(pin => names.has(pin.net))
    const component = { ref, model, pins, phy: singlePortPhy.test(model) }
    return { ...component, kind: connectorKind(component) }
  })
}

export function detectPairs(names, components, existingPairs) {
  const netSet = new Set(names)
  const numberedUsb = names.some(name => /(?:^|_)USB(?:1|[4-9]|[0-9]{2,})(?:_|$)/.test(normalized(name)))
  const knownNets = new Map(existingPairs.flatMap(pair => [[pair.positiveNet, pair], [pair.negativeNet, pair]]))
  const endpoints = new Map()
  const pairs = new Map()
  const keyFor = (p, n) => JSON.stringify([p, n])

  function add(p, n, stem, reason, profile) {
    if (p === n) return
    const key = keyFor(p, n)
    if (!pairs.has(key)) pairs.set(key, { key, p, n, evidence: [] })
    pairs.get(key).evidence.push({ stem, reason, profile })
  }

  function pairLabels(labels, component) {
    const groups = new Map()
    for (const { label, net } of labels) {
      if (typeof label !== 'string') continue
      const parsed = polarity(label)
      if (!parsed) continue
      const [stem, positive, usbData] = parsed
      if (!groups.has(stem)) groups.set(stem, [new Map(), new Map(), usbData])
      groups.get(stem)[positive ? 0 : 1].set(net, label)
    }
    for (const [stem, [positive, negative, usbData]] of groups) {
      if (positive.size !== 1 || negative.size !== 1) continue
      const [[p, pLabel]] = positive
      const [[n, nLabel]] = negative
      const profile = protocol(stem, component, usbData, Boolean(component))
      add(p, n, stem, component ? component.ref + ' 引脚 ' + pLabel + ' / ' + nLabel : '网络名', profile)
    }
  }

  pairLabels(names.map(net => ({ label: net, net })))
  for (const component of components) {
    for (const pin of component.pins) {
      if (!endpoints.has(pin.net)) endpoints.set(pin.net, new Set())
      endpoints.get(pin.net).add(component)
    }
    pairLabels(component.pins.map(pin => ({ label: pin.name, net: pin.net })), component)
  }
  for (const pair of existingPairs) {
    if (netSet.has(pair.positiveNet) && netSet.has(pair.negativeNet)) {
      const parsed = polarity(pair.positiveNet)
      const stem = parsed?.[0] || normalized(pair.name)
      add(pair.positiveNet, pair.negativeNet, stem, '已有差分对 ' + pair.name, protocol(stem, null, parsed?.[2]))
    }
  }

  const viable = [...pairs.values()].filter(({ p, n }) => {
    const existing = knownNets.get(p) || knownNets.get(n)
    return !existing || (existing.positiveNet === p && existing.negativeNet === n)
  })
  const uses = new Map()
  for (const { p, n } of viable) {
    for (const net of [p, n]) uses.set(net, (uses.get(net) || 0) + 1)
  }
  return viable.map(({ key, p, n, evidence }) => {
    const connected = [...(endpoints.get(p) || [])].filter(component => endpoints.get(n)?.has(component))
    // A known connector or single-port PHY can disambiguate TX/RX or DP/DM network names.
    const nameEvidence = evidence.filter(entry => entry.reason === '网络名')
    for (const entry of nameEvidence) {
      for (const component of connected) {
        if (!component.kind && !component.phy) continue
        const profile = protocol(entry.stem, component, entry.stem === 'D', true)
        if (profile !== 'UNKNOWN') evidence.push({ stem: entry.stem, profile, reason: component.ref + ' 端点' })
      }
    }
    const group = classify(evidence, connected, numberedUsb)
    const ambiguous = uses.get(p) > 1 || uses.get(n) > 1
    return {
      key, p, n, ...group,
      selected: Boolean(group.className && !ambiguous),
      reason: [...new Set([
        ...evidence.map(entry => entry.reason),
        ...connected.filter(component => component.kind || component.phy).map(component => component.ref + ' ' + component.model),
        ...(ambiguous ? ['同一网络存在多个配对候选'] : []),
      ])].join('，'),
    }
  }).sort((a, b) => Number(b.selected) - Number(a.selected) || a.className.localeCompare(b.className) || a.p.localeCompare(b.p))
}
