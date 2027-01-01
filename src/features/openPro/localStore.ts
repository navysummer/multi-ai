import type {
  AccountKey,
  GroupAutomationConfig,
  GroupRelayTemplate,
  GroupTaskCard,
  GroupTaskCardStatus,
} from "../../types";

/**
 * 本地持久化层（去 Pro 后）：以 groupId 为键，localStorage 持久化
 * 会盟军令状、接力模板、群自动化配置。
 *
 * - 带版本号，损坏时回退为空。
 * - 启动时接受 snapshot 数据首次纳录合并（snapshot 有数据且本地为空时采用）。
 */

const STORAGE_KEY = "mai.openPro.v1";
const VERSION = 1;

interface OpenProGroupData {
  taskCards: GroupTaskCard[];
  relayTemplates: GroupRelayTemplate[];
  automation: GroupAutomationConfig | null;
}

type StoreMap = Record<string, OpenProGroupData>;

function emptyGroup(): OpenProGroupData {
  return { taskCards: [], relayTemplates: [], automation: null };
}

let cache: StoreMap | null = null;

function loadAll(): StoreMap {
  if (cache) return cache;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      cache = {};
      return cache;
    }
    const parsed = JSON.parse(raw) as { version?: number; data?: StoreMap } | null;
    if (
      !parsed ||
      parsed.version !== VERSION ||
      typeof parsed.data !== "object" ||
      parsed.data === null
    ) {
      cache = {};
      return cache;
    }
    cache = parsed.data;
    return cache;
  } catch {
    cache = {};
    return cache;
  }
}

function persist(): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: VERSION, data: cache ?? {} }));
  } catch {
    // ignore storage errors
  }
}

function getGroup(groupId: string): OpenProGroupData {
  const all = loadAll();
  if (!all[groupId]) {
    all[groupId] = emptyGroup();
  }
  return all[groupId];
}

function setGroup(groupId: string, data: OpenProGroupData): void {
  const all = loadAll();
  all[groupId] = data;
  persist();
}

function nextId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/** 启动时把 snapshot 中的 groupChats 内嵌数据首次纳录本地层。 */
export function importOpenProSnapshot(
  groups: Array<{
    id: string;
    taskCards?: GroupTaskCard[];
    relayTemplates?: GroupRelayTemplate[];
    automation?: GroupAutomationConfig | null;
  }>
): void {
  const all = loadAll();
  let changed = false;
  for (const g of groups) {
    if (!g.id) continue;
    const existing = all[g.id];
    if (existing && (existing.taskCards.length || existing.relayTemplates.length || existing.automation)) {
      continue;
    }
    if (g.taskCards?.length || g.relayTemplates?.length || g.automation) {
      all[g.id] = {
        taskCards: g.taskCards ?? [],
        relayTemplates: g.relayTemplates ?? [],
        automation: g.automation ?? null,
      };
      changed = true;
    }
  }
  if (changed) persist();
}

export function getOpenProGroupData(groupId: string): OpenProGroupData {
  const g = getGroup(groupId);
  return {
    taskCards: g.taskCards ?? [],
    relayTemplates: g.relayTemplates ?? [],
    automation: g.automation ?? null,
  };
}

/* ---------------- 军令状 ---------------- */

export function upsertGroupTaskCard(
  groupId: string,
  card: {
    cardId: string | null;
    title: string;
    owner: AccountKey | null;
    stepLabel: string | null;
    deliverablePath: string | null;
  }
): GroupTaskCard[] {
  const g = getGroup(groupId);
  const now = Date.now();
  const cards = g.taskCards ?? [];
  if (card.cardId) {
    const idx = cards.findIndex((c) => c.id === card.cardId);
    if (idx >= 0) {
      cards[idx] = {
        ...cards[idx],
        title: card.title,
        stepLabel: card.stepLabel ?? cards[idx].stepLabel,
        currentOwner: card.owner ?? cards[idx].currentOwner,
        updatedAtMs: now,
      };
    }
  } else {
    cards.push({
      id: nextId("card"),
      title: card.title,
      status: "todo",
      rootUserMsgId: null,
      currentOwner: card.owner,
      currentOwnerName: "",
      stepLabel: card.stepLabel ?? "",
      hopCount: 0,
      deliverables: card.deliverablePath
        ? [
            {
              id: nextId("deliv"),
              kind: "text",
              label: card.deliverablePath,
              pathOrUrl: card.deliverablePath,
              fromName: "",
              createdAtMs: now,
            },
          ]
        : [],
      createdAtMs: now,
      updatedAtMs: now,
    });
  }
  setGroup(groupId, { ...g, taskCards: cards });
  return cards;
}

