# Pi 任务书：去 Pro 限制 + 交互优化 + 古风唯一主题（一二三期全部）

先读 `docs/depro-gufeng-plan.md`（完整规划，用户已确认一二三期全部执行）。本文件是执行约束与验收标准，与规划冲突时以本文件为准。

## 背景与边界

- 无 Pro 私有源码：仓库无 `src/extensions/local/`、无 `plugin:pro` Rust 实现。目标是拆除前端授权/门控层，并用开源实现补齐功能。
- 工作副本说明：本副本含前端全量源码 + `src-tauri/{Cargo.toml,build.rs,tauri.conf.json}` + `src-tauri/src/{lib.rs,extensions.rs,mcp_bridge.rs}`。其余 Rust 模块不在副本内，**不要**因为缺文件而删除 lib.rs 中对它们的引用；新增 Rust 模块文件放在 `src-tauri/src/`，在 lib.rs 注册 `mod` 与命令。VM 无 Rust 工具链，Rust 代码靠仔细对照现有签名编写，用户在 Mac 本机编译验证。
- 古风是默认且唯一主题。参考风格：MusicPlayer「琴韵」（本主题定名「天枢阁」）——墨黑 #0f0d0a/#17130d/#211a11、鎏金 #c9a25f/#d8b97f/#a57a3d、玉 #6f9b8a、朱砂 #b0564a、宣纸字 #f0e6d2/#b8a98c/#8a7c63、金描边 rgba(219,181,121,.14/.32)、宋体/楷体栈、径向光晕+星点、毛玻璃。
- 未决项默认：福利/赞助入口保留（服务端资格不变，客户端不预拦截）；上限放宽按规划 §1.4 数值；网关 Tab 直接常驻（本轮含二期）。
- 不提交、不推送；保留用户未提交改动；不引入新依赖（前端与 Rust 均用现有依赖：tokio/hyper-util/serde_json 等已在 Cargo.toml）。
- 新代码优先放新模块文件（`src/features/openPro/`、`src/features/studio/`），main.ts 只做接线；样式用现有变量体系 + 必要的组件覆盖，禁止整文件重写 styles.css/main.ts。

## 执行顺序（每期完成先自检再进入下一期）

### 一期：前端去 Pro + 功能补齐 + 古风 + 交互
1. 授权拆除：删激活/解绑 UI 与调用、PRO 徽标、会员文案、到期展示、`syncProLicenseStatus` 及全部调用点与 `pro-license-updated` 监听、`ProLicenseStatusSnapshot` 类型、en.ts 对应词条；删 `isEffectiveAccountPro`/`shouldShowProAccountUi` 并清理引用，账号弹窗与「我」页改中性文案。
2. 任务卡/接力模板/群自动化：`src/features/openPro/` 本地持久化层（groupId 为键、localStorage、版本号、损坏回退、snapshot 数据首次导入合并）；替换全部对应 `plugin:pro|*` 调用；移除全部 `hasProExtensions()` 门控（任务卡入口、templates/automation Tab、网关 Tab、批量导入）；自动化前端调度器（停滞提醒/升级、勿扰、日报到点触发，无大脑时本地汇总降级）。
3. 批量导入：前端串行队列复用 `add_account`/`import_account_cookies`，逐条结果、可重试失败项、汇总。
4. 其他限制：强制升级不再拦截（横幅可关闭的普通提醒，保留更新/热更新）；附件 6→12；接力/指挥官上限 8/15→16/30；保活/切号等上限评估放宽；安全类（分享链接失效、高危审批、急停）不动。
5. 古风唯一主题：删 light/dark/system（顶栏钮、设置、外观、移动端入口、`mai_theme_mode` 迁移）、删强调色预设（accent 固定鎏金，`mai_appearance_v1` 兼容迁移）；保留密度/毛玻璃/减少动效/性能模式。重写 `:root` 变量为古风色板、删 dark 变量块、liquid_glass 暖金化；字体宋体楷体栈、品牌字距；逐面打磨：顶栏页签、左栏、会话列表、气泡、输入框、弹窗/抽屉、设置、代理池、笔记本、命令面板、移动端、滚动条、空状态、印章式徽标、开关/滑杆/分段、toast、更新弹窗。对比度正文 ≥4.5:1，焦点环可见。
6. 交互：⌘K 补齐新入口、Esc 层级一致、列表方向键、异步进行中/防重复、错误带下一步、空状态一键创建、搜索高亮、设置已保存反馈、移动端触控 ≥40px。
7. 自检：`npm run build` 通过；grep 无 `plugin:pro`、无主题切换残留。

