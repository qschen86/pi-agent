import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ENTITY_SHORT_TAG, loadHostPrivacyLexicon, loadPrivacyConfigFile, PrivacyGuardEngine, savePrivacyConfigFile } from "../src/index.js";

let dir: string;
let file: string;
const term = "虚构词条甲";
const valid = { lexicon: [{ id: "fixture", value: term }] };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "privacy-config-"));
  file = join(dir, "privacy-config.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("宿主隐私配置读写", () => {
  it("仅首次缺省时可直接使用内置防护", () => {
    expect(loadPrivacyConfigFile(file)).toMatchObject({ enabled: true, lexicon: [] });
    expect(loadHostPrivacyLexicon(file)).toMatchObject({ available: false, lexicon: [] });
  });

  it("开源检查与运行态支持相同的实体类型", () => {
    const lexicon = Object.keys(ENTITY_SHORT_TAG).map((entityType, i) => ({ entityType, id: String(i), value: term + i }));
    writeFileSync(file, JSON.stringify({ lexicon }));
    expect(loadPrivacyConfigFile(file).lexicon).toEqual(lexicon);
    expect(loadHostPrivacyLexicon(file).lexicon).toEqual(lexicon);
  });

  it.each([
    ["重复开关", '{"enabled":true,"enabled":false,"lexicon":[]}'],
    ["重复词库（转义同名）", '{"lexicon":[{"value":"虚构甲"}],"le\\u0078icon" : []}'],
    ["重复嵌套字段", '{"lexicon":[{"value":"虚构甲","aliases":["虚构乙"],"aliases":[]}]}'],
    ["重复词条值", '{"lexicon":[{"value":"虚构甲","value":"虚构乙"}]}'],
    ["损坏 JSON", `{"lexicon":[${term}]}`],
    ["非对象", "null"],
    ["空对象", "{}"],
    ["词库缺少数组", JSON.stringify({ lexicon: {} })],
    ["部分词条损坏", JSON.stringify({ lexicon: [...valid.lexicon, { value: null }] })],
    ["别名损坏", JSON.stringify({ lexicon: [{ value: term, aliases: [null] }] })],
    ["无效实体类型", JSON.stringify({ lexicon: [{ value: term, entityType: "TYPO" }] })],
    ["开关类型不对", JSON.stringify({ ...valid, enabled: "false" })],
    ["档位未知", JSON.stringify({ ...valid, defaultProfile: "typo" })],
    ["L2 配置类型不对", JSON.stringify({ ...valid, l2Presidio: { enabled: "false" } })],
    ["白名单类型不对", JSON.stringify({ ...valid, allowlist: [false] })]
  ])("%s 时不能静默吞错、丢词或覆盖原文件", (_, source) => {
    writeFileSync(file, source);
    expect(() => loadPrivacyConfigFile(file)).toThrow(/隐私配置/);
    expect(() => loadHostPrivacyLexicon(file)).toThrow(/隐私配置/);
    expect(() => savePrivacyConfigFile(file, { enabled: false })).toThrow(/隐私配置/);
    expect(readFileSync(file, "utf8")).toBe(source);
  });

  it("不同词条允许同名字段，词条内的转义引号、冒号和花括号都是文本", () => {
    const lexicon = [
      { id: "a", value: '片段 } {"lexicon": [], "lexicon": []}' },
      { id: "b", value: "路径\\示例", aliases: ['引号"：别名'] }
    ];
    writeFileSync(file, JSON.stringify({ lexicon }, null, 2));
    expect(loadPrivacyConfigFile(file).lexicon).toEqual(lexicon);
    expect(loadHostPrivacyLexicon(file).lexicon).toEqual(lexicon);
  });

  it("异常不能带上词条原文、磁盘路径或底层解析错误", () => {
    writeFileSync(file, `{"lexicon":[${term}]}`);
    expect(() => loadHostPrivacyLexicon(file)).toThrow(/^安全 harness 隐私配置无法解析$/);
    unlinkSync(file);
    mkdirSync(file);
    expect(() => loadPrivacyConfigFile(file)).toThrow(/^安全 harness 隐私配置无法读取$/);
  });

  it("拒绝把无效更新清洗为空词库", () => {
    savePrivacyConfigFile(file, valid);
    expect(() => savePrivacyConfigFile(file, { lexicon: [{ id: "bad", value: " " }] })).toThrow(/隐私配置/);
    expect(loadPrivacyConfigFile(file)).toMatchObject(valid);
  });

  it("断开的链接与词条内的非法 UTF-8 字节不视作可用配置", () => {
    symlinkSync(join(dir, "missing"), file);
    expect(() => loadPrivacyConfigFile(file)).toThrow(/无法读取/);
    expect(() => loadHostPrivacyLexicon(file)).toThrow(/无法读取/);
    unlinkSync(file);
    writeFileSync(file, Buffer.concat([Buffer.from('{"lexicon":[{"value":"abc'), Buffer.from([0xff]), Buffer.from('"}]}')]));
    expect(() => loadPrivacyConfigFile(file)).toThrow(/无法解析/);
    expect(() => loadHostPrivacyLexicon(file)).toThrow(/无法解析/);
  });
});

