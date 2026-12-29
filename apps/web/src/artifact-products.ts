export interface ArtifactProduct {
    id: string;
    category: string;
    name: string;
    summary: string;
    tags: string[];
}
export const ARTIFACT_PRODUCTS: ArtifactProduct[] = [
    {
        id: "challenge-island",
        category: "games",
        name: "心愿挑战岛",
        summary: "每天 / 每周目标 · 拍照打卡攒星星换心愿",
        tags: ["打卡", "小学", "积分", "心愿", "拍照", "可离线"],
    },
    {
        id: "word-detective",
        category: "games",
        name: "句子侦探社",
        summary: "基础英语：主语动词宾语 × 变疑问句",
        tags: ["英语", "小学", "语法", "可离线"],
    },
    {
        id: "ring-toss",
        category: "games",
        name: "夜市套圈摊",
        summary: "自选圈数与奖品 · 手指上滑控力道旋转 · 真实物理与震动触感",
        tags: ["套圈", "物理互动", "震动触感", "兑奖", "可离线"],
    }
];
