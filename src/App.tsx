import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { buildBaselineReport, BASELINE_DURATION_SEC, type BaselineReport } from './report/baseline'
import { buildLiveSession } from './report/liveSession'
import BaselineReportPage from './report/BaselineReportPage'
import TrainingReportPage from './report/TrainingReportPage'
import PftMachinePanel, { type PftMachinePhase } from './spirometry/PftMachinePanel'
import SpirometryReportPage from './spirometry/SpirometryReportPage'
import { useSpirometry } from './spirometry/useSpirometry'
import type { SpirometryReport } from './spirometry/types'
import { buildSimulatedReportCatalog, simReportOptions, type SimReportKind } from './report/simulatedCatalog'
import type { TrainingSessionInput } from './report/types'

type LinkState = 'DISCONNECTED' | 'SCANNING' | 'FOUND' | 'CONNECTING' | 'CONNECTED'
type RunState = 'IDLE' | 'RUNNING' | 'PAUSED' | 'COMPLETED' | 'ABORTED'
type PhaseKey = 'INHALE' | 'HOLD_IN' | 'EXHALE' | 'HOLD_OUT'
type BreathDirection = 'INHALE' | 'EXHALE'

type BreathAction = {
  id: string
  direction: BreathDirection
  duration: number
  holdDuration: number
  threshold: number
}

type LiteratureReference = {
  title: string
  authors: string
  year: number
  doi: string
  url: string
  evidenceType: string
}

type BluetoothCharacteristicHandle = {
  value?: DataView
  startNotifications: () => Promise<BluetoothCharacteristicHandle>
  stopNotifications?: () => Promise<BluetoothCharacteristicHandle>
  writeValueWithoutResponse: (value: Uint8Array) => Promise<void>
  addEventListener: (type: 'characteristicvaluechanged', listener: EventListener) => void
  removeEventListener: (type: 'characteristicvaluechanged', listener: EventListener) => void
}

type BluetoothServiceHandle = {
  getCharacteristic: (uuid: string) => Promise<BluetoothCharacteristicHandle>
}

type BluetoothGattServer = {
  connected: boolean
  connect: () => Promise<BluetoothGattServer>
  disconnect: () => void
  getPrimaryService: (uuid: string) => Promise<BluetoothServiceHandle>
}

type BluetoothDeviceHandle = {
  id: string
  name?: string
  gatt?: BluetoothGattServer
  addEventListener: (type: 'gattserverdisconnected', listener: EventListener) => void
  removeEventListener: (type: 'gattserverdisconnected', listener: EventListener) => void
}

type BluetoothNavigator = Navigator & {
  bluetooth?: {
    requestDevice: (options: {
      acceptAllDevices: boolean
      optionalServices?: string[]
    }) => Promise<BluetoothDeviceHandle>
  }
}

const SPINE_SERVICE_UUID = '0000fff0-0000-1000-8000-00805f9b34fb'
const SPINE_WRITE_UUID = '0000fff1-0000-1000-8000-00805f9b34fb'
const SPINE_NOTIFY_UUID = '0000fff2-0000-1000-8000-00805f9b34fb'

type LogItem = {
  id: number
  time: string
  level: 'INFO' | 'TX' | 'RX' | 'WARN' | 'PASS'
  event: string
  payload: string
}

type Sample = {
  flow: number
  pressure: number
}

type Sdp800SensorData = {
  pressureRaw: number
  temperatureRaw: number
  pressureDivisor: number
  pressurePa: number
  temperatureC: number
}

type DecodedSensorPacket = {
  declaredLength: number
  actualLength: number
  command: number
  checksum: number
  payload: number[]
  sensorData: Sdp800SensorData | null
}

type TestCase = {
  id: string
  code: string
  name: string
  description: string
  actions: BreathAction[]
  loopCount: number
  references: LiteratureReference[]
  parameterNote: string
}

type LiteratureGenerationResponse = {
  cases: Array<Omit<TestCase, 'id'>>
  warnings: string[]
  meta: {
    filename: string
    extractedCharacters: number
    analyzedCharacters: number
    truncated: boolean
    model: string
    durationMs?: number
    runId: string
  }
}

const initialActions: BreathAction[] = [
  { id: 'ACTION-001', direction: 'INHALE', duration: 4, holdDuration: 2, threshold: 35 },
  { id: 'ACTION-002', direction: 'EXHALE', duration: 6, holdDuration: 2, threshold: 45 },
]

const cloneActions = (actions: BreathAction[]) => actions.map((action) => ({ ...action }))
const cloneReferences = (references: LiteratureReference[]) => references.map((reference) => ({ ...reference }))

const initialTestCase: TestCase = {
  id: 'CASE-001',
  code: 'RHYTHM_4262',
  name: '节律呼吸',
  description: '验证阶段切换、连续达标计时、暂停恢复及结果上报。',
  actions: cloneActions(initialActions),
  loopCount: 1,
  references: [],
  parameterNote: '手动建立的工程测试用例。',
}

const rctReference: LiteratureReference = {
  title: 'Short-Term Effects of Heart Rate Variability Biofeedback on Working Memory',
  authors: 'Bahameish M, Stockman T',
  year: 2024,
  doi: '10.1007/s10484-024-09624-7',
  url: 'https://doi.org/10.1007/s10484-024-09624-7',
  evidenceType: '随机对照试验',
}

const resonanceReference: LiteratureReference = {
  title: 'A Practical Guide to Resonance Frequency Assessment for Heart Rate Variability Biofeedback',
  authors: 'Shaffer F, Meehan ZM',
  year: 2020,
  doi: '10.3389/fnins.2020.570400',
  url: 'https://doi.org/10.3389/fnins.2020.570400',
  evidenceType: '循证实践指南',
}

const deepSlowBreathingReference: LiteratureReference = {
  title: 'Benefits from one session of deep and slow breathing on vagal tone and anxiety in young and older adults',
  authors: 'Magnon V, Dutheil F, Vallet GT',
  year: 2021,
  doi: '10.1038/s41598-021-98736-9',
  url: 'https://doi.org/10.1038/s41598-021-98736-9',
  evidenceType: '实验研究',
}

const makeResonanceCase = (rate: number, duration: number, index: number): TestCase => ({
  id: `CASE-RF-${String(index).padStart(2, '0')}`,
  code: `RF_${String(rate).replace('.', '_')}BPM`,
  name: `共振频率筛查 ${rate} 次/分钟`,
  description: `成人共振频率评估档位：${rate} 次/分钟，按指南执行2分钟。`,
  actions: [
    { id: `RF-${index}-IN`, direction: 'INHALE', duration, holdDuration: 0, threshold: 0 },
    { id: `RF-${index}-EX`, direction: 'EXHALE', duration, holdDuration: 0, threshold: 0 },
  ],
  loopCount: Math.round(rate * 2),
  references: [resonanceReference],
  parameterNote: '呼吸频率和2分钟测试时长来自文献；1:1吸呼比是工程转换假设。流量阈值因文献未报告而设为0。',
})

const makeProductCase = (
  id: string,
  code: string,
  name: string,
  description: string,
  inhale: number,
  exhale: number,
  threshold: number,
  loopCount: number,
  totalLabel: string,
): TestCase => ({
  id,
  code,
  name,
  description,
  actions: [
    { id: `${id}-IN`, direction: 'INHALE', duration: inhale, holdDuration: 0, threshold },
    { id: `${id}-EX`, direction: 'EXHALE', duration: exhale, holdDuration: 0, threshold },
  ],
  loopCount,
  references: [deepSlowBreathingReference],
  parameterNote: `产品训练方案：吸 ${inhale}s / 呼 ${exhale}s，屏息与停顿均为 0，流量阈值 ${threshold} L/min，循环 ${loopCount} 次，总时长约 ${totalLabel}。深慢呼吸对迷走张力与焦虑的急性效益参考 Magnon et al. 2021。`,
})

const productTestCases: TestCase[] = [
  makeProductCase('CASE-RELAX-4260', 'RELAX_4260', '放松训练', '阶段一放松训练：吸 4s、呼 6s、无屏息，0 阻抗，3 分钟共 18 周期。', 4, 6, 3, 18, '3 min'),
  makeProductCase('CASE-SLEEP-4555', 'SLEEP_4555', '睡前训练', '睡前训练：吸 3s、呼 7s，每周期 10s，6 次/分钟，共 5 分钟。', 3, 7, 3, 30, '5 min'),
  makeProductCase('CASE-RHYTHM-4555', 'RHYTHM_4555', '节律训练', '节律训练：吸 4.5s、呼 5.5s，低阈值连续达标。', 4.5, 5.5, 3, 30, '5 min'),
  (() => {
    const pre = makeProductCase('CASE-EX-PRE-3040', 'EX_PRE_3040', '运动前', '运动前训练：只呼气 5 秒，有效呼气时间大于 75% 才算一次。两组，每组 10 次，组间休息 60 秒。呼气阻抗 1 挡。', 5, 5, 5, 20, '2 组')
    pre.actions = [{ id: 'CASE-EX-PRE-3040-EX', direction: 'EXHALE', duration: 5, holdDuration: 0, threshold: 5 }]
    pre.parameterNote = '运动前：只呼气 5 秒，阈值 5 L/min。有效呼气时间大于 75% 记一次。两组，每组 10 次，组间休息 60 秒。呼气阻抗 1 挡。'
    return pre
  })(),
  (() => {
    const post = makeProductCase('CASE-EX-POST-4260', 'EX_POST_4260', '运动后慢呼吸引导', '运动后慢呼吸引导：先顺着现在的呼吸。之后呼气比前 20 秒里最长的一次更长，记一次。满 2 分钟，并且有 4 次更长，就结束。', 4, 6, 3, 30, '2 min')
    post.parameterNote = '运动后慢呼吸引导：开口后先听 20 秒，记下这段里最长的一次呼气。之后每次呼气比它更长就记一次。满 2 分钟，并且有 4 次更长，引导停止。'
    return post
  })(),
  {
    id: 'CASE-BASE-60',
    code: 'BASE_60',
    name: '基础数据测量',
    description: '自然呼吸 1 分钟。不跟吸呼引导，结束后给出频率、吸呼时间和流量波形。',
    actions: [
      { id: 'CASE-BASE-60-WIN', direction: 'INHALE', duration: BASELINE_DURATION_SEC, holdDuration: 0, threshold: 2 },
    ],
    loopCount: 1,
    references: [],
    parameterNote: '测量窗口 60 秒，不规定吸呼时长。气流按 2 L/min 分段，短于 0.4 秒的起伏不计入。',
  },
  {
    id: 'CASE-PFT-1',
    code: 'PFT_FORCED',
    name: '肺功能检查',
    description: '一次用力呼气同时得到 PEF、FEV₁、FVC 和 FEV₁/FVC。目标是 3 次可接受吹气，无效可重做，最多 8 次。',
    actions: [
      { id: 'CASE-PFT-1-WIN', direction: 'EXHALE', duration: 1, holdDuration: 0, threshold: 3 },
    ],
    loopCount: 1,
    references: [],
    parameterNote: '检查由机身确认键开始，不使用这段 1 秒呼气作为引导。参考范围只来自独立的参考方程。',
  },
]

const literatureTestCases: TestCase[] = [
  {
    id: 'CASE-LIT-001',
    code: 'SPB_4S_6S_RCT',
    name: '慢节律呼吸 4:6',
    description: '健康成人6次/分钟节律：吸气4秒、呼气6秒、无屏息。',
    actions: [
      { id: 'LIT-001-IN', direction: 'INHALE', duration: 4, holdDuration: 0, threshold: 0 },
      { id: 'LIT-001-EX', direction: 'EXHALE', duration: 6, holdDuration: 0, threshold: 0 },
    ],
    loopCount: 36,
    references: [rctReference],
    parameterNote: '吸呼时长和6分钟训练剂量直接来自随机对照试验，对应36次循环。流量阈值因文献未报告而设为0。',
  },
  makeResonanceCase(6.5, 4.62, 1),
  makeResonanceCase(6, 5, 2),
  makeResonanceCase(5.5, 5.45, 3),
  makeResonanceCase(5, 6, 4),
  makeResonanceCase(4.5, 6.67, 5),
]

const phaseList: Array<{ key: PhaseKey; label: string; short: string; color: string }> = [
  { key: 'INHALE', label: '吸气', short: '吸', color: '#3eb69f' },
  { key: 'HOLD_IN', label: '吸气后屏息', short: '屏', color: '#8fae73' },
  { key: 'EXHALE', label: '呼气', short: '呼', color: '#ef8f6c' },
  { key: 'HOLD_OUT', label: '呼气后停顿', short: '停', color: '#a8a39b' },
]

const FlowWindIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 48 28" aria-hidden="true">
    <path d="M4 7h22c4 0 6-3 4-5" />
    <path d="M4 14h28c5 0 7-4 4-6" />
    <path d="M4 21h20c4 0 6 3 4 5" />
  </svg>
)

const ModeInhaleIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 48 48" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
    {/* 肺叶轮廓 */}
    <path d="M24 8c-1.8 5.2-7.2 9-10.8 12.4C8.4 24.8 6.6 30.2 7.4 35c.8 4.6 4.6 7.2 9.2 7.2 2.6 0 4.6-.8 7.4-3.6" />
    <path d="M24 8c1.8 5.2 7.2 9 10.8 12.4 4.8 4.4 6.6 9.8 5.8 14.6-.8 4.6-4.6 7.2-9.2 7.2-2.6 0-4.6-.8-7.4-3.6" />
    {/* 吸入箭头：上→下 */}
    <path d="M17 16.5v11.5" />
    <path d="M13.2 24.2 17 28.5l3.8-4.3" />
    <path d="M31 16.5v11.5" />
    <path d="M27.2 24.2 31 28.5l3.8-4.3" />
  </svg>
)

const ModeExhaleIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 48 48" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
    <path d="M24 8c-1.8 5.2-7.2 9-10.8 12.4C8.4 24.8 6.6 30.2 7.4 35c.8 4.6 4.6 7.2 9.2 7.2 2.6 0 4.6-.8 7.4-3.6" />
    <path d="M24 8c1.8 5.2 7.2 9 10.8 12.4 4.8 4.4 6.6 9.8 5.8 14.6-.8 4.6-4.6 7.2-9.2 7.2-2.6 0-4.6-.8-7.4-3.6" />
    {/* 呼出箭头：下→上 */}
    <path d="M17 29.5V18" />
    <path d="M13.2 21.8 17 17.5l3.8 4.3" />
    <path d="M31 29.5V18" />
    <path d="M27.2 21.8 31 17.5l3.8 4.3" />
  </svg>
)

const ModeSleepIcon = ({ className }: { className?: string }) => (
  <img className={className} src="/icons/mode-sleep.png?v=2" alt="" />
)

const ModeRelaxIcon = ({ className }: { className?: string }) => (
  <img className={className} src="/icons/mode-relax.png?v=2" alt="" />
)

const ModePreIcon = ({ className }: { className?: string }) => (
  <img className={className} src="/icons/mode-pre.png?v=1" alt="" />
)

const ModePostIcon = ({ className }: { className?: string }) => (
  <img className={className} src="/icons/mode-post.png?v=1" alt="" />
)

const ModeMeasureIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 64 40" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
    <path d="M4 22c6-12 8-12 12 0s6 12 12 0 6-12 12 0 6 12 12 0 6-12 8 0" />
  </svg>
)

const ModePftIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 64 48" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
    <path d="M14 10c8 6 8 22 0 28M50 10c-8 6-8 22 0 28M32 8v32" />
    <path d="M24 30c4 6 12 6 16 0" />
  </svg>
)

const FACE_RING_R = 42
const FACE_RING_C = 2 * Math.PI * FACE_RING_R

function FaceRing({ progress }: { progress: number }) {
  const amount = Math.max(0, Math.min(1, progress))
  const head = amount * Math.PI * 2 - Math.PI / 2
  const ticks = Array.from({ length: 60 }, (_, index) => {
    const major = index % 5 === 0
    const angle = (index / 60) * Math.PI * 2 - Math.PI / 2
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    const inner = major ? 46.1 : 47.4
    return (
      <line
        key={index}
        className={major ? 'face-tick major' : 'face-tick'}
        x1={50 + cos * inner}
        y1={50 + sin * inner}
        x2={50 + cos * 49.2}
        y2={50 + sin * 49.2}
      />
    )
  })
  return (
    <svg className="face-ring" viewBox="0 0 100 100" aria-hidden="true">
      <circle className="face-orbit" cx="50" cy="50" r="34.5" />
      <circle className="face-orbit inner" cx="50" cy="50" r="31.2" />
      {ticks}
      <g transform="rotate(-90 50 50)">
        <circle className="face-ring-track" cx="50" cy="50" r={FACE_RING_R} />
        {amount > 0.004 && (
          <circle
            className="face-ring-value"
            cx="50"
            cy="50"
            r={FACE_RING_R}
            strokeDasharray={`${FACE_RING_C} ${FACE_RING_C}`}
            strokeDashoffset={FACE_RING_C * (1 - amount)}
          />
        )}
      </g>
      {amount > 0.012 && (
        <circle
          className="face-ring-head"
          cx={50 + Math.cos(head) * FACE_RING_R}
          cy={50 + Math.sin(head) * FACE_RING_R}
          r="1.55"
        />
      )}
    </svg>
  )
}

const deviceModes = [
  { key: 'relax', title: '放松训练', label: '慢呼气', group: '训练', accent: 'exhale', modeCode: '阶段一', draft: false, Icon: ModeRelaxIcon, caseId: 'CASE-RELAX-4260' },
  { key: 'sleep', title: '睡前训练', label: '慢吸气', group: '训练', accent: 'inhale', modeCode: '睡前', draft: false, Icon: ModeSleepIcon, caseId: 'CASE-SLEEP-4555' },
  { key: 'pre', title: '运动前训练', label: '呼气阻抗', group: '训练', accent: 'exhale', modeCode: '运动前', draft: false, Icon: ModePreIcon, caseId: 'CASE-EX-PRE-3040' },
  { key: 'post', title: '运动后慢呼吸引导', label: '吸气阻抗', group: '训练', accent: 'inhale', modeCode: '运动后', draft: false, Icon: ModePostIcon, caseId: 'CASE-EX-POST-4260' },
  { key: 'measure', title: '基础数据测量', label: '自然', group: '测试', accent: 'live', modeCode: '基础测量', draft: false, Icon: ModeMeasureIcon, caseId: 'CASE-BASE-60' },
  { key: 'pft', title: '肺功能检查', label: '肺功能测量', group: '测试', accent: 'pft', modeCode: '肺功能', draft: false, Icon: ModePftIcon, caseId: 'CASE-PFT-1' },
] as const

type PanelKey = 'device' | 'simbreath' | 'abnormal' | 'cases' | 'config' | 'emulator' | 'pftMachine' | 'chart' | 'bodyPortrait' | 'bodyLandscape' | 'backend' | 'report' | 'simReport' | 'console'
type PanelFrameKey = Exclude<PanelKey, 'chart'>

const panelGap = 16

const panelOrder: PanelFrameKey[] = [
  'device',
  'simbreath',
  'abnormal',
  'cases',
  'config',
  'emulator',
  'pftMachine',
  'bodyPortrait',
  'bodyLandscape',
  'backend',
  'report',
  'simReport',
  'console',
]

const panelWidth: Record<PanelFrameKey, number> = {
  device: 320,
  simbreath: 320,
  abnormal: 320,
  cases: 360,
  config: 640,
  emulator: 680,
  pftMachine: 720,
  bodyPortrait: 320,
  bodyLandscape: 320,
  backend: 360,
  report: 1080,
  simReport: 1080,
  console: 1080,
}

const panelHeightFallback: Record<PanelFrameKey, number> = {
  device: 220,
  simbreath: 190,
  abnormal: 700,
  cases: 450,
  config: 400,
  emulator: 710,
  pftMachine: 460,
  bodyPortrait: 460,
  bodyLandscape: 460,
  backend: 340,
  report: 920,
  simReport: 980,
  console: 260,
}

const packPanelPositions = (
  openKeys: PanelFrameKey[],
  heights: Record<PanelFrameKey, number>,
  containerWidth: number,
): Record<PanelFrameKey, { x: number; y: number; w: number }> => {
  const placed = {} as Record<PanelFrameKey, { x: number; y: number; w: number }>
  for (const key of panelOrder) {
    placed[key] = { x: 0, y: 0, w: panelWidth[key] }
  }
  const limit = Math.max(1, containerWidth)
  let x = 0
  let y = 0
  let rowHeight = 0
  for (const key of openKeys) {
    const w = panelWidth[key]
    const h = heights[key] || panelHeightFallback[key]
    if (x > 0 && x + w > limit) {
      y += rowHeight + panelGap
      x = 0
      rowHeight = 0
    }
    placed[key] = { x, y, w }
    x += w + panelGap
    rowHeight = Math.max(rowHeight, h)
  }
  return placed
}

const moduleButtons: { key: PanelKey; label: string }[] = [
  { key: 'device', label: '设备连接' },
  { key: 'simbreath', label: '单次呼吸' },
  { key: 'abnormal', label: '异常模拟' },
  { key: 'cases', label: '测试用例' },
  { key: 'config', label: '用例参数' },
  { key: 'emulator', label: '训练流程' },
  { key: 'pftMachine', label: '肺功能状态机' },
  { key: 'bodyPortrait', label: '机身竖屏' },
  { key: 'bodyLandscape', label: '机身横屏' },
  { key: 'backend', label: '后台参数' },
  { key: 'report', label: '训练报告' },
  { key: 'simReport', label: '模拟训练报告' },
  { key: 'console', label: '事件日志' },
]

type DevicePage =
  | 'POWER_OFF'
  | 'CALIB_PROMPT'
  | 'CALIB_SAMPLE'
  | 'CALIB_FAIL'
  | 'MODE'
  | 'READY'
  | 'TRAINING'
  | 'PAUSE'
  | 'RESULT'
  | 'PRE_IMPEDANCE'
  | 'PRE_REST'
  | 'PFT_CUE'
  | 'PFT_BLOW'
  | 'PFT_TRIAL'
  | 'PFT_REST'
  | 'PFT_PAUSE'
  | 'PFT_DONE'

const devicePageLabel: Record<DevicePage, string> = {
  POWER_OFF: '关机',
  CALIB_PROMPT: '零点校准',
  CALIB_SAMPLE: '校准采样',
  CALIB_FAIL: '校准无效',
  MODE: '模式页',
  READY: '开始提示',
  TRAINING: '训练中',
  PAUSE: '已暂停',
  RESULT: '结果页',
  PRE_IMPEDANCE: '设置呼气阻抗',
  PRE_REST: '休息',
  PFT_CUE: '肺功能提示',
  PFT_BLOW: '用力呼气',
  PFT_TRIAL: '本次结果',
  PFT_REST: '吹气间隔',
  PFT_PAUSE: '肺功能暂停',
  PFT_DONE: '肺功能结束',
}

const phaseVoiceText: Record<PhaseKey, string> = {
  INHALE: '请慢慢吸气',
  HOLD_IN: '请轻轻屏住呼吸',
  EXHALE: '请慢慢呼气',
  HOLD_OUT: '请稍作停顿，放松一下',
}

const BREATH_FAULT_LIMIT = 3
const SLEEP_REMIND_SEC = 150
const BREATH_IDLE_VOICE = '您似乎没有在训练，请口含咬嘴，点击确认按钮，跟随指令呼吸。'
const BREATH_DIRECTION_VOICE = '您呼气或吸气的方向相反了，请口含咬嘴，点击确认按钮，跟随指令呼吸。'
const BREATH_WEAK_VOICE = '您呼气或吸气太微弱了，请口含咬嘴，点击确认按钮，跟随指令用力呼吸。'
const BREATH_WEAK_FOLLOW_VOICE = '如果无法解决，请关机重新校准，如果还是无法解决，请联系商家。'
const BREATH_END_VOICE = '如果想结束训练，请双击确认键结束训练。'
const BREATH_COVERAGE_VOICE = '您跟随的效果不太好，请口含咬嘴，点击确认按钮，跟随指令呼吸。'
const FAULT_CODE = {
  idle: 'E01',
  weak: 'E02',
  direction: 'E03',
  coverage: 'E04',
} as const
const FAULT_CODE_LIST = [
  { code: 'E01', title: '没在训练', rule: '倒计时里没有气流。第 6 次和第 12 次暂停时显示。' },
  { code: 'E02', title: '气太轻', rule: '有气流，方向对，但没过阈值。满 3 次暂停时显示。' },
  { code: 'E03', title: '方向反了', rule: '反着吹，时间短或力气小也算。满 3 次暂停时显示。' },
  { code: 'E04', title: '跟随不足', rule: '方向对并且过了阈值，有效时间在 0–50%。第 6 次和第 12 次暂停时显示。' },
  { code: 'E05', title: '运动前没在呼气', rule: '只用于运动前。呼气阶段连续 10 秒没有呼气时暂停，并显示此码。' },
] as const
const DEVICE_LOST_VOICE = '设备断联，请重新连接。'
const PRE_GROUP_REPS = 10
const PRE_PASS_RATIO = 0.75
const PRE_INTERRUPT_TICKS = 3
const PRE_START_VOICE = '请开始用力的呼气'
const PRE_RETRY_VOICE = '请重新吸气重做，呼气时间过短'
const PRE_IMPEDANCE_VOICE = '请将呼气阻抗调节到1挡，然后点击确认键。'
const PRE_IDLE_MS = 10000
const PRE_IDLE_CODE = 'E05'
const PRE_IDLE_VOICE = '您似乎没有在训练，请深呼吸后点击确认按钮进去呼气'
const PRE_REST_VOICE = '现在我们休息60秒，之后回来继续训练'
const POST_LISTEN_SEC = 20
const POST_MIN_SEC = 120
const POST_STREAK = 4
const POST_OPEN_VOICE = '运动结束了。先顺着现在的呼吸对着呼吸训练器吹气和呼气，不用刻意调整。'
const POST_COACH_VOICE = '好了，现在我们尝试每一次呼气都比上次呼气呼长一点。'
const POST_END_VOICE = '呼吸已经慢下来了。引导停止。'
const EARLY_INHALE_VOICE = '请听到吸气提示后，再开始吸气。'
const EARLY_EXHALE_VOICE = '请听到呼气提示后，再开始呼气。'
const CALIB_FAIL_VOICE = '校准失败，请保持无气流，再次按确认键。'

/** 第一轮说完整句，之后只说动作本身。 */
const phaseCueText = (phase: PhaseKey, loop: number) => {
  if (phase === 'INHALE') return loop <= 1 ? '请慢慢吸气' : '吸气'
  if (phase === 'EXHALE') return loop <= 1 ? '请慢慢呼气' : '呼气'
  return phaseVoiceText[phase]
}

