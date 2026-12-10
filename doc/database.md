# 数据库设计

本版为角色语音对话的数据库设计草案，尚未建表。

## 表关系

```mermaid
erDiagram
    characters ||--o{ conversations : "角色的会话"
    conversations ||--o{ messages : "会话中的消息"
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

## 约束和索引

- 必填字段设为 `NOT NULL`，状态值使用 `CHECK` 约束。
- `messages(conversation_id, position)` 唯一，按该顺序恢复对话；分配顺序时由后端保证同一会话内串行写入。
- 删除会话时级联删除所属消息；仍有关联会话的角色限制直接删除。
- `conversations(updated_at)` 用于按最近活动时间列出会话。
- 时间统一使用带时区时间戳；`created_at` 默认当前时间，`updated_at` 由后端在更新记录时维护。

具体字段定义以确认后的 Drizzle schema 为准，数据库变更通过迁移执行。
