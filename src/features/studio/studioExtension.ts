// 创作工作台（Studio）开源页签实现。
// 作为 DesktopExtension 注入顶栏「创作」页签（笔记本之后、扩展页签之前）。

import { invoke } from "@tauri-apps/api/core";
import type { ManagerSnapshot } from "../../types";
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
  autoLayout,
  kindLabel,
  type StudioProjectData,
  type StudioNodeData,
} from "./studioStore";

// ---- 模块级 UI 状态 ----
const ui = {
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
};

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
  ctx.rerender();
}

function persistProject(p: StudioProjectData): void {
  p.updatedAtMs = Date.now();
  upsertStudioProject(p);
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

// 从最近一条非用户消息中提取媒体（图片/视频）URL 与本地路径。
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
        node.outputPath = node.imagePath;
        node.output = "参考图节点";
        node.status = "done";
        break;
      }
      case "pick_image": {
        const upstream = Array.from(upstreamOutputs.values()).find(Boolean) ?? "";
        node.output = upstream;
        node.outputPath = node.imagePath;
        node.status = "done";
        break;
      }
      case "ai_write": {
        if (!node.accountUuid) {
          throw new Error("AI 写作节点未指定账号");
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
        node.output = extractReply(snap, pid, node.accountUuid) ?? undefined;
        node.status = "done";
        break;
      }
      case "ai_image":
      case "ai_video": {
        // 复用既有账号直聊媒体通道：向支持生图/生视频的账号发送提示词，
        // 从回复中提取真实图片/视频 URL 或本地缓存路径。
        const pid = node.providerId || "muse";
        const uid = node.accountUuid;
        if (!uid) {
          throw new Error("该节点未指定账号（需选择支持媒体生成的账号）");
        }
        const upstream = Array.from(upstreamOutputs.values()).join("\n\n");
        const prompt = upstream ? `${node.prompt}\n\n【上游内容】\n${upstream}` : node.prompt;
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
          node.status = "done";
          break;
        }
        throw new Error("账号未返回媒体，请确认该账号支持生图/生视频");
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
    node.error = undefined;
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
    ctx.showToast("请先添加至少一个节点");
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

  const upstreamOutputs = new Map<string, string>();
  let failed = false;
  for (const key of order) {
    const node = project.nodes.find((n) => n.key === key);
    if (!node) continue;
    await runSingleNode(ctx, project, node, upstreamOutputs);
    if (node.output) upstreamOutputs.set(node.key, node.output);
    if (node.status === "error") {
      failed = true;
      break;
    }
  }
  project.running = false;
  upsertStudioProject(project);
  ctx.rerender();
  ctx.showToast(
    failed
      ? "工作流运行中断，存在失败节点"
      : project.nodes.some((n) => n.status === "degraded")
        ? "工作流已完成（部分节点降级：账号未返回媒体）"
        : "工作流运行完成"
  );
}

// E4：画布文本产物存回笔记本（upsert_note）。
async function saveWorkflowToNote(ctx: DesktopExtensionContext): Promise<void> {
  const project = activeProject();
  if (!project) return;
  const outputs = project.nodes
    .filter((n) => n.output || n.outputPath)
    .map((n) => `## ${n.title || kindLabel(n.kind)}\n${n.outputPath || n.output || ""}`)
    .join("\n\n");
  if (!outputs.trim()) {
    ctx.showToast("画布暂无产物，先运行工作流");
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
      sourceLabel: "创作工作台",
    });
    ctx.showToast(`已存为笔记「${title}」`);
  } catch (err) {
    ctx.showToast(`保存笔记失败：${String(err)}`);
  }
}

// E1：画布产物一键回贴群聊（作为消息/交付物）。
async function postWorkflowToGroup(ctx: DesktopExtensionContext): Promise<void> {
  const project = activeProject();
  if (!project) return;
  const outputs = project.nodes
    .filter((n) => n.output || n.outputPath)
    .map((n) => `【${n.title || kindLabel(n.kind)}】\n${n.outputPath || n.output || ""}`)
    .join("\n\n");
  if (!outputs.trim()) {
    ctx.showToast("画布暂无产物，先运行工作流");
    return;
  }
  const groups = ctx.snapshot.groupChats ?? [];
  if (groups.length === 0) {
    ctx.showToast("暂无群聊可回贴，请先创建群聊");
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
    ctx.showToast(`已回贴到群聊「${group.name}」`);
  } catch (err) {
    ctx.showToast(`回贴失败：${String(err)}`);
  }
}

