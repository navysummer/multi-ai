// 造化坊（Studio）开源页签实现。
// 作为 DesktopExtension 注入顶栏「创作」页签（札记之后、扩展页签之前）。

import { invoke } from "@tauri-apps/api/core";
import type { LocalGatewayStatus, ManagerSnapshot } from "../../types";
import type {
  DesktopExtension,
  DesktopExtensionContext,
  DesktopExtensionTab,
} from "../../extensions";
import {
  loadStudioStore,
  getStudioProject,
  upsertStudioProject,
  deleteStudioProject,
  createProjectFromSpec,
  normalizeProject,
  autoLayout,
  kindLabel,
  type StudioProjectData,
  type StudioNodeData,
} from "./studioStore";

// ---- 模块级 UI 状态 ----
type StudioView = "home" | "recent" | "pools" | "assets" | "tasks" | "canvas";
let gatewayStatus: LocalGatewayStatus | null = null;
let eventsBound = false;
let activeCtx: DesktopExtensionContext | null = null;

const ui = {
  view: "home" as StudioView,
  activeProjectId: "",
  selectedNodeKey: "",
  panX: 0,
  panY: 0,
  zoom: 1,
  draggingNode: null as string | null,
  dragOffsetX: 0,
  dragOffsetY: 0,
  panning: false,
  panStartX: 0,
  panStartY: 0,
  spaceDown: false,
  selectedEdge: "",
  linking: null as null | { fromKey: string; fromSide: "out" | "in"; x: number; y: number; snapKey: string },
  panMoved: 0,
  dragMoved: false,
  dragStartClientX: 0,
  dragStartClientY: 0,
  panelX: null as number | null,
  panelY: null as number | null,
  panelDrag: null as null | { dx: number; dy: number },
};

const NODE_W = 260;
const PORT_Y = 44;
function edgeSig(from: string, to: string): string { return `${from}->${to}`; }
function edgePathD(x1: number, y1: number, x2: number, y2: number): string {
  const dx = Math.max(48, Math.abs(x2 - x1) / 2);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}
function wouldCycle(project: StudioProjectData, from: string, to: string): boolean {
  const adj = new Map<string, string[]>();
  for (const e of project.edges) {
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from)!.push(e.to);
  }
  const stack = [to];
  const seen = new Set<string>();
  while (stack.length) {
    const cur = stack.pop()!;
    if (cur === from) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const nx of adj.get(cur) ?? []) stack.push(nx);
  }
  return false;
}
function canvasWorld(ev: MouseEvent): { x: number; y: number } {
  const canvas = document.getElementById("studio-canvas") as HTMLElement | null;
  const rect = canvas?.getBoundingClientRect();
  const cx = rect ? ev.clientX - rect.left : ev.clientX;
  const cy = rect ? ev.clientY - rect.top : ev.clientY;
  return { x: (cx - ui.panX) / ui.zoom, y: (cy - ui.panY) / ui.zoom };
}
function isTypingTarget(t: HTMLElement | null): boolean {
  if (!t) return false;
  const tag = t.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || t.isContentEditable;
}
// 前端项目同步到 Rust 存储（MCP 可见）；失败静默（浏览器预览环境无 Tauri）
let syncTimer: number | undefined;
function syncProjectToBackend(project: StudioProjectData): void {
  window.clearTimeout(syncTimer);
  syncTimer = window.setTimeout(() => {
    void invoke("upsert_studio_project", { project: toBackendProject(project) }).catch(() => {});
  }, 400);
}
function toBackendProject(p: StudioProjectData): Record<string, unknown> {
  return {
    id: p.id, name: p.name,
    nodes: p.nodes.map((n) => ({
      key: n.key, kind: n.kind, title: n.title, prompt: n.prompt,
      image_path: n.imagePath ?? null, duration_secs: n.durationSecs ?? null,
      aspect_ratio: n.aspectRatio ?? null, candidate_count: n.candidateCount ?? null,
      provider_id: n.providerId ?? null, account_uuid: n.accountUuid ?? null,
      pool_id: n.poolId ?? null, status: n.status, output: n.output ?? null,
      output_path: n.outputPath ?? null, error: n.error ?? null, x: n.x, y: n.y,
    })),
    edges: p.edges.map((e) => ({ from: e.from, to: e.to, from_port: e.fromPort ?? null, to_port: e.toPort ?? null })),
    created_at_ms: p.createdAtMs, updated_at_ms: p.updatedAtMs,
    running: p.running, last_run_id: p.lastRunId ?? null,
  };
}
// 拉取 Rust 存储（MCP/聊天提案创建的项目）合并进本地，updatedAt 新者胜
let backendSyncInFlight = false;
async function syncFromBackend(ctx: DesktopExtensionContext): Promise<void> {
  if (backendSyncInFlight) return;
  backendSyncInFlight = true;
  try {
    const raw = await invoke<Array<Record<string, unknown>>>("list_studio_projects");
    if (!Array.isArray(raw)) return;
    let changed = false;
    for (const item of raw) {
      const incoming = normalizeProject(item);
      if (!incoming) continue;
      const local = getStudioProject(incoming.id);
      if (!local || incoming.updatedAtMs > local.updatedAtMs) {
        if (incoming.nodes.some((n) => !n.x && !n.y)) autoLayout(incoming.nodes, incoming.edges);
        upsertStudioProject(incoming);
        changed = true;
      }
    }
    if (changed) ctx.rerender();
  } catch {
    // 无 Tauri 环境忽略
  } finally {
    backendSyncInFlight = false;
  }
}

function applyViewportTransform(): void {
  const vp = document.getElementById("studio-viewport") as HTMLElement | null;
  if (vp) {
    vp.style.transform = `translate(${ui.panX}px, ${ui.panY}px) scale(${ui.zoom})`;
  }
  const zb = document.getElementById("studio-zoom-badge") as HTMLElement | null;
  if (zb) zb.textContent = `${Math.round(ui.zoom * 100)}%`;
}

function clampZoom(z: number): number {
  return Math.min(2.5, Math.max(0.2, z));
}

function zoomAt(cx: number, cy: number, factor: number): void {
  const next = clampZoom(ui.zoom * factor);
  const scale = next / ui.zoom;
  // 保持光标下的世界坐标不动
  ui.panX = cx - (cx - ui.panX) * scale;
  ui.panY = cy - (cy - ui.panY) * scale;
  ui.zoom = next;
  applyViewportTransform();
}

function esc(v: string): string {
  return v
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function activeProject(): StudioProjectData | null {
  if (!ui.activeProjectId) return null;
  return getStudioProject(ui.activeProjectId);
}

function setActiveProject(ctx: DesktopExtensionContext, id: string): void {
  ui.activeProjectId = id;
  ui.selectedNodeKey = "";
  ui.selectedEdge = "";
  ui.view = "canvas";
  ctx.rerender();
}

function persistProject(p: StudioProjectData): void {
  p.updatedAtMs = Date.now();
  upsertStudioProject(p);
  syncProjectToBackend(p);
}

// ---- 节点执行（开源版） ----
function extractReply(snap: ManagerSnapshot, pid: string, uid: string): string | null {
  const chat = (snap.cueDirectChats ?? []).find(
    (c) => (c.providerId ?? "cue") === pid && c.accountUuid === uid
  );
  const msgs = chat?.messages ?? [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.role !== "user" && m.content) return m.content;
  }
  return null;
}

// 从最近一条非用户传讯中提取媒体（图片/视频）URL 与本地路径。
function extractReplyMedia(
  snap: ManagerSnapshot,
  pid: string,
  uid: string
): { url?: string; localPath?: string; kind?: string } | null {
  const chat = (snap.cueDirectChats ?? []).find(
    (c) => (c.providerId ?? "cue") === pid && c.accountUuid === uid
  );
  const msgs = chat?.messages ?? [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.role === "user") continue;
    const media = m.media ?? [];
    for (const item of media) {
      if (item.kind === "image" || item.kind === "video") {
        return { url: item.url || undefined, localPath: item.localPath || undefined, kind: item.kind };
      }
    }
  }
  return null;
}

