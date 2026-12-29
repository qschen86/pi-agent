/**
 * 反向验证（docs/requirements/development-harness §P0-2）的宿主侧服务：
 * 修复提交带的回归测试，要在旧实现上因预期原因失败、在新实现上通过。
 *
 * - 由平台自己跑（不是修复会话自报）：脚本取部署出来的这份代码里的 scripts/reverse-verify.mjs，
 *   读主仓库的 git 对象库导出旧 / 新两棵代码树，在临时目录里跑测试，不碰会话的 worktree。
 * - 证据落盘：<诊断目录>/reverse-check/<head>-<base 或 parent>-<脚本哈希>.json。同一提交 + 同一基线 + 同一版本的脚本只跑一次；
 *   脚本一改（判定口径变了）旧证据自动不再命中，重新跑。
 * - 一次只跑一个（vitest 会起多个进程），其余排队；进程重启后在跑的丢了，下次请求再跑。
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type ReverseVerdict = "proven" | "weak" | "not_detected" | "head_failed" | "no_tests" | "inconclusive" | "error";

export interface ReverseFileOutcome { outcome: "passed" | "assertion" | "missing_interface" | "error"; failures?: string[] }
export interface ReverseCheckResult {
  schema: "reverse-verify@1";
  version: string;
  scriptHash: string;
  verdict: ReverseVerdict;
  reason: string;
  head: string | null;
  base: string | null;
  baseBasis: "given" | "merge-base" | "parent" | null;
  startedAt: string;
  endedAt: string | null;
  changedFiles: string[];
  /** 只列新增和修改的测试，完整保留，不受 changedFiles 的显示上限影响。 */
  targetFiles?: string[];
  files: Array<{ path: string; runner: "vitest" | "node"; base: ReverseFileOutcome; head: ReverseFileOutcome;
    targets?: Array<{ name: string; line: number; base: "passed" | "assertion"; head: "passed" }> }>;
  commands: Array<{ tree: "base" | "head"; argv: string[]; exitCode: number | null; timedOut: boolean; startedAt: string; endedAt: string; durationMs: number }>;
}

/** 即使脚本自报 proven，也必须有同一目标用例的两侧证据。 */
export function validProof(r: ReverseCheckResult): boolean {
  if (!Array.isArray(r.targetFiles) || !Array.isArray(r.files) || r.targetFiles.length !== r.files.length) return false;
  const expected = new Set(r.targetFiles);
  return r.files.every(f => expected.delete(f.path) && f.head.outcome === "passed"
    && Array.isArray(f.targets) && f.targets.length > 0
    && f.targets.every(t => t.name && Number.isInteger(t.line) && t.line > 0 && t.head === "passed" && (t.base === "assertion" || t.base === "passed"))
    && f.base.outcome === (f.targets.some(t => t.base === "assertion") ? "assertion" : "passed"))
    && r.files.some(f => f.base.outcome === "assertion");
}

export type ReverseCheckState = { state: "pending" } | { state: "done"; result: ReverseCheckResult };

export const VERDICT_LABEL: Record<ReverseVerdict, string> = {
  proven: "通过（测试在旧实现上失败、新实现上通过）",
  weak: "弱证据（旧实现上失败只因缺少被测接口）",
  not_detected: "没通过（测试在旧实现上也通过，没抓到这个问题）",
  head_failed: "没通过（测试在新实现上失败）",
  no_tests: "没做成（改动里没有测试）",
  inconclusive: "没有结论（测试没跑出结果）",
  error: "没跑成"
};

/** 这些结论说明「测试证明不了修复」：自愈不自动上线，交人决定。没跑成 / 没结论是基础设施问题，不拦。 */
export const BLOCKING_VERDICTS: ReadonlySet<ReverseVerdict> = new Set(["not_detected", "head_failed"]);

