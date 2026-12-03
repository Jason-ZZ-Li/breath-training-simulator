import { useRef, useState } from 'react'
import { analyzeBlow, redoHint, samplesFromDeviceFlow } from './maneuver'
import type { BlowAttempt, SpirometryEndReason, SpirometryReport } from './types'
import { PFT_MAX_ATTEMPTS, PFT_TARGET_ACCEPTABLE } from './types'

type DevicePageName =
  | 'PFT_CUE'
  | 'PFT_BLOW'
  | 'PFT_TRIAL'
  | 'PFT_REST'
  | 'PFT_PAUSE'
  | 'PFT_DONE'

export type SpirometryScreen = {
  active: boolean
  /** 吸气和用力呼气阶段只显示流速与进度条，不显示提示文字。 */
  meter: boolean
  attempt: number
  upper: string
  lower: string
}

const delay = (ms: number) => new Promise<void>((resolve) => {
  window.setTimeout(resolve, ms)
})

const START_LPM = 20
const END_LPM = 3

export function useSpirometry(options: {
  flowRef: { current: number }
  speak: (text: string) => void | Promise<void>
  onPage: (page: DevicePageName) => void
  onReport: (report: SpirometryReport) => void
  source: () => 'simulated' | 'live'
  deviceId: () => string
  calibrated: () => boolean
}) {
  const [screen, setScreen] = useState<SpirometryScreen>({ active: false, meter: false, attempt: 0, upper: '', lower: '' })
  const runIdRef = useRef(0)
  const pausedRef = useRef(false)
  const stopRef = useRef(false)
  const pageRef = useRef<DevicePageName>('PFT_CUE')
  const resumeWaitRef = useRef<Array<() => void>>([])

  const attemptRef = useRef(0)
  const meterRef = useRef(false)

  const show = (page: DevicePageName, upper: string, lower: string, meter = false, attempt = attemptRef.current) => {
    pageRef.current = page
    attemptRef.current = attempt
    meterRef.current = meter
    options.onPage(page)
    setScreen({ active: true, meter, attempt, upper, lower })
  }

  const cancelled = (id: number) => stopRef.current || runIdRef.current !== id

  const waitWhilePaused = async (id: number) => {
    while (pausedRef.current && !cancelled(id)) {
      await new Promise<void>((resolve) => {
        resumeWaitRef.current.push(resolve)
      })
    }
  }

  const waitFor = async (id: number, ms: number, ready: () => boolean) => {
    let left = ms
    let mark = performance.now()
    while (!cancelled(id)) {
      await waitWhilePaused(id)
      if (cancelled(id)) return 'stop' as const
      if (ready()) return 'ok' as const
      const now = performance.now()
      left -= now - mark
      mark = now
      if (left <= 0) return 'timeout' as const
      await delay(40)
    }
    return 'stop' as const
  }

  const collectBlow = async (id: number, attemptNo: number) => {
    const points: Array<{ t: number; flowLpm: number }> = []
    const started = performance.now()
    let prompted = false
    let nudged = false
    let belowSince: number | null = null
    let blowing = false
    let blowStartT = 0
    while (!cancelled(id)) {
      await waitWhilePaused(id)
      if (cancelled(id)) break
      const elapsed = (performance.now() - started) / 1000
      const flowLpm = options.flowRef.current
      points.push({ t: elapsed, flowLpm })
      if (!blowing && flowLpm >= START_LPM) {
        blowing = true
        blowStartT = elapsed
        show('PFT_BLOW', '', `第 ${attemptNo} 次尝试`, true, attemptNo)
        if (!prompted) {
          prompted = true
          options.speak('继续吹，直到吹不动为止')
        }
      }
      if (blowing && flowLpm < END_LPM) {
        if (belowSince === null) belowSince = performance.now()
        if (performance.now() - belowSince >= 1200) break
      } else {
        belowSince = null
      }
      if (!blowing && !nudged && elapsed >= 4 && !pausedRef.current) {
        nudged = true
        options.speak('请马上用力吹出去')
      }
      if (blowing && elapsed - blowStartT >= 15) break
      if (!blowing && elapsed >= 15) break
      await delay(50)
    }
    const begin = points.findIndex((point) => point.flowLpm >= START_LPM)
    const exhaled = begin >= 0 ? points.slice(begin) : []
    return { points: exhaled, blowing }
  }

  const reportedRef = useRef(false)

  const finish = (id: number, attempts: BlowAttempt[], reason: SpirometryEndReason, startedAt: Date) => {
    if (runIdRef.current !== id || reportedRef.current) return
    reportedRef.current = true
    const acceptable = attempts.filter((attempt) => attempt.acceptable).length
    show('PFT_DONE', '检查结束', `已获得 ${acceptable} 次有效吹气`)
    options.onReport({
      startedAt: startedAt.toISOString(),
      endedAt: new Date().toISOString(),
      source: options.source(),
      deviceId: options.deviceId(),
      calibrated: options.calibrated(),
      endReason: reason,
      attempts,
    })
  }

  const pausedPageRef = useRef<DevicePageName>('PFT_CUE')
  const pausedCopyRef = useRef({ upper: '', lower: '' })
  const pausedMeterRef = useRef(false)

  const runSession = async (id: number, startedAt: Date) => {
    const attempts: BlowAttempt[] = []
    while (attempts.length < PFT_MAX_ATTEMPTS) {
      if (cancelled(id)) {
        finish(id, attempts, 'user-stop', startedAt)
        return
      }
      const attemptNo = attempts.length + 1
      const acceptableSoFar = attempts.filter((attempt) => attempt.acceptable).length
      if (acceptableSoFar >= PFT_TARGET_ACCEPTABLE) {
        finish(id, attempts, 'three-acceptable', startedAt)
        return
      }
      show('PFT_CUE', '', `第 ${attemptNo} 次尝试`, true, attemptNo)
      options.speak('深吸一口气，吸到最满，然后立刻快速、用力地吹')
      const blow = await collectBlow(id, attemptNo)
      if (cancelled(id) && !blow.blowing) {
        finish(id, attempts, 'user-stop', startedAt)
        return
      }
      const relative = blow.points.map((point, index) => ({
        t: index === 0 ? 0 : point.t - blow.points[0].t,
        flowLpm: point.flowLpm,
      }))
      const attempt = analyzeBlow(samplesFromDeviceFlow(relative), attemptNo)
      attempts.push(attempt)
      if (!attempt.acceptable && attempt.failures[0]) options.speak(redoHint(attempt.failures[0]))
      const acceptable = attempts.filter((item) => item.acceptable).length
      show(
        'PFT_TRIAL',
        attempt.acceptable ? '本次可接受' : '本次需重做',
        `FEV1 ${attempt.fev1L.toFixed(2)}L`,
      )
      await waitFor(id, 3500, () => false)
      if (cancelled(id)) {
        finish(id, attempts, 'user-stop', startedAt)
        return
      }
      if (acceptable >= PFT_TARGET_ACCEPTABLE) {
        finish(id, attempts, 'three-acceptable', startedAt)
        return
      }
      if (attempts.length >= PFT_MAX_ATTEMPTS) {
        finish(id, attempts, 'max-attempts', startedAt)
        return
      }
      show('PFT_REST', `已获得 ${acceptable} 次有效吹气`, `第 ${attempts.length + 1} 次尝试`)
      await waitFor(id, 3000, () => false)
    }
    finish(
      id,
      attempts,
      attempts.filter((item) => item.acceptable).length >= PFT_TARGET_ACCEPTABLE ? 'three-acceptable' : 'max-attempts',
      startedAt,
    )
  }

  const start = () => {
    const id = runIdRef.current + 1
    runIdRef.current = id
    reportedRef.current = false
    pausedRef.current = false
    stopRef.current = false
    void runSession(id, new Date())
  }

  const pause = () => {
    if (!screen.active || pageRef.current === 'PFT_DONE' || pageRef.current === 'PFT_PAUSE') return
    pausedPageRef.current = pageRef.current
    pausedCopyRef.current = { upper: screen.upper, lower: screen.lower }
    pausedMeterRef.current = meterRef.current
    pausedRef.current = true
    show('PFT_PAUSE', '已暂停', screen.lower || '按确认继续', false, screen.attempt)
  }

  const resume = () => {
    if (!pausedRef.current) return
    pausedRef.current = false
    const waiting = resumeWaitRef.current.splice(0)
    waiting.forEach((resolve) => resolve())
    const previous = pausedCopyRef.current
    show(pausedPageRef.current, previous.upper || '继续检查', previous.lower, pausedMeterRef.current, attemptRef.current)
  }

  const finishEarly = () => {
    if (!screen.active) return
    stopRef.current = true
    pausedRef.current = false
    const waiting = resumeWaitRef.current.splice(0)
    waiting.forEach((resolve) => resolve())
  }

  const reset = () => {
    runIdRef.current += 1
    stopRef.current = true
    pausedRef.current = false
    const waiting = resumeWaitRef.current.splice(0)
    waiting.forEach((resolve) => resolve())
    setScreen({ active: false, meter: false, attempt: 0, upper: '', lower: '' })
  }

  return { screen, start, pause, resume, finishEarly, reset, paused: () => pausedRef.current }
}
