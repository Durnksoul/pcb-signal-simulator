import { currentBoard, readPcbSnapshot } from './pcb-board.mjs'
import { readSection } from './microstrip.mjs'

import { collectSpanMarks, distance, MIL, readCopperPath } from './signal-route.mjs'
import { RETURN_SEARCH_MM } from './channel-discontinuities.mjs'

export { MIL, distance }
const hdmiPins = [['D2', '1', '3'], ['D1', '4', '6'], ['D0', '7', '9'], ['CLK', '10', '12']]
const mean = values => values.reduce((sum, x) => sum + x, 0) / values.length
export const isGround = name => /^(?:GND|AGND|DGND|PGND|VSS)$/i.test(name)

export async function loadHdmiPairs(api) {
  const snapshot = await readPcbSnapshot(api)
  const pairs = hdmiPairs(snapshot.components.filter(({ model }) => /HDMI/i.test(model)))
  const matches = pairs.filter(({ p, n }) => snapshot.selected.length &&
    snapshot.selected.every(net => net === p || net === n))
  return { ...snapshot, pairs, selected: matches.length === 1 ? matches[0] : undefined }
}

export function hdmiPairs(connectors) {
  return connectors.flatMap(({ ref, pins }) => {
    const byNumber = new Map(pins.map(pin => [String(pin.number), pin.net]))
    return hdmiPins.map(([lane, pPin, nPin]) => ({ lane, connector: ref, pPin, nPin,
      p: byNumber.get(pPin), n: byNumber.get(nPin) })).filter(({ p, n }) => p && n && p !== n)
  })
}

export async function readSide(api, net, includeArcs = false) {
  const [tracks, vias, parts] = await Promise.all([
    api.pcb_PrimitiveLine.getAll(net), api.pcb_PrimitiveVia.getAll(net),
    api.pcb_Net.getAllPrimitivesByNet(net, ['Pad', 'ComponentPad', 'Arc', 'Polyline', 'Via']),
  ])
  if (![tracks, vias, parts].every(Array.isArray)) throw new Error(`无法读取 ${net} 的完整走线。`)
  const lines = tracks.map(line => ({ id: line.getState_PrimitiveId(), layer: line.getState_Layer(),
    width: line.getState_LineWidth(), a: [line.getState_StartX(), line.getState_StartY()],
    b: [line.getState_EndX(), line.getState_EndY()] }))
  const pads = parts.filter(item => ['Pad', 'ComponentPad'].includes(item.pcbItemPrimitiveType))
  const apiVias = parts.filter(item => item.pcbItemPrimitiveType === 'Via')
  const arcs = includeArcs ? parts.filter(item => item.pcbItemPrimitiveType === 'ArcTrack').flatMap(arcTracks) : []
  if (parts.some(item => !pads.includes(item) && !apiVias.includes(item) &&
      !(includeArcs && item.pcbItemPrimitiveType === 'ArcTrack'))) {
    throw new Error(`${net} 含当前模型无法还原的弧线或折线。`)
  }
  lines.push(...arcs)
  return { net, lines, pads, vias: vias.map(via => {
    const raw = apiVias.find(item => item.globalIndex === via.getState_PrimitiveId())
    if (raw?.startLayer !== 1 || raw.endLayer !== 2) throw new Error('当前模型只覆盖贯穿顶层和底层的信号过孔。')
    return { point: [via.getState_X(), via.getState_Y()], d: via.getState_Diameter(), hole: via.getState_HoleDiameter() }
  }) }
}

