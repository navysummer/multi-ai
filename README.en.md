# Multi-AI (多AI协同)

[简体中文](README.md) | **English**

[![Repository](https://img.shields.io/badge/Repository-navysummer%2Fmulti--ai-1556e8?style=flat-square)](https://github.com/navysummer/multi-ai)
[![Release](https://img.shields.io/github/v/release/navysummer/multi-ai?style=flat-square&label=Release)](https://github.com/navysummer/multi-ai/releases)
[![Platforms](https://img.shields.io/badge/Platforms-macOS%20%7C%20Windows%20%7C%20Linux%20%7C%20Android%20%7C%20iOS-2ea44f?style=flat-square)](#download--installation)
[![License](https://img.shields.io/badge/License-Apache--2.0-blue?style=flat-square)](LICENSE)

> **Repository**: [github.com/navysummer/multi-ai](https://github.com/navysummer/multi-ai)

[Quick Start](#3-minute-quick-start) · [Features](#key-features) · [Screenshots](#screenshots) · [Download](#download--installation) · [Development](#local-development)

---

**Multi-AI** is a cross-platform AI multi-account workbench built with Tauri 2 (macOS / Windows / Linux / Android / iOS) with arm32, arm64, x86 and x86_64 support. Keep multiple accounts strictly isolated in one app, orchestrate group chats, bind per-account IPs, and sync across desktop and mobile.

## 3-Minute Quick Start

1. **Install & launch**: Download the package for your platform and architecture from [Releases](https://github.com/navysummer/multi-ai/releases). On macOS, drag to `/Applications` and run `xattr -rd com.apple.quarantine /Applications/多AI协同.app` if blocked; on Windows, click **More info → Run anyway**; on Linux choose `.deb`, `.rpm` or `.AppImage`.
2. **Add your first account**: Pick a platform on the left → click **+ Add** to sign in. If Google sign-in is blocked, export cookies from Chrome and paste them in.
3. **Explore as needed**: Use **Proxy Pool** for separate exit IPs, **QR Sync** for mobile, or **Group Chat** to coordinate multiple AIs.

> Step-by-step illustrated walkthroughs live at **[the repository README](https://github.com/navysummer/multi-ai/blob/main/README.en.md)**.

## Supported Platforms

| Platform | Highlights |
| --- | --- |
| **Muse · Meta** | Native isolation, direct Noise/Protobuf protocol, rich media & quota sync |
| **Hark** | Native isolation, direct protocol, browser OAuth, daily/monthly quota sync |
| **Cue · Manus** | Streaming protocol, multi-roles (official cloud Agents + isolated local personas), credit sync |
| **Xiaodou · Doubao** | Direct protocol via SMS code, QR scan, or Cookie |
| **ChatGPT · Dot** | Official OAuth login, native protocol, 5h / weekly / Credits quotas |
| **Gemini · Google** | Cookie import supported |
| **Custom Sites / API / CLI** | Presets for ChatGPT, Claude, Gemini, DeepSeek, Kimi & Grok, plus any web app or OpenAI-compatible API |

## Key Features

- **Account Isolation & Live Quotas**: OS-native isolated containers with SQLite local storage, compact quota tracking (2s hover details on desktop), and one-click lightweight ↔ WebView switching.
- **Multi-AI Group Chat & Media**: **Parallel / Review / A2A Relay / Commander** modes, `@channel` auto-switching, chunked drag-and-drop video upload (500MB), PDF / DOCX / XLSX text extraction, inline PDF preview, and cross-platform video downloads (saved to Photos on mobile).
- **Creative Studio / Infinite Canvas (Pro)**: Multi-reference image-to-video, custom durations (up to 30s+), and AI-driven canvas workflow creation directly from direct/group chats.
- **Local OpenAI-Compatible API Gateway**: Built-in desktop gateway with account-pool routing, failover, concurrency control, quota-aware routing and cooldowns, exposing OpenAI-style `/v1/chat/completions`.
- **One-Click Broadcast (Desktop & Mobile)**: Dedicated **Broadcast** tab in Settings (direct entry in Mobile "Me" tab) that hides unlogged channels and concurrently sends a preset or custom prompt to all logged-in accounts in selected channels.
- **5-Platform Proxy Pool (sing-box)**: Built into macOS, Windows, Linux, iOS, and Android with subscription import, target-platform probes (Muse / Hark / Cue) with warm-connection RTT, bypass-TUN, Resin IP rotation, 2-hop pre-proxy, and Clash Verge support.
- **Zero-Knowledge Encrypted Sync**: One-time LAN QR transfer, optional Cloudflare relay, Docker / CF Workers WebSocket realtime sync, WebDAV, and `.mai` snapshots with full Meta subdomain cookie sync (add-only merge).
- **Local MCP Server & Computer Use**: Built-in `127.0.0.1` Bearer-authenticated MCP server (never exposes cookies) letting external agents list/call accounts and studio workflows; 10 desktop tools, tiered approvals, `Cmd/Ctrl+Shift+Esc` kill switch, and E2EE mobile remote control.
- **Companion, IM & Cross-Platform Polish**: Auto-updating Chrome/Edge sidebar extension, WeChat iLink / QQ Bot bridges, shared Markdown notebook, dark theme + Liquid Glass + Guofeng themes across all 5 platforms, multi-screen collaboration, built-in free translation, Android 16KB page alignment, and Simplified Chinese iOS prompts.

## Screenshots

<p align="center">
  <img src="docs/screenshots/desktop-v05-overview.png" alt="Desktop Overview" width="90%" />
</p>

<p align="center">
  <img src="docs/screenshots/desktop-group-chat.png" alt="Multi-AI Group Chat" width="49%" />
  <img src="docs/screenshots/desktop-v05-proxy-pool.png" alt="Built-in Proxy Pool" width="49%" />
</p>

<p align="center">
  <img src="docs/screenshots/android-muse-accounts.png" alt="Mobile Accounts" width="210" />
  <img src="docs/screenshots/android-muse-chat.png" alt="Mobile Isolated Chat" width="210" />
  <img src="docs/screenshots/desktop-v05-cue-roles.png" alt="Cue Multi-Roles" width="380" />
</p>

## Download & Installation

Download from [GitHub Releases](https://github.com/navysummer/multi-ai/releases) (in-place upgrades keep all accounts):

| Platform | Architecture | File | Notes |
| --- | --- | --- | --- |
| macOS | universal (x86_64 + arm64) | `multi-ai-macos-universal.dmg` / `.app.tar.gz` | macOS 13+; drag to `/Applications`, run `xattr -rd com.apple.quarantine /Applications/多AI协同.app` if warned |
| Windows | x64 / x86 / ARM64 | `multi-ai-windows-{x64,x86,arm64}-setup.exe` | Win 10 / 11; SmartScreen → More info → Run anyway; WebView2 required |
| Linux | x64 / x86 / ARM64 / ARM32 | `multi-ai-linux-{x64,x86,arm64,arm32}.{deb,rpm,AppImage}` | `.deb` for Debian/Ubuntu, `.rpm` for Fedora/RHEL, `.AppImage` universal |
| Android | arm64-v8a / armeabi-v7a / x86 / x86_64 | `multi-ai-android-universal-release.apk` | Android 7.0+ (16KB page-aligned for Android 15/16); allow unknown apps; SHA-256 verified in-app updates |
| iOS | arm64 | `multi-ai-ios-unsigned.ipa` | Unsigned iOS 16+ IPA (Simplified Chinese prompts); self-sign via Sideloadly / SideStore / AltStore |
| Browser Extension | universal | `multi-ai-browser-extension.zip` | Load unpacked in Chrome / Edge Developer Mode |

> Self-hosted realtime sync: see [`sync-server/`](sync-server) and [`sync-server-cf/`](sync-server-cf). See [PRIVACY.md](PRIVACY.md) for build differences, outbound requests, and SHA-256 verification.

## Local Development

Requirements: Node.js 22+, Rust 1.85+, Go 1.25+ (mobile sing-box), Android SDK/NDK 28+ (Android), macOS + Xcode (iOS); Linux requires WebKitGTK 4.1 / GTK3 development packages.

```bash
npm ci
npm run tauri -- dev
npm run tauri -- build
# Target a specific architecture, e.g.:
npm run tauri -- build --target x86_64-unknown-linux-gnu --bundles deb,appimage,rpm
npm run tauri -- android build --apk --target aarch64 armv7 i686 x86_64
bash scripts/build-ios-ipa.sh
cd sync-server && docker compose up -d
cd sync-server-cf && npx wrangler deploy
```

> The GitHub Actions release pipeline runs only on `v*` tags and builds macOS universal, Windows x64/x86/ARM64, Linux x64/x86/ARM64/ARM32 (deb/rpm/AppImage), Android universal APK with 4 ABIs, and unsigned iOS IPA.

## Credits & License

- Technical references: [qybaihe/botark](https://github.com/qybaihe/botark) (native protocol ideas), [Resinat/Resin](https://github.com/Resinat/Resin) (sticky proxy routing).
- Licensed under [Apache-2.0](LICENSE); an independent implementation of Multi-AI (多AI协同), maintained by navysummer. Releases provide both Official builds and pure open-source Community builds (`community-*`); see [PRIVACY.md](PRIVACY.md) for build differences, outbound requests, and SHA-256 verification.
