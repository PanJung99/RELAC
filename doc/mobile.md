# 移动端

`apps/mobile` 使用 React Native + Expo，面向 Android / iOS。App 自动搜索同一局域网内的后端，找到一个时自动连接，找到多个时选择电脑，无需填写地址。

后端启动后发布 `_relac._tcp` 服务。App 获取地址后请求 `/api/instance` 确认实例，再使用现有 HTTP API 和 `/api/chat` WebSocket。手机与电脑需要能够互相访问，电脑防火墙需要允许后端及 mDNS 通信。

后端使用系统默认路由对应的 IPv4 网卡发送组播，并只发布该网卡的地址。

聊天页默认点击录音，再次点击发送。切换到按住说话后，按下可打断角色，松开发送，上滑松开取消。录音不足 300 毫秒时自动取消。

模型服务在电脑 Web 端配置。App 进入后台时停止录音和播放、关闭会话，返回后重新连接。麦克风权限已授权时直接准备录音；申请权限期间保留会话，页面恢复前台后再继续。

## 开发

原生局域网发现模块需要开发构建，不能使用 Expo Go。Android 构建需要 JDK 和 Android SDK，iOS 构建需要 macOS 和 Xcode。

首次构建并安装 Android 开发版：

```sh
pnpm --filter @relac/mobile android
```

后续在项目根目录运行 `pnpm dev`，会同时启动后端、Web 和移动端开发服务。手机打开已安装的开发版连接 Metro 开发服务；应用运行后会独立发现 RELAC 后端。

iOS 在 Mac 上使用 `pnpm --filter @relac/mobile ios`。原生工程由 Expo 配置生成，不纳入 Git；修改原生模块或权限配置后需要重新构建 App。

## Android APK 构建

安装项目依赖后，在根目录执行 `pnpm build:android`，产物为 `dist/android/relac.apk`，包含页面代码，不需要连接 Metro。

构建脚本位于 `scripts/android/build.mjs`。优先使用 `ANDROID_HOME`；未设置时读取同目录的 `local.json`，可复制 `local.example.json` 后填写本机 SDK 路径。相对路径以配置文件所在目录为基准。`local.json` 不提交 Git，CI 准备好 JDK、Android SDK 并设置 `ANDROID_HOME` 后执行同一命令即可。`pnpm build:android --check` 仅检查 SDK 路径配置。

当前 APK 使用生成工程的测试签名，正式发布的固定签名密钥尚未配置。

项目使用 pnpm 的 `hoisted` 依赖布局，并限制 CMake 中间文件路径长度，以兼容 Windows 原生构建。构建脚本限制并行度，减少内存占用。