describe("隐私配置运行状态", () => {
  it("运行中遇到重复词库时保留有效词库，修复后才接受显式清空", () => {
    savePrivacyConfigFile(file, valid);
    const engine = new PrivacyGuardEngine({ configFile: file });
    const source = '{"lexicon":[{"value":"虚构甲"}],"lexicon":[]}';
    writeFileSync(file, source);
    expect(engine.getConfigHealth()).toMatchObject({ ready: false, status: "invalid" });
    expect(engine.analyzeSync(term)).toHaveLength(1);
    expect(() => engine.saveConfig(file, { lexicon: [] })).toThrow(/无法解析/);
    expect(readFileSync(file, "utf8")).toBe(source);
    writeFileSync(file, '{"lexicon":[]}');
    expect(engine.getConfigHealth()).toMatchObject({ ready: true, status: "loaded" });
    expect(engine.analyzeSync(term)).toHaveLength(0);
  });

  it("冷启动异常显式告警，仍有内置保护，首次缺省可创建配置", () => {
    const engine = new PrivacyGuardEngine({ configFile: file });
    expect(engine.getConfigHealth()).toMatchObject({ ready: true, status: "default" });
    engine.saveConfig(file, valid);
    expect(engine.getConfigHealth()).toMatchObject({ ready: true, status: "loaded" });

    writeFileSync(file, `{"lexicon":[${term}]}`);
    const broken = new PrivacyGuardEngine({ configFile: file });
    const health = broken.getConfigHealth();
    expect(health).toMatchObject({ ready: false, status: "invalid" });
    expect(JSON.stringify(health)).not.toContain(term);
    expect(JSON.stringify(health)).not.toContain(file);
    expect(broken.isProtectionEnabled()).toBe(true);
    expect(broken.analyzeSync("联系 fixture@demo.invalid.cn")).toHaveLength(1);
    expect(() => broken.saveConfig(file, valid)).toThrow(/无法解析/);
  });

  it("显式检查能发现损坏、文件消失及恢复，异常时保留原词库并拒绝覆盖", () => {
    savePrivacyConfigFile(file, valid);
    const engine = new PrivacyGuardEngine({ configFile: file });
    const original = engine.getConfigHealth();
    expect(original).toMatchObject({ ready: true, status: "loaded" });
    expect(new PrivacyGuardEngine({ configFile: file }).getConfigHealth()).toEqual(original);
    writeFileSync(file, "{");
    expect(engine.getConfigHealth()).toMatchObject({ ready: false, status: "invalid" });
    expect(engine.analyzeSync(term)).toHaveLength(1);
    unlinkSync(file);
    expect(engine.getConfigHealth()).toMatchObject({ ready: false, status: "unreadable" });
    expect(() => engine.saveConfig(file, { lexicon: [] })).toThrow(/无法读取/);
    expect(engine.analyzeSync(term)).toHaveLength(1);

    const restored = { lexicon: [{ id: "fixture-2", value: "修复词条乙" }] };
    savePrivacyConfigFile(file, restored);
    expect(() => engine.saveConfig(file, { lexicon: [] })).toThrow(/已变更/);
    const fresh = engine.getConfigHealth();
    expect(fresh).toMatchObject({ ready: true, status: "loaded" });
    expect(fresh.revision).not.toBe(original.revision);
    expect(() => engine.saveConfig(file, valid, original.revision)).toThrow(/已变更/);
    expect(engine.analyzeSync("修复词条乙")).toHaveLength(1);
    expect(loadPrivacyConfigFile(file)).toMatchObject(restored);
    engine.saveConfig(file, { enabled: false }, fresh.revision);
    expect(engine.isProtectionEnabled("strict")).toBe(false);
    expect(loadHostPrivacyLexicon(file).lexicon).toEqual(restored.lexicon);
  });
});
