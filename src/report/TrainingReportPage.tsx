import { useMemo, useRef, useState, type MouseEvent } from 'react'
import { buildReportMetrics, judgeSample } from './calculate'
import type { FlowSample, TrainingSessionInput } from './types'

const chartW = 720
const chartH = 220

const formatClock = (iso: string) => {
  const date = new Date(iso)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const formatDuration = (seconds: number) => {
  const total = Math.max(0, Math.round(seconds))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

const percent = (ratio: number, digits = 1) => `${(ratio * 100).toFixed(digits)}%`

const formatPlanLength = (seconds: number) => {
  if (seconds < 60) return `${Math.round(seconds)} 秒`
  const minutes = seconds / 60
  return `${Number.isInteger(minutes) ? String(minutes) : minutes.toFixed(1)} 分钟`
}

const Icon = ({ d, color }: { d: string; color: string }) => (
  <svg className="train-ico" viewBox="0 0 24 24" aria-hidden="true">
    <path d={d} fill="none" stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)

const phaseLabel = (direction: 'INHALE' | 'EXHALE' | undefined) => {
  if (direction === 'INHALE') return '吸气阶段'
  if (direction === 'EXHALE') return '呼气阶段'
  return '非引导'
}

type BreathGrade = 'excellent' | 'fair' | 'poor'

const breathGrade = (ratio: number): BreathGrade => {
  if (ratio > 0.75) return 'excellent'
  if (ratio >= 0.5) return 'fair'
  return 'poor'
}

const gradeLabel: Record<BreathGrade, string> = {
  excellent: '优秀',
  fair: '一般',
  poor: '不足',
}

const gradeClass = (grade: BreathGrade) => (grade === 'excellent' ? 'good' : grade)

const closenessGrade = (actual: number, target: number, excellent: number, fair: number): BreathGrade => {
  if (!(target > 0)) return 'poor'
  const delta = Math.abs(actual - target) / target
  if (delta <= excellent) return 'excellent'
  if (delta <= fair) return 'fair'
  return 'poor'
}

const breathReason = (ratio: number) => {
  const text = percent(ratio)
  if (ratio > 0.75) return `有效性 ${text}，高于 75%，记为优秀，显示浅绿。`
  if (ratio >= 0.5) return `有效性 ${text}，落在 50% 到 75%，记为一般，显示橙色。`
  return `有效性 ${text}，低于 50%，记为不足，显示红色。`
}

const parameterHelp: Record<string, string> = {
  duration: '左边是呼吸时长：处在引导阶段、方向与引导一致、并且流量达到阈值的时间。右边是这次方案的总时长。',
  finished: '单次有效性高于 75% 记为完成一次。右边是计划次数。',
  ratio: '有效呼吸时间占方案总时长的比例。',
  ratioDonut: '有效呼吸时间占方案总时长的比例。',
  stable: '各次呼吸有效性有多接近。越接近，这个百分比越高。',
  rate: '有呼吸的次数除以总时长（分钟）。目标是 60 除以一个周期的秒数。与目标相差不超过 10% 为优秀，不超过 25% 为一般，超过 25% 为不足。',
  ie: '平均呼气时长除以平均吸气时长。与目标相差不超过 15% 为优秀，不超过 30% 为一般，超过 30% 为不足。',
  peak: '这次训练里，呼气方向出现过的最高流量。',
  curve: '绿底是吸气阶段，橙底是呼气阶段。曲线在 0 线以上为吸气，以下为呼气。',
  validCycles: '单次有效性达到 70% 的次数。',
  invalidCycles: '单次有效性低于 70% 的次数。',
  plannedCycles: '这次方案安排的呼吸次数。',
  inhaleTime: '吸气阶段里，气流达到有效的平均时长。',
  inhaleFlow: '吸气阶段内有读数的采样的平均流量。报告里吸气为正。',
  inhaleCover: '吸气有效时间占吸气计划时间的比例。',
  exhaleTime: '呼气阶段里，气流达到有效的平均时长。',
  exhaleFlow: '呼气阶段内有读数的采样的平均流量。报告里呼气为负。',
  exhaleCover: '呼气有效时间占呼气计划时间的比例。',
  calibration: '开机后连续 2 秒采样，峰值绝对值小于 8 为通过。',
  completeness: '实际采到的点数占应有点数的比例。缺失的点不记为有效。',
  threshold: '流量绝对值达到这个数，并且方向与引导一致，才算有效。',
  bars: '高于 75% 为浅绿、优秀；50% 到 75% 为橙色、一般；低于 50% 为红色、不足。鼠标放在色块上可以看这一次的秒数。',
}

function ParamMark({
  id,
  open,
  align = 'start',
  onToggle,
}: {
  id: string
  open: boolean
  align?: 'start' | 'end'
  onToggle: () => void
}) {
  return (
    <span className={`train-param${align === 'end' ? ' is-end' : ''}`}>
      <button
        type="button"
        className="train-help"
        aria-expanded={open}
        aria-label="这个参数怎么来的"
        onClick={(event) => {
          event.stopPropagation()
          onToggle()
        }}
      >
        ?
      </button>
      {open && <div className="train-help-pop" role="note">{parameterHelp[id]}</div>}
    </span>
  )
}

export default function TrainingReportPage({ session }: { session: TrainingSessionInput | null }) {
  if (!session) {
    return <div className="train-board"><p className="train-board-empty">完成本次训练后，这里会生成本次报告。</p></div>
  }
  return <ReportBody session={session} />
}

function ReportBody({ session }: { session: TrainingSessionInput }) {
  const metrics = useMemo(() => buildReportMetrics(session), [session])
  const chartRef = useRef<SVGSVGElement | null>(null)
  const [hover, setHover] = useState<{ x: number; y: number; sample: FlowSample } | null>(null)
  const [detailOpen, setDetailOpen] = useState(false)
  const [breathHover, setBreathHover] = useState<number | null>(null)
  const [scoreHover, setScoreHover] = useState<'rate' | 'ratio' | null>(null)
  const [helpId, setHelpId] = useState<string | null>(null)
  const scored = session.modeTitle === '放松训练' || session.modeTitle === '睡前训练'
  const mark = (id: string) => scored ? (
    <ParamMark
      id={id}
      align={id === 'stable' || id === 'peak' || id === 'exhaleCover' || id === 'threshold' ? 'end' : 'start'}
      open={helpId === id}
      onToggle={() => setHelpId((current) => current === id ? null : id)}
    />
  ) : null
  const viewEnd = Math.max(...session.windows.map((window) => window.end), 0.1)
  const samples = session.samples.filter((sample) => sample.t >= -0.05 && sample.t <= viewEnd + 0.05)
  const peak = Math.max(15, session.thresholdLpm * 2, ...samples.map((sample) => Math.abs(sample.flow ?? 0)))
  const yLimit = Math.ceil((peak * 1.35) / 5) * 5
  const yPad = 28
  const xOf = (time: number) => (time / viewEnd) * chartW
  const yOf = (flow: number) => chartH / 2 - (flow / yLimit) * (chartH / 2 - yPad)
  const curveSegments: string[] = []
  {
    let current: string[] = []
    samples.forEach((sample) => {
      if (sample.flow === null) {
        if (current.length > 0) curveSegments.push(current.join(' '))
        current = []
        return
      }
      current.push(`${current.length === 0 ? 'M' : 'L'}${xOf(sample.t).toFixed(1)} ${yOf(sample.flow).toFixed(1)}`)
    })
    if (current.length > 0) curveSegments.push(current.join(' '))
  }
  const tickStep = viewEnd <= 20 ? 5 : viewEnd <= 60 ? 10 : 30
  const xTicks = Array.from({ length: Math.floor(viewEnd / tickStep) + 1 }, (_, index) => index * tickStep)
  const hoverJudge = hover ? judgeSample(hover.sample, session.windows, session.thresholdLpm) : null
  const planLength = formatPlanLength(metrics.plannedSeconds)
  const breathedCycles = metrics.cycles.filter((item) => item.inhaleQualifiedSeconds + item.exhaleQualifiedSeconds > 0).length
  const userBreathsPerMinute = metrics.plannedSeconds > 0 ? (breathedCycles * 60) / metrics.plannedSeconds : 0
  const shownBreathsPerMinute = scored ? userBreathsPerMinute : metrics.breathsPerMinute
  const finishedBreaths = metrics.cycles.filter((item) => item.ratio > 0.75).length
  const durationRatio = metrics.plannedSeconds > 0 ? metrics.qualifiedSeconds / metrics.plannedSeconds : 0
  const rateDelta = metrics.targetBreathsPerMinute > 0
    ? Math.abs(shownBreathsPerMinute - metrics.targetBreathsPerMinute) / metrics.targetBreathsPerMinute
    : 0
  const ratioDelta = metrics.targetIeRatio > 0 ? Math.abs(metrics.ieRatio - metrics.targetIeRatio) / metrics.targetIeRatio : 0
  const rateGrade = closenessGrade(shownBreathsPerMinute, metrics.targetBreathsPerMinute, 0.1, 0.25)
  const ratioGrade = closenessGrade(metrics.ieRatio, metrics.targetIeRatio, 0.15, 0.3)
  const rateClose = scored ? rateGrade === 'excellent' : Math.abs(metrics.breathsPerMinute - metrics.targetBreathsPerMinute) <= 0.5
  const ratioClose = scored ? ratioGrade === 'excellent' : metrics.targetIeRatio > 0 && ratioDelta <= 0.15
  const hoveredBreath = metrics.cycles.find((item) => item.loop === breathHover) ?? null
  const stable = metrics.rhythmStability >= 0.75 && metrics.trainingRatio >= 0.7
  const donut = 2 * Math.PI * 42
  const summary = `你已完成 ${planLength}的${session.modeTitle}，吸呼节律${stable ? '较为稳定' : '还有波动'}，有效训练占比 ${percent(metrics.trainingRatio)}。建议保持当前节奏，继续每天进行训练，有助于放松身心、改善呼吸节律。`

  const onMove = (event: MouseEvent<SVGSVGElement>) => {
    const svg = chartRef.current
    if (!svg || samples.length === 0) return
    const rect = svg.getBoundingClientRect()
    const plotLeft = rect.width * (40 / (chartW + 40))
    const plotWidth = rect.width * (chartW / (chartW + 40))
    const time = ((event.clientX - rect.left - plotLeft) / plotWidth) * viewEnd
    let nearest = samples[0]
    for (const sample of samples) {
      if (Math.abs(sample.t - time) < Math.abs(nearest.t - time)) nearest = sample
    }
    setHover({ x: event.clientX - rect.left, y: event.clientY - rect.top, sample: nearest })
  }

  return (
    <div className="train-board">
      <header className="train-board-head">
        <div className="train-board-title">
          <svg className="train-lotus" viewBox="0 0 48 48" aria-hidden="true">
            <rect width="48" height="48" rx="14" fill="#e7f8f2" />
            <path d="M24 34c-7-2-11-8-8-15 2 5 5 7 8 7s6-2 8-7c3 7-1 13-8 15z" fill="#7ddec8" />
            <path d="M24 33c-4-3-6-8-3-14 1 5 3 7 3 7s2-2 3-7c3 6 1 11-3 14z" fill="#14915a" />
          </svg>
          <div>
            <h1>{session.modeTitle}</h1>
            <p>{formatClock(session.startedAt)}–{formatClock(session.endedAt).slice(11)} · {planLength} · 阻抗 {session.impedanceLevel} 档</p>
          </div>
        </div>
        <div className={`train-done${stable ? '' : ' is-soft'}`}>
          <i />
          <div>
            <b>{stable ? '训练完成' : '训练结束'}</b>
            <span>{stable ? '做得很好，继续保持！' : '这次有些波动，下次可以再稳一点。'}</span>
          </div>
        </div>
      </header>

      <section className="train-stats">
        <article>
          <span><Icon color="#3aa0e8" d="M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z" />训练时长{mark('duration')}</span>
          <b>{formatDuration(scored ? metrics.qualifiedSeconds : metrics.plannedSeconds)}</b>
          <small>/ {formatDuration(metrics.plannedSeconds)}</small>
          {scored && <p className="train-compare">呼吸时长 / 总时长</p>}
          <div className="train-meter"><i className="meter-time" style={{ width: `${scored ? Math.min(100, durationRatio * 100) : 100}%` }} /></div>
        </article>
        <article>
          <span><Icon color="#20b38a" d="M12 4v7M8 11c-3 1-4 3-4 6 0 3 2 5 4 5 1 0 2-2 2-4v-7M16 11c3 1 4 3 4 6 0 3-2 5-4 5-1 0-2-2-2-4v-7" />完成呼吸次数{mark('finished')}</span>
          <b>{scored ? finishedBreaths : metrics.completedCycles}</b>
          <small>/ {metrics.plannedCycles} 次</small>
          {scored && <p className="train-compare">单次有效性 &gt; 75%</p>}
          <div className="train-meter"><i className="meter-breath" style={{ width: `${metrics.plannedCycles > 0 ? ((scored ? finishedBreaths : metrics.completedCycles) / metrics.plannedCycles) * 100 : 0}%` }} /></div>
        </article>
        <article>
          <span><Icon color="#f0a04b" d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2z" />有效训练占比{mark('ratio')}</span>
          <b>{percent(metrics.trainingRatio)}</b>
          <div className="train-meter"><i className="meter-ratio" style={{ width: `${Math.min(100, metrics.trainingRatio * 100)}%` }} /></div>
        </article>
        <article>
          <span><Icon color="#20b38a" d="M3 12h4l2-5 3 10 2-5h7" />节律稳定性{mark('stable')}</span>
          <b>{percent(metrics.rhythmStability, 0)}</b>
          <div className="train-meter"><i className="meter-stable" style={{ width: `${Math.min(100, metrics.rhythmStability * 100)}%` }} /></div>
        </article>
      </section>

      <section className="train-substats">
        <article
          onMouseEnter={scored ? () => setScoreHover('rate') : undefined}
          onMouseLeave={scored ? () => setScoreHover(null) : undefined}
        >
          <div className="train-subhead">
            <span><Icon color="#20b38a" d="M4 9h10a3 3 0 1 0-2-2M4 13h14a3 3 0 1 1-2 2M4 17h8" />平均呼吸频率{mark('rate')}</span>
            <em className={scored ? gradeClass(rateGrade) : (rateClose ? 'good' : '')}>{scored ? gradeLabel[rateGrade] : (rateClose ? '接近目标' : '偏离目标')}</em>
          </div>
          <b>{shownBreathsPerMinute.toFixed(1)} <small>次/分钟</small></b>
          <p>目标 {metrics.targetBreathsPerMinute.toFixed(0)} 次/分钟</p>
          {scored && <p className="train-rule">与目标相差 ≤10% 优秀，≤25% 一般，超过 25% 不足</p>}
          {scored && scoreHover === 'rate' && (
            <div className="train-score-tip">
              <b>本次 {shownBreathsPerMinute.toFixed(1)} 次/分钟，目标 {metrics.targetBreathsPerMinute.toFixed(1)} 次/分钟</b>
              <span>{breathedCycles} 次有呼吸，总时长 {formatDuration(metrics.plannedSeconds)}，相差 {(rateDelta * 100).toFixed(1)}%</span>
              <span>相差不超过 10% 记为优秀，不超过 25% 记为一般，超过 25% 记为不足。因此是{gradeLabel[rateGrade]}。</span>
            </div>
          )}
        </article>
        <article
          onMouseEnter={scored ? () => setScoreHover('ratio') : undefined}
          onMouseLeave={scored ? () => setScoreHover(null) : undefined}
        >
          <div className="train-subhead">
            <span><Icon color="#3aa0e8" d="M3 15c2-7 4-7 6 0s4 7 6 0 4-7 6 0" />平均吸呼比 (I:E){mark('ie')}</span>
            <em className={scored ? gradeClass(ratioGrade) : (ratioClose ? 'good' : '')}>{scored ? gradeLabel[ratioGrade] : (ratioClose ? '良好' : '偏离')}</em>
          </div>
          <b>1 : {metrics.ieRatio.toFixed(2)}</b>
          <p>目标 1 : {metrics.targetIeRatio.toFixed(1)}（{metrics.inhaleGuideSec.toFixed(0)} 秒 : {metrics.exhaleGuideSec.toFixed(0)} 秒）</p>
          {scored && <p className="train-rule">与目标相差 ≤15% 优秀，≤30% 一般，超过 30% 不足</p>}
          {scored && scoreHover === 'ratio' && (
            <div className="train-score-tip">
              <b>本次 1 : {metrics.ieRatio.toFixed(2)}，目标 1 : {metrics.targetIeRatio.toFixed(2)}</b>
              <span>平均吸气 {metrics.meanInhaleSec.toFixed(1)} 秒，平均呼气 {metrics.meanExhaleSec.toFixed(1)} 秒，相差 {(ratioDelta * 100).toFixed(1)}%</span>
              <span>相差不超过 15% 记为优秀，不超过 30% 记为一般，超过 30% 记为不足。因此是{gradeLabel[ratioGrade]}。</span>
            </div>
          )}
        </article>
        <article>
          <span><Icon color="#3aa0e8" d="M4 16c2-2 3-7 5-7s3 9 5 9 3-6 6-7" />最大呼气流速{mark('peak')}</span>
          <b>{metrics.peakExhaleLpm.toFixed(0)} <small>L/min</small></b>
          <p>本次训练的最高呼气流速</p>
        </article>
      </section>

      <section className="train-card">
        <div className="train-card-head">
          <h2>呼吸节律曲线{mark('curve')}</h2>
          <div className="train-legend">
            <span><i className="inhale" />吸气阶段（{metrics.inhaleGuideSec.toFixed(0)} s）</span>
            <span><i className="exhale" />呼气阶段（{metrics.exhaleGuideSec.toFixed(0)} s）</span>
            <span><i className="zero" />0 基线</span>
          </div>
        </div>
        <div className="train-plot">
          <span className="train-ylabel">流速 (L/min)</span>
          <div className="train-chart">
            <svg
              ref={chartRef}
              viewBox={`-40 0 ${chartW + 40} ${chartH}`}
              preserveAspectRatio="xMinYMid meet"
              role="img"
              aria-label="呼吸节律曲线"
              onMouseMove={onMove}
              onMouseLeave={() => setHover(null)}
            >
              {session.windows.map((window) => (
                <rect
                  key={`${window.loop}-${window.direction}-${window.start}`}
                  className={window.direction === 'INHALE' ? 'inhale' : 'exhale'}
                  x={xOf(window.start)}
                  y="0"
                  width={Math.max(xOf(window.end) - xOf(window.start), 0)}
                  height={chartH}
                />
              ))}
              <line className="zero" x1="0" x2={chartW} y1={yOf(0)} y2={yOf(0)} />
              {curveSegments.map((segment, index) => <path key={index} d={segment} />)}
              <text className="axis" x="-6" y={yOf(yLimit)} textAnchor="end" dominantBaseline="middle">{yLimit.toFixed(0)}</text>
              <text className="axis" x="-6" y={yOf(0)} textAnchor="end" dominantBaseline="middle">0</text>
              <text className="axis" x="-6" y={yOf(-yLimit)} textAnchor="end" dominantBaseline="middle">{-yLimit.toFixed(0)}</text>
            </svg>
            {hover && hoverJudge && (
              <div className="train-tip" style={{ left: hover.x, top: hover.y }}>
                <b>{hover.sample.t.toFixed(1)} 秒 · {phaseLabel(hoverJudge.window?.direction)}</b>
                <span>{hover.sample.flow === null ? '流量缺失' : `${hover.sample.flow.toFixed(1)} L/min`}</span>
              </div>
            )}
            <div className="train-x">
              {xTicks.map((tick) => (
                <span key={tick} style={{ left: `${((40 + (tick / viewEnd) * chartW) / (chartW + 40)) * 100}%` }}>{tick}</span>
              ))}
              <b>时间 (秒)</b>
            </div>
          </div>
        </div>
      </section>

      <section className="train-card">
        <div className="train-card-head">
          <h2>呼吸节律分析</h2>
          <button type="button" onClick={() => setDetailOpen((open) => !open)}>{detailOpen ? '收起详细数据' : '查看详细数据'} ›</button>
        </div>
        <div className="train-analysis">
          <div className="train-donut">
            <svg viewBox="0 0 120 120" aria-hidden="true">
              <circle cx="60" cy="60" r="42" />
              <circle cx="60" cy="60" r="42" strokeDasharray={`${metrics.trainingRatio * donut} ${donut}`} />
            </svg>
            <div>
              <b>{percent(metrics.trainingRatio)}</b>
              <span>有效训练占比{mark('ratioDonut')}</span>
            </div>
          </div>
          <dl>
            <div><dt>有效呼吸周期{mark('validCycles')}</dt><dd>{metrics.validCycles} 次</dd></div>
            <div><dt>无效呼吸周期{mark('invalidCycles')}</dt><dd>{metrics.invalidCycles} 次</dd></div>
            <div><dt>总呼吸周期{mark('plannedCycles')}</dt><dd>{metrics.plannedCycles} 次</dd></div>
          </dl>
          <div className="train-phase">
            <h3><Icon color="#3aa0e8" d="M3 14c2-6 4-6 6 0s4 6 6 0 4-6 6 0" />吸气阶段</h3>
            <p><span>平均时长{mark('inhaleTime')}</span><b>{metrics.meanInhaleSec.toFixed(1)} s</b></p>
            <p><span>平均流量{mark('inhaleFlow')}</span><b>{metrics.meanInhaleFlow.toFixed(1)} L/min</b></p>
            <p><span>有效覆盖率{mark('inhaleCover')}</span><b>{percent(metrics.inhaleRatio)}</b></p>
          </div>
          <div className="train-phase exhale">
            <h3><Icon color="#f0a04b" d="M3 12h4l2-4 3 8 2-4h7" />呼气阶段</h3>
            <p><span>平均时长{mark('exhaleTime')}</span><b>{metrics.meanExhaleSec.toFixed(1)} s</b></p>
            <p><span>平均流量{mark('exhaleFlow')}</span><b>{metrics.meanExhaleFlow.toFixed(1)} L/min</b></p>
            <p><span>有效覆盖率{mark('exhaleCover')}</span><b>{percent(metrics.exhaleRatio)}</b></p>
          </div>
        </div>
        {detailOpen && (
          <dl className="train-detail">
            <div><dt>零点校准{mark('calibration')}</dt><dd>{session.calibration.label}</dd></div>
            <div><dt>采样完整率{mark('completeness')}</dt><dd>{percent(metrics.sampleCompleteness)}</dd></div>
            <div><dt>有效流量阈值{mark('threshold')}</dt><dd>{session.thresholdLpm} L/min</dd></div>
          </dl>
        )}
      </section>

      <section className="train-card">
        <div className="train-card-head">
          <h2>每次呼吸的有效性{mark('bars')}</h2>
          <div className="train-legend">
            {scored ? (
              <>
                <span><i className="excellent" />优秀 &gt;75%</span>
                <span><i className="fair" />一般 50%–75%</span>
                <span><i className="poor" />不足 &lt;50%</span>
              </>
            ) : (
              <>
                <span><i className="valid" />有效周期（≥70%）</span>
                <span><i className="invalid" />无效周期（&lt;70%）</span>
              </>
            )}
          </div>
        </div>
        <div className="train-bars" onMouseLeave={() => setBreathHover(null)}>
          {metrics.cycles.map((item) => (
            <div
              key={item.loop}
              onMouseEnter={scored ? () => setBreathHover(item.loop) : undefined}
            >
              <i className={scored ? breathGrade(item.ratio) : (item.ratio < 0.7 ? 'invalid' : 'valid')} />
              <span>{item.loop}</span>
            </div>
          ))}
        </div>
        {scored && hoveredBreath && (
          <div className="train-breath-tip">
            <b>第 {hoveredBreath.loop} 次 · {gradeLabel[breathGrade(hoveredBreath.ratio)]}</b>
            <span>
              整体 {percent(hoveredBreath.ratio)}，有效 {(hoveredBreath.inhaleQualifiedSeconds + hoveredBreath.exhaleQualifiedSeconds).toFixed(1)} 秒 / 计划 {(hoveredBreath.inhalePlannedSeconds + hoveredBreath.exhalePlannedSeconds).toFixed(0)} 秒
            </span>
            <span>
              吸气 {hoveredBreath.inhaleQualifiedSeconds.toFixed(1)} 秒 / {hoveredBreath.inhalePlannedSeconds.toFixed(0)} 秒（{percent(hoveredBreath.inhaleRatio)}）
            </span>
            <span>
              呼气 {hoveredBreath.exhaleQualifiedSeconds.toFixed(1)} 秒 / {hoveredBreath.exhalePlannedSeconds.toFixed(0)} 秒（{percent(hoveredBreath.exhaleRatio)}）
            </span>
            <span>{breathReason(hoveredBreath.ratio)}</span>
          </div>
        )}
      </section>

      <section className="train-summary">
        <b><i />本次训练小结</b>
        <p>{summary}</p>
      </section>
    </div>
  )
}
