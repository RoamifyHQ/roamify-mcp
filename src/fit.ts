/**
 * Turns a tool result into text that fits a model's context and is always
 * valid JSON. Large results are shortened by trimming their longest lists,
 * never by cutting the text, and a `_truncated` note says what was left out.
 */

export interface Trimmed {
  path: string;
  kept: number;
  total: number;
}

const size = (v: unknown) => JSON.stringify(v)?.length ?? 0;

/** Find the array with the longest serialized form, and its path. */
function largestArray(value: unknown): { path: string; arr: unknown[] } | undefined {
  let best: { path: string; arr: unknown[]; bytes: number } | undefined;
  const visit = (v: unknown, p: string) => {
    if (Array.isArray(v)) {
      if (v.length > 1) {
        const bytes = size(v);
        if (!best || bytes > best.bytes) best = { path: p, arr: v, bytes };
      }
      v.forEach((item, i) => visit(item, `${p}[${i}]`));
    } else if (v && typeof v === "object") {
      for (const [k, child] of Object.entries(v)) visit(child, `${p}.${k}`);
    }
  };
  visit(value, "$");
  return best;
}

/** Path with element indexes replaced by [], so trims of sibling lists read as one. */
const generalPath = (p: string) => p.replace(/\[\d+\]/g, "[]");

/** Whether `$.a[3].b`-style path still points at an array in `root`. */
function arrayAt(root: unknown, path: string): boolean {
  let node: unknown = root;
  for (const part of path.slice(1).match(/\.[^.[\]]+|\[\d+\]/g) ?? []) {
    if (node === null || typeof node !== "object") return false;
    const key = part.startsWith("[") ? Number(part.slice(1, -1)) : part.slice(1);
    node = (node as Record<string | number, unknown>)[key];
  }
  return Array.isArray(node);
}

export function fitJson(value: unknown, maxChars: number, hint?: string): string {
  const pretty = JSON.stringify(value, null, 2);
  if (pretty.length <= maxChars) return pretty;
  const compact = JSON.stringify(value);
  if (compact.length <= maxChars) return compact;

  const copy = structuredClone(value) as unknown;
  const trims = new Map<string, Trimmed>(); // by exact path

  const trimTo = (budget: number) => {
    for (let i = 0; i < 200 && size(copy) > budget; i++) {
      const target = largestArray(copy);
      if (!target) return false;
      const over = size(copy) - budget;
      const perItem = size(target.arr) / target.arr.length;
      const keep = Math.max(1, Math.min(target.arr.length - 1, Math.floor(target.arr.length - over / perItem) - 1));
      const total = trims.get(target.path)?.total ?? target.arr.length;
      target.arr.length = keep;
      trims.set(target.path, { path: target.path, kept: keep, total });
    }
    return true;
  };

  const message =
    "This result was too large, so the longest lists were shortened. The JSON is complete and valid, but some items are missing." +
    (hint ? ` ${hint}` : " Use the tool's filters or a smaller page size to see the rest.");

  const build = () => {
    // Report trims of sibling lists (for example every country's packages) as one line, leaving out
    // lists that a later trim of their parent removed.
    const grouped = new Map<string, Trimmed & { lists: number }>();
    for (const t of trims.values()) {
      if (!arrayAt(copy, t.path)) continue;
      const key = generalPath(t.path);
      const g = grouped.get(key);
      if (!g) grouped.set(key, { path: key, kept: t.kept, total: t.total, lists: 1 });
      else grouped.set(key, { path: key, kept: Math.min(g.kept, t.kept), total: Math.max(g.total, t.total), lists: g.lists + 1 });
    }
    const note = {
      message,
      lists: [...grouped.values()].map(({ lists, ...t }) => (lists > 1 ? { ...t, listsShortened: lists } : t)),
    };
    const out =
      copy && typeof copy === "object" && !Array.isArray(copy)
        ? { _truncated: note, ...(copy as Record<string, unknown>) }
        : { _truncated: note, result: copy };
    return JSON.stringify(out);
  };

  // Trim, then measure with the note in place; if the note made it too long, trim further.
  let budget = maxChars - 600;
  for (let round = 0; round < 10; round++) {
    const canTrim = trimTo(budget);
    const text = build();
    if (text.length <= maxChars) return text;
    if (!canTrim || budget <= 0) break;
    budget -= text.length - maxChars + 200;
  }
  // Nothing left to trim (for example one huge string): say so instead of cutting JSON.
  return JSON.stringify({
    _truncated: { message: `${message} The result could not be shortened enough to show.` },
  });
}
