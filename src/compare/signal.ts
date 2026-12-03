export type PressureSample = {
  t: number
  pressurePa: number
  tempC: number | null
}

export type WindowStats = {
  count: number
  hz: number
  gaps: number
  meanPa: number
  stdPa: number
  peakToPeakPa: number
  minPa: number
  maxPa: number
}

const SDP_LINE = /^(\d+),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\s*$/
const PRESSURE_TEMP_LINE = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\s*$/
const SKETCH_LINE = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),-?\d+,-?\d+,(?:ok|crc)\s*$/i
export const ASM95D_FULL_SCALE_PA = 10 * 249.0889
export const BREATH_SERVICE = '0000fff0-0000-1000-8000-00805f9b34fb'
export const BREATH_NOTIFY = '0000fff2-0000-1000-8000-00805f9b34fb'

export type BreathPressures = {
  asmPa: number
  hbpPa: number
  asmOk: boolean
  hbpOk: boolean
  encoding: 'mpa' | 'pa'
}

export function parseSdpLine(line: string): { deviceMs: number; pressurePa: number; tempC: number } | null {
  const match = SDP_LINE.exec(line.trim())
  if (!match) return null
  return {
    deviceMs: Number(match[1]),
    pressurePa: Number(match[2]),
    tempC: Number(match[3]),
  }
}

export function parsePressureLine(line: string): { pressurePa: number; tempC: number | null } | null {
  const trimmed = line.trim()
  if (!trimmed) return null
  const sdp = parseSdpLine(trimmed)
  if (sdp) return { pressurePa: sdp.pressurePa, tempC: sdp.tempC }
  const sketch = SKETCH_LINE.exec(trimmed)
  if (sketch) return { pressurePa: Number(sketch[1]), tempC: Number(sketch[2]) }
  const pair = PRESSURE_TEMP_LINE.exec(trimmed)
  if (pair) return { pressurePa: Number(pair[1]), tempC: Number(pair[2]) }
  return null
}

function signed16(value: number) {
  return value < 0x8000 ? value : value - 0x10000
}

