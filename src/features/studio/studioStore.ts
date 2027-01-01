// 造化坊（Studio）本地持久化层（开源实现）。
// localStorage 存储键 mai.studio.v1，版本化，损坏回滚。

export interface StudioNodeData {
  key: string;
  kind: "text" | "asset" | "ai_write" | "ai_image" | "pick_image" | "ai_video" | "export";
  title: string;
  prompt: string;
  imagePath?: string;
  durationSecs?: number;
  aspectRatio?: string;
  candidateCount?: number;
  providerId?: string;
  accountUuid?: string;
  poolId?: string;
  // 布局（相对画卷）
  x: number;
  y: number;
  // 运行时
  status: "idle" | "running" | "done" | "error" | "degraded";
  output?: string;
  outputPath?: string;
  error?: string;
}

export interface StudioEdgeData {
  from: string;
  to: string;
  fromPort?: string;
  toPort?: string;
}

export interface StudioProjectData {
  id: string;
  name: string;
  nodes: StudioNodeData[];
  edges: StudioEdgeData[];
  createdAtMs: number;
  updatedAtMs: number;
  running: boolean;
  lastRunId?: string | null;
}

interface StudioStoreData {
  version: number;
  projects: StudioProjectData[];
}

const STORAGE_KEY = "mai.studio.v1";
const VERSION = 1;

function emptyStore(): StudioStoreData {
  return { version: VERSION, projects: [] };
}

// 仅清理旧版种子项目：名称命中且节点为空/为种子节点时才删，避免误删用户自建的「测试项目」。
const SEED_PROJECT_NAME_RE = /^(示例项目|测试项目|测试画卷|demo|sample|seed)(?:[\s_\-\d].*)?$/i;
const NODE_KINDS = ["text", "asset", "ai_write", "ai_image", "pick_image", "ai_video", "export"] as const;
let stuckRunNormalized = false;

function normalizeNode(raw: Record<string, unknown>, i: number): StudioNodeData {
  const kindRaw = String(raw.kind ?? "text");
  const kind = (NODE_KINDS as readonly string[]).includes(kindRaw)
    ? (kindRaw as StudioNodeData["kind"])
    : "text";
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  const statusRaw = String(raw.status ?? "idle");
  return {
    key: String(raw.key ?? raw.id ?? `n${i + 1}`),
    kind,
    title: String(raw.title ?? kindLabel(kind)),
    prompt: String(raw.prompt ?? ""),
    imagePath: str(raw.imagePath ?? raw.image_path),
    durationSecs: num(raw.durationSecs ?? raw.duration_secs),
    aspectRatio: str(raw.aspectRatio ?? raw.aspect_ratio),
    candidateCount: num(raw.candidateCount ?? raw.candidate_count),
    providerId: str(raw.providerId ?? raw.provider_id),
    accountUuid: str(raw.accountUuid ?? raw.account_uuid),
    poolId: str(raw.poolId ?? raw.pool_id),
    x: num(raw.x) ?? 80 + (i % 3) * 340,
    y: num(raw.y) ?? 60 + Math.floor(i / 3) * 260,
    status: (["idle", "running", "done", "error", "degraded"].includes(statusRaw)
      ? statusRaw
      : "idle") as StudioNodeData["status"],
    output: str(raw.output),
    outputPath: str(raw.outputPath ?? raw.output_path),
    error: str(raw.error),
  };
}

