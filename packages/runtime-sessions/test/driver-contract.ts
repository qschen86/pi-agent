import { expect } from "vitest";
import type { TurnHandle } from "../src/driver.js";
import { INTEGRATIONS, type ActiveRuntime } from "../src/platform-capabilities.js";

// 每个真实驱动接自己的协议夹具。宿主收到用户停止请求后才把 interrupted 归为 cancelled。
export async function checkDriverStop(kind: ActiveRuntime, turn: TurnHandle) {
  expect(typeof turn.steer === "function", kind).toBe(INTEGRATIONS[kind].steer);
  await turn.interrupt();
  const result = await turn.done;
  expect(result.status, kind).toBe(INTEGRATIONS[kind].transport === "acp-stdio" ? "cancelled" : "interrupted");
  if (result.status === "cancelled") expect(result.terminalObserved, kind).toBe(true);
  return result;
}
