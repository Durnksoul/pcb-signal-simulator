export const isSupply = net => /^(?:GND|VSS|AGND|DGND|PGND|VCC|VDD|AVDD|DVDD|[+]\d|\d+V\d)(?:$|[\d_+.-])/i.test(net ?? '')
export const isGroundNet = net => /^(?:GND|VSS|AGND|DGND|PGND)(?:$|_)/i.test(net ?? '')

export function seriesValue(part) {
  const value = String(part?.value ?? '').trim().replace(/\s/g, '')
  if (/^R\d+$/i.test(part?.ref)) {
    const m = /^(\d+(?:\.\d+)?)([kM]?)(?:Ω|ohm|R)?$/i.exec(value)
    if (m) return { type: 'R', value: Number(m[1]) * ({ k: 1e3, m: 1e6 }[m[2].toLowerCase()] ?? 1) }
  }
  if (/^C\d+$/i.test(part?.ref)) {
    const m = /^(\d+(?:\.\d+)?)([pnuµμm])F$/i.exec(value)
    if (m && Number(m[1]) > 0) return { type: 'Cs', value: Number(m[1]) * ({ p: 1e-12, n: 1e-9, u: 1e-6, 'µ': 1e-6, 'μ': 1e-6, m: 1e-3 }[m[2].toLowerCase()]) }
  }
  return null
}

export function shuntPart(part, net, pin) {
  if (part?.pins.length !== 2 || !part.pins.some(item => item.net === net && String(item.number) === pin)) return null
  const rail = part.pins.find(item => String(item.number) !== pin)?.net
  const value = seriesValue(part)
  return isSupply(rail) && value ? { ...value, rail } : null
}

// Capacitances are in pF; the conservative values are sensitivity assumptions.
const esdModels = [
  { pattern: /C907837|\bRCLAMP0524P\b/i, name: 'RCLAMP0524P', paired: true, pf: [0.35, 0.75], legPf: [0.6, 0.8], nh: [0.25, 0.75] },
  { pattern: /C316049|\b0402ESDA-05N\b/i, name: '0402ESDA-05N', pf: [1.5, 2.5], nh: [0.35, 0.85] },
  { pattern: /\bESD5344D\b/i, name: 'ESD5344D', pf: [0.4, 0.5], nh: [0.25, 0.75] },
]
export const esdModel = part => esdModels.find(item => item.pattern.test([part?.partNumber, part?.model].filter(Boolean).join(' ')))

export function routeConditions(candidate, endpoints, parts) {
  const conditions = []
  const endpointParts = endpoints.map(ref => parts.get(ref))
  const models = endpointParts.map(part => part?.model ?? '').join(' ')
  if (candidate.protocol === 'rgmii' && candidate.role !== 'reference') {
    const direction = /(?:^|[_-])TX/i.test(candidate.id) ? 'TX' : /(?:^|[_-])RX/i.test(candidate.id) ? 'RX' : ''
    const phy = endpointParts.find(part => /RTL8211F/i.test(part?.model ?? ''))
    let strap
    if (phy && direction) {
      const number = direction === 'TX' ? '24' : '25'
      const bias = strapBias(parts, phy.pins.find(pin => String(pin.number) === number)?.net)
      if (bias) strap = `${phy.ref} ${direction}DLY 的硬件绑带${isGroundNet(bias.rail) ? '下拉（默认关闭）' : '上拉（默认开启）'}，经 ${bias.refs.join('、')}。`
    }
    conditions.push(`${strap ?? 'PHY/MAC 的实际延时未确认。'}${direction || '该方向'}需核对固件和 PHY 寄存器，在时钟与数据间提供约 1.5–2 ns 相位差，并核对整组 setup/hold。两端同时加延时也需检查。`)
  }
  if (candidate.protocol === 'dphy') {
    if (/GM8775C/i.test(models)) conditions.push('GM8775C 档位上限为 1 Gb/s/通道。')
    conditions.push('端点须支持该档位，整组时钟与数据须满足 HS 时序。')
  }
  if (candidate.protocol === 'lvds') conditions.push('屏和发送端须支持这一像素时钟、7:1 映射及链路数。')
  if (candidate.protocol === 'ethernet') conditions.push('当前结果仅覆盖这个端点间的 PCB 铜段。整口需核对另侧铜段、磁性器件和网线的规格。')
  if (candidate.protocol === 'rgmii' && candidate.role === 'reference') conditions.push('核对 PHY 时钟输出、接收端频率及端接设置。')
  return { conditions, bridge: /GM8775C/i.test(models), magnetics: /G2406S/i.test(models) }
}

function strapBias(parts, initialNet) {
  const visited = new Set([initialNet])
  const pending = initialNet ? [{ net: initialNet, refs: [] }] : []
  const biases = []
  while (pending.length) {
    const { net, refs } = pending.shift()
    for (const part of parts.values()) {
      if (part.pins.length !== 2 || !part.pins.some(pin => pin.net === net)) continue
      const other = part.pins.find(pin => pin.net !== net)?.net
      const model = seriesValue(part)
      if (!other || model?.type !== 'R') continue
      if (isSupply(other) && model.value >= 1000 && model.value <= 100000) biases.push({ rail: other, refs: [...refs, part.ref] })
      if (model.value <= 100 && !isSupply(other) && refs.length < 2 && !visited.has(other)) {
        visited.add(other)
        pending.push({ net: other, refs: [...refs, part.ref] })
      }
    }
  }
  return biases.length === 1 ? biases[0] : null
}
