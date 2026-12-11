import { currentBoard } from './pcb-board.mjs'
import { MIL, indexReferencePlanes, nearVia, readBoardGeometry, readSide, sampleSpan } from './hdmi-layout.mjs'
import { readSection } from './microstrip.mjs'
import { collectSpanMarks, readCopperPath } from './signal-route.mjs'
import { isSupply, routeConditions, seriesValue } from './signal-components.mjs'

const positive = value => Number.isFinite(value) && value > 0
const endpointKey = terminal => terminal.ref + ':' + terminal.pin

function reversePath(steps) {
  return [...steps].reverse().map(step => step.a ? { ...step, a: step.b, b: step.a, startMarks: step.endMarks, endMarks: step.startMarks } : step)
}

async function traceConductor(initialNet, read, parts) {
  const segment = await read(initialNet)
  const visited = new Set([initialNet])
  const extra = new Set(segment.extra)
  async function follow(start) {
    const steps = []
    let terminal = start
    let net = initialNet
    while (true) {
      const part = parts.get(terminal.ref)
      if (!part || !/^[RC]\d+$/i.test(part.ref)) break
      const pins = part.pins
      const other = pins.find(pin => String(pin.number) !== terminal.pin)
      const model = seriesValue(part)
      if (pins.length !== 2 || !pins.some(pin => pin.net === net && String(pin.number) === terminal.pin) ||
          !other || !model || !Number.isFinite(model.value) || (model.type === 'Cs' && model.value <= 0) ||
          isSupply(other.net)) {
        throw new Error(`无法确认 ${part.ref} 后的走线或串联元件参数。`)
      }
      if (visited.has(other.net) || visited.size >= 7) throw new Error('串联走线路径有环路或超出可追踪范围。')
      visited.add(other.net)
      const next = await read(other.net)
      const index = next.terminals.findIndex(item => item.ref === part.ref && item.pin === String(other.number))
      if (index < 0 || next.terminals[index].layer !== terminal.layer) throw new Error(`无法接续 ${part.ref} 两侧的 PCB 焊盘。`)
      steps.push({ series: { ...model, ref: part.ref } }, ...(index === 0 ? next.steps : reversePath(next.steps)))
      for (const ref of next.extra) extra.add(ref)
      terminal = next.terminals[1 - index]
      net = other.net
    }
    return { steps, terminal }
  }
  const left = await follow(segment.terminals[0])
  const right = await follow(segment.terminals[1])
  return { steps: [...reversePath(left.steps), ...segment.steps, ...right.steps],
    from: left.terminal, to: right.terminal, extra: [...extra] }
}

function divideRoute({ steps }) {
  const blocks = [[]]
  const joints = []
  for (const step of steps) {
    if (step.via || step.series) {
      joints.push(step)
      blocks.push([])
    } else blocks.at(-1).push(step)
  }
  return { blocks, joints }
}

export async function readSignalLayout(api, snapshot, candidate, geometryPromise) {
  await currentBoard(api, snapshot.board)
  if (!snapshot.candidates.includes(candidate)) throw new Error('当前 PCB 没有匹配的信号。')
  const geometry = await (geometryPromise ?? readBoardGeometry(api))
  const parts = new Map(snapshot.components.map(part => [part.ref, part]))
  const cache = new Map()
  const read = net => {
    if (!cache.has(net)) cache.set(net, readSide(api, net, true).then(side => readCopperPath(side, geometry.refs, parts)))
    return cache.get(net)
  }
  const conductors = await Promise.all(candidate.nets.map(net => traceConductor(net, read, parts)))
  await currentBoard(api, snapshot.board)
  return modelSignalLayout(conductors, geometry, parts, candidate)
}

function modelSignalLayout(conductors, geometry, parts, candidate) {
  const { stackup, planes, grounds } = geometry
  const [first, second] = conductors
  if (candidate.protocol === 'rgmii' && candidate.role !== 'reference') {
    const phy = terminal => /RTL82|KSZ|DP83|LAN8|88E|YT85|PHY/i.test(parts.get(terminal.ref)?.model ?? '')
    if (phy(first.from) !== phy(first.to) && phy(first.from) === /(?:^|[_-])TX/i.test(candidate.id)) {
      first.steps = reversePath(first.steps)
      ;[first.from, first.to] = [first.to, first.from]
    }
  }
  if (second && first.from.ref === second.to.ref && first.to.ref === second.from.ref) {
    second.steps = reversePath(second.steps)
    ;[second.from, second.to] = [second.to, second.from]
  }
  if (second && (first.from.ref !== second.from.ref || first.to.ref !== second.to.ref ||
      first.from.ref === first.to.ref)) throw new Error('P/N 未连接到同一对独立端点器件。')
  const endpoints = [conductors.map(item => endpointKey(item.from)), conductors.map(item => endpointKey(item.to))]
  const routes = conductors.map(divideRoute)
  const layers = routes[0].blocks.map(block => block[0]?.layer)
  if (routes.some(route => route.blocks.length !== layers.length ||
      route.blocks.some((block, i) => !block.length || block.some(line => line.layer !== layers[i])) ||
      route.joints.some((joint, i) => Boolean(joint.via) !== Boolean(routes[0].joints[i].via) ||
        joint.series?.type !== routes[0].joints[i].series?.type))) {
    throw new Error('信号走线的换层或串联器件拓扑无法对齐。')
  }
  const sections = layers.map(layer => readSection(stackup, layer))
  if (sections.some(section => !(positive(section.height) && positive(section.thickness) && section.er >= 1))) {
    throw new Error('实际叠层缺少可用的介质厚度、铜厚或介电常数。')
  }
  const indexed = indexReferencePlanes(planes, sections)
  const spans = sections.map((section, i) => {
    const reference = indexed.filter(plane => plane.layer === section.referenceId)
    const blocks = routes.map(route => route.blocks[i])
    const span = { ...sampleSpan(blocks, section, reference), layer: layers[i], section }
    return { ...span, marks: collectSpanMarks(blocks, span, reference, sampleSpan) }
  })
  const joints = routes[0].joints.map((joint, i) => {
    if (joint.via) {
      const vias = routes.map(route => route.joints[i].via)
      const referenceIds = new Set([sections[i].referenceId, sections[i + 1].referenceId])
      const byReference = [...referenceIds].map(id => nearVia(vias, indexed.filter(plane => plane.layer === id), grounds))
      const dimensions = byReference[0]
      const clearances = byReference.map(model => model.antipad).filter(value => value !== null)
      return { via: { ...dimensions, antipad: clearances.length ? Math.min(...clearances) : null,
        incompleteClearance: clearances.length !== byReference.length } }
    }
    const series = routes.map(route => route.joints[i].series)
    const mismatched = series.length === 2 && series[0].value !== series[1].value
    return { series, mismatched }
  })
  const scale = { mm: 1, mil: MIL, um: 0.001, 'μm': 0.001, 'µm': 0.001, in: 25.4, inch: 25.4 }[String(stackup.unit).toLowerCase().trim()]
  const height = stackup.totalThickness * scale
  if (joints.some(joint => joint.via) && !(positive(height) && height < 10)) throw new Error('PCB 总板厚无法确认。')
  const loading = [...new Set(conductors.flatMap(item => item.extra))]
  const sharedSataWithoutEndpoint = candidate.protocol === 'sata' && candidate.shared &&
    ![first.from, first.to].some(item => /\bSATA\b/i.test(parts.get(item.ref)?.model ?? ''))
  return { spans, joints, height, endpoints, loading, sharedSataWithoutEndpoint,
    ...routeConditions(candidate, [first.from.ref, first.to.ref], parts) }
}