/** 给人看的一句话：结论 + 原因（截短）。 */
export function reverseSummary(r: Pick<ReverseCheckResult, "verdict" | "reason" | "base" | "baseBasis">): string {
  const reason = r.reason.length > 200 ? `${r.reason.slice(0, 200)}…` : r.reason;
  const base = r.base ? `；旧实现取 ${r.base.slice(0, 8)}（${r.baseBasis === "merge-base" ? "与 main 的分叉点" : r.baseBasis === "parent" ? "父提交" : "指定"}）` : "";
  return `反向验证${VERDICT_LABEL[r.verdict]}：${reason}${base}`;
}

export interface ReverseCheckOptions {
  /** 主仓库（git 对象库所在）：会话 worktree 的提交都在它的公共目录里 */
  repoRoot: string;
  /** 证据目录 */
  evidenceDir: string;
  /** 脚本与依赖目录：默认取这份代码自己的（部署槽位 / 仓库根） */
  script?: string;
  depsDir?: string;
  timeoutMs?: number;
  /** 测试注入：替换子进程执行 */
  exec?: (args: string[], resultFile: string) => Promise<void>;
  log?: (m: string) => void;
}

const SHA = /^[a-f0-9]{40}$/;
const PERSISTED: ReadonlySet<ReverseVerdict> = new Set(["proven", "weak", "not_detected", "head_failed", "no_tests"]);
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

export class ReverseCheckService {
  private readonly script: string;
  private readonly depsDir: string;
  private readonly running = new Map<string, Promise<ReverseCheckResult>>();
  /** 没落盘的结论（没跑成 / 没结论）：本进程内记住，避免对账每轮都重跑；重启后会再试一次 */
  private readonly memo = new Map<string, ReverseCheckResult>();
  private chain: Promise<unknown> = Promise.resolve();
  private scriptHashCache: { at: number; hash: string } | undefined;

  constructor(private readonly opts: ReverseCheckOptions) {
    this.script = opts.script ?? join(ROOT, "scripts", "reverse-verify.mjs");
    this.depsDir = opts.depsDir ?? ROOT;
  }

  available(): boolean { return existsSync(this.script); }

  /** 证据键用脚本内容哈希：判定口径一变，旧证据不再命中 */
  scriptHash(): string {
    const now = Date.now();
    if (this.scriptHashCache && now - this.scriptHashCache.at < 60_000) return this.scriptHashCache.hash;
    let hash = "missing";
    try { hash = createHash("sha256").update(readFileSync(this.script)).digest("hex").slice(0, 16); } catch { /* 脚本不在：available() 会拦 */ }
    this.scriptHashCache = { at: now, hash };
    return hash;
  }

  private key(head: string, base?: string): string { return [head, base ?? "parent", this.scriptHash()].join("-"); }
  private file(key: string): string { return join(this.opts.evidenceDir, key + ".json"); }

  /** 只读：已有的证据（没有就 undefined） */
  peek(head: string, base?: string): ReverseCheckResult | undefined {
    if (!SHA.test(head) || (base !== undefined && !SHA.test(base))) return undefined;
    const key = this.key(head, base);
    const memo = this.memo.get(key);
    if (memo) return memo;
    try {
      const r = JSON.parse(readFileSync(this.file(key), "utf8")) as ReverseCheckResult;
      return this.matches(r, head, base) && PERSISTED.has(r.verdict) ? r : undefined;
    } catch { return undefined; }
  }

  private matches(r: ReverseCheckResult, head: string, base?: string): boolean {
    return r?.schema === "reverse-verify@1" && r.head === head && r.scriptHash === this.scriptHash()
      && !!r.base && SHA.test(r.base) && (base ? r.base === base : r.baseBasis === "parent")
      && (r.verdict !== "proven" || validProof(r));
  }

  /** 非阻塞：有证据就给结果，没有就开始跑（已在跑不重复）并返回 pending */
  request(head: string, base?: string): ReverseCheckState {
    const done = this.peek(head, base);
    if (done) return { state: "done", result: done };
    void this.run(head, base).catch((e) => this.opts.log?.(`反向验证 ${head.slice(0, 8)} 失败：${(e as Error).message}`));
    return { state: "pending" };
  }

