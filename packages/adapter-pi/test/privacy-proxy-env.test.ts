import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { preparePiRuntime, resolvePiProviderUpstream } from "../src/pi-runtime-env.js";

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe("Pi privacyProxy runtime isolation", () => {
  it("resolves custom and builtin upstreams on host and keeps real API keys out of sandbox", () => {
    const syntheticKey = ["sk", "real", "secret", "key", "do", "not", "leak"].join("-");
    const src = tempDir("pi-src-");
    const root = tempDir("pi-rt-");
    writeFileSync(
      join(src, "models.json"),
      JSON.stringify({
        providers: {
          deepseek: { baseUrl: "https://api.deepseek.com/v1", api: "openai-completions", apiKey: "DEEPSEEK_API_KEY" }
        }
      }),
      { mode: 0o600 }
    );
    writeFileSync(
      join(src, "auth.json"),
      JSON.stringify({
        deepseek: { type: "api_key", key: syntheticKey }
      }),
      { mode: 0o600 }
    );

    const upstream = resolvePiProviderUpstream("deepseek", { sourceAgentDir: src, env: {} });
    expect(upstream).toEqual({
      baseUrl: "https://api.deepseek.com/v1",
      protocol: "openai",
      authHeaderName: "authorization",
      authHeaderValue: `Bearer ${syntheticKey}`
    });

    const prepared = preparePiRuntime(root, {
      sourceAgentDir: src,
      provider: "deepseek",
      model: "deepseek-flash",
      privacyProxy: {
        baseUrl: "http://127.0.0.1:45678/r/tok123",
        placeholderApiKey: "pi-privacy-proxy-tok123"
      }
    });

    // 真实密钥环境变量不放行给沙箱
    expect(prepared.passEnv).not.toContain("DEEPSEEK_API_KEY");

    const sandboxModels = readFileSync(join(prepared.agentDir, "models.json"), "utf8");
    const sandboxAuth = readFileSync(join(prepared.agentDir, "auth.json"), "utf8");
    expect(sandboxModels).not.toContain(syntheticKey);
    expect(sandboxAuth).not.toContain(syntheticKey);
    expect(sandboxModels).toContain("http://127.0.0.1:45678/r/tok123");
    expect(sandboxModels).toContain("pi-privacy-proxy-tok123");
    expect(sandboxAuth).toContain("pi-privacy-proxy-tok123");
  });
});