export function normalizeEdges(rawEdges: unknown, nodeKeys: Set<string>): StudioEdgeData[] {
  if (!Array.isArray(rawEdges)) return [];
  const seen = new Set<string>();
  const edges: StudioEdgeData[] = [];
  for (const item of rawEdges) {
    if (!item || typeof item !== "object") continue;
    const e = item as Record<string, unknown>;
    const from = String(e.from ?? e.source ?? e.fromKey ?? "");
    const to = String(e.to ?? e.target ?? e.toKey ?? "");
    if (!from || !to || from === to) continue;
    if (!nodeKeys.has(from) || !nodeKeys.has(to)) continue;
    const sig = `${from}->${to}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    edges.push({
      from,
      to,
      fromPort: typeof (e.fromPort ?? e.from_port) === "string" ? String(e.fromPort ?? e.from_port) : undefined,
      toPort: typeof (e.toPort ?? e.to_port) === "string" ? String(e.toPort ?? e.to_port) : undefined,
    });
  }
  return edges;
}

export function normalizeProject(raw: Record<string, unknown>): StudioProjectData | null {
  if (!raw || typeof raw.id !== "string" || !raw.id) return null;
  const rawNodes = Array.isArray(raw.nodes) ? raw.nodes : [];
  const nodes: StudioNodeData[] = [];
  const usedKeys = new Set<string>();
  rawNodes.forEach((item, i) => {
    if (!item || typeof item !== "object") return;
    const node = normalizeNode(item as Record<string, unknown>, i);
    if (usedKeys.has(node.key)) node.key = `${node.key}-${i + 1}`;
    usedKeys.add(node.key);
    nodes.push(node);
  });
  const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  return {
    id: raw.id,
    name: String(raw.name ?? "未命名工作流"),
    nodes,
    edges: normalizeEdges(raw.edges, usedKeys),
    createdAtMs: num(raw.createdAtMs ?? raw.created_at_ms, Date.now()),
    updatedAtMs: num(raw.updatedAtMs ?? raw.updated_at_ms, Date.now()),
    running: raw.running === true,
    lastRunId: typeof (raw.lastRunId ?? raw.last_run_id) === "string" ? String(raw.lastRunId ?? raw.last_run_id) : null,
  };
}

export function loadStudioStore(): StudioStoreData {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyStore();
    const parsed = JSON.parse(raw) as Partial<StudioStoreData>;
    if (!Array.isArray(parsed.projects)) return emptyStore();
    // 版本不符也尝试归一化载入，不整表丢弃存量项目
    let projects = parsed.projects
      .map((p) => normalizeProject(p as unknown as Record<string, unknown>))
      .filter((p): p is StudioProjectData => !!p)
      .filter(
        (p) => !(SEED_PROJECT_NAME_RE.test(p.name.trim()) && p.nodes.length === 0)
      );
    if (!stuckRunNormalized) {
      // 本次会话首次载入：上次会话遗留的 running 必为中断，复位避免按钮永久禁用
      stuckRunNormalized = true;
      let changed = false;
      for (const p of projects) {
        if (p.running) {
          p.running = false;
          changed = true;
          for (const n of p.nodes) {
            if (n.status === "running") {
              n.status = "error";
              n.error = "上次运行中断（应用重启），可重新运行";
            }
          }
        }
      }
      if (changed) saveStudioStore({ version: VERSION, projects });
    }
    projects = projects.slice();
    return { version: VERSION, projects };
  } catch {
    return emptyStore();
  }
}

function saveStudioStore(store: StudioStoreData): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // ignore quota / serialization errors
  }
}

export function getStudioProject(id: string): StudioProjectData | null {
  const store = loadStudioStore();
  return store.projects.find((p) => p.id === id) ?? null;
}

export function upsertStudioProject(project: StudioProjectData): void {
  const store = loadStudioStore();
  const idx = store.projects.findIndex((p) => p.id === project.id);
  if (idx >= 0) {
    store.projects[idx] = project;
  } else {
    store.projects.unshift(project);
  }
  saveStudioStore(store);
}

export function deleteStudioProject(id: string): void {
  const store = loadStudioStore();
  store.projects = store.projects.filter((p) => p.id !== id);
  saveStudioStore(store);
}

export function createProjectFromSpec(
  spec: { name?: string; nodes?: Array<Record<string, unknown>>; edges?: Array<Record<string, unknown>> },
  _run: boolean
): StudioProjectData {
  const now = Date.now();
  const project = normalizeProject({
    id: `sp-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name: spec.name?.trim() || "未命名工作流",
    nodes: spec.nodes ?? [],
    edges: spec.edges ?? [],
    createdAtMs: now,
    updatedAtMs: now,
    running: false,
    lastRunId: null,
  });
  return project!;
}

export function kindLabel(kind: StudioNodeData["kind"]): string {
  switch (kind) {
    case "text": return "文本";
    case "asset": return "参考图";
    case "ai_write": return "AI 写作";
    case "ai_image": return "AI 出图";
    case "pick_image": return "选图";
    case "ai_video": return "AI 视频";
    case "export": return "抄录";
    default: return kind;
  }
}

// 自动排版：按拓扑深度分列（同层纵向排），有环时剩余节点续排不重叠
export function autoLayout(nodes: StudioNodeData[], edges: StudioEdgeData[]): void {
  const indeg = new Map<string, number>();
  const adj = new Map<string, string[]>();
  const depth = new Map<string, number>();
  for (const n of nodes) {
    indeg.set(n.key, 0);
    adj.set(n.key, []);
    depth.set(n.key, 0);
  }
  for (const e of edges) {
    if (adj.has(e.from) && indeg.has(e.to) && e.from !== e.to) {
      adj.get(e.from)!.push(e.to);
      indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
    }
  }
  const queue = nodes.filter((n) => (indeg.get(n.key) ?? 0) === 0).map((n) => n.key);
  const seen = new Set<string>();
  while (queue.length) {
    const cur = queue.shift()!;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const nx of adj.get(cur) ?? []) {
      depth.set(nx, Math.max(depth.get(nx) ?? 0, (depth.get(cur) ?? 0) + 1));
      const d = (indeg.get(nx) ?? 1) - 1;
      indeg.set(nx, d);
      if (d <= 0) queue.push(nx);
    }
  }
  const maxDepth = Math.max(0, ...Array.from(depth.values()));
  let extra = 0;
  for (const n of nodes) {
    if (!seen.has(n.key)) depth.set(n.key, maxDepth + 1 + extra++);
  }
  const rowByDepth = new Map<number, number>();
  for (const n of nodes) {
    const d = depth.get(n.key) ?? 0;
    const row = rowByDepth.get(d) ?? 0;
    rowByDepth.set(d, row + 1);
    n.x = 80 + d * 360;
    n.y = 60 + row * 220;
  }
}
