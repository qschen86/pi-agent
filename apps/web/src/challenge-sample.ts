/**
 * 心愿挑战岛的试玩账本（需求 v4.35 A5，产物库「示例作品」）：
 * 同一套挑战岛路由挂在 `/samples/challenge-island/api` 上，背后是系统临时目录里的一份虚构账本，每次打开试玩页都重置。
 * 不碰实例数据目录，也不调用模型（写诗、配图标不可用，页面自己有兜底）。
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Hono } from "hono";
import { appData } from "./app-data.js";
import { mountChallengeRoutes } from "./challenge-routes.js";
import { beijingWeekOf, ChallengeStore, type ChallengeState } from "./challenge-store.js";
import { beijingDateKey } from "./platform-time.js";

export const SAMPLE_CHALLENGE_API = "/samples/challenge-island/api";

/** 虚构的一家人：小满，三个每日目标、一个每周目标、两个心愿；今天已经完成两项，之前几天攒了些星星。 */
export function sampleChallengeState(now: Date = new Date()): ChallengeState {
  const at = now.toISOString();
  const day = (offset: number) => new Date(now.getTime() - offset * 86_400_000);
  const child = { id: "sample-child-xiaoman", name: "小满", emoji: "🦊", color: "#6ec6ff", active: true, createdAt: at, updatedAt: at };
  const goal = (id: string, title: string, emoji: string, period: "daily" | "weekly", points: number, bonus: number, target: number) =>
    ({ id, childId: child.id, title, emoji, period, points, bonus, target, photoRequired: false, active: true, createdAt: at, updatedAt: at });
  const goals = [
    goal("sample-goal-read", "读书 20 分钟", "📖", "daily", 2, 0, 1),
    goal("sample-goal-math", "口算一页", "🧮", "daily", 2, 0, 1),
    goal("sample-goal-bag", "自己整理书包", "🎒", "daily", 1, 0, 1),
    goal("sample-goal-run", "跳绳 3 次", "🏃", "weekly", 2, 3, 3),
  ];
  const gift = (id: string, name: string, emoji: string, cost: number) => ({ id, name, emoji, cost, stock: null, active: true, createdAt: at, updatedAt: at });
  const checkins: ChallengeState["checkins"] = [];
  const checkin = (goalId: string, offset: number, points: number) => {
    const moment = day(offset);
    checkins.push({ id: `sample-checkin-${goalId}-${offset}`, childId: child.id, goalId, dayKey: beijingDateKey(moment), weekKey: beijingWeekOf(moment).key, at: moment.toISOString(), points, bonus: 0 });
  };
  for (const offset of [1, 2, 3]) { checkin("sample-goal-read", offset, 2); checkin("sample-goal-math", offset, 2); }
  checkin("sample-goal-read", 0, 2);
  checkin("sample-goal-bag", 0, 1);
  return {
    schema: 1,
    children: [child],
    goals,
    gifts: [gift("sample-gift-park", "周末去公园", "🌳", 20), gift("sample-gift-book", "一本新绘本", "📚", 30)],
    checkins,
    redemptions: [],
    penalties: [],
    penaltyLogs: [],
    photos: {},
    appliedOps: [],
  };
}

/** 心愿挑战岛的试玩账本：放在系统临时目录，进程退出或重置时整份删掉。 */
export class ChallengeSample {
  private root: string | null = null;
  private store: ChallengeStore | null = null;

  constructor(private readonly now: () => Date = () => new Date()) {}

  /** 换一份全新的虚构账本（每次打开试玩页调用）。 */
  reset(): ChallengeStore {
    this.dispose();
    const root = mkdtempSync(join(tmpdir(), "heji-sample-"));
    const file = appData(root, "challenge").path("challenge", "state.json");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(sampleChallengeState(this.now())));
    this.root = root;
    this.store = new ChallengeStore(root, this.now);
    return this.store;
  }

  current(): ChallengeStore { return this.store ?? this.reset(); }

  dispose(): void {
    if (this.root) rmSync(this.root, { recursive: true, force: true });
    this.root = null;
    this.store = null;
  }

  /** 把挑战岛路由挂到试玩前缀上；每次请求都转给当前这份账本。 */
  mount(app: Hono): void {
    const delegate = new Proxy({} as ChallengeStore, {
      get: (_target, key) => {
        const store = this.current() as unknown as Record<PropertyKey, unknown>;
        const value = store[key];
        return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(store) : value;
      },
    });
    mountChallengeRoutes(app, delegate, { base: SAMPLE_CHALLENGE_API });
  }
}
