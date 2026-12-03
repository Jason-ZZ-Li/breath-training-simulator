/**
 * 预计值只能从这里来。
 * 本文件里的演示方程是假的分布，用来看界面；它不是 GLI，也不能拿来判读。
 * 正常与否只看该方程自己的 LLN / z，不使用固定升数、80% 预计值或 0.70。
 */

export type ReferenceSex = 'male' | 'female'

export type ReferenceSubject = {
  sex: ReferenceSex | ''
  ageYears: number | null
  heightCm: number | null
}

export type ReferenceMetricId = 'PEF' | 'FEV1' | 'FVC' | 'FEV1FVC'

export type ReferenceDistribution = {
  predicted: number
  sd: number
  /** 该指标的方程是否提供上限。没有就不算 ULN。 */
  hasUpper: boolean
}

export type ApplicableReference = {
  applicable: true
  simulated: boolean
  name: string
  version: string
  population: string
  ageRange: string
  metrics: Partial<Record<ReferenceMetricId, ReferenceDistribution>>
}

export type ReferenceLookup =
  | { applicable: false; reason: string }
  | ApplicableReference

export type ReferenceEquationProvider = {
  id: string
  label: string
  lookup: (subject: ReferenceSubject) => ReferenceLookup
}

const LLN_Z = -1.645

export const zScore = (measured: number, distribution: ReferenceDistribution) => (
  distribution.sd > 0 ? (measured - distribution.predicted) / distribution.sd : 0
)

export const lowerLimit = (distribution: ReferenceDistribution) => (
  distribution.predicted + LLN_Z * distribution.sd
)

export const upperLimit = (distribution: ReferenceDistribution) => (
  distribution.hasUpper ? distribution.predicted - LLN_Z * distribution.sd : null
)

export const referenceStatus = (measured: number, distribution: ReferenceDistribution | undefined) => {
  if (!distribution) return '无参考'
  const z = zScore(measured, distribution)
  if (z < LLN_Z) return '低于参考范围'
  const uln = upperLimit(distribution)
  if (uln !== null && measured > uln) return '高于参考人群范围'
  return '在参考范围内'
}

const noneProvider: ReferenceEquationProvider = {
  id: 'none',
  label: '不使用参考方程',
  lookup: () => ({ applicable: false, reason: '暂无适用参考值' }),
}

/**
 * 正常成年人的群体均值，只为调试界面画出对比。
 * 不按身高、年龄做个人预计，也不是 GLI 或其他已发表方程。
 */
const adultMetrics = {
  either: {
    FEV1: { predicted: 3.5, sd: 0.6, hasUpper: false },
    FVC: { predicted: 4.25, sd: 0.7, hasUpper: false },
    FEV1FVC: { predicted: 0.81, sd: 0.055, hasUpper: true },
    PEF: { predicted: 7.45, sd: 1.3, hasUpper: false },
  },
  male: {
    FEV1: { predicted: 4, sd: 0.5, hasUpper: false },
    FVC: { predicted: 4.9, sd: 0.55, hasUpper: false },
    FEV1FVC: { predicted: 0.8, sd: 0.05, hasUpper: true },
    PEF: { predicted: 8.5, sd: 1.1, hasUpper: false },
  },
  female: {
    FEV1: { predicted: 3, sd: 0.4, hasUpper: false },
    FVC: { predicted: 3.6, sd: 0.45, hasUpper: false },
    FEV1FVC: { predicted: 0.82, sd: 0.05, hasUpper: true },
    PEF: { predicted: 6.4, sd: 0.9, hasUpper: false },
  },
} satisfies Record<string, ApplicableReference['metrics']>

const adultNormalProvider: ReferenceEquationProvider = {
  id: 'adult-normal',
  label: '正常成年人',
  lookup: (subject) => {
    if (subject.ageYears !== null && !Number.isFinite(subject.ageYears)) {
      return { applicable: false, reason: '年龄无法识别，暂无适用参考值' }
    }
    if (subject.ageYears !== null && subject.ageYears < 18) {
      return { applicable: false, reason: '已填写的年龄低于 18 岁，不适用正常成年人参考' }
    }
    const sex = subject.sex === 'male' || subject.sex === 'female' ? subject.sex : 'either'
    return {
      applicable: true,
      simulated: true,
      name: '正常成年人',
      version: '群体参考',
      population: sex === 'male' ? '正常成年男性' : sex === 'female' ? '正常成年女性' : '正常成年人',
      ageRange: '18 岁及以上；不按个人身高换算',
      metrics: adultMetrics[sex],
    }
  },
}

const demoInRange = (subject: ReferenceSubject) => {
  if (subject.sex !== 'male' && subject.sex !== 'female') return '未填写性别，暂无适用参考值'
  if (subject.ageYears === null || subject.heightCm === null) return '未填写年龄或身高，暂无适用参考值'
  if (subject.ageYears < 18 || subject.ageYears > 80) return '年龄不在演示方程的 18–80 岁范围内，暂无适用参考值'
  if (subject.heightCm < 145 || subject.heightCm > 200) return '身高不在演示方程的 145–200 cm 范围内，暂无适用参考值'
  return ''
}

/** 系数是为了让界面有一条分布，故意不用任何已发表方程。 */
const demoProvider: ReferenceEquationProvider = {
  id: 'demo-sim-1',
  label: '演示方程 DEMO-SPIRO-1（模拟数据，不用于临床判读）',
  lookup: (subject) => {
    const blocked = demoInRange(subject)
    if (blocked) return { applicable: false, reason: blocked }
    const age = subject.ageYears ?? 0
    const heightM = (subject.heightCm ?? 0) / 100
    const male = subject.sex === 'male'
    const fev1 = Math.max(0.8, heightM * heightM * (male ? 1.15 : 1.02) - Math.max(0, age - 25) * 0.02)
    const fvc = fev1 * (male ? 1.24 : 1.21)
    const ratio = (male ? 0.79 : 0.81) - Math.max(0, age - 25) * 0.0015
    const pef = fev1 * (male ? 2.2 : 2.1)
    return {
      applicable: true,
      simulated: true,
      name: 'DEMO-SPIRO-1',
      version: '0.1-simulated',
      population: '非真实人群，仅供界面演示',
      ageRange: '18–80 岁，身高 145–200 cm',
      metrics: {
        FEV1: { predicted: fev1, sd: male ? 0.42 : 0.38, hasUpper: false },
        FVC: { predicted: fvc, sd: male ? 0.48 : 0.42, hasUpper: false },
        FEV1FVC: { predicted: ratio, sd: 0.05, hasUpper: true },
        PEF: { predicted: pef, sd: male ? 0.9 : 0.8, hasUpper: false },
      },
    }
  },
}

export const referenceProviders: ReferenceEquationProvider[] = [adultNormalProvider, noneProvider, demoProvider]

export const lookupReference = (providerId: string, subject: ReferenceSubject): ReferenceLookup => {
  const provider = referenceProviders.find((item) => item.id === providerId) ?? noneProvider
  return provider.lookup(subject)
}
