"use strict";
// Settings → 基础 → 设计 harness. Document reader with quoted session creation; no source text is executed.
(()=>{

const FILES=[{"name":"入口说明","path":"docs/design/README.md"},{"name":"五条设计原则","path":"docs/design/ui-principles.md"},{"name":"人工检查项","path":"docs/design/platform-baseline.md"},{"name":"全局导航","path":"docs/design/patterns/global-navigation.md"},{"name":"页内标签","path":"docs/design/patterns/in-page-tabs.md"},{"name":"输入弹层","path":"docs/design/patterns/input-sheet.md"},{"name":"会话消息与折叠","path":"docs/design/patterns/message-and-collapse.md"},{"name":"主样式表","path":"apps/web/public/styles.css"},{"name":"主应用风格说明","path":"apps/web/.design/design-system.md"},{"name":"主应用变量快照","path":"apps/web/.design/design-tokens.css"},{"name":"历史问题基线","path":"apps/web/.design/ratchet-baseline.json"},{"name":"界面打磨流程","path":"skills/platform/ui-design-refinement/SKILL.md"},{"name":"变量同步工具","path":"skills/platform/ui-design-refinement/scripts/style.mjs"},{"name":"棘轮检查工具","path":"scripts/design-ratchet.mjs"},{"name":"规则复核工具","path":"scripts/design-review.mjs"},{"name":"文档检查","path":"scripts/test/design-docs.test.mjs"},{"name":"检查调度","path":"scripts/test-plan.mjs"},{"name":"后台 UI 评审","path":"apps/web/src/self-heal/ui-review.ts"},{"name":"界面裁定与升格机制","path":"docs/requirements/self-heal/ui-rulings.md"},{"name":"错题本实际样式","path":"apps/wrong-book/styles.css"},{"name":"错题本风格说明","path":"apps/wrong-book/.design/design-system.md"},{"name":"继承一致性门禁","path":"scripts/test/design-ratchet.test.mjs"},{"name":"对比度检查","path":"scripts/test/design-contrast.test.mjs"},{"name":"存量迁移工具","path":"scripts/design-migrate.mjs"},{"name":"变更日志","path":"docs/design/CHANGELOG.md"},{"name":"组件目录","path":"docs/design/components/README.md"},{"name":"标准页面","path":"docs/design/standard-pages.md"},{"name":"控件组件目录","path":"docs/design/components/controls.md"},{"name":"容器与列表组件","path":"docs/design/components/surfaces.md"},{"name":"导航类组件","path":"docs/design/components/navigation.md"},{"name":"反馈与状态组件","path":"docs/design/components/feedback.md"},{"name":"深度体检流程","path":"skills/platform/ui-design-refinement/references/deep-inspection.md"},{"name":"应用注册表","path":"skills/platform/ui-design-refinement/targets.json"},{"name":"错题本变量快照","path":"apps/wrong-book/.design/design-tokens.css"},{"name":"家庭保单风格说明","path":"apps/policy-book/.design/design-system.md"},{"name":"家庭保单变量快照","path":"apps/policy-book/.design/design-tokens.css"},{"name":"家庭保单实际样式","path":"apps/policy-book/styles.css"},{"name":"心愿挑战岛风格说明","path":"apps/challenge-island/.design/design-system.md"},{"name":"心愿挑战岛变量快照","path":"apps/challenge-island/.design/design-tokens.css"},{"name":"心愿挑战岛实际样式","path":"apps/challenge-island/styles.css"},{"name":"夜市套圈摊风格说明","path":"apps/ring-toss/.design/design-system.md"},{"name":"夜市套圈摊变量快照","path":"apps/ring-toss/.design/design-tokens.css"},{"name":"夜市套圈摊实际样式","path":"apps/ring-toss/styles.css"},{"name":"句子侦探社风格说明","path":"apps/word-detective/.design/design-system.md"},{"name":"句子侦探社变量快照","path":"apps/word-detective/.design/design-tokens.css"},{"name":"句子侦探社实际样式","path":"apps/word-detective/styles.css"},{"name":"算术宠物进化岛风格说明","path":"apps/pet-math-game/.design/design-system.md"},{"name":"算术宠物进化岛变量快照","path":"apps/pet-math-game/.design/design-tokens.css"},{"name":"算术宠物进化岛实际样式","path":"apps/pet-math-game/styles.css"},{"name":"股票策略风格说明","path":"apps/position-guard/.design/design-system.md"},{"name":"股票策略变量快照","path":"apps/position-guard/.design/design-tokens.css"},{"name":"股票策略实际样式","path":"apps/position-guard/styles.css"}];

const LAYERS=[
{name:'原则',num:'01',count:'5 条原则',desc:'决定什么值得做，遇到分歧怎么取舍。',owner:'人做取舍 · AI 辅助判断',update:'新的产品取舍经你确认后，AI 更新原则正文；保持五条以内。',consume:'设计 AI 阅读并用于方案取舍；后台 UI 评审将原则加入评审提示词。',status:'现有五条原则已收敛：取舍、一致、稳、内容实色、看得清点得到。',files:[1,0]},
{name:'统一变量',num:'02',count:'主应用 + 7 个子应用',desc:'让颜色、字号、圆角和层级有同一个出处；各应用资产可在「设计资产」可视化查看。',owner:'浏览器呈现 · 工具同步与检查',update:'先改主样式表 TOKENS 区段；执行 inherit --all --write 同步子应用，再执行 sync --all --write 更新全部快照。',consume:'浏览器读取实际 CSS；AI 按目标应用读取 .design 快照；棘轮工具扫描新增违规，对比度检查核对文字色与底色。',status:'已统一到应用注册表 targets.json；共享块与变量快照同步均已接入门禁。',files:[7,9,8,12,32,10,13,21,22]},
{name:'交互模式',num:'03',count:'4 类模式 + 4 类组件',desc:'把导航、标签和弹层的共同做法固定下来；用哪个组件查组件目录，页面骨架照标准页面。',owner:'AI 实现 · 人与 AI 评审',update:'你确认交互决定后，AI 更新对应模式页，并填写复核日期。相同做法并到已有模式中。',consume:'设计 AI 按模式实现；界面打磨报告引用模式编号；后台 UI 评审读取四个模式页。',status:'4 个模式页已登记复核日期，4 类公共组件可在「设计资产 → 组件活样本」直接预览。',files:[3,4,5,6,17,25,26,27,28,29,30]},
{name:'人工检查',num:'04',count:'14 项体验检查',desc:'把机器难判断的体验，留给真实页面验收。',owner:'人判断 · AI 辅助核对',update:'确实不能自动化、也无法并入已有模式的规则，经确认后才加入清单；标明级别、检查方法和复核日期。',consume:'AI 对照实际页面做体检；报告工具核对引用编号；复核工具列出到期规则。',status:'14 项检查已整理；深度体检流程已拆为按需参考文件，日常改动不加载。',files:[2,14,15,11,31,18]}
];
const STEPS=[
['读现状','AI · 先理解','读取应用风格、变量与交互规则，明确需求和影响范围。','输入：你的需求 + 现有规范；产出：设计方向。',[0,8,9]],
['选方案','你 · 确认设计','先用可交互原型看效果，再做选择。选定方案后才修改应用源码。','输入：设计方向；产出：你确认的原型。',[11,1]],
['实现与同步','AI + 工具','留改前快照，修改实际 CSS 与页面代码；执行 sync 更新变量快照，执行 inherit 同步子应用。','输入：已确认方案；产出：实现代码 + 更新后的快照。',[7,12,9]],
['检查与验收','工具 + AI + 你','本轮改过界面文件时，回合结束就用棘轮对照基线检查新增违规并要求改掉；文档检查同步性；平台浏览器查看真实页面和交互，生成前后对比。','输入：实际代码；产出：检查结果与验收报告。',[13,25,15,16,2]],
['发布与复核','你确认 · 持续维护','发布需要单独确认。此后后台评审检查界面变化，规则复核工具列出需要重新审视的条目。','输入：已验收代码；产出：线上版本、问题建议与规则复核清单。',[17,14]]
];
// Core workflow diagram: hand-laid vertical SVG, one tab per branch scenario. Text only, never executed.
const WHO={user:'你',ai:'AI',auto:'平台 · 自动',gate:'部署门禁'};
const FLOWS=[
{tab:'主流程',title:'从需求到上线',lead:'默认无感：你只提功能需求，规范识别、检查和门禁由平台在背后完成。点带「›」的方框可跳到对应分支。',nodes:[
{w:'user',t:'提出功能需求',s:'「做个 XX」「改下 XX 页」，不用提设计。',jump:[3,'想先看设计稿？看「要设计稿」']},
{w:'auto',t:'识别应用与规范',s:'会话首轮（和改过界面文件的下一轮）注入设计规范入口：原则、变量、组件目录、标准页面。'},
{w:'ai',t:'自由构建',s:'继承变量与组件，不限制业务创新；颜色、字号、圆角、层级只用变量。'},
{w:'auto',t:'增量规范检查',s:'回合结束对照基线查 6 类硬编码；有新增违规就续发给会话改，最多 2 次，不打断编码。'},
{w:'auto',t:'交付前自动打磨',s:'本轮改过界面文件时，起演示预览，查手机 / PC × 浅 / 夜；阻断问题自动续发修。',jump:[1,'没通过？看「打磨没过」'],edge:'通过'},
{w:'auto',t:'视觉基准与 AI 评审',s:'打磨通过后，首屏截图和你确认过的基准逐像素比，变了等你接受或保留；后台再交给看图模型评审。都只提醒、不拦发布。'},
{w:'user',t:'确认发布',s:'发布需要你单独确认。'},
{w:'gate',t:'部署门禁',s:'改过的每个界面文件，都要有「内容相同、检查通过」的记账，缺一就拦。',jump:[2,'被拦？看「门禁拦截」'],edge:'放行'},
{w:'auto',t:'上线与持续观察',s:'后台 UI 评审按平台配置夜检；发现问题、规则过期都回到持续改进。',jump:[4,'发现问题？看「线上问题」'],end:true}
],foot:['图里只画已经在跑的环节。','视觉基准和视觉评审只提醒不拦发布；夜检不是实时监控。']},
{tab:'打磨没过',title:'分支：交付前自动打磨没通过',lead:'回合结束，平台检查本轮改过的界面；有阻断问题就把清单直接发回会话，让 AI 自己修。',nodes:[
{w:'ai',t:'回合结束',s:'本轮改过界面文件才触发；只改后端或文档不触发。'},
{w:'auto',t:'起演示预览并检查',s:'脱敏演示数据，不连线上。手机 390 / PC 1280 × 浅 / 夜，首屏和滚到底，再造加载中、空数据、接口出错三种状态各查一遍，截图最多 12 张。'},
{w:'auto',t:'有阻断问题吗？',s:'页面报错、控制台 error、图片坏、手机横向滚动、文字裁切、文字重叠，以及加载中 / 空数据 / 出错时整页空白。',decide:true,outs:[['没有','记账「通过」，时间线一行「界面检查通过」。']],edge:'有'},
{w:'auto',t:'续发给会话修',s:'列出文件、问题和截图。点击区域、小字号、重复返回、出错后仍在加载只记录，不阻断。',loop:{to:0,label:'再查'},edge:'修满 2 次仍没过'},
{w:'auto',t:'不再拦会话',s:'时间线留一条通知；台账记「失败」，部署门禁会拦这些文件。',jump:[2,'后果见「门禁拦截」'],end:true}
],foot:['预览起不来、浏览器缺失或超过 90 秒，只记「未检查」，不阻断会话；但部署门禁不会把「未检查」当通过。']},
{tab:'门禁拦截',title:'分支：部署门禁拦下候选',lead:'部署守候进程把请求、main 和线上合成候选，逐个核对改过的界面文件有没有通过记账。',nodes:[
{w:'user',t:'请求部署',s:'会话里发起，或网页「提交并在空闲时部署」。'},
{w:'gate',t:'每个文件都有「通过」吗？',s:'候选相对 main 改过的界面文件，按路径 + 内容哈希核对台账。index.html 不查。',decide:true,outs:[['都有','放行，继续构建上线。']],edge:'缺记录 / 失败 / 未检查'},
{w:'gate',t:'拦下，不上线',s:'候选保留；结果发回请求会话，写明哪些文件、为什么。'},
{fork:true,t:'三条出路，任选其一',choices:[['① 让会话改一下','回合结束自动检查并记账。'],['② 补记账 attest','在工作区补跑一次检查，通过才记通过。'],['③ 紧急绕过','带原因（至少 6 个字）部署，写审计日志，没有静默跳过。']]},
{w:'user',t:'重新请求部署',loop:{to:0,label:'重来'},end:true}
],foot:['一个请求声明绕过，整批候选里缺记录的文件都放行；网页按钮不带绕过。','合并时两边都改了同一文件，合并结果没有记录，也会被拦：让会话合并 main 后再改一下，或补记账。','控制器的安装副本没升级前，门禁不会拦。']},
{tab:'要设计稿',title:'分支：你明说要设计稿或体检',lead:'只有你明说「给几个方案」「重新设计」「体检」，才走这条；平时不会让你勾选检查范围。',nodes:[
{w:'user',t:'明说要稿或体检',s:'「给几个方案」「重新设计」「体检一下」。没说，就不走这条。'},
{w:'ai',t:'先聊清楚',s:'读风格和取舍原则；只问 1–3 个关键选择题，没出稿的轮次会写明「本轮只澄清需求」。'},
{w:'ai',t:'出可交互原型',s:'2–3 个方案，一条命令出稿；改版稿标出这次改了什么，可对比上一版。'},
{w:'user',t:'选定方案',s:'改应用代码前，必须等你说「就按这个做」。'},
{w:'ai',t:'落地并同步风格',s:'改前留快照；改页面和样式；同步变量快照与子应用。'},
{w:'auto',t:'回到默认流程',s:'增量检查和交付前自动打磨照常进行，不再让你勾选体检范围。',jump:[0,'回到「主流程」'],end:true}
],foot:['「体检 / 范围卡片 / 锁定清单 / 验收报告」只在你明说时启用；范围由系统推荐，先排除源码里不存在的状态。']},
{tab:'线上问题',title:'分支：上线后发现问题',lead:'发现问题后，修实现、留例外，或改规范；结果必须写回，才能影响下一轮。',nodes:[
{w:'auto',t:'发现信号',s:'夜检评审、你的反馈、真实验收、90 天规则复核。'},
{w:'ai',t:'核实并提修法',s:'AI 核实问题是否成立；你决定修复、接受例外，还是改规范。'},
{fork:true,t:'三种结论，对应三条回路',choices:[['实现有问题','改代码，补测试或棘轮规则；清掉旧违规后收紧基线。'],['有意为之','你选「不修复」并写原因，留下可撤销的裁定；默认只管本页。'],['规则过时','你确认后改原则 / 模式 / 清单，填复核日期，撤掉临时裁定。']]},
{w:'auto',t:'写回，下一轮生效',s:'新检查、新规范、已接受的先例，供之后的检查和夜检读取。',loop:{to:0,label:'再观察'},end:true}
],foot:['「已出修复方案」只代表发现并记录，不等于已修好。','夜检按平台配置运行，并非实时监控。']}
];
const FL_NS='http://www.w3.org/2000/svg',FL_CJK='\\u2e80-\\u9fff\\uff00-\\uffef\\u3000-\\u303f';
function flEl(n,a={},t){const e=document.createElementNS(FL_NS,n);for(const k in a)e.setAttribute(k,a[k]);if(t!=null)e.textContent=t;return e;}
function flWrap(text,max,fs){const cjk=new RegExp('['+FL_CJK+']'),re=new RegExp('['+FL_CJK+']|[^\\s'+FL_CJK+']+|\\s+','g'),closing=/^[，。、；：！？）」』》]/;const out=[];let line='',w=0;for(const t of String(text).match(re)||[]){const tw=[...t].reduce((a,c)=>a+(cjk.test(c)?fs:fs*(/[A-Z]/.test(c)?.66:.56)),0);if(w+tw>max&&line.trim()&&!closing.test(t)){out.push(line.trimEnd());line='';w=0;if(/^\s+$/.test(t))continue;}line+=t;w+=tw;}if(line.trim())out.push(line.trimEnd());return out;}
function flowSvg(flow,uid,live){
 const W=300,X=10,BW=flow.nodes.some(n=>n.loop)?200:280,CX=X+BW/2,PX=14,GAP=30,RAIL=264,F1=13,F2=12,TW=BW-PX-16;
 const svg=flEl('svg',{class:'dh-flow-svg',viewBox:'0 0 '+W+' 100',role:'group','aria-label':flow.title});
 const defs=flEl('defs'),mk=flEl('marker',{id:'dh-ar-'+uid,viewBox:'0 0 10 10',refX:'8',refY:'5',markerWidth:'7',markerHeight:'7',orient:'auto'});
 mk.append(flEl('path',{d:'M0 1L9 5L0 9z',class:'dh-fl-head'}));defs.append(mk);svg.append(defs);
 const arrow='url(#dh-ar-'+uid+')',lay=[];let y=8;
 const text=(x,yy,s,cls,anchor)=>flEl('text',{x,y:yy,class:cls,...(anchor?{'text-anchor':anchor}:{})},s);
 flow.nodes.forEach(n=>{
  const g=flEl('g',{class:'dh-fl-node'});svg.append(g);
  if(n.fork){
   let c=y;g.append(text(CX,c+12,n.t,'dh-fl-forkhead','middle'));c+=22;const top=c;
   n.choices.forEach(([t,s],k)=>{const tl=flWrap(t,TW,F1),sl=flWrap(s,TW,F2),h=8+tl.length*17+4+sl.length*15+8;
    g.append(flEl('rect',{x:X,y:c,width:BW,height:h,rx:8,class:'dh-fl-box dh-fl-ai'}));
    let cy=c+8;tl.forEach(l=>{cy+=17;g.append(text(X+PX,cy-3,l,'dh-fl-title'));});cy+=4;sl.forEach(l=>{cy+=15;g.append(text(X+PX,cy-3,l,'dh-fl-sub'));});
    c+=h+(k<n.choices.length-1?8:0);});
   lay.push({y,h:c-y,top,bottom:c});y=c+GAP;return;
  }
  const tag=WHO[n.w],tl=flWrap(n.t,TW,F1),sl=n.s?flWrap(n.s,TW,F2):[],ol=(n.outs||[]).map(([k,v])=>({k,lines:flWrap(k+'：'+v,TW,F2)})),jl=n.jump?flWrap('› '+n.jump[1],TW,F2):[];
  let c=y+8;const rows=[];c+=12;rows.push([c,tag,'dh-fl-tag']);c+=4;
  tl.forEach(l=>{c+=17;rows.push([c,l,'dh-fl-title']);});
  if(sl.length)c+=3;sl.forEach(l=>{c+=15;rows.push([c,l,'dh-fl-sub']);});
  ol.forEach(o=>{c+=5;o.lines.forEach(l=>{c+=15;rows.push([c,l,'dh-fl-out',o.k]);});});
  if(jl.length)c+=4;jl.forEach(l=>{c+=15;rows.push([c,l,'dh-fl-jump']);});
  const h=c+9-y,cls='dh-fl-box dh-fl-'+n.w+(n.decide?' dh-fl-decide':'')+(n.end?' dh-fl-end':'');
  const box=n.jump&&live?flEl('g',{class:'dh-fl-link','data-action':'chooseFlow('+n.jump[0]+')',role:'button',tabindex:'0','aria-label':n.t+'：'+n.jump[1]}):g;
  if(box!==g)g.append(box);
  box.append(flEl('rect',{x:X,y,width:BW,height:h,rx:8,class:cls}),flEl('path',{d:'M'+(X+4)+' '+(y+9)+'V'+(y+h-9),class:'dh-fl-stripe dh-fl-stripe-'+n.w}));
  rows.forEach(([ry,s,k,lead])=>{const t=text(X+PX,ry-3,'',k);if(lead&&s.startsWith(lead)){t.append(flEl('tspan',{class:'dh-fl-outk'},lead),document.createTextNode(s.slice(lead.length)));}else t.textContent=s;box.append(t);});
  lay.push({y,h,mid:y+h/2});y+=h+GAP;
 });
 const edge=(y1,y2,label)=>{const e=flEl('g');e.append(flEl('path',{d:'M'+CX+' '+y1+'V'+(y2-1),class:'dh-fl-line','marker-end':arrow}));if(label)e.append(text(CX+8,(y1+y2)/2+4,label,'dh-fl-edge'));svg.append(e);};
 const loop=(from,l)=>{const a=lay[from],t=lay[l.to],y1=a.y+a.h/2,y2=t.y+t.h/2,lw=l.label.length*F2+14;svg.append(flEl('path',{d:'M'+(X+BW)+' '+y1+'H'+RAIL+'V'+y2+'H'+(X+BW+1),class:'dh-fl-line','marker-end':arrow}),flEl('rect',{x:RAIL-lw/2,y:(y1+y2)/2-10,width:lw,height:20,rx:10,class:'dh-fl-pill'}),text(RAIL,(y1+y2)/2+4,l.label,'dh-fl-edge','middle'));};
 flow.nodes.forEach((n,i)=>{const a=lay[i],b=lay[i+1];if(b)edge(n.fork?a.bottom:a.y+a.h,b.y,n.edge);if(n.loop)loop(i,n.loop);});
 const H=y-GAP+8;svg.setAttribute('viewBox','0 0 '+W+' '+H);return svg;
}
let shell,app;let layer=null;let catalog=null,mwg=null,loading=false,loadError='';let fileGeneration=0;
function esc(v){return String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function cards(){return '<div class="dh-directory">'+LAYERS.map((l,i)=>`<button class="file dh-layer" data-action="openLayer(${i})"><span class="dh-ordinal">${l.num}</span><span><strong>${l.name}</strong><small>${l.desc}</small></span><span class="dh-count">${['5 条','共享变量','4 类','14 项'][i]}</span><em aria-hidden="true">→</em></button>`).join('')+'</div>';}
function fileRows(ids){return ids.map(i=>`<button class="file" data-action="readFile(${i})"><span><strong>${esc(FILES[i].name)}</strong><small>${esc(FILES[i].path)}</small></span><em>${FILES[i].available===false?'不可用':'阅读 →'}</em></button>`).join('');}
const LOOPS=[
{title:'实现有问题 → 改代码，补防线',trigger:'浏览器验收、用户反馈或夜检评审发现：页面实现不符合已经确认的规范。',decision:'AI 核实问题并提出修法；你确认方案与发布。检查失败先修复，再重跑相关验证。',write:'修改受影响的页面和样式；适合自动检查的问题补测试或棘轮规则。清掉旧违规后，再执行 --update 收紧存量基线。',next:'下一轮门禁按新测试拦同类错误；后台评审继续读取设计原则与模式。',state:'已实现：棘轮、对比度检查与文档检查接入门禁；修复与发布仍按确认流程执行。',files:[13,22,10,15,16]},
{title:'设计例外 → 留裁定，避免反复误报',trigger:'UI 自愈认为有问题，但你判断这是有意为之、影响很小，或规范需要调整。',decision:'你在 UI 自愈结论上选择“不修复”并说明原因；“修复后不上线”不等于认可问题。',write:'系统记录页面、原则、元素、问题与原因，形成可撤销的裁定。默认仅本页；选择“规范该调整”则作为全站先例。',next:'下一次夜检读取裁定作为优先依据；同页面/全站范围、同原则、同元素的问题由代码兜底放行。撤销后恢复检查。',state:'已实现：裁定进入评审提示词，并有代码过滤；本次未读取线上裁定条数或实际命中记录。',files:[18,17]},
{title:'规则过时 → 改规范，让系统一起更新',trigger:'多条裁定反复指向同一条规范，或规则超过 90 天需要复核。',decision:'人复核：还成立吗？还有人踩吗？能交给机器吗？新规则先确认有用户依据，优先合并或自动化。',write:'经确认后修改原则、交互模式或人工清单，填写复核日期；能自动化就补 token / 测试。规则已调整时，撤掉对应临时裁定。',next:'后续设计 AI 与后台评审读取新正文，门禁执行新检查；不适用的旧规则删除并记录去向。',state:'已实现：准入规则、复核清单与文档检查；复核决策、规范升格和清理裁定需要人推动。',files:[0,14,1,2,18]}
];
let loopIndex=0,flowIndex=0;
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

const SECTIONS=[['overview','规范'],['assets','设计资产'],['workflow','流程与迭代'],['log','变更日志']];
let section='overview';
let selectedAppId='heji-web',assetTheme='light',compFamily='all';
let contracts=null,contractsLoading=false,contractsError='',contractApp='',contractNotice='';
let reviews=null,reviewsLoading=false,reviewsError='',reviewForm={appId:'',route:''},reviewNotice='',reviewTimer=0;
let baselines=null,baselinesLoading=false,baselinesError='',baselineForm={appId:'',routes:''},baselineNotice='',baselineTimer=0,baselineBusy=false;
let contractEditor=null,contractLand=null,contractLandPanel=null;
let contractDetail=null,contractDetailError='',contractDetailLoading=false,contractForm=null;
let contractShots=null,contractShotsTimer=0,contractShotsBusy='';
let contractRef=null,contractExport=null;
const sectionScroll={},sectionDetails={};
const ROOT='#/settings/designharness',LEGACY=ROOT+'/rules',TAB_STATE='piDesignHarnessTabs';
let activeRoute='',filePage=null,readerScroll=0,entrySection='overview',tabLayer=false,tabOwner='',dhPreviewHandle=null;
const editors=new Map(),fileCache=new Map();
// 首页（ROOT）以「等你拍板」为中心；原来的分区视图挪到「规则与原理」（LEGACY），文件 / 分层 / 流程页都挂在它下面。
function routeInfo(){const token=location.hash.startsWith(ROOT+'/')?location.hash.slice(ROOT.length+1):'';if(!token)return{kind:'home',key:'home'};if(token==='rules')return{kind:'root',key:'root'};if(token==='records')return{kind:'records',key:token};if(token==='todos')return{kind:'todos',key:token};let p=/^app-([a-z][a-z0-9-]*)$/.exec(token);if(p)return{kind:'app',appId:p[1],key:token};p=/^approve-([a-z][a-z0-9-]*)-(r\d{4,})$/.exec(token);if(p)return{kind:'approve',appId:p[1],revision:p[2],key:token};const m=/^(layer|file|quote)-(\d+)(?:-from-(\d+))?$/.exec(token);if(!m)return{kind:'home',key:'home'};let kind=m[1],id=Number(m[2]);const parent=m[3]===undefined?null:Number(m[3]);
 // The settings route whitelist only admits layer / file / quote, so flow pages ride on file-<FILES.length + tab>.
 if(kind==='file'&&parent===null&&id>=FILES.length){kind='flow';id-=FILES.length;}
 if(!({layer:LAYERS,flow:FLOWS}[kind]||FILES)[id]||parent!==null&&!LAYERS[parent])return{kind:'home',key:'home'};return{kind,id,parent,key:token};}
function pageRoute(kind,id,parent=layer){return `${ROOT}/${kind}-${id}${kind!=='layer'&&parent!==null?'-from-'+parent:''}`;}
function navigate(hash){if(location.hash===hash){activeRoute='';syncRoute();return;}if(window.piRouter?.navigate)window.piRouter.navigate(hash);else location.hash=hash;}
function navigation(){const r=routeInfo();if(r.kind==='home')return{internal:false,title:'设计 harness',backHref:'#/settings',backLabel:'返回设置'};if(r.kind==='root')return{internal:true,title:'规则与原理',backHref:ROOT,backLabel:tabLayer?'返回进入时的标签':'返回设计 harness'};if(r.kind==='records')return{internal:true,title:'检查与上线记录',backHref:ROOT,backLabel:'返回设计 harness'};if(r.kind==='todos')return{internal:true,title:'等你拍板',backHref:ROOT,backLabel:'返回设计 harness'};if(r.kind==='app')return{internal:true,title:ovApp(r.appId)?.name||'应用',backHref:ROOT,backLabel:'返回设计 harness'};if(r.kind==='approve')return{internal:true,title:'批准风格变更',backHref:appRoute(r.appId),backLabel:'返回'+(ovApp(r.appId)?.name||'应用')};return{internal:true,title:r.kind==='flow'?'核心工作流':r.kind==='layer'?LAYERS[r.id].name:r.kind==='file'?FILES[r.id].name:'引用并修改',backHref:r.kind==='quote'?pageRoute('file',r.id,r.parent):r.kind==='file'&&r.parent!==null?pageRoute('layer',r.parent):LEGACY,backLabel:r.kind==='quote'?'返回文档':r.kind==='file'&&r.parent!==null?'返回'+LAYERS[r.parent].name:'返回规则与原理'};}
function historyOwner(){const n=history.state?.piNav;return n?`${n.gen}:${n.idx}`:LEGACY;}
function syncTabLayer(){if(location.hash!==LEGACY)return;if(window.piTabHistory){const owner=historyOwner();if(history.state?.[TAB_STATE]?.owner!==owner){window.piTabHistory.beginPage?.();history.replaceState({...history.state,[TAB_STATE]:{owner}},'',location.href);}tabOwner=owner;return;}const owner=historyOwner(),marker=history.state?.[TAB_STATE];if(marker?.owner===owner){tabOwner=owner;entrySection=marker.entry;section=marker.current;tabLayer=true;}else if(tabOwner!==owner){tabOwner=owner;entrySection=section;tabLayer=false;if(marker){const state={...history.state};delete state[TAB_STATE];history.replaceState(state,'',location.href);}}}
function mainSection(){return section==='workflow'||section==='loop'||section==='review'||section==='baseline'?'workflow':section==='assets'||section==='vars'||section==='components'||section==='contracts'?'assets':section==='log'?'log':'overview';}
function subNavigation(){const group=mainSection();if(group==='workflow'){const items=[['workflow','设计流程'],['loop','持续改进'],['review','视觉评审'],['baseline','视觉基准']];return `<div class="inpage-tabs dh-subnav" data-tab-nav="design-harness-sub" role="tablist" aria-label="流程分区">${items.map(([id,label])=>`<button role="tab" aria-selected="${section===id}" data-action="goSection('${id}')">${label}</button>`).join('')}</div>`;}if(group==='assets'){const items=[['assets','总览'],['vars','变量画廊'],['components','组件活样本'],['contracts','设计合同']];return `<div class="inpage-tabs dh-subnav" data-tab-nav="design-harness-assets" role="tablist" aria-label="设计资产分区">${items.map(([id,label])=>`<button role="tab" aria-selected="${section===id}" data-action="goSection('${id}')">${label}</button>`).join('')}</div>`;}return '';}
function renderNavigation(){const n=shell.querySelector('#section-nav');n.hidden=routeInfo().kind!=='root';n.className='section-nav';n.innerHTML='<div class="inpage-tabs dh-primary-tabs" role="tablist" aria-label="内容分区" data-tab-nav="design-harness">'+SECTIONS.map(([id,name])=>`<button role="tab" id="nav-${id}" aria-controls="section-panel" aria-selected="${mainSection()===id}" tabindex="${mainSection()===id?0:-1}" data-action="goSection('${id}')">${name}</button>`).join('')+'</div>';}
function sectionTitle(title,desc){return `<div class="section-heading"><h2>${esc(title)}</h2><p class="muted">${esc(desc)}</p></div>`;}

// ---- 设计资产总览：应用 → 操作 → 能力 → 治理。只汇总已有能力，不编造入口。
let hubCap='';
const HUB_ICON={
 globe:'<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 3 2.5 15 0 18M12 3c-2.5 3-2.5 15 0 18"/>',
 code:'<path d="M8 6l-4 6 4 6M16 6l4 6-4 6M13 5l-2 14"/>',
 upload:'<path d="M12 4v10M8 10l4 4 4-4M5 19h14"/>',
 inherit:'<circle cx="7" cy="18" r="2.6"/><circle cx="7" cy="6" r="2.6"/><circle cx="17" cy="9" r="2.6"/><path d="M7 8.6v6.8M9.6 6H13a4 4 0 0 1 0 8H9.6"/>',
 arrow:'<path d="M6 12h12M13 7l5 5-5 5"/>'
};
function hubIcon(kind){return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${HUB_ICON[kind]||''}</svg>`;}
function hubType(app){if(app.appId==='heji-web')return '平台规范';return (app.counts?.custom||0)>0?'独立规范':'继承规范';}
function hubTypeNote(app){const c=app.counts||{};return `${c.light||0} 个变量 · 继承 ${c.inherited||0} 项 · 覆盖平台 ${c.overridden||0} 项 · 自有 ${c.custom||0} 项`;}
function hubContract(appId){const c=contracts?.apps?.find(a=>a.appId===appId);if(!c)return {text:'合同状态读取中',tone:'neutral'};return c.activeRevision?{text:`生效 ${c.activeRevision}`,tone:'ok'}:{text:'未签发',tone:'warn'};}
const HUB_OPS=[['url','从网站提取','读公网页面颜色、字号、圆角'],['source','从源码提取','按当前工作区起草这一版'],['import','导入设计规范','编辑 DESIGN.md 后校验存草稿'],['inherit','继承应用规范','按另一个应用的 token 起草']];
function hubOps(){return `<div class="dh-hub-tiles">${HUB_OPS.map(([kind,label,hint])=>`<button type="button" class="dh-hub-tile" data-action="assetOp('${kind}')" title="${esc(hint)}">${hubIcon(kind==='url'?'globe':kind==='source'?'code':kind==='import'?'upload':'inherit')}<span>${esc(label)}</span><small>${esc(hint)}</small></button>`).join('')}</div>`;}
function hubApps(){const apps=catalog?.assets?.apps||[];if(!apps.length)return '<section class="panel"><p class="muted">当前工作区未读取到已登记的应用设计资产。</p></section>';
 return `<div class="file-list dh-hub-apps">${apps.map(a=>{const c=hubContract(a.appId),main=a.appId==='heji-web';
  return `<button type="button" class="file dh-hub-row" data-action="openAssetApp('${esc(a.appId)}')" title="${esc(hubTypeNote(a))}"><span class="dh-hub-appicon${main?' is-main':''}" aria-hidden="true">${esc([...a.name][0]||'')}</span><span class="dh-hub-row-main"><strong>${esc(a.name)}</strong><small>${esc(hubType(a))} · <span class="dh-hub-state is-${c.tone}">${esc(c.text)}</span></small></span><em aria-hidden="true">›</em></button>`;}).join('')}</div>`;}
function hubCaps(){const st=mwg?.status||{},a=mwg?.activity||{};
 const rows=[
  ['design-md','DESIGN.md 标准','0.4.0 · 官方导出器（锁定）'],
  ['mwg','Modern Web Guidance',mwg?.failed?'暂不可读':st.available?`${esc(st.version||'1.0.4')} · ${esc(String(st.guides||0))} 篇指南`:'当前不可用 · 宿主未安装'],
  ['stitch','Stitch 设计提取','上游文字快照 · 不连云'],
  ['google','Google 审美指南','上游文字快照 · 仅做反例自查'],
  ['usability','对比度与可用性检查','14 项人工检查 + 自动对比度断言']
 ];
 const detail=hubCapDetail();
 return `<div class="file-list dh-hub-caps">${rows.map(([id,name,meta])=>`<button type="button" class="file dh-hub-cap" data-action="hubCapability('${id}')" aria-expanded="${hubCap===id}"><span class="dh-hub-capmain"><strong>${esc(name)}</strong><small>${meta}</small></span><em>版本与调用记录</em></button>`).join('')}</div>`+detail;}
function hubCapDetail(){
 if(hubCap==='design-md')return `<section class="panel dh-hub-capdetail" aria-label="DESIGN.md 标准"><h3>DESIGN.md 标准</h3><p>官方 @google/design.md 0.4.0（宿主锁定）。DESIGN.md 是交换视图，CSS 仍是 token 源；也能导出 Tailwind v3 / v4 与 DTCG。</p><p class="muted">调用记录：设计合同页「导出给其他工具」「在这一版上编辑」；命令行 design-md.mjs export / lint / generate。宿主没装或版本不符时，导出会明确报不可用。</p>${fileRows([0,12])}</section>`;
 if(hubCap==='mwg'){const st=mwg?.status||{},a=mwg?.activity||{};if(mwg?.failed)return `<section class="panel dh-hub-capdetail" aria-label="Modern Web Guidance"><h3>Modern Web Guidance</h3><p class="muted">暂时读不到外部规范状态。</p></section>`;const top=(a.topGuides||[]).slice(0,3).map(g=>`<li><span>${esc(g.id)}</span><b>${esc(g.count)} 次</b></li>`).join('');return `<section class="panel dh-hub-capdetail" aria-label="Modern Web Guidance"><h3>Modern Web Guidance</h3><p>锁定 ${esc(st.version||'1.0.4')}，离线可查、遥测已关闭；只管实现写法，视觉仍以本规范为准。</p><p class="muted">调用记录：近 ${esc(String(a.days||14))} 天扫到 ${esc(String(a.found||0))} 处过时写法、${esc(String(a.scans||0))} 次扫描；视觉评审页与回合末扫描共用同一份指南。</p>${top?`<ul class="dh-drift-list">${top}</ul>`:''}${st.available?'':'<p class="muted">当前不可用，读不到指南清单。</p>'}</section>`;}
 if(hubCap==='stitch')return `<section class="panel dh-hub-capdetail" aria-label="Stitch 设计提取"><h3>Stitch 设计提取</h3><p>上游 Stitch 的提取与审美指南以锁定文字快照放在界面打磨技能 references/upstream/，不连 Stitch 云、不拉在线资源。</p><p class="muted">用在哪：新应用或用户明说重新设计时，用它定方向；已签发合同的应用只拿来做反例自查。</p></section>`;
 if(hubCap==='google')return `<section class="panel dh-hub-capdetail" aria-label="Google 审美指南"><h3>Google 审美指南</h3><p>Google 前端审美与 Stitch 品味指南同样是锁定文字快照，只在审美分层 C 层（新应用 / 明说重新设计）用来定方向。</p><p class="muted">调用记录：界面打磨技能出稿前按需读取，不进回合末自动检查。</p></section>`;
 if(hubCap==='usability')return `<section class="panel dh-hub-capdetail" aria-label="对比度与可用性检查"><h3>对比度与可用性检查</h3><p>PB-001 把基础可用性落到逐场景断言与真实截图：无重叠、裁切、遮挡、横滑，操作可达；文字色与底色跑对比度检查。</p><p class="muted">调用记录：改界面时回合末由棘轮与浏览器体检执行；需要完整验收报告时走深度体检。</p>${fileRows([2,22,30])}</section>`;
 return '';
}
function hubGov(){const d=catalog?.drift,active=(contracts?.apps||[]).filter(a=>a.activeRevision).length,total=contracts?.apps?.length||0;
 const cards=[
  ['规范与版本','可追溯',contracts?`${total} 份合同 · ${active} 份生效`:'合同状态待读取'],
  ['漂移检查','增量治理',d?`近 ${esc(String(d.days))} 天 ${esc(String(d.hits))} 次命中`:'回合内检查，对照基线'],
  ['浏览器体检','多端检查','手机 / 电脑 × 浅 / 夜'],
  ['交付门禁','证据校验','候选一致、覆盖齐全才放行']
 ];
 return `<div class="dh-hub-tiles">${cards.map(([k,v,n])=>`<div class="dh-hub-gov"><span class="dh-hub-gov-k">${esc(k)}</span><span class="dh-hub-gov-v">${esc(v)}</span><span class="dh-hub-gov-n">${esc(n)}</span></div>`).join('')}</div>`;}
function hubMore(){const comps=(catalog?.assets?.components||[]).length;
 const rows=[
  ['components','组件活样本',comps?`${comps} 类组件`:'组件目录'],
  ['contracts','设计合同',contracts?`${contracts.apps.length} 个应用`:'起草 / 批准 / 回退'],
  ['review','视觉评审','最近 20 次'],
  ['baseline','视觉基准','截图比对 · 待确认'],
  ['overview','四层规范与核心文件',`${FILES.length} 份文件`]
 ];
 return `<div class="file-list">${rows.map(([id,name,tail])=>`<button type="button" class="file" data-action="goSection('${id}')"><span><strong>${esc(name)}</strong></span><em>${esc(tail)} ›</em></button>`).join('')}</div>`;}
function hubView(){
 const apps=catalog?.assets?.apps||[],active=(contracts?.apps||[]).filter(a=>a.activeRevision).length;
 const version=catalog?.changelog?.version;
 const hero=`<section class="dh-hub-hero"><div class="dh-hub-hero-body"><span class="dh-hub-eyebrow"><span class="dh-hub-dot" aria-hidden="true"></span>设计 harness${version?` · ${esc(version)}`:''}</span><h2>设计与规范，可查、可管、可追溯</h2><p class="muted">${apps.length?`${apps.length} 个应用 · ${active} 份合同生效 · ${Math.max(0,apps.length-active)} 个未签发`:'正在读取应用设计资产…'}</p></div><button type="button" class="dh-hub-orb" data-action="goSection('log')" aria-label="查看最近变更">${hubIcon('arrow')}</button></section>`;
 const loading=!catalog&&loading?'<p class="muted" role="status">正在读取设计资产…</p>':'';
 return hero+loading+`<div class="dh-hub-sec"><div class="section-head"><h2>应用设计资产</h2><button type="button" class="quiet dh-hub-plus" data-action="readFile(32)" aria-label="查看应用注册表">应用注册表 →</button></div>${hubApps()}</div>`+`<div class="dh-hub-cols"><div class="dh-hub-sec dh-hub-ops"><div class="section-head"><h2>设计资产操作</h2></div>${hubOps()}</div><div class="dh-hub-sec dh-hub-caps-sec"><div class="section-head"><h2>设计能力资产</h2></div>${hubCaps()}</div><div class="dh-hub-sec dh-hub-govsec"><div class="section-head"><h2>质量治理</h2></div>${hubGov()}</div><div class="dh-hub-sec dh-hub-more"><div class="section-head"><h2>更多入口</h2><small>原有分区不变</small></div>${hubMore()}</div></div>`;
}
// 应用行 → 该应用的变量画廊；四个操作 → 合同页对应的既有流程。
function openAssetApp(id){selectedAppId=id;contractApp=id;goSection('vars');}
async function assetOp(kind){
 const id=selectedAppId||'heji-web';contractApp=id;
 if(kind==='import'){await assetImport();return;}
 contractForm=null;contractEditor=null;contractRef=null;contractDetail=null;contractNotice='';contractDetailError='';
 if(kind==='source'){contractForm={appId:id,kind:'draft'};goSection('contracts');return;}
 if(!contracts&&!contractsLoading)await loadContracts();
 const app=contracts?.apps?.find(a=>a.appId===id);
 if(!app?.activeRevision){contractDetailError=`${app?app.name:id} 还没有生效版本：先在「起草当前工作区这一版」起草并由人批准，再从生效版提取或继承。`;goSection('contracts');return;}
 contractRef={appId:id,url:'',fromApp:'',busy:'',error:''};
 goSection('contracts');
}
async function assetImport(){
 const id=selectedAppId||'heji-web';contractApp=id;contractForm=null;contractRef=null;contractEditor=null;contractDetail=null;contractNotice='';contractDetailError='';
 if(!contracts&&!contractsLoading)await loadContracts();
 const app=contracts?.apps?.find(a=>a.appId===id);
 if(!app||!app.activeRevision){contractDetailError=`${app?app.name:id} 还没有生效版本：先在「起草当前工作区这一版」起草并由人批准，再在这一版上导入 DESIGN.md。`;goSection('contracts');return;}
 goSection('contracts');
 await contractEdit(app.activeRevision);
}
function hubCapability(id){hubCap=hubCap===id?'':id;home();}
function versionTag(v){return v?`<span class="tag neutral dh-version">${esc(v)}</span>`:'';}
const RULE_LABEL={'color-literal':'写死色值','font-size-px':'写死字号','radius-px':'写死圆角','z-index-literal':'写死层级','inline-style-literal':'JS 里内联色值','base-token-redefine':'重定义基础 token','deprecated-token':'使用已弃用旧档'};
function driftPanel(){const d=catalog?.drift;if(!d)return '';const head=`<div class="section-head"><h2>漂移统计</h2><small>近 ${esc(d.days)} 天 · 回合内检查</small></div>`;if(!d.hits&&!d.cleared)return `<section class="dh-drift">${head}<p class="muted">近 ${esc(d.days)} 天没有新增设计违规。改界面时，规则命中会记在这里。</p></section>`;const rows=(list,key)=>list.slice(0,3).map(x=>`<li><span>${esc(key==='rule'?(RULE_LABEL[x.rule]||x.rule):x[key])}</span><b>${esc(x.count)}</b></li>`).join('');return `<section class="dh-drift">${head}<dl class="dh-drift-nums"><div><dt>命中</dt><dd>${esc(d.hits)} 次</dd></div><div><dt>违规</dt><dd>${esc(d.violations)} 处</dd></div><div><dt>之后改好</dt><dd>${esc(d.cleared)} 次</dd></div></dl>`+(d.byRule&&d.byRule.length?`<details class="panel"><summary>最常踩的规则与文件</summary><h3>规则</h3><ul class="dh-drift-list">${rows(d.byRule,'rule')}</ul><h3>文件</h3><ul class="dh-drift-list">${rows(d.byFile,'file')}</ul></details>`:'')+`<p class="dh-drift-note muted">提醒用尽仍未改掉的会在会话时间线留通知，部署门禁是最后一道。</p></section>`;}
// 外部规范（WP4）：上游 Modern Web Guidance 的状态、各应用存量与近 14 天回合检查；不可用要直说，不显示成正常。
function mwgPanel(){if(!mwg)return '';const head=`<div class="section-head"><h2>外部规范</h2><small>Modern Web Guidance · 只提醒不拦</small></div>`;if(mwg.failed)return `<section class="dh-mwg">${head}<p class="muted">暂时读不到外部规范状态。</p></section>`;const st=mwg.status||{};if(!st.available)return `<section class="dh-mwg">${head}<p class="dh-mwg-off" role="status">不可用：${esc(st.reason||'原因未知')}。AI 写界面前查不到现代写法，回合结束也不会扫描。</p></section>`;const rows=(mwg.baselines||[]).map(b=>`<li><span>${esc(b.name||b.appId)}</span><b>${b.total===null?esc(b.error||'无基线'):esc(b.total)+' 处'}</b></li>`).join('');const total=(mwg.baselines||[]).reduce((n,b)=>n+(b.total||0),0);const a=mwg.activity||{found:0,scans:0,days:14,topGuides:[]};const top=(a.topGuides||[]).map(g=>`<li><span>${esc(g.id)}</span><b>${esc(g.count)}</b></li>`).join('');return `<section class="dh-mwg">${head}<dl class="dh-drift-nums"><div><dt>指南</dt><dd>${esc(st.guides)} 篇</dd></div><div><dt>存量</dt><dd>${esc(total)} 处</dd></div><div><dt>近 ${esc(a.days)} 天新增</dt><dd>${esc(a.found)} 处</dd></div></dl>`+(rows?`<details class="panel"><summary>各应用存量${top?'与常见问题':''}</summary><h3>存量（基线）</h3><ul class="dh-drift-list">${rows}</ul>${top?`<h3>近 ${esc(a.days)} 天常见</h3><ul class="dh-drift-list">${top}</ul>`:''}</details>`:'')+`<p class="dh-drift-note muted">版本 ${esc(st.version)}（锁定）· 遥测已关闭 · ${esc(st.license||'')}。视觉以本规范为准，MWG 只管实现写法；回合结束只提醒比存量多出来的过时写法。</p></section>`;}
function overview(){return '<p class="dh-purpose muted">'+(catalog?.changelog?.version?'当前版本 '+versionTag(catalog.changelog.version)+' · ':'')+'原则定取舍，规范定做法，真实验收看体验。</p>'+latestChange()+driftPanel()+mwgPanel()+'<div class="section-head"><h2>基础规范</h2><small>四层 · 同一套设计</small></div>'+cards()+`<details class="panel dh-all-files"><summary>查阅全部 ${FILES.length} 个核心文件</summary><div class="file-list">${fileRows(FILES.map((_,i)=>i))}</div></details>`;}
function flowEntry(){return `<button class="dh-flow-card" data-action="openFlow(0)" aria-label="查看核心工作流图：主流程和 ${FLOWS.length-1} 个分支场景"><span class="dh-flow-head"><strong>核心工作流图</strong><em>点击查看 →</em></span><small>从提需求到上线，含 ${FLOWS.length-1} 个分支场景，可切换查看。</small><span class="dh-flow-peek" aria-hidden="true">${flowSvg(FLOWS[0],'peek',false).outerHTML}</span></button>`;}
function openFlow(i){sectionScroll[section]=scrollPosition();navigate(`${ROOT}/file-${FILES.length+i}`);}
function chooseFlow(i){flowIndex=i;paintFlow();}
function paintFlow(){layer=null;currentFile=null;renderNavigation();const f=FLOWS[flowIndex];app.innerHTML=`<div class="loop-area-nav rt-chips dh-flow-tabs" role="group" aria-label="流程分支">${FLOWS.map((x,i)=>`<button class="filter-chip" data-action="chooseFlow(${i})" aria-pressed="${i===flowIndex}">${x.tab}</button>`).join('')}</div><section class="dh-flow"><h2>${f.title}</h2><p class="muted">${f.lead}</p><div class="dh-flow-canvas"></div><ul class="dh-flow-foot muted">${f.foot.map(t=>`<li>${t}</li>`).join('')}</ul></section>`;app.querySelector('.dh-flow-canvas').append(flowSvg(f,flowIndex,true));window.piSegSync?.();scrollContent(0);}
function workflow(){return sectionTitle('从需求到上线','先确认设计，再实现和验收；发布需要单独确认。')+flowEntry()+`<ol class="dh-steps">${STEPS.map((s,i)=>`<li><span class="dh-step-number">0${i+1}</span><div><h3>${s[0]}</h3><p class="muted">${s[1]}</p><p>${s[2]}</p><p class="muted">${s[3]}</p><details><summary>关联依据</summary>${fileRows(s[4])}</details></div></li>`).join('')}</ol>`;}
const LOOP_AREAS=[['exceptions','特例规则'],['iteration','迭代机制'],['inherit','继承关系']];
let loopArea='exceptions';
function exceptionsView(){return `<section class="loop"><h3>让已接受的例外成为后续依据</h3><div class="loop-case">${loopPanel(1)}</div><p class="loop-boundary">这里只说明机制，不代表已读取线上裁定数量或真实命中记录。</p></section>`;}
function loopView(){const views={exceptions:exceptionsView,iteration:loopSection,inherit:inheritanceSection};return sectionTitle('持续改进','实现有问题就修实现；规则不适用就修规范。已接受的例外按范围沿用。')+`<div class="loop-area-nav rt-chips" role="group" aria-label="Loop 分区">${LOOP_AREAS.map(([id,label])=>`<button class="filter-chip" aria-pressed="${id===loopArea}" data-action="chooseLoopArea('${id}')">${label}</button>`).join('')}</div><div id="loop-area-content">${views[loopArea]()}</div>`;}
function chooseLoopArea(id){loopArea=id;home();scrollContent(0);}
function goLoop(id){loopArea=id;goSection('loop');}
function changeSummary(e){return (e.why||'规范已更新，可查看原因、依据与关联文件。').split(/[。；\n]/)[0]+'。';}
function latestChange(){const e=catalog?.changelog?.entries?.[0];if(!catalog)return '<section class="latest" aria-busy="'+loading+'"><p class="muted">'+(loadError?'最近变更尚未加载，请重试。':'正在读取最近变更…')+'</p></section>';if(!e)return '<section class="latest"><h3>最近变更</h3><p class="muted">'+(catalog.changelog?.status==='unavailable'?'暂时无法读取记录，请重试。':'还没有变更记录。')+'</p></section>';return `<section class="dh-recent"><div class="section-head"><h2>最近变更</h2><button class="quiet" data-action="goSection('log')">查看全部 →</button></div><button class="latest" data-action="goSection('log')"><time>${versionTag(e.version)} ${esc(e.date)}</time><h3>${esc(e.title)}</h3><p>${esc(changeSummary(e))}</p><footer><span>涉及 ${e.files.length} 个文件</span><span>查看原因与依据 →</span></footer></button></section>`;}
function logFile(f){const name=f.name||f.path.split('/').pop();return f.id!==null?`<button class="file" data-action="readFile(${Number(f.id)})"><span><strong>${esc(name)}</strong><small>${esc(f.path)}</small></span><em>阅读 →</em></button>`:`<div class="file"><span><strong>${esc(name)}</strong><small>${esc(f.path)}</small></span></div>`;}
function logView(){const head=sectionTitle('变更日志','一眼了解变化，需要时再追溯原因、依据和技术详情。');if(!catalog)return head+'<p class="muted">正在读取…</p>';const list=catalog.changelog?.entries||[];if(!list.length)return head+`<section class="panel"><h3>${catalog.changelog?.status==='unavailable'?'暂时无法读取变更记录':'还没有变更记录'}</h3><p class="muted">${catalog.changelog?.status==='unavailable'?'请稍后重试，或阅读原文。':'规范第一次更新后，这里会显示改动、原因和依据。'}</p><button class="quiet" data-action="refreshCatalog()">重新读取</button></section><button class="quiet" data-action="readFile(24)">阅读变更日志原文 →</button>`;return head+'<div class="dh-log-list">'+list.map(e=>`<article class="log-item"><time>${versionTag(e.version)} ${esc(e.date)}</time><h3>${esc(e.title)}</h3><p class="muted">${esc(changeSummary(e))}</p><details><summary>原因与依据</summary><h3>为什么改</h3><p>${esc(e.why||'尚未填写')}</p><h3>依据</h3><p>${esc(e.source||'尚未填写')}</p><details><summary>关联文件与完整说明</summary>${e.files.map(logFile).join('')}</details></details></article>`).join('')+'</div><button class="quiet" data-action="readFile(24)">阅读变更日志原文 →</button>';}
const COLOR_VAL_RE=/^(?:#[0-9a-f]{3,8}|(?:rgba?|hsla?|oklch|lab|lch|color-mix)\()/i;
const RECIPE_TOK_RE=/^--(?:heji-|glass-|dock-hi)/;
const INTERNAL_TOK_RE=/^--(?:android-|safe-area-|kb-|bottomnav-|system-bar-|rt-|list-|deploy-|artifact-|ctx-|conn-|turn-|note-|room-|rail-w|page-w|page-subtabs|sheet-)/;
const SAFE_ASSET_SRC_RE=/^\/(?:icons\/[\w.-]+\.(?:png|svg)|logos\/[\w.-]+\.svg|favicon\.svg|apple-touch-icon\.png)$/;
const DEPRECATED_TOK_REPLACE={'--fs-md':'--fs-sm 或 --fs-base','--fs-lg':'--fs-base 或 --fs-h2','--r-ctl':'--r-sm 或 --r-md','--r-lg':'--r-md 或 --r-xl','--radius':'--r-sm 或 --r-md','--z-float':'--z-content 或 --z-nav','--z-overlay':'--z-popover 或 --z-modal','--z-backdrop':'--z-modal','--line':'--border'};
function safeCssVal(v){const s=String(v||'').trim();if(!s||/[;{}]|<\/|url\s*\(/i.test(s))return '';return s;}
function tokenRoleTag(meta){if(!meta)return '';if(meta.role==='inherited')return '<span class="tag neutral">平台继承</span>';if(meta.role==='overridden')return `<span class="tag warn" title="平台默认 ${esc(meta.platformValue||'')}">覆盖平台</span>`;if(meta.role==='platform')return '<span class="tag">共享源</span>';return '';}
function tokenTierOf(k,meta,isMain){if(meta?.tier)return meta.tier;if(k in DEPRECATED_TOK_REPLACE)return 'deprecated';if(isMain&&RECIPE_TOK_RE.test(k))return 'recipe';if(INTERNAL_TOK_RE.test(k))return 'internal';return 'core';}
function splitTokenTiers(map,tokenMeta,isMain){
 const core={},recipe={},deprecated={},internal={};
 for(const [k,v] of Object.entries(map||{})){
  const t=tokenTierOf(k,tokenMeta?.[k],isMain);
  if(t==='recipe')recipe[k]=v;else if(t==='deprecated')deprecated[k]=v;else if(t==='internal')internal[k]=v;else core[k]=v;
 }
 return {core,recipe,deprecated,internal};
}
function brandSection(list){
 const valid=(list||[]).filter(a=>a&&SAFE_ASSET_SRC_RE.test(String(a.src||'')));
 if(!valid.length)return '';
 const logos=valid.filter(a=>a.kind==='logo');
 const icons=valid.filter(a=>a.kind==='icon');
 const runtimes=valid.filter(a=>a.kind==='runtime');
 const logoHtml=logos.length?`<div class="dh-brand-logos">${logos.map(a=>`<article class="dh-brand-card"><div class="dh-brand-stage dh-brand-stage--${a.surface==='dark'?'dark':'light'}"><img class="dh-brand-logo-img" src="${esc(a.src)}" alt="${esc(a.name)}" decoding="async"></div><div class="dh-brand-body"><strong>${esc(a.name)}</strong><p class="muted">${esc(a.usage)}</p><span class="dh-tok-val">${esc(a.filePath.split('/').pop()||'')}</span></div></article>`).join('')}</div>`:'';
 const iconHtml=icons.length?`<div class="dh-brand-icons">${icons.map(a=>`<article class="dh-brand-icon-card"><div class="dh-brand-icon-stage${a.maskable?' is-maskable':''}"><img class="dh-brand-icon-img" src="${esc(a.src)}" alt="${esc(a.name)}" decoding="async">${a.maskable?'<span class="dh-maskable-ring" aria-hidden="true"></span>':''}</div><div class="dh-brand-body"><div class="dh-brand-icon-title"><strong>${esc(a.name)}</strong>${a.maskable?'<span class="tag neutral">80% 安全区</span>':''}</div><p class="muted">${esc(a.usage)}</p></div></article>`).join('')}</div>`:'';
 const rtSrc=a=>(typeof piLogoSrc==='function'?piLogoSrc(a.name):a.src);
 const runtimeHtml=runtimes.length?`<details class="panel dh-brand-runtimes"><summary>第三方模型 / 运行时标识（${runtimes.length} 个 · 仅运行时识别）</summary><p class="muted">仅供会话列表、选择器与配额区识别对应运行时，不作为主应用品牌标识。</p><div class="dh-runtime-grid">${runtimes.map(a=>`<div class="dh-runtime-chip"><span class="dh-runtime-mark${a.name==='kimi'?' is-dark':''}"><img src="${esc(rtSrc(a))}" alt="${esc(a.name)}" decoding="async"></span><span>${esc(a.name)}</span></div>`).join('')}</div></details>`:'';
 return `<section class="dh-brand-section"><div class="section-head"><h2>品牌标识</h2><small>Logo 与 App Icon</small></div>${logoHtml}${iconHtml}${runtimeHtml}</section>`;
}
function categorizeTokens(map){
 const g={colors:[],fontSizes:[],radii:[],spacing:[],sizes:[],shadows:[],zIndex:[],others:[]};
 for(const [k,v] of Object.entries(map||{})){
  if(/^--shadow/i.test(k))g.shadows.push([k,v]);
  else if(/^--z-/i.test(k))g.zIndex.push([k,v]);
  else if(/^--(?:fs-|font-size|text-size)/i.test(k))g.fontSizes.push([k,v]);
  else if(/^--(?:r-|radius)/i.test(k))g.radii.push([k,v]);
  else if(/^--(?:sp-|pad|gap)/i.test(k))g.spacing.push([k,v]);
  else if(/^--(?:touch|ctl-h|nav-pill-h|bottomnav-h|topnav|quicknav)/i.test(k))g.sizes.push([k,v]);
  else if(COLOR_VAL_RE.test(v))g.colors.push([k,v]);
  else g.others.push([k,v]);
 }
 g.fontSizes.sort((a,b)=>(parseFloat(b[1])||0)-(parseFloat(a[1])||0));
 g.zIndex.sort((a,b)=>(parseFloat(a[1])||0)-(parseFloat(b[1])||0));
 return g;
}
function renderTokenGroups(map,roleOf,compact){
 const groups=categorizeTokens(map);
 const swatchHtml=groups.colors.length?`<section class="dh-token-group"><div class="section-head"><h2>色板</h2><small>${groups.colors.length} 个</small></div><div class="dh-swatch-grid">${groups.colors.map(([k,v])=>`<div class="dh-swatch"><div class="dh-swatch-chip" data-dh-prop="--dh-v" data-dh-val="${esc(v)}"></div><div class="dh-swatch-body"><span class="dh-tok-name">${esc(k)}</span><span class="dh-tok-val">${esc(v)}</span><div class="dh-tok-row-tags">${tokenRoleTag(roleOf(k))}</div></div></div>`).join('')}</div></section>`:'';
 const typeHtml=groups.fontSizes.length?`<section class="dh-token-group"><div class="section-head"><h2>字号阶梯</h2><small>${groups.fontSizes.length} 档 · 真实字号渲染</small></div><div class="dh-type-list">${groups.fontSizes.map(([k,v])=>`<div class="dh-type-item"><div class="dh-type-sample" data-dh-prop="--dh-v" data-dh-val="${esc(v)}">合集设计规范 Aa 123</div><div class="dh-type-meta"><span class="dh-tok-name">${esc(k)}</span><span class="dh-tok-val">${esc(v)}</span>${tokenRoleTag(roleOf(k))}</div></div>`).join('')}</div></section>`:'';
 const radiusHtml=groups.radii.length?`<section class="dh-token-group"><div class="section-head"><h2>圆角</h2><small>${groups.radii.length} 档</small></div><div class="dh-radius-grid">${groups.radii.map(([k,v])=>`<div class="dh-radius-card"><div class="dh-radius-box" data-dh-prop="--dh-v" data-dh-val="${esc(v)}"></div><span class="dh-tok-name">${esc(k)}</span><div class="dh-type-meta"><span class="dh-tok-val">${esc(v)}</span>${tokenRoleTag(roleOf(k))}</div></div>`).join('')}</div></section>`:'';
 const spacingHtml=groups.spacing.length?`<section class="dh-token-group"><div class="section-head"><h2>间距刻度</h2><small>${groups.spacing.length} 档</small></div><div class="dh-scale-list">${groups.spacing.map(([k,v])=>`<div class="dh-scale-item"><div class="dh-type-meta"><span class="dh-tok-name">${esc(k)}</span><span class="dh-tok-val">${esc(v)}</span>${tokenRoleTag(roleOf(k))}</div><div class="dh-scale-bar-wrap"><span class="dh-scale-bar" data-dh-prop="--dh-v" data-dh-val="${esc(v)}"></span></div></div>`).join('')}</div></section>`:'';
 const sizeHtml=groups.sizes.length?`<section class="dh-token-group"><div class="section-head"><h2>触控与控件高度</h2><small>${groups.sizes.length} 项</small></div><div class="dh-scale-list">${groups.sizes.map(([k,v])=>`<div class="dh-scale-item"><div class="dh-type-meta"><span class="dh-tok-name">${esc(k)}</span><span class="dh-tok-val">${esc(v)}</span>${tokenRoleTag(roleOf(k))}</div><div><span class="dh-size-pill" data-dh-prop="--dh-v" data-dh-val="${esc(v)}">${esc(v)}</span></div></div>`).join('')}</div></section>`:'';
 const shadowHtml=groups.shadows.length?`<section class="dh-token-group"><div class="section-head"><h2>阴影</h2><small>${groups.shadows.length} 档</small></div><div class="dh-shadow-grid">${groups.shadows.map(([k,v])=>`<div class="dh-shadow-card"><div class="dh-shadow-box" data-dh-prop="--dh-v" data-dh-val="${esc(v)}"></div><span class="dh-tok-name">${esc(k)}</span><span class="dh-tok-val">${esc(v)}</span></div>`).join('')}</div></section>`:'';
 const zHtml=groups.zIndex.length?`<section class="dh-token-group"><div class="section-head"><h2>层级（z-index）</h2><small>${groups.zIndex.length} 层</small></div><div class="dh-scale-list">${groups.zIndex.map(([k,v],idx)=>{const pct=Math.round(((idx+1)/groups.zIndex.length)*100)+'%';return `<div class="dh-scale-item"><div class="dh-type-meta"><span class="dh-tok-name">${esc(k)}</span><span class="dh-tok-val">${esc(v)}</span>${tokenRoleTag(roleOf(k))}</div><div class="dh-z-bar" data-dh-prop="--dh-z-w" data-dh-val="${pct}"></div></div>`;}).join('')}</div></section>`:'';
 const otherList=`<ul class="dh-other-list">${groups.others.map(([k,v])=>`<li><span class="dh-tok-name">${esc(k)}</span><span class="dh-tok-val">${esc(v)}</span></li>`).join('')}</ul>`;
 const otherHtml=groups.others.length?(compact?`<div class="dh-token-group">${otherList}</div>`:`<details class="panel"><summary>其余 ${groups.others.length} 个基础变量（如字族、动效、强调环）</summary>${otherList}</details>`):'';
 return swatchHtml+typeHtml+radiusHtml+spacingHtml+sizeHtml+shadowHtml+zHtml+otherHtml;
}
function assetsView(){
 const head=sectionTitle('变量画廊','按应用查看品牌标识与分级设计变量：默认展开基础档位，材质配方与内部变量按需展开。');
 if(!catalog)return head+'<p class="muted">正在读取各应用设计资产…</p>';
 const apps=catalog.assets?.apps||[];
 if(!apps.length)return head+'<section class="panel"><p class="muted">当前工作区未读取到已登记的应用设计资产。</p></section>';
 const cur=apps.find(a=>a.appId===selectedAppId)||apps[0];selectedAppId=cur.appId;
 const isMain=cur.appId==='heji-web';
 const hasDark=Object.keys(cur.tokens?.dark||{}).length>0;
 const mode=hasDark&&assetTheme==='dark'?'dark':'light';
 if(!hasDark)assetTheme='light';
 const activeMap=mode==='dark'?{...cur.tokens.light,...cur.tokens.dark}:(cur.tokens?.light||{});
 const shownMap=mode==='dark'?cur.tokens.dark:cur.tokens.light;
 const tiers=splitTokenTiers(shownMap,cur.tokenMeta,isMain);
 const coreCount=Object.keys(tiers.core).length,recipeCount=Object.keys(tiers.recipe).length,depCount=Object.keys(tiers.deprecated).length,internalCount=Object.keys(tiers.internal).length;
 const roleOf=k=>cur.tokenMeta?.[k];
 const appChips=`<div class="dh-asset-bar rt-chips" role="group" aria-label="选择应用">${apps.map(a=>`<button type="button" class="filter-chip" aria-pressed="${a.appId===cur.appId}" data-action="chooseAssetApp('${esc(a.appId)}')">${esc(a.name)}</button>`).join('')}</div>`;
 const themeLabels=cur.themes.map(t=>t==='dark'?'夜间':'浅色').join(' + ');
 const tCounts=cur.counts.tiers;
 const stats=isMain
  ?`${tCounts?`<span>基础 ${tCounts.core} 项</span>${tCounts.deprecated?`<span>兼容旧档 ${tCounts.deprecated} 项</span>`:''}<span>材质配方 ${tCounts.recipe} 项</span><span>内部 ${tCounts.internal} 项</span>`:`<span>浅色 ${cur.counts.light} 项</span>`}<span>夜间覆写 ${cur.counts.dark} 项</span><span>共享源 ${cur.counts.inherited} 项</span>`
  :`<span>变量 ${cur.counts.light} 项</span>${cur.counts.dark?`<span>夜间覆写 ${cur.counts.dark} 项</span>`:''}<span>平台继承 ${cur.counts.inherited} 项</span><span>本应用覆盖 ${cur.counts.overridden} 项</span>`;
 const docLinks=[
  cur.systemFileId!==null?`<button type="button" class="quiet" data-action="readFile(${Number(cur.systemFileId)})">风格说明 →</button>`:'',
  cur.tokensFileId!==null?`<button type="button" class="quiet" data-action="readFile(${Number(cur.tokensFileId)})">变量快照 →</button>`:'',
  cur.cssFileId!==null?`<button type="button" class="quiet" data-action="readFile(${Number(cur.cssFileId)})">实际样式 →</button>`:''
 ].filter(Boolean).join('');
 const metaCard=`<section class="dh-asset-meta"><div class="dh-asset-meta-head"><h3>${esc(cur.name)}</h3><span class="tag neutral">${esc(themeLabels)}</span></div>${cur.tagline?`<p class="dh-asset-tagline">${esc(cur.tagline)}</p>`:''}<div class="dh-asset-stats">${stats}</div>${docLinks?`<div class="dh-asset-links">${docLinks}</div>`:''}</section>`;
 const brandHtml=brandSection(cur.brandAssets);
 const themeBar=hasDark?`<div class="dh-asset-controls"><span class="muted">主题预览</span><div class="dh-asset-bar rt-chips" role="group" aria-label="变量主题"><button type="button" class="filter-chip" aria-pressed="${mode==='light'}" data-action="chooseAssetTheme('light')">浅色（${cur.counts.light}）</button><button type="button" class="filter-chip" aria-pressed="${mode==='dark'}" data-action="chooseAssetTheme('dark')">夜间覆写（${cur.counts.dark}）</button></div></div>`:'';
 const coreHtml=coreCount?renderTokenGroups(tiers.core,roleOf,false):'';
 const deprecatedHtml=depCount?`<details class="panel dh-token-tier"><summary>兼容旧档（${depCount} 项 · 已弃用，新代码禁写）</summary><p class="muted">保留原值供存量页面零回归过渡，棘轮已拦截新增引用，新样式请改用主档。</p><ul class="dh-other-list">${Object.entries(tiers.deprecated).map(([k,v])=>{const rep=roleOf(k)?.deprecatedReplace||DEPRECATED_TOK_REPLACE[k]||'';return `<li><span class="dh-tok-name">${esc(k)} <span class="tag warn">已弃用</span></span><span class="dh-tok-val">${esc(v)}${rep?` · 改用 ${esc(rep)}`:''}</span></li>`;}).join('')}</ul></details>`:'';
 const recipeHtml=recipeCount?`<details class="panel dh-token-tier"><summary>主应用材质与品牌配方（${recipeCount} 项 · 液态玻璃与极光卡片）</summary><p class="muted">仅主应用控制层与品牌卡片使用，子应用不继承这组配方。</p>${renderTokenGroups(tiers.recipe,roleOf,true)}</details>`:'';
 const internalHtml=internalCount?`<details class="panel dh-token-tier"><summary>业务与运行时内部变量（${internalCount} 项 · 安全区、键盘、页面专用）</summary><p class="muted">供系统栏避让、弹层尺寸或特定业务页使用，不作为通用设计 token。</p><ul class="dh-other-list">${Object.entries(tiers.internal).map(([k,v])=>`<li><span class="dh-tok-name">${esc(k)}</span><span class="dh-tok-val">${esc(v)}</span></li>`).join('')}</ul></details>`:'';
 return head+appChips+metaCard+brandHtml+themeBar+coreHtml+deprecatedHtml+recipeHtml+internalHtml+(Object.keys(activeMap).length?'':'<p class="muted">暂无可展示的变量。</p>');
}
function specimenDemo(name){
 switch(name){
  case '按钮':return '<div class="dh-stage-row"><button type="button" class="btn primary">主操作</button><button type="button" class="btn">默认按钮</button><button type="button" class="btn ghost">次操作</button><button type="button" class="btn danger">删除</button><button type="button" class="btn small">小号</button><button type="button" class="btn icon" aria-label="刷新示例">↻</button></div>';
  case '文字链接按钮':return '<div class="dh-stage-row"><button type="button" class="btn-link">查看详情</button><button type="button" class="btn-link">收起说明</button></div>';
  case '筛选胶囊':return '<div class="rt-chips" role="group" aria-label="筛选示例"><button type="button" class="filter-chip" data-dh-demo="chip" aria-pressed="true">全部</button><button type="button" class="filter-chip" data-dh-demo="chip" aria-pressed="false">未完成</button><button type="button" class="filter-chip" data-dh-demo="chip" aria-pressed="false">已完成</button></div>';
  case '分段切换':return '<div class="seg-multi" role="group" aria-label="分段示例"><button type="button" data-dh-demo="seg" aria-pressed="true">浅色</button><button type="button" data-dh-demo="seg" aria-pressed="false">跟随</button><button type="button" data-dh-demo="seg" aria-pressed="false">夜间</button></div>';
  case '表单字段':return '<div class="field"><label class="field-label" for="dh-demo-field">项目名称</label><input id="dh-demo-field" type="text" value="合集控制台" aria-describedby="dh-demo-err"><span id="dh-demo-err" class="field-error">名称至少需要 2 个字符</span></div>';
  case '单行输入行':return '<div class="input-row"><input type="text" aria-label="单行输入示例" placeholder="输入关键词"><button type="button" class="btn primary">添加</button></div>';
  case '开关':return '<div class="settings-rows"><label class="settings-row settings-switch-row"><span class="settings-row-text"><strong>自动检查规范</strong><small class="muted">改动界面文件时运行增量检查</small></span><input type="checkbox" role="switch" class="settings-switch" checked aria-label="自动检查规范示例"></label><label class="settings-row settings-switch-row"><span class="settings-row-text"><strong>紧凑开关</strong><small class="muted">窄行使用 .settings-switch.sm</small></span><input type="checkbox" role="switch" class="settings-switch sm" aria-label="紧凑开关示例"></label></div>';
  case '搜索栏':return '<div class="search-bar"><input type="search" class="search-bar-input" aria-label="搜索栏示例" placeholder="搜索组件或变量名" value="design"><button type="button" class="search-bar-clear" data-dh-demo="clear-search" aria-label="清空搜索">×</button></div>';
  case '卡片':return '<article class="card"><div class="card-head"><strong>今日概览</strong><span class="muted">已同步</span></div><p class="muted">独立信息块，统一圆角与留白。</p></article>';
  case '设置行列表':return '<div class="settings-rows"><div class="settings-row"><div class="settings-row-text"><strong>自动同步变量</strong><small class="muted">改动 TOKENS 后同步子应用共享块</small></div><span class="tag">已开启</span></div><div class="settings-row"><div class="settings-row-text"><strong>夜间主题</strong><small class="muted">跟随系统明暗切换</small></div><span class="muted">自动 ›</span></div></div>';
  case '折叠行':return '<details class="fold" open><summary>展开查看工具调用细节</summary><p class="muted">正文紧跟触发行展开，不另起卡片气泡。</p></details>';
  case '状态标记':return '<div class="dh-stage-row"><span class="badge">默认</span><span class="badge ok">已通过</span><span class="badge warn">需关注</span><span class="badge bad">已阻断</span><span class="dh-dot-item"><span class="status-dot status-dot--unread" aria-hidden="true"></span>未读</span><span class="dh-dot-item"><span class="status-dot status-dot--pending" aria-hidden="true"></span>待审批</span></div>';
  case '底部抽屉':return '<div class="pi-sheet pi-sheet--inline"><div class="pi-sheet-handle" aria-hidden="true"></div><div class="pi-sheet-head"><strong>新建待办</strong><button type="button" class="btn small ghost" data-dh-demo="open-sheet">试开弹层</button></div><div class="pi-sheet-body"><p class="muted">半屏面板绑定 --sheet-* 与 --kb-*，软键盘弹起时主操作区粘底可见。</p></div><div class="pi-sheet-foot"><button type="button" class="btn ghost">取消</button><button type="button" class="btn primary">保存</button></div></div><dialog class="pi-sheet" data-dh-modal="sheet" aria-label="底部抽屉真实示例"><div class="pi-sheet-handle" aria-hidden="true"></div><div class="pi-sheet-head"><strong>底部抽屉示例</strong><button type="button" class="btn small ghost" data-dh-demo="close-modal">关闭</button></div><div class="pi-sheet-body"><p>这是原生 dialog 呈现的真实 .pi-sheet 抽屉，可按 Esc 或点击关闭退出。</p></div><div class="pi-sheet-foot"><button type="button" class="btn ghost" data-dh-demo="close-modal">取消</button><button type="button" class="btn primary" data-dh-demo="close-modal">确认</button></div></dialog>';
  case '确认弹窗':return '<div class="pi-dialog pi-dialog--inline"><h4 class="pi-dialog-title">确认删除这条草稿？</h4><p class="pi-dialog-body">删除后无法恢复，已发布的规范版本不受影响。</p><div class="pi-dialog-actions"><button type="button" class="btn ghost" data-dh-demo="open-dialog">试开模态弹窗</button><button type="button" class="btn danger">删除</button></div></div><dialog class="pi-dialog" data-dh-modal="dialog" aria-label="确认弹窗真实示例"><h4 class="pi-dialog-title">确认弹窗示例</h4><p class="pi-dialog-body">遮罩使用 --scrim，主危险操作与取消保持清晰间距。</p><div class="pi-dialog-actions"><button type="button" class="btn ghost" data-dh-demo="close-modal">取消</button><button type="button" class="btn primary" data-dh-demo="close-modal">知道了</button></div></dialog>';
  case '操作菜单':return '<div class="dh-stage-stack"><div class="pi-menu" role="menu" aria-label="操作菜单示例"><button type="button" class="pi-menu-item" role="menuitem" data-dh-demo="menu-item">重命名</button><button type="button" class="pi-menu-item" role="menuitem" data-dh-demo="menu-item">复制链接</button><div class="pi-menu-sep" role="separator"></div><button type="button" class="pi-menu-item danger" role="menuitem" data-dh-demo="menu-item">归档会话</button></div><small class="muted" data-dh-menu-status aria-live="polite">点击菜单项体验反馈</small></div>';
  case '一级页页头':return '<div class="dh-mini-bar"><strong>待办</strong><div class="dh-stage-row"><button type="button" class="nav-pill nav-pill--quiet">筛选</button><button type="button" class="nav-pill nav-pill--strong">新建</button></div></div>';
  case '手机顶栏':return '<div class="dh-mini-bar"><strong>会话</strong><button type="button" class="nav-pill nav-pill--quiet">刷新</button></div>';
  case '顶栏控件家族':return '<div class="dh-stage-row"><button type="button" class="nav-pill">标准胶囊</button><button type="button" class="nav-pill nav-pill--strong">强调胶囊</button><button type="button" class="nav-pill nav-pill--quiet">弱化胶囊</button></div>';
  case '返回':return '<div class="dh-mini-bar"><span class="dh-stage-row"><button type="button" class="settings-back" aria-label="返回示例">‹</button><strong>二级页面标题</strong></span></div>';
  case '小程序胶囊':return '<div class="dh-stage-row"><span class="dh-mini-capsule"><span>•••</span><span>｜</span><span>✕</span></span><small class="muted">仅跟随小程序出现</small></div>';
  case '底栏一级应用':return '<div class="dh-mini-bottom"><strong>会话</strong><span>待办</span><span>产物</span><span>更多</span></div>';
  case '页内 Tab':return '<div class="inpage-tabs" role="tablist" aria-label="页内 Tab 示例"><button type="button" role="tab" data-dh-demo="tab" aria-selected="true">全部</button><button type="button" role="tab" data-dh-demo="tab" aria-selected="false">进行中</button><button type="button" role="tab" data-dh-demo="tab" aria-selected="false">已完成</button></div>';
  case '设置页壳':return '<div class="dh-mini-bar"><span class="dh-stage-row"><button type="button" class="settings-back" aria-label="设置页返回示例">‹</button><strong>设置分类页</strong></span><span class="muted">统一滚动容器</span></div>';
  case '通知条':return '<div class="notice" role="status"><span>同步完成：已更新 7 个子应用的共享变量。</span><button type="button" class="notice-action">查看</button><button type="button" class="notice-x" aria-label="关闭示例">×</button></div>';
  case '骨架屏':return '<div class="skeleton dh-skel-line"></div><div class="skeleton dh-skel-line dh-skel-short"></div>';
  case '空态':return '<div class="empty"><strong>还没有待办事项</strong><p class="muted">记下第一条任务，或从会话自动沉淀。</p><button type="button" class="btn primary">新建待办</button></div>';
  case '错误态':return '<section class="error-state" role="alert"><h4 class="error-state-title">暂时无法加载记录</h4><p class="error-state-desc">网络连接中断，已有内容已保留，你可以稍后重试。</p><div class="error-state-actions"><button type="button" class="btn" data-dh-demo="retry">重新加载</button><small class="muted" data-dh-retry-status aria-live="polite"></small></div></section>';
  default:return '';
 }
}
function componentsView(){
 const head=sectionTitle('组件活样本','使用主样式表真实类名实时渲染，跟随当前浅色 / 夜间主题；同概念只复用不重造。');
 if(!catalog)return head+'<p class="muted">正在读取组件目录…</p>';
 const families=catalog.assets?.components||[];
 if(!families.length)return head+'<section class="panel"><p class="muted">当前工作区未读取到组件目录。</p></section>';
 const chips=`<div class="dh-asset-bar rt-chips" role="group" aria-label="按组件家族筛选"><button type="button" class="filter-chip" aria-pressed="${compFamily==='all'}" data-action="chooseCompFamily('all')">全部</button>${families.map(f=>`<button type="button" class="filter-chip" aria-pressed="${compFamily===f.id}" data-action="chooseCompFamily('${esc(f.id)}')">${esc(f.title)}（${f.items.length}）</button>`).join('')}</div>`;
 const visible=compFamily==='all'?families:families.filter(f=>f.id===compFamily);
 const body=visible.map(f=>`<section class="dh-comp-family"><div class="section-head"><h2>${esc(f.title)}</h2>${f.fileId!==null?`<button type="button" class="quiet" data-action="readFile(${Number(f.fileId)})">规范文档 →</button>`:''}</div><div class="dh-specimen-list">${f.items.map(it=>{
  const demo=specimenDemo(it.name);
  const lvCls=it.level==='必须复用'?'tag':'tag neutral';
  return `<article class="dh-specimen"><div class="dh-specimen-head"><h3>${esc(it.name)}</h3><span class="${lvCls}">${esc(it.level)}</span></div><p class="dh-specimen-usage">${esc(it.usage.replace(/`/g,''))}</p><div class="dh-specimen-meta"><code>${esc(it.selector.replace(/`/g,''))}</code><span>示例页：${esc(it.example.replace(/`/g,''))}</span></div>${demo?`<div class="dh-stage">${demo}</div>`:''}</article>`;
 }).join('')}</div></section>`).join('');
 return head+chips+body;
}
function chooseAssetApp(id){selectedAppId=id;home();scrollContent(0);}
function chooseAssetTheme(t){assetTheme=t;home();}
function chooseCompFamily(id){compFamily=id;home();scrollContent(0);}

// ---- 设计合同（WP8）：只读状态 + 人批准生效/回退；写入规则与 scripts/lib/design-revisions.mjs 一致 ----
const REV_STATUS={draft:'草稿',active:'生效中',archived:'已归档'};
const CONTRACT_HEALTH={ok:['健康',''],attention:['需要处理','warn'],unversioned:['还没有生效版本','neutral'],error:['读取失败','warn'],unavailable:['校验不可用','neutral']};
const CHANGE_LABEL={added:'新增',removed:'删除',changed:'修改'};
function contractHealth(app){return CONTRACT_HEALTH[app.health]||CONTRACT_HEALTH.error;}
function contractTag(app){const [label,tone]=contractHealth(app);return `<span class="tag ${tone}">${esc(label)}</span>`;}
function findingsHtml(findings,limit=12){
 if(!findings||!findings.length)return '<p class="muted">没有发现问题。</p>';
 const shown=findings.slice(0,limit);
 return `<ul class="dh-findings">${shown.map(f=>`<li class="is-${esc(f.severity)}"><b>${esc(f.severity==='error'?'错误':f.severity==='warning'?'提醒':'说明')}</b><span>${esc(f.rule)}</span><span>${esc(f.message)}</span></li>`).join('')}</ul>`+(findings.length>limit?`<p class="muted">还有 ${findings.length-limit} 条。</p>`:'');
}
function diffHtml(diff){
 if(!diff)return '';
 const p=diff.payload||{},tokens=p.tokens,assets=p.assets||[];
 if(p.empty)return `<section class="dh-contract-diff"><h4>与生效版本 ${esc(diff.from)} 的差异</h4><p class="muted">没有差异。</p></section>`;
 const assetHtml=assets.length?`<ul class="dh-findings">${assets.map(a=>`<li><b>${esc(CHANGE_LABEL[a.change]||a.change)}</b><span>${esc(a.path)}</span></li>`).join('')}</ul>`:'';
 let tokenHtml='';
 if(tokens&&!tokens.empty){
  const rows=[...(tokens.added||[]).map(t=>['+',t.path,undefined,t.value]),...(tokens.removed||[]).map(t=>['-',t.path,t.value,undefined]),...(tokens.changed||[]).map(t=>['~',t.path,t.from,t.to])];
  const shown=rows.slice(0,40);
  tokenHtml=`<ul class="dh-findings">${shown.map(([k,path,from,to])=>`<li><b>${k}</b><span>${esc(path)}</span><span>${from===undefined?esc(JSON.stringify(to)):`${esc(JSON.stringify(from))} → ${esc(JSON.stringify(to))}`}</span></li>`).join('')}</ul>`+(rows.length>shown.length?`<p class="muted">还有 ${rows.length-shown.length} 项 token 差异，用命令行 diff 看全量。</p>`:'');
 }
 return `<section class="dh-contract-diff"><h4>与生效版本 ${esc(diff.from)} 的差异</h4>${assetHtml}${tokenHtml||''}</section>`;
}
const COLOR_RE=/^(#[0-9a-f]{3,8}|rgba?\(|hsla?\(|oklch\(|color-mix\()/i;
function tokenSwatch(v){return typeof v==='string'&&COLOR_RE.test(v.trim())?`<span class="dh-accept-chip" data-dh-prop="--dh-v" data-dh-val="${esc(v)}" aria-hidden="true"></span>`:'';}
function tokenVal(v){return v===undefined?'':typeof v==='string'?v:JSON.stringify(v);}
function acceptHtml(d){
 const c=d.changes,skip=d.skip||(d.skip=new Set());
 if(!c.items.length&&!c.bodyChanged)return `<section class="dh-contract-diff"><h4>与生效版本 ${esc(c.from)} 的差异</h4><p class="muted">没有差异。</p></section>`;
 const rows=c.items.map(i=>`<li><label class="dh-accept-row"><input type="checkbox" data-accept-path="${esc(i.path)}" ${skip.has(i.path)?'':'checked'}><b>${esc(CHANGE_LABEL[i.change]||i.change)}</b><span class="dh-accept-path">${esc(i.path)}</span><span class="dh-accept-vals">${i.change!=='added'?`${tokenSwatch(i.from)}<s>${esc(tokenVal(i.from))}</s>`:''}${i.change==='changed'?'<span aria-hidden="true">→</span>':''}${i.change!=='removed'?`${tokenSwatch(i.value)}<span>${esc(tokenVal(i.value))}</span>`:''}</span></label></li>`).join('');
 const body=c.bodyChanged?`<li><label class="dh-accept-row"><input type="checkbox" data-accept-path="__body__" ${skip.has('__body__')?'':'checked'}><b>正文</b><span class="dh-accept-path">说明文字（非 token 部分）有改动</span></label></li>`:'';
 const n=c.items.filter(i=>!skip.has(i.path)).length+(c.bodyChanged&&!skip.has('__body__')?1:0),total=c.items.length+(c.bodyChanged?1:0);
 const busy=d.busy?'disabled':'';
 return `<section class="dh-contract-diff dh-accept"><h4>与生效版本 ${esc(c.from)} 的差异 · 逐条勾选</h4><p class="muted">颜色左边是生效版、右边是这一版。取消勾选的项不会搬过去。</p><ul class="dh-findings dh-accept-list">${rows}${body}</ul><p class="muted" role="status">已选 ${n}/${total} 项</p>${d.acceptError?`<p class="dh-form-error" role="alert">${esc(d.acceptError)}</p>`:''}<div class="dh-contract-form-actions"><button type="button" class="quiet" data-action="contractAccept()" ${busy||!n||n===total?'disabled':''}>只保留勾选项，存成新草稿</button><button type="button" class="btn small" data-action="contractLandOpen()" ${busy||!n?'disabled':''}>交给 AI 落地</button></div></section>`;
}
function editorHtml(app){
 const e=contractEditor;if(!e||e.appId!==app.appId)return '';
 if(e.loading)return '<p class="muted" role="status">正在读取这一版的 DESIGN.md…</p>';
 const hint=app.tokenAuthority==='design-md'?'DESIGN.md 是这个应用的 token 源：存成草稿后，交给 AI 落地（写入工作区并重新生成），工作区与存档一致后才能批准。':'这个应用的 token 源是 CSS：编辑出来的是目标稿，不能直接生效；存好后看差异，逐条勾选，再交给 AI 落地到 CSS。';
 return `<section class="dh-contract-form dh-contract-editor" aria-label="编辑 DESIGN.md"><h4>在 ${esc(e.base)} 上编辑 DESIGN.md</h4><p class="muted">${esc(hint)}只写平台存档，不改仓库文件。</p><label>DESIGN.md<textarea id="contract-designmd" rows="18" spellcheck="false" autocomplete="off" ${e.busy?'disabled':''}>${esc(e.text)}</textarea></label>${e.error?`<p class="dh-form-error" role="alert">${esc(e.error)}</p>`:''}<div class="dh-contract-form-actions"><button type="button" class="quiet" data-action="contractEditCancel()">取消</button><button type="button" class="btn small" data-action="contractEditSave()" ${e.busy?'disabled':''}>${e.busy?'校验中…':'校验并存为草稿'}</button></div></section>`;
}
async function contractEdit(revision){
 contractEditor={appId:contractApp,base:revision,text:'',loading:true};contractForm=null;contractNotice='';home();
 try{const d=await api('/api/design-harness/contracts/'+encodeURIComponent(contractApp)+'/'+encodeURIComponent(revision));if(!contractEditor||contractEditor.base!==revision)return;if(typeof d.designMd!=='string'){contractEditor=null;contractNotice='';contractDetailError=`${revision} 没有 DESIGN.md，不能在它上面编辑。`;}else{contractEditor.text=d.designMd;contractEditor.loading=false;}}
 catch(e){if(contractEditor)contractEditor={...contractEditor,loading:false,error:e?.message||'读不到这一版。'};}
 if(routeInfo().kind==='root'&&section==='contracts'){home();document.getElementById('contract-designmd')?.focus({preventScroll:true});}
}
function contractEditCancel(){contractEditor=null;home();}
async function contractEditSave(){
 const e=contractEditor;if(!e||e.busy||e.loading)return;
 const el=document.getElementById('contract-designmd');if(el)e.text=el.value;
 const current=contracts?.apps.find(a=>a.appId===e.appId);if(!current)return;
 e.busy=true;e.error='';home();
 try{
  const r=await api('/api/design-harness/contracts/'+encodeURIComponent(e.appId)+'/edit',{method:'POST',body:JSON.stringify({designMd:e.text,baseRevision:e.base,expectedRevision:current.activeRevision})});
  contractEditor=null;await loadContracts();contractNotice=`已存成草稿 ${r.revision}：还没生效。点「看差异」逐条确认。`;home();
 }catch(err){e.busy=false;e.error=err?.message||'存档失败';home();}
}
function acceptPicked(d){const skip=d.skip||new Set();return{accept:d.changes.items.map(i=>i.path).filter(p=>!skip.has(p)),body:!!d.changes.bodyChanged&&!skip.has('__body__')};}
async function contractAccept(){
 const d=contractDetail;if(!d||!d.changes||d.busy)return;
 const current=contracts?.apps.find(a=>a.appId===d.appId);if(!current)return;
 const pick=acceptPicked(d);d.busy=true;d.acceptError='';home();
 try{const r=await api('/api/design-harness/contracts/'+encodeURIComponent(d.appId)+'/accept',{method:'POST',body:JSON.stringify({fromRevision:d.revision.revision,accept:pick.accept,body:pick.body,expectedRevision:current.activeRevision})});
  contractDetail=null;await loadContracts();contractNotice=`已存成新草稿 ${r.revision}：只含勾选的 ${pick.accept.length+(pick.body?1:0)} 项。`;home();}
 catch(err){d.busy=false;d.acceptError=err?.message||'没存成';home();}
}
function landPrompt(app,d,pick){
 const items=d.changes.items.filter(i=>pick.accept.includes(i.path));
 const line=i=>`- ${CHANGE_LABEL[i.change]||i.change} ${i.path}：${i.change==='added'?tokenVal(i.value):i.change==='removed'?`删除（原值 ${tokenVal(i.from)}）`:`${tokenVal(i.from)} → ${tokenVal(i.value)}`}`;
 const how=app.tokenAuthority==='design-md'
  ?[`token 权威是 DESIGN.md：把目标稿写进 ${app.workspace}/.design/DESIGN.md（只带上面勾选的改动），再运行 node scripts/design-md.mjs generate --app ${app.appId} --write 重新生成，不要手改生成物。`]
  :[`token 权威是 CSS（legacy-source）：按 ${app.workspace}/.design/token-map.json 找到每个 token 对应的 CSS 变量，改 CSS 源（colors.dark.* 对应夜间主题）；不要手改 .design/DESIGN.md，它是导出视图。`,`改完运行 node scripts/design-md.mjs export --app ${app.appId} 确认导出结果里这些 token 已是目标值；用到这些变量的页面在手机浅色 / 夜间各看一眼。`];
 return [`请把设计合同里已确认的差异落地到「${app.name}」（${app.appId}，工作区 ${app.workspace}）。`,`生效版本 ${d.changes.from}，目标稿 ${d.revision.revision}（${SOURCE_LABEL[d.revision.source]||d.revision.source}）。目标稿全文：node scripts/design-revisions.mjs show --app ${app.appId} --revision ${d.revision.revision} --snapshot`,'','只落地这些改动（没列出的不要动）：',...items.map(line),...(pick.body?['- 正文：目标稿的说明文字有改动，同步到这个应用的设计规范文档（design-system.md 等）。']:[]),'',...how,'完成后不用自己起草，也不要批准生效：这一轮结束、平台检查跑完后，会自动把当前工作区这一版起草成新版本，由人在「设置 → 设计 harness」看差异后批准。'].join('\n');
}
async function contractLandOpen(){
 const d=contractDetail;if(!d||!d.changes)return;
 const app=contracts?.apps.find(a=>a.appId===d.appId);if(!app)return;
 const pick=acceptPicked(d);if(!pick.accept.length&&!pick.body)return;
 contractLand={appId:d.appId,revision:d.revision.revision,prompt:landPrompt(app,d,pick),count:pick.accept.length+(pick.body?1:0)};contractLandPanel=null;home();
 document.getElementById('contract-land')?.scrollIntoView({block:'nearest'});
}
function mountContractLand(){const slot=app?.querySelector('#contract-land');if(!slot||!contractLand)return;mountLand(slot,contractLand,()=>{contractLand=null;contractLandPanel=null;home();});}
function formHtml(){
 if(!contractForm)return '';
 const f=contractForm;
 const title=f.kind==='draft'?'起草当前工作区这一版':f.kind==='activate'?'批准生效':'回退到这一版';
 const hint=f.kind==='draft'?'只写平台数据目录的存档，不改仓库文件、不改生效版本。起草后还要人批准才会生效。':f.kind==='activate'?'生效后，之后的设计注入与发布门禁都会读这一版。':'回退不会顺带切换 token 权威；代码变更仍要单独处理。';
 return `<section class="dh-contract-form" aria-label="${esc(title)}"><h4>${esc(title)}${f.revision?` · ${esc(f.revision)}`:''}</h4><p class="muted">${esc(hint)}</p>${f.kind!=='draft'?`<label>谁批准<input id="contract-approver" value="${esc(f.approver||'')}" autocomplete="off" placeholder="填名字，写进审计流水"></label>`:''}${f.kind==='rollback'?`<label>为什么回退<input id="contract-reason" value="${esc(f.reason||'')}" autocomplete="off" placeholder="至少 4 个字"></label>`:''}${f.kind==='activate'?`<label>原因（可选）<input id="contract-reason" value="${esc(f.reason||'')}" autocomplete="off" placeholder="为什么改这一版"></label>`:''}${f.error?`<p class="dh-form-error" role="alert">${esc(f.error)}</p>`:''}<div class="dh-contract-form-actions"><button type="button" class="quiet" data-action="contractCancel()">取消</button><button type="button" class="btn small" data-action="contractSubmit()" ${f.busy?'disabled':''}>${f.busy?'处理中…':esc(f.kind==='draft'?'确认起草':f.kind==='activate'?'确认生效':'确认回退')}</button></div></section>`;
}
function when(v){if(!v)return '';const d=new Date(v);return Number.isNaN(d.getTime())?String(v):d.toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});}
function targetOnly(r){return (r.source==='edited'||r.source==='reference')&&r.authority!=='design-md';}
function revisionHtml(r){
 const tone=r.status==='active'?'':r.status==='draft'?'warn':'neutral';
 const approved=r.approvedBy?` · ${esc(r.approvedBy)} 批准`:'';
 return `<article class="dh-rev"><div class="dh-rev-head"><strong>${esc(r.revision)}</strong><span class="tag ${tone}">${esc(REV_STATUS[r.status]||r.status)}</span></div><p class="muted">${esc(r.authority)} · ${esc(SOURCE_LABEL[r.source]||r.source||'未知来源')}${r.parentRevision?` · 基于 ${esc(r.parentRevision)}`:''} · ${esc(when(r.createdAt))}${approved}</p>${targetOnly(r)&&r.status==='draft'?'<p class="dh-rev-hint muted">目标稿：CSS 才是这个应用的 token 源，不能直接生效。先「看差异」交给 AI 落地，落地后起草当前工作区这一版再批准。</p>':''}<div class="dh-rev-actions"><button type="button" class="quiet" data-action="contractDetail('${esc(r.revision)}')">看差异</button><button type="button" class="quiet" data-action="contractEdit('${esc(r.revision)}')">在这版上编辑</button>${r.status==='draft'&&!targetOnly(r)?`<button type="button" class="quiet" data-action="contractActivate('${esc(r.revision)}')">批准生效</button>`:''}${r.status==='archived'?`<button type="button" class="quiet" data-action="contractRollback('${esc(r.revision)}')">回退到这一版</button>`:''}</div></article>`;
}
const SOURCE_LABEL={reference:'参考别处',edited:'设置页编辑',existing:'沿用现有',generated:'由 DESIGN.md 生成',imported:'导入',extracted:'从源码提取',inherited:'继承'};
function contractsView(){
 const head=sectionTitle('设计合同','每个应用只有一份生效合同；草稿要先通过校验，再由人批准生效。');
 if(contractsLoading&&!contracts)return head+'<div class="dh-loading" role="status">正在读取设计合同…</div>';
 if(contractsError)return head+`<section class="error-state dh-error" role="alert"><h3 class="error-state-title">暂时无法读取设计合同</h3><p class="error-state-desc">${esc(contractsError)}</p><div class="error-state-actions"><button type="button" class="btn small" data-action="contractsRetry()">重新读取</button></div></section>`;
 if(!contracts)return head+'<p class="muted">正在读取…</p>';
 if(!contracts.available)return head+`<section class="panel"><h3>合同存储不可用</h3><p class="muted">${esc(contracts.reason||'读不到 revision 表。')}</p><p class="muted">设置页不会把读不到当成没问题；命令行可在源码树里继续。</p></section>`;
 if(!contracts.apps.length)return head+'<section class="panel"><p class="muted">应用注册表里还没有应用。</p></section>';
 const app=contracts.apps.find(a=>a.appId===contractApp)||contracts.apps[0];
 contractApp=app.appId;
 const chips=`<div class="dh-asset-bar rt-chips" role="group" aria-label="选择应用">${contracts.apps.map(a=>`<button type="button" class="filter-chip" aria-pressed="${a.appId===app.appId}" data-action="chooseContractApp('${esc(a.appId)}')">${esc(a.name)}${a.activeRevision?` · ${esc(a.activeRevision)}`:''}</button>`).join('')}</div>`;
 const active=app.revisions.find(r=>r.revision===app.activeRevision);
 const meta=`<section class="dh-asset-meta"><div class="dh-asset-meta-head"><h3>${esc(app.name)}</h3>${contractTag(app)}</div><div class="dh-asset-stats"><span>适配器 ${esc(app.adapterId)}</span><span>token 权威 ${esc(app.tokenAuthority)}</span><span>${app.revisions.length} 个版本</span></div>${active?`<div class="dh-asset-links"><span class="muted">生效 ${esc(active.revision)} · ${esc(active.digest.slice(0,12))}</span></div>`:''}</section>`;
 const notice=contractNotice?`<p class="dh-contract-notice" role="status">${esc(contractNotice)}</p>`:'';
 const health=app.validation?`<section class="dh-contract-health"><div class="section-head"><h3>生效版本校验</h3><small>${app.validation.ok?'通过':'有错误'}</small></div>${findingsHtml(app.validation.findings)}</section>`:'';
 const form=contractForm&&contractForm.appId===app.appId?formHtml():'';
 const detail=contractDetail&&contractDetail.appId===app.appId?`<section class="dh-contract-detail"><div class="section-head"><h3>${esc(contractDetail.revision.revision)} · ${esc(REV_STATUS[contractDetail.revision.status]||contractDetail.revision.status)}</h3><button type="button" class="quiet" data-action="contractCloseDetail()">收起</button></div>${contractDetail.revision.source==='reference'&&contractDetail.sourceRefs?.length?`<p class="muted dh-contract-ref-src">来源：${esc(contractDetail.sourceRefs.join('；'))}</p>`:''}${shotsHtml(app,contractDetail.revision.revision)}${findingsHtml(contractDetail.validation.findings)}<ul class="dh-findings">${contractDetail.assets.map(a=>`<li><b>${esc(a.bytes)} B</b><span>${esc(a.path)}</span></li>`).join('')}</ul>${contractDetail.changes?acceptHtml(contractDetail):diffHtml(contractDetail.diff)}</section>`:(contractDetailLoading?'<p class="muted" role="status">正在读取版本详情…</p>':contractDetailError?`<p class="dh-form-error" role="alert">${esc(contractDetailError)}</p>`:'');
 const list=app.revisions.length?app.revisions.map(revisionHtml).join(''):'<p class="muted">还没有任何版本。先起草一版，再请人批准生效。</p>';
 const actions=`<div class="dh-contract-actions"><button type="button" class="btn small" data-action="contractDraft()">起草当前工作区这一版</button>${app.activeRevision?'<button type="button" class="quiet" data-action="contractRefOpen()">参考别处起草目标稿</button>':''}</div>`;
 const audit=app.audit.length?`<details class="panel"><summary>审计流水（最近 ${app.audit.length} 条）</summary><ul class="dh-findings">${app.audit.map(e=>`<li><b>${esc(e.action||'')}</b><span>${esc(when(e.at))}</span><span>${esc(e.revision||e.prevActive||'')}${e.approvedBy?` · ${esc(e.approvedBy)}`:''}${e.reason?` · ${esc(e.reason)}`:''}</span></li>`).join('')}</ul></details>`:'';
 const store=`<details class="panel"><summary>存储位置与边界</summary><dl class="pairs"><dt>存储</dt><dd>${esc(contracts.storeRoot)}</dd><dt>边界</dt><dd>合同存档在平台数据目录，改仓库文件仍走 Git；生效版本会影响设计注入与发布门禁。</dd></dl></details>`;
 return head+chips+notice+meta+actions+form+refHtml(app)+editorHtml(app)+health+detail+(contractLand&&contractLand.appId===app.appId?'<div id="contract-land"></div>':'')+`<div class="section-head"><h2>版本</h2><small>草稿 → 人批准 → 生效；回退只能回到曾经生效过的版本</small></div><div class="dh-rev-list">${list}</div>`+exportHtml(app)+audit+store;
}
// 合同每一版的页面效果图：起草后后台自动截，老版本可补截（只截得到和当前代码一致的版本，目标稿用 token 覆盖预览）。
const SHOT_LABEL={'phone-light':'手机 · 浅色','phone-dark':'手机 · 夜间','pc-light':'电脑 · 浅色','pc-dark':'电脑 · 夜间'},SHOT_SIZE={phone:[390,844],pc:[1280,800]};
async function loadContractShots(){
 const appId=contractApp;if(!appId)return;
 try{const r=await api('/api/design-harness/contract-shots/'+encodeURIComponent(appId));if(contractApp!==appId)return;contractShots={appId,available:r.available!==false,reason:r.reason||'',shots:r.shots||{}};}
 catch(e){if(contractApp===appId)contractShots={appId,available:false,reason:e?.message||'读不到效果图。',shots:{}};}
 finally{shotsSchedule();if(routeInfo().kind==='root'&&section==='contracts')home();}
}
function shotsSchedule(){clearTimeout(contractShotsTimer);contractShotsTimer=0;if(Object.values(contractShots?.shots||{}).some(m=>m.state==='queued'||m.state==='running'))contractShotsTimer=setTimeout(()=>{contractShotsTimer=0;if(routeInfo().kind==='root'&&section==='contracts'&&contractDetail)void loadContractShots();},4000);}
async function contractShotsRequest(revision){
 if(contractShotsBusy||!contractApp)return;contractShotsBusy=revision;contractNotice='';home();
 try{await api('/api/design-harness/contract-shots/'+encodeURIComponent(contractApp)+'/'+encodeURIComponent(revision),{method:'POST',body:'{}'});}
 catch(e){contractNotice=`${revision} 截不了：${e?.message||'请稍后再试。'}`;}
 finally{contractShotsBusy='';await loadContractShots();}
}
function shotFigure(appId,rev,meta,name,role){
 const [w,hgt]=SHOT_SIZE[name.split('-')[0]];
 const cap=`<figcaption><b>${esc(role)}</b> ${esc(rev)} · ${esc(SHOT_LABEL[name])}</figcaption>`;
 if(meta?.state==='done'&&meta.shots.includes(name+'.png'))return `<figure class="dh-shot">${cap}<img src="/api/design-harness/contract-shots/${encodeURIComponent(appId)}/${encodeURIComponent(rev)}/${name}.png?v=${encodeURIComponent(meta.at)}" alt="${esc(`${rev} ${SHOT_LABEL[name]}`)}" width="${w}" height="${hgt}" loading="lazy" decoding="async"></figure>`;
 const busy=meta&&(meta.state==='queued'||meta.state==='running');
 const msg=!meta?'还没截图':meta.state==='queued'?'排队截图中…':meta.state==='running'?'正在截图…':meta.state==='failed'?(meta.reason||'没截成'):'这一版没有这张';
 return `<figure class="dh-shot">${cap}<div class="dh-shot-empty"${busy?' role="status"':''}>${esc(msg)}</div></figure>`;
}
function shotsHtml(app,revision){
 const head='<h4>页面效果</h4>';
 if(!contractShots||contractShots.appId!==app.appId)return `<section class="dh-shots">${head}<p class="muted" role="status">正在读取效果图…</p></section>`;
 if(!contractShots.available)return `<section class="dh-shots">${head}<p class="muted">${esc(contractShots.reason||'效果图不可用。')}</p></section>`;
 const active=app.activeRevision&&app.activeRevision!==revision?app.activeRevision:null;
 const mine=contractShots.shots[revision],theirs=active?contractShots.shots[active]:null;
 const have=new Set([...(mine?.shots||[]),...(theirs?.shots||[])].map(n=>n.replace(/\.png$/,'')));
 const names=have.size?Object.keys(SHOT_LABEL).filter(n=>have.has(n)):['phone-light','phone-dark'];
 const row=n=>`<div class="dh-shot-row${active?' is-pair':''}">${active?shotFigure(app.appId,active,theirs,n,'生效版'):''}${shotFigure(app.appId,revision,mine,n,active?'这一版':'')}</div>`;
 const phone=names.filter(n=>n.startsWith('phone')).map(row).join(''),pc=names.filter(n=>n.startsWith('pc'));
 const note=mine?.mode==='preview'?'这一版是目标稿，还没落到代码里：图是把它的颜色、圆角和字号临时套到当前页面上截的预览。':mine?.mode==='source'?'图截自和这一版一致的代码。':'起草后会在后台自动截图；老版本只截得到和当前代码一致的那一版。';
 const busy=m=>m&&(m.state==='queued'||m.state==='running');
 const btn=(rev,m,label)=>`<button type="button" class="btn small" data-action="contractShotsRequest('${esc(rev)}')" ${busy(m)||contractShotsBusy?'disabled':''}>${label}</button>`;
 const actions=[btn(revision,mine,mine?.state==='done'?`重新截 ${revision}`:`截 ${revision}`),...(active&&theirs?.state!=='done'?[btn(active,theirs,`补截生效版 ${active}`)]:[])].join('');
 return `<section class="dh-shots">${head}<p class="muted">${esc(note)}</p>${phone}${pc.length?`<details class="dh-shots-pc"><summary>电脑端</summary>${pc.map(row).join('')}</details>`:''}<div class="dh-shots-actions">${actions}</div></section>`;
}
// 导出给其他工具：Tailwind v3 / v4 / DTCG，转换交给官方 @google/design.md 导出器；有生效合同用生效版，没有用当前代码。
const EXPORT_ORDER=['dtcg','tailwind-v4','tailwind'];
function exportHtml(app){
 const e=contractExport&&contractExport.appId===app.appId?contractExport:null;
 const head=`<div class="section-head"><h3>导出给其他工具</h3><small>${esc(app.activeRevision?`生效合同 ${app.activeRevision}`:'当前代码（还没有生效合同）')}</small></div><p class="muted">转成 Figma Tokens Studio、Style Dictionary（DTCG）或 Tailwind 项目能直接用的文件；深色按各格式惯例一起导出。只读，不改仓库也不改合同。</p>`;
 if(!e||(!e.loading&&!e.formats&&!e.error))return `<section class="dh-contract-health dh-export">${head}<div class="dh-contract-form-actions"><button type="button" class="btn small" data-action="contractExportLoad()">准备导出文件</button></div></section>`;
 if(e.loading)return `<section class="dh-contract-health dh-export">${head}<p class="muted" role="status">正在生成导出文件…</p></section>`;
 if(e.error&&!e.formats)return `<section class="dh-contract-health dh-export">${head}<p class="dh-form-error" role="alert">${esc(e.error)}</p><div class="dh-contract-form-actions"><button type="button" class="quiet" data-action="contractExportLoad()">重试</button></div></section>`;
 const rows=EXPORT_ORDER.map(f=>{const r=e.formats[f];if(!r)return '';if(r.error)return `<article class="dh-export-row"><h4>${esc(r.label||f)}</h4><p class="dh-form-error" role="alert">${esc(r.error)}</p></article>`;
  const links=r.files.map(x=>`<a class="dh-export-file" href="/api/design-harness/contract-export/${encodeURIComponent(app.appId)}?format=${encodeURIComponent(f)}&file=${encodeURIComponent(x.name)}&download=1" download="${esc(x.name)}" title="${esc(x.name)}"><span>${esc(x.name)}</span><small>${Math.max(1,Math.round(x.content.length/1024))} KB</small></a>`).join('');
  return `<article class="dh-export-row"><h4>${esc(r.label)}</h4>${r.notes?.length?`<p class="muted">${esc(r.notes.join('；'))}</p>`:''}<div class="dh-export-files">${links}</div></article>`;}).join('');
 return `<section class="dh-contract-health dh-export">${head}${rows}<p class="muted">官方导出器 @google/design.md ${esc(e.version||'')}；来源：${esc(e.source||'')}</p></section>`;
}
async function contractExportLoad(){
 const appId=contractApp;if(contractExport?.appId===appId&&contractExport.loading)return;
 const state={appId,loading:true,formats:null,error:'',version:'',source:''};contractExport=state;home();
 const results=await Promise.all(EXPORT_ORDER.map(f=>api('/api/design-harness/contract-export/'+encodeURIComponent(appId)+'?format='+encodeURIComponent(f)).then(r=>[f,r],err=>[f,{error:err?.message||'导出失败'}])));
 if(contractExport!==state)return;
 const ok=results.find(([,r])=>!r.error);
 state.loading=false;
 if(!ok){state.error=results[0][1].error;home();return;}
 state.formats=Object.fromEntries(results);state.version=ok[1].version;state.source=ok[1].source;home();
}
// 参考别处起草目标稿：公开网址（后台无头浏览器读样式）或仓库里另一个应用；只覆盖生效版已有的同名 token。
function contractRefOpen(){contractRef={appId:contractApp,url:'',fromApp:'',busy:'',error:''};contractForm=null;contractEditor=null;contractNotice='';home();document.getElementById('contract-ref-url')?.focus({preventScroll:true});}
function contractRefCancel(){contractRef=null;home();}
function refHtml(app){
 const r=contractRef;if(!r||r.appId!==app.appId||!app.activeRevision)return '';
 const others=(contracts?.apps||[]).filter(a=>a.appId!==app.appId);
 const dis=r.busy?'disabled':'';
 const status=r.busy==='url'?'<p class="muted" role="status">正在打开网址读样式（浅色、夜间各一次，约 10～30 秒）…</p>':r.busy==='app'?'<p class="muted" role="status">正在读取参考应用的 token…</p>':'';
 return `<section class="dh-contract-form dh-contract-ref" aria-label="参考别处起草目标稿"><h4>参考别处起草目标稿</h4><p class="muted">只取颜色、字号、圆角，覆盖生效版 ${esc(app.activeRevision)} 里已有的同名 token，存成目标稿：不能直接生效，看差异后挑着接受或交给 AI 落地。只写平台存档，不改仓库文件。</p><label>参考网址<input id="contract-ref-url" type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://example.com" value="${esc(r.url)}" ${dis}></label><p class="muted">只读公网页面；内网、本机地址（包括跳转过去的）会被拦截。</p><div class="dh-contract-form-actions"><button type="button" class="btn small" data-action="contractRefSubmit('url')" ${dis}>读取并起草</button></div>${others.length?`<label>参考应用<select id="contract-ref-app" ${dis}>${others.map(a=>`<option value="${esc(a.appId)}" ${a.appId===r.fromApp?'selected':''}>${esc(a.name)}</option>`).join('')}</select></label><div class="dh-contract-form-actions"><button type="button" class="quiet" data-action="contractRefSubmit('app')" ${dis}>按它起草</button></div>`:''}${status}${r.error?`<p class="dh-form-error" role="alert">${esc(r.error)}</p>`:''}<div class="dh-contract-form-actions"><button type="button" class="quiet" data-action="contractRefCancel()" ${dis}>取消</button></div></section>`;
}
async function contractRefSubmit(kind){
 const r=contractRef;if(!r||r.busy)return;
 const current=contracts?.apps.find(a=>a.appId===r.appId);if(!current)return;
 r.url=document.getElementById('contract-ref-url')?.value.trim()||'';r.fromApp=document.getElementById('contract-ref-app')?.value||'';
 if(kind==='url'&&!/^https?:\/\/\S+$/i.test(r.url)){r.error='请填 http:// 或 https:// 开头的网址。';home();return;}
 if(kind==='app'&&!r.fromApp){r.error='请选一个参考应用。';home();return;}
 r.busy=kind;r.error='';home();
 try{
  const res=await api('/api/design-harness/contracts/'+encodeURIComponent(r.appId)+'/reference',{method:'POST',body:JSON.stringify({...(kind==='url'?{url:r.url}:{fromApp:r.fromApp}),expectedRevision:current.activeRevision})});
  contractRef=null;await loadContracts();
  contractNotice=`已起草目标稿 ${res.revision}：从参考里取到 ${res.changes.length} 项改动${res.notes?.length?`（${res.notes.join('；')}）`:''}。下面是和生效版的差异，挑着接受或交给 AI 落地。`;
  await contractDetailOpen(res.revision);
 }catch(e){if(contractRef===r){r.busy='';r.error=e?.message||'没起草成。';home();}}
}
async function loadContracts(){
 if(contractsLoading)return;
 contractsLoading=true;contractsError='';
 try{contracts=await api('/api/design-harness/contracts');if(!contractApp||!contracts.apps.some(a=>a.appId===contractApp))contractApp=selectedAppId&&contracts.apps.some(a=>a.appId===selectedAppId)?selectedAppId:(contracts.apps[0]?.appId||'');}
 catch(e){contractsError=e?.message||'请检查连接后重试。';}
 finally{contractsLoading=false;if(routeInfo().kind==='root'&&(section==='contracts'||section==='assets'))home();else repaintPage(['app','approve']);}
}
function contractsRetry(){contracts=null;contractsError='';void loadContracts();}
function chooseContractApp(id){contractApp=id;contractRef=null;contractExport=null;contractShots=null;clearTimeout(contractShotsTimer);contractShotsTimer=0;contractNotice='';contractDetail=null;contractDetailError='';contractForm=null;contractEditor=null;contractLand=null;contractLandPanel=null;home();scrollContent(0);}
function contractDraft(){contractForm={appId:contractApp,kind:'draft'};contractDetail=null;contractNotice='';home();}
function contractActivate(revision){contractForm={appId:contractApp,kind:'activate',revision};contractNotice='';home();}
function contractRollback(revision){contractForm={appId:contractApp,kind:'rollback',revision};contractNotice='';home();}
function contractCancel(){contractForm=null;home();}
function contractCloseDetail(){contractLand=null;contractLandPanel=null;contractDetail=null;contractDetailError='';home();}
async function contractDetailOpen(revision){
 contractLand=null;contractLandPanel=null;contractDetail=null;contractDetailError='';contractDetailLoading=true;home();
 try{contractDetail=await api('/api/design-harness/contracts/'+encodeURIComponent(contractApp)+'/'+encodeURIComponent(revision));void loadContractShots();}
 catch(e){contractDetailError=e?.message||'读不到这个版本。';}
 finally{contractDetailLoading=false;if(routeInfo().kind==='root'&&section==='contracts')home();}
}
async function contractSubmit(){
 const f=contractForm;if(!f||f.busy)return;
 const current=contracts?.apps.find(a=>a.appId===f.appId);if(!current){contractForm=null;home();return;}
 const read=id=>{const el=document.getElementById(id);return el?el.value.trim():'';};
 if(f.kind!=='draft'){
  const approver=read('contract-approver');
  const reason=read('contract-reason');
  f.approver=approver;f.reason=reason;
  if(!approver){f.error='必须填谁批准了这次操作，会写进审计流水。';home();return;}
  if(f.kind==='rollback'&&reason.length<4){f.error='回退要写原因（至少 4 个字）。';home();return;}
 }
 const expected=current.activeRevision;
 f.busy=true;f.error='';home();
 try{
  let result;
  if(f.kind==='draft')result=await api('/api/design-harness/contracts/'+encodeURIComponent(f.appId)+'/draft',{method:'POST',body:JSON.stringify({expectedRevision:expected})});
  else if(f.kind==='activate')result=await api('/api/design-harness/contracts/'+encodeURIComponent(f.appId)+'/activate',{method:'POST',body:JSON.stringify({revision:f.revision,expectedRevision:expected,approvedBy:f.approver,reason:f.reason||undefined})});
  else result=await api('/api/design-harness/contracts/'+encodeURIComponent(f.appId)+'/rollback',{method:'POST',body:JSON.stringify({targetRevision:f.revision,expectedRevision:expected,approvedBy:f.approver,reason:f.reason})});
  contractForm=null;contractDetail=null;
  if(f.kind!=='draft')void rebindStart(f.appId,result);
  await loadContracts();
  contractNotice=f.kind==='draft'?`已起草 ${result.revision}：还没生效，校验通过后由人批准。`:f.kind==='activate'?`已生效 ${result.activeRevision}（原 ${result.prevActive||'无'}）。`:`已回退到 ${result.activeRevision}（原 ${result.prevActive}）。`;
  home();
 }catch(e){
  f.busy=false;f.error=e?.status?(e.message||'操作被拒绝，没有做任何修改。'):'请求没有送达或响应中断：先刷新确认当前版本，不要直接重试。';home();
 }
}
const REVIEW_SEV={major:'重要',minor:'一般',suggestion:'建议'};
const REVIEW_CAT={hierarchy:'层级',spacing:'间距',color:'颜色',typography:'字体',consistency:'一致性',state:'状态',copy:'文案','anti-pattern':'反模式','dark-mode':'夜间',other:'其他'};
const REVIEW_SRC={'turn-end':'回合末自动',manual:'手动'};
function reviewShotUrl(id,name){return '/api/design-harness/visual-review/shots/'+encodeURIComponent(id)+'/'+encodeURIComponent(name);}
function reviewCounts(findings){const n={major:0,minor:0,suggestion:0};for(const f of findings||[])if(n[f.severity]!==undefined)n[f.severity]++;return n;}
function reviewItem(r){
 const n=reviewCounts(r.findings);
 const tag=r.status!=='ok'?'<span class="tag neutral">没评成</span>':n.major?`<span class="tag bad">${n.major} 个重要</span>`:n.minor?`<span class="tag warn">${n.minor} 个一般</span>`:'<span class="tag">没有问题</span>';
 const where=[...new Set((r.routes||[]).map(x=>String(x)))].join('、')||'—';
 const meta=`${esc(REVIEW_SRC[r.source]||r.source)} · ${esc(when(r.at))}${r.session?` · 会话 ${esc(String(r.session).slice(0,8))}${r.turnNo?` 第 ${esc(r.turnNo)} 轮`:''}`:''}`;
 const body=r.status!=='ok'?`<p class="muted">${esc(r.reason||'原因未知')}</p>`:(r.findings.length?`<ul class="dh-findings dh-review-findings">${r.findings.map(f=>`<li class="is-${esc(f.severity)}"><b>${esc(REVIEW_SEV[f.severity]||f.severity)}</b><span class="dh-review-cat">${esc(REVIEW_CAT[f.category]||f.category)}</span><span><strong>${esc(f.where)}</strong>：${esc(f.message)}${f.fix?`<em>建议：${esc(f.fix)}</em>`:''}${f.rule?`<small>${esc(f.rule)}${f.viewport?` · ${f.viewport==='pc'?'电脑':'手机'}`:''}${f.theme?` · ${f.theme==='dark'?'夜间':'浅色'}`:''}</small>`:''}</span></li>`).join('')}</ul>`:'<p class="muted">模型没有指出问题。</p>')+(r.summary?`<p class="dh-review-summary muted">${esc(r.summary)}</p>`:'');
 const shots=(r.shots||[]).length?`<div class="dh-review-shots">${r.shots.map((s,i)=>`<figure><button type="button" class="dh-review-shot" aria-label="放大看 ${s.viewport==='pc'?'电脑':'手机'} ${s.theme==='dark'?'夜间':'浅色'}" data-action="reviewZoom('${esc(r.id)}-${i}')"><img loading="lazy" alt="${esc(s.route)} ${s.viewport==='pc'?'电脑':'手机'} ${s.theme==='dark'?'夜间':'浅色'}" src="${esc(reviewShotUrl(r.id,s.name))}"></button><figcaption>${s.viewport==='pc'?'电脑':'手机'} · ${s.theme==='dark'?'夜间':'浅色'}</figcaption></figure>`).join('')}</div>`:'';
 return `<details class="panel dh-review"><summary><span class="dh-review-title">${esc(where)}</span>${tag}</summary><p class="muted dh-review-meta">${meta} · ${esc(r.model||'')} · ${esc(Math.round((r.durationMs||0)/1000))} 秒</p>${body}${shots}</details>`;
}
function reviewView(){
 const head=sectionTitle('视觉评审','看图模型对照规范逐张看截图，给出层级、间距、颜色等问题；只提醒，不拦发布。');
 if(reviewsLoading&&!reviews)return head+'<div class="dh-loading" role="status">正在读取视觉评审…</div>';
 if(reviewsError)return head+`<section class="error-state dh-error" role="alert"><h3 class="error-state-title">暂时无法读取视觉评审</h3><p class="error-state-desc">${esc(reviewsError)}</p><div class="error-state-actions"><button type="button" class="btn small" data-action="reviewsRetry()">重新读取</button></div></section>`;
 if(!reviews)return head+'<p class="muted">正在读取…</p>';
 const job=reviews.job;
 const running=job&&job.state==='running';
 const apps=reviews.apps||[];
 if(!reviewForm.appId||!apps.some(a=>a.appId===reviewForm.appId))reviewForm.appId=apps.some(a=>a.appId===selectedAppId)?selectedAppId:(apps[0]?.appId||'');
 const form=reviews.available?`<section class="dh-contract-form dh-review-form"><h4>手动评审一个页面</h4><p class="muted">在一次性演示环境里截手机和电脑、浅色和夜间，再交给看图模型。大约需要 3～5 分钟，可以先去别的分页，回来再看结果。</p><label>应用<select id="review-app" ${running?'disabled':''}>${apps.map(a=>`<option value="${esc(a.appId)}" ${a.appId===reviewForm.appId?'selected':''}>${esc(a.name)}</option>`).join('')}</select></label><label>页面路径<input id="review-route" type="text" inputmode="url" autocomplete="off" placeholder="/ 或 #/settings" value="${esc(reviewForm.route)}" ${running?'disabled':''}></label><div class="dh-contract-form-actions">${running?'<span class="muted" role="status">正在评审…</span>':''}<button type="button" class="btn small" data-action="reviewStart()" ${running||!apps.length?'disabled':''}>开始评审</button></div></section>`:`<section class="panel"><h3>视觉评审不可用</h3><p class="muted">${esc(reviews.reason||'宿主没有配置看图模型。')}</p><p class="muted">回合末不会自动评审，也不能手动发起；L1 截图检查照常进行。</p></section>`;
 const jobLine=job&&!running?(job.state==='failed'?`<p class="dh-form-error" role="alert">上次手动评审（${esc(job.route)}）没成功：${esc(job.reason||'原因未知')}</p>`:''):'';
 const notice=reviewNotice?`<p class="dh-contract-notice" role="status">${esc(reviewNotice)}</p>`:'';
 const list=(reviews.reviews||[]).length?reviews.reviews.map(reviewItem).join(''):'<p class="muted">还没有评审记录。改过界面的回合通过截图检查后会自动评审一次，也可以在上面手动发起。</p>';
 return head+notice+jobLine+form+`<div class="section-head"><h2>最近评审</h2><small>最多 20 条 · 截图保留最近 60 次</small></div><div class="dh-review-list">${list}</div>`;
}
async function loadReviews(){
 if(reviewsLoading)return;
 reviewsLoading=true;reviewsError='';
 const prev=reviews?.job;
 try{reviews=await api('/api/design-harness/visual-review');
  if(prev&&prev.state==='running'&&reviews.job&&reviews.job.id===prev.id&&reviews.job.state!=='running')reviewNotice=reviews.job.state==='done'?`${reviews.job.route} 评审完成，结果在下面第一条。`:'';
 }catch(e){reviewsError=e?.message||'请检查连接后重试。';}
 finally{reviewsLoading=false;reviewSchedule();if(routeInfo().kind==='root'&&section==='review')home();}
}
function reviewSchedule(){clearTimeout(reviewTimer);reviewTimer=0;if(reviews?.job?.state==='running')reviewTimer=setTimeout(()=>{reviewTimer=0;if(routeInfo().kind==='root'&&section==='review')void loadReviews();},4000);}
function reviewZoom(key){const m=/^(.+)-(\d+)$/.exec(String(key));if(!m)return;const id=m[1],index=Number(m[2]);const r=reviews?.reviews?.find(x=>x.id===id);if(!r||typeof window.openImageZoom!=='function')return;window.openImageZoom(r.shots.map(s=>({src:reviewShotUrl(r.id,s.name),name:`${s.route} · ${s.viewport==='pc'?'电脑':'手机'} · ${s.theme==='dark'?'夜间':'浅色'}`})),index);}
function reviewsRetry(){reviews=null;reviewsError='';void loadReviews();}
function reviewReadForm(){const a=document.getElementById('review-app'),r=document.getElementById('review-route');if(a)reviewForm.appId=a.value;if(r)reviewForm.route=r.value.trim();}
async function reviewStart(){
 reviewReadForm();reviewNotice='';
 if(!reviewForm.route)reviewForm.route='/';
 try{const r=await api('/api/design-harness/visual-review',{method:'POST',body:JSON.stringify({appId:reviewForm.appId,route:reviewForm.route})});if(reviews)reviews.job=r.job;}
 catch(e){reviewNotice='';reviewsError='';if(reviews)reviews.job={state:'failed',route:reviewForm.route,reason:e?.message||'请求没有送达'};}
 reviewSchedule();home();
}
// ---- 首页 / 记录 / 应用详情 / 批准页 / 改风格弹层：数据来自 /api/design-harness/overview（只读汇总）与设计合同接口 ----
const EV_TONE={checked:'ok','check-failed':'warn',reworked:'warn',blocked:'bad',rechecked:'ok',bypassed:'bad',approved:'accent',reviewed:'neutral',mode:'neutral'};
const REC_FILTERS=[['all','全部'],['issue','有问题'],['blocked','拦下'],['bypassed','绕过']];
// 检查与上线记录（v4.32）：按会话 / 按应用两种粒度；数据来自 /api/design-harness/sessions（单独接口，首页不背这份数据）
const REC_VIEWS=[['session','按会话'],['app','按应用']];
const CK_LABEL={token:'Token',component:'组件',page:'页面',mwg:'现代写法',review:'AI 评审',prototype:'原型验收'};
const CK_SHORT={token:'Token',component:'组件',page:'页面',mwg:'写法',review:'评审',prototype:'原型'};
const RESULT={passed:['ok','通过'],reworked:['warn','返工后通过'],blocked:['bad','拦下'],bypassed:['bad','紧急绕过'],failed:['bad','检查没过'],pending:['','未上线']};
const MODE_NAME={enforced:'严格',advisory:'只提醒',off:'不检查'};
const SAFE_ICON_RE=/^\/(?:icons|games\/[a-z0-9-]+)\/[\w.-]+\.(?:svg|png)$/;
const APPROVER_KEY='piDesignApprover';
let parkedOpen=new Set(),judging=new Set();
let ov=null,ovLoading=false,ovError='',showAllApps=false,recFilter='all',recApp='',recView='session',recOpen=new Set(),recData=null,recLoading=false,recError='',approve=null,appShots={},landPanel=null,requestDlg=null,fixing={};
function appRoute(id){return `${ROOT}/app-${id}`;}
function ovApp(id){return ov?.apps?.find(a=>a.appId===id)||null;}
function revNo(rev){const n=Number(String(rev||'').replace(/^r/,''));return n?`第 ${n} 版`:String(rev||'');}
function appIcon(a,cls='dh-appicon'){return a?.icon&&SAFE_ICON_RE.test(a.icon)?`<img class="${cls}" src="${esc(a.icon)}" alt="" width="40" height="40" decoding="async">`:`<span class="${cls} is-letter" aria-hidden="true">${esc([...(a?.name||'?')][0])}</span>`;}
function shDate(v,opt){const d=new Date(v);return Number.isNaN(d.getTime())?'':d.toLocaleString('sv-SE',{timeZone:'Asia/Shanghai',...opt});}
function dayLabel(key){const today=shDate(Date.now(),{dateStyle:'short'}),yest=shDate(Date.now()-864e5,{dateStyle:'short'});const md=key.slice(5);return key===today?`今天 · ${md}`:key===yest?`昨天 · ${md}`:md;}
function md(v){return shDate(v,{dateStyle:'short'}).slice(5);}
function hhmm(v){return shDate(v,{hour:'2-digit',minute:'2-digit',hour12:false});}
// 应用名要等汇总读到才知道：读到后就地补上设置顶栏的标题与返回（同 dev-harness 的做法）。
function syncHeader(){const head=shell?.closest('.settings-app')?.querySelector('.settings-app-head');if(!head)return;const nav=navigation();const h1=head.querySelector('.settings-app-title h1');if(h1&&(window.matchMedia('(max-width: 760px)').matches||nav.internal))h1.textContent=nav.title;const back=head.querySelector('.settings-back');if(back){back.setAttribute('href',nav.backHref);back.setAttribute('aria-label',nav.backLabel);}}
function paintPage(){syncHeader();const r=routeInfo();if(r.kind!=='home')app?.classList.remove('is-harness-home');if(r.kind==='home')paintHome();else if(r.kind==='records')paintRecords();else if(r.kind==='todos')paintTodos();else if(r.kind==='app')paintApp(r.appId);else if(r.kind==='approve')paintApprove(r);else return;window.piSegSync?.();}
function repaintPage(kinds){const k=routeInfo().kind;if(kinds.includes(k)&&shell?.isConnected)paintPage();}
async function loadOverview(){
 if(ovLoading)return;ovLoading=true;ovError='';
 try{ov=await api('/api/design-harness/overview');}
 catch(e){ovError=e?.message||'请检查连接后重试。';}
 finally{ovLoading=false;repaintPage(['home','todos','records','app','approve']);}
}
function ovRetry(){ov=null;ovError='';paintPage();void loadOverview();}
function ovGate(){
 if(ov)return '';
 if(ovError)return `<section class="error-state dh-error" role="alert"><h3 class="error-state-title">暂时读不到检查记录</h3><p class="error-state-desc">${esc(ovError)}</p><div class="error-state-actions"><button type="button" class="btn small" data-action="ovRetry()">重新读取</button></div></section>`;
 if(!ovLoading)void loadOverview();
 return '<div class="dh-home-skel" role="status" aria-label="正在读取"><div class="skeleton dh-skel-card"></div><div class="skeleton dh-skel-line"></div><div class="skeleton dh-skel-line dh-skel-short"></div></div>';
}
const ISSUE_VIEW=(f)=>`${f.viewport==='pc'?'电脑':f.viewport==='phone'?'手机':''}${f.theme==='dark'?'夜间':f.theme==='light'?'浅色':''}`;
function issueRow(x,acts,parked){
 const seen=parked?(x.judgedAt?`${md(x.judgedAt)} 放着`:'先放着'):x.regressed?'修好后又出现':x.fresh?'这次新发现':x.seen>1?`第 ${x.seen} 次看到`:'';
 const meta=[x.where,ISSUE_VIEW(x),seen].filter(Boolean).map(esc).join(' · ');
 return `<li class="dh-issue"><div class="dh-issue-text"><b>${esc(x.message)}</b>${meta?`<p class="dh-issue-meta">${meta}</p>`:''}</div>${acts?`<div class="dh-issue-acts">${acts}</div>`:''}</li>`;
}
// 「先放着」的问题：收在一行里，点开能重新处理。重画页面时保留展开状态（parkedOpen）。
function parkedRows(list,action){return list.map((x,k)=>issueRow(x,`<button type="button" class="btn small ghost" data-action="${action(k)}" aria-label="重新处理：${esc(x.message)}">重新处理</button>`,true)).join('');}
function parkedBlock(key,list,action){return list.length?`<details class="dh-parked" data-parked="${esc(key)}"${parkedOpen.has(key)?' open':''}><summary>先放着的 ${list.length} 条</summary><ul class="dh-issues">${parkedRows(list,action)}</ul></details>`:'';}
// 「谁」：会话按运行时出图标（Codex / Claude / Antigravity / QoderCN；Pi 按所用模型系列），看图模型按模型系列出图标。
// 图标与名字复用会话列表那一套（logos.js / runtime.js / runtime-chat.js），读不到就只写名字。
const WHO_RUNTIME_LOGO={codex:'codexmark','claude-code':'claude',antigravity:'gemini',qodercn:'qoderapp'};
const WHO_RUNTIME_NAME={codex:'Codex','claude-code':'Claude',pi:'Pi',antigravity:'Antigravity',qodercn:'QoderCN'};
function whoFamily(model){return model&&typeof rtFamily==='function'?rtFamily(String(model)):null;}
function runtimeWho(j){
 const kind=j?.runtimeKind;if(!kind)return null;
 return {name:WHO_RUNTIME_NAME[kind]||kind,logo:WHO_RUNTIME_LOGO[kind]||(kind==='pi'?whoFamily(j.model)?.id:'')||''};
}
function modelWho(model){
 const fam=whoFamily(model),short=String(model).split('/').pop(),parts=short.split('-');
 const name=fam&&parts[0].toLowerCase()===fam.id?[fam.label,...parts.slice(1).map(w=>w.charAt(0).toUpperCase()+w.slice(1))].join(' '):short;
 return {name,logo:fam?.id||''};
}
function whoLogo(w){return w?.logo&&typeof piLogoSrc==='function'?`<img class="dh-who-logo" src="${esc(piLogoSrc(w.logo))}" alt="" width="16" height="16" decoding="async">`:'';}
function whoTag(w,tail){return `<span class="dh-who">${whoLogo(w)}${esc(w.name)}${tail?` ${esc(tail)}`:''}</span>`;}
function decisionCard(d,i,first){
 const a=ovApp(d.appId),who=a?esc(a.name):'平台';
 if(d.kind==='contract'){const no=revNo(d.revision);return `<article class="card dh-todo"><div class="dh-todo-head">${appIcon(a,'dh-appicon is-sm')}<span class="muted">${who} · 风格变更</span><span class="badge accent">待批准</span></div><h3>${esc(d.title)} · ${esc(no)}</h3><p class="muted">${esc(d.detail)}</p><div class="dh-todo-actions"><button type="button" class="btn${first?' primary':''}" data-action="openApprove('${esc(d.appId)}-${esc(d.revision)}')">看对比并批准</button>${d.aiJob&&!d.aiJob.gone?`<a class="btn ghost" href="#/rt/${esc(encodeURIComponent(d.aiJob.sessionId))}">打开会话</a>`:''}<button type="button" class="btn ghost" data-action="dismissDecision(${i})">先不改</button></div></article>`;}
 if(d.kind==='review'){const shots=(d.shots||[]).map((s,k)=>`<button type="button" class="dh-todo-shot" data-action="decisionZoom(${i*10+k})" aria-label="放大看 ${s.viewport==='pc'?'电脑':'手机'}${s.theme==='dark'?'夜间':'浅色'}截图"><img src="${esc(reviewShotUrl(d.reviewId,s.name))}" alt="" loading="lazy" decoding="async"></button>`).join('');
  // 有问题清单的页面逐条判定（先放着 / 不是问题），剩下的一页一个会话一起修；还没按清单评过的页面只能整张卡处理。
  const j=d.aiJob,starting=fixing[d.id],byIssue=Array.isArray(d.issues),list=byIssue?d.issues:(d.findings||[]),n=list.length||1,parked=d.parked||[];
  // 让 AI 修的进度：正在修 / 这轮停了还没有新评审 / 修过一次复查还有问题
  // 写清是谁：修的是哪个运行时的会话、评审是哪个看图模型（不笼统写 AI）
  const fixer=runtimeWho(j),rev=d.reviewer?modelWho(d.reviewer):null,fx=fixer?.name||'AI',rv=rev?`由 ${rev.name} `:'';
  const state=starting?{badge:'正在交给 AI',text:'正在新建会话…'}:!j||j.gone?null:j.busy?{badge:`${fx} 正在修`,who:fixer,text:`${fx} 在独立工作区改这一页，改完平台会自动检查并${rv}重新评审。`}:Date.parse(j.createdAt)>Date.parse(d.at)?{badge:'等复查',who:fixer,text:`${fx} 这轮停下了，还没有新的评审结果。打开会话看它改了什么，或者再让它修一次。`}:{badge:'复查仍有问题',who:fixer,text:`${fx} 修过一次，${rv}重新评审还有 ${n} 个问题。`};
  const busy=starting||j?.busy;
  const rows=list.map((x,k)=>issueRow(x,byIssue&&!busy?`<button type="button" class="btn small ghost" data-action="issueLater(${i*1000+k})" aria-label="先放着：${esc(x.message)}">先放着</button><button type="button" class="btn small ghost" data-action="issueNotIssue(${i*1000+k})" aria-label="不是问题：${esc(x.message)}">不是问题</button>`:'')).join('');
  const fixBtn=busy?'':`<button type="button" class="btn${first?' primary':''}" data-action="fixReview(${i})">${j&&!j.gone?'再让 AI 修':'让 AI 修'}${byIssue?`这 ${n} 条`:''}</button>`;
  const open=j&&!j.gone?`<a class="btn${j.busy?(first?' primary':''):' ghost'}" href="#/rt/${esc(encodeURIComponent(j.sessionId))}">打开会话</a>`:'';
  const whole=byIssue?'':`<button type="button" class="btn ghost" data-action="dismissDecision(${i})" aria-label="稍后再说：下次评审再报这一页时重新提醒">稍后再说</button><button type="button" class="btn ghost" data-action="dismissNotIssue(${i})" aria-label="不是问题：之后评审不再报同一个问题">不是问题</button>`;
  const acts=fixBtn+open+whole;
  return `<article class="card dh-todo"><div class="dh-todo-head">${appIcon(a,'dh-appicon is-sm')}<span class="muted dh-todo-src"><span class="dh-todo-where">${who} · ${esc(d.route||'')} ·</span>${rev?whoTag(rev,'评审'):'<span>视觉评审</span>'}</span><span class="badge ${state?'accent':'warn'}${state?.who?.logo?' dh-who-badge':''}">${state?.who?whoLogo(state.who):''}${esc(state?.badge||(!byIssue&&d.occurrences>1?`已出现 ${d.occurrences} 次`:`${n} 个问题`))}</span></div>${state?`<p class="muted dh-todo-ai" role="status">${esc(state.text)}</p>`:''}${shots?`<div class="dh-todo-shots">${shots}</div>`:''}${rows?`<ul class="dh-issues">${rows}</ul>`:`<h3>${esc(d.title)}</h3>`}<div class="dh-todo-foot">${acts?`<div class="dh-todo-actions">${acts}</div>`:''}${parkedBlock(d.id,parked,k=>`issueReopen(${i*1000+k})`)}</div></article>`;}
 if(d.kind==='baseline'){const shots=(d.baselineShots||[]).map((s,k)=>`<button type="button" class="dh-todo-shot" data-action="decisionZoom(${i*10+k})" aria-label="放大看 ${esc(s.route)} ${s.viewport==='pc'?'电脑':'手机'}${s.theme==='dark'?'夜间':'浅色'}"><img src="${esc(blUrl('compare',s.compareId,s.name))}" alt="" loading="lazy" decoding="async"></button>`).join('');
  return `<article class="card dh-todo"><div class="dh-todo-head">${appIcon(a,'dh-appicon is-sm')}<span class="muted">${who} · 视觉基准</span><span class="badge warn">待确认</span></div><h3>${esc(d.title)}</h3><p class="muted">${esc(d.detail)}</p>${shots?`<div class="dh-todo-shots">${shots}</div>`:''}<div class="dh-todo-actions"><button type="button" class="btn${first?' primary':''}" data-action="openBaselines()">去确认</button></div></article>`;}
 return `<article class="card dh-todo is-bad"><div class="dh-todo-head">${a?appIcon(a,'dh-appicon is-sm'):''}<span class="muted">${md(d.at)} ${esc(hhmm(d.at))} · 上线记录</span><span class="badge bad">紧急绕过</span></div><h3>${esc(d.title)}</h3><p class="muted">${esc(d.detail)}</p><div class="dh-todo-actions"><button type="button" class="btn${first?' primary':''}" data-action="dismissDecision(${i})">知道了</button><button type="button" class="btn ghost" data-action="openRecords('bypassed')">看上线记录</button></div></article>`;
}
function appRow(a){const draft=a.draftRevision?'<span class="badge accent">有草稿</span>':'',issue=a.issues?`<span class="badge warn">${esc(a.issues)} 个问题</span>`:'';
 return `<button type="button" class="settings-row settings-row-link dh-app-row" data-action="openApp('${esc(a.appId)}')">${appIcon(a)}<span class="settings-row-text"><b>${esc(a.name)}</b><p>${a.activeRevision?`风格${esc(revNo(a.activeRevision))}`:'还没有生效的风格版本'}</p></span>${issue||draft}<span class="settings-row-chev" aria-hidden="true">›</span></button>`;}
// 首页和其他 harness 同一套骨架（app.js piHarness）：待你处理（入口卡，逐件处理在 todos 二级页）→ 概况 → 我的应用 → 了解更多。
const KIND_TONE={bypass:'bad',contract:'accent',review:'warn',baseline:'warn'};
function htmlNodes(html){const t=document.createElement('template');t.innerHTML=html;return t.content;}
function paintHome(){
 const gate=ovGate();if(gate){app.classList.remove('is-harness-home');app.innerHTML=gate;return;}
 const s=ov.status,sum=ov.summary,ds=ov.decisions||[],H=window.piHarness;
 const todo=H.todo({id:'dh-todo',count:ds.length,href:`${ROOT}/todos`,attrs:{'data-action':'openTodos()'},detail:s.detail,
  kinds:decisionKinds(ds).map(([k,label,n])=>[label,n,KIND_TONE[k]||'']),okTitle:s.title,okText:s.detail,okTone:s.tone});
 const unav=ov.unavailable?.length?h('p',{class:'dh-unavail muted',role:'note'},`这次没读到：${ov.unavailable.join('、')}。下面的数字不含这部分，不代表没有。`):null;
 const stats=H.section('dh-overview','概况',`最近 ${ov.days} 天`,unav,...H.stats([
  ['自动检查',`${sum.checks} 次`],['自动返工',`${sum.reworks} 次`],['拦下上线',`${sum.blocks} 次`]],htmlNodes(statsNote()).firstElementChild));
 const sorted=[...ov.apps].sort((x,y)=>(y.issues+(y.draftRevision?1:0))-(x.issues+(x.draftRevision?1:0)));
 const shown=showAllApps?sorted:sorted.slice(0,4),rest=sorted.length-shown.length;
 const apps=H.section('dh-apps','我的应用',`${sorted.length} 个`,htmlNodes(`<section class="card settings-rows dh-rows">${shown.map(appRow).join('')}${rest>0?`<button type="button" class="settings-row dh-more-row" data-action="toggleApps()">展开其余 ${rest} 个</button>`:''}</section><div class="dh-quick"><button type="button" class="btn" data-action="requestOpen()">改应用风格</button><button type="button" class="btn" data-action="requestOpen('new')">新建应用</button></div>`));
 const more=H.section('dh-more','了解更多','',H.rows([
  {title:'检查与上线记录',desc:'每次自动检查、返工、拦截的明细',attrs:{'data-action':"openRecords('all')"}},
  {title:'规则与原理',desc:'设计原则、规范原文、设计资产、变更日志',attrs:{'data-action':'openRules()'}}]));
 app.classList.add('is-harness-home');
 app.replaceChildren(h('div',{class:'dvh-app'},h('div',{class:'dvh-home'},todo,stats,apps,more)));
}
// 评审质量并进说明行，不另起卡片：平均每次新报几条、人认可多少（已判不足 5 条时后端不给百分比）。
function statsNote(){
 const sum=ov.summary,q=ov.reviewQuality,base=sum.rechecks?`另有 ${esc(sum.rechecks)} 次门禁没过但合并后自动补检通过`:'';
 const avg=q&&q.avgNew!=null?String(Math.round(q.avgNew*10)/10):'',rate=q&&q.rate!=null?`${Math.round(q.rate*100)}%`:'';
 const text=avg?`视觉评审平均每次新报 ${avg} 条${rate?`，你认可其中 ${rate}`:''}`:rate?`视觉评审报的问题你认可 ${rate}`:'';
 return text?`<button type="button" class="dvh-stats-note" data-action="openRecords('all')">${[base,esc(text)].filter(Boolean).join(' · ')}</button>`:base?`<p class="dvh-stats-note">${base}</p>`:'';
}

function toggleApps(){showAllApps=true;paintHome();}
const DECISION_KINDS=[['bypass','紧急绕过'],['contract','风格变更'],['review','视觉评审'],['baseline','视觉基准']];
function decisionKinds(ds){return DECISION_KINDS.map(([k,label])=>[k,label,ds.filter(d=>d.kind===k).length]).filter(x=>x[2]);}
function paintTodos(){
 const gate=ovGate();if(gate){app.innerHTML=gate;return;}
 const ds=ov.decisions||[],pp=ov.parkedPages||[];
 const issues=ds.reduce((n,d)=>n+(d.kind==='review'&&d.issues?d.issues.length:0),0);
 const lead=issues?`${ds.length} 件 · ${issues} 个评审问题 · 不想修的先判掉，剩下的一页交给 AI 一起修`:`${ds.length} 件 · 紧急绕过排最前，其次是风格变更、评审问题和视觉基准`;
 // 问题全都「先放着」的页面不算待办，收在列表下面，随时能拿回来处理
 const total=pp.reduce((n,p)=>n+p.issues.length,0);
 const parked=total?`<details class="dh-parked dh-parked-pages" data-parked="pages"${parkedOpen.has('pages')?' open':''}><summary>先放着的 ${total} 条</summary>${pp.map((p,pi)=>`<h3 class="dh-parked-h">${esc(ovApp(p.appId)?.name||p.appId)} · ${esc(p.route)}</h3><ul class="dh-issues">${parkedRows(p.issues,k=>`parkedReopen(${pi*1000+k})`)}</ul>`).join('')}</details>`:'';
 app.innerHTML=`<div class="dh-narrow">${ds.length?`<p class="muted dh-todo-lead">${lead}</p><div class="dh-todo-list">${ds.map((d,i)=>decisionCard(d,i,i===0)).join('')}</div>`:'<div class="empty dh-empty"><strong>都处理完了</strong><p class="muted">风格草稿、评审发现的问题、和基准不同的画面和紧急绕过，有新的会再出现在这里。</p><button type="button" class="btn" data-action="goHome()">回到设计 harness</button></div>'}${parked}</div>`;
}
function openTodos(){navigate(`${ROOT}/todos`);}
function openApp(id){navigate(appRoute(id));}
function openApprove(key){navigate(`${ROOT}/approve-${key}`);}
function openRecords(f){recFilter=REC_FILTERS.some(([k])=>k===f)?f:'all';if(routeInfo().kind==='records')paintPage();else navigate(`${ROOT}/records`);}
function recViewSet(v){recView=v==='app'?'app':'session';paintPage();}
function recToggle(id){if(recOpen.has(id))recOpen.delete(id);else recOpen.add(id);paintPage();}
function recAppSessions(id){recView='session';recApp=ovApp(id)?id:'';paintPage();scrollContent(0);}
function recShow(id){recView='session';recApp='';recFilter='all';recOpen.add(id);paintPage();requestAnimationFrame(()=>shell?.querySelector(`[data-sess="${CSS.escape(id)}"]`)?.scrollIntoView({block:'start'}));}
async function loadRecords(){
 if(recLoading)return;recLoading=true;recError='';
 try{recData=await api('/api/design-harness/sessions');}
 catch(e){recError=e?.message||'请检查连接后重试。';}
 finally{recLoading=false;repaintPage(['records']);}
}
function recRetry(){recData=null;recError='';paintPage();void loadRecords();}
function openRules(){section='overview';navigate(LEGACY);}
function openContracts(id){contractApp=id;selectedAppId=id;section='contracts';navigate(LEGACY);}
function openAssetVars(id){selectedAppId=id;section='vars';navigate(LEGACY);}
function openComponents(){section='components';navigate(LEGACY);}
function openBaselines(){section='baseline';baselines=null;baselinesError='';navigate(LEGACY);}
// 收起待办。视觉评审有两种：稍后再说（下次评审再报这一页就重新提醒）/ 不是问题（结论记下来，之后评审不再报同一个问题）。
function dismissNotIssue(i){const d=ov?.decisions?.[i];if(d)void dismissDecision(i,'not-issue');}
async function dismissDecision(i,as){
 const d=ov?.decisions?.[i];if(!d)return;
 const payload=as==='not-issue'?{id:d.id,as,messages:(d.findings||[]).map(f=>f.message)}:{id:d.id};
 try{await api('/api/design-harness/decisions/dismiss',{method:'POST',body:JSON.stringify(payload)});
  if(d.kind==='review')window.piNotice?.show({key:'dh-dismiss',tone:'info',text:as==='not-issue'?'记下了：之后的评审不再报这个问题':'先放着：下次评审再报这一页时会重新提醒'});ov.decisions=ov.decisions.filter(x=>x!==d);void loadOverview();if(routeInfo().kind==='approve')navigate(ROOT);else paintPage();}
 catch(e){window.piNotice?.show({key:'dh-dismiss',tone:'error',text:e?.message||'没关掉，请稍后再试'});}
}
// 逐条判定评审问题：先放着（是问题，这次不修，收到卡片底部）/ 不是问题（之后评审不再报）/ 重新处理（撤回先放着）。
async function judgeIssue(page,x,verdict){
 const key=`${page.appId}|${page.route}|${x.id}`;if(judging.has(key))return false;judging.add(key);
 try{await api('/api/design-harness/review-issues/judge',{method:'POST',body:JSON.stringify({appId:page.appId,route:page.route,ids:[x.id],verdict})});return true;}
 catch(e){window.piNotice?.show({key:'dh-judge',tone:'error',text:e?.message||'没记上，请稍后再试'});return false;}
 finally{judging.delete(key);}
}
async function issueJudge(n,verdict){
 const d=ov?.decisions?.[Math.floor(n/1000)],x=d?.issues?.[n%1000];if(!d||!x||!await judgeIssue(d,x,verdict))return;
 d.issues=d.issues.filter(y=>y!==x);
 if(verdict==='later'){d.parked=[{...x,verdict:'later',judgedAt:new Date().toISOString()},...(d.parked||[])];parkedOpen.delete(d.id);}
 if(!d.issues.length)ov.decisions=ov.decisions.filter(y=>y!==d);
 window.piNotice?.show({key:'dh-judge',tone:'info',text:verdict==='later'?'先放着了：收在卡片底部，想修时再拿回来':'记下了：之后的评审不再报这个问题'});
 paintPage();void loadOverview();
}
function issueLater(n){void issueJudge(n,'later');}
function issueNotIssue(n){void issueJudge(n,'not-issue');}
async function issueReopen(n){
 const d=ov?.decisions?.[Math.floor(n/1000)],x=d?.parked?.[n%1000];if(!d||!x||!await judgeIssue(d,x,'reopen'))return;
 d.parked=d.parked.filter(y=>y!==x);const{verdict,judgedAt,...rest}=x;d.issues=[...(d.issues||[]),rest];
 paintPage();void loadOverview();
}
async function parkedReopen(n){
 const p=ov?.parkedPages?.[Math.floor(n/1000)],x=p?.issues?.[n%1000];if(!p||!x||!await judgeIssue(p,x,'reopen'))return;
 p.issues=p.issues.filter(y=>y!==x);if(!p.issues.length)ov.parkedPages=ov.parkedPages.filter(y=>y!==p);
 paintPage();void loadOverview();
}
function decisionZoom(n){const d=ov?.decisions?.[Math.floor(n/10)];if(d?.kind==='baseline'){if(d.baselineShots?.length&&typeof window.openImageZoom==='function')window.openImageZoom(d.baselineShots.map(s=>({src:blUrl('compare',s.compareId,s.name),name:`${s.route} · ${s.viewport==='pc'?'电脑':'手机'} · ${s.theme==='dark'?'夜间':'浅色'}`})),n%10);return;}if(!d?.shots?.length||typeof window.openImageZoom!=='function')return;window.openImageZoom(d.shots.map(s=>({src:reviewShotUrl(d.reviewId,s.name),name:`${d.route} · ${s.viewport==='pc'?'电脑':'手机'} · ${s.theme==='dark'?'夜间':'浅色'}`})),n%10);}
function recRev(rev){return rev?`<span class="dh-revno">${esc(rev)}</span>`:'未签发';}
function recChip(c){const st=c.state==='ok'?'is-ok':c.state==='bad'?'is-bad':c.state==='warn'?'is-warn':c.state==='na'?'is-na':'';let more='';
 if(c.key==='component')more='未覆盖';else if(c.key==='token'&&c.state==='bad')more=`${c.count||''} 处`;else if(c.key==='token'&&c.state==='ok'&&/^返工/.test(c.text))more=c.text;else if(c.key==='mwg'&&c.count)more=String(c.count);else if(c.key==='review'&&c.count)more=`${c.count} 个问题`;else if(c.key==='prototype'&&c.score!=null)more=`${c.score} 分`;else if(c.state==='skip')more='没跑';
 return `<span class="dh-ck ${st}">${esc(CK_SHORT[c.key]||c.key)}${more?` <small>${esc(more.trim())}</small>`:''}</span>`;}
function recDeployChip(s){const d=s.deploy;if(s.bypassed)return '<span class="dh-ck is-bad">上线 <small>绕过</small></span>';if(d.state==='live')return '<span class="dh-ck is-ok">上线</span>';if(d.state==='blocked')return '<span class="dh-ck is-bad">上线 <small>拦下</small></span>';if(d.state==='queued')return '<span class="dh-ck">上线 <small>排队中</small></span>';if(d.state==='failed')return '<span class="dh-ck is-warn">上线 <small>没成功</small></span>';return '';}
function recItem(label,state,text,policy){const cls=state==='ok'?'is-ok':state==='bad'?'is-bad':state==='warn'?'is-warn':'is-na';return `<div class="dh-it"><span>${esc(label)}</span><em><span class="${cls}">${esc(text)}</span>${policy?`<span class="dh-pol">${esc(policy)}</span>`:''}</em></div>`;}
function recBody(s){
 const name=id=>ovApp(id)?.name||id;
 const turns=s.turns.map(t=>{
  const before=t.before?`<div class="dh-ph"><span class="dh-ph-l">轮前</span><div>${recItem(t.before.mode==='reminder'?'精简提醒':'载入设计规范','',t.before.apps.length?t.before.apps.map(a=>`${t.before.apps.length>1?name(a.appId)+' ':''}${a.revision||'未签发'}`).join('、'):t.before.mode==='reminder'?'沿用已加载规范':'仅通用规范入口')}</div></div>`:'';
  const after=t.checks.length?`<div class="dh-ph"><span class="dh-ph-l">轮后</span><div>${t.checks.map(c=>recItem(CK_LABEL[c.key]||c.key,c.state,c.text,c.policy)).join('')}</div></div>`:'';
  return `<section class="dh-turn"><h4>${t.turnNo?`第 ${esc(t.turnNo)} 轮`:'回合结束'}${t.rework?' <span class="badge">自动返工</span>':''}</h4>${before}${after}</section>`;
 }).join('');
 const d=s.deploy;
 const gates=d.gates.length?`<div class="dh-ph"><span class="dh-ph-l">门禁</span><div>${d.gates.map(g=>recItem(g.label,g.state,g.text)).join('')}</div></div>`:'';
 const note=d.state==='live'?`${md(d.at)} ${hhmm(d.at)} 上线${d.commit?` · 提交 <span class="dh-revno">${esc(d.commit)}</span>`:''}`:d.state==='none'?'还没请求上线':esc(d.text||'');
 return `<div class="dh-sess-body" id="dh-sess-${esc(s.sessionId)}">${turns}<section class="dh-turn"><h4>上线</h4>${gates}<p class="muted dh-sess-note">${note}</p></section></div>`;
}
function recCard(s){
 const [tone,label]=RESULT[s.result]||RESULT.pending;const open=recOpen.has(s.sessionId);
 const first=ovApp(s.appIds[0]);
 const appsText=s.appIds.map(id=>`${esc(ovApp(id)?.name||id)} ${recRev(s.revisions[id])}`).join('、')||'未识别应用';
 const modes=[...new Set(s.appIds.map(id=>MODE_NAME[ovApp(id)?.mode]||'严格'))].join(' / ')||'严格';
 const rounds=s.turns.filter(t=>t.turnNo).length;
 const chips=s.summary.map(recChip).join('')+recDeployChip(s);
 return `<article class="card dh-sess" data-sess="${esc(s.sessionId)}"><button type="button" class="dh-sess-head" aria-expanded="${open}" aria-controls="dh-sess-${esc(s.sessionId)}" data-action="recToggle('${esc(s.sessionId)}')"><span class="dh-sess-title"><b>${esc(s.title)}</b><span class="badge${tone?' '+tone:''}">${label}</span></span><span class="dh-sess-meta">${first?appIcon(first,'dh-appicon is-xs'):''}<span>${appsText}</span><span>${modes}</span>${rounds?`<span>${rounds} 轮</span>`:''}<time datetime="${esc(s.at)}">${esc(hhmm(s.at))}</time></span>${chips?`<span class="dh-cks">${chips}</span>`:''}</button>${open?recBody(s):''}</article>`;
}
function recAppCard(a,list){
 const turns=list.flatMap(s=>s.turns.flatMap(t=>t.checks));
 const n=(k,st)=>turns.filter(c=>c.key===k&&c.state===st).length;
 const sum=k=>turns.filter(c=>c.key===k).reduce((x,c)=>x+(c.count||0),0);
 const reviews=turns.filter(c=>c.key==='review'&&c.state!=='skip').length;
 const live=list.filter(s=>s.deploy.state==='live').length,blocked=list.filter(s=>s.result==='blocked').length,byp=list.filter(s=>s.bypassed).length;
 const cell=(l,v,sub,na)=>`<div class="dh-mx-c${na?' is-na':''}"><b>${l}</b><strong>${v}${sub?` <small>${sub}</small>`:''}</strong></div>`;
 const badge=byp?`<span class="badge bad">绕过 ${byp} 次</span>`:blocked?`<span class="badge bad">拦下 ${blocked} 次</span>`:list.some(s=>s.result==='failed')?'<span class="badge bad">有检查没过</span>':'<span class="badge ok">都通过</span>';
 const rev=list.map(s=>s.revisions[a.appId]).find(Boolean)||a.activeRevision;
 const rows=list.slice(0,3).map(s=>{const [tone,label]=RESULT[s.result]||RESULT.pending;return `<button type="button" class="dh-app-row" data-action="recShow('${esc(s.sessionId)}')"><span>${esc(s.title)}</span><time datetime="${esc(s.at)}">${esc(md(s.at))} ${esc(hhmm(s.at))}</time><span class="badge${tone?' '+tone:''}">${label}</span></button>`;}).join('');
 return `<article class="card dh-appcard"><div class="dh-appcard-head">${appIcon(a,'dh-appicon')}<span class="dh-appcard-t"><b>${esc(a.name)}</b><small>合约 ${recRev(rev)} · ${esc(MODE_NAME[a.mode]||'严格')}</small></span>${badge}</div><div class="dh-mx">${cell('Token',n('token','ok'),n('token','bad')?`返工 ${n('token','bad')}`:'')}${cell('组件','未覆盖','',true)}${cell('页面',n('page','ok'),n('page','bad')?`没过 ${n('page','bad')}`:'')}${cell('现代写法',sum('mwg'),'处提醒')}${cell('AI 评审',reviews,sum('review')?`问题 ${sum('review')}`:'次')}${cell('上线门禁',live,blocked?`拦下 ${blocked}`:'次上线')}</div><div class="dh-app-rows">${rows}</div>${list.length>3?`<button type="button" class="dh-app-more" data-action="recAppSessions('${esc(a.appId)}')">看全部 ${list.length} 个会话 ›</button>`:''}</article>`;
}
function paintRecords(){
 const gate=ovGate();if(gate){app.innerHTML=gate;return;}
 if(!recData&&!recError&&!recLoading)void loadRecords();
 const apps=ov.apps||[];if(recApp&&!apps.some(a=>a.appId===recApp))recApp='';
 const bar=`<div class="dh-rec-bar"><div class="rt-chips" role="group" aria-label="查看粒度">${REC_VIEWS.map(([k,l])=>`<button type="button" class="filter-chip" aria-pressed="${recView===k}" data-action="recViewSet('${k}')">${l}</button>`).join('')}</div><label class="dh-rec-app"><span class="sr-only">按应用筛选</span><select id="dh-rec-app"><option value="">全部应用</option>${apps.map(a=>`<option value="${esc(a.appId)}" ${a.appId===recApp?'selected':''}>${esc(a.name)}</option>`).join('')}</select></label></div><div class="rt-chips dh-rec-filter" role="group" aria-label="按结果筛选">${REC_FILTERS.map(([k,l])=>`<button type="button" class="filter-chip" aria-pressed="${recFilter===k}" data-action="openRecords('${k}')">${l}</button>`).join('')}</div>`;
 if(!recData){
  app.innerHTML=`<div class="dh-narrow">${bar}${recError?`<section class="error-state dh-error" role="alert"><h3 class="error-state-title">暂时读不到按会话的记录</h3><p class="error-state-desc">${esc(recError)}</p><div class="error-state-actions"><button type="button" class="btn small" data-action="recRetry()">重新读取</button></div></section>`:`<p class="muted dh-rec-sum" role="status">正在汇总…</p>${'<div class="card dh-sess skeleton" aria-hidden="true"></div>'.repeat(3)}`}</div>`;
  return;
 }
 const inApp=(recData.sessions||[]).filter(s=>!recApp||s.appIds.includes(recApp));
 const pick=s=>recFilter==='all'||(recFilter==='issue'?['reworked','blocked','bypassed','failed'].includes(s.result):recFilter==='blocked'?s.result==='blocked':s.bypassed);
 const list=inApp.filter(pick);
 const blockedN=inApp.filter(s=>s.result==='blocked').length,bypN=inApp.filter(s=>s.bypassed).length;
 const sum=`<p class="muted dh-rec-sum">最近 ${esc(recData.days||30)} 天 · <b>${inApp.length}</b> 个会话改过界面${blockedN?` · <b class="is-bad">${blockedN}</b> 个被拦下`:''}${bypN?` · <b class="is-bad">${bypN}</b> 次紧急绕过`:''}</p>`;
 const unav=[...(ov.unavailable||[]),...(recData.unavailable||[])];const unavText=unav.length?`<p class="dh-unavail muted" role="note">这次没读到：${esc([...new Set(unav)].join('、'))}。</p>`:'';
 const emptyText=recFilter==='blocked'?'最近 30 天没有被拦下的会话':recFilter==='bypassed'?'最近 30 天没有紧急绕过':recFilter==='issue'?'最近 30 天的会话都一次通过':'最近 30 天没有改过界面的会话';
 const empty=`<div class="empty dh-empty"><strong>${emptyText}</strong><p class="muted">改过界面的会话、每一轮的检查和上线结果都会记在这里。</p></div>`;
 let body;
 if(recView==='app'){
  const cards=apps.filter(a=>!recApp||a.appId===recApp).map(a=>[a,list.filter(s=>s.appIds.includes(a.appId))]).filter(([,l])=>l.length).map(([a,l])=>recAppCard(a,l)).join('');
  body=cards||empty;
 }else{
  const groups=new Map();for(const s of list){const k=shDate(s.at,{dateStyle:'short'});if(!groups.has(k))groups.set(k,[]);groups.get(k).push(s);}
  body=list.length?[...groups].map(([k,ss])=>`<h3 class="dh-day">${esc(dayLabel(k))}</h3>${ss.map(recCard).join('')}`).join(''):empty;
  const approvals=recFilter==='all'?(ov.events||[]).filter(e=>e.kind==='approved'&&(!recApp||e.appIds.includes(recApp))):[];
  if(approvals.length)body+=`<h3 class="dh-day">风格版本变更</h3><section class="card settings-rows dh-rows">${approvals.map(e=>`<div class="settings-row dh-ev"><span class="dh-ev-dot is-accent" aria-hidden="true"></span><span class="settings-row-text"><b>${esc(e.title)}</b>${e.detail?`<p>${esc(e.detail)}</p>`:''}</span><time class="muted" datetime="${esc(e.at)}">${esc(md(e.at))}</time></div>`).join('')}</section>`;
 }
 app.innerHTML=`<div class="dh-narrow dh-recs">${bar}${sum}${unavText}${body}<p class="muted dh-rec-foot">${recView==='app'?'数字是检查通过的次数，小字是没过或提醒的次数；30 天内没改过的应用不显示。':'只显示最近 30 天、最多 120 个会话。「组件」还没有自动检查，先显示为未覆盖。'}想知道平台按什么规则检查，看 <button type="button" class="btn-link" data-action="openRules()">规则与原理</button>。</p></div>`;
}
function appSwatches(id){const asset=catalog?.assets?.apps?.find(a=>a.appId===id);if(!asset)return catalog?'':'<p class="muted" role="status">正在读取颜色…</p>';const tiers=splitTokenTiers(asset.tokens?.light||{},asset.tokenMeta,id==='heji-web');const colors=categorizeTokens(tiers.core).colors.slice(0,8);return colors.length?`<div class="dh-swatches">${colors.map(([k,v])=>`<span class="dh-sw"><i data-dh-prop="--dh-v" data-dh-val="${esc(v)}"></i><small>${esc(k.replace(/^--(?:color-)?/,''))}</small></span>`).join('')}</div>`:'';}
async function loadAppShots(id){if(appShots[id])return;appShots[id]={loading:true,shots:{}};try{const r=await api('/api/design-harness/contract-shots/'+encodeURIComponent(id));appShots[id]={available:r.available!==false,shots:r.shots||{}};}catch{appShots[id]={available:false,shots:{}};}repaintPage(['app','approve']);}
function shotImg(id,rev,name,label){const m=appShots[id]?.shots?.[rev];if(m?.state!=='done'||!m.shots?.includes(name+'.png'))return '';const [w,hh]=SHOT_SIZE[name.split('-')[0]];return `<figure class="dh-shot"><img src="/api/design-harness/contract-shots/${encodeURIComponent(id)}/${encodeURIComponent(rev)}/${name}.png?v=${encodeURIComponent(m.at)}" alt="${esc(label)}" width="${w}" height="${hh}" loading="lazy" decoding="async"><figcaption>${esc(label)}</figcaption></figure>`;}
function paintApp(id){
 const gate=ovGate();if(gate){app.innerHTML=gate;return;}
 const a=ovApp(id);if(!a){app.innerHTML=`<div class="empty dh-empty"><strong>没找到这个应用</strong><p class="muted">应用注册表里没有「${esc(id)}」。</p><button type="button" class="btn" data-action="goHome()">回到设计 harness</button></div>`;return;}
 if(!contracts&&!contractsLoading&&!contractsError)void loadContracts();
 if(a.activeRevision)void loadAppShots(id);
 const c=contracts?.apps?.find(x=>x.appId===id);
 const hero=`<section class="dh-hero">${appIcon(a,'dh-appicon is-lg')}<div><h2>${esc(a.name)}</h2><div class="dh-hero-tags">${a.activeRevision?`<span class="badge ok">风格${esc(revNo(a.activeRevision))}生效中</span>`:'<span class="badge">还没有生效的风格版本</span>'}${a.draftRevision?`<span class="badge accent">有 1 个草稿</span>`:''}</div>${a.tagline?`<p class="muted">${esc(a.tagline)}</p>`:''}</div></section>`;
 const shot=a.activeRevision?shotImg(id,a.activeRevision,'phone-light','现在的样子 · 手机浅色'):'';
 const style=`<div class="section-head dh-home-h"><h2>现在的风格</h2></div><section class="card dh-style">${appSwatches(id)}${shot}<div class="dh-style-links"><button type="button" class="btn-link" data-action="openAssetVars('${esc(id)}')">全部颜色和字号 ›</button><button type="button" class="btn-link" data-action="openComponents()">常用组件 ›</button></div></section>`;
 const evs=(ov.events||[]).filter(e=>e.appIds.includes(id)&&['checked','check-failed','reworked','blocked','bypassed'].includes(e.kind)).slice(0,5);
 const checks=`<div class="section-head dh-home-h"><h2>最近检查${evs.length&&evs.every(e=>e.kind==='checked')?' <small>都通过了</small>':''}</h2></div>`+(evs.length?`<section class="card settings-rows dh-rows">${evs.map(e=>`<div class="settings-row dh-ev"><span class="dh-ev-dot is-${EV_TONE[e.kind]}" aria-hidden="true"></span><span class="settings-row-text"><b>${esc(md(e.at))} ${esc(e.title.replace(/ · .*$/,''))}</b>${e.detail?`<p>${esc(e.detail)}</p>`:''}</span></div>`).join('')}</section>`:'<p class="muted">最近 30 天没改过这个应用的界面。</p>');
 const cta=`<section class="card dh-cta"><h3>想改它的风格？</h3><p class="muted">说一句想要的感觉，或给个网址做参考。AI 先出示意图，你选定了才动代码。</p><button type="button" class="btn primary" data-action="requestOpen('${esc(id)}')">改这个应用的风格</button></section>`;
 const revs=c?[...c.revisions].sort((x,y)=>y.revision.localeCompare(x.revision)).slice(0,6):null;
 const vers=`<div class="section-head dh-home-h"><h2>风格版本</h2></div>`+(!contracts?(contractsError?`<p class="muted">${esc(contractsError)}</p>`:'<p class="muted" role="status">正在读取版本…</p>'):!revs?.length?'<p class="muted">还没有任何版本。</p>':`<section class="card settings-rows dh-rows">${revs.map(r=>`<div class="settings-row dh-ver is-${esc(r.status)}"><span class="dh-ver-dot" aria-hidden="true"></span><span class="settings-row-text"><b>${esc(revNo(r.revision))} · ${esc(REV_STATUS[r.status]||r.status)}</b><p>${esc(SOURCE_LABEL[r.source]||r.source||'')} · ${esc(md(r.createdAt))}${r.approvedBy?` · ${esc(r.approvedBy)} 批准`:''}</p></span>${r.status==='draft'?`<button type="button" class="btn small" data-action="openApprove('${esc(id)}-${esc(r.revision)}')">去批准</button>`:''}</div>`).join('')}</section>`)+`<p class="muted dh-ver-note">退回某一版、在某一版上编辑，在 <button type="button" class="btn-link" data-action="openContracts('${esc(id)}')">设计合同</button> 里，要写一句原因。</p>`;
 const exp=`<section class="card settings-rows dh-rows"><button type="button" class="settings-row settings-row-link" data-action="openContracts('${esc(id)}')"><span class="settings-row-text"><b>导出给其他工具</b><p>Tailwind / 设计稿变量（在设计合同里）</p></span><span class="settings-row-chev" aria-hidden="true">›</span></button></section>`;
 app.innerHTML=`<div class="dh-home"><div class="dh-home-main">${hero}${style}${checks}</div><div class="dh-home-side">${cta}${vers}${exp}</div></div>`;hydratePreviews();
}
function goHome(){navigate(ROOT);}
// 批准页：现有代码整理出的草稿可以直接生效；目标稿（CSS 才是 token 源）批准后交给 AI 按勾选项落地。
async function loadApprove(r){
 const key=r.key;approve={key,appId:r.appId,revision:r.revision,loading:true,skip:new Set()};
 if(!contracts&&!contractsLoading)void loadContracts();void loadAppShots(r.appId);
 try{const d=await api('/api/design-harness/contracts/'+encodeURIComponent(r.appId)+'/'+encodeURIComponent(r.revision));if(approve?.key!==key)return;approve.detail=d;approve.loading=false;}
 catch(e){if(approve?.key!==key)return;approve.loading=false;approve.error=e?.message||'读不到这一版。';}
 repaintPage(['approve']);
}
function approvePicked(){const d=approve.detail;return{accept:(d.changes?.items||[]).map(i=>i.path).filter(p=>!approve.skip.has(p)),body:!!d.changes?.bodyChanged&&!approve.skip.has('__body__')};}
function paintApprove(r){
 if(approve?.key!==r.key){void loadApprove(r);}
 if(!ov&&!ovLoading&&!ovError)void loadOverview();
 const a=ovApp(r.appId)||{appId:r.appId,name:r.appId};
 if(!approve||approve.loading){app.innerHTML='<div class="dh-home-skel" role="status" aria-label="正在读取这一版"><div class="skeleton dh-skel-card"></div><div class="skeleton dh-skel-line"></div></div>';return;}
 if(approve.error){app.innerHTML=`<section class="error-state dh-error" role="alert"><h3 class="error-state-title">读不到${esc(revNo(r.revision))}</h3><p class="error-state-desc">${esc(approve.error)}</p><div class="error-state-actions"><button type="button" class="btn small" data-action="openApp('${esc(r.appId)}')">回到${esc(a.name)}</button></div></section>`;return;}
 const d=approve.detail,rev=d.revision,c=contracts?.apps?.find(x=>x.appId===r.appId),active=c?.activeRevision||null,target=targetOnly(rev);
 const dec=ov?.decisions?.find(x=>x.kind==='contract'&&x.appId===r.appId&&x.revision===r.revision);
 if(rev.status!=='draft'){app.innerHTML=`<div class="empty dh-empty"><strong>${esc(revNo(r.revision))}已经${esc(REV_STATUS[rev.status]||rev.status)}</strong><p class="muted">不需要再批准了。</p><button type="button" class="btn" data-action="openApp('${esc(r.appId)}')">回到${esc(a.name)}</button></div>`;return;}
 const title=`<section class="dh-hero">${appIcon(a,'dh-appicon is-lg')}<div><h2>${esc(dec?.title||SOURCE_LABEL[rev.source]||'风格变更')}</h2><p class="muted">${esc(a.name)} · ${esc(md(rev.createdAt))} 起草 · ${active?`${esc(revNo(active))} → `:''}${esc(revNo(rev.revision))}</p></div></section>`;
 const steps=target?['出示意图','你选方向','批准变更','AI 改代码','自动检查','上线']:['起草','批准生效','之后按这一版检查'];
 const flow=`<ol class="dh-flow-steps" aria-label="流程">${steps.map((s,i)=>`<li${i===(target?2:1)?' aria-current="step"':''}>${esc(s)}</li>`).join('')}</ol>`;
 const cells=['phone-light','phone-dark'].map(n=>[active?shotImg(r.appId,active,n,`现在 · ${SHOT_LABEL[n]}`):'',shotImg(r.appId,r.revision,n,`批准后 · ${SHOT_LABEL[n]}`)]);
 // 两边都有就左右对照；只有一边（老版本没截过图）就把浅色、夜间并排放
 const pairs=cells.some(([a,b])=>a&&b)?cells.map(([a,b])=>a||b?`<div class="dh-compare">${a}${b}</div>`:'').join(''):(x=>x?`<div class="dh-compare">${x}</div>`:'')(cells.flat().filter(Boolean).join(''));
 const cmp=`<div class="section-head dh-home-h"><h2>改前改后</h2></div>`+(pairs||`<p class="muted">效果图还没截好（起草后后台会自动截）。可以先看下面的改动清单；想现在截，去 <button type="button" class="btn-link" data-action="openContracts('${esc(r.appId)}')">设计合同</button>。</p>`);
 let list='',count=0;
 if(d.changes&&(d.changes.items.length||d.changes.bodyChanged)){const skip=approve.skip;
  const vals=i=>`${i.change!=='added'?`${tokenSwatch(i.from)}<s>${esc(tokenVal(i.from))}</s>`:''}${i.change==='changed'?'<span aria-hidden="true">→</span>':''}${i.change!=='removed'?`${tokenSwatch(i.value)}<span>${esc(tokenVal(i.value))}</span>`:''}`;
  const items=approve.showAll?d.changes.items:d.changes.items.slice(0,8),rest=d.changes.items.length-items.length;
  list=`<section class="card settings-rows dh-rows">${items.map(i=>{const text=`<span class="settings-row-text"><b>${esc(i.path)}</b><span class="dh-chg-vals"><em>${esc(CHANGE_LABEL[i.change]||i.change)}</em>${vals(i)}</span></span>`;
   // 只有目标稿能挑着改；现有代码整理的草稿是整版生效，不给勾选框免得误以为能只批一部分
   return target?`<label class="settings-row dh-chg"><input type="checkbox" data-approve-path="${esc(i.path)}" ${skip.has(i.path)?'':'checked'}>${text}</label>`:`<div class="settings-row dh-chg">${text}</div>`;}).join('')}${rest>0?`<button type="button" class="settings-row dh-more-row" data-action="approveShowAll()">展开其余 ${rest} 项</button>`:''}${d.changes.bodyChanged?`<label class="settings-row dh-chg">${target?`<input type="checkbox" data-approve-path="__body__" ${skip.has('__body__')?'':'checked'}>`:''}<span class="settings-row-text"><b>风格说明文字</b><p>非颜色、字号的说明部分有改动</p></span></label>`:''}</section>`;
  const p=approvePicked();count=p.accept.length+(p.body?1:0);}
 else list=d.diff?diffHtml(d.diff):'<p class="muted">和生效版没有差异。</p>';
 const changes=`<div class="section-head dh-home-h"><h2>改了哪些${d.changes&&target?' <small>取消勾选的就不改</small>':''}</h2></div>${list}`;
 const v=d.validation||{ok:true,findings:[]};
 const checked=`<section class="card dh-checked"><h3>平台已经先查过</h3>${v.ok&&!v.findings?.length?'<p class="dh-ok-line">格式和取值校验都通过了</p>':findingsHtml(v.findings,6)}</section>`;
 const after=target?['AI 在独立工作区按勾选项改代码','平台自动检查，没过就自动返工','改完平台自动起草成下一版，出现在「等你拍板」里','你看过对比再批准一次；之后随时能退回']:['这一版马上生效','之后改这个应用的界面，都按这一版检查','随时能退回上一版（要写一句原因）'];
 const job=dec?.aiJob&&!dec.aiJob.gone?dec.aiJob:null,openJob=job?`<a href="#/rt/${esc(encodeURIComponent(job.sessionId))}">打开会话</a>`:'';
 // 已经交给 AI 的目标稿 / AI 改完自动起草的版本：说清楚现在到哪一步
 const jobNote=!job?'':job.draftRevision===r.revision?`<section class="card dh-ai-note" role="note"><p>这一版是 AI 按${esc(revNo(job.revision))}改完代码后平台自动起草的。批准后按这一版检查；代码还在那个会话的工作区里，要等它上线才会真正生效。${openJob}</p></section>`
  :`<section class="card dh-ai-note" role="status"><p>${job.busy?'已经交给 AI，正在独立工作区改代码；改完平台会自动起草下一版。':job.error?`AI 这轮结束了，但自动起草没成功：${esc(job.error)}`:'AI 这轮结束了，工作区里的风格还没有变化，所以还没起草新版本。'}${openJob}</p></section>`;
 const afterHtml=`<section class="card dh-after"><h3>批准之后</h3><ol>${after.map(t=>`<li>${esc(t)}</li>`).join('')}</ol></section>`;
 const approver=approve.approver??(localStorage.getItem(APPROVER_KEY)||'');
 const who=target?'':`<label class="field dh-approver"><span class="field-label">谁批准（写进审计记录）</span><input id="dh-approver" value="${esc(approver)}" autocomplete="name" placeholder="填你的名字"></label>`;
 const land=approve.landing?'<div id="dh-land"></div>':'';
 const err=approve.actionError?`<p class="dh-form-error" role="alert">${esc(approve.actionError)}</p>`:'';
 const primary=target?`<button type="button" class="btn primary" data-action="approveGo()" ${count&&!approve.landing?'':'disabled'}>批准 ${count} 处改动</button>`:`<button type="button" class="btn primary" data-action="approveGo()" ${approve.busy?'disabled':''}>${approve.busy?'正在生效…':'批准生效'}</button>`;
 app.innerHTML=`<div class="dh-narrow dh-approve">${title}${jobNote}${flow}${cmp}${changes}${checked}${afterHtml}${who}${land}${err}<div class="dh-approve-foot"><button type="button" class="btn ghost" data-action="approveSkip()">先不改</button>${primary}</div></div>`;
 hydratePreviews();if(approve.landing)mountLand(app.querySelector('#dh-land'),approve.landing,()=>{approve.landing=null;paintPage();});
}
function approveShowAll(){if(approve){approve.showAll=true;paintPage();}}
async function approveSkip(){const i=(ov?.decisions||[]).findIndex(x=>x.kind==='contract'&&x.appId===approve?.appId&&x.revision===approve?.revision);if(i>=0)await dismissDecision(i);else navigate(appRoute(approve?.appId||''));}
async function approveGo(){
 const st=approve;if(!st?.detail||st.busy)return;
 const c=contracts?.apps?.find(x=>x.appId===st.appId);if(!c){st.actionError='设计合同还没读到，稍等再点。';paintPage();return;}
 if(targetOnly(st.detail.revision)){const p=approvePicked();if(!p.accept.length&&!p.body)return;const d={...st.detail,skip:st.skip};st.landing={appId:st.appId,revision:st.revision,prompt:landPrompt(c,d,p),count:p.accept.length+(p.body?1:0)};paintPage();app.querySelector('#dh-land')?.scrollIntoView({block:'nearest'});return;}
 const who=document.getElementById('dh-approver')?.value.trim()||'';st.approver=who;
 if(!who){st.actionError='填一下谁批准的，会写进审计记录。';paintPage();document.getElementById('dh-approver')?.focus();return;}
 st.busy=true;st.actionError='';paintPage();
 try{const result=await api('/api/design-harness/contracts/'+encodeURIComponent(st.appId)+'/activate',{method:'POST',body:JSON.stringify({revision:st.revision,expectedRevision:c.activeRevision,approvedBy:who})});
  void rebindStart(st.appId,result);
  try{localStorage.setItem(APPROVER_KEY,who);}catch{/* 记不住名字不影响批准 */}
  window.piNotice?.show({key:'dh-activate',tone:'success',text:`${revNo(st.revision)}已生效`});contracts=null;approve=null;appShots={};void loadOverview();navigate(appRoute(st.appId));}
 catch(e){st.busy=false;st.actionError=e?.status?(e.message||'没生效，没有做任何修改。'):'请求没有送达或响应中断：先刷新确认当前版本，不要直接重试。';paintPage();}
}

// 交给 AI 落地：新建一个独立工作区的会话；设计合同页和批准页共用。
function mountLand(slot,land,onCancel){
 if(!slot||!land)return;
 if(land._panel){slot.replaceWith(land._panel);return;}
 const panel=h('section',{class:'dh-contract-form dh-contract-land','aria-label':'交给 AI 落地'});land._panel=panel;slot.replaceWith(panel);
 panel.append(h('p',{role:'status'},'正在准备会话…'));
 (async()=>{try{
  await rtLoadProfiles();
  const defaults={...rtForm()},profiles=(ui.rt.profiles||[]).filter(p=>p.state==='executable');
  const runtime=h('select',{'aria-label':'落地会话运行时'},profiles.map(p=>h('option',{value:p.runtimeKind,selected:p.runtimeKind===defaults.runtimeKind},RT_KIND[p.runtimeKind]||p.runtimeKind)));
  const workspace=h('input',{'aria-label':'落地会话工作目录',value:catalog?.workspace||defaults.workspace||''});
  const prompt=h('textarea',{'aria-label':'交给会话的说明',rows:'8',spellcheck:'false'});prompt.value=land.prompt;
  const status=h('p',{role:'status','aria-live':'polite'});
  const send=h('button',{type:'submit',class:'btn small',disabled:!profiles.length},'新建会话去落地');
  const cancel=h('button',{type:'button',class:'quiet',onclick:onCancel},'取消');
  let job=null,timer=0;
  const form=h('form',{},h('h4',{},`交给 AI 落地 · ${revNo(land.revision)}的 ${land.count} 项`),h('p',{class:'muted'},'新建一个独立工作区的会话，按下面的说明改源码；改完由你起草、看差异、批准。'),h('label',{},'说明',prompt),h('div',{class:'dh-conversation-config'},h('label',{},'运行时',runtime),h('label',{},'工作目录',workspace)),status,h('div',{class:'dh-contract-form-actions'},cancel,send));
  form.onsubmit=e=>{e.preventDefault();if(job?.running)return;if(!prompt.value.trim()){status.textContent='说明不能是空的';return;}if(!workspace.value.trim().startsWith('/')){status.textContent='请填写有效的绝对工作目录';workspace.focus();return;}
   if(!job)job=rtBgSubmit({...rtConfig(runtime.value),key:rtKey(),workspace:workspace.value.trim(),worktree:true,prompt:prompt.value.trim(),attachmentIds:[]},[],{hash:location.hash});else void rtBgRun(job);
   runtime.disabled=workspace.disabled=prompt.disabled=send.disabled=true;status.textContent='正在创建会话…';
   if(!land._reg)land._reg=aiJobRegister(job,{kind:'land',appId:land.appId,revision:land.revision});
   const tick=()=>{clearTimeout(timer);if(!panel.isConnected&&land._panel!==panel)return;if(job.createdId){status.replaceChildren(h('span',{},'会话已创建 '),h('a',{href:'#/rt/'+job.createdId},'打开会话'));send.hidden=true;cancel.textContent='收起';land._reg.then(err=>{if(!panel.isConnected)return;status.append(h('span',{class:'muted'},err?`。自动起草没登记上（${err}），改完后去设计合同手动起草这一版。`:'。改完平台会自动起草下一版，出现在「等你拍板」里。'));});return;}if(job.error&&!job.running){status.textContent=job.error;send.textContent='重试创建';send.disabled=false;return;}timer=setTimeout(tick,300);};tick();
  };
  panel.replaceChildren(form);if(!profiles.length)status.textContent='暂无可执行的运行时，请先在设置中检查连接';
 }catch(error){panel.replaceChildren(h('p',{role:'alert'},error?.message||'准备会话失败'));}})();
}
// 交给 AI 的会话建好后登记到平台（落地会话空闲后自动起草 / 首页显示「让 AI 修」进度）。
// 不跟页面元素走：用户中途离开这一页也会登记；整页刷新前没建好的会丢，结果返回错误文字（空 = 登记上了）。
function aiJobRegister(job,payload){
 return new Promise(resolve=>{const until=Date.now()+10*60e3;
  const step=async()=>{if(!job.createdId){if(Date.now()>until){resolve('会话没建好');return;}setTimeout(step,400);return;}
   try{await api('/api/design-harness/ai-jobs',{method:'POST',body:JSON.stringify({...payload,sessionId:job.createdId})});resolve('');void loadOverview();}
   catch(e){resolve(e?.message||'登记失败');}};
  step();});
}
// 新开会话：默认运行时 + 新建会话页上次用的工作目录，独立工作区（与改风格抽屉同一套默认值）。
async function aiSessionStart(prompt){
 await rtLoadProfiles();
 const defaults={...rtForm()},profiles=(ui.rt.profiles||[]).filter(p=>p.state==='executable');
 if(!profiles.length)throw new Error('暂无可执行的运行时，请先在设置中检查连接');
 const kind=profiles.some(p=>p.runtimeKind===defaults.runtimeKind)?defaults.runtimeKind:profiles[0].runtimeKind;
 const workspace=String(catalog?.workspace||defaults.workspace||'');
 if(!workspace.startsWith('/'))throw new Error('读不到工作目录，请先在新建会话里选一次工作目录');
 return rtBgSubmit({...rtConfig(kind),key:rtKey(),workspace,worktree:true,prompt,attachmentIds:[]},[],{hash:location.hash});
}
// 生效版本换了而仓库基线绑不上：自动开会话重新绑定并登记部署。不等人手动处理——
// 否则改这个应用界面的会话回合末都没法按基线判新增违规。会话只动基线文件，不切生效版本。
function rebindPrompt(appId,rev,kinds){
 const a=ovApp(appId),name=a?.name||appId;
 const binds=kinds.map(k=>`node scripts/design-baseline.mjs bind --app ${appId}${k==='deprecated'?' --kind deprecated':''}`);
 return [`「${name}」（${appId}）的设计合同刚由人批准切换到 ${rev}，仓库里的基线还绑在旧版本上。请在独立工作区里做完下面几步：`,
  '1. 先合并最新 main，再运行 node scripts/design-baseline.mjs status 确认哪份基线没绑上；',
  ...binds.map((c,i)=>`${i+2}. 运行 ${c}；`),
  `${binds.length+2}. 运行 node scripts/design-ratchet.mjs，确认不再报「基线不可用」；如果报出新增违规，不要放宽基线，把清单如实汇报给人；`,
  `${binds.length+3}. 只提交这几份基线文件，然后运行 scripts/deploy-gui.sh --when-idle 登记部署。`,
  '','不要改其他文件，不要切换生效版本。这是平台在人批准设计合同后自动发起的收尾任务。'].join('\n');
}
async function rebindStart(appId,result){
 const rb=result?.baselineRebind;if(!rb?.needed)return;
 try{const job=await aiSessionStart(rebindPrompt(appId,result.activeRevision||'',rb.kinds||['ratchet']));
  window.piNotice?.show({key:'dh-rebind',tone:'info',text:'仓库里的设计基线还绑在旧版本上，已自动开会话重新绑定并登记部署',action:{label:'看会话',run:()=>{if(job?.createdId)location.hash='#/rt/'+encodeURIComponent(job.createdId);}}});}
 catch(e){window.piNotice?.show({key:'dh-rebind',tone:'warn',text:`仓库里的设计基线需要重新绑定，但没能自动开会话：${e?.message||'未知原因'}`});}
}
const VIEW_LABEL=(f)=>[f.viewport==='pc'?'电脑':f.viewport==='phone'?'手机':'',f.theme==='dark'?'夜间':f.theme==='light'?'浅色':''].filter(Boolean).join(' · ');
function fixPrompt(d,a){
 const lines=(d.issues||d.findings||[]).map(f=>`- ${VIEW_LABEL(f)?`[${VIEW_LABEL(f)}] `:''}${f.where?`位置：${f.where}；`:''}问题：${f.message}${f.fix?`；建议：${f.fix}`:''}`);
 return [`请修「${a?.name||d.appId}」（${d.appId}${a?.workspace?`，工作区 ${a.workspace}`:''}）${d.route||''} 页面的视觉问题。下面是平台视觉评审（${md(d.at)} ${hhmm(d.at)}）看截图查出的重要问题：`,...lines,'','只改这一页相关的样式和结构，不改功能和文案含义；用这个应用现有的设计变量和组件，不写死颜色、字号、圆角。','改完平台会自动在手机 / 电脑 × 浅色 / 夜间检查，并重新做一次视觉评审，结果会回到「设置 → 设计 harness」。你觉得哪条不是问题，就说明理由，不要硬改。'].join('\n');
}
async function fixReview(i){
 const d=ov?.decisions?.[i];if(!d||d.kind!=='review'||fixing[d.id])return;
 fixing[d.id]=true;paintPage();
 try{
  const job=await aiSessionStart(fixPrompt(d,ovApp(d.appId)));
  const err=await aiJobRegister(job,{kind:'fix',appId:d.appId,route:d.route,reviewId:d.reviewId});
  // 交给 AI 的问题记成「去修」（算进认可率）；这一步只影响统计，没记上不打断交办
  if(job.createdId&&d.issues?.length)await api('/api/design-harness/review-issues/judge',{method:'POST',body:JSON.stringify({appId:d.appId,route:d.route,ids:d.issues.map(x=>x.id),verdict:'fix'})}).catch(()=>{});
  if(job.createdId)window.piNotice?.show({key:'dh-fix',tone:err?'warn':'success',text:err?`会话已建好，但进度没登记上（${err}）：首页暂时看不到它在修`:'已交给 AI 修，改完平台会自动检查并重新评审'});
 }catch(e){window.piNotice?.show({key:'dh-fix',tone:'error',text:e?.message||'没交给 AI，请稍后再试'});}
 finally{delete fixing[d.id];if(!ovLoading)void loadOverview();else paintPage();}
}
function rtConfig(kind){return{runtimeKind:kind,model:rtDraftValue(kind,'model')||'',effort:rtDraftValue(kind,'effort')||'',permissionMode:rtDraftValue(kind,'permissionMode')||rtDefaultPermission(kind)};}
// 截图 / 设计图做参考（第 3 批）：图作为附件交给新会话（AI 自己看风格）；颜色由页面在本地按像素量出来写进提示词，
// 免得模型凭感觉猜色值。字号、圆角量不准（截图有缩放），交给 AI 看图估计、换算成应用现有档位。
const IMG_REF_MAX=10*1024*1024;
function hexOf(c){return '#'+c.map(v=>Math.round(v).toString(16).padStart(2,'0')).join('');}
function lumOf(c){const f=v=>{v/=255;return v<=0.03928?v/12.92:((v+0.055)/1.055)**2.4;};return 0.2126*f(c[0])+0.7152*f(c[1])+0.0722*f(c[2]);}
function contrastOf(a,b){const x=lumOf(a),y=lumOf(b);return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05);}
function chromaOf(c){return Math.max(...c)-Math.min(...c);}
// 像素 → 颜色角色：按 5 位量化分桶计面积，桶内取平均色；透明像素不算。
// 底色看左右边缘（手机截图两侧通常是页面底，卡片面积再大也不会被当成底色）；
// 正文色取面积够的中性色里对比度最高的（缩小后文字边缘会糊成浅灰，按面积挑会挑到它）。
function imagePalette(data,width){
 const buckets=new Map(),edge=new Map();let total=0,edgeTotal=0;
 const w=width||Math.round(Math.sqrt(data.length/4)),band=Math.max(1,Math.round(w*0.03));
 for(let i=0,px=0;i<data.length;i+=4,px++){if(data[i+3]<200)continue;const k=(data[i]>>3)<<10|(data[i+1]>>3)<<5|(data[i+2]>>3);let b=buckets.get(k);if(!b){b=[0,0,0,0];buckets.set(k,b);}b[0]+=data[i];b[1]+=data[i+1];b[2]+=data[i+2];b[3]++;total++;
  const x=px%w;if(x<band||x>=w-band){edge.set(k,(edge.get(k)||0)+1);edgeTotal++;}}
 if(!total)return null;
 const colors=[...buckets.entries()].map(([k,b])=>({k,c:[b[0]/b[3],b[1]/b[3],b[2]/b[3]],n:b[3]})).sort((a,b)=>b.n-a.n);
 const share=x=>x.n/total,pct=x=>Math.max(1,Math.round(share(x)*100));
 const edgeKey=[...edge.entries()].sort((a,b)=>b[1]-a[1])[0];
 const bg=(edgeKey&&edgeKey[1]/edgeTotal>=0.3&&colors.find(x=>x.k===edgeKey[0]))||colors[0];
 const dark=lumOf(bg.c)<0.4,far=(x,y)=>Math.hypot(x.c[0]-y.c[0],x.c[1]-y.c[1],x.c[2]-y.c[2])>24;
 const neutral=colors.filter(x=>chromaOf(x.c)<40);
 const best=list=>list.reduce((a,x)=>!a||contrastOf(x.c,bg.c)>contrastOf(a.c,bg.c)?x:a,null);
 const text=best(neutral.filter(x=>contrastOf(x.c,bg.c)>=4.5&&share(x)>=0.0005));
 const muted=text&&neutral.find(x=>x!==text&&far(x,text)&&contrastOf(x.c,bg.c)>=2.5&&contrastOf(x.c,bg.c)<contrastOf(text.c,bg.c)-1&&share(x)>=0.002);
 const surface=neutral.find(x=>x!==bg&&Math.hypot(x.c[0]-bg.c[0],x.c[1]-bg.c[1],x.c[2]-bg.c[2])>6&&Math.abs(lumOf(x.c)-lumOf(bg.c))<0.15&&share(x)>=0.03);
 // 彩度和中性色同一条分界（40）：#5a6592 这类灰蓝主色彩度只有 56
 const primary=colors.find(x=>chromaOf(x.c)>=40&&share(x)>=0.003);
 const roles=[['底色',bg],['卡片 / 面板底色',surface],['正文字色',text],['次要文字色',muted],['主色（按钮 / 强调）',primary]].filter(([,x])=>x).map(([role,x])=>({role,hex:hexOf(x.c),pct:pct(x)}));
 return{dark,roles,top:colors.filter(x=>share(x)>=0.01).slice(0,6).map(x=>({hex:hexOf(x.c),pct:pct(x)}))};
}
async function measureImage(file){
 const bmp=await createImageBitmap(file);
 try{const scale=Math.min(1,480/Math.max(bmp.width,bmp.height)),w=Math.max(1,Math.round(bmp.width*scale)),hh=Math.max(1,Math.round(bmp.height*scale));
  const cv=document.createElement('canvas');cv.width=w;cv.height=hh;const ctx=cv.getContext('2d',{willReadFrequently:true});ctx.drawImage(bmp,0,0,w,hh);
  return imagePalette(ctx.getImageData(0,0,w,hh).data,w);}
 finally{bmp.close?.();}
}
// 和会话输入框同一个附件接口；非 PNG / JPEG / WebP（如 HEIC）先在本地转成 WebP。
async function uploadRefImage(file){
 let body=file,name=file.name||'参考图';
 if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>IMG_REF_MAX){const re=typeof rtReencodeImage==='function'?await rtReencodeImage(file):null;if(!re)throw new Error('这张图读不了：换成 PNG、JPEG 或 WebP 再试');body=re.blob;name=re.name;}
 const draft=[...crypto.getRandomValues(new Uint8Array(16))].map(b=>b.toString(16).padStart(2,'0')).join('');
 const r=await fetch(`/api/runtime-attachments?draftId=${draft}&name=${encodeURIComponent(name)}`,{method:'POST',credentials:'same-origin',headers:{'content-type':body.type},body});
 let meta={};try{meta=await r.json();}catch{/* 下面按状态报错 */}
 if(!r.ok||!/^img-[a-f0-9]{32}$/.test(meta.attachmentId||''))throw new Error(meta.error||`图片没传上去（HTTP ${r.status}）`);
 return meta;
}
function paletteLine(p){return p?.roles?.length?`平台按像素从图里量到的颜色（${p.dark?'这是夜间 / 深色风格的图':'这是浅色风格的图'}）：${p.roles.map(r=>`${r.role} ${r.hex}（约 ${r.pct}%）`).join('、')}。用这些具体色值，不要凭感觉另配。`:'';}
// 改风格 / 新建应用：底部抽屉收一句话需求和参考，新开会话走界面打磨（先出示意图，选定前不改代码）。
function requestPrompt({isNew,target,name,desc,ref,workspace}){
 const refLine=ref?.url?`参考网址：${ref.url}（只取颜色、字号、圆角的感觉，不照抄布局和内容）`:ref?.app?`参考我的应用：「${ref.app.name}」（${ref.app.appId}）的风格`:ref?.image?[`参考截图 / 设计图：见附图「${ref.image.name}」（只取颜色、字号、圆角和整体气质，不照抄布局和内容）。`,paletteLine(ref.image.palette),'字号和圆角请看图估计，换算到这个应用现有的档位；图里看不出的就保持现状。'].filter(Boolean).join('\n'):'';
 if(isNew)return [`请用「界面打磨」流程（skills/platform/ui-design-refinement）新建一个应用：${name}。`,`想要的感觉：${desc}`,refLine,'先出结构示意图，再给 2～3 种气质不同的风格方向让我选；我说「就按这个做」之前，不要写应用代码。','建好后在 skills/platform/ui-design-refinement/targets.json 登记，并起草它的第一版风格（node scripts/design-revisions.mjs draft --app <appId> --from-current），告诉我去「设置 → 设计 harness」看对比并批准。'].filter(Boolean).join('\n');
 return [`请用「界面打磨」流程（skills/platform/ui-design-refinement）改「${target.name}」（${target.appId}，工作区 ${target.workspace}）的风格。`,`想要的感觉：${desc}`,refLine,'先出 2～3 个方向的示意图给我选；我说「就按这个做」之前，不要改任何代码。',`选定后在独立工作区改代码；改完运行 node scripts/design-revisions.mjs draft --app ${target.appId} --from-current 起草新一版风格，告诉我去「设置 → 设计 harness」看对比并批准。`].filter(Boolean).join('\n');
}
function requestOpen(arg){
 requestDlg?.remove();
 const isNew=arg==='new',apps=ov?.apps||[],fixed=!isNew&&arg?ovApp(arg):null;
 const title=isNew?'新建应用':fixed?`改${fixed.name}的风格`:'改应用风格';
 const field=(label,ctl,extra)=>h('label',{class:'field'},h('span',{class:'field-label'},label,extra||null),ctl);
 const name=isNew?h('input',{id:'dh-req-name',autocomplete:'off',placeholder:'比如：给小明练口算的小游戏'}):null;
 const pickApp=!isNew&&!fixed?h('select',{id:'dh-req-app'},apps.map(a=>h('option',{value:a.appId},a.name))):null;
 const desc=h('textarea',{id:'dh-req-desc',rows:'3',placeholder:'比如：更活泼一点，适合三年级小朋友，但别太花'});
 const url=h('input',{id:'dh-req-url',type:'url',inputmode:'url',autocomplete:'off',spellcheck:'false',placeholder:'https://example.com'});
 const refApp=h('select',{id:'dh-req-ref','aria-label':'参考哪个应用',hidden:true},apps.filter(a=>a.appId!==fixed?.appId).map(a=>h('option',{value:a.appId},a.name)));
 let refKind='url';
 const chip=(kind,label)=>h('button',{type:'button',class:'filter-chip','aria-pressed':String(kind===refKind),'data-ref':kind,onclick:()=>{refKind=kind;chips.querySelectorAll('[data-ref]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.ref===kind)));url.hidden=kind!=='url';refApp.hidden=kind!=='app';imgBox.hidden=kind!=='img';window.piSegSync?.();}},label);
 const chips=h('div',{class:'rt-chips',role:'group','aria-label':'参考来源'},chip('url','网址'),chip('img','截图 / 设计图'),apps.length>1?chip('app','我的应用'):null);
 // 截图 / 设计图：选一张 → 本地量颜色 + 上传成附件；换图时丢掉上一张的结果
 let img=null,imgSeq=0;
 const file=h('input',{type:'file',accept:'image/*',class:'sr-only',id:'dh-req-img','aria-label':'选一张截图或设计图'});
 const imgView=h('div',{class:'dh-img-ref','aria-live':'polite'});
 const pickLabel=h('label',{class:'btn small',for:'dh-req-img'},'选一张图');
 const imgBox=h('div',{class:'dh-img-box',hidden:true},file,imgView,pickLabel,h('p',{class:'muted dh-img-hint'},'手机截图、设计稿导出图都可以。颜色由平台按像素量出来；字号和圆角由 AI 看图估计。'));
 const paintImg=()=>{pickLabel.textContent=img?'换一张':'选一张图';
  if(!img){imgView.replaceChildren();return;}
  const sw=(img.palette?.roles||[]).map(r=>h('span',{class:'dh-img-sw'},h('i',{'data-dh-prop':'--dh-v','data-dh-val':r.hex}),h('small',{},r.role.replace(/（.*$/,''))));
  imgView.replaceChildren(h('img',{src:img.url,alt:'参考图预览',class:'dh-img-thumb'}),h('div',{class:'dh-img-meta'},h('b',{},img.name),h('p',{class:img.error?'dh-form-error':'muted'},img.error||(img.uploading?'正在上传…':img.palette?.roles?.length?`量到 ${img.palette.roles.length} 种颜色${img.palette.dark?' · 深色风格':''}`:'没量出明显的颜色，交给 AI 看图')),sw.length?h('div',{class:'dh-img-sws'},...sw):null));
  for(const el of imgView.querySelectorAll('[data-dh-prop]')){const v=safeCssVal(el.dataset.dhVal);if(v)el.style.setProperty(el.dataset.dhProp,v);}
 };
 file.onchange=async()=>{const f=file.files?.[0];file.value='';if(!f)return;
  if(!/^image\//.test(f.type)){img={name:f.name,url:'',error:'只能选图片'};paintImg();return;}
  const seq=++imgSeq;if(img?.url)URL.revokeObjectURL(img.url);
  img={name:f.name||'参考图',url:URL.createObjectURL(f),uploading:true};paintImg();
  const [pal,up]=await Promise.allSettled([measureImage(f),uploadRefImage(f)]);
  if(seq!==imgSeq)return;
  img.uploading=false;img.palette=pal.status==='fulfilled'?pal.value:null;
  if(up.status==='fulfilled')img.attachment=up.value;else img.error=up.reason?.message||'图片没传上去';
  paintImg();};
 const status=h('p',{class:'dh-req-status',role:'status','aria-live':'polite'});
 const start=h('button',{type:'submit',class:'btn primary'},'开始');
 const close=()=>{if(dlg.open)dlg.close();};
 const cancel=h('button',{type:'button',class:'btn ghost',onclick:close},'取消');
 const form=h('form',{class:'dh-req-form',method:'dialog'},
  h('div',{class:'pi-sheet-handle','aria-hidden':'true'}),
  h('div',{class:'pi-sheet-head'},h('strong',{},title),h('button',{type:'button',class:'btn small ghost',onclick:close},'关闭')),
  h('div',{class:'pi-sheet-body'},name?field('应用叫什么、给谁用',name):null,pickApp?field('改哪个应用',pickApp):null,field('想要什么感觉',desc),h('div',{class:'field'},h('span',{class:'field-label'},'参考',h('small',{class:'muted'},'（可选）')),chips,url,imgBox,refApp),h('p',{class:'dh-promise muted'},'新开一个会话，先出示意图给你选；你选定之前不会改任何代码。'),status),
  h('div',{class:'pi-sheet-foot'},cancel,start));
 const dlg=h('dialog',{class:'pi-sheet dh-request','aria-label':title},form);
 requestDlg=dlg;dlg.addEventListener('close',()=>{dlg.remove();if(img?.url)URL.revokeObjectURL(img.url);if(requestDlg===dlg)requestDlg=null;});
 let job=null,timer=0;
 form.onsubmit=async e=>{e.preventDefault();if(job?.running||job?.createdId)return;
  const text=desc.value.trim(),target=fixed||(pickApp?ovApp(pickApp.value):null);
  if(isNew&&!name.value.trim()){status.textContent='先写一下应用叫什么、给谁用';name.focus();return;}
  if(!isNew&&!target){status.textContent='先选要改的应用';return;}
  if(!text){status.textContent='说一句想要的感觉';desc.focus();return;}
  if(refKind==='img'&&img?.uploading){status.textContent='图片还在上传，稍等一下';return;}
  if(refKind==='img'&&img&&!img.attachment){status.textContent='参考图没传上去：换一张，或者改用网址';return;}
  const ref=refKind==='url'&&url.value.trim()?{url:url.value.trim()}:refKind==='app'?{app:ovApp(refApp.value)}:refKind==='img'&&img?.attachment?{image:{name:img.name,palette:img.palette}}:null;
  if(ref?.url&&!/^https?:\/\/\S+$/i.test(ref.url)){status.textContent='网址要以 http:// 或 https:// 开头';url.focus();return;}
  start.disabled=true;status.textContent='正在准备会话…';
  try{
   await rtLoadProfiles();
   const defaults={...rtForm()},profiles=(ui.rt.profiles||[]).filter(p=>p.state==='executable');
   if(!profiles.length){status.textContent='暂无可执行的运行时，请先在设置中检查连接';start.disabled=false;return;}
   const kind=profiles.some(p=>p.runtimeKind===defaults.runtimeKind)?defaults.runtimeKind:profiles[0].runtimeKind;
   const workspace=String(catalog?.workspace||defaults.workspace||'');
   if(!workspace.startsWith('/')){status.textContent='读不到工作目录，请先在新建会话里选一次工作目录';start.disabled=false;return;}
   const prompt=requestPrompt({isNew,target,name:name?.value.trim(),desc:text,ref,workspace});
   const att=ref?.image?[img.attachment]:[];
   job=rtBgSubmit({...rtConfig(kind),key:rtKey(),workspace,worktree:true,prompt,attachmentIds:att.map(a=>a.attachmentId)},att,{hash:location.hash});
   status.textContent='正在创建会话…';
   const tick=()=>{clearTimeout(timer);if(!dlg.isConnected)return;if(job.createdId){status.replaceChildren(h('span',{},'会话已创建，AI 会先出示意图。'),h('a',{href:'#/rt/'+job.createdId,onclick:close},'打开会话'));start.hidden=true;cancel.textContent='关闭';return;}if(job.error&&!job.running){status.textContent=job.error;start.textContent='重试';start.disabled=false;job=null;return;}timer=setTimeout(tick,300);};tick();
  }catch(err){status.textContent=err?.message||'准备会话失败';start.disabled=false;}
 };
 shell.append(dlg);dlg.showModal();(name||desc).focus({preventScroll:true});window.piSegSync?.();
}
// 视觉基准库：每页一张人确认过的首屏基准；回合末检查通过后逐像素比，变了 / 新页面等人接受或保留。
const BL_SRC={'turn-end':'回合末自动',capture:'手动采集'};
function blUrl(kind,a,b){return kind==='base'?'/api/design-harness/baselines/base/'+encodeURIComponent(a):'/api/design-harness/baselines/compare/'+encodeURIComponent(a)+'/'+encodeURIComponent(b);}
function blPct(r){const v=(Number(r)||0)*100;return v>=10?`${Math.round(v)}%`:v>=0.1?`${v.toFixed(1)}%`:`${v.toFixed(2)}%`;}
function blImages(p){const out=[];if(p.base)out.push({src:blUrl('base',p.base),name:'基准'});out.push({src:blUrl('compare',p.compareId,p.shot),name:'现在'});if(p.diff)out.push({src:blUrl('compare',p.compareId,p.diff),name:'差异（红色是变了的地方）'});return out;}
function baselinePendingItem(p,i){
 const title=`${p.appId==='heji-web'?'':p.appId+' '}${p.route} · ${p.label}`;
 const tag=p.status==='new'?'<span class="tag neutral">新页面</span>':p.sizeChanged?'<span class="tag warn">尺寸变了</span>':`<span class="tag warn">变了 ${esc(blPct(p.ratio))}</span>`;
 const meta=`${esc(BL_SRC[p.source]||p.source)} · ${esc(when(p.at))}${p.session?` · 会话 ${esc(String(p.session).slice(0,8))}`:''}`;
 const imgs=blImages(p).map((m,j)=>`<figure><button type="button" class="dh-review-shot" aria-label="放大看${esc(m.name)}" data-action="baselineZoom('p-${i}-${j}')"><img loading="lazy" alt="${esc(title)} ${esc(m.name)}" src="${esc(m.src)}"></button><figcaption>${esc(m.name)}</figcaption></figure>`).join('');
 const hint=p.status==='new'?'还没有基准。确认这张画面是对的，就接受为第一张基准。':'和基准相比有变化。是想要的改动就接受为新基准；不是就保留原基准，回会话把画面改回来。';
 return `<section class="panel dh-baseline"><div class="dh-baseline-head"><h3>${esc(title)}</h3>${tag}</div><p class="muted dh-review-meta">${meta}</p><p class="dh-rev-hint muted">${hint}</p><div class="dh-review-shots dh-baseline-shots">${imgs}</div><div class="dh-baseline-actions"><button type="button" class="btn small" data-action="baselineAccept(${i})" ${baselineBusy?'disabled':''}>接受为新基准</button>${p.status==='new'?'':`<button type="button" class="btn small quiet" data-action="baselineKeep(${i})" ${baselineBusy?'disabled':''}>保留原基准</button>`}</div></section>`;
}
function baselineView(){
 const head=sectionTitle('视觉基准','每个页面存一张你确认过的首屏截图（手机 / 电脑 × 浅色 / 夜间）。改过界面的回合检查通过后逐像素比，变化超过 0.05% 就在这里等你接受或保留；只提醒，不拦发布。');
 if(baselinesLoading&&!baselines)return head+'<div class="dh-loading" role="status">正在读取视觉基准…</div>';
 if(baselinesError)return head+`<section class="error-state dh-error" role="alert"><h3 class="error-state-title">暂时无法读取视觉基准</h3><p class="error-state-desc">${esc(baselinesError)}</p><div class="error-state-actions"><button type="button" class="btn small" data-action="baselinesRetry()">重新读取</button></div></section>`;
 if(!baselines)return head+'<p class="muted">正在读取…</p>';
 if(!baselines.available)return head+`<section class="panel"><h3>视觉基准不可用</h3><p class="muted">${esc(baselines.reason||'宿主没有诊断目录。')}</p></section>`;
 const job=baselines.job,running=job&&job.state==='running',apps=baselines.apps||[];
 if(!baselineForm.appId||!apps.includes(baselineForm.appId))baselineForm.appId=apps.includes(selectedAppId)?selectedAppId:(apps[0]||'');
 const notice=baselineNotice?`<p class="dh-contract-notice" role="status">${esc(baselineNotice)}</p>`:'';
 const jobLine=job&&!running?(job.state==='failed'?`<p class="dh-form-error" role="alert">上次采集没成功：${esc(job.reason||'原因未知')}</p>`:(job.failed||[]).length?`<p class="dh-form-error" role="alert">上次采集有 ${job.failed.length} 个页面没截到：${job.failed.map(f=>`${esc(f.route)}（${esc(f.reason)}）`).join('；')}</p>`:''):'';
 const pending=baselines.pending||[];
 const pendingHead=`<div class="section-head"><h2>待确认</h2>${pending.length>1?`<button type="button" class="btn small" data-action="baselineAcceptAll()" ${baselineBusy?'disabled':''}>全部接受（${pending.length} 张）</button>`:`<small>${pending.length?'1 张':'没有'}</small>`}</div>`;
 const pendingList=pending.length?`<div class="dh-review-list">${pending.map(baselinePendingItem).join('')}</div>`:'<p class="muted">没有待确认的画面。改过界面的回合检查通过后会自动比一次；也可以在下面手动采集。</p>';
 const form=`<section class="dh-contract-form dh-review-form"><h4>采集页面</h4><p class="muted">在一次性演示环境里截首屏（手机 / 电脑 × 浅色 / 夜间），和基准比；还没有基准的记成新页面，等你确认。每页大约 1 分钟，一次最多 12 页。</p><label>应用<select id="baseline-app" ${running?'disabled':''}>${apps.map(a=>`<option value="${esc(a)}" ${a===baselineForm.appId?'selected':''}>${esc(a)}</option>`).join('')}</select></label><label>页面路径（空格或逗号分隔）<input id="baseline-routes" type="text" inputmode="url" autocomplete="off" placeholder="/rt /notes /settings" value="${esc(baselineForm.routes)}" ${running?'disabled':''}></label><div class="dh-contract-form-actions">${running?`<span class="muted" role="status">正在采集 ${esc(job.done||0)} / ${esc(job.routes.length)} 页…</span>`:''}<button type="button" class="btn small" data-action="baselineCapture()" ${running||!apps.length?'disabled':''}>开始采集</button></div></section>`;
 const list=baselines.baselines||[];
 const groups=[];for(const b of list){const k=`${b.appId} ${b.route}`;let g=groups.find(x=>x.k===k);if(!g)groups.push(g={k,appId:b.appId,route:b.route,items:[]});g.items.push(b);}
 let n=0;
 const gallery=groups.length?`<div class="dh-review-list">${groups.map(g=>`<details class="panel dh-review"><summary><span class="dh-review-title">${esc(g.appId==='heji-web'?g.route:`${g.appId} ${g.route}`)}</span><span class="tag">${g.items.length} 张</span></summary><p class="muted dh-review-meta">最近确认：${esc(when(g.items.map(x=>x.acceptedAt).sort().at(-1)))}</p><div class="dh-review-shots">${g.items.map(b=>{const idx=n++;return `<figure><button type="button" class="dh-review-shot" aria-label="放大看 ${esc(b.label)}" data-action="baselineZoom('b-${idx}')"><img loading="lazy" alt="${esc(b.route)} ${esc(b.label)}" src="${esc(blUrl('base',b.file))}"></button><figcaption>${esc(b.label)}</figcaption></figure>`;}).join('')}</div></details>`).join('')}</div>`:'<p class="muted">还没有基准。先在上面采集几个常用页面，确认后就成为基准。</p>';
 return head+notice+jobLine+pendingHead+pendingList+form+`<div class="section-head"><h2>已有基准</h2><small>${groups.length} 个页面 · ${list.length} 张</small></div>${gallery}`;
}
async function loadBaselines(){
 if(baselinesLoading)return;
 baselinesLoading=true;baselinesError='';
 const prev=baselines?.job;
 try{baselines=await api('/api/design-harness/baselines');
  if(prev&&prev.state==='running'&&baselines.job&&baselines.job.id===prev.id&&baselines.job.state!=='running')baselineNotice=baselines.job.state==='done'?'采集完成，新截图在「待确认」里。':'';
 }catch(e){baselinesError=e?.message||'请检查连接后重试。';}
 finally{baselinesLoading=false;baselineSchedule();if(routeInfo().kind==='root'&&section==='baseline')home();}
}
function baselineSchedule(){clearTimeout(baselineTimer);baselineTimer=0;if(baselines?.job?.state==='running')baselineTimer=setTimeout(()=>{baselineTimer=0;if(routeInfo().kind==='root'&&section==='baseline')void loadBaselines();},4000);}
function baselinesRetry(){baselines=null;baselinesError='';void loadBaselines();}
function baselineZoom(key){if(typeof window.openImageZoom!=='function'||!baselines)return;let m=/^p-(\d+)-(\d+)$/.exec(String(key));if(m){const p=baselines.pending?.[Number(m[1])];if(p)window.openImageZoom(blImages(p).map(x=>({...x,name:`${p.route} · ${p.label} · ${x.name}`})),Number(m[2]));return;}m=/^b-(\d+)$/.exec(String(key));if(m){const list=baselines.baselines||[];window.openImageZoom(list.map(b=>({src:blUrl('base',b.file),name:`${b.route} · ${b.label}`})),Number(m[1]));}}
async function baselineDecide(items,decision){
 if(baselineBusy||!items.length)return;
 baselineBusy=true;baselineNotice='';home();
 const byCompare=new Map();for(const p of items)byCompare.set(p.compareId,[...(byCompare.get(p.compareId)||[]),p.key]);
 let done=0,failed='';
 for(const [compareId,keys] of byCompare){try{const r=await api('/api/design-harness/baselines/decide',{method:'POST',body:JSON.stringify({compareId,keys,decision})});done+=r.done||0;}catch(e){failed=e?.message||'请求没有送达';}}
 baselineBusy=false;
 baselineNotice=failed?`${done?`已处理 ${done} 张；`:''}有的没处理成：${failed}`:decision==='accept'?`已接受 ${done} 张为新基准。`:`已保留原基准（${done} 张）。`;
 baselines=null;void loadBaselines();
}
function baselineAccept(i){const p=baselines?.pending?.[i];if(p)void baselineDecide([p],'accept');}
function baselineKeep(i){const p=baselines?.pending?.[i];if(p)void baselineDecide([p],'keep');}
function baselineAcceptAll(){void baselineDecide(baselines?.pending||[],'accept');}
async function baselineCapture(){
 const a=document.getElementById('baseline-app'),r=document.getElementById('baseline-routes');if(a)baselineForm.appId=a.value;if(r)baselineForm.routes=r.value;
 baselineNotice='';
 const routes=baselineForm.routes.split(/[\s,，、]+/).filter(Boolean);
 try{const res=await api('/api/design-harness/baselines/capture',{method:'POST',body:JSON.stringify({appId:baselineForm.appId,routes:routes.length?routes:['/']})});if(baselines)baselines.job=res.job;}
 catch(e){if(baselines)baselines.job={state:'failed',routes,reason:e?.message||'请求没有送达'};}
 baselineSchedule();home();
}
function hydratePreviews(){
 if(!app)return;
 for(const el of app.querySelectorAll('[data-dh-prop]')){
  const val=safeCssVal(el.dataset.dhVal);
  if(val)el.style.setProperty(el.dataset.dhProp,val);
 }
}
function home(){currentFile=null;layer=null;renderNavigation();const back=shell.closest('.settings-app')?.querySelector('.settings-back');if(back)back.setAttribute('aria-label',navigation().backLabel);const views={overview,assets:hubView,vars:assetsView,components:componentsView,contracts:contractsView,workflow,loop:loopView,review:reviewView,baseline:baselineView,log:logView};app.innerHTML=subNavigation()+`<section id="section-panel" role="tabpanel" aria-labelledby="nav-${mainSection()}">${views[section]()}</section>`;hydratePreviews();shell.querySelectorAll('.loop-tabs').forEach(n=>{n.classList.add('rt-chips');n.querySelectorAll('button').forEach(b=>b.classList.add('filter-chip'));});app.querySelectorAll('details').forEach((d,i)=>d.open=!!sectionDetails[section]?.[i]);window.piSegSync?.();if(section==='contracts')mountContractLand();if((section==='assets'||section==='contracts')&&!contracts&&!contractsLoading&&!contractsError)void loadContracts();if(section==='review'&&!reviewsLoading&&!reviewsError){if(!reviews)void loadReviews();else if(reviews.job?.state==='running'&&!reviewTimer)void loadReviews();}if(section==='baseline'&&!baselinesLoading&&!baselinesError){if(!baselines)void loadBaselines();else if(baselines.job?.state==='running'&&!baselineTimer)void loadBaselines();}}
function setTabState(id){if(id===section)return;const previous=section;sectionScroll[previous]=scrollPosition();sectionDetails[previous]=[...app.querySelectorAll('details')].map(d=>d.open);section=id;if(window.piTabHistory){home();window.piTabHistory.sync();scrollContent(sectionScroll[id]||0);return;}try{if(!tabLayer&&id!==entrySection){tabOwner=historyOwner();history.pushState({...history.state,[TAB_STATE]:{owner:tabOwner,entry:entrySection,current:id}},'',location.href);tabLayer=true;}else if(tabLayer&&id===entrySection){history.back();tabLayer=false;}else if(tabLayer){history.replaceState({...history.state,[TAB_STATE]:{owner:tabOwner,entry:entrySection,current:id}},'',location.href);}}catch{/* View switching remains usable if history is unavailable. */}home();scrollContent(sectionScroll[id]||0);}
function goSection(id){if(routeInfo().kind!=='root'){section=id;navigate(LEGACY);return;}setTabState(id);}
function openLayer(i){sectionScroll[section]=scrollPosition();navigate(pageRoute('layer',i));}
function paintLayer(i){layer=i;currentFile=null;renderNavigation();const l=LAYERS[i];app.innerHTML=`<div class="detail-title"><p class="intro">${l.desc}</p></div><div class="file-list">${fileRows(l.files)}</div><details class="panel"><summary>如何工作与当前边界</summary><dl class="pairs"><dt>谁负责</dt><dd>${l.owner}</dd><dt>如何更新</dt><dd>${l.update}</dd><dt>谁来使用</dt><dd>${l.consume}</dd></dl><p class="muted">${l.status}</p></details>`;scrollContent(0);}
let currentFile=null;
function scrollPosition(){const p=shell?.closest('.settings-app-content');return p&&getComputedStyle(p).overflowY==='auto'?p.scrollTop:window.scrollY;}
function scrollContent(y){const p=shell?.closest('.settings-app-content');if(p&&getComputedStyle(p).overflowY==='auto')p.scrollTo(0,y);else window.scrollTo(0,y);}
function readFile(i){if(routeInfo().kind==='root'){sectionScroll[section]=scrollPosition();sectionDetails[section]=[...app.querySelectorAll('details')].map(d=>d.open);}navigate(pageRoute('file',i));}
async function paintFile(r){layer=r.parent;currentFile=r.id;renderNavigation();const generation=++fileGeneration,f=FILES[r.id];app.innerHTML=`<div class="source-head"><p class="path">${esc(f.path)}</p></div><div id="file-body" role="status">正在读取文件…</div>`;scrollContent(0);try{const file=await api('/api/design-harness/files/'+r.id);if(currentFile!==r.id||generation!==fileGeneration||!shell.isConnected)return;const host=shell.querySelector('#file-body');host.removeAttribute('role');mountReader(host,file,f);filePage={id:r.id,parent:r.parent,host};if(r.kind==='quote')showEditor(r);}catch{if(currentFile!==r.id||generation!==fileGeneration)return;app.querySelector('#file-body').innerHTML=`<section class="error-state dh-error" role="alert"><h3 class="error-state-title">暂时无法读取文件</h3><p class="error-state-desc">请检查连接后重试。</p><div class="error-state-actions"><button type="button" class="btn small" data-action="retryFile()">重新读取</button></div></section>`;}}
function retryFile(){filePage=null;void paintFile(routeInfo());}
function showEditor(r){const editor=editors.get(r.id);if(!editor){navigate(pageRoute('file',r.id,r.parent));return;}readerScroll=scrollPosition();const reading=filePage?.host.querySelector('.dh-reading');if(reading)reading.hidden=true;app.querySelector('.source-head').hidden=true;editor.panel.hidden=false;editor.panel._dhResume?.();scrollContent(0);}
function restoreReader(){const reading=filePage?.host.querySelector('.dh-reading');if(reading)reading.hidden=false;app.querySelector('.source-head').hidden=false;const editor=editors.get(currentFile);if(editor){editor.panel.hidden=true;if(reading&&!reading.querySelector('[data-dh-resume]'))reading.append(h('button',{type:'button',class:'quiet','data-dh-resume':'',onclick:()=>navigate(pageRoute('quote',currentFile))},'恢复修改草稿'));}scrollContent(readerScroll);}
function isMarkdownFile(f){return !!(f&&/\.(md|markdown|mdx)$/i.test(f.path));}
function closeDesignPreview(reason='route'){if(!dhPreviewHandle)return;const hdl=dhPreviewHandle;dhPreviewHandle=null;hdl.close(false,reason);}
function renderQuotePage(r){
 closeDesignPreview('route');
 layer=r.parent;currentFile=r.id;renderNavigation();
 const editor=editors.get(r.id);
 if(!editor){navigate(pageRoute('file',r.id,r.parent));return;}
 editor.panel.hidden=false;
 app.replaceChildren(h('div',{class:'dh-conversation-page'},editor.panel));
 editor.panel._dhResume?.();
 scrollContent(0);
}
function openDesignMarkdownPreview(r){
 const f=FILES[r.id],generation=++fileGeneration;
 layer=r.parent;currentFile=r.id;renderNavigation();
 // 保证底页可见（直链打开或从引用编辑页返回时先画底页，再拉起统一预览器）
 if(!app.children.length||app.querySelector('.dh-conversation-page')||app.querySelector('.dh-reading')){
  if(r.parent!==null)paintLayer(r.parent);else home();
  layer=r.parent;currentFile=r.id;renderNavigation();
 }
 let currentFileData=fileCache.get(r.id)||null,selected=null,activeContent=null,activeRaw=false;
 const search=h('input',{id:'dh-search','aria-label':'搜索文件内容',type:'search',placeholder:'在文件中查找关键词'});
 const match=h('div',{class:'muted small dh-preview-match',id:'match','aria-live':'polite'});
 const form=h('form',{class:'dh-preview-search'},h('label',{for:'dh-search',class:'sr-only'},'查找文档内容'),search,h('button',{type:'submit',class:'btn small'},'查找'));
 const quote=h('button',{type:'button',class:'btn small primary dh-quote',hidden:true},'引用并修改');
 const resume=h('button',{type:'button',class:'btn small ghost','data-dh-resume':'',hidden:!editors.has(r.id),onclick:()=>{closeDesignPreview('quote');navigate(pageRoute('quote',r.id,r.parent));}},'恢复修改草稿');
 const hint=h('span',{class:'muted small dh-preview-hint'},'划选正文，可引用并修改');
 const bar=h('div',{class:'file-preview-subbar dh-preview-subbar'},
  h('div',{class:'dh-preview-subbar-row'},form,match),
  h('div',{class:'dh-preview-subbar-row dh-preview-subbar-actions'},hint,h('div',{class:'dh-preview-subbar-btns'},resume,quote)));
 const onSelect=()=>{
  if(!activeContent||!activeContent.isConnected){quote.hidden=true;return;}
  const sel=window.getSelection();
  if(!sel||sel.isCollapsed||!activeContent.contains(sel.anchorNode)||!activeContent.contains(sel.focusNode)){quote.hidden=true;return;}
  const range=sel.getRangeAt(0),node=range.startContainer.nodeType===3?range.startContainer.parentElement:range.startContainer;
  let heading='';
  for(const el of activeContent.querySelectorAll('h1,h2,h3,h4,h5,h6')){
   if(el===node||el.contains(node)||(el.compareDocumentPosition(node)&Node.DOCUMENT_POSITION_FOLLOWING))heading=el.textContent;
  }
  selected={text:sel.toString(),heading};
  quote.hidden=!selected.text.trim();
 };
 document.addEventListener('selectionchange',onSelect);
 quote.onpointerdown=e=>e.preventDefault();
 quote.onclick=()=>{
  if(!selected||!currentFileData)return;
  if(!editors.has(r.id)){
   const panel=h('section',{class:'dh-conversation','aria-label':'引用并修改'});
   editors.set(r.id,{panel});
   void openConversation(panel,currentFileData,f,{...selected});
  }
  closeDesignPreview('quote');
  navigate(pageRoute('quote',r.id,r.parent));
 };
 const findFileIndex=(relPath)=>{
  const clean=String(relPath||'').replace(/^\.\//,'');
  return FILES.findIndex(item=>item.path===clean);
 };
 const previewPromise=openMarkdownPreview({
  name:f.name,
  path:f.path,
  sourceKind:'design-harness',
  dialogClass:'dh-md-preview',
  copyMode:'content',
  copyLabel:'复制全文',
  noOverlayHistory:true,
  initialMeta:currentFileData?'更新于 '+new Date(currentFileData.modifiedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})+'（北京时间）':'读取中…',
  metaTitle:'设计规范文件当前内容',
  markdownContext:{
   localFileChips:false,
   onOpenFile:(ref)=>{
    const idx=findFileIndex(ref.path);
    return idx>=0?()=>readFile(idx):null;
   }
  },
  subbar:({render})=>{
   form.onsubmit=e=>{
    e.preventDefault();render();
    const q=search.value;
    if(!q||!activeContent){match.textContent='';return;}
    const walker=document.createTreeWalker(activeContent,NodeFilter.SHOW_TEXT),nodes=[];
    while(walker.nextNode())if(!walker.currentNode.parentElement.closest('button,.file-preview-number'))nodes.push(walker.currentNode);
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
    match.textContent=hits.length?'找到 '+hits.length+' 处':'没有匹配内容';
    activeContent.querySelector('mark')?.scrollIntoView({block:'center'});
   };
   return bar;
  },
  onRender:({rendered,contentRoot})=>{
   activeContent=contentRoot;
   const modeChanged=activeRaw!==!rendered;
   activeRaw=!rendered;
   if(contentRoot){contentRoot.id='source';contentRoot.setAttribute('data-pi-remodel-skip','');}
   selected=null;quote.hidden=true;
   if(modeChanged){search.value='';match.textContent='';}
   if(rendered&&contentRoot){
    for(const code of contentRoot.querySelectorAll('.rt-codeblock:not(.diagram-card) pre code')){
     const lang=code.closest('.rt-codeblock')?.querySelector('.rt-codeblock-head span')?.textContent||'text';
     code.replaceWith(highlightCode(code.textContent,lang));
    }
   }
  },
  onClose:(reason)=>{
   document.removeEventListener('selectionchange',onSelect);
   dhPreviewHandle=null;
   if(reason==='route'||reason==='replace'||reason==='quote')return;
   if(routeInfo().kind==='file'&&routeInfo().id===r.id){
    navigate(r.parent!==null?pageRoute('layer',r.parent):LEGACY);
   }
  },
  load:async()=>{
   const file=await api('/api/design-harness/files/'+r.id);
   if(generation!==fileGeneration)throw new Error('已切换文件');
   currentFileData=file;fileCache.set(r.id,file);
   return {mode:'text',name:f.name,text:file.content,modifiedAt:file.modifiedAt,metaText:'更新于 '+new Date(file.modifiedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})+'（北京时间）'};
  }
 });
 void previewPromise.then(hdl=>{if(hdl&&currentFile===r.id&&generation===fileGeneration)dhPreviewHandle=hdl;});
}
function syncRoute(){if(!shell)return;const r=routeInfo();if(activeRoute===r.key)return;activeRoute=r.key;shell.querySelector('.dh-desktop-title').hidden=r.kind!=='home';if(r.kind==='records'&&recData)void loadRecords();if(r.kind==='home'||r.kind==='todos'||r.kind==='records'||r.kind==='app'||r.kind==='approve'){closeDesignPreview('route');filePage=null;layer=null;currentFile=null;renderNavigation();paintPage();scrollContent(0);}else if(r.kind==='root'){closeDesignPreview('route');filePage=null;home();scrollContent(sectionScroll[section]||0);}else if(r.kind==='layer'){closeDesignPreview('route');filePage=null;paintLayer(r.id);}else if(r.kind==='flow'){closeDesignPreview('route');filePage=null;flowIndex=r.id;paintFlow();}else if(r.kind==='quote'&&isMarkdownFile(FILES[r.id])&&typeof openMarkdownPreview==='function'){renderQuotePage(r);}else if(r.kind==='file'&&isMarkdownFile(FILES[r.id])&&typeof openMarkdownPreview==='function'){filePage=null;openDesignMarkdownPreview(r);}else if(filePage?.id===r.id&&filePage.parent===r.parent&&filePage.host.isConnected){closeDesignPreview('route');layer=r.parent;currentFile=r.id;renderNavigation();if(r.kind==='quote')showEditor(r);else restoreReader();}else{closeDesignPreview('route');void paintFile(r);}}
window.addEventListener('hashchange',()=>{if(!location.hash.startsWith(ROOT)){closeDesignPreview('route');return;}if(shell?.isConnected)syncRoute();});
window.addEventListener('popstate',()=>{if(window.piTabHistory||location.hash!==LEGACY)return;const marker=history.state?.[TAB_STATE];if(marker?.owner===historyOwner()){syncTabLayer();activeRoute='';syncRoute();}else if(tabLayer){tabLayer=false;section=entrySection;activeRoute='';syncRoute();}});
document.addEventListener('click',e=>{if(window.piTabHistory||location.hash!==LEGACY||!tabLayer||!e.target.closest?.('.settings-back'))return;e.preventDefault();e.stopImmediatePropagation();history.back();},true);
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
async function refreshCatalog(){if(loading)return;loading=true;loadError='';paintNotice();try{const mwgLoad=api('/api/design-harness/mwg').then(v=>v,()=>({failed:true}));catalog=await api('/api/design-harness');mwg=await mwgLoad;catalog.files.forEach((f,i)=>{if(FILES[i])Object.assign(FILES[i],f);else FILES[i]={...f};});}catch{loadError='暂时无法更新设计规范，请检查连接后重试。';}finally{loading=false;if(routeInfo().kind==='root')home();else repaintPage(['app']);paintNotice();}}
function paintNotice(){if(!shell)return;const n=shell.querySelector('.dh-notice');n.replaceChildren();if(loadError)n.append(h('section',{class:'error-state dh-error',role:'alert'},h('h3',{class:'error-state-title'},'暂时无法更新设计规范'),h('p',{class:'error-state-desc'},loadError),h('div',{class:'error-state-actions'},h('button',{type:'button',class:'btn small',onclick:refreshCatalog},'重新读取'))));if(routeInfo().kind==='root'&&loading&&!catalog)n.append(h('div',{class:'dh-loading',role:'status'},'正在读取规范与检查结果…'));}
function render(){syncTabLayer();if(!shell){shell=h('section',{class:'dh-app','aria-label':'设计 harness'},h('div',{class:'dh-desktop-title'},'设计 harness'),h('nav',{id:'section-nav','aria-label':'设计 harness 分区'}),h('div',{class:'dh-notice'}),h('div',{class:'dh-content'}));app=shell.querySelector('.dh-content');shell.addEventListener('click',e=>{const demo=e.target.closest('[data-dh-demo]');if(demo&&shell.contains(demo)){const kind=demo.dataset.dhDemo;if(kind==='clear-search'){const inp=demo.closest('.search-bar')?.querySelector('.search-bar-input');if(inp){inp.value='';inp.focus();}return;}if(kind==='open-sheet'||kind==='open-dialog'){const target=kind==='open-sheet'?'sheet':'dialog';const dlg=demo.closest('.dh-stage')?.querySelector(`dialog[data-dh-modal="${target}"]`);if(dlg&&typeof dlg.showModal==='function'){if(!dlg.open)dlg.showModal();}return;}if(kind==='close-modal'){const dlg=demo.closest('dialog');if(dlg&&dlg.open)dlg.close();return;}if(kind==='menu-item'){const st=demo.closest('.dh-stage')?.querySelector('[data-dh-menu-status]');if(st)st.textContent='已触发：'+demo.textContent.trim();return;}if(kind==='retry'){const st=demo.closest('.error-state')?.querySelector('[data-dh-retry-status]');if(st)st.textContent='已发起重试（示例）';return;}const grp=demo.parentElement;if(grp){if(kind==='tab'){grp.querySelectorAll('[data-dh-demo="tab"]').forEach(b=>b.setAttribute('aria-selected',String(b===demo)));}else{grp.querySelectorAll(`[data-dh-demo="${kind}"]`).forEach(b=>b.setAttribute('aria-pressed',String(b===demo)));}window.piSegSync?.();}return;}const el=e.target.closest('[data-action]');if(!el||!shell.contains(el))return;const m=/^(\w+)\((?:(\d+)|'([a-z0-9-]+)')?\)/.exec(el.dataset.action);if(!m||!ACTIONS[m[1]])return;e.preventDefault();ACTIONS[m[1]](m[2]!==undefined?Number(m[2]):m[3]);});shell.addEventListener('toggle',e=>{const k=e.target?.dataset?.parked;if(k===undefined)return;if(e.target.open)parkedOpen.add(k);else parkedOpen.delete(k);},true);shell.addEventListener('input',e=>{if(e.target.id==='contract-designmd'&&contractEditor)contractEditor.text=e.target.value;else if(e.target.id==='review-route')reviewForm.route=e.target.value.trim();else if(e.target.id==='baseline-routes')baselineForm.routes=e.target.value;});shell.addEventListener('change',e=>{if(e.target.id==='dh-rec-app'){recApp=e.target.value;paintPage();document.getElementById('dh-rec-app')?.focus({preventScroll:true});return;}const ap=e.target.dataset?.approvePath;if(ap&&approve){if(e.target.checked)approve.skip.delete(ap);else approve.skip.add(ap);const y=scrollPosition();paintPage();scrollContent(y);[...app.querySelectorAll('[data-approve-path]')].find(n=>n.dataset.approvePath===ap)?.focus({preventScroll:true});return;}const p=e.target.dataset?.acceptPath;if(p&&contractDetail?.changes){const skip=contractDetail.skip||(contractDetail.skip=new Set());if(e.target.checked)skip.delete(p);else skip.add(p);home();[...app.querySelectorAll('[data-accept-path]')].find(n=>n.dataset.acceptPath===p)?.focus({preventScroll:true});}});shell.addEventListener('keydown',e=>{if((e.key==='Enter'||e.key===' ')&&e.target.matches?.('g[data-action]')){e.preventDefault();e.target.dispatchEvent(new MouseEvent('click',{bubbles:true}));return;}const group=e.target.closest('[role="tablist"],.rt-chips');if(!group||!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;e.preventDefault();const bs=[...group.querySelectorAll('button')],from=bs.indexOf(e.target);const to=e.key==='Home'?0:e.key==='End'?bs.length-1:Math.max(0,Math.min(bs.length-1,from+(e.key==='ArrowRight'?1:-1)));bs[to]?.click();const key=bs[to]?.dataset.action;[...shell.querySelectorAll('button')].find(b=>b.dataset.action===key)?.focus();});}syncRoute();if(!catalog&&!loading&&!loadError)void refreshCatalog();return shell;}
const ACTIONS={ovRetry,recViewSet,recToggle,recAppSessions,recShow,recRetry,openTodos,openBaselines,toggleApps,fixReview,openApp,openApprove,openRecords,openRules,openContracts,openAssetVars,openComponents,dismissDecision,dismissNotIssue,issueLater,issueNotIssue,issueReopen,parkedReopen,decisionZoom,goHome,approveSkip,approveShowAll,approveGo,requestOpen,goSection,goLoop,chooseLoopArea,chooseAssetApp,openAssetApp,assetOp,hubCapability,chooseAssetTheme,chooseCompFamily,chooseContractApp,contractDraft,contractActivate,contractRollback,contractCancel,contractSubmit,contractDetail:contractDetailOpen,contractCloseDetail,contractsRetry,contractEdit,contractEditCancel,contractEditSave,contractAccept,contractLandOpen,contractShotsRequest,contractRefOpen,contractRefCancel,contractRefSubmit,contractExportLoad,reviewStart,reviewsRetry,reviewZoom,baselinesRetry,baselineZoom,baselineAccept,baselineKeep,baselineAcceptAll,baselineCapture,openLayer,openFlow,chooseFlow,readFile,chooseLoop,chooseInheritance,refreshCatalog,retryFile};
window.piDesignHarness={render,navigation};window.piRouteModules?.register('design-harness',{render});
})();
