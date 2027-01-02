# 内置大脑列表 + 客卿(客户端)分类

现状: externalAgents 已支持 openai_api/local_cli 直连聊天(group_transport execute_local_cli_turn 流式)。内置大脑是特殊 external agent (BUILTIN_BRAIN_AGENT_ID) + computerUse.localBrainAgentId/Keys 选择; buildVirtualLocalBrainAgent 生成虚拟聊天。名录 extSection 标题「内置大脑 · API / CLI」混排全部 externalAgents, 无编辑/删除行内按钮, 添加大脑后列表不显示(用户报告)。

## 要求
1. ExternalAgentRecord 增加 category 字段(TS src/types.ts + Rust src-tauri/src/storage.rs, serde default, 向后兼容): "brain" | "client" | ""( legacy)。upsert_external_agent 命令透传 category(lib.rs 参数+normalize 校验 group_transport.rs)。
2. 内置大脑:
   - 名录独立分组「内置大脑」: 列出 category=brain 或 id=BUILTIN/MOBILE 或 legacy openai_api(无 category) 的每个大脑; 行内编辑/删除按钮; 分组头 + 添加按钮(打开 brain modal 新建模式, 新 uuid, 支持多个)。
   - 编辑: brain modal 预填该大脑, 保存 upsert 同 id category=brain; 删除: delete_external_agent + 若 localBrainAgentId/Keys 引用则清除。
   - 不需要聊天: 删除 buildVirtualLocalBrainAgent 虚拟聊天生成与 brain-save 后自动打开聊天; getDirectListExternalAgents 不再包含 brain 类(传讯列表无大脑会话); 会盟/观星台选择保持原有(仍可从 externalAgents 选)。
   - brain modal 保存时 category="brain"; localBrainAgentId 指向保存的大脑(保持主大脑语义)。
3. 客卿(客户端)分类:
   - 名录新分组「客卿 · 客户端」: 列出 category=client 实例, 行内编辑/删除, 点击行打开对应聊天(现有 data-desktop-ext-id 直连), 分组头 + 添加。
   - 添加/编辑复用 external-agents modal 或新 modal: 16 个客户端预设 chips: Claude Code(claude -p)、Codex(codex exec {prompt})、Gemini CLI(gemini -p {prompt})、Grok Build(grok -p {prompt},标注可配置)、Antigravity CLI(agy -p {prompt},标注)、OpenCode(opencode run {prompt})、OpenClaw(openclaw agent --message {prompt},标注)、Hermes Agent(hermes -z {prompt},标注)、Pi(pi -p {prompt})、Oh My Pi(omp -p {prompt},标注)、MiniMax Code(minimax -p {prompt},标注)、Kimi Code(kimi -p {prompt},标注)、DeepSeek Harness(deepseek -p {prompt},标注)、GitHub Copilot CLI(copilot -p {prompt})、Qoder CLI(qodercli -p {prompt},标注)、Step Code(step -p {prompt},标注)。命令/参数/工作目录可编辑兜底。
   - 保存 category="client", kind=local_cli, providerPreset=客户端 id。支持同客户端多个实例。
   - 本地安装检测: 新 Rust 命令 detect_cli_clients(commands: Vec<String>) -> [{command, path, version}] 用 which/PATH 查找 + --version 超时 2s; 前端在客卿分组/添加 modal 显示已装/未装。注册 lib.rs invoke_handler。cfg: windows 用 where/ PATHEXT 简化, 审查分支。
   - legacy local_cli(无 category)归入客卿分组显示(不丢失)。
4. 古风文案: 客卿带副标「客户端」; 产品名保留; en i18n 同步新文案。
5. 不回归登录/隔离/会盟。
6. 门禁: npm run build; cd src-tauri && RUSTFLAGS="-D warnings" cargo check --all-targets; logic-check cargo test。全零警告零报错。
