# 隐私与网络请求说明（PRIVACY）

本文档列明多AI协同（`multi-ai`）统一版本的构建说明、出站网络请求清单、默认状态及验证方式。

## 一、构建说明

| 项目 | 说明 |
| --- | --- |
| 安装包 | `multi-ai-*`（统一版本，不再区分社区版/Pro 版） |
| 可选使用统计（遥测） | **默认开启**；可在设置 → 网络与诊断 →「隐私与统计选项」中关闭 |
| 校验方式 | Release 中的 `SHA256SUMS.txt` |

## 二、出站网络请求清单

| 类别 | 目标地址 / 域名 | 发送字段 | 默认状态 / 触发条件 | 关闭方式 | 加密 / 留存说明 |
| --- | --- | --- | --- | --- | --- |
| AI 平台连接 | 各平台官方域名（Muse / Hark / Cue / Dot / ChatGPT / Gemini / Claude 等） | 用户在相应平台内的登录 Cookie、请求正文与附件 | 仅用户添加/打开账号或发起对话时 | 不添加或移除对应账号 | 直连或经用户配置的代理，不经过多AI协同服务器 |
| 云同步 / WebDAV | 用户配置的自建服务 / WebDAV 地址，或自建同步服务 | 端到端加密密文、设备元信息 | 默认未登录 / 未启用 | 设置 → 云同步中退出或关闭 | 客户端 E2EE 加密，口令仅在本地保管，服务端不保存口令 |
| 可选使用统计（遥测） | `${MULTI-AI_SERVER_URL}/v1/telemetry/batch` | 当日轮换的临时匿名 ID（`day-<32位hex>`，不写盘）、版本号、平台、架构、语言、功能使用计数 | **默认开启** | 设置 → 网络与诊断 → 展开「隐私与统计选项」→ 取消勾选「可选使用统计」立即停止 | **不携带云账号 Bearer Token**，不含账号、Cookie、对话正文、提示词或代理地址；关闭后不再请求 |
| 手动诊断日志上报 | `${MULTI-AI_SERVER_URL}/v1/diagnostics/report` | 临时 ID、版本、平台、用户选填简述、自动脱敏后的运行日志 | **仅用户手动点击**「一键上报日志」时 | 不点击即永不发送；支持先预览或仅导出本地文件 | 上传前自动剥离 Cookie、Token、密钥、邮箱、手机号与本机用户名 |
| 公告与赞助商 | `${MULTI-AI_SERVER_URL}/v1/announcements/latest`、`/v1/sponsors/latest` | 无个人数据（仅常规 HTTP 请求） | 应用启动及定时拉取 | 可在设置中隐藏赞助商展示；关闭后不再请求 | 仅下发公共配置 |
| 应用更新 / 前端热更新 / 站点适配 | GitHub Releases (`latest.json`) 与 `${MULTI-AI_SERVER_URL}/v1/releases/latest` 等 | 无账号 Cookie 或对话数据 | 检查更新时 | 仅查询 GitHub Releases | 产物附带 SHA-256 校验，热更新与适配器经 Ed25519 签名校验 |

## 三、如何自行核验

1. **校验安装包哈希**：下载 GitHub Release 中的 `SHA256SUMS.txt`，运行 `sha256sum -c SHA256SUMS.txt`（macOS 可用 `shasum -a 256 -c SHA256SUMS.txt`）。
2. **自行编译**：克隆本公开仓库到对应 commit 后执行：
   ```bash
   npm ci
   node scripts/fetch-sing-box.mjs
   npm run tauri -- build --config src-tauri/tauri.desktop.conf.json
   ```
3. **抓包确认遥测可关闭**：在设置 → 网络与诊断 → 展开「隐私与统计选项」中取消勾选「可选使用统计」后，代理工具中将不再产生任何 `/v1/telemetry/batch` 请求。
4. **验证云同步加密**：开启云同步后可抓包或查看自建服务端数据库，同步正文为密文，不含明文 Cookie 或聊天内容。
