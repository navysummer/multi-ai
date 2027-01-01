# multi-ai 去 Pro 限制 + 交互优化 + 古风 UI 完整规划

日期：2026-12-31
状态：待用户确认，确认后下发 Pi（sensenova-6.8-flash-lite）执行，Muse 监督验收并同步回 Mac。
项目：`~/Desktop/other/multi-ai`（Tauri 2 + TypeScript + Vite，v0.10.0）

## 0. 前提与边界（先说清）

- 用户确认：**没有 Pro 私有源码**。仓库内不存在 `src/extensions/local/`（Pro 本地扩展）和 `plugin:pro` 的 Rust 实现；只有前端调用、类型定义和 `pro-plugins` Cargo feature 开关。
- 因此「去掉 Pro 限制」= 两件事：
  1. **拆除前端授权/门控层**（激活、徽标、到期、hasProExtensions 门控等）；
  2. **用开源实现补齐被门控/缺失的 Pro 功能**，使功能真正可用，而不是只把按钮露出来点了报错。
- **服务端限制去不掉**（不在本仓库）：官方云账号的 plan/设备数上限、福利抽奖的服务端资格、赞助内容下发、各 AI 平台自身的额度与风控。规划中只处理客户端表现（不拦截、不误导），并明确标注。
- 古风为**唯一主题**：移除白天/夜晚/跟随系统三档与强调色预设，默认且仅有古风；保留密度、毛玻璃强度、减少动效、性能模式等与主题无关的外观项。

## 1. 功能全景盘点（基于代码实查）

### 1.1 授权层（前端，全部拆除）

| 项 | 位置 | 现状 |
|---|---|---|
| Pro 授权状态 | `syncProLicenseStatus` / `proLicenseStatus` / `proPluginAvailable` | 调 `plugin:pro|get_pro_license_status`、`sync_pro_license_from_account`，监听 `pro-license-updated` |
| 激活/解绑 | 账号弹窗 | `plugin:pro|activate_pro_license`（兑换码 DH-XXXX / DHPRO1. 授权码）、`clear_pro_license` |
| 门控判断 | `isEffectiveAccountPro`、`shouldShowProAccountUi` | 账号 plan=pro 且未过期，或授权 mode=licensed |
| UI 表现 | 顶栏账号丸 PRO 徽标、账号弹窗「Pro 会员授权」区、移动端「我」页会员文案、到期时间 | showProUi/enforced/locked 时显示 |
| 类型 | `ProLicenseStatusSnapshot`（types.ts） | enforced/showProUi/active/mode/features/policyNotice |

### 1.2 已有 UI 但被 `hasProExtensions()` 门控、后端走 `plugin:pro` 的功能

| 功能 | 前端现状 | 缺失后端命令 | 补齐方案（见 §2） |
|---|---|---|---|
| API 网关（本地 OpenAI 兼容网关） | 设置页「API 网关」Tab 完整 UI（池/策略/端口/LAN/Key/媒体开关/冷却），无扩展时整 Tab 隐藏 | `get_local_gateway_status`、`update_local_gateway_config`、`test_local_gateway_pool` | Rust 开源实现（§2.3） |
| 批量导入账号 | 新建账号弹窗 batchMode UI 存在 | `batch_import_accounts` | 前端串行复用现有导入命令（§2.2） |
| 群聊任务卡 | 抽屉/工具栏入口、状态流转 UI 存在，数据在 snapshot `groupChats[].taskCards` | `upsert_group_task_card`、`update_group_task_card_status`、`delete_group_task_card`、`save_task_as_relay_template` | 本地持久化层（§2.1） |
| 接力模板 | 群知识弹窗 templates Tab、模板应用逻辑存在 | `save_group_relay_template`、`delete_group_relay_template` | 本地持久化层（§2.1） |
| 群自动化 | automation Tab（停滞提醒/升级、勿扰、日报）UI 存在 | `update_group_automation`、`trigger_group_daily_report` | 配置本地化 + 前端调度器（§2.1） |
| 聊天生成画布工作流 | ✨按钮、提案卡、`multi-ai-workflow` JSON 协议解析完整 | `apply_studio_workflow_from_chat`（核心命令，转发本地扩展，无扩展时失败） | 创作工作台开源实现（§2.4） |

### 1.3 完全缺失的 Pro 功能（README 宣称、仓库无代码）

- **创作工作台 / 无限画布**：节点画布（text / ai_image / ai_video / export）、多参考图生视频、自定义时长 30s+、工作流运行与进度。
- **Agent 插件体系**：`plugin_bridge.ts` 桥接存在，插件本体（agent_plugins）缺失；含插件账号 KV、媒体下载域名白名单等 Rust 钩子（extensions.rs 中 cfg 门控）。
- **MCP 调用画布工作流**：MCP 服务本体在核心 Rust（mcp_bridge.rs），但画布相关工具依赖 Pro 扩展。

### 1.4 其他限制（逐项处置）

