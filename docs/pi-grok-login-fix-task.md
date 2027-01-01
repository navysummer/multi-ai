# Grok Bot 登录回跳修复任务

用户实机反馈：添加 Grok Bot 账号时，在浏览器（隔离 webview）登录成功后没有跳转回来，添加流程卡住。

## 已知事实
- Grok provider：src-tauri/src/providers.rs 中 builtin_web_provider("grok","Grok Bot","https://x.com/i/chat", hosts=[x.com, twitter.com, grok.com, x.ai, cursor.com, accounts.google.com, appleid.apple.com, idmsa.apple.com, github.com])。builtin_web_provider 把 callback_origins 设为仅 entry origin（https://x.com），verified_methods=["cookie"]，status_text="网页隔离"。
- Instinct 同为 builtin_web_provider("instinct","Instinct","https://app.instinct.com/",["instinct.com"])，同类问题一并检查。
- 其他平台 muse/hark/cue/xiaodou/dot/gemini 是完整 ProviderSpec（多 callback_origins、verified_methods 等）。

## 要求
1. 定位登录完成检测机制：账号添加流程如何检测登录成功并返回（搜索 AuthState 判定、cookie 检测、identity probe eval_identity_probe、webview 导航/URL 轮询、callback_origins 用途 cloud_sync.rs:116 等）。对比其他平台与 Grok/Instinct 的差异，找出根因。重点怀疑：
   - X 登录成功后落在 x.com/home 而非 /i/chat，URL 判定不匹配；
   - auth cookie 名（auth_token / ct0 / twid）未纳入该 provider 的登录判定；
   - callback_origins 只有 https://x.com，登录经 accounts.google.com/appleid/github 回跳或落到 grok.com 时不在检测内；
   - identity probe 脚本没有 grok/instinct 分支，探不到身份故不判定成功。
2. 修复（最小改动、复用现有机制）：
   - Grok 改为完整 ProviderSpec 或扩展 builtin_web_provider 支持自定义 callback_origins/verified_methods：callback_origins 至少含 https://x.com、https://grok.com、https://www.grok.com；
   - 登录成功判定补 cookie+URL 双判定：x.com 域存在 auth_token（及 ct0/twid）且 URL 在 x.com/grok.com 非登录页（排除 /login、/i/flow/login、accounts.google.com 等）即判定成功；
   - 成功后自动导航到聊天页（https://x.com/i/chat 或 grok.com）并完成添加流程返回（关闭登录 webview/切回账号列表，与其他平台一致）；
   - Instinct 同理：callback_origins 含 app.instinct.com/instinct.com，cookie/URL 判定补齐；
   - 判定逻辑抽纯函数并加 logic-check 测试（URL/cookie 组合用例：登录页不误判、home 判定成功、第三方登录页不判定、grok.com 判定成功）。
3. 验证：npm run build 零警告零报错；改动 Rust 文件 rustfmt --check 通过；logic-check cargo test 全过。VM 缺 gdk-3.0 全量 cargo check 不了，不要假装。
4. 不 commit、不 push。完成后汇报：根因、改动文件清单、验证结果、用户实机复测步骤。

## 追加修复：项目卡删除按钮冒泡
创作工作台项目卡片删除按钮点击后跳转画布而非删除。根因线索：studioExtension.ts 事件委托中 [data-studio-open] 判断在 [data-studio-delete] 之前，删除按钮在带 data-studio-open 的卡片内，closest 先命中卡片。修复：删除（及卡片内其他按钮）判断前置或 stopPropagation；点击删除弹确认并真正删除（本地存储+列表刷新），卡片其他区域才进画布。我的应用/最近项目两处都查，重命名/复制等卡片内按钮一并查。

## 追加修复2：Dot 原生通道真正修好
用户反馈降级提示生效，但要求原生通道修好而非只降级。深入排查 protocol_dot.rs 的 /tbo 端点（line ~359）：base URL、路径拼接、请求头/鉴权、参数是否变更；对照上游 ~/workspace/diehao-ref（已 pull，HEAD dd4f3b5，同代码 /tbo）；从 site adapter/协议代码推断 Dot 官方网页实际请求路径，必要时查公开资料。找到正确端点修复原生，降级保留兜底。若确认官方下线无法恢复，给证据并把 Dot 默认通道改网页、文案不误导。验收说明验证边界（无账号实测）。

## 追加修复3：左下角两个设置按钮去重
main.ts 约7115行 rail-settings-btn（第三轮新增）与7132行原 settings-btn 重复。只保留一个设置入口（保留带 has-warn 更新提示的原按钮，删除新增重复或合并 active 态），左下角外观/内置大脑/设置各一个，tooltip 区分。验收截图左栏底部。

## 追加修复4：删除顶栏福利活动与登录入口
只删顶栏「福利活动」「登录」入口渲染，底层账号/同步保留，特别感谢/赞助商保留。截图顶栏验收。
左下角去重细化：保留最底部齿轮为设置，上面重复齿轮移除或改其他唯一功能；中间太阳/大脑/调节/GitHub 保留。
顶栏同步图标按钮一并删除：顶栏右侧只保留刷新与命令（福利活动/登录/同步全删）。
命令面板⌘K登录相关命令删除；全站搜软件账号登录入口（顶栏/命令面板/设置/移动端我页）全删，AI平台账号添加/登录不动。汇报列删/保留清单。
