/**
 * 心愿挑战岛挂到「产物分享」上的扩展：分享页里的打卡 / 兑换 / 照片接口。
 * 挑战岛是可选应用，产物分享（基础）只认 ShareExtension 这个接口，不直接依赖这里。
 */
import type { ShareExtension } from "./share-routes.js";
import { mountChallengeRoutes } from "./challenge-routes.js";
import type { ChallengeIconService } from "./challenge-icon.js";
import type { ChallengePoemService } from "./challenge-poem.js";
import type { ChallengeStore } from "./challenge-store.js";

/** 心愿挑战岛是唯一允许「分享后继续写数据」的产物：打卡和照片要回到主人家的 Mac Mini。 */
export const CHALLENGE_SHARE_ARTIFACT = "challenge-island";

export function challengeShareExtension(deps: { store: ChallengeStore; poem?: ChallengePoemService; icon?: ChallengeIconService }): ShareExtension {
  return {
    artifactId: CHALLENGE_SHARE_ARTIFACT,
    mount(app, { base, authorize }) {
      mountChallengeRoutes(app, deps.store, {
        base: `${base}/challenge`,
        ...(deps.poem ? { poem: deps.poem } : {}),
        ...(deps.icon ? { icon: deps.icon } : {}),
        authorize
      });
    }
  };
}
