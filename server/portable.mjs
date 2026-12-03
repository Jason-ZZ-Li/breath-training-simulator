import { exec } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import express from 'express'
import { prewarmVoiceCache, synthesizeToFile } from './tts.mjs'

const home = dirname(process.execPath)
const distDir = join(home, 'dist')
const ttsCacheDir = join(home, '.tts-cache')
const port = Number(process.env.API_PORT || 8787)

const app = express()
app.disable('x-powered-by')
app.use(express.json({ limit: '1mb' }))

const sendTtsAudio = async (text, response) => {
  const normalized = typeof text === 'string' ? text.trim() : ''
  if (!normalized) return response.status(400).json({ error: '请提供要朗读的文本。' })
  if (normalized.length > 240) return response.status(400).json({ error: '文本过长，请缩短后再试。' })
  try {
    const audio = await synthesizeToFile(ttsCacheDir, normalized)
    const buffer = await readFile(audio.path)
    response.setHeader('Content-Type', audio.contentType)
    response.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
    response.setHeader('X-TTS-Engine', audio.engine)
    return response.send(buffer)
  } catch (error) {
    const message = error instanceof Error ? error.message : '语音生成失败'
    console.error('[tts]', message)
    return response.status(500).json({ error: message })
  }
}

app.get('/api/health', (_request, response) => {
  response.json({ ok: true, portable: true })
})

app.get('/api/tts', async (request, response) => {
  await sendTtsAudio(request.query.text, response)
})

app.post('/api/tts', async (request, response) => {
  await sendTtsAudio(request.body?.text, response)
})

app.post('/api/generate-test-cases', (_request, response) => {
  response.status(503).json({ error: '简易版不包含文献生成。' })
})

if (!existsSync(distDir)) {
  console.error('找不到页面文件。请把 dist 文件夹和本程序放在一起。')
  process.exit(1)
}

app.use(express.static(distDir))
app.get(/.*/, (request, response, next) => {
  if (request.path.startsWith('/api/')) return next()
  response.sendFile(join(distDir, 'index.html'))
})

const openBrowser = (url) => {
  if (process.platform === 'win32') exec(`cmd /c start "" "${url}"`)
  else if (process.platform === 'darwin') exec(`open "${url}"`)
  else exec(`xdg-open "${url}"`)
}

app.listen(port, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${port}`
  console.log('呼吸训练器已启动。')
  console.log(url)
  console.log('请勿关闭此窗口，关闭后程序会退出。')
  openBrowser(url)
  void prewarmVoiceCache(ttsCacheDir).catch((error) => {
    console.warn('[tts]', error instanceof Error ? error.message : error)
  })
})
