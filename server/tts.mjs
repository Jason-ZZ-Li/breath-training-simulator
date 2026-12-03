import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createWriteStream, existsSync, statSync } from 'node:fs'
import { mkdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { finished } from 'node:stream/promises'
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts'

const execFileAsync = promisify(execFile)

const DEFAULT_VOICE = process.env.TTS_VOICE || 'zh-CN-XiaoxiaoNeural'
const DEFAULT_RATE = Number(process.env.TTS_RATE || 0.92)
const MAC_VOICE = process.env.TTS_MAC_VOICE || 'Tingting'

/** 训练引导常用语句，服务启动时预热缓存，减少首句等待 */
export const PREWARM_PHRASES = [
  '请慢慢吸气',
  '请慢慢呼气',
  '吸气',
  '呼气',
  '请轻轻屏住呼吸',
  '请缓缓呼气',
  '请稍作停顿，放松一下',
  '真棒，本次训练已经完成啦，谢谢您的配合',
  '训练方案已经准备好了，请按一下确认键，我们就可以开始了',
  '请先在设备上按一下确认键，再开始哦',
  '好的，我们继续',
  '好的，本次训练先到这里，有需要随时再开始',
  '请先连接设备，连接好了我们再开始',
  '请先加载训练方案哦',
  '训练正在进行中，请跟着引导一起做',
  '已切换到吸气训练',
  '已切换到呼气训练',
  '已切换到放松训练',
  '已切换到睡前训练',
  '已切换到运动前训练',
  '运动后慢呼吸引导',
  '睡前训练',
  '基础数据测量',
  '请自然呼吸',
  '测量完成',
  '肺功能检查',
  '深吸一口气，吸到最满',
  '然后立刻快速、用力地吹',
  '深吸一口气，吸到最满，然后立刻快速、用力地吹',
  '继续吹，直到吹不动为止',
  '请在机身上按确认键开始肺功能检查',
  '请跟着做，慢慢吸气',
  '请跟着做，慢慢呼气',
  '现在请吸气，先不要呼',
  '现在请呼气，先不要吸',
  '吸气太微弱了，请用力慢慢吸气',
  '呼气太微弱了，请用力慢慢呼气',
  '不要停，继续慢慢吸气',
  '不要停，继续慢慢呼气',
  '请吸气，吸够才会继续',
  '请开始用力的呼气',
  '请重新吸气重做，呼气时间过短',
  '请将呼气阻抗调节到1挡，然后点击确认键。',
  '您似乎没有在训练，请深呼吸后点击确认按钮进去呼气',
  '现在我们休息60秒，之后回来继续训练',
  '运动结束了。先顺着现在的呼吸对着呼吸训练器吹气和呼气，不用刻意调整。',
  '好了，现在我们尝试每一次呼气都比上次呼气呼长一点。',
  '呼吸已经慢下来了。引导停止。',
  '开始。',
  '请保持自然呼吸，不要憋气',
  '您似乎没有在训练，请口含咬嘴，点击确认按钮，跟随指令呼吸。',
  '您呼气或吸气的方向相反了，请口含咬嘴，点击确认按钮，跟随指令呼吸。',
  '您呼气或吸气太微弱了，请口含咬嘴，点击确认按钮，跟随指令用力呼吸。',
  '如果无法解决，请关机重新校准，如果还是无法解决，请联系商家。',
  '如果想结束训练，请双击确认键结束训练。',
  '您跟随的效果不太好，请口含咬嘴，点击确认按钮，跟随指令呼吸。',
  '设备断联，请重新连接。',
  '请听到吸气提示后，再开始吸气。',
  '请听到呼气提示后，再开始呼气。',
  '请马上用力吹出去',
  '这次气不够，下一次要快速用力吹',
  '下一次一开始就最快最用力',
  '中间不要停，一口气吹完',
  '请一直吹到吹不动',
  '运动前训练',
  '运动后慢呼吸引导',
  '好的，已选择吸气训练，我们开始吧。请慢慢吸气',
  '好的，已选择呼气训练，我们开始吧。请慢慢吸气',
  '好的，已选择放松训练，我们开始吧。请慢慢吸气',
  '好的，已选择运动前训练，我们开始吧。请慢慢吸气',
  '好的，现在为您演示正常使用。已选择运动后慢呼吸引导，我们开始吧。',
  '好的，现在为您演示正常使用。已选择吸气训练，我们开始吧。',
  '欢迎使用慧健妥呼吸训练器。',
  '校准中。',
  '校准完成。',
  '校准失败，请保持无气流，再次按确认键。',
  '请选择训练模式。',
  '1', '2', '3', '4', '5', '6', '7', '8', '9', '0',
]

const pending = new Map()
let synthesizeChain = Promise.resolve()
let ttsInstancePromise = null

const getTts = async () => {
  if (!ttsInstancePromise) {
    ttsInstancePromise = (async () => {
      const tts = new MsEdgeTTS()
      await tts.setMetadata(DEFAULT_VOICE, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3)
      return tts
    })().catch((error) => {
      ttsInstancePromise = null
      throw error
    })
  }
  return ttsInstancePromise
}

const hashText = (text) =>
  createHash('sha1').update(`${DEFAULT_VOICE}|${DEFAULT_RATE}|${text}`).digest('hex')

const enqueue = (task) => {
  const next = synthesizeChain.then(task, task)
  synthesizeChain = next.then(() => undefined, () => undefined)
  return next
}

const MIN_AUDIO_BYTES = 800

const audioBytes = (path) => {
  try {
    return statSync(path).size
  } catch {
    return 0
  }
}

const synthesizeWithEdge = async (text, audioPath) => {
  const tts = await getTts()
  const { audioStream } = tts.toStream(text, { rate: DEFAULT_RATE })
  const writeStream = createWriteStream(audioPath)
  audioStream.pipe(writeStream)
  await finished(writeStream)
  if (audioBytes(audioPath) < MIN_AUDIO_BYTES) {
    await unlink(audioPath).catch(() => undefined)
    throw new Error('Edge TTS 音频为空')
  }
}

const synthesizeWithMacSay = async (text, wavPath) => {
  const aiffPath = `${wavPath}.aiff`
  try {
    await execFileAsync('say', ['-v', MAC_VOICE, '-r', '170', '-o', aiffPath, text])
    await execFileAsync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@22050', aiffPath, wavPath])
  } finally {
    if (existsSync(aiffPath)) await unlink(aiffPath).catch(() => undefined)
  }
  if (!existsSync(wavPath)) throw new Error('macOS 语音合成失败')
}

/**
 * @returns {Promise<{ path: string, contentType: string, engine: string }>}
 */
export const synthesizeToFile = async (cacheDir, text) => {
  const normalized = String(text || '').trim()
  if (!normalized) throw new Error('语音文本不能为空')
  if (normalized.length > 240) throw new Error('语音文本过长')

  const hash = hashText(normalized)
  const outDir = join(cacheDir, hash)
  const mp3Path = join(outDir, 'audio.mp3')
  const wavPath = join(outDir, 'audio.wav')

  if (audioBytes(mp3Path) >= MIN_AUDIO_BYTES) return { path: mp3Path, contentType: 'audio/mpeg', engine: 'cache' }
  if (audioBytes(mp3Path) > 0) await unlink(mp3Path).catch(() => undefined)
  if (audioBytes(wavPath) >= MIN_AUDIO_BYTES) return { path: wavPath, contentType: 'audio/wav', engine: 'cache' }
  if (audioBytes(wavPath) > 0) await unlink(wavPath).catch(() => undefined)

  if (pending.has(hash)) return pending.get(hash)

  const job = enqueue(async () => {
    await mkdir(outDir, { recursive: true })
    try {
      await synthesizeWithEdge(normalized, mp3Path)
      return { path: mp3Path, contentType: 'audio/mpeg', engine: 'edge-neural' }
    } catch (edgeError) {
      console.warn(
        '[tts] Edge 神经语音失败，改用本机语音：',
        edgeError instanceof Error ? edgeError.message : edgeError,
      )
      await synthesizeWithMacSay(normalized, wavPath)
      return { path: wavPath, contentType: 'audio/wav', engine: 'macos-say' }
    }
  }).finally(() => {
    pending.delete(hash)
  })

  pending.set(hash, job)
  return job
}

export const prewarmVoiceCache = async (cacheDir, phrases = PREWARM_PHRASES) => {
  await mkdir(cacheDir, { recursive: true })
  for (const phrase of phrases) {
    try {
      await synthesizeToFile(cacheDir, phrase)
    } catch (error) {
      console.warn('[tts] prewarm failed:', phrase, error instanceof Error ? error.message : error)
    }
  }
}
