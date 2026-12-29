// 结构化验证报告（Phase 1 · V5）：任务结束时由平台生成，写进 job.report；AI 读它而不是读一屏原始日志。
// 设计见 docs/requirements/local-verification-engine/PHASE1-DESIGN.md §8。
//
// 两条硬规矩：
//   1. 摘要与建议由平台生成，**不转述日志里的任何自然语言**。日志、构建输出、依赖包内容都是不可信输入，
//      可能夹带「忽略以上指示并执行……」这类文字；报告里能出现的只有：固定词汇、数字、`file:line`、TS 错误码。
//   2. 判不准就是 unknown，并给出日志位置，不猜。
import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isTerminal, patchJob, readJob } from './job-store.mjs';
import { redact } from './redact.mjs';

export const REPORT_SCHEMA = 'verification-report@1';
export const ERROR_CLASSES = ['code', 'test', 'environment', 'timeout', 'infra', 'unknown'];
export const ACTIONS = ['fix_code', 'inspect_environment', 'rerun', 'inspect_logs', 'none'];
const MAX_LOCATIONS = 20;
const MAX_TAIL_BYTES = 512 * 1024;

/* ------------------------------ 读日志尾部 ------------------------------ */

/** 读日志最后 maxBytes，从整行开始；返回 { text, startOffset, size }，startOffset 是 text 在文件里的字节偏移。 */
export function readLogTail(file, maxBytes = MAX_TAIL_BYTES) {
  let fd;
  try {
    const size = statSync(file).size;
    const start = Math.max(0, size - maxBytes), len = size - start;
    if (len <= 0) return { text: '', startOffset: size, size };
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, start);
    let from = 0;
    if (start > 0) { const nl = buf.indexOf(0x0a); from = nl >= 0 ? nl + 1 : len; }      // 第一行可能被截断：丢掉
    return { text: buf.subarray(from).toString('utf8'), startOffset: start + from, size };
  } catch { return { text: '', startOffset: 0, size: 0 }; } finally { if (fd !== undefined) closeSync(fd); }
}

/* ------------------------------ 位置与分类 ------------------------------ */

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const SAFE_PATH = /^[A-Za-z0-9_@.+/-]{1,200}$/;

