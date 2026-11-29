/**
 * 旧「平台 / debug」待办的识别（只给一次性迁移用）：
 * 迁移之后不再有任何链路建这类待办，人的决策只留在自愈里。
 * 只按持久层记录的分类 id 认领，不靠标题 / 正文相似度猜。
 */
import type { ConsoleService } from "../console.js";

export function debugCategoryIdOf(svc: ConsoleService): string | null {
  const cats = svc.noteCategories.snapshot().categories;
  const platform = cats.find((c) => !c.parentId && !c.scope && c.name === "平台");
  const debug = platform && cats.find((c) => c.parentId === platform.id && c.name.toLowerCase() === "debug");
  return debug?.id ?? null;
}

/** 归在「平台 / debug」下的待办（迁移时转成自愈结论再删除）。 */
export function debugNoteIds(svc: ConsoleService): string[] {
  const id = debugCategoryIdOf(svc);
  if (!id) return [];
  const out: string[] = [];
  for (const n of svc.listNotes()) {
    if (n.kind !== "todo") continue;
    try { if ((svc.getNote(n.id) as { classification?: { categoryIds?: string[] } }).classification?.categoryIds?.includes(id)) out.push(n.id); }
    catch { /* 读不到就跳过 */ }
  }
  return out;
}
