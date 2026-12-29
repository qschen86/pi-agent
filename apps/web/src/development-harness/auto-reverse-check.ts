/**
 * 修复类提交自动做反向验证（docs/requirements/development-harness §6.2）。
 *
 * 以前平台只对自愈和诊断修复跑反向验证，人发起的改动全靠会话自查（AGENTS.md 硬约束 3），平台手里几乎没有证据。
 * 现在会话登记部署成功时，宿主看一眼这次要上线的提交：标题看起来是在修 bug，就在后台跑一次（ReverseCheckService，
 * 同一提交只跑一次、一次只跑一个），结论记进 <诊断目录>/reverse-check/auto.jsonl，研发记录的详情里能看到。
 *
 * **只记录、不拦**：不影响登记、排队、门禁和上线，也不给会话发消息。先攒数据，看「修复带没带能证明修复的测试」的真实比例。
 * 提交标题、文件名都是数据：只用来判断要不要跑，不会被当成指令。
 */
import { execFile } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { reverseSummary, validProof, type ReverseCheckResult, type ReverseVerdict } from "./reverse-check.js";

export interface AutoReverseRecord {
  at: string;
  sessionId: string;
  head: string;
  base: string;
  scriptHash: string;
  /** 命中「看起来是修复」的那条提交标题（截短） */
  subject: string;
  verdict: ReverseVerdict;
  summary: string;
  /** 这次改动里有没有测试文件 */
  tests: number;
}