function arcTracks(arc) {
  const a = [arc.startX, arc.startY], b = [arc.endX, arc.endY]
  const layer = arc.layerId, width = arc.width
  const angle = arc.arcAngle * Math.PI / 180
  if (![...a, ...b, angle, width].every(Number.isFinite) || !(width > 0) ||
      Math.abs(angle) >= 2 * Math.PI || distance(a, b) === 0) throw new Error('圆弧走线几何无效。')
  if (Math.abs(angle) < 1e-6) return [{ layer, width, a, b }]
  const factor = 1 / (2 * Math.tan(angle / 2))
  const cx = (a[0] + b[0]) / 2 - (b[1] - a[1]) * factor
  const cy = (a[1] + b[1]) / 2 + (b[0] - a[0]) * factor
  const radius = Math.hypot(a[0] - cx, a[1] - cy)
  const count = Math.ceil(Math.max(Math.abs(angle) / (Math.PI / 36), radius * Math.abs(angle) * MIL / 0.10))
  if (count > 3000) throw new Error('圆弧图元超出当前模型范围。')
  const start = Math.atan2(a[1] - cy, a[0] - cx)
  let from = a
  return Array.from({ length: count }, (_, i) => {
    const theta = start + angle * (i + 1) / count
    const to = i === count - 1 ? b : [cx + radius * Math.cos(theta), cy + radius * Math.sin(theta)]
    const line = { layer, width, a: from, b: to }
    from = to
    return line
  })
}

export async function readBoardGeometry(api) {
  const [components, stackup, poured, pours, ground] = await Promise.all([
    api.pcb_PrimitiveComponent.getAll(), api.pcb_Layer.getStackup(),
    api.pcb_PrimitivePoured.getAll(), api.pcb_PrimitivePour.getAll(), api.pcb_PrimitiveVia.getAll('GND'),
  ])
  if (![components, poured, pours, ground].every(Array.isArray)) throw new Error('客户端没有返回可读的器件或覆铜。')
  const refs = Object.fromEntries(components.map(part => [part.getState_PrimitiveId(), part.getState_Designator()]))
  const pourNets = Object.fromEntries(pours.map(pour => [pour.getState_PrimitiveId(), pour.getState_Net()]))
  const planes = poured.map(plane => ({ layer: plane.getState_Layer(), net: pourNets[plane.getState_PourPrimitiveId()],
    fills: plane.getState_PourFills() }))
  const grounds = ground.filter(via => via.getState_ViaType() === 0).map(via => [via.getState_X(), via.getState_Y()])
  return { stackup, planes, grounds, refs }
}

export async function readHdmiLayout(api, snapshot, pair, geometryPromise) {
  await currentBoard(api, snapshot.board)
  if (!snapshot.pairs.includes(pair)) throw new Error('请重新读取并选择 HDMI 差分对。')
  const [p, n, geometry] = await Promise.all([readSide(api, pair.p, true), readSide(api, pair.n, true), geometryPromise ?? readBoardGeometry(api)])
  await currentBoard(api, snapshot.board)
  return analyzeHdmiLayout({ sides: [p, n], ...geometry, components: snapshot.components, pair })
}

function polygon(source) {
  if (!Array.isArray(source) || source.length < 6) throw new Error('覆铜边界数据不完整。')
  const points = [source.slice(0, 2)]
  for (let i = 2; i < source.length;) {
    let angle = 0
    if (source[i] === 'L') i++
    if (source[i] === 'ARC') {
      angle = source[i + 1] * Math.PI / 180
      i += 2
    }
    const end = source.slice(i, i + 2)
    if (end.length !== 2 || !end.every(Number.isFinite)) throw new Error('客户端返回了未知的覆铜边界格式。')
    i += 2
    const start = points.at(-1)
    if (Math.abs(angle) > 1e-7 && distance(start, end) > 1e-7) {
      const factor = 1 / (2 * Math.tan(angle / 2))
      const cx = (start[0] + end[0]) / 2 - (end[1] - start[1]) * factor
      const cy = (start[1] + end[1]) / 2 + (end[0] - start[0]) * factor
      const dx = start[0] - cx
      const dy = start[1] - cy
      const radius = Math.hypot(dx, dy)
      const steps = Math.ceil(Math.abs(angle) / Math.min(Math.PI / 18, 2 * Math.acos(Math.max(-1, 1 - 0.002 / radius))))
      for (let j = 1; j < steps; j++) {
        const a = angle * j / steps
        points.push([cx + dx * Math.cos(a) - dy * Math.sin(a), cy + dx * Math.sin(a) + dy * Math.cos(a)])
      }
    }
    points.push(end)
  }
  // Pour-fill paths use 10 mil coordinate units, while the PCB line API returns mil.
  const xy = points.map(([x, y]) => [x * 10, y * 10])
  const bounds = xy.reduce(([x0, y0, x1, y1], [x, y]) => [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)],
    [Infinity, Infinity, -Infinity, -Infinity]);
  return { xy, bounds }
}