export function updateGroupTaskCardStatus(
  groupId: string,
  cardId: string,
  status: GroupTaskCardStatus,
  owner: AccountKey | null
): GroupTaskCard[] {
  const g = getGroup(groupId);
  const cards = g.taskCards ?? [];
  const idx = cards.findIndex((c) => c.id === cardId);
  if (idx >= 0) {
    cards[idx] = {
      ...cards[idx],
      status,
      currentOwner: owner ?? cards[idx].currentOwner,
      updatedAtMs: Date.now(),
    };
  }
  setGroup(groupId, { ...g, taskCards: cards });
  return cards;
}

export function deleteGroupTaskCard(groupId: string, cardId: string): GroupTaskCard[] {
  const g = getGroup(groupId);
  const cards = (g.taskCards ?? []).filter((c) => c.id !== cardId);
  setGroup(groupId, { ...g, taskCards: cards });
  return cards;
}

export function saveTaskAsRelayTemplate(
  groupId: string,
  cardId: string,
  templateName: string | null
): GroupRelayTemplate[] | null {
  const g = getGroup(groupId);
  const card = (g.taskCards ?? []).find((c) => c.id === cardId);
  if (!card) return null;
  const tpl: GroupRelayTemplate = {
    id: nextId("tpl"),
    name: templateName || card.title,
    description: card.stepLabel || "",
    steps: card.currentOwner
      ? [
          {
            member: { ...card.currentOwner },
            stagePrompt: card.stepLabel,
            expectedDeliverable: card.stepLabel,
          },
        ]
      : [],
    createdAtMs: Date.now(),
    updatedAtMs: Date.now(),
  };
  const templates = g.relayTemplates ?? [];
  templates.push(tpl);
  setGroup(groupId, { ...g, relayTemplates: templates });
  return templates;
}

/* ---------------- 接力模板 ---------------- */

export function saveGroupRelayTemplate(
  groupId: string,
  template: GroupRelayTemplate
): GroupRelayTemplate[] {
  const g = getGroup(groupId);
  const templates = g.relayTemplates ?? [];
  const now = Date.now();
  if (template.id) {
    const idx = templates.findIndex((t) => t.id === template.id);
    if (idx >= 0) {
      templates[idx] = { ...template, updatedAtMs: now };
    } else {
      templates.push({ ...template, createdAtMs: now, updatedAtMs: now });
    }
  } else {
    templates.push({ ...template, id: nextId("tpl"), createdAtMs: now, updatedAtMs: now });
  }
  setGroup(groupId, { ...g, relayTemplates: templates });
  return templates;
}

export function deleteGroupRelayTemplate(groupId: string, templateId: string): GroupRelayTemplate[] {
  const g = getGroup(groupId);
  const templates = (g.relayTemplates ?? []).filter((t) => t.id !== templateId);
  setGroup(groupId, { ...g, relayTemplates: templates });
  return templates;
}

/* ---------------- 群自动化 ---------------- */

export function updateGroupAutomation(
  groupId: string,
  automation: GroupAutomationConfig
): GroupAutomationConfig {
  const g = getGroup(groupId);
  setGroup(groupId, { ...g, automation });
  return automation;
}

export function markDailyReportGenerated(groupId: string, dateStr: string): void {
  const g = getGroup(groupId);
  const automation = g.automation
    ? { ...g.automation, lastDailyReportDate: dateStr }
    : g.automation;
  setGroup(groupId, { ...g, automation });
}
