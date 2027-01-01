// 创作工作台（Studio）本地持久化层（开源实现）。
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
  // 布局（相对画布）
  x: number;
  y: number;
  // 运行时
  status: "idle" | "running" | "done" | "error" | "degraded";
  output?: string;
  outputPath?: string;
  error?: string;
}

interface StudioEdgeData {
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

const SEED_PROJECT_NAME_RE = /^(示例项目|测试项目|测试画布|demo|sample|seed)(?:[\s_\-\d].*)?$/i;

export function loadStudioStore(): StudioStoreData {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyStore();
    const parsed = JSON.parse(raw) as Partial<StudioStoreData>;
    if (parsed.version !== VERSION || !Array.isArray(parsed.projects)) {
      return emptyStore();
    }
    const cleaned = parsed.projects.filter(
      (p) => p && typeof p.id === "string" && !SEED_PROJECT_NAME_RE.test(String(p.name ?? "").trim())
    );
    if (cleaned.length !== parsed.projects.length) {
      const next = { version: VERSION, projects: cleaned };
      saveStudioStore(next);
      return next;
    }
    return { version: VERSION, projects: cleaned };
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
  const nodes: StudioNodeData[] = (spec.nodes ?? []).map((n, i) => {
    const kind = (String(n.kind ?? "text") as StudioNodeData["kind"]) || "text";
    const x = 80 + (i % 3) * 340;
    const y = 60 + Math.floor(i / 3) * 260;
    return {
      key: String(n.key ?? `n${i + 1}`),
      kind,
      title: String(n.title ?? kindLabel(kind)),
      prompt: String(n.prompt ?? ""),
      imagePath: typeof n.image_path === "string" ? n.image_path : undefined,
      durationSecs: typeof n.duration_secs === "number" ? n.duration_secs : undefined,
      aspectRatio: typeof n.aspect_ratio === "string" ? n.aspect_ratio : undefined,
      candidateCount: typeof n.candidate_count === "number" ? n.candidate_count : undefined,
      providerId: typeof n.provider_id === "string" ? n.provider_id : undefined,
      accountUuid: typeof n.account_uuid === "string" ? n.account_uuid : undefined,
      poolId: typeof n.pool_id === "string" ? n.pool_id : undefined,
      x,
      y,
      status: "idle",
    };
  });
  const edges: StudioEdgeData[] = (spec.edges ?? []).map((e) => ({
    from: String(e.from ?? ""),
    to: String(e.to ?? ""),
    fromPort: typeof e.from_port === "string" ? e.from_port : undefined,
    toPort: typeof e.to_port === "string" ? e.to_port : undefined,
  }));
  return {
    id: `sp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name: spec.name?.trim() || "未命名工作流",
    nodes,
    edges,
    createdAtMs: now,
    updatedAtMs: now,
    running: false,
    lastRunId: null,
  };
}

export function kindLabel(kind: StudioNodeData["kind"]): string {
  switch (kind) {
    case "text": return "文本";
    case "asset": return "参考图";
    case "ai_write": return "AI 写作";
    case "ai_image": return "AI 出图";
    case "pick_image": return "选图";
    case "ai_video": return "AI 视频";
    case "export": return "导出";
    default: return kind;
  }
}

// 自动排版：按拓扑层序简单网格
export function autoLayout(nodes: StudioNodeData[], edges: StudioEdgeData[]): void {
  const indeg = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const n of nodes) {
    indeg.set(n.key, 0);
    adj.set(n.key, []);
  }
  for (const e of edges) {
    if (adj.has(e.from) && indeg.has(e.to)) {
      adj.get(e.from)!.push(e.to);
      indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
    }
  }
  const queue: string[] = [];
  for (const [k, d] of indeg) if (d === 0) queue.push(k);
  queue.sort();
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
  if (order.length !== nodes.length) {
    // 有环，回退到原始顺序
    for (const n of nodes) order.push(n.key);
  }
  order.forEach((key, i) => {
    const node = nodes.find((n) => n.key === key);
    if (node) {
      node.x = 80 + (i % 3) * 340;
      node.y = 60 + Math.floor(i / 3) * 260;
    }
  });
}
