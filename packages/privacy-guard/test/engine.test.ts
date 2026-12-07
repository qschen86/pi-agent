import { describe, expect, it } from "vitest";
import {
  isValidBankCard,
  isValidCnIdCard,
  isValidCnMobile,
  isValidCnSocialCreditCode,
  maskPreview,
  normalizeFullWidth,
  PrivacyGuardEngine
} from "../src/index.js";

/** 按 GB 32100-2015 合成合法的 18 位测试信用代码 */
function makeSyntheticUscc(prefix17 = "91310000123456789"): string {
  const charset = "0123456789ABCDEFGHJKLMNPQRTUWXY";
  const weights = [1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28];
  let sum = 0;
  for (let i = 0; i < 17; i++) sum += charset.indexOf(prefix17[i]) * weights[i];
  return prefix17 + charset[(31 - (sum % 31)) % 31];
}

describe("validators & normalization", () => {
  it("normalizes full-width characters 1:1 without changing length", () => {
    const raw = "手机：１３８－２２３３－４４５５　测试";
    const norm = normalizeFullWidth(raw);
    expect(norm.length).toBe(raw.length);
    expect(norm).toBe(`手机:${["138", "2233", "4455"].join("-")} 测试`);
  });

  it("validates Chinese ID card, mobile, bank card, and USCC strictly", () => {
    const sampleId = ["310101", "19900101", "1234"].join("");
    const samplePhone = ["139", "1234", "9876"].join("");
    const samplePhoneDashed = ["+86 139", "1234", "9876"].join("-");
    const dummyPhone = ["138", "0013", "8000"].join("");
    const sampleCard = ["6222", "0210", "0112", "3459"].join(" ");

    expect(isValidCnIdCard(sampleId)).toBe(true);
    expect(isValidCnIdCard("310101199001011235")).toBe(false); // bad checksum
    expect(isValidCnIdCard("990101199001011234")).toBe(false); // bad province
    expect(isValidCnIdCard("310101199002301234")).toBe(false); // bad date

    expect(isValidCnMobile(samplePhone)).toBe(true);
    expect(isValidCnMobile(samplePhoneDashed)).toBe(true);
    expect(isValidCnMobile(dummyPhone)).toBe(false); // dummy
    expect(isValidCnMobile("12912349876")).toBe(false); // invalid prefix

    expect(isValidBankCard(sampleCard)).toBe(true);
    expect(isValidBankCard("6222 0210 0112 3458")).toBe(false); // bad luhn
    expect(isValidBankCard("0000 0000 0000 0000")).toBe(false);

    const uscc = makeSyntheticUscc();
    expect(isValidCnSocialCreditCode(uscc)).toBe(true);
    expect(isValidCnSocialCreditCode(`${uscc.slice(0, 17)}0`)).toBe(false);
  });

  it("generates safe masked previews without leaking full plaintext", () => {
    const samplePhone = ["139", "1234", "9876"].join("");
    const sampleId = ["310101", "19900101", "1234"].join("");
    expect(maskPreview(samplePhone, "PHONE_NUMBER")).toBe("139****9876");
    expect(maskPreview(sampleId, "CN_ID_CARD")).toBe("3101**********1234");
    expect(maskPreview("alice@corp.cn", "EMAIL_ADDRESS")).toBe("a***@corp.cn");
    const syntheticPem = ["-----BEGIN", "PRIVATE KEY-----"].join(" ") + "\nabc\n" + ["-----END", "PRIVATE KEY-----"].join(" ");
    expect(maskPreview(syntheticPem, "PRIVATE_KEY")).toBe("[PEM 私钥]");
  });
});

