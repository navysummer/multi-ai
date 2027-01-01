// 代理池/节点纯工具函数（自包含，无 UI 状态依赖）。
// 从 main.ts 抽离：仅做代理地址解析、池节点显示名/选项、均衡选择、动态 IP 豁免判断。

import { t } from "../i18n";
import type { AccountRecord, ProxyPool } from "../types";

export function formatManualProxyShortLabel(raw: string): string {
  const trimmed = raw.trim();
  const schemeMatch = trimmed.match(/^(vless|vmess|ss|ssr|trojan|hysteria2|hy2|tuic|anytls):\/\//i);
  if (!schemeMatch) {
    return trimmed;
  }
  const proto = schemeMatch[1].toUpperCase();
  const hashIdx = trimmed.indexOf("#");
  if (hashIdx >= 0) {
    const tag = trimmed.slice(hashIdx + 1).trim();
    if (tag) {
      try {
        return `[${proto}] ${decodeURIComponent(tag)}`;
      } catch {
        return `[${proto}] ${tag}`;
      }
    }
  }
  const withoutScheme = trimmed.slice(schemeMatch[0].length).split(/[?#]/)[0];
  const atIdx = withoutScheme.lastIndexOf("@");
  const hostPort = atIdx >= 0 ? withoutScheme.slice(atIdx + 1) : withoutScheme;
  return `[${proto}] ${hostPort.slice(0, 42)}`;
}

export function resolvePoolNodeDisplayName(pool: ProxyPool, nodeId: string | null | undefined): string | null {
  const clean = (nodeId ?? "").trim();
  if (!clean) return null;
  if (clean.startsWith("manual:")) {
    return formatManualProxyShortLabel(clean.slice("manual:".length));
  }
  const found = (pool.subscriptionNodes ?? []).find((n) => n.enabled && n.id === clean);
  return found ? found.name : null;
}

export function pickLeastLoadedPoolNodeId(
  options: Array<{ id: string }>,
  usage: Map<string, number>
): string {
  if (options.length === 0) return "";
  let bestId = options[0].id;
  let bestCnt = usage.get(bestId) ?? 0;
  for (let i = 1; i < options.length; i++) {
    const id = options[i].id;
    const cnt = usage.get(id) ?? 0;
    if (cnt < bestCnt) {
      bestCnt = cnt;
      bestId = id;
    }
  }
  return bestId;
}

export function buildPoolNodeUsageMap(
  accounts: AccountRecord[],
  poolId: string
): Map<string, number> {
  const usage = new Map<string, number>();
  for (const a of accounts) {
    if (a.proxyPoolId === poolId && a.proxyPoolNodeId) {
      usage.set(a.proxyPoolNodeId, (usage.get(a.proxyPoolNodeId) ?? 0) + 1);
    }
  }
  return usage;
}

export function buildPoolNodeOptions(pool: ProxyPool): Array<{ id: string; label: string }> {
  return [
    ...(pool.subscriptionNodes ?? [])
      .filter((n) => n.enabled)
      .map((n) => ({
        id: n.id,
        label: `[${n.protocol.toUpperCase()}] ${n.name}`,
      })),
    ...pool.proxies.map((p) => ({
      id: `manual:${p}`,
      label: /^(vless|vmess|ss|ssr|trojan|hysteria2|hy2|tuic|anytls):\/\//i.test(p.trim())
        ? formatManualProxyShortLabel(p)
        : t("[手动] {0}", p),
    })),
  ];
}

const DYNAMIC_PROXY_TEMPLATE_RE =
  /\{(?:rand|session|account|short_uuid|alias|provider)\}|%7b(?:rand|session|account|short_uuid|alias|provider)%7d/i;

export function isDynamicIpExemptProxy(raw: string | null | undefined): boolean {
  return Boolean(raw && DYNAMIC_PROXY_TEMPLATE_RE.test(raw));
}

export function normalizeStaticProxyKey(raw: string): string {
  const clean = raw.trim().replace(/\/+$/, "").toLowerCase();
  return clean;
}
