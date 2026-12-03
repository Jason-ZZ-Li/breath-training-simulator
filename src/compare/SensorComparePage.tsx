import { useEffect, useRef, useState } from 'react'
import './compare.css'
import {
  activeStroke,
  compareModels,
  describeFit,
  fitFixedVolume,
  flowAllowance,
  flowErrorPercent,
  flowFromPressure,
  integratedMl,
  passesFlowLimit,
  pickBest,
  volumeCoefficient,
  type FitPoint,
  type FlowLimits,
  type ModelKind,
  type ModelScore,
  type PressureFit,
} from './formula'
import { BREATH_NOTIFY, BREATH_SERVICE, parseBreathNotify, parsePressureLine, samplesFromPacket, samplesInWindow, takePackets, windowStats, type PressureSample } from './signal'

const LANES = ['serial', 'asm', 'hbp'] as const
type Lane = (typeof LANES)[number]
const RECORD_LABEL: Record<Lane, string> = {
  serial: 'ASM95D-010',
  asm: '蓝牙 ASM95D',
  hbp: '蓝牙 HBP5003D',
}
const DISPLAY_LABEL: Record<Lane, string> = {
  serial: '串口 ASM95D-010',
  asm: '蓝牙 ASM95D',
  hbp: '蓝牙 HBP5003D',
}

function emptyLanes(): Record<Lane, PressureSample[]> {
  return { serial: [], asm: [], hbp: [] }
}

const SYRINGE_ML = 500
const SYRINGE_LITERS = SYRINGE_ML / 1000
const SETTLE_MS = 5_000
const DEFAULT_LIMITS: FlowLimits = { relativePercent: 10, absoluteFlow: 0.3, volumePercent: 3 }
const PACES = [
  { id: 'slow', label: '慢推' },
  { id: 'medium', label: '中推' },
  { id: 'fast', label: '快推' },
] as const

type Pace = (typeof PACES)[number]['id']
const STORAGE_KEY = 'sdp800-pressure-runs'
const RUN_MS = 30_000
const WINDOW_MS = 10_000

type SerialPortLike = {
  open: (options: { baudRate: number }) => Promise<void>
  close: () => Promise<void>
  readable: ReadableStream<Uint8Array> | null
}

type SerialController = {
  getPorts: () => Promise<SerialPortLike[]>
  requestPort: () => Promise<SerialPortLike>
}

type BreathCharacteristic = {
  startNotifications: () => Promise<unknown>
  stopNotifications: () => Promise<unknown>
  addEventListener: (type: string, listener: (event: Event) => void) => void
  removeEventListener: (type: string, listener: (event: Event) => void) => void
}

type BluetoothController = {
  requestDevice: (options: { filters: { name: string }[]; optionalServices: string[] }) => Promise<{
    gatt?: {
      connect: () => Promise<{
        getPrimaryService: (uuid: string) => Promise<{ getCharacteristic: (uuid: string) => Promise<BreathCharacteristic> }>
      }>
      disconnect: () => void
    } | null
    addEventListener: (type: string, listener: () => void) => void
  }>
}

type Direction = 'positive' | 'negative'
type Purpose = 'calibrate' | 'verify'

type SavedRun = {
  id: number
  sensorLabel: string
  flow: number
  savedAt: string
  count: number
  meanPa: number
  stdPa: number
  samples: PressureSample[]
  role?: 'fit' | 'check'
  pace?: Pace
  baselinePa?: number
  auto?: boolean
  sensorCode?: string
  osr?: string
  direction?: Direction
  purpose?: Purpose
  complete?: boolean
  minPa?: number
  maxPa?: number
  tempC?: number | null
  hz?: number
  driftPa?: number
}

function format(value: number | null | undefined, digits: number) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  return value.toFixed(digits)
}

function formatPercent(value: number | null | undefined) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  return `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`
}

function summarize(samples: PressureSample[]) {
  if (!samples.length) return null
  let sum = 0
  for (const sample of samples) sum += sample.pressurePa
  const meanPa = sum / samples.length
  let square = 0
  for (const sample of samples) {
    const delta = sample.pressurePa - meanPa
    square += delta * delta
  }
  return { meanPa, stdPa: Math.sqrt(square / samples.length), count: samples.length }
}