function addNode(ctx: DesktopExtensionContext, kind: StudioNodeData["kind"]): void {
  const project = activeProject();
  if (!project) return;
  const i = project.nodes.length;
  const key = `n${Date.now().toString(36)}${i}`;
  project.nodes.push({
    key,
    kind,
    title: kindLabel(kind),
    prompt: "",
    x: 80 + (i % 3) * 340,
    y: 60 + Math.floor(i / 3) * 260,
    status: "idle",
  });
  ui.selectedNodeKey = key;
  persistProject(project);
  ctx.rerender();
}

// ---- 渲染：项目列表（左列） ----
function renderList(ctx: DesktopExtensionContext): string {
  const store = loadStudioStore();
  const projects = store.projects;
  const nodeCount = (p: StudioProjectData) => p.nodes.length;
  return `
    <div class="wx-pools-col">
      <div class="wx-pools-head-card">
        <div>
          <div class="wx-pools-title">${ctx.tHtml("创作工作台")}</div>
          <div class="wx-pools-sub">${ctx.tHtml("共 {0} 个项目 · 无限画布", projects.length)}</div>
        </div>
        <button id="studio-new-project-btn" class="wx-pill-btn primary" type="button">${ctx.tHtml("+ 新建项目")}</button>
      </div>
      ${
        projects.length === 0
          ? `<div class="wx-empty-col">
               <div class="wx-empty-text">${ctx.tHtml("暂无创作项目，点击新建开始无限画布创作")}</div>
               <button class="wx-pill-btn primary" data-studio-new="1" type="button">${ctx.tHtml("+ 创建第一个项目")}</button>
             </div>`
          : `<div class="wx-note-list">
              ${projects
                .map((p) => {
                  const doneCount = p.nodes.filter((n) => n.status === "done" || n.status === "degraded").length;
                  const active = p.id === ui.activeProjectId;
                  return `
                    <div class="wx-note-card ${active ? "is-pinned" : ""}" data-studio-open="${esc(p.id)}">
                      <div class="wx-note-card-top">
                        <span class="wx-note-title">${active ? `<span class="wx-note-pin">●</span>` : ""}${esc(p.name)}</span>
                        <span class="wx-note-time">${esc(formatTime(p.updatedAtMs))}</span>
                      </div>
                      <div class="wx-note-preview">${ctx.tHtml("{0} 节点 · {1} 已完成", nodeCount(p), doneCount)}</div>
                      <div class="wx-note-meta">
                        <span class="wx-note-tag">${esc(kindTag(p))}</span>
                        <button class="wx-note-src" data-studio-delete="${esc(p.id)}" title="${ctx.tHtml("删除项目")}" type="button">${ctx.tHtml("删除")}</button>
                      </div>
                    </div>
                  `;
                })
                .join("")}
            </div>`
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

// ---- 渲染：画布（右列） ----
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
    </div>
  `;
}

function statusText(s: StudioNodeData["status"]): string {
  switch (s) {
    case "running": return "运行中";
    case "done": return "完成";
    case "error": return "失败";
    case "degraded": return "降级";
    default: return "待运行";
  }
}