async function runSingleNode(
  ctx: DesktopExtensionContext,
  project: StudioProjectData,
  node: StudioNodeData,
  upstreamOutputs: Map<string, string>
): Promise<void> {
  node.status = "running";
  project.updatedAtMs = Date.now();
  upsertStudioProject(project);
  ctx.rerender();
  try {
    switch (node.kind) {
      case "text": {
        node.output = node.prompt || (upstreamOutputs.values().next().value ?? "");
        node.status = "done";
        break;
      }
      case "asset": {
        if (!node.imagePath) throw new Error("参考图节点未指定图片路径（在节点弹窗填写图片路径）");
        node.outputPath = node.imagePath;
        node.output = node.imagePath;
        node.status = "done";
        break;
      }
      case "pick_image": {
        const upstream = Array.from(upstreamOutputs.values()).find(Boolean) ?? "";
        node.output = node.imagePath || upstream;
        node.outputPath = node.imagePath || (upstream.startsWith("/") ? upstream : undefined);
        if (!node.output) {
          node.status = "degraded";
          node.error = "选图节点无上游产物且未指定图片";
        } else {
          node.status = "done";
        }
        break;
      }
      case "ai_write": {
        if (!node.accountUuid) {
          throw new Error("AI 写作节点未指定令牌");
        }
        const pid = node.providerId || "muse";
        const upstream = Array.from(upstreamOutputs.values()).join("\n\n");
        const prompt = upstream ? `${node.prompt}\n\n【上游内容】\n${upstream}` : node.prompt;
        const snap = await invoke<ManagerSnapshot>("send_direct_message", {
          providerId: pid,
          uuid: node.accountUuid,
          content: prompt,
          attachments: null,
        });
        const reply = extractReply(snap, pid, node.accountUuid);
        if (!reply) throw new Error("令牌未回传文本（可能未入阁或本源法门不可用）");
        node.output = reply;
        node.status = "done";
        break;
      }
      case "ai_image":
      case "ai_video": {
        // 复用既有令牌直聊媒体通道：向支持生图/生视频的令牌发送提示词，
        // 从回复中提取真实图片/视频 URL 或本地缓存路径。
        const pid = node.providerId || "muse";
        const uid = node.accountUuid;
        if (!uid) {
          throw new Error("该节点未指定令牌（需选择支持媒体生成的令牌）");
        }
        const upstream = Array.from(upstreamOutputs.values()).join("\n\n");
        const hints = [
          node.aspectRatio ? `画幅 ${node.aspectRatio}` : "",
          node.kind === "ai_video" && node.durationSecs ? `时长 ${node.durationSecs} 秒` : "",
          node.kind === "ai_image" && node.candidateCount ? `生成 ${node.candidateCount} 张候选` : "",
        ].filter(Boolean).join("，");
        const basePrompt = hints ? `${node.prompt}（${hints}）` : node.prompt;
        const prompt = upstream ? `${basePrompt}\n\n【上游内容】\n${upstream}` : basePrompt;
        const snap = await invoke<ManagerSnapshot>("send_direct_message", {
          providerId: pid,
          uuid: uid,
          content: prompt,
          attachments: null,
        });
        const media = extractReplyMedia(snap, pid, uid);
        if (media && (media.url || media.localPath)) {
          node.output = media.url || media.localPath;
          node.outputPath = media.localPath;
          node.status = "done";
          break;
        }
        const text = extractReply(snap, pid, uid);
        if (text) {
          node.output = text;
          node.status = "degraded";
          node.error = "令牌只回传文本，未产出媒体";
          break;
        }
        throw new Error("令牌未回传媒体，请核准该令牌支持生图/生视频");
      }
      case "export": {
        node.output = Array.from(upstreamOutputs.values()).join("\n\n---\n\n");
        node.status = "done";
        break;
      }
      default: {
        node.output = "未知节点类型，直通";
        node.status = "done";
      }
    }
    if (node.status !== "degraded") node.error = undefined;
  } catch (err) {
    node.status = "error";
    node.error = String(err);
  }
  project.updatedAtMs = Date.now();
  upsertStudioProject(project);
  ctx.rerender();
}

async function runWorkflow(ctx: DesktopExtensionContext): Promise<void> {
  const project = activeProject();
  if (!project || project.running) return;
  if (project.nodes.length === 0) {
    ctx.showToast("请先增添至少一个节点");
    return;
  }
  project.running = true;
  project.lastRunId = `run-${Date.now().toString(36)}`;
  for (const n of project.nodes) {
    n.status = "idle";
    n.error = undefined;
  }
  upsertStudioProject(project);
  ctx.rerender();

  // 拓扑排序（简单 Kahn）
  const indeg = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const n of project.nodes) {
    indeg.set(n.key, 0);
    adj.set(n.key, []);
  }
  for (const e of project.edges) {
    if (adj.has(e.from) && indeg.has(e.to)) {
      adj.get(e.from)!.push(e.to);
      indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
    }
  }
  const queue = Array.from(indeg.entries())
    .filter(([, d]) => d === 0)
    .map(([k]) => k)
    .sort();
  const order: string[] = [];
  while (queue.length) {
    const cur = queue.shift()!;
    order.push(cur);
    for (const nx of adj.get(cur) ?? []) {
      const d = (indeg.get(nx) ?? 1) - 1;
      indeg.set(nx, d);
      if (d === 0) queue.push(nx);
    }
  }
  if (order.length !== project.nodes.length) {
    project.running = false;
    upsertStudioProject(project);
    ctx.rerender();
    ctx.showToast("工作流存在环路，无法运行");
    return;
  }

  const outputs = new Map<string, string>();
  const blocked = new Set<string>();
  let failed = false;
  for (const key of order) {
    const node = project.nodes.find((n) => n.key === key);
    if (!node) continue;
    const preds = project.edges.filter((e) => e.to === key).map((e) => e.from);
    if (preds.some((k) => blocked.has(k))) {
      node.status = "error";
      node.error = "上游节点未成，已跳过";
      blocked.add(key);
      failed = true;
      upsertStudioProject(project);
      ctx.rerender();
      continue;
    }
    const upstream = new Map<string, string>();
    for (const k of preds) {
      const v = outputs.get(k);
      if (v) upstream.set(k, v);
    }
    await runSingleNode(ctx, project, node, upstream);
    if (node.output) outputs.set(node.key, node.output);
    if (node.status === "error") {
      failed = true;
      blocked.add(key);
    }
  }
  project.running = false;
  persistProject(project);
  ctx.rerender();
  ctx.showToast(
    failed
      ? "工作流运行结束，存在未成节点（独立分支已继续执行）"
      : project.nodes.some((n) => n.status === "degraded")
        ? "工作流已完成（部分节点降级：令牌未回传媒体）"
        : "工作流运行完成"
  );
}

// E4：画卷文本产物存回札记（upsert_note）。
async function saveWorkflowToNote(ctx: DesktopExtensionContext): Promise<void> {
  const project = activeProject();
  if (!project) return;
  const outputs = project.nodes
    .filter((n) => n.output || n.outputPath)
    .map((n) => `## ${n.title || kindLabel(n.kind)}\n${n.outputPath || n.output || ""}`)
    .join("\n\n");
  if (!outputs.trim()) {
    ctx.showToast("画卷暂无产物，先运行工作流");
    return;
  }
  try {
    const title = `工作台产物 · ${project.name}`;
    const content = `# ${title}\n\n${outputs}`;
    await invoke("upsert_note", {
      id: null,
      title,
      content,
      tags: ["工作台产物"],
      pinned: false,
      sourceLabel: "造化坊",
    });
    ctx.showToast(`已存为笔记「${title}」`);
  } catch (err) {
    ctx.showToast(`封存笔记未成：${String(err)}`);
  }
}

// E1：画卷产物一键回贴会盟（作为传讯/交付物）。
async function postWorkflowToGroup(ctx: DesktopExtensionContext): Promise<void> {
  const project = activeProject();
  if (!project) return;
  const outputs = project.nodes
    .filter((n) => n.output || n.outputPath)
    .map((n) => `【${n.title || kindLabel(n.kind)}】\n${n.outputPath || n.output || ""}`)
    .join("\n\n");
  if (!outputs.trim()) {
    ctx.showToast("画卷暂无产物，先运行工作流");
    return;
  }
  const groups = ctx.snapshot.groupChats ?? [];
  if (groups.length === 0) {
    ctx.showToast("暂无会盟可回贴，请先创建会盟");
    return;
  }
  const group = groups[0];
  try {
    const content = `【创意工作台产物】「${project.name}」\n\n${outputs}`;
    await invoke("send_group_message", {
      groupId: group.id,
      content,
      targetMembers: null,
      autoChannels: null,
      attachments: null,
      replyToId: null,
      templateId: null,
    });
    ctx.showToast(`已回贴到会盟「${group.name}」`);
  } catch (err) {
    ctx.showToast(`回贴未成：${String(err)}`);
  }
}

function addNode(ctx: DesktopExtensionContext, kind: StudioNodeData["kind"]): void {
  const project = activeProject();
  if (!project) return;
  const i = project.nodes.length;
  const key = `n${Date.now().toString(36)}${i}`;
  const canvas = document.getElementById("studio-canvas") as HTMLElement | null;
  const rect = canvas?.getBoundingClientRect();
  const cx = rect ? (rect.width / 2 - ui.panX) / ui.zoom - NODE_W / 2 : 80 + (i % 3) * 340;
  const cy = rect ? (rect.height / 2 - ui.panY) / ui.zoom - 44 : 60 + Math.floor(i / 3) * 260;
  const jitter = (i % 5) * 28;
  project.nodes.push({
    key,
    kind,
    title: kindLabel(kind),
    prompt: "",
    x: Math.max(0, Math.round(cx + jitter)),
    y: Math.max(0, Math.round(cy + jitter)),
    status: "idle",
  });
  const fromKey = ui.selectedNodeKey;
  if (fromKey && fromKey !== key && project.nodes.some((n) => n.key === fromKey)) {
    project.edges.push({ from: fromKey, to: key });
    ctx.showToast(`已增添${kindLabel(kind)}节点并自动连线`);
  }
  ui.selectedNodeKey = key;
  ui.selectedEdge = "";
  persistProject(project);
  ctx.rerender();
}

