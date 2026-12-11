export const resolutions = {
  '720p': { width: 1280, height: 720, label: '720p · 1280 × 720', cta: { 24: 59.4, 25: 74.25, 30: 74.25, 50: 74.25, 60: 74.25, 100: 148.5, 120: 148.5 } },
  '1080p': { width: 1920, height: 1080, label: '1080p · 1920 × 1080', cta: { 24: 74.25, 25: 74.25, 30: 74.25, 50: 148.5, 60: 148.5, 100: 297, 120: 297 } },
  '1200p': { width: 1920, height: 1200, label: '1200p · 1920 × 1200' },
  '1440p': { width: 2560, height: 1440, label: '1440p · 2560 × 1440' },
  '1600p': { width: 2560, height: 1600, label: '1600p · 2560 × 1600' },
  'uwfhd': { width: 2560, height: 1080, label: '超宽 1080p · 2560 × 1080' },
  'uwqhd': { width: 3440, height: 1440, label: '超宽 1440p · 3440 × 1440' },
  'uw1600': { width: 3840, height: 1600, label: '超宽 1600p · 3840 × 1600' },
  'dqhd': { width: 5120, height: 1440, label: '双 QHD · 5120 × 1440' },
  '4k': { width: 3840, height: 2160, label: '4K UHD · 3840 × 2160', cta: { 24: 297, 25: 297, 30: 297, 50: 594, 60: 594, 100: 1188, 120: 1188 } },
  '5k2k': { width: 5120, height: 2160, label: '超宽 5K2K · 5120 × 2160' },
  '5k': { width: 5120, height: 2880, label: '5K · 5120 × 2880' },
  '8k': { width: 7680, height: 4320, label: '8K UHD · 7680 × 4320', cta: { 24: 1188, 25: 1188, 30: 1188, 50: 2376, 60: 2376, 100: 4752, 120: 4752 } },
}

export const commonRefreshRates = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 75, 90, 100, 119.88, 120, 144, 160,
  165, 175, 180, 200, 240, 280, 300, 320, 360, 480, 500, 540]
const fractional = { 23.976: 24, 29.97: 30, 59.94: 60, 119.88: 120 }
const colorFormats = { rgb: { label: 'RGB / 4:4:4' }, y420: { label: 'YCbCr 4:2:0' } }

export const tmdsUnavailable = '所选档位超出 TMDS 带宽，需另评 FRL 或调整色度及位深。'

function reducedBlankingClock(width, height, hz) {
  // CVT-RBv2 standard non-video-optimized estimates. EDID timings can override this clock.
  const estimatedLineUs = (1e6 / hz - 460) / height
  const verticalBlank = Math.max(15, Math.floor(460 / estimatedLineUs) + 1)
  return Math.floor((width + 80) * (height + verticalBlank) * hz / 1000) / 1000
}

export function resolveHdmiMode(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new Error('档位设置须为对象。')
  const { resolution = '1080p', refreshHz = 60, color = 'rgb', depth = 8, pixelClockMHz } = options
  if (!Object.hasOwn(resolutions, resolution) || !Object.hasOwn(colorFormats, color) ||
      !Number.isFinite(refreshHz) || refreshHz < 20 || refreshHz > 1000 || ![8, 10, 12].includes(depth)) {
    throw new Error('请输入有效的分辨率、20–1000 Hz 刷新率及色深。')
  }
  if (pixelClockMHz != null && (!Number.isFinite(pixelClockMHz) || pixelClockMHz <= 0 || pixelClockMHz > 16000)) {
    throw new Error('像素时钟须为大于 0 且不超过 16000 MHz 的数值。')
  }
  const preset = resolutions[resolution]
  if (pixelClockMHz != null && pixelClockMHz * 1e6 < preset.width * preset.height * refreshHz) {
    throw new Error('像素时钟低于该分辨率和刷新率所需的有效像素速率。')
  }
  const nominal = preset.cta?.[fractional[refreshHz] ?? refreshHz]
  const clock = pixelClockMHz ?? (nominal ? nominal / (fractional[refreshHz] ? 1.001 : 1) :
    reducedBlankingClock(preset.width, preset.height, refreshHz))
  const tmdsCharacterMHz = clock * (color === 'y420' ? 0.5 : 1) * depth / 8
  const supported = tmdsCharacterMHz <= 600.000001
  const scrambling = tmdsCharacterMHz > 340
  const link = supported ? (scrambling ? 'tmds-scdc' : 'tmds') : 'frl-required'
  return {
    width: preset.width, height: preset.height, refreshHz, color, depth, pixelClockMHz: clock,
    timingSource: pixelClockMHz != null ? 'edid' : nominal ? 'cta' : 'rb2',
    tmdsCharacterMHz,
    requiredTmdsLaneGbps: tmdsCharacterMHz / 100,
    supported, link,
    // These are actual TMDS frequencies only inside the TMDS bandwidth ceiling.
    clockMHz: supported ? tmdsCharacterMHz / (scrambling ? 4 : 1) : null,
    nyquistMHz: supported ? tmdsCharacterMHz * 5 : null,
    label: `${preset.width} × ${preset.height} @ ${refreshHz} Hz · ${colorFormats[color].label} ${depth}-bit`,
  }
}

export const defaultHdmiMode = Object.freeze(resolveHdmiMode())

export function hdmiComparisonModes({ color = 'rgb', depth = 8 } = {}) {
  return [['720p', 60], ['1080p', 60], ['1080p', 120], ['1440p', 60], ['1440p', 144],
    ['4k', 30], ['4k', 60], ['4k', 120], ['8k', 60]]
    .map(([resolution, refreshHz]) => resolveHdmiMode({ resolution, refreshHz, color, depth }))
}

export function hdmiPortDecision(channels) {
  if (channels.some(channel => channel.decision === 'fails')) return 'fails'
  if (channels.some(channel => channel.decision === 'unknown') || channels.length !== 4) return 'unknown'
  return channels.some(channel => channel.decision === 'conditional') ? 'conditional' : 'works'
}
