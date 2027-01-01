// 批量令牌纳录 Cookie 解析纯工具（自包含，无 UI 状态依赖）。
// 从 main.ts 抽离：多格式 Cookie 文本（JSON/Netscape/分块/带别名行）解析。

export type BatchCookieItemDraft = {
  alias: string;
  rawCookies: string;
};

export function parseBatchCookieItems(
  rawText: string,
  uploadedFiles: BatchCookieItemDraft[] = []
): BatchCookieItemDraft[] {
  const out: BatchCookieItemDraft[] = uploadedFiles
    .filter((f) => f.rawCookies.trim().length > 0)
    .map((f) => ({ alias: f.alias.trim(), rawCookies: f.rawCookies.trim() }));

  const trimmed = rawText.trim();
  if (!trimmed) return out;

  const parseLineWithAlias = (line: string): BatchCookieItemDraft | null => {
    const clean = line.trim();
    if (!clean) return null;
    const dashIdx = clean.indexOf("----");
    if (dashIdx > 0) {
      const parts = clean.split("----");
      const lastPart = parts[parts.length - 1]?.trim() || "";
      if (lastPart.startsWith("{") || lastPart.startsWith("[")) {
        return {
          alias: parts[0]?.trim() || "",
          rawCookies: lastPart,
        };
      }
      if (clean.slice(dashIdx + 4).includes("=")) {
        return {
          alias: clean.slice(0, dashIdx).trim(),
          rawCookies: clean.slice(dashIdx + 4).trim(),
        };
      }
    }
    const pipeIdx = clean.indexOf("|");
    if (pipeIdx > 0 && clean.slice(pipeIdx + 1).includes("=") && !clean.slice(0, pipeIdx).includes("=")) {
      return {
        alias: clean.slice(0, pipeIdx).trim(),
        rawCookies: clean.slice(pipeIdx + 1).trim(),
      };
    }
    return { alias: "", rawCookies: clean };
  };

  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        if (parsed.length > 0 && parsed.every((el) => Array.isArray(el))) {
          for (const sub of parsed) {
            out.push({ alias: "", rawCookies: JSON.stringify(sub) });
          }
          return out;
        }
        if (
          parsed.length > 0 &&
          parsed.every(
            (el) =>
              el !== null &&
              typeof el === "object" &&
              Array.isArray((el as { cookies?: unknown }).cookies)
          )
        ) {
          for (const item of parsed as Array<{ alias?: unknown; name?: unknown; cookies: unknown[] }>) {
            const aliasStr =
              typeof item.alias === "string"
                ? item.alias.trim()
                : typeof item.name === "string"
                  ? item.name.trim()
                  : "";
            out.push({ alias: aliasStr, rawCookies: JSON.stringify(item.cookies) });
          }
          return out;
        }
      }
      out.push({ alias: "", rawCookies: trimmed });
      return out;
    } catch {
      // 非完整单一 JSON 时回退到按块/按行拆分
    }
  }

  if (/^\s*(?:---+|===+)\s*$/m.test(trimmed)) {
    const blocks = trimmed.split(/^\s*(?:---+|===+)\s*$/m);
    for (const blk of blocks) {
      const b = blk.trim();
      if (!b) continue;
      const lines = b.split(/\r?\n/);
      const first = lines[0]?.trim() || "";
      if (
        first.startsWith("#") &&
        !first.startsWith("#HttpOnly_") &&
        !/^#\s*Netscape\b/i.test(first) &&
        lines.length > 1
      ) {
        const rest = lines.slice(1).join("\n").trim();
        if (rest) {
          out.push({ alias: first.replace(/^#+\s*/, "").trim(), rawCookies: rest });
        }
      } else if (lines.length === 1) {
        const one = parseLineWithAlias(first);
        if (one) out.push(one);
      } else {
        out.push({ alias: "", rawCookies: b });
      }
    }
    return out;
  }

  const isNetscape = /^[^\r\n]*\t[^\r\n]*\t[^\r\n]*\t[^\r\n]*\t[^\r\n]*\t[^\r\n]*\t/m.test(trimmed);
  if (!isNetscape) {
    for (const line of trimmed.split(/\r?\n/)) {
      const parsed = parseLineWithAlias(line);
      if (parsed) out.push(parsed);
    }
    return out;
  }

  out.push({ alias: "", rawCookies: trimmed });
  return out;
}
