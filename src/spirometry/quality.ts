import type { BlowAttempt } from './types'

export type QualityGrade = 'A' | 'B' | 'C' | 'D' | 'E' | 'F'

/** 只描述可接受吹气之间的重复性，不表示疾病。差值单位为升。 */
export const repeatabilityGrade = (values: number[]): QualityGrade => {
  const ordered = [...values].sort((left, right) => right - left)
  if (ordered.length === 0) return 'F'
  if (ordered.length === 1) return 'E'
  const gap = ordered[0] - ordered[1]
  if (ordered.length >= 3 && gap <= 0.15) return 'A'
  if (gap <= 0.15) return 'B'
  if (gap <= 0.2) return 'C'
  if (gap <= 0.25) return 'D'
  return 'E'
}

export const bestTwoGap = (values: number[]) => {
  const ordered = [...values].sort((left, right) => right - left)
  if (ordered.length < 2) return null
  return ordered[0] - ordered[1]
}

export const acceptableValues = (attempts: BlowAttempt[], pick: (attempt: BlowAttempt) => number) => (
  attempts.filter((attempt) => attempt.acceptable).map(pick)
)

export const bestOf = (attempts: BlowAttempt[], pick: (attempt: BlowAttempt) => number) => {
  const pool = attempts.filter((attempt) => attempt.acceptable)
  const source = pool.length > 0 ? pool : attempts
  return source.reduce((best, attempt) => (pick(attempt) > pick(best) ? attempt : best))
}
