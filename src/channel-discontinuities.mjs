import { microstripParameters } from './microstrip.mjs'

export const SPEED_OF_LIGHT = 299792458
export const RETURN_SEARCH_MM = 2.5
export const channelCases = {
  typical: { df: 0.018, roughness: 1.15, returnL: 0.3, stress: false },
  stress: { df: 0.025, roughness: 1.7, returnL: 0.9, stress: true },
}

const MU0 = 4e-7 * Math.PI

export function viaParts(via, height, er, scenario) {
  const hIn = height / 25.4
  const h = height * 1e-3
  const self = 5.08 * hIn * (Math.log(4 * height / via.hole) + 1)
  const spacing = via.spacing === null ? null : Math.max(0.1, via.spacing) * 1e-3
  const mutual = spacing ? 1e9 * MU0 / (2 * Math.PI) *
    (h * Math.asinh(h / spacing) - Math.hypot(h, spacing) + spacing) : 0
  const dia = Math.max(via.d + 0.1, via.antipad ?? via.d + (scenario.stress ? 0.30 : 0.55))
  const capacitance = 1.41 * er * hIn * via.d / (dia - via.d) * (spacing ? 0.25 : 0.50) * 1e-12
  const inductance = ((spacing ? 2 * (self - mutual) : self) + scenario.returnL * (via.returnDistance ?? 4)) * 1e-9
  return [{ type: 'C', value: capacitance }, { type: 'L', value: inductance }, { type: 'C', value: capacitance }]
}

export function returnGeometry(line, stress) {
  const lateral = line.ground ? 0 : line.lateral ?? RETURN_SEARCH_MM
  const section = { ...line.section, height: Math.hypot(line.section.height, lateral * (stress ? 1.55 : 1)) }
  const cross = microstripParameters(line.width, section)
  if (!cross || !Number.isFinite(cross.ohms)) throw new Error('走线截面超出微带模型范围。')
  return { ...cross, height: section.height, multiplier: !line.ground && stress ? 1.12 : 1 }
}

export function localizedLoads(span, differential, stress, viaProfile) {
  const marks = []
  for (const mark of span.marks ?? []) {
    const existing = mark.esd && !mark.branch && marks.find(item => item.ref === mark.ref && item.leg === mark.leg &&
      !item.branch && Math.abs(item.at - mark.at) <= 1.5)
    if (!existing) marks.push({ ...mark, count: 1 })
    else {
      existing.at = (existing.at * existing.count + mark.at) / (existing.count + 1)
      existing.count++
    }
  }
  const loads = []
  const variant = Number(stress)
  while (marks.length) {
    const mark = marks.shift()
    const { branch, esd, ref, load, at, leg } = mark
    let c = 0, l = 0, r = 0
    let factor = differential ? 0.25 : 1
    let position = at
    let model = load?.type === 'R' ? 'R' : load?.type === 'Cs' ? 'C' : '开路'
    if (esd) {
      model = esd.name
      const partner = esd.paired && differential && !branch ?
        marks.findIndex(other => other.ref === ref && other.leg !== leg && !other.branch && Math.abs(other.at - at) <= 1.5) : -1
      if (partner >= 0) {
        position = (at + marks.splice(partner, 1)[0].at) / 2
        factor = 1
      }
      c = ((esd.paired && partner < 0 ? esd.legPf : esd.pf)[variant]) * 1e-12
      l = esd.nh[variant] * 1e-9
    } else if (load?.type === 'R') r = Math.max(0.01, load.value)
    else if (load?.type === 'Cs') c = load.value

    const lines = branch?.lines.flatMap(line => {
      if (line.via) return viaParts(line.via, viaProfile.height, line.section.er, viaProfile.scenario)
      const geometry = returnGeometry(line, stress)
      const { er, thickness } = line.section
      return { type: 'line', length: line.length, z0: geometry.ohms * geometry.multiplier,
        td: Math.sqrt(geometry.effectiveEr) * 1e-3 / SPEED_OF_LIGHT, er, effectiveEr: geometry.effectiveEr,
        width: line.width * 1e-3, thickness: thickness * 1e-3 }
    }) ?? []
    const viaCount = branch?.lines.filter(line => line.via).length ?? 0
    loads.push({ at: position, ref, model, lengthMm: branch?.length ?? 0, capacitancePf: c * factor * 1e12,
      ...(mark.open ? { pin: mark.pin, leg, viaCount } : {}),
      part: { type: 'stub', factor, r, c, l, pad: (branch && ref || mark.open) ? (stress ? 0.23 : 0.10) * 1e-12 : 0, lines } })
  }
  return loads.sort((a, b) => a.at - b.at)
}

export function appendLoadedLine(parts, term, loads, cursor) {
  const end = cursor + term.length
  let start = cursor
  while (loads.length && loads[0].at <= end + 1e-8) {
    const { at, part } = loads.shift()
    const insertion = Math.max(start, Math.min(end, at))
    if (insertion - start > 1e-8) parts.push({ ...term, length: insertion - start })
    parts.push(part)
    start = insertion
  }
  if (end - start > 1e-8) parts.push({ ...term, length: end - start })
}

export function returnCoverage(spans) {
  const totals = { openingMm: 0, unresolvedMm: 0, branchOpeningMm: 0, branchUnresolvedMm: 0 }
  for (const span of spans) {
    for (const line of span.lines) {
      if (!line.ground) totals.openingMm += line.length
      if (!line.ground && line.lateral == null) totals.unresolvedMm += line.length
    }
    for (const mark of span.marks ?? []) for (const line of mark.branch?.lines ?? []) {
      if (line.via) continue
      if (!line.ground) totals.branchOpeningMm += line.length
      if (!line.ground && line.lateral == null) totals.branchUnresolvedMm += line.length
    }
  }
  return totals
}
