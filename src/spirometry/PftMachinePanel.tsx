export type PftLivePoint = {
  t: number
  flowLpm: number
  volumeL: number
}

export type PftMachinePhase = 'idle' | 'wait' | 'exhale' | 'trial' | 'rest' | 'pause' | 'done'

const phaseLabel: Record<PftMachinePhase, string> = {
  idle: '未开始',
  wait: '等待呼气',
  exhale: '正在呼气',
  trial: '本次结束',
  rest: '两次之间',
  pause: '已暂停',
  done: '检查结束',
}

const chartW = 560
const chartH = 188
const padL = 46
const padR = 14
const padT = 16
const padB = 28

const LiveLine = ({
  title,
  unit,
  points,
  pick,
  color,
  floor,
}: {
  title: string
  unit: string
  points: PftLivePoint[]
  pick: (point: PftLivePoint) => number
  color: string
  floor: number
}) => {
  const innerW = chartW - padL - padR
  const innerH = chartH - padT - padB
  const values = points.map(pick)
  const yMax = Math.max(floor, ...values, 0) * 1.08
  const xMax = Math.max(2, points.length > 0 ? points[points.length - 1].t : 0)
  const xOf = (t: number) => padL + (t / xMax) * innerW
  const yOf = (value: number) => padT + innerH - (Math.max(0, value) / yMax) * innerH
  const path = points.map((point, index) => `${index === 0 ? 'M' : 'L'}${xOf(point.t).toFixed(1)} ${yOf(pick(point)).toFixed(1)}`).join(' ')
  const yTicks = [0, yMax / 2, yMax]
  return (
    <figure className="pft-live-chart">
      <figcaption>{title}<small>{unit}</small></figcaption>
      <svg viewBox={`0 0 ${chartW} ${chartH}`} role="img" aria-label={`${title}折线图`}>
        {yTicks.map((tick) => (
          <g key={tick}>
            <line x1={padL} x2={chartW - padR} y1={yOf(tick)} y2={yOf(tick)} />
            <text x={padL - 8} y={yOf(tick) + 4}>{tick >= 10 ? tick.toFixed(0) : tick.toFixed(1)}</text>
          </g>
        ))}
        <line x1={padL} x2={chartW - padR} y1={yOf(0)} y2={yOf(0)} className="axis" />
        <text x={chartW - padR} y={chartH - 8}>{xMax.toFixed(0)} 秒</text>
        {path && <path d={path} stroke={color} />}
        {points.length === 0 && <text className="empty" x={chartW / 2} y={chartH / 2}>等待呼气</text>}
      </svg>
    </figure>
  )
}

export default function PftMachinePanel({
  phase,
  points,
  flowLpm,
  volumeL,
  peakLpm,
}: {
  phase: PftMachinePhase
  points: PftLivePoint[]
  flowLpm: number
  volumeL: number
  peakLpm: number
}) {
  return (
    <div className="pft-machine">
      <div className="pft-machine-meta">
        <b className={phase === 'exhale' ? 'is-live' : ''}>{phaseLabel[phase]}</b>
        <span>流量 <strong>{flowLpm.toFixed(1)}</strong> L/min</span>
        <span>肺活量 <strong>{volumeL.toFixed(2)}</strong> L</span>
        <span>最高流速 <strong>{peakLpm.toFixed(1)}</strong> L/min</span>
      </div>
      <div className="pft-machine-charts">
        <LiveLine title="流量" unit="L/min" points={points} pick={(point) => point.flowLpm} color="#e36a3a" floor={60} />
        <LiveLine title="肺活量" unit="L" points={points} pick={(point) => point.volumeL} color="#149a92" floor={1} />
      </div>
      <p>吸气不计入。呼气开始后才记录流量和肺活量，并推动进度条。</p>
    </div>
  )
}
