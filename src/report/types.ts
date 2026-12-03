/** 报告页气流符号：吸气为正、呼气为负。设备端实时流目前相反，接入时先换算再交给本类型。 */
export type FlowSign = 'inhale-positive'

export type BreathDirection = 'INHALE' | 'EXHALE'

export type SampleSource = 'simulated' | 'live'

export type FlowSample = {
  /** 训练开始后的秒 */
  t: number
  /** L/min；null 表示该时刻缺失，不得判为有效 */
  flow: number | null
}

export type GuideWindow = {
  loop: number
  direction: BreathDirection
  start: number
  end: number
  /** 该引导段的有效流量阈值。缺省时用会话上的 thresholdLpm。 */
  thresholdLpm?: number
}

export type TrainingSessionInput = {
  source: SampleSource
  modeTitle: string
  userLabel: string
  startedAt: string
  endedAt: string
  impedanceLevel: number
  /** 演示或本次方案的吸呼窗口。暂停不放进 windows，因此不进分母。 */
  windows: GuideWindow[]
  samples: FlowSample[]
  sampleHz: number
  flowSign: FlowSign
  /** 工程暂定，可配置 */
  thresholdLpm: number
  calibration: {
    passed: boolean
    /** 只描述校准动作本身，不把模拟说成已采集设备记录 */
    label: string
  }
  /** 只能由用户手填，禁止用气流推断 */
  selfRating: {
    before: number | null
    after: number | null
  }
  rhythmNote: string
  thresholdNote: string
  criterionNote: string
}

export type CycleCoverage = {
  loop: number
  start: number
  end: number
  ratio: number
  inhaleRatio: number
  exhaleRatio: number
  inhaleQualifiedSeconds: number
  inhalePlannedSeconds: number
  exhaleQualifiedSeconds: number
  exhalePlannedSeconds: number
}

export type TrainingReportMetrics = {
  trainingRatio: number
  inhaleRatio: number
  exhaleRatio: number
  qualifiedSeconds: number
  plannedSeconds: number
  inhaleQualifiedSeconds: number
  inhalePlannedSeconds: number
  exhaleQualifiedSeconds: number
  exhalePlannedSeconds: number
  completedCycles: number
  plannedCycles: number
  breathsPerMinute: number
  inhaleGuideSec: number
  exhaleGuideSec: number
  sampleCompleteness: number
  expectedSamples: number
  recordedSamples: number
  cycles: CycleCoverage[]
  rhythmStability: number
  targetBreathsPerMinute: number
  ieRatio: number
  targetIeRatio: number
  meanInhaleSec: number
  meanExhaleSec: number
  meanInhaleFlow: number
  meanExhaleFlow: number
  peakExhaleLpm: number
  validCycles: number
  invalidCycles: number
}

export type SampleJudgement = {
  sample: FlowSample
  window: GuideWindow | null
  valid: boolean
  reason: 'valid' | 'missing' | 'outside' | 'wrong-direction' | 'below-threshold'
}

/** 真实训练记录以后从这里接入。设备端目前不落盘，页面默认只用模拟源。 */
export type TrainingReportSource = {
  kind: SampleSource
  load: () => Promise<TrainingSessionInput>
}
