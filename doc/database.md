# 数据库设计

本版为角色语音对话的初版数据库设计，已提供 Drizzle schema 和建表迁移。

## 表关系

```mermaid
erDiagram
    characters ||--o{ conversations : "角色的会话"
    conversations ||--o{ messages : "会话中的消息"
    conversations ||--o{ model_requests : "模型调用记录"
    messages |o--o{ model_requests : "对应消息"
```

`settings` 独立保存运行配置。

## settings：运行配置

参考 Project-ECHO，按配置类别保存，每个类别一行。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| key | text，主键 | 配置类别，如 `llm`、`asr`、`tts` |
| value | jsonb | 该类别的配置内容，如服务地址、API Key、模型或声音选择 |
| version | integer | 该类别配置的数据结构版本 |
| updated_at | timestamptz | 最后更新时间 |

配置内容由各类别对应的校验规则约束，不能把任意 JSON 直接作为有效配置使用。

## characters：角色

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| id | integer，自增主键 | 角色 ID |
| name | text | 角色名称 |
| system_prompt | text | 定义角色身份和说话方式的基础提示词 |
| created_at | timestamptz | 创建时间 |
| updated_at | timestamptz | 最后更新时间 |

## conversations：会话

一次会话对应一个角色，消息归属于会话。

进入角色时默认继续其最近的会话，没有会话时创建。退出页面或断开语音连接不会新建会话。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| id | integer，自增主键 | 会话 ID |
| character_id | integer，外键 | 关联 `characters.id` |
| title | text，可空 | 会话标题 |
| created_at | timestamptz | 创建时间 |
| updated_at | timestamptz | 最后活动时间，新增消息或更新消息内容、状态时更新 |

## messages：消息

每条用户发言、角色回复各占一行。消息 ID 同时用于关联本次回复的文字、语音和播放状态。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| id | integer，自增主键 | 消息 ID |
| conversation_id | integer，外键 | 关联 `conversations.id` |
| position | integer | 消息在会话中的顺序，从 1 开始 |
| role | text | `user` 或 `assistant` |
| content | text | 用户识别确认后的文本，或角色回复；生成中允许为空字符串 |
| generation_status | text | `generating`、`completed`、`failed` |
| playback_status | text，可空 | `not_started`、`playing`、`completed`、`failed` |
| created_at | timestamptz | 创建时间 |
| updated_at | timestamptz | 最后更新时间 |

用户消息在语音识别确认后写入，`generation_status` 为 `completed`，`playback_status` 为空。角色回复开始生成时创建消息，随后更新内容和状态；生成失败时保留已生成的部分文字，并标记为 `failed`。

角色回复的生成状态与播放状态独立：开始播放时回复可能仍在生成。播放完成由前端播放端回报，后端不能根据生成结束或音频发送结束直接认定播放完成。

## model_requests：模型调用记录

LLM、ASR、TTS 每次调用各占一行，在请求前写入，结束后补充结果。同一轮对话的调用共享 `request_id`，每条调用通过自己的 `id` 更新。模型调用成功与后续处理、播放是否成功分别记录。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| id | integer，自增主键 | 记录 ID |
| request_id | text | 本轮请求标识，同时用于错误日志，允许多条调用共享 |
| kind | text | `llm`、`asr`、`tts` |
| conversation_id | integer，外键 | 所属会话 |
| message_id | integer，外键，可空 | ASR 对应用户消息，LLM、TTS 对应角色回复；ASR 识别失败时尚无消息 |
| base_url / model | text | 调用地址与模型 |
| status | text | `pending`、`completed`、`error` |
| request | jsonb | 请求参数；ASR 仅保存模型、音频格式及字节数，不含音频正文和 API Key |
| response | jsonb，可空 | LLM 为原样回复字符串，ASR 为识别结果对象，TTS 为音频格式和字节数；失败时保留已有结果 |
| error | jsonb，可空 | 错误类型、信息、堆栈及上游状态码、错误响应等可用信息 |
| finish_reason | text，可空 | SDK 返回的生成结束原因 |
| input_quantity / input_unit | numeric(24,6) / text，可空 | 总输入量及单位 |
| output_quantity / output_unit | numeric(24,6) / text，可空 | 总输出量及单位 |
| cached_input_quantity | numeric(24,6)，可空 | 输入中缓存命中的数量，包含在总输入量内，单位沿用 `input_unit` |
| raw_usage | jsonb，可空 | SDK 或上游返回的用量对象，保留推理等细分信息；未返回时为空 |
| duration_ms | integer，可空 | 调用总耗时，毫秒 |
| created_at / first_chunk_at / completed_at | timestamptz | 请求创建、首个非空文本分片、结束时间；后两者在尚未发生时为空 |

LLM 的输入、输出使用 `token`，推理 Token 已包含在输出量中，细分保留在 `raw_usage`。ASR 优先记录上游明确返回的 Token 用量，否则将明确返回的音频时长以 `second` 记录为输入量，不根据请求耗时或转写文字估算时长。TTS 记录实际提交文本的 Unicode 码点数，单位为 `character`；当前音频响应不提供输出计量，输出量保持为空。字符数表示提交量，不代表供应商账单口径。

不适用或未返回的数量保持 `NULL`，明确返回的零保存为零。音频字节数仅用于排查，不作为 Token、时长或字符用量。输入量和输出量必须分别按各自单位汇总，不能跨单位相加。

LLM 空正文按调用错误记录，同时保留结束原因和用量。业务消费提前结束后，独立分支继续读取模型流并保存结果；服务重启时将三类调用遗留的 `pending` 记录标为错误。ASR 成功并创建消息后补充用户消息关联。删除会话或消息时级联删除对应调用记录。

可以直接对普通数值列聚合，例如：

```sql
SELECT kind, model, input_unit, output_unit,
       SUM(input_quantity) AS input_total,
       SUM(output_quantity) AS output_total,
       SUM(cached_input_quantity) AS cached_input_total
FROM model_requests
GROUP BY kind, model, input_unit, output_unit;
```

ASR、LLM、TTS 和播放异常通过后端错误日志记录阶段、请求标识、会话和消息标识，以及可用的错误详情；正常调用不输出逐阶段日志。音频正文和请求头不写入诊断记录。

## 约束和索引

- 必填字段设为 `NOT NULL`，状态值使用 `CHECK` 约束。
- `messages(conversation_id, position)` 唯一，按该顺序恢复对话；分配顺序时由后端保证同一会话内串行写入。
- 删除会话时级联删除所属消息；仍有关联会话的角色限制直接删除。
- `conversations(updated_at)` 用于按最近活动时间列出会话。
- 时间统一使用带时区时间戳；`created_at` 默认当前时间，`updated_at` 由后端在更新记录时维护。

字段定义见 `apps/server/src/database/schema.ts`，SQL 迁移见同目录下的 `migrations/`。数据库变更通过迁移执行。