function renderStage(ctx: DesktopExtensionContext): string {
  const project = activeProject();
  if (!project) {
    return `
      <div class="studio-empty">
        <div class="studio-empty-icon"></div>
        <div class="studio-empty-title">${ctx.tHtml("无限画布创作工作台")}</div>
        <div class="studio-empty-desc">${ctx.tHtml("从左侧选择一个项目，或创建新项目开始创作。AI 生成的工作流提案可直接生成到工作台。")}</div>
        <div class="studio-empty-actions">
          <button class="wx-pill-btn primary" data-studio-new="1" type="button">${ctx.tHtml("+ 新建项目")}</button>
        </div>
      </div>
    `;
  }
  const edgesHtml = project.edges
    .map((e) => {
      const from = project.nodes.find((n) => n.key === e.from);
      const to = project.nodes.find((n) => n.key === e.to);
      if (!from || !to) return "";
      const x1 = from.x + 130;
      const y1 = from.y + 30;
      const x2 = to.x + 130;
      const y2 = to.y + 30;
      const mx = (x1 + x2) / 2;
      return `<path d="M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}" class="studio-edge" />`;
    })
    .join("");
  const nodesHtml = project.nodes.map((n) => renderNodeCard(ctx, n)).join("");
  const selNode = project.nodes.find((n) => n.key === ui.selectedNodeKey);
  const selPanel = selNode ? renderNodePanel(ctx, selNode) : "";
  const zoomPct = Math.round(ui.zoom * 100);
  return `
    <div class="studio-stage-wrap">
      <div class="studio-toolbar">
        <button class="wx-pill-btn" data-studio-run="1" type="button" ${project.running ? "disabled" : ""}>${project.running ? ctx.tHtml("运行中…") : ctx.tHtml("▶ 运行工作流")}</button>
        <span class="studio-toolbar-sep"></span>
        <button class="wx-pill-btn" data-studio-add="text" type="button">${ctx.tHtml("+ 文本")}</button>
        <button class="wx-pill-btn" data-studio-add="ai_write" type="button">${ctx.tHtml("+ AI 写作")}</button>
        <button class="wx-pill-btn" data-studio-add="ai_image" type="button">${ctx.tHtml("+ AI 出图")}</button>
        <button class="wx-pill-btn" data-studio-add="ai_video" type="button">${ctx.tHtml("+ AI 视频")}</button>
        <button class="wx-pill-btn" data-studio-add="export" type="button">${ctx.tHtml("+ 导出")}</button>
        <span class="studio-toolbar-sep"></span>
        <button class="wx-pill-btn" data-studio-autolayout="1" type="button">${ctx.tHtml("自动排版")}</button>
        <button class="wx-pill-btn" data-studio-export-json="1" type="button">${ctx.tHtml("导出 JSON")}</button>
        <button class="wx-pill-btn" data-studio-import-json="1" type="button">${ctx.tHtml("导入 JSON")}</button>
        <span class="studio-toolbar-sep"></span>
        <button class="wx-pill-btn" data-studio-post-group="1" type="button" title="${ctx.tHtml("将画布产物回贴到群聊")}">${ctx.tHtml("回贴群聊")}</button>
        <button class="wx-pill-btn" data-studio-save-note="1" type="button" title="${ctx.tHtml("将画布文本产物存回笔记本")}">${ctx.tHtml("存为笔记")}</button>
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
          <svg class="studio-edges" width="100%" height="100%">${edgesHtml}</svg>
          ${nodesHtml}
        </div>
      </div>
      ${selPanel}
    </div>
  `;
}

