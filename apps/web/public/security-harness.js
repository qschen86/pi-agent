"use strict";
// 多语言（v4.36）：正式页面由 i18n.js 提供；单独加载本文件时（测试）退回中文。
var _t = (typeof window !== "undefined" && window._t) || ((s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (k in p ? p[k] : m)) : String(s)));
// Settings → 基础 → 安全 harness：可逆隐私脱敏配置、规则与在线试测、核心防护链路与源码只读查阅。
// 首页和其他 harness 同一套骨架（app.js piHarness）：待你处理 → 概况（当前状态）→ 防护设置 → 了解更多；
// 开关与档位 / 敏感词库 / 白名单 / 规则与试测 / 链路与源码都是二级页，不再用页内 tab。
(() => {
  const ROOT = "#/settings/securityharness";
  const SUBPAGES = {
    switches: _t("开关与档位"),
    lexicon: _t("自定义敏感词库"),
    allowlist: _t("豁免白名单"),
    rules: _t("规则与试测"),
    pipeline: _t("链路与源码")
  };

  const PROFILES = [
    ["balanced", _t("平衡（密钥 + 强校验 PII + 词库）")],
    ["strict", _t("严格（全规则 + 全词库 + 内网地址）")],
    ["code", _t("开发（密钥 + 词库，代码块内豁免普通邮箱）")]
  ];

  const TERM_TYPES = [
    ["CUSTOM_TERM", _t("自定义词")],
    ["PERSON", _t("人名")],
    ["LOCATION", _t("地址")],
    ["ORGANIZATION", _t("机构/公司")]
  ];

  const LAYERS = [
    {
      num: "01",
      name: _t("开发凭据与密钥"),
      count: _t("7 类规则"),
      desc: _t("API Key、访问令牌、JWT、私钥 PEM、数据库连接串、口令凭据与可选内网地址。"),
      verify: _t("按厂商前缀（sk-/ghp_/AKIA…）、结构段、密钥熵值与上下文关键字识别，避免误伤普通变量名。"),
      entities: [_t("API 密钥"), _t("访问令牌"), _t("JWT 令牌"), _t("私钥"), _t("数据库连接串"), _t("凭据/口令"), _t("内网地址（可选）")]
    },
    {
      num: "02",
      name: _t("个人与家庭 PII"),
      count: _t("6 类规则"),
      desc: _t("身份证号、中国大陆手机号、银行卡号、邮箱地址、保单/合同号与统一社会信用代码。"),
      verify: _t("身份证执行 GB 11643 校验码、银行卡执行 Luhn 算法、统一社会信用代码执行 Mod31 校验，把误报压到最低。"),
      entities: [_t("身份证号（GB 11643）"), _t("手机号"), _t("银行卡号（Luhn）"), _t("邮箱地址"), _t("保单/合同号"), _t("统一社会信用代码")]
    },
    {
      num: "03",
      name: _t("自定义词库与白名单"),
      count: _t("最高优先级"),
      desc: _t("由你维护的家人姓名、住址、学校、公司/客户项目代号，以及命中时不脱敏的豁免白名单。"),
      verify: _t("冲突消解时自定义词库优先于内置规则；支持全角半角归一化匹配，修改保存后立即热生效。"),
      entities: [_t("自定义词"), _t("人名"), _t("地址"), _t("机构/公司"), _t("豁免白名单")]
    },
    {
      num: "04",
      name: _t("开源发布出站门禁"),
      count: _t("共享词库 · 硬阻断"),
      desc: _t("开源导出与载荷构建强制复用同一份敏感词库与强校验 PII，叠加高熵密钥指纹、图片 EXIF / SHA256 登记、私有产物隔离与新增 diff 语义隐私审计。"),
      verify: _t("不受日常聊天切换「开发 / 关闭」档位影响；配置文件损坏或语义审计失败时按 fail-closed 中止发布。"),
      entities: [_t("私有应用空桩隔离"), _t("共享词库硬阻断"), _t("高熵指纹"), _t("图片 EXIF / 登记"), _t("新增 diff 语义隐私审计")]
    },
    {
      num: "05",
      name: _t("语义增强引擎（L2 预留）"),
      count: _t("可插拔 Sidecar"),
      desc: _t("对齐 Microsoft Presidio RecognizerResult 契约，可按需挂载本机 Presidio / GLiNER ONNX 服务。"),
      verify: _t("默认纯 Node L1 运行，零额外进程开销；开启 L2 时异常自动降级到 L1，不阻塞会话。"),
      entities: [_t("Presidio Sidecar（默认关闭）"), _t("超时自动降级 L1")]
    }
  ];

  const COMPARE_ROWS = [
    {
      label: _t("消息与记忆"),
      proxy: { cls: "ok", mark: "check", text: _t("拦截脱敏") },
      appio: { cls: "ok", mark: "check", text: _t("拦截脱敏") }
    },
    {
      label: _t("工具读文件/输出"),
      proxy: { cls: "ok", mark: "check", text: _t("代理拦截") },
      appio: { cls: "warn", mark: "cross", text: _t("不拦截") }
    },
    {
      label: _t("真实密钥隔离"),
      proxy: { cls: "ok", mark: "check", text: _t("宿主机代持") },
      appio: { cls: "warn", mark: "cross", text: _t("CLI 自持") }
    },
    {
      label: _t("代理异常时"),
      proxy: { cls: "muted", text: _t("↻ 降级兜底") },
      appio: { cls: "muted", text: _t("· 默认路径") }
    }
  ];

  const COMPARE_NOTES = [
    {
      title: _t("为什么会有两条链路"),
      lines: [
        _t("Pi 与 Claude Code 允许把模型请求指向宿主机本地代理，可在最底层 HTTP 出口统一拦截；Codex、Antigravity、QoderCN 走官方登录态与封闭通信协议，不开放自定义代理地址，平台只能在收发口做编排层兜底。")
      ]
    },
    {
      title: _t("当前两个局限"),
      lines: [
        _t("1. 编排层兜底不覆盖运行时自己在本地读文件、跑命令后直接送给模型的中间上下文，也无法将官方登录凭据隔离在宿主机代理层。"),
        _t("2. 全链路代理若启动或转发异常，为不中断会话会自动降级为编排层兜底（降级后不再覆盖工具中间输出，可在回合末尾隐私图标中核对本次范围）。")
      ]
    },
    {
      title: _t("使用建议"),
      lines: [
        _t("工作区包含明文密钥或高敏文件时，优先选用 Pi / Claude Code；使用编排层兜底的运行时，避免让它直接读取这类敏感文件。映射表仅存于宿主机私有目录（0600 权限），永不外发。")
      ]
    }
  ];

  const FLOWS = [
    {
      tab: _t("全链路代理（Pi / Claude Code）"),
      title: _t("本地 LLM Proxy 全链路保护"),
      tags: [
        { cls: "ok", mark: "check", text: _t("消息与记忆") },
        { cls: "ok", mark: "check", text: _t("工具读文件/输出") },
        { cls: "ok", mark: "check", text: _t("真实密钥隔离") },
        { cls: "muted", text: _t("↻ 异常自动降级") }
      ],
      nodes: [
        { role: "user", tag: _t("输入"), title: _t("用户消息、记忆与工具上下文"), sub: _t("含真实手机号、身份证、密钥或自定义敏感词") },
        { role: "proxy", tag: _t("宿主机 · 本地代理"), title: _t("全流量脱敏 + 真实密钥代持"), sub: _t("替换为 ⟪PII:TYPE:N⟫，用真实 API Key 转发上游") },
        { role: "remote", tag: _t("外部模型"), title: _t("上游 LLM 推理与流式输出"), sub: _t("全程只看到脱敏占位符，回复继续引用同一占位符") },
        { role: "proxy", tag: _t("宿主机 · 本地代理"), title: _t("SSE 跨分片无感还原"), sub: _t("按会话 Vault 实时还原原文，跨 chunk 不截断") },
        { role: "user", tag: _t("界面呈现"), title: _t("你看到原文 + 明确脱敏状态"), sub: _t("命中标出「已脱敏 N 项」，代理旁路标红告警，展开查护航与请求数"), end: true }
      ]
    },
    {
      tab: _t("编排层兜底（Codex / Antigravity / QoderCN）"),
      title: _t("运行时编排层脱敏与还原"),
      tags: [
        { cls: "ok", mark: "check", text: _t("消息与记忆") },
        { cls: "warn", mark: "cross", text: _t("工具读取不拦截") },
        { cls: "warn", mark: "cross", text: _t("不隔离登录凭据") }
      ],
      nodes: [
        { role: "user", tag: _t("输入"), title: _t("用户消息与平台记忆注入"), sub: _t("发送给原生运行时之前进入隐私编排门面") },
        { role: "proxy", tag: _t("宿主机 · 编排层"), title: _t("L1 规则 + 自定义词库替换"), sub: _t("共用同一套 Session Vault，占位符全程稳定") },
        { role: "remote", tag: _t("外部运行时（原生 CLI）"), title: _t("运行时执行并产生回复"), sub: _t("外发消息已脱敏；本地读文件/跑命令内容直连模型"), warn: true },
        { role: "proxy", tag: _t("宿主机 · 编排层"), title: _t("流式事件与工具展示还原"), sub: _t("将回复正文与工具展示里的占位符无感还原回明文") },
        { role: "user", tag: _t("界面呈现"), title: _t("你看到原文 + 独立隐私图标"), sub: _t("范围标注「输入与回复」，无命中时完全静默"), end: true }
      ]
    },
    {
      tab: _t("开源发布门禁（Git 导出 / 载荷）"),
      title: _t("开源发布双层隐私拦截"),
      tags: [
        { cls: "ok", mark: "check", text: _t("私有产物空桩隔离") },
        { cls: "ok", mark: "check", text: _t("共享词库硬阻断") },
        { cls: "ok", mark: "check", text: _t("高熵与图片登记") },
        { cls: "ok", mark: "check", text: _t("增量语义隐私审计") }
      ],
      nodes: [
        { role: "user", tag: _t("维护仓"), title: _t("应用代码、产物目录与静态资源"), sub: _t("仅选公开白名单文件，私有业务数据目录绝不进入导出清单") },
        { role: "proxy", tag: _t("宿主机 · 隔离裁剪"), title: _t("私有应用与产物目录换空桩"), sub: _t("私有应用、artifacts.ts / artifact-products.ts 换空桩，域名与本机路径匿名化") },
        { role: "proxy", tag: _t("宿主机 · 安全 harness 硬门禁"), title: _t("共享词库 + 强校验 PII + 高熵 + 图片登记"), sub: _t("复用宿主机 privacy-config.json 词库，查 EXIF 与内嵌 base64，命中即阻断") },
        { role: "remote", tag: _t("增量语义审计（L3）"), title: _t("审查新增中文文案、注释与示例"), sub: _t("拦截家庭人数、保单数量、年级城市等正则抓不到的个人画像描述") },
        { role: "user", tag: _t("公开出站"), title: _t("零命中放行推送与载荷打包"), sub: _t("发布完成或放弃后自动清理临时候选分支 release-candidate/*"), end: true }
      ]
    }
  ];

  const FL_NS = "http://www.w3.org/2000/svg";
  const FL_CJK = "\\u2e80-\\u9fff\\uff00-\\uffef\\u3000-\\u303f";
  function flEl(name, attrs = {}, text) {
    const el = document.createElementNS(FL_NS, name);
    for (const k in attrs) el.setAttribute(k, attrs[k]);
    if (text != null) el.textContent = text;
    return el;
  }
  function flWrap(text, max, fs) {
    const cjk = new RegExp("[" + FL_CJK + "]");
    const re = new RegExp("[" + FL_CJK + "]|[^\\s" + FL_CJK + "]+|\\s+", "g");
    const closing = /^[，。、；：！？）」』》]/;
    const out = [];
    let line = "";
    let w = 0;
    for (const t of String(text).match(re) || []) {
      const tw = [...t].reduce((a, c) => a + (cjk.test(c) ? fs : fs * (/[A-Z]/.test(c) ? 0.66 : 0.56)), 0);
      if (w + tw > max && line.trim() && !closing.test(t)) {
        out.push(line.trimEnd());
        line = "";
        w = 0;
        if (/^\s+$/.test(t)) continue;
      }
      line += t;
      w += tw;
    }
    if (line.trim()) out.push(line.trimEnd());
    return out;
  }

  function renderFlowSvg(flow, uid) {
    const W = 320;
    const X = 10;
    const BW = 300;
    const CX = X + BW / 2;
    const PX = 14;
    const GAP = 26;
    const F1 = 13;
    const F2 = 12;
    const TW = BW - PX - 16;
    const svg = flEl("svg", { class: "sh-flow-svg", viewBox: "0 0 " + W + " 100", role: "group", "aria-label": flow.title });
    const defs = flEl("defs");
    const mk = flEl("marker", { id: "sh-ar-" + uid, viewBox: "0 0 10 10", refX: "8", refY: "5", markerWidth: "7", markerHeight: "7", orient: "auto" });
    mk.append(flEl("path", { d: "M0 1L9 5L0 9z", class: "sh-fl-head" }));
    defs.append(mk);
    svg.append(defs);
    const arrow = "url(#sh-ar-" + uid + ")";
    const lay = [];
    let y = 8;

    flow.nodes.forEach((n) => {
      const g = flEl("g");
      svg.append(g);
      const tl = flWrap(n.title, TW, F1);
      const sl = flWrap(n.sub, TW, F2);
      let c = y + 8;
      const rows = [];
      c += 12;
      rows.push([c, n.tag, "sh-fl-tag"]);
      c += 4;
      tl.forEach((l) => { c += 17; rows.push([c, l, "sh-fl-title"]); });
      if (sl.length) c += 3;
      sl.forEach((l) => { c += 15; rows.push([c, l, "sh-fl-sub"]); });
      const bh = c + 9 - y;
      const boxCls = "sh-fl-box" + (n.end ? " sh-fl-end" : n.warn ? " sh-fl-warn" : "");
      g.append(
        flEl("rect", { x: X, y, width: BW, height: bh, rx: 8, class: boxCls }),
        flEl("path", { d: "M" + (X + 4) + " " + (y + 9) + "V" + (y + bh - 9), class: "sh-fl-stripe sh-fl-stripe-" + n.role })
      );
      rows.forEach(([ry, txt, cls]) => g.append(flEl("text", { x: X + PX, y: ry - 3, class: cls }, txt)));
      lay.push({ y, h: bh });
      y += bh + GAP;
    });

    for (let i = 0; i < lay.length - 1; i++) {
      svg.append(flEl("path", { d: "M" + CX + " " + (lay[i].y + lay[i].h) + "V" + (lay[i + 1].y - 1), class: "sh-fl-line", "marker-end": arrow }));
    }
    svg.setAttribute("viewBox", "0 0 " + W + " " + (y - GAP + 8));
    return svg;
  }

  // 能力标签：对勾 / 叉号用平台统一线条图形（piMark），不写对勾 / 叉号字符
  function capChipText(t) { return t.mark ? piMark(t.mark, t.text) : t.text; }

  function highlightCode(text) {
    const code = h("code", { class: "sh-code" });
    const token = /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:const|let|var|function|async|await|return|if|else|for|while|import|export|from|class|new|throw|try|catch|true|false|null|undefined|interface|type|readonly)\b|\b\d+(?:\.\d+)?\b/g;
    let offset = 0;
    for (const m of String(text || "").matchAll(token)) {
      code.append(document.createTextNode(text.slice(offset, m.index)));
      const v = m[0];
      const kind = /^(?:\/\/|\/\*)/.test(v) ? "comment" : /^['"`]/.test(v) ? "string" : /^\d/.test(v) ? "number" : "keyword";
      code.append(h("span", { class: "sh-code-" + kind }, v));
      offset = m.index + v.length;
    }
    code.append(document.createTextNode(text.slice(offset)));
    return code;
  }

  let shell = null;
  let contentEl = null;
  let flowIndex = 0;
  let compareOpen = false;
  let compareNotesOpen = false;
  let snapshot = null;
  let accessGeneration = 0;
  let loading = false;
  let reloadPending = false;
  let lastRoute;
  let healthTimer;
  let checkingHealth = false;
  let loadError = "";
  let saving = false;
  let formError = "";
  let draft = null;
  let draftRevision;
  let newTerm = { value: "", entityType: "CUSTOM_TERM", label: "" };
  let dryInput = "";
  let dryBusy = false;
  let dryError = "";
  let dryResult = null;
  let ossBusy = false;
  let ossError = "";
  let draftScan = null;
  let fileState = { id: null, loading: false, error: "", data: null, gen: 0 };

  function routeInfo() {
    const token = location.hash.startsWith(ROOT + "/") ? location.hash.slice(ROOT.length + 1) : "";
    const m = /^file-(\d+)$/.exec(token);
    if (m) return { kind: "file", id: m[1] };
    if (Object.hasOwn(SUBPAGES, token)) return { kind: "sub", sub: token };
    return { kind: "root" };
  }

  function navigate(hash) {
    if (window.piRouter?.navigate) window.piRouter.navigate(hash);
    else location.hash = hash;
  }

  function navigation() {
    const r = routeInfo();
    if (r.kind === "file") {
      const f = snapshot?.files?.find((x) => x.id === r.id);
      return {
        internal: true,
        title: f?.name ? _t(f.name) : _t("源码查阅"),
        backHref: `${ROOT}/pipeline`,
        backLabel: _t("返回链路与源码")
      };
    }
    if (r.kind === "sub") return { internal: true, title: SUBPAGES[r.sub], backHref: ROOT, backLabel: _t("返回安全 harness") };
    return {
      internal: false,
      title: _t("安全 harness"),
      backHref: "#/settings",
      backLabel: _t("返回设置")
    };
  }

  function cloneConfig(cfg) {
    return JSON.parse(JSON.stringify(cfg));
  }

  function canViewDetails(data = snapshot) {
    // 旧服务没有单独的查看标记，仅信任明确可编辑的响应。
    return (data?.canViewDetails ?? data?.editable) === true;
  }

  function resetDraft() {
    draftScan = null;
    draft = canViewDetails() && snapshot?.config ? cloneConfig(snapshot.config) : null;
    draftRevision = snapshot?.configHealth?.revision;
  }

  function ensureDraft() {
    if (!snapshot?.config || !canViewDetails()) return null;
    if (!draft) resetDraft();
    return draft;
  }

  function isDirty() {
    if (!snapshot?.config || !draft) return false;
    return JSON.stringify(draft) !== JSON.stringify(snapshot.config);
  }

  function syncNavBadgeCache(cfg) {
    if (typeof ui !== "undefined" && ui) {
      ui.securityHarnessConfig = cfg ? { enabled: cfg.enabled } : null;
    }
  }

  // 权限收回不能沿用未保存的词条、包含真实词条的试测示例或迟到的操作结果。
  function clearPrivateState() {
    accessGeneration++;
    snapshot = null;
    resetDraft();
    syncNavBadgeCache(null);
    newTerm = { value: "", entityType: "CUSTOM_TERM", label: "" };
    formError = dryInput = dryError = ossError = "";
    dryResult = null;
  }

  const denied = e => e?.status === 401 || e?.status === 403;
  async function detailRequest(path, options) {
    if (!canViewDetails()) return;
    const generation = accessGeneration;
    try {
      const result = await api(path, options);
      if (generation === accessGeneration) return result;
    } catch (e) {
      if (generation !== accessGeneration) return;
      if (!denied(e)) throw e;
      clearPrivateState();
      void loadSnapshot(true);
    }
  }

  const homeVisible = () => !document.hidden && shell?.isConnected && routeInfo().kind === "root";
  // 告警可直达开关页。配置和预检页也要在进入或回到前台时核对一次。
  function usesConfig(route = routeInfo()) {
    return route.kind === "root" || (route.kind === "sub" && route.sub !== "pipeline");
  }
  const configVisible = () => !document.hidden && shell?.isConnected && usesConfig();
  const detailPage = r => r.kind === "sub" && ["lexicon", "allowlist", "rules"].includes(r.sub);
  const checkVisible = () => homeVisible() || (configVisible() && detailPage(routeInfo()));

  function scheduleHealthCheck() {
    clearTimeout(healthTimer);
    if (checkVisible() && snapshot && !checkingHealth && !loading && !loadError) {
      healthTimer = setTimeout(checkHealth, 15_000);
    }
  }

  async function checkHealth() {
    if (!checkVisible() || loading) return;
    const prior = snapshot;
    let health;
    checkingHealth = true;
    try {
      health = await api("/api/security-harness/health", { priority: "low", readPriority: 2 });
    } catch (e) {
      if (denied(e) && prior === snapshot && !loading) {
        clearPrivateState();
        loadError = e.message || _t("加载安全 harness 状态失败");
        paint();
        return;
      }
      // 读取失败不能继续展示旧的正常结论，也不能解除已有告警。
    } finally {
      checkingHealth = false;
      scheduleHealthCheck();
    }
    // 离开后重新进入或后台恢复时，优先使用刚加载的完整快照。
    if (!checkVisible() || loading || prior !== snapshot) return;
    if (typeof health?.canViewDetails === "boolean" && health.canViewDetails !== canViewDetails(prior)) {
      if (!health.canViewDetails) clearPrivateState();
      void loadSnapshot(true);
      return;
    }
    // 明细页只复核权限，避免计数或健康状态变化打断输入。
    if (!homeVisible()) return;
    if (health?.configHealth && (health.configHealth.revision !== prior.configHealth?.revision
      || health.configHealth.ready !== prior.configHealth?.ready)) {
      void loadSnapshot(true);
      return;
    }
    const previous = prior.proxyHealth;
    const next = health?.configHealth && health.proxyHealth ? health.proxyHealth
      : previous?.state === "degraded" ? previous : null;
    // 计数增长时不重建 DOM，保留焦点和正在进行的点击。
    if (previous?.state !== next?.state || previous?.reason !== next?.reason
      || (previous?.verifiedRequests > 0) !== (next?.verifiedRequests > 0)) {
      snapshot = { ...prior, proxyHealth: next };
      paint();
    }
  }

  async function loadSnapshot(force = false) {
    if (loading) {
      // api 会复用相同路径的在途 GET。等它结束再核对一次，不渲染迟到的旧结果。
      reloadPending ||= force;
      return;
    }
    if (!force && snapshot) return;
    const generation = accessGeneration;
    clearTimeout(healthTimer);
    loading = true;
    loadError = "";
    paint();
    try {
      const next = await api("/api/security-harness");
      if (reloadPending || generation !== accessGeneration) return;
      if (!canViewDetails(next)) clearPrivateState();
      const keepDraft = isDirty();
      if (next.configHealth?.revision !== snapshot?.configHealth?.revision) {
        draftScan = null;
        ossError = "";
        if (!keepDraft) formError = "";
      }
      snapshot = next;
      if (snapshot?.config) {
        syncNavBadgeCache(snapshot.config);
        if (!keepDraft) resetDraft();
      }
    } catch (e) {
      if (generation !== accessGeneration) return;
      if (denied(e)) clearPrivateState();
      loadError = e?.message || _t("加载安全 harness 状态失败");
    } finally {
      loading = false;
      const refresh = reloadPending && configVisible();
      reloadPending = false;
      if (refresh) {
        void loadSnapshot(true);
      } else {
        paint();
        scheduleHealthCheck();
      }
    }
  }

  async function saveConfig() {
    if (!draft || !snapshot?.editable || saving || loading) return;
    saving = true;
    formError = "";
    paint();
    try {
      const res = await detailRequest("/api/privacy/config", {
        method: "PUT", body: JSON.stringify(draft), headers: draftRevision ? { "If-Match": draftRevision } : {}
      });
      if (res?.config) {
        // 保存时切回前台可能已在读取旧版本，让它结束后再核对，不能覆盖保存响应。
        if (loading) reloadPending = true;
        snapshot = {
          ...(snapshot || {}),
          config: res.config,
          configHealth: res.configHealth,
          editable: !!res.editable,
          engine: res.engine || snapshot?.engine || "node-l1"
        };
        resetDraft();
        if (snapshot.openSource) snapshot.openSource.lastScan = null;
        ossError = "";
        syncNavBadgeCache(res.config);
        if (typeof announce === "function") announce(_t("安全脱敏配置已保存并立即生效"));
        if (typeof renderMain === "function" && typeof ui !== "undefined" && ui.view === "settings") renderMain();
      }
    } catch (e) {
      formError = _t("保存失败：{v1}", { v1: e?.message || _t("未知错误") });
      if (e?.status === 409) void loadSnapshot(true);
    } finally {
      saving = false;
      paint();
    }
  }

  function addTerm() {
    const d = ensureDraft();
    if (!d) return;
    const val = String(newTerm.value || "").trim();
    if (val.length < 2) { formError = _t("敏感词至少 2 个字符"); paint(); return; }
    if ((d.lexicon || []).some((x) => x.value === val)) { formError = _t("该敏感词已在词库中"); paint(); return; }
    formError = "";
    // 增删均替换数组，预检只认发起请求时的那份草稿词库。
    d.lexicon = [...(d.lexicon || []), {
      id: `term-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      value: val,
      entityType: newTerm.entityType || "CUSTOM_TERM",
      ...(String(newTerm.label || "").trim() ? { label: String(newTerm.label).trim() } : {})
    }];
    newTerm.value = "";
    newTerm.label = "";
    paint();
  }

  function removeTerm(id) {
    const d = ensureDraft();
    if (!d) return;
    d.lexicon = (d.lexicon || []).filter((x) => x.id !== id);
    paint();
  }

  async function runDryTest() {
    const text = String(dryInput || "").trim();
    if (!text) { dryError = _t("请先输入一段需要试测的文本"); paint(); return; }
    dryBusy = true;
    dryError = "";
    paint();
    try {
      const d = draft || snapshot?.config;
      dryResult = await detailRequest("/api/security-harness/dry-run", {
        method: "POST",
        body: JSON.stringify({
          text: dryInput,
          ...(d ? {
            profile: d.defaultProfile,
            enablePrivateIp: !!d.enablePrivateIp,
            lexicon: d.lexicon || [],
            allowlist: d.allowlist || []
          } : {})
        })
      });
    } catch (e) {
      dryError = e?.message || _t("试测失败，请稍后重试");
    } finally {
      dryBusy = false;
      paint();
    }
  }

  async function runOpenSourceScan() {
    if (ossBusy || loading) return;
    ossBusy = true;
    ossError = "";
    draftScan = null;
    paint();
    try {
      const lexicon = isDirty() ? draft.lexicon : null;
      const result = await detailRequest("/api/security-harness/open-source-scan", {
        method: "POST",
        body: JSON.stringify(lexicon ? { lexicon } : {})
      });
      if (!result) return;
      if (!snapshot?.configHealth?.ready || result.configRevision !== snapshot.configHealth.revision) {
        void loadSnapshot(true);
        return;
      }
      if (lexicon) {
        if (lexicon === draft?.lexicon) draftScan = { lexicon, result };
      } else if (snapshot.openSource) snapshot.openSource.lastScan = result;
    } catch (e) {
      ossError = e?.message || _t("开源预检失败，请稍后重试");
      if (e?.status === 409) void loadSnapshot(true);
    } finally {
      ossBusy = false;
      paint();
    }
  }

  async function loadFile(id) {
    const gen = ++fileState.gen;
    fileState = { id, loading: true, error: "", data: null, gen };
    paint();
    try {
      const data = await api(`/api/security-harness/files/${encodeURIComponent(id)}`);
      if (fileState.gen !== gen) return;
      fileState = { id, loading: false, error: "", data, gen };
    } catch (e) {
      if (fileState.gen !== gen) return;
      fileState = { id, loading: false, error: e?.message || _t("暂时无法读取该源码文件"), data: null, gen };
    }
    paint();
  }

  function profileShort(p) {
    return p === "strict" ? _t("严格") : p === "code" ? _t("开发") : p === "off" ? _t("关闭") : _t("平衡");
  }

  function profileLabel(p) {
    return PROFILES.find(([k]) => k === p)?.[1] || p;
  }

  // 服务端回的说明 / 标签是中文固定文案（个别带名字或词库标签），只在显示时按原文对照翻译
  function piHealthDetail(ph) {
    const d = String(ph?.detail || "");
    const m = /^独立 Pi runtime（([^）]+)）/.exec(d); // i18n-ok: 解析服务端中文原文
    return m ? _t(d.replace(m[0], "独立 Pi runtime（{releaseName}）"), { releaseName: m[1] }) /* i18n-ok: 还原成词条键 */ : _t(d);
  }
  function serverLabel(label) {
    const s = String(label || "");
    const m = /^(安全词库|图片带有) ?（?([^）]*?)）?( 元数据（可能含位置、设备、作者）)?$/.exec(s); // i18n-ok: 解析服务端中文原文
    if (m && m[1] === "安全词库") return _t("安全词库（{tag}）", { tag: m[2] }); // i18n-ok: 词条键
    if (m && m[1] === "图片带有" && m[3]) return _t("图片带有 {flag} 元数据（可能含位置、设备、作者）", { flag: m[2] }); // i18n-ok: 词条键
    return _t(s);
  }
  function typeLabel(t) {
    return TERM_TYPES.find(([k]) => k === t)?.[1] || t;
  }

  /* ------------------------------ 首页 ------------------------------ */

  function configWarning() {
    return _t("自定义词库可能未生效。请在宿主机修复 privacy-config.json 后刷新");
  }

  function proxyWarning() {
    const reason = snapshot?.proxyHealth?.reason;
    if (reason === "handshake-failed") return _t("Pi 未确认接入代理，已阻止发送。请更新运行时");
    if (reason === "request-rejected") return _t("代理已拦下无法脱敏的请求。请检查最近的 Pi 会话");
    if (reason === "no-proxy-request") return _t("有模型用量，但未确认请求经过代理。请检查最近的 Pi 会话");
    return _t("Pi 仅保护消息收发，工具输出和模型凭据不受代理保护。请检查最近的 Pi 会话");
  }

  function homeView() {
    const c = snapshot?.config;
    if (!c) {
      return h("div", { class: "dvh-app" }, h("div", { class: "dvh-home" },
        piHarness.section("sh-todo", _t("待你处理"), "", piHarness.skeleton(1, _t("正在读取安全状态…"))),
        piHarness.section("sh-stats", _t("概况"), _t("当前状态"), piHarness.skeleton(1, _t("正在读取安全状态…")))));
    }
    const os = snapshot.openSource, piHealth = snapshot.piRuntimeHealth;
    const ossResult = os?.lastScan;
    const lexCount = c.lexicon?.length ?? snapshot.lexiconCount ?? 0;
    const allowCount = c.allowlist?.length ?? snapshot.allowlistCount ?? 0;
    const ossFail = os?.available && ossResult && !ossResult.passed;
    const enabled = c.enabled && c.defaultProfile !== "off";
    const configError = snapshot.configHealth?.ready === false;
    const degraded = enabled && snapshot.proxyHealth?.state === "degraded";
    const fallback = ["upstream-unavailable", "proxy-unavailable"].includes(snapshot.proxyHealth?.reason);
    const verified = snapshot.configHealth?.ready && piHealth?.ready && snapshot.proxyHealth?.state === "verified"
      && snapshot.proxyHealth.verifiedRequests > 0;
    const maskingState = configError ? _t("配置异常") : !enabled ? _t("已关闭")
      : !degraded ? _t("已开启") : fallback ? _t("已降级") : _t("代理异常");
    const issues = [
      configError ? [_t("脱敏配置异常"), 1, "bad", "switches", configWarning()] : null,
      !enabled ? [_t("脱敏已关闭"), 1, "warn", "switches", _t("发往外部模型的内容现在不脱敏")] : null,
      degraded ? [fallback ? _t("Pi 代理已降级") : _t("Pi 代理异常"), 1, "bad", "switches", proxyWarning()] : null,
      piHealth && !piHealth.ready ? [_t("Pi 运行时没接上脱敏"), 1, "warn", "switches", piHealthDetail(piHealth)] : null,
      ossFail ? [_t("开源预检命中"), ossResult.totalFindings, "bad", "rules", _t("开源发布预检发现 {totalFindings} 处敏感内容", { totalFindings: ossResult.totalFindings })] : null
    ].filter(Boolean);
    const detail = issues.map((issue) => issue[4]).join(_t("；"));
    const ossState = !os?.available ? [_t("只读"), _t("公开版不带门禁")]
      : configError ? [_t("配置异常"), _t("需要修复")]
      : ossResult ? [_t("{ruleCount} 类", { ruleCount: os.ruleCount }), ossResult.passed ? _t("上次预检通过") : _t("上次预检 {totalFindings} 处", { totalFindings: ossResult.totalFindings })]
      : [_t("{ruleCount} 类", { ruleCount: os.ruleCount }), _t("规则就绪")];
    return h("div", { class: "dvh-app" }, h("div", { class: "dvh-home" },
      piHarness.todo({
        id: "sh-todo", count: issues.length, href: issues.length ? `${ROOT}/${issues[0][3]}` : undefined, detail,
        kinds: issues.map(([label, n, tone]) => [label, n, tone]),
        ...(loading ? { okTitle: _t("正在读取安全状态…"), okBadge: "", okText: "\u00a0" }
        : verified ? { okText: _t("最近一次 Pi 模型请求已通过本机脱敏代理") } : {
          okTitle: _t("Pi 代理待验证"), okTone: "warn", okBadge: _t("未验证"),
          okText: snapshot.proxyHealth === null ? _t("暂时无法核实 Pi 代理状态，稍后自动重试")
            : _t("尚未确认有 Pi 模型请求通过本机脱敏代理")
        })
      }),
      piHarness.section("sh-stats", _t("概况"), _t("当前状态"), ...piHarness.stats([
        [_t("LLM 出站脱敏"), maskingState, enabled ? _t("{v1}档", { v1: profileShort(c.defaultProfile) }) : _t("不脱敏")],
        [_t("开源发布门禁"), ossState[0], ossState[1]],
        [_t("共享词库"), ...(configError ? [_t("配置异常"), _t("需要修复")]
          : [_t("{lexCount} 个", { lexCount }), _t("白名单 {allowCount} 条", { allowCount })])]
      ], _t("守住两条出站口：发往外部模型前脱敏并无感还原，开源发布前按同一份词库硬阻断；词库与映射表只存在本机。"))),
      piHarness.section("sh-own", _t("防护设置"), "", piHarness.rows([
        { title: _t("开关与档位"), desc: _t("可逆脱敏、内网 IP、默认档位，保存后立即生效"), right: enabled ? profileShort(c.defaultProfile) : _t("已关闭"), href: `${ROOT}/switches` },
        { title: _t("自定义敏感词库"), desc: _t("同时保护 LLM 出站与开源发布出站"), right: _t("{lexCount} 个", { lexCount }), href: `${ROOT}/lexicon` },
        { title: _t("豁免白名单"), desc: _t("命中时不脱敏"), right: _t("{allowCount} 条", { allowCount }), href: `${ROOT}/allowlist` }
      ])),
      piHarness.section("sh-more", _t("了解更多"), "", piHarness.rows([
        { title: _t("规则与试测"), desc: _t("在线试测、开源发布隐私预检"), href: `${ROOT}/rules` },
        { title: _t("链路与源码"), desc: _t("五层防线、防护链路、核心实现文件"), href: `${ROOT}/pipeline` }
      ]))));
  }

  /* ------------------------------ 配置二级页（共用一份草稿和保存条） ------------------------------ */

  function renderConfigPart(part) {
    const details = canViewDetails();
    const d = details ? ensureDraft() : snapshot?.config;
    if (!d) return h("p", { class: "muted small", role: "status" }, _t("正在读取安全配置…"));

    const configError = snapshot?.configHealth?.ready === false;
    const editable = details && !!snapshot?.editable && !configError;
    const engineName = snapshot?.engine === "node-l1+presidio" ? "Node + Presidio" : _t("纯 Node L1");
    const lexCount = d.lexicon?.length ?? snapshot.lexiconCount ?? 0;
    const allowCount = d.allowlist?.length ?? snapshot.allowlistCount ?? 0;

    const piHealth = snapshot?.piRuntimeHealth;

    return h("div", { class: "sh-config-page", "data-sh-part": part },
      configError ? h("div", { class: "sh-error", role: "alert" }, configWarning()) : null,
      part === "switches" && snapshot.config.enabled && snapshot.config.defaultProfile !== "off" && snapshot.proxyHealth?.state === "degraded"
        ? h("div", { class: "sh-error", role: "alert" }, proxyWarning()) : null,
      part === "switches" && piHealth && !piHealth.ready ? h("div", { class: "sh-error", role: "alert" }, piHealthDetail(piHealth)) : null,
      formError ? h("div", { class: "sh-error", role: "alert" }, formError) : null,
      !details ? h("div", { class: "sh-notice" }, part === "switches" ? _t("当前为只读，无法修改配置。") : _t("当前为只读，仅显示数量。")) : null,

      part === "switches" && h("section", { class: "sh-card" },
        h("div", { class: "sh-card-head" },
          h("h3", {}, _t("基础开关与档位")),
          h("span", { class: "sh-card-sub" }, editable ? _t("保存后立即热生效") : _t("只读"))),
        h("div", { class: "sh-controls" },
          h("label", { class: "sh-check" },
            h("input", {
              type: "checkbox",
              checked: !!d.enabled,
              disabled: !editable || saving,
              onchange: (ev) => { d.enabled = ev.target.checked; paint(); }
            }),
            h("span", {}, _t("启用可逆隐私脱敏"))),
          h("label", { class: "sh-check" },
            h("input", {
              type: "checkbox",
              checked: !!d.enablePrivateIp,
              disabled: !editable || saving || !d.enabled,
              onchange: (ev) => { d.enablePrivateIp = ev.target.checked; paint(); }
            }),
            h("span", {}, _t("同时脱敏内网 IP（10.x / 172.16–31.x / 192.168.x）"))),
          h("label", { class: "sh-profile-row" },
            h("span", {}, _t("默认档位")),
            editable
              ? h("select", {
                  "aria-label": _t("默认隐私脱敏档位"),
                  disabled: saving || !d.enabled,
                  onchange: (ev) => { d.defaultProfile = ev.target.value; paint(); }
                }, d.defaultProfile === "off" ? h("option", { value: "off", selected: true, disabled: true }, _t("关闭")) : null, PROFILES.map(([k, label]) => h("option", { value: k, selected: d.defaultProfile === k }, label)))
              : h("span", { class: "muted" }, profileLabel(d.defaultProfile))))),

      part === "lexicon" && h("section", { class: "sh-card" },
        h("div", { class: "sh-card-head" },
          h("h3", {}, _t("自定义敏感词库（{lexCount}）", { lexCount })),
          h("span", { class: "sh-card-sub" }, _t("同时保护 LLM 出站与开源发布出站"))),
        editable
          ? h("div", { class: "sh-add-row" },
              h("input", {
                type: "text",
                class: "sh-term-input",
                placeholder: _t("输入敏感词（至少 2 字）"),
                "aria-label": _t("新增敏感词"),
                value: newTerm.value,
                disabled: saving,
                oninput: (ev) => { newTerm.value = ev.target.value; },
                onkeydown: (ev) => { if (ev.key === "Enter") { ev.preventDefault(); addTerm(); } }
              }),
              h("select", {
                class: "sh-term-select",
                "aria-label": _t("敏感词分类"),
                disabled: saving,
                onchange: (ev) => { newTerm.entityType = ev.target.value; }
              }, TERM_TYPES.map(([k, label]) => h("option", { value: k, selected: newTerm.entityType === k }, label))),
              h("input", {
                type: "text",
                class: "sh-term-label",
                placeholder: _t("备注（可选）"),
                "aria-label": _t("敏感词备注"),
                value: newTerm.label,
                disabled: saving,
                oninput: (ev) => { newTerm.label = ev.target.value; },
                onkeydown: (ev) => { if (ev.key === "Enter") { ev.preventDefault(); addTerm(); } }
              }),
              h("button", { type: "button", class: "btn small sh-add-btn", disabled: saving, onclick: addTerm }, _t("添加")))
          : null,
        !details ? null : lexCount
          ? h("ul", { class: "sh-lexicon" },
              d.lexicon.map((item) =>
                h("li", { class: "sh-lexicon-item" },
                  h("span", { class: "sh-lexicon-val" }, item.value),
                  h("span", { class: "sh-lexicon-tag" }, item.label || typeLabel(item.entityType)),
                  editable
                    ? h("button", {
                        type: "button",
                        class: "sh-del-btn",
                        disabled: saving,
                        "aria-label": _t("删除敏感词 {value}", { value: item.value }),
                        onclick: () => removeTerm(item.id)
                      }, _t("删除"))
                    : null)))
          : h("p", { class: "muted small" }, _t("尚未添加自定义敏感词（内置密钥、身份证、手机号、银行卡、保单号规则已自动生效）。"))),

      part === "allowlist" && h("section", { class: "sh-card" },
        h("div", { class: "sh-card-head" },
          h("h3", {}, _t("豁免白名单")),
          h("span", { class: "sh-card-sub" }, details ? _t("每行一个词条，命中时不脱敏") : _t("{allowCount} 条", { allowCount }))),
        details && h("textarea", {
          class: "sh-textarea",
          rows: "3",
          "aria-label": _t("豁免白名单"),
          disabled: !editable || saving,
          placeholder: _t("例如公开客服邮箱或测试号码"),
          value: (d.allowlist || []).join("\n"),
          oninput: (ev) => {
            d.allowlist = ev.target.value.split("\n").map((s) => s.trim()).filter(Boolean);
            shell?.querySelector(".sh-savebar")?.classList.toggle("dirty", isDirty());
          }
        })),

      editable
        ? h("div", { class: `sh-savebar${isDirty() ? " dirty" : ""}` },
            h("span", {}, _t("有未保存修改")),
            h("button", { type: "button", class: "btn primary small", disabled: saving || loading, onclick: () => void saveConfig() }, saving ? _t("保存中…") : _t("保存配置")),
            h("button", {
              type: "button",
              class: "btn small",
              disabled: saving || loading,
              onclick: () => { resetDraft(); formError = ""; paint(); }
            }, _t("放弃")))
        : null);
  }

  function renderRulesTab() {
    const details = canViewDetails();
    const d = draft || snapshot?.config;
    const ossResult = ossBusy || ossError || !snapshot?.configHealth?.ready ? null
      : !isDirty() ? snapshot.openSource?.lastScan
      : draftScan?.lexicon === d?.lexicon ? draftScan?.result : null;
    const sampleTerm = d?.lexicon?.[0]?.value || _t("内部项目代号Alpha");
    const fillSample = () => {
      const samplePhone = "139" + "2468" + "1357";
      dryInput = _t("请核对联系人手机号 {samplePhone}、邮箱 demo.user@example.com，以及关于「{sampleTerm}」的方案备注。", { samplePhone, sampleTerm });
      dryError = "";
      paint();
    };

    return h("div", { class: "sh-rules-page" },
      !details ? h("div", { class: "sh-notice" }, _t("当前为只读，试测和预检需要控制权限。")) : null,
      details && h("section", { class: "sh-card" },
        h("div", { class: "sh-card-head" },
          h("h3", {}, _t("在线试测（纯本机 · 不发外网）")),
          h("span", { class: "sh-card-sub" }, isDirty() ? _t("按当前草稿配置试跑") : _t("按当前档位（{v1}）试跑", { v1: profileShort(d?.defaultProfile) }))),
        dryError ? h("div", { class: "sh-error", role: "alert" }, dryError) : null,
        h("textarea", {
          class: "sh-textarea",
          rows: "3",
          "aria-label": _t("输入试测文本"),
          placeholder: _t("粘贴一段包含手机号、邮箱、密钥或自定义敏感词的文本，当场查看脱敏与还原效果"),
          value: dryInput,
          disabled: dryBusy,
          oninput: (ev) => { dryInput = ev.target.value; }
        }),
        h("div", { class: "sh-dry-actions" },
          h("span", { class: "muted small" }, _t("纯内存试跑，不写宿主机 Vault")),
          h("div", { class: "sh-dry-btns" },
            h("button", { type: "button", class: "btn small", disabled: dryBusy, onclick: fillSample }, _t("填入示例")),
            h("button", { type: "button", class: "btn primary small", disabled: dryBusy, onclick: () => void runDryTest() }, dryBusy ? _t("试测中…") : _t("开始试测")))),
        dryResult
          ? h("div", { class: "sh-dry-result" },
              h("div", { class: "sh-dry-badges" },
                h("span", { class: `sh-tag ${dryResult.hits.length ? "ok" : ""}` }, dryResult.hits.length ? _t("命中 {length} 项敏感信息", { length: dryResult.hits.length }) : _t("未命中敏感信息")),
                h("span", { class: `sh-tag ${dryResult.roundTripExact ? "ok" : "warn"}` }, dryResult.roundTripExact ? _t("往返还原 100% 一致") : _t("还原存在差异"))),
              h("div", {},
                h("span", { class: "sh-dry-label" }, _t("发给外部模型的文本（已脱敏）")),
                h("div", { class: "sh-dry-box" }, dryResult.anonymized)),
              dryResult.hits.length
                ? h("div", {},
                    h("span", { class: "sh-dry-label" }, _t("命中明细（仅打码预览）")),
                    h("ul", { class: "sh-hit-list" },
                      dryResult.hits.map((item) =>
                        h("li", {},
                          h("span", { class: "sh-hit-code" }, item.placeholder),
                          h("span", { class: "sh-hit-meta" }, `${_t(item.entityLabel)}${item.label ? ` · ${serverLabel(item.label)}` : ""} · ${item.source === "l1-lexicon" ? _t("自定义词库") : _t("内置规则")}`),
                          h("span", { class: "sh-hit-prev" }, item.preview)))))
                : null,
              h("div", {},
                h("span", { class: "sh-dry-label" }, _t("返回后还原给你的文本")),
                h("div", { class: "sh-dry-box" }, dryResult.restored)))
          : null),

      snapshot?.openSource?.available
        ? h("section", { class: "sh-card" },
            h("div", { class: "sh-card-head" },
              h("h3", {}, _t("开源发布隐私预检（当前仓库）")),
              h("span", { class: "sh-card-sub" }, isDirty() ? _t("按当前草稿词库扫描导出树") : _t("共享 {length} 条词库 · 强制严格档", { length: d?.lexicon?.length ?? snapshot.lexiconCount ?? 0 }))),
            h("p", { class: "muted small" }, _t("按公开导出清单模拟空桩隔离与匿名化，统一跑强校验 PII、共享词库、高熵指纹与 {binaryReviewedCount} 项已审图片校验，不触发推送。", { binaryReviewedCount: snapshot.openSource.binaryReviewedCount })),
            snapshot.configHealth?.ready === false ? h("div", { class: "sh-error", role: "alert" }, configWarning()) : null,
            ossError ? h("div", { class: "sh-error", role: "alert" }, ossError) : null,
            details && h("div", { class: "sh-dry-actions" },
              h("span", { class: "muted small" }, ossResult ? _t("上次预检耗时 {durationMs}ms · 扫描 {v2} 个导出文件", { durationMs: ossResult.durationMs, v2: ossResult.counts?.totalScanned ?? 0 }) : _t("发布前可随时一键自检")),
              h("div", { class: "sh-dry-btns" },
                h("button", { type: "button", class: "btn primary small", disabled: loading || ossBusy || snapshot.configHealth?.ready === false, onclick: () => void runOpenSourceScan() }, ossBusy ? _t("预检扫描中…") : _t("运行开源预检")))),
            ossResult
              ? h("div", { class: "sh-dry-result" },
                  h("div", { class: "sh-dry-badges" },
                    h("span", { class: `sh-tag ${ossResult.passed ? "ok" : "warn"}` }, ossResult.passed ? _t("预检未命中 · 发布前仍需语义审计") : _t("命中 {totalFindings} 处 · 已阻断", { totalFindings: ossResult.totalFindings })),
                    details && h("span", { class: "sh-tag" }, _t("导出 {v1} 项 · 排除 {v2} 项", { v1: ossResult.counts?.totalScanned ?? 0, v2: ossResult.counts?.dropped ?? 0 })),
                    details && h("span", { class: "sh-tag" }, _t("共享词库 {v1} 条", { v1: ossResult.sharedLexiconCount ?? 0 }))),
                  details && ossResult.findings?.length
                    ? h("div", {},
                        h("span", { class: "sh-dry-label" }, ossResult.truncated ? _t("命中明细（仅显示前 {length} 条，敏感值已打码）", { length: ossResult.findings.length }) : _t("命中明细（敏感值已打码）")),
                        h("ul", { class: "sh-hit-list" },
                          ossResult.findings.map((item) =>
                            h("li", {},
                              h("span", { class: "sh-hit-code" }, `${item.file}${item.line ? `:${item.line}` : ""}`),
                              h("span", { class: "sh-hit-meta" }, serverLabel(item.label)),
                              h("span", { class: "sh-hit-prev" }, item.fingerprint ? `${item.preview} (#${item.fingerprint.slice(0, 12)})` : item.preview)))))
                    : null)
              : null)
        : null,

      h("div", { class: "sh-section-head" },
        h("h2", {}, _t("五层防线")),
        h("small", {}, _t("LLM 可逆脱敏 + 开源发布硬门禁共享同一套词库与校验底座"))),
      h("div", { class: "sh-directory" },
        LAYERS.map((l) =>
          h("details", { class: "sh-layer-item" },
            h("summary", {},
              h("span", { class: "sh-ordinal" }, l.num),
              h("span", { class: "sh-layer-main" },
                h("strong", {}, l.name),
                h("small", {}, l.desc)),
              h("span", { class: "sh-layer-count" }, l.count)),
            h("div", { class: "sh-layer-body" },
              h("p", {}, l.verify),
              h("div", { class: "sh-pill-list" }, l.entities.map((e) => h("span", { class: "sh-pill" }, e))))))));
  }

  function renderPipelineTab() {
    const flow = FLOWS[flowIndex] || FLOWS[0];
    const files = snapshot?.files || [];
    const svgBox = h("div", {});
    svgBox.append(renderFlowSvg(flow, flowIndex));

    const piHealth = snapshot?.piRuntimeHealth;
    const cmpCard = h("details", {
      class: "sh-card sh-cmp-card",
      open: compareOpen,
      ontoggle: (ev) => { compareOpen = ev.currentTarget.open; }
    },
      h("summary", { class: "sh-cmp-summary" },
        h("span", { class: "sh-cmp-title" },
          h("strong", {}, _t("两条链路覆盖对比")),
          h("small", {}, _t("按运行时网络权限自动分流"))),
        h("span", { class: "sh-cmp-toggle" },
          h("span", { class: "sh-cmp-toggle-open" }, _t("展开对比")),
          h("span", { class: "sh-cmp-toggle-close" }, _t("收起")),
          h("span", { class: "sh-cmp-chev", "aria-hidden": "true" }, "▾"))),
      h("div", { class: "sh-cmp-body" },
        h("div", { class: "sh-cmp-grid", role: "table", "aria-label": _t("全链路代理与编排层兜底对比") },
          h("div", { class: "sh-cmp-head", role: "row" },
            h("div", { class: "sh-cmp-cell", role: "columnheader" },
              h("span", { class: "sh-card-sub" }, _t("防护项"))),
            h("div", { class: "sh-cmp-cell", role: "columnheader" },
              h("span", { class: "sh-cmp-col-title" }, _t("全链路代理")),
              h("span", { class: "sh-cmp-col-sub" }, "Pi · Claude")),
            h("div", { class: "sh-cmp-cell", role: "columnheader" },
              h("span", { class: "sh-cmp-col-title" }, _t("编排层兜底")),
              h("span", { class: "sh-cmp-col-sub" }, _t("Codex 等 3 个")))),
          COMPARE_ROWS.map((row) =>
            h("div", { class: "sh-cmp-row", role: "row" },
              h("div", { class: "sh-cmp-cell", role: "rowheader" },
                h("span", { class: "sh-cmp-label" }, row.label)),
              h("div", { class: "sh-cmp-cell sh-cmp-val", role: "cell" },
                h("span", { class: `sh-cap-chip ${row.proxy.cls}` }, capChipText(row.proxy))),
              h("div", { class: "sh-cmp-cell sh-cmp-val", role: "cell" },
                h("span", { class: `sh-cap-chip ${row.appio.cls}` }, capChipText(row.appio)))))),
        h("details", {
          class: "sh-fold",
          open: compareNotesOpen,
          ontoggle: (ev) => { compareNotesOpen = ev.currentTarget.open; }
        },
          h("summary", {},
            h("span", {}, _t("查看全部说明与使用建议")),
            h("span", { class: "sh-cmp-chev", "aria-hidden": "true" }, "▾")),
          h("div", { class: "sh-fold-body" },
            COMPARE_NOTES.map((item) =>
              h("div", { class: "sh-fold-item" },
                h("strong", {}, item.title),
                item.lines.map((line) => h("p", {}, line))))))));
    return h("div", { class: "sh-pipeline-page" },
      cmpCard,
      h("div", { class: "sh-flow-tabs", role: "group", "aria-label": _t("防护链路切换") },
        FLOWS.map((f, i) =>
          h("button", {
            type: "button",
            "aria-pressed": String(i === flowIndex),
            onclick: () => { flowIndex = i; paint(); }
          }, f.tab))),
      flowIndex === 0 && piHealth
        ? h("div", { class: piHealth.ready ? "sh-notice" : "sh-error", role: piHealth.ready ? "status" : "alert" }, piHealthDetail(piHealth))
        : null,
      h("section", { class: "sh-card" },
        h("h3", {}, flow.title),
        h("div", { class: "sh-cap-strip" },
          flow.tags.map((t) => h("span", { class: `sh-cap-chip ${t.cls}` }, capChipText(t)))),
        svgBox),

      h("div", { class: "sh-section-head" },
        h("h2", {}, _t("核心实现文件")),
        h("small", {}, _t("{length} 个白名单只读文件", { length: files.length }))),
      files.length
        ? h("div", { class: "sh-file-list" },
            files.map((f) =>
              h("button", {
                type: "button",
                class: "sh-file-btn",
                disabled: f.available === false,
                onclick: () => navigate(`${ROOT}/file-${f.id}`)
              },
              h("span", {},
                h("strong", {}, _t(f.name)),
                h("small", {}, f.path)),
              h("em", {}, f.available === false ? _t("不可用") : _t("阅读 →")))))
        : h("p", { class: "muted small" }, loading ? _t("正在加载文件列表…") : _t("暂无可查阅文件")));
  }

  function renderFileView(id) {
    if (fileState.id !== id && !fileState.loading) void loadFile(id);
    if (fileState.loading) return h("p", { class: "muted small", role: "status" }, _t("正在读取源码…"));
    if (fileState.error) {
      return h("div", {},
        h("div", { class: "sh-error", role: "alert" }, fileState.error),
        h("button", { type: "button", class: "btn small", onclick: () => void loadFile(id) }, _t("重新读取")));
    }
    const f = fileState.data;
    if (!f) return h("p", { class: "muted small" }, _t("未找到该文件。"));
    return h("div", {},
      h("p", { class: "sh-source-path" }, `${f.path} · SHA-256 ${String(f.sha256 || "").slice(0, 12)}`),
      h("article", { class: "sh-reader" }, h("pre", { class: "sh-code" }, highlightCode(f.content))));
  }

  function paint() {
    if (!shell || !contentEl) return;
    const r = routeInfo();
    const titleEl = shell.querySelector(".sh-desktop-title");
    if (titleEl) titleEl.hidden = r.kind !== "root";
    const header = shell.closest(".settings-app")?.querySelector(".settings-app-head");
    if (header) {
      if (r.kind !== "root") header.setAttribute("data-security-harness-inner", "true");
      else header.removeAttribute("data-security-harness-inner");
      const h1 = header.querySelector(".settings-app-title h1");
      const nav = navigation();
      if (h1 && (window.matchMedia("(max-width: 760px)").matches || nav.internal)) h1.textContent = nav.title;
      const back = header.querySelector(".settings-back");
      if (back) {
        back.setAttribute("href", nav.backHref);
        back.setAttribute("aria-label", nav.backLabel);
      }
    }
    if (loadError && usesConfig(r)) {
      contentEl.replaceChildren(h("div", {},
        h("div", { class: "sh-error", role: "alert" }, loadError),
        h("button", { type: "button", class: "btn small", onclick: () => void loadSnapshot(true) }, _t("重试"))));
    } else if (detailPage(r) && (loading || !snapshot || document.hidden)) {
      contentEl.replaceChildren(piHarness.skeleton(2, _t("正在读取安全配置…")));
    } else if (r.kind === "file") {
      contentEl.replaceChildren(renderFileView(r.id));
    } else if (r.kind === "sub" && r.sub === "rules") {
      contentEl.replaceChildren(renderRulesTab());
    } else if (r.kind === "sub" && r.sub === "pipeline") {
      contentEl.replaceChildren(renderPipelineTab());
    } else if (r.kind === "sub") {
      contentEl.replaceChildren(renderConfigPart(r.sub));
    } else {
      contentEl.replaceChildren(homeView());
    }
  }

  function render() {
    if (!shell) {
      contentEl = h("div", { class: "sh-content" });
      shell = h("section", { class: "sh-app", "aria-label": _t("安全 harness") },
        h("div", { class: "sh-desktop-title" }, _t("安全 harness")),
        contentEl);
    }
    // 桌面可以在 #/settings 下恢复安全页，站内返回也可能不触发 hashchange。
    const route = typeof ui !== "undefined" ? ui.routeGeneration ?? location.hash : location.hash;
    const entered = lastRoute !== route || !shell.isConnected;
    lastRoute = route;
    if (entered && usesConfig()) void loadSnapshot(true);
    else if (!snapshot && !loading && !loadError) void loadSnapshot();
    paint();
    return shell;
  }

  window.addEventListener("hashchange", () => {
    if (!checkVisible()) clearTimeout(healthTimer);
    if (location.hash.startsWith(ROOT + "/") && shell?.isConnected) paint();
  });
  // 任一请求都可能先发现登录失效，不能等下一次权限轮询再隐藏词条。
  document.addEventListener("gui-auth-required", () => {
    clearTimeout(healthTimer);
    reloadPending = false;
    clearPrivateState();
    loadError = _t("登录已失效，请重新登录");
    paint();
  });
  document.addEventListener("gui-auth-restored", () => {
    if (configVisible()) void loadSnapshot(true);
  });
  document.addEventListener("visibilitychange", () => {
    if (configVisible()) void loadSnapshot(true);
    else {
      clearTimeout(healthTimer);
      if (shell?.isConnected && detailPage(routeInfo())) paint();
    }
  });

  window.piSecurityHarness = { render, navigation };
  window.piRouteModules?.register("security-harness", { render });
})();
