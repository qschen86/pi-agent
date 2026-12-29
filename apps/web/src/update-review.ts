import { createHash } from "node:crypto";
import { invokeStructured, type ModelInvocationPort, type RoleModelConfig, type ModelCall, type StructuredResult } from "@pi-agent/model-port";

type Entry = { pending: Promise<StructuredResult<unknown>>; expires: number };
const caches = new WeakMap<ModelInvocationPort, Map<string, Entry>>();

/** 只复用同一端口上完全相同的文本审查，失败立即清除，不把 diff 写入磁盘。 */
export async function invokeUpdateReview<T>(
  port: ModelInvocationPort & { reviewCacheKey?(config: RoleModelConfig): unknown },
  config: RoleModelConfig, call: Pick<ModelCall, "system" | "prompt">,
  validate: (value: unknown) => string[]
): Promise<StructuredResult<T>> {
  let cache = caches.get(port);
  if (!cache) caches.set(port, cache = new Map());
  const key = createHash("sha256").update(JSON.stringify([config, call, port.reviewCacheKey?.(config)])).digest("hex");
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return structuredClone(await hit.pending) as StructuredResult<T>;
  const entry = { pending: invokeStructured<T>(port, config, call, validate), expires: Infinity };
  cache.set(key, entry);
  try {
    const result = await entry.pending;
    if (result.ok) entry.expires = Date.now() + 30 * 60_000;
    return structuredClone(result);
  } finally {
    if (entry.expires === Infinity) cache.delete(key);
    for (const [id, item] of cache) {
      if (item.expires <= Date.now() || (cache.size > 64 && item.expires !== Infinity)) cache.delete(id);
    }
  }
}
