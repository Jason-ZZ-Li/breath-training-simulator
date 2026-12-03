import { buildBaselineReport, type BaselineReport } from './baseline'
import { buildSimulatedSession } from './mockSession'
import type { FlowSample, GuideWindow, TrainingSessionInput } from './types'
import { analyzeBlow, samplesFromDeviceFlow } from '../spirometry/maneuver'
import type { BlowAttempt, SpirometryReport } from '../spirometry/types'

export type SimReportKind = 'relax' | 'sleep' | 'pre' | 'post' | 'measure' | 'pft'

export const simReportOptions: { key: SimReportKind; label: string }[] = [
  { key: 'relax', label: '放松训练' },
  { key: 'sleep', label: '睡前训练' },
  { key: 'pre', label: '运动前训练' },
  { key: 'post', label: '运动后慢呼吸引导' },
  { key: 'measure', label: '基础数据测量' },
  { key: 'pft', label: '肺功能检查' },
]

type TrainPlan = {
  title: string
  inhaleSec: number
  exhaleSec: number
  cycles: number
  thresholdLpm: number
  impedanceLevel: number
  exhaleFirst: boolean
  weakLoops: number[]
  gapStart: number
  gapSec: number
  startedAt: string
}

const sampleHz = 10

const buildWindows = (plan: TrainPlan): GuideWindow[] => {
  const cycle = plan.inhaleSec + plan.exhaleSec
  const windows: GuideWindow[] = []
  for (let loop = 1; loop <= plan.cycles; loop += 1) {
    const start = (loop - 1) * cycle
    const first = plan.exhaleFirst
      ? { direction: 'EXHALE' as const, duration: plan.exhaleSec }
      : { direction: 'INHALE' as const, duration: plan.inhaleSec }
    const second = plan.exhaleFirst
      ? { direction: 'INHALE' as const, duration: plan.inhaleSec }
      : { direction: 'EXHALE' as const, duration: plan.exhaleSec }
    windows.push({
      loop,
      direction: first.direction,
      start,
      end: start + first.duration,
      thresholdLpm: plan.thresholdLpm,
    })
    windows.push({
      loop,
      direction: second.direction,
      start: start + first.duration,
      end: start + cycle,
      thresholdLpm: plan.thresholdLpm,
    })
  }
  return windows
}

const buildTrainingSession = (plan: TrainPlan): TrainingSessionInput => {
  const windows = buildWindows(plan)
  const cycle = plan.inhaleSec + plan.exhaleSec
  const total = plan.cycles * cycle
  const step = 1 / sampleHz
  const samples: FlowSample[] = []
  for (let t = 0; t < total - 1e-9; t = Math.round((t + step) * 10) / 10) {
    if (t >= plan.gapStart && t < plan.gapStart + plan.gapSec) {
      samples.push({ t, flow: null })
      continue
    }
    const window = windows.find((item) => t >= item.start && t < item.end)
    if (!window) {
      samples.push({ t, flow: 0 })
      continue
    }
    const span = window.end - window.start
    const lobe = span > 0 ? Math.sin(Math.PI * ((t - window.start) / span)) : 0
    const peak = plan.weakLoops.includes(window.loop) ? plan.thresholdLpm + 1.2 : 19.5
    const sign = window.direction === 'INHALE' ? 1 : -1
    samples.push({ t, flow: Number((sign * peak * lobe).toFixed(2)) })
  }
  const started = new Date(plan.startedAt)
  const ended = new Date(started.getTime() + total * 1000)
  const order = plan.exhaleFirst ? `先呼气 ${plan.exhaleSec} 秒，再吸气 ${plan.inhaleSec} 秒` : `吸气 ${plan.inhaleSec} 秒 · 呼气 ${plan.exhaleSec} 秒`
  return {
    source: 'simulated',
    modeTitle: plan.title,
    userLabel: '示例用户 A001',
    startedAt: started.toISOString(),
    endedAt: ended.toISOString(),
    impedanceLevel: plan.impedanceLevel,
    windows,
    samples,
    sampleHz,
    flowSign: 'inhale-positive',
    thresholdLpm: plan.thresholdLpm,
    calibration: { passed: true, label: '通过' },
    selfRating: { before: null, after: null },
    rhythmNote: `模拟节律：${order}，共 ${plan.cycles} 个周期。用于预览报告版式。`,
    thresholdNote: `${plan.thresholdLpm} L/min`,
    criterionNote: '处于对应引导阶段、气流方向相符，且流量绝对值达到阈值。暂停不计入分母，缺失采样不计为有效。',
  }
}

