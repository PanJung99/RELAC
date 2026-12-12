# 后端接口

HTTP 接口前缀为 `/api`，语音连接为 `/api/chat`（本地 `ws://localhost:3000/api/chat`，HTTPS 部署使用 `wss://`）。当前按单用户实例组织数据。

## HTTP

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/health` | 存活检查 |
| GET | `/api/instance` | 返回实例名称、标识和协议版本，供 App 确认局域网发现结果 |
| GET | `/api/settings` | 查看三类服务配置，未配置的类别返回 `null` |
| GET / PUT | `/api/settings/:key` | 读取或保存 `llm`、`asr`、`tts` 配置 |
| GET / POST | `/api/characters` | 列出或创建角色 |
| GET / PATCH / DELETE | `/api/characters/:id` | 查看、修改或删除角色；有关联会话时禁止删除 |
| POST | `/api/characters/:id/conversation` | 继续该角色最近的会话，没有时创建 |
| GET | `/api/conversations?characterId=1` | 列出最近 100 个会话，可按角色过滤 |
| GET / DELETE | `/api/conversations/:id` | 查看或删除会话；使用中返回 409 |
| GET | `/api/conversations/:id/messages?before=20&limit=50` | 按位置读取历史消息，返回结果升序；`before` 不包含该位置，`limit` 最大 100 |

创建角色的请求体为 `{ "name": "Ada", "systemPrompt": "You are Ada." }`。可选字段 `difficulty` 接受 `A1`、`A2`、`B1`、`B2`、`C1`、`C2`，默认 `null` 表示难度不限。PATCH 可单独修改该字段，传 `null` 恢复不限。

保存服务配置的请求体示例：

```json
{
  "baseURL": "https://your-provider.example/v1",
  "model": "your-model",
  "apiKey": "your-key",
  "voice": "your-voice"
}
```

`baseURL` 填写 API 根地址。当前使用 OpenAI 兼容协议：LLM 调用 `chat/completions`，ASR 调用 `audio/transcriptions`，TTS 调用 `audio/speech`。LLM 专用字段 `contextWindow` 为大于 2048 的整数，默认 32768，包含预留的 2048 个输出 Token。三个类别独立配置，`voice` 在 TTS 配置中必填。无需密钥的本地服务可以省略 `apiKey`。

PUT 保存该类别的完整配置；省略 `apiKey` 会保留已有密钥，传空字符串则清除。读取接口返回 `hasApiKey`，不会返回密钥原文。配置保存在数据库中。

## WebSocket 语音对话

控制消息使用 JSON 文本帧，音频使用二进制帧。服务端发送 `connected` 后，客户端按以下顺序交互：

1. 发送 `{ "type": "session.start", "characterId": 1 }`，等待 `session.ready`。事件携带当前 `conversation`，重复进入同一角色继续原会话。
2. 发送 `{ "type": "audio.start", "mimeType": "audio/webm;codecs=opus" }`，等待 `audio.ready`。
3. 分块发送同一段录音的二进制内容，最后发送 `{ "type": "audio.end" }`。边界由客户端确定；后端收到结束消息后调用 ASR。音频类型支持 WebM、Ogg、WAV、MP4、MP3，具体编码仍须由所选 ASR 服务支持。
4. 接收 `transcript`（含用户 `message`）、`assistant.start`（含角色消息），随后接收 `assistant.delta`（含 `messageId` 和增量 `text`）、`assistant.completed`（含 `messageId` 和完整 `content`）。
5. 收到 `audio.output.start`（含 `messageId`、`mimeType`、`byteLength`）后，按顺序收集二进制音频帧，直到 `audio.output.end`。当前 TTS 请求 MP3 输出，客户端拼接完整音频后播放。
6. 实际开始播放时发送 `{ "type": "playback.started", "messageId": 2 }`；播完发送 `playback.completed`，播放失败发送 `playback.failed`，均携带相同 `messageId`。
7. 收到 `turn.completed` 后开始下一轮。播放完成不能以收齐音频代替。

录音期间可发送 `audio.cancel` 丢弃已上传的音频并释放会话。生成回复、合成语音或播放期间，可停止本地播放并发送 `turn.interrupt`，随后发送下一轮 `audio.start`。服务端先返回 `turn.interrupted`，再处理下一轮。若回执携带 `messageId`，`discarded: true` 表示移除未生成完的回复，`false` 表示全文按播放完成处理。

处理期间还会发送 `state` 事件，`state` 值为 `transcribing` 或 `synthesizing`。错误事件格式为 `{ "type": "error", "message": "..." }`。

用户消息的可选字段 `assessment` 包含 `status`（pending、completed、error）和 `issues`。口语评估结束时独立推送 `{ "type": "assessment", "messageId": 1, "assessment": { "status": "completed", "issues": [] } }`，不改变语音状态。历史消息也会返回已保存的评估。每条建议包含 id、type、category、label、original、replacement、correctedSentence 和 explanation。

每个会话同一时间处理一轮语音，等待播放回报期间仍占用。每帧最大 1 MiB，每段录音总计最大 10 MiB，录音最多等待 90 秒，音频发送完成后最多等待播放回报 180 秒。发生超时或处理失败后，可重新发送 `audio.start`。连接断开会终止处理并释放会话；需要重新建立连接并发送 `session.start`。

ASR 当前按整段录音识别，LLM 文字流式返回，TTS 在完整回复生成后合成完整音频。历史消息持续保存，角色上下文使用本会话的滚动摘要与尚未摘要的近期有效消息，按 Token 预算从最早的整轮开始裁剪；用户消息须识别完成，角色消息须生成完成且播放完成。服务重启时遗留的生成中、未确认播完状态会标记为失败。
