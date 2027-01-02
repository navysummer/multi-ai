// 观星台：2/3/4/6/9 分屏并行操作多个 AI 令牌（协议/网页）、会盟、API/CLI 与社交站点。
// 复用现有直聊/会盟后端通道与快照传讯，布局状态本地持久化。

import { invoke } from "@tauri-apps/api/core";
import type { ManagerSnapshot } from "../../types";
import type {
  DesktopExtension,
  DesktopExtensionContext,
  DesktopExtensionTab,
} from "../../extensions";

const STORAGE_KEY = "mai.multiscreen.v1";
const PROTOCOL_PROVIDERS = new Set(["muse", "hark", "cue", "xiaodou", "dot", "gemini", "grok", "instinct"]);

type SplitCount = 2 | 3 | 4 | 6 | 9;
const SPLIT_COUNTS: SplitCount[] = [2, 3, 4, 6, 9];
const MAX_CELLS = 9;

interface MultiScreenState {
  mode: SplitCount;
  cells: string[];
}

interface MultiScreenTarget {
  kind: "account" | "group" | "external" | "social";
  id: string;
  providerId?: string;
  uuid?: string;
  name: string;
  platformTag: string;
  badge: string;
  isProtocol?: boolean;
  entryUrl?: string;
}

function loadState(): MultiScreenState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<MultiScreenState>;
      const rawCount = (parsed as { count?: number }).count ?? parsed.mode;
      const mode = SPLIT_COUNTS.includes(rawCount as SplitCount) ? (rawCount as SplitCount) : 4;
      const cells = Array.isArray(parsed.cells)
        ? parsed.cells.filter((x): x is string => typeof x === "string").slice(0, MAX_CELLS)
        : [];
      while (cells.length < MAX_CELLS) cells.push("");
      return { mode, cells };
    }
  } catch {}
  return { mode: 4, cells: ["", "", "", "", "", "", "", "", ""] };
}

const ui: MultiScreenState & { expanded: number | null } = { ...loadState(), expanded: null };
const drafts: Record<number, string> = {};
const sending: Record<number, boolean> = {};
let lastCtx: DesktopExtensionContext | null = null;
let eventsBound = false;

function persist(): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ count: ui.mode, mode: ui.mode, cells: ui.cells }));
  } catch {}
}

function esc(v: string): string {
  return v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function cellCount(): number {
  return ui.mode;
}

function readStoredCount(): SplitCount | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { count?: number; mode?: number };
    const c = parsed.count ?? parsed.mode;
    return SPLIT_COUNTS.includes(c as SplitCount) ? (c as SplitCount) : null;
  } catch {
    return null;
  }
}

function gridStyle(count: number): string {
  const cols = count === 2 ? 2 : count === 3 ? 3 : count === 4 ? 2 : 3;
  const rows = Math.ceil(count / cols);
  return `grid-template-columns: repeat(${cols}, minmax(0, 1fr)); grid-template-rows: repeat(${rows}, minmax(0, 1fr));`;
}

function resolveTarget(snap: ManagerSnapshot, raw: string): MultiScreenTarget | null {
  if (!raw) return null;
  const [kind, a, b] = raw.split("|");
  if (kind === "acc" && a && b) {
    const prov = snap.providers.find((p) => p.id === a);
    const acc = snap.accounts.find((x) => x.providerId === a && x.uuid === b);
    if (!acc) return null;
    const isProtocol = Boolean(acc.lightweightChat) || PROTOCOL_PROVIDERS.has(a);
    return {
      kind: "account",
      id: raw,
      providerId: a,
      uuid: b,
      name: acc.alias || acc.uuid,
      platformTag: prov?.shortName || a,
      badge: isProtocol ? "协议" : "网页",
      isProtocol,
      entryUrl: prov?.entryUrl,
    };
  }
  if (kind === "group" && a) {
    const g = snap.groupChats.find((x) => x.id === a);
    if (!g) return null;
    return { kind: "group", id: a, name: g.name, platformTag: "会盟", badge: "会盟" };
  }
  if (kind === "ext" && a) {
    const ext = (snap.externalAgents ?? []).find((x) => x.id === a);
    if (!ext) {
      if (a === "00000000-0000-4000-8000-000000000b01") {
        return { kind: "external", id: raw, providerId: "api", uuid: a, name: "内置大脑", platformTag: "API", badge: "API" };
      }
      return null;
    }
    return {
      kind: "external",
      id: raw,
      providerId: ext.kind === "openai_api" ? "api" : "cli",
      uuid: ext.id,
      name: ext.name,
      platformTag: ext.kind === "openai_api" ? "API" : "CLI",
      badge: ext.kind === "openai_api" ? "API" : "CLI",
    };
  }
  if (kind === "social" && a) {
    const cp = (snap.customProviders ?? []).find((x) => x.id === a);
    if (!cp) return null;
    return { kind: "social", id: raw, name: cp.shortName || cp.name, platformTag: "社交", badge: "站点", entryUrl: cp.entryUrl };
  }
  return null;
}