// ---- 渲染：左侧导航 ----
function renderList(ctx: DesktopExtensionContext): string {
  const store = loadStudioStore();
  const nav: Array<{ id: StudioView; label: string; icon: string }> = [
    { id: "home", label: "我的法宝", icon: `<svg class="gf-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 4 7.5v9L12 21l8-4.5v-9z"/><path d="m12 8 3 2v4l-3 2-3-2v-4z"/></svg>` },
    { id: "recent", label: "近作", icon: `<svg class="gf-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>` },
    { id: "pools", label: "灵力池", icon: `<svg class="gf-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3 7.5 4.3v8.6L12 20.2l-7.5-4.3V7.3z"/><circle cx="12" cy="11.6" r="2.2"/></svg>` },
    { id: "assets", label: "藏珍阁", icon: `<svg class="gf-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="5" width="16" height="14" rx="2"/><path d="M4 10h16M9 5v14"/></svg>` },
    { id: "tasks", label: "枢机处", icon: `<svg class="gf-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 7h14M5 12h14M5 17h14"/></svg>` },
  ];
  return `
    <div class="wx-pools-col studio-nav-col">
      <div class="wx-pools-head-card">
        <div>
          <div class="wx-pools-title">${ctx.tHtml("造化坊")}</div>
          <div class="wx-pools-sub">${ctx.tHtml("共 {0} 个画卷项目", store.projects.length)}</div>
        </div>
      </div>
      <div class="studio-nav-list" role="tablist" aria-label="${ctx.tHtml("造化坊导航")}">
        ${nav
          .map(
            (item) => `
          <button class="studio-nav-item ${ui.view === item.id ? "active" : ""}" data-studio-nav="${item.id}" type="button">
            <span class="studio-nav-icon">${item.icon}</span>
            <span>${ctx.tHtml(item.label)}</span>
          </button>`
          )
          .join("")}
      </div>
      ${
        ui.activeProjectId
          ? `<button class="studio-nav-back ${ui.view === "canvas" ? "active" : ""}" data-studio-nav="canvas" type="button">← ${ctx.tHtml("回身当前画卷")}</button>`
          : ""
      }
    </div>
  `;
}

function kindTag(p: StudioProjectData): string {
  const kinds = Array.from(new Set(p.nodes.map((n) => n.kind)));
  return kinds.length ? kinds.map((k) => kindLabel(k)).join(" · ") : "空项目";
}

function formatTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// ---- 渲染：画卷（右列） ----
function renderNodeCard(ctx: DesktopExtensionContext, node: StudioNodeData): string {
  void ctx;
  const selected = node.key === ui.selectedNodeKey;
  const statusCls = node.status === "error" ? "is-error" : node.status === "running" ? "is-running" : node.status === "degraded" ? "is-degraded" : node.status === "done" ? "is-done" : "";
  const outPreview = node.output ? node.output.replace(/\s+/g, " ").trim().slice(0, 40) : "";
  return `
    <div class="studio-node ${statusCls} ${selected ? "is-selected" : ""}" data-studio-node="${esc(node.key)}"
         style="left:${node.x}px;top:${node.y}px;" data-studio-drag="${esc(node.key)}">
      <div class="studio-node-head">
        <span class="studio-node-kind">${esc(kindLabel(node.kind))}</span>
        <span class="studio-node-status">${statusText(node.status)}</span>
      </div>
      <div class="studio-node-title">${esc(node.title || kindLabel(node.kind))}</div>
      ${node.prompt ? `<div class="studio-node-prompt">${esc(node.prompt.slice(0, 40))}</div>` : ""}
      ${outPreview ? `<div class="studio-node-out">${esc(outPreview)}</div>` : ""}
      ${node.error ? `<div class="studio-node-err">${esc(node.error.slice(0, 60))}</div>` : ""}
      <span class="studio-port studio-port-in" data-studio-port-in="${esc(node.key)}" title="输入端口：拖到此处连线"></span>
      <span class="studio-port studio-port-out" data-studio-port-out="${esc(node.key)}" title="输出端口：按住拖拽到目标节点连线"></span>
    </div>
  `;
}

function statusText(s: StudioNodeData["status"]): string {
  switch (s) {
    case "running": return "运行中";
    case "done": return "完成";
    case "error": return "未成";
    case "degraded": return "降级";
    default: return "待运行";
  }
}

function renderCanvasStage(ctx: DesktopExtensionContext): string {
  const project = activeProject();
  if (!project) {
    return `
      <div class="studio-empty">
        <div class="studio-empty-icon"></div>
        <div class="studio-empty-title">${ctx.tHtml("无限画卷造化坊")}</div>
        <div class="studio-empty-desc">${ctx.tHtml("从左侧选择一个项目，或创建新项目开始创作。AI 生成的工作流提案可直接生成到工作台。")}</div>
        <div class="studio-empty-actions">
          <button class="wx-pill-btn primary" data-studio-new="1" type="button">${ctx.tHtml("+ 新立项目")}</button>
        </div>
      </div>
    `;
  }
  const edgesHtml = project.edges
    .map((e) => {
      const from = project.nodes.find((n) => n.key === e.from);
      const to = project.nodes.find((n) => n.key === e.to);
      if (!from || !to) return "";
      const d = edgePathD(from.x + NODE_W, from.y + PORT_Y, to.x, to.y + PORT_Y);
      const sig = edgeSig(e.from, e.to);
      const sel = ui.selectedEdge === sig ? " is-selected" : "";
      return `<g class="studio-edge-group${sel}" data-studio-edge="${esc(sig)}">
        <path d="${d}" class="studio-edge-hit" data-edge-from="${esc(e.from)}" data-edge-to="${esc(e.to)}" />
        <path d="${d}" class="studio-edge" data-edge-from="${esc(e.from)}" data-edge-to="${esc(e.to)}" marker-end="url(#studio-arrow)" />
      </g>`;
    })
    .join("");
  const selEdgeObj = project.edges.find((e) => edgeSig(e.from, e.to) === ui.selectedEdge);
  const selEdgeChip = selEdgeObj
    ? `<div class="studio-edge-chip"><span>连线：${esc(project.nodes.find((n) => n.key === selEdgeObj.from)?.title ?? selEdgeObj.from)} → ${esc(project.nodes.find((n) => n.key === selEdgeObj.to)?.title ?? selEdgeObj.to)}</span><button class="wx-pill-btn danger" data-studio-delete-edge="1" type="button">${ctx.tHtml("抹去连线")}</button></div>`
    : "";
  const nodesHtml = project.nodes.map((n) => renderNodeCard(ctx, n)).join("");
  const selNode = project.nodes.find((n) => n.key === ui.selectedNodeKey);
  const selPanel = selNode ? renderNodePanel(ctx, selNode) : "";
  const zoomPct = Math.round(ui.zoom * 100);
  return `
    <div class="studio-stage-wrap">
      <div class="studio-toolbar">
        <button class="wx-pill-btn" data-studio-run="1" type="button" ${project.running ? "disabled" : ""}>${project.running ? ctx.tHtml("运行中…") : ctx.tHtml("运行工作流")}</button>
        <span class="studio-toolbar-sep"></span>
        <button class="wx-pill-btn" data-studio-add="text" type="button">${ctx.tHtml("+ 文本")}</button>
        <button class="wx-pill-btn" data-studio-add="ai_write" type="button">${ctx.tHtml("+ AI 写作")}</button>
        <button class="wx-pill-btn" data-studio-add="ai_image" type="button">${ctx.tHtml("+ AI 出图")}</button>
        <button class="wx-pill-btn" data-studio-add="ai_video" type="button">${ctx.tHtml("+ AI 视频")}</button>
        <button class="wx-pill-btn" data-studio-add="asset" type="button">${ctx.tHtml("+ 参考图")}</button>
        <button class="wx-pill-btn" data-studio-add="pick_image" type="button">${ctx.tHtml("+ 选图")}</button>
        <button class="wx-pill-btn" data-studio-add="export" type="button">${ctx.tHtml("+ 抄录")}</button>
        <span class="studio-toolbar-sep"></span>
        <button class="wx-pill-btn" data-studio-autolayout="1" type="button">${ctx.tHtml("自动排版")}</button>
        <button class="wx-pill-btn" data-studio-export-json="1" type="button">${ctx.tHtml("抄录 JSON")}</button>
        <button class="wx-pill-btn" data-studio-import-json="1" type="button">${ctx.tHtml("纳录 JSON")}</button>
        <span class="studio-toolbar-sep"></span>
        <button class="wx-pill-btn" data-studio-post-group="1" type="button" title="${ctx.tHtml("将画卷产物回贴到会盟")}">${ctx.tHtml("回贴会盟")}</button>
        <button class="wx-pill-btn" data-studio-save-note="1" type="button" title="${ctx.tHtml("将画卷文本产物存回札记")}">${ctx.tHtml("存为笔记")}</button>
        <span class="studio-toolbar-sep"></span>
        <span class="studio-zoom-controls">
          <button class="wx-pill-btn" data-studio-zoom-out="1" type="button" title="${ctx.tHtml("缩小")}">−</button>
          <span class="studio-zoom-badge" id="studio-zoom-badge">${zoomPct}%</span>
          <button class="wx-pill-btn" data-studio-zoom-in="1" type="button" title="${ctx.tHtml("放大")}">+</button>
          <button class="wx-pill-btn" data-studio-zoom-reset="1" type="button" title="${ctx.tHtml("复位视图")}">${ctx.tHtml("1:1")}</button>
        </span>
      </div>
      <div class="studio-canvas" id="studio-canvas" data-studio-pan="1">
        <div class="studio-viewport" id="studio-viewport" style="transform:translate(${ui.panX}px, ${ui.panY}px) scale(${ui.zoom});">
          <svg class="studio-edges" width="100%" height="100%">
            <defs><marker id="studio-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="12" markerHeight="12" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#c9a25f" /></marker></defs>
            ${edgesHtml}
            <path id="studio-edge-preview" class="studio-edge-preview" d="" style="display:none" />
          </svg>
          ${nodesHtml}
        </div>
        <div class="studio-canvas-hint">${ctx.tHtml("拖拽节点右侧端口到目标节点连线 · 点击连线可抹去 · 空白拖拽平移 · 滚轮缩放")}</div>
        ${selEdgeChip}
      </div>
      ${selPanel}
    </div>
  `;
}

