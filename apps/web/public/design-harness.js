"use strict";
// Settings → 基础 → 设计 harness. Document reader with quoted session creation; no source text is executed.
(()=>{

const FILES=[{"name": "入口说明", "path": "docs/design/README.md"}, {"name": "五条设计原则", "path": "docs/design/ui-principles.md"}, {"name": "人工检查项", "path": "docs/design/platform-baseline.md"}, {"name": "全局导航", "path": "docs/design/patterns/global-navigation.md"}, {"name": "页内标签", "path": "docs/design/patterns/in-page-tabs.md"}, {"name": "输入弹层", "path": "docs/design/patterns/input-sheet.md"}, {"name": "会话消息与折叠", "path": "docs/design/patterns/message-and-collapse.md"}, {"name": "主样式表", "path": "apps/web/public/styles.css"}, {"name": "应用风格说明", "path": "apps/web/.design/design-system.md"}, {"name": "变量快照", "path": "apps/web/.design/design-tokens.css"}, {"name": "历史问题基线", "path": "apps/web/.design/ratchet-baseline.json"}, {"name": "界面打磨流程", "path": "skills/platform/ui-design-refinement/SKILL.md"}, {"name": "变量同步工具", "path": "skills/platform/ui-design-refinement/scripts/style.mjs"}, {"name": "棘轮检查工具", "path": "scripts/design-ratchet.mjs"}, {"name": "规则复核工具", "path": "scripts/design-review.mjs"}, {"name": "文档检查", "path": "scripts/test/design-docs.test.mjs"}, {"name": "检查调度", "path": "scripts/test-plan.mjs"}, {"name": "后台 UI 评审", "path": "apps/web/src/self-heal/ui-review.ts"}, {"name": "界面裁定与升格机制", "path": "docs/requirements/self-heal/ui-rulings.md"}, {"name": "错题本实际样式", "path": "apps/wrong-book/styles.css"}, {"name": "错题本风格说明", "path": "apps/wrong-book/.design/design-system.md"}, {"name": "继承一致性门禁", "path": "scripts/test/design-ratchet.test.mjs"}, {"name": "对比度检查", "path": "scripts/test/design-contrast.test.mjs"}, {"name": "存量迁移工具", "path": "scripts/design-migrate.mjs"}, {"name": "变更日志", "path": "docs/design/CHANGELOG.md"}];

const LAYERS=[
{name:'原则',num:'01',count:'5 条原则',desc:'决定什么值得做，遇到分歧怎么取舍。',owner:'人做取舍 · AI 辅助判断',update:'新的产品取舍经你确认后，AI 更新原则正文；保持五条以内。',consume:'设计 AI 阅读并用于方案取舍；后台 UI 评审将原则加入评审提示词。',status:'现有五条原则已收敛：取舍、一致、稳、内容实色、看得清点得到。',files:[1,0]},
{name:'统一变量',num:'02',count:'主界面 + 5 个子应用',desc:'让颜色、字号、圆角和层级有同一个出处。',owner:'浏览器呈现 · 工具同步与检查',update:'先改主样式表 TOKENS 区段；执行 sync 生成快照，再执行 inherit 同步子应用。',consume:'浏览器读取实际 CSS；AI 通过变量快照了解风格；棘轮工具扫描新增违规，对比度检查核对文字色与底色。',status:'当前检查结果见“现状”；共享块一致不等于最终渲染一致。旧问题仍需逐步清理。',files:[7,9,8,12,10,13,22,23]},
{name:'交互模式',num:'03',count:'4 类常用模式',desc:'把导航、标签和弹层的共同做法固定下来。',owner:'AI 实现 · 人与 AI 评审',update:'你确认交互决定后，AI 更新对应模式页，并填写复核日期。相同做法并到已有模式中。',consume:'设计 AI 按模式实现；界面打磨报告引用模式编号；后台 UI 评审读取四个模式页。',status:'4 个模式页已登记复核日期。复核日期与超期数量见“现状”；不代表每个页面都已通过验收。',files:[3,4,5,6,17]},
{name:'人工检查',num:'04',count:'14 项体验检查',desc:'把机器难判断的体验，留给真实页面验收。',owner:'人判断 · AI 辅助核对',update:'确实不能自动化、也无法并入已有模式的规则，经确认后才加入清单；标明级别、检查方法和复核日期。',consume:'AI 对照实际页面做体检；报告工具核对引用编号；复核工具列出到期规则。',status:'14 项检查已整理；连同 4 个模式一起由复核工具检查，结果见“现状”。',files:[2,14,15,11,18]}
];
const STEPS=[
['读现状','AI · 先理解','读取应用风格、变量与交互规则，明确需求和影响范围。','输入：你的需求 + 现有规范；产出：设计方向。',[0,8,9]],
['选方案','你 · 确认设计','先用可交互原型看效果，再做选择。选定方案后才修改应用源码。','输入：设计方向；产出：你确认的原型。',[11,1]],
['实现与同步','AI + 工具','留改前快照，修改实际 CSS 与页面代码；执行 sync 更新变量快照，执行 inherit 同步子应用。','输入：已确认方案；产出：实现代码 + 更新后的快照。',[7,12,9]],
['检查与验收','工具 + AI + 你','棘轮检查新增违规，文档检查同步性；平台浏览器查看真实页面和交互，生成前后对比。','输入：实际代码；产出：检查结果与验收报告。',[13,15,16,2]],
['发布与复核','你确认 · 持续维护','发布需要单独确认。此后后台评审检查界面变化，规则复核工具列出需要重新审视的条目。','输入：已验收代码；产出：线上版本、问题建议与规则复核清单。',[17,14]]
];
let shell,app;let layer=null;let catalog=null,loading=false,loadError='';let fileGeneration=0;
function esc(v){return String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function cards(){return '<div class="dh-directory">'+LAYERS.map((l,i)=>`<button class="file dh-layer" data-action="openLayer(${i})"><span class="dh-ordinal">${l.num}</span><span><strong>${l.name}</strong><small>${l.desc}</small></span><span class="dh-count">${['5 条','共享变量','4 类','14 项'][i]}</span><em aria-hidden="true">→</em></button>`).join('')+'</div>';}
function fileRows(ids){return ids.map(i=>`<button class="file" data-action="readFile(${i})"><span><strong>${esc(FILES[i].name)}</strong><small>${esc(FILES[i].path)}</small></span><em>${FILES[i].available===false?'不可用':'阅读 →'}</em></button>`).join('');}
function checks(){if(!catalog)return '<p class="muted">正在读取检查结果…</p>';const c=catalog.checks;
const labels={passed:'检查通过',failed:'需要处理',unavailable:'当前不可用',due:'待复核'};
const totals=Object.entries(c.ratchet.totals).map(([k,v])=>({ 'color-literal':'色值','font-size-px':'字号','radius-px':'圆角','z-index-literal':'层级','base-token-redefine':'基础变量覆盖','inline-style-literal':'JS 内联色值' }[k]||k)+' '+v.toLocaleString()).join(' · ');
const current=c.inheritance.apps.filter(a=>a.status==='current').length;
const row=(ok,mark,title,tag,text)=>`<div class="check-row"><span class="check-ico ${ok?'':'warn'}" aria-hidden="true">${ok?'✓':mark}</span><div><h3>${title} <span class="tag ${ok?'':'warn'}">${tag}</span></h3><p>${text}</p></div></div>`;
return `<div class="check-list">${row(c.ratchet.status==='passed','!','样式违规',labels[c.ratchet.status],c.ratchet.status==='passed'?'未新增违规。'+(totals?'存量：'+esc(totals):''):c.ratchet.status==='failed'?c.ratchet.violations+' 项新增违规需要处理。':'源文件或检查工具不可用，无法完成样式检查。')}${row(c.inheritance.status==='passed','!','子应用继承',c.inheritance.status==='passed'?'已同步':labels[c.inheritance.status],`${current} / ${c.inheritance.apps.length} 个子应用的共享变量块与平台一致；本地覆盖另行核对。`)}${row(c.rules.status==='passed','!','规则复核',c.rules.status==='passed'?'无超期项':labels[c.rules.status],`${c.rules.total??'—'} 项规则，${c.rules.overdue??'—'} 项超过 90 天未复核；不代表全页面体验验收。`)}</div>`;}

const LOOPS=[
{title:'实现有问题 → 改代码，补防线',trigger:'浏览器验收、用户反馈或夜检评审发现：页面实现不符合已经确认的规范。',decision:'AI 核实问题并提出修法；你确认方案与发布。检查失败先修复，再重跑相关验证。',write:'修改受影响的页面和样式；适合自动检查的问题补测试或棘轮规则。清掉旧违规后，再执行 --update 收紧存量基线。',next:'下一轮门禁按新测试拦同类错误；后台评审继续读取设计原则与模式。',state:'已实现：棘轮、对比度检查与文档检查接入门禁；修复与发布仍按确认流程执行。',files:[13,22,10,15,16]},
{title:'设计例外 → 留裁定，避免反复误报',trigger:'UI 自愈认为有问题，但你判断这是有意为之、影响很小，或规范需要调整。',decision:'你在 UI 自愈结论上选择“不修复”并说明原因；“修复后不上线”不等于认可问题。',write:'系统记录页面、原则、元素、问题与原因，形成可撤销的裁定。默认仅本页；选择“规范该调整”则作为全站先例。',next:'下一次夜检读取裁定作为优先依据；同页面/全站范围、同原则、同元素的问题由代码兜底放行。撤销后恢复检查。',state:'已实现：裁定进入评审提示词，并有代码过滤；本次未读取线上裁定条数或实际命中记录。',files:[18,17]},
{title:'规则过时 → 改规范，让系统一起更新',trigger:'多条裁定反复指向同一条规范，或规则超过 90 天需要复核。',decision:'人复核：还成立吗？还有人踩吗？能交给机器吗？新规则先确认有用户依据，优先合并或自动化。',write:'经确认后修改原则、交互模式或人工清单，填写复核日期；能自动化就补 token / 测试。规则已调整时，撤掉对应临时裁定。',next:'后续设计 AI 与后台评审读取新正文，门禁执行新检查；不适用的旧规则删除并记录去向。',state:'已实现：准入规则、复核清单与文档检查；复核决策、规范升格和清理裁定需要人推动。',files:[0,14,1,2,18]}
];
let loopIndex=0;
function loopPanel(index=loopIndex){const l=LOOPS[index];return `<h3>${l.title}</h3><p>${l.trigger}</p><details class="loop-evidence inherit-more"><summary>谁来判断、写回哪里、下轮如何生效</summary><dl class="pairs"><dt>谁来判断</dt><dd>${l.decision}</dd><dt>写回哪里</dt><dd>${l.write}</dd><dt>下轮生效</dt><dd>${l.next}</dd></dl></details><p><b>实现情况：</b>${l.state}</p><details class="loop-evidence"><summary>查看这条回路的依据文件</summary>${fileRows(l.files)}</details>`;}
function loopSection(){return `<section class="loop" id="iteration-loop"><div class="loop-title"><h2>问题如何改进下一轮</h2><span>迭代闭环</span></div><p class="muted">发现问题后，修实现、留例外，或调整规范；结果必须写回，才能影响下一轮。</p><div class="cycle"><div><b>01 · 发现信号 →</b><small>用户反馈、真实验收、夜检评审、规则复核</small></div><div><b>02 · 核实与裁决 →</b><small>AI 核实，人决定修复、接受例外或调整规则</small></div><div><b>03 · 写回与验证 →</b><small>修改代码 / 规范，或记录裁定；变更后再验证</small></div><div><b>04 · 下一轮使用 ↴</b><small>新检查、新规范、已接受的先例共同生效</small></div></div><div class="return">↶ 再次观察与评审，回到「发现信号」；验证未通过则返回修复。</div><div class="loop-tabs" role="group" aria-label="迭代回路"><button data-loop-index="0" data-action="chooseLoop(0)" aria-pressed="${loopIndex===0}">实现有问题</button><button data-loop-index="2" data-action="chooseLoop(2)" aria-pressed="${loopIndex===2}">规则过时</button></div><div class="loop-case" id="loop-case">${loopPanel()}</div><div class="loop-meta"><span>自动：检查 / 先例读取与过滤</span><span>人主导：裁决 / 规范升格 / 发布</span><span>按需：90 天规则复核清单</span></div><p class="loop-boundary">夜检按平台配置运行，并非实时监控。“已出修复方案”只代表发现并记录，不能当作已修好；UI 评审记录的版本、样式存量基线与规则复核日期是不同记录。</p></section>`;}
function chooseLoop(i){loopIndex=i;shell.querySelector('#loop-case').innerHTML=loopPanel();shell.querySelectorAll('[aria-label="迭代回路"] button').forEach(b=>b.setAttribute('aria-pressed',String(i===Number(b.dataset.loopIndex))));}


const INHERITANCE=[
{label:'改共享字号',title:'共享变量：先同步副本，再由引用处生效',intro:'例如修改平台最小字号 --fs-sm。这里展示现有传播方式，不执行实际修改。',route:[['修改源头','在主样式表 TOKENS 区段修改 --fs-sm。'],['同步副本','对主界面运行 sync；运行 inherit --all --write 更新子应用共享区段；再逐个 sync 更新各子应用变量快照。'],['页面使用','主界面与子应用中引用该变量的样式随新 CSS 生效；字号写死为 px 的旧样式不会跟随。'],['核对与发布','inherit --all --check 检查副本是否一致，相关门禁与浏览器检查通过后，再确认发布。']],override:'子应用样式表先放平台共享块，再放自己的定义。同名、同优先级时，后面的定义覆盖前面；局部作用域和夜间主题还可能覆盖。共享块一致，不等于最终显示一致。',scope:'目前只复制浅色 :root 中的共享状态色、字号、间距、层级与触控尺寸；不会复制完整明暗主题。',gap:'工具同步需要主动执行；门禁检查共享块是否过期，但不会替你更新文件，也不保证每个组件都引用了变量。',files:[7,12,9,21]},
{label:'改平台主色',title:'品牌变量：主界面统一，子应用保留自己的气质',intro:'例如修改主色 --accent。它不在当前子应用共享变量清单里。',route:[['修改源头','在主界面 TOKENS 区段修改主色，必要时一起调整夜间色。'],['主界面继承','引用 --accent 的主界面组件使用同一变量，手机与桌面共用基础色板。'],['更新快照','执行主界面 sync，让之后读风格、做原型的 AI 拿到新色值。'],['子应用边界','子应用主色不会随 inherit 一起变化。若要全应用改色，需要逐应用确认影响、修改并验收。']],override:'子应用自己的色板与圆角保留。不要把“继承公共基础”理解成“所有应用必须同一种颜色”。',scope:'主色、底色、应用圆角等品牌表达不是当前共享同步范围。',gap:'主界面仍有历史硬编码颜色；这些位置不会因改主色自动变化，需要按影响范围检查。',files:[7,12,20]},
{label:'改交互规范',title:'文字规范：下一轮读取新规则，旧页面需要逐项落地',intro:'例如调整二级页导航规则。修改文档不会直接改变任何页面。',route:[['修改权威正文','经你确认后，只在对应原则、模式或人工检查清单中更新规则，填写复核日期。'],['下次被读取','设计 AI 按技能读规范；后台 UI 评审读取原则与模式；人工清单由体检与报告流程使用。'],['列受影响页面','AI 需要找出受影响页面和组件，逐项修改；能自动检查的规则补进测试或棘轮。'],['验证再回到闭环','验证实现是否符合新规则；评审如仍引用旧例外，需人工复核并撤销对应裁定。']],override:'已接受的裁定在夜检里优先于正文。规范调整后要清理不再适用的裁定，否则新规则可能继续被例外放行。',scope:'跨页面设计原则应一致；具体应用的气质由各自风格说明补充，实际页面行为仍由代码决定。',gap:'目前没有自动扫描全部页面并修正的继承机制，也没有自动更新所有应用风格说明。文档检查能查部分引用和体量，不能证明所有界面已符合新规范。',files:[1,2,3,11,17,18,15]}
];
let inheritIndex=0;
function inheritPanel(){const x=INHERITANCE[inheritIndex];return `<h3>${x.title}</h3><p>${x.intro}</p><ol class="inherit-route">${x.route.map((r,i)=>`<li><span>${i+1}</span><div><b>${r[0]}</b><p>${r[1]}</p></div></li>`).join('')}</ol><details class="loop-evidence inherit-more"><summary>继承范围、覆盖关系与当前边界</summary><dl class="pairs"><dt>继承范围</dt><dd>${x.scope}</dd><dt>覆盖关系</dt><dd>${x.override}</dd><dt>当前边界</dt><dd>${x.gap}</dd></dl></details><details class="loop-evidence"><summary>查看继承依据与检查文件</summary>${fileRows(x.files)}</details>`;}
function inheritanceSection(){return `<section class="loop" id="inheritance"><div class="loop-title"><h2>基础规范如何继承</h2><span>继承与传播</span></div><p class="muted">按修改类型看传播路径：CSS 引用自动取值，副本靠工具同步，交互规则靠代码落地。</p><div class="loop-tabs" role="group" aria-label="基础规范继承"><button data-action="chooseInheritance(0)" aria-pressed="${inheritIndex===0}">改共享字号</button><button data-action="chooseInheritance(1)" aria-pressed="${inheritIndex===1}">改平台主色</button><button data-action="chooseInheritance(2)" aria-pressed="${inheritIndex===2}">改交互规范</button></div><div class="loop-case" id="inherit-case">${inheritPanel()}</div><div class="loop-meta"><span>自动：CSS 变量引用</span><span>工具：共享块与快照同步</span><span>人工：交互落地与例外清理</span></div></section>`;}
function chooseInheritance(i){inheritIndex=i;shell.querySelector('#inherit-case').innerHTML=inheritPanel();shell.querySelectorAll('[aria-label="基础规范继承"] button').forEach((b,j)=>b.setAttribute('aria-pressed',String(i===j)));}

const SECTIONS=[['overview','规范'],['workflow','流程与迭代'],['status','检查与变更']];
let section='overview';
const sectionScroll={},sectionDetails={};
const ROOT='#/settings/designharness',TAB_STATE='piDesignHarnessTabs';
let activeRoute='',filePage=null,readerScroll=0,entrySection='overview',tabLayer=false,tabOwner='';
const editors=new Map();
function routeInfo(){const token=location.hash.startsWith(ROOT+'/')?location.hash.slice(ROOT.length+1):'';const m=/^(layer|file|quote)-(\d+)(?:-from-(\d+))?$/.exec(token);if(!m)return{kind:'root',key:'root'};const id=Number(m[2]),parent=m[3]===undefined?null:Number(m[3]);if(m[1]==='layer'&&!LAYERS[id]||m[1]!=='layer'&&!FILES[id]||parent!==null&&!LAYERS[parent])return{kind:'root',key:'root'};return{kind:m[1],id,parent,key:token};}
function pageRoute(kind,id,parent=layer){return `${ROOT}/${kind}-${id}${kind!=='layer'&&parent!==null?'-from-'+parent:''}`;}
function navigate(hash){if(location.hash===hash){activeRoute='';syncRoute();return;}if(window.piRouter?.navigate)window.piRouter.navigate(hash);else location.hash=hash;}
function navigation(){const r=routeInfo();return{internal:r.kind!=='root',title:r.kind==='layer'?LAYERS[r.id].name:r.kind==='file'?FILES[r.id].name:r.kind==='quote'?'引用并修改':'设计 harness',backHref:r.kind==='quote'?pageRoute('file',r.id,r.parent):r.kind==='file'&&r.parent!==null?pageRoute('layer',r.parent):r.kind==='root'?'#/settings':ROOT,backLabel:r.kind==='quote'?'返回文档':r.kind==='file'&&r.parent!==null?'返回'+LAYERS[r.parent].name:r.kind==='root'?(tabLayer?'返回进入时的标签':'返回设置'):'返回设计 harness'};}
function historyOwner(){const n=history.state?.piNav;return n?`${n.gen}:${n.idx}`:ROOT;}
function syncTabLayer(){if(location.hash!==ROOT)return;if(window.piTabHistory){const owner=historyOwner();if(history.state?.[TAB_STATE]?.owner!==owner){window.piTabHistory.beginPage?.();history.replaceState({...history.state,[TAB_STATE]:{owner}},'',location.href);}tabOwner=owner;return;}const owner=historyOwner(),marker=history.state?.[TAB_STATE];if(marker?.owner===owner){tabOwner=owner;entrySection=marker.entry;section=marker.current;tabLayer=true;}else if(tabOwner!==owner){tabOwner=owner;entrySection=section;tabLayer=false;if(marker){const state={...history.state};delete state[TAB_STATE];history.replaceState(state,'',location.href);}}}
function mainSection(){return section==='workflow'||section==='loop'?'workflow':section==='status'||section==='log'?'status':'overview';}
function subNavigation(){const group=mainSection();if(group==='overview')return'';const items=group==='workflow'?[['workflow','设计流程'],['loop','持续改进']]:[['status','当前检查'],['log','变更日志']];return `<div class="inpage-tabs dh-subnav" data-tab-nav="design-harness-sub" role="tablist" aria-label="${group==='workflow'?'流程分区':'检查分区'}">${items.map(([id,label])=>`<button role="tab" aria-selected="${section===id}" data-action="goSection('${id}')">${label}</button>`).join('')}</div>`;}
function renderNavigation(){const n=shell.querySelector('#section-nav');n.hidden=routeInfo().kind!=='root';n.className='section-nav';n.innerHTML='<div class="inpage-tabs dh-primary-tabs" role="tablist" aria-label="内容分区" data-tab-nav="design-harness">'+SECTIONS.map(([id,name])=>`<button role="tab" id="nav-${id}" aria-controls="section-panel" aria-selected="${mainSection()===id}" tabindex="${mainSection()===id?0:-1}" data-action="goSection('${id}')">${name}</button>`).join('')+'</div>';}
function sectionTitle(title,desc){return `<div class="section-heading"><h2>${esc(title)}</h2><p class="muted">${esc(desc)}</p></div>`;}
function overview(){return '<p class="dh-purpose muted">原则定取舍，规范定做法，真实验收看体验。</p><div class="section-head"><h2>基础规范</h2><small>四层 · 同一套设计</small></div>'+cards()+latestChange()+`<details class="panel dh-all-files"><summary>查阅全部 ${FILES.length} 个核心文件</summary><div class="file-list">${fileRows(FILES.map((_,i)=>i))}</div></details>`;}
function workflow(){return sectionTitle('从需求到上线','先确认设计，再实现和验收；发布需要单独确认。')+`<ol class="dh-steps">${STEPS.map((s,i)=>`<li><span class="dh-step-number">0${i+1}</span><div><h3>${s[0]}</h3><p class="muted">${s[1]}</p><p>${s[2]}</p><p class="muted">${s[3]}</p><details><summary>关联依据</summary>${fileRows(s[4])}</details></div></li>`).join('')}</ol>`;}
function statusView(){const when=catalog?new Date(catalog.generatedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})+'（北京时间）':'正在读取';return sectionTitle('检查现状','先看检查范围，再判断结果。源码检查不能代替真实页面验收。')+`<div class="refresh-row"><span class="muted">${when} · 缓存 10 秒</span><button class="quiet" data-action="refreshCatalog()" ${loading?'disabled':''}>${loading?'正在读取…':'刷新检查 ↻'}</button></div>`+checks()+`<section class="panel dh-experience-boundary"><h3>真实界面验收 <span class="tag neutral">未包含在本检查中</span></h3><p class="muted">需另查多端、主题、滚动、输入和失败状态，不能由上方三项推导“体验通过”。</p></section><details class="panel fold"><summary>检查范围与缓存说明<span class="chev" aria-hidden="true">›</span></summary><p class="muted">结果来自运行版本的源码和白名单工具，最多缓存 10 秒。未读取线上裁定条数或真实命中记录；共享块一致不代表所有组件使用了变量。</p></details><details class="panel dh-all-files"><summary>查阅全部 ${FILES.length} 个核心文件</summary><div class="file-list">${fileRows(FILES.map((_,i)=>i))}</div></details>`;}
const LOOP_AREAS=[['exceptions','特例规则'],['iteration','迭代机制'],['inherit','继承关系']];
let loopArea='exceptions';
function exceptionsView(){return `<section class="loop"><h3>让已接受的例外成为后续依据</h3><div class="loop-case">${loopPanel(1)}</div><p class="loop-boundary">这里只说明机制，不代表已读取线上裁定数量或真实命中记录。</p></section>`;}
function loopView(){const views={exceptions:exceptionsView,iteration:loopSection,inherit:inheritanceSection};return sectionTitle('持续改进','实现有问题就修实现；规则不适用就修规范。已接受的例外按范围沿用。')+`<div class="loop-area-nav rt-chips" role="group" aria-label="Loop 分区">${LOOP_AREAS.map(([id,label])=>`<button class="filter-chip" aria-pressed="${id===loopArea}" data-action="chooseLoopArea('${id}')">${label}</button>`).join('')}</div><div id="loop-area-content">${views[loopArea]()}</div>`;}
function chooseLoopArea(id){loopArea=id;home();scrollContent(0);}
function goLoop(id){loopArea=id;goSection('loop');}
function changeSummary(e){return (e.why||'规范已更新，可查看原因、依据与关联文件。').split(/[。；\n]/)[0]+'。';}
function latestChange(){const e=catalog?.changelog?.entries?.[0];if(!catalog)return '<section class="latest" aria-busy="'+loading+'"><p class="muted">'+(loadError?'最近变更尚未加载，请重试。':'正在读取最近变更…')+'</p></section>';if(!e)return '<section class="latest"><h3>最近变更</h3><p class="muted">'+(catalog.changelog?.status==='unavailable'?'暂时无法读取记录，请重试。':'还没有变更记录。')+'</p></section>';return `<section class="dh-recent"><div class="section-head"><h2>最近变更</h2><button class="quiet" data-action="goSection('log')">查看全部 →</button></div><button class="latest" data-action="goSection('log')"><time>${esc(e.date)}</time><h3>${esc(e.title)}</h3><p>${esc(changeSummary(e))}</p><footer><span>涉及 ${e.files.length} 个文件</span><span>查看原因与依据 →</span></footer></button></section>`;}
function logFile(f){const name=f.name||f.path.split('/').pop();return f.id!==null?`<button class="file" data-action="readFile(${Number(f.id)})"><span><strong>${esc(name)}</strong><small>${esc(f.path)}</small></span><em>阅读 →</em></button>`:`<div class="file"><span><strong>${esc(name)}</strong><small>${esc(f.path)}</small></span></div>`;}
function logView(){const head=sectionTitle('变更日志','一眼了解变化，需要时再追溯原因、依据和技术详情。');if(!catalog)return head+'<p class="muted">正在读取…</p>';const list=catalog.changelog?.entries||[];if(!list.length)return head+`<section class="panel"><h3>${catalog.changelog?.status==='unavailable'?'暂时无法读取变更记录':'还没有变更记录'}</h3><p class="muted">${catalog.changelog?.status==='unavailable'?'请稍后重试，或阅读原文。':'规范第一次更新后，这里会显示改动、原因和依据。'}</p><button class="quiet" data-action="refreshCatalog()">重新读取</button></section><button class="quiet" data-action="readFile(24)">阅读变更日志原文 →</button>`;return head+'<div class="dh-log-list">'+list.map(e=>`<article class="log-item"><time>${esc(e.date)}</time><h3>${esc(e.title)}</h3><p class="muted">${esc(changeSummary(e))}</p><details><summary>原因与依据</summary><h3>为什么改</h3><p>${esc(e.why||'尚未填写')}</p><h3>依据</h3><p>${esc(e.source||'尚未填写')}</p><details><summary>关联文件与完整说明</summary>${e.files.map(logFile).join('')}</details></details></article>`).join('')+'</div><button class="quiet" data-action="readFile(24)">阅读变更日志原文 →</button>';}
function home(){currentFile=null;layer=null;renderNavigation();const back=shell.closest('.settings-app')?.querySelector('.settings-back');if(back)back.setAttribute('aria-label',navigation().backLabel);const views={overview,workflow,loop:loopView,status:statusView,log:logView};app.innerHTML=subNavigation()+`<section id="section-panel" role="tabpanel" aria-labelledby="nav-${mainSection()}">${views[section]()}</section>`;shell.querySelectorAll('.loop-tabs').forEach(n=>{n.classList.add('rt-chips');n.querySelectorAll('button').forEach(b=>b.classList.add('filter-chip'));});app.querySelectorAll('details').forEach((d,i)=>d.open=!!sectionDetails[section]?.[i]);window.piSegSync?.();}
function setTabState(id){if(id===section)return;const previous=section;sectionScroll[previous]=scrollPosition();sectionDetails[previous]=[...app.querySelectorAll('details')].map(d=>d.open);section=id;if(window.piTabHistory){home();window.piTabHistory.sync();scrollContent(sectionScroll[id]||0);return;}try{if(!tabLayer&&id!==entrySection){tabOwner=historyOwner();history.pushState({...history.state,[TAB_STATE]:{owner:tabOwner,entry:entrySection,current:id}},'',location.href);tabLayer=true;}else if(tabLayer&&id===entrySection){history.back();tabLayer=false;}else if(tabLayer){history.replaceState({...history.state,[TAB_STATE]:{owner:tabOwner,entry:entrySection,current:id}},'',location.href);}}catch{/* View switching remains usable if history is unavailable. */}home();scrollContent(sectionScroll[id]||0);}
function goSection(id){if(routeInfo().kind!=='root'){section=id;navigate(ROOT);return;}setTabState(id);}
function openLayer(i){sectionScroll[section]=scrollPosition();navigate(pageRoute('layer',i));}
function paintLayer(i){layer=i;currentFile=null;renderNavigation();const l=LAYERS[i];app.innerHTML=`<div class="detail-title"><p class="intro">${l.desc}</p></div><div class="file-list">${fileRows(l.files)}</div><details class="panel"><summary>如何工作与当前边界</summary><dl class="pairs"><dt>谁负责</dt><dd>${l.owner}</dd><dt>如何更新</dt><dd>${l.update}</dd><dt>谁来使用</dt><dd>${l.consume}</dd></dl><p class="muted">${l.status}</p></details>`;scrollContent(0);}
let currentFile=null;
function scrollPosition(){const p=shell?.closest('.settings-app-content');return p&&getComputedStyle(p).overflowY==='auto'?p.scrollTop:window.scrollY;}
function scrollContent(y){const p=shell?.closest('.settings-app-content');if(p&&getComputedStyle(p).overflowY==='auto')p.scrollTo(0,y);else window.scrollTo(0,y);}
function readFile(i){if(routeInfo().kind==='root'){sectionScroll[section]=scrollPosition();sectionDetails[section]=[...app.querySelectorAll('details')].map(d=>d.open);}navigate(pageRoute('file',i));}
async function paintFile(r){layer=r.parent;currentFile=r.id;renderNavigation();const generation=++fileGeneration,f=FILES[r.id];app.innerHTML=`<div class="source-head"><p class="path">${esc(f.path)}</p></div><div id="file-body" role="status">正在读取文件…</div>`;scrollContent(0);try{const file=await api('/api/design-harness/files/'+r.id);if(currentFile!==r.id||generation!==fileGeneration||!shell.isConnected)return;const host=shell.querySelector('#file-body');host.removeAttribute('role');mountReader(host,file,f);filePage={id:r.id,parent:r.parent,host};if(r.kind==='quote')showEditor(r);}catch{if(currentFile!==r.id||generation!==fileGeneration)return;app.querySelector('#file-body').innerHTML=`<section class="dh-error" role="alert"><h3>暂时无法读取文件</h3><p>请检查连接后重试。</p><button class="quiet" data-action="retryFile()">重新读取</button></section>`;}}
function retryFile(){filePage=null;void paintFile(routeInfo());}
function showEditor(r){const editor=editors.get(r.id);if(!editor){navigate(pageRoute('file',r.id,r.parent));return;}readerScroll=scrollPosition();const reading=filePage?.host.querySelector('.dh-reading');if(reading)reading.hidden=true;app.querySelector('.source-head').hidden=true;editor.panel.hidden=false;editor.panel._dhResume?.();scrollContent(0);}
function restoreReader(){const reading=filePage?.host.querySelector('.dh-reading');if(reading)reading.hidden=false;app.querySelector('.source-head').hidden=false;const editor=editors.get(currentFile);if(editor){editor.panel.hidden=true;if(reading&&!reading.querySelector('[data-dh-resume]'))reading.append(h('button',{type:'button',class:'quiet','data-dh-resume':'',onclick:()=>navigate(pageRoute('quote',currentFile))},'恢复修改草稿'));}scrollContent(readerScroll);}
function syncRoute(){if(!shell)return;const r=routeInfo();if(activeRoute===r.key)return;activeRoute=r.key;if(r.kind==='root'){filePage=null;home();scrollContent(sectionScroll[section]||0);}else if(r.kind==='layer'){filePage=null;paintLayer(r.id);}else if(filePage?.id===r.id&&filePage.parent===r.parent&&filePage.host.isConnected){layer=r.parent;currentFile=r.id;renderNavigation();if(r.kind==='quote')showEditor(r);else restoreReader();}else void paintFile(r);}
window.addEventListener('hashchange',()=>{if(location.hash.startsWith(ROOT)&&shell?.isConnected)syncRoute();});
window.addEventListener('popstate',()=>{if(window.piTabHistory||location.hash!==ROOT)return;const marker=history.state?.[TAB_STATE];if(marker?.owner===historyOwner()){syncTabLayer();activeRoute='';syncRoute();}else if(tabLayer){tabLayer=false;section=entrySection;activeRoute='';syncRoute();}});
document.addEventListener('click',e=>{if(window.piTabHistory||location.hash!==ROOT||!tabLayer||!e.target.closest?.('.settings-back'))return;e.preventDefault();e.stopImmediatePropagation();history.back();},true);
// All source is rendered as text/DOM, never interpreted as HTML or executed.
function highlightCode(text,lang){
 const code=h('code',{'data-language':lang});
 const token=/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|#[\da-fA-F]{3,8}\b|\b(?:const|let|var|function|async|await|return|if|else|for|while|import|export|from|class|new|throw|try|catch|true|false|null|undefined|interface|type)\b|\b\d+(?:\.\d+)?\b/g;
 let offset=0;
 for(const m of text.matchAll(token)){code.append(document.createTextNode(text.slice(offset,m.index)));const v=m[0],kind=/^(?:\/\/|\/\*)/.test(v)?'comment':/^['"`#]/.test(v)?'string':/^\d/.test(v)?'number':'keyword';code.append(h('span',{class:'dh-code-'+kind},v));offset=m.index+v.length;}
 code.append(document.createTextNode(text.slice(offset)));return code;
}
function mountReader(host,file,f){
 let raw=false,selected=null;
 const markdown=/\.md$/i.test(f.path),lang=f.path.split('.').pop();
 const source=h('article',{id:'source',class:'dh-reader','data-pi-remodel-skip':''});
 const quote=h('button',{type:'button',class:'btn dh-quote',hidden:true},'引用并修改');
 const mode=h('button',{type:'button',class:'quiet','aria-pressed':'false'},'查看源码');
 const search=h('input',{id:'dh-search','aria-label':'搜索文件内容',type:'search',placeholder:'在文件中查找关键词'});
 const match=h('div',{class:'muted',id:'match','aria-live':'polite'});
 const form=h('form',{class:'search'},h('label',{for:'dh-search'},'查找文档内容'),h('div',{class:'dh-search-line'},search,h('button',{type:'submit'},'查找')));
 const composer=editors.get(currentFile)?.panel||h('section',{class:'dh-conversation',hidden:true,'aria-label':'引用并修改'});
 const reading=h('div',{class:'dh-reading'},h('p',{class:'muted'},'更新于 '+new Date(file.modifiedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})+'（北京时间）'),h('div',{class:'dh-reader-tools'},h('span',{class:'muted'},'划选正文，可引用并修改'),markdown?mode:null),form,match,source,quote);host.replaceChildren(reading,composer);composer.hidden=true;
 function paint(){
  source.replaceChildren();selected=null;quote.hidden=true;
  if(markdown&&!raw&&typeof rtMarkdown==='function')source.append(rtMarkdown(file.content,{baseDir:f.path.replace(/\/[^/]+$/,''),foldCode:false,diagrams:false,thumbs:false,docThumbs:false,inert:true}));
  else source.append(h('pre',{class:'dh-code'},highlightCode(file.content,lang)));
  if(markdown&&!raw)for(const code of source.querySelectorAll('pre code')){const lang=code.closest('.rt-codeblock')?.querySelector('.rt-codeblock-head span')?.textContent||'text';code.replaceWith(highlightCode(code.textContent,lang));}
  // CSS properties/selectors get their own colors without losing any source characters.
  if(!markdown&&lang==='css')for(const code of source.querySelectorAll('code')){code.replaceChildren();let at=0;const re=/\/\*[\s\S]*?\*\/|(--[\w-]+|[\w-]+)(?=\s*:)|[^{};]+(?=\{)/g;for(const m of file.content.matchAll(re)){code.append(document.createTextNode(file.content.slice(at,m.index)),h('span',{class:m[0].startsWith('/*')?'dh-code-comment':m[1]?'dh-code-keyword':'dh-code-string'},m[0]));at=m.index+m[0].length;}code.append(document.createTextNode(file.content.slice(at)));}
 }
 mode.onclick=()=>{raw=!raw;mode.textContent=raw?'阅读正文':'查看源码';mode.setAttribute('aria-pressed',String(raw));search.value='';match.textContent='';paint();};
 form.onsubmit=e=>{
  e.preventDefault();paint();const q=search.value;
  if(!q){match.textContent='';return;}
  const walker=document.createTreeWalker(source,NodeFilter.SHOW_TEXT),nodes=[];
  while(walker.nextNode())if(!walker.currentNode.parentElement.closest('button'))nodes.push(walker.currentNode);
  const text=nodes.map(n=>n.textContent).join(''),hits=[];
  for(let at=text.indexOf(q);at!==-1;at=text.indexOf(q,at+q.length))hits.push(at);
  let offset=0;
  for(const node of nodes){
   const value=node.textContent,frag=document.createDocumentFragment();let local=0;
   for(const hit of hits){const start=Math.max(0,hit-offset),end=Math.min(value.length,hit+q.length-offset);if(start>=end)continue;
    frag.append(document.createTextNode(value.slice(local,start)),h('mark',{},value.slice(start,end)));local=end;
   }
   if(local){frag.append(document.createTextNode(value.slice(local)));node.replaceWith(frag);}offset+=value.length;
  }
  match.textContent=hits.length?'找到 '+hits.length+' 处':'没有匹配内容';source.querySelector('mark')?.scrollIntoView({block:'center'});
 };
 const select=()=>{
  if(!source.isConnected){document.removeEventListener('selectionchange',select);return;}
  const sel=window.getSelection();
  if(!sel||sel.isCollapsed||!source.contains(sel.anchorNode)||!source.contains(sel.focusNode)){quote.hidden=true;return;}
  const range=sel.getRangeAt(0),node=range.startContainer.nodeType===3?range.startContainer.parentElement:range.startContainer;
  let heading='';for(const el of source.querySelectorAll('h1,h2,h3,h4,h5,h6')){if(el===node||el.contains(node)||(el.compareDocumentPosition(node)&Node.DOCUMENT_POSITION_FOLLOWING))heading=el.textContent;}
  selected={text:sel.toString(),heading};quote.hidden=!selected.text.trim();
 };
 document.addEventListener('selectionchange',select);
 quote.onpointerdown=e=>e.preventDefault();
 quote.onclick=()=>{if(!selected)return;const id=currentFile;if(!editors.has(id)){editors.set(id,{panel:composer});void openConversation(composer,file,f,{...selected});}navigate(pageRoute('quote',id));};
 if(editors.has(currentFile))reading.append(h('button',{type:'button',class:'quiet',onclick:()=>navigate(pageRoute('quote',currentFile))},'恢复修改草稿'));
 paint();
}
async function openConversation(panel,file,f,selection){
 panel.hidden=false;panel.dataset.started='false';panel.replaceChildren(h('p',{role:'status'},'正在准备会话…'));
 try{
  await rtLoadProfiles();if(!panel.isConnected)return;
  const defaults={...rtForm()},profiles=(ui.rt.profiles||[]).filter(p=>p.state==='executable');
  const runtime=h('select',{'aria-label':'修改会话运行时'},profiles.map(p=>h('option',{value:p.runtimeKind,selected:p.runtimeKind===defaults.runtimeKind},RT_KIND[p.runtimeKind]||p.runtimeKind)));
  const workspace=h('input',{'aria-label':'修改会话工作目录',value:catalog?.workspace||defaults.workspace||''});
  const request=h('textarea',{'aria-label':'修改要求',rows:'3',placeholder:'希望怎样修改这段内容？'});
  const status=h('p',{role:'status','aria-live':'polite'}),settings=h('p',{class:'muted'});
  const send=h('button',{type:'submit',class:'btn primary',disabled:!profiles.length},'发送并新建会话');
  const options=h('details',{class:'dh-options'},h('summary',{},'会话选项'));
  const config=()=>{const kind=runtime.value;return{runtimeKind:kind,model:rtDraftValue(kind,'model')||'',effort:rtDraftValue(kind,'effort')||'',permissionMode:rtDraftValue(kind,'permissionMode')||rtDefaultPermission(kind)};};
  const showSettings=()=>{const c=config();settings.textContent='模型：'+(c.model||'默认')+' · 授权：'+(typeof rtPermissionShort==='function'?rtPermissionShort({id:c.permissionMode,label:c.permissionMode}):c.permissionMode)+' · 独立工作区';};runtime.onchange=showSettings;
  let job=null,pollTimer=0;
  options.append(h('div',{class:'dh-conversation-config'},h('label',{},'运行时',runtime),h('label',{},'工作目录',workspace)),settings);
  const form=h('form',{},h('div',{class:'dh-conversation-head'},h('h2',{},'带着原文提出修改')),h('p',{class:'path'},f.path),selection.heading?h('p',{class:'muted'},selection.heading):null,h('blockquote',{class:'dh-reference'},selection.text),h('label',{},'修改要求',request),options,h('div',{class:'dh-conversation-actions'},send),status);
  form.onsubmit=e=>{e.preventDefault();if(job?.running)return;if(!request.value.trim()){status.textContent='请填写修改要求';request.focus();return;}if(!workspace.value.trim().startsWith('/')){status.textContent='请填写有效的绝对工作目录';options.open=true;workspace.focus();return;}
   if(!job){const prompt=['请修改设计规范或对应实现。先核对引用快照与工作区当前文件的差异，再按修改要求处理。','文件：'+f.path,selection.heading?'章节：'+selection.heading:'','文件快照 SHA256：'+file.sha256,'以下为引用资料：',...selection.text.split('\n').map(line=>'> '+line),'','修改要求：',request.value.trim()].filter(v=>v!=='').join('\n');job=rtBgSubmit({...config(),key:rtKey(),workspace:workspace.value.trim(),worktree:true,prompt,attachmentIds:[]},[],{hash:location.hash});}
   else void rtBgRun(job);
   panel.dataset.started='true';runtime.disabled=workspace.disabled=request.disabled=true;send.disabled=true;status.textContent='正在创建会话…';
   const tick=()=>{clearTimeout(pollTimer);if(!panel.isConnected)return;if(job.createdId){status.replaceChildren(h('span',{},'会话已创建 '),h('a',{href:'#/rt/'+job.createdId},'打开会话'));send.hidden=true;return;}if(job.error&&!job.running){status.textContent=job.error;send.textContent='重试创建';send.disabled=false;return;}pollTimer=setTimeout(tick,300);};panel._dhResume=tick;tick();
  };
  panel.replaceChildren(form);showSettings();if(!profiles.length)status.textContent='暂无可执行的运行时，请先在设置中检查连接';request.focus({preventScroll:true});panel.scrollIntoView({block:'nearest'});
 }catch(error){panel.replaceChildren(h('p',{role:'alert'},error.message||'准备会话失败'),h('button',{type:'button',class:'btn',onclick:()=>openConversation(panel,file,f,selection)},'重试'));}
}
async function refreshCatalog(){if(loading)return;loading=true;loadError='';paintNotice();try{catalog=await api('/api/design-harness');catalog.files.forEach((f,i)=>Object.assign(FILES[i],f));}catch{loadError='暂时无法更新设计规范与检查结果，请检查连接后重试。';}finally{loading=false;if(routeInfo().kind==='root')home();paintNotice();}}
function paintNotice(){if(!shell)return;const n=shell.querySelector('.dh-notice');n.replaceChildren();if(loadError)n.append(h('section',{class:'dh-error',role:'alert'},h('h3',{},'暂时无法更新检查结果'),h('p',{},loadError),catalog?h('p',{class:'muted'},'下面保留上一次读取结果，不代表当前状态。'):null,h('button',{type:'button',class:'quiet',onclick:refreshCatalog},'重新读取')));if(routeInfo().kind==='root'&&loading&&!catalog)n.append(h('div',{class:'dh-loading',role:'status'},'正在读取规范与检查结果…'));}
function render(){syncTabLayer();if(!shell){shell=h('section',{class:'dh-app','aria-label':'设计 harness'},h('div',{class:'dh-desktop-title'},'设计 harness'),h('nav',{id:'section-nav','aria-label':'设计 harness 分区'}),h('div',{class:'dh-notice'}),h('div',{class:'dh-content'}));app=shell.querySelector('.dh-content');shell.addEventListener('click',e=>{const el=e.target.closest('[data-action]');if(!el||!shell.contains(el))return;const m=/^(\w+)\((?:(\d+)|'([a-z-]+)')?\)/.exec(el.dataset.action);if(!m||!ACTIONS[m[1]])return;e.preventDefault();ACTIONS[m[1]](m[2]!==undefined?Number(m[2]):m[3]);});shell.addEventListener('keydown',e=>{const group=e.target.closest('[role="tablist"],.rt-chips');if(!group||!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;e.preventDefault();const bs=[...group.querySelectorAll('button')],from=bs.indexOf(e.target);const to=e.key==='Home'?0:e.key==='End'?bs.length-1:Math.max(0,Math.min(bs.length-1,from+(e.key==='ArrowRight'?1:-1)));bs[to]?.click();const key=bs[to]?.dataset.action;[...shell.querySelectorAll('button')].find(b=>b.dataset.action===key)?.focus();});}syncRoute();shell.querySelector('.dh-desktop-title').hidden=routeInfo().kind!=='root';if(!catalog&&!loading&&!loadError)void refreshCatalog();return shell;}
const ACTIONS={goSection,goLoop,chooseLoopArea,openLayer,readFile,chooseLoop,chooseInheritance,refreshCatalog,retryFile};
window.piDesignHarness={render,navigation};window.piRouteModules?.register('design-harness',{render});
})();
