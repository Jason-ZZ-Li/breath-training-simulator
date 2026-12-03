# 呼吸训练器流程调试工具

## 启动

项目包含本地 Node 22，因此不会修改系统全局 Node。

```bash
cp .env.example .env
```

在 `.env` 中填写 Cursor 用户 API Key 或团队服务账号 Key：

```dotenv
CURSOR_API_KEY=cursor_...
CURSOR_MODEL=auto
API_PORT=8787
```

API Key 可在 [Cursor Dashboard → Integrations](https://cursor.com/dashboard/integrations) 创建。不要把 `.env` 提交到版本库。

```bash
npm install
npm run dev
```

- 网页：<http://127.0.0.1:5173>
- 文献接口：<http://127.0.0.1:8787/api/health>

## 引导语音

训练引导使用微软神经 TTS（`zh-CN-XiaoxiaoNeural`）整句合成，音频缓存在 `.tts-cache/`。首次生成需能访问外网；失败时会回退到 macOS `say`（婷婷）。

可在 `.env` 调整：

```dotenv
TTS_VOICE=zh-CN-XiaoxiaoNeural
TTS_RATE=0.92
```

## 文献生成接口

`POST /api/generate-test-cases` 使用 `multipart/form-data`，文件字段名为 `literature`，支持 PDF、TXT、Markdown，最大15MB。

后端会先提取文字，再在隔离的临时目录中调用 Cursor SDK。生成结果只作为待审核用例；文献未明确报告的流量阈值会保留为0。

扫描版 PDF 暂不包含 OCR，需要先转换为可检索文本。