function buildOptions(snap: ManagerSnapshot, current: string): string {
  const groups: Array<{ label: string; items: Array<{ value: string; label: string }> }> = [];
  const accounts = snap.accounts
    .filter((a) => a.authState !== "logged_out")
    .map((a) => {
      const prov = snap.providers.find((p) => p.id === a.providerId);
      const proto = Boolean(a.lightweightChat) || PROTOCOL_PROVIDERS.has(a.providerId);
      return {
        value: `acc|${a.providerId}|${a.uuid}`,
        label: `${a.alias || a.uuid} · ${prov?.shortName || a.providerId} · ${proto ? "协议" : "网页"}`,
      };
    });
  if (accounts.length) groups.push({ label: "AI 令牌", items: accounts });
  const chats = snap.groupChats.map((g) => ({ value: `group|${g.id}`, label: `${g.name} · 会盟` }));
  if (chats.length) groups.push({ label: "会盟", items: chats });
  const exts = (snap.externalAgents ?? []).map((e) => ({
    value: `ext|${e.id}`,
    label: `${e.name} · ${e.kind === "openai_api" ? "API" : "CLI"}`,
  }));
  if (exts.length) groups.push({ label: "内置大脑 / 客卿", items: exts });
  const socials = (snap.customProviders ?? []).map((cp) => ({
    value: `social|${cp.id}`,
    label: `${cp.shortName || cp.name} · 自定义站点`,
  }));
  if (socials.length) groups.push({ label: "社交 / 站点", items: socials });
  return [
    `<option value="" ${current ? "" : "selected"}>选择内容…</option>`,
    ...groups.map(
      (g) =>
        `<optgroup label="${esc(g.label)}">${g.items
          .map((it) => `<option value="${esc(it.value)}" ${it.value === current ? "selected" : ""}>${esc(it.label)}</option>`)
          .join("")}</optgroup>`
    ),
  ].join("");
}

function findMessages(snap: ManagerSnapshot, providerId: string, uuid: string) {
  const chat = (snap.cueDirectChats ?? []).find(
    (c) => (c.providerId ?? "cue") === providerId && c.accountUuid === uuid
  );
  return chat?.messages ?? [];
}

function renderMessages(snap: ManagerSnapshot, target: MultiScreenTarget): string {
  const msgs =
    target.kind === "group"
      ? snap.groupChats.find((g) => g.id === target.id)?.messages ?? []
      : target.kind === "account" || target.kind === "external"
        ? findMessages(snap, target.providerId || "cue", target.uuid || "")
        : [];
  if (msgs.length === 0) {
    return `<div class="ms-cell-empty-chat">${esc(target.kind === "social" ? "自定义站点已接入，可在直聊中展开网页端" : "暂无传讯，传令第一条传讯开始协作")}</div>`;
  }
  return msgs
    .slice(-30)
    .map((m) => {
      const mine = m.role === "user";
      return `<div class="ms-msg ${mine ? "is-user" : "is-ai"}">
        <div class="ms-msg-meta">${esc(mine ? "我" : m.senderName || target.name)}${m.status === "error" ? " · 未成" : ""}</div>
        <div class="ms-msg-bubble">${esc((m.content || "").slice(0, 2000))}</div>
      </div>`;
    })
    .join("");
}

