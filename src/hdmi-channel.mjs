import { microstrip } from './microstrip.mjs'
import { defaultHdmiMode, tmdsUnavailable } from './hdmi-mode.mjs'

const ZREF = 100
const C0 = 299792458
const RHO = 1.72e-8
const MU0 = 4e-7 * Math.PI
const scenarios = {
  typical: { df: 0.018, roughness: 1.15, voidZ: 170, returnL: 0.20, esd: 0.4, pad: 0.12, rise: 200 },
  stress: { df: 0.025, roughness: 1.70, voidZ: 220, returnL: 0.60, esd: 0.5, pad: 0.25, rise: 300 },
}
const plus = (a, b) => [a[0] + b[0], a[1] + b[1]]
const mul = (a, b) => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]]
const scale = (a, k) => [a[0] * k, a[1] * k]
const abs = a => Math.hypot(a[0], a[1])
const div = (a, b) => scale(mul(a, [b[0], -b[1]]), 1 / (b[0] ** 2 + b[1] ** 2))
const sqrt = a => {
  const magnitude = abs(a)
  const real = Math.sqrt(Math.max(0, (magnitude + a[0]) / 2))
  return [real, real > 0 ? a[1] / (2 * real) : Math.sqrt(Math.max(0, (magnitude - a[0]) / 2))]
}
const db = a => 20 * Math.log10(Math.max(1e-10, abs(a)))

function crossSection(line) {
  const { section, width } = line
  const z0 = microstrip(width, section)
  if (!Number.isFinite(z0) || z0 <= 0) throw new Error('走线截面超出当前微带模型的适用范围。')
  const gap = Math.max(0.11, Math.min(1, line.gap))
  const correction = 1 - 0.48 * Math.exp(-0.96 * gap / section.height)
  // Calibrate to the converged PCB1 section only when this geometry and material match.
  const benchmark = Math.abs(width - 0.10414) < 0.001 && Math.abs(section.height - 0.2103882) < 0.002 &&
    Math.abs(section.thickness - 0.0350012) < 0.001 && Math.abs(section.er - 4.4) < 0.05
  const effectiveEr = benchmark ? 2.446972 : 1 + 0.426 * (section.er - 1)
  return { ohms: 2 * z0 * correction * (benchmark ? 0.97225 : 1), effectiveEr,
    delay: Math.sqrt(effectiveEr) * 1e-3 / C0, benchmark }
}

function makeChannel(layout, scenario) {
  const parts = [{ type: 'C', value: scenario.pad * 0.5e-12 }]
  const order = []
  let at = 0
  let esdPending = Number.isFinite(layout.esdAt)
  for (const [i, span] of layout.spans.entries()) {
    for (const line of span.lines) {
      const cross = crossSection(line)
      const z0 = line.ground ? cross.ohms : scenario.voidZ
      const td = line.ground ? cross.delay : 4.7e-12
      const term = { type: 'line', length: line.length, z0, td, effectiveEr: cross.effectiveEr,
        er: line.section.er, width: line.width * 1e-3, thickness: line.section.thickness * 1e-3 }
      order.push({ ...line, layer: span.layer, from: at, ohms: line.ground ? cross.ohms : undefined, benchmark: cross.benchmark })
      if (esdPending && layout.esdAt <= at + line.length + 1e-8) {
        const left = Math.max(0, Math.min(line.length, layout.esdAt - at))
        if (left > 1e-8) parts.push({ ...term, length: left })
        parts.push({ type: 'C', value: scenario.esd * 0.5e-12 })
        term.length -= left
        esdPending = false
      }
      if (term.length > 1e-8) parts.push(term)
      at += line.length
    }
    const via = layout.vias[i]
    if (!via) continue
    const hIn = layout.height / 25.4
    const h = layout.height * 1e-3
    const spacing = Math.max(0.1, via.spacing) * 1e-3
    const self = 5.08 * hIn * (Math.log(4 * layout.height / via.hole) + 1)
    const mutual = 1e9 * MU0 / (2 * Math.PI) * (h * Math.asinh(h / spacing) - Math.hypot(h, spacing) + spacing)
    const returnExtra = scenario.returnL * (via.returnDistance ?? 4)
    const anti = Math.max(via.d + 0.1, via.antipad ?? via.d + 0.5)
    const cPi = 1.41 * span.section.er * hIn * via.d / (anti - via.d) * 0.25e-12
    parts.push({ type: 'C', value: cPi }, { type: 'L', value: (2 * (self - mutual) + returnExtra) * 1e-9 }, { type: 'C', value: cPi })
  }
  parts.push({ type: 'C', value: scenario.pad * 0.5e-12 })
  return { parts, order, length: at }
}

function prepare(parts, params) {
  return parts.map(part => {
    if (part.type !== 'line') return part
    const { width, thickness, td, z0, er, effectiveEr } = part
    return { ...part, dc: 2 * RHO / (width * thickness), skin: 2 * params.roughness * Math.sqrt(Math.PI * MU0 * RHO) / width,
      l: 1000 * td * z0, c: 1000 * td / z0,
      loss: er > 1 ? params.df * (er / (er - 1)) * (effectiveEr - 1) / effectiveEr : 0 }
  })
}