  /** 跑一次（同一提交并发请求共用一次；已有证据直接返回） */
  run(head: string, base?: string): Promise<ReverseCheckResult> {
    if (base !== undefined && !SHA.test(base)) return Promise.reject(new Error("基线不是完整的提交哈希"));
    if (!SHA.test(head)) return Promise.reject(new Error(`不是完整的提交哈希：${head}`));
    const done = this.peek(head, base);
    if (done) return Promise.resolve(done);
    const key = this.key(head, base);
    const existing = this.running.get(key);
    if (existing) return existing;
    const job = this.chain.then(() => this.execute(head, key, base));
    this.chain = job.catch(() => undefined);
    const tracked = job.finally(() => this.running.delete(key));
    this.running.set(key, tracked);
    return tracked;
  }

  private async execute(head: string, key: string, base?: string): Promise<ReverseCheckResult> {
    const already = this.peek(head, base);
    if (already) return already;
    const startedAt = new Date().toISOString();
    if (!this.available()) return this.save(key, failure(head, startedAt, `平台代码里没有反向验证脚本（${this.script}）`));
    mkdirSync(this.opts.evidenceDir, { recursive: true });
    const resultFile = join(this.opts.evidenceDir, `.${head}-${process.pid}-${Date.now()}.tmp.json`);
    const args = [this.script, "--repo", this.opts.repoRoot, "--head", head, "--deps", this.depsDir, "--result-file", resultFile, "--json",
      ...(base ? ["--base", base] : []),
      ...(this.opts.timeoutMs ? ["--timeout-ms", String(this.opts.timeoutMs)] : [])];
    this.opts.log?.(`反向验证开始：${head.slice(0, 8)}`);
    try {
      await (this.opts.exec ?? execScript)(args, resultFile);
      const r = JSON.parse(readFileSync(resultFile, "utf8")) as ReverseCheckResult;
      if (r?.verdict === "error") throw new Error(r.reason);
      if (!this.matches(r, head, base)) throw new Error("验证报告与提交、基线、脚本或目标用例不符");
      this.opts.log?.(`反向验证结束：${head.slice(0, 8)} → ${r.verdict}`);
      return this.save(key, r);
    } catch (e) {
      return this.save(key, failure(head, startedAt, `反向验证没跑出结果：${(e as Error).message}`));
    } finally {
      rmSync(resultFile, { force: true });
    }
  }

  private save(key: string, r: ReverseCheckResult): ReverseCheckResult {
    // 没跑成 / 没结论（超时、脚本不在、进程崩了）不落盘：只在本进程记住，重启后重试，不把基础设施问题固化成证据
    if (!PERSISTED.has(r.verdict)) { this.memo.set(key, r); return r; }
    try {
      mkdirSync(dirname(this.file(key)), { recursive: true });
      const tmp = `${this.file(key)}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(r, null, 1));
      renameSync(tmp, this.file(key));
    } catch (e) { this.opts.log?.(`反向验证证据写不进去：${(e as Error).message}`); }
    return r;
  }
}

function failure(head: string, startedAt: string, reason: string): ReverseCheckResult {
  return { schema: "reverse-verify@1", version: "0", scriptHash: "", verdict: "error", reason, head: null, base: null, baseBasis: null, startedAt, endedAt: new Date().toISOString(), changedFiles: [], files: [], commands: [] };
}

/** 退出码 0 / 1 / 2 / 3 都是正常结论（看结果文件）；只有没写出结果文件才算失败 */
function execScript(args: string[], resultFile: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d) => { err = (err + String(d)).slice(-2000); });
    child.on("error", reject);
    child.on("close", (code) => existsSync(resultFile) ? resolve() : reject(new Error(`退出码 ${code}：${err.trim().split("\n").at(-1) ?? ""}`)));
  });
}
