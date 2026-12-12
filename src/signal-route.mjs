import { esdModel, shuntPart } from './signal-components.mjs'

export const MIL = 0.0254
export const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
const tolerance = 0.25
const neighbor = (edge, node) => edge.a === node ? edge.b : edge.a
const projection = (point, a, b) => {
  const delta = b.map((value, i) => value - a[i])
  const f = Math.max(0, Math.min(1, delta.reduce((sum, value, i) => sum + value * (point[i] - a[i]), 0) / distance(a, b) ** 2))
  return { f, point: a.map((value, i) => value + f * delta[i]) }
}

function padContains(pad, point, center, width) {
  if (distance(point, center) < tolerance) return true
  const shape = pad.defaultPadShapeAspect
  const dimensions = Array.isArray(shape?.[1]) ? shape[1].slice(0, 2) : shape?.slice(1, 3)
  if (dimensions?.length !== 2 || !dimensions.every(value => Number.isFinite(value) && value > 0)) return false
  const radians = (pad.rotation ?? pad.rotate ?? 0) * Math.PI / 180
  const dx = point[0] - center[0], dy = point[1] - center[1]
  const x = Math.abs(Math.cos(radians) * dx + Math.sin(radians) * dy)
  const y = Math.abs(Math.cos(radians) * dy - Math.sin(radians) * dx)
  const [a, b] = dimensions.map(value => value / 2)
  const margin = Math.min(tolerance, width / 2)
  if (/rect/i.test(shape[0])) return Math.max(x - a, y - b) <= margin
  if (/oval|oblong|slot|circle|ellipse/i.test(shape[0])) {
    return Math.hypot(Math.max(0, x - Math.max(0, a - b)), Math.max(0, y - Math.max(0, b - a))) <= Math.min(a, b) + margin
  }
  return false
}

export function readCopperPath(side, refs, parts, sink) {
  const nodes = [], tracks = [], viaNodes = []
  function nodeAt(layer, point) {
    if (![1, 2].includes(layer)) throw new Error('当前初筛仅建模顶层和底层走线。')
    if (!point.every(Number.isFinite)) throw new Error('客户端返回了无效走线坐标。')
    const existing = nodes.find(node => node.layer === layer && distance(node.point, point) < tolerance)
    if (existing) return existing
    const entry = { layer, point, edges: [], pads: [], marks: [] }
    nodes.push(entry)
    return entry
  }
  function join(a, b, properties) {
    if (a === b) return
    const coincident = properties.width && a.edges.find(edge => edge.width && neighbor(edge, a) === b)
    if (coincident) {
      coincident.width = Math.max(coincident.width, properties.width)
      return
    }
    const edge = { a, b, layer: a.layer, length: distance(a.point, b.point), ...properties }
    a.edges.push(edge)
    b.edges.push(edge)
  }
  for (const track of side.lines) {
    if (!(track.width > 0)) throw new Error('走线线宽读数无效。')
    const a = nodeAt(track.layer, track.a), b = nodeAt(track.layer, track.b)
    if (a !== b) tracks.push({ a, b, width: track.width, split: [] })
  }
  for (const via of side.vias) {
    if (!(via.d > via.hole && via.hole > 0)) throw new Error('信号过孔孔径或焊盘读数无效。')
    const a = nodeAt(1, via.point), b = nodeAt(2, via.point)
    join(a, b, { via, length: 0 })
    viaNodes.push({ a, b, radius: via.d / 2 })
  }
  if (!tracks.length) throw new Error(`${side.net} 没有可仿真的走线，仅有预留或未布线网络。`)
  // A T junction can end in the middle of an unsplit trace.
  for (const track of tracks) for (const node of nodes) {
    if (node === track.a || node === track.b || node.layer !== track.a.layer) continue
    const hit = projection(node.point, track.a.point, track.b.point)
    if (hit.f > 0 && hit.f < 1 && distance(hit.point, node.point) < tolerance) track.split.push({ f: hit.f, node })
  }
  const extra = new Set()
  for (const pad of side.pads) {
    const ref = refs[pad.parentId] || ''
    const pin = String(pad.num ?? '')
    const model = parts.get(ref)
    const load = shuntPart(model, side.net, pin)
    const esd = esdModel(model)
    const center = [pad.center?.x, pad.center?.y]
    let best
    if (center.every(Number.isFinite)) for (const track of tracks) {
      if (pad.layerId !== 12 && pad.layerId !== track.a.layer) continue
      const hit = projection(center, track.a.point, track.b.point)
      const d = distance(center, hit.point)
      if ((!best || d < best.d) && padContains(pad, hit.point, center, track.width)) best = { hit, track, d }
    }
    if (!best) {
      extra.add(ref || '未识别焊盘')
      continue
    }
    const { hit, track } = best
    const node = nodeAt(track.a.layer, hit.point)
    if (node !== track.a && node !== track.b) track.split.push({ f: hit.f, node })
    const open = sink?.ref === ref && sink.openPin === pin
    node.pads.push({ ref, pin, layer: node.layer, load, esd, open })
  }
  for (const { a, b, width, split } of tracks) {
    let from = a
    for (const { node } of [...split.sort((x, y) => x.f - y.f), { node: b }]) {
      join(from, node, { width })
      from = node
    }
  }
  for (const { a, b, radius } of viaNodes) for (const via of [a, b]) {
    if (via.edges.length !== 1) continue
    const nearest = nodes.filter(node => node.layer === via.layer && node.edges.length === 1 && node.edges[0].width &&
      distance(node.point, via.point) <= radius).sort((x, y) => distance(x.point, via.point) - distance(y.point, via.point))[0]
    if (nearest) join(nearest, via, { width: nearest.edges[0].width })
  }
  const live = nodes.filter(node => node.edges.length)
  if (sink?.openPin && !live.some(node => node.pads.some(pad => pad.open))) {
    throw new Error(`${side.net} 找不到已接入铜线的 Type-C 悬空焊盘 ${sink.ref}:${sink.openPin}。`)
  }
  const terminals = live.flatMap(node => node.pads.filter(pad => pad.ref && !pad.load && !pad.esd && !pad.open &&
    (node.edges.length === 1 || sink?.ref === pad.ref && sink.pin === pad.pin)).map(pad => ({ node, pad })))
  if (terminals.length !== 2) throw new Error(`${side.net} 无法对应到两个端点焊盘（找到 ${terminals.length} 个）。`)
  if (sink) {
    const i = terminals.findIndex(({ pad }) => pad.ref === sink.ref && pad.pin === sink.pin)
    if (i < 0) throw new Error(`${side.net} 找不到接口焊盘 ${sink.ref}:${sink.pin}。`)
    if (i === 0) terminals.reverse()
  }
  const [from, to] = terminals
  const visited = new Map([[from.node, null]])
  const queue = [from.node]
  for (let i = 0; i < queue.length; i++) {
    for (const edge of queue[i].edges) {
      if (edge === visited.get(queue[i])) continue
      const next = neighbor(edge, queue[i])
      if (visited.has(next)) throw new Error(`${side.net} 含铜线环路，无法还原为可计算的通道。`)
      visited.set(next, edge)
      queue.push(next)
    }
  }
  if (visited.size !== live.length || !visited.has(to.node)) throw new Error(`${side.net} 有未连通的走线或过孔。`)
  const path = [to.node], pathEdges = new Set()
  while (path.at(-1) !== from.node) {
    const edge = visited.get(path.at(-1))
    pathEdges.add(edge)
    path.push(neighbor(edge, path.at(-1)))
  }
  path.reverse()
  for (const node of path) {
    for (const pad of node.pads) {
      if (pad === from.pad || pad === to.pad) continue
      if (pad.esd || pad.load || pad.open) node.marks.push({ ref: pad.ref, pin: pad.pin, open: pad.open, esd: pad.esd, load: pad.load, lines: [] })
      else extra.add(pad.ref || '未识别焊盘')
    }
    for (const edge of node.edges) {
      if (pathEdges.has(edge)) continue
      node.marks.push(readStub(node, edge, side.net, Boolean(sink?.openPin)))
    }
  }
  const steps = path.slice(1).map((end, i) => {
    const start = path[i], edge = visited.get(end)
    return edge.via ? { via: edge.via } : { layer: edge.layer, length: edge.length, width: edge.width,
      a: start.point, b: end.point, startMarks: start.marks, endMarks: end.marks }
  })
  return { terminals: terminals.map(item => item.pad), steps, extra: [...extra] }
}