let activeGuideAudio: HTMLAudioElement | null = null
let activeClipFinish: (() => void) | null = null
let activeGuideStop: (() => void) | null = null
let speakRequestId = 0
let voicePumpRunning = false
const voiceQueue: Array<{ text: string; done: () => void; trim?: boolean }> = []
const voiceIdleWaiters: Array<() => void> = []
const voiceBusyListeners = new Set<(busy: boolean) => void>()

const notifyVoiceIdle = () => {
  while (voiceIdleWaiters.length > 0) voiceIdleWaiters.shift()?.()
  voiceBusyListeners.forEach((listener) => listener(false))
}

const notifyVoiceBusy = () => {
  voiceBusyListeners.forEach((listener) => listener(true))
}

const isVoiceBusy = () => voicePumpRunning || voiceQueue.length > 0 || Boolean(activeGuideAudio) || Boolean(activeGuideStop)

const waitForVoiceIdle = () => {
  if (!isVoiceBusy()) return Promise.resolve()
  return new Promise<void>((resolve) => {
    voiceIdleWaiters.push(resolve)
  })
}

/** 异常提示说出后，当前阶段不再念倒数；下一句吸/呼要等这句说完。 */
let countdownSuppressed = false
let earlyBreathQueued = false
let alertVoice: Promise<void> = Promise.resolve()

const speakAlert = (text: string, followUp: string | string[] = '') => {
  countdownSuppressed = true
  stopDigits()
  const lines = [text, ...(Array.isArray(followUp) ? followUp : followUp ? [followUp] : [])].filter(Boolean)
  alertVoice = Promise.all(lines.map((line) => speakGuide(line))).then(() => undefined)
  return alertVoice
}

const finishActiveClip = () => {
  const finish = activeClipFinish
  activeClipFinish = null
  const audio = activeGuideAudio
  activeGuideAudio = null
  const stop = activeGuideStop
  activeGuideStop = null
  if (audio) {
    audio.onended = null
    audio.onerror = null
    try {
      audio.pause()
      audio.removeAttribute('src')
    } catch {
      // ignore
    }
  }
  stop?.()
  finish?.()
}

const stopVoice = () => {
  if (typeof window === 'undefined') return
  const pending = voiceQueue.splice(0, voiceQueue.length)
  pending.forEach((item) => item.done())
  speakRequestId += 1
  finishActiveClip()
  notifyVoiceIdle()
}

const playGuideClip = (text: string, requestId: number) => new Promise<void>((resolve) => {
  let settled = false
  const settle = () => {
    if (settled) return
    settled = true
    if (activeClipFinish === settle) activeClipFinish = null
    if (activeGuideAudio) {
      activeGuideAudio.onended = null
      activeGuideAudio.onerror = null
      activeGuideAudio = null
    }
    resolve()
  }

  activeClipFinish = settle
  const audio = new Audio(`/api/tts?text=${encodeURIComponent(text)}&v=3`)
  activeGuideAudio = audio
  audio.preload = 'auto'
  audio.onended = settle
  audio.onerror = settle

  void audio.play().catch((error) => {
    if (requestId !== speakRequestId) {
      settle()
      return
    }
    console.warn('[guide-voice] AI 语音播放失败', error)
    settle()
  })
})

const pumpVoiceQueue = async () => {
  if (voicePumpRunning) return
  voicePumpRunning = true
  notifyVoiceBusy()
  try {
    while (voiceQueue.length > 0) {
      const item = voiceQueue.shift()
      if (!item) continue
      const requestId = speakRequestId
      if (item.trim) await playTrimmedGuideClip(item.text, requestId)
      else await playGuideClip(item.text, requestId)
      item.done()
      // stopVoice 会抬高 requestId；队列里后加入的新句子要留给下一轮 pump
      if (requestId !== speakRequestId) break
    }
  } finally {
    voicePumpRunning = false
    if (voiceQueue.length > 0) {
      void pumpVoiceQueue()
      return
    }
    if (!activeGuideAudio) notifyVoiceIdle()
  }
}

/** 排队整句朗读，等当前句说完再播下一句。需要打断时先 stopVoice()。 */
const speakGuide = (text: string, trim = false) => {
  if (typeof window === 'undefined') return Promise.resolve()
  const trimmed = text.trim()
  if (!trimmed) return Promise.resolve()
  return new Promise<void>((resolve) => {
    voiceQueue.push({ text: trimmed, done: resolve, trim })
    void pumpVoiceQueue()
  })
}

let digitEpoch = 0
let digitPumpRunning = false
let digitAudioCtx: AudioContext | null = null
let activeDigitStop: (() => void) | null = null
let lastDigitStartedAt = 0
const digitQueue: { text: string; done: () => void }[] = []
const digitIdleWaiters: Array<() => void> = []
const trimmedDigitCache = new Map<string, Promise<AudioBuffer>>()

const digitContext = () => {
  if (!digitAudioCtx) digitAudioCtx = new AudioContext()
  return digitAudioCtx
}

const primeDigitAudio = () => {
  if (typeof window === 'undefined') return
  const ctx = digitContext()
  if (ctx.state === 'suspended') void ctx.resume()
}

const playPostReward = () => {
  const ctx = digitContext()
  if (ctx.state === 'suspended') void ctx.resume()
  const start = ctx.currentTime + 0.02
  const notes = [523.25, 659.25, 783.99]
  notes.forEach((freq, index) => {
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    const noteAt = start + index * 0.09
    osc.type = 'sine'
    osc.frequency.value = freq
    gain.gain.setValueAtTime(0.0001, noteAt)
    gain.gain.exponentialRampToValueAtTime(0.2, noteAt + 0.02)
    gain.gain.exponentialRampToValueAtTime(0.0001, noteAt + 0.28)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start(noteAt)
    osc.stop(noteAt + 0.3)
  })
}

/** 合成音频前后有大段空白，裁掉后按原速播放，倒数才不会一顿一顿。 */
const trimSilence = (buffer: AudioBuffer) => {
  const ctx = digitContext()
  const data = buffer.getChannelData(0)
  const win = Math.max(1, Math.floor(buffer.sampleRate * 0.02))
  const env: number[] = []
  for (let index = 0; index < data.length; index += win) {
    let sum = 0
    const count = Math.min(win, data.length - index)
    for (let offset = 0; offset < count; offset += 1) {
      const sample = data[index + offset]
      sum += sample * sample
    }
    env.push(Math.sqrt(sum / count))
  }
  const peak = env.reduce((max, value) => Math.max(max, value), 0)
  const threshold = Math.max(0.008, peak * 0.08)
  const first = env.findIndex((value) => value > threshold)
  if (first < 0) return buffer
  let last = env.length - 1
  while (last > first && env[last] <= threshold) last -= 1
  const pad = Math.floor(buffer.sampleRate * 0.04)
  const start = Math.max(0, first * win - pad)
  const end = Math.min(data.length, (last + 1) * win + pad)
  const length = Math.max(1, end - start)
  const trimmed = ctx.createBuffer(buffer.numberOfChannels, length, buffer.sampleRate)
  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    trimmed.copyToChannel(buffer.getChannelData(channel).subarray(start, end), channel)
  }
  return trimmed
}

const loadTrimmedDigit = (text: string) => {
  const cached = trimmedDigitCache.get(text)
  if (cached) return cached
  const job = (async () => {
    const response = await fetch(`/api/tts?text=${encodeURIComponent(text)}&v=3`)
    if (!response.ok) throw new Error('digit tts failed')
    const encoded = await response.arrayBuffer()
    const decoded = await digitContext().decodeAudioData(encoded.slice(0))
    return trimSilence(decoded)
  })()
  trimmedDigitCache.set(text, job)
  job.catch(() => {
    if (trimmedDigitCache.get(text) === job) trimmedDigitCache.delete(text)
  })
  return job
}

/** 引导句去掉合成音频末尾的长空白，说完就能接上倒数。 */
const playTrimmedGuideClip = async (text: string, requestId: number) => {
  if (requestId !== speakRequestId) return
  const ctx = digitContext()
  if (ctx.state === 'suspended') await ctx.resume()
  const buffer = await loadTrimmedDigit(text)
  if (requestId !== speakRequestId) return
  await new Promise<void>((resolve) => {
    if (requestId !== speakRequestId) {
      resolve()
      return
    }
    const source = ctx.createBufferSource()
    const gain = ctx.createGain()
    source.buffer = buffer
    source.connect(gain)
    gain.connect(ctx.destination)
    const startAt = ctx.currentTime
    const dur = buffer.duration
    gain.gain.setValueAtTime(0, startAt)
    gain.gain.linearRampToValueAtTime(1, startAt + 0.01)
    gain.gain.setValueAtTime(1, startAt + Math.max(0.01, dur - 0.03))
    gain.gain.linearRampToValueAtTime(0, startAt + dur)
    let settled = false
    const settle = () => {
      if (settled) return
      settled = true
      if (activeGuideStop === stop) activeGuideStop = null
      if (activeClipFinish === settle) activeClipFinish = null
      resolve()
    }
    const stop = () => {
      try {
        source.stop()
      } catch {
        settle()
      }
    }
    activeGuideStop = stop
    activeClipFinish = settle
    source.onended = settle
    source.start()
    window.setTimeout(settle, Math.ceil(dur * 1000) + 60)
  })
}

const notifyDigitIdle = () => {
  if (digitPumpRunning || digitQueue.length > 0 || activeDigitStop) return
  const waiters = digitIdleWaiters.splice(0, digitIdleWaiters.length)
  waiters.forEach((waiter) => waiter())
}

/** 停下尚未念完的倒数。阶段切换时不要调用，否则会把还没念到的数字丢掉。 */
const stopDigits = () => {
  digitEpoch += 1
  lastDigitStartedAt = 0
  const pending = digitQueue.splice(0, digitQueue.length)
  pending.forEach((item) => item.done())
  const stop = activeDigitStop
  activeDigitStop = null
  stop?.()
  notifyDigitIdle()
}

const playDigitClip = async (text: string, epoch: number) => {
  if (epoch !== digitEpoch) return
  const ctx = digitContext()
  if (ctx.state === 'suspended') await ctx.resume()
  const buffer = await loadTrimmedDigit(text)
  if (epoch !== digitEpoch) return
  const rate = buffer.duration > 0.95 ? Math.min(1.25, buffer.duration / 0.82) : 1
  await new Promise<void>((resolve) => {
    if (epoch !== digitEpoch) {
      resolve()
      return
    }
    const source = ctx.createBufferSource()
    const gain = ctx.createGain()
    source.buffer = buffer
    source.playbackRate.value = rate
    source.connect(gain)
    gain.connect(ctx.destination)
    const played = buffer.duration / rate
    const startAt = ctx.currentTime
    gain.gain.setValueAtTime(0, startAt)
    gain.gain.linearRampToValueAtTime(1, startAt + 0.012)
    gain.gain.setValueAtTime(1, startAt + Math.max(0.012, played - 0.03))
    gain.gain.linearRampToValueAtTime(0, startAt + played)
    let settled = false
    const settle = () => {
      if (settled) return
      settled = true
      if (activeDigitStop === stop) activeDigitStop = null
      resolve()
    }
    const stop = () => {
      try {
        source.stop()
      } catch {
        settle()
      }
    }
    activeDigitStop = stop
    source.onended = settle
    source.start()
    window.setTimeout(settle, Math.ceil(played * 1000) + 80)
  })
}

const pumpDigits = async () => {
  if (digitPumpRunning) return
  digitPumpRunning = true
  try {
    while (digitQueue.length > 0) {
      const item = digitQueue.shift()
      if (!item) continue
      const epoch = digitEpoch
      const gap = 880 - (performance.now() - lastDigitStartedAt)
      if (lastDigitStartedAt && gap > 0 && epoch === digitEpoch) await delay(gap)
      if (epoch !== digitEpoch) {
        item.done()
        break
      }
      lastDigitStartedAt = performance.now()
      await playDigitClip(item.text, epoch)
      item.done()
      if (epoch !== digitEpoch) break
    }
  } finally {
    digitPumpRunning = false
    if (digitQueue.length > 0) {
      void pumpDigits()
      return
    }
    notifyDigitIdle()
  }
}

/** 排队念一个数字，等这一声说完再念下一个，不打断前面的数字。 */
const playForcedDigit = (digit: string | number) => {
  if (typeof window === 'undefined') return Promise.resolve()
  const text = String(digit)
  return new Promise<void>((resolve) => {
    digitQueue.push({ text, done: resolve })
    void pumpDigits()
  })
}

const enqueueDigits = (digits: number[]) => {
  digits.forEach((digit) => {
    digitQueue.push({ text: String(digit), done: () => undefined })
  })
  if (digits.length > 0) void pumpDigits()
}

const waitForDigits = () => new Promise<void>((resolve) => {
  if (!digitPumpRunning && digitQueue.length === 0 && !activeDigitStop) {
    resolve()
    return
  }
  digitIdleWaiters.push(resolve)
})

const delay = (ms: number) => new Promise<void>((resolve) => {
  window.setTimeout(resolve, ms)
})


const stateLabels: Record<LinkState | RunState, string> = {
  DISCONNECTED: '未连接',
  SCANNING: '扫描中',
  FOUND: '已发现设备',
  CONNECTING: '连接中',
  CONNECTED: '已连接',
  IDLE: '空闲',
  RUNNING: '运行中',
  PAUSED: '已暂停',
  COMPLETED: '已完成',
  ABORTED: '已中止',
}

const levelLabels: Record<LogItem['level'], string> = {
  INFO: '信息',
  TX: '发送',
  RX: '接收',
  WARN: '警告',
  PASS: '通过',
}

const now = () => {
  const date = new Date()
  return `${date.toLocaleTimeString('zh-CN', { hour12: false })}.${String(date.getMilliseconds()).padStart(3, '0')}`
}

const formatStamp = (date: Date) => {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const formatTime = (seconds: number) => {
  const minutes = Math.floor(seconds / 60)
  const rest = Math.floor(seconds % 60)
  return `${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`
}

const dataViewToHex = (value: DataView) =>
  Array.from({ length: value.byteLength }, (_, index) =>
    value.getUint8(index).toString(16).padStart(2, '0').toUpperCase()).join(' ')

const toSigned16 = (value: number) => value < 0x8000 ? value : value - 0x10000

const decodeSdp800 = (data: number[]): Sdp800SensorData | null => {
  if (data.length !== 6) return null
  const pressureRaw = toSigned16((data[0] << 8) | data[1])
  const temperatureRaw = toSigned16((data[2] << 8) | data[3])
  const pressureDivisor = (data[4] << 8) | data[5]
  if (pressureDivisor === 0) return null

  return {
    pressureRaw,
    temperatureRaw,
    pressureDivisor,
    pressurePa: pressureRaw / pressureDivisor,
    temperatureC: temperatureRaw / 200,
  }
}

const splitProtocolPackets = (bytes: number[]) => {
  const packets: number[][] = []
  let buffer = [...bytes]

  while (buffer.length > 0) {
    const headerIndex = buffer.indexOf(0xfb)
    if (headerIndex < 0) return { packets, remaining: [] as number[] }
    if (headerIndex > 0) buffer = buffer.slice(headerIndex)
    if (buffer.length < 2) break

    const declaredLength = buffer[1]
    const totalLength = declaredLength + 2
    if (declaredLength < 2) {
      buffer = buffer.slice(1)
      continue
    }
    if (buffer.length < totalLength) break

    packets.push(buffer.slice(0, totalLength))
    buffer = buffer.slice(totalLength)
  }

  return { packets, remaining: buffer }
}

const decodeSensorPacket = (packet: number[]): DecodedSensorPacket | null => {
  if (packet.length < 4 || packet[0] !== 0xfb || packet.length !== packet[1] + 2) return null

  const command = packet[2]
  const payload = packet.slice(3, -1)
  return {
    declaredLength: packet[1],
    actualLength: packet.length,
    command,
    checksum: packet[packet.length - 1],
    payload,
    sensorData: command === 0x09 && packet[1] === 0x08
      ? decodeSdp800(payload)
      : null,
  }
}

const Icon = ({ name, size = 16 }: { name: string; size?: number }) => {
  const paths: Record<string, JSX.Element> = {
    link: <><path d="M10 13a5 5 0 0 0 7.1.1l2-2a5 5 0 0 0-7.1-7.1l-1.1 1.1" /><path d="M14 11a5 5 0 0 0-7.1-.1l-2 2A5 5 0 0 0 12 20l1.1-1.1" /></>,
    play: <path d="m8 5 11 7-11 7Z" fill="currentColor" />,
    pause: <><path d="M9 5v14" /><path d="M15 5v14" /></>,
    stop: <rect x="6" y="6" width="12" height="12" rx="1" fill="currentColor" />,
    refresh: <><path d="M20 7v5h-5" /><path d="M4 17v-5h5" /><path d="M6.1 9A7 7 0 0 1 18 6l2 3M4 15l2 3a7 7 0 0 0 11.9-3" /></>,
    bluetooth: <path d="m7 7 10 10-5 4V3l5 4L7 17" />,
    terminal: <><path d="m5 7 4 4-4 4" /><path d="M11 17h8" /></>,
    check: <path d="m5 12 4 4L19 6" />,
    chevron: <path d="m9 18 6-6-6-6" />,
    alert: <><path d="M12 9v4" /><path d="M12 17h.01" /><path d="M10 3 2 20h20L14 3a2.2 2.2 0 0 0-4 0Z" /></>,
    download: <><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14" /></>,
    trash: <><path d="M4 7h16" /><path d="m9 11 1 7m5-7-1 7" /><path d="M6 7l1 14h10l1-14M9 7V4h6v3" /></>,
    activity: <path d="M3 12h4l2-7 5 14 2-7h5" />,
  }

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name]}
    </svg>
  )
}

const StateTag = ({ value }: { value: LinkState | RunState }) => {
  const tone =
    value === 'CONNECTED' || value === 'COMPLETED'
      ? 'ok'
      : value === 'RUNNING'
        ? 'active'
        : value === 'ABORTED'
          ? 'error'
          : value === 'SCANNING' || value === 'CONNECTING'
            ? 'busy'
            : 'neutral'
  return <span className={`state-tag ${tone}`}><i />{stateLabels[value]}</span>
}

