# Dot 原生 404 诊断（二次修复）

## 证据链
- 用户报错路径为 `/tbo`（无 query），即 POST create_dot_profile（protocol_dot.rs create_dot_profile），不是 GET 列表。GET /tbo?cursor=null&limit=10 的 404 此前被 not_found_as_ok=true 静默吞掉，profiles 为空后必然 POST，POST 再 404 才报错——GET 真实状态是诊断盲区，本轮已记录并附到错误信息。
- 请求构造核对：base https://chatgpt.com/backend-api；头含 Authorization Bearer、chatgpt-account-id、oai-device-id/oai-did、oai-language=en、originator=Codex Browser、x-openai-web-frontend、x-openai-codex-window-type、x-openai-rate-limit-join-workspace、x-openai-rejoin-pro-cta、Referer /dots、Chrome UA。无 Cookie 头（Bearer 模式，与网页 backend-api 一致）。
- account_id 来源：OAuth credentials → JWT claim chatgpt_account_id（parse_jwt_auth_claims）补齐。个人/工作区混淆无法在 VM 证伪，需诊断数据。
- token 过期走 401 NeedsAuth 分支，404 与过期无关（证据：backend_api_json_inner 状态分支）。
- 代理问题通常表现为连接错误/403/Cloudflare HTML（已有 is_cloudflare_html 分支），404 JSON 更指向账号/路由。
- POST body {display_name,create_thread,should_initialize} 无网页证据标注，保留。

## 本轮修复
1. 404 变体矩阵：full → 不带 chatgpt-account-id → 不带两个 x-openai 实验头，任一成功继续；全 404 才降级并记住。
2. 诊断块：method/URL/status/classification/detail/account_id 脱敏/token 长度/plan/已试变体/头清单，随错误文本可复制。
3. detail 分类：workspace_unsupported / account_not_enabled / route_not_found / unknown，文案对应。
4. GET 404 记录并附到 POST 失败信息。
5. 降级记忆 24h（temp 文件 multi-ai-dot-fallback.json，版本戳，升级后重试一次），不再反复尝试原生。

## 判定与下一步
- 若变体重试后成功：是请求构造问题，已自动修复。
- 若仍 404：请用户复制错误中的「Dot 诊断」块发回，凭 classification/detail/account_id 存在与否/plan 判定账号未开通 vs 工作区问题。Free 账号未开通 Dot 可能性高，但无诊断数据不下结论。
- Pi 本轮两次无产出（服务无响应，hello 测试空返回），由监督者直接实施，防死循环。
