import { parseNetlist } from './detect.mjs'
import { currentBoard, readNames } from './pcb.mjs'

const milToMm = 0.0254
const outerLayers = [1, 2]
export const layerName = id => ({ 1: '顶层', 2: '底层' })[id] || `图层 ${id}`

export async function loadImpedanceBoard(api) {
  const board = await currentBoard(api)
  const names = await readNames(api)
  await currentBoard(api, board)
  return { board, names }
}

async function readNet(api, net) {
  const lineApi = api.pcb_PrimitiveLine
  if (typeof lineApi?.getAll !== 'function') throw new Error('当前 EDA 版本无法按网络读取直线走线。')
  const rawLines = await lineApi.getAll(net)
  if (!Array.isArray(rawLines)) throw new Error(`无法读取 ${net} 的走线。`)
  const lines = rawLines.map(line => {
    const layer = line.getState_Layer?.()
    const width = line.getState_LineWidth?.()
    const startX = line.getState_StartX?.()
    const startY = line.getState_StartY?.()
    const endX = line.getState_EndX?.()
    const endY = line.getState_EndY?.()
    if (line.getState_Net?.() !== net || !Number.isInteger(layer) || width <= 0 ||
        ![width, startX, startY, endX, endY].every(Number.isFinite)) {
      throw new Error(`EDA 返回了无法识别的 ${net} 走线数据。`)
    }
    const length = Math.hypot(endX - startX, endY - startY) * milToMm
    return { layer, width: width * milToMm, x: startX * milToMm, y: startY * milToMm,
      endX: endX * milToMm, endY: endY * milToMm, length }
  }).filter(line => line.length > 0)

  let excluded = null
  try {
    const types = ['Arc', 'Polyline', 'Via', 'Pad', 'ComponentPad']
    const primitives = await api.pcb_Net.getAllPrimitivesByNet(net, types)
    if (Array.isArray(primitives) && primitives.every(item => types.includes(item?.pcbItemPrimitiveType))) {
      excluded = Object.fromEntries(types.map(type => [type, 0]))
      for (const item of primitives) excluded[item.pcbItemPrimitiveType]++
    }
  } catch {
    // Straight trace input remains usable when this optional API is unavailable.
  }
  return { net, lines, excluded, endpoints: [] }
}

export async function readImpedanceGeometry(api, snapshot, selected) {
  if (selected.length < 1 || selected.length > 2 || new Set(selected).size !== selected.length ||
      selected.some(net => !snapshot.names.includes(net))) throw new Error('请选择有效且不同的 PCB 网络。')
  await currentBoard(api, snapshot.board)
  const networks = []
  for (const net of selected) networks.push(await readNet(api, net))
  try {
    const components = parseNetlist(await api.pcb_Net.getNetlist('JLCEDA'), selected)
    for (const network of networks) {
      network.endpoints = components.flatMap(({ ref, pins }) => pins.filter(pin => pin.net === network.net)
        .map(pin => [ref, pin.number ?? pin.pinNumber, pin.name].filter(value => value != null && value !== '').join(' ')))
    }
  } catch {
    // A missing netlist leaves endpoint verification to the schematic.
  }
  let stackup
  try {
    stackup = await api.pcb_Layer.getStackup()
  } catch {
    // The user can supply the actual manufacturing stackup instead.
  }
  await currentBoard(api, snapshot.board)
  const layers = outerLayers.filter(layer => networks.every(network => network.lines.some(line => line.layer === layer)))
  return { networks, layers, stackup, capturedAt: new Date() }
}

export function readSection(stackup, layer) {
  const rows = stackup?.layers
  const units = { mm: 1, mil: milToMm, um: 0.001, 'μm': 0.001, 'µm': 0.001, in: 25.4, inch: 25.4 }
  const scale = units[String(stackup?.unit).trim().toLowerCase()]
  if (!Array.isArray(rows) || !outerLayers.includes(layer)) return {}
  const ordered = layer === 2 ? [...rows].reverse() : rows
  const signalIndex = ordered.findIndex(row => row?.kind === 'copper' && row.layerId === layer)
  if (signalIndex < 0) return {}
  const inside = ordered.slice(signalIndex + 1)
  const referenceIndex = inside.findIndex(row => row?.kind === 'copper')
  const reference = inside[referenceIndex]
  const section = {
    reference: reference?.layerName || (reference ? layerName(reference.layerId) : ''),
    referenceId: reference?.layerId,
    thickness: Number.isFinite(ordered[signalIndex].thickness) && scale ? ordered[signalIndex].thickness * scale : null,
  }
  if (!reference) return section
  const dielectric = inside.slice(0, referenceIndex)
  if (dielectric.length && dielectric.every(row => row?.kind === 'dielectric' && Number.isFinite(row.thickness) && row.thickness > 0)) {
    section.height = scale ? dielectric.reduce((sum, row) => sum + row.thickness * scale, 0) : null
    const er = dielectric[0].permittivity
    if (Number.isFinite(er) && er >= 1 && dielectric.every(row => row.permittivity === er)) section.er = er
  }
  return section
}