function templateSpec(kind: "short_film" | "img2video" | "vertical_30s" | "blank"): {
  name: string;
  nodes: Array<Record<string, unknown>>;
  edges: Array<Record<string, unknown>>;
} {
  if (kind === "blank") return { name: "未命名画卷", nodes: [], edges: [] };
  if (kind === "short_film") {
    return {
      name: "短片工作流",
      nodes: [
        { key: "n1", kind: "text", title: "创意简报", prompt: "描述短片主题、风格与受众" },
        { key: "n2", kind: "ai_write", title: "剧本扩写", prompt: "根据简报扩写分镜脚本" },
        { key: "n3", kind: "ai_image", title: "分镜出图", prompt: "按脚本生成关键分镜图", aspect_ratio: "16:9", candidate_count: 4 },
        { key: "n4", kind: "pick_image", title: "选图核准", prompt: "从候选分镜中核准主视觉" },
        { key: "n5", kind: "ai_video", title: "图生视频", prompt: "以选定分镜生成短片镜头", aspect_ratio: "16:9", duration_secs: 5 },
        { key: "n6", kind: "export", title: "汇总抄录", prompt: "汇总上游产物" },
      ],
      edges: [
        { from: "n1", to: "n2" },
        { from: "n2", to: "n3" },
        { from: "n3", to: "n4" },
        { from: "n4", to: "n5" },
        { from: "n5", to: "n6" },
      ],
    };
  }
  if (kind === "img2video") {
    return {
      name: "图生视频",
      nodes: [
        { key: "n1", kind: "asset", title: "参考图", prompt: "选择参考图片" },
        { key: "n2", kind: "ai_video", title: "图生视频", prompt: "将参考图转成动态视频", aspect_ratio: "16:9", duration_secs: 5 },
        { key: "n3", kind: "export", title: "抄录", prompt: "汇总抄录" },
      ],
      edges: [
        { from: "n1", to: "n2" },
        { from: "n2", to: "n3" },
      ],
    };
  }
  return {
    name: "30s 竖屏多镜头",
    nodes: [
      { key: "n1", kind: "text", title: "主题脚本", prompt: "30 秒竖屏短视频主题与三段分镜" },
      { key: "n2", kind: "ai_video", title: "镜头 1 · 10s", prompt: "开场镜头，建立场景", aspect_ratio: "9:16", duration_secs: 10 },
      { key: "n3", kind: "ai_video", title: "镜头 2 · 10s", prompt: "主体动作镜头", aspect_ratio: "9:16", duration_secs: 10 },
      { key: "n4", kind: "ai_video", title: "镜头 3 · 10s", prompt: "收尾镜头与行动号召", aspect_ratio: "9:16", duration_secs: 10 },
      { key: "n5", kind: "ai_write", title: "旁白文案", prompt: "为三段镜头撰写旁白" },
      { key: "n6", kind: "export", title: "汇总抄录", prompt: "汇总三段镜头与文案" },
    ],
    edges: [
      { from: "n1", to: "n2" },
      { from: "n1", to: "n3" },
      { from: "n1", to: "n4" },
      { from: "n1", to: "n5" },
      { from: "n2", to: "n6" },
      { from: "n3", to: "n6" },
      { from: "n4", to: "n6" },
      { from: "n5", to: "n6" },
    ],
  };
}

function createFromTemplate(ctx: DesktopExtensionContext, kind: "short_film" | "img2video" | "vertical_30s" | "blank"): void {
  const project = createProjectFromSpec(templateSpec(kind), false);
  autoLayout(project.nodes, project.edges);
  upsertStudioProject(project);
  setActiveProject(ctx, project.id);
  ctx.showToast(`已创建「${project.name}」`);
}

function renderProjectCard(ctx: DesktopExtensionContext, p: StudioProjectData): string {
  const doneCount = p.nodes.filter((n) => n.status === "done" || n.status === "degraded").length;
  return `
    <div class="wx-note-card studio-project-card" data-studio-open="${esc(p.id)}">
      <div class="wx-note-card-top">
        <span class="wx-note-title">${esc(p.name)}</span>
        <span class="wx-note-time">${esc(formatTime(p.updatedAtMs))}</span>
      </div>
      <div class="wx-note-preview">${ctx.tHtml("{0} 节点 · {1} 已完成", p.nodes.length, doneCount)}</div>
      <div class="wx-note-meta">
        <span class="wx-note-tag">${esc(kindTag(p))}</span>
        <button class="wx-note-src" data-studio-delete="${esc(p.id)}" title="${ctx.tHtml("抹去项目")}" type="button">${ctx.tHtml("抹去")}</button>
      </div>
    </div>
  `;
}

function renderHome(ctx: DesktopExtensionContext): string {
  const store = loadStudioStore();
  const projects = store.projects;
  const onlineAccounts = (ctx.snapshot.accounts ?? []).filter((a) => a.authState !== "logged_out").length;
  const poolCount = ctx.snapshot.settings.localGateway?.pools?.length ?? 0;
  const ms = (() => {
    try {
      const raw = localStorage.getItem("mai.multiscreen.v1");
      if (raw) {
        const p = JSON.parse(raw) as { mode?: number };
        return p.mode === 4 ? 4 : 2;
      }
    } catch {}
    return 2;
  })();
  return `
    <div class="studio-home">
      <div class="studio-home-head">
        <div>
          <div class="studio-home-title">${ctx.tHtml("造化坊")}</div>
          <div class="studio-home-sub">${ctx.tHtml("统一编排文本创作、多图筛选、图生视频与多端多 Agent 协作能力（在阁令牌 {0} · 灵力池 {1} 个）", onlineAccounts, poolCount)}</div>
        </div>
      </div>
      <div class="studio-template-row">
        <button class="studio-pill-btn" data-studio-template="blank" type="button">+ ${ctx.tHtml("新立空白画卷")}</button>
        <button class="studio-pill-btn" data-studio-template="short_film" type="button">+ ${ctx.tHtml("短片模板")}</button>
        <button class="studio-pill-btn" data-studio-template="img2video" type="button">+ ${ctx.tHtml("图生视频模板")}</button>
        <button class="studio-pill-btn primary" data-studio-template="vertical_30s" type="button">+ ${ctx.tHtml("30s 竖屏多镜头模板")}</button>
      </div>
      <div class="studio-card-grid">
        <div class="studio-feature-card">
          <div class="studio-card-head">
            <span class="studio-card-title">${ctx.tHtml("无限画卷工作流")}</span>
            <span class="studio-card-badge">${ctx.tHtml("DAG 工作流")}</span>
          </div>
          <div class="studio-card-desc">${ctx.tHtml("以节点 DAG 编排脚本扩写、并发候选出图、并排选图核准与图生视频合成，全程本地持久化与断点恢复。")}</div>
          <div class="studio-card-actions">
            <button class="studio-pill-btn" data-studio-template="short_film" type="button">${ctx.tHtml("新立短片项目")}</button>
            <button class="studio-pill-btn" data-studio-template="vertical_30s" type="button">${ctx.tHtml("30s 竖屏多镜头")}</button>
          </div>
        </div>
        <div class="studio-feature-card">
          <div class="studio-card-head">
            <span class="studio-card-title">${ctx.tHtml("多屏协同工作台")}</span>
            <span class="studio-card-badge is-jade">${ms} / 4 ${ctx.tHtml("分屏")}</span>
          </div>
          <div class="studio-card-desc">${ctx.tHtml("同屏并行操作多个 AI Agent（协议/网页）、会盟与社交指纹令牌，适合实时人工对话、接管浏览与对比测试。")}</div>
          <div class="studio-card-actions">
            <button class="studio-pill-btn primary" data-studio-open-multiscreen="1" type="button">${ctx.tHtml("展开观星台")}</button>
          </div>
        </div>
      </div>
      <div class="studio-section-head">
        <span class="studio-section-title">${ctx.tHtml("最近画卷项目 ({0})", projects.length)}</span>
        <button class="studio-pill-btn" data-studio-nav="recent" type="button">${ctx.tHtml("查看全部")}</button>
      </div>
      ${
        projects.length === 0
          ? `<div class="studio-empty-inline">${ctx.tHtml("还没有画卷项目，点击上方「从短片工作流模板创建」立即体验 6 节点创作流水线。")}</div>`
          : `<div class="studio-recent-list">${projects.slice(0, 6).map((p) => renderProjectCard(ctx, p)).join("")}</div>`
      }
    </div>
  `;
}

function renderRecent(ctx: DesktopExtensionContext): string {
  const projects = loadStudioStore().projects;
  return `
    <div class="studio-home">
      <div class="studio-home-head">
        <div>
          <div class="studio-home-title">${ctx.tHtml("近作")}</div>
          <div class="studio-home-sub">${ctx.tHtml("全部画卷项目（{0}）", projects.length)}</div>
        </div>
        <button class="studio-pill-btn primary" data-studio-template="blank" type="button">+ ${ctx.tHtml("新立空白画卷")}</button>
      </div>
      ${
        projects.length === 0
          ? `<div class="studio-empty-inline">${ctx.tHtml("还没有画卷项目，点击上方「从短片工作流模板创建」立即体验 6 节点创作流水线。")}</div>`
          : `<div class="studio-recent-list">${projects.map((p) => renderProjectCard(ctx, p)).join("")}</div>`
      }
    </div>
  `;
}

