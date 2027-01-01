// 通用 UI 纯工具（自包含，无 UI 状态依赖）。
// 从 main.ts 抽离：账号错误解析、自定义服务商徽标颜色哈希。

export function parseAccountPageErrorDisplay(raw: string | null): { isProxyError: boolean; text: string } {
  if (!raw) return { isProxyError: false, text: "" };
  if (raw.startsWith("proxy:")) {
    return { isProxyError: true, text: raw.slice("proxy:".length).trim() };
  }
  return { isProxyError: false, text: raw };
}

export function customProviderBadgeColor(providerId: string): string {
  const palette = ["#2563eb", "#7c3aed", "#059669", "#d97706", "#db2777", "#0891b2"];
  let hash = 0;
  for (let i = 0; i < providerId.length; i += 1) {
    hash = (hash * 31 + providerId.charCodeAt(i)) >>> 0;
  }
  return palette[hash % palette.length];
}