| 限制 | 处置 |
|---|---|
| 强制升级（forceUpdateRequired / graceUpdateRequired，版本过低停用） | 客户端不再拦截使用；保留更新提示与热更新，横幅改为可关闭的普通提醒 |
| 官方版/社区版 edition 区分与更新包匹配 | 保留更新包匹配逻辑（防装错包），移除「官方版」优越文案；edition 仅作技术标识 |
| 设备数上限 maxDevices、plan 到期 | 服务端限制，客户端只如实展示、不额外拦截；移除与 Pro 绑定的文案 |
| 福利抽奖邮箱绑定门槛、赞助位 | 服务端资格去不掉；客户端不做预拦截。是否整体移除福利/赞助入口 —— 待确认（§6） |
| 附件单次 6 个、单文件 50MB（桌面大文件走路径引用、群聊 500MB 分片） | 放宽：个数 6→12，保留大小提示；超限改为明确报错而非静默截断 |
| 接力/指挥官跳数上限（8/15） | 放宽上限（16/30）并保留防死循环的硬顶与用户可调 |
| 后台保活窗口上限、切号次数等设置项上限 | 评估后放宽，保留性能保护默认值 |
| 局域网分享链接 3 分钟/3 次失效 | 安全设计，保留；UI 上明示 |
| 高危操作审批、急停（控电脑/MCP） | 安全设计，保留不动 |

## 2. 功能补齐方案

### 2.1 群聊任务卡 / 接力模板 / 自动化（前端本地层，一期）

- 新建 `src/features/openPro/` 本地存储层：以 groupId 为键，localStorage 持久化 taskCards、relayTemplates、automation 配置，带版本号与损坏回退；启动时与 snapshot 数据合并（snapshot 有则以 snapshot 为准导入一次）。
- 所有 `plugin:pro|*` 任务卡/模板/自动化调用改为本地层读写 + 立即重渲染；移除全部 `hasProExtensions()` 门控，入口常驻。
- 自动化调度器（前端）：停滞提醒/升级按配置计时（勿扰时段内静默）、日报到点触发——日报内容由群内「大脑」账号或本地汇总生成，推送走现有 IM 通道；无大脑时降级为本地汇总文本。
- 验收：新建/编辑/删除任务卡与模板、状态流转、重启应用数据不丢、自动化配置保存与到点提醒。

### 2.2 批量导入账号（前端，一期）

- batchMode 改为前端串行队列：逐条调用现有 `add_account` / `import_account_cookies`，逐条显示成功/失败与原因，可重试失败项；不依赖 `batch_import_accounts`。
- 验收：多行 Cookie/账号批量导入、失败不中断整批、结果汇总。

### 2.3 API 网关（Rust 开源实现，二期）

- 在 `src-tauri` 新增开源网关模块替代 `plugin:pro` 三命令：本地 HTTP 服务（OpenAI 兼容 `/v1/chat/completions`、`/v1/models`，媒体开关对应 `/v1/images/*`、`/v1/videos`、`/v1/media/*`）、账号池轮询/故障转移、最小间隔与错误冷却、LAN 暴露开关、API Key 鉴权。
- 前端：设置 Tab 常驻，命令改走新核心命令，状态/测试池逻辑复用现有 UI。
- 注意：Muse 的 VM 无 Rust 工具链，此期无法在 VM 编译验证；需同步源码到 Mac 后由用户本机 `cargo check`/构建验证，或接受「代码交付 + 本机验证」模式。是否纳入本轮 —— 待确认（§6）。

### 2.4 创作工作台 / 无限画布（开源重实现，三期，体量最大）

- 新顶栏页签「创作」（笔记本之后）：无限画布（平移/缩放）、四类节点（文本/出图/生视频/导出）、连线、节点参数（候选数、画幅、时长、多参考图）、运行队列与进度、产物预览与下载、工作流导入/导出 JSON。
- 执行引擎：复用现有账号通道——文本节点走单聊发送、出图/生视频走现有媒体生成路径（与聊天内 ✨工作流同一协议 `multi-ai-workflow`）；`apply_studio_workflow_from_chat` 改为落到开源画布，聊天提案卡「生成到工作台/生成并运行」直接可用。
- 数据：工作流与产物索引本地持久化；与笔记本、群聊任务卡可互相引用（交付物）。
- MCP 画布工具随画布落地后接回 mcp_bridge（需 Rust 改动，归二期同批验证）。
- 是否纳入本轮 —— 待确认（§6）。注：此前取消的「短视频工作台」与此重叠，本规划不重复建设短视频策划层。

### 2.5 Agent 插件体系

- 保留 `plugin_bridge.ts` 接口与扩展加载机制（`src/extensions/local/` 仍可放本地扩展），但核心功能不再依赖它；extensions.rs 中 cfg 门控钩子保持无扩展时安全降级。
- 不重实现插件市场/插件运行时（无需求依据），仅确保无插件时全功能可用、无报错噪音。

### 2.6 授权层拆除清单（一期）