function renderCell(ctx: DesktopExtensionContext, index: number): string {
  const snap = ctx.snapshot;
  const raw = ui.cells[index] ?? "";
  const target = resolveTarget(snap, raw);
  const headerControls = target
    ? `<span class="ms-cell-name">${esc(target.name)}</span>
       <span class="ms-platform-tag">${esc(target.platformTag)}</span>
       <span class="ms-proto-badge ${target.isProtocol ? "is-proto" : ""}">${esc(target.badge)}</span>
       <select class="ms-cell-select" data-ms-select="${index}" aria-label="${esc(ctx.t("选择格子 {0} 内容", index + 1))}">${buildOptions(snap, raw)}</select>
       <button class="ms-cell-btn" data-ms-refresh="${index}" title="${esc(ctx.t("重展"))}" type="button">↻</button>
       <button class="ms-cell-btn" data-ms-expand="${index}" title="${esc(ctx.t("放大 / 还原"))}" type="button">⤢</button>
       <button class="ms-cell-btn" data-ms-close="${index}" title="${esc(ctx.t("合上"))}" type="button">×</button>`
    : `<select class="ms-cell-select ms-empty-select" data-ms-select="${index}" aria-label="${esc(ctx.t("选择格子 {0} 内容", index + 1))}">${buildOptions(snap, raw)}</select>
       <button class="ms-cell-btn" data-ms-expand="${index}" title="${esc(ctx.t("放大 / 还原"))}" type="button">⤢</button>`;

  let body = "";
  if (!target) {
    body = `<div class="ms-cell-guide">
      <div class="ms-guide-title">${esc(ctx.t("格子 {0}", index + 1))}</div>
      <div class="ms-guide-desc">${esc(ctx.t("在顶部下拉菜单选择任意 AI 令牌、API/CLI、会盟或社交令牌"))}</div>
    </div>`;
  } else if (target.kind === "social") {
    body = `<div class="ms-cell-guide">
      <div class="ms-guide-title">${esc(target.name)}</div>
      <div class="ms-guide-desc">${esc(ctx.t("社交 / 自定义站点令牌"))}</div>
      <button class="wx-pill-btn primary" data-ms-open="${index}" type="button">${esc(ctx.t("展开网页端"))}</button>
    </div>`;
  } else if (target.kind === "account" && !target.isProtocol) {
    // 内嵌多槽位：每格独立 webview 实例（派生 store），同令牌多格互不影响。
    body = `<div class="ms-embedded-slot" data-ms-slot="${index}" data-ms-provider="${esc(target.providerId || "")}" data-ms-uuid="${esc(target.uuid || "")}" style="position:relative;flex:1;min-height:0;width:100%">
      <div class="ms-cell-guide"><div class="ms-guide-desc">${esc(ctx.t("内嵌隔离实例载入中…"))}</div></div>
    </div>`;
  } else {
    const busy = Boolean(sending[index]);
    body = `
      <div class="ms-chat-scroll" data-ms-scroll="${index}">${renderMessages(snap, target)}</div>
      <div class="ms-composer">
        <input class="ms-input" data-ms-input="${index}" value="${esc(drafts[index] ?? "")}" placeholder="${esc(ctx.t("向 {0} 传讯（Enter 传令）…", target.name))}" />
        <button class="wx-pill-btn primary" data-ms-send="${index}" type="button" ${busy ? "disabled" : ""}>${busy ? esc(ctx.t("传令中…")) : esc(ctx.t("传令"))}</button>
      </div>`;
  }

  return `<section class="ms-cell ${ui.expanded === index ? "is-expanded" : ""}" data-ms-cell="${index}">
    <header class="ms-cell-head">${headerControls}</header>
    <div class="ms-cell-body">${body}</div>
  </section>`;
}

let slotSyncTimer: number | null = null;
function syncEmbeddedSlots(): void {
  if (slotSyncTimer !== null) window.clearTimeout(slotSyncTimer);
  slotSyncTimer = window.setTimeout(() => {
    const slots = Array.from(document.querySelectorAll<HTMLElement>("[data-ms-slot]"));
    const specs = slots.map((el) => {
      const r = el.getBoundingClientRect();
      return {
        providerId: el.dataset.msProvider || "",
        uuid: el.dataset.msUuid || "",
        x: r.left, y: r.top, width: r.width, height: r.height,
        instanceId: `ms-cell-${el.dataset.msSlot || "0"}`,
      };
    }).filter((sp) => sp.providerId && sp.uuid && sp.width > 10 && sp.height > 10);
    void invoke("set_extra_desktop_webviews", { specs, hidden: specs.length === 0 }).catch(() => {});
  }, 60);
}

