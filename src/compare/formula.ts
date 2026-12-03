import type { PressureSample } from './signal'

export type FitPoint = {
  id: number
  flow: number
  meanPa: number
  stdPa: number
}

export type ModelKind = 'linear' | 'square' | 'power' | 'rohrer' | 'lookup'

export type PressureFit = {
  kind: ModelKind
  a: number
  b: number
  c: number
  n: number
  noisePa: number | null
  offsetFromRest: boolean
  lookup: { flow: number; pressure: number }[]
}

export type ModelScore = {
  kind: ModelKind
  label: string
  fit: PressureFit
  rmseFlow: number | null
  maxErrorPercent: number | null
  lowFlowErrorPercent: number | null
  validationRmse: number | null
}

export type FlowLimits = {
  relativePercent: number
  absoluteFlow: number
  volumePercent: number
}

export const MODEL_LABEL: Record<ModelKind, string> = {
  linear: '线性',
  square: '平方',
  power: '幂函数',
  rohrer: 'Rohrer',
  lookup: '分段插值',
}

const KINDS: ModelKind[] = ['linear', 'square', 'power', 'rohrer', 'lookup']

function makeFit(kind: ModelKind, fields: Partial<PressureFit> & { a: number; b: number }): PressureFit {
  return {
    kind,
    a: fields.a,
    b: fields.b,
    c: fields.c ?? 0,
    n: fields.n ?? (kind === 'square' ? 2 : 1),
    noisePa: fields.noisePa ?? null,
    offsetFromRest: fields.offsetFromRest ?? false,
    lookup: fields.lookup ?? [],
  }
}

function solveSystem(matrix: number[][], vector: number[]) {
  const size = vector.length
  const rows = matrix.map((row, index) => [...row, vector[index]])
  for (let col = 0; col < size; col += 1) {
    let pivot = col
    for (let row = col + 1; row < size; row += 1) {
      if (Math.abs(rows[row][col]) > Math.abs(rows[pivot][col])) pivot = row
    }
    if (Math.abs(rows[pivot][col]) < 1e-12) return null
    const swap = rows[col]
    rows[col] = rows[pivot]
    rows[pivot] = swap
    const scale = rows[col][col]
    for (let colIndex = col; colIndex <= size; colIndex += 1) rows[col][colIndex] /= scale
    for (let row = 0; row < size; row += 1) {
      if (row === col) continue
      const factor = rows[row][col]
      for (let colIndex = col; colIndex <= size; colIndex += 1) rows[row][colIndex] -= factor * rows[col][colIndex]
    }
  }
  return rows.map((row) => row[size])
}

function fitLinear(points: FitPoint[], fixed: number | null): PressureFit | null {
  const rows = points.filter((point) => point.flow !== 0)
  if (!rows.length) return null
  if (fixed !== null) {
    let numerator = 0
    let denominator = 0
    for (const point of rows) {
      numerator += point.flow * (point.meanPa - fixed)
      denominator += point.flow * point.flow
    }
    if (denominator === 0) return null
    return makeFit('linear', { a: numerator / denominator, b: fixed, offsetFromRest: true })
  }
  if (rows.length < 2) return null
  let sumX = 0
  let sumY = 0
  let sumXX = 0
  let sumXY = 0
  for (const point of rows) {
    sumX += point.flow
    sumY += point.meanPa
    sumXX += point.flow * point.flow
    sumXY += point.flow * point.meanPa
  }
  const count = rows.length
  const determinant = count * sumXX - sumX * sumX
  if (determinant === 0) return null
  const a = (count * sumXY - sumX * sumY) / determinant
  const b = (sumY - a * sumX) / count
  return makeFit('linear', { a, b })
}

