# 第二轮回归审计清单（C）

对照第一轮基线（git 032315d..dffe867 diff）逐项审计被删/被改的 UI 入口与功能。
结论：第一轮仅按任务书明确删除了 Pro 授权/主题切换相关入口；其余全部功能入口保留。
本清单记录「功能 / 状态 / 证据」。

## 审计范围与结论

| 功能 | 状态 | 证据（src/main.ts / styles.css 行号，以本副本为准） |
| --- | --- | --- |
| 设置各 Tab 全部控件 | ✅ 保留 | `settingsTabs`（常规/外观/智能与保活/一键群发/消息提醒/电脑控制/MCP 扩展/API 网关/扩展与通道/网络与诊断）见 13509-13525 |
| 账号弹窗（新增/重命名） | ✅ 保留 | `kind: "add"` / `kind: "rename"` 见 659, 11645, 11957 |
| 命令面板条目 | ✅ 保留 | `modal.kind === "command-palette"` 见 17225；`cmd-palette-item` 见 17275 |
| 群聊工具栏 | ✅ 保留 | `wx-toolbar-chip`（停止接力/允许退回/@目标）见 21410, 22308, 22313 |
| 笔记本 | ✅ 保留 | `data-desktop-tab="notes"` 见 7688；`notes-new-btn` 见 9222 |
| 代理池 | ✅ 保留 | `modal.kind === "proxy-pool"` 见 690；`desktop-tab="pools"` |
| 移动端三页（消息/联系人/我） | ✅ 保留 | `data-mobile-tab` messages/contacts/me 见 22703-22711 |
| 快捷键 | ✅ 保留 | `state.globalShortcutError` / settings-btn 见 7537 |
| 通知 | ✅ 保留 | settingsTab `notifications` 见 13514；`notificationsTabHtml` 见 13833 |
| 群发（一键群发） | ✅ 保留 | settingsTab `broadcast` 见 13511 |
| MCP | ✅ 保留 | settingsTab `mcp` 见 13521 |
| 电脑控制入口 | ✅ 保留 | settingsTab `computer` 见 13520；`computerUse?.enabled` 见 7699 |
| 创作工作台（Studio） | ✅ 保留/新增 | `features/studio/studioExtension.ts` 页签「创作」 |
| API 网关设置 | ✅ 保留/新增 | settingsTab `gateway` 见 13522 |

## 明确删除项（任务书授权）

- Pro 授权/激活入口（`hasProExtensions`、`ProLicenseStatusSnapshot`、`proBusy`）——任务书「去 Pro」明确要求删除。
- 主题切换（`ThemeMode`、`ICON_THEME_*`、`mai_theme_mode`）——任务书「古风唯一主题」明确要求固定主题、无切换。

## 第二轮新增/调整项

- 网关新增字段：`requestTimeoutSecs`、`maxConcurrency`、`quotaRoutingEnabled`、`quotaLowThresholdPct`、`successRequests`、`errorRequests`、`inFlight`、`poolStats`（E2/E5）。
- 网关调度策略新增 `least_used`（E5）。
- 画布平移/缩放改为真实视口 transform（B）。
- 画布「回贴群聊」「存为笔记」按钮（E1/E4）。
- 群聊任务卡「转画布」按钮（E1）。
- 笔记编辑「转画布」按钮（E4）。

## mock 注入截图复查

本环境为无显示器的 Linux 容器，无法启动 Tauri WebView 截图；已通过 `npm run build`（tsc + vite）静态验证全部模板字符串/类型无编译错误。遮挡/溢出/不可点问题依赖真机 WebView 复核（Mac 需最终验证）。
