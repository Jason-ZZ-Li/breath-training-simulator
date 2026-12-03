import type { FlowSample, GuideWindow, TrainingReportSource, TrainingSessionInput } from './types'

/**
 * 报告演示参数，不是已确认的固件参数。
 * 吸气 4 秒、呼气 6 秒、18 个周期、阈值 3 L/min，只用于这条模拟采样。
 */
export const demoPlan = {
  inhaleSec: 4,
  exhaleSec: 6,
  cycles: 18,
  sampleHz: 10,
  thresholdLpm: 3,
  impedanceLevel: 0,
  gapStart: 85,
  gapSec: 2.6,
  weakLoops: [6, 12],
}

const cycleDuration = demoPlan.inhaleSec + demoPlan.exhaleSec

const buildWindows = (): GuideWindow[] => {
  const windows: GuideWindow[] = []
  for (let loop = 1; loop <= demoPlan.cycles; loop += 1) {
    const start = (loop - 1) * cycleDuration
    windows.push({ loop, direction: 'INHALE', start, end: start + demoPlan.inhaleSec })
    windows.push({ loop, direction: 'EXHALE', start: start + demoPlan.inhaleSec, end: start + cycleDuration })
  }
  return windows
}

const peakFor = (loop: number) => (demoPlan.weakLoops.includes(loop) ? 4.2 : 19.5)

/** 10 Hz 双向流量。吸气为正、呼气为负。弱周期和 85 秒附近的缺口由采样本身体现。 */
export const buildSimulatedSamples = (windows: GuideWindow[]): FlowSample[] => {
  const total = demoPlan.cycles * cycleDuration
  const step = 1 / demoPlan.sampleHz
  const samples: FlowSample[] = []
  for (let t = 0; t < total - 1e-9; t = Math.round((t + step) * 10) / 10) {
    const missing = t >= demoPlan.gapStart && t < demoPlan.gapStart + demoPlan.gapSec
    if (missing) {
      samples.push({ t, flow: null })
      continue
    }
    const window = windows.find((item) => t >= item.start && t < item.end)
    if (!window) {
      samples.push({ t, flow: 0 })
      continue
    }
    const u = (t - window.start) / (window.end - window.start)
    const lobe = Math.sin(Math.PI * u)
    const sign = window.direction === 'INHALE' ? 1 : -1
    samples.push({
      t,
      flow: Number((sign * peakFor(window.loop) * lobe).toFixed(2)),
    })
  }
  return samples
}

export const buildSimulatedSession = (): TrainingSessionInput => {
  const windows = buildWindows()
  const started = new Date('2026-09-25T10:20:00')
  const ended = new Date(started.getTime() + demoPlan.cycles * cycleDuration * 1000)
  return {
    source: 'simulated',
    modeTitle: '放松训练',
    userLabel: '示例用户 A001',
    startedAt: started.toISOString(),
    endedAt: ended.toISOString(),
    impedanceLevel: demoPlan.impedanceLevel,
    windows,
    samples: buildSimulatedSamples(windows),
    sampleHz: demoPlan.sampleHz,
    flowSign: 'inhale-positive',
    thresholdLpm: demoPlan.thresholdLpm,
    calibration: { passed: true, label: '通过' },
    selfRating: { before: null, after: null },
    rhythmNote: `演示节律：吸气 ${demoPlan.inhaleSec} 秒 · 呼气 ${demoPlan.exhaleSec} 秒，共 ${demoPlan.cycles} 个周期。这是报告演示参数，不是已确认的固件参数。`,
    thresholdNote: `${demoPlan.thresholdLpm} L/min`,
    criterionNote: '处于对应引导阶段、气流方向相符，且流量绝对值达到阈值。暂停不计入分母，缺失采样不计为有效。',
  }
}

export const simulatedReportSource: TrainingReportSource = {
  kind: 'simulated',
  load: async () => buildSimulatedSession(),
}

/** 预留。设备端目前不保存训练记录，真实页面应在训练过程中接收采样后再调用计算。 */
export const liveReportSource = (load: () => Promise<TrainingSessionInput>): TrainingReportSource => ({
  kind: 'live',
  load,
})
