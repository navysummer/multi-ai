# 交付验证门禁（零警告零报错）

每次修复/新功能交付前必跑，任一失败不得交付、不得以缺库为由跳过：

## 环境（VM Ubuntu 24.04）
- apt 源若 azure/cogent 镜像卡死，换 `http://archive.ubuntu.com/ubuntu`。
- 系统库：`libgtk-3-dev libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libsoup-3.0-dev libjavascriptcoregtk-4.1-dev libpipewire-0.3-dev libclang-dev clang libasound2-dev libudev-dev build-essential libssl-dev libxdo-dev patchelf file`
- Rust：`~/workspace/rustup/cargo/bin` 在 PATH。

## 必跑命令
```bash
cd ~/workspace/multi-ai-pi
npm run build                                   # 前端零警告零报错
cd src-tauri && RUSTFLAGS="-D warnings" cargo check --all-targets   # 全量 Rust，warning 即失败
cd logic-check && cargo test                    # 逻辑测试全过
```

## cfg 分支审查
Linux check 覆盖不到 macOS/Windows cfg 路径。改动涉及 `cfg(target_os="macos")`/`cfg(windows)` 时：
- 逐处审查被 gate 的函数与调用方 cfg 是否匹配（函数 cfg 不得窄于调用方）。
- 能交叉 check 的目标尽量跑；不能跑的在交付报告写明审查结论与残余风险，不冒充已验证。

## 同步
- 开工先同步 Mac 最新源码，报告用户本地改动。
- 交付同步回 Mac 逐文件哈希核对，未 commit/push（除非用户要求）。