### 二期：API 网关 Rust 开源实现
1. 新增 `src-tauri/src/local_gateway.rs`：本地 HTTP 服务（OpenAI 兼容 `/v1/models`、`/v1/chat/completions` 含流式、媒体开关对应 `/v1/images/*`、`/v1/videos`、`/v1/media/*` 的合理实现或明确 501 说明）、账号池轮询/故障转移、最小间隔、错误冷却、LAN 开关、API Key 鉴权、请求计数与 lastError。复用现有依赖与 SessionManager 现有公开方法（对照 lib.rs/mcp_bridge.rs 中 ask account 的调用方式，不要臆造不存在的方法签名；不确定的地方用现有 mcp_bridge 的实现模式）。
2. lib.rs 注册 `mod local_gateway;` 与命令 `get_local_gateway_status`、`update_local_gateway_config`、`test_local_gateway_pool`（核心命令，非 plugin:pro）；前端改走新命令，类型与现有 `LocalGateway*` 对齐（camelCase 序列化）。
3. 配置持久化到 app data 目录 JSON；应用启动时按配置自启（对照 lib.rs 现有 startup 模式，失败不阻断启动）。
4. 自检：前端 build 通过；Rust 代码逐项核对签名/导入/序列化字段与前端类型一致，在汇报中列出需 Mac 本机 `cargo check` 验证的点。

### 三期：创作工作台开源重实现
1. 前端 `src/features/studio/`：顶栏页签「创作」（笔记本之后、扩展页签之前）；无限画布平移/缩放；节点 text/asset/ai_write/ai_image/pick_image/ai_video/export（与 mcp_bridge.rs 中 studio schema 一致）；连线、节点参数（prompt、候选数、画幅、时长、多参考图 image_path、provider/account/pool 选择）、自动排版、运行队列与节点状态、产物预览/下载、项目列表、导入/导出 JSON、本地持久化。
2. 执行引擎：文本/写作节点与出图/生视频节点复用现有单聊发送通道（对照 main.ts 现有 send_direct_message 等调用与附件机制）；无可用账号时明确报错；运行可取消、失败可重试单节点与下游。
3. Rust：`extensions::execute_studio_mcp_tool` 在无本地扩展时改为开源实现——新增 `src-tauri/src/studio.rs` 持久化项目（app data JSON），实现 list_projects/create_workflow/run_workflow/get_status 的数据层（运行通过事件通知前端执行、状态回写），使聊天 ✨提案卡 `apply_studio_workflow_from_chat` 与 MCP 四工具可用；有本地扩展时仍优先本地扩展。
4. 自检：前端 build 通过；聊天提案卡生成工作流→画布出现项目；MCP 工具签名与 schema 一致。

## 验收标准（监督方逐项核对）

- `npm run build` 通过；全仓 grep 无 `plugin:pro`、无 `hasProExtensions` 门控残留（函数本身可保留给扩展机制，但核心功能不得依赖）、无 light/dark/system 主题入口。
- 任务卡/模板/自动化/批量导入/网关设置/创作画布入口常驻可用，数据重启不丢（本地层）。
- 古风：全界面墨金色板、无蓝白残留、唯一主题、移动端不破版。
- Rust 新增文件与 lib.rs/extensions.rs/mcp_bridge.rs 改动自洽，汇报列明 Mac 本机验证清单。
- 汇报：改动文件清单、三期各自完成情况、未完成/降级项及原因、已知限制。不得虚报未验证项为已验证。
