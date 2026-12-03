/** 自然呼吸分段。设备端吸气为负、呼气为正；低于阈值的气流不算一段呼吸。 */

export const BASELINE_THRESHOLD_LPM = 2
export const BASELINE_DURATION_SEC = 60

const SAMPLE_STEP = 0.1
const MIN_PHASE_SEC = 0.4
const MERGE_GAP_SEC = 0.3

export type BaselineDirection = 'INHALE' | 'EXHALE'

export type BaselinePhase = {
  direction: BaselineDirection
  start: number
  end: number
  peak: number
  mean: number
}

export type BaselineSample = {
  t: number
  /** 报告符号：吸气为正、呼气为负 */
  flow: number
}

export type BaselineReport = {
  startedAt: string
  endedAt: string
  durationSec: number
  thresholdLpm: number
  breathCount: number
  ratePerMin: number
  meanInhaleSec: number
  meanExhaleSec: number
  /** 呼气平均时长 / 吸气平均时长，展示为 1 : ieRatio */
  ieRatio: number
  peakInhale: number
  peakExhale: number
  meanInhaleFlow: number
  meanExhaleFlow: number
  phases: BaselinePhase[]
  samples: BaselineSample[]
}

type DeviceSample = { t: number; flow: number }

type OpenPhase = {
  direction: BaselineDirection
  start: number
  end: number
  flows: number[]
}

const mean = (values: number[]) => (
  values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : 0
)

const directionOf = (flow: number, threshold: number): BaselineDirection | null => {
  if (flow <= -threshold) return 'INHALE'
  if (flow >= threshold) return 'EXHALE'
  return null
}

const closePhase = (phase: OpenPhase): BaselinePhase | null => {
  if (phase.end - phase.start < MIN_PHASE_SEC - 1e-6) return null
  return {
    direction: phase.direction,
    start: phase.start,
    end: phase.end,
    peak: Math.max(...phase.flows),
    mean: mean(phase.flows),
  }
}

export const segmentNaturalBreaths = (
  samples: DeviceSample[],
  threshold = BASELINE_THRESHOLD_LPM,
): BaselinePhase[] => {
  const phases: BaselinePhase[] = []
  let current: OpenPhase | null = null

  const finish = () => {
    if (!current) return
    const closed = closePhase(current)
    if (closed) phases.push(closed)
    current = null
  }

  for (const sample of samples) {
    const direction = directionOf(sample.flow, threshold)
    if (!direction) {
      if (current && sample.t - current.end > MERGE_GAP_SEC) finish()
      continue
    }
    const magnitude = Math.abs(sample.flow)
    if (current && current.direction !== direction) finish()
    if (!current) {
      current = {
        direction,
        start: sample.t,
        end: sample.t + SAMPLE_STEP,
        flows: [],
      }
    }
    current.flows.push(magnitude)
    current.end = Math.max(current.end, sample.t + SAMPLE_STEP)
  }
  finish()
  return phases
}

const countBreaths = (phases: BaselinePhase[]) => {
  let count = 0
  for (let index = 0; index < phases.length - 1; index += 1) {
    if (phases[index].direction === 'INHALE' && phases[index + 1].direction === 'EXHALE') count += 1
  }
  return count
}

export const buildBaselineReport = (input: {
  samples: DeviceSample[]
  startedAt: Date
  endedAt: Date
  durationSec?: number
  thresholdLpm?: number
}): BaselineReport => {
  const thresholdLpm = input.thresholdLpm ?? BASELINE_THRESHOLD_LPM
  const phases = segmentNaturalBreaths(input.samples, thresholdLpm)
  const durationSec = input.durationSec
    ?? (input.samples.length > 0 ? input.samples[input.samples.length - 1].t : BASELINE_DURATION_SEC)
  const weighted = (rows: BaselinePhase[], pick: (phase: BaselinePhase) => number) => {
    const weight = rows.reduce((sum, phase) => sum + (phase.end - phase.start), 0)
    if (weight <= 0) return 0
    return rows.reduce((sum, phase) => sum + pick(phase) * (phase.end - phase.start), 0) / weight
  }
  const inhalePhases = phases.filter((phase) => phase.direction === 'INHALE')
  const exhalePhases = phases.filter((phase) => phase.direction === 'EXHALE')
  const meanInhaleSec = mean(inhalePhases.map((phase) => phase.end - phase.start))
  const meanExhaleSec = mean(exhalePhases.map((phase) => phase.end - phase.start))
  const breathCount = countBreaths(phases)

  return {
    startedAt: input.startedAt.toISOString(),
    endedAt: input.endedAt.toISOString(),
    durationSec,
    thresholdLpm,
    breathCount,
    ratePerMin: durationSec > 0 ? (breathCount / durationSec) * 60 : 0,
    meanInhaleSec,
    meanExhaleSec,
    ieRatio: meanInhaleSec > 0 ? meanExhaleSec / meanInhaleSec : 0,
    peakInhale: inhalePhases.reduce((peak, phase) => Math.max(peak, phase.peak), 0),
    peakExhale: exhalePhases.reduce((peak, phase) => Math.max(peak, phase.peak), 0),
    meanInhaleFlow: weighted(inhalePhases, (phase) => phase.mean),
    meanExhaleFlow: weighted(exhalePhases, (phase) => phase.mean),
    phases,
    samples: input.samples.map((sample) => ({
      t: sample.t,
      flow: Number((-sample.flow).toFixed(2)),
    })),
  }
}
