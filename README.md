# 多AI协同（Multi-AI）

**简体中文** | [English](README.en.md)

[![Repository](https://img.shields.io/badge/Repository-navysummer%2Fmulti--ai-1556e8?style=flat-square)](https://github.com/navysummer/multi-ai)
[![Release](https://img.shields.io/github/v/release/navysummer/multi-ai?style=flat-square&label=Release)](https://github.com/navysummer/multi-ai/releases)
[![Platforms](https://img.shields.io/badge/Platforms-macOS%20%7C%20Windows%20%7C%20Linux%20%7C%20Android%20%7C%20iOS-2ea44f?style=flat-square)](#下载与安装)
[![License](https://img.shields.io/badge/License-Apache--2.0-blue?style=flat-square)](LICENSE)

> **仓库**：[github.com/navysummer/multi-ai](https://github.com/navysummer/multi-ai)

[快速开始](#3-分钟快速开始) · [核心功能](#核心功能) · [界面预览](#界面预览) · [下载与安装](#下载与安装) · [本地开发](#本地开发)

---

**多AI协同**是一款基于 Tauri 2 构建的跨平台 AI 多账号工作台（macOS / Windows / Linux / Android / iOS），支持 arm32、arm64、x86、x86_64 多架构。把多个平台的 AI 账号装进同一个应用，各自独立登录、互不串号，还能拉群协作、独立分 IP、同步到手机。

## 3 分钟快速开始

1. **装好打开**：从 [Releases](https://github.com/navysummer/multi-ai/releases) 下载对应平台与架构的安装包。macOS 若提示“已损坏”，拖进「应用程序」后执行 `xattr -rd com.apple.quarantine /Applications/多AI协同.app`；Windows 弹窗点「更多信息 → 仍要运行」；Linux 可选择 `.deb`、`.rpm` 或 `.AppImage`。
2. **添加第一个号**：左侧选平台 → 点右上角 **「+ 新增」** 登录。若 Google 登录被拦，在 Chrome 登录好后导出 Cookie 粘贴导入即可。
3. **按需再开进阶**：号多怕串 IP → 用内置 **代理池**；想在手机上用 → **扫码同步**；想让几个 AI 一起干活 → **拉群**。

> 完整图文步骤（含 Cookie 导入、代理池、Clash Verge 脚本、自建同步、控电脑与 MCP）见 **[使用指南](https://github.com/navysummer/multi-ai/blob/main/README.md)**。

## 支持平台

| 平台 | 说明 |
| --- | --- |
| **Muse · Meta** | 独立隔离、原生协议直连、富媒体回传、额度与邮箱同步 |
| **Hark** | 独立隔离、原生协议直连、浏览器 OAuth 登录、每日/每月额度同步 |
| **Cue · Manus** | 原生流式协议、多角色（官方 Agent 同步 + 自定义角色不串聊）、积分同步 |
| **小豆 · 豆包** | 纯协议直连（手机号验证码 / 扫码 / Cookie） |
| **ChatGPT · Dot** | 官方 OAuth 登录、原生通道、5 小时 / 周限额与 Credits 同步 |
| **Gemini · Google** | 支持 Cookie 导入接入 |
| **自定义站点 / API / CLI** | 内置 ChatGPT、Claude、Gemini、DeepSeek、Kimi、Grok 预设，也支持任意 AI 网站与 OpenAI 兼容 API |

## 核心功能

- **多账号隔离 & 实时额度**：系统原生隔离容器，升级保留登录态（SQLite 本地存储）；紧凑展示剩余额度与重置时间（桌面端悬浮 2 秒展开详情），支持轻量聊天 ↔ 网页窗口一键切换。
- **多 AI 群聊 & 媒体解析**：支持 **并行讨论 / 评审流 / A2A 接力 / 指挥官派活** 4 种模式与 `@渠道` 自动切号；支持大视频拖拽上传（500MB 分片）、PDF / Word / Excel 文本提取与内联预览、跨端视频一键下载（移动端直存系统相册）。
- **创作工作台 / 无限画布（Pro）**：支持多参考图生视频、自定义视频时长（最高 30s+），也可在单聊/群聊中直接让 AI 生成并驱动画布工作流。
- **本地 OpenAI 兼容 API 网关**：桌面端内置本地 API 网关，支持账号池路由、failover、并发控制、额度路由与冷却，兼容 OpenAI 风格 `/v1/chat/completions`。
- **一键群发（桌面 + 移动端）**：设置页独立「一键群发」Tab（移动端「我」页直达），自动隐藏未登录渠道，支持预置/自定义提示词向所选渠道全部已登录账号并发发送。
- **五端代理池（内置 sing-box）**：macOS / Windows / Linux / iOS / Android 均支持订阅解析、按 Muse / Hark / Cue 等目标平台连通性直测与热连接真实 RTT、绕过系统 TUN、Resin 动态换 IP 与二级中转；桌面端兼容 Clash Verge 多端口。
- **端到端加密同步**：支持局域网扫码直传（3 分钟失效）、可选 Cloudflare 加密中转、Docker / CF Workers 自建 WebSocket 实时同步、WebDAV 与 `.mai` 加密备份，完整同步 Meta 子域 Cookie（只增不删合并）。
- **本地 MCP 服务 & 控电脑**：桌面端内置 `127.0.0.1` Bearer 鉴权 MCP 服务（不暴露 Cookie），外部 Agent 可查询/调用各登录账号及画布工作流；支持 10 项桌面工具、高危审批、`Cmd/Ctrl+Shift+Esc` 急停与手机远程控电脑。
- **扩展 · 消息通道 · 跨端体验**：Chrome / Edge 侧栏伴侣扩展（自动热更新）、微信 iLink / QQ 机器人、Markdown 全局笔记本；五端暗色主题、Liquid Glass 与国风外观、多屏协作、免费翻译、Android 16KB 页对齐与 iOS 中文系统弹窗。

## 界面预览

<p align="center">
  <img src="docs/screenshots/desktop-v05-overview.png" alt="桌面端主界面" width="90%" />
</p>

<p align="center">
  <img src="docs/screenshots/desktop-group-chat.png" alt="多 AI 群聊" width="49%" />
  <img src="docs/screenshots/desktop-v05-proxy-pool.png" alt="内置路由器代理池" width="49%" />
</p>

<p align="center">
  <img src="docs/screenshots/android-muse-accounts.png" alt="移动端账号与额度" width="210" />
  <img src="docs/screenshots/android-muse-chat.png" alt="移动端独立对话" width="210" />
  <img src="docs/screenshots/desktop-v05-cue-roles.png" alt="Cue 多角色" width="380" />
</p>

## 下载与安装

前往 [GitHub Releases](https://github.com/navysummer/multi-ai/releases) 下载（覆盖安装保留所有账号）：

| 平台 | 架构 | 文件 | 说明 |
| --- | --- | --- | --- |
| macOS | universal（x86_64 + arm64） | `multi-ai-macos-universal.dmg` / `.app.tar.gz` | macOS 13+；先拖进 `/Applications`，遇拦截执行 `xattr -rd com.apple.quarantine /Applications/多AI协同.app` |
| Windows | x64 / x86 / ARM64 | `multi-ai-windows-{x64,x86,arm64}-setup.exe` | Win 10 / 11；遇 SmartScreen 点「更多信息 → 仍要运行」，Win10 精简版需装 WebView2 |
| Linux | x64 / x86 / ARM64 / ARM32 | `multi-ai-linux-{x64,x86,arm64,arm32}.{deb,rpm,AppImage}` | 支持 Debian/Ubuntu `.deb`、Fedora/RHEL `.rpm`、通用 `.AppImage` |
| Android | arm64-v8a / armeabi-v7a / x86 / x86_64 | `multi-ai-android-universal-release.apk` | Android 7.0+（16KB 页对齐，兼容 Android 15/16）；允许未知来源安装，支持应用内校验更新 |
| iOS | arm64 | `multi-ai-ios-unsigned.ipa` | iOS 16+ 未签名包（简体中文系统弹窗），需用 Sideloadly / SideStore / AltStore 自签 |
| 浏览器扩展 | 通用 | `multi-ai-browser-extension.zip` | Chrome / Edge 开启开发者模式解压拖入 |

> 自建实时同步服务：见 [`sync-server/`](sync-server) 与 [`sync-server-cf/`](sync-server-cf)。构建差异、网络请求清单及校验方式见 [PRIVACY.md](PRIVACY.md)。

## 本地开发

环境：Node.js 22+、Rust 1.85+、Go 1.25+（移动端 sing-box）、Android SDK/NDK 28+（Android）、macOS + Xcode（iOS）；Linux 需安装 WebKitGTK 4.1 / GTK3 等依赖。

```bash
npm ci
npm run tauri -- dev
npm run tauri -- build
# 指定目标架构，例如：
npm run tauri -- build --target x86_64-unknown-linux-gnu --bundles deb,appimage,rpm
npm run tauri -- android build --apk --target aarch64 armv7 i686 x86_64
bash scripts/build-ios-ipa.sh
cd sync-server && docker compose up -d
cd sync-server-cf && npx wrangler deploy
```

> GitHub Actions 发布流水线仅在推送 `v*` tag 时触发，自动构建 macOS universal、Windows x64/x86/ARM64、Linux x64/x86/ARM64/ARM32（deb/rpm/AppImage）、Android 四 ABI universal APK 与 iOS 未签名 IPA。

## 项目结构

```
src/
  main.ts                  # 应用入口与主导航（设置/账号/群聊/笔记本/代理池/命令面板等 UI 装配）
  types.ts                 # 前端共享类型（与 Tauri 命令返回值对齐）
  i18n.ts / locales/       # 国际化与文案
  styles/
    index.css              # 样式入口（按级联顺序 @import 各分层）
    base.css               # 基础与主题变量
    guofeng.css            # 国风主题
    wx-mobile.css          # 移动端微信风格
    liquid-desktop.css     # 桌面 Liquid Glass 设计系统
    kamo.css               # 顶部胶囊栏 / 主列 / 分栏 / 双列设置
    liquid-mobile.css      # 移动端 Liquid Glass
    multiscreen.css        # 多屏协作
    proxy-hop.css          # 代理链路追踪动画
    pool-telemetry.css     # 池扇出遥测条
    ip-purity.css          # IP 纯度卡片
    tianshuge-neutral.css  # 天枢阁浅色表面中和层
    studio.css             # 创作工作台
  features/
    studio/                # 创作工作台（画布/节点/工作流 spec）
    multiscreen/           # 多屏协作
    groupChat/             # 群聊流式 Markdown 渲染
    openPro/               # 开源版群聊任务卡/模板本地存储
  services/
    mediaUtils.ts          # 媒体/文件纯工具
    proxyUtils.ts          # 代理池/节点纯工具
    gateway.ts             # 本地 API 网关纯工具
    batchCookie.ts         # 批量账号 Cookie 解析
    uiUtils.ts             # 通用 UI 纯工具
  extensions/              # 桌面扩展注入
  proxy_geo.ts             # 代理地理位置/IP 纯度
  liquid_glass.ts          # 玻璃拟态视觉
src-tauri/
  src/
    lib.rs                 # Tauri 命令与状态装配
    local_gateway.rs       # OpenAI 兼容本地网关（failover/超时/并发/额度路由）
    studio.rs              # 创作工作台后端
    updater.rs             # 基于 Release 版本与架构清单的更新检查
    session_manager/       # 会话管理（直聊/群聊/代理/媒体缓存等）
  plugins/account-session/ # 账号会话 Tauri 插件（Android/iOS/桌面）
  mobile-sing-box/         # 移动端 sing-box Go 桥接
  logic-check/             # 网关选号策略独立可测 crate（cargo test）
scripts/
  fetch-sing-box.mjs       # 下载各架构 sing-box 侧车
  build-ios-ipa.sh         # 构建未签名 iOS IPA
  sync-android-resources.mjs
.github/workflows/
  release.yml              # tag 触发的多平台多架构发布流水线
  sync-sponsors-readme.yml
```

## 参考与许可

- 技术参考：[qybaihe/botark](https://github.com/qybaihe/botark)（原生协议思路）、[Resinat/Resin](https://github.com/Resinat/Resin)（粘性代理路由）。
- 本项目基于 [Apache-2.0](LICENSE) 开源，为「多AI协同（Multi-AI）」的独立实现，由 navysummer 维护。Releases 同时提供官方版与纯开源社区版（`community-*`）；构建差异、网络请求清单及校验方式见 [PRIVACY.md](PRIVACY.md)。
