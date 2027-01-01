// 本地 API 网关纯工具函数（自包含，无 UI 状态依赖）。
// 从 main.ts 抽离：成功率格式化等。

export function formatGwRate(success: number | undefined | null, total: number | undefined | null): string {
  const s = typeof success === "number" && Number.isFinite(success) ? success : 0;
  const t = typeof total === "number" && Number.isFinite(total) && total > 0 ? total : 0;
  if (!t) return "--";
  return `${Math.round((s / t) * 100)}%`;
}