- 删除：激活/解绑 UI 与调用、PRO 徽标、会员权益文案、到期展示、`syncProLicenseStatus` 及其全部调用点与事件监听、`ProLicenseStatusSnapshot` 类型、en.ts 对应词条。
- `isEffectiveAccountPro` / `shouldShowProAccountUi` 删除并清理引用；账号弹窗与「我」页改为中性文案（账号/节点/同步）。
- 全仓 grep 确认无 `plugin:pro` 残留调用（网关三命令在二期前改为「功能建设中」占位或隐藏 Tab，二选一待确认）。

## 3. 古风 UI（唯一主题，一期）

参考 MusicPlayer「琴韵」风格、本主题定名「天枢阁」：墨黑 `#0f0d0a/#17130d/#211a11`、鎏金 `#c9a25f/#d8b97f/#a57a3d`、玉色 `#6f9b8a`、朱砂 `#b0564a`、宣纸字 `#f0e6d2/#b8a98c/#8a7c63`、宋体/楷体、金色细描边 `rgba(219,181,121,.14/.32)`、径向光晕背景 + 星点纹理、毛玻璃顶栏。

- **主题机制**：删除 light/dark/system 三档（顶栏切换钮、设置、外观、移动端「我」页入口、`mai_theme_mode` 迁移清理）；`data-theme` 固定古风；删除强调色预设（accent 固定鎏金，`mai_appearance_v1` 兼容迁移）；保留密度/毛玻璃/减少动效/性能模式。
- **变量层**：重写 `:root` 变量为古风色板（rail/list/stage/card/border/text/primary/online/danger/warn 全映射），删除 dark 变量块；liquid_glass 效果调为暖金玻璃（高光、描边、投影带暖色）。
- **字体**：标题/品牌用宋体楷体 + 字距（品牌字距参考琴韵 6px；主题名「天枢阁」），正文保持可读性优先的宋体栈，数字/代码保持等宽；字号层级微调。
- **组件打磨**（逐面过）：顶栏胶囊页签、左账号栏、会话列表、聊天气泡（自/对方质感区分）、输入框与工具栏、弹窗/抽屉、设置各 Tab、代理池、笔记本、命令面板、移动端三 Tab 与「我」页、滚动条、空状态、徽标（印章式朱砂小章替代 PRO 徽标位置）、开关/滑杆/分段控件、toast、更新弹窗。
- **可达性**：正文对比度 ≥ 4.5:1 校验（宣纸字 on 墨底达标，次级文字提亮）、焦点环金色可见、减少动效时关光晕动画。
- **验收**：全界面无蓝白残留、无主题切换入口、深浅系统模式下外观一致、移动端不破版；截图对比清单逐面核对。

## 4. 交互优化（一期，顺带）

- 键盘：⌘K 命令面板补齐全部新入口（任务卡/模板/网关/创作）、Esc 层级关闭一致性、列表方向键导航、输入框快捷键提示。
- 反馈：所有异步操作有进行中状态与防重复点击；错误提示带可执行下一步（重试/去设置）；空状态给一键创建入口。
- 列表与搜索：会话/账号/笔记搜索高亮与无结果态；置顶/未读标识在古风下可辨。
- 表单：设置项即改即存有已保存反馈；危险操作二次确认文案统一。
- 触控：移动端点击目标 ≥ 40px、长按菜单与桌面右键菜单功能对齐检查。
- 性能：长列表滚动不卡（沿用现有虚拟化/分页，不回退）；毛玻璃在性能模式下降级。

## 5. 执行分期与验收

| 期 | 内容 | 验证 |
|---|---|---|
| 一期 | 授权拆除 + §1.4 限制处置 + 任务卡/模板/自动化本地层 + 批量导入 + 古风唯一主题 + 交互优化 | VM 内 `npm run build` + grep 无 `plugin:pro`/主题残留 + 功能清单逐项核对，同步回 Mac |
| 二期 | API 网关 Rust 实现 + MCP 画布工具接回 | Mac 本机 cargo 构建验证（用户配合） |
| 三期 | 创作工作台开源重实现 | 同一期方式 + 画布专项验收 |

- 执行方式：Pi（sensenova-6.8-flash-lite）在 Muse 的项目副本上实施，Muse 监督、独立验收、不合格打回修复（最多三轮），合格后同步回 `~/Desktop/other/multi-ai` 并通知；不提交、不推送，用户未提交改动保留。
- 回滚：一期改动集中在前端文件，同步前在 Mac 侧留改动清单；不满意可按清单还原。

## 6. 待用户确认的决策点

1. **分期范围**：本轮只做一期，还是连二期（网关 Rust）、三期（创作画布）一起规划下发？（建议：一期先行，二三期确认后再下发，避免单轮过大失控。）
2. **福利/赞助入口**：保留（服务端资格不变）还是整体移除入口？
3. **网关 Tab 在二期前**：显示「建设中」占位，还是暂时隐藏？
4. **附件/跳数等上限放宽数值**：按 §1.4 建议值，还是有指定数值？