// Hammerstad–Jensen quasi-static microstrip, including the finite copper width correction.
// https://qucs.sourceforge.net/tech/node75.html
export function microstrip(width, { height, thickness, er }) {
  const ratio = width / height
  const copperRatio = thickness / height
  if (ratio < 0.01 || ratio > 100 || copperRatio >= 1) return null
  const correction = copperRatio / Math.PI * Math.log1p(4 * Math.E * Math.tanh(Math.sqrt(6.517 * ratio)) ** 2 / copperRatio)
  const u = ratio + correction * (1 + 1 / Math.cosh(Math.sqrt(er - 1))) / 2
  const a = 1 + Math.log((u ** 4 + (u / 52) ** 2) / (u ** 4 + 0.432)) / 49 + Math.log1p((u / 18.1) ** 3) / 18.7
  const b = 0.564 * ((er - 0.9) / (er + 3)) ** 0.053
  const effectiveEr = (er + 1 + (er - 1) * (1 + 10 / u) ** (-a * b)) / 2
  const shape = 6 + (2 * Math.PI - 6) * Math.exp(-((30.666 / u) ** 0.7528))
  return 60 * Math.log(shape / u + Math.hypot(1, 2 / u)) / Math.sqrt(effectiveEr)
}

function differentialSections(positive, negative, height) {
  if (positive.length * negative.length > 250_000) throw new Error('直线段过多。请选择串接器件两侧中较短的一对网段。')
  const candidates = []
  // Project the N segment onto the P centerline, then intersect their projected intervals.
  for (const p of positive) {
    const ux = (p.endX - p.x) / p.length
    const uy = (p.endY - p.y) / p.length
    for (const n of negative) {
      if (Math.abs(p.width - n.width) > 1e-6) continue
      const nx = (n.endX - n.x) / n.length
      const ny = (n.endY - n.y) / n.length
      if (Math.abs(ux * ny - uy * nx) > 1e-7) continue
      const offsetX = n.x - p.x
      const offsetY = n.y - p.y
      const gap = Math.abs(ux * offsetY - uy * offsetX) - (p.width + n.width) / 2
      if (gap <= 1e-6 || gap > 10 * height) continue
      const from = ux * offsetX + uy * offsetY
      const to = from + (ux * nx + uy * ny) * n.length
      const start = Math.max(0, Math.min(from, to))
      const end = Math.min(p.length, Math.max(from, to))
      if (end - start <= 1e-6) continue
      candidates.push({ p, n, start, end, gap, from })
    }
  }
  const used = new Map()
  const result = []
  for (const { p, n, start, end, gap, from } of candidates.sort((a, b) => a.gap - b.gap)) {
    const nStart = Math.min(Math.abs(start - from), Math.abs(end - from))
    const nEnd = Math.max(Math.abs(start - from), Math.abs(end - from))
    const pSpans = used.get(p) || []
    const nSpans = used.get(n) || []
    if (pSpans.some(([a, b]) => Math.min(b, end) - Math.max(a, start) > 1e-6) ||
        nSpans.some(([a, b]) => Math.min(b, nEnd) - Math.max(a, nStart) > 1e-6)) continue
    pSpans.push([start, end])
    nSpans.push([nStart, nEnd])
    used.set(p, pSpans)
    used.set(n, nSpans)
    result.push({ width: p.width, gap, length: end - start })
  }
  return result
}

export function estimateImpedance(geometry, layer, section) {
  const { height, thickness, er } = section
  if (!Number.isFinite(height) || height <= 0 || !Number.isFinite(thickness) || thickness <= 0 ||
      !Number.isFinite(er) || er < 1 || er > 128) throw new Error('请填入有效的介质厚度、成品铜厚和介电常数。')
  if (!geometry.layers.includes(layer)) throw new Error('请选择有可用直线段的外层。')
  const [positive, negative] = geometry.networks.map(network => network.lines.filter(line => line.layer === layer))
  const sections = negative ? differentialSections(positive, negative, height) : positive
  if (!sections.length) throw new Error('这一层没有找到可计算的同宽平行段。请核对 P/N、层和间距。')
  const grouped = new Map()
  let omitted = 0
  for (const { width, gap, length } of sections) {
    const z0 = microstrip(width, section)
    if (z0 === null) {
      omitted += length
      continue
    }
    // TI SNLA188, edge-coupled microstrip approximation using the measured edge-to-edge gap.
    const ohms = negative ? 2 * z0 * (1 - 0.48 * Math.exp(-0.96 * gap / height)) : z0
    const key = `${width.toFixed(3)}:${gap?.toFixed(3) ?? ''}`
    const group = grouped.get(key) || { width, gap, ohms, length: 0 }
    group.ohms = (group.ohms * group.length + ohms * length) / (group.length + length)
    group.length += length
    grouped.set(key, group)
  }
  if (!grouped.size) throw new Error('该截面的线宽或铜厚超出当前微带近似的适用范围。')
  const rows = [...grouped.values()].sort((a, b) => b.length - a.length)
  return { rows, omitted, covered: rows.reduce((sum, row) => sum + row.length, 0) }
}