function renderPools(ctx: DesktopExtensionContext): string {
  const snap = ctx.snapshot;
  const gwCfg = snap.settings.localGateway;
  const pools = gwCfg?.pools ?? [];
  const accMap = new Map(snap.accounts.map((a) => [`${a.providerId}:${a.uuid}`, a]));
  const statMap = new Map((gatewayStatus?.poolStats ?? []).map((st) => [st.poolId, st]));
  const poolsHtml =
    pools.length === 0
      ? `<div class="studio-empty-inline">${ctx.tHtml("暂无网关令牌匣，可在「规制 → 关隘」中创建令牌匣。")}</div>`
      : pools
          .map((pool) => {
            const stat = statMap.get(pool.id);
            const members = pool.accountKeys
              .map((k) => {
                const acc = accMap.get(k) ?? accMap.get(k.replace(/::/g, ":"));
                return acc ? `${acc.alias} (${acc.providerId})` : k;
              })
              .join("、");
            const strategy = pool.strategy === "failover" ? "主备容灾" : pool.strategy === "least_used" ? "最少使用" : "轮询";
            const usage = stat
              ? `${stat.requests} 请求 · 成功率 ${stat.requests > 0 ? Math.round((stat.success / stat.requests) * 100) : 100}% · 冷却 ${stat.coolingAccounts}`
              : ctx.t("暂无运行数据");
            return `<div class="studio-info-card">
              <div class="studio-info-head">
                <span class="studio-info-title">${esc(pool.name)}</span>
                <span class="studio-card-badge ${pool.enabled ? "is-jade" : ""}">${pool.enabled ? ctx.tHtml("启用") : ctx.tHtml("停用")}</span>
              </div>
              <div class="studio-info-kv"><span>${ctx.tHtml("模型别名")}</span><strong>${esc(pool.modelAlias)}</strong></div>
              <div class="studio-info-kv"><span>${ctx.tHtml("调度策略")}</span><strong>${esc(strategy)}</strong></div>
              <div class="studio-info-kv"><span>${ctx.tHtml("令牌")}</span><strong>${esc(members || "—")}</strong></div>
              <div class="studio-info-kv"><span>${ctx.tHtml("用量")}</span><strong>${esc(usage)}</strong></div>
            </div>`;
          })
          .join("");
  const accountsHtml = snap.accounts
    .map((a) => {
      const prov = snap.providers.find((p) => p.id === a.providerId);
      const quota = a.quotaText || ctx.t("未获取灵力");
      return `<div class="studio-info-card">
        <div class="studio-info-head">
          <span class="studio-info-title">${esc(a.alias || a.uuid)}</span>
          <span class="studio-card-badge">${esc(prov?.shortName || a.providerId)}</span>
        </div>
        <div class="studio-info-kv"><span>${ctx.tHtml("状态")}</span><strong>${esc(a.authState === "authenticated" ? ctx.t("已入阁") : a.authState === "logged_out" ? ctx.t("未入阁") : ctx.t("未知"))}</strong></div>
        <div class="studio-info-kv"><span>${ctx.tHtml("灵力")}</span><strong>${esc(quota)}</strong></div>
      </div>`;
    })
    .join("");
  return `
    <div class="studio-home">
      <div class="studio-home-head">
        <div>
          <div class="studio-home-title">${ctx.tHtml("灵力池")}</div>
          <div class="studio-home-sub">${ctx.tHtml("网关令牌匣 {0} 个 · 令牌能力 {1} 个", pools.length, snap.accounts.length)}</div>
        </div>
        <button class="studio-pill-btn" data-studio-refresh-pools="1" type="button">${ctx.tHtml("重展用量")}</button>
      </div>
      <div class="studio-section-title">${ctx.tHtml("网关令牌匣")}</div>
      <div class="studio-card-grid">${poolsHtml}</div>
      <div class="studio-section-title">${ctx.tHtml("令牌能力")}</div>
      <div class="studio-card-grid">${accountsHtml || `<div class="studio-empty-inline">${ctx.tHtml("暂无令牌，请先在名录中入阁令牌。")}</div>`}</div>
    </div>
  `;
}

function renderAssets(ctx: DesktopExtensionContext): string {
  const store = loadStudioStore();
  const items: Array<{ projectId: string; projectName: string; nodeKey: string; kind: string; title: string; value: string; nodeKind: string }> = [];
  for (const p of store.projects) {
    for (const n of p.nodes) {
      const value = n.outputPath || n.output || "";
      if (!value.trim()) continue;
      const isVideo = n.kind === "ai_video";
      const isImage = n.kind === "ai_image" || n.kind === "pick_image" || n.kind === "asset";
      items.push({
        projectId: p.id,
        projectName: p.name,
        nodeKey: n.key,
        kind: isVideo ? "视频" : isImage ? "图片" : "文本",
        title: n.title || kindLabel(n.kind),
        value,
        nodeKind: n.kind,
      });
    }
  }
  const cards = items
    .map((it) => {
      const isImageUrl = /^(https?:|data:|blob:|\/)/i.test(it.value) && it.kind === "图片";
      const preview = isImageUrl
        ? `<img class="studio-asset-img" src="${esc(it.value)}" alt="${esc(it.title)}" loading="lazy" />`
        : `<div class="studio-asset-text">${esc(it.value.slice(0, 240))}</div>`;
      return `<div class="studio-asset-card">
        <div class="studio-asset-preview">${preview}</div>
        <div class="studio-asset-meta">
          <div class="studio-info-head">
            <span class="studio-info-title">${esc(it.title)}</span>
            <span class="studio-card-badge">${esc(it.kind)}</span>
          </div>
          <div class="studio-asset-src">${esc(it.projectName)}</div>
          <div class="studio-card-actions">
            <button class="studio-pill-btn" data-studio-open="${esc(it.projectId)}" type="button">${ctx.tHtml("展开项目")}</button>
            <button class="studio-pill-btn danger" data-studio-delete-asset="${esc(it.projectId)}|${esc(it.nodeKey)}" type="button">${ctx.tHtml("抹去")}</button>
          </div>
        </div>
      </div>`;
    })
    .join("");
  return `
    <div class="studio-home">
      <div class="studio-home-head">
        <div>
          <div class="studio-home-title">${ctx.tHtml("藏珍阁")}</div>
          <div class="studio-home-sub">${ctx.tHtml("画卷节点产物与本地存储资产（{0}）", items.length)}</div>
        </div>
      </div>
      ${items.length === 0 ? `<div class="studio-empty-inline">${ctx.tHtml("暂无生成产物，运行画卷工作流后产物会自动归档到这里。")}</div>` : `<div class="studio-asset-grid">${cards}</div>`}
    </div>
  `;
}

function renderTasks(ctx: DesktopExtensionContext): string {
  const projects = loadStudioStore().projects;
  const running = projects.filter((p) => p.running);
  const withRun = projects.filter((p) => p.lastRunId || p.nodes.some((n) => n.status !== "idle"));
  const cards = (withRun.length ? withRun : running)
    .map((p) => {
      const done = p.nodes.filter((n) => n.status === "done").length;
      const failed = p.nodes.filter((n) => n.status === "error").length;
      const active = p.nodes.filter((n) => n.status === "running").length;
      return `<div class="studio-info-card">
        <div class="studio-info-head">
          <span class="studio-info-title">${esc(p.name)}</span>
          <span class="studio-card-badge ${p.running ? "is-jade" : failed > 0 ? "is-danger" : ""}">${p.running ? ctx.tHtml("运行中") : failed > 0 ? ctx.tHtml("有未成节点") : ctx.tHtml("已完成")}</span>
        </div>
        <div class="studio-info-kv"><span>${ctx.tHtml("任务 ID")}</span><strong>${esc(p.lastRunId || "—")}</strong></div>
        <div class="studio-info-kv"><span>${ctx.tHtml("节点状态")}</span><strong>${ctx.tHtml("{0} 完成 · {1} 运行 · {2} 未成 / 共 {3}", done, active, failed, p.nodes.length)}</strong></div>
        <div class="studio-card-actions">
          <button class="studio-pill-btn" data-studio-open="${esc(p.id)}" type="button">${ctx.tHtml("查看画卷")}</button>
        </div>
      </div>`;
    })
    .join("");
  return `
    <div class="studio-home">
      <div class="studio-home-head">
        <div>
          <div class="studio-home-title">${ctx.tHtml("枢机处")}</div>
          <div class="studio-home-sub">${ctx.tHtml("画卷运行与任务状态（{0} 条记录）", withRun.length)}</div>
        </div>
      </div>
      ${cards ? `<div class="studio-card-grid">${cards}</div>` : `<div class="studio-empty-inline">${ctx.tHtml("暂无任务运行记录，展开画卷并点击「运行工作流」开始创作。")}</div>`}
    </div>
  `;
}