function fitSquare(points: FitPoint[], fixed: number | null): PressureFit | null {
  const rows = points.filter((point) => point.flow !== 0)
  const square = (flow: number) => flow * Math.abs(flow)
  if (!rows.length) return null
  if (fixed !== null) {
    let numerator = 0
    let denominator = 0
    for (const point of rows) {
      const x = square(point.flow)
      numerator += x * (point.meanPa - fixed)
      denominator += x * x
    }
    if (denominator === 0) return null
    return makeFit('square', { a: numerator / denominator, b: fixed, n: 2, offsetFromRest: true })
  }
  if (rows.length < 2) return null
  let sumX = 0
  let sumY = 0
  let sumXX = 0
  let sumXY = 0
  for (const point of rows) {
    const x = square(point.flow)
    sumX += x
    sumY += point.meanPa
    sumXX += x * x
    sumXY += x * point.meanPa
  }
  const count = rows.length
  const determinant = count * sumXX - sumX * sumX
  if (determinant === 0) return null
  const a = (count * sumXY - sumX * sumY) / determinant
  const b = (sumY - a * sumX) / count
  return makeFit('square', { a, b, n: 2 })
}

function fitPower(points: FitPoint[], fixed: number | null): PressureFit | null {
  const offset = fixed ?? 0
  const rows = points.filter((point) => {
    const delta = point.meanPa - offset
    return point.flow !== 0 && delta * point.flow > 0 && Math.abs(delta) > 1e-6
  })
  if (rows.length < 2) return null
  let sumX = 0
  let sumY = 0
  let sumXX = 0
  let sumXY = 0
  for (const point of rows) {
    const x = Math.log(Math.abs(point.flow))
    const y = Math.log(Math.abs(point.meanPa - offset))
    sumX += x
    sumY += y
    sumXX += x * x
    sumXY += x * y
  }
  const count = rows.length
  const determinant = count * sumXX - sumX * sumX
  if (determinant === 0) return null
  const exponent = (count * sumXY - sumX * sumY) / determinant
  if (!(exponent >= 0.4 && exponent <= 4)) return null
  const logA = (sumY - exponent * sumX) / count
  const a = Math.exp(logA)
  if (!(a > 0)) return null
  return makeFit('power', { a, b: offset, n: exponent, offsetFromRest: fixed !== null })
}

function fitRohrer(points: FitPoint[], fixed: number | null): PressureFit | null {
  const rows = points.filter((point) => point.flow !== 0)
  if (rows.length < 2) return null
  if (fixed !== null) {
    let s11 = 0
    let s12 = 0
    let s22 = 0
    let y1 = 0
    let y2 = 0
    for (const point of rows) {
      const x1 = point.flow
      const x2 = point.flow * Math.abs(point.flow)
      const y = point.meanPa - fixed
      s11 += x1 * x1
      s12 += x1 * x2
      s22 += x2 * x2
      y1 += x1 * y
      y2 += x2 * y
    }
    const solved = solveSystem([[s11, s12], [s12, s22]], [y1, y2])
    if (!solved) return null
    return makeFit('rohrer', { a: solved[0], c: solved[1], b: fixed, offsetFromRest: true })
  }
  if (rows.length < 3) return null
  let s00 = 0
  let s01 = 0
  let s02 = 0
  let s11 = 0
  let s12 = 0
  let s22 = 0
  let y0 = 0
  let y1 = 0
  let y2 = 0
  for (const point of rows) {
    const x1 = point.flow
    const x2 = point.flow * Math.abs(point.flow)
    s00 += 1
    s01 += x1
    s02 += x2
    s11 += x1 * x1
    s12 += x1 * x2
    s22 += x2 * x2
    y0 += point.meanPa
    y1 += x1 * point.meanPa
    y2 += x2 * point.meanPa
  }
  const solved = solveSystem(
    [[s00, s01, s02], [s01, s11, s12], [s02, s12, s22]],
    [y0, y1, y2],
  )
  if (!solved) return null
  return makeFit('rohrer', { a: solved[1], b: solved[0], c: solved[2] })
}

function fitLookup(points: FitPoint[], fixed: number | null): PressureFit | null {
  const rows = [...points].filter((point) => Number.isFinite(point.flow) && Number.isFinite(point.meanPa))
  if (rows.length < 2) return null
  rows.sort((left, right) => left.flow - right.flow)
  const lookup: { flow: number; pressure: number }[] = []
  for (const point of rows) {
    const last = lookup[lookup.length - 1]
    if (last && last.flow === point.flow) last.pressure = (last.pressure + point.meanPa) / 2
    else lookup.push({ flow: point.flow, pressure: point.meanPa })
  }
  if (lookup.length < 2) return null
  const offset = fixed ?? lookup.find((point) => point.flow === 0)?.pressure ?? lookup[0].pressure
  return makeFit('lookup', { a: 0, b: offset, offsetFromRest: fixed !== null, lookup })
}

