import { describe, expect, it, vi } from "vitest";
import { PrivacyGuardEngine } from "@pi-agent/privacy-guard";
import { invokeStructured, privacyGuardedPort, schemaValidator, type ModelCall, type ModelInvocationPort, type RoleModelConfig } from "../src/index.js";

const cfg: RoleModelConfig = {
  role: "policyBookRead",
  provider: "deepseek",
  model: "deepseek-flash",
  promptVersion: "v1",
  schemaVersion: "v1",
  timeoutMs: 10_000,
  maxAttempts: 2
};

describe("privacyGuardedPort", () => {
  it("uses the strict profile for subscription instructions and posts", async () => {
    const engine = new PrivacyGuardEngine({ config: { enabled: true, defaultProfile: "balanced" } });
    const spy = vi.spyOn(engine, "anonymize");
    const port = privacyGuardedPort({ complete: async () => ({ text: "[]", durationMs: 1 }) }, engine);
    await port.complete({ ...cfg, role: "browserSubscription" }, { system: "校验条件", prompt: "示例帖子" });
    expect(spy).toHaveBeenCalledWith("示例帖子", expect.objectContaining({ profile: "strict", channel: "model_input" }));
  });

  it("anonymizes model input before upstream call and transparently restores structured JSON output", async () => {
    const engine = new PrivacyGuardEngine({
      config: {
        enabled: true,
        defaultProfile: "balanced",
        lexicon: [{ id: "n1", value: "张小明", entityType: "PERSON", label: "投保人" }]
      }
    });

    const seenCalls: ModelCall[] = [];
    const fakeUpstream: ModelInvocationPort = {
      async complete(_c, call) {
        seenCalls.push(call);
        // 上游只能看到占位符，按占位符回填 JSON
        return {
          text: JSON.stringify({
            holder: "⟪PII:PERSON:1⟫",
            idCard: "⟪PII:ID:1⟫",
            phone: "⟪PII:PHONE:1⟫",
            policyNo: "⟪PII:POLICY:1⟫"
          }),
          durationMs: 12
        };
      }
    };

    const guarded = privacyGuardedPort(fakeUpstream, engine);
    const validate = schemaValidator({
      type: "object",
      required: ["holder", "idCard", "phone", "policyNo"],
      properties: {
        holder: { type: "string" },
        idCard: { type: "string" },
        phone: { type: "string" },
        policyNo: { type: "string" }
      }
    });

    const sampleId = ["310101", "19900101", "1234"].join("");
    const samplePhone = ["139", "1234", "9876"].join("");
    const samplePolicy = ["PL2026", "00009988"].join("");
    const result = await invokeStructured<{ holder: string; idCard: string; phone: string; policyNo: string }>(
      guarded,
      cfg,
      {
        system: "提取保单关键信息",
        prompt: `投保人张小明，身份证 ${sampleId}，电话 ${samplePhone}，保单号 ${samplePolicy}`
      },
      validate
    );

    expect(result.ok).toBe(true);
    // 上游调用中完全不包含真实敏感信息
    expect(seenCalls).toHaveLength(1);
    expect(seenCalls[0].prompt).not.toContain("张小明");
    expect(seenCalls[0].prompt).not.toContain(sampleId);
    expect(seenCalls[0].prompt).not.toContain(samplePhone);
    expect(seenCalls[0].prompt).not.toContain(samplePolicy);
    // 调用方拿到完全无感还原后的业务 JSON
    expect(result.value).toEqual({
      holder: "张小明",
      idCard: sampleId,
      phone: samplePhone,
      policyNo: samplePolicy
    });
  });

  it("passes through untouched when privacy guard is disabled", async () => {
    const engine = new PrivacyGuardEngine({ config: { enabled: false } });
    let received = "";
    const port = privacyGuardedPort(
      {
        async complete(_c, call) {
          received = call.prompt;
          return { text: call.prompt, durationMs: 5 };
        }
      },
      engine
    );

    const samplePhone = ["139", "1234", "9876"].join("");
    const res = await port.complete(cfg, { system: "sys", prompt: `联系 ${samplePhone}` });
    expect(received).toBe(`联系 ${samplePhone}`);
    expect(res.text).toBe(`联系 ${samplePhone}`);
  });
});
