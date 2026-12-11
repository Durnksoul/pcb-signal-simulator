const milToMm = 0.0254
const outerLayers = [1, 2]
export const layerName = id => ({ 1: '顶层', 2: '底层' })[id] || `图层 ${id}`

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

// Hammerstad–Jensen quasi-static microstrip with the finite conductor width correction.
// https://qucs.sourceforge.net/tech/node75.html
export function microstrip(width, { height, thickness, er }) {
  return microstripParameters(width, { height, thickness, er })?.ohms ?? null
}

export function microstripParameters(width, { height, thickness, er }) {
  const ratio = width / height
  const copperRatio = thickness / height
  if (ratio < 0.01 || ratio > 100 || copperRatio >= 1) return null
  const correction = copperRatio / Math.PI * Math.log1p(4 * Math.E * Math.tanh(Math.sqrt(6.517 * ratio)) ** 2 / copperRatio)
  const u = ratio + correction * (1 + 1 / Math.cosh(Math.sqrt(er - 1))) / 2
  const a = 1 + Math.log((u ** 4 + (u / 52) ** 2) / (u ** 4 + 0.432)) / 49 + Math.log1p((u / 18.1) ** 3) / 18.7
  const b = 0.564 * ((er - 0.9) / (er + 3)) ** 0.053
  const effectiveEr = (er + 1 + (er - 1) * (1 + 10 / u) ** (-a * b)) / 2
  const shape = 6 + (2 * Math.PI - 6) * Math.exp(-((30.666 / u) ** 0.7528))
  const ohms = 60 * Math.log(shape / u + Math.hypot(1, 2 / u)) / Math.sqrt(effectiveEr)
  return { ohms, effectiveEr }
}