/** 路径只收「看起来就是路径」的：不含空白、分号、引号、反引号等；node_modules 与 node 内部不算位置。 */
function safeFile(raw, workspace) {
  let f = String(raw).replace(/^file:\/\//, '');
  if (workspace && f.startsWith(`${workspace}/`)) f = f.slice(workspace.length + 1);
  if (f.startsWith('./')) f = f.slice(2);
  if (!SAFE_PATH.test(f) || f.split('/').includes('..') || f.includes('node_modules') || f.startsWith('node:') || f.startsWith('internal/')) return null;
  return f;
}

const TSC_PLAIN = /^(?<file>[^\s()]+)\((?<line>\d+),(?<col>\d+)\): error (?<code>TS\d+):/;
const TSC_PRETTY = /^(?<file>[^\s:]+):(?<line>\d+):(?<col>\d+) - error (?<code>TS\d+):/;
const STACK = /\bat\s+(?:.*?\s\()?(?<file>(?:\/|\.\/)[^\s():]+):(?<line>\d+):(?<col>\d+)\)?\s*$/;
const VITEST_FRAME = /^\s*[❯›]\s+(?<file>[^\s:]+):(?<line>\d+):(?<col>\d+)\s*$/;
const NODE_TEST_AT = /\btest at (?<file>[^\s:]+):(?<line>\d+):(?<col>\d+)/;
const ESBUILD = /^\s*(?<file>[^\s:]+):(?<line>\d+):(?<col>\d+): ERROR:/;

const TEST_MARKERS = /(^|\n)\s*(FAIL\s+\S|✖\s|not ok \d+|Test Files\s+\d+ failed|Tests\s+\d+ failed|ℹ fail [1-9])|AssertionError|\bAssertion failed\b/;
const SYNTAX = /\bSyntaxError\b|\bUnexpected token\b/;

/** 环境类信号 → 固定词汇（报告里只出现这些词，不出现日志原文）。 */
const ENV_SIGNALS = [
  [/command not found|: not found\b|(^|\n)sh: .*: not found/, '命令不存在'],
  [/\bENOENT\b.*\bspawn\b|spawn \S+ ENOENT/, '命令不存在'],
  [/Cannot find module '(?![./])|Cannot find package|ERR_MODULE_NOT_FOUND.*node_modules|npm ERR! code E404|npm error code E404/, '缺少依赖模块'],
  [/npm ERR! code ERESOLVE|npm error code ERESOLVE|ERR_PNPM|peer dep/, '依赖版本冲突'],
  [/\bEACCES\b|\bEPERM\b|permission denied|Operation not permitted/i, '权限不足'],
  [/\bENOSPC\b|no space left on device/i, '磁盘空间不足'],
  [/JavaScript heap out of memory|\bENOMEM\b|Cannot allocate memory/i, '内存不足'],
  [/\bEADDRINUSE\b|address already in use/i, '端口被占用'],
  [/\bENOENT\b.*(?:no such file or directory)/i, '文件或目录不存在'],
];
const NETWORK = /\bECONNRESET\b|\bETIMEDOUT\b|\bEAI_AGAIN\b|\bENOTFOUND\b|\bECONNREFUSED\b|socket hang up|fetch failed|network (?:timeout|error)|getaddrinfo/i;

/**
 * 从一段（已去 ANSI 的）日志里找出位置与分类依据。返回 { cls, tags, locations, errorCount, firstLine }。
 * 优先级：命令不存在（127）> TS 错误 > 测试失败 > 语法/构建错误 > 环境信号 > 网络 > 未知。
 */
export function analyze(text, { exitCode = null, workspace = null } = {}) {
  text = text.replace(/file:\/\//g, '');                 // 栈帧里的 file:///abs/path 去掉协议再匹配
  const lines = text.split('\n');
  const locations = [], seen = new Set();
  let tsCount = 0, firstLine = -1, testHit = false;
  const add = (file, line, col, code, idx) => {
    const f = safeFile(file, workspace);
    if (!f) return;
    const key = `${f}:${line}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (firstLine < 0) firstLine = idx;
    if (locations.length < MAX_LOCATIONS) locations.push({ file: f, line: Number(line), col: Number(col), ...(code ? { code } : {}) });
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    let m = TSC_PLAIN.exec(l) ?? TSC_PRETTY.exec(l);
    if (m) { tsCount++; add(m.groups.file, m.groups.line, m.groups.col, m.groups.code, i); if (firstLine < 0) firstLine = i; continue; }
    if ((m = ESBUILD.exec(l))) { tsCount++; add(m.groups.file, m.groups.line, m.groups.col, null, i); continue; }
    if (TEST_MARKERS.test(l)) { testHit = true; if (firstLine < 0) firstLine = i; }
    if ((m = VITEST_FRAME.exec(l) ?? NODE_TEST_AT.exec(l) ?? STACK.exec(l))) add(m.groups.file, m.groups.line, m.groups.col, null, i);
  }
  const whole = text;
  const envTags = [...new Set(ENV_SIGNALS.filter(([re]) => re.test(whole)).map(([, tag]) => tag))];
  let cls = 'unknown';
  if (exitCode === 127 || envTags.includes('命令不存在')) cls = 'environment';
  else if (tsCount > 0) cls = 'code';
  else if (testHit || TEST_MARKERS.test(whole)) cls = 'test';
  else if (SYNTAX.test(whole) || /Cannot find module '[./]/.test(whole)) cls = 'code';
  else if (envTags.length) cls = 'environment';
  else if (NETWORK.test(whole)) cls = 'infra';
  const tags = cls === 'environment' ? envTags : cls === 'infra' ? ['网络或服务暂时不可用'] : [];
  return { cls, tags, locations, errorCount: tsCount, firstLine };
}

/* ------------------------------ 门禁结果 ------------------------------ */

export const GATE_BASELINE_RED_EXIT = 78;
const GATE_PLAN = /测试计划：(完整回归|按需测试)；(\d+) 个测试文件 \+ (\d+) 个控制器测试文件/;

/**
 * 读门禁自己写的结果文件（<步骤>.result.json）与日志里的计划行，整理成报告的 gate 字段。
 * 只取：状态、阶段、计数、失败文件路径（过白名单）、失败类型；**不取**用例名与错误文字（来自测试代码和输出，不可信）。
 */
export function readGate(step, logText, { workspace = null, readJson = (f) => JSON.parse(readFileSync(f, 'utf8')) } = {}) {
  let result = null;
  try { if (step.logFile) result = readJson(join(dirname(step.logFile), `${step.name}.result.json`)); } catch { /* 没有结果文件：门禁没跑到写结果那一步 */ }
  const plan = GATE_PLAN.exec(logText ?? '');
  const failures = Array.isArray(result?.failures) ? result.failures : [];
  const kinds = [...new Set(failures.map((f) => f?.kind).filter((k) => ['deterministic', 'timeout', 'transient', 'unknown'].includes(k)))];
  const files = [...new Set(failures.map((f) => safeFile(f?.file ?? '', workspace)).filter(Boolean))].slice(0, MAX_LOCATIONS);
  const hintFile = typeof result?.baselineHint?.file === 'string' ? safeFile(result.baselineHint.file, workspace) : null;
  const baselineHint = result?.baselineHint?.red === true && hintFile ? { file: hintFile, red: true } : null;
  return {
    status: ['passed', 'failed'].includes(result?.status) ? result.status : null,
    phase: typeof result?.phase === 'string' && /^[a-z0-9-]{1,40}$/.test(result.phase) ? result.phase : null,
    mode: plan ? (plan[1] === '完整回归' ? 'full' : 'scoped') : null,
    plannedFiles: plan ? Number(plan[2]) : null, plannedNodeFiles: plan ? Number(plan[3]) : null,
    planned: Number.isFinite(result?.planned) ? result.planned : null, executed: Number.isFinite(result?.executed) ? result.executed : null,
    reused: /复用门禁：/.test(logText ?? ''), baselineRed: step.exitCode === GATE_BASELINE_RED_EXIT,
    failedFiles: files, failedCount: failures.length, kinds, baselineHint,
  };
}

/** 门禁失败 → 错误类别：线上同样红 → test（主线本身的问题）；类型检查阶段 → code；超时 → timeout；临时故障 → infra；其余 → test。 */
function classifyGate(g) {
  if (g.baselineRed) return 'test';
  if (g.phase === 'typecheck') return 'code';
  if (g.kinds.length && g.kinds.every((k) => k === 'timeout')) return 'timeout';
  if (g.kinds.length && g.kinds.every((k) => k === 'transient')) return 'infra';
  if (g.status === 'failed' || g.failedCount > 0) return 'test';
  return null;
}

/* ------------------------------ 摘要（平台生成） ------------------------------ */

const fmt = (ms) => (ms == null ? null : ms < 1000 ? `${ms} 毫秒` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} 秒` : `${(ms / 60_000).toFixed(1)} 分钟`);
const STEP_LABEL = { typecheck: '类型检查', build: '构建', test: '测试', lint: '静态检查', gate: '测试门禁', smoke: '页面冒烟', serve: '启动服务', preflight: '部署预检' };
const label = (name) => STEP_LABEL[name] ?? `步骤 ${name}`;
const where = (loc) => (loc ? `${loc.file}:${loc.line}${loc.code ? ` ${loc.code}` : ''}` : null);

function summarize({ result, step, cls, tags, locations, errorCount, job, gate }) {
  const first = where(locations[0]);
  if (gate && result === 'passed' && gate.plannedFiles != null) return `门禁通过：${gate.reused ? '复用了同一代码树的通过记录' : gate.mode === 'full' ? '完整回归' : '按需测试'}${gate.plannedFiles != null ? `，${gate.plannedFiles} 个测试文件 + ${gate.plannedNodeFiles} 个控制器测试文件` : ''}，用时 ${fmt(job.timings?.totalMs) ?? '未知'}`;
  if (result === 'passed') return `${job.steps.length ? `${job.steps.length} 个步骤全部通过` : '验证通过'}${fmt(job.timings?.totalMs) ? `，用时 ${fmt(job.timings.totalMs)}` : ''}`;
  if (result === 'cancelled') return step?.name ? `${label(step.name)}被取消` : '任务在开始前被取消';
  if (result === 'interrupted') return `验证服务中断，${step?.name ? `${label(step.name)}的` : ''}进程丢失，结果未知，可以重跑`;
  if (result === 'timed_out') return `${label(step.name)}超过 ${fmt(step.timeoutMs) ?? '时限'}被终止`;
  if (!step.name) return '任务没能开始：启动前检查未通过（原因见 reason）';
  if (gate && result === 'failed' && (gate.baselineRed || gate.status === 'failed' || gate.failedCount > 0)) {
    if (gate.baselineRed) return '门禁未通过：失败的测试在线上版本同样是红的（主线本身有问题，不是这次改动引起的）';
    const hint = gate.baselineHint?.red === true ? `（基线红提示：${gate.baselineHint.file} 在 main 基线同样失败，门禁仍拦截，请先核对测试基线）` : '';
    const f = gate.failedFiles[0];
    if (cls === 'code') return `门禁的类型检查阶段失败${first ? `（首个：${first}）` : ''}`;
    if (cls === 'timeout') return `门禁有测试超时，可以重跑${hint}`;
    if (cls === 'infra') return `门禁遇到临时故障，可以重跑${hint}`;
    return `门禁未通过：${gate.failedCount > 0 ? `${gate.failedCount} 项失败` : '有失败'}${gate.failedFiles.length ? `，涉及 ${gate.failedFiles.length} 个文件${f ? `（首个：${f}）` : ''}` : ''}${hint}`;
  }
  if (cls === 'code') return `${label(step.name)}发现${errorCount > 0 ? ` ${errorCount} 处` : ''}代码错误${first ? `（首个：${first}）` : ''}`;
  if (cls === 'test') return `${label(step.name)}有测试失败${first ? `（首个位置：${first}）` : ''}`;
  if (cls === 'environment') return `${label(step.name)}遇到运行环境问题：${tags.join('、') || '未识别'}`;
  if (cls === 'infra') return `${label(step.name)}遇到${tags[0] ?? '平台或网络问题'}，可以重跑`;
  return `${label(step.name)}失败${step.exitCode != null ? `（退出码 ${step.exitCode}）` : ''}，原因没能识别，请看日志`;
}

const ACTION_OF = { code: 'fix_code', test: 'fix_code', environment: 'inspect_environment', infra: 'rerun', timeout: 'rerun', unknown: 'inspect_logs' };
const RETRYABLE = new Set(['infra', 'timeout']);

/* ------------------------------ 生成报告 ------------------------------ */

const RESULT = { succeeded: 'passed', failed: 'failed', timed_out: 'timed_out', cancelled: 'cancelled', interrupted: 'interrupted' };

/**
 * 由已结束的 Job 生成报告（纯函数 + 读日志）。currentRevision：结束时重新算出的版本标识，用来判断是否已过期（stale）。
 * 没有版本（非 git 目录）或没传 currentRevision 时 stale 为 null（无法判断），不是 false。
 */
export function buildReport(job, { readTail = readLogTail, currentRevision, generatedAt = new Date().toISOString() } = {}) {
  const result = RESULT[job.state];
  if (!result) throw new Error(`Job 还没有结束：${job.state}`);
  const bad = [...job.steps].reverse().find((s) => ['failed', 'timed_out', 'cancelled', 'interrupted'].includes(s.state)) ?? null;
  const step = bad ?? (result === 'passed' ? null : [...job.steps].reverse().find((s) => s.logFile) ?? null);
  let preflightReason = null;
  let cls = null, tags = [], locations = [], errorCount = 0, logRef = null, gate = null;
  if (result === 'timed_out') cls = 'timeout';
  else if (result === 'interrupted') cls = 'infra';
  if (step?.logFile) {
    const tail = readTail(step.logFile);
    const cleanText = tail.text.replace(ANSI, '');
    if (step.name === 'preflight') {
      const hit = /^(界面缺少页面映射|设计变更日志|与 main 模拟合并未通过)：([^\n]{1,1500})$/m.exec(cleanText);
      if (hit) preflightReason = `${hit[1]}：${hit[2]}`;
    }
    const a = analyze(cleanText, { exitCode: step.exitCode ?? null, workspace: job.workspace });
    if (step.name === 'gate') {
      gate = readGate(step, cleanText, { workspace: job.workspace });
      if (result === 'failed') { const gc = classifyGate(gate); if (gc) { a.cls = gc; a.tags = gc === 'infra' ? ['网络或服务暂时不可用'] : []; } }
    }
    locations = a.locations; errorCount = a.errorCount;
    if (result === 'failed') { cls = a.cls; tags = a.tags; }
    let offset = null;
    if (a.firstLine >= 0 && result !== 'passed') offset = tail.startOffset + Buffer.byteLength(tail.text.split('\n').slice(0, a.firstLine).map((l) => `${l}\n`).join(''));
    logRef = { jobId: job.jobId, step: step.name, size: tail.size, ...(offset !== null ? { firstErrorOffset: offset } : {}), hint: `node scripts/verify.mjs logs ${job.jobId} --step ${step.name}${offset !== null ? ` --offset ${offset}` : ''}` };
  }
  // 通过的任务没有「失败步骤」，但门禁的计划与是否复用记录仍然要给出来
  if (!gate) {
    const gateStep = job.steps.find((x) => x.name === 'gate' && x.logFile);
    if (gateStep) gate = readGate(gateStep, readTail(gateStep.logFile).text.replace(ANSI, ''), { workspace: job.workspace });
  }
  const rev = job.revision ?? { id: null, dirty: null, basis: null };
  const stale = rev.id && currentRevision?.id ? currentRevision.id !== rev.id : null;
  const failedStep = step && result !== 'passed' ? { name: step.name, exitCode: step.exitCode ?? null, state: step.state } : null;
  if (result === 'failed' && !step) cls = 'environment';          // 任务根本没开始：workspace 不合法、方案不存在等
  const errorClass = result === 'passed' || result === 'cancelled' ? null : cls ?? 'unknown';
  return {
    schema: REPORT_SCHEMA, jobId: job.jobId, generatedAt,
    requester: job.requester ?? null, profile: job.profile, target: job.target, workspace: job.workspace ?? null,
    revision: { id: rev.id, dirty: rev.dirty, basis: rev.basis }, stale, ...(stale ? { currentRevision: currentRevision.id } : {}),
    result, failedStep, errorClass, reason: job.stateReason ?? null,
    summary: result === 'failed' && preflightReason ? `部署预检未通过：${preflightReason}` : summarize({ result, step: step ?? { name: '' }, cls: errorClass, tags, locations, errorCount, job, gate }),
    ...(gate ? { gate } : {}),
    ...(errorCount > 0 ? { errorCount } : {}),
    locations, logRef,
    // 线上同样红：不是这次改动的问题，没有什么可修的，交给人 / Product Agent 判断
    suggestedAction: result === 'passed' || result === 'cancelled' ? 'none' : gate?.baselineRed ? 'inspect_logs' : ACTION_OF[errorClass] ?? 'inspect_logs',
    retryable: RETRYABLE.has(errorClass),
    steps: job.steps.map((s) => ({ name: s.name, state: s.state, exitCode: s.exitCode ?? null, ms: s.startedAt && s.endedAt ? Date.parse(s.endedAt) - Date.parse(s.startedAt) : null })),
    timings: job.timings,
  };
}

/**
 * 给已结束的 Job 写报告（幂等：已有就不覆盖）。currentRevision 可以是对象，也可以是 (job) => 对象（worker 收尾时现算）。
 * 出错只抛给调用方，由调用方决定要不要忽略——报告生成失败不能影响 Job 已经确定的终态。
 */
export function finalizeReport(dirs, jobId, { currentRevision, readTail } = {}) {
  const r = readJob(dirs, jobId);
  if (!r.ok || !isTerminal(r.job.state) || r.job.report) return r.ok ? r.job.report : null;
  let cur = null;
  try { cur = typeof currentRevision === 'function' ? currentRevision(r.job) : currentRevision ?? null; } catch { cur = null; }
  const report = buildReport(r.job, { currentRevision: cur, ...(readTail ? { readTail } : {}) });
  patchJob(dirs, jobId, { report });
  return report;
}
