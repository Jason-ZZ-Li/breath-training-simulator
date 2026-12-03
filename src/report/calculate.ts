import type {
  BreathDirection,
  FlowSample,
  GuideWindow,
  SampleJudgement,
  TrainingReportMetrics,
  TrainingSessionInput,
} from './types'

const directionSign = (direction: BreathDirection) => (direction === 'INHALE' ? 1 : -1)

export const findWindow = (windows: GuideWindow[], t: number) =>
  windows.find((window) => t >= window.start && t < window.end) ?? null

export const judgeSample = (
  sample: FlowSample,
  windows: GuideWindow[],
  thresholdLpm: number,
): SampleJudgement => {
  if (sample.flow === null || !Number.isFinite(sample.flow)) {
    return { sample, window: findWindow(windows, sample.t), valid: false, reason: 'missing' }
  }
  const window = findWindow(windows, sample.t)
  if (!window) return { sample, window: null, valid: false, reason: 'outside' }
  const sign = directionSign(window.direction)
  const threshold = window.thresholdLpm ?? thresholdLpm
  if (sample.flow * sign <= 0) return { sample, window, valid: false, reason: 'wrong-direction' }
  if (Math.abs(sample.flow) < threshold) return { sample, window, valid: false, reason: 'below-threshold' }
  return { sample, window, valid: true, reason: 'valid' }
}

const sumWindowSeconds = (windows: GuideWindow[], direction?: BreathDirection) =>
  windows
    .filter((window) => direction === undefined || window.direction === direction)
    .reduce((sum, window) => sum + (window.end - window.start), 0)

