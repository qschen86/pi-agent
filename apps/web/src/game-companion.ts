// 公开版空桩：该应用不在公开版里（见 apps/web/src/app-manifest.mjs）。
export class GameCompanionError { constructor(..._args: unknown[]){} declare message: string; declare code: string; declare status: 400; }
export class GameCompanionService { constructor(..._args: unknown[]){} async chat(..._args: unknown[]): Promise<never> { throw Error("Unavailable") } }
export const GAME_COMPANION_CONFIG=undefined,GAME_COMPANION_MEMORY_CONFIG=undefined,COMPANION_PONIES=undefined;
