// 创意工作台工作流 spec 构建（纯函数，无 UI 状态依赖）。
// 从 main.ts 抽离：会盟军令状 → 工作流 spec。

interface TaskCardWorkflowInput {
  title: string;
  stepLabel: string;
  deliverables?: Array<{ kind: string; label: string; pathOrUrl: string }>;
}

// 会盟军令状 → 创意工作台工作流 spec（E1）。
export function buildWorkflowSpecFromTaskCard(
  card: TaskCardWorkflowInput,
  groupName: string
): Record<string, unknown> {
  const nodes: Record<string, unknown>[] = [
    {
      key: "n1",
      kind: "text",
      title: "任务描述",
      prompt: `${card.title}${card.stepLabel ? `\n当前阶段：${card.stepLabel}` : ""}${groupName ? `\n来源会盟：${groupName}` : ""}`,
    },
  ];
  const edges: Record<string, unknown>[] = [];
  let prev = "n1";
  const delivs = (card.deliverables ?? []).slice(0, 6);
  delivs.forEach((d, i) => {
    const key = `n${i + 2}`;
    const kind =
      d.kind === "image" ? "asset" : d.kind === "url" ? "text" : "text";
    nodes.push({
      key,
      kind,
      title: d.label || `交付物 ${i + 1}`,
      prompt: d.pathOrUrl,
      image_path: d.kind === "image" ? d.pathOrUrl : undefined,
    });
    edges.push({ from: prev, to: key });
    prev = key;
  });
  nodes.push({
    key: "nx",
    kind: "export",
    title: "汇总抄录",
    prompt: "汇总上游产物",
  });
  edges.push({ from: prev, to: "nx" });
  return {
    name: `会盟任务 · ${card.title.slice(0, 24)}`,
    nodes,
    edges,
  };
}
