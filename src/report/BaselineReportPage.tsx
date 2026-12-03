import { useMemo, useRef, useState, type MouseEvent } from 'react'
import type { BaselineReport, BaselineSample } from './baseline'

const chartW = 720
const chartH = 220

const formatClock = (iso: string) => {
  const date = new Date(iso)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const seconds = (value: number) => (value > 0 ? `${value.toFixed(1)} 秒` : '—')
const flowText = (value: number) => (value > 0 ? value.toFixed(1) : '—')

export default function BaselineReportPage({ report }: { report: BaselineReport }) {
  const chartRef = useRef<SVGSVGElement | null>(null)
  const [hover, setHover] = useState<{ x: number; y: number; sample: BaselineSample } | null>(null)
  const viewEnd = Math.max(report.durationSec, ...report.samples.map((sample) => sample.t), 0.1)
  const geometry = useMemo(() => {
    const peak = Math.max(15, ...report.samples.map((sample) => Math.abs(sample.flow)))
    const yLimit = Math.ceil((peak * 1.25) / 5) * 5
    const yPad = 28
    const xOf = (time: number) => (time / viewEnd) * chartW
    const yOf = (flow: number) => chartH / 2 - (flow / yLimit) * (chartH / 2 - yPad)
    const parts: string[] = []
    let current: string[] = []
    report.samples.forEach((sample) => {
      current.push(`${current.length === 0 ? 'M' : 'L'}${xOf(sample.t).toFixed(1)} ${yOf(sample.flow).toFixed(1)}`)
    })
    if (current.length > 0) parts.push(current.join(' '))
    const tickStep = viewEnd <= 60 ? 10 : 30
    const xTicks = Array.from({ length: Math.floor(viewEnd / tickStep) + 1 }, (_, index) => index * tickStep)
    return { yLimit, xOf, yOf, parts, xTicks }
  }, [report.samples, viewEnd])

  const onMove = (event: MouseEvent<SVGSVGElement>) => {
    const svg = chartRef.current
    if (!svg || report.samples.length === 0) return
    const rect = svg.getBoundingClientRect()
    const plotLeft = rect.width * (40 / (chartW + 40))
    const plotWidth = rect.width * (chartW / (chartW + 40))
    const time = ((event.clientX - rect.left - plotLeft) / plotWidth) * viewEnd
    let nearest = report.samples[0]
    for (const sample of report.samples) {
      if (Math.abs(sample.t - time) < Math.abs(nearest.t - time)) nearest = sample
    }
    setHover({ x: event.clientX - rect.left, y: event.clientY - rect.top, sample: nearest })
  }

  const ratioText = report.meanInhaleSec > 0 && report.meanExhaleSec > 0
    ? `1 : ${report.ieRatio.toFixed(2)}`
    : '—'

  return (
    <div className="train-board">
      <header className="train-board-head">
        <div className="train-board-title">
          <svg className="train-lotus" viewBox="0 0 48 48" aria-hidden="true">
            <rect width="48" height="48" rx="14" fill="#e7f3fb" />
            <path d="M6 26c6-10 8-10 12 0s6 10 12 0 6-10 12 0" fill="none" stroke="#3aa0e8" strokeWidth="2.2" strokeLinecap="round" />
          </svg>
          <div>
            <h1>基础数据测量</h1>
            <p>{formatClock(report.startedAt)}–{formatClock(report.endedAt).slice(11)} · 自然呼吸 {Math.round(report.durationSec)} 秒</p>
          </div>
        </div>
        <div className="train-done">
          <i />
          <div>
            <b>测量完成</b>
            <span>这一分钟按自然呼吸记录，没有跟练节拍。</span>
          </div>
        </div>
      </header>

      <section className="train-stats baseline-stats">
        <article>
          <span>呼吸频率</span>
          <b>{report.ratePerMin.toFixed(1)} <small>次/分钟</small></b>
          <p>完整呼吸 {report.breathCount} 次</p>
        </article>
        <article>
          <span>平均吸气时间</span>
          <b>{seconds(report.meanInhaleSec)}</b>
        </article>
        <article>
          <span>平均呼气时间</span>
          <b>{seconds(report.meanExhaleSec)}</b>
        </article>
        <article>
          <span>吸呼时间比</span>
          <b>{ratioText}</b>
          <p>吸气 : 呼气</p>
        </article>
      </section>

      <section className="train-substats">
        <article>
          <span>吸气峰值</span>
          <b>{flowText(report.peakInhale)} <small>L/min</small></b>
          <p>平均流量 {flowText(report.meanInhaleFlow)} L/min</p>
        </article>
        <article>
          <span>呼气峰值</span>
          <b>{flowText(report.peakExhale)} <small>L/min</small></b>
          <p>平均流量 {flowText(report.meanExhaleFlow)} L/min</p>
        </article>
        <article>
          <span>分段阈值</span>
          <b>{report.thresholdLpm.toFixed(0)} <small>L/min</small></b>
          <p>低于该流量的起伏不计入呼吸</p>
        </article>
      </section>

      <section className="train-card">
        <div className="train-card-head">
          <h2>呼吸流量波形</h2>
          <div className="train-legend">
            <span><i className="inhale" />吸气为正</span>
            <span><i className="exhale" />呼气为负</span>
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
              aria-label="呼吸流量波形"
              onMouseMove={onMove}
              onMouseLeave={() => setHover(null)}
            >
              {report.phases.map((phase) => (
                <rect
                  key={`${phase.direction}-${phase.start}`}
                  className={phase.direction === 'INHALE' ? 'inhale' : 'exhale'}
                  x={geometry.xOf(phase.start)}
                  y="0"
                  width={Math.max(geometry.xOf(phase.end) - geometry.xOf(phase.start), 0)}
                  height={chartH}
                />
              ))}
              <line className="zero" x1="0" x2={chartW} y1={geometry.yOf(0)} y2={geometry.yOf(0)} />
              {geometry.parts.map((segment, index) => <path key={index} d={segment} />)}
              <text className="axis" x="-6" y={geometry.yOf(geometry.yLimit)} textAnchor="end" dominantBaseline="middle">{geometry.yLimit.toFixed(0)}</text>
              <text className="axis" x="-6" y={geometry.yOf(0)} textAnchor="end" dominantBaseline="middle">0</text>
              <text className="axis" x="-6" y={geometry.yOf(-geometry.yLimit)} textAnchor="end" dominantBaseline="middle">{(-geometry.yLimit).toFixed(0)}</text>
              {geometry.xTicks.map((tick) => (
                <text key={tick} className="axis" x={geometry.xOf(tick)} y={chartH - 4} textAnchor="middle">{tick}s</text>
              ))}
            </svg>
            {hover && (
              <div className="train-tip" style={{ left: hover.x, top: hover.y }}>
                <b>{hover.sample.t.toFixed(1)} s</b>
                <span>{hover.sample.flow >= 0 ? '吸气' : '呼气'} {Math.abs(hover.sample.flow).toFixed(1)} L/min</span>
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  )
}