/** 标题里像是在修问题的说法。「修改 / 修订 / 修饰」不是修 bug；fix 要是独立的词（prefix、fixture 不算）。 */
const FIX_SUBJECT = /修复|修正|修掉|修好|修\s*bug|bug\s*fix|hot\s*fix|\bfix(?:e[sd]|ing)?\b|\bbug\b|回归问题|故障|崩溃|报错|误报|漏报|失效|不生效|没生效|卡死|白屏/i;
/** 合并提交、平台自己的提交不看 */
const SKIP_SUBJECT = /^(?:Merge\b|合并|Revert\b)/i;
const TEST_FILE = /(?:^|\/)(?:test|tests|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/;

export const isTestFile = (path: string): boolean => TEST_FILE.test(path);

/** 这批提交里第一条看起来是修复的标题；没有返回 undefined。 */
export function fixSubject(subjects: string[]): string | undefined {
  return subjects.map((s) => s.trim()).find((s) => s && !SKIP_SUBJECT.test(s) && FIX_SUBJECT.test(s));
}

export interface AutoReverseCheckOptions {
  repoRoot: string;
  /** 记录文件：<诊断目录>/reverse-check/auto.jsonl */
  logFile: string;
  /** 跑反向验证（ReverseCheckService.run）；不可用时不跑 */
  run: (head: string, base: string) => Promise<ReverseCheckResult>;
  scriptHash?: () => string;
  available?: () => boolean;
  /** 读提交标题和改动文件（测试注入）；默认读主仓库的 git */
  inspect?: (base: string, head: string) => Promise<{ subjects: string[]; files: string[] }>;
  now?: () => Date;
  log?: (m: string) => void;
}

const git = (repo: string, args: string[]): Promise<string> => new Promise((resolve, reject) => {
  execFile("git", ["-c", "core.fsmonitor=false", "-C", repo, ...args], { encoding: "utf8", timeout: 10_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => err ? reject(err) : resolve(stdout));
});
const SHA = /^[a-f0-9]{40}$/;
/** 记录文件最多读最后这么多字节（一行约 400 字节，够近几千次） */
const TAIL_BYTES = 2 * 1024 * 1024;

export class AutoReverseCheck {
  private readonly inFlight = new Set<string>();
  private cache: { key: string; records: AutoReverseRecord[] } | undefined;

  constructor(private readonly opts: AutoReverseCheckOptions) {}

  private async inspect(base: string, head: string): Promise<{ subjects: string[]; files: string[] }> {
    if (this.opts.inspect) return this.opts.inspect(base, head);
    const [log, diff] = await Promise.all([
      git(this.opts.repoRoot, ["log", "--no-merges", "--format=%s", "-n", "30", `${base}..${head}`]),
      git(this.opts.repoRoot, ["diff", "--name-only", "-z", "--no-renames", "--diff-filter=AMT", base, head, "--"])
    ]);
    return { subjects: log.split("\n").filter(Boolean), files: diff.split("\0").filter(Boolean) };
  }

  /**
   * 会话登记部署成功后调用：不等结果，出任何问题都只记日志。
   * 返回的 Promise 给测试用（生产代码不 await）：跑了就给出记录，没跑给 undefined。
   */
  async onDeployRequested(e: { sessionId: string; sha: string; base: string }): Promise<AutoReverseRecord | undefined> {
    try {
      if (!SHA.test(e.sha) || !SHA.test(e.base) || e.sha === e.base) return undefined;
      if (this.opts.available && !this.opts.available()) return undefined;
      const hash = this.opts.scriptHash?.();
      const key = [e.sha, e.base, hash].join("-");
      if (this.inFlight.has(key) || this.records().some(r => r.head === e.sha && r.base === e.base && (!hash || r.scriptHash === hash))) return undefined;
      this.inFlight.add(key);
      try {
        const { subjects, files } = await this.inspect(e.base, e.sha);
        const subject = fixSubject(subjects);
        if (!subject) return undefined;
        const result = await this.opts.run(e.sha, e.base);
        // 没跑成 / 没结论是基础设施问题：不记成证据，下次同一提交再登记时重试
        if (result.verdict === "error" || result.verdict === "inconclusive") { this.opts.log?.(`修复提交 ${e.sha.slice(0, 8)} 的反向验证没跑出结论：${result.reason.slice(0, 160)}`); return undefined; }
        const tests = files.filter(path => /\.test\.(?:ts|mjs)$/.test(path));
        if (result.head !== e.sha || result.base !== e.base || (hash && hash !== result.scriptHash) || (result.verdict === "proven"
          && (!validProof(result) || !tests.length || tests.length !== result.files.length
            || tests.some(path => !result.files.some(f => f.path === path))))) {
          this.opts.log?.("反向验证基线或目标测试不匹配，未计入证明：" + e.sha.slice(0, 8));
          return undefined;
        }
        const record: AutoReverseRecord = {
          base: e.base, scriptHash: result.scriptHash,
          at: (this.opts.now?.() ?? new Date()).toISOString(), sessionId: e.sessionId, head: e.sha, subject: subject.slice(0, 120),
          verdict: result.verdict, summary: reverseSummary(result).slice(0, 400), tests: tests.length
        };
        mkdirSync(dirname(this.opts.logFile), { recursive: true });
        appendFileSync(this.opts.logFile, `${JSON.stringify(record)}\n`);
        this.cache = undefined;
        this.opts.log?.(`修复提交 ${e.sha.slice(0, 8)}（${e.sessionId}）反向验证：${record.verdict}`);
        return record;
      } finally { this.inFlight.delete(key); }
    } catch (err) {
      this.opts.log?.(`修复提交的反向验证没做成：${(err as Error).message}`);
      return undefined;
    }
  }

  /** 全部记录（旧 → 新）；文件没变就用缓存。 */
  records(): AutoReverseRecord[] {
    let key = "missing";
    try { const st = statSync(this.opts.logFile); key = `${st.size}:${st.mtimeMs}`; } catch { return []; }
    if (this.cache?.key === key) return this.cache.records;
    let text = "";
    try { text = readFileSync(this.opts.logFile, "utf8"); } catch { return []; }
    if (text.length > TAIL_BYTES) text = text.slice(text.indexOf("\n", text.length - TAIL_BYTES) + 1);
    const records: AutoReverseRecord[] = [];
    for (const line of text.split("\n")) {
      if (!line) continue;
      try { const r = JSON.parse(line) as AutoReverseRecord; if (r && typeof r.sessionId === "string" && SHA.test(String(r.head)) && SHA.test(String(r.base)) && !!r.scriptHash && typeof r.verdict === "string") records.push(r); } catch { /* 写到一半的行：跳过 */ }
    }
    this.cache = { key, records };
    return records;
  }

  /** 这个会话最近一次的结论（研发记录详情用）。 */
  latestFor(sessionId: string): AutoReverseRecord | undefined {
    const all = this.records();
    for (let i = all.length - 1; i >= 0; i--) if (all[i]!.sessionId === sessionId) return all[i];
    return undefined;
  }

  /** 一段时间里的汇总：每个会话只算最近一次（修到通过为止算通过）。 */
  summary(sinceMs = 0): { changes: number; byVerdict: Partial<Record<ReverseVerdict, number>>; provenRate: number | null } {
    const latest = new Map<string, AutoReverseRecord>();
    for (const r of this.records()) if (Date.parse(r.at) >= sinceMs) latest.set(r.sessionId, r);
    const byVerdict: Partial<Record<ReverseVerdict, number>> = {};
    for (const r of latest.values()) byVerdict[r.verdict] = (byVerdict[r.verdict] ?? 0) + 1;
    const changes = latest.size;
    return { changes, byVerdict, provenRate: changes ? Math.round(((byVerdict.proven ?? 0) / changes) * 1000) / 1000 : null };
  }
}
