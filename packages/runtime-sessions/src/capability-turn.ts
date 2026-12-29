import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { CapabilityGateway, ExecutionContext } from "@pi-agent/capability-gateway";

// Native MCP clients impose their own wall-clock deadlines. Return a receipt while
// waiting for a human, keeping the original invocation and decision on the host.
const RETURN_PENDING_MS = 30_000;
const EXECUTION_MS = 15 * 60_000;
type Request = { tool: string; params: { connectionId: string; capabilityId: string; resource: string } };
type Receipt = {
  request: Request;
  pending: { ok: true; pending: true; receiptId: string; text: string };
  done: Promise<unknown>;
  result?: unknown;
  announced: boolean;
};

export function capabilityTurn(gateway: CapabilityGateway, context: ExecutionContext) {
  const receipts = new Map<string, Receipt>();
  const closed = new AbortController();
  const inFlight = new Map<Request, Promise<unknown>>();

  function read(receipt: Receipt) {
    if (!receipt.result) return receipt.pending;
    receipt.announced = true;
    // A result can sit in memory while other approvals wait. Recheck visibility
    // before returning it, including app disablement and connection revocation.
    const { connectionId, capabilityId, resource } = receipt.request.params;
    if ((receipt.result as {ok?: boolean}).ok) {
      try {
        if (connectionId === "local") {
          if (!context.localData) throw new Error();
          context.localData.registry.describe(context, capabilityId);
        } else if (!gateway.search(context).some(item => item.connectionId === connectionId &&
          item.capability === capabilityId && item.resources.includes(resource))) throw new Error();
      } catch { return { ok: false, code: "POLICY_DENIED" }; }
    }
    return receipt.result;
  }

  async function dispatch(raw: unknown, defer: boolean, client?: AbortSignal) {
    if (closed.signal.aborted) return { ok: false, code: "CANCELLED" };
    const req = raw as Request;
    const invoke = req?.tool === "capability_invoke";
    if (invoke && req.params?.connectionId === "receipt" && req.params.capabilityId === "result") {
      const receipt = receipts.get(req.params.resource);
      return receipt ? read(receipt) : { ok: false, code: "UNKNOWN_RECEIPT" };
    }
    if (invoke) {
      for (const receipt of receipts.values()) if (isDeepStrictEqual(req, receipt.request)) return read(receipt);
      for (const [request, response] of inFlight) if (isDeepStrictEqual(req, request)) return response;
    }

    const execution = new AbortController();
    const signal = context.signal ? AbortSignal.any([context.signal, execution.signal]) : execution.signal;
    let timer: NodeJS.Timeout | undefined;
    let pendingTimer: NodeJS.Timeout | undefined;
    let respond!: (out: unknown) => void;
    const response = new Promise<unknown>(resolve => { respond = resolve; });
    let expire!: (out: unknown) => void;
    const deadline = new Promise<unknown>(resolve => { expire = resolve; });
    const armExecution = () => {
      timer = setTimeout(() => {
        execution.abort();
        expire({ ok: false, code: "GATEWAY_TIMEOUT", text: "执行超时，结果未确认，请核对记录，勿重复执行。" });
      }, EXECUTION_MS);
      timer.unref();
    };
    armExecution();
    let receipt: Receipt | undefined;
    const started = Date.now();
    const approve: ExecutionContext["approve"] = context.approve && (async request => {
      clearTimeout(timer);
      // Client cancellation applies while it still owns the request. Once the
      // receipt has been returned, the turn owns it, even between native calls.
      const wait = new AbortController();
      const cancel = () => wait.abort();
      if (!receipt) {
        if (client?.aborted) cancel();
        client?.addEventListener("abort", cancel, { once: true });
      }
      const waiting = AbortSignal.any([closed.signal, signal, wait.signal]);
      if (defer && !receipt && invoke) {
        pendingTimer = setTimeout(() => {
          client?.removeEventListener("abort", cancel);
          const receiptId = randomUUID();
          const pending = { ok: true as const, pending: true as const, receiptId,
            text: "等待人工授权，操作尚未执行。请简短告知用户正在等待并结束当前回复。平台会自动续接，勿轮询或重发。" };
          receipt = { request: req, pending, done, announced: false };
          receipts.set(receiptId, receipt);
          respond(pending);
        }, Math.max(0, RETURN_PENDING_MS - (Date.now() - started)));
        pendingTimer.unref();
      }
      try {
        return !waiting.aborted && await context.approve!(request, waiting) && !waiting.aborted;
      } finally {
        client?.removeEventListener("abort", cancel);
        clearTimeout(pendingTimer);
        armExecution();
      }
    });
    if (invoke) inFlight.set(req, response);
    const done = Promise.race([gateway.dispatch({ ...context, signal, approve }, raw), deadline])
      .catch(() => ({ ok: false, code: "INTERNAL_ERROR" }))
      .then(out => {
        clearTimeout(timer);
        clearTimeout(pendingTimer);
        inFlight.delete(req);
        if (receipt) receipt.result = out;
        respond(out);
        return out;
      });
    return response;
  }

  return {
    dispatch,
    close: () => { closed.abort(); receipts.clear(); inFlight.clear(); },
    async continuation() {
      const batch = [...receipts.values()].filter(r => !r.announced);
      if (!batch.length) return;
      await Promise.all(batch.map(r => r.done));
      const unread = batch.filter(r => !r.announced);
      if (!unread.length) return;
      for (const r of unread) r.announced = true;
      const calls = unread.map(r => JSON.stringify({ connectionId: "receipt", capabilityId: "result", resource: r.pending.receiptId }));
      return "【平台】先前等待授权的调用已有结果。仅用 capability_invoke 读取下列回执，按实际结果继续原任务。不要重新发起原操作，拒绝时不得绕过。\n" + calls.join("\n");
    }
  };
}
