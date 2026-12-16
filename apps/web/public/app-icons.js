"use strict";
/*
 * 应用图标的唯一来源，通知服务、设置目录等需要「某个应用长什么样」的地方都从这里取，不另画一份。
 * - 底栏 / 产物空间里的应用（待办、股票策略、开源发布…）：图标就是 index.html 导航按钮里那个 svg，
 *   piAppIcons.svg({ tab: "notes" }) 直接克隆它。
 * - 设置里的能力（自愈、记忆 harness、运行时接入、迭代升级…）：下面 SETTINGS 这张表，设置目录与通知共用。
 */
(function () {
  // 目录每项左侧的图标（设计稿 A「分组列表」）：24×24 线性图形，不套底色方块，颜色由 CSS 给。
  // 全部用圆角矩形 / 圆 / 圆弧构成（1.8 等粗、圆头圆角线帽），与底栏、笔记、产物库同一套画法：
  // 旧画法里的尖角四宫格、分类图标的实心小点、记忆图标的双瓣曲线都和全局图标不是一套语言。
  const SETTINGS = {
    // 会话及回复：圆角对话气泡 + 左下小尾巴
    reply: '<rect x="3.6" y="5" width="16.8" height="11.6" rx="3.6"/><path d="M8.6 16.6 7.4 20.2l4-2.4"/>',
    // 记忆：摊开的书（书脊在中间）
    memory: '<path d="M12 7.1c-1.6-1.5-3.8-2.1-6.8-1.8a1.2 1.2 0 0 0-1.1 1.2v10.4a1.2 1.2 0 0 0 1.3 1.2c2.8-.3 4.8.2 6.6 1.6 1.8-1.4 3.8-1.9 6.6-1.6a1.2 1.2 0 0 0 1.3-1.2V6.5a1.2 1.2 0 0 0-1.1-1.2c-3-.3-5.2.3-6.8 1.8z"/><path d="M12 7.1v12.6"/>',
    // 能力增强：圆角插头 + 两根圆头针脚
    enhancement: '<rect x="6.4" y="7.2" width="11.2" height="9.8" rx="3.4"/><path d="M9.6 3.6v3.6M14.4 3.6v3.6M12 17v3.4"/>',
    // 通知：圆肩铃铛 + 圆头铃舌
    notifications: '<path d="M12 3.4a5.9 5.9 0 0 0-5.9 5.9v3.3L4.7 15.5a1 1 0 0 0 .9 1.4h12.8a1 1 0 0 0 .9-1.4l-1.4-2.9V9.3A5.9 5.9 0 0 0 12 3.4z"/><path d="M9.7 19.9a2.7 2.7 0 0 0 4.6 0"/>',
    // 授权：圆角盾牌 + 对勾
    permissions: '<path d="M12 3.6c1.8 1 3.7 1.5 5.8 1.6a1.2 1.2 0 0 1 1.2 1.2c0 6.6-3.4 10.6-7 12.2-3.6-1.6-7-5.6-7-12.2a1.2 1.2 0 0 1 1.2-1.2c2.1-.1 4-.6 5.8-1.6z"/><path d="M9.2 11.8l2 2 3.8-4"/>',
    // 登录会话：圆头人像（谁在登录）
    login: '<circle cx="11.8" cy="8.6" r="3.6"/><path d="M4.9 19.8a7 7 0 0 1 13.8 0"/>',
    // 分类管理：圆角标签 + 圆孔（旧画法的菱形加实心小点既不是标签也不像分类）
    collections: '<path d="M11.2 3.8H5.9A2.1 2.1 0 0 0 3.8 5.9v5.3a2.1 2.1 0 0 0 .6 1.5l7.6 7.6a2.1 2.1 0 0 0 3 0l5.3-5.3a2.1 2.1 0 0 0 0-3l-7.6-7.6a2.1 2.1 0 0 0-1.5-.6z"/><circle cx="8.1" cy="8.1" r="1.5"/>',
    // 可选应用：四宫格圆角方块（与产物库「卡片」同一种圆角画法，不再用尖角）
    apps: '<rect x="3.8" y="3.8" width="7" height="7" rx="2.2"/><rect x="13.2" y="3.8" width="7" height="7" rx="2.2"/><rect x="3.8" y="13.2" width="7" height="7" rx="2.2"/><rect x="13.2" y="13.2" width="7" height="7" rx="2.2"/>',
    // 运行时接入：圆角芯片 + 内芯 + 圆头引脚
    runtimes: '<rect x="6.4" y="6.4" width="11.2" height="11.2" rx="3.2"/><rect x="10.2" y="10.2" width="3.6" height="3.6" rx="1.3"/><path d="M9.6 3.4v3M14.4 3.4v3M9.6 17.6v3M14.4 17.6v3M3.4 9.6h3M3.4 14.4h3M17.6 9.6h3M17.6 14.4h3"/>',
    // 账户资源：圆角卡片 + 磁条
    resources: '<rect x="3.6" y="5.8" width="16.8" height="12.4" rx="3.2"/><path d="M3.6 10.4h16.8"/><path d="M7 14.6h3.4"/>',
    // 网络及设备：圆形地球（球面用圆弧，不画到圆外）
    remote: '<circle cx="12" cy="12" r="8.4"/><path d="M3.6 12h16.8"/><path d="M12 3.6c2.4 2.4 2.4 14.4 0 16.8M12 3.6c-2.4 2.4-2.4 14.4 0 16.8"/>',
    // 深色模式：月亮（与主题切换按钮同一个画法）
    theme: '<path d="M20 14.4A8.2 8.2 0 1 1 9.6 4a6.6 6.6 0 0 0 10.4 10.4z"/>',
    // 语言：两个重叠的圆角对话框，各写一个字形笔画（「文 / A」的抽象）
    language: '<rect x="3.4" y="4" width="10.4" height="9.6" rx="2.6"/><path d="M6 7.4h5.2M8.6 7.4c0 2.4-1 3.8-2.6 4.6M8.6 9.6c.7 1 1.6 1.8 2.6 2.2"/><path d="M13.8 10.4h4.2a2.6 2.6 0 0 1 2.6 2.6v4.4a2.6 2.6 0 0 1-2.6 2.6h-5a2.6 2.6 0 0 1-2.6-2.6v-3.8"/><path d="m13.4 18.4 2.2-5 2.2 5M14.2 16.8h2.8"/>',
    // 统计：圆头柱状图 + 基线
    stats: '<path d="M4 20.2h16"/><rect x="5.4" y="11.4" width="3.4" height="6.2" rx="1.7"/><rect x="10.3" y="7.2" width="3.4" height="10.4" rx="1.7"/><rect x="15.2" y="13.6" width="3.4" height="4" rx="1.7"/>',
    // 自愈：圆角心形 + 十字
    selfheal: '<path d="M12 20.4S4.4 15.8 4.4 10.4a4.4 4.4 0 0 1 7.6-3 4.4 4.4 0 0 1 7.6 3c0 5.4-7.6 10-7.6 10z"/><path d="M12 9.2v4M10 11.2h4"/>',
    designharness: '<rect x="4" y="4" width="6" height="6" rx="2"/><rect x="14" y="4" width="6" height="6" rx="2"/><rect x="4" y="14" width="6" height="6" rx="2"/><path d="M14 17h6m-3-3v6"/>',
    // 安全 harness：圆角盾牌 + 勾
    securityharness: '<path d="M12 3.4 19 6.2v5.4c0 4.5-3 7.6-7 9-4-1.4-7-4.5-7-9V6.2l7-2.8z"/><path d="M9.2 12.1 11.1 14l3.8-4"/>',
    // 研发 harness：提交节点连成的分支
    devharness: '<circle cx="6.5" cy="5.8" r="2.2"/><circle cx="6.5" cy="18.2" r="2.2"/><circle cx="17.5" cy="8.6" r="2.2"/><path d="M6.5 8v8M17.5 10.8c0 3.6-4.4 4.6-8.8 5.6"/>',
    // 记忆 harness：和「记忆」同一本摊开的书（同一个概念不换图标）
    memoryharness: '<path d="M12 7.1c-1.6-1.5-3.8-2.1-6.8-1.8a1.2 1.2 0 0 0-1.1 1.2v10.4a1.2 1.2 0 0 0 1.3 1.2c2.8-.3 4.8.2 6.6 1.6 1.8-1.4 3.8-1.9 6.6-1.6a1.2 1.2 0 0 0 1.3-1.2V6.5a1.2 1.2 0 0 0-1.1-1.2c-3-.3-5.2.3-6.8 1.8z"/><path d="M12 7.1v12.6"/>',
    // 质量与安全（公开版合并入口）：圆角徽章 + 勾
    quality: '<circle cx="12" cy="10" r="6.2"/><path d="m9.4 10 1.8 1.8 3.4-3.4"/><path d="m8.6 15.4-1.4 5 4.8-2.2 4.8 2.2-1.4-5"/>',
    // 迭代升级：圆角立方体
    upgrades: '<path d="M12 3.6 19.8 8v8L12 20.4 4.2 16V8z"/><path d="M4.2 8 12 12.4 19.8 8M12 12.4v8"/>',
  };

  const NS = "http://www.w3.org/2000/svg";
  /** 按来源取一份新的 svg：{ tab: 导航按钮的 data-view } 或 { settings: 设置目录条目 id }；找不到返回 null。 */
  function svg(source) {
    if (source?.tab) {
      const art = document.querySelector(`.tab[data-view="${CSS.escape(source.tab)}"] > svg.tab-icon`);
      if (!art) return null;
      const copy = art.cloneNode(true);
      copy.removeAttribute("class");
      return copy;
    }
    const inner = source?.settings && SETTINGS[source.settings];
    if (!inner) return null;
    const art = document.createElementNS(NS, "svg");
    for (const [key, value] of Object.entries({ viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round" })) art.setAttribute(key, value);
    art.innerHTML = inner;
    return art;
  }
  window.piAppIcons = Object.freeze({ settings: Object.freeze(SETTINGS), svg });
})();