export function fitModel(kind: ModelKind, points: FitPoint[], fixedOffset: number | null): PressureFit | null {
  if (kind === 'linear') return fitLinear(points, fixedOffset)
  if (kind === 'square') return fitSquare(points, fixedOffset)
  if (kind === 'power') return fitPower(points, fixedOffset)
  if (kind === 'rohrer') return fitRohrer(points, fixedOffset)
  return fitLookup(points, fixedOffset)
}

export function fitPressure(points: FitPoint[], fixedOffset: number | null): PressureFit | null {
  return fitSquare(points, fixedOffset)
}

export function predictPressure(fit: PressureFit, flow: number) {
  if (fit.kind === 'linear') return fit.a * flow + fit.b
  if (fit.kind === 'square') return fit.a * flow * Math.abs(flow) + fit.b
  if (fit.kind === 'power') return fit.a * Math.sign(flow) * Math.abs(flow) ** fit.n + fit.b
  if (fit.kind === 'rohrer') return fit.b + fit.a * flow + fit.c * flow * Math.abs(flow)
  const lookup = fit.lookup
  if (!lookup.length) return fit.b
  if (flow <= lookup[0].flow) return lookup[0].pressure
  const last = lookup[lookup.length - 1]
  if (flow >= last.flow) return last.pressure
  for (let index = 1; index < lookup.length; index += 1) {
    const right = lookup[index]
    const left = lookup[index - 1]
    if (flow <= right.flow) {
      const span = right.flow - left.flow
      if (span === 0) return right.pressure
      const ratio = (flow - left.flow) / span
      return left.pressure + ratio * (right.pressure - left.pressure)
    }
  }
  return last.pressure
}

function solveRohrer(a: number, c: number, delta: number) {
  const candidates: number[] = []
  if (Math.abs(c) < 1e-12) {
    if (a !== 0) candidates.push(delta / a)
  } else {
    const positive = a * a + 4 * c * delta
    if (positive >= 0) {
      const root = Math.sqrt(positive)
      candidates.push((-a + root) / (2 * c), (-a - root) / (2 * c))
    }
    const negative = a * a - 4 * c * delta
    if (negative >= 0) {
      const root = Math.sqrt(negative)
      candidates.push((a + root) / (2 * c), (a - root) / (2 * c))
    }
  }
  let best: number | null = null
  let bestError = Infinity
  for (const flow of candidates) {
    if (!Number.isFinite(flow)) continue
    const predicted = a * flow + c * flow * Math.abs(flow)
    const error = Math.abs(predicted - delta)
    if (error < bestError) {
      bestError = error
      best = flow
    }
  }
  if (best === null || bestError > Math.max(0.05, Math.abs(delta) * 0.25)) return null
  return best
}

export function flowFromPressure(fit: PressureFit, pressurePa: number): number | null {
  if (!Number.isFinite(pressurePa) || !Number.isFinite(fit.b)) return null
  const delta = pressurePa - fit.b
  if (fit.kind === 'linear') {
    if (fit.a === 0) return null
    return delta / fit.a
  }
  if (fit.kind === 'square') {
    if (!(Math.abs(fit.a) > 0)) return null
    if (delta === 0) return 0
    return Math.sign(delta / fit.a) * Math.sqrt(Math.abs(delta / fit.a))
  }
  if (fit.kind === 'power') {
    if (!(fit.a > 0) || !(fit.n > 0)) return null
    if (delta === 0) return 0
    return Math.sign(delta) * (Math.abs(delta) / fit.a) ** (1 / fit.n)
  }
  if (fit.kind === 'rohrer') return solveRohrer(fit.a, fit.c, delta)
  const lookup = fit.lookup
  if (lookup.length < 2) return null
  for (let index = 1; index < lookup.length; index += 1) {
    const left = lookup[index - 1]
    const right = lookup[index]
    const low = Math.min(left.pressure, right.pressure)
    const high = Math.max(left.pressure, right.pressure)
    if (pressurePa < low || pressurePa > high || right.pressure === left.pressure) continue
    const ratio = (pressurePa - left.pressure) / (right.pressure - left.pressure)
    return left.flow + ratio * (right.flow - left.flow)
  }
  return null
}

