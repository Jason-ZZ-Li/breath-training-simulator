import type { BreathDirection, FlowSample, GuideWindow, TrainingSessionInput } from './types'

export type LivePlanAction = {
  direction: BreathDirection
  duration: number
  holdDuration: number
  threshold: number
}

export const buildGuideWindows = (actions: LivePlanAction[], loopCount: number): GuideWindow[] => {
  const steps = actions.flatMap((action) => [
    { direction: action.direction, duration: action.duration, threshold: action.threshold, breath: true },
    { direction: action.direction, duration: action.holdDuration, threshold: action.threshold, breath: false },
  ])
  const cycleDuration = steps.reduce((sum, step) => sum + step.duration, 0)
  const windows: GuideWindow[] = []
  for (let loop = 1; loop <= loopCount; loop += 1) {
    let cursor = (loop - 1) * cycleDuration
    for (const step of steps) {
      const start = cursor
      cursor += step.duration
      if (!step.breath || step.duration <= 0) continue
      windows.push({
        loop,
        direction: step.direction,
        start,
        end: cursor,
        thresholdLpm: step.threshold,
      })
    }
  }
  return windows
}

/** 设备端吸气为负、呼气为正；报告页相反，这里先换算。 */
export const buildLiveSession = (input: {
  actions: LivePlanAction[]
  loopCount: number
  samples: Array<{ t: number; flow: number }>
  modeTitle: string
  userLabel: string
  startedAt: Date
  endedAt: Date
  calibrated: boolean
}): TrainingSessionInput => {
  const windows = buildGuideWindows(input.actions, input.loopCount)
  const thresholdLpm = windows.find((window) => window.thresholdLpm !== undefined)?.thresholdLpm ?? 3
  const samples: FlowSample[] = input.samples.map((sample) => ({
    t: sample.t,
    flow: Number((-sample.flow).toFixed(2)),
  }))
  return {
    source: 'live',
    modeTitle: input.modeTitle,
    userLabel: input.userLabel,
    startedAt: input.startedAt.toISOString(),
    endedAt: input.endedAt.toISOString(),
    impedanceLevel: 0,
    windows,
    samples,
    sampleHz: 10,
    flowSign: 'inhale-positive',
    thresholdLpm,
    calibration: {
      passed: input.calibrated,
      label: input.calibrated ? '通过' : '未校准',
    },
    selfRating: { before: null, after: null },
    rhythmNote: '',
    thresholdNote: `${thresholdLpm} L/min`,
    criterionNote: '',
  }
}