function renderNodePanel(ctx: DesktopExtensionContext, node: StudioNodeData): string {
  void ctx;
  const uid = node.accountUuid ?? "";
  const accounts = (ctx.snapshot.accounts ?? []).filter((a) => a.authState !== "logged_out");
  const accountOpts = accounts
    .map((a) => `<option value="${esc(a.uuid)}" ${a.uuid === uid ? "selected" : ""}>${esc(a.alias || a.uuid)}</option>`)
    .join("");
  return `
    <div class="studio-node-panel">
      <div class="studio-panel-title">${ctx.tHtml("节点设置")} · ${esc(kindLabel(node.kind))}</div>
      <label class="studio-field">
        <span>${ctx.tHtml("标题")}</span>
        <input class="studio-input" data-studio-field="title" data-node="${esc(node.key)}" value="${esc(node.title)}" />
      </label>
      <label class="studio-field">
        <span>${ctx.tHtml("提示词")}</span>
        <textarea class="studio-input" rows="4" data-studio-field="prompt" data-node="${esc(node.key)}">${esc(node.prompt)}</textarea>
      </label>
      <label class="studio-field">
        <span>${ctx.tHtml("账号")}</span>
        <select class="studio-input" data-studio-field="accountUuid" data-node="${esc(node.key)}">
          <option value="">${ctx.tHtml("（选择账号）")}</option>
          ${accountOpts}
        </select>
      </label>
      <label class="studio-field">
        <span>${ctx.tHtml("画幅")}</span>
        <select class="studio-input" data-studio-field="aspectRatio" data-node="${esc(node.key)}">
          <option value="">${ctx.tHtml("（默认）")}</option>
          ${["16:9", "9:16", "1:1", "4:3", "3:4"]
            .map((r) => `<option value="${r}" ${node.aspectRatio === r ? "selected" : ""}>${r}</option>`)
            .join("")}
        </select>
      </label>
      <div class="studio-panel-actions">
        <button class="wx-pill-btn" data-studio-run-node="${esc(node.key)}" type="button">${ctx.tHtml("运行此节点")}</button>
        <button class="wx-pill-btn danger" data-studio-delete-node="${esc(node.key)}" type="button">${ctx.tHtml("删除节点")}</button>
      </div>
    </div>
  `;
}

// ---- 导入 / 导出 ----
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
        const project = createProjectFromSpec(parsed, false);
        upsertStudioProject(project);
        ui.activeProjectId = project.id;
        ctx.rerender();
        ctx.showToast(`已导入项目「${project.name}」`);
      } catch {
        ctx.showToast("导入失败：JSON 格式错误");
      }
    });
  };
  input.click();
}

