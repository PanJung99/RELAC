# 技术栈

- 后端：Node.js、TypeScript、NestJS
- Web：React、TypeScript、Vite
- Android / iOS：React Native、Expo
- 模型调用：Vercel AI SDK
- 数据库：PGlite、pgvector
- ORM 与迁移：Drizzle ORM、Drizzle Kit

## 项目结构

采用 Monorepo，Web 与移动端分别组织页面和布局。共享包根据实际复用需求提取，按具体职责命名；以下为初步结构示意，随实现调整。

```text
apps/
  server/       NestJS 后端
  web/          React Web
  mobile/       React Native + Expo，覆盖 Android / iOS
packages/
  contracts/    前后端共享的接口类型与数据约定
  client/       API 调用、对话状态
  ui/           可跨端复用的组件
```
