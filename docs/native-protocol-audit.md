# 原生协议审计（2027-01-01）

判定标准：官方 API 需自备 key 不算账号原生；网页版内部接口 + 登录 cookie/token 可复用算可原生；强签名/验证码/设备指纹不可靠的标注风险并保留网页通道。所有原生实现失败统一降级网页并带诊断（protocol_webai.rs）。

| 平台 | 结论 | 证据/说明 |
|---|---|---|
| ChatGPT | ✅ 已实现 | /api/auth/session 取 accessToken + backend-api/conversation SSE；可能遇 sentinel PoW，失败降级 |
| Claude | ✅ 已实现 | claude.ai/api/organizations + chat_conversations/completion SSE，cookie 鉴权 |
| Grok | ✅ 已实现 | grok.com/rest/app-chat/conversations/new NDJSON，cookie 鉴权 |
| Perplexity | ✅ 已实现 | /rest/sse/perplexity_ask，cookie 鉴权 |
| Mistral | ✅ 已实现 | chat.mistral.ai/api/chat，cookie 鉴权，需实机校准 |
| DeepSeek | ⚠️ 已实现（条件） | /api/v0/chat/completion 需 Bearer userToken + PoW；token 在 localStorage，cookie 中找到才走原生，否则降级网页 |
| Kimi | ⚠️ 已实现（条件） | /api/chat + completion/stream 需 Bearer token；同上 |
| 智谱清言 | ⚠️ 已实现（条件） | backend-api/assistant/stream 需 Bearer token；同上 |
| Instinct | ❌ 网页通道 | 无公开内部接口证据，Agent 型产品，接口未逆向确认 |
| Meta AI | ❌ 网页通道 | GraphQL doc_id + 强风控，签名频繁变更不可靠 |
| Copilot | ❌ 网页通道 | WebSocket + 动态令牌/签名，不可靠 |
| 豆包 | ❌ 网页通道 | 强签名（a_bogus/msToken）+ 风控验证码 |
| 千问 | ❌ 网页通道 | 签名 + 风控，内部接口频繁变更 |
| 元宝 | ❌ 网页通道 | 微信生态签名 + 风控 |
| 文心一言 | ❌ 网页通道 | 百度 passport + 签名风控 |
| 讯飞星火 | ❌ 网页通道 | WebSocket 签名鉴权，网页 token 不可直接复用 |
| MiniMax 海螺 | ❌ 网页通道 | 签名 + 设备指纹风控 |

已实现原生接入：直聊分发（direct_chat 两处）、群聊/一键群发（BROADCAST_PROTOCOL_PROVIDERS）、协议徽标、多屏可选。附件暂降级网页。

实机验证清单：8 个已实现平台逐个发消息确认原生回复；DeepSeek/Kimi/智谱确认 token 提取是否命中（未命中会降级并提示）；ChatGPT sentinel 拦截时降级文案是否清晰。