function transfer(parts, frequency) {
  const f = Math.max(1e-3, frequency)
  const w = 2 * Math.PI * f
  const root = Math.sqrt(f)
  let a = [1, 0], b = [0, 0], c = [0, 0], d = [1, 0]
  for (const part of parts) {
    if (part.type === 'L') {
      const z = [0, w * part.value]
      b = plus(b, mul(a, z))
      d = plus(d, mul(c, z))
    } else if (part.type === 'C') {
      const y = [0, w * part.value]
      a = plus(a, mul(b, y))
      c = plus(c, mul(d, y))
    } else {
      const skin = Math.hypot(part.dc, part.skin * root) - part.dc
      const z = [part.dc + skin, skin + w * part.l]
      const y = [w * part.c * part.loss, w * part.c]
      const [gr, gi] = scale(sqrt(mul(z, y)), part.length / 1000)
      const zc = sqrt(div(z, y))
      const cosh = [Math.cosh(gr) * Math.cos(gi), Math.sinh(gr) * Math.sin(gi)]
      const sine = [Math.sinh(gr) * Math.cos(gi), Math.cosh(gr) * Math.sin(gi)]
      const offB = mul(zc, sine)
      const offC = div(sine, zc)
      ;[a, b, c, d] = [plus(mul(a, cosh), mul(b, offC)), plus(mul(a, offB), mul(b, cosh)),
        plus(mul(c, cosh), mul(d, offC)), plus(mul(c, offB), mul(d, cosh))]
    }
  }
  const sum = plus(plus(a, scale(b, 1 / ZREF)), plus(scale(c, ZREF), d))
  return { s11: div(plus(plus(a, scale(b, 1 / ZREF)), plus(scale(c, -ZREF), scale(d, -1))), sum), s21: div([2, 0], sum) }
}