// ---- 事件绑定 ----
function bindEvents(ctx: DesktopExtensionContext): void {
  document.addEventListener("click", (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target) return;

    const newBtn = target.closest<HTMLElement>("[data-studio-new]");
    if (newBtn) {
      const project = createProjectFromSpec({ name: `未命名项目 ${Date.now().toString(36).slice(-4)}` }, false);
      upsertStudioProject(project);
      setActiveProject(ctx, project.id);
      return;
    }

    const openBtn = target.closest<HTMLElement>("[data-studio-open]");
    if (openBtn) {
      setActiveProject(ctx, openBtn.dataset.studioOpen ?? "");
      return;
    }

    const delBtn = target.closest<HTMLElement>("[data-studio-delete]");
    if (delBtn) {
      const id = delBtn.dataset.studioDelete ?? "";
      if (window.confirm("确认删除该项目？")) {
        deleteStudioProject(id);
        if (ui.activeProjectId === id) ui.activeProjectId = "";
        ctx.rerender();
      }
      return;
    }

    const addBtn = target.closest<HTMLElement>("[data-studio-add]");
    if (addBtn) {
      addNode(ctx, (addBtn.dataset.studioAdd ?? "text") as StudioNodeData["kind"]);
      return;
    }

    if (target.closest<HTMLElement>("[data-studio-run]")) {
      void runWorkflow(ctx);
      return;
    }

    if (target.closest<HTMLElement>("[data-studio-autolayout]")) {
      const project = activeProject();
      if (project) {
        autoLayout(project.nodes, project.edges);
        persistProject(project);
        ctx.rerender();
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
          })),
          edges: project.edges.map((e) => ({ from: e.from, to: e.to, from_port: e.fromPort, to_port: e.toPort })),
        });
      }
      return;
    }

    if (target.closest<HTMLElement>("[data-studio-post-group]")) {
      void postWorkflowToGroup(ctx);
      return;
    }

    if (target.closest<HTMLElement>("[data-studio-save-note]")) {
      void saveWorkflowToNote(ctx);
      return;
    }

    if (target.closest<HTMLElement>("[data-studio-import-json]")) {
      importJsonFromFile(ctx);
      return;
    }

    const runNode = target.closest<HTMLElement>("[data-studio-run-node]");
    if (runNode) {
      const project = activeProject();
      const node = project?.nodes.find((n) => n.key === runNode.dataset.studioRunNode);
      if (project && node) {
        const upstream = new Map<string, string>();
        void runSingleNode(ctx, project, node, upstream);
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
        ctx.rerender();
      }
      return;
    }

    // 节点选中
    const nodeEl = target.closest<HTMLElement>("[data-studio-node]");
    if (nodeEl) {
      ui.selectedNodeKey = nodeEl.dataset.studioNode ?? "";
      ctx.rerender();
      return;
    }
  });

  // 节点拖拽 + 画布平移 + 缩放
  document.addEventListener("mousedown", (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target) return;
    const dragEl = target.closest<HTMLElement>("[data-studio-drag]");
    if (dragEl) {
      const project = activeProject();
      const node = project?.nodes.find((n) => n.key === dragEl.dataset.studioDrag);
      if (!project || !node) return;
      ev.preventDefault();
      // 记录鼠标相对节点左上角的偏移（世界坐标）
      const worldX = (ev.clientX - ui.panX) / ui.zoom;
      const worldY = (ev.clientY - ui.panY) / ui.zoom;
      ui.draggingNode = node.key;
      ui.dragOffsetX = worldX - node.x;
      ui.dragOffsetY = worldY - node.y;
      return;
    }
    const canvas = target.closest<HTMLElement>("[data-studio-pan]");
    if (canvas && (target === canvas || ui.spaceDown)) {
      ui.panning = true;
      ui.panStartX = ev.clientX;
      ui.panStartY = ev.clientY;
      canvas.style.cursor = "grabbing";
      ev.preventDefault();
    }
  });

  document.addEventListener("mousemove", (ev) => {
    if (ui.draggingNode) {
      const project = activeProject();
      const node = project?.nodes.find((n) => n.key === ui.draggingNode);
      if (project && node) {
        const worldX = (ev.clientX - ui.panX) / ui.zoom - ui.dragOffsetX;
        const worldY = (ev.clientY - ui.panY) / ui.zoom - ui.dragOffsetY;
        node.x = Math.max(0, Math.round(worldX));
        node.y = Math.max(0, Math.round(worldY));
        persistProject(project);
        ctx.rerender();
      }
      return;
    }
    if (ui.panning) {
      const dx = ev.clientX - ui.panStartX;
      const dy = ev.clientY - ui.panStartY;
      ui.panX += dx;
      ui.panY += dy;
      ui.panStartX = ev.clientX;
      ui.panStartY = ev.clientY;
      applyViewportTransform();
    }
  });

  document.addEventListener("mouseup", () => {
    ui.draggingNode = null;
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
    if (ev.code === "Space") {
      ui.spaceDown = true;
    }
  });
  document.addEventListener("keyup", (ev) => {
    if (ev.code === "Space") {
      ui.spaceDown = false;
    }
  });

  // 节点字段编辑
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
    else if (fname === "accountUuid") node.accountUuid = val || undefined;
    else if (fname === "aspectRatio") node.aspectRatio = val || undefined;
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
    label: () => "创作",
    railLabel: () => "创作",
    searchPlaceholder: () => "搜索创作项目...",
    plusTitle: () => "新建创作项目",
    onSelect: () => {},
    renderList,
    renderStage,
    onPlusClick: (ctx) => {
      const project = createProjectFromSpec({ name: `未命名项目 ${Date.now().toString(36).slice(-4)}` }, false);
      upsertStudioProject(project);
      setActiveProject(ctx, project.id);
    },
  };
}

// ---- 扩展导出 ----
export const studioExtension: DesktopExtension = {
  id: "open-studio",
  desktopTabs: [studioTab()],
  init: () => {},
  bindEvents,
  commandPaletteItems: (ctx) => {
    void ctx;
    return [
      { label: "创作工作台", tag: "创作", action: "open-studio" },
    ];
  },
  handleCommandAction: (action) => {
    if (action !== "open-studio") return false;
    document.querySelector<HTMLElement>('[data-desktop-tab="studio"]')?.click();
    return true;
  },
};

// 供外部（main.ts 群聊任务卡转画布）激活指定项目并打开创作页签。
export function activateStudioProject(projectId: string): void {
  ui.activeProjectId = projectId;
  ui.selectedNodeKey = "";
  document.querySelector<HTMLElement>('[data-desktop-tab="studio"]')?.click();
}
