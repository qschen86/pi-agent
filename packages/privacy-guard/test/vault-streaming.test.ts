import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PrivacyGuardEngine } from "../src/index.js";

const dirs: string[] = [];
function makeTempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "privacy-vault-test-"));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("encrypted SessionPrivacyVault & TurnPrivacyStats", () => {
  it("persists encrypted vault files (0600, no plaintext) and preserves stable placeholders across restarts", async () => {
    const root = makeTempDir();
    const phone = ["139", "1234", "9876"].join("");
    const phone2 = ["137", "8888", "9999"].join("");
    const key = ["sk", "ant", "api03", "abcdefghijklmnopqrstuvwx"].join("-");

    const engine1 = new PrivacyGuardEngine({ vaultRootDir: root });
    const turn1 = await engine1.anonymize(`拨打 ${phone}，密钥 ${key}`, {
      sessionId: "sess-stable-1",
      trackerKey: "sess-stable-1:t1",
      channel: "user_prompt"
    });
    expect(turn1.text).toBe("拨打 ⟪PII:PHONE:1⟫，密钥 ⟪PII:KEY:1⟫");

    // 检查磁盘文件：主密钥与会话文件都是 0600，且不包含任何明文
    const files = readdirSync(root);
    const encFiles = files.filter((f) => f.endsWith(".enc"));
    expect(encFiles).toHaveLength(1);
    const keyStat = statSync(join(root, "master.key"));
    const encStat = statSync(join(root, encFiles[0]));
    expect(keyStat.mode & 0o077).toBe(0);
    expect(encStat.mode & 0o077).toBe(0);
    const rawBytes = readFileSync(join(root, encFiles[0])).toString("utf8");
    expect(rawBytes).not.toContain(phone);
    expect(rawBytes).not.toContain(key);

    // 模拟宿主重启：新引擎加载同一 sessionId，必须复用完全相同的占位符以保护 Prompt Cache
    const engine2 = new PrivacyGuardEngine({ vaultRootDir: root });
    const turn2 = await engine2.anonymize(`再次确认 ${phone} 和 ${phone2}`, {
      sessionId: "sess-stable-1",
      trackerKey: "sess-stable-1:t2",
      channel: "tool_output"
    });
    expect(turn2.text).toBe("再次确认 ⟪PII:PHONE:1⟫ 和 ⟪PII:PHONE:2⟫");

    const restored = engine2.deanonymize("已联系 ⟪PII:PHONE:1⟫ 与 ⟪PII:PHONE:2⟫，未找到 ⟪PII:PHONE:99⟫", {
      sessionId: "sess-stable-1",
      trackerKey: "sess-stable-1:t2"
    });
    expect(restored).toBe(`已联系 ${phone} 与 ${phone2}，未找到 ⟪PII:PHONE:99⟫`);

    const stats = engine2.consumeTurnStats("sess-stable-1:t2", { scope: "full-proxy" });
    expect(stats).toBeDefined();
    expect(stats!.protectedCount).toBe(2);
    expect(stats!.uniqueEntities).toBe(2);
    expect(stats!.restoredCount).toBe(2);
    expect(stats!.unrestoredPlaceholders).toBe(1);
    expect(stats!.scope).toBe("full-proxy");
    // 明细里绝不泄露明文
    expect(JSON.stringify(stats)).not.toContain(phone);
    expect(JSON.stringify(stats)).not.toContain(phone2);
    expect(stats!.items[0].preview).toBe("139****9876");
  });
});

describe("StreamingDeanonymizer", () => {
  it("handles arbitrary 1-character splits, adjacent placeholders, and decoy open brackets", async () => {
    const engine = new PrivacyGuardEngine({
      config: {
        enabled: true,
        lexicon: [{ id: "x", value: 'A "quoted"\nline\\path', entityType: "CUSTOM_TERM" }]
      }
    });
    const samplePhone = ["139", "1234", "9876"].join("");
    await engine.anonymize(`数据：${samplePhone} 和 A "quoted"\nline\\path`, {
      sessionId: "s-stream",
      channel: "user_prompt"
    });

    const masked = "开头⟪普通括号⟫、⟪半截，然后⟪PII:PHONE:1⟫⟪PII:TERM:1⟫，最后未知⟪PII:KEY:9⟫结束";
    const expected = `开头⟪普通括号⟫、⟪半截，然后${samplePhone}A "quoted"\nline\\path，最后未知⟪PII:KEY:9⟫结束`;

    // 逐字符推送，验证极碎拆包不会丢失或错乱
    const decoder = engine.createStreamDeanonymizer({ sessionId: "s-stream" });
    let out = "";
    for (const ch of Array.from(masked)) {
      out += decoder.push(ch);
    }
    out += decoder.flush();
    expect(out).toBe(expected);
    expect(decoder.restoredCount).toBe(2);
    expect(decoder.unrestoredCount).toBe(1);

    // json-string 转义模式：验证还原进 JSON fragment 后可合法 JSON.parse
    const jsonDecoder = engine.createStreamDeanonymizer({ sessionId: "s-stream", escapeMode: "json-string" });
    const rawJsonFragment = '{"phone":"⟪PII:PHONE:1⟫","note":"⟪PII:TERM:1⟫"}';
    let jsonOut = "";
    for (let i = 0; i < rawJsonFragment.length; i += 3) {
      jsonOut += jsonDecoder.push(rawJsonFragment.slice(i, i + 3));
    }
    jsonOut += jsonDecoder.flush();
    expect(JSON.parse(jsonOut)).toEqual({
      phone: samplePhone,
      note: 'A "quoted"\nline\\path'
    });
  });
});
