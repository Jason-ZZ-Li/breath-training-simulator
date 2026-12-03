import type { BlowAttempt, BlowFailure, BlowSample } from './types'

const ADULT_BEV_LITERS = 0.1
const ADULT_BEV_FRACTION = 0.05
const PLATEAU_LITERS = 0.025
const PLATEAU_WINDOW_SEC = 1
const SLOW_RISE_SEC = 0.16

const lerp = (a: number, b: number, t: number) => a + (b - a) * t

const valueAt = (samples: BlowSample[], time: number, pick: (sample: BlowSample) => number) => {
  if (samples.length === 0) return 0
  if (time <= samples[0].t) return pick(samples[0])
  const last = samples[samples.length - 1]
  if (time >= last.t) return pick(last)
  for (let index = 1; index < samples.length; index += 1) {
    const right = samples[index]
    const left = samples[index - 1]
    if (time <= right.t) {
      const span = right.t - left.t
      const mix = span > 0 ? (time - left.t) / span : 0
      return lerp(pick(left), pick(right), mix)
    }
  }
  return pick(last)
}

/** 设备流量 L/min，吸气为负、呼气为正。只保留本次用力呼气。 */
export const samplesFromDeviceFlow = (
  points: Array<{ t: number; flowLpm: number }>,
): BlowSample[] => {
  const samples: BlowSample[] = []
  let volume = 0
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index]
    const previous = points[index - 1]
    const dt = previous ? Math.max(0, point.t - previous.t) : 0
    const flowLps = point.flowLpm / 60
    if (index > 0) {
      const previousFlow = previous.flowLpm / 60
      volume += ((previousFlow + flowLps) / 2) * dt
    }
    samples.push({
      t: point.t,
      flowLps,
      volumeL: volume,
    })
  }
  return samples
}

const hasCough = (samples: BlowSample[], t0: number, pef: number) => {
  const window = samples.filter((sample) => sample.t >= t0 && sample.t <= t0 + 1)
  if (window.length < 4 || pef <= 0) return false
  let reversals = 0
  for (let index = 1; index < window.length - 1; index += 1) {
    const previous = window[index - 1].flowLps
    const current = window[index].flowLps
    const next = window[index + 1].flowLps
    const drop = previous - current
    if (drop > pef * 0.35 && next > current + drop * 0.5) reversals += 1
  }
  return reversals >= 2
}

const reachedPlateau = (samples: BlowSample[]) => {
  if (samples.length < 2) return false
  const end = samples[samples.length - 1].t
  const start = end - PLATEAU_WINDOW_SEC
  if (start <= samples[0].t) return false
  const delta = Math.abs(valueAt(samples, end, (sample) => sample.volumeL) - valueAt(samples, start, (sample) => sample.volumeL))
  return delta < PLATEAU_LITERS
}

export const analyzeBlow = (samples: BlowSample[], index: number): BlowAttempt => {
  const empty = (): BlowAttempt => ({
    index,
    pefLps: 0,
    fev1L: 0,
    fvcL: 0,
    ratio: 0,
    fetSec: 0,
    bevL: 0,
    acceptable: false,
    failures: ['no-effort'],
    samples,
    t0: 0,
    pefTimeSec: 0,
  })
  if (samples.length < 3) return empty()

  let pefIndex = 0
  samples.forEach((sample, sampleIndex) => {
    if (sample.flowLps > samples[pefIndex].flowLps) pefIndex = sampleIndex
  })
  const pef = samples[pefIndex].flowLps
  if (pef < 0.5) return empty()

  const volumeAtPef = Math.max(samples[pefIndex].volumeL, 0)
  const t0 = pef > 0 ? samples[pefIndex].t - volumeAtPef / pef : samples[0].t
  const clampedT0 = Math.max(samples[0].t, Math.min(t0, samples[pefIndex].t))
  const bev = Math.max(0, valueAt(samples, clampedT0, (sample) => sample.volumeL))
  const end = samples[samples.length - 1]
  const fvc = Math.max(0, end.volumeL - bev)
  const fev1 = Math.max(0, valueAt(samples, clampedT0 + 1, (sample) => sample.volumeL) - bev)
  const fet = Math.max(0, end.t - clampedT0)
  const rise = Math.max(0, samples[pefIndex].t - clampedT0)
  const failures: BlowFailure[] = []
  if (fvc < 0.15 && fev1 < 0.1) failures.push('no-effort')
  const bevLimit = Math.max(ADULT_BEV_LITERS, fvc * ADULT_BEV_FRACTION)
  if (!failures.includes('no-effort') && bev > bevLimit) failures.push('slow-start')
  if (!failures.includes('no-effort') && rise > SLOW_RISE_SEC) failures.push('slow-rise')
  if (!failures.includes('no-effort') && hasCough(samples, clampedT0, pef)) failures.push('cough')
  if (!failures.includes('no-effort') && !reachedPlateau(samples) && fet < 15) failures.push('no-plateau')

  return {
    index,
    pefLps: pef,
    fev1L: fev1,
    fvcL: fvc,
    ratio: fvc > 0 ? fev1 / fvc : 0,
    fetSec: fet,
    bevL: bev,
    acceptable: failures.length === 0,
    failures,
    samples,
    t0: clampedT0,
    pefTimeSec: samples[pefIndex].t,
  }
}

export const failureLabel = (failure: BlowFailure) => {
  if (failure === 'no-effort') return '未形成有效用力呼气'
  if (failure === 'slow-start') return '起始不够干脆（回推容积过大）'
  if (failure === 'slow-rise') return '达峰偏慢'
  if (failure === 'cough') return '第一秒内流量明显波动'
  return '呼气未达平台'
}

/** 一次不合格之后，下一回开始前说的一句修正，不解释疾病。 */
export const redoHint = (failure: BlowFailure) => {
  if (failure === 'no-effort') return '这次气不够，下一次要快速用力吹'
  if (failure === 'slow-start' || failure === 'slow-rise') return '下一次一开始就最快最用力'
  if (failure === 'cough') return '中间不要停，一口气吹完'
  return '请一直吹到吹不动'
}
