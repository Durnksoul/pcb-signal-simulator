import { parseNetlist } from './detect.mjs'
import { readSection } from './impedance.mjs'
import { currentBoard, readNames } from './pcb.mjs'

const MIL = 0.0254
const hdmiPins = [['D2', '1', '3'], ['D1', '4', '6'], ['D0', '7', '9'], ['CLK', '10', '12']]
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
const mean = values => values.reduce((sum, x) => sum + x, 0) / values.length
const isGround = name => /^(?:GND|AGND|DGND|PGND|VSS)$/i.test(name)

export async function loadHdmiPairs(api) {
  const board = await currentBoard(api)
  const names = await readNames(api)
  const components = parseNetlist(await api.pcb_Net.getNetlist('JLCEDA'), names)
  const connectors = components.filter(({ model }) => /HDMI/i.test(model))
  const pairs = connectors.flatMap(({ ref, pins }) => {
    const byNumber = new Map(pins.map(pin => [String(pin.number), pin.net]))
    return hdmiPins.map(([lane, pPin, nPin]) => ({ lane, connector: ref, pPin, nPin,
      p: byNumber.get(pPin), n: byNumber.get(nPin) })).filter(({ p, n }) => p && n && p !== n)
  })
  let selected = []
  try {
    const items = await api.pcb_SelectControl.getAllSelectedPrimitives()
    selected = [...new Set(items.map(item => item.getState_Net?.() || item.net).filter(Boolean))]
  } catch {
    // The selector still works when the canvas selection API is unavailable.
  }
  await currentBoard(api, board)
  const matches = pairs.filter(({ p, n }) => selected.length && selected.every(net => net === p || net === n))
  return { board, pairs, components, selected: matches.length === 1 ? matches[0] : undefined }
}

async function readSide(api, net) {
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
  if (parts.length !== pads.length + apiVias.length) throw new Error(`${net} 含圆弧或折线图元，当前无法还原完整通道。`)
  return { net, lines, pads, vias: vias.map(via => {
    const raw = apiVias.find(item => item.globalIndex === via.getState_PrimitiveId())
    if (raw?.startLayer !== 1 || raw.endLayer !== 2) throw new Error('当前模型只覆盖贯穿顶层和底层的信号过孔。')
    return { point: [via.getState_X(), via.getState_Y()], d: via.getState_Diameter(), hole: via.getState_HoleDiameter() }
  }) }
}

export async function readHdmiLayout(api, snapshot, pair) {
  await currentBoard(api, snapshot.board)
  if (!snapshot.pairs.includes(pair)) throw new Error('请重新读取并选择 HDMI 差分对。')
  const [p, n, components, stackup, poured, pours, ground] = await Promise.all([
    readSide(api, pair.p), readSide(api, pair.n), api.pcb_PrimitiveComponent.getAll(), api.pcb_Layer.getStackup(),
    api.pcb_PrimitivePoured.getAll(), api.pcb_PrimitivePour.getAll(), api.pcb_PrimitiveVia.getAll('GND'),
  ])
  await currentBoard(api, snapshot.board)
  if (![components, poured, pours, ground].every(Array.isArray)) throw new Error('客户端没有返回可读的器件或覆铜。')
  const refs = Object.fromEntries(components.map(part => [part.getState_PrimitiveId(), part.getState_Designator()]))
  const pourNets = Object.fromEntries(pours.map(pour => [pour.getState_PrimitiveId(), pour.getState_Net()]))
  const planes = poured.map(plane => ({ layer: plane.getState_Layer(), net: pourNets[plane.getState_PourPrimitiveId()],
    fills: plane.getState_PourFills() }))
  const grounds = ground.filter(via => via.getState_ViaType() === 0).map(via => [via.getState_X(), via.getState_Y()])
  return analyzeHdmiLayout({ sides: [p, n], stackup, planes, grounds, refs, components: snapshot.components, pair })
}