function contains({ xy, bounds }, [x, y]) {
  if (x < bounds[0] || y < bounds[1] || x > bounds[2] || y > bounds[3]) return false
  let inside = false
  for (let i = 0, j = xy.length - 1; i < xy.length; j = i++) {
    const [ax, ay] = xy[i]
    const [bx, by] = xy[j]
    if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside
  }
  return inside
}

export function planeAt(planes, point) {
  const hits = new Set(planes.filter(({ paths }) => paths.reduce((inside, path) => contains(path, point) !== inside, false))
    .map(({ net }) => net))
  return hits.size === 1 ? [...hits][0] : ''
}

function nearestGap(point, other) {
  let best = Infinity
  for (const track of other) {
    if (!track.length) continue
    const dx = track.b[0] - track.a[0]
    const dy = track.b[1] - track.a[1]
    const x = point[0] - track.a[0]
    const y = point[1] - track.a[1]
    const fraction = Math.max(0, Math.min(1, (x * dx + y * dy) / track.length ** 2))
    best = Math.min(best, Math.hypot(x - dx * fraction, y - dy * fraction) - track.width / 2)
  }
  return best
}

export function sampleSpan(tracks, section, planes) {
  const lengths = tracks.map(lines => lines.reduce((total, line) => total + line.length, 0))
  if (lengths.some(length => length <= 0)) throw new Error('P/N 换层顺序或走线长度不一致。')
  const length = mean(lengths) * MIL
  const count = Math.ceil(length / 0.05)
  if (count > 20000) throw new Error('此网段超出当前初筛的长度范围。')
  const results = []
  const indices = [0, 0]
  const start = [0, 0]
  for (let index = 0; index < count; index++) {
    const sample = tracks.map((lines, side) => {
      const at = lengths[side] * (index + 0.5) / count
      while (at > start[side] + lines[indices[side]].length && indices[side] < lines.length - 1) {
        start[side] += lines[indices[side]++].length
      }
      const line = lines[indices[side]]
      const part = (at - start[side]) / line.length
      return { width: line.width, point: line.a.map((x, axis) => x + part * (line.b[axis] - x)),
        normal: [(line.a[1] - line.b[1]) / line.length, (line.b[0] - line.a[0]) / line.length] }
    })
    const width = mean(sample.map(item => item.width)) * MIL
    const gap = tracks.length === 2 ?
      Math.max(0, mean(sample.map((item, side) => nearestGap(item.point, tracks[1 - side]) - item.width / 2))) * MIL : 0
    const nets = sample.map(item => planeAt(planes, item.point))
    const ref = nets.every(net => net === nets[0]) ? nets[0] : ''
    const ground = isGround(ref)
    const lateral = ground ? 0 : measureReturn(sample, nets, planes)
    const bin = [0.175, 0.225, 0.35, 0.65, 1.0].filter(bound => gap > bound).length
    const key = `${ref}:${width.toFixed(3)}:${bin}:${lateral === null ? '?' : Math.ceil(lateral / 0.10)}`
    const last = results.at(-1)
    if (last?.key === key) {
      last.gap = (last.gap * last.n + gap) / (last.n + 1)
      if (lateral !== null) last.lateral = Math.max(last.lateral, lateral)
      last.n++
      last.length += length / count
    } else {
      results.push({ key, n: 1, gap, width, ref, ground, lateral, length: length / count, section });
    }
  }
  return { length, pLength: lengths[0] * MIL, nLength: tracks.length === 2 ? lengths[1] * MIL : null, lines: results }
}

function measureReturn(sample, nets, planes) {
  const edges = sample.map(({ point, normal }, leg) => {
    if (isGround(nets[leg])) return 0
    for (let bin = 1; bin <= RETURN_SEARCH_MM * 20; bin += bin < 20 ? 1 : 2) {
      const offset = bin * 0.05 / MIL
      if ([1, -1].some(sign => isGround(planeAt(planes, point.map((value, i) => value + sign * normal[i] * offset))))) {
        return bin * 0.05
      }
    }
    return null
  })
  return edges.includes(null) ? null : Math.max(...edges)
}