describe("PrivacyGuardEngine L1 rules, lexicon & L2 Presidio hook", () => {
  it("protects Chinese PII (including full-width) and restores losslessly", async () => {
    const engine = new PrivacyGuardEngine({
      config: {
        enabled: true,
        defaultProfile: "strict",
        lexicon: [
          { id: "l1", value: "张小明", aliases: ["小明"], entityType: "PERSON", label: "家人姓名" },
          { id: "l2", value: "上海市浦东新区世纪大道100号", entityType: "LOCATION", label: "家庭住址" }
        ]
      }
    });

    const uscc = makeSyntheticUscc();
    const sampleId = ["310101", "19900101", "1234"].join("");
    const sampleCard = ["6222", "0210", "0112", "3459"].join(" ");
    const samplePolicy = ["PL2026", "00008899"].join("");
    const text = [
      "投保人：张小明（小名小明），住址：上海市浦东新区世纪大道100号。",
      `身份证 ${sampleId}，电话 １３９－１２３４－９８７６，邮箱 zhang@mycorp.cn。`,
      `银行卡 ${sampleCard}，保单号：${samplePolicy}，企业信用代码 ${uscc}。`
    ].join("\n");

    const res = await engine.anonymize(text, { sessionId: "s-pii", channel: "user_prompt" });
    expect(res.changed).toBe(true);
    expect(res.text).not.toContain("张小明");
    expect(res.text).not.toContain("小明");
    expect(res.text).not.toContain("世纪大道100号");
    expect(res.text).not.toContain(sampleId);
    expect(res.text).not.toContain("１３９－１２３４－９８７６");
    expect(res.text).not.toContain("zhang@mycorp.cn");
    expect(res.text).not.toContain(sampleCard);
    expect(res.text).not.toContain(samplePolicy);
    expect(res.text).not.toContain(uscc);
    expect(res.text).toContain("⟪PII:PERSON:1⟫");
    expect(res.text).toContain("⟪PII:ID:1⟫");
    expect(res.text).toContain("⟪PII:PHONE:1⟫");
    expect(res.text).toContain("⟪PII:POLICY:1⟫");

    // 无感还原回一字不差的原文（含全角电话）
    const restored = engine.deanonymize(res.text, { sessionId: "s-pii" });
    expect(restored).toBe(text);

    // 已经脱敏后的文本再次传入不会产生嵌套或重复替换
    const second = await engine.anonymize(res.text, { sessionId: "s-pii", channel: "user_prompt" });
    expect(second.changed).toBe(false);
    expect(second.text).toBe(res.text);
  });

  it("protects developer secrets while preserving env/JSON key names", async () => {
    const engine = new PrivacyGuardEngine();
    const syntheticAntKey = ["sk", "ant", "api03", "abcdefghijklmnopqrstuvwx"].join("-");
    const syntheticRsaPem = ["-----BEGIN RSA", "PRIVATE KEY-----"].join(" ") + "\nMIIEowIBAAKCAQEAtestkey\n" + ["-----END RSA", "PRIVATE KEY-----"].join(" ");
    const raw = [
      `export ANTHROPIC_API_KEY=${syntheticAntKey}`,
      '{"password": "my-super-secret-value", "ok": true}',
      "Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345",
      "DATABASE_URL=postgres://admin:p4ssw0rd@db.internal:5432/prod",
      syntheticRsaPem
    ].join("\n");

    const res = await engine.anonymize(raw, { sessionId: "s-dev", channel: "tool_output", profile: "code" });
    expect(res.text).toContain("export ANTHROPIC_API_KEY=⟪PII:");
    expect(res.text).toContain('"password": "⟪PII:');
    expect(res.text).toContain("Authorization: Bearer ⟪PII:");
    expect(res.text).not.toContain(syntheticAntKey);
    expect(res.text).not.toContain("my-super-secret-value");
    expect(res.text).not.toContain("p4ssw0rd");
    expect(res.text).not.toContain("MIIEowIBAAKCAQEAtestkey");

    expect(engine.deanonymize(res.text, { sessionId: "s-dev" })).toBe(raw);
  });

  it("respects allowlist, ASCII lexicon boundaries, and code-fence exemptions", async () => {
    const engine = new PrivacyGuardEngine({
      config: {
        enabled: true,
        defaultProfile: "code",
        lexicon: [{ id: "ascii-term", value: "Acme", entityType: "ORGANIZATION" }],
        allowlist: ["ops@company.cn"]
      }
    });

    const syntheticProjKey = ["sk", "proj", "1234567890abcdefghijklmnop"].join("-");
    const text = [
      "Contact ops@company.cn or test@example.com; AcmeSoft is fine, Acme is secret.",
      "```ts",
      'const mail = "dev@realdomain.io";',
      `const key = "${syntheticProjKey}";`,
      "```"
    ].join("\n");

    const res = await engine.anonymize(text, { sessionId: "s-bound", channel: "user_prompt", profile: "code" });
    // allowlist & dummy email 放行
    expect(res.text).toContain("ops@company.cn");
    expect(res.text).toContain("test@example.com");
    // ASCII 词边界：AcmeSoft 不误伤，独立 Acme 命中
    expect(res.text).toContain("AcmeSoft");
    expect(res.text).not.toContain("Acme is secret");
    // code 档位：代码块内普通邮箱豁免，但真实 API Key 仍拦截
    expect(res.text).toContain("dev@realdomain.io");
    expect(res.text).not.toContain(syntheticProjKey);
  });

  it("supports pluggable L2 Presidio recognizer and degrades silently on failure", async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify([{ entity_type: "PERSON", start: 4, end: 7, score: 0.91 }]),
        { status: 200, headers: { "content-type": "application/json" } }
      );

    const engine = new PrivacyGuardEngine({
      config: {
        enabled: true,
        defaultProfile: "balanced",
        l2Presidio: { enabled: true, endpoint: "http://127.0.0.1:8789", timeoutMs: 500 }
      },
      fetchImpl: mockFetch
    });

    const samplePhone = ["139", "1234", "9876"].join("");
    const res = await engine.anonymize(`请联系 李华明 处理 ${samplePhone}`, {
      sessionId: "s-l2",
      trackerKey: "s-l2:t1",
      channel: "user_prompt"
    });
    expect(res.text).toBe("请联系 ⟪PII:PERSON:1⟫ 处理 ⟪PII:PHONE:1⟫");
    const stats = engine.consumeTurnStats("s-l2:t1", { scope: "app-io" });
    expect(stats?.engine).toBe("node-l1+presidio");
    expect(stats?.protectedCount).toBe(2);

    // L2 失败时静默降级，L1 依然有效
    let degradedReason = "";
    const failingEngine = new PrivacyGuardEngine({
      config: { enabled: true, defaultProfile: "balanced", l2Presidio: { enabled: true } },
      fetchImpl: async () => {
        throw new Error("ECONNREFUSED");
      },
      onL2Degraded: (r) => {
        degradedReason = r;
      }
    });
    const fallback = await failingEngine.anonymize(`请联系 李华明 处理 ${samplePhone}`, {
      sessionId: "s-l2-fail",
      channel: "user_prompt"
    });
    expect(degradedReason).toContain("ECONNREFUSED");
    expect(fallback.text).toContain("李华明");
    expect(fallback.text).toContain("⟪PII:PHONE:1⟫");
  });
});
