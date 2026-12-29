// 具名验证方案（profile）：请求里只能选名字，命令全部来自这里（受仓库评审），不接受请求携带命令。
// 字段：
//   heavy       重型（同一时刻只跑 1 个）；轻量最多并行 2 个
//   supersede   同 profile + target 下新版本到达时，取消仍未结束的旧版本
//   requeue     worker 重启时进程已丢失：自动重新入队一次
//   needsWorkspace  需要请求带 workspace，并且必须落在 worker 允许的根目录内
//   steps       [{ name, argv, timeoutMs }]
// step.argv 可以是数组，也可以是 (ctx) => 数组；ctx = { jobId, runDir, workspace }。
// app-basic（用户应用冒烟）在 V8 加入。
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

function pickFirstExisting(candidates) {
  for (const p of candidates) if (p && existsSync(p)) return p;
  return null;
}

/** 部署门禁（deploy-gate）参数构造：所有脚本与目录路径都由受审根目录推导，不接受请求传入任意路径。 */
export function buildDeployGateArgv(ctx) {
  const opts = ctx.job?.gateOptions ?? {};
  const runner = pickFirstExisting([
    ctx.root ? join(ctx.root, 'control', 'run-test-gate.mjs') : null,
    join(ctx.workspace, 'scripts', 'run-test-gate.mjs'),
    ctx.repoRoot ? join(ctx.repoRoot, 'scripts', 'run-test-gate.mjs') : null,
  ]);
  if (!runner) throw new Error('找不到测试门禁运行器 run-test-gate.mjs');
  const args = [
    'node', runner,
    '--repo', ctx.workspace,
    '--base', opts.base || 'unknown',
    '--cache-dir', join(ctx.root, 'test-gates'),
    '--restore-tracked',
    '--result-file', join(ctx.runDir, 'gate.result.json'),
  ];
  const controllerCandidates = opts.controller === 'control'
    ? [ctx.root ? join(ctx.root, 'control', 'deploy-gui.sh') : null]
    : opts.controller === 'repo'
      ? [ctx.repoRoot ? join(ctx.repoRoot, 'scripts', 'deploy-gui.sh') : null]
      : opts.controller === 'slot'
        ? [join(ctx.workspace, 'scripts', 'deploy-gui.sh')]
        : [ctx.root ? join(ctx.root, 'control', 'deploy-gui.sh') : null, ctx.repoRoot ? join(ctx.repoRoot, 'scripts', 'deploy-gui.sh') : null, join(ctx.workspace, 'scripts', 'deploy-gui.sh')];
  const controller = pickFirstExisting(controllerCandidates);
  if (controller) args.push('--controller', controller);
  if (Number.isInteger(opts.maxAgeSeconds)) args.push('--max-age-seconds', String(opts.maxAgeSeconds));
  if (opts.baselineSlot && ctx.root) {
    const baselineDir = join(ctx.root, 'slots', opts.baselineSlot);
    if (existsSync(baselineDir)) args.push('--baseline-dir', baselineDir);
  }
  if (opts.full) args.push('--full');
  return args;
}

/** 部署快车道：同一套门禁参数，加 --lane fast（不符合快车道时门禁以退出码 5 结束，桥接器改交 deploy-gate）。 */
export function buildDeployFastArgv(ctx) {
  return [...buildDeployGateArgv(ctx), '--lane', 'fast'];
}

export function buildDeployGateEnv(ctx) {
  const progressFile = ctx.job?.gateOptions?.progressFile;
  if (!progressFile || !ctx.root) return {};
  return { PI_AGENT_DEPLOY_PROGRESS: join(ctx.root, progressFile) };
}

export const PROFILES = {
  // 部署流程专用门禁：只能在 <root>/slots/blue 或 <root>/slots/green 里执行，由 verify-worker 统一接管。
  // 与 platform-gate 共用全机重型门禁锁与通过记录，并支持按线上基线槽位判定「线上同样红」（退出码 78）。
  'deploy-gate': {
    heavy: true, supersede: false, requeue: false, needsWorkspace: true, slotOnly: true, targets: ['repo'],
    steps: [{ name: 'gate', argv: buildDeployGateArgv, env: buildDeployGateEnv, timeoutMs: 60 * 60_000 }],
  },
  // 小改动快车道（docs/requirements/small-change-fast-lane）：只在改动全是纯样式 / 文档 / 测试 / 版本号时跑几十个文件。
  // 不占重型名额，自己一个独立名额池（pool）；部署锁本身保证同一时刻只有一个部署在跑。
  'deploy-fast': {
    heavy: false, pool: 'deploy-fast', poolSize: 1, supersede: false, requeue: false, needsWorkspace: true, slotOnly: true, targets: ['repo'],
    steps: [{ name: 'gate', argv: buildDeployFastArgv, env: buildDeployGateEnv, timeoutMs: 20 * 60_000 }],
  },
  // 包住现有测试门禁 scripts/run-test-gate.mjs：选测、通过记录复用、失败复跑、全机重型门禁锁都是它自己的。
  // 结果文件固定为 <运行目录>/gate.result.json（约定：<步骤名>.result.json），报告据此给出失败文件与门禁计数。
  // 超时 60 分钟：包含排队等全机锁的时间（部署门禁、夜间回归都可能占着）。
  'platform-gate': {
    heavy: true, supersede: false, requeue: false, needsWorkspace: true, targets: ['repo'],
    steps: [{ name: 'gate', argv: (ctx) => ['node', 'scripts/run-test-gate.mjs', '--result-file', join(ctx.runDir, 'gate.result.json')], timeoutMs: 60 * 60_000 }],
  },
  // 已登记的请求在前一批门禁期间预跑。共用轻量池，单任务只跑一段、一个 Vitest worker。
  'deploy-preview': {
    heavy: false, supersede: false, requeue: false, needsWorkspace: true, targets: ['repo'],
    steps: [{ name: 'preview', timeoutMs: 3 * 60_000, argv: ctx => {
      if (ctx.workspace !== ctx.repoRoot) throw Error('队列预检只接受主仓库中的登记提交');
      return ['node', fileURLToPath(new URL('./queue-preview.mjs', import.meta.url)), ctx.job.revision.id, join(ctx.runDir, 'snapshot')];
    } }],
  },
  // 会话结束后的后台预跑：按正式选测范围跑，只用重型名额的空档（正式部署一来就让行，见 worker.mjs）。
  // 退出码 75 = 让行 / 没跑完（已跑完的段已记录，Web 服务稍后再提交一次接着跑）；1 = 预检没过或确认了确定性失败。
  'platform-preflight': {
    heavy: true, supersede: false, requeue: false, needsWorkspace: true, targets: ['repo'],
    steps: [{ name: 'preflight', argv: ctx => ['node', join(ctx.repoRoot, 'scripts/deploy-preflight.mjs'), ctx.repoRoot, ctx.root, join(ctx.runDir,'snapshot')], timeoutMs: 20 * 60_000 }],
  },
  'platform-quick': {
    heavy: false, supersede: true, requeue: true, needsWorkspace: true, targets: ['repo'],
    steps: [{ name: 'typecheck', argv: ['npm', 'run', 'typecheck'], timeoutMs: 5 * 60_000 }],
  },
};
export const profileNames = (profiles = PROFILES) => Object.keys(profiles);
export const targetOkFor = (profiles = PROFILES) => (profile, target) => !!profiles[profile]?.targets?.includes(target);
export const policiesFor = (profiles = PROFILES) => Object.fromEntries(Object.entries(profiles).map(([n, p]) => [n, { requeue: !!p.requeue }]));
