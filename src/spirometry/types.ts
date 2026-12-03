export type BlowSample = {
  /** 从本次呼气检测到起点起的秒 */
  t: number
  /** 呼气为正，L/s */
  flowLps: number
  /** 从检测到的呼气起点积分的容积，L */
  volumeL: number
}

export type BlowFailure =
  | 'no-effort'
  | 'slow-start'
  | 'slow-rise'
  | 'cough'
  | 'no-plateau'

export type BlowAttempt = {
  index: number
  pefLps: number
  fev1L: number
  fvcL: number
  ratio: number
  fetSec: number
  bevL: number
  acceptable: boolean
  failures: BlowFailure[]
  samples: BlowSample[]
  /** 回推后的时间零点，相对采样起点的秒 */
  t0: number
  pefTimeSec: number
}

export type SpirometryEndReason = 'three-acceptable' | 'max-attempts' | 'user-stop'

export type SpirometryReport = {
  startedAt: string
  endedAt: string
  source: 'simulated' | 'live'
  deviceId: string
  calibrated: boolean
  endReason: SpirometryEndReason
  attempts: BlowAttempt[]
}

export const PFT_MAX_ATTEMPTS = 8
export const PFT_TARGET_ACCEPTABLE = 3