export function flowErrorPercent(actualFlow: number, solvedFlow: number): number | null {
  if (!Number.isFinite(actualFlow) || actualFlow === 0 || !Number.isFinite(solvedFlow)) return null
  return ((solvedFlow - actualFlow) / Math.abs(actualFlow)) * 100
}

export function flowAllowance(actualFlow: number, limits: FlowLimits) {
  const relative = Math.abs(actualFlow) * limits.relativePercent / 100
  if (actualFlow === 0) return limits.absoluteFlow
  return Math.max(limits.absoluteFlow, relative)
}

export function passesFlowLimit(actualFlow: number, solvedFlow: number | null, limits: FlowLimits) {
  if (solvedFlow === null || !Number.isFinite(solvedFlow)) return false
  return Math.abs(solvedFlow - actualFlow) <= flowAllowance(actualFlow, limits)
}

function mean(values: number[]) {
  if (!values.length) return null
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

function rootMeanSquare(values: number[]) {
  if (!values.length) return null
  return Math.sqrt(values.reduce((sum, value) => sum + value * value, 0) / values.length)
}

function flowErrors(fit: PressureFit, points: FitPoint[]) {
  const absolute: number[] = []
  const percent: number[] = []
  const low: number[] = []
  for (const point of points) {
    if (point.flow === 0) continue
    const solved = flowFromPressure(fit, point.meanPa)
    if (solved === null) continue
    absolute.push(solved - point.flow)
    const error = flowErrorPercent(point.flow, solved)
    if (error === null) continue
    percent.push(Math.abs(error))
    if (Math.abs(point.flow) <= 10) low.push(Math.abs(error))
  }
  return {
    rmseFlow: rootMeanSquare(absolute),
    maxErrorPercent: percent.length ? Math.max(...percent) : null,
    lowFlowErrorPercent: mean(low),
  }
}

export function scoreModel(fit: PressureFit, calibrate: FitPoint[], verify: FitPoint[]): ModelScore {
  const trained = flowErrors(fit, calibrate)
  const checked = flowErrors(fit, verify)
  return {
    kind: fit.kind,
    label: MODEL_LABEL[fit.kind],
    fit,
    rmseFlow: trained.rmseFlow,
    maxErrorPercent: trained.maxErrorPercent,
    lowFlowErrorPercent: trained.lowFlowErrorPercent,
    validationRmse: verify.length ? checked.rmseFlow : null,
  }
}

export function compareModels(points: FitPoint[], verify: FitPoint[], fixedOffset: number | null) {
  const scores: ModelScore[] = []
  for (const kind of KINDS) {
    const fit = fitModel(kind, points, fixedOffset)
    if (fit) scores.push(scoreModel(fit, points, verify))
  }
  return scores
}

export function pickBest(scores: ModelScore[]) {
  const usable = scores.filter((score) => score.rmseFlow !== null)
  if (!usable.length) return scores[0] ?? null
  const checked = usable.filter((score) => score.validationRmse !== null)
  const pool = checked.length ? checked : usable
  return pool.reduce((best, score) => {
    const value = checked.length ? score.validationRmse ?? Infinity : score.rmseFlow ?? Infinity
    const bestValue = checked.length ? best.validationRmse ?? Infinity : best.rmseFlow ?? Infinity
    return value < bestValue ? score : best
  })
}

export function describeFit(fit: PressureFit) {
  const b = `${fit.b >= 0 ? '−' : '+'} ${Math.abs(fit.b).toFixed(3)}`
  if (fit.kind === 'linear') return `流速 = (压强 ${b}) / ${fit.a.toFixed(4)}`
  if (fit.kind === 'square') return `流速 = 正负号 × √(|压强 ${b}| / ${fit.a.toFixed(4)})`
  if (fit.kind === 'power') return `流速 = ((压强 ${b}) / ${fit.a.toFixed(4)}) ^ (1/${fit.n.toFixed(3)})`
  if (fit.kind === 'rohrer') return `压强 = ${fit.b.toFixed(3)} + ${fit.a.toFixed(4)}×流速 + ${fit.c.toFixed(4)}×流速×|流速|`
  return '分段插值：只在已测压强范围内换算流速'
}

export function activeStroke(samples: PressureSample[], baseline: number): PressureSample[] | null {
  if (samples.length < 5) return null
  let peak = 0
  for (const sample of samples) peak = Math.max(peak, Math.abs(sample.pressurePa - baseline))
  if (peak < 0.3) return null
  const threshold = Math.max(0.3, peak * 0.15)
  let start = -1
  let end = -1
  for (let index = 0; index < samples.length; index += 1) {
    if (Math.abs(samples[index].pressurePa - baseline) >= threshold) {
      if (start < 0) start = index
      end = index
    }
  }
  if (start < 0 || end - start < 2) return null
  if (samples[end].t - samples[start].t < 80) return null
  return samples.slice(start, end + 1)
}

export function integrateSqrtPressure(samples: PressureSample[], baseline: number, deadband = 0) {
  let sum = 0
  for (let index = 1; index < samples.length; index += 1) {
    const dt = (samples[index].t - samples[index - 1].t) / 1000
    if (dt <= 0 || dt > 0.5) continue
    const magnitude = (pressure: number) => {
      const delta = Math.abs(pressure - baseline)
      return delta > deadband ? Math.sqrt(delta) : 0
    }
    sum += ((magnitude(samples[index - 1].pressurePa) + magnitude(samples[index].pressurePa)) / 2) * dt
  }
  return sum
}

export function fitFixedVolume(samplesList: PressureSample[][], zero: number, liters = 0.5, deadband = 0): PressureFit | null {
  if (!Number.isFinite(zero) || liters <= 0) return null
  const integrals = samplesList
    .map((samples) => integrateSqrtPressure(samples, zero, deadband))
    .filter((value) => value > 0)
  if (!integrals.length) return null
  const average = integrals.reduce((sum, value) => sum + value, 0) / integrals.length
  const sqrtA = average / (liters * 60)
  if (!(sqrtA > 0)) return null
  return makeFit('square', { a: sqrtA * sqrtA, b: zero, n: 2, offsetFromRest: true })
}

export function volumeCoefficient(samples: PressureSample[], zero: number, liters = 0.5, deadband = 0) {
  const integral = integrateSqrtPressure(samples, zero, deadband)
  if (!(integral > 0) || liters <= 0) return null
  const sqrtA = integral / (liters * 60)
  return sqrtA * sqrtA
}

export function integratedMl(samples: PressureSample[], fit: PressureFit, deadband = 0) {
  let ml = 0
  const series: { t: number; ml: number }[] = []
  if (samples.length < 2) return { ml, series }
  const origin = samples[0].t
  const flowAt = (sample: PressureSample) => {
    if (Math.abs(sample.pressurePa - fit.b) <= deadband) return 0
    return flowFromPressure(fit, sample.pressurePa) ?? 0
  }
  for (let index = 1; index < samples.length; index += 1) {
    const dt = (samples[index].t - samples[index - 1].t) / 1000
    if (dt <= 0 || dt > 0.5) continue
    ml += ((flowAt(samples[index - 1]) + flowAt(samples[index])) / 2) * dt / 60 * 1000
    series.push({ t: (samples[index].t - origin) / 1000, ml })
  }
  return { ml, series }
}

export function deviationPa(fit: PressureFit, point: FitPoint) {
  return point.meanPa - predictPressure(fit, point.flow)
}

export function flowTolerancePercent(fit: PressureFit, flow: number, noisePa: number | null): number | null {
  if (!Number.isFinite(flow) || flow === 0) return null
  const limit = formulaTolerance(noisePa)
  const onCurve = predictPressure(fit, flow)
  const edges = [flowFromPressure(fit, onCurve + limit), flowFromPressure(fit, onCurve - limit)]
  const percents = edges
    .filter((value): value is number => value !== null)
    .map((value) => Math.abs(value - flow) / Math.abs(flow) * 100)
  if (!percents.length) return null
  return Math.max(...percents)
}

export function formulaTolerance(noisePa: number | null) {
  return noisePa === null ? 1 : Math.max(noisePa * 3, 0.5)
}

export function onFormulaLine(deviation: number, noisePa: number | null) {
  return Math.abs(deviation) <= formulaTolerance(noisePa)
}