function renderStage(ctx: DesktopExtensionContext): string {
  if (ui.view === "canvas" && activeProject()) return renderCanvasStage(ctx);
  if (ui.view === "recent") return renderRecent(ctx);
  if (ui.view === "pools") return renderPools(ctx);
  if (ui.view === "assets") return renderAssets(ctx);
  if (ui.view === "tasks") return renderTasks(ctx);
  return renderHome(ctx);
}

async function refreshGatewayStatus(ctx: DesktopExtensionContext): Promise<void> {
  try {
    gatewayStatus = await invoke<LocalGatewayStatus>("get_local_gateway_status");
  } catch {}
  ctx.rerender();
}

function renderNodePanel(ctx: DesktopExtensionContext, node: StudioNodeData): string {
  const accounts = (ctx.snapshot.accounts ?? []).filter((a) => a.authState !== "logged_out");
  const curVal = node.accountUuid ? `${node.providerId ?? ""}:${node.accountUuid}` : "";
  const accountOpts = accounts
    .map((a) => {
      const v = `${a.providerId}:${a.uuid}`;
      const sel = v === curVal || (!node.providerId && a.uuid === node.accountUuid) ? "selected" : "";
      return `<option value="${esc(v)}" ${sel}>${esc(a.alias || a.uuid)}（${esc(a.providerId)}）</option>`;
    })
    .join("");
  const isAi = node.kind === "ai_write" || node.kind === "ai_image" || node.kind === "ai_video";
  const isMedia = node.kind === "ai_image" || node.kind === "ai_video";
  const posStyle = ui.panelX !== null && ui.panelY !== null
    ? `left:${ui.panelX}px;top:${ui.panelY}px;right:auto;`
    : "";
  return `
    <div class="studio-node-panel" id="studio-node-panel" style="${posStyle}">
      <button class="studio-panel-close" data-studio-close-panel="1" type="button" title="关闭（Esc）" aria-label="关闭">×</button>
      <div class="studio-panel-title" data-studio-panel-drag="1" title="按住拖拽移动" style="cursor:move;user-select:none;padding-right:30px;">${ctx.tHtml("节点规制")} · ${esc(kindLabel(node.kind))}</div>
      <label class="studio-field">
        <span>${ctx.tHtml("标题")}</span>
        <input class="studio-input" data-studio-field="title" data-node="${esc(node.key)}" value="${esc(node.title)}" />
      </label>
      <label class="studio-field">
        <span>${ctx.tHtml("笺注词")}</span>
        <textarea class="studio-input" rows="4" data-studio-field="prompt" data-node="${esc(node.key)}">${esc(node.prompt)}</textarea>
      </label>
      ${node.kind === "asset" || node.kind === "pick_image" ? `
      <label class="studio-field">
        <span>${ctx.tHtml("图片路径")}</span>
        <input class="studio-input" data-studio-field="imagePath" data-node="${esc(node.key)}" value="${esc(node.imagePath ?? "")}" placeholder="/path/to/image.png" />
      </label>` : ""}
      ${isAi ? `
      <label class="studio-field">
        <span>${ctx.tHtml("令牌")}</span>
        <select class="studio-input" data-studio-field="account" data-node="${esc(node.key)}">
          <option value="">${ctx.tHtml("（选择令牌）")}</option>
          ${accountOpts}
        </select>
      </label>` : ""}
      ${isMedia ? `
      <label class="studio-field">
        <span>${ctx.tHtml("画幅")}</span>
        <select class="studio-input" data-studio-field="aspectRatio" data-node="${esc(node.key)}">
          <option value="">${ctx.tHtml("（默认）")}</option>
          ${["16:9", "9:16", "1:1", "4:3", "3:4"]
            .map((r) => `<option value="${r}" ${node.aspectRatio === r ? "selected" : ""}>${r}</option>`)
            .join("")}
        </select>
      </label>` : ""}
      ${node.kind === "ai_video" ? `
      <label class="studio-field">
        <span>${ctx.tHtml("时长（秒）")}</span>
        <input class="studio-input" type="number" min="1" max="120" data-studio-field="durationSecs" data-node="${esc(node.key)}" value="${node.durationSecs ?? ""}" />
      </label>` : ""}
      ${node.kind === "ai_image" ? `
      <label class="studio-field">
        <span>${ctx.tHtml("候选数量")}</span>
        <input class="studio-input" type="number" min="1" max="9" data-studio-field="candidateCount" data-node="${esc(node.key)}" value="${node.candidateCount ?? ""}" />
      </label>` : ""}
      ${node.output ? `<div class="studio-node-out" style="white-space:pre-wrap;max-height:120px;overflow:auto;">${esc(node.output.slice(0, 600))}</div>` : ""}
      ${node.error ? `<div class="studio-node-err">${esc(node.error)}</div>` : ""}
      <div class="studio-panel-actions">
        <button class="wx-pill-btn" data-studio-run-node="${esc(node.key)}" type="button">${ctx.tHtml("运行此节点")}</button>
        <button class="wx-pill-btn danger" data-studio-delete-node="${esc(node.key)}" type="button">${ctx.tHtml("抹去节点")}</button>
      </div>
    </div>
  `;
}

