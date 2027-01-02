# 任务：会话级完整隔离（同账号多聊天互不影响）

项目 ~/workspace/multi-ai-pi（Tauri2+TS）。基线 commit 7eefd02。账号级隔离已完成：
- 主 webview：macOS data_store_identifier=账号uuid（旧系统 incognito），Win/Linux profiles/<uuid> data_directory；verify_desktop_profile_binding 校验。
- 登录弹窗与所属账号同 store（webview_lifecycle.rs ~2467 行）。
- warm_pool: HashMap<AccountKey, WarmDesktopEntry>（session_manager/mod.rs:504），AccountKey{provider_id, uuid}（storage.rs:918）。同账号同时只有一个 webview 实例。

## 目标
同账号开两个聊天也隔离，所有 AI 同理。派生 store uuid = hash(账号uuid+实例id)（确定性 UUID v5 风格或 sha256 截断成 UUID 格式），新实例从账号 store 复制 cookie 登录态播种，运行时独立，实例销毁即弃。

## 必须实现
1. 后端实例概念：warm pool 键扩展为账号+实例（instance_id 可空=主实例，保持现有行为兼容）。布局槽位（webview 定位/尺寸命令）按实例区分。
2. 前端入口：
   - 观星台（multiscreen，MULTISCREEN_STORAGE_KEY）同账号多格：每格独立 instance_id，独立 webview 槽位。
   - 传讯页同账号多开聊天：提供「新开隔离聊天」入口（或等价），新实例独立。
   - 会盟成员发送若用 webview，不得与主实例串（用成员专属实例或确认走协议）。
3. 播种：创建派生实例时复制账号 cookie（复用现有 cookie 读取/写入机制，如 write_macos_cookies_to_store / cookie 导入路径）；播种失败降级需登录并明确提示，绝不串号。
4. 清理：实例关闭销毁派生 store/目录（macOS data_store 无法删则说明保留策略；Win/Linux 删 profiles/<派生>）。
5. 不回归：登录页显示（名录页右侧）、顶栏切换隐藏逻辑、账号级隔离、弹窗同仓（弹窗跟所属实例 store）。
6. logic-check 新增测试：派生 uuid 确定性、不同实例不同 uuid、不同账号不同 uuid、主实例=账号 uuid。
7. 验证：npm run build 零警告零报错；logic-check cargo test 全过。Rust 全量 cargo check VM 缺 gdk-3.0 跑不了，不要卡在这，用 rustfmt 解析+logic-check。
8. 古风文案：新 UI 文字古风（AI 字样保留）。

## 纪律
- 先读相关代码再改，禁止反复 grep 同一文件超过 3 次；卡住就写明卡点换路径。
- 改动尽量小而完整；每完成一块就 build 验证。
- 完成后输出：改动文件清单、实现原理、验证结果、未验证项。
