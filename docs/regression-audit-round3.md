# 第三轮回归与限制审计（round 3）

基线：`1f91928`（工作区保留既有未提交改动，本轮未 commit/push）。
主题：天枢阁（墨黑 / 鎏金 / 玉 / 朱砂 / 宣纸）。

## 1. 限制 / Pro / 授权扫描

| 检查项 | 结果 | 说明 |
|---|---|---|
| `plugin:pro` | 0 | `grep -rn "plugin:pro" src src-tauri` 无命中 |
| `暂未支持` | 0 | `grep -rn "暂未支持" src src-tauri` 无命中 |
| `琴韵`（源码） | 0 | `grep -rn "琴韵" src` 无命中；仅历史 docs 任务书提及 |
| 旧色清单（hex） | 0 | `#dc2626/#ef4444/#f59e0b/#93c5fd/#6366f1/#1556E8/#3b82f6/#8b5cf6/#ec4899/#64748b/#94a3b8/#cbd5e1/#f1f5f9/#f8fafc/#0f172a` 在 `src` 为 0 |
| 纯白 `#fff/#ffffff` | 0 | 已替换为宣纸色 `#f0e6d2` 及对应 rgba；无二维码/图片白底硬编码残留 |
| 彩虹渐变 / `hue-rotate` | 0 | 已移除 conic 彩虹与旧单色反相滤镜，改为鎏金/玉色古风渐变 |
| `maxDevices` | 保留（服务端同步字段） | `cloud_sync.rs` / `storage.rs` 仅回传云端账号设备上限展示，不做客户端拦截；保留服务端限制并说明 |
| `pro-plugins` cargo feature | 保留（编译期可选扩展） | 非运行时授权拦截，开源构建不启用时走 `extensions.rs` 的开源页签实现 |
| `Pro` 文案 | 保留（奖品/会员服务端权益） | 福利活动奖品类型、云端会员状态展示；不预拦截入口 |
| 账号数上限 / 额度拦截 / 强制升级 | 未发现客户端拦截 | 仅保留云端会员/福利真实状态展示 |

## 2. 功能逐项核对（不丢失）

| 模块 | 状态 | 证据 |
|---|---|---|
| 消息 / 直聊 | 保留 | `src/main.ts` 直聊、协议与网页通道逻辑未删；多屏复用 `send_direct_message` |
| 通讯录 | 保留 | 通讯录列表、筛选、快速新增保留；移除 grok/instinct unsupported 禁用 |
| Grok / Instinct | 已接入 | `providers.rs` 内置网页平台；`site_adapters.rs` 含 grok 与新增 instinct（`app.instinct.com`）；前端删除 `UNSUPPORTED_BUILTIN_PROVIDER_IDS`；logo 已补 |
| 代理池 | 保留 | `pools` 页签与代理池逻辑未改 |
| 笔记本 | 保留 | `notes` 页签与联动逻辑保留 |
| 设置十 Tab | 保留 | general / appearance / automation / broadcast / notifications / computer / mcp / gateway / integrations / network；general 新增「分屏数量」 |
| 群聊 / 广播 | 保留 | 群聊成员与 `broadcast` 设置页保留；grok/instinct 不再被过滤 |
| MCP | 保留 | `mcp` 设置页与后端模块保留 |
| API 网关 | 保留 | `gateway` 设置页与 `local_gateway.rs` 保留；创作工作台能力池读取真实网关池/状态 |
| 画布 | 保留并增强 | 保留节点、平移缩放、媒体生成、MCP、任务卡/笔记、聊天提案；新增左侧导航/模板/素材库/任务中心；清空测试种子项目 |
| 多屏工作台 | 新增 | 2/3/4/6/9 分屏、账号/群聊/API-CLI/社交站点选择、刷新/放大/关闭、空位引导、localStorage 持久化、与设置分屏数量双向同步 |
| 插件菜单 | 新增/补齐 | 顶栏「插件」、插件列表、扩展启停持久化、说明；特别感谢/赞助商/福利顶栏入口恢复 |
| 左栏底部按钮 | 补齐 | 外观（天枢阁设置）、内置大脑（智能/指挥）、设置快捷入口 |
| 移动三页 | 保留 | 移动端聊天/通讯录/我的渲染未删除 |
| 命令面板 / 快捷键 | 保留 | 既有命令面板与全局快捷键设置保留 |
| 通知 | 保留 | `notifications` 设置与系统通知逻辑保留 |
| Dot 原生协议 404 | 已修复降级 | `protocol_dot.rs` 对 404 不再裸报错，返回 `FallbackWebView` 引导网页通道；logic-check 增加状态码降级测试 |

## 3. Dot 及其他平台硬编码端点风险清单

| 平台 | 端点/路径 | 风险与处理 |
|---|---|---|
| Dot | `GET /tbo?cursor=null&limit=10&include_room_preview=false`（游标分页拉全）、`POST /tbo`、`/tbo/{id}/runtime/resume`、`/tbo/{id}/messaging-room` | 已对齐 ChatGPT 网页端现行参数并补齐 `ChatGPT-Account-Id`（account_id 为空时从 access_token JWT / `/api/auth/session` 补齐）；404 降级网页通道保留 |
| Dot | `/backend-api/files/download/`、`/files/download/`、`/backend-api/files/` | 文件下载路径解析；未命中时保留原 URL 处理，无裸 404 报错路径 |
| Cue | 根路径 `/`（协议 daemon 请求） | 依赖 Cue 本地 daemon，路径稳定；如 daemon 版本变化需同步 |
| Muse | `/api/session/list`、`/session/start`、`/session/rename`、`/v1/noise`、`/fs/read`、`/fs/write` | 本地 sentinel/daemon 协议，非公网 HTTP；变更需跟随客户端版本 |
| Gemini | `/v`（本地 CLI/daemon）及 macOS `plutil/security` 调用 | 本地环境依赖，非 HTTP 端点迁移风险 |
| Hark | `/` 拼接 daemon 路径 | 本地协议通道，路径由本地服务定义 |

> 说明：无法在 VM 内实测真实 Dot/Grok/Instinct 账号，以上为代码级验证与边界说明；404 降级逻辑已抽为纯函数测试用例。

## 4. 构建 / 测试记录

- `npm run build`：通过，零警告零报错（`tsc && vite build`，输出见验收汇报）。
- `src-tauri/logic-check` 的 `cargo test`：**本 VM 未安装 Rust 工具链（`cargo: command not found`，`~/.cargo`/`~/.rustup` 不存在）**，无法执行；已按任务书要求在报告如实记录，未假装通过。
- 全量 `cargo check`：同样因缺少 `cargo` 及 `gdk-3.0` 系统库未执行。
- Rust 新增逻辑：`site_adapters.rs` 增加 Instinct adapter；`protocol_dot.rs` 404 降级；`lib.rs` 托盘平台条件切换；`logic-check` 新增托盘图标策略、adapter 清单、Dot 404 降级测试。

## 5. 图标校验

见 `docs/icon-manifest-round3.md`（54 个资源，含尺寸/格式/容器 chunk 校验）。