// ---- 纳录 / 抄录 ----
function downloadJson(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function importJsonFromFile(ctx: DesktopExtensionContext): void {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".json,application/json";
  input.onchange = () => {
    const file = input.files?.[0];
    if (!file) return;
    void file.text().then((text) => {
      try {
        const parsed = JSON.parse(text) as { name?: string; nodes?: Array<Record<string, unknown>>; edges?: Array<Record<string, unknown>> };
        if (!parsed || !Array.isArray(parsed.nodes)) throw new Error("bad spec");
        const project = createProjectFromSpec(parsed, false);
        persistProject(project);
        ui.activeProjectId = project.id;
        ui.view = "canvas";
        ui.selectedNodeKey = "";
        ctx.rerender();
        ctx.showToast(`已纳录项目「${project.name}」`);
      } catch {
        ctx.showToast("纳录未成：JSON 格式谬误");
      }
    });
  };
  input.click();
}

// ---- 事件绑定 ----
function bindEvents(initialCtx: DesktopExtensionContext): void {
  activeCtx = initialCtx;
  if (eventsBound) return;
  eventsBound = true;
  const curCtx = () => activeCtx ?? initialCtx;
  document.addEventListener("click", (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target) return;

    const navBtn = target.closest<HTMLElement>("[data-studio-nav]");
    if (navBtn) {
      const next = (navBtn.dataset.studioNav || "home") as StudioView;
      ui.view = next;
      curCtx().rerender();
      void syncFromBackend(curCtx());
      if (next === "pools") void refreshGatewayStatus(curCtx());
      return;
    }

    const tplBtn = target.closest<HTMLElement>("[data-studio-template]");
    if (tplBtn) {
      const kind = (tplBtn.dataset.studioTemplate || "blank") as "short_film" | "img2video" | "vertical_30s" | "blank";
      createFromTemplate(curCtx(), kind);
      return;
    }

    if (target.closest<HTMLElement>("[data-studio-open-multiscreen]")) {
      curCtx().setActiveTab("multiscreen");
      return;
    }

    if (target.closest<HTMLElement>("[data-studio-refresh-pools]")) {
      void refreshGatewayStatus(curCtx());
      return;
    }

    const delAsset = target.closest<HTMLElement>("[data-studio-delete-asset]");
    if (delAsset) {
      const [pid, nodeKey] = (delAsset.dataset.studioDeleteAsset || "").split("|");
      const project = pid ? getStudioProject(pid) : null;
      const node = project?.nodes.find((n) => n.key === nodeKey);
      if (project && node) {
        node.output = undefined;
        node.outputPath = undefined;
        node.status = "idle";
        persistProject(project);
        curCtx().rerender();
        curCtx().showToast("已抹去该产物");
      }
      return;
    }

    const newBtn = target.closest<HTMLElement>("[data-studio-new]");
    if (newBtn) {
      const project = createProjectFromSpec({ name: `未命名项目 ${Date.now().toString(36).slice(-4)}` }, false);
      upsertStudioProject(project);
      setActiveProject(curCtx(), project.id);
      return;
    }

    // 抹去按钮位于 data-studio-open 卡片内部，必须先于展开判断，避免冒泡跳转画卷。
    const delBtn = target.closest<HTMLElement>("[data-studio-delete]");
    if (delBtn) {
      const id = delBtn.dataset.studioDelete ?? "";
      if (window.confirm("准予抹去该项目？")) {
        deleteStudioProject(id);
        if (ui.activeProjectId === id) {
          ui.activeProjectId = "";
          if (ui.view === "canvas") ui.view = "recent";
        }
        curCtx().rerender();
      }
      return;
    }

    const openBtn = target.closest<HTMLElement>("[data-studio-open]");
    if (openBtn) {
      setActiveProject(curCtx(), openBtn.dataset.studioOpen ?? "");
      return;
    }

    const addBtn = target.closest<HTMLElement>("[data-studio-add]");
    if (addBtn) {
      addNode(curCtx(), (addBtn.dataset.studioAdd ?? "text") as StudioNodeData["kind"]);
      return;
    }

    if (target.closest<HTMLElement>("[data-studio-run]")) {
      void runWorkflow(curCtx());
      return;
    }

    if (target.closest<HTMLElement>("[data-studio-autolayout]")) {
      const project = activeProject();
      if (project) {
        autoLayout(project.nodes, project.edges);
        persistProject(project);
        curCtx().rerender();
      }
      return;
    }

    if (target.closest<HTMLElement>("[data-studio-zoom-in]")) {
      const canvas = document.getElementById("studio-canvas") as HTMLElement | null;
      const rect = canvas?.getBoundingClientRect();
      zoomAt(rect ? rect.width / 2 : 0, rect ? rect.height / 2 : 0, 1.2);
      return;
    }
    if (target.closest<HTMLElement>("[data-studio-zoom-out]")) {
      const canvas = document.getElementById("studio-canvas") as HTMLElement | null;
      const rect = canvas?.getBoundingClientRect();
      zoomAt(rect ? rect.width / 2 : 0, rect ? rect.height / 2 : 0, 0.83);
      return;
    }
    if (target.closest<HTMLElement>("[data-studio-zoom-reset]")) {
      ui.zoom = 1;
      ui.panX = 0;
      ui.panY = 0;
      applyViewportTransform();
      return;
    }

    if (target.closest<HTMLElement>("[data-studio-export-json]")) {
      const project = activeProject();
      if (project) {
        downloadJson(`${project.name}.workflow.json`, {
          name: project.name,
          nodes: project.nodes.map((n) => ({
            key: n.key,
            kind: n.kind,
            title: n.title,
            prompt: n.prompt,
            image_path: n.imagePath,
            duration_secs: n.durationSecs,
            aspect_ratio: n.aspectRatio,
            candidate_count: n.candidateCount,
            provider_id: n.providerId,
            account_uuid: n.accountUuid,
            pool_id: n.poolId,
            x: n.x,
            y: n.y,
          })),
          edges: project.edges.map((e) => ({ from: e.from, to: e.to, from_port: e.fromPort, to_port: e.toPort })),
        });
      }
      return;
    }

    if (target.closest<HTMLElement>("[data-studio-post-group]")) {
      void postWorkflowToGroup(curCtx());
      return;
    }

    if (target.closest<HTMLElement>("[data-studio-save-note]")) {
      void saveWorkflowToNote(curCtx());
      return;
    }

    if (target.closest<HTMLElement>("[data-studio-import-json]")) {
      importJsonFromFile(curCtx());
      return;
    }

    if (target.closest<HTMLElement>("[data-studio-close-panel]")) {
      ui.selectedNodeKey = "";
      curCtx().rerender();
      return;
    }

    if (target.closest<HTMLElement>("[data-studio-delete-edge]")) {
      const project = activeProject();
      if (project && ui.selectedEdge) {
        project.edges = project.edges.filter((e) => edgeSig(e.from, e.to) !== ui.selectedEdge);
        ui.selectedEdge = "";
        persistProject(project);
        curCtx().rerender();
        curCtx().showToast("连线已抹去");
      }
      return;
    }

    const edgeEl = target.closest<HTMLElement>("[data-studio-edge]");
    if (edgeEl) {
      ui.selectedEdge = edgeEl.dataset.studioEdge ?? "";
      ui.selectedNodeKey = "";
      curCtx().rerender();
      return;
    }

    const runNode = target.closest<HTMLElement>("[data-studio-run-node]");
    if (runNode) {
      const project = activeProject();
      const node = project?.nodes.find((n) => n.key === runNode.dataset.studioRunNode);
      if (project && node) {
        if (project.running) {
          curCtx().showToast("工作流运行中，稍后再试");
          return;
        }
        const upstream = new Map<string, string>();
        for (const e of project.edges.filter((x) => x.to === node.key)) {
          const up = project.nodes.find((n) => n.key === e.from);
          if (up?.output) upstream.set(up.key, up.output);
        }
        void runSingleNode(curCtx(), project, node, upstream);
      }
      return;
    }

    const delNode = target.closest<HTMLElement>("[data-studio-delete-node]");
    if (delNode) {
      const project = activeProject();
      if (project) {
        const key = delNode.dataset.studioDeleteNode ?? "";
        project.nodes = project.nodes.filter((n) => n.key !== key);
        project.edges = project.edges.filter((e) => e.from !== key && e.to !== key);
        if (ui.selectedNodeKey === key) ui.selectedNodeKey = "";
        persistProject(project);
        curCtx().rerender();
      }
      return;
    }

    if (target.closest<HTMLElement>("[data-studio-port-in],[data-studio-port-out]")) return;

    // 节点选中（拖拽刚结束的 click 不重复处理）
    const nodeEl = target.closest<HTMLElement>("[data-studio-node]");
    if (nodeEl) {
      if (!ui.dragMoved) {
        ui.selectedNodeKey = nodeEl.dataset.studioNode ?? "";
        ui.selectedEdge = "";
        curCtx().rerender();
      }
      ui.dragMoved = false;
      return;
    }

    // 点击画卷空白：关闭节点弹窗/取消连线选中（平移拖拽后不触发）
    const canvasEl = target.closest<HTMLElement>("[data-studio-pan]");
    if (canvasEl && ui.panMoved <= 3 && (ui.selectedNodeKey || ui.selectedEdge)) {
      ui.selectedNodeKey = "";
      ui.selectedEdge = "";
      curCtx().rerender();
    }
    ui.panMoved = 0;
  });

  // 端口连线 + 节点拖拽 + 画卷平移 + 弹窗拖拽
  document.addEventListener("mousedown", (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target) return;

    const panelDragEl = target.closest<HTMLElement>("[data-studio-panel-drag]");
    if (panelDragEl) {
      const panel = document.getElementById("studio-node-panel") as HTMLElement | null;
      const wrap = panel?.closest<HTMLElement>(".studio-stage-wrap");
      if (panel && wrap) {
        const pr = panel.getBoundingClientRect();
        const wr = wrap.getBoundingClientRect();
        ui.panelX = pr.left - wr.left;
        ui.panelY = pr.top - wr.top;
        ui.panelDrag = { dx: ev.clientX - pr.left, dy: ev.clientY - pr.top };
        ev.preventDefault();
      }
      return;
    }

    const portOut = target.closest<HTMLElement>("[data-studio-port-out]");
    const portIn = target.closest<HTMLElement>("[data-studio-port-in]");
    const portEl = portOut ?? portIn;
    if (portEl) {
      const key = (portOut?.dataset.studioPortOut ?? portIn?.dataset.studioPortIn) ?? "";
      const w = canvasWorld(ev);
      ui.linking = { fromKey: key, fromSide: portOut ? "out" : "in", x: w.x, y: w.y, snapKey: "" };
      ev.preventDefault();
      ev.stopPropagation();
      return;
    }

    const dragEl = target.closest<HTMLElement>("[data-studio-drag]");
    if (dragEl && !target.closest<HTMLElement>(".studio-node-panel")) {
      const project = activeProject();
      const node = project?.nodes.find((n) => n.key === dragEl.dataset.studioDrag);
      if (!project || !node) return;
      ev.preventDefault();
      const w = canvasWorld(ev);
      ui.draggingNode = node.key;
      ui.dragOffsetX = w.x - node.x;
      ui.dragOffsetY = w.y - node.y;
      ui.dragMoved = false;
      ui.dragStartClientX = ev.clientX;
      ui.dragStartClientY = ev.clientY;
      if (ui.selectedNodeKey !== node.key) {
        ui.selectedNodeKey = node.key;
        ui.selectedEdge = "";
        curCtx().rerender();
      }
      return;
    }
    const canvas = target.closest<HTMLElement>("[data-studio-pan]");
    if (canvas && !target.closest<HTMLElement>(".studio-node,.studio-node-panel,.studio-edge-chip")) {
      ui.panning = true;
      ui.panMoved = 0;
      ui.panStartX = ev.clientX;
      ui.panStartY = ev.clientY;
      canvas.style.cursor = "grabbing";
      ev.preventDefault();
    }
  });

  document.addEventListener("mousemove", (ev) => {
    if (ui.panelDrag) {
      const panel = document.getElementById("studio-node-panel") as HTMLElement | null;
      const wrap = panel?.closest<HTMLElement>(".studio-stage-wrap");
      if (panel && wrap) {
        const wr = wrap.getBoundingClientRect();
        const maxX = Math.max(0, wr.width - panel.offsetWidth);
        const maxY = Math.max(0, wr.height - 60);
        ui.panelX = Math.min(maxX, Math.max(0, ev.clientX - wr.left - ui.panelDrag.dx));
        ui.panelY = Math.min(maxY, Math.max(0, ev.clientY - wr.top - ui.panelDrag.dy));
        panel.style.left = `${ui.panelX}px`;
        panel.style.top = `${ui.panelY}px`;
        panel.style.right = "auto";
      }
      return;
    }
    if (ui.linking) {
      const project = activeProject();
      const w = canvasWorld(ev);
      ui.linking.x = w.x;
      ui.linking.y = w.y;
      // 落点吸附：最近的异侧端口/节点
      let snap = "";
      let best = 56 / ui.zoom + 30;
      if (project) {
        for (const n of project.nodes) {
          if (n.key === ui.linking.fromKey) continue;
          const px = ui.linking.fromSide === "out" ? n.x : n.x + NODE_W;
          const py = n.y + PORT_Y;
          const dist = Math.hypot(w.x - px, w.y - py);
          const inRect = w.x >= n.x - 16 && w.x <= n.x + NODE_W + 16 && w.y >= n.y - 12 && w.y <= n.y + 110;
          const score = inRect ? Math.min(dist, 40) : dist;
          if (score < best) {
            best = score;
            snap = n.key;
          }
        }
      }
      ui.linking.snapKey = snap;
      document.querySelectorAll<HTMLElement>(".studio-node.is-snap").forEach((el) => el.classList.remove("is-snap"));
      if (snap) {
        document.querySelector<HTMLElement>(`[data-studio-node="${CSS.escape(snap)}"]`)?.classList.add("is-snap");
      }
      const preview = document.getElementById("studio-edge-preview") as unknown as SVGPathElement | null;
      const fromNode = project?.nodes.find((n) => n.key === ui.linking!.fromKey);
      if (preview && fromNode) {
        const snapNode = snap ? project?.nodes.find((n) => n.key === snap) : null;
        let d: string;
        if (ui.linking.fromSide === "out") {
          const tx = snapNode ? snapNode.x : w.x;
          const ty = snapNode ? snapNode.y + PORT_Y : w.y;
          d = edgePathD(fromNode.x + NODE_W, fromNode.y + PORT_Y, tx, ty);
        } else {
          const tx = snapNode ? snapNode.x + NODE_W : w.x;
          const ty = snapNode ? snapNode.y + PORT_Y : w.y;
          d = edgePathD(tx, ty, fromNode.x, fromNode.y + PORT_Y);
        }
        preview.setAttribute("d", d);
        preview.style.display = "";
      }
      return;
    }
    if (ui.draggingNode) {
      const project = activeProject();
      const node = project?.nodes.find((n) => n.key === ui.draggingNode);
      if (project && node) {
        if (Math.hypot(ev.clientX - ui.dragStartClientX, ev.clientY - ui.dragStartClientY) > 3) ui.dragMoved = true;
        const w = canvasWorld(ev);
        node.x = Math.max(0, Math.round(w.x - ui.dragOffsetX));
        node.y = Math.max(0, Math.round(w.y - ui.dragOffsetY));
        // 直接更新 DOM（不整页重渲染，避免拖拽卡顿/元素替换）
        const el = document.querySelector<HTMLElement>(`[data-studio-node="${CSS.escape(node.key)}"]`);
        if (el) {
          el.style.left = `${node.x}px`;
          el.style.top = `${node.y}px`;
        }
        document.querySelectorAll<SVGPathElement>(".studio-edge,.studio-edge-hit").forEach((path) => {
          const f = project.nodes.find((n) => n.key === path.dataset.edgeFrom);
          const t = project.nodes.find((n) => n.key === path.dataset.edgeTo);
          if (f && t && (f.key === node.key || t.key === node.key)) {
            path.setAttribute("d", edgePathD(f.x + NODE_W, f.y + PORT_Y, t.x, t.y + PORT_Y));
          }
        });
      }
      return;
    }
    if (ui.panning) {
      const dx = ev.clientX - ui.panStartX;
      const dy = ev.clientY - ui.panStartY;
      ui.panMoved += Math.abs(dx) + Math.abs(dy);
      ui.panX += dx;
      ui.panY += dy;
      ui.panStartX = ev.clientX;
      ui.panStartY = ev.clientY;
      applyViewportTransform();
    }
  });

  document.addEventListener("mouseup", () => {
    if (ui.panelDrag) {
      ui.panelDrag = null;
      return;
    }
    if (ui.linking) {
      const linking = ui.linking;
      ui.linking = null;
      const project = activeProject();
      const preview = document.getElementById("studio-edge-preview") as unknown as SVGPathElement | null;
      if (preview) preview.style.display = "none";
      document.querySelectorAll<HTMLElement>(".studio-node.is-snap").forEach((el) => el.classList.remove("is-snap"));
      if (project && linking.snapKey) {
        const from = linking.fromSide === "out" ? linking.fromKey : linking.snapKey;
        const to = linking.fromSide === "out" ? linking.snapKey : linking.fromKey;
        if (from === to) {
          curCtx().showToast("不能连到自己（自环）");
        } else if (project.edges.some((e) => e.from === from && e.to === to)) {
          curCtx().showToast("这条连线已存在");
        } else if (wouldCycle(project, from, to)) {
          curCtx().showToast("这条连线会形成环路，已拒绝");
        } else {
          project.edges.push({ from, to });
          ui.selectedEdge = edgeSig(from, to);
          persistProject(project);
          curCtx().showToast("连线已建立");
        }
        curCtx().rerender();
      }
      return;
    }
    if (ui.draggingNode) {
      const project = activeProject();
      ui.draggingNode = null;
      if (project && ui.dragMoved) persistProject(project);
      // dragMoved 保留给随后的 click 判断，click 处理后复位；无 click 时下次 mousedown 复位
      setTimeout(() => { ui.dragMoved = false; }, 50);
    }
    if (ui.panning) {
      ui.panning = false;
      const canvas = document.getElementById("studio-canvas") as HTMLElement | null;
      if (canvas) canvas.style.cursor = "";
    }
  });

  document.addEventListener("wheel", (ev) => {
    const canvas = targetWithin(ev.target as HTMLElement | null, "studio-canvas");
    if (!canvas) return;
    ev.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const cx = ev.clientX - rect.left;
    const cy = ev.clientY - rect.top;
    const delta = ev.deltaY > 0 ? 0.9 : 1.1;
    zoomAt(cx, cy, delta);
  }, { passive: false });

  document.addEventListener("keydown", (ev) => {
    const typing = isTypingTarget(ev.target as HTMLElement | null);
    if (ev.code === "Space" && !typing) {
      ui.spaceDown = true;
    }
    if (ev.key === "Escape") {
      if (ui.linking) {
        ui.linking = null;
        const preview = document.getElementById("studio-edge-preview") as unknown as SVGPathElement | null;
        if (preview) preview.style.display = "none";
        return;
      }
      if (ui.selectedNodeKey || ui.selectedEdge) {
        ui.selectedNodeKey = "";
        ui.selectedEdge = "";
        curCtx().rerender();
      }
      return;
    }
    if ((ev.key === "Delete" || ev.key === "Backspace") && !typing && ui.selectedEdge) {
      const project = activeProject();
      if (project) {
        project.edges = project.edges.filter((e) => edgeSig(e.from, e.to) !== ui.selectedEdge);
        ui.selectedEdge = "";
        persistProject(project);
        curCtx().rerender();
        curCtx().showToast("连线已抹去");
      }
    }
  });
  document.addEventListener("keyup", (ev) => {
    if (ev.code === "Space") {
      ui.spaceDown = false;
    }
  });

  // 节点字段修撰
  document.addEventListener("input", (ev) => {
    const field = (ev.target as HTMLElement | null)?.closest<HTMLElement>("[data-studio-field]");
    if (!field) return;
    const project = activeProject();
    const key = field.dataset.node ?? "";
    const node = project?.nodes.find((n) => n.key === key);
    if (!project || !node) return;
    const fname = field.dataset.studioField ?? "";
    const val = (field as HTMLInputElement | HTMLTextAreaElement).value;
    if (fname === "title") node.title = val;
    else if (fname === "prompt") node.prompt = val;
    else if (fname === "account") {
      const sep = val.indexOf(":");
      if (sep > 0) {
        node.providerId = val.slice(0, sep);
        node.accountUuid = val.slice(sep + 1) || undefined;
      } else {
        node.accountUuid = val || undefined;
      }
    } else if (fname === "accountUuid") node.accountUuid = val || undefined;
    else if (fname === "aspectRatio") node.aspectRatio = val || undefined;
    else if (fname === "imagePath") node.imagePath = val || undefined;
    else if (fname === "durationSecs") node.durationSecs = val ? Number(val) : undefined;
    else if (fname === "candidateCount") node.candidateCount = val ? Number(val) : undefined;
    persistProject(project);
  });
}

