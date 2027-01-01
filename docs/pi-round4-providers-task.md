# 第四轮：15 平台全支持 + 去左侧 AI 图标栏

## 新增平台（builtin_web_provider 模式，参照 grok/instinct 现有条目）
国外：chatgpt https://chatgpt.com/ ；claude https://claude.ai/ ；metaai https://www.meta.ai/ ；copilot https://copilot.microsoft.com/ ；perplexity https://www.perplexity.ai/ ；mistral https://chat.mistral.ai/
国内：doubao 豆包 https://www.doubao.com/chat/ ；deepseek https://chat.deepseek.com/ ；qianwen 千问 https://www.qianwen.com/ ；yuanbao 元宝 https://yuanbao.tencent.com/ ；kimi https://www.kimi.com/ ；yiyan 文心一言 https://yiyan.baidu.com/ ；xinghuo 讯飞星火 https://xinghuo.xfyun.cn/ ；chatglm 智谱清言 https://chatglm.cn/ ；hailuo MiniMax海螺 https://hailuoai.com/

## 要求
1. providers.rs：每平台 entry（对话页）、allowed_hosts（含第三方登录域：accounts.google.com/appleid.apple.com/idmsa.apple.com/github.com/login.microsoftonline.com/open.weixin.qq.com/passport.baidu.com 等按平台实际）、callback_origins、verified_methods。ProviderId 校验白名单（约94行 match）同步加新 id。
2. 登录判定泛化：providers.rs 建可配置规则表 WEB_PROVIDER_LOGIN_RULES（provider id -> chat hosts 后缀、chat path 前缀、login path 关键词、chat target URL），is_web_provider_chat_url/web_provider_chat_target 改查表，grok/instinct 迁入表保持原行为。logic-check 加规则表镜像测试（每平台 chat url true、login url false、第三方域 false）。
3. site_adapters.rs：每平台 adapter（host_patterns、thread_url_patterns、input/send 选择器尽力而为，通用 textarea/contenteditable 兜底），参照 grok/instinct/deepseek 现有 adapter 结构。deepseek 已有 adapter 不要重复。
4. 前端：public/logos/ 每平台自绘简洁 SVG logo（首字母/几何形，墨黑鎏金协调）；PROVIDER_LOGOS 注册；通讯录按国内/国外分组（provider id 集合判断），组内可折叠、搜索已有的确保覆盖；新增账号流程、群聊成员、多屏选择自动包含新平台（检查硬编码平台列表处，如 BROADCAST_PROTOCOL_PROVIDERS 只含协议渠道的不要乱加网页平台，但文案说明）；额度无数据优雅降级（已有逻辑确认）。
5. 去左侧 AI 图标栏：左栏只保留消息入口+底部功能按钮（外观/大脑/调节/GitHub/设置）；删除 rail 平台图标渲染及相关死代码/CSS（确认无其他引用）；消息页顶部平台筛选 pills 覆盖全部平台、横向滚动；快速新增统一走通讯录（顶栏+号/快速新增改为跳转通讯录并打开新增）。
6. 验证：npm run build 零警告零报错；logic-check cargo test 全过。不要 commit/push。完成后汇报改动文件清单。