function joinRoute(side, sinkId, sinkPin) {
  const nodes = []
  const join = (layer, point) => {
    if (![1, 2].includes(layer) || point.length !== 2 || !point.every(Number.isFinite)) {
      throw new Error('只支持顶层和底层的直线及通孔。')
    }
    const found = nodes.find(item => layer === item.layer && distance(point, item.point) < 0.20)
    if (found) return found
    const entry = { layer, point, edges: [], pads: [] }
    nodes.push(entry)
    return entry
  }
  const connect = (a, b, attrs) => {
    if (a === b) return
    const edge = { a, b, ...attrs }
    a.edges.push(edge)
    b.edges.push(edge)
  }
  for (const line of side.lines) {
    if (!(line.width > 0)) throw new Error('走线线宽读数无效。')
    connect(join(line.layer, line.a), join(line.layer, line.b), { length: distance(line.a, line.b), width: line.width })
  }
  for (const via of side.vias) {
    if (!(via.d > via.hole && via.hole > 0)) throw new Error('信号过孔的孔径或焊盘读数无效。')
    connect(join(1, via.point), join(2, via.point), { via, length: 0 })
  }
  const liveNodes = nodes.filter(node => node.edges.length)
  for (const pad of side.pads) {
    const point = [pad.center?.x, pad.center?.y]
    if (!point.every(Number.isFinite)) continue
    const node = liveNodes.find(node => node.layer === pad.layerId && distance(node.point, point) < 0.20)
    if (node) node.pads.push(pad)
  }
  const sink = liveNodes.find(node => node.pads.some(pad => pad.parentId === sinkId && String(pad.num) === sinkPin))
  if (!sink || sink.edges.length !== 1) throw new Error(`无法确认 ${side.net} 到 HDMI 焊盘的完整路径。`)
  const path = []
  let cursor = sink
  let last
  // The supported topology is one continuous route with no stubs or branches.
  while (true) {
    const next = cursor.edges.filter(edge => edge !== last)
    if (next.length > 1) throw new Error(`${side.net} 存在分支，当前模型无法判断其完整通道。`)
    if (!next.length) break
    const [edge] = next
    if (path.length >= liveNodes.length) throw new Error(`${side.net} 存在环路。`)
    const other = edge.a === cursor ? edge.b : edge.a
    path.push({ layer: other.layer, a: other.point, b: cursor.point, via: edge.via,
      length: edge.length, width: edge.width, atEnd: cursor.pads })
    cursor = other
    last = edge
  }
  if (path.filter(edge => edge.via).length !== side.vias.length ||
      Math.abs(path.reduce((sum, edge) => sum + edge.length, 0) - side.lines.reduce((sum, edge) => sum + distance(edge.a, edge.b), 0)) > 0.5) {
    throw new Error(`${side.net} 有未连通的走线或过孔。`)
  }
  const source = cursor.pads.find(pad => pad.parentId && pad.parentId !== sinkId)
  if (!source) throw new Error(`${side.net} 未找到发送端焊盘。`)
  return { path: path.reverse(), source };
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

function planeAt(planes, point) {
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

function sampleSpan(tracks, section, planes) {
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
      return { width: line.width, point: line.a.map((x, axis) => x + part * (line.b[axis] - x)) }
    })
    const width = mean(sample.map(item => item.width)) * MIL
    const gap = Math.max(0, mean(sample.map((item, side) => nearestGap(item.point, tracks[1 - side]) - item.width / 2))) * MIL
    const nets = sample.map(item => planeAt(planes, item.point))
    const ref = nets[0] === nets[1] ? nets[0] : ''
    const bin = [0.175, 0.225, 0.35, 0.65, 1.0].filter(bound => gap > bound).length
    const key = `${ref}:${width.toFixed(3)}:${bin}`
    const last = results.at(-1)
    if (last?.key === key) {
      last.gap = (last.gap * last.n + gap) / (last.n + 1)
      last.n++
      last.length += length / count
    } else {
      results.push({ key, n: 1, gap, width, ref, ground: isGround(ref), length: length / count, section });
    }
  }
  return { length, pLength: lengths[0] * MIL, nLength: lengths[1] * MIL, lines: results }
}

function nearVia(vias, planes, grounds) {
  const midpoint = vias[0].point.map((x, i) => (x + vias[1].point[i]) / 2)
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
  return { spacing: distance(vias[0].point, vias[1].point) * MIL, d, hole: mean(vias.map(via => via.hole)) * MIL,
    returnDistance: Number.isFinite(nearest) ? nearest : null, antipad: radii.length > 16 ? 2 * radii[radii.length >> 1] : null }
}

export function analyzeHdmiLayout({ sides, stackup, planes, grounds, refs, components, pair }) {
  const sinkId = Object.keys(refs).find(id => refs[id] === pair.connector)
  if (!sinkId) throw new Error('无法把 HDMI 接口位号对应到 PCB 器件。')
  const signals = sides.map((side, i) => joinRoute(side, sinkId, i ? pair.nPin : pair.pPin))
  const source = refs[signals[0].source.parentId]
  if (!source || source !== refs[signals[1].source.parentId]) throw new Error('无法确认 P/N 来自同一源端器件。')
  const routes = signals.map(({ path }) => {
    const pieces = [[]]
    const vias = []
    for (const part of path) {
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
  const relevant = planes.filter(plane => sections.some(section => section.referenceId === plane.layer) && plane.net)
  const indexed = relevant.flatMap(plane => plane.fills.filter(fill => fill.fill).map(fill => ({ ...plane,
    paths: fill.path.complexPolygon.map(polygon) })));
  if (sections.some(section => !indexed.some(plane => plane.layer === section.referenceId))) {
    throw new Error('参考层没有可读取的填充覆铜。');
  }
  const spans = sections.map((section, i) => ({ ...sampleSpan(routes.map(({ pieces }) => pieces[i]), section,
    indexed.filter(plane => plane.layer === section.referenceId)), layer: layers[i], section }));
  const vias = routes[0].vias.map((via, i) => nearVia([via, routes[1].vias[i]],
    indexed.filter(plane => plane.layer === sections[i + 1].referenceId), grounds));
  const esdRefs = new Set(components.filter(part => /ESD5344D/i.test(part.model)).map(part => part.ref));
  const esd = signals.map(({ path }) => {
    let at = 0
    const hits = []
    for (const edge of path) {
      at += edge.length * MIL
      if (edge.atEnd?.some(pad => esdRefs.has(refs[pad.parentId]))) hits.push(at)
    }
    return hits.length ? mean(hits) : null
  });
  const height = stackup.totalThickness * (String(stackup.unit).toLowerCase() === 'mil' ? MIL : 1);
  if (!(height > 0 && height < 10)) throw new Error('无法识别 PCB 总板厚单位。');
  return { spans, vias, height, source, connector: pair.connector, esdAt: esd.every(Number.isFinite) ? mean(esd) : null,
    hasIntermediate: signals.some(({ path }) => path.some(edge => edge.atEnd?.some(pad =>
      refs[pad.parentId] && ![source, pair.connector].includes(refs[pad.parentId]) && !esdRefs.has(refs[pad.parentId])))) }
}