export function nearVia(vias, planes, grounds) {
  const midpoint = vias[0].point.map((_, i) => mean(vias.map(via => via.point[i])))
  const nearest = grounds.reduce((best, p) => Math.min(best, distance(midpoint, p) * MIL), Infinity)
  const radii = []
  for (const via of vias) {
    for (let j = 0; j < 16; j++) {
      const angle = j * Math.PI / 8
      for (let r = via.d * MIL / 2 + 0.03; r < 0.90; r += 0.01) {
        const point = [via.point[0] + r * Math.cos(angle) / MIL, via.point[1] + r * Math.sin(angle) / MIL]
        if (isGround(planeAt(planes, point))) {
          radii.push(r)
          break
        }
      }
    }
  }
  radii.sort((a, b) => a - b)
  const d = mean(vias.map(via => via.d)) * MIL
  return { spacing: vias.length === 2 ? distance(vias[0].point, vias[1].point) * MIL : null, d,
    hole: mean(vias.map(via => via.hole)) * MIL, returnDistance: Number.isFinite(nearest) ? nearest : null,
    antipad: radii.length > 8 * vias.length ? 2 * radii[radii.length >> 1] : null }
}

export function indexReferencePlanes(planes, sections) {
  const relevant = planes.filter(plane => sections.some(section => section.referenceId === plane.layer) && plane.net)
  return relevant.flatMap(plane => plane.fills.filter(fill => fill.fill).map(fill => ({ ...plane,
    paths: fill.path.complexPolygon.map(polygon) })))
}

export function analyzeHdmiLayout({ sides, stackup, planes, grounds, refs, components, pair }) {
  const parts = new Map(components.map(part => [part.ref, part]))
  const signals = sides.map((side, i) => readCopperPath(side, refs, parts, { ref: pair.connector, pin: i ? pair.nPin : pair.pPin }))
  const source = signals[0].terminals[0].ref
  if (!source || source !== signals[1].terminals[0].ref) throw new Error('无法确认 P/N 来自同一源端器件。')
  const routes = signals.map(({ steps }) => {
    const pieces = [[]]
    const vias = []
    for (const part of steps) {
      if (part.via) {
        vias.push(part.via)
        pieces.push([])
      } else if (part.length > 0) {
        pieces.at(-1).push(part)
      }
    }
    return { pieces, vias }
  })
  const layers = routes[0].pieces.map(block => block[0]?.layer)
  if (!layers.length || routes.some(({ pieces }) => pieces.length !== layers.length ||
      pieces.some((block, i) => !block.length || block.some(line => line.layer !== layers[i])))) {
    throw new Error('P/N 的换层拓扑不一致，当前模型不适用。')
  }
  const sections = layers.map(layer => readSection(stackup, layer))
  if (sections.some(({ height, er, thickness }) => !(height > 0 && er >= 1 && thickness > 0))) {
    throw new Error('实际叠层缺少铜厚、介质厚度或介电常数。')
  }
  const indexed = indexReferencePlanes(planes, sections)
  if (sections.some(section => !indexed.some(plane => plane.layer === section.referenceId))) {
    throw new Error('参考层没有可读取的填充覆铜。');
  }
  const spans = sections.map((section, i) => {
    const reference = indexed.filter(plane => plane.layer === section.referenceId)
    const blocks = routes.map(route => route.pieces[i])
    const span = { ...sampleSpan(blocks, section, reference), layer: layers[i], section }
    return { ...span, marks: collectSpanMarks(blocks, span, reference, sampleSpan) }
  })
  const vias = routes[0].vias.map((via, i) => nearVia([via, routes[1].vias[i]],
    indexed.filter(plane => plane.layer === sections[i + 1].referenceId), grounds));
  const height = stackup.totalThickness * (String(stackup.unit).toLowerCase() === 'mil' ? MIL : 1);
  if (!(height > 0 && height < 10)) throw new Error('无法识别 PCB 总板厚单位。');
  return { spans, vias, height, source, connector: pair.connector,
    loading: [...new Set(signals.flatMap(item => item.extra))] }
}
