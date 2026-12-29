import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { ARTIFACT_PRODUCTS, type ArtifactProduct } from "./artifact-products.js";
import { fileURLToPath } from "node:url";
const HERE = dirname(fileURLToPath(import.meta.url));
export type ArtifactCategory = {
    id: string;
    name: string;
    description: string;
    kind?: "eval";
};
export type ArtifactSummary = {
    id: string;
    category: string;
    name: string;
    emoji: string;
    accent: string;
    summary: string;
    description: string;
    tags: string[];
    version: string;
    entry: string;
    private?: boolean;
};
type Source = ArtifactSummary & {
    root: string;
};
const CATEGORIES: ArtifactCategory[] = [
    { id: "games", name: "小游戏", description: "点开就能玩。玩过一次后会缓存到本机，断网也能打开。" },
    { id: "evals", name: "评测产物", description: "固定评测任务在各 runtime、各版本下跑出的结果，可以并排对比。", kind: "eval" },
];
const product = (id: string): ArtifactProduct => {
    const found = ARTIFACT_PRODUCTS.find(item => item.id === id);
    if (!found)
        throw Error(`产物 ${id} 没有在 artifact-products.ts 登记`);
    return found;
};
const SOURCES: Source[] = [
    {
        ...product("challenge-island"),
        emoji: "🌟",
        accent: "#ffcf3d",
        description: "面向小朋友的挑战目标小游戏：和爸爸妈妈一起定下每天、每周的小目标（阅读、口算、运动、整理书包……），完成后拍照打卡，进度换成星星；心愿池里的礼物各有价格，攒够了就能兑换，兑换后会扣掉星星并留下记录。打卡和兑换都有烟花结算动画。记录、照片和星星会同步到本机服务，换手机不会丢；也可以生成家庭分享链接，让另一台手机一起用。",
        version: "",
        entry: "/games/challenge-island/",
        root: join(HERE, "../../challenge-island"),
    },
    {
        ...product("word-detective"),
        emoji: "🕵️",
        accent: "#e0a868",
        description: "每句英语话里都住着三个角色：谁（主语）、做什么（动词）、对什么（宾语）。先把它们一一点出来，再把陈述句变成疑问句——问东西用 What、问人用 Who、问是不是把 Do/Does 搬到最前面。六个案逐层教一个规则，答错时侦探猫只说孩子听得懂的那一句：does 会把 -s 收走、问「谁」不用帮手。",
        version: "",
        entry: "/games/word-detective/",
        root: join(HERE, "../../word-detective"),
    },
    {
        ...product("ring-toss"),
        emoji: "⭕",
        accent: "#eb523d",
        description: "还原夜市套圈手感：开局先确定拿几个圈，再确认要摆上摊位的奖品（支持自定义真实兑奖清单）。进入摊位后手指从圈往上滑，根据力道、速度与甩弧控制投掷距离、方向和旋转；3D 物理碰撞与震动触感覆盖出手、砸奖品、弹跳与最终套中，套中就真的归你。",
        version: "",
        entry: "/games/ring-toss/",
        root: join(HERE, "../../ring-toss"),
    }
];
export { ARTIFACT_PRODUCTS };
export { CATEGORIES as ARTIFACT_CATEGORIES, SOURCES as ARTIFACT_SOURCES };
const TOP_FILES = [
    "index.html",
    "styles.css",
    ".design/design-tokens.css",
    "embedded.css",
    "sw.js",
    "manifest.webmanifest",
    "icon.svg",
    "icon-192.png",
    "icon-512.png",
    "icon-maskable-512.png",
    "apple-touch-icon.png",
];
const MIME: Record<string, string> = {
    html: "text/html; charset=utf-8",
    css: "text/css; charset=utf-8",
    js: "text/javascript; charset=utf-8",
    json: "application/json; charset=utf-8",
    svg: "image/svg+xml",
    png: "image/png",
    webmanifest: "application/manifest+json",
    woff2: "font/woff2",
};
function listFiles(root: string): string[] {
    const files = TOP_FILES.filter((name) => existsSync(join(root, name)));
    const jsDir = join(root, "js");
    if (existsSync(jsDir) && statSync(jsDir).isDirectory()) {
        for (const name of readdirSync(jsDir).sort()) {
            if (/^[a-z][a-z0-9-]*\.js$/.test(name))
                files.push("js/" + name);
        }
    }
    const fontDir = join(root, "fonts");
    if (existsSync(fontDir) && statSync(fontDir).isDirectory()) {
        for (const name of readdirSync(fontDir).sort()) {
            if (/^[a-z][a-z0-9-]*\.woff2$/.test(name))
                files.push("fonts/" + name);
        }
    }
    if (!files.includes("index.html"))
        return [];
    return files.sort();
}
export class ArtifactLibrary {
    private cache = new Map<string, {
        at: number;
        files: string[];
        version: string;
    }>();
    private ttlMs = 3000;
    private scan(source: Source) {
        const hit = this.cache.get(source.id);
        const now = Date.now();
        if (hit && now - hit.at < this.ttlMs)
            return hit;
        const files = listFiles(source.root);
        const hash = createHash("sha256");
        hash.update(source.id);
        for (const rel of files) {
            hash.update("\u0000" + rel + "\u0000");
            hash.update(readFileSync(join(source.root, rel)));
        }
        const entry = { at: now, files, version: hash.digest("hex").slice(0, 16) };
        this.cache.set(source.id, entry);
        return entry;
    }
    private source(id: string): Source | undefined {
        return SOURCES.find((item) => item.id === id);
    }
    catalog() {
        const items = SOURCES.map((source) => {
            const { version } = this.scan(source);
            const { root: _root, version: _version, ...rest } = source;
            return { ...rest, version };
        });
        return { schema: 1, categories: CATEGORIES, items };
    }
    version(id: string): string | null {
        const source = this.source(id);
        if (!source)
            return null;
        const { files, version } = this.scan(source);
        if (!files.length)
            return null;
        return version;
    }
    versionManifest(id: string): {
        schema: 1;
        version: string;
        files: string[];
    } | null {
        const source = this.source(id);
        if (!source)
            return null;
        const { files, version } = this.scan(source);
        if (!files.length)
            return null;
        return { schema: 1, version, files };
    }
    read(id: string, relPath: string): {
        body: Buffer;
        type: string;
    } | null {
        const source = this.source(id);
        if (!source)
            return null;
        const rel = relPath.replace(/^\/+/, "").replace(/\/+$/, "") || "index.html";
        if (rel.includes("..") || rel.includes("\\") || rel.includes("\u0000"))
            return null;
        const { files } = this.scan(source);
        if (!files.includes(rel))
            return null;
        const ext = rel.slice(rel.lastIndexOf(".") + 1);
        return { body: readFileSync(join(source.root, rel)), type: MIME[ext] ?? "application/octet-stream" };
    }
}
export const ARTIFACT_CSP = [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    "manifest-src 'self'",
    "connect-src 'self'",
    "worker-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'self'",
].join("; ");