function loadRuns(): SavedRun[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]') as SavedRun[]
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function downloadCsv(runs: SavedRun[]) {
  const lines = [['传感器', '流速', '静止噪声', '时间s', '压强Pa', '温度C'].join(',')]
  for (const run of runs) {
    const origin = run.samples[0]?.t ?? 0
    const noise = run.flow === 0 ? '是' : '否'
    for (const sample of run.samples) {
      lines.push([
        run.sensorLabel,
        String(run.pace ? syringeFlow(run.samples, run.flow) : run.flow),
        noise,
        ((sample.t - origin) / 1000).toFixed(3),
        sample.pressurePa.toFixed(3),
        sample.tempC === null ? '' : sample.tempC.toFixed(2),
      ].join(','))
    }
  }
  if (lines.length === 1) return
  const blob = new Blob([`\uFEFF${lines.join('\n')}`], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `sdp800-${new Date().toISOString().replace(/[:T]/g, '').slice(0, 15)}.csv`
  link.click()
  URL.revokeObjectURL(url)
}

type GeneratedRow = {
  id: number
  flow: number
  meanPa: number
  solvedFlow: number | null
  errorPercent: number | null
  current: boolean
  source: 'calibrate' | 'verify'
}

type GeneratedView = {
  fit: PressureFit | null
  scores: ModelScore[]
  selected: ModelKind | null
  flowPoints: FitPoint[]
  rest: FitPoint | null
  noisePa: number | null
  latestId: number | null
  heldOut: boolean
  note: string
  rows: GeneratedRow[]
  kind: 'points' | 'syringe'
  sensorLabel: string
  direction: Direction
}

type ZeroReport = {
  mean: number
  sd: number
  peak: number
  drift: number
  hz: number
  count: number
  seconds: number
  tempC: number | null
}

type Verification = {
  id: number
  flow: number
  meanPa: number
  solvedFlow: number | null
  errorPercent: number | null
  onLine: boolean
  allowance: number | null
  note: string
}

function isComplete(run: SavedRun) {
  return run.complete !== false
}

function isVerify(run: SavedRun) {
  return run.purpose === 'verify' || run.role === 'check'
}

function signedFlow(run: SavedRun) {
  if (run.flow === 0) return 0
  return (run.direction ?? 'positive') === 'negative' ? -Math.abs(run.flow) : Math.abs(run.flow)
}

function toPoint(run: SavedRun): FitPoint {
  return { id: run.id, flow: signedFlow(run), meanPa: run.meanPa, stdPa: run.stdPa }
}

function rowsFrom(fit: PressureFit | null, runs: SavedRun[], latestId: number | null): GeneratedRow[] {
  return runs.map((run) => {
    const flow = signedFlow(run)
    const solvedFlow = fit ? flowFromPressure(fit, run.meanPa) : null
    return {
      id: run.id,
      flow,
      meanPa: run.meanPa,
      solvedFlow,
      errorPercent: solvedFlow === null ? null : flowErrorPercent(flow, solvedFlow),
      current: run.id === latestId,
      source: isVerify(run) ? 'verify' : 'calibrate',
    }
  })
}

function buildGenerated(runs: SavedRun[], latestId: number | null, sensorLabel: string, direction: Direction): GeneratedView {
  const scoped = runs.filter((run) => run.sensorLabel === sensorLabel && (run.direction ?? 'positive') === direction && !run.pace && isComplete(run))
  const restRuns = scoped.filter((run) => run.flow === 0)
  const flowRuns = scoped.filter((run) => run.flow !== 0)
  const calibrateRuns = flowRuns.filter((run) => !isVerify(run))
  const verifyRuns = flowRuns.filter((run) => isVerify(run))
  const latestRest = restRuns.length ? restRuns[restRuns.length - 1] : null
  const restMean = latestRest ? latestRest.meanPa : null
  const noisePa = latestRest ? latestRest.stdPa : null
  const fitPoints = calibrateRuns.map(toPoint)
  const verifyPoints = verifyRuns.map(toPoint)
  const scores = compareModels(fitPoints, verifyPoints, restMean)
  for (const score of scores) score.fit.noisePa = noisePa
  const best = pickBest(scores)
  const fit = best?.fit ?? null
  const flowPoints = flowRuns.map(toPoint)
  const note = [
    restMean === null ? '还没有这个方向的零点，零点没有锁死。' : `零点锁定为最近一次静止 ${restMean.toFixed(3)} Pa，不参与自由拟合。`,
    verifyRuns.length ? `标定 ${calibrateRuns.length} 点，独立验证 ${verifyRuns.length} 点。` : `标定 ${calibrateRuns.length} 点。把用途改成验证后再采，才会有独立误差。`,
    best ? `当前比较后选用${best.label}。` : '点还不够，没有拟合出模型。',
  ].join('')
  return {
    fit,
    scores,
    selected: best?.kind ?? null,
    flowPoints,
    rest: restMean === null ? null : { id: latestRest?.id ?? 0, flow: 0, meanPa: restMean, stdPa: noisePa ?? 0 },
    noisePa,
    latestId,
    heldOut: verifyRuns.length > 0,
    note,
    rows: rowsFrom(fit, flowRuns, latestId),
    kind: 'points',
    sensorLabel,
    direction,
  }
}

function drawFit(
  canvas: HTMLCanvasElement,
  fit: PressureFit | null,
  points: FitPoint[],
  rest: FitPoint | null,
  highlightIds: number[],
  extras: FitPoint[],
) {
  const context = canvas.getContext('2d')
  if (!context) return
  const width = canvas.clientWidth
  const height = canvas.clientHeight
  const pixelRatio = window.devicePixelRatio || 1
  canvas.width = Math.floor(width * pixelRatio)
  canvas.height = Math.floor(height * pixelRatio)
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
  context.clearRect(0, 0, width, height)
  context.fillStyle = '#fff'
  context.fillRect(0, 0, width, height)
  context.strokeStyle = '#e7ebe9'
  context.strokeRect(0.5, 0.5, width - 1, height - 1)

  const plotted = rest ? [rest, ...points] : points.slice()
  for (const extra of extras) {
    if (!plotted.some((point) => point.id === extra.id)) plotted.push(extra)
  }
  if (!plotted.length && !fit) return
  let minPressure = Math.min(0, ...plotted.map((point) => point.meanPa))
  let maxPressure = Math.max(0, ...plotted.map((point) => point.meanPa))
  if (maxPressure - minPressure < 0.5) {
    minPressure -= 0.25
    maxPressure += 0.25
  }
  minPressure = minPressure < 0 ? minPressure * 1.12 : minPressure
  maxPressure = maxPressure > 0 ? maxPressure * 1.12 : maxPressure
  let minFlow = Math.min(0, ...plotted.map((point) => point.flow))
  let maxFlow = Math.max(0, ...plotted.map((point) => point.flow), 1)
  if (fit) {
    for (const pressure of [minPressure, maxPressure]) {
      const solved = flowFromPressure(fit, pressure)
      if (solved !== null) {
        minFlow = Math.min(minFlow, solved)
        maxFlow = Math.max(maxFlow, solved)
      }
    }
  }
  if (maxFlow - minFlow < 1) maxFlow = minFlow + 1
  minFlow = minFlow < 0 ? minFlow * 1.08 : minFlow
  maxFlow *= maxFlow > 0 ? 1.08 : 1
  const left = 46
  const bottom = 32
  const xOf = (pressure: number) => left + ((pressure - minPressure) / (maxPressure - minPressure)) * (width - left - 14)
  const yOf = (flow: number) => height - bottom - ((flow - minFlow) / (maxFlow - minFlow)) * (height - bottom - 16)

  context.strokeStyle = '#d8dfdd'
  context.beginPath()
  context.moveTo(left, yOf(0))
  context.lineTo(width - 12, yOf(0))
  context.moveTo(xOf(0), 12)
  context.lineTo(xOf(0), height - bottom)
  context.stroke()
  context.fillStyle = '#74807d'
  context.font = '11px sans-serif'
  context.textAlign = 'left'
  context.fillText('流速', left, 14)
  context.textAlign = 'right'
  context.fillText('压强 Pa', width - 12, height - 8)

  if (fit) {
    context.strokeStyle = '#16806e'
    context.lineWidth = 1.8
    context.beginPath()
    let started = false
    for (let step = 0; step <= 80; step += 1) {
      const pressure = minPressure + ((maxPressure - minPressure) * step) / 80
      const flow = flowFromPressure(fit, pressure)
      if (flow === null) {
        started = false
        continue
      }
      const x = xOf(pressure)
      const y = yOf(flow)
      if (!started) context.moveTo(x, y)
      else context.lineTo(x, y)
      started = true
    }
    context.stroke()
  }

  for (const point of plotted) {
    const x = xOf(point.meanPa)
    const y = yOf(point.flow)
    const marked = highlightIds.includes(point.id)
    const solved = fit ? flowFromPressure(fit, point.meanPa) : null
    if (fit && point.flow !== 0 && marked && solved !== null) {
      context.strokeStyle = '#df7854'
      context.setLineDash([3, 3])
      context.beginPath()
      context.moveTo(x, y)
      context.lineTo(x, yOf(solved))
      context.stroke()
      context.setLineDash([])
    }
    context.beginPath()
    context.fillStyle = marked ? '#df7854' : point.flow === 0 ? '#74807d' : '#16806e'
    context.arc(x, y, marked ? 6 : 4, 0, Math.PI * 2)
    context.fill()
  }
}

const PACE_COLOR: Record<Pace, string> = {
  slow: '#16806e',
  medium: '#3d7ea6',
  fast: '#df7854',
}

function syringeSeconds(samples: PressureSample[]) {
  if (samples.length < 2) return 0
  return Math.max(0, (samples[samples.length - 1].t - samples[0].t) / 1000)
}

function syringeFlow(samples: PressureSample[], fallback = 0) {
  const seconds = syringeSeconds(samples)
  return seconds > 0 ? (SYRINGE_LITERS / seconds) * 60 : fallback
}

function volumeSeries(run: SavedRun, fit: PressureFit | null) {
  const origin = run.samples[0]?.t ?? 0
  const seconds = syringeSeconds(run.samples)
  const flow = syringeFlow(run.samples, run.flow)
  if (fit && run.samples.length > 1) {
    return run.samples.map((sample) => ({
      t: Math.max(0, (sample.t - origin) / 1000),
      q: flowFromPressure(fit, sample.pressurePa) ?? 0,
    }))
  }
  return [
    { t: 0, q: flow },
    { t: seconds, q: flow },
  ]
}

function drawVolume(canvas: HTMLCanvasElement, strokes: SavedRun[], fit: PressureFit | null) {
  const context = canvas.getContext('2d')
  if (!context) return
  const width = canvas.clientWidth
  const height = canvas.clientHeight
  if (width < 10 || height < 10) return
  const pixelRatio = window.devicePixelRatio || 1
  canvas.width = Math.floor(width * pixelRatio)
  canvas.height = Math.floor(height * pixelRatio)
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
  context.clearRect(0, 0, width, height)
  context.fillStyle = '#fff'
  context.fillRect(0, 0, width, height)
  const series = strokes.map((run) => ({
    pace: run.pace,
    points: volumeSeries(run, fit),
  }))
  const maxTime = Math.max(1, ...series.flatMap((item) => item.points.map((point) => point.t))) * 1.08
  const maxFlow = Math.max(1, ...series.flatMap((item) => item.points.map((point) => point.q))) * 1.22
  const left = 46
  const bottom = 28
  const xOf = (time: number) => left + (time / maxTime) * (width - left - 12)
  const yOf = (flow: number) => height - bottom - (flow / maxFlow) * (height - bottom - 16)
  context.strokeStyle = '#d8dfdd'
  context.beginPath()
  context.moveTo(left, yOf(0))
  context.lineTo(width - 10, yOf(0))
  context.moveTo(xOf(0), 12)
  context.lineTo(xOf(0), height - bottom)
  context.stroke()
  context.fillStyle = '#74807d'
  context.font = '11px sans-serif'
  context.textAlign = 'left'
  context.fillText('流速 L/min', left, 14)
  context.textAlign = 'right'
  context.fillText('时间 s', width - 10, height - 8)
  for (const item of series) {
    const color = item.pace ? PACE_COLOR[item.pace] : '#16806e'
    const points = item.points
    if (points.length < 2) continue
    context.beginPath()
    context.moveTo(xOf(points[0].t), yOf(0))
    for (const point of points) context.lineTo(xOf(point.t), yOf(point.q))
    context.lineTo(xOf(points[points.length - 1].t), yOf(0))
    context.closePath()
    context.globalAlpha = 0.22
    context.fillStyle = color
    context.fill()
    context.globalAlpha = 1
    context.beginPath()
    points.forEach((point, index) => {
      const x = xOf(point.t)
      const y = yOf(point.q)
      if (index === 0) context.moveTo(x, y)
      else context.lineTo(x, y)
    })
    context.strokeStyle = color
    context.lineWidth = 1.8
    context.stroke()
    const end = points[points.length - 1]
    const label = `${PACES.find((pace) => pace.id === item.pace)?.label ?? ''} ${end.t.toFixed(end.t < 10 ? 1 : 0)} 秒`
    context.fillStyle = color
    context.textAlign = 'left'
    context.fillText(label, xOf(Math.min(end.t * 0.45, maxTime * 0.72)), yOf(points[Math.floor(points.length / 2)].q) - 6)
  }
}

function drawError(canvas: HTMLCanvasElement, rows: GeneratedRow[], limits: FlowLimits) {
  const context = canvas.getContext('2d')
  if (!context) return
  const width = canvas.clientWidth
  const height = canvas.clientHeight
  if (width < 10 || height < 10) return
  const pixelRatio = window.devicePixelRatio || 1
  canvas.width = Math.floor(width * pixelRatio)
  canvas.height = Math.floor(height * pixelRatio)
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
  context.clearRect(0, 0, width, height)
  context.fillStyle = '#fff'
  context.fillRect(0, 0, width, height)
  const points = rows.filter((row) => row.errorPercent !== null && row.flow !== 0)
  if (!points.length) return
  const minFlow = Math.min(...points.map((row) => row.flow), 0)
  const maxFlow = Math.max(...points.map((row) => row.flow), 1)
  const span = Math.max(1, maxFlow - minFlow)
  let maxError = Math.max(limits.relativePercent, ...points.map((row) => Math.abs(row.errorPercent ?? 0))) * 1.25
  const left = 42
  const bottom = 28
  const xOf = (flow: number) => left + ((flow - minFlow) / span) * (width - left - 12)
  const yOf = (error: number) => height / 2 - (error / maxError) * (height / 2 - 16)
  context.strokeStyle = '#d8dfdd'
  context.beginPath()
  context.moveTo(left, yOf(0))
  context.lineTo(width - 10, yOf(0))
  context.moveTo(xOf(0), 12)
  context.lineTo(xOf(0), height - bottom)
  context.stroke()
  context.strokeStyle = '#df7854'
  context.setLineDash([4, 4])
  context.beginPath()
  for (let step = 0; step <= 40; step += 1) {
    const flow = minFlow + (span * step) / 40
    if (flow === 0) continue
    const allowance = flowAllowance(flow, limits) / Math.abs(flow) * 100
    const x = xOf(flow)
    if (step === 0) context.moveTo(x, yOf(allowance))
    else context.lineTo(x, yOf(allowance))
  }
  context.stroke()
  context.beginPath()
  for (let step = 0; step <= 40; step += 1) {
    const flow = minFlow + (span * step) / 40
    if (flow === 0) continue
    const allowance = flowAllowance(flow, limits) / Math.abs(flow) * 100
    const x = xOf(flow)
    if (step === 0) context.moveTo(x, yOf(-allowance))
    else context.lineTo(x, yOf(-allowance))
  }
  context.stroke()
  context.setLineDash([])
  context.fillStyle = '#74807d'
  context.font = '11px sans-serif'
  context.textAlign = 'left'
  context.fillText('误差 %', left, 14)
  context.textAlign = 'right'
  context.fillText('实际流速', width - 10, height - 8)
  for (const row of points) {
    context.beginPath()
    context.fillStyle = row.source === 'verify' ? '#df7854' : '#16806e'
    context.arc(xOf(row.flow), yOf(row.errorPercent ?? 0), 4, 0, Math.PI * 2)
    context.fill()
  }
}

function drawCumulative(canvas: HTMLCanvasElement, strokes: { pace?: Pace; series: { t: number; ml: number }[] }[]) {
  const context = canvas.getContext('2d')
  if (!context) return
  const width = canvas.clientWidth
  const height = canvas.clientHeight
  if (width < 10 || height < 10) return
  const pixelRatio = window.devicePixelRatio || 1
  canvas.width = Math.floor(width * pixelRatio)
  canvas.height = Math.floor(height * pixelRatio)
  context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
  context.clearRect(0, 0, width, height)
  context.fillStyle = '#fff'
  context.fillRect(0, 0, width, height)
  const maxTime = Math.max(1, ...strokes.flatMap((item) => item.series.map((point) => point.t))) * 1.05
  const maxMl = Math.max(SYRINGE_ML * 1.25, ...strokes.flatMap((item) => item.series.map((point) => point.ml)))
  const left = 46
  const bottom = 28
  const xOf = (time: number) => left + (time / maxTime) * (width - left - 12)
  const yOf = (ml: number) => height - bottom - (ml / maxMl) * (height - bottom - 16)
  context.strokeStyle = '#d8dfdd'
  context.beginPath()
  context.moveTo(left, yOf(0))
  context.lineTo(width - 10, yOf(0))
  context.moveTo(xOf(0), 12)
  context.lineTo(xOf(0), height - bottom)
  context.stroke()
  context.strokeStyle = '#df7854'
  context.setLineDash([4, 4])
  context.beginPath()
  context.moveTo(left, yOf(SYRINGE_ML))
  context.lineTo(width - 10, yOf(SYRINGE_ML))
  context.stroke()
  context.setLineDash([])
  context.fillStyle = '#74807d'
  context.font = '11px sans-serif'
  context.textAlign = 'left'
  context.fillText('体积 ml', left, 14)
  context.textAlign = 'right'
  context.fillText('时间 s', width - 10, height - 8)
  for (const item of strokes) {
    if (item.series.length < 2) continue
    context.beginPath()
    item.series.forEach((point, index) => {
      const x = xOf(point.t)
      const y = yOf(point.ml)
      if (index === 0) context.moveTo(x, y)
      else context.lineTo(x, y)
    })
    context.strokeStyle = item.pace ? PACE_COLOR[item.pace] : '#16806e'
    context.lineWidth = 1.8
    context.stroke()
  }
}

function sampleStats(samples: PressureSample[]) {
  const summary = summarize(samples)
  if (!summary) return null
  let minPa = samples[0].pressurePa
  let maxPa = samples[0].pressurePa
  let tempSum = 0
  let tempCount = 0
  for (const sample of samples) {
    minPa = Math.min(minPa, sample.pressurePa)
    maxPa = Math.max(maxPa, sample.pressurePa)
    if (sample.tempC !== null && Number.isFinite(sample.tempC)) {
      tempSum += sample.tempC
      tempCount += 1
    }
  }
  const seconds = syringeSeconds(samples)
  const driftPa = samples.length > 8
    ? samples.slice(Math.floor(samples.length * 0.8)).reduce((sum, sample) => sum + sample.pressurePa, 0) / Math.max(1, samples.length - Math.floor(samples.length * 0.8))
      - samples.slice(0, Math.ceil(samples.length * 0.2)).reduce((sum, sample) => sum + sample.pressurePa, 0) / Math.max(1, Math.ceil(samples.length * 0.2))
    : 0
  return {
    ...summary,
    minPa,
    maxPa,
    tempC: tempCount ? tempSum / tempCount : null,
    hz: seconds > 0 ? (samples.length - 1) / seconds : 0,
    driftPa,
  }
}

export function SensorComparePage() {
  const liveSamplesRef = useRef<PressureSample[]>([])
  const captureRef = useRef<PressureSample[]>([])
  const captureFlowRef = useRef(0)
  const capturingRef = useRef(false)
  const strokePaceRef = useRef<Pace | null>(null)
  const strokeBaselineRef = useRef(0)
  const zeroRef = useRef<number | null>(null)
  const zeroNoiseRef = useRef(0)
  const armedRef = useRef(false)
  const pushingRef = useRef(false)
  const settleRef = useRef<number | null>(null)
  const startHoldRef = useRef<number | null>(null)
  const autoSamplesRef = useRef<PressureSample[]>([])
  const zeroUntilRef = useRef<number | null>(null)
  const zeroSamplesRef = useRef<PressureSample[]>([])
  const onAutoSampleRef = useRef<(sample: PressureSample) => void>(() => {})
  const serialOpenRef = useRef(false)
  const bleOpenRef = useRef(false)
  const closeSerialRef = useRef<() => void>(() => {})
  const closeBleRef = useRef<() => void>(() => {})
  const laneLiveRef = useRef(emptyLanes())
  const laneCaptureRef = useRef(emptyLanes())
  const laneZeroRef = useRef(emptyLanes())
  const finishRef = useRef<(fromTimer: boolean) => void>(() => {})
  const timerRef = useRef<number | null>(null)
  const liveCanvasRef = useRef<HTMLCanvasElement>(null)
  const fitCanvasRef = useRef<HTMLCanvasElement>(null)
  const errorCanvasRef = useRef<HTMLCanvasElement>(null)
  const volumeCanvasRef = useRef<HTMLCanvasElement>(null)
  const cumulativeCanvasRef = useRef<HTMLCanvasElement>(null)
  const nextId = useRef(1)
  const rxBytesRef = useRef(0)
  const lastRawRef = useRef('')

  const [sensorId, setSensorId] = useState<Lane>('serial')
  const [serialOn, setSerialOn] = useState(false)
  const [bleOn, setBleOn] = useState(false)
  const [sensorCode, setSensorCode] = useState('')
  const [osr, setOsr] = useState('')
  const [direction, setDirection] = useState<Direction>('positive')
  const [purpose, setPurpose] = useState<Purpose>('calibrate')
  const [limits, setLimits] = useState<FlowLimits>(DEFAULT_LIMITS)
  const [flowText, setFlowText] = useState('')
  const [connected, setConnected] = useState(false)
  const [listening, setListening] = useState(false)
  const [strokePace, setStrokePace] = useState<Pace | null>(null)
  const [selectedPace, setSelectedPace] = useState<Pace>('medium')
  const [zeroPa, setZeroPa] = useState<number | null>(null)
  const [zeroReport, setZeroReport] = useState<ZeroReport | null>(null)
  const [autoPhase, setAutoPhase] = useState<'idle' | 'armed' | 'pushing' | 'confirm' | 'zero'>('idle')
  const [pendingStroke, setPendingStroke] = useState<{ samples: PressureSample[]; pace: Pace; zero: number } | null>(null)
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [runs, setRuns] = useState<SavedRun[]>([])
  const [latestId, setLatestId] = useState<number | null>(null)
  const [live, setLive] = useState<PressureSample[]>([])
  const [serialLive, setSerialLive] = useState<PressureSample[]>([])
  const [asmLive, setAsmLive] = useState<PressureSample[]>([])
  const [hbpLive, setHbpLive] = useState<PressureSample[]>([])
  const [generated, setGenerated] = useState<GeneratedView | null>(null)
  const [verifications, setVerifications] = useState<Verification[]>([])
  const [rxBytes, setRxBytes] = useState(0)
  const [lastRaw, setLastRaw] = useState('')
  const metaRef = useRef({ sensorId, sensorCode, osr, direction, purpose })
  metaRef.current = { sensorId, sensorCode, osr, direction, purpose }
  const limitsRef = useRef(limits)
  limitsRef.current = limits

  useEffect(() => {
    const stored = loadRuns()
    nextId.current = stored.reduce((max, run) => Math.max(max, run.id), 0) + 1
    setRuns(stored)
    setLatestId(stored.length ? stored[stored.length - 1].id : null)
  }, [])

  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = performance.now()
      setLive(laneLiveRef.current[metaRef.current.sensorId].slice())
      setSerialLive(laneLiveRef.current.serial.slice())
      setAsmLive(laneLiveRef.current.asm.slice())
      setHbpLive(laneLiveRef.current.hbp.slice())
      setRxBytes(rxBytesRef.current)
      setLastRaw(lastRawRef.current)
      if (zeroUntilRef.current !== null) setSecondsLeft(Math.max(0, Math.ceil((zeroUntilRef.current - now) / 1000)))
      const canvas = liveCanvasRef.current
      if (!canvas) return
      const series = [
        { color: '#16806e', points: samplesInWindow(laneLiveRef.current.serial, now, WINDOW_MS) },
        { color: '#2f6fde', points: samplesInWindow(laneLiveRef.current.asm, now, WINDOW_MS) },
        { color: '#c47b2b', points: samplesInWindow(laneLiveRef.current.hbp, now, WINDOW_MS) },
      ]
      const context = canvas.getContext('2d')
      if (!context) return
      const width = canvas.clientWidth
      const height = canvas.clientHeight
      const pixelRatio = window.devicePixelRatio || 1
      canvas.width = Math.floor(width * pixelRatio)
      canvas.height = Math.floor(height * pixelRatio)
      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0)
      context.clearRect(0, 0, width, height)
      context.strokeStyle = '#e7ebe9'
      context.strokeRect(0.5, 0.5, width - 1, height - 1)
      const values = series.flatMap((item) => item.points.map((sample) => sample.pressurePa))
      if (values.length < 2) return
      let min = Math.min(...values, 0)
      let max = Math.max(...values, 0)
      if (max - min < 0.2) {
        min -= 0.1
        max += 0.1
      }
      const xOf = (t: number) => ((t - (now - WINDOW_MS)) / WINDOW_MS) * (width - 16) + 8
      const yOf = (y: number) => height - 8 - ((y - min) / (max - min)) * (height - 16)
      for (const item of series) {
        if (item.points.length < 2) continue
        context.strokeStyle = item.color
        context.lineWidth = 1.6
        context.beginPath()
        item.points.forEach((sample, index) => {
          const x = xOf(sample.t)
          const y = yOf(sample.pressurePa)
          if (index === 0) context.moveTo(x, y)
          else context.lineTo(x, y)
        })
        context.stroke()
      }
    }, 200)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => () => {
    if (timerRef.current) window.clearInterval(timerRef.current)
    closeSerialRef.current()
    closeBleRef.current()
  }, [])

  function persist(next: SavedRun[]) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    setRuns(next)
  }

  function removeRun(id: number) {
    const next = runs.filter((run) => run.id !== id)
    persist(next)
    setLatestId((current) => (current === id ? (next.length ? next[next.length - 1].id : null) : current))
    setVerifications((current) => current.filter((item) => item.id !== id))
    setGenerated((current) => {
      if (!current) return current
      const used = current.rows.some((row) => row.id === id) || current.flowPoints.some((point) => point.id === id)
      return used ? null : current
    })
  }

  function finish(fromTimer: boolean) {
    if (!capturingRef.current) return
    capturingRef.current = false
    if (timerRef.current) window.clearInterval(timerRef.current)
    timerRef.current = null
    setListening(false)
    setSecondsLeft(null)
    const meta = metaRef.current
    const saved: SavedRun[] = []
    for (const lane of LANES) {
      const samples = laneCaptureRef.current[lane].slice()
      laneCaptureRef.current[lane] = []
      const usable = fromTimer && samples.length > 1
        ? samples.filter((sample) => sample.t >= samples[0].t + SETTLE_MS)
        : samples
      const summary = sampleStats(usable.length >= 5 ? usable : samples)
      if (!summary) continue
      saved.push({
        id: nextId.current,
        sensorLabel: RECORD_LABEL[lane],
        sensorCode: meta.sensorCode,
        osr: meta.osr,
        direction: meta.direction,
        purpose: meta.purpose,
        role: meta.purpose === 'verify' ? 'check' : 'fit',
        complete: fromTimer,
        flow: captureFlowRef.current,
        savedAt: new Date().toISOString(),
        count: summary.count,
        meanPa: summary.meanPa,
        stdPa: summary.stdPa,
        minPa: summary.minPa,
        maxPa: summary.maxPa,
        tempC: summary.tempC,
        hz: summary.hz,
        samples,
      })
      nextId.current += 1
    }
    captureRef.current = []
    if (!saved.length) {
      if (fromTimer) setError('这 30 秒没有读到压强')
      return
    }
    persist([...loadRuns().filter((item) => !saved.some((run) => run.id === item.id)), ...saved])
    setLatestId(saved[saved.length - 1].id)
    setError(fromTimer ? '' : '上一段不足 30 秒，已标成未完成，不参与拟合')
  }

  finishRef.current = finish

  function beginCapture(flow: number) {
    captureFlowRef.current = flow
    captureRef.current = []
    laneCaptureRef.current = emptyLanes()
    capturingRef.current = true
    setListening(true)
    setSecondsLeft(30)
    const started = performance.now()
    if (timerRef.current) window.clearInterval(timerRef.current)
    timerRef.current = window.setInterval(() => {
      const left = RUN_MS - (performance.now() - started)
      if (left <= 0) finishRef.current(true)
      else setSecondsLeft(Math.ceil(left / 1000))
    }, 200)
  }

  function viewLane(): Lane {
    return metaRef.current.sensorId
  }

  function acceptSample(lane: Lane, pressurePa: number, tempC: number | null) {
    const sample = { t: performance.now(), pressurePa, tempC }
    const cutoff = sample.t - 60_000
    const live = laneLiveRef.current[lane]
    live.push(sample)
    if (live.length > 4000) laneLiveRef.current[lane] = live.filter((item) => item.t >= cutoff)
    if (capturingRef.current) laneCaptureRef.current[lane].push(sample)
    if (zeroUntilRef.current !== null) laneZeroRef.current[lane].push(sample)
    if (lane === viewLane()) {
      liveSamplesRef.current = laneLiveRef.current[lane]
      captureRef.current = laneCaptureRef.current[lane]
      onAutoSampleRef.current(sample)
    }
  }

  async function ensureSelected() {
    if (metaRef.current.sensorId === 'serial') await ensureSerial()
    else await ensureBle()
  }

  async function ensureBle() {
    if (bleOpenRef.current) return
    const bluetooth = (navigator as Navigator & { bluetooth?: BluetoothController }).bluetooth
    if (!bluetooth) throw new Error('这个浏览器没有 Web Bluetooth，请用 Chrome 打开')
    const device = await bluetooth.requestDevice({
      filters: [{ name: 'BreathTrainer' }],
      optionalServices: [BREATH_SERVICE],
    })
    const gatt = device.gatt
    if (!gatt) throw new Error('BreathTrainer 没有打开 GATT')
    const server = await gatt.connect()
    const service = await server.getPrimaryService(BREATH_SERVICE)
    const characteristic = await service.getCharacteristic(BREATH_NOTIFY)
    const onValue = (event: Event) => {
      const view = (event.target as { value?: DataView } | null)?.value
      if (!view || !bleOpenRef.current) return
      const bytes = new Uint8Array(view.byteLength)
      for (let index = 0; index < view.byteLength; index += 1) bytes[index] = view.getUint8(index)
      rxBytesRef.current += bytes.length
      const parsed = parseBreathNotify(bytes)
      if (!parsed) {
        lastRawRef.current = Array.from(bytes.slice(0, 16), (byte) => byte.toString(16).padStart(2, '0')).join(' ')
        return
      }
      lastRawRef.current = `ASM ${parsed.asmPa.toFixed(3)} Pa · HBP ${parsed.hbpPa.toFixed(3)} Pa`
      acceptSample('asm', parsed.asmPa, null)
      acceptSample('hbp', parsed.hbpPa, null)
    }
    characteristic.addEventListener('characteristicvaluechanged', onValue)
    bleOpenRef.current = true
    await characteristic.startNotifications()
    setBleOn(true)
    setConnected(true)
    const stop = () => {
      bleOpenRef.current = false
      characteristic.removeEventListener('characteristicvaluechanged', onValue)
      characteristic.stopNotifications().catch(() => {})
      gatt.disconnect()
      closeBleRef.current = () => {}
      setBleOn(false)
    }
    closeBleRef.current = stop
    device.addEventListener('gattserverdisconnected', () => {
      if (!bleOpenRef.current) return
      stop()
      if (metaRef.current.sensorId !== 'serial' && (capturingRef.current || armedRef.current || pushingRef.current)) {
        if (timerRef.current) window.clearInterval(timerRef.current)
        timerRef.current = null
        setListening(false)
        setSecondsLeft(null)
        strokePaceRef.current = null
        setStrokePace(null)
        armedRef.current = false
        pushingRef.current = false
        setAutoPhase('idle')
      }
      setError('蓝牙断开了')
    })
  }

  async function ensureSerial() {
    if (serialOpenRef.current) return
    const serial = (navigator as Navigator & { serial?: SerialController }).serial
    if (!serial) throw new Error('这个浏览器没有 Web Serial，请用 Chrome 打开')
    const granted = await serial.getPorts()
    const port = granted[0] ?? await serial.requestPort()
    if (!port.readable) await port.open({ baudRate: 115200 })
    const reader = port.readable?.getReader()
    if (!reader) throw new Error('串口没有可读数据')
    serialOpenRef.current = true
    setSerialOn(true)
    setConnected(true)
    closeSerialRef.current = () => {
      serialOpenRef.current = false
      reader.cancel().catch(() => {})
      port.close().catch(() => {})
      closeSerialRef.current = () => {}
      setSerialOn(false)
    }
    const decoder = new TextDecoder()
    let pending = ''
    const binary: number[] = []
    void (async () => {
      try {
        while (serialOpenRef.current) {
          const { value, done } = await reader.read()
          if (done || !serialOpenRef.current) break
          if (!value) continue
          rxBytesRef.current += value.length
          for (const byte of value) binary.push(byte)
          if (binary.length > 8000) binary.splice(0, binary.length - 4000)
          for (const packet of takePackets(binary)) {
            const parsed = samplesFromPacket(packet)
            if (parsed) acceptSample('serial', parsed.pressurePa, parsed.tempC)
          }
          pending += decoder.decode(value, { stream: true })
          if (pending.length > 4000) pending = pending.slice(-2000)
          let newline = pending.indexOf('\n')
          while (newline >= 0) {
            const line = pending.slice(0, newline).replace(/\r$/, '')
            pending = pending.slice(newline + 1)
            const parsed = parsePressureLine(line)
            if (line.trim()) lastRawRef.current = line.trim().slice(0, 80)
            if (parsed) acceptSample('serial', parsed.pressurePa, parsed.tempC)
            newline = pending.indexOf('\n')
          }
          const tail = pending.replace(/[^\x20-\x7e]/g, '').trim()
          if (tail) lastRawRef.current = tail.slice(-80)
        }
        if (serialOpenRef.current) {
          serialOpenRef.current = false
          setSerialOn(false)
          if (metaRef.current.sensorId === 'serial') {
            capturingRef.current = false
            if (timerRef.current) window.clearInterval(timerRef.current)
            timerRef.current = null
            setListening(false)
            setSecondsLeft(null)
            strokePaceRef.current = null
            setStrokePace(null)
            armedRef.current = false
            pushingRef.current = false
            setAutoPhase('idle')
          }
          setError('串口断开了')
        }
      } catch (reason) {
        if (!serialOpenRef.current) return
        serialOpenRef.current = false
        setSerialOn(false)
        if (metaRef.current.sensorId === 'serial') {
          capturingRef.current = false
          if (timerRef.current) window.clearInterval(timerRef.current)
          timerRef.current = null
          setListening(false)
          setSecondsLeft(null)
          strokePaceRef.current = null
          setStrokePace(null)
          armedRef.current = false
          pushingRef.current = false
          setAutoPhase('idle')
        }
        setError(reason instanceof Error ? reason.message : '串口断开了')
      }
    })()
  }

  function saveRun(run: SavedRun) {
    nextId.current += 1
    const next = [...loadRuns().filter((item) => item.id !== run.id), run]
    persist(next)
    setLatestId(run.id)
    setError('')
  }

  function runMeta(samples: PressureSample[], flow: number, extra: Partial<SavedRun>): SavedRun | null {
    const summary = sampleStats(samples)
    if (!summary) return null
    const meta = metaRef.current
    return {
      id: nextId.current,
      sensorLabel: extra.sensorLabel ?? RECORD_LABEL[meta.sensorId],
      sensorCode: meta.sensorCode,
      osr: meta.osr,
      direction: meta.direction,
      purpose: meta.purpose,
      role: meta.purpose === 'verify' ? 'check' : 'fit',
      complete: true,
      flow,
      savedAt: new Date().toISOString(),
      count: summary.count,
      meanPa: summary.meanPa,
      stdPa: summary.stdPa,
      minPa: summary.minPa,
      maxPa: summary.maxPa,
      tempC: summary.tempC,
      hz: summary.hz,
      samples,
      ...extra,
    }
  }

  function savePending() {
    if (!pendingStroke) return
    const active = activeStroke(pendingStroke.samples, pendingStroke.zero)
    if (!active) {
      setError('没有检测到完整推动，请重测')
      return
    }
    const seconds = syringeSeconds(active)
    if (seconds <= 0) {
      setError('没有检测到完整推动，请重测')
      return
    }
    const flow = (SYRINGE_LITERS / seconds) * 60
    const selected = viewLane()
    const run = runMeta(active, flow, {
      pace: pendingStroke.pace,
      auto: true,
      baselinePa: pendingStroke.zero,
      sensorLabel: RECORD_LABEL[selected],
    })
    if (!run) return
    saveRun(run)
    const start = active[0].t
    const end = active[active.length - 1].t
    for (const lane of LANES) {
      if (lane === selected) continue
      const slice = laneLiveRef.current[lane].filter((sample) => sample.t >= start && sample.t <= end)
      const companion = runMeta(slice, flow, {
        pace: pendingStroke.pace,
        auto: true,
        baselinePa: pendingStroke.zero,
        sensorLabel: RECORD_LABEL[lane],
      })
      if (companion) saveRun(companion)
    }
    setPendingStroke(null)
    setAutoPhase('idle')
  }

  function discardPending() {
    setPendingStroke(null)
    setAutoPhase('idle')
    setError('')
  }

  async function armStroke() {
    if (zeroRef.current === null) {
      setError('先做一次零点检测')
      return
    }
    if (autoPhase === 'pushing' || autoPhase === 'confirm') {
      setError('这下还没确认')
      return
    }
    setError('')
    try {
      await ensureSelected()
      if (capturingRef.current) finish(false)
      strokeBaselineRef.current = zeroRef.current
      strokePaceRef.current = selectedPace
      setStrokePace(selectedPace)
      armedRef.current = true
      pushingRef.current = false
      startHoldRef.current = null
      settleRef.current = null
      autoSamplesRef.current = []
      setAutoPhase('armed')
    } catch (reason) {
      strokePaceRef.current = null
      setStrokePace(null)
      armedRef.current = false
      setAutoPhase('idle')
      setError(reason instanceof Error ? reason.message : '串口连接失败')
    }
  }

  function publishVolumeFit(ready: SavedRun[], offset: number, restMean: number | null, noisePa: number | null) {
    const deadband = Math.max(0.15, (noisePa ?? 0) * 3)
    const fit = fitFixedVolume(ready.map((run) => run.samples), offset, SYRINGE_LITERS, deadband)
    if (!fit) {
      setError('这三次推动没有算出公式')
      return
    }
    fit.noisePa = noisePa
    const coefficients = ready
      .map((run) => volumeCoefficient(run.samples, offset, SYRINGE_LITERS, deadband))
      .filter((value): value is number => value !== null)
    const average = coefficients.length ? coefficients.reduce((sum, value) => sum + value, 0) / coefficients.length : 0
    const spread = coefficients.length && average > 0 ? ((Math.max(...coefficients) - Math.min(...coefficients)) / average) * 100 : null
    const flowPoints = ready.map((run) => ({ id: run.id, flow: signedFlow(run), meanPa: run.meanPa, stdPa: run.stdPa }))
    const meta = metaRef.current
    setError('')
    setVerifications([])
    setGenerated({
      fit,
      scores: [],
      selected: 'square',
      flowPoints,
      rest: { id: 0, flow: 0, meanPa: offset, stdPa: noisePa ?? 0 },
      noisePa,
      latestId: null,
      heldOut: false,
      note: `零点锁定，三次积分都按 ${SYRINGE_ML} ml 求平方系数。三次 a 的差异 ${spread === null ? '—' : `${spread.toFixed(1)}%`}。${restMean === null ? '零点来自检测。' : '零点用最近一次静止。'} 靠近零点、小于 3 倍噪声的压强不积分。`,
      rows: rowsFrom(fit, ready, null),
      kind: 'syringe',
      sensorLabel: RECORD_LABEL[meta.sensorId],
      direction: meta.direction,
    })
  }

  function stageAutoStroke(samples: PressureSample[], zero: number) {
    const pace = strokePaceRef.current ?? selectedPace
    const active = activeStroke(samples, zero)
    if (!active || syringeSeconds(active) < 0.08) {
      setError('气流太短，没有记成一次推动')
      setAutoPhase('idle')
      strokePaceRef.current = null
      setStrokePace(null)
      return
    }
    armedRef.current = false
    pushingRef.current = false
    strokePaceRef.current = null
    setStrokePace(null)
    setPendingStroke({ samples, pace, zero })
    setAutoPhase('confirm')
    setError('气流已停。只有活塞走完 500 ml 才点保存，中途停下请放弃重测。')
  }

  function watchAuto(sample: PressureSample) {
    if (zeroUntilRef.current !== null && sample.t >= zeroUntilRef.current) finishZero()
    if (!armedRef.current || zeroRef.current === null) return
    if (capturingRef.current && !pushingRef.current) return
    const zero = zeroRef.current
    const startThreshold = Math.max(0.2, zeroNoiseRef.current * 5)
    const endThreshold = Math.max(0.12, zeroNoiseRef.current * 3)
    const above = Math.abs(sample.pressurePa - zero) >= startThreshold
    const settled = Math.abs(sample.pressurePa - zero) < endThreshold
    if (!pushingRef.current) {
      if (!above) {
        startHoldRef.current = null
        return
      }
      if (startHoldRef.current === null) startHoldRef.current = sample.t
      if (sample.t - startHoldRef.current < 50) return
      pushingRef.current = true
      const pre = liveSamplesRef.current.filter((item) => item.t >= sample.t - 300)
      autoSamplesRef.current = pre.length ? pre : [sample]
      settleRef.current = null
      setAutoPhase('pushing')
      return
    }
    autoSamplesRef.current.push(sample)
    if (!settled) {
      settleRef.current = null
      return
    }
    if (settleRef.current === null) settleRef.current = sample.t
    if (sample.t - settleRef.current < 800) return
    pushingRef.current = false
    armedRef.current = false
    settleRef.current = null
    startHoldRef.current = null
    const taken = autoSamplesRef.current.slice()
    autoSamplesRef.current = []
    stageAutoStroke(taken, zero)
  }

  onAutoSampleRef.current = watchAuto

  function finishZero() {
    if (zeroUntilRef.current === null) return
    zeroUntilRef.current = null
    setAutoPhase('idle')
    setSecondsLeft(null)
    const selected = viewLane()
    let selectedStats: ReturnType<typeof sampleStats> = null
    let selectedSamples: PressureSample[] = []
    for (const lane of LANES) {
      const samples = laneZeroRef.current[lane].slice()
      laneZeroRef.current[lane] = []
      const stats = sampleStats(samples)
      if (!stats || stats.count < 5) continue
      if (lane === selected) {
        selectedStats = stats
        selectedSamples = samples
      }
      const run = runMeta(samples, 0, { driftPa: stats.driftPa, baselinePa: stats.meanPa, sensorLabel: RECORD_LABEL[lane] })
      if (run) saveRun(run)
    }
    if (!selectedStats) {
      setError('静止时没有读到压强，请再检测一次 0 点')
      return
    }
    zeroRef.current = selectedStats.meanPa
    zeroNoiseRef.current = selectedStats.stdPa
    armedRef.current = false
    pushingRef.current = false
    setZeroPa(selectedStats.meanPa)
    setZeroReport({
      mean: selectedStats.meanPa,
      sd: selectedStats.stdPa,
      peak: selectedStats.maxPa - selectedStats.minPa,
      drift: selectedStats.driftPa,
      hz: selectedStats.hz,
      count: selectedStats.count,
      seconds: syringeSeconds(selectedSamples),
      tempC: selectedStats.tempC,
    })
  }

  async function detectZero(seconds: number) {
    if (pushingRef.current || autoPhase === 'confirm') {
      setError('这下还没确认')
      return
    }
    setError('')
    try {
      await ensureSelected()
      if (capturingRef.current) finish(false)
      armedRef.current = false
      pushingRef.current = false
      laneZeroRef.current = emptyLanes()
      zeroUntilRef.current = performance.now() + seconds * 1000
      setAutoPhase('zero')
      setSecondsLeft(seconds)
      window.setTimeout(() => {
        if (zeroUntilRef.current !== null) finishZero()
      }, seconds * 1000 + 200)
    } catch (reason) {
      zeroUntilRef.current = null
      setAutoPhase('idle')
      setError(reason instanceof Error ? reason.message : '串口连接失败')
    }
  }

  function generateSyringe() {
    const sensor = { label: RECORD_LABEL[sensorId] }
    const mine = runs.filter((run) => run.sensorLabel === sensor.label && (run.direction ?? 'positive') === direction && run.pace && isComplete(run) && !isVerify(run))
    const strokes = PACES.map((pace) => [...mine].reverse().find((run) => run.pace === pace.id) ?? null)
    if (strokes.some((stroke) => !stroke)) {
      setError('当前传感器这一方向，慢、中、快都要各有一次完整的标定推动')
      return
    }
    const ready = strokes.filter((stroke): stroke is SavedRun => stroke !== null)
    const rest = [...runs].reverse().find((run) => run.sensorLabel === sensor.label && (run.direction ?? 'positive') === direction && run.flow === 0 && !run.pace && isComplete(run))
    const baselines = ready.map((run) => run.baselinePa).filter((value): value is number => value !== undefined && Number.isFinite(value))
    const offset = rest?.meanPa ?? (baselines.length ? baselines.reduce((sum, value) => sum + value, 0) / baselines.length : null)
    if (offset === null) {
      setError('先检测 0 点')
      return
    }
    publishVolumeFit(ready, offset, rest?.meanPa ?? null, rest?.stdPa ?? null)
  }

  async function confirm() {
    if (strokePaceRef.current || autoPhase === 'confirm' || autoPhase === 'zero') {
      setError('先结束当前的零点检测或 500 ml 推动')
      return
    }
    const text = flowText.trim()
    const flow = Number(text)
    if (text === '' || !Number.isFinite(flow) || flow < 0) {
      setError('先输入流速，静止填 0')
      return
    }
    setError('')
    try {
      await ensureSelected()
      if (capturingRef.current) finish(false)
      beginCapture(flow)
    } catch (reason) {
      setListening(false)
      setSecondsLeft(null)
      setError(reason instanceof Error ? reason.message : '串口连接失败')
    }
  }

  function generate() {
    const sensor = { label: RECORD_LABEL[sensorId] }
    const view = buildGenerated(runs, latestId, sensor.label, direction)
    if (!view.scores.length) {
      setError('当前传感器这个方向还没有完整的标定流速点')
      setGenerated(view)
      return
    }
    setError('')
    setVerifications([])
    setGenerated(view)
  }

  function selectModel(kind: ModelKind) {
    if (!generated) return
    const score = generated.scores.find((item) => item.kind === kind)
    if (!score) return
    const sourceRuns = runs.filter((run) => generated.rows.some((row) => row.id === run.id))
    setGenerated({
      ...generated,
      fit: score.fit,
      selected: kind,
      rows: rowsFrom(score.fit, sourceRuns, latestId),
      note: `${generated.note.split('当前比较后')[0]}当前改用${score.label}。`,
    })
  }

  function assess(run: SavedRun, fit: PressureFit): Verification {
    const flow = signedFlow(run)
    const solvedFlow = flowFromPressure(fit, run.meanPa)
    const errorPercent = solvedFlow === null ? null : flowErrorPercent(flow, solvedFlow)
    const allowance = flowAllowance(flow, limitsRef.current)
    return {
      id: run.id,
      flow,
      meanPa: run.meanPa,
      solvedFlow,
      errorPercent,
      onLine: flow === 0 ? solvedFlow !== null && Math.abs(solvedFlow) <= allowance : passesFlowLimit(flow, solvedFlow, limitsRef.current),
      allowance,
      note: isVerify(run) ? '这是独立验证点，没有参与拟合。' : '这是标定点，误差只是拟合残差。',
    }
  }

  function verify() {
    if (!generated?.fit) {
      setError('先点生成，有公式之后才能验证')
      return
    }
    const sensor = { label: RECORD_LABEL[sensorId] }
    const reserved = runs.filter((run) => run.sensorLabel === sensor.label && (run.direction ?? 'positive') === direction && isVerify(run) && run.flow !== 0 && isComplete(run) && Number.isFinite(run.meanPa))
    if (!reserved.length) {
      setError('没有独立验证点。采集前把用途改成验证。')
      return
    }
    setError('')
    setVerifications(reserved.map((run) => assess(run, generated.fit as PressureFit)))
  }

  useEffect(() => {
    const canvas = volumeCanvasRef.current
    if (!canvas) return
    const strokes = PACES.map((pace) => [...runs].reverse().find((run) => run.pace === pace.id)).filter((run): run is SavedRun => Boolean(run))
    if (!strokes.length) return
    const paint = () => drawVolume(canvas, strokes, generated?.kind === 'syringe' ? generated.fit : null)
    paint()
    const frame = window.requestAnimationFrame(paint)
    return () => window.cancelAnimationFrame(frame)
  }, [runs, generated])

  useEffect(() => {
    const canvas = errorCanvasRef.current
    if (!canvas || !generated?.rows.length) return
    const paint = () => drawError(canvas, generated.rows, limits)
    paint()
    const frame = window.requestAnimationFrame(paint)
    return () => window.cancelAnimationFrame(frame)
  }, [generated, limits])

  useEffect(() => {
    const canvas = cumulativeCanvasRef.current
    if (!canvas || generated?.kind !== 'syringe' || !generated.fit) return
    const strokes = PACES.map((pace) => [...runs].reverse().find((run) => run.pace === pace.id)).filter((run): run is SavedRun => Boolean(run))
    const deadband = Math.max(0.15, (generated.noisePa ?? 0) * 3)
    const series = strokes.map((run) => ({ pace: run.pace, series: integratedMl(run.samples, generated.fit as PressureFit, deadband).series }))
    const paint = () => drawCumulative(canvas, series)
    paint()
    const frame = window.requestAnimationFrame(paint)
    return () => window.cancelAnimationFrame(frame)
  }, [runs, generated])

  useEffect(() => {
    const canvas = fitCanvasRef.current
    if (!canvas || !generated) return
    const highlightIds = verifications.length
      ? verifications.map((item) => item.id)
      : generated.latestId ? [generated.latestId] : []
    const extras = verifications
      .filter((item) => !generated.flowPoints.some((point) => point.id === item.id))
      .map((item) => ({ id: item.id, flow: item.flow, meanPa: item.meanPa, stdPa: 0 }))
    drawFit(canvas, generated.fit, generated.flowPoints, generated.rest, highlightIds, extras)
  }, [generated, verifications])

  const serialStats = windowStats(samplesInWindow(serialLive, performance.now(), 2000))
  const serialLast = serialLive[serialLive.length - 1]
  const asmLast = asmLive[asmLive.length - 1]
  const hbpLast = hbpLive[hbpLive.length - 1]
  const typedFlow = flowText.trim() === '' ? null : Number(flowText)
  const activeSensor = { label: RECORD_LABEL[sensorId] }
  const canVerify = runs.some((run) => run.sensorLabel === activeSensor.label && (run.direction ?? 'positive') === direction && isVerify(run) && run.flow !== 0 && isComplete(run))
  const coefficientRows = runs.filter((run) => run.pace && isComplete(run) && run.sensorLabel === activeSensor.label && (run.direction ?? 'positive') === direction).map((run) => {
    const zero = run.baselinePa ?? zeroPa ?? run.meanPa
    const deadband = Math.max(0.15, (zeroReport?.sd ?? run.stdPa) * 3)
    const a = volumeCoefficient(run.samples, zero, SYRINGE_LITERS, deadband)
    const volume = a === null ? null : integratedMl(run.samples, { kind: 'square', a, b: zero, c: 0, n: 2, noisePa: deadband / 3, offsetFromRest: true, lookup: [] }, deadband).ml
    return {
      id: run.id,
      label: PACES.find((pace) => pace.id === run.pace)?.label ?? '500 ml',
      seconds: syringeSeconds(run.samples),
      flow: syringeFlow(run.samples, run.flow),
      a,
      volumeError: volume === null ? null : ((volume - SYRINGE_ML) / SYRINGE_ML) * 100,
    }
  })
  const coefficientValues = coefficientRows.map((row) => row.a).filter((value): value is number => value !== null)
  const coefficientMean = coefficientValues.length ? coefficientValues.reduce((sum, value) => sum + value, 0) / coefficientValues.length : 0
  const coefficientSpread = coefficientValues.length && coefficientMean > 0 ? ((Math.max(...coefficientValues) - Math.min(...coefficientValues)) / coefficientMean) * 100 : null
  const comparison = LANES.map((lane) => {
    const sensor = { label: RECORD_LABEL[lane] }
    const view = buildGenerated(runs, null, sensor.label, direction)
    const best = view.scores.find((score) => score.kind === view.selected) ?? null
    const zeros = runs.filter((run) => run.sensorLabel === sensor.label && (run.direction ?? 'positive') === direction && run.flow === 0 && !run.pace && isComplete(run))
    const latestZero = zeros.length ? zeros[zeros.length - 1] : null
    const rated = [...runs].reverse().find((run) => run.sensorLabel === sensor.label && run.hz)
    return {
      label: sensor.label,
      zeroSd: latestZero?.stdPa ?? null,
      drift: latestZero?.driftPa ?? null,
      hz: rated?.hz ?? null,
      model: best?.label ?? '—',
      rmse: best?.rmseFlow ?? null,
      low: best?.lowFlowErrorPercent ?? null,
      validation: best?.validationRmse ?? null,
    }
  })

  return (
    <div className="debug-shell sensor-compare">
      <header>
        <div>
          <h1>压强标定</h1>
          <p>在「传感器」里选当前要标定的那一只。串口是开发板上的 ASM95D-010。蓝牙 BreathTrainer 里有 ASM95D 和 HBP5003D，两只都能选。两台设备可以同时连着，同一次确认会把已经连上的都存下来。</p>
        </div>
        <a href="#/">返回训练台</a>
      </header>
      <div className="work">
        <div className="column">
          <section>
            <div className="command">
              <label>
                传感器
                <select value={sensorId} onChange={(event) => setSensorId(event.target.value as Lane)}>
                  {LANES.map((lane) => <option key={lane} value={lane}>{DISPLAY_LABEL[lane]}</option>)}
                </select>
              </label>
              <label>
                编号
                <input value={sensorCode} onChange={(event) => setSensorCode(event.target.value)} placeholder="个体编号" />
              </label>
              <label>
                OSR
                <input value={osr} onChange={(event) => setOsr(event.target.value)} placeholder="过采样档" />
              </label>
              <label>
                方向
                <select value={direction} onChange={(event) => setDirection(event.target.value as Direction)}>
                  <option value="positive">正差压</option>
                  <option value="negative">负差压</option>
                </select>
              </label>
              <label>
                用途
                <select value={purpose} onChange={(event) => setPurpose(event.target.value as Purpose)}>
                  <option value="calibrate">标定</option>
                  <option value="verify">验证</option>
                </select>
              </label>
              <label>
                流速
                <input
                  inputMode="decimal"
                  placeholder="静止填 0"
                  value={flowText}
                  onChange={(event) => setFlowText(event.target.value)}
                />
              </label>
              <button type="button" onClick={() => { ensureSerial().catch((reason) => setError(reason instanceof Error ? reason.message : '串口连接失败')) }}>连接串口</button>
              <button type="button" onClick={() => { ensureBle().catch((reason) => setError(reason instanceof Error ? reason.message : '蓝牙连接失败')) }}>连接蓝牙</button>
              <button type="button" className="primary" onClick={confirm}>确认</button>
              <button type="button" onClick={verify} disabled={!canVerify}>验证</button>
              <button type="button" onClick={() => downloadCsv(runs)} disabled={runs.length === 0}>导出 CSV</button>
              <span className={serialOn || bleOn || listening || autoPhase !== 'idle' ? 'pill on' : 'pill'}>
                {autoPhase === 'zero' ? `零点检测 ${secondsLeft ?? ''} 秒` : autoPhase === 'armed' ? '等待气流' : autoPhase === 'pushing' ? '推动中' : autoPhase === 'confirm' ? '等待确认行程' : listening ? `剩余 ${secondsLeft ?? 30} 秒` : `${serialOn ? '串口已连接' : '串口未连接'} · ${bleOn ? '蓝牙已连接' : '蓝牙未连接'}`}
              </span>
            </div>
            <div className="stroke-row">
              <button type="button" onClick={() => detectZero(3)} disabled={autoPhase === 'zero' || autoPhase === 'pushing'}>快速零点 3 秒</button>
              <button type="button" onClick={() => detectZero(10)} disabled={autoPhase === 'zero' || autoPhase === 'pushing'}>标准零点 10 秒</button>
              <button type="button" onClick={() => detectZero(60)} disabled={autoPhase === 'zero' || autoPhase === 'pushing'}>稳定性 60 秒</button>
              {zeroPa !== null ? <span className="meta">零点 {format(zeroPa, 3)} Pa</span> : null}
            </div>
            {zeroReport ? (
              <table className="stats">
                <tbody>
                  <tr><td>平均值</td><td>{format(zeroReport.mean, 3)} Pa</td></tr>
                  <tr><td>标准差</td><td>{format(zeroReport.sd, 3)} Pa</td></tr>
                  <tr><td>峰峰值</td><td>{format(zeroReport.peak, 3)} Pa</td></tr>
                  <tr><td>漂移</td><td>{format(zeroReport.drift, 3)} Pa</td></tr>
                  <tr><td>采样率</td><td>{format(zeroReport.hz, 1)} Hz · {zeroReport.count} 点</td></tr>
                </tbody>
              </table>
            ) : null}
            <div className="stroke-row">
              <span className="meta">500 ml</span>
              {PACES.map((pace) => (
                <button
                  key={pace.id}
                  type="button"
                  className={selectedPace === pace.id ? 'primary' : ''}
                  onClick={() => setSelectedPace(pace.id)}
                >
                  {pace.label}
                </button>
              ))}
              <button type="button" onClick={armStroke} disabled={autoPhase === 'pushing' || autoPhase === 'zero' || autoPhase === 'confirm'}>准备</button>
              <button type="button" onClick={savePending} disabled={!pendingStroke}>保存完整 500 ml</button>
              <button type="button" onClick={discardPending} disabled={!pendingStroke}>放弃重测</button>
              <button type="button" onClick={generateSyringe}>用标定的慢中快生成</button>
            </div>
            <p className="note">前 5 秒只等稳定，后 25 秒才算有效。提前换档会保存，但标成未完成，不参与拟合。500 ml 先检测零点，选慢中快后点准备。气流离开零点才开始，回到零点只表示气流停了，要确认活塞走完才保存。正负差压分开拟合，不对负压直接开平方。</p>
            {error ? <p className="note">{error}</p> : null}
          </section>
          <section>
            <h2>从 0 秒开始</h2>
            <div className="legend">
              {PACES.map((pace) => (
                <span key={pace.id}><span className="swatch" style={{ background: PACE_COLOR[pace.id] }} />{pace.label}</span>
              ))}
              <span>面积 = 500 ml</span>
            </div>
            {runs.some((run) => run.pace) ? <canvas ref={volumeCanvasRef} className="volume-chart" /> : <p className="note">慢、中、快确认保存后叠在这里。横轴是时间，纵轴是流速，面积是体积。</p>}
            {generated?.kind === 'syringe' ? (
              <>
                <h2>累计体积</h2>
                <canvas ref={cumulativeCanvasRef} className="volume-chart" />
              </>
            ) : null}
          </section>
          <section className="readout">
            <button type="button" className={sensorId === 'serial' ? 'lane on' : 'lane'} onClick={() => setSensorId('serial')}>
              <span className="meta">串口 ASM95D-010</span>
              <b>{format(serialLast?.pressurePa, 3)} <span>Pa</span></b>
              <p className="meta">{serialOn ? '已连接' : '未连接'} · {format(serialStats?.hz, 1)} Hz</p>
            </button>
            <button type="button" className={sensorId === 'asm' ? 'lane on' : 'lane'} onClick={() => setSensorId('asm')}>
              <span className="meta">蓝牙 ASM95D</span>
              <b>{format(asmLast?.pressurePa, 3)} <span>Pa</span></b>
              <p className="meta">{bleOn ? '已连接' : '未连接'}</p>
            </button>
            <button type="button" className={sensorId === 'hbp' ? 'lane on' : 'lane'} onClick={() => setSensorId('hbp')}>
              <span className="meta">蓝牙 HBP5003D</span>
              <b>{format(hbpLast?.pressurePa, 3)} <span>Pa</span></b>
              <p className="meta">{bleOn ? '已连接' : '未连接'}</p>
            </button>
          </section>
          {lastRaw ? <p className="meta">{lastRaw}</p> : null}
          <section>
            <h2>这次的压强</h2>
            <div className="legend">
              <span><span className="swatch" style={{ background: '#16806e' }} />串口 ASM95D-010</span>
              <span><span className="swatch" style={{ background: '#2f6fde' }} />蓝牙 ASM95D</span>
              <span><span className="swatch" style={{ background: '#c47b2b' }} />蓝牙 HBP5003D</span>
            </div>
            <canvas ref={liveCanvasRef} />
          </section>
          <section>
            <h2>已保存</h2>
            <table className="stats">
              <thead>
                <tr>
                  <th>传感器</th>
                  <th>流速</th>
                  <th>平均压强</th>
                  <th>标准差</th>
                  <th>含义</th>
                  <th>状态</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {runs.length === 0 ? <tr><td colSpan={7}>还没有数据</td></tr> : runs.map((run) => (
                  <tr key={run.id}>
                    <td>{run.sensorLabel}</td>
                    <td>{run.pace ? `${format(syringeFlow(run.samples, run.flow), 1)} L/min` : signedFlow(run)}</td>
                    <td>{format(run.meanPa, 3)}</td>
                    <td>{format(run.stdPa, 3)}</td>
                    <td>{run.pace ? `${PACES.find((pace) => pace.id === run.pace)?.label ?? '500 ml'}${run.samples.length > 1 ? ` · ${format(syringeSeconds(run.samples), 2)} 秒` : ''}` : run.flow === 0 ? '零点' : isVerify(run) ? '验证' : '标定'}</td>
                    <td>{run.complete === false ? '未完成' : run.direction === 'negative' ? '负差压' : '正差压'}</td>
                    <td><button type="button" className="danger" onClick={() => removeRun(run.id)}>删除</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
        <section className="formula-page">
          <div className="command">
            <h2>公式</h2>
            <button type="button" className="primary" onClick={generate} disabled={runs.length === 0}>比较模型</button>
          </div>
          <div className="stroke-row">
            <label>相对允许 %<input value={limits.relativePercent} onChange={(event) => setLimits({ ...limits, relativePercent: Number(event.target.value) })} /></label>
            <label>绝对允许 L/min<input value={limits.absoluteFlow} onChange={(event) => setLimits({ ...limits, absoluteFlow: Number(event.target.value) })} /></label>
            <label>体积允许 %<input value={limits.volumePercent} onChange={(event) => setLimits({ ...limits, volumePercent: Number(event.target.value) })} /></label>
          </div>
          {!generated ? <p className="note">点比较模型后，线性、平方、幂函数、Rohrer 和分段插值会一起算出。零点用最近一次静止，不交给拟合自由漂。</p> : null}
          {generated?.scores.length ? (
            <div className="stroke-row">
              {generated.scores.map((score) => (
                <button key={score.kind} type="button" className={generated.selected === score.kind ? 'primary' : ''} onClick={() => selectModel(score.kind)}>{score.label}</button>
              ))}
            </div>
          ) : null}
          {generated?.fit ? <p className="equation">{describeFit(generated.fit)}</p> : null}
          {generated ? <p className="note">{generated.note} 允许误差取相对和绝对里更大的那个，不用零点噪声放宽。</p> : null}
          {generated?.scores.length ? (
            <table className="stats">
              <thead>
                <tr>
                  <th>模型</th>
                  <th>RMSE</th>
                  <th>最大误差</th>
                  <th>低流量误差</th>
                  <th>验证 RMSE</th>
                </tr>
              </thead>
              <tbody>
                {generated.scores.map((score) => (
                  <tr key={score.kind}>
                    <td>{score.label}</td>
                    <td>{format(score.rmseFlow, 2)}</td>
                    <td>{formatPercent(score.maxErrorPercent)}</td>
                    <td>{formatPercent(score.lowFlowErrorPercent)}</td>
                    <td>{format(score.validationRmse, 2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          <canvas ref={fitCanvasRef} hidden={!generated} />
          {generated?.rows.some((row) => row.errorPercent !== null) ? <canvas ref={errorCanvasRef} /> : null}
          {verifications.map((item) => (
            <div key={item.id} className={item.onLine ? 'verdict on' : 'verdict off'}>
              <p>实际流速 {format(item.flow, 2)}，差压 {format(item.meanPa, 3)} Pa</p>
              <p>算出流速 {format(item.solvedFlow, 2)}，误差 {formatPercent(item.errorPercent)}{item.errorPercent === null || Math.abs(item.errorPercent) < 0.05 ? '' : item.errorPercent > 0 ? '（算出的流速偏高）' : '（算出的流速偏低）'}</p>
              <p>{item.onLine ? '在允许范围内。' : '超出允许范围。'}{item.allowance === null ? '' : ` 允许 ±${format(item.allowance, 2)} L/min。`} {item.note}</p>
            </div>
          ))}
          {generated ? (
            <table className="stats">
              <thead>
                <tr>
                  <th>实际流速</th>
                  <th>测得压强</th>
                  <th>算出流速</th>
                  <th>误差</th>
                </tr>
              </thead>
              <tbody>
                {generated.rows.length === 0 ? <tr><td colSpan={4}>还没有流速点</td></tr> : generated.rows.map((row) => (
                  <tr key={row.id}>
                    <td>{format(row.flow, 2)}{row.source === 'verify' ? ' · 验证' : ''}</td>
                    <td>{format(row.meanPa, 3)}</td>
                    <td>{format(row.solvedFlow, 2)}</td>
                    <td>{formatPercent(row.errorPercent)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          {coefficientRows.length ? (
            <>
              <h2>每次 500 ml 的平方系数</h2>
              <table className="stats">
                <thead>
                  <tr><th>方式</th><th>时间</th><th>平均流速</th><th>a</th><th>体积误差</th></tr>
                </thead>
                <tbody>
                  {coefficientRows.map((row) => (
                    <tr key={row.id}>
                      <td>{row.label}</td>
                      <td>{format(row.seconds, 2)} 秒</td>
                      <td>{format(row.flow, 1)}</td>
                      <td>{format(row.a, 4)}</td>
                      <td>{formatPercent(row.volumeError)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="note">三次 a 相对差异 {format(coefficientSpread, 1)}%。差异大，说明固定平方模型、零点或行程不完整需要复查。</p>
            </>
          ) : null}
          <h2>传感器对照</h2>
          <table className="stats">
            <thead>
              <tr>
                <th>项目</th>
                {comparison.map((item) => <th key={item.label}>{item.label}</th>)}
              </tr>
            </thead>
            <tbody>
              <tr><td>零点标准差</td>{comparison.map((item) => <td key={item.label}>{format(item.zeroSd, 3)}</td>)}</tr>
              <tr><td>零点漂移</td>{comparison.map((item) => <td key={item.label}>{format(item.drift, 3)}</td>)}</tr>
              <tr><td>采样率</td>{comparison.map((item) => <td key={item.label}>{format(item.hz, 1)}</td>)}</tr>
              <tr><td>最佳模型</td>{comparison.map((item) => <td key={item.label}>{item.model}</td>)}</tr>
              <tr><td>标定 RMSE</td>{comparison.map((item) => <td key={item.label}>{format(item.rmse, 2)}</td>)}</tr>
              <tr><td>低流量误差</td>{comparison.map((item) => <td key={item.label}>{formatPercent(item.low)}</td>)}</tr>
              <tr><td>验证 RMSE</td>{comparison.map((item) => <td key={item.label}>{format(item.validation, 2)}</td>)}</tr>
            </tbody>
          </table>
          <p className="note">对照用当前方向各自的完整标定点。OSR 记在每条数据上，原始 ADC 需要固件另外输出，当前串口只有压强和温度。肺波形发生器的参考流量导入还没接上。</p>
        </section>
      </div>
    </div>
  )
}