const baselineReport = (): BaselineReport => {
  const started = new Date('2026-10-05T19:40:00')
  const durationSec = 60
  const cycle = 5
  const samples = []
  for (let t = 0; t <= durationSec; t = Math.round((t + 0.1) * 10) / 10) {
    const local = t % cycle
    let flow = 0
    if (local < 2) flow = -18 * Math.sin((Math.PI * local) / 2)
    else if (local < 4.5) flow = 16 * Math.sin((Math.PI * (local - 2)) / 2.5)
    samples.push({ t, flow: Number(flow.toFixed(2)) })
  }
  return buildBaselineReport({
    samples,
    startedAt: started,
    endedAt: new Date(started.getTime() + durationSec * 1000),
    durationSec,
  })
}

/** 快速达峰、末段贴近平台。咳嗽尝试在第一秒里加两段回落。 */
const forcedBlow = (peakLps: number, tau: number, cough: boolean) => {
  const riseSec = 0.07
  const decaySec = 5.5
  const plateauSec = 1.3
  const total = riseSec + decaySec + plateauSec
  const points: Array<{ t: number; flowLpm: number }> = []
  for (let t = 0; t <= total + 1e-9; t = Math.round((t + 0.02) * 100) / 100) {
    let flowLps = 0.008
    if (t < riseSec) flowLps = peakLps * (t / riseSec)
    else if (t < riseSec + decaySec) flowLps = peakLps * Math.exp(-(t - riseSec) / tau)
    if (cough && (Math.abs(t - 0.32) < 0.011 || Math.abs(t - 0.52) < 0.011)) flowLps *= 0.2
    points.push({ t, flowLpm: flowLps * 60 })
  }
  return points
}

const spirometryReport = (): SpirometryReport => {
  const specs = [
    { peak: 7.2, tau: 0.72, cough: false },
    { peak: 6.8, tau: 0.7, cough: true },
    { peak: 6.6, tau: 0.68, cough: false },
    { peak: 7.6, tau: 0.75, cough: false },
  ]
  const attempts: BlowAttempt[] = specs.map((spec, index) => (
    analyzeBlow(samplesFromDeviceFlow(forcedBlow(spec.peak, spec.tau, spec.cough)), index + 1)
  ))
  const started = new Date('2026-10-05T19:50:00')
  return {
    startedAt: started.toISOString(),
    endedAt: new Date(started.getTime() + 4 * 60 * 1000).toISOString(),
    source: 'simulated',
    deviceId: 'SIM-PFT',
    calibrated: true,
    endReason: 'three-acceptable',
    attempts,
  }
}

export type SimulatedReportCatalog = {
  training: Record<'relax' | 'sleep' | 'pre' | 'post', TrainingSessionInput>
  baseline: BaselineReport
  spirometry: SpirometryReport
}

export const buildSimulatedReportCatalog = (): SimulatedReportCatalog => ({
  training: {
    relax: buildSimulatedSession(),
    sleep: buildTrainingSession({
      title: '睡前训练',
      inhaleSec: 3,
      exhaleSec: 7,
      cycles: 30,
      thresholdLpm: 3,
      impedanceLevel: 0,
      exhaleFirst: false,
      weakLoops: [4, 15, 26],
      gapStart: 120,
      gapSec: 2.4,
      startedAt: '2026-10-05T21:30:00',
    }),
    pre: buildTrainingSession({
      title: '运动前训练',
      inhaleSec: 5,
      exhaleSec: 5,
      cycles: 60,
      thresholdLpm: 5,
      impedanceLevel: 2,
      exhaleFirst: true,
      weakLoops: [8, 24, 48],
      gapStart: 250,
      gapSec: 3,
      startedAt: '2026-10-05T18:10:00',
    }),
    post: buildTrainingSession({
      title: '运动后慢呼吸引导',
      inhaleSec: 4,
      exhaleSec: 6,
      cycles: 30,
      thresholdLpm: 3,
      impedanceLevel: 0,
      exhaleFirst: false,
      weakLoops: [5, 18],
      gapStart: 70,
      gapSec: 2.2,
      startedAt: '2026-10-05T18:40:00',
    }),
  },
  baseline: baselineReport(),
  spirometry: spirometryReport(),
})