function renderStage(ctx: DesktopExtensionContext): string {
  lastCtx = ctx;
  const stored = readStoredCount();
  if (stored && stored !== ui.mode) {
    ui.mode = stored;
    if (ui.expanded !== null && ui.expanded >= ui.mode) ui.expanded = null;
  }
  const count = cellCount();
  const cells = Array.from({ length: count }, (_, i) => renderCell(ctx, i)).join("");
  syncEmbeddedSlots();
  return `<div class="ms-wrap">
    <div class="ms-toolbar">
      <div>
        <div class="ms-title">${esc(ctx.t("观星台"))}</div>
        <div class="ms-sub">${esc(ctx.t("支持任意 AI 令牌（协议 / 网页）、会盟同屏协作"))}</div>
      </div>
      <div class="ms-mode-seg" role="group" aria-label="${esc(ctx.t("分屏数量"))}">
        ${SPLIT_COUNTS.map((n) => `<button class="ms-mode-btn ${ui.mode === n ? "active" : ""}" data-ms-mode="${n}" type="button">${esc(ctx.t("{0} 分屏", n))}</button>`).join("")}
      </div>
    </div>
    <div class="ms-grid" style="${gridStyle(count)}">${cells}</div>
  </div>`;
}

function renderList(ctx: DesktopExtensionContext): string {
  void ctx;
  return "";
}

async function sendCell(ctx: DesktopExtensionContext, index: number): Promise<void> {
  const target = resolveTarget(ctx.snapshot, ui.cells[index] ?? "");
  const text = (drafts[index] ?? "").trim();
  if (!target || !text || sending[index]) return;
  sending[index] = true;
  ctx.rerender();
  try {
    if (target.kind === "group") {
      const next = await invoke<ManagerSnapshot>("send_group_message", {
        groupId: target.id,
        content: text,
        targetMembers: null,
        autoChannels: null,
        attachments: null,
        replyToId: null,
        templateId: null,
      });
      drafts[index] = "";
      ctx.acceptSnapshot?.(next);
    } else if (target.kind === "account" || target.kind === "external") {
      const next = await invoke<ManagerSnapshot>("send_direct_message", {
        providerId: target.providerId,
        uuid: target.uuid,
        content: text,
        attachments: null,
      });
      drafts[index] = "";
      ctx.acceptSnapshot?.(next);
    }
  } catch (err) {
    ctx.showToast(String(err));
  } finally {
    sending[index] = false;
    ctx.rerender();
  }
}

