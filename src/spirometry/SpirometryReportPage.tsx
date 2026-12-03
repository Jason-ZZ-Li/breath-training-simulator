import { useState, type ReactNode } from 'react'
import { failureLabel } from './maneuver'
import { acceptableValues, bestOf, bestTwoGap, repeatabilityGrade } from './quality'
import {
  lookupReference,
  lowerLimit,
  referenceProviders,
  referenceStatus,
  upperLimit,
  zScore,
  type ReferenceMetricId,
  type ReferenceSex,
  type ReferenceSubject,
} from './referenceEquationProvider'
import type { BlowAttempt, SpirometryReport } from './types'

const chartW = 640
const chartH = 240

const liters = (value: number) => value.toFixed(2)
const flow = (value: number) => value.toFixed(2)
const gapText = (value: number | null) => (value === null ? '—' : `${value.toFixed(3)} L`)

const formatClock = (iso: string) => {
  const date = new Date(iso)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const endLabel = (reason: SpirometryReport['endReason']) => {
  if (reason === 'three-acceptable') return '已取得 3 次可接受吹气'
  if (reason === 'max-attempts') return '已达 8 次尝试上限'
  return '提前结束'
}

type MetricRow = {
  id: ReferenceMetricId
  label: string
  unit: string
  caption: string
  measured: number
  digits: number
}

const parameterHelp: Record<ReferenceMetricId, { title: string; body: string }> = {
  PEF: {
    title: 'PEF 峰值呼气流量',
    body: '一次用力呼气中达到的最高流速，看的是吹气开头有多快。报告取可接受吹气里的最高值，单位是 L/s。它只描述流速，不用来判断某种疾病。',
  },
  FEV1: {
    title: 'FEV₁ 第一秒用力呼气容积',
    body: '从用力呼气的起点算起，第 1 秒内呼出的气量，单位是升。报告取可接受吹气里的最大值。它描述第一秒呼出了多少，不表示患有某种病。',
  },
  FVC: {
    title: 'FVC 用力肺活量',
    body: '一次用力呼气从开始一直吹到吹不动，总共呼出的气量，单位是升。报告取可接受吹气里的最大值。它描述这次能吹出的总量，不用来下诊断。',
  },
  FEV1FVC: {
    title: 'FEV₁/FVC',
    body: '第一秒呼出的气量占这次用力呼气总量的比例，用最佳 FEV₁ 除以最佳 FVC。两者可以来自不同的可接受吹气。低于所用参考方程的下限时，只标「低于参考范围」，不据此诊断哮喘或慢阻肺。',
  },
}

export default function SpirometryReportPage({ report }: { report: SpirometryReport }) {
  const [view, setView] = useState<'user' | 'backend'>('user')
  const [subjectName, setSubjectName] = useState('')
  const [sex, setSex] = useState<ReferenceSex | ''>('')
  const [ageYears, setAgeYears] = useState('')
  const [heightCm, setHeightCm] = useState('')
  const [providerId, setProviderId] = useState('adult-normal')
  const [curveKey, setCurveKey] = useState('all')
  const [openHelp, setOpenHelp] = useState<ReferenceMetricId | 'reference' | 'flowVolume' | 'volumeTime' | null>(null)

  const subject: ReferenceSubject = {
    sex,
    ageYears: ageYears.trim() === '' ? null : Number(ageYears),
    heightCm: heightCm.trim() === '' ? null : Number(heightCm),
  }
  const reference = lookupReference(providerId, subject)
  const acceptable = report.attempts.filter((attempt) => attempt.acceptable)
  const fev1Values = acceptableValues(report.attempts, (attempt) => attempt.fev1L)
  const fvcValues = acceptableValues(report.attempts, (attempt) => attempt.fvcL)
  const fev1Grade = repeatabilityGrade(fev1Values)
  const fvcGrade = repeatabilityGrade(fvcValues)
  const bestFev1Attempt = report.attempts.length > 0 ? bestOf(report.attempts, (attempt) => attempt.fev1L) : null
  const bestFvcAttempt = report.attempts.length > 0 ? bestOf(report.attempts, (attempt) => attempt.fvcL) : null
  const bestPefAttempt = report.attempts.length > 0 ? bestOf(report.attempts, (attempt) => attempt.pefLps) : null
  const measured = {
    PEF: bestPefAttempt?.pefLps ?? 0,
    FEV1: bestFev1Attempt?.fev1L ?? 0,
    FVC: bestFvcAttempt?.fvcL ?? 0,
    FEV1FVC: (bestFvcAttempt?.fvcL ?? 0) > 0 ? (bestFev1Attempt?.fev1L ?? 0) / (bestFvcAttempt?.fvcL ?? 1) : 0,
  }
  const rows: MetricRow[] = [
    { id: 'PEF', label: 'PEF', unit: 'L/s', caption: '峰值呼气流量', measured: measured.PEF, digits: 2 },
    { id: 'FEV1', label: 'FEV₁', unit: 'L', caption: '第 1 秒呼气容积', measured: measured.FEV1, digits: 2 },
    { id: 'FVC', label: 'FVC', unit: 'L', caption: '用力肺活量', measured: measured.FVC, digits: 2 },
    { id: 'FEV1FVC', label: 'FEV₁/FVC', unit: '', caption: '第一秒气量占比', measured: measured.FEV1FVC, digits: 2 },
  ]
  const distributionFor = (id: ReferenceMetricId) => (
    reference.applicable ? reference.metrics[id] : undefined
  )
  const bestCurveIndex = bestFev1Attempt?.index ?? null
  const visibleAttempts = curveKey === 'all'
    ? report.attempts
    : report.attempts.filter((attempt) => String(attempt.index) === curveKey)

  const qualityText = `FEV₁ 质量等级 ${fev1Grade}，FVC 质量等级 ${fvcGrade}。有效吹气 ${acceptable.length} 次。`
  const conclusion = acceptable.length === 0
    ? `${qualityText}本次没有可接受的用力呼气，数值只作记录，不能判断是否低于参考范围。`
    : !reference.applicable
      ? `${qualityText}${reference.reason}，因此不判断是否低于参考范围。`
      : `${reference.simulated ? '对比来自模拟方程，不用于临床判读。' : ''}${qualityText}${rows.filter((row) => distributionFor(row.id)).map((row) => `${row.label}${referenceStatus(row.measured, distributionFor(row.id))}`).join('，')}`

  return (
    <div className="spiro-board">
      <header className="spiro-head">
        <div>
          <h1>肺功能检查</h1>
          <p>{formatClock(report.startedAt)} · {endLabel(report.endReason)}</p>
        </div>
        <div className="spiro-view-switch" role="tablist" aria-label="报告视图">
          <button type="button" aria-selected={view === 'user'} onClick={() => setView('user')}>用户报告</button>
          <button type="button" aria-selected={view === 'backend'} onClick={() => setView('backend')}>后台明细</button>
        </div>
      </header>

      <section className="spiro-meta">
        <label>检查日期<b>{formatClock(report.startedAt)}</b></label>
        <label>受试者
          <input value={subjectName} placeholder="姓名或编号" onChange={(event) => setSubjectName(event.target.value)} />
        </label>
        <label>性别
          <select value={sex} onChange={(event) => setSex(event.target.value as ReferenceSex | '')}>
            <option value="">未填</option>
            <option value="female">女</option>
            <option value="male">男</option>
          </select>
        </label>
        <label>年龄
          <input inputMode="decimal" value={ageYears} placeholder="岁" onChange={(event) => setAgeYears(event.target.value)} />
        </label>
        <label>身高
          <input inputMode="decimal" value={heightCm} placeholder="cm" onChange={(event) => setHeightCm(event.target.value)} />
        </label>
        <label>数据来源<b>{report.source === 'live' ? '设备实测' : '模拟输入'}</b></label>
        <label>设备编号<b>{report.deviceId || '—'}</b></label>
        <label>校准状态<b>{report.calibrated ? '已校准' : '未校准'}</b></label>
        <label>检查质量<b>FEV₁ {fev1Grade} / FVC {fvcGrade}</b></label>
        <label className="spiro-equation">参考方程
          <select value={providerId} onChange={(event) => setProviderId(event.target.value)}>
            {referenceProviders.map((provider) => (
              <option key={provider.id} value={provider.id}>{provider.label}</option>
            ))}
          </select>
        </label>
      </section>

      {reference.applicable && reference.simulated && (
        <p className="spiro-sim-banner">模拟数据，不用于临床判读。方程 {reference.name} {reference.version}，适用 {reference.ageRange}，人群：{reference.population}。</p>
      )}
      {!reference.applicable && <p className="spiro-sim-banner is-plain">{reference.reason}</p>}

      <section className="spiro-cards">
        {rows.map((row) => {
          const distribution = distributionFor(row.id)
          const status = referenceStatus(row.measured, distribution)
          const help = parameterHelp[row.id]
          const helpOpen = openHelp === row.id
          return (
            <article key={row.id}>
              <div className="spiro-card-top">
                <span>{row.label}</span>
                <button
                  type="button"
                  className="spiro-help"
                  aria-expanded={helpOpen}
                  aria-controls={`spiro-help-${row.id}`}
                  aria-label={`解释${row.label}`}
                  onClick={() => setOpenHelp(helpOpen ? null : row.id)}
                >
                  ?
                </button>
              </div>
              <b className={status === '低于参考范围' ? 'low' : status === '在参考范围内' ? 'ok' : ''}>
                {row.measured.toFixed(row.digits)} {row.unit && <small>{row.unit}</small>}
              </b>
              <em>{row.caption}</em>
              {helpOpen && (
                <div className="spiro-help-pop" id={`spiro-help-${row.id}`} role="note">
                  <b>{help.title}</b>
                  <p>{help.body}</p>
                </div>
              )}
            </article>
          )
        })}
      </section>

      {view === 'backend' && (
        <section className="spiro-table-wrap">
          <SectionTitle
            title="参考人群对比"
            helpKey="reference"
            label="解释参考人群对比"
            open={openHelp === 'reference'}
            onToggle={() => setOpenHelp(openHelp === 'reference' ? null : 'reference')}
          />
          {openHelp === 'reference' && <ReferenceHelp />}
          {!reference.applicable ? <p>暂无适用参考值。下表不提供预计值、LLN 或 z 值。</p> : (
            <table>
              <thead>
                <tr>
                  <th>指标</th><th>实测值</th><th>预计值</th><th>占预计值</th><th>LLN</th><th>z 值</th><th>ULN</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const distribution = distributionFor(row.id)
                  if (!distribution) {
                    return (
                      <tr key={row.id}>
                        <td>{row.label}</td>
                        <td>{row.measured.toFixed(row.digits)}{row.unit && ` ${row.unit}`}</td>
                        <td colSpan={5}>该方程未提供此指标的参考分布</td>
                      </tr>
                    )
                  }
                  const predicted = distribution.predicted
                  const percent = predicted !== 0 ? (row.measured / predicted) * 100 : 0
                  const uln = upperLimit(distribution)
                  return (
                    <tr key={row.id}>
                      <td>{row.label}</td>
                      <td>{row.measured.toFixed(row.digits)}{row.unit && ` ${row.unit}`}</td>
                      <td>{predicted.toFixed(row.digits)}</td>
                      <td>{percent.toFixed(0)}%</td>
                      <td>{lowerLimit(distribution).toFixed(row.digits)}</td>
                      <td>{zScore(row.measured, distribution).toFixed(2)}</td>
                      <td>{uln === null ? '—' : uln.toFixed(row.digits)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
          {reference.applicable && (
            <p className="spiro-equation-note">
              {reference.name} · {reference.version} · {reference.population} · {reference.ageRange}
              {reference.simulated ? ' · 模拟数据，不用于临床判读' : ''}
            </p>
          )}
        </section>
      )}

      {view === 'user' && (
        <section className="spiro-ranges">
          <SectionTitle
            title="参考人群对比"
            helpKey="reference"
            label="解释参考人群对比"
            open={openHelp === 'reference'}
            onToggle={() => setOpenHelp(openHelp === 'reference' ? null : 'reference')}
          />
          {openHelp === 'reference' && <ReferenceHelp />}
          {!reference.applicable ? <p>暂无适用参考值，这里不标预计值或 LLN。</p> : rows.map((row) => {
            const distribution = distributionFor(row.id)
            if (!distribution) return <p key={row.id}>{row.label}：所选方程未提供参考分布。</p>
            return (
              <RangeRow
                key={row.id}
                label={row.label}
                measured={row.measured}
                predicted={distribution.predicted}
                lln={lowerLimit(distribution)}
                uln={upperLimit(distribution)}
                status={referenceStatus(row.measured, distribution)}
              />
            )
          })}
        </section>
      )}

      <section className="spiro-curves">
        <div className="spiro-curve-head">
          <h2>流量－容积 / 容积－时间</h2>
          <div>
            <button type="button" aria-pressed={curveKey === 'all'} onClick={() => setCurveKey('all')}>全部叠加</button>
            {report.attempts.map((attempt) => (
              <button
                key={attempt.index}
                type="button"
                aria-pressed={curveKey === String(attempt.index)}
                onClick={() => setCurveKey(String(attempt.index))}
              >
                第 {attempt.index} 次
              </button>
            ))}
          </div>
        </div>
        <div className="spiro-curve-grid">
          <CurveFrame
            title="流量－容积"
            helpKey="flowVolume"
            label="怎么看流量－容积图"
            open={openHelp === 'flowVolume'}
            onToggle={() => setOpenHelp(openHelp === 'flowVolume' ? null : 'flowVolume')}
            note="呼气流量向上，容积向右。圆点为 PEF，深色为 FEV₁ 最佳曲线。"
            guide={<FlowVolumeHelp />}
          >
            <FlowVolumePlot attempts={visibleAttempts} bestIndex={bestCurveIndex} />
          </CurveFrame>
          <CurveFrame
            title="容积－时间"
            helpKey="volumeTime"
            label="怎么看容积－时间图"
            open={openHelp === 'volumeTime'}
            onToggle={() => setOpenHelp(openHelp === 'volumeTime' ? null : 'volumeTime')}
            note="竖线为呼气第 1 秒。深色为 FEV₁ 最佳曲线。"
            guide={<VolumeTimeHelp />}
          >
            <VolumeTimePlot attempts={visibleAttempts} bestIndex={bestCurveIndex} />
          </CurveFrame>
        </div>
      </section>

      {view === 'backend' && (
        <>
          <section className="spiro-table-wrap">
            <h2>每次吹气</h2>
            <table>
              <thead>
                <tr>
                  <th>次数</th><th>PEF (L/s)</th><th>FEV₁ (L)</th><th>FVC (L)</th><th>FET (s)</th><th>BEV (L)</th><th>可接受</th><th>失败原因</th>
                </tr>
              </thead>
              <tbody>
                {report.attempts.map((attempt) => (
                  <tr key={attempt.index}>
                    <td>第 {attempt.index} 次</td>
                    <td>{flow(attempt.pefLps)}</td>
                    <td>{liters(attempt.fev1L)}</td>
                    <td>{liters(attempt.fvcL)}</td>
                    <td>{attempt.fetSec.toFixed(1)}</td>
                    <td>{attempt.bevL.toFixed(3)}</td>
                    <td>{attempt.acceptable ? '可接受' : '需重做'}</td>
                    <td>{attempt.failures.length === 0 ? '—' : attempt.failures.map(failureLabel).join('；')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <section className="spiro-qc">
            <h2>质控摘要</h2>
            <p>有效次数 {acceptable.length} / 目标 3，尝试 {report.attempts.length} / 最多 8。</p>
            <p>最佳两次 FEV₁ 差值 {gapText(bestTwoGap(fev1Values))}，质量等级 {fev1Grade}。</p>
            <p>最佳两次 FVC 差值 {gapText(bestTwoGap(fvcValues))}，质量等级 {fvcGrade}。</p>
          </section>
        </>
      )}

      <section className="spiro-conclusion">
        <h2>结论</h2>
        <p>{conclusion}</p>
      </section>
    </div>
  )
}

function RangeRow({
  label,
  measured,
  predicted,
  lln,
  uln,
  status,
}: {
  label: string
  measured: number
  predicted: number
  lln: number
  uln: number | null
  status: string
}) {
  const low = Math.min(lln, measured, predicted) * 0.85
  const high = Math.max(uln ?? predicted * 1.15, measured, predicted) * 1.08
  const span = Math.max(high - low, 0.01)
  const pos = (value: number) => `${((value - low) / span) * 100}%`
  return (
    <div className="spiro-range">
      <div><b>{label}</b><span>{status}</span></div>
      <div className="spiro-range-track">
        <i className="lln" style={{ left: pos(lln) }} />
        <i className="pred" style={{ left: pos(predicted) }} />
        {uln !== null && <i className="uln" style={{ left: pos(uln) }} />}
        <i className="measured" style={{ left: pos(measured) }} />
      </div>
      <p>实测 {measured.toFixed(2)} · 预计 {predicted.toFixed(2)} · LLN {lln.toFixed(2)}{uln !== null ? ` · ULN ${uln.toFixed(2)}` : ''}</p>
    </div>
  )
}

function SectionTitle({
  title,
  helpKey,
  label,
  open,
  onToggle,
}: {
  title: string
  helpKey: string
  label: string
  open: boolean
  onToggle: () => void
}) {
  return (
    <div className="spiro-section-title">
      <h2>{title}</h2>
      <HelpButton helpKey={helpKey} label={label} open={open} onToggle={onToggle} />
    </div>
  )
}

function HelpButton({
  helpKey,
  label,
  open,
  onToggle,
}: {
  helpKey: string
  label: string
  open: boolean
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      className="spiro-help"
      aria-expanded={open}
      aria-controls={`spiro-help-${helpKey}`}
      aria-label={label}
      onClick={onToggle}
    >
      ?
    </button>
  )
}

function ReferenceHelp() {
  return (
    <div className="spiro-help-panel" id="spiro-help-reference">
      <b>怎么看参考人群对比</b>
      <p>把这次测到的数，和所选参考人群放在一起看。预计值是这群人的平均水平。选择「正常成年人」时，比的是这一群体：未填性别用全体成年人，填了男或女则用对应性别。它不按这次的身高、年龄换算个人预计值。LLN 是正常下限，取第 5 百分位，大约 z＝−1.645。圆点在 LLN 左边，标「低于参考范围」。方程如果给出上限，圆点在上限右边只标「高于参考人群范围」，不是疾病或危险。</p>
      <svg className="spiro-read-figure" viewBox="0 0 320 72" role="img" aria-label="参考位置示意图">
        <rect x="16" y="28" width="288" height="10" rx="5" fill="#f3d2c4" />
        <rect x="92" y="28" width="150" height="10" fill="#d9f3ea" />
        <line x1="92" x2="92" y1="22" y2="44" stroke="#d85a2a" strokeWidth="2" />
        <line x1="176" x2="176" y1="22" y2="44" stroke="#14915a" strokeWidth="2" />
        <circle cx="70" cy="33" r="6" fill="#d85a2a" />
        <circle cx="150" cy="33" r="6" fill="#14915a" />
        <text x="92" y="60" textAnchor="middle">LLN</text>
        <text x="176" y="60" textAnchor="middle">预计值</text>
        <text x="70" y="16" textAnchor="middle">低于</text>
        <text x="150" y="16" textAnchor="middle">范围内</text>
      </svg>
      <p>国家药监局没有把某一个固定升数，或「预计值的 80%」，规定成所有人的正常界限。欧洲 CE 常用的肺量计标准 EN ISO 26782 规定的是仪器测得准不准，不是个人的正常下限。</p>
      <p>
        <a href="https://www.nmpa.gov.cn/" target="_blank" rel="noreferrer">国家药监局</a>
        {' · '}
        <a href="https://www.iso.org/standard/43761.html" target="_blank" rel="noreferrer">ISO 26782:2009</a>
        {' · '}
        <a href="https://pmc.ncbi.nlm.nih.gov/articles/PMC6794117/" target="_blank" rel="noreferrer">ATS/ERS 2019 肺量计技术声明</a>
      </p>
    </div>
  )
}

function FlowVolumeHelp() {
  return (
    <div className="spiro-help-panel" id="spiro-help-flowVolume">
      <b>怎么看流量－容积图</b>
      <p>横轴是已经呼出的气量，向右越多。纵轴是这一刻的呼气流速，向上越快。曲线的最高点是 PEF，向右走到不再延长的地方接近这次的 FVC。深色线是 FEV₁ 最大的一次，浅色是其余次数。</p>
      <svg className="spiro-read-figure" viewBox="0 0 280 120" role="img" aria-label="流量容积读图示意">
        <line x1="36" y1="96" x2="250" y2="96" stroke="#9aaba6" />
        <line x1="36" y1="96" x2="36" y2="16" stroke="#9aaba6" />
        <path d="M36 96 C48 28 70 22 92 34 C130 54 180 78 236 90" fill="none" stroke="#14915a" strokeWidth="2.4" />
        <circle cx="78" cy="26" r="4" fill="#d85a2a" />
        <text x="86" y="22">PEF</text>
        <text x="214" y="84">FVC</text>
        <text x="8" y="20">流速</text>
        <text x="210" y="112">呼出气量</text>
      </svg>
      <p>开头应很快升到顶点，再平滑下降。中途明显上下抖动，多半是咳嗽或没吹稳，这次可能被标成需重做。</p>
    </div>
  )
}

function VolumeTimeHelp() {
  return (
    <div className="spiro-help-panel" id="spiro-help-volumeTime">
      <b>怎么看容积－时间图</b>
      <p>横轴是呼气经过的秒数，纵轴是到这一秒已经呼出的气量。橙色竖虚线是第 1 秒，曲线和它相交的高度就是 FEV₁。后面变平，表示快吹不动了，平台高度接近 FVC。深色仍是 FEV₁ 最好的那条。</p>
      <svg className="spiro-read-figure" viewBox="0 0 280 120" role="img" aria-label="容积时间读图示意">
        <line x1="36" y1="96" x2="250" y2="96" stroke="#9aaba6" />
        <line x1="36" y1="96" x2="36" y2="16" stroke="#9aaba6" />
        <path d="M36 96 C70 40 110 30 250 28" fill="none" stroke="#14915a" strokeWidth="2.4" />
        <line x1="92" y1="18" x2="92" y2="96" stroke="#d85a2a" strokeDasharray="4 3" />
        <text x="98" y="16">1 秒</text>
        <text x="104" y="52">FEV₁</text>
        <text x="214" y="24">FVC</text>
        <text x="8" y="20">气量</text>
        <text x="220" y="112">时间</text>
      </svg>
    </div>
  )
}

function CurveFrame({
  title,
  helpKey,
  label,
  open,
  onToggle,
  note,
  guide,
  children,
}: {
  title: string
  helpKey: string
  label: string
  open: boolean
  onToggle: () => void
  note: string
  guide: ReactNode
  children: ReactNode
}) {
  return (
    <article>
      <div className="spiro-card-top">
        <h3>{title}</h3>
        <HelpButton helpKey={helpKey} label={label} open={open} onToggle={onToggle} />
      </div>
      {open && guide}
      {children}
      <p>{note}</p>
    </article>
  )
}

function FlowVolumePlot({ attempts, bestIndex }: { attempts: BlowAttempt[]; bestIndex: number | null }) {
  const maxVolume = Math.max(1, ...attempts.flatMap((attempt) => attempt.samples.map((sample) => sample.volumeL)))
  const maxFlow = Math.max(1, ...attempts.flatMap((attempt) => attempt.samples.map((sample) => sample.flowLps)))
  const xOf = (volume: number) => (volume / maxVolume) * chartW
  const yOf = (value: number) => chartH - 24 - (value / maxFlow) * (chartH - 40)
  return (
    <svg viewBox={`0 0 ${chartW} ${chartH}`} role="img" aria-label="流量容积曲线">
      <line className="axis" x1="28" x2={chartW - 8} y1={yOf(0)} y2={yOf(0)} />
      {attempts.map((attempt) => (
        <path
          key={attempt.index}
          className={attempt.index === bestIndex ? 'best' : 'other'}
          d={attempt.samples.map((sample, index) => `${index === 0 ? 'M' : 'L'}${xOf(sample.volumeL).toFixed(1)} ${yOf(Math.max(0, sample.flowLps)).toFixed(1)}`).join(' ')}
        />
      ))}
      {attempts.map((attempt) => {
        const sample = attempt.samples.reduce((best, item) => (item.flowLps > best.flowLps ? item : best), attempt.samples[0])
        if (!sample) return null
        return <circle key={`pef-${attempt.index}`} className="pef" cx={xOf(sample.volumeL)} cy={yOf(sample.flowLps)} r="4" />
      })}
      <text className="axis" x="4" y="16">L/s</text>
      <text className="axis" x={chartW - 36} y={chartH - 6}>L</text>
    </svg>
  )
}

function VolumeTimePlot({ attempts, bestIndex }: { attempts: BlowAttempt[]; bestIndex: number | null }) {
  const maxTime = Math.max(1, ...attempts.flatMap((attempt) => attempt.samples.map((sample) => Math.max(0, sample.t - attempt.t0))))
  const maxVolume = Math.max(1, ...attempts.flatMap((attempt) => attempt.samples.map((sample) => sample.volumeL)))
  const xOf = (time: number) => 28 + (time / maxTime) * (chartW - 40)
  const yOf = (volume: number) => chartH - 24 - (volume / maxVolume) * (chartH - 40)
  return (
    <svg viewBox={`0 0 ${chartW} ${chartH}`} role="img" aria-label="容积时间曲线">
      <line className="axis" x1="28" x2={chartW - 8} y1={yOf(0)} y2={yOf(0)} />
      <line className="second" x1={xOf(1)} x2={xOf(1)} y1="16" y2={yOf(0)} />
      <text className="axis" x={xOf(1) + 4} y="28">1 s</text>
      {attempts.map((attempt) => (
        <path
          key={attempt.index}
          className={attempt.index === bestIndex ? 'best' : 'other'}
          d={attempt.samples.map((sample, index) => `${index === 0 ? 'M' : 'L'}${xOf(Math.max(0, sample.t - attempt.t0)).toFixed(1)} ${yOf(sample.volumeL).toFixed(1)}`).join(' ')}
        />
      ))}
      <text className="axis" x="4" y="16">L</text>
    </svg>
  )
}