export const buildReportMetrics = (session: TrainingSessionInput): TrainingReportMetrics => {
  const step = 1 / session.sampleHz
  const judgements = session.samples.map((sample) => judgeSample(sample, session.windows, session.thresholdLpm))
  const qualified = (direction?: BreathDirection) =>
    judgements.reduce((sum, item) => {
      if (!item.valid || !item.window) return sum
      if (direction && item.window.direction !== direction) return sum
      return sum + step
    }, 0)

  const plannedSeconds = sumWindowSeconds(session.windows)
  const inhalePlannedSeconds = sumWindowSeconds(session.windows, 'INHALE')
  const exhalePlannedSeconds = sumWindowSeconds(session.windows, 'EXHALE')
  const qualifiedSeconds = qualified()
  const inhaleQualifiedSeconds = qualified('INHALE')
  const exhaleQualifiedSeconds = qualified('EXHALE')
  const ratio = (part: number, whole: number) => (whole > 0 ? part / whole : 0)

  const loops = [...new Set(session.windows.map((window) => window.loop))].sort((a, b) => a - b)
  const cycles = loops.map((loop) => {
    const rows = session.windows.filter((window) => window.loop === loop)
    const start = Math.min(...rows.map((window) => window.start))
    const end = Math.max(...rows.map((window) => window.end))
    const inhalePlan = sumWindowSeconds(rows, 'INHALE')
    const exhalePlan = sumWindowSeconds(rows, 'EXHALE')
    const inhaleHit = judgements.reduce((sum, item) => (
      item.valid && item.window?.loop === loop && item.window.direction === 'INHALE' ? sum + step : sum
    ), 0)
    const exhaleHit = judgements.reduce((sum, item) => (
      item.valid && item.window?.loop === loop && item.window.direction === 'EXHALE' ? sum + step : sum
    ), 0)
    return {
      loop,
      start,
      end,
      inhaleRatio: ratio(inhaleHit, inhalePlan),
      exhaleRatio: ratio(exhaleHit, exhalePlan),
      ratio: ratio(inhaleHit + exhaleHit, inhalePlan + exhalePlan),
      inhaleQualifiedSeconds: inhaleHit,
      inhalePlannedSeconds: inhalePlan,
      exhaleQualifiedSeconds: exhaleHit,
      exhalePlannedSeconds: exhalePlan,
    }
  })

  const cycleDuration = cycles.length > 0 ? cycles[0].end - cycles[0].start : 0
  const duration = session.samples.length > 0
    ? session.samples[session.samples.length - 1].t + step
    : Math.max(...session.windows.map((window) => window.end), 0)
  const expectedSamples = Math.round(duration * session.sampleHz)
  const recordedSamples = session.samples.filter((sample) => sample.flow !== null).length
  const ratios = cycles.map((cycle) => cycle.ratio)
  const ratioMean = ratios.reduce((sum, item) => sum + item, 0) / (ratios.length || 1)
  const ratioVariance = ratios.reduce((sum, item) => sum + (item - ratioMean) ** 2, 0) / (ratios.length || 1)
  const rhythmStability = Math.max(0, Math.min(1, ratioMean > 0 ? 1 - Math.sqrt(ratioVariance) / ratioMean : 0))
  const meanSpan = (direction: BreathDirection) => {
    const spans = session.windows.filter((window) => window.direction === direction).map((window) => {
      const hits = judgements.filter((item) => item.valid && item.window === window)
      if (hits.length === 0) return 0
      const times = hits.map((item) => item.sample.t)
      return Math.max(...times) - Math.min(...times) + step
    }).filter((span) => span > 0)
    return spans.length > 0 ? spans.reduce((sum, span) => sum + span, 0) / spans.length : 0
  }
  const meanFlow = (direction: BreathDirection) => {
    const values = judgements
      .filter((item) => item.window?.direction === direction && item.sample.flow !== null)
      .map((item) => item.sample.flow as number)
    return values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : 0
  }
  const meanInhaleSec = meanSpan('INHALE')
  const meanExhaleSec = meanSpan('EXHALE')
  const inhaleGuideSec = cycles[0] ? sumWindowSeconds(session.windows.filter((window) => window.loop === cycles[0].loop), 'INHALE') : 0
  const exhaleGuideSec = cycles[0] ? sumWindowSeconds(session.windows.filter((window) => window.loop === cycles[0].loop), 'EXHALE') : 0
  const peakExhaleLpm = session.samples.reduce((peak, sample) => (
    sample.flow !== null && sample.flow < 0 ? Math.max(peak, -sample.flow) : peak
  ), 0)

  return {
    trainingRatio: ratio(qualifiedSeconds, plannedSeconds),
    inhaleRatio: ratio(inhaleQualifiedSeconds, inhalePlannedSeconds),
    exhaleRatio: ratio(exhaleQualifiedSeconds, exhalePlannedSeconds),
    qualifiedSeconds,
    plannedSeconds,
    inhaleQualifiedSeconds,
    inhalePlannedSeconds,
    exhaleQualifiedSeconds,
    exhalePlannedSeconds,
    completedCycles: cycles.filter((cycle) => cycle.end <= duration + 0.001).length,
    plannedCycles: cycles.length,
    breathsPerMinute: cycleDuration > 0 ? 60 / cycleDuration : 0,
    inhaleGuideSec,
    exhaleGuideSec,
    sampleCompleteness: expectedSamples > 0 ? recordedSamples / expectedSamples : 0,
    expectedSamples,
    recordedSamples,
    cycles,
    rhythmStability,
    targetBreathsPerMinute: inhaleGuideSec + exhaleGuideSec > 0 ? 60 / (inhaleGuideSec + exhaleGuideSec) : 0,
    ieRatio: meanInhaleSec > 0 ? meanExhaleSec / meanInhaleSec : 0,
    targetIeRatio: inhaleGuideSec > 0 ? exhaleGuideSec / inhaleGuideSec : 0,
    meanInhaleSec,
    meanExhaleSec,
    meanInhaleFlow: meanFlow('INHALE'),
    meanExhaleFlow: meanFlow('EXHALE'),
    peakExhaleLpm,
    validCycles: cycles.filter((cycle) => cycle.ratio >= 0.7).length,
    invalidCycles: cycles.filter((cycle) => cycle.ratio < 0.7).length,
  }
}