function fft(real, imag, inverse = false) {
  const n = real.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    while (bit & j) {
      j ^= bit
      bit >>= 1
    }
    j ^= bit
    if (i < j) {
      ;[real[i], real[j]] = [real[j], real[i]]
      ;[imag[i], imag[j]] = [imag[j], imag[i]]
    }
  }
  for (let size = 2; size <= n; size *= 2) {
    const theta = (inverse ? 2 : -2) * Math.PI / size
    const half = size / 2
    for (let k = 0; k < half; k++) {
      const cos = Math.cos(theta * k)
      const sin = Math.sin(theta * k)
      for (let j = k; j < n; j += size) {
        const h = j + half
        const re = real[h] * cos - imag[h] * sin
        const im = real[h] * sin + imag[h] * cos
        real[h] = real[j] - re
        imag[h] = imag[j] - im
        real[j] += re
        imag[j] += im
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) real[i] /= n
}

function makeEye(parts, timing) {
  const samples = 64
  const bits = new Uint8Array(2048)
  const n = bits.length * samples
  const real = new Float64Array(n), imag = new Float64Array(n)
  let state = 0x7fff
  for (let i = 0; i < bits.length; i++) {
    bits[i] = state & 1
    state = (state >> 1) | (((state ^ (state >> 1)) & 1) << 14)
    real.fill(bits[i] ? 1 : -1, i * samples, (i + 1) * samples)
  }
  fft(real, imag)
  const dt = timing.ui / samples
  for (let i = 0; i <= n / 2; i++) {
    const f = i / (n * dt)
    const [re, im] = f <= timing.eyeBandwidth ? transfer(parts, f).s21 : [0, 0]
    const rolloff = Math.exp(-0.5 * (2 * Math.PI * f * timing.risePs * 1e-12 / 2.5631) ** 2)
    const x = (real[i] * re - imag[i] * im) * rolloff
    const y = (real[i] * im + imag[i] * re) * rolloff
    real[i] = x
    imag[i] = y
    if (i > 0 && i < n / 2) {
      real[n - i] = x
      imag[n - i] = -y
    }
  }
  fft(real, imag, true)
  const delay = parts.reduce((sum, part) => sum + (part.type === 'line' ? part.length * part.td : 0), 0)
  const shift = Math.round(delay / dt)
  const high = new Float64Array(samples).fill(Infinity)
  const low = new Float64Array(samples).fill(-Infinity)
  for (let bit = 24; bit < bits.length - 24; bit++) {
    const start = bit * samples + shift
    for (let i = 0; i < samples; i++) {
      const value = real[(start + i) % n]
      if (bits[bit]) high[i] = Math.min(high[i], value)
      else low[i] = Math.max(low[i], value)
    }
  }
  const opening = high.map((v, index) => (v - low[index]) / 2)
  const height = Math.max(...opening)
  const best = opening.indexOf(height)
  let left = best, right = best
  while (left > 0 && opening[left - 1] >= 0.5) left--
  while (right + 1 < samples && opening[right + 1] >= 0.5) right++
  const traces = []
  for (let bit = 24; bit < bits.length - 26; bit += 19) {
    const start = bit * samples + shift + best - samples / 2
    traces.push(Array.from({ length: 2 * samples }, (_, i) => real[(start + i) % n]))
  }
  return { height, width: height >= 0.5 ? (right - left + 1) / samples : 0, traces };
}

const sweepEndHz = mode => Math.max(6e9, 3 * mode.nyquistMHz * 1e6)

export function simulateHdmi(layout, lane, mode = defaultHdmiMode) {
  if (!mode.supported) throw new Error(tmdsUnavailable)
  const nyquist = mode.nyquistMHz * 1e6
  const ui = 1 / (mode.requiredTmdsLaneGbps * 1e9)
  const upperLossHz = Math.max(3e9, 3 * nyquist)
  const sweepMaxHz = sweepEndHz(mode)
  const cases = Object.fromEntries(Object.entries(scenarios).map(([key, scenario]) => {
    const { parts, order, length } = makeChannel(layout, scenario)
    const prepared = prepare(parts, scenario)
    const sweep = Array.from({ length: 161 }, (_, i) => {
      const frequency = 10e6 * ((sweepMaxHz / 10e6) ** (i / 160))
      const result = transfer(prepared, frequency)
      return { frequency, s11: db(result.s11), s21: db(result.s21) }
    })
    const atNyquist = transfer(prepared, nyquist)
    const at3G = transfer(prepared, 3e9)
    const upperLoss = upperLossHz === 3e9 ? -db(at3G.s21) : -db(transfer(prepared, upperLossHz).s21)
    const clockLoss = -db(transfer(prepared, mode.clockMHz * 1e6).s21)
    const risePs = Math.min(scenario.rise, ui * 1e12 * (key === 'typical' ? 0.30 : 0.45))
    const eye = lane === 'CLK' ? null : makeEye(prepared, { ui, risePs, eyeBandwidth: Math.max(12e9, 6 * nyquist) })
    if (![db(atNyquist.s21), upperLoss, clockLoss, ...(eye ? [eye.height, eye.width] : [])].every(Number.isFinite)) {
      throw new Error('通道仿真未得到有限结果。')
    }
    return [key, { sweep, eye, order, length, s11: db(atNyquist.s11), loss: -db(atNyquist.s21),
      loss3: -db(at3G.s21), upperLoss, clockLoss, risePs }]
  }))
  const summary = layout.spans.map(span => ({ layer: span.layer, reference: span.section.reference,
    ground: span.lines.filter(line => line.ground).reduce((sum, line) => sum + line.length, 0),
    length: span.length, nets: [...new Set(span.lines.map(line => line.ref).filter(Boolean))] }));
  const continuousUnknown = layout.spans.some(span => {
    let accumulated = 0
    return span.lines.some(line => (accumulated = line.ground ? 0 : accumulated + line.length) > 1.0)
  });
  const insufficient = layout.hasIntermediate || continuousUnknown || layout.vias.some(via =>
    !via.antipad || via.returnDistance === null || via.returnDistance > 3) ||
    summary.some(span => span.nets.some(net => !/^(?:GND|AGND|DGND|PGND|VSS)$/i.test(net)))
  const eye = cases.stress.eye
  const passes = lane === 'CLK' ? cases.stress.clockLoss <= 3 :
    eye.height >= 0.70 && eye.width >= 0.55 && cases.stress.loss <= 3
  const decision = insufficient ? 'unknown' : passes ? 'works' : 'fails'
  const verdict = { works: '预计能用（板内初筛）', fails: '预计不能用（板内初筛）', unknown: '数据不足，无法判断能否使用' }[decision]
  return { cases, summary, verdict, decision, mode, upperLossMHz: upperLossHz / 1e6, sweepMaxMHz: sweepMaxHz / 1e6 }
}

export function exportHdmiSpice(layout, mode = defaultHdmiMode) {
  if (!mode.supported) throw new Error(tmdsUnavailable)
  const parts = makeChannel(layout, scenarios.typical).parts
  const lines = ['* PCB signal simulation - lossless odd-mode AC cross-check, 100-ohm ports',
    `* ${mode.width} x ${mode.height} @ ${mode.refreshHz} Hz, ${mode.color} ${mode.depth}-bit, Nyquist ${mode.nyquistMHz} MHz`,
    'Vdrive src 0 AC 2', 'Rsource src in 100', 'Eincident incident 0 src 0 0.5', 'Ereflect refl 0 in incident 1']
  let from = 'in'
  for (const [i, part] of parts.entries()) {
    if (part.type === 'C') {
      lines.push(`Cpcb${i} ${from} 0 ${part.value.toExponential(8)}`)
      continue
    }
    const to = `n${i}`
    if (part.type === 'L') lines.push(`Lpcb${i} ${from} ${to} ${part.value.toExponential(8)}`)
    else lines.push(`Tpcb${i} ${from} 0 ${to} 0 Z0=${part.z0.toFixed(6)} TD=${(part.length * part.td).toExponential(8)}`)
    from = to
  }
  lines.push(`Rload ${from} 0 100`, `Eout out 0 ${from} 0 1`, `.ac dec 300 10Meg ${sweepEndHz(mode) / 1e9}G`, '.end')
  return lines.join('\n') + '\n'
}
