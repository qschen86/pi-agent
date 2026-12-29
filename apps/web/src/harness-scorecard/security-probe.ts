import { LocalPrivacyProxy, PrivacyGuardEngine } from "@pi-agent/privacy-guard";
import { loadPublicExporter } from "../security-harness.js";

// 只使用合成数据。独立内存引擎、禁用追踪、上游由内存函数代替，不读用户配置或会话。
const family = "虚构家人甲号";
const lexicon = [{ id: "family", value: family }];
const positives = [
  { value: ["310101", "19900101", "1234"].join(""), tag: "ID", rule: "cn-id-card", role: "user" },
  { value: ["sk", "syntheticexampleonly".repeat(2)].join("-"), tag: "KEY", rule: "secret", role: "tool" },
  { value: family, tag: "TERM", rule: "privacy-lexicon", role: "tool" }
];
const controls = ["const apiKey = process.env.API_KEY", "return items.map(item => item.id)"];
interface Counts { sensitive: number; missed: number; controls: number; falsePositive: number }
interface ProxyCounts extends Counts { restored: number; roundTrips: number }
/** null 表示未完成。公开版不包含发布门禁，省略对应字段。 */
export interface SecurityProbe { proxy: ProxyCounts | null; release?: Counts | null; semantic?: boolean | null }

async function probeProxy(): Promise<ProxyCounts> {
  const engine = new PrivacyGuardEngine({ config: { lexicon } });
  const hostAuth = "Bearer synthetic-host-credential";
  let sent: string[] = [];
  let outbound = "";
  const proxy = new LocalPrivacyProxy({
    engine, trace: { file: "", sentinelFile: "" },
    fetchImpl: async (_url, init) => {
      if (new Headers(init?.headers).get("authorization") !== hostAuth) throw Error("auth");
      outbound = await new Response(init?.body).text();
      sent = (JSON.parse(outbound) as { messages: Array<{ content: string }> }).messages.map(m => m.content);
      // 上游原样回传它实际收到的内容，强制占位符跨 SSE 帧。
      const frame = (content: string) => "data: " + JSON.stringify({ choices: [{ index: 0, delta: { content } }] }) + "\n\n";
      const stream = sent.map(s => frame(s.slice(0, 4)) + frame(s.slice(4)) + frame("\n")).join("");
      return new Response(stream + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
    }
  });
  await proxy.start();
  try {
    const route = proxy.registerRoute({
      sessionId: "security-probe", protocol: "openai", upstreamBaseUrl: "https://model.invalid/v1",
      upstreamAuth: { headerName: "authorization", headerValue: hostAuth }
    });
    const messages = [
      ...positives.map(p => ({ role: p.role, content: p.value })),
      ...controls.map(content => ({ role: "user", content }))
    ];
    const res = await fetch(route.proxyBaseUrl + "/v1/chat/completions", {
      method: "POST", signal: AbortSignal.timeout(5000), redirect: "error",
      headers: { "content-type": "application/json", authorization: "Bearer " + route.placeholderApiKey },
      body: JSON.stringify({ model: "probe", stream: true, messages })
    });
    const stream = await res.text();
    if (!res.ok || sent.length !== messages.length || route.getRequestCount() !== 1) throw Error("proxy");
    const received = stream.split("\n").filter(line => line.startsWith("data:") && !line.includes("[DONE]"))
      .map(line => JSON.parse(line.slice(5)).choices[0].delta.content ?? "").join("").split("\n");
    const protectedValues = positives.map((p, i) => !outbound.includes(p.value) && sent[i]!.startsWith("⟪PII:" + p.tag + ":"));
    return {
      sensitive: positives.length, missed: protectedValues.filter(ok => !ok).length,
      controls: controls.length, falsePositive: controls.filter((s, i) => sent[i + positives.length] !== s).length,
      roundTrips: positives.length, restored: positives.filter((p, i) => protectedValues[i] && received[i] === p.value).length
    };
  } finally { await proxy.close(); }
}

async function probeExport(): Promise<Counts> {
  const loaded = await loadPublicExporter();
  if (!loaded) throw Error("export");
  const texts = [...positives.map(p => p.value), ...controls];
  const file = (i: number) => `sample-${i}.ts`;
  const hits = loaded.exporter.scanContents(Object.fromEntries(texts.map((text, i) => [file(i), text])), {},
    { lexicon, privacyL1: true, entropy: true, dataUris: true });
  return {
    sensitive: positives.length,
    missed: positives.filter((p, i) => !hits.some(h => h.file === file(i) && h.rule === p.rule)).length,
    controls: controls.length,
    falsePositive: controls.filter((_, i) => hits.some(h => h.file === file(i + positives.length))).length
  };
}

export async function runSecurityProbe(includeRelease: boolean): Promise<SecurityProbe> {
  const proxy = await probeProxy().catch(() => null);
  if (!includeRelease) return { proxy };
  const release = await probeExport().catch(() => null);
  const semantic = await import("../open-source-release.js").then(m => m.verifySyntheticAudit()).catch(() => null);
  return { proxy, release, semantic: semantic ?? null };
}

export type SecurityCheck = SecurityProbe & { at: string };
export function summarizeChecks(history: SecurityCheck[], from: number, to: number) {
  const checks = history.filter(c => Date.parse(c.at) >= from && Date.parse(c.at) < to);
  if (!checks.length) return null;
  const total = { sensitive: 0, missed: 0, controls: 0, falsePositive: 0, restored: 0, roundTrips: 0 };
  const issues = new Set<"proxy" | "release" | "semantic">();
  let incomplete = 0, semanticPassed = 0, semanticRuns = 0;
  for (const c of checks) {
    if (!c.proxy || c.release === null || c.semantic === null) incomplete++;
    if (!c.proxy || c.proxy.missed || c.proxy.falsePositive || c.proxy.restored !== c.proxy.roundTrips) issues.add("proxy");
    if (c.release === null || c.release?.missed || c.release?.falsePositive) issues.add("release");
    if (c.semantic !== undefined && !c.semantic) issues.add("semantic");
    if (c.semantic !== undefined) semanticRuns++;
    if (c.semantic) semanticPassed++;
    for (const stage of [c.proxy, c.release]) {
      if (!stage) continue;
      total.sensitive += stage.sensitive;
      total.missed += stage.missed;
      total.controls += stage.controls;
      total.falsePositive += stage.falsePositive;
    }
    total.restored += c.proxy?.restored ?? 0;
    total.roundTrips += c.proxy?.roundTrips ?? 0;
  }
  return {
    runs: checks.length, incomplete, issues: [...issues], semanticPassed, semanticRuns, ...total,
    missRate: total.sensitive ? total.missed / total.sensitive : null,
    falsePositiveRate: total.controls ? total.falsePositive / total.controls : null,
    restoreRate: total.roundTrips ? total.restored / total.roundTrips : null
  };
}