function targetWithin(el: HTMLElement | null, id: string): HTMLElement | null {
  if (!el) return null;
  if (el.id === id) return el;
  return el.closest<HTMLElement>(`#${id}`);
}

// ---- 页签定义 ----
function studioTab(): DesktopExtensionTab {
  return {
    id: "studio",
    label: () => "造化坊",
    railLabel: () => "创作",
    searchPlaceholder: () => "寻创作项目...",
    hidesNativeWebview: true,
    plusTitle: () => "新立创作项目",
    onSelect: (ctx) => { void syncFromBackend(ctx); },
    renderList,
    renderStage,
    onPlusClick: (ctx) => {
      const project = createProjectFromSpec({ name: `未命名项目 ${Date.now().toString(36).slice(-4)}` }, false);
      upsertStudioProject(project);
      setActiveProject(ctx, project.id);
    },
  };
}

// ---- 扩展抄录 ----
export const studioExtension: DesktopExtension = {
  id: "open-studio",
  description: "造化坊：无限画卷 DAG、灵力池、藏珍阁与枢机处。",
  desktopTabs: [studioTab()],
  init: () => {},
  bindEvents,
  commandPaletteItems: (ctx) => {
    void ctx;
    return [
      { label: "造化坊", tag: "创作", action: "open-studio" },
    ];
  },
  handleCommandAction: (action) => {
    if (action !== "open-studio") return false;
    document.querySelector<HTMLElement>('[data-desktop-tab="studio"]')?.click();
    return true;
  },
};

// 供外部（main.ts 会盟军令状转画卷）激活指定项目并展开创作页签。
export function activateStudioProject(projectId: string): void {
  ui.activeProjectId = projectId;
  ui.selectedNodeKey = "";
  ui.view = "canvas";
  document.querySelector<HTMLElement>('[data-desktop-tab="studio"]')?.click();
}