function bindEvents(ctx: DesktopExtensionContext): void {
  lastCtx = ctx;
  if (eventsBound) return;
  eventsBound = true;

  window.addEventListener("resize", () => syncEmbeddedSlots());
  document.addEventListener("click", (ev) => {
    const el = ev.target as HTMLElement | null;
    const cur = lastCtx;
    if (!el || !cur) return;
    const modeBtn = el.closest<HTMLElement>("[data-ms-mode]");
    if (modeBtn) {
      const next = Number(modeBtn.dataset.msMode);
      ui.mode = SPLIT_COUNTS.includes(next as SplitCount) ? (next as SplitCount) : 4;
      if (ui.expanded !== null && ui.expanded >= ui.mode) ui.expanded = null;
      persist();
      cur.rerender();
      return;
    }
    const refresh = el.closest<HTMLElement>("[data-ms-refresh]");
    if (refresh) {
      const idx = Number(refresh.dataset.msRefresh);
      const target = resolveTarget(cur.snapshot, ui.cells[idx] ?? "");
      if (target?.kind === "account" && target.providerId && target.uuid) {
        void invoke<ManagerSnapshot>("reload_account", { providerId: target.providerId, uuid: target.uuid })
          .then((next) => cur.acceptSnapshot?.(next))
          .catch(() => {});
      }
      cur.rerender();
      return;
    }
    const expand = el.closest<HTMLElement>("[data-ms-expand]");
    if (expand) {
      const idx = Number(expand.dataset.msExpand);
      ui.expanded = ui.expanded === idx ? null : idx;
      cur.rerender();
      return;
    }
    const close = el.closest<HTMLElement>("[data-ms-close]");
    if (close) {
      const idx = Number(close.dataset.msClose);
      ui.cells[idx] = "";
      drafts[idx] = "";
      if (ui.expanded === idx) ui.expanded = null;
      persist();
      cur.rerender();
      return;
    }
    const send = el.closest<HTMLElement>("[data-ms-send]");
    if (send) {
      const idx = Number(send.dataset.msSend);
      void sendCell(cur, idx);
      return;
    }
    const isolated = el.closest<HTMLElement>("[data-ms-isolated]");
    if (isolated) {
      const idx = Number(isolated.dataset.msIsolated);
      const target = resolveTarget(cur.snapshot, ui.cells[idx] ?? "");
      if (target?.kind === "account" && target.providerId && target.uuid) {
        void invoke<string>("open_isolated_chat", {
          providerId: target.providerId,
          uuid: target.uuid,
          instanceId: `ms-cell-${idx}`,
        })
          .then((msg) => cur.showToast(msg))
          .catch((err) => cur.showToast(String(err)));
      }
      return;
    }
    const open = el.closest<HTMLElement>("[data-ms-open]");
    if (open) {
      const idx = Number(open.dataset.msOpen);
      const target = resolveTarget(cur.snapshot, ui.cells[idx] ?? "");
      if (target?.kind === "account" && target.providerId && target.uuid) {
        cur.setActiveTab("chats");
        void invoke<ManagerSnapshot>("switch_account", { providerId: target.providerId, uuid: target.uuid })
          .then((next) => cur.acceptSnapshot?.(next))
          .catch(() => {});
      } else if (target?.kind === "social" && target.entryUrl) {
        void invoke("open_external_url", { url: target.entryUrl }).catch(() => {});
      }
    }
  });

  document.addEventListener("change", (ev) => {
    const el = ev.target as HTMLElement | null;
    const cur = lastCtx;
    if (!el || !cur) return;
    const sel = el.closest<HTMLSelectElement>("[data-ms-select]");
    if (!sel) return;
    const idx = Number(sel.dataset.msSelect);
    ui.cells[idx] = sel.value;
    if (!sel.value && ui.expanded === idx) ui.expanded = null;
    persist();
    cur.rerender();
  });

  document.addEventListener("input", (ev) => {
    const el = ev.target as HTMLInputElement | null;
    if (!el) return;
    const inp = el.closest<HTMLInputElement>("[data-ms-input]");
    if (!inp) return;
    const idx = Number(inp.dataset.msInput);
    drafts[idx] = inp.value;
  });

  document.addEventListener("keydown", (ev) => {
    const el = ev.target as HTMLElement | null;
    const cur = lastCtx;
    if (!el || !cur || ev.key !== "Enter") return;
    const inp = el.closest<HTMLInputElement>("[data-ms-input]");
    if (!inp) return;
    ev.preventDefault();
    const idx = Number(inp.dataset.msInput);
    drafts[idx] = inp.value;
    void sendCell(cur, idx);
  });
}

function multiscreenTab(): DesktopExtensionTab {
  return {
    id: "multiscreen",
    label: () => "观星台",
    railLabel: () => "观星台",
    searchPlaceholder: () => "寻观星台...",
    plusTitle: () => "观星台",
    fullWidthStage: true,
    hidesNativeWebview: true,
    onSelect: () => {},
    renderList,
    renderStage,
    onPlusClick: (ctx) => {
      ui.mode = ui.mode === 2 ? 4 : 2;
      persist();
      ctx.rerender();
    },
  };
}

export const multiscreenExtension: DesktopExtension = {
  id: "open-multiscreen",
  description: "2 / 3 / 4 / 6 / 9 分屏并行操作多个 AI 令牌、会盟、API/CLI 与社交站点。",
  desktopTabs: [multiscreenTab()],
  init: () => {},
  bindEvents,
  commandPaletteItems: () => [{ label: "观星台", tag: "工作台", action: "open-multiscreen" }],
  handleCommandAction: (action) => {
    if (action !== "open-multiscreen") return false;
    document.querySelector<HTMLElement>('[data-desktop-tab="multiscreen"]')?.click();
    return true;
  },
};