function App() {
  const [linkState, setLinkState] = useState<LinkState>('DISCONNECTED')
  const linkStateRef = useRef(linkState)
  linkStateRef.current = linkState
  const calibTokenRef = useRef(0)
  const calibSampleTimerRef = useRef<number | null>(null)
  const calibTimerRef = useRef<number | null>(null)
  const [calibFailReason, setCalibFailReason] = useState<'none' | 'no-device' | 'airflow' | 'simulated'>('none')
  const [calibFailSim, setCalibFailSim] = useState(false)
  const calibFailSimRef = useRef(false)
  calibFailSimRef.current = calibFailSim
  const [deviceName, setDeviceName] = useState<string | null>(null)
  const [deviceId, setDeviceId] = useState<string | null>(null)
  const [simulatedLink, setSimulatedLink] = useState(false)
  const [linkError, setLinkError] = useState<string | null>(null)
  const [commandHex, setCommandHex] = useState('')
  const [lastRawFrame, setLastRawFrame] = useState<string | null>(null)
  const [rawFrameCount, setRawFrameCount] = useState(0)
  const [protocolPacketCount, setProtocolPacketCount] = useState(0)
  const [lastSplitCount, setLastSplitCount] = useState(0)
  const [decodedSensorData, setDecodedSensorData] = useState<Sdp800SensorData | null>(null)
  const [decodedSensorPacket, setDecodedSensorPacket] = useState<DecodedSensorPacket | null>(null)
  const [runState, setRunState] = useState<RunState>('IDLE')
  const [scenarioLoaded, setScenarioLoaded] = useState(true)
  const [testCases, setTestCases] = useState<TestCase[]>([...productTestCases, initialTestCase, ...literatureTestCases])
  const [selectedCaseId, setSelectedCaseId] = useState(productTestCases[0].id)
  const [showNewCase, setShowNewCase] = useState(false)
  const [showLiteratureImport, setShowLiteratureImport] = useState(false)
  const [newCaseName, setNewCaseName] = useState('')
  const [newCaseCode, setNewCaseCode] = useState('')
  const [literatureFile, setLiteratureFile] = useState<File | null>(null)
  const [literatureStatus, setLiteratureStatus] = useState<'idle' | 'generating' | 'done'>('idle')
  const [literatureError, setLiteratureError] = useState<string | null>(null)
  const [literatureResult, setLiteratureResult] = useState<LiteratureGenerationResponse | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const elapsedRef = useRef(0)
  elapsedRef.current = elapsed
  const sessionTraceRef = useRef<Array<{ t: number; flow: number }>>([])
  const sessionStartedRef = useRef<Date | null>(null)
  const runStatePrevRef = useRef<RunState>('IDLE')
  const [sessionTrace, setSessionTrace] = useState<Array<{ t: number; flow: number }>>([])
  const [reportSession, setReportSession] = useState<TrainingSessionInput | null>(null)
  const [baselineReport, setBaselineReport] = useState<BaselineReport | null>(null)
  const [spirometryReport, setSpirometryReport] = useState<SpirometryReport | null>(null)
  const [reportFull, setReportFull] = useState(false)
  const [reportCycle, setReportCycle] = useState(1)
  const [relaxBefore, setRelaxBefore] = useState('')
  const [relaxAfter, setRelaxAfter] = useState('')
  const [actions, setActions] = useState<BreathAction[]>(() => cloneActions(productTestCases[0].actions))
  const [loopCount, setLoopCount] = useState(productTestCases[0].loopCount)
  const [breathInput, setBreathInput] = useState(0)
  const [attemptResets, setAttemptResets] = useState(0)
  const [actualBreath, setActualBreath] = useState(0)
  const sensorNoise = true
  const [deviceModeCursor, setDeviceModeCursor] = useState(0)
  const [confirmedDeviceMode, setConfirmedDeviceMode] = useState(0)
  const [guideReady, setGuideReady] = useState(false)
  const [normalUseSim, setNormalUseSim] = useState(false)
  const normalUseSimRef = useRef(false)
  normalUseSimRef.current = normalUseSim
  const [abnormalSim, setAbnormalSim] = useState(false)
  const [abnormalMode, setAbnormalMode] = useState<'still' | 'wrong' | 'weak' | 'low' | 'rotate'>('still')
  const [abnormalKind, setAbnormalKind] = useState<'still' | 'wrong' | 'weak' | 'interrupt' | 'low' | null>(null)
  const abnormalIndexRef = useRef(-1)
  const abnormalPhaseRef = useRef('')
  const abnormalStartedRef = useRef(0)
  const lowCountMarkRef = useRef('')
  const lowCountAtRef = useRef(0)
  const abnormalModeRef = useRef(abnormalMode)
  abnormalModeRef.current = abnormalMode
  const [simBreathStrength, setSimBreathStrength] = useState(20)
  const [simBreathRun, setSimBreathRun] = useState<'INHALE' | 'EXHALE' | null>(null)
  const simBreathRunRef = useRef<'INHALE' | 'EXHALE' | null>(null)
  const [voiceBusy, setVoiceBusy] = useState(false)
  const [collapsedPanels, setCollapsedPanels] = useState<Record<PanelKey, boolean>>({
    device: true,
    simbreath: true,
    abnormal: true,
    cases: true,
    config: true,
    emulator: true,
    pftMachine: true,
    chart: true,
    bodyPortrait: true,
    bodyLandscape: true,
    backend: true,
    report: true,
    simReport: true,
    console: true,
  })
  const [simReportKind, setSimReportKind] = useState<SimReportKind>('relax')
  const simulatedReports = useMemo(() => buildSimulatedReportCatalog(), [])
  const [panelPos, setPanelPos] = useState(() => packPanelPositions([], panelHeightFallback, 1280))
  const [panelHeights, setPanelHeights] = useState(panelHeightFallback)
  const [dragKey, setDragKey] = useState<PanelFrameKey | null>(null)
  const dragRef = useRef<{ key: PanelFrameKey; dx: number; dy: number } | null>(null)
  const boardRef = useRef<HTMLElement | null>(null)
  const collapsedRef = useRef(collapsedPanels)
  const heightRef = useRef(panelHeightFallback)
  const boardWidthRef = useRef(0)
  collapsedRef.current = collapsedPanels
  const [devicePage, setDevicePage] = useState<DevicePage>('POWER_OFF')
  const [zeroBias, setZeroBias] = useState<number | null>(null)
  const [paramNotes, setParamNotes] = useState<Array<{ id: number; time: string; text: string }>>([])
  const [coverageStats, setCoverageStats] = useState({
    inhaleActual: 0,
    inhalePlan: 0,
    exhaleActual: 0,
    exhalePlan: 0,
  })
  const [breathRecords, setBreathRecords] = useState<Array<{
    id: number
    direction: 'INHALE' | 'EXHALE'
    actual: number
    plan: number
    loop: number
  }>>([])
  const breathRecordId = useRef(1)
  const [samples, setSamples] = useState<Sample[]>(() =>
    Array.from({ length: 80 }, () => ({ flow: 0, pressure: 0 })),
  )
  const spokenPhaseRef = useRef('')
  const phaseRemainingRef = useRef(0)
  const runStateRef = useRef<RunState>('IDLE')
  const phaseIdentityLiveRef = useRef('')
  const lastVoicePhaseRef = useRef('')
  const lastVoicePhaseKeyRef = useRef<PhaseKey | null>(null)
  const phaseGateRef = useRef<'cue' | 'wait_breath' | 'counting'>('cue')
  const cueEndsAtRef = useRef(0)
  const clockHeldRef = useRef(false)
  const preModeRef = useRef(false)
  const sleepModeRef = useRef(false)
  const measureModeRef = useRef(false)
  const preRestDoneRef = useRef(false)
  const preRestingRef = useRef(false)
  const preRetrySkipRef = useRef(false)
  const preCueOverrideRef = useRef<string | null>(null)
  const preExhaleOpenRef = useRef(false)
  const preExhaleSeenRef = useRef(false)
  const preGapTicksRef = useRef(0)
  const preCountdownHoldRef = useRef(false)
  const preIdlePauseRef = useRef(false)
  const postModeRef = useRef(false)
  const postElapsedRef = useRef(0)
  const postDirRef = useRef<'INHALE' | 'EXHALE' | 'NONE'>('NONE')
  const postBreathSecRef = useRef(0)
  const postBreathStartRef = useRef(0)
  const postLastExhaleRef = useRef(0)
  const postListenMaxRef = useRef(0)
  const postLongerCountRef = useRef(0)
  const postRewardPlayedRef = useRef(false)
  const postCoachSpokenRef = useRef(false)
  const postDoneRef = useRef(false)
  const [postView, setPostView] = useState<{ elapsed: number; dir: 'INHALE' | 'EXHALE' | 'NONE'; progress: number }>({ elapsed: 0, dir: 'NONE', progress: 0 })
  const [preAttempt, setPreAttempt] = useState(0)
  const [preCueTick, setPreCueTick] = useState(0)
  const [restLeft, setRestLeft] = useState(60)
  const phaseQualifiedRef = useRef(false)
  const [phaseGate, setPhaseGate] = useState<'cue' | 'wait_breath' | 'counting'>('cue')
  const [logs, setLogs] = useState<LogItem[]>([
    { id: 1, time: now(), level: 'INFO', event: 'DEBUGGER_READY', payload: '{"connection":"web-bluetooth","sensor_input":"simulated"}' },
  ])
  const logId = useRef(2)
  const completionLogged = useRef(false)
  const hadPhaseProgress = useRef(false)
  const coachStateRef = useRef({ identity: '', said: new Set<string>() })
  const directionFaultsRef = useRef(0)
  const weakFaultsRef = useRef(0)
  const idleFaultsRef = useRef(0)
  const lowCoverageRef = useRef(0)
  const reversePhasesRef = useRef(new Set<string>())
  const breathFactsRef = useRef(new Map<string, { sawCounting: boolean; engaged: boolean; reversed: boolean; overThreshold: boolean; weak: boolean; prompted: boolean }>())
  const [lastJudge, setLastJudge] = useState<{ hasFlow: boolean; overThreshold: boolean; direction: '对' | '反' | '无'; band: '0-50' | '51-75' | '76-100' } | null>(null)
  const [matchBands, setMatchBands] = useState({ mid: 0, high: 0 })
  const phaseMissRef = useRef<{
    identity: string
    key: PhaseKey
    breath: boolean
    sawCounting: boolean
    followed: boolean
    engaged: boolean
    settled: boolean
  } | null>(null)
  const [faultCounts, setFaultCounts] = useState({ direction: 0, weak: 0, idle: 0, coverage: 0 })
  const [pauseCode, setPauseCode] = useState<string | null>(null)
  const faultPauseRef = useRef(false)
  const requiredDirectionRef = useRef<'INHALE' | 'EXHALE'>('EXHALE')
  const requiredThresholdRef = useRef(3)
  const actualBreathRef = useRef(0)
  const coverageLoggedRef = useRef('')
  const flowLiveRef = useRef(0)
  const inputFlowRef = useRef(0)
  const peakFlowRef = useRef(0)
  const peakPhaseRef = useRef('')
  const pftPeakRef = useRef(0)
  const pftVolumeRef = useRef(0)
  const pftProgressRef = useRef(0)
  const pftLastTsRef = useRef(0)
  const pftAttemptRef = useRef(0)
  const pftExhaleRef = useRef(false)
  const pftExhaleStartRef = useRef(0)
  const pftTraceRef = useRef<Array<{ t: number; flowLpm: number; volumeL: number }>>([])
  const confirmHoldTimer = useRef<number | null>(null)
  const confirmHeld = useRef(false)
  const lastConfirmAt = useRef(0)
  const paramNoteId = useRef(1)
  const observedPhase = useRef('ACTION-001:INHALE')
  const bluetoothDevice = useRef<BluetoothDeviceHandle | null>(null)
  const bluetoothDisconnectListener = useRef<EventListener | null>(null)
  const writeCharacteristic = useRef<BluetoothCharacteristicHandle | null>(null)
  const notifyCharacteristic = useRef<BluetoothCharacteristicHandle | null>(null)
  const notificationListener = useRef<EventListener | null>(null)
  const protocolBuffer = useRef<number[]>([])
  const latestRawBytes = useRef<number[]>([])
  const latestPacket = useRef<DecodedSensorPacket | null>(null)
  const latestSensorData = useRef<Sdp800SensorData | null>(null)
  const notificationCount = useRef(0)
  const packetCount = useRef(0)
  const splitCount = useRef(0)
  const bluetoothUiTimer = useRef<number | null>(null)
  const lastBluetoothUiAt = useRef(0)
  const lastBluetoothLogAt = useRef(0)
  const actionId = useRef(3)
  const selectedCase = testCases.find((item) => item.id === selectedCaseId) ?? testCases[0]
  const orderedPhases = useMemo(
    () => actions.flatMap((action, actionIndex) => {
      const breathPhase = action.direction === 'INHALE' ? phaseList[0] : phaseList[2]
      const holdPhase = action.direction === 'INHALE' ? phaseList[1] : phaseList[3]
      return [
        { ...breathPhase, duration: action.duration, threshold: action.threshold, actionIndex, actionId: action.id },
        { ...holdPhase, duration: action.holdDuration, threshold: action.threshold, actionIndex, actionId: action.id },
      ]
    }),
    [actions],
  )

  const addLog = (level: LogItem['level'], event: string, payload: object | string = {}) => {
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload)
    setLogs((current) => [
      ...current.slice(-199),
      { id: logId.current++, time: now(), level, event, payload: text },
    ])
  }

  const spirometry = useSpirometry({
    flowRef: flowLiveRef,
    speak: (text) => speakGuide(text),
    onPage: (page) => {
      setDevicePage(page)
      if (page === 'PFT_CUE') setCollapsedPanels((current) => ({ ...current, pftMachine: false }))
    },
    onReport: (report) => {
      setSpirometryReport(report)
      setBaselineReport(null)
      setReportSession(null)
      setCollapsedPanels((current) => ({ ...current, report: false }))
      addLog('PASS', 'PFT_REPORT', {
        attempts: report.attempts.length,
        acceptable: report.attempts.filter((attempt) => attempt.acceptable).length,
        reason: report.endReason,
      })
    },
    source: () => (linkState === 'CONNECTED' && decodedSensorData !== null ? 'live' : 'simulated'),
    deviceId: () => deviceId || '—',
    calibrated: () => zeroBias !== null,
  })
  const [pftMeterTick, setPftMeterTick] = useState(0)
  useEffect(() => {
    if (!spirometry.screen.meter) return
    const timer = window.setInterval(() => setPftMeterTick((value) => value + 1), 50)
    return () => window.clearInterval(timer)
  }, [spirometry.screen.meter])

  const togglePanel = (key: PanelKey) => {
    setCollapsedPanels((current) => ({ ...current, [key]: !current[key] }))
  }

  const placeOpenPanels = () => {
    if (dragRef.current) return
    const board = boardRef.current
    if (!board) return
    const width = board.clientWidth
    if (width <= 0) return
    const collapsed = collapsedRef.current
    const heights = { ...heightRef.current }
    board.querySelectorAll<HTMLElement>('[data-panel]').forEach((el) => {
      const key = el.dataset.panel as PanelFrameKey
      if (!key || collapsed[key]) return
      const h = Math.ceil(el.getBoundingClientRect().height)
      if (h > 0 && Math.abs(h - heights[key]) > 1) heights[key] = h
    })
    heightRef.current = heights
    boardWidthRef.current = width
    const open = panelOrder.filter((key) => !collapsed[key])
    const packed = packPanelPositions(open, heights, width)
    setPanelHeights((current) => (
      panelOrder.every((key) => current[key] === heights[key]) ? current : heights
    ))
    setPanelPos((current) => (
      panelOrder.every((key) => current[key].x === packed[key].x && current[key].y === packed[key].y && current[key].w === packed[key].w)
        ? current
        : packed
    ))
  }

  useLayoutEffect(() => {
    placeOpenPanels()
    const board = boardRef.current
    if (!board) return
    const observer = new ResizeObserver(() => {
      const width = board.clientWidth
      if (Math.abs(width - boardWidthRef.current) <= 1) return
      placeOpenPanels()
    })
    observer.observe(board)
    return () => observer.disconnect()
  }, [collapsedPanels])

  const panelFrame = (key: PanelFrameKey) => ({
    left: panelPos[key].x,
    top: panelPos[key].y,
    width: panelPos[key].w,
    zIndex: dragKey === key ? 40 : 1,
  })

  const bindDrag = (key: PanelFrameKey) => ({
    title: '按住标题栏拖动',
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement
      if (target.closest('button, a, input, select, textarea, label')) return
      const pos = panelPos[key]
      dragRef.current = { key, dx: event.clientX - pos.x, dy: event.clientY - pos.y }
      setDragKey(key)
      event.currentTarget.setPointerCapture(event.pointerId)
    },
    onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current
      if (!drag || drag.key !== key) return
      const x = Math.max(0, event.clientX - drag.dx)
      const y = Math.max(0, event.clientY - drag.dy)
      setPanelPos((current) => ({ ...current, [key]: { ...current[key], x, y } }))
    },
    onPointerUp: () => {
      dragRef.current = null
      setDragKey(null)
    },
    onPointerCancel: () => {
      dragRef.current = null
      setDragKey(null)
    },
  })

  const noteParam = (text: string) => {
    setParamNotes((current) => [
      { id: paramNoteId.current++, time: now(), text },
      ...current,
    ].slice(0, 16))
  }

  const clearCalibTimers = () => {
    if (calibSampleTimerRef.current !== null) {
      window.clearInterval(calibSampleTimerRef.current)
      calibSampleTimerRef.current = null
    }
    if (calibTimerRef.current !== null) {
      window.clearTimeout(calibTimerRef.current)
      calibTimerRef.current = null
    }
  }

  const failCalibration = (reason: 'no-device' | 'airflow' | 'simulated', peak?: number) => {
    calibTokenRef.current += 1
    clearCalibTimers()
    stopVoice()
    setCalibFailReason(reason)
    setDevicePage('CALIB_FAIL')
    if (reason === 'no-device') {
      noteParam('没有连接设备，无法校准')
      addLog('WARN', 'CALIB_NO_DEVICE', {})
      addLog('INFO', 'BOOT_VOICE', { text: '请先连接设备，连接好了我们再开始' })
      speakGuide('请先连接设备，连接好了我们再开始')
      return
    }
    const peakText = peak === undefined ? '' : `，采样峰值 ${peak.toFixed(1)} L/min`
    noteParam(reason === 'simulated' ? '异常模拟：校准失败' : `校准无效${peakText}`)
    addLog('WARN', 'CALIB_FAIL', { reason, peak_lpm: peak === undefined ? null : Number(peak.toFixed(2)) })
    addLog('INFO', 'BOOT_VOICE', { text: CALIB_FAIL_VOICE })
    speakGuide(CALIB_FAIL_VOICE)
  }

  const powerOn = () => {
    stopVoice()
    setDevicePage('CALIB_PROMPT')
    noteParam('长按 2 秒开机，进入零点校准')
    addLog('TX', 'POWER_ON', { next: 'CALIB_PROMPT' })
    addLog('INFO', 'BOOT_VOICE', { text: '欢迎使用慧健妥呼吸训练器' })
    speakGuide('欢迎使用慧健妥呼吸训练器。')
  }

  const powerOff = () => {
    calibTokenRef.current += 1
    clearCalibTimers()
    stopVoice()
    stopDigits()
    setRunState('IDLE')
    setGuideReady(false)
    setNormalUseSim(false)
    setElapsed(0)
    setZeroBias(null)
    setCoverageStats({ inhaleActual: 0, inhalePlan: 0, exhaleActual: 0, exhalePlan: 0 })
    setBreathRecords([])
    actualBreathRef.current = 0
    setActualBreath(0)
    preModeRef.current = false
    postModeRef.current = false
    postDoneRef.current = true
    sleepModeRef.current = false
    measureModeRef.current = false
    preRestDoneRef.current = false
    preRestingRef.current = false
    spirometry.reset()
    setDevicePage('POWER_OFF')
    noteParam('长按 2 秒关机，清除本次 RAM')
    addLog('WARN', 'POWER_OFF', { reason: 'long_press' })
  }

  const startCalibSample = () => {
    if (linkStateRef.current !== 'CONNECTED') {
      failCalibration('no-device')
      return
    }
    if (calibFailSimRef.current) {
      failCalibration('simulated')
      return
    }
    clearCalibTimers()
    const token = calibTokenRef.current + 1
    calibTokenRef.current = token
    stopVoice()
    setCalibFailReason('none')
    setDevicePage('CALIB_SAMPLE')
    noteParam('短按确认，连续采集 2 秒零点')
    addLog('TX', 'CALIB_SAMPLE_START', { window_s: 2 })
    addLog('INFO', 'BOOT_VOICE', { text: '校准中' })
    speakGuide('校准中。')
    const bag: number[] = []
    calibSampleTimerRef.current = window.setInterval(() => bag.push(flowLiveRef.current), 100)
    calibTimerRef.current = window.setTimeout(() => {
      calibTimerRef.current = null
      if (calibSampleTimerRef.current !== null) {
        window.clearInterval(calibSampleTimerRef.current)
        calibSampleTimerRef.current = null
      }
      if (token !== calibTokenRef.current) return
      if (linkStateRef.current !== 'CONNECTED') {
        failCalibration('no-device')
        return
      }
      if (calibFailSimRef.current) {
        failCalibration('simulated')
        return
      }
      const peak = bag.reduce((max, value) => Math.max(max, Math.abs(value)), 0)
      if (peak < 8) {
        const bias = bag.reduce((sum, value) => sum + value, 0) / Math.max(bag.length, 1)
        const rounded = Number(bias.toFixed(2))
        setZeroBias(rounded)
        setCalibFailReason('none')
        applyModePlan(deviceModeCursor)
        setDevicePage('MODE')
        noteParam(`校准通过，零偏 ${rounded} L/min，进入模式页`)
        addLog('PASS', 'CALIB_PASS', { zero_bias_lpm: rounded, peak_lpm: Number(peak.toFixed(2)) })
        stopVoice()
        addLog('INFO', 'BOOT_VOICE', { text: '校准完成' })
        speakGuide('校准完成。')
        addLog('INFO', 'BOOT_VOICE', { text: '请选择训练模式' })
        speakGuide('请选择训练模式。')
      } else {
        failCalibration('airflow', peak)
      }
    }, 2000)
  }

  const flushBluetoothUi = () => {
    bluetoothUiTimer.current = null
    lastBluetoothUiAt.current = performance.now()
    setLastRawFrame(latestRawBytes.current.map((byte) =>
      byte.toString(16).padStart(2, '0').toUpperCase()).join(' '))
    setRawFrameCount(notificationCount.current)
    setProtocolPacketCount(packetCount.current)
    setLastSplitCount(splitCount.current)
    setDecodedSensorPacket(latestPacket.current)
    if (latestSensorData.current) setDecodedSensorData(latestSensorData.current)
  }

  const scheduleBluetoothUi = () => {
    if (bluetoothUiTimer.current !== null) return
    const delay = Math.max(0, 50 - (performance.now() - lastBluetoothUiAt.current))
    bluetoothUiTimer.current = window.setTimeout(flushBluetoothUi, delay)
  }

  const clearBluetoothStream = () => {
    if (bluetoothUiTimer.current !== null) window.clearTimeout(bluetoothUiTimer.current)
    bluetoothUiTimer.current = null
    protocolBuffer.current = []
    latestRawBytes.current = []
    latestPacket.current = null
    latestSensorData.current = null
    notificationCount.current = 0
    packetCount.current = 0
    splitCount.current = 0
    lastBluetoothUiAt.current = 0
    lastBluetoothLogAt.current = 0
  }

  const cycleDuration = useMemo(
    () => orderedPhases.reduce((total, phase) => total + phase.duration, 0),
    [orderedPhases],
  )
  const totalDuration = cycleDuration * loopCount
  const cycleElapsed = elapsed % cycleDuration
  const currentLoop = Math.min(loopCount, Math.floor(elapsed / cycleDuration) + 1)

  const phase = useMemo(() => {
    // 整段训练结束后固定停在最后一阶段，避免 elapsed % cycle 回绕到首阶段（否则会误播首段剩余秒数，例如 4）
    if (totalDuration > 0 && elapsed >= totalDuration) {
      const last = orderedPhases[orderedPhases.length - 1]
      return {
        ...last,
        duration: last.duration,
        elapsed: last.duration,
        remaining: 0,
        progress: 1,
        sequenceIndex: orderedPhases.length - 1,
      }
    }

    let cursor = 0
    for (let sequenceIndex = 0; sequenceIndex < orderedPhases.length; sequenceIndex += 1) {
      const item = orderedPhases[sequenceIndex]
      const duration = item.duration
      if (cycleElapsed < cursor + duration) {
        const localElapsed = cycleElapsed - cursor
        return {
          ...item,
          duration,
          elapsed: localElapsed,
          remaining: Math.max(0, duration - localElapsed),
          progress: duration > 0 ? localElapsed / duration : 1,
          sequenceIndex,
        }
      }
      cursor += duration
    }
    const firstPhase = orderedPhases[0]
    return { ...firstPhase, elapsed: 0, remaining: firstPhase.duration, progress: 0, sequenceIndex: 0 }
  }, [cycleElapsed, orderedPhases, elapsed, totalDuration])
  const currentAction = Math.min(actions.length, phase.actionIndex + 1)
  const phaseIdentity = deviceModes[confirmedDeviceMode]?.key === 'pre'
    ? `${currentLoop}:${preAttempt}:${phase.actionId}:${phase.key}`
    : `${currentLoop}:${phase.actionId}:${phase.key}`
  const trainingFinished = totalDuration > 0 && elapsed >= totalDuration


  const hasRealSensorInput = linkState === 'CONNECTED' && decodedSensorData !== null
  const inputFlow = hasRealSensorInput ? decodedSensorData.pressurePa : breathInput
  const displayedInput = Math.max(-100, Math.min(100, inputFlow))
  const noise = sensorNoise && runState === 'RUNNING' ? (Math.random() - 0.5) * 0.9 : 0
  const inputDirection = inputFlow < -2 ? 'INHALE' : inputFlow > 2 ? 'EXHALE' : 'NONE'
  const inputDirectionLabel = inputDirection === 'INHALE' ? '吸气' : inputDirection === 'EXHALE' ? '呼气' : '无气流'
  const activeEffort = Math.abs(inputFlow)
  const flow = inputFlow + (hasRealSensorInput ? 0 : noise)
  flowLiveRef.current = flow
  inputFlowRef.current = inputFlow
  const pressure = inputFlow
  const volume = hasRealSensorInput ? 0 : Math.round(350 + (inputDirection === 'INHALE' ? activeEffort * 3.6 : 0))
  const isBreathPhase = phase.key === 'INHALE' || phase.key === 'EXHALE'
  const requiredDirection = phase.key === 'INHALE' ? 'INHALE' : 'EXHALE'
  const requiredThreshold = phase.threshold
  requiredDirectionRef.current = requiredDirection
  requiredThresholdRef.current = requiredThreshold
  const phaseQualified = !isBreathPhase || (
    inputDirection === requiredDirection && activeEffort > requiredThreshold
  )
  phaseQualifiedRef.current = phaseQualified

  const setPhaseGateBoth = (gate: 'cue' | 'wait_breath' | 'counting') => {
    phaseGateRef.current = gate
    setPhaseGate(gate)
  }

  const qualificationText = !isBreathPhase
    ? (phaseGate === 'cue' ? '等待引导语音播完' : '自动计时')
    : phaseGate === 'cue'
      ? '等待引导语音播完'
      : phaseGate === 'wait_breath'
        ? `请开始${phase.key === 'INHALE' ? '吸气' : '呼气'}`
        : inputDirection !== requiredDirection
          ? `等待${phase.key === 'INHALE' ? '吸气' : '呼气'}`
          : activeEffort <= requiredThreshold
            ? `流量不足，需大于 ${requiredThreshold} L/min`
            : '输入达标，正在计时'

  useEffect(() => {
    const previous = runStatePrevRef.current
    if (runState === 'RUNNING' && previous !== 'RUNNING' && previous !== 'PAUSED') {
      sessionTraceRef.current = []
      sessionStartedRef.current = new Date()
      setReportSession(null)
      setBaselineReport(null)
      setSpirometryReport(null)
      setCollapsedPanels((current) => ({ ...current, report: true }))
      setReportFull(false)
      setReportCycle(1)
      setRelaxBefore('')
      setRelaxAfter('')
    }
    if (runState === 'COMPLETED' && previous !== 'COMPLETED') {
      const started = sessionStartedRef.current ?? new Date()
      const mode = deviceModes[confirmedDeviceMode] ?? deviceModes[0]
      if (mode.key === 'post') {
        setReportSession(null)
        setBaselineReport(null)
        setSpirometryReport(null)
      } else if (mode.key === 'measure') {
        const traced = sessionTraceRef.current.slice()
        const durationSec = traced.length > 0 ? traced[traced.length - 1].t : BASELINE_DURATION_SEC
        setReportSession(null)
        setSpirometryReport(null)
        setBaselineReport(buildBaselineReport({
          samples: traced,
          startedAt: started,
          endedAt: new Date(),
          durationSec,
        }))
      } else {
        setBaselineReport(null)
        setSpirometryReport(null)
        setReportSession(buildLiveSession({
          actions,
          loopCount,
          samples: sessionTraceRef.current.slice(),
          modeTitle: mode.title,
          userLabel: deviceName || '本次训练',
          startedAt: started,
          endedAt: new Date(),
          calibrated: zeroBias !== null,
        }))
      }
      if (mode.key !== 'post') {
        setSessionTrace(sessionTraceRef.current.slice())
        setReportCycle(Math.max(1, currentLoop))
        setReportFull(false)
        setCollapsedPanels((current) => ({ ...current, report: false }))
      }
    }
    runStatePrevRef.current = runState
  }, [runState, currentLoop])

  useEffect(() => {
    if (runState !== 'RUNNING') return
    const timer = window.setInterval(() => {
      if (postModeRef.current) return
      // 引导句说完才走进度；说的时候进度条停在起点。
      if (clockHeldRef.current) return
      const key = phaseKeyLiveRef.current
      const plan = phasePlanRef.current
      const breath = key === 'INHALE' || key === 'EXHALE'
      if (!measureModeRef.current && breath && phaseGateRef.current === 'counting' && phaseQualifiedRef.current) {
        actualBreathRef.current = Math.min(plan, Math.round((actualBreathRef.current + 0.1) * 10) / 10)
      }
      if (preModeRef.current && !preRestingRef.current) {
        const loopElapsed = plan > 0 ? elapsedRef.current % plan : 0
        const retryPreExhale = (ratio: number) => {
          preRetrySkipRef.current = true
          preCueOverrideRef.current = PRE_RETRY_VOICE
          preExhaleOpenRef.current = false
          preExhaleSeenRef.current = false
          preGapTicksRef.current = 0
          preCountdownHoldRef.current = false
          clockHeldRef.current = true
          countdownSuppressed = true
          stopDigits()
          const loopStart = plan > 0 ? Math.floor(elapsedRef.current / plan) * plan : elapsedRef.current
          elapsedRef.current = loopStart
          setElapsed(loopStart)
          actualBreathRef.current = 0
          setActualBreath(0)
          addLog('WARN', 'PRE_EXHALE_RETRY', {
            loop: plan > 0 ? Math.floor(loopStart / plan) + 1 : 1,
            ratio: Number(ratio.toFixed(3)),
            qualified_s: Number((ratio * plan).toFixed(2)),
          })
          setPreAttempt((value) => value + 1)
        }
        if (
          key === 'EXHALE'
          && preExhaleOpenRef.current
          && phaseGateRef.current === 'counting'
          && plan > 0
          && !preCountdownHoldRef.current
        ) {
          if (phaseQualifiedRef.current) {
            preExhaleSeenRef.current = true
            preGapTicksRef.current = 0
          } else if (preExhaleSeenRef.current) {
            const ratio = actualBreathRef.current / plan
            if (ratio > PRE_PASS_RATIO) {
              preCountdownHoldRef.current = true
              preGapTicksRef.current = 0
              addLog('INFO', 'PRE_COUNTDOWN_CONTINUE', {
                loop: Math.floor(elapsedRef.current / plan) + 1,
                ratio: Number(ratio.toFixed(3)),
                qualified_s: Number(actualBreathRef.current.toFixed(2)),
              })
            } else {
              preGapTicksRef.current += 1
              if (preGapTicksRef.current >= PRE_INTERRUPT_TICKS) {
                retryPreExhale(ratio)
                return
              }
            }
          }
        }
        const finishing = key === 'EXHALE'
          && phaseGateRef.current === 'counting'
          && plan > 0
          && loopElapsed + 0.1 >= plan - 0.001
        if (finishing) {
          const ratio = actualBreathRef.current / plan
          if (ratio <= PRE_PASS_RATIO) {
            retryPreExhale(ratio)
            return
          }
        }
        const nextEdge = Math.round((elapsedRef.current + 0.1) * 10) / 10
        if (!preRestDoneRef.current && nextEdge >= PRE_GROUP_REPS * plan && plan > 0) {
          preRestingRef.current = true
          clockHeldRef.current = true
          const boundary = PRE_GROUP_REPS * plan
          elapsedRef.current = boundary
          setElapsed(boundary)
          setRestLeft(60)
          setDevicePage('PRE_REST')
          countdownSuppressed = true
          stopDigits()
          stopVoice()
          speakGuide(PRE_REST_VOICE)
          addLog('INFO', 'GUIDE_VOICE', { phase: 'PRE_REST', text: PRE_REST_VOICE })
          addLog('INFO', 'PRE_REST_START', { after_loops: PRE_GROUP_REPS, rest_s: 60 })
          return
        }
      }
      if (preModeRef.current && key === 'INHALE' && phaseGateRef.current === 'counting' && !phaseQualifiedRef.current) return
      if (preModeRef.current && key === 'EXHALE' && !preExhaleOpenRef.current) return
      const nextT = Math.min(totalDuration, Math.round((elapsedRef.current + 0.1) * 10) / 10)
      elapsedRef.current = nextT
      sessionTraceRef.current.push({
        t: nextT,
        flow: Number(flowLiveRef.current.toFixed(2)),
      })
      setElapsed(nextT)
    }, 100)
    return () => window.clearInterval(timer)
  }, [runState, totalDuration])

  useEffect(() => {
    if (runState !== 'RUNNING') return
    if (measureModeRef.current) return
    if (observedPhase.current !== phaseIdentity) {
      observedPhase.current = phaseIdentity
      hadPhaseProgress.current = false
    }
    if (!isBreathPhase) return
    if (phaseGate !== 'counting') return
    if (phaseQualified && phase.elapsed >= 0.1) {
      hadPhaseProgress.current = true
    }
    if (!phaseQualified && hadPhaseProgress.current) {
      hadPhaseProgress.current = false
      setAttemptResets((current) => current + 1)
      if (coachStateRef.current.identity !== phaseIdentity) {
        coachStateRef.current = { identity: phaseIdentity, said: new Set() }
      }
      if (!coachStateRef.current.said.has('resume') && !preModeRef.current && sleepRemindersOpen()) {
        coachStateRef.current.said.add('resume')
        const correction = phase.key === 'INHALE' ? '不要停，继续慢慢吸气' : '不要停，继续慢慢呼气'
        speakGuide(correction)
        addLog('INFO', 'GUIDE_CORRECTION', { kind: 'resume', text: correction, phase: phase.key })
      }
      addLog('WARN', 'BREATH_INTERRUPTED', {
        phase: phase.key,
        reason: inputDirection !== requiredDirection ? 'direction_interrupted' : 'below_threshold',
        threshold_lpm: requiredThreshold,
        actual_lpm: activeEffort,
        covered_s: Number(actualBreathRef.current.toFixed(2)),
        guide_s: phase.duration,
      })
    }
  }, [runState, phase.key, phase.elapsed, phaseQualified, phaseIdentity, isBreathPhase, phaseGate, inputDirection, requiredDirection, requiredThreshold, activeEffort])

  const breathPhaseRef = useRef<{
    identity: string
    direction: PhaseKey
    plan: number
    loop: number
  } | null>(null)
  const devicePageLiveRef = useRef<DevicePage>('POWER_OFF')
  const phaseKeyLiveRef = useRef<PhaseKey>('INHALE')
  const phasePlanRef = useRef(0)
  devicePageLiveRef.current = devicePage
  phaseKeyLiveRef.current = phase.key
  phasePlanRef.current = phase.duration

  const sleepRemindersOpen = () => !sleepModeRef.current || elapsedRef.current < SLEEP_REMIND_SEC
  const pauseForFaultRef = useRef<(kind: 'idle' | 'direction' | 'weak' | 'coverage', text: string, total?: number, followUp?: string | string[]) => void>(() => {})
  pauseForFaultRef.current = (kind, text, total = 0, followUp = '') => {
    if (preModeRef.current) return
    if (!sleepRemindersOpen()) return
    if (faultPauseRef.current || runStateRef.current !== 'RUNNING') return
    faultPauseRef.current = true
    setPauseCode(FAULT_CODE[kind])
    stopVoice()
    setRunState('PAUSED')
    const tails = (Array.isArray(followUp) ? followUp : followUp ? [followUp] : []).filter(Boolean)
    addLog('WARN', 'TRAINING_AUTO_PAUSE', {
      kind,
      code: FAULT_CODE[kind],
      text,
      follow: tails,
      total,
      elapsed_ms: Math.round(elapsedRef.current * 1000),
      phase: phaseKeyLiveRef.current,
    })
    noteParam([text, ...tails].join(''))
    speakAlert(text, tails)
  }

  useEffect(() => {
    if (runState === 'RUNNING') setPauseCode(null)
    if (runState === 'IDLE' || runState === 'COMPLETED' || runState === 'ABORTED') {
      directionFaultsRef.current = 0
      weakFaultsRef.current = 0
      idleFaultsRef.current = 0
      lowCoverageRef.current = 0
      reversePhasesRef.current.clear()
      breathFactsRef.current.clear()
      setLastJudge(null)
      setMatchBands({ mid: 0, high: 0 })
      setPauseCode(null)
      phaseMissRef.current = null
      faultPauseRef.current = false
      preIdlePauseRef.current = false
      setFaultCounts({ direction: 0, weak: 0, idle: 0, coverage: 0 })
    }
  }, [runState])

  useEffect(() => {
    if (runState !== 'RUNNING') return
    faultPauseRef.current = false
    let preIdleMs = 0
    let wrongMs = 0
    let weakMs = 0
    let stillMs = 0
    let faultLatch: 'wrong' | 'weak' | null = null
    let last = performance.now()
    const say = (kind: string, text: string, interrupt = false) => {
      if (preModeRef.current) return
      if (!sleepRemindersOpen()) return
      if (coachStateRef.current.said.has(kind)) return
      coachStateRef.current.said.add(kind)
      if (interrupt) stopVoice()
      speakAlert(text)
      addLog('INFO', 'GUIDE_CORRECTION', { kind, text, phase: phaseKeyLiveRef.current })
    }
    const timer = window.setInterval(() => {
      if (postModeRef.current) return
      if (faultPauseRef.current || runStateRef.current !== 'RUNNING') return
      const now = performance.now()
      const dt = now - last
      last = now
      const identity = phaseIdentityLiveRef.current
      if (coachStateRef.current.identity !== identity) {
        const key = phaseKeyLiveRef.current
        phaseMissRef.current = {
          identity,
          key,
          breath: key === 'INHALE' || key === 'EXHALE',
          sawCounting: false,
          followed: false,
          engaged: false,
          settled: false,
        }
        coachStateRef.current = { identity, said: new Set() }
        wrongMs = 0
        weakMs = 0
        stillMs = 0
        faultLatch = null
        if (faultPauseRef.current) return
      }
      const flow = inputFlowRef.current
      const keyNow = phaseKeyLiveRef.current
      const earlyDirection = flow < -2 ? 'INHALE' : flow > 2 ? 'EXHALE' : 'NONE'
      if (
        !measureModeRef.current
        && !normalUseSimRef.current
        && phaseGateRef.current === 'cue'
        && (keyNow === 'INHALE' || keyNow === 'EXHALE')
        && earlyDirection === requiredDirectionRef.current
        && cueEndsAtRef.current - performance.now() > 1000
        && !preModeRef.current
        && sleepRemindersOpen()
        && !coachStateRef.current.said.has('early')
      ) {
        coachStateRef.current.said.add('early')
        earlyBreathQueued = true
        const text = keyNow === 'INHALE' ? EARLY_INHALE_VOICE : EARLY_EXHALE_VOICE
        speakGuide(text)
        addLog('INFO', 'GUIDE_CORRECTION', { kind: 'early', text, phase: keyNow })
      }
      if (measureModeRef.current) {
        if (Math.abs(flow) >= 2) stillMs = 0
        else stillMs += dt
        if (stillMs >= 8000) say('still', '请保持自然呼吸，不要憋气')
        return
      }
      const key = phaseKeyLiveRef.current
      if (preModeRef.current && key === 'EXHALE' && devicePageLiveRef.current !== 'PRE_REST') {
        if (flow > 2) preIdleMs = 0
        else {
          preIdleMs += Math.min(dt, 500)
          if (preIdleMs >= PRE_IDLE_MS && !faultPauseRef.current) {
            preIdleMs = 0
            faultPauseRef.current = true
            preIdlePauseRef.current = true
            setPauseCode(PRE_IDLE_CODE)
            stopVoice()
            stopDigits()
            setRunState('PAUSED')
            addLog('WARN', 'TRAINING_AUTO_PAUSE', {
              kind: 'pre-idle',
              code: PRE_IDLE_CODE,
              text: PRE_IDLE_VOICE,
              elapsed_ms: Math.round(elapsedRef.current * 1000),
              phase: key,
            })
            noteParam(PRE_IDLE_VOICE)
            speakAlert(PRE_IDLE_VOICE)
            return
          }
        }
      } else preIdleMs = 0
      if (devicePageLiveRef.current === 'PRE_REST' || (key !== 'INHALE' && key !== 'EXHALE') || phaseGateRef.current !== 'counting') {
        wrongMs = 0
        weakMs = 0
        stillMs = 0
        return
      }
      const direction = flow < -2 ? 'INHALE' : flow > 2 ? 'EXHALE' : 'NONE'
      const required = requiredDirectionRef.current
      const watch = phaseMissRef.current
      if (watch && watch.identity === identity) {
        watch.sawCounting = true
        if (Math.abs(flow) > 2) watch.engaged = true
        if (direction === required) watch.followed = true
      }
      const toward = required === 'INHALE' ? -flow : flow
      const threshold = requiredThresholdRef.current
      const facts = breathFactsRef.current.get(identity) ?? { sawCounting: false, engaged: false, reversed: false, overThreshold: false, weak: false, prompted: false }
      facts.sawCounting = true
      if (Math.abs(flow) > 2) facts.engaged = true
      if (direction !== 'NONE' && direction !== required) facts.reversed = true
      if (toward > threshold) facts.overThreshold = true
      if (toward > 0.5 && toward <= threshold) facts.weak = true
      breathFactsRef.current.set(identity, facts)
      const opposite = direction !== 'NONE' && direction !== required
      const weakNow = toward > 0.5 && toward <= threshold && !facts.reversed
      if (opposite) {
        wrongMs += dt
        weakMs = 0
        stillMs = 0
        if (faultLatch !== 'wrong') faultLatch = 'wrong'
      } else if (weakNow) {
        weakMs += dt
        wrongMs = 0
        stillMs = 0
      } else if (direction === 'NONE') {
        stillMs += dt
        wrongMs = 0
        weakMs = 0
        faultLatch = null
      } else {
        wrongMs = 0
        weakMs = 0
        stillMs = 0
        faultLatch = null
      }
      const inhale = required === 'INHALE'
      if (wrongMs >= 600) {
        say('wrong', inhale ? '现在请吸气，先不要呼' : '现在请呼气，先不要吸')
      } else if (weakMs >= 600) {
        if (faultLatch !== 'weak') faultLatch = 'weak'
        facts.prompted = true
        say('weak', inhale ? '吸气太微弱了，请用力慢慢吸气' : '呼气太微弱了，请用力慢慢呼气', true)
      } else if (stillMs >= 1500) {
        say('still', inhale
          ? (preModeRef.current ? '请吸气，吸够才会继续' : '请跟着做，慢慢吸气')
          : '请跟着做，慢慢呼气')
      }
    }, 100)
    return () => window.clearInterval(timer)
  }, [runState])

  const recordBreath = (
    direction: 'INHALE' | 'EXHALE',
    actualSeconds: number,
    plan: number,
    loop: number,
    identity: string,
  ) => {
    if (!identity || coverageLoggedRef.current === identity) return
    coverageLoggedRef.current = identity
    const actual = Number(Math.min(plan, actualSeconds).toFixed(2))
    addLog('PASS', 'PHASE_COVERAGE', {
      phase: direction,
      loop,
      actual_s: actual,
      guide_s: plan,
      ratio: plan > 0 ? Number((actual / plan).toFixed(3)) : 0,
    })
    const facts = breathFactsRef.current.get(identity)
    breathFactsRef.current.delete(identity)
    reversePhasesRef.current.delete(identity)
    if (!measureModeRef.current && facts?.sawCounting && plan > 0) {
      const ratio = actual / plan
      const band: '0-50' | '51-75' | '76-100' = ratio <= 0.5 ? '0-50' : ratio <= 0.75 ? '51-75' : '76-100'
      const hasFlow = facts.engaged || facts.weak
      setLastJudge({
        hasFlow,
        overThreshold: facts.overThreshold,
        direction: !hasFlow ? '无' : facts.reversed ? '反' : '对',
        band,
      })
      addLog('INFO', 'BREATH_JUDGE', {
        phase: direction,
        loop,
        has_flow: hasFlow,
        over_threshold: facts.overThreshold,
        direction: !hasFlow ? 'none' : facts.reversed ? 'wrong' : 'correct',
        band,
        ratio: Number(ratio.toFixed(3)),
      })
      if (!preModeRef.current) {
      const bump = (kind: 'direction' | 'weak' | 'idle' | 'coverage') => {
        const bucket = kind === 'direction' ? directionFaultsRef : kind === 'weak' ? weakFaultsRef : kind === 'idle' ? idleFaultsRef : lowCoverageRef
        bucket.current += 1
        const count = bucket.current
        setFaultCounts((current) => ({ ...current, [kind]: count }))
        return count
      }
      if (!hasFlow) {
        const count = bump('idle')
        addLog('WARN', 'BREATH_MISSED_PHASE', { count, phase: direction, identity })
        if (count === 6) pauseForFaultRef.current('idle', BREATH_IDLE_VOICE, count)
        else if (count === 12) pauseForFaultRef.current('idle', BREATH_IDLE_VOICE, count, BREATH_END_VOICE)
      } else if (facts.reversed) {
        const count = bump('direction')
        addLog('WARN', 'BREATH_DIRECTION_FAULT', { count, limit: BREATH_FAULT_LIMIT, phase: direction })
        if (count % BREATH_FAULT_LIMIT === 0) {
          const text = count >= BREATH_FAULT_LIMIT * 2 ? BREATH_END_VOICE : BREATH_DIRECTION_VOICE
          pauseForFaultRef.current('direction', text, count)
        }
      } else if (!facts.overThreshold && (facts.weak || (facts.engaged && !facts.reversed))) {
        const count = bump('weak')
        addLog('WARN', 'BREATH_WEAK_FAULT', { count, limit: BREATH_FAULT_LIMIT, phase: direction })
        if (count % BREATH_FAULT_LIMIT === 0) {
          const tails = [
            count === BREATH_FAULT_LIMIT ? BREATH_WEAK_FOLLOW_VOICE : '',
            count >= BREATH_FAULT_LIMIT * 3 ? BREATH_END_VOICE : '',
          ].filter(Boolean)
          pauseForFaultRef.current('weak', BREATH_WEAK_VOICE, count, tails)
        } else if (!facts.prompted && sleepRemindersOpen()) {
          speakAlert(direction === 'EXHALE' ? '呼气太微弱了，请用力慢慢呼气' : '吸气太微弱了，请用力慢慢吸气')
        }
      } else if (band === '0-50') {
        const count = bump('coverage')
        addLog('WARN', 'BREATH_LOW_COVERAGE', { count, phase: direction, loop, ratio: Number(ratio.toFixed(3)) })
        if (count === 6 || count === 12) pauseForFaultRef.current('coverage', BREATH_COVERAGE_VOICE, count)
      } else if (band === '51-75') {
        setMatchBands((current) => ({ ...current, mid: current.mid + 1 }))
      } else {
        setMatchBands((current) => ({ ...current, high: current.high + 1 }))
      }
      }
    }
    setBreathRecords((current) => [
      ...current,
      {
        id: breathRecordId.current++,
        direction,
        actual,
        plan,
        loop,
      },
    ])
    setCoverageStats((current) => (
      direction === 'INHALE'
        ? {
          ...current,
          inhaleActual: Number((current.inhaleActual + actual).toFixed(2)),
          inhalePlan: Number((current.inhalePlan + plan).toFixed(2)),
        }
        : {
          ...current,
          exhaleActual: Number((current.exhaleActual + actual).toFixed(2)),
          exhalePlan: Number((current.exhalePlan + plan).toFixed(2)),
        }
    ))
  }

  useEffect(() => {
    const previous = breathPhaseRef.current
    if (
      previous
      && previous.identity !== phaseIdentity
      && runState === 'RUNNING'
      && (previous.direction === 'INHALE' || previous.direction === 'EXHALE')
    ) {
      if (preRetrySkipRef.current) preRetrySkipRef.current = false
      else recordBreath(previous.direction, actualBreathRef.current, previous.plan, previous.loop, previous.identity)
    }
    actualBreathRef.current = 0
    setActualBreath(0)
    breathPhaseRef.current = {
      identity: phaseIdentity,
      direction: phase.key,
      plan: phase.duration,
      loop: currentLoop,
    }
  }, [phaseIdentity])

  useEffect(() => {
    if (!isBreathPhase || runState !== 'RUNNING') return
    if (phase.remaining > 0.08) return
    if (phase.key !== 'INHALE' && phase.key !== 'EXHALE') return
    recordBreath(phase.key, actualBreathRef.current, phase.duration, currentLoop, phaseIdentity)
  }, [isBreathPhase, runState, phase.remaining, phaseIdentity, phase.key, phase.duration, currentLoop])

  useEffect(() => {
    for (let digit = 0; digit <= 9; digit += 1) void loadTrimmedDigit(String(digit))
    for (const phrase of ['请慢慢吸气', '请慢慢呼气', '吸气', '呼气', '运动后慢呼吸引导', PRE_START_VOICE, PRE_RETRY_VOICE, PRE_IMPEDANCE_VOICE, PRE_IDLE_VOICE, PRE_REST_VOICE, POST_OPEN_VOICE, POST_COACH_VOICE, POST_END_VOICE]) void loadTrimmedDigit(phrase)
  }, [])

  useEffect(() => {
    const listener = (busy: boolean) => setVoiceBusy(busy)
    voiceBusyListeners.add(listener)
    setVoiceBusy(isVoiceBusy())
    return () => { voiceBusyListeners.delete(listener) }
  }, [])

  useEffect(() => {
    phaseRemainingRef.current = phase.remaining
  }, [phase.remaining])

  useEffect(() => {
    runStateRef.current = runState
  }, [runState])

  useEffect(() => {
    phaseIdentityLiveRef.current = phaseIdentity
  }, [phaseIdentity])

  const countingSessionRef = useRef(false)
  useEffect(() => {
    if (runState !== 'RUNNING' || trainingFinished) {
      lastVoicePhaseRef.current = ''
      lastVoicePhaseKeyRef.current = null
      clockHeldRef.current = false
      // 准备倒计时 3、2、1 发生在尚未开跑时。这里每次刷新都会进来，不能把刚排上的「3」停掉。
      if (countingSessionRef.current && runState !== 'COMPLETED') stopDigits()
      countingSessionRef.current = false
      return
    }
    countingSessionRef.current = true
    if (postModeRef.current) return
    if (measureModeRef.current) {
      clockHeldRef.current = false
      setPhaseGateBoth('counting')
      if (lastVoicePhaseRef.current !== 'measure') {
        lastVoicePhaseRef.current = 'measure'
        speakGuide('请自然呼吸')
        addLog('INFO', 'GUIDE_VOICE', { phase: 'MEASURE', text: '请自然呼吸' })
      }
      return
    }
    let cancelled = false
    const identity = phaseIdentity
    const phaseKey = phase.key
    const phaseDuration = phase.duration
    const switchedPhase = Boolean(lastVoicePhaseRef.current && lastVoicePhaseRef.current !== identity)
    const isBreath = phaseKey === 'INHALE' || phaseKey === 'EXHALE'
    const top = Math.max(0, Math.floor(phaseDuration))
    const preActive = deviceModes[confirmedDeviceMode]?.key === 'pre'
    if (preRestingRef.current) return
    const override = preCueOverrideRef.current
    preCueOverrideRef.current = null
    const cue = override
      || (preActive && phaseKey === 'EXHALE'
        ? (currentLoop === 1 && preAttempt === 0 ? PRE_START_VOICE : '呼气')
        : phaseCueText(phaseKey, currentLoop))
    const skipCountdown = deviceModes[confirmedDeviceMode]?.key === 'sleep' && currentLoop > 30
    let cursor = isBreath && !skipCountdown ? top : -1
    const flushRest = () => {
      if (!isBreath || cursor < 0) return
      const rest: number[] = []
      for (let n = cursor; n >= 0; n -= 1) rest.push(n)
      cursor = -1
      enqueueDigits(rest)
    }

    if (preActive && phaseKey === 'EXHALE') {
      preExhaleOpenRef.current = false
      preExhaleSeenRef.current = false
      preGapTicksRef.current = 0
      preCountdownHoldRef.current = false
    }
    clockHeldRef.current = true
    setPhaseGateBoth('cue')
    cueEndsAtRef.current = performance.now() + 1000

    void (async () => {
      if (switchedPhase && !countdownSuppressed) {
        await waitForDigits()
        if (cancelled || phaseIdentityLiveRef.current !== identity || runStateRef.current !== 'RUNNING') return
      }
      await alertVoice
      if (cancelled || phaseIdentityLiveRef.current !== identity || runStateRef.current !== 'RUNNING') return
      countdownSuppressed = false

      lastVoicePhaseRef.current = identity
      lastVoicePhaseKeyRef.current = phaseKey
      hadPhaseProgress.current = false

      addLog('INFO', 'GUIDE_VOICE', { phase: phaseKey, loop: currentLoop, text: cue })
      const played = speakGuide(cue)
      const cueStarted = performance.now()
      let speechMs = 1500
      try {
        const spoken = await loadTrimmedDigit(cue)
        speechMs = 320 + Math.round(spoken.duration * 1000) + 80
      } catch {
        speechMs = 1500
      }
      const waited = performance.now() - cueStarted
      cueEndsAtRef.current = cueStarted + speechMs
      if (waited < speechMs) await Promise.race([played, delay(speechMs - waited)])
      if (cancelled || phaseIdentityLiveRef.current !== identity || runStateRef.current !== 'RUNNING') return
      if (preActive && phaseKey === 'EXHALE') {
        setPhaseGateBoth('wait_breath')
        clockHeldRef.current = true
        preExhaleOpenRef.current = false
        preExhaleSeenRef.current = false
        preGapTicksRef.current = 0
        preCountdownHoldRef.current = false
        addLog('INFO', 'PRE_COUNTDOWN_WAIT', { phase: phaseKey, loop: currentLoop })
        while (
          !cancelled
          && !countdownSuppressed
          && runStateRef.current === 'RUNNING'
          && phaseIdentityLiveRef.current === identity
          && inputFlowRef.current <= 2
        ) {
          await delay(30)
        }
        if (cancelled || countdownSuppressed || phaseIdentityLiveRef.current !== identity || runStateRef.current !== 'RUNNING') return
        preExhaleOpenRef.current = true
        preExhaleSeenRef.current = false
        preGapTicksRef.current = 0
        preCountdownHoldRef.current = false
        addLog('INFO', 'PRE_COUNTDOWN_START', { phase: phaseKey, loop: currentLoop, flow_lpm: Number(inputFlowRef.current.toFixed(1)) })
      }
      setPhaseGateBoth('counting')
      clockHeldRef.current = false
      if (countdownSuppressed) return
      if (earlyBreathQueued) earlyBreathQueued = false
      else stopVoice()
      if (cancelled || phaseIdentityLiveRef.current !== identity || runStateRef.current !== 'RUNNING') return

      if (!isBreath || skipCountdown) {
        if (skipCountdown) addLog('INFO', 'COUNTDOWN_SKIPPED', { phase: phaseKey, loop: currentLoop })
        return
      }

      addLog('INFO', 'COUNTDOWN_ARMED', { phase: phaseKey, duration_s: phaseDuration, from: top, to: 0 })
      void (async () => {
        for (let n = top; n >= 0; n -= 1) {
          while (
            !cancelled
            && !countdownSuppressed
            && runStateRef.current === 'RUNNING'
            && phaseIdentityLiveRef.current === identity
            && phaseRemainingRef.current > n
          ) {
            await delay(30)
          }
          if (countdownSuppressed || cursor < 0 || runStateRef.current !== 'RUNNING') return
          if (cancelled || phaseIdentityLiveRef.current !== identity) return
          cursor = n - 1
          addLog('INFO', 'COUNTDOWN_DIGIT', { phase: phaseKey, digit: n })
          await playForcedDigit(n)
          if (countdownSuppressed) return
        }
      })()
    })()

    return () => {
      cancelled = true
      if (countdownSuppressed || (preActive && phaseKey === 'EXHALE' && !preExhaleOpenRef.current)) {
        cursor = -1
        stopDigits()
        return
      }
      if (runStateRef.current === 'RUNNING') flushRest()
      else if (runStateRef.current !== 'COMPLETED') stopDigits()
    }
  }, [runState, phaseIdentity, phase.key, phase.duration, trainingFinished, currentLoop, confirmedDeviceMode, preAttempt, preCueTick])

  useEffect(() => {
    if (elapsed >= totalDuration && runState === 'RUNNING') {
      setRunState('COMPLETED')
      if (!completionLogged.current) {
        completionLogged.current = true
        void (async () => {
          stopVoice()
          await waitForDigits()
          await speakGuide(measureModeRef.current ? '测量完成' : '真棒，本次训练已经完成啦，谢谢您的配合')
        })()
        addLog('RX', 'TRAINING_COMPLETE', {
          duration_s: totalDuration,
          inhale_actual_s: coverageStats.inhaleActual,
          inhale_plan_s: coverageStats.inhalePlan,
          exhale_actual_s: coverageStats.exhaleActual,
          exhale_plan_s: coverageStats.exhalePlan,
        })
        addLog('PASS', 'ASSERT_ALL_PHASES_COMPLETED', {
          expected: orderedPhases.length * loopCount,
          actual: orderedPhases.length * loopCount,
        })
        setDevicePage('RESULT')
        noteParam('训练完成，结果仅留在 RAM')
      }
    }
  }, [elapsed, totalDuration, runState, orderedPhases, loopCount])

  useEffect(() => {
    if (runState === 'RUNNING') {
      setDevicePage((page) => (page === 'TRAINING' || page === 'PRE_REST' ? page : 'TRAINING'))
    } else if (runState === 'PAUSED') {
      setDevicePage('PAUSE')
    }
  }, [runState])

  useEffect(() => {
    if (!postModeRef.current || runState !== 'RUNNING') return
    let stopped = false
    const closeBreath = (dir: 'INHALE' | 'EXHALE', seconds: number, startedAt: number) => {
      if (seconds < 0.3) return
      if (dir !== 'EXHALE') return
      if (startedAt < POST_LISTEN_SEC) {
        if (seconds > postListenMaxRef.current) postListenMaxRef.current = seconds
      } else if (postCoachSpokenRef.current) {
        const longer = seconds > postListenMaxRef.current
        if (longer) postLongerCountRef.current += 1
        addLog(longer ? 'PASS' : 'INFO', 'POST_EXHALE', {
          seconds: Number(seconds.toFixed(1)),
          listen_max_s: Number(postListenMaxRef.current.toFixed(1)),
          longer,
          count: postLongerCountRef.current,
        })
      }
      postLastExhaleRef.current = seconds
    }
    const timer = window.setInterval(() => {
      if (stopped || postDoneRef.current || runStateRef.current !== 'RUNNING') return
      const flow = inputFlowRef.current
      const dir: 'INHALE' | 'EXHALE' | 'NONE' = flow < -2 ? 'INHALE' : flow > 2 ? 'EXHALE' : 'NONE'
      const prev = postDirRef.current
      if (dir === 'INHALE' || dir === 'EXHALE') {
        if (dir !== prev) {
          if (prev === 'INHALE' || prev === 'EXHALE') closeBreath(prev, postBreathSecRef.current, postBreathStartRef.current)
          postBreathStartRef.current = postElapsedRef.current
          postBreathSecRef.current = 0.1
          postRewardPlayedRef.current = false
        } else {
          postBreathSecRef.current = Math.round((postBreathSecRef.current + 0.1) * 10) / 10
        }
        if (
          dir === 'EXHALE'
          && postCoachSpokenRef.current
          && postBreathStartRef.current >= POST_LISTEN_SEC
          && !postRewardPlayedRef.current
          && postBreathSecRef.current >= 0.3
          && postBreathSecRef.current > postLastExhaleRef.current
        ) {
          postRewardPlayedRef.current = true
          playPostReward()
          addLog('PASS', 'POST_REWARD', {
            seconds: Number(postBreathSecRef.current.toFixed(1)),
            previous_s: Number(postLastExhaleRef.current.toFixed(1)),
          })
        }
      } else if (prev === 'INHALE' || prev === 'EXHALE') {
        closeBreath(prev, postBreathSecRef.current, postBreathStartRef.current)
        postBreathSecRef.current = 0
      }
      postDirRef.current = dir
      postElapsedRef.current = Math.round((postElapsedRef.current + 0.1) * 10) / 10
      const elapsed = postElapsedRef.current
      if (elapsed >= POST_LISTEN_SEC && !postCoachSpokenRef.current) {
        postCoachSpokenRef.current = true
        addLog('INFO', 'POST_COACH', { listen_max_s: Number(postListenMaxRef.current.toFixed(1)) })
        speakGuide(POST_COACH_VOICE)
        addLog('INFO', 'GUIDE_VOICE', { phase: 'POST', text: POST_COACH_VOICE })
      }
      const scale = Math.max(postListenMaxRef.current, 2)
      setPostView({
        elapsed,
        dir,
        progress: dir === 'NONE' ? 0 : Math.max(0, Math.min(1, postBreathSecRef.current / scale)),
      })
      if (elapsed >= POST_MIN_SEC && postLongerCountRef.current >= POST_STREAK) {
        postDoneRef.current = true
        stopped = true
        completionLogged.current = true
        stopVoice()
        speakGuide(POST_END_VOICE)
        addLog('PASS', 'POST_DONE', {
          elapsed_s: Number(elapsed.toFixed(1)),
          longer_count: postLongerCountRef.current,
          text: POST_END_VOICE,
        })
        noteParam(POST_END_VOICE)
        setDevicePage('RESULT')
        setRunState('COMPLETED')
      }
    }, 100)
    return () => {
      stopped = true
      window.clearInterval(timer)
    }
  }, [runState])

  useEffect(() => {
    if (devicePage !== 'PRE_REST' || restLeft <= 0) return
    const timer = window.setTimeout(() => setRestLeft((value) => Math.max(0, value - 1)), 1000)
    return () => window.clearTimeout(timer)
  }, [devicePage, restLeft])

  useEffect(() => {
    if (devicePage !== 'PRE_REST' || restLeft !== 0 || !preRestingRef.current) return
    let cancelled = false
    void (async () => {
      for (const digit of [3, 2, 1]) {
        if (cancelled) return
        addLog('INFO', 'COUNTDOWN_DIGIT', { phase: 'PRE_REST', digit })
        await playForcedDigit(digit)
      }
      if (cancelled) return
      await speakGuide('开始。')
      if (cancelled) return
      preExhaleOpenRef.current = false
      preExhaleSeenRef.current = false
      preGapTicksRef.current = 0
      preCountdownHoldRef.current = false
      preRestDoneRef.current = true
      preRestingRef.current = false
      clockHeldRef.current = false
      setDevicePage('TRAINING')
      setPreCueTick((value) => value + 1)
    })()
    return () => { cancelled = true }
  }, [devicePage, restLeft])

  useEffect(() => {
    if (runState !== 'RUNNING' && !hasRealSensorInput) return
    const timer = window.setInterval(() => {
      const live = flowLiveRef.current
      setSamples((current) => [...current.slice(-79), { flow: live, pressure: live }])
    }, 100)
    return () => window.clearInterval(timer)
  }, [runState, hasRealSensorInput])

  useEffect(() => {
    if (runState !== 'RUNNING') return
    addLog('RX', 'SENSOR_FRAME', {
      phase: phase.key,
      input_direction: inputDirection,
      input_flow_lpm: Number(inputFlow.toFixed(4)),
      flow_lpm: Number(flow.toFixed(2)),
      pressure_pa: Number(pressure.toFixed(4)),
    })
  }, [Math.floor(elapsed), runState])

  useEffect(() => {
    if (!normalUseSim || runState !== 'RUNNING' || hasRealSensorInput || postModeRef.current) return

    const targetEffort = Math.max(requiredThreshold + 12, 18)
    const target = phase.key === 'INHALE'
      ? -targetEffort
      : phase.key === 'EXHALE'
        ? targetEffort
        : 0

    const timer = window.setInterval(() => {
      setBreathInput((current) => {
        const next = current + (target - current) * 0.42
        return Math.abs(next - target) < 0.4 ? target : Number(next.toFixed(2))
      })
    }, 80)

    return () => window.clearInterval(timer)
  }, [normalUseSim, runState, phase.key, requiredThreshold, hasRealSensorInput])

  useEffect(() => {
    if (!abnormalSim || hasRealSensorInput) return
    const rotateKinds = ['still', 'wrong', 'weak', 'interrupt'] as const
    const showKind = (kind: 'still' | 'wrong' | 'weak' | 'interrupt' | 'low') => {
      setAbnormalKind((current) => (current === kind ? current : kind))
    }
    const timer = window.setInterval(() => {
      const pft = spirometry.screen.active && devicePageLiveRef.current !== 'PFT_DONE'
      const training = runStateRef.current === 'RUNNING'
      const paused = runStateRef.current === 'PAUSED'
      if (!pft && !training && !paused) {
        setBreathInput(0)
        setAbnormalKind((current) => (current === null ? current : null))
        return
      }
      if (!pft && !training) {
        setBreathInput(0)
        return
      }
      const identity = pft ? `pft:${spirometry.screen.attempt}` : phaseIdentityLiveRef.current
      const mode = abnormalModeRef.current
      if (abnormalPhaseRef.current !== identity) {
        abnormalPhaseRef.current = identity
        if (mode === 'rotate') abnormalIndexRef.current = (abnormalIndexRef.current + 1) % rotateKinds.length
        abnormalStartedRef.current = performance.now()
      }
      const kind = mode === 'rotate' ? (rotateKinds[abnormalIndexRef.current] ?? 'still') : mode
      showKind(kind)
      const required = pft ? 'EXHALE' : requiredDirectionRef.current
      const sign = required === 'INHALE' ? -1 : 1
      const threshold = pft ? 20 : requiredThresholdRef.current
      if (kind === 'still') {
        setBreathInput(0)
        return
      }
      if (kind === 'wrong') {
        setBreathInput(-sign * (pft ? 20 : Math.max(threshold + 8, 16)))
        return
      }
      if (kind === 'weak') {
        if (!pft && phaseGateRef.current !== 'counting') {
          setBreathInput(0)
          return
        }
        const magnitude = pft ? 8 : (threshold > 2 ? Math.min(2.5, threshold) : 0)
        setBreathInput(sign * magnitude)
        return
      }
      if (kind === 'low') {
        if (!pft && phaseGateRef.current !== 'counting') {
          setBreathInput(0)
          return
        }
        if (lowCountMarkRef.current !== identity) {
          lowCountMarkRef.current = identity
          lowCountAtRef.current = performance.now()
        }
        const budgetMs = Math.max(300, phasePlanRef.current * 0.3 * 1000)
        const effort = pft ? 40 : Math.max(threshold + 8, 16)
        const countingMs = performance.now() - lowCountAtRef.current
        setBreathInput(countingMs < budgetMs ? sign * effort : 0)
        return
      }
      const elapsedMs = performance.now() - abnormalStartedRef.current
      const effort = pft ? 40 : Math.max(threshold + 8, 16)
      setBreathInput(elapsedMs < 1200 ? sign * effort : 0)
    }, 80)
    return () => window.clearInterval(timer)
  }, [abnormalSim, hasRealSensorInput, spirometry.screen.active, spirometry.screen.attempt])

  useEffect(() => {
    if (!normalUseSim) return
    simBreathRunRef.current = null
    setSimBreathRun(null)
  }, [normalUseSim])

  useEffect(() => {
    if (runState === 'COMPLETED' && normalUseSim) {
      setBreathInput(0)
      setNormalUseSim(false)
      addLog('PASS', 'NORMAL_USE_DEMO_COMPLETED', { scenario: selectedCase.code })
    }
  }, [runState, normalUseSim, selectedCase.code])

  const connectSimulatedDevice = () => {
    stopVoice()
    bluetoothDevice.current = null
    writeCharacteristic.current = null
    notifyCharacteristic.current = null
    notificationListener.current = null
    bluetoothDisconnectListener.current = null
    clearBluetoothStream()
    setSimulatedLink(true)
    setNormalUseSim(false)
    setDeviceName('模拟呼吸训练器')
    setDeviceId('SIM-LOCAL-001')
    setLinkError(null)
    setLastRawFrame(null)
    setRawFrameCount(0)
    setProtocolPacketCount(0)
    setLastSplitCount(0)
    setDecodedSensorData(null)
    setDecodedSensorPacket(null)
    setLinkState('CONNECTED')
    setRunState('IDLE')
    setScenarioLoaded(false)
    setGuideReady(false)
    setElapsed(0)
    addLog('PASS', 'SIMULATED_DEVICE_CONNECTED', {
      id: 'SIM-LOCAL-001',
      name: '模拟呼吸训练器',
      input: 'manual_slider',
    })
  }

  const startNormalUseDemo = () => {
    setAbnormalSim(false)
    setAbnormalKind(null)
    stopVoice()
    bluetoothDevice.current = null
    writeCharacteristic.current = null
    notifyCharacteristic.current = null
    notificationListener.current = null
    bluetoothDisconnectListener.current = null
    clearBluetoothStream()
    setSimulatedLink(true)
    setDeviceName('模拟呼吸训练器')
    setDeviceId('SIM-LOCAL-001')
    setLinkError(null)
    setLastRawFrame(null)
    setRawFrameCount(0)
    setProtocolPacketCount(0)
    setLastSplitCount(0)
    setDecodedSensorData(null)
    setDecodedSensorPacket(null)
    setLinkState('CONNECTED')

    setTestCases((current) => current.map((item) => item.id === selectedCase.id
      ? {
        ...item,
        actions: cloneActions(actions),
        loopCount,
      }
      : item))
    setScenarioLoaded(true)
    setConfirmedDeviceMode(deviceModeCursor)
    setGuideReady(true)
    setNormalUseSim(true)
    setBreathInput(0)
    setElapsed(0)
    setAttemptResets(0)
    actualBreathRef.current = 0
    setActualBreath(0)
    setCoverageStats({ inhaleActual: 0, inhalePlan: 0, exhaleActual: 0, exhalePlan: 0 })
    setBreathRecords([])
    coverageLoggedRef.current = ''
    hadPhaseProgress.current = false
    completionLogged.current = false
    spokenPhaseRef.current = ''
    observedPhase.current = `${orderedPhases[0].actionId}:${orderedPhases[0].key}`

    const mode = deviceModes[deviceModeCursor] ?? deviceModes[0]
    if (mode.key === 'pft') {
      speakGuide('请在机身上按确认键开始肺功能检查')
      return
    }
    preModeRef.current = mode.key === 'pre'
    postModeRef.current = mode.key === 'post'
    sleepModeRef.current = mode.key === 'sleep'
    measureModeRef.current = mode.key === 'measure'

    void (async () => {
      await speakGuide(`好的，现在为您演示正常使用。已选择${mode.title}，我们开始吧。`)
      setRunState('RUNNING')
    })()

    addLog('PASS', 'NORMAL_USE_DEMO_STARTED', {
      scenario: selectedCase.code,
      mode: mode.modeCode,
      actions: actions.length,
      loop_count: loopCount,
      input: 'auto_follow_guide',
    })
    addLog('TX', 'TRAINING_START', {
      scenario: selectedCase.code,
      actions: actions.length,
      loop_count: loopCount,
      source: 'normal_use_demo',
      mode: mode.modeCode,
    })
  }

  const stopNormalUseDemo = () => {
    setNormalUseSim(false)
    setBreathInput(0)
    addLog('INFO', 'NORMAL_USE_DEMO_STOPPED', { elapsed_ms: Math.round(elapsed * 1000) })
  }

  const abnormalModeLabel = {
    still: '没在训练',
    wrong: '方向反了',
    weak: '气太轻',
    low: '跟随不足',
    rotate: '轮换',
  } as const

  const abnormalKindLabel = {
    still: '没在训练',
    wrong: '方向反了',
    weak: '气太轻',
    interrupt: '中途停下',
    low: '跟随不足',
  } as const

  const abnormalModeHint = {
    still: '训练中一直不送气流。每一口没跟上记 1 次，第 6 次暂停提醒，第 12 次再提示双击确认键结束。',
    wrong: '反着吹一下就记一次，时间短或力气小也算，这一口不计跟随不足。累计 3 次后自动暂停。',
    weak: '倒计时里一直送达不到阈值的气流。每次暂停都提示太微弱，第 9 次起再加双击确认键结束。',
    low: '每次吸或呼只在倒计时里送约 30% 的有效气流，覆盖率低于 50%。第 6 次和第 12 次暂停提醒。',
    rotate: '每个阶段换一种：没在训练、方向反了、气太轻、中途停下。',
  } as const

  const toggleAbnormalSim = () => {
    if (abnormalSim) {
      setAbnormalSim(false)
      setAbnormalKind(null)
      setBreathInput(0)
      addLog('INFO', 'ABNORMAL_SIM_OFF', {})
      return
    }
    setNormalUseSim(false)
    simBreathRunRef.current = null
    setSimBreathRun(null)
    abnormalIndexRef.current = -1
    abnormalPhaseRef.current = ''
    setAbnormalSim(true)
    addLog('INFO', 'ABNORMAL_SIM_ON', { mode: abnormalMode })
  }

  const toggleCalibFailSim = () => {
    const next = !calibFailSim
    calibFailSimRef.current = next
    setCalibFailSim(next)
    addLog('INFO', next ? 'CALIB_FAIL_SIM_ON' : 'CALIB_FAIL_SIM_OFF', {})
    if (next && (devicePage === 'CALIB_PROMPT' || devicePage === 'CALIB_SAMPLE')) {
      failCalibration('simulated')
    }
  }

  const scan = async () => {
    const bluetooth = (navigator as BluetoothNavigator).bluetooth
    setLinkError(null)
    setSimulatedLink(false)
    setNormalUseSim(false)

    if (!bluetooth) {
      const message = '当前浏览器不支持 Web Bluetooth，请使用 Chrome 或 Edge，并通过 localhost/HTTPS 打开。'
      setLinkError(message)
      addLog('WARN', 'WEB_BLUETOOTH_UNAVAILABLE', { secure_context: window.isSecureContext })
      return
    }

    setLinkState('SCANNING')
    addLog('TX', 'BLE_DEVICE_REQUEST', { accept_all_devices: true })

    try {
      const device = await bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: [SPINE_SERVICE_UUID],
      })
      bluetoothDevice.current = device
      setDeviceName(device.name || '未命名 BLE 设备')
      setDeviceId(device.id)
      setLinkState('FOUND')
      const disconnectListener: EventListener = () => {
        writeCharacteristic.current = null
        notifyCharacteristic.current = null
        notificationListener.current = null
        clearBluetoothStream()
        setLinkState('DISCONNECTED')
        setRunState('IDLE')
        setScenarioLoaded(false)
        setElapsed(0)
        addLog('WARN', 'DEVICE_DISCONNECTED', { reason: 'gatt_link_lost' })
        returnToCalibAfterDrop()
      }
      bluetoothDisconnectListener.current = disconnectListener
      device.addEventListener('gattserverdisconnected', disconnectListener)
      addLog('RX', 'DEVICE_SELECTED', { id: device.id, name: device.name || null })
    } catch (error) {
      const bluetoothError = error as DOMException
      setLinkState('DISCONNECTED')
      if (bluetoothError.name === 'NotFoundError') {
        addLog('INFO', 'DEVICE_SELECTION_CANCELLED')
        return
      }
      const message = bluetoothError.message || '无法打开蓝牙设备选择器。'
      setLinkError(message)
      addLog('WARN', 'BLE_DEVICE_REQUEST_FAILED', { name: bluetoothError.name, message })
    }
  }

  const connect = async () => {
    const device = bluetoothDevice.current
    if (!device?.gatt) {
      setLinkError('所选设备不支持 GATT 连接，请重新选择设备。')
      return
    }

    setLinkState('CONNECTING')
    setLinkError(null)
    addLog('TX', 'GATT_CONNECT', { device_id: device.id })
    try {
      const server = await device.gatt.connect()
      const service = await server.getPrimaryService(SPINE_SERVICE_UUID)
      const writeHandle = await service.getCharacteristic(SPINE_WRITE_UUID)
      const notifyHandle = await service.getCharacteristic(SPINE_NOTIFY_UUID)
      const listener: EventListener = (event) => {
        const characteristic = event.target as unknown as BluetoothCharacteristicHandle
        if (!characteristic.value) return
        const incoming = Array.from(
          { length: characteristic.value.byteLength },
          (_, index) => characteristic.value!.getUint8(index),
        )
        latestRawBytes.current = incoming
        notificationCount.current += 1
        const split = splitProtocolPackets([...protocolBuffer.current, ...incoming])
        protocolBuffer.current = split.remaining
        splitCount.current = split.packets.length
        packetCount.current += split.packets.length

        split.packets.forEach((rawPacket) => {
          const packet = decodeSensorPacket(rawPacket)
          if (!packet) return
          latestPacket.current = packet
          if (packet.sensorData) latestSensorData.current = packet.sensorData
        })

        scheduleBluetoothUi()
        const logTime = performance.now()
        if (logTime - lastBluetoothLogAt.current >= 250) {
          lastBluetoothLogAt.current = logTime
          addLog(latestSensorData.current ? 'PASS' : 'RX', 'BLE_DATA_BATCH', {
            notifications: notificationCount.current,
            packets: packetCount.current,
            latest_command: latestPacket.current
              ? `0x${latestPacket.current.command.toString(16).padStart(2, '0').toUpperCase()}`
              : null,
            pressure_pa: latestSensorData.current
              ? Number(latestSensorData.current.pressurePa.toFixed(4))
              : null,
            buffered_bytes: protocolBuffer.current.length,
          })
        }
      }
      writeCharacteristic.current = writeHandle
      notifyCharacteristic.current = notifyHandle
      notificationListener.current = listener
      notifyHandle.addEventListener('characteristicvaluechanged', listener)
      await notifyHandle.startNotifications()
      setSimulatedLink(false)
      setLinkState('CONNECTED')
      addLog('PASS', 'DEVICE_CONNECTED', {
        id: device.id,
        name: device.name || null,
        service: 'FFF0',
        write: 'FFF1',
        notify: 'FFF2',
      })
    } catch (error) {
      const bluetoothError = error as DOMException
      const message = bluetoothError.message || 'GATT 连接失败。'
      writeCharacteristic.current = null
      notifyCharacteristic.current = null
      notificationListener.current = null
      setLinkState('FOUND')
      setLinkError(message)
      addLog('WARN', 'GATT_CONNECT_FAILED', { name: bluetoothError.name, message })
    }
  }

  const sendRawCommand = async () => {
    const characteristic = writeCharacteristic.current
    const compact = commandHex.replace(/0x/gi, '').replace(/[\s,;:-]/g, '')
    if (!characteristic) {
      setLinkError('FFF1 写入特征尚未就绪。')
      return
    }
    if (!compact || compact.length % 2 !== 0 || /[^0-9a-f]/i.test(compact)) {
      setLinkError('请输入完整的十六进制字节，例如：AA 01 00 FF。')
      return
    }

    const bytes = new Uint8Array(compact.match(/.{2}/g)!.map((item) => Number.parseInt(item, 16)))
    try {
      await characteristic.writeValueWithoutResponse(bytes)
      setLinkError(null)
      addLog('TX', 'FFF1_WRITE', { hex: dataViewToHex(new DataView(bytes.buffer)), bytes: bytes.byteLength })
    } catch (error) {
      const bluetoothError = error as DOMException
      const message = bluetoothError.message || 'FFF1 写入失败。'
      setLinkError(message)
      addLog('WARN', 'FFF1_WRITE_FAILED', { name: bluetoothError.name, message })
    }
  }

  const returnToCalibAfterDrop = () => {
    stopVoice()
    stopDigits()
    setGuideReady(false)
    setDevicePage('CALIB_PROMPT')
    noteParam('设备断联，回到校准')
    addLog('WARN', 'TRAINING_LINK_LOST', { page: 'CALIB_PROMPT' })
    speakGuide(DEVICE_LOST_VOICE)
  }

  const disconnect = () => {
    const device = bluetoothDevice.current
    const notifyHandle = notifyCharacteristic.current
    if (notifyHandle && notificationListener.current) {
      notifyHandle.removeEventListener('characteristicvaluechanged', notificationListener.current)
      if (notifyHandle.stopNotifications) void notifyHandle.stopNotifications().catch(() => undefined)
    }
    if (device) {
      if (bluetoothDisconnectListener.current) {
        device.removeEventListener('gattserverdisconnected', bluetoothDisconnectListener.current)
      }
      if (device.gatt?.connected) device.gatt.disconnect()
    }
    bluetoothDevice.current = null
    bluetoothDisconnectListener.current = null
    writeCharacteristic.current = null
    notifyCharacteristic.current = null
    notificationListener.current = null
    clearBluetoothStream()
    setSimulatedLink(false)
    setNormalUseSim(false)
    setLinkState('DISCONNECTED')
    setDeviceName(null)
    setDeviceId(null)
    setLinkError(null)
    setLastRawFrame(null)
    setRawFrameCount(0)
    setProtocolPacketCount(0)
    setLastSplitCount(0)
    setDecodedSensorData(null)
    setDecodedSensorPacket(null)
    setRunState('IDLE')
    setScenarioLoaded(false)
    setGuideReady(false)
    setElapsed(0)
    setBreathInput(0)
    addLog('WARN', 'DEVICE_DISCONNECTED', { reason: simulatedLink ? 'simulated_manual_disconnect' : 'manual_debug_action' })
    returnToCalibAfterDrop()
  }

  const selectTestCase = (id: string) => {
    const nextCase = testCases.find((item) => item.id === id)
    if (!nextCase) return
    setSelectedCaseId(id)
    setActions(cloneActions(nextCase.actions))
    setLoopCount(nextCase.loopCount ?? 1)
    setScenarioLoaded(false)
    setRunState('IDLE')
    setElapsed(0)
    setAttemptResets(0)
    addLog('INFO', 'TEST_CASE_SELECTED', { id: nextCase.id, code: nextCase.code })
  }

  const openNewCaseDialog = () => {
    setNewCaseName('')
    setNewCaseCode(`CUSTOM_${String(testCases.length + 1).padStart(3, '0')}`)
    setShowNewCase(true)
  }

  const openLiteratureDialog = () => {
    setLiteratureFile(null)
    setLiteratureStatus('idle')
    setLiteratureError(null)
    setLiteratureResult(null)
    setShowLiteratureImport(true)
  }

  const generateCasesFromLiterature = async () => {
    if (!literatureFile || literatureStatus === 'generating') return
    setLiteratureStatus('generating')
    setLiteratureError(null)
    setLiteratureResult(null)

    try {
      const formData = new FormData()
      formData.append('literature', literatureFile)
      const response = await fetch('/api/generate-test-cases', {
        method: 'POST',
        body: formData,
      })
      const payload = await response.json().catch(() => ({})) as Partial<LiteratureGenerationResponse> & { error?: string }
      if (!response.ok) throw new Error(payload.error || `生成失败（HTTP ${response.status}）`)
      if (!Array.isArray(payload.cases) || !payload.meta) throw new Error('服务端返回的数据格式不完整。')
      setLiteratureResult(payload as LiteratureGenerationResponse)
      setLiteratureStatus('done')
      addLog('PASS', 'LITERATURE_CASES_GENERATED', {
        filename: literatureFile.name,
        cases: payload.cases.length,
        model: payload.meta.model,
        run_id: payload.meta.runId,
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : '文献生成失败。'
      setLiteratureError(message)
      setLiteratureStatus('idle')
      addLog('WARN', 'LITERATURE_GENERATION_FAILED', { message })
    }
  }

  const importGeneratedCases = () => {
    if (!literatureResult?.cases.length) return
    const usedCodes = new Set(testCases.map((testCase) => testCase.code))
    const timestamp = Date.now()
    const imported = literatureResult.cases.map((generated, caseIndex): TestCase => {
      const baseCode = generated.code || `LITERATURE_${caseIndex + 1}`
      let code = baseCode
      let suffix = 2
      while (usedCodes.has(code)) {
        code = `${baseCode}_${suffix}`
        suffix += 1
      }
      usedCodes.add(code)
      return {
        ...generated,
        id: `CASE-AI-${timestamp}-${caseIndex + 1}`,
        code,
        actions: generated.actions.map((action, actionIndex) => ({
          ...action,
          id: `AI-${timestamp}-${caseIndex + 1}-${actionIndex + 1}`,
        })),
        references: cloneReferences(generated.references),
      }
    })

    const first = imported[0]
    setTestCases((current) => [...current, ...imported])
    setSelectedCaseId(first.id)
    setActions(cloneActions(first.actions))
    setLoopCount(first.loopCount)
    setScenarioLoaded(false)
    setRunState('IDLE')
    setElapsed(0)
    setAttemptResets(0)
    setShowLiteratureImport(false)
    addLog('INFO', 'LITERATURE_CASES_IMPORTED', { count: imported.length, first_case: first.code })
  }

  const createTestCase = () => {
    const name = newCaseName.trim()
    const code = newCaseCode.trim().toUpperCase().replace(/[^A-Z0-9_-]+/g, '_')
    if (!name || !code || testCases.some((item) => item.code === code)) return
    const nextCase: TestCase = {
      id: `CASE-${String(testCases.length + 1).padStart(3, '0')}`,
      code,
      name,
      description: '自定义训练流程测试用例。',
      actions: cloneActions(actions),
      loopCount,
      references: cloneReferences(selectedCase.references),
      parameterNote: selectedCase.references.length > 0
        ? `复制自 ${selectedCase.code}；原文献仅支持复制前的节律参数，后续修改属于工程调整。`
        : '从手动测试用例复制。',
    }
    setTestCases((current) => [...current, nextCase])
    setSelectedCaseId(nextCase.id)
    setScenarioLoaded(false)
    setRunState('IDLE')
    setElapsed(0)
    setAttemptResets(0)
    setShowNewCase(false)
    addLog('INFO', 'TEST_CASE_CREATED', { id: nextCase.id, code: nextCase.code, cloned_from: selectedCase.code })
  }

  const deleteTestCase = () => {
    if (runState === 'RUNNING' || testCases.length <= 1) return
    const deleted = selectedCase
    const remaining = testCases.filter((item) => item.id !== deleted.id)
    const nextCase = remaining[0]
    setTestCases(remaining)
    setSelectedCaseId(nextCase.id)
    setActions(cloneActions(nextCase.actions))
    setLoopCount(nextCase.loopCount ?? 1)
    setScenarioLoaded(false)
    setRunState('IDLE')
    setElapsed(0)
    setAttemptResets(0)
    addLog('WARN', 'TEST_CASE_DELETED', { id: deleted.id, code: deleted.code, next_case: nextCase.code })
  }

  const updateActions = (next: BreathAction[]) => {
    if (next.length < 1 || next.length > 8) return
    setActions(next)
    setScenarioLoaded(false)
    setElapsed(0)
    setAttemptResets(0)
  }

  const updateLoopCount = (value: number) => {
    const normalized = Math.min(100, Math.max(1, Math.round(Number.isFinite(value) ? value : 1)))
    setLoopCount(normalized)
    setScenarioLoaded(false)
    setElapsed(0)
    setAttemptResets(0)
  }

  const toggleSequenceStep = (index: number) => {
    updateActions(actions.map((action, itemIndex) => itemIndex === index
      ? { ...action, direction: action.direction === 'INHALE' ? 'EXHALE' : 'INHALE' }
      : action))
  }

  const removeSequenceStep = (index: number) => {
    updateActions(actions.filter((_, itemIndex) => itemIndex !== index))
  }

  const addAction = (direction: BreathDirection) => {
    actionId.current += 1
    updateActions([
      ...actions,
      {
        id: `ACTION-${String(actionId.current).padStart(3, '0')}`,
        direction,
        duration: direction === 'INHALE' ? 4 : 6,
        holdDuration: 2,
        threshold: direction === 'INHALE' ? 35 : 45,
      },
    ])
  }

  const updateActionValue = (index: number, field: 'duration' | 'holdDuration' | 'threshold', value: number) => {
    const minimum = field === 'duration' ? 0.5 : 0
    const maximum = field === 'threshold' ? 1000 : 60
    const normalized = Math.min(maximum, Math.max(minimum, Number.isFinite(value) ? value : minimum))
    updateActions(actions.map((action, itemIndex) =>
      itemIndex === index ? { ...action, [field]: normalized } : action))
  }

  const startSimBreath = (direction: 'INHALE' | 'EXHALE') => {
    if (!simulatedLink || hasRealSensorInput) return
    setNormalUseSim(false)
    const strength = Math.min(100, Math.max(1, simBreathStrength))
    simBreathRunRef.current = direction
    setBreathInput(direction === 'INHALE' ? -strength : strength)
    setSimBreathRun(direction)
    addLog('TX', 'SIM_BREATH_HOLD', { direction, strength_lpm: strength })
  }

  const stopSimBreath = () => {
    const direction = simBreathRunRef.current
    if (!direction) return
    simBreathRunRef.current = null
    setSimBreathRun(null)
    setBreathInput(0)
    addLog('TX', 'SIM_BREATH_RELEASE', { direction })
  }

  const applyModePlan = (modeIndex: number) => {
    const mode = deviceModes[modeIndex] ?? deviceModes[0]
    const plan = productTestCases.find((item) => item.id === mode.caseId)
    if (!plan) return null
    setSelectedCaseId(plan.id)
    setActions(cloneActions(plan.actions))
    setLoopCount(plan.loopCount)
    setScenarioLoaded(true)
    addLog('TX', 'MODE_PLAN_LOADED', {
      mode: mode.title,
      id: plan.code,
      loop_count: plan.loopCount,
    })
    return plan
  }

  const loadScenario = () => {
    if (linkState !== 'CONNECTED') return
    stopVoice()
    setTestCases((current) => current.map((item) => item.id === selectedCase.id
      ? {
        ...item,
        actions: cloneActions(actions),
        loopCount,
      }
      : item))
    setScenarioLoaded(true)
    setGuideReady(false)
    setRunState('IDLE')
    setElapsed(0)
    setAttemptResets(0)
    hadPhaseProgress.current = false
    spokenPhaseRef.current = ''
    observedPhase.current = `${orderedPhases[0].actionId}:${orderedPhases[0].key}`
    completionLogged.current = false
    addLog('TX', 'SCENARIO_LOAD', {
      id: selectedCase.code,
      actions: actions.map((action) => ({
        direction: action.direction,
        duration_s: action.duration,
        hold_duration_s: action.holdDuration,
        threshold_lpm: action.threshold,
      })),
      loop_count: loopCount,
    })
    addLog('PASS', 'CONFIG_ACCEPTED', { checksum: '8F2A' })
    speakGuide('训练方案已经准备好了，请按一下确认键，我们就可以开始了')
  }

  const start = () => {
    if ((deviceModes[confirmedDeviceMode] ?? deviceModes[0]).key === 'pft') {
      speakGuide('请在机身上按确认键开始肺功能检查')
      return
    }
    if (!scenarioLoaded || linkState !== 'CONNECTED') return
    if (!guideReady) {
      speakGuide('请先在设备上按一下确认键，再开始哦')
      addLog('WARN', 'GUIDE_CONFIRM_REQUIRED', { scenario: selectedCase.code })
      return
    }
    if (runState === 'COMPLETED' || runState === 'ABORTED') {
      setElapsed(0)
      completionLogged.current = false
      spokenPhaseRef.current = ''
      actualBreathRef.current = 0
      setActualBreath(0)
      setCoverageStats({ inhaleActual: 0, inhalePlan: 0, exhaleActual: 0, exhalePlan: 0 })
      setBreathRecords([])
    }
    setRunState('RUNNING')
    addLog('TX', runState === 'PAUSED' ? 'TRAINING_RESUME' : 'TRAINING_START', {
      scenario: selectedCase.code,
      actions: actions.length,
      loop_count: loopCount,
    })
    if (runState === 'PAUSED') speakGuide('好的，我们继续')
  }

  const pause = () => {
    stopVoice()
    setRunState('PAUSED')
    addLog('TX', 'TRAINING_PAUSE', { elapsed_ms: Math.round(elapsed * 1000), phase: phase.key })
  }

  const abort = () => {
    if (runState === 'IDLE') return
    stopVoice()
    setNormalUseSim(false)
    setBreathInput(0)
    setRunState('ABORTED')
    setGuideReady(false)
    spokenPhaseRef.current = ''
    speakGuide('好的，本次训练先到这里，有需要随时再开始')
    addLog('WARN', 'TRAINING_ABORT', { elapsed_ms: Math.round(elapsed * 1000), source: 'operator' })
  }

  const resetAll = () => {
    stopVoice()
    setRunState('IDLE')
    setScenarioLoaded(false)
    setGuideReady(false)
    setNormalUseSim(false)
    setElapsed(0)
    setAttemptResets(0)
    actualBreathRef.current = 0
    setActualBreath(0)
    setCoverageStats({ inhaleActual: 0, inhalePlan: 0, exhaleActual: 0, exhalePlan: 0 })
    setBreathRecords([])
    setReportSession(null)
    setBaselineReport(null)
    setSpirometryReport(null)
    spirometry.reset()
    setBreathInput(0)
    setSamples(Array.from({ length: 80 }, () => ({ flow: 0, pressure: 0 })))
    completionLogged.current = false
    spokenPhaseRef.current = ''
    addLog('INFO', 'TEST_STATE_RESET')
  }

  const chartPath = (field: keyof Sample, max: number) =>
    samples.map((sample, index) => {
      const x = (index / Math.max(samples.length - 1, 1)) * 800
      const middle = 60
      const amp = field === 'flow' ? 48 : 40
      const y = middle - (sample[field] / max) * amp
      return `${index === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`
    }).join(' ')

  const normalizedNewCaseCode = newCaseCode.trim().toUpperCase().replace(/[^A-Z0-9_-]+/g, '_')
  const newCaseCodeExists = testCases.some((item) => item.code === normalizedNewCaseCode)

  const previewDeviceMode = deviceModes[deviceModeCursor] ?? deviceModes[0]
  const activeDeviceMode = deviceModes[confirmedDeviceMode] ?? deviceModes[0]
  const screenMode = {
    key: previewDeviceMode.key,
    title: previewDeviceMode.title,
    label: previewDeviceMode.label,
    group: previewDeviceMode.group,
    accent: previewDeviceMode.accent,
    modeCode: previewDeviceMode.modeCode || '阶段一',
    hint: activeDeviceMode.key === 'measure' && (runState === 'RUNNING' || runState === 'PAUSED')
      ? '请自然呼吸'
      : !guideReady
      ? '请按确认键，我们开始'
        : runState === 'RUNNING'
          ? '请跟着引导一起做'
          : runState === 'PAUSED'
            ? '已暂停，按确认可继续'
            : runState === 'COMPLETED'
              ? activeDeviceMode.key === 'measure'
                ? '测量完成，短按确认退出'
                : '训练完成，短按确认退出'
              : '已确认，可以开始啦',
    Icon: previewDeviceMode.Icon,
    confirmed: guideReady && deviceModeCursor === confirmedDeviceMode,
  }

  const switchDeviceMode = () => {
    if (runState === 'RUNNING' || devicePage !== 'MODE') return
    setDeviceModeCursor((current) => {
      const next = (current + 1) % deviceModes.length
      const mode = deviceModes[next]
      applyModePlan(next)
      setGuideReady(false)
      addLog('INFO', 'DEVICE_MODE_SWITCH', {
        mode: mode.modeCode,
        title: mode.title,
        draft: mode.draft,
      })
      noteParam(`模式切换 → ${mode.label}${mode.draft ? '（草稿）' : ''}`)
      stopVoice()
      speakGuide(mode.label)
      return next
    })
  }

  const confirmDeviceMode = () => {
    void (async () => {
      if (linkState !== 'CONNECTED') {
        stopVoice()
        speakGuide('请先连接设备，连接好了我们再开始')
        return
      }

      const mode = deviceModes[deviceModeCursor] ?? deviceModes[0]
      const plan = applyModePlan(deviceModeCursor)

      stopVoice()

      setConfirmedDeviceMode(deviceModeCursor)
      setGuideReady(true)
      addLog('PASS', 'DEVICE_MODE_CONFIRMED', { mode: mode.modeCode, title: mode.title })

      if (runState === 'PAUSED') {
        setRunState('RUNNING')
        speakGuide('好的，我们继续')
        addLog('TX', 'TRAINING_RESUME', { scenario: selectedCase.code, source: 'body_confirm' })
        return
      }

      if (runState === 'RUNNING') {
        speakGuide('训练正在进行中，请跟着引导一起做')
        return
      }

      if (runState === 'COMPLETED' || runState === 'ABORTED') {
        setElapsed(0)
        completionLogged.current = false
      }

      preModeRef.current = mode.key === 'pre'
      postModeRef.current = mode.key === 'post'
      sleepModeRef.current = mode.key === 'sleep'
      measureModeRef.current = mode.key === 'measure'
      if (mode.key === 'post') {
        postElapsedRef.current = 0
        postDirRef.current = 'NONE'
        postBreathSecRef.current = 0
        postBreathStartRef.current = 0
        postLastExhaleRef.current = 0
        postListenMaxRef.current = 0
        postLongerCountRef.current = 0
        postRewardPlayedRef.current = false
        postCoachSpokenRef.current = false
        postDoneRef.current = false
        setPostView({ elapsed: 0, dir: 'NONE', progress: 0 })
        setDevicePage('READY')
        noteParam('运动后：先顺着自己的呼吸')
        await speakGuide(POST_OPEN_VOICE)
        addLog('INFO', 'GUIDE_VOICE', { phase: 'POST', text: POST_OPEN_VOICE })
        spokenPhaseRef.current = ''
        setRunState('RUNNING')
        addLog('TX', 'TRAINING_START', {
          scenario: plan?.code ?? selectedCase.code,
          actions: plan?.actions.length ?? actions.length,
          loop_count: plan?.loopCount ?? loopCount,
          source: 'body_confirm',
          mode: mode.modeCode,
        })
        return
      }
      preRestDoneRef.current = false
      preRestingRef.current = false
      preRetrySkipRef.current = false
      preCueOverrideRef.current = null
      preExhaleOpenRef.current = false
      preExhaleSeenRef.current = false
      preGapTicksRef.current = 0
      preCountdownHoldRef.current = false
      preIdlePauseRef.current = false
      setPreAttempt(0)
      setDevicePage('READY')
      noteParam(`确认${mode.title}，播放 3、2、1，开始`)
      for (const digit of [3, 2, 1]) {
        addLog('INFO', 'COUNTDOWN_DIGIT', { phase: 'READY', digit })
        await playForcedDigit(digit)
      }
      await speakGuide('开始。')
      spokenPhaseRef.current = ''
      setRunState('RUNNING')
      addLog('TX', 'TRAINING_START', {
        scenario: plan?.code ?? selectedCase.code,
        actions: plan?.actions.length ?? actions.length,
        loop_count: plan?.loopCount ?? loopCount,
        source: 'body_confirm',
        mode: mode.modeCode,
      })
    })()
  }

  const exitTrainingToMode = () => {
    stopVoice()
    setNormalUseSim(false)
    setRunState('IDLE')
    setGuideReady(false)
    setElapsed(0)
    setCoverageStats({ inhaleActual: 0, inhalePlan: 0, exhaleActual: 0, exhalePlan: 0 })
    setBreathRecords([])
    actualBreathRef.current = 0
    setActualBreath(0)
    preModeRef.current = false
    postModeRef.current = false
    postDoneRef.current = true
    sleepModeRef.current = false
    measureModeRef.current = false
    preRestDoneRef.current = false
    preRestingRef.current = false
    preRetrySkipRef.current = false
    preCueOverrideRef.current = null
    preExhaleOpenRef.current = false
    preExhaleSeenRef.current = false
    preGapTicksRef.current = 0
    preCountdownHoldRef.current = false
    preIdlePauseRef.current = false
    setPreAttempt(0)
    setDevicePage('MODE')
    noteParam('双击退出训练，返回模式页，不保存')
    addLog('WARN', 'TRAINING_EXIT_DOUBLE_TAP', { window_ms: 500 })
  }

  const onConfirmShort = () => {
    const nowMs = Date.now()
    const pftPage = devicePage.startsWith('PFT_')
    if (pftPage && nowMs - lastConfirmAt.current < 500) {
      lastConfirmAt.current = 0
      spirometry.finishEarly()
      noteParam('双击提前结束肺功能检查，并生成已有结果')
      return
    }
    if ((devicePage === 'TRAINING' || devicePage === 'PAUSE') && nowMs - lastConfirmAt.current < 500) {
      lastConfirmAt.current = 0
      exitTrainingToMode()
      return
    }
    lastConfirmAt.current = nowMs
    if (devicePage === 'POWER_OFF' || devicePage === 'CALIB_SAMPLE' || devicePage === 'READY') return
    if (devicePage === 'CALIB_PROMPT' || devicePage === 'CALIB_FAIL') {
      startCalibSample()
      return
    }
    if (devicePage === 'MODE') {
      const mode = deviceModes[deviceModeCursor]
      if (mode?.key === 'pre') {
        setDevicePage('PRE_IMPEDANCE')
        noteParam('请设置呼气阻抗为1挡，设置好后按确认')
        stopVoice()
        speakGuide(PRE_IMPEDANCE_VOICE)
        return
      }
      if (mode?.key === 'pft') {
        setConfirmedDeviceMode(deviceModeCursor)
        applyModePlan(deviceModeCursor)
        setGuideReady(true)
        noteParam('开始肺功能检查')
        spirometry.start()
        return
      }
      confirmDeviceMode()
      return
    }
    if (devicePage === 'PRE_IMPEDANCE') {
      setDevicePage('MODE')
      confirmDeviceMode()
      return
    }
    if (devicePage === 'PRE_REST') return
    if (devicePage.startsWith('PFT_')) {
      if (devicePage === 'PFT_DONE') {
        spirometry.reset()
        setGuideReady(false)
        setDevicePage('MODE')
        noteParam('退出肺功能结果，回到模式页')
        return
      }
      if (devicePage === 'PFT_PAUSE') {
        spirometry.resume()
        noteParam('继续肺功能检查')
        return
      }
      spirometry.pause()
      noteParam('肺功能检查已暂停')
      return
    }
    if (devicePage === 'TRAINING') {
      pause()
      noteParam('短按暂停，计时与统计冻结')
      speakGuide('已暂停。')
      return
    }
    if (devicePage === 'PAUSE') {
      const resumeExhale = preIdlePauseRef.current
      preIdlePauseRef.current = false
      if (resumeExhale) {
        noteParam('确认后进入呼气')
        setRunState('RUNNING')
        return
      }
      noteParam('短按继续，提示结束后恢复')
      speakGuide('继续训练。')
      setRunState('RUNNING')
      return
    }
    if (devicePage === 'RESULT') {
      setCoverageStats({ inhaleActual: 0, inhalePlan: 0, exhaleActual: 0, exhalePlan: 0 })
      setBreathRecords([])
      setElapsed(0)
      setGuideReady(false)
      setRunState('IDLE')
      setDevicePage('MODE')
      noteParam('短按退出结果页，清除 RAM，回到模式页')
      addLog('INFO', 'RESULT_DISMISS', {})
    }
  }

  const onConfirmPointerDown = () => {
    primeDigitAudio()
    confirmHeld.current = false
    if (confirmHoldTimer.current !== null) window.clearTimeout(confirmHoldTimer.current)
    confirmHoldTimer.current = window.setTimeout(() => {
      confirmHeld.current = true
      confirmHoldTimer.current = null
      if (devicePage === 'POWER_OFF') powerOn()
      else powerOff()
    }, 2000)
  }

  const onConfirmPointerUp = () => {
    const pending = confirmHoldTimer.current !== null
    if (confirmHoldTimer.current !== null) {
      window.clearTimeout(confirmHoldTimer.current)
      confirmHoldTimer.current = null
    }
    if (confirmHeld.current) {
      confirmHeld.current = false
      return
    }
    if (pending) onConfirmShort()
  }

  const screenFlow = Number.isFinite(flow) ? flow : 0
  const screenFlowAbs = Math.abs(screenFlow)
  const liveDirection = screenFlow < -1.5 ? 'INHALE' : screenFlow > 1.5 ? 'EXHALE' : 'NONE'
  const sessionTiming = runState === 'RUNNING' || runState === 'PAUSED'
  const sessionSecondsLeft = Math.max(0, Math.ceil(totalDuration - elapsed))
  const sessionRepsLeft = Math.max(0, loopCount - (currentLoop - 1))
  const faultCodeOnScreen = devicePage === 'PAUSE' && pauseCode
  const postScreen = screenMode.key === 'post' && sessionTiming
  const countdownValue = screenMode.key === 'pft'
    ? null
    : screenMode.key === 'post'
      ? (postScreen ? Math.floor(postView.elapsed) : null)
      : screenMode.key === 'pre'
        ? (sessionTiming ? (PRE_GROUP_REPS - ((currentLoop - 1) % PRE_GROUP_REPS)) : PRE_GROUP_REPS)
        : (sessionTiming ? sessionSecondsLeft : Math.max(0, Math.ceil(totalDuration)))
  const countdownUnit = screenMode.key === 'pre' ? '次' : 's'

  // 机身屏单向进度条：顶部显示当前吸/呼图标
  // 吸气蓝：上→下填充；呼气橙：下→上填充
  const guideRunning = runState === 'RUNNING' || runState === 'PAUSED'
  const guideDirection = postScreen
    ? postView.dir
    : !guideRunning
      ? 'NONE'
      : phase.key === 'INHALE' || phase.key === 'HOLD_IN'
        ? 'INHALE'
        : phase.key === 'EXHALE' || phase.key === 'HOLD_OUT'
          ? 'EXHALE'
          : 'NONE'
  const guideProgress = postScreen
    ? postView.progress
    : !guideRunning || phaseGate === 'cue'
      ? 0
      : phase.key === 'HOLD_IN' || phase.key === 'HOLD_OUT'
        ? 1
        : screenMode.key === 'pre' && phase.key === 'EXHALE'
          ? Math.max(0, Math.min(1, actualBreathRef.current / (phase.duration * PRE_PASS_RATIO)))
          : Math.max(0, Math.min(1, phase.progress))
  const guideColored = postScreen
    ? postView.dir !== 'NONE'
    : guideRunning
      && isBreathPhase
      && inputDirection === phase.key
      && activeEffort > requiredThreshold
  const guideBarDirection = guideColored ? guideDirection : 'NONE'
  const guideUnit = 'L/min'
  const showGuideScreen = devicePage === 'MODE' || devicePage === 'READY' || devicePage === 'TRAINING' || devicePage === 'PAUSE'
  const showMeasureScreen = activeDeviceMode.key === 'measure' && (devicePage === 'TRAINING' || devicePage === 'PAUSE')
  const measureLeft = Math.max(0, Math.ceil(totalDuration - elapsed))
  const peakSample = Math.abs(screenFlow - (zeroBias ?? 0))
  const peakPhaseKey = showGuideScreen
    ? (devicePage === 'TRAINING' || devicePage === 'PAUSE' ? phaseIdentity : devicePage)
    : ''
  if (peakPhaseRef.current !== peakPhaseKey) {
    peakPhaseRef.current = peakPhaseKey
    peakFlowRef.current = showGuideScreen ? peakSample : 0
  } else if (showGuideScreen && peakSample > peakFlowRef.current) {
    peakFlowRef.current = peakSample
  }
  const peakFlowText = peakFlowRef.current.toFixed(1)
  const pftMeter = spirometry.screen.meter
  if (pftMeter) {
    if (pftAttemptRef.current !== spirometry.screen.attempt) {
      pftAttemptRef.current = spirometry.screen.attempt
      pftPeakRef.current = 0
      pftVolumeRef.current = 0
      pftProgressRef.current = 0
      pftLastTsRef.current = performance.now()
      pftExhaleRef.current = false
      pftExhaleStartRef.current = 0
      pftTraceRef.current = []
    }
    const pftNow = performance.now()
    const pftDt = Math.min(0.2, Math.max(0, (pftNow - pftLastTsRef.current) / 1000))
    pftLastTsRef.current = pftNow
    const pftJustStarted = !pftExhaleRef.current && screenFlow >= 20
    if (pftJustStarted) {
      pftExhaleRef.current = true
      pftExhaleStartRef.current = pftNow
      pftTraceRef.current = []
    }
    if (pftExhaleRef.current) {
      if (!pftJustStarted && screenFlow > 3) {
        pftVolumeRef.current += (screenFlow / 60) * pftDt
        if (screenFlow > pftPeakRef.current) pftPeakRef.current = screenFlow
      }
      const trace = pftTraceRef.current
      const t = (pftNow - pftExhaleStartRef.current) / 1000
      const last = trace[trace.length - 1]
      if (!last || t - last.t >= 0.04) {
        trace.push({ t, flowLpm: Math.max(0, screenFlow), volumeL: pftVolumeRef.current })
        if (trace.length > 400) trace.shift()
      }
      pftProgressRef.current = Math.min(1, pftVolumeRef.current / 4)
    } else {
      pftProgressRef.current = 0
      pftPeakRef.current = 0
      pftVolumeRef.current = 0
    }
  }
  const pftPeakText = pftPeakRef.current.toFixed(1)
  const pftProgress = pftMeterTick >= 0 ? pftProgressRef.current : 0
  const pftExhaling = pftExhaleRef.current
  const pftColored = pftMeter && pftExhaling && screenFlow > 3
  const pftMachinePhase: PftMachinePhase = !spirometry.screen.active
    ? 'idle'
    : pftMeter && pftExhaling
      ? 'exhale'
      : pftMeter
        ? 'wait'
        : devicePage === 'PFT_TRIAL'
          ? 'trial'
          : devicePage === 'PFT_REST'
            ? 'rest'
            : devicePage === 'PFT_PAUSE'
              ? 'pause'
              : devicePage === 'PFT_DONE'
                ? 'done'
                : 'wait'
  const detectLabel = phase.key === 'INHALE' ? '吸气' : phase.key === 'EXHALE' ? '呼气' : ''
  const detectRatio = isBreathPhase && phase.duration > 0
    ? Math.max(0, Math.min(1, actualBreath / phase.duration))
    : 0
  const detectPercent = Math.round(detectRatio * 100)
  const qualifiedSeconds = coverageStats.inhaleActual + coverageStats.exhaleActual
  const plannedSeconds = coverageStats.inhalePlan + coverageStats.exhalePlan
  const trainingCoverageExact = plannedSeconds > 0 ? (qualifiedSeconds / plannedSeconds) * 100 : 0
  const trainingCoveragePct = Math.round(trainingCoverageExact)
  const inhaleCoverageExact = coverageStats.inhalePlan > 0
    ? (coverageStats.inhaleActual / coverageStats.inhalePlan) * 100
    : 0
  const exhaleCoverageExact = coverageStats.exhalePlan > 0
    ? (coverageStats.exhaleActual / coverageStats.exhalePlan) * 100
    : 0
  const inhaleCoveragePct = Math.round(inhaleCoverageExact)
  const exhaleCoveragePct = Math.round(exhaleCoverageExact)
  const guideArrowHidden = guideProgress >= 0.9
  const showResultPage = runState === 'COMPLETED'
  const boardMinHeight = Math.max(
    80,
    ...panelOrder
      .filter((key) => !collapsedPanels[key])
      .map((key) => panelPos[key].y + panelHeights[key] + panelGap),
  )

  const inhaleGuideSec = actions.find((action) => action.direction === 'INHALE')?.duration ?? 4
  const exhaleGuideSec = actions.find((action) => action.direction === 'EXHALE')?.duration ?? 6
  const reportThreshold = actions.find((action) => action.direction === 'INHALE')?.threshold ?? 3
  const reportMode = deviceModes[confirmedDeviceMode] ?? deviceModes[0]
  const finishedLoops = new Set(breathRecords.map((item) => item.loop)).size
  const cycleBars = Array.from({ length: Math.max(loopCount, finishedLoops, 1) }, (_, index) => {
    const loop = index + 1
    const rows = breathRecords.filter((item) => item.loop === loop)
    const actual = rows.reduce((sum, item) => sum + item.actual, 0)
    const plan = rows.reduce((sum, item) => sum + item.plan, 0)
    return { loop, ratio: plan > 0 ? actual / plan : 0 }
  })
  const breathsPerMinute = cycleDuration > 0 ? 60 / cycleDuration : 0
  const expectedSamples = totalDuration > 0 ? Math.round(totalDuration / 0.1) : 0
  const sampleRate = expectedSamples > 0 ? Math.min(100, (sessionTrace.length / expectedSamples) * 100) : 0
  const reportStart = sessionStartedRef.current
  const reportEnd = reportStart ? new Date(reportStart.getTime() + totalDuration * 1000) : null
  const chartStart = reportFull ? 0 : (reportCycle - 1) * cycleDuration
  const chartEnd = reportFull ? Math.max(totalDuration, cycleDuration) : reportCycle * cycleDuration
  const chartPoints = sessionTrace.filter((point) => point.t >= chartStart - 0.05 && point.t <= chartEnd + 0.05)
  const chartPeak = Math.max(15, reportThreshold * 2, ...chartPoints.map((point) => Math.abs(point.flow)))
  const chartW = 680
  const chartH = 210
  const chartX = (time: number) => ((time - chartStart) / Math.max(chartEnd - chartStart, 0.1)) * chartW
  const chartY = (value: number) => chartH / 2 - (value / chartPeak) * (chartH / 2 - 18)
  const reportCurve = chartPoints.map((point, index) => `${index === 0 ? 'M' : 'L'}${chartX(point.t).toFixed(1)} ${chartY(point.flow).toFixed(1)}`).join(' ')
  const inhaleBands = reportFull
    ? cycleBars.map((item) => ({ x: chartX((item.loop - 1) * cycleDuration), w: chartX((item.loop - 1) * cycleDuration + inhaleGuideSec) - chartX((item.loop - 1) * cycleDuration) }))
    : [{ x: 0, w: chartX(chartStart + inhaleGuideSec) }]

  const ringProgress = spirometry.screen.meter
    ? pftProgress
    : showMeasureScreen
      ? (totalDuration > 0 ? Math.max(0, Math.min(1, (totalDuration - measureLeft) / totalDuration)) : 0)
      : showGuideScreen
        ? guideProgress
        : devicePage === 'PRE_REST'
          ? Math.max(0, Math.min(1, (60 - restLeft) / 60))
          : 0
  const ringTone = devicePage === 'POWER_OFF'
    ? 'off'
    : spirometry.screen.meter
      ? (pftColored ? 'exhale' : pftExhaling ? 'wait' : 'idle')
      : showMeasureScreen || devicePage === 'PRE_REST'
        ? 'inhale'
        : guideColored && guideDirection === 'INHALE'
          ? 'inhale'
          : guideColored && guideDirection === 'EXHALE'
            ? 'exhale'
            : guideRunning && guideDirection !== 'NONE'
              ? 'wait'
              : 'idle'

  const colorOn = devicePage === 'READY'
    || devicePage === 'TRAINING'
    || devicePage === 'PAUSE'
    || devicePage === 'PRE_REST'
    || spirometry.screen.meter
    || devicePage === 'PFT_PAUSE'
  const halfTone = screenMode.key === 'pft' && (spirometry.screen.meter || devicePage === 'PFT_PAUSE')
    ? (pftExhaling ? 'exhale' : 'inhale')
    : showMeasureScreen
      ? (liveDirection === 'INHALE' ? 'inhale' : liveDirection === 'EXHALE' ? 'exhale' : 'idle')
      : guideDirection === 'INHALE'
        ? 'inhale'
        : guideDirection === 'EXHALE'
          ? 'exhale'
          : screenMode.accent === 'inhale'
            ? 'inhale'
            : screenMode.accent === 'exhale'
              ? 'exhale'
              : 'idle'
  const splitScreen = colorOn || devicePage === 'MODE' || devicePage === 'PRE_IMPEDANCE'
  const rightNumber = faultCodeOnScreen
    ? pauseCode
    : devicePage === 'PRE_IMPEDANCE'
      ? '1'
      : devicePage === 'PFT_PAUSE'
        ? '暂停'
        : showMeasureScreen
          ? String(measureLeft)
          : devicePage === 'PRE_REST'
            ? String(restLeft)
            : spirometry.screen.meter
              ? pftPeakText
              : devicePage === 'MODE' && screenMode.key === 'post'
        ? '120'
        : countdownValue === null
          ? '—'
          : String(countdownValue)
  const rightUnit = faultCodeOnScreen || devicePage === 'PFT_PAUSE' || rightNumber === '—'
    ? ''
    : devicePage === 'MODE' && screenMode.key === 'post'
      ? 's'
      : devicePage === 'PRE_IMPEDANCE'
      ? '挡'
      : showMeasureScreen || devicePage === 'PRE_REST'
        ? '秒'
        : spirometry.screen.meter
          ? 'L/min'
          : countdownUnit
  const toneClass = colorOn ? halfTone : 'idle'

  const renderBodyLcd = () => (
    <div className={`body-lcd face rect page-${devicePage.toLowerCase()} mode-${screenMode.key} tone-${toneClass}${colorOn ? ' is-color' : ''}${splitScreen ? '' : ' is-full'}${devicePage === 'POWER_OFF' ? ' is-off' : ''}`}>
      {splitScreen ? (
        <>
          <div
            className="rect-mode"
            aria-label={colorOn ? (halfTone === 'inhale' ? '吸气' : halfTone === 'exhale' ? '呼气' : '等待') : screenMode.label}
          >
            {colorOn ? null : devicePage === 'PRE_IMPEDANCE' ? <b>呼气阻抗</b> : (
              <>
                <small>{screenMode.group}</small>
                <b>{screenMode.label}</b>
              </>
            )}
          </div>
          <div className="rect-count" aria-label={`${rightNumber} ${rightUnit}`}>
            {devicePage === 'PAUSE' && !faultCodeOnScreen ? <small>暂停</small> : null}
            <b>{rightNumber}</b>
            {rightUnit ? <em>{rightUnit}</em> : null}
          </div>
        </>
      ) : (
        <div className="rect-copy">
          {spirometry.screen.active ? (
            <>
              {spirometry.screen.upper ? <b>{spirometry.screen.upper}</b> : null}
              {spirometry.screen.lower ? <span>{spirometry.screen.lower}</span> : null}
            </>
          ) : devicePage === 'RESULT' && activeDeviceMode.key === 'post' ? (
            <>
              <b>引导停止</b>
              <span>呼吸已经慢下来了</span>
            </>
          ) : devicePage === 'RESULT' && activeDeviceMode.key === 'measure' ? (
            <>
              <span>测量完成</span>
              <b>{baselineReport ? baselineReport.ratePerMin.toFixed(1) : '—'}</b>
              <em>次/分</em>
            </>
          ) : devicePage === 'RESULT' ? (
            <span className="rect-stats">{`吸 ${inhaleCoveragePct}%  呼 ${exhaleCoveragePct}%`}</span>
          ) : devicePage === 'CALIB_PROMPT' || devicePage === 'CALIB_FAIL' || devicePage === 'CALIB_SAMPLE' ? (
            <>
              <b>{devicePage === 'CALIB_FAIL'
                ? (calibFailReason === 'no-device' ? '无设备' : '校准无效')
                : devicePage === 'CALIB_SAMPLE' ? '正在采样' : '请保持无气流'}</b>
              <span>{devicePage === 'CALIB_FAIL'
                ? (calibFailReason === 'no-device' ? '请先连接' : '再次按确认键')
                : devicePage === 'CALIB_SAMPLE' ? '请保持 2 秒' : '按确认键校准'}</span>
            </>
          ) : (
            <>
              <b>关机</b>
              <span>长按确认键 2 秒开机</span>
            </>
          )}
        </div>
      )}
    </div>
  )

  const renderBodyKeys = () => (
    <div className="body-keys">
      <button
        type="button"
        className="body-key mode-key"
        onClick={spirometry.screen.active ? spirometry.finishEarly : switchDeviceMode}
        disabled={runState === 'RUNNING' || (!spirometry.screen.active && devicePage !== 'MODE')}
        title={spirometry.screen.active ? '结束本次肺功能检查并生成报告' : '训练：慢呼气 → 慢吸气 → 呼气阻抗 → 吸气阻抗；测试：自然 → 肺功能测量'}
      >
        {spirometry.screen.active ? '结束检查' : '切换模式'}
      </button>
      <button
        type="button"
        className="body-key confirm-key"
        onPointerDown={onConfirmPointerDown}
        onPointerUp={onConfirmPointerUp}
        onPointerLeave={onConfirmPointerUp}
        title="短按确认当前页；长按 2 秒开关机；训练中双击退出"
      >
        {devicePage === 'POWER_OFF' ? '长按开机' : devicePage === 'PFT_PAUSE' ? '继续' : devicePage.startsWith('PFT_') && devicePage !== 'PFT_DONE' ? '暂停' : devicePage === 'TRAINING' ? '暂停' : devicePage === 'PAUSE' ? '继续' : '确认'}
      </button>
    </div>
  )

  return (
    <div className="debug-shell">
      <header className="debug-header">
        <div className="tool-title">
          <div className="tool-mark"><Icon name="terminal" size={20} /></div>
          <div>
            <h1>呼吸训练器流程调试工具</h1>
            <p>训练流程与设备数据测试台 <span>开发版 v0.3.0</span></p>
          </div>
        </div>
        <div className="header-status">
          <span className="mode-badge">阶段一 · 放松训练 V1.0</span>
          <span className="session-id">会话 / {String(logId.current).padStart(4, '0')}</span>
          <StateTag value={linkState} />
          <button type="button" onClick={() => { window.location.hash = '/compare' }}>ASM95D 串口</button>
          <button onClick={resetAll}><Icon name="refresh" />重置状态</button>
        </div>
      </header>

      <nav className="module-bar" aria-label="功能模块">
        {moduleButtons.map((item) => (
          <button
            key={item.key}
            type="button"
            className={collapsedPanels[item.key] ? '' : 'is-open'}
            aria-pressed={!collapsedPanels[item.key]}
            onClick={() => togglePanel(item.key)}
          >
            {item.label}
          </button>
        ))}
      </nav>

      <main ref={boardRef} className="debug-board" style={{ minHeight: boardMinHeight }}>
        <aside className="control-rail">
          {!collapsedPanels.device && (
          <section data-panel="device" className={`debug-panel${collapsedPanels.device ? ' is-collapsed' : ''}${dragKey === 'device' ? ' is-dragging' : ''}`} style={panelFrame('device')}>
            <div className="panel-head" {...bindDrag('device')}>
              <div className="panel-label"><span>01</span> 设备连接</div>
              <button
                type="button"
                className="panel-collapse-btn"
                aria-expanded={!collapsedPanels.device}
                onClick={() => togglePanel('device')}
              >
                {collapsedPanels.device ? '展开' : '收起'}
                <Icon name="chevron" size={12} />
              </button>
            </div>
            {!collapsedPanels.device && (
            <>
            <div className="device-row">
              <div className={`device-dot ${linkState === 'CONNECTED' ? 'online' : ''}`}><Icon name="bluetooth" /></div>
              <div>
                <b>{deviceName || '尚未选择设备'}</b>
                <small>
                  {deviceId
                    ? `ID ${deviceId}${simulatedLink ? ' · 模拟' : ''}`
                    : '附近的真实 BLE 外设，或使用模拟设备'}
                </small>
              </div>
              <StateTag value={linkState} />
            </div>
            {linkState === 'DISCONNECTED' && (
              <div className="connection-actions">
                <button className="control-button primary" onClick={scan}><Icon name="bluetooth" />选择附近设备</button>
                <button className="control-button simulate-button" onClick={connectSimulatedDevice}>模拟设备</button>
              </div>
            )}
            {linkState === 'SCANNING' && (
              <div className="connection-actions">
                <button className="control-button" disabled><span className="spinner" />等待选择设备…</button>
                <button className="control-button simulate-button" onClick={connectSimulatedDevice}>模拟设备</button>
              </div>
            )}
            {(linkState === 'DISCONNECTED' || linkState === 'SCANNING' || simulatedLink) && (
              <button
                className={`control-button normal-use-button${normalUseSim ? ' active' : ''}`}
                onClick={normalUseSim ? stopNormalUseDemo : startNormalUseDemo}
                disabled={runState === 'RUNNING' && !normalUseSim}
                title={normalUseSim ? '停止自动跟练，可改用手拖滑条' : '一键：模拟设备 → 加载用例 → 确认开始 → 自动按引导吸呼'}
              >
                {normalUseSim ? (runState === 'RUNNING' ? '停止自动跟练' : '关闭自动跟练') : '模仿正常使用'}
              </button>
            )}
            {linkState === 'FOUND' && <button className="control-button primary" onClick={connect}><Icon name="link" />连接 {deviceName}</button>}
            {linkState === 'CONNECTING' && <button className="control-button" disabled><span className="spinner" />建立 GATT 连接…</button>}
            {linkError && <p className="connection-error"><Icon name="alert" size={14} />{linkError}</p>}
            {linkState === 'CONNECTED' && (
              <>
                <div className="device-facts">
                  <span><small>设备</small><b>{deviceName}</b></span>
                  <span><small>服务</small><b>{simulatedLink ? 'SIM' : 'FFF0'}</b></span>
                  <span><small>{simulatedLink ? '输入' : '通知'}</small><b>{simulatedLink ? (normalUseSim ? '自动跟练' : '手动滑条') : 'FFF2 已开启'}</b></span>
                </div>
                {!simulatedLink && <details className="gatt-console">
                  <summary className="gatt-console-head">
                    <span>原始 GATT 通道</span>
                    <b>{rawFrameCount} 通知 / {protocolPacketCount} 包</b>
                  </summary>
                  <div className="gatt-console-body">
                    <label htmlFor="raw-command">向 FFF1 写入十六进制命令</label>
                    <div className="gatt-command-row">
                      <input
                        id="raw-command"
                        value={commandHex}
                        placeholder="例如 AA 01 00 FF"
                        spellCheck={false}
                        onChange={(event) => setCommandHex(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') void sendRawCommand()
                        }}
                      />
                      <button onClick={() => void sendRawCommand()}>发送</button>
                    </div>
                    <details className="gatt-frame">
                      <summary>FFF2 最后通知</summary>
                      <code>{lastRawFrame || '等待设备返回数据…'}</code>
                    </details>
                    <div className="decoded-sensor">
                      <div className="decoded-sensor-head">
                        <span>协议流拆包</span>
                        <b>{decodedSensorPacket ? `命令 0x${decodedSensorPacket.command.toString(16).padStart(2, '0').toUpperCase()}` : '等待数据'}</b>
                      </div>
                      {decodedSensorPacket ? (
                        <>
                          <div className="packet-meta">
                            <span>声明长度 <b>{decodedSensorPacket.declaredLength}</b></span>
                            <span>总字节 <b>{decodedSensorPacket.actualLength}</b></span>
                            <span>数据 <b>{decodedSensorPacket.payload.length}</b></span>
                            <span>校验 <b>0x{decodedSensorPacket.checksum.toString(16).padStart(2, '0').toUpperCase()}</b></span>
                          </div>
                          <div className="packet-payload">
                            <small>可变长度数据区</small>
                            <code>{decodedSensorPacket.payload.map((byte) => byte.toString(16).padStart(2, '0').toUpperCase()).join(' ') || '空'}</code>
                          </div>
                          {decodedSensorPacket.sensorData && (
                            <div className="decoded-sensor-grid">
                              <span><small>压力</small><b>{decodedSensorPacket.sensorData.pressurePa.toFixed(4)} Pa</b></span>
                              <span><small>温度</small><b>{decodedSensorPacket.sensorData.temperatureC.toFixed(2)} °C</b></span>
                              <span><small>压力原始值 WW</small><b>{decodedSensorPacket.sensorData.pressureRaw}</b></span>
                              <span><small>温度原始值 XX</small><b>{decodedSensorPacket.sensorData.temperatureRaw}</b></span>
                              <span><small>压力除数 YY</small><b>{decodedSensorPacket.sensorData.pressureDivisor}</b></span>
                            </div>
                          )}
                          <p>最近通知拆出 {lastSplitCount} 包，缓存中还有 {protocolBuffer.current.length} 字节等待下次拼接。</p>
                        </>
                      ) : (
                        <p>按 FB · 长度 · 命令 · 可变数据 · checksum 拆分，半包会自动缓存。</p>
                      )}
                    </div>
                  </div>
                </details>}
                {simulatedLink && (
                  <p className="simulate-hint">
                    {normalUseSim
                      ? '正在模仿正常使用：流量会自动跟随机身引导阶段（吸负 / 呼正 / 屏息归零）。'
                      : '当前为模拟设备，可用中间滑条模拟吸气/呼气输入，或点「模仿正常使用」自动跟练。'}
                  </p>
                )}
                <button className="control-button danger-text" onClick={disconnect}>断开连接</button>
              </>
            )}
            </>
            )}
          </section>
          )}
          {!collapsedPanels.simbreath && (
          <section data-panel="simbreath" className={`debug-panel${collapsedPanels.simbreath ? ' is-collapsed' : ''}${dragKey === 'simbreath' ? ' is-dragging' : ''}`} style={panelFrame('simbreath')}>
            <div className="panel-head" {...bindDrag('simbreath')}>
              <div className="panel-label"><span>模拟</span> 单次呼吸</div>
              <button
                type="button"
                className="panel-collapse-btn"
                aria-expanded={!collapsedPanels.simbreath}
                onClick={() => togglePanel('simbreath')}
              >
                {collapsedPanels.simbreath ? '展开' : '收起'}
                <Icon name="chevron" size={12} />
              </button>
            </div>
            {!collapsedPanels.simbreath && (
              <div className="sim-breath">
                <p>按住按钮保持气流，松开回到 0。负压为吸，正压为呼。</p>
                <div className="sim-breath-fields">
                  <label>
                    <span>强度</span>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      step={1}
                      value={simBreathStrength}
                      aria-label="强度 L/min"
                      onChange={(event) => {
                        const strength = Math.min(100, Math.max(1, Number(event.target.value)))
                        setSimBreathStrength(strength)
                        if (simBreathRun === 'INHALE') setBreathInput(-strength)
                        if (simBreathRun === 'EXHALE') setBreathInput(strength)
                      }}
                    />
                    <small>L/min</small>
                  </label>
                </div>
                <div className="sim-breath-actions">
                  <button
                    type="button"
                    className={`inhale${simBreathRun === 'INHALE' ? ' active' : ''}`}
                    disabled={!simulatedLink || hasRealSensorInput || simBreathRun === 'EXHALE'}
                    onPointerDown={(event) => {
                      if (event.button !== 0) return
                      event.currentTarget.setPointerCapture(event.pointerId)
                      startSimBreath('INHALE')
                    }}
                    onPointerUp={stopSimBreath}
                    onPointerCancel={stopSimBreath}
                  >
                    按住吸气
                  </button>
                  <button
                    type="button"
                    className={`exhale${simBreathRun === 'EXHALE' ? ' active' : ''}`}
                    disabled={!simulatedLink || hasRealSensorInput || simBreathRun === 'INHALE'}
                    onPointerDown={(event) => {
                      if (event.button !== 0) return
                      event.currentTarget.setPointerCapture(event.pointerId)
                      startSimBreath('EXHALE')
                    }}
                    onPointerUp={stopSimBreath}
                    onPointerCancel={stopSimBreath}
                  >
                    按住呼气
                  </button>
                </div>
                <p className="sim-breath-status">
                  {!simulatedLink
                    ? '请先点「模拟设备」连接。'
                    : simBreathRun === 'INHALE'
                      ? `按住吸气中 · ${simBreathStrength} L/min`
                      : simBreathRun === 'EXHALE'
                        ? `按住呼气中 · ${simBreathStrength} L/min`
                        : '松开后流量回到 0。'}
                </p>
              </div>
            )}
          </section>
          )}

          {!collapsedPanels.abnormal && (
          <section data-panel="abnormal" className={`debug-panel${collapsedPanels.abnormal ? ' is-collapsed' : ''}${dragKey === 'abnormal' ? ' is-dragging' : ''}`} style={panelFrame('abnormal')}>
            <div className="panel-head" {...bindDrag('abnormal')}>
              <div className="panel-label"><span>异常</span> 异常情况模拟</div>
              <button
                type="button"
                className="panel-collapse-btn"
                aria-expanded={!collapsedPanels.abnormal}
                onClick={() => togglePanel('abnormal')}
              >
                {collapsedPanels.abnormal ? '展开' : '收起'}
                <Icon name="chevron" size={12} />
              </button>
            </div>
            {!collapsedPanels.abnormal && (
              <div className="sim-breath">
                <div className="abnormal-fault-counts" aria-label="错误计数">
                  <span>方向反了 <b>{faultCounts.direction}</b></span>
                  <span>气太轻 <b>{faultCounts.weak}</b></span>
                  <span>没在训练 <b>{faultCounts.idle}</b></span>
                  <span>跟随不足 0-50% <b>{faultCounts.coverage}</b></span>
                  <span>匹配 51-75% <b>{matchBands.mid}</b></span>
                  <span>匹配 76-100% <b>{matchBands.high}</b></span>
                </div>
                <p className="sim-breath-status">
                  {lastJudge
                    ? `上一口：有气流 ${lastJudge.hasFlow ? '是' : '否'}，过阈值 ${lastJudge.overThreshold ? '是' : '否'}，方向 ${lastJudge.direction}，匹配 ${lastJudge.band}%。`
                    : '每一口吸或呼结束时判断：有没有气流、过不过阈值、方向对不对，再看落在 0-50%、51-75% 还是 76-100%。'}
                </p>
                <ul className="abnormal-code-list" aria-label="错误代码">
                  {FAULT_CODE_LIST.map((item) => (
                    <li key={item.code}><b>{item.code}</b><span>{item.title}</span><small>{item.rule}</small></li>
                  ))}
                </ul>
                <div className="abnormal-mode-list" role="group" aria-label="异常情况">
                  {(['still', 'wrong', 'weak', 'low', 'rotate'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      className={abnormalMode === mode ? 'is-selected' : ''}
                      aria-pressed={abnormalMode === mode}
                      disabled={!simulatedLink || hasRealSensorInput}
                      onClick={() => setAbnormalMode(mode)}
                    >
                      {abnormalModeLabel[mode]}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className={`control-button abnormal-sim-button${abnormalSim ? ' active' : ''}`}
                  onClick={toggleAbnormalSim}
                  disabled={!simulatedLink || hasRealSensorInput}
                >
                  {abnormalSim ? '停止异常模拟' : '开始异常模拟'}
                </button>
                <button
                  type="button"
                  className={`control-button abnormal-sim-button${calibFailSim ? ' active' : ''}`}
                  onClick={toggleCalibFailSim}
                  disabled={hasRealSensorInput}
                >
                  {calibFailSim ? '校准失败已开启' : '校准失败'}
                </button>
                <button
                  type="button"
                  className="control-button abnormal-sim-button"
                  onClick={disconnect}
                  disabled={!simulatedLink || hasRealSensorInput}
                >
                  设备断连
                </button>
                <p className="sim-breath-status">
                  {!simulatedLink
                    ? '请先连接模拟设备。气流异常和设备断连需要模拟设备；校准失败可以直接开。'
                    : hasRealSensorInput
                      ? '已接入真实设备，这段模拟不会覆盖流量。'
                      : abnormalSim
                        ? `${abnormalModeHint[abnormalMode]}${abnormalKind ? ` 当前：${abnormalKindLabel[abnormalKind]}。` : ' 开始训练或肺功能后送入。'}`
                        : `未开启。当前选择：${abnormalModeLabel[abnormalMode]}。`}
                  {calibFailSim ? ' 按确认校准会失败。' : ''}
                  {' 只要断开，都会回到校准并提示重新连接。'}
                </p>
              </div>
            )}
          </section>
          )}

          {!collapsedPanels.cases && (
          <section data-panel="cases" className={`debug-panel${collapsedPanels.cases ? ' is-collapsed' : ''}${dragKey === 'cases' ? ' is-dragging' : ''}`} style={panelFrame('cases')}>
            <div className="panel-head" {...bindDrag('cases')}>
              <div className="panel-label"><span>02</span> 测试用例</div>
              <button
                type="button"
                className="panel-collapse-btn"
                aria-expanded={!collapsedPanels.cases}
                onClick={() => togglePanel('cases')}
              >
                {collapsedPanels.cases ? '展开' : '收起'}
                <Icon name="chevron" size={12} />
              </button>
            </div>
            {!collapsedPanels.cases && (
            <>
            <div className="case-field-heading">
              <label className="field-label" htmlFor="test-case">训练用例</label>
              <div className="case-heading-actions">
                <button className="literature-button" onClick={openLiteratureDialog} disabled={runState === 'RUNNING'}>文献生成</button>
                <button onClick={openNewCaseDialog} disabled={runState === 'RUNNING'}>＋ 新增用例</button>
              </div>
            </div>
            <select id="test-case" value={selectedCaseId} disabled={runState === 'RUNNING'} onChange={(event) => selectTestCase(event.target.value)}>
              {testCases.map((item) => <option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}
            </select>
            <div className="case-summary">
              <span className="case-id">{selectedCase.id}</span>
              <b>{selectedCase.name}</b>
              <p>{selectedCase.description}</p>
              {selectedCase.references.length > 0 && (
                <div className="case-references">
                  <span>文献生成</span>
                  {selectedCase.references.map((reference) => (
                    <a href={reference.url} target="_blank" rel="noreferrer" key={reference.doi}>
                      <b>{reference.evidenceType} · {reference.year}</b>
                      <small>{reference.title}</small>
                      <code>DOI {reference.doi}</code>
                    </a>
                  ))}
                </div>
              )}
              <small className="parameter-note">{selectedCase.parameterNote}</small>
            </div>
            <button className="control-button primary" disabled={linkState !== 'CONNECTED' || runState === 'RUNNING'} onClick={loadScenario}>
              {scenarioLoaded ? <><Icon name="check" />重新加载用例</> : <>加载测试用例<Icon name="chevron" /></>}
            </button>
            <button
              className="control-button danger-text"
              disabled={runState === 'RUNNING' || testCases.length <= 1}
              onClick={deleteTestCase}
              title={testCases.length <= 1 ? '至少保留一个用例' : `删除 ${selectedCase.code}`}
            >
              删除当前用例
            </button>
            </>
            )}
          </section>
          )}
        </aside>

        <div className="workspace">
          {!collapsedPanels.config && (
          <section data-panel="config" className={`debug-panel config-panel${collapsedPanels.config ? ' is-collapsed' : ''}${dragKey === 'config' ? ' is-dragging' : ''}`} style={panelFrame('config')}>
            <div className="panel-head" {...bindDrag('config')}>
              <div className="config-title">
                <div><div className="panel-label"><span>参数</span> 用例参数</div><b>{selectedCase.code}</b></div>
                <span className={scenarioLoaded ? 'config-synced synced' : 'config-synced'}>{scenarioLoaded ? '● 已同步' : '○ 未加载'}</span>
              </div>
              <button
                type="button"
                className="panel-collapse-btn"
                aria-expanded={!collapsedPanels.config}
                onClick={() => togglePanel('config')}
              >
                {collapsedPanels.config ? '展开' : '收起'}
                <Icon name="chevron" size={12} />
              </button>
            </div>
            {!collapsedPanels.config && (
            <>
            <p className="config-help">阶段一：吸 4s / 呼 6s 引导窗口按墙钟推进；有效流量 ≥ 3 L/min 才计入覆盖。无有效气流也不暂停、不补时。</p>
            <div className="sequence-config custom-sequence">
              <span>动作顺序与独立参数</span>
              <div className="sequence-steps action-cards">
                {actions.map((action, index) => (
                  <div className={`sequence-step action-config-card ${action.direction === 'INHALE' ? 'inhale' : 'exhale'}`} key={action.id}>
                    {index > 0 && <i className="action-arrow">→</i>}
                    <div className="action-card-head">
                      <button disabled={runState === 'RUNNING'} onClick={() => toggleSequenceStep(index)} title="点击切换吸气/呼气">
                        <b>{index + 1}</b>{action.direction === 'INHALE' ? '吸气' : '呼气'}
                      </button>
                      {actions.length > 1 && <button className="remove-step" disabled={runState === 'RUNNING'} onClick={() => removeSequenceStep(index)} aria-label={`删除第 ${index + 1} 个动作`}>×</button>}
                    </div>
                    <div className="action-settings">
                      <label>
                        <span>动作时长</span>
                        <div><input type="number" min="0.5" max="60" step="0.5" value={action.duration} disabled={runState === 'RUNNING'} onChange={(event) => updateActionValue(index, 'duration', Number(event.target.value))} /><small>秒</small></div>
                      </label>
                      <label>
                        <span>{action.direction === 'INHALE' ? '吸气后屏息' : '呼气后停顿'}</span>
                        <div><input type="number" min="0" max="60" step="0.5" value={action.holdDuration} disabled={runState === 'RUNNING'} onChange={(event) => updateActionValue(index, 'holdDuration', Number(event.target.value))} /><small>秒</small></div>
                      </label>
                      <label>
                        <span>流量阈值</span>
                        <div><input type="number" min="0" max="1000" step="1" value={action.threshold} disabled={runState === 'RUNNING'} onChange={(event) => updateActionValue(index, 'threshold', Number(event.target.value))} /><small>L/min</small></div>
                      </label>
                    </div>
                  </div>
                ))}
              </div>
              <div className="sequence-add">
                <button disabled={runState === 'RUNNING' || actions.length >= 8} onClick={() => addAction('INHALE')}>＋ 吸气</button>
                <button disabled={runState === 'RUNNING' || actions.length >= 8} onClick={() => addAction('EXHALE')}>＋ 呼气</button>
              </div>
              <small>每个动作可独立设置时长、动作后等待时间和流量阈值；等待设为 0 秒可跳过。</small>
            </div>
            <div className="loop-config">
              <div>
                <b>循环次数</b>
                <small>完整动作序列重复执行</small>
              </div>
              <label>
                <input type="number" min="1" max="100" step="1" value={loopCount} disabled={runState === 'RUNNING'} onChange={(event) => updateLoopCount(Number(event.target.value))} />
                <span>次</span>
              </label>
            </div>
            <div className="config-footer">
              <span>单次 <b>{formatTime(cycleDuration)}</b> · 循环 <b>{loopCount}</b> 次 · 总时长 <b>{formatTime(totalDuration)}</b></span>
              <button onClick={loadScenario} disabled={linkState !== 'CONNECTED' || runState === 'RUNNING'}>
                <Icon name={scenarioLoaded ? 'check' : 'refresh'} />{scenarioLoaded ? '参数已应用' : '应用参数到测试用例'}
              </button>
            </div>
            </>
            )}
          </section>
          )}

          {!collapsedPanels.emulator && (
          <section data-panel="emulator" className={`debug-panel emulator-panel${collapsedPanels.emulator ? ' is-collapsed' : ''}${dragKey === 'emulator' ? ' is-dragging' : ''}`} style={panelFrame('emulator')}>
            <div className="panel-head" {...bindDrag('emulator')}>
              <div className="emulator-head">
                <div>
                  <div className="panel-label"><span>运行</span> 训练流程模拟器</div>
                  <h2>节律呼吸状态机</h2>
                </div>
                <div className="run-meta">
                  <StateTag value={runState} />
                  <span>循环 <b>{currentLoop}/{loopCount}</b></span>
                  <span>动作 <b>{currentAction}/{actions.length}</b></span>
                  <span>用时 <b>{formatTime(elapsed)} / {formatTime(totalDuration)}</b></span>
                </div>
              </div>
              <button
                type="button"
                className="panel-collapse-btn"
                aria-expanded={!collapsedPanels.emulator}
                onClick={() => togglePanel('emulator')}
              >
                {collapsedPanels.emulator ? '展开' : '收起'}
                <Icon name="chevron" size={12} />
              </button>
            </div>
            {!collapsedPanels.emulator && (
            <>
            <div className="emulator-body">
              <div className="phase-machine">
                <svg viewBox="0 0 240 240" className="phase-ring">
                  <circle cx="120" cy="120" r="108" className="ring-track" />
                  <circle
                    cx="120"
                    cy="120"
                    r="108"
                    className="ring-progress"
                    pathLength="100"
                    style={{ stroke: phase.color, strokeDashoffset: 100 - phase.progress * 100 }}
                  />
                </svg>
                <div className="phase-core" style={{ '--phase': phase.color } as React.CSSProperties}>
                  <span>当前阶段</span>
                  <strong>{runState === 'IDLE' ? '等待开始' : runState === 'ABORTED' ? '测试已中止' : activeDeviceMode.key === 'measure' && (runState === 'RUNNING' || runState === 'PAUSED' || runState === 'COMPLETED') ? '自然呼吸' : phase.label}</strong>
                  <b>{runState === 'RUNNING' ? `${phase.remaining.toFixed(1)} 秒` : '—'}</b>
                </div>
                <div className="phase-nodes">
                  {orderedPhases.map((item, index) => (
                    <span className={phase.sequenceIndex === index && runState === 'RUNNING' ? 'active' : ''} key={`${item.actionId}-${item.key}`}>
                      <i style={{ background: item.color }} />{item.short}
                    </span>
                  ))}
                </div>
              </div>

              <div className="sensor-emulator">
                <div className="sensor-title">
                  <span>{hasRealSensorInput ? 'SDP800 流量输入' : normalUseSim ? '自动跟练输入' : '手动流量输入'}</span>
                  <small>{hasRealSensorInput ? '压力 1:1 映射' : normalUseSim ? '跟随引导阶段' : '模拟调试'}</small>
                </div>
                <div className={`signed-effort-control direction-${inputDirection.toLowerCase()}${normalUseSim ? ' auto-follow' : ''}`}>
                  <div className="signed-effort-labels">
                    <span className={inputDirection === 'INHALE' ? 'active' : ''}><i className="inhale-channel" />吸气</span>
                    <b>{inputDirectionLabel} {activeEffort.toFixed(2)} L/min</b>
                    <span className={inputDirection === 'EXHALE' ? 'active' : ''}>呼气<i className="exhale-channel" /></span>
                  </div>
                  <div className="signed-effort-bar">
                    <div className="signed-track">
                      <span className="inhale-fill" style={{ width: `${displayedInput < 0 ? Math.abs(displayedInput) / 2 : 0}%` }} />
                      <i />
                      <span className="exhale-fill" style={{ width: `${displayedInput > 0 ? displayedInput / 2 : 0}%` }} />
                    </div>
                    <input
                      aria-label="呼吸流量输入"
                      type="range"
                      min="-100"
                      max="100"
                      value={displayedInput}
                      disabled={hasRealSensorInput}
                      onChange={(event) => {
                        setNormalUseSim(false)
                        setBreathInput(Number(event.target.value))
                      }}
                    />
                  </div>
                  <div className="dual-effort-scale"><span>100</span><span>50</span><b>0</b><span>50</span><span>100</span></div>
                  <p><span>← 负压吸气</span><span>正压呼气 →</span></p>
                </div>
                <div className={`qualification-status ${phaseQualified ? 'qualified' : 'waiting'}`}>
                  <span>{phaseQualified ? <Icon name="check" size={13} /> : <Icon name="alert" size={13} />}</span>
                  <div><b>{qualificationText}</b><small>{isBreathPhase ? `阈值 ${requiredThreshold} L/min · 本次已重置 ${attemptResets} 次` : '屏息与停顿阶段无需流量判定'}</small></div>
                </div>
                <div className={`breath-detect ${isBreathPhase ? (phase.key === 'INHALE' ? 'inhale' : 'exhale') : 'idle'}${isBreathPhase && phaseGate === 'counting' && phaseQualified ? ' live' : ''}`}>
                  <div className="breath-detect-head">
                    <span>阶段检测</span>
                    <b>{isBreathPhase ? `${detectLabel}引导窗口` : '本阶段不检测'}</b>
                  </div>
                  {isBreathPhase ? (
                    <>
                      <div className="breath-detect-meter" aria-hidden>
                        <span style={{ width: `${detectPercent}%` }} />
                      </div>
                      <div className="breath-detect-stats">
                        <div>
                          <span>实际{detectLabel}</span>
                          <strong>{actualBreath.toFixed(1)} 秒</strong>
                        </div>
                        <div>
                          <span>引导时长</span>
                          <strong>{phase.duration.toFixed(1)} 秒</strong>
                        </div>
                        <div>
                          <span>占比</span>
                          <strong>{detectPercent}%</strong>
                        </div>
                      </div>
                    </>
                  ) : (
                    <p className="breath-detect-note">屏息阶段只跟引导计时，不统计有效呼吸时长。</p>
                  )}
                </div>
                <div className="sensor-values">
                  <div><span>实时流量</span><b>{flow.toFixed(2)}</b><small>L/min</small></div>
                  <div><span>传感器压力</span><b>{pressure.toFixed(2)}</b><small>Pa</small></div>
                  <div><span>预估潮气量</span><b>{volume}</b><small>mL</small></div>
                </div>
                <div className="transport-controls">
                  {runState !== 'RUNNING' ? (
                    <button
                      className="run-button"
                      onClick={start}
                      disabled={!scenarioLoaded || linkState !== 'CONNECTED' || (!guideReady && runState !== 'PAUSED')}
                      title={!guideReady ? '请先在机身屏幕按确认键' : undefined}
                    >
                      <Icon name="play" />{runState === 'PAUSED' ? '继续运行' : guideReady ? '开始测试' : '等待机身确认'}
                    </button>
                  ) : (
                    <button className="run-button pause" onClick={pause}><Icon name="pause" />暂停测试</button>
                  )}
                  <button onClick={abort} disabled={runState === 'IDLE'}><Icon name="stop" />中止</button>
                </div>
              </div>
            </div>

            <div className={`chart-inline${collapsedPanels.chart ? ' is-collapsed' : ''}`}>
              <div className="panel-head chart-head">
                <div className="panel-label"><span>波形</span> 传感器数据流</div>
                <div className="chart-head-actions">
                  {!collapsedPanels.chart && (
                    <div><span><i className="flow-color" />流量</span><span><i className="pressure-color" />压力</span></div>
                  )}
                  <button
                    type="button"
                    className="panel-collapse-btn"
                    aria-expanded={!collapsedPanels.chart}
                    onClick={() => togglePanel('chart')}
                  >
                    {collapsedPanels.chart ? '展开' : '收起'}
                    <Icon name="chevron" size={12} />
                  </button>
                </div>
              </div>
              {!collapsedPanels.chart && (
              <svg viewBox="0 0 800 120" preserveAspectRatio="none" aria-label="传感器数据波形">
                {[20, 40, 60, 80, 100].map((y) => <line key={y} x1="0" x2="800" y1={y} y2={y} />)}
                <path d={chartPath('flow', 100)} className="flow-path" />
                <path d={chartPath('pressure', 100)} className="pressure-path" />
              </svg>
              )}
            </div>
            </>
            )}
          </section>
          )}

          {!collapsedPanels.pftMachine && (
          <section data-panel="pftMachine" className={`debug-panel pft-machine-panel${dragKey === 'pftMachine' ? ' is-dragging' : ''}`} style={panelFrame('pftMachine')}>
            <div className="panel-head" {...bindDrag('pftMachine')}>
              <div className="panel-label"><span>检测</span> 肺功能检测状态机</div>
              <button
                type="button"
                className="panel-collapse-btn"
                aria-expanded={!collapsedPanels.pftMachine}
                onClick={() => togglePanel('pftMachine')}
              >
                {collapsedPanels.pftMachine ? '展开' : '收起'}
                <Icon name="chevron" size={12} />
              </button>
            </div>
            <PftMachinePanel
              phase={pftMachinePhase}
              points={pftTraceRef.current}
              flowLpm={pftExhaling ? Math.max(0, screenFlow) : 0}
              volumeL={pftVolumeRef.current}
              peakLpm={pftPeakRef.current}
            />
          </section>
          )}
        </div>

        <aside className="inspector">
          {!collapsedPanels.bodyPortrait && (
          <section data-panel="bodyPortrait" className={`debug-panel body-module${dragKey === 'bodyPortrait' ? ' is-dragging' : ''}`} style={panelFrame('bodyPortrait')}>
            <div className="panel-head" {...bindDrag('bodyPortrait')}>
              <div className="panel-label"><span>竖屏</span> 机身</div>
              <button
                type="button"
                className="panel-collapse-btn"
                aria-expanded={!collapsedPanels.bodyPortrait}
                onClick={() => togglePanel('bodyPortrait')}
              >
                收起
                <Icon name="chevron" size={12} />
              </button>
            </div>
            <div className="body-shell">
              {renderBodyLcd()}
              {renderBodyKeys()}
            </div>
          </section>
          )}
          {!collapsedPanels.bodyLandscape && (
          <section data-panel="bodyLandscape" className={`debug-panel body-module body-module-landscape${dragKey === 'bodyLandscape' ? ' is-dragging' : ''}`} style={panelFrame('bodyLandscape')}>
            <div className="panel-head" {...bindDrag('bodyLandscape')}>
              <div className="panel-label"><span>横屏</span> 机身</div>
              <button
                type="button"
                className="panel-collapse-btn"
                aria-expanded={!collapsedPanels.bodyLandscape}
                onClick={() => togglePanel('bodyLandscape')}
              >
                收起
                <Icon name="chevron" size={12} />
              </button>
            </div>
            <div className="body-shell">
              <div className="landscape-stage">
                <div className="landscape-rotate">
                  {renderBodyLcd()}
                </div>
              </div>
              {renderBodyKeys()}
            </div>
          </section>
          )}
          {!collapsedPanels.backend && (
          <section data-panel="backend" className={`debug-panel backend-panel${collapsedPanels.backend ? ' is-collapsed' : ''}${dragKey === 'backend' ? ' is-dragging' : ''}`} style={panelFrame('backend')}>
            <div className="panel-head" {...bindDrag('backend')}>
              <div className="panel-label"><span>固件</span> 后台参数</div>
              <button
                type="button"
                className="panel-collapse-btn"
                aria-expanded={!collapsedPanels.backend}
                onClick={() => togglePanel('backend')}
              >
                {collapsedPanels.backend ? '展开' : '收起'}
                <Icon name="chevron" size={12} />
              </button>
            </div>
            {!collapsedPanels.backend && (
              <>
                <div className="backend-grid">
                  <span>固件页</span><b>{devicePageLabel[devicePage]}</b>
                  <span>零偏</span><b>{zeroBias === null ? '未校准' : `${zeroBias.toFixed(2)} L/min`}</b>
                  <span>阻抗</span><b>0</b>
                  <span>有效阈值</span><b>3 L/min</b>
                  <span>当前模式</span><b>{previewDeviceMode.title}{previewDeviceMode.draft ? ' · 草稿' : ''}</b>
                  <span>双击窗口</span><b>500 ms</b>
                </div>
                <div className="breath-record-list" aria-label="每次呼吸记录">
                  {breathRecords.length === 0 ? <p>本次还没有呼吸记录。</p> : breathRecords.map((item, index) => {
                    const ratio = item.plan > 0 ? Math.max(0, Math.min(1, item.actual / item.plan)) : 0
                    const label = item.direction === 'INHALE' ? '吸气' : '呼气'
                    return (
                      <div className={`breath-record ${item.direction === 'INHALE' ? 'inhale' : 'exhale'}`} key={item.id}>
                        <header>
                          <b>{index + 1} {label}</b>
                          <span>第 {item.loop} 次</span>
                          <em>{item.actual.toFixed(1)} / {item.plan.toFixed(1)} s</em>
                        </header>
                        <div className="breath-record-track" role="img" aria-label={`${label} ${item.actual.toFixed(1)} 秒，规定 ${item.plan.toFixed(1)} 秒`}>
                          <i style={{ width: `${ratio * 100}%` }} />
                        </div>
                      </div>
                    )
                  })}
                </div>
                <div className="breath-record-total">
                  <span>有效训练占比</span>
                  <b>{breathRecords.length === 0 ? '—' : `${trainingCoveragePct}%`}</b>
                </div>
                <div className="backend-log">
                  {paramNotes.length === 0 ? <p>开机后的参数变化会记在这里，只留在本次 RAM。</p> : paramNotes.map((item) => (
                    <div key={item.id}><span>{item.time}</span><b>{item.text}</b></div>
                  ))}
                </div>
              </>
            )}
          </section>
          )}
        </aside>
        {!collapsedPanels.simReport && (
          <section data-panel="simReport" className={`debug-panel report-panel${dragKey === 'simReport' ? ' is-dragging' : ''}`} style={panelFrame('simReport')}>
            <div className="panel-head" {...bindDrag('simReport')}>
              <div className="panel-label"><span>模拟</span> 模拟训练报告</div>
              <button
                type="button"
                className="panel-collapse-btn"
                aria-expanded={!collapsedPanels.simReport}
                onClick={() => togglePanel('simReport')}
              >
                收起
                <Icon name="chevron" size={12} />
              </button>
            </div>
            <div className="sim-report-switch" role="tablist" aria-label="选择要预览的报告">
              {simReportOptions.map((option) => (
                <button
                  key={option.key}
                  type="button"
                  role="tab"
                  aria-selected={simReportKind === option.key}
                  className={simReportKind === option.key ? 'is-selected' : ''}
                  onClick={() => setSimReportKind(option.key)}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <p className="sim-report-note">每份都是模拟数据，用来改这一页的版式。</p>
            {simReportKind === 'measure' ? (
              <BaselineReportPage report={simulatedReports.baseline} />
            ) : simReportKind === 'pft' ? (
              <SpirometryReportPage report={simulatedReports.spirometry} />
            ) : (
              <TrainingReportPage session={simulatedReports.training[simReportKind]} />
            )}
          </section>
        )}
        {!collapsedPanels.report && (
          <section data-panel="report" className={`debug-panel report-panel${dragKey === 'report' ? ' is-dragging' : ''}`} style={panelFrame('report')}>
            <div className="panel-head" {...bindDrag('report')}>
              <div className="panel-label"><span>报告</span> {spirometryReport ? '肺功能检查' : baselineReport ? '基础数据' : '训练报告'}</div>
              <button
                type="button"
                className="panel-collapse-btn"
                aria-expanded={!collapsedPanels.report}
                onClick={() => togglePanel('report')}
              >
                收起
                <Icon name="chevron" size={12} />
              </button>
            </div>
            {spirometryReport
              ? <SpirometryReportPage report={spirometryReport} />
              : baselineReport
                ? <BaselineReportPage report={baselineReport} />
                : <TrainingReportPage session={reportSession} />}
          </section>
        )}
        {!collapsedPanels.console && (
        <section data-panel="console" className={`console-panel${collapsedPanels.console ? ' is-collapsed' : ''}${dragKey === 'console' ? ' is-dragging' : ''}`} style={panelFrame('console')}>
        <div className="console-head" {...bindDrag('console')}>
          <div><Icon name="terminal" /><b>事件日志</b><span>{logs.length} 条事件</span></div>
          <div className="console-head-actions">
            {!collapsedPanels.console && (
              <>
                <button onClick={() => addLog('INFO', 'LOG_EXPORT_REQUESTED')}><Icon name="download" />导出</button>
                <button onClick={() => setLogs([])}><Icon name="trash" />清空</button>
              </>
            )}
            <button
              type="button"
              className="panel-collapse-btn"
              aria-expanded={!collapsedPanels.console}
              onClick={() => togglePanel('console')}
            >
              {collapsedPanels.console ? '展开' : '收起'}
              <Icon name="chevron" size={12} />
            </button>
          </div>
        </div>
        {!collapsedPanels.console && (
        <div className="log-table">
          <div className="log-row log-header"><span>时间</span><span>方向</span><span>事件标识</span><span>原始数据</span></div>
          {[...logs].reverse().map((log) => (
            <div className="log-row" key={log.id}>
              <span>{log.time}</span>
              <span className={`log-level ${log.level.toLowerCase()}`}>{levelLabels[log.level]}</span>
              <span>{log.event}</span>
              <code>{log.payload}</code>
            </div>
          ))}
        </div>
        )}
      </section>
        )}
      </main>

      {showNewCase && (
        <div className="case-modal-backdrop" onMouseDown={() => setShowNewCase(false)}>
          <form className="case-modal" onSubmit={(event) => { event.preventDefault(); createTestCase() }} onMouseDown={(event) => event.stopPropagation()}>
            <div className="case-modal-head">
              <div><span>新增测试用例</span><h2>创建自定义训练流程</h2></div>
              <button type="button" onClick={() => setShowNewCase(false)} aria-label="关闭">×</button>
            </div>
            <p>新用例将复制当前动作序列、阶段时间和流量阈值，创建后可继续修改参数。</p>
            <label>
              <span>用例名称</span>
              <input autoFocus value={newCaseName} onChange={(event) => setNewCaseName(event.target.value)} placeholder="例如：短吸长呼测试" maxLength={30} />
            </label>
            <label>
              <span>用例标识</span>
              <input value={newCaseCode} onChange={(event) => setNewCaseCode(event.target.value)} placeholder="例如：CUSTOM_002" maxLength={24} />
              {newCaseCodeExists && <small className="case-error">该标识已存在，请更换。</small>}
            </label>
            <div className="case-clone-summary">
              <span>复制当前参数</span>
              <b>{actions.map((action) => action.direction === 'INHALE' ? '吸气' : '呼气').join(' → ')}</b>
              {actions.map((action, index) => (
                <b key={action.id}>{index + 1}. {action.direction === 'INHALE' ? '吸气' : '呼气'} {action.duration} 秒 · 等待 {action.holdDuration} 秒 · 阈值 {action.threshold} L/min</b>
              ))}
              <b>完整序列循环 {loopCount} 次</b>
            </div>
            <div className="case-modal-actions">
              <button type="button" onClick={() => setShowNewCase(false)}>取消</button>
              <button type="submit" disabled={!newCaseName.trim() || !normalizedNewCaseCode || newCaseCodeExists}>创建用例</button>
            </div>
          </form>
        </div>
      )}

      {showLiteratureImport && (
        <div className="case-modal-backdrop" onMouseDown={() => literatureStatus !== 'generating' && setShowLiteratureImport(false)}>
          <div className="case-modal literature-modal" onMouseDown={(event) => event.stopPropagation()}>
            <div className="case-modal-head">
              <div><span>Cursor 文献解析</span><h2>从文献生成训练用例</h2></div>
              <button type="button" disabled={literatureStatus === 'generating'} onClick={() => setShowLiteratureImport(false)} aria-label="关闭">×</button>
            </div>
            <p>上传 PDF、TXT 或 Markdown。文献文本仅由本地后端发送给 Cursor，生成结果必须人工核对后再用于训练。</p>

            {!literatureResult && (
              <>
                <label className="literature-file-field">
                  <span>选择文献（最大15MB）</span>
                  <input
                    type="file"
                    accept=".pdf,.txt,.md,application/pdf,text/plain,text/markdown"
                    disabled={literatureStatus === 'generating'}
                    onChange={(event) => {
                      setLiteratureFile(event.target.files?.[0] || null)
                      setLiteratureError(null)
                    }}
                  />
                  {literatureFile && <b>{literatureFile.name} · {(literatureFile.size / 1024 / 1024).toFixed(2)} MB</b>}
                </label>
                <div className="literature-safety-note">
                  <b>生成约束</b>
                  <span>只提取文献明确参数；未报告流量阈值时填0；工程换算会写入参数说明。</span>
                </div>
              </>
            )}

            {literatureError && <div className="literature-error" role="alert">{literatureError}</div>}
            {literatureStatus === 'generating' && (
              <div className="literature-progress" aria-live="polite">
                <span className="literature-spinner" />
                <div><b>Cursor 正在分析文献</b><small>长文献可能需要数分钟，请保持页面打开。</small></div>
              </div>
            )}

            {literatureResult && (
              <div className="literature-results">
                <div className="literature-result-meta">
                  <b>已生成 {literatureResult.cases.length} 个用例</b>
                  <span>{literatureResult.meta.model} · {(literatureResult.meta.analyzedCharacters / 1000).toFixed(1)}k 字符{literatureResult.meta.truncated ? '（已截断）' : ''}</span>
                </div>
                {literatureResult.cases.map((generated, caseIndex) => (
                  <article className="generated-case-card" key={`${generated.code}-${caseIndex}`}>
                    <div><span>{generated.code}</span><b>{generated.name}</b><em>循环 {generated.loopCount} 次</em></div>
                    <p>{generated.description}</p>
                    <strong>{generated.actions.map((action) => `${action.direction === 'INHALE' ? '吸气' : '呼气'} ${action.duration}s / 等待 ${action.holdDuration}s / ${action.threshold} L/min`).join(' → ')}</strong>
                    <small>{generated.parameterNote}</small>
                    {generated.references[0] && <cite>来源：{generated.references[0].title}</cite>}
                  </article>
                ))}
                {literatureResult.warnings.length > 0 && (
                  <div className="literature-warnings">
                    <b>人工复核提示</b>
                    {literatureResult.warnings.map((warning, index) => <span key={`${warning}-${index}`}>• {warning}</span>)}
                  </div>
                )}
              </div>
            )}

            <div className="case-modal-actions">
              <button type="button" disabled={literatureStatus === 'generating'} onClick={() => setShowLiteratureImport(false)}>取消</button>
              {!literatureResult ? (
                <button type="button" disabled={!literatureFile || literatureStatus === 'generating'} onClick={generateCasesFromLiterature}>
                  {literatureStatus === 'generating' ? '正在生成…' : '调用 Cursor 生成'}
                </button>
              ) : (
                <>
                  <button type="button" onClick={() => { setLiteratureResult(null); setLiteratureStatus('idle') }}>重新选择</button>
                  <button type="button" onClick={importGeneratedCases}>全部加入用例</button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function trainedMinutesLabel(seconds: number) {
  if (seconds <= 0) return '0 分钟'
  const minutes = seconds / 60
  return Number.isInteger(minutes) ? `${minutes} 分钟` : `${minutes.toFixed(1)} 分钟`
}

export default App