function signed32(b0: number, b1: number, b2: number, b3: number) {
  const value = (((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0)
  return value > 0x7fffffff ? value - 0x100000000 : value
}

export function parseBreathNotify(frame: Uint8Array): BreathPressures | null {
  if (frame.length < 4 || frame[0] !== 0xfb) return null
  const count = frame[1]
  if (count < 2 || frame.length < 2 + count) return null
  let sum = 0
  for (let i = 2; i < 1 + count; i += 1) sum = (sum + frame[i]) & 0xff
  if (((0 - sum) & 0xff) !== frame[1 + count]) return null
  if (frame[2] !== 0x09) return null
  const payload = frame.subarray(3, 1 + count)
  if (payload.length < 10) return null
  const flags = payload[0]
  const production = payload[1] === 0 && payload[2] === 0 && payload[7] === payload[3] && payload[8] === payload[4] && payload[9] === 0xff
  const asmPa = production ? signed16((payload[3] << 8) | payload[4]) : signed32(payload[1], payload[2], payload[3], payload[4]) / 1000
  const hbpPa = production ? signed16((payload[5] << 8) | payload[6]) : signed32(payload[5], payload[6], payload[7], payload[8]) / 1000
  return {
    asmPa,
    hbpPa,
    asmOk: (flags & 0x02) !== 0,
    hbpOk: (flags & 0x04) !== 0,
    encoding: production ? 'pa' : 'mpa',
  }
}

export function samplesFromPacket(packet: number[]): { pressurePa: number; tempC: number | null } | null {
  if (packet.length < 4 || packet[0] !== 0xfb || packet.length !== packet[1] + 2) return null
  const command = packet[2]
  if (command === 0x09 && packet.length === 10) {
    const payload = packet.slice(3, 9)
    const divisor = (payload[4] << 8) | payload[5]
    if (divisor === 0) return null
    return {
      pressurePa: signed16((payload[0] << 8) | payload[1]) / divisor,
      tempC: signed16((payload[2] << 8) | payload[3]) / 200,
    }
  }
  if (command === 0x04 && packet.length === 13) {
    const parsed = parseAsmFrame(Uint8Array.from(packet))
    if (!parsed) return null
    return {
      pressurePa: asmDifferentialPa(parsed.pressureRaw, ASM95D_FULL_SCALE_PA),
      tempC: asmTemperatureC(parsed.tempRaw),
    }
  }
  return null
}

export function takePackets(buffer: number[]) {
  const packets: number[][] = []
  let index = 0
  while (index < buffer.length) {
    if (buffer[index] !== 0xfb) {
      index += 1
      continue
    }
    if (index + 1 >= buffer.length) break
    const declared = buffer[index + 1]
    const total = declared + 2
    if (declared < 2 || declared > 48) {
      index += 1
      continue
    }
    if (index + total > buffer.length) break
    packets.push(buffer.slice(index, index + total))
    index += total
  }
  buffer.splice(0, index)
  return packets
}

export function asmDifferentialPa(raw: number, fullScalePa: number): number {
  return ((raw - 1638) * (2 * fullScalePa)) / (0.8 * 16383) - fullScalePa
}

export function asmTemperatureC(raw: number): number {
  return (raw * 200) / 2047 - 50
}

export function parseAsmFrame(frame: Uint8Array): { pressureRaw: number; tempRaw: number; checksumOk: boolean } | null {
  if (frame.length !== 13 || frame[0] !== 0xfb || frame[1] !== 0x0b || frame[2] !== 0x04) return null
  const pressureRaw = (frame[8] << 8) | frame[9]
  const tempRaw = (frame[10] << 8) | frame[11]
  let sum = 0
  for (let i = 2; i < 12; i += 1) sum += frame[i]
  const checksumOk = ((-sum) & 0xff) === frame[12]
  return { pressureRaw, tempRaw, checksumOk }
}

export function consumeAsmFrames(buffer: number[]): Uint8Array[] {
  const frames: Uint8Array[] = []
  while (buffer.length >= 13) {
    if (buffer[0] !== 0xfb || buffer[1] !== 0x0b || buffer[2] !== 0x04) {
      buffer.shift()
      continue
    }
    frames.push(Uint8Array.from(buffer.splice(0, 13)))
  }
  return frames
}

export function flowFromPressure(pressurePa: number, k: number): number {
  if (!Number.isFinite(k) || k === 0) return 0
  const magnitude = Math.sqrt(Math.abs(pressurePa))
  return k * Math.sign(pressurePa) * magnitude
}

export function flowPressureRatio(pressurePa: number, k: number, noisePa: number): number | null {
  if (Math.abs(pressurePa) < Math.max(noisePa, 0.05)) return null
  const flow = flowFromPressure(pressurePa, k)
  return flow / pressurePa
}

export function calibrateK(flow: number, pressurePa: number): number | null {
  const magnitude = Math.sqrt(Math.abs(pressurePa))
  if (magnitude < 0.2 || !Number.isFinite(flow)) return null
  return flow / magnitude
}

export function windowStats(samples: PressureSample[]): WindowStats | null {
  if (samples.length < 2) return null
  const intervals: number[] = []
  let minPa = Infinity
  let maxPa = -Infinity
  let sum = 0
  for (let i = 0; i < samples.length; i += 1) {
    const pressure = samples[i].pressurePa
    sum += pressure
    if (pressure < minPa) minPa = pressure
    if (pressure > maxPa) maxPa = pressure
    if (i > 0) intervals.push(samples[i].t - samples[i - 1].t)
  }
  const sorted = [...intervals].sort((a, b) => a - b)
  const median = sorted[Math.floor(sorted.length / 2)]
  const gaps = intervals.filter((interval) => interval > Math.max(50, median * 3)).length
  const meanPa = sum / samples.length
  let square = 0
  for (const sample of samples) {
    const delta = sample.pressurePa - meanPa
    square += delta * delta
  }
  const duration = (samples[samples.length - 1].t - samples[0].t) / 1000
  return {
    count: samples.length,
    hz: duration > 0 ? (samples.length - 1) / duration : 0,
    gaps,
    meanPa,
    stdPa: Math.sqrt(square / samples.length),
    peakToPeakPa: maxPa - minPa,
    minPa,
    maxPa,
  }
}

export function samplesInWindow(samples: PressureSample[], now: number, windowMs: number): PressureSample[] {
  const start = now - windowMs
  let index = samples.length - 1
  while (index >= 0 && samples[index].t >= start) index -= 1
  return samples.slice(index + 1)
}

export function nearestSample(samples: PressureSample[], t: number, toleranceMs: number): PressureSample | null {
  if (!samples.length) return null
  let lo = 0
  let hi = samples.length - 1
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (samples[mid].t < t) lo = mid + 1
    else hi = mid
  }
  const candidates = [samples[lo], samples[lo - 1]].filter(Boolean) as PressureSample[]
  let best: PressureSample | null = null
  let bestDistance = toleranceMs
  for (const candidate of candidates) {
    const distance = Math.abs(candidate.t - t)
    if (distance <= bestDistance) {
      best = candidate
      bestDistance = distance
    }
  }
  return best
}