function readStub(start, first, net, allowConnectorVia) {
  const lines = []
  let node = start, edge = first
  while (edge) {
    const end = neighbor(edge, node)
    if (edge.via) {
      if (!allowConnectorVia) throw new Error(`${net} 的支线含换层过孔，缺少支线模型。`)
      lines.push({ via: edge.via, fromLayer: node.layer, toLayer: end.layer })
    } else lines.push({ layer: edge.layer, a: node.point, b: end.point, width: edge.width, length: edge.length })
    const next = end.edges.filter(item => item !== edge)
    if (next.length > 1 || next.length && end.pads.length || end.pads.length > 1 ||
        end.pads.some(pad => !pad.esd && !pad.load && !pad.open)) {
      throw new Error(`${net} 的支线有多级分叉或未知终端，缺少对应模型。`)
    }
    if (!next.length) {
      const [pad] = end.pads
      if (lines.some(line => line.via) && !pad?.open) throw new Error(`${net} 的换层支线无法对应到 Type-C 未使用焊盘。`)
      return { ref: pad?.ref ?? null, pin: pad?.pin, open: pad?.open, esd: pad?.esd, load: pad?.load, lines }
    }
    ;[node, edge] = [end, next[0]]
  }
}

export function collectSpanMarks(blocks, span, planes, sampleSpan, modelBranch) {
  return blocks.flatMap((block, leg) => {
    const seen = new Set()
    const length = block.reduce((total, step) => total + step.length, 0)
    let at = 0
    return block.flatMap(step => {
      const hits = [...(step.startMarks ?? []).map(mark => [at, mark]),
        ...(step.endMarks ?? []).map(mark => [at + step.length, mark])]
      at += step.length
      return hits.filter(([, mark]) => !seen.has(mark) && seen.add(mark)).map(([position, mark]) => ({
        ...mark, leg, at: span.length * position / length,
        branch: mark.lines.length ? (modelBranch ? modelBranch(mark.lines) : sampleSpan([mark.lines], span.section, planes)) : null,
      }))
    })
  })
}
