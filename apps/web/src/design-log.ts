// 同一文件按用途隔离，避免列表截取最后几百条影响质量统计。按修改时间和大小失效，避免每次打开首页或派发消息都重读诊断流水。
import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";

const fileCache = new Map<string, { stamp: string; value: unknown }>();
export function cached<T>(file: string, parse: (text: string) => T, fallback: T, purpose = "default"): T {
  const key = JSON.stringify([file, purpose]);
  let stamp: string;
  try { const st = statSync(file); stamp = `${st.mtimeMs}:${st.size}`; } catch { return fallback; }
  const hit = fileCache.get(key);
  if (hit && hit.stamp === stamp) return hit.value as T;
  let value: T;
  try { value = parse(readFileSync(file, 'utf8')); } catch { return fallback; }
  if (fileCache.size >= 128) fileCache.delete(fileCache.keys().next().value!);
  fileCache.set(key, { stamp, value });
  return value;
}
/** 大日志只读尾部，避免每次打开首页都把几 MB 的部署日志整个读进来。 */
export function tail(file: string, bytes = 1_500_000): string | null {
  let fd: number | undefined;
  try {
    const size = statSync(file).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    fd = openSync(file, 'r');
    readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString('utf8');
    return start ? text.slice(text.indexOf('\n') + 1) : text;
  } catch { return null; } finally { if (fd !== undefined) closeSync(fd); }
}
export const jsonLines = (text: string): Array<Record<string, unknown>> => {
  const out: Array<Record<string, unknown>> = [];
  for (const line of text.split('\n')) { if (!line.trim()) continue; try { const v = JSON.parse(line); if (v && typeof v === 'object') out.push(v as Record<string, unknown>); } catch { /* 坏行跳过 */ } }
  return out;
};
