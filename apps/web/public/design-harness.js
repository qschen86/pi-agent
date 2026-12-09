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
{w:'auto',t:'AI 视觉评审',s:'打磨通过后，后台把截图交给看图模型对照规范评审；重要和一般问题下一轮提醒一次，只提醒、不拦发布。'},
{w:'user',t:'确认发布',s:'发布需要你单独确认。'},
{w:'gate',t:'部署门禁',s:'改过的每个界面文件，都要有「内容相同、检查通过」的记账，缺一就拦。',jump:[2,'被拦？看「门禁拦截」'],edge:'放行'},
{w:'auto',t:'上线与持续观察',s:'后台 UI 评审按平台配置夜检；发现问题、规则过期都回到持续改进。',jump:[4,'发现问题？看「线上问题」'],end:true}
],foot:['图里只画已经在跑的环节。','视觉评审在后台跑，只提醒不拦发布；夜检不是实时监控。']},
{tab:'打磨没过',title:'分支：交付前自动打磨没通过',lead:'回合结束，平台检查本轮改过的界面；有阻断问题就把清单直接发回会话，让 AI 自己修。',nodes:[
{w:'ai',t:'回合结束',s:'本轮改过界面文件才触发；只改后端或文档不触发。'},
{w:'auto',t:'起演示预览并检查',s:'脱敏演示数据，不连线上。手机 390 / PC 1280 × 浅 / 夜，首屏和滚到底，截图最多 12 张。'},
{w:'auto',t:'有阻断问题吗？',s:'页面报错、控制台 error、图片坏、手机横向滚动、文字裁切、文字重叠。',decide:true,outs:[['没有','记账「通过」，时间线一行「界面检查通过」。']],edge:'有'},
{w:'auto',t:'续发给会话修',s:'列出文件、问题和截图。点击区域、小字号、重复返回只记录，不阻断。',loop:{to:0,label:'再查'},edge:'修满 2 次仍没过'},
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
let contractEditor=null,contractLand=null,contractLandPanel=null;
let contractDetail=null,contractDetailError='',contractDetailLoading=false,contractForm=null;
let contractShots=null,contractShotsTimer=0,contractShotsBusy='';
let contractRef=null,contractExport=null;
const sectionScroll={},sectionDetails={};
const ROOT='#/settings/designharness',TAB_STATE='piDesignHarnessTabs';
let activeRoute='',filePage=null,readerScroll=0,entrySection='overview',tabLayer=false,tabOwner='',dhPreviewHandle=null;
const editors=new Map(),fileCache=new Map();
function routeInfo(){const token=location.hash.startsWith(ROOT+'/')?location.hash.slice(ROOT.length+1):'';const m=/^(layer|file|quote)-(\d+)(?:-from-(\d+))?$/.exec(token);if(!m)return{kind:'root',key:'root'};let kind=m[1],id=Number(m[2]);const parent=m[3]===undefined?null:Number(m[3]);
 // The settings route whitelist only admits layer / file / quote, so flow pages ride on file-<FILES.length + tab>.
 if(kind==='file'&&parent===null&&id>=FILES.length){kind='flow';id-=FILES.length;}
 if(!({layer:LAYERS,flow:FLOWS}[kind]||FILES)[id]||parent!==null&&!LAYERS[parent])return{kind:'root',key:'root'};return{kind,id,parent,key:token};}
function pageRoute(kind,id,parent=layer){return `${ROOT}/${kind}-${id}${kind!=='layer'&&parent!==null?'-from-'+parent:''}`;}
function navigate(hash){if(location.hash===hash){activeRoute='';syncRoute();return;}if(window.piRouter?.navigate)window.piRouter.navigate(hash);else location.hash=hash;}
function navigation(){const r=routeInfo();return{internal:r.kind!=='root',title:r.kind==='flow'?'核心工作流':r.kind==='layer'?LAYERS[r.id].name:r.kind==='file'?FILES[r.id].name:r.kind==='quote'?'引用并修改':'设计 harness',backHref:r.kind==='quote'?pageRoute('file',r.id,r.parent):r.kind==='file'&&r.parent!==null?pageRoute('layer',r.parent):r.kind==='root'?'#/settings':ROOT,backLabel:r.kind==='quote'?'返回文档':r.kind==='file'&&r.parent!==null?'返回'+LAYERS[r.parent].name:r.kind==='root'?(tabLayer?'返回进入时的标签':'返回设置'):'返回设计 harness'};}
function historyOwner(){const n=history.state?.piNav;return n?`${n.gen}:${n.idx}`:ROOT;}
function syncTabLayer(){if(location.hash!==ROOT)return;if(window.piTabHistory){const owner=historyOwner();if(history.state?.[TAB_STATE]?.owner!==owner){window.piTabHistory.beginPage?.();history.replaceState({...history.state,[TAB_STATE]:{owner}},'',location.href);}tabOwner=owner;return;}const owner=historyOwner(),marker=history.state?.[TAB_STATE];if(marker?.owner===owner){tabOwner=owner;entrySection=marker.entry;section=marker.current;tabLayer=true;}else if(tabOwner!==owner){tabOwner=owner;entrySection=section;tabLayer=false;if(marker){const state={...history.state};delete state[TAB_STATE];history.replaceState(state,'',location.href);}}}
function mainSection(){return section==='workflow'||section==='loop'||section==='review'?'workflow':section==='assets'||section==='components'||section==='contracts'?'assets':section==='log'?'log':'overview';}
function subNavigation(){const group=mainSection();if(group==='workflow'){const items=[['workflow','设计流程'],['loop','持续改进'],['review','视觉评审']];return `<div class="inpage-tabs dh-subnav" data-tab-nav="design-harness-sub" role="tablist" aria-label="流程分区">${items.map(([id,label])=>`<button role="tab" aria-selected="${section===id}" data-action="goSection('${id}')">${label}</button>`).join('')}</div>`;}if(group==='assets'){const items=[['assets','变量画廊'],['components','组件活样本'],['contracts','设计合同']];return `<div class="inpage-tabs dh-subnav" data-tab-nav="design-harness-assets" role="tablist" aria-label="设计资产分区">${items.map(([id,label])=>`<button role="tab" aria-selected="${section===id}" data-action="goSection('${id}')">${label}</button>`).join('')}</div>`;}return '';}
function renderNavigation(){const n=shell.querySelector('#section-nav');n.hidden=routeInfo().kind!=='root';n.className='section-nav';n.innerHTML='<div class="inpage-tabs dh-primary-tabs" role="tablist" aria-label="内容分区" data-tab-nav="design-harness">'+SECTIONS.map(([id,name])=>`<button role="tab" id="nav-${id}" aria-controls="section-panel" aria-selected="${mainSection()===id}" tabindex="${mainSection()===id?0:-1}" data-action="goSection('${id}')">${name}</button>`).join('')+'</div>';}
function sectionTitle(title,desc){return `<div class="section-heading"><h2>${esc(title)}</h2><p class="muted">${esc(desc)}</p></div>`;}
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
 return [`请把设计合同里已确认的差异落地到「${app.name}」（${app.appId}，工作区 ${app.workspace}）。`,`生效版本 ${d.changes.from}，目标稿 ${d.revision.revision}（${SOURCE_LABEL[d.revision.source]||d.revision.source}）。目标稿全文：node scripts/design-revisions.mjs show --app ${app.appId} --revision ${d.revision.revision} --snapshot`,'','只落地这些改动（没列出的不要动）：',...items.map(line),...(pick.body?['- 正文：目标稿的说明文字有改动，同步到这个应用的设计规范文档（design-system.md 等）。']:[]),'',...how,'完成后不要批准生效：告诉我去 设置 → 设计 harness → 设计合同 起草当前工作区这一版，由人看差异后批准。'].join('\n');
}
async function contractLandOpen(){
 const d=contractDetail;if(!d||!d.changes)return;
 const app=contracts?.apps.find(a=>a.appId===d.appId);if(!app)return;
 const pick=acceptPicked(d);if(!pick.accept.length&&!pick.body)return;
 contractLand={appId:d.appId,revision:d.revision.revision,prompt:landPrompt(app,d,pick),count:pick.accept.length+(pick.body?1:0)};contractLandPanel=null;home();
 document.getElementById('contract-land')?.scrollIntoView({block:'nearest'});
}
function mountContractLand(){
 const slot=app?.querySelector('#contract-land');if(!slot||!contractLand)return;
 if(contractLandPanel&&contractLandPanel._for===contractLand){slot.replaceWith(contractLandPanel);return;}
 const land=contractLand;const panel=h('section',{class:'dh-contract-form dh-contract-land','aria-label':'交给 AI 落地'});panel._for=land;contractLandPanel=panel;slot.replaceWith(panel);
 panel.append(h('p',{role:'status'},'正在准备会话…'));
 (async()=>{try{
  await rtLoadProfiles();
  const defaults={...rtForm()},profiles=(ui.rt.profiles||[]).filter(p=>p.state==='executable');
  const runtime=h('select',{'aria-label':'落地会话运行时'},profiles.map(p=>h('option',{value:p.runtimeKind,selected:p.runtimeKind===defaults.runtimeKind},RT_KIND[p.runtimeKind]||p.runtimeKind)));
  const workspace=h('input',{'aria-label':'落地会话工作目录',value:catalog?.workspace||defaults.workspace||''});
  const prompt=h('textarea',{'aria-label':'交给会话的说明',rows:'8',spellcheck:'false'});prompt.value=land.prompt;
  const status=h('p',{role:'status','aria-live':'polite'});
  const send=h('button',{type:'submit',class:'btn small',disabled:!profiles.length},'新建会话去落地');
  const cancel=h('button',{type:'button',class:'quiet',onclick:()=>{contractLand=null;contractLandPanel=null;home();}},'取消');
  const config=()=>{const kind=runtime.value;return{runtimeKind:kind,model:rtDraftValue(kind,'model')||'',effort:rtDraftValue(kind,'effort')||'',permissionMode:rtDraftValue(kind,'permissionMode')||rtDefaultPermission(kind)};};
  let job=null,timer=0;
  const form=h('form',{},h('h4',{},`交给 AI 落地 · ${land.revision} 的 ${land.count} 项`),h('p',{class:'muted'},'新建一个独立工作区的会话，按下面的说明改源码；改完由你在这里起草、看差异、批准。'),h('label',{},'说明',prompt),h('div',{class:'dh-conversation-config'},h('label',{},'运行时',runtime),h('label',{},'工作目录',workspace)),status,h('div',{class:'dh-contract-form-actions'},cancel,send));
  form.onsubmit=e=>{e.preventDefault();if(job?.running)return;if(!prompt.value.trim()){status.textContent='说明不能是空的';return;}if(!workspace.value.trim().startsWith('/')){status.textContent='请填写有效的绝对工作目录';workspace.focus();return;}
   if(!job)job=rtBgSubmit({...config(),key:rtKey(),workspace:workspace.value.trim(),worktree:true,prompt:prompt.value.trim(),attachmentIds:[]},[],{hash:location.hash});else void rtBgRun(job);
   runtime.disabled=workspace.disabled=prompt.disabled=send.disabled=true;status.textContent='正在创建会话…';
   const tick=()=>{clearTimeout(timer);if(!panel.isConnected&&contractLandPanel!==panel)return;if(job.createdId){status.replaceChildren(h('span',{},'会话已创建 '),h('a',{href:'#/rt/'+job.createdId},'打开会话'));send.hidden=true;cancel.textContent='收起';return;}if(job.error&&!job.running){status.textContent=job.error;send.textContent='重试创建';send.disabled=false;return;}timer=setTimeout(tick,300);};tick();
  };
  panel.replaceChildren(form);if(!profiles.length)status.textContent='暂无可执行的运行时，请先在设置中检查连接';
 }catch(error){panel.replaceChildren(h('p',{role:'alert'},error?.message||'准备会话失败'));}})();
}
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
 const meta=`<section class="dh-asset-meta"><div class="dh-asset-meta-head"><h3>${esc(app.name)}</h3>${contractTag(app)}</div><div class="dh-asset-stats"><span>模式 ${esc(app.mode)}</span><span>适配器 ${esc(app.adapterId)}</span><span>token 权威 ${esc(app.tokenAuthority)}</span><span>${app.revisions.length} 个版本</span></div>${active?`<div class="dh-asset-links"><span class="muted">生效 ${esc(active.revision)} · ${esc(active.digest.slice(0,12))}</span></div>`:''}</section>`;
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
 const r=contractRef;if(!r||r.appId!==app.appId)return '';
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
 finally{contractsLoading=false;if(routeInfo().kind==='root'&&section==='contracts')home();}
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
function hydratePreviews(){
 if(!app)return;
 for(const el of app.querySelectorAll('[data-dh-prop]')){
  const val=safeCssVal(el.dataset.dhVal);
  if(val)el.style.setProperty(el.dataset.dhProp,val);
 }
}
function home(){currentFile=null;layer=null;renderNavigation();const back=shell.closest('.settings-app')?.querySelector('.settings-back');if(back)back.setAttribute('aria-label',navigation().backLabel);const views={overview,assets:assetsView,components:componentsView,contracts:contractsView,workflow,loop:loopView,review:reviewView,log:logView};app.innerHTML=subNavigation()+`<section id="section-panel" role="tabpanel" aria-labelledby="nav-${mainSection()}">${views[section]()}</section>`;hydratePreviews();shell.querySelectorAll('.loop-tabs').forEach(n=>{n.classList.add('rt-chips');n.querySelectorAll('button').forEach(b=>b.classList.add('filter-chip'));});app.querySelectorAll('details').forEach((d,i)=>d.open=!!sectionDetails[section]?.[i]);window.piSegSync?.();if(section==='contracts')mountContractLand();if(section==='contracts'&&!contracts&&!contractsLoading&&!contractsError)void loadContracts();if(section==='review'&&!reviewsLoading&&!reviewsError){if(!reviews)void loadReviews();else if(reviews.job?.state==='running'&&!reviewTimer)void loadReviews();}}
function setTabState(id){if(id===section)return;const previous=section;sectionScroll[previous]=scrollPosition();sectionDetails[previous]=[...app.querySelectorAll('details')].map(d=>d.open);section=id;if(window.piTabHistory){home();window.piTabHistory.sync();scrollContent(sectionScroll[id]||0);return;}try{if(!tabLayer&&id!==entrySection){tabOwner=historyOwner();history.pushState({...history.state,[TAB_STATE]:{owner:tabOwner,entry:entrySection,current:id}},'',location.href);tabLayer=true;}else if(tabLayer&&id===entrySection){history.back();tabLayer=false;}else if(tabLayer){history.replaceState({...history.state,[TAB_STATE]:{owner:tabOwner,entry:entrySection,current:id}},'',location.href);}}catch{/* View switching remains usable if history is unavailable. */}home();scrollContent(sectionScroll[id]||0);}
function goSection(id){if(routeInfo().kind!=='root'){section=id;navigate(ROOT);return;}setTabState(id);}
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
    navigate(r.parent!==null?pageRoute('layer',r.parent):ROOT);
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
function syncRoute(){if(!shell)return;const r=routeInfo();if(activeRoute===r.key)return;activeRoute=r.key;if(r.kind==='root'){closeDesignPreview('route');filePage=null;home();scrollContent(sectionScroll[section]||0);}else if(r.kind==='layer'){closeDesignPreview('route');filePage=null;paintLayer(r.id);}else if(r.kind==='flow'){closeDesignPreview('route');filePage=null;flowIndex=r.id;paintFlow();}else if(r.kind==='quote'&&isMarkdownFile(FILES[r.id])&&typeof openMarkdownPreview==='function'){renderQuotePage(r);}else if(r.kind==='file'&&isMarkdownFile(FILES[r.id])&&typeof openMarkdownPreview==='function'){filePage=null;openDesignMarkdownPreview(r);}else if(filePage?.id===r.id&&filePage.parent===r.parent&&filePage.host.isConnected){closeDesignPreview('route');layer=r.parent;currentFile=r.id;renderNavigation();if(r.kind==='quote')showEditor(r);else restoreReader();}else{closeDesignPreview('route');void paintFile(r);}}
window.addEventListener('hashchange',()=>{if(!location.hash.startsWith(ROOT)){closeDesignPreview('route');return;}if(shell?.isConnected)syncRoute();});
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
async function refreshCatalog(){if(loading)return;loading=true;loadError='';paintNotice();try{const mwgLoad=api('/api/design-harness/mwg').then(v=>v,()=>({failed:true}));catalog=await api('/api/design-harness');mwg=await mwgLoad;catalog.files.forEach((f,i)=>{if(FILES[i])Object.assign(FILES[i],f);else FILES[i]={...f};});}catch{loadError='暂时无法更新设计规范，请检查连接后重试。';}finally{loading=false;if(routeInfo().kind==='root')home();paintNotice();}}
function paintNotice(){if(!shell)return;const n=shell.querySelector('.dh-notice');n.replaceChildren();if(loadError)n.append(h('section',{class:'error-state dh-error',role:'alert'},h('h3',{class:'error-state-title'},'暂时无法更新设计规范'),h('p',{class:'error-state-desc'},loadError),h('div',{class:'error-state-actions'},h('button',{type:'button',class:'btn small',onclick:refreshCatalog},'重新读取'))));if(routeInfo().kind==='root'&&loading&&!catalog)n.append(h('div',{class:'dh-loading',role:'status'},'正在读取规范与检查结果…'));}
function render(){syncTabLayer();if(!shell){shell=h('section',{class:'dh-app','aria-label':'设计 harness'},h('div',{class:'dh-desktop-title'},'设计 harness'),h('nav',{id:'section-nav','aria-label':'设计 harness 分区'}),h('div',{class:'dh-notice'}),h('div',{class:'dh-content'}));app=shell.querySelector('.dh-content');shell.addEventListener('click',e=>{const demo=e.target.closest('[data-dh-demo]');if(demo&&shell.contains(demo)){const kind=demo.dataset.dhDemo;if(kind==='clear-search'){const inp=demo.closest('.search-bar')?.querySelector('.search-bar-input');if(inp){inp.value='';inp.focus();}return;}if(kind==='open-sheet'||kind==='open-dialog'){const target=kind==='open-sheet'?'sheet':'dialog';const dlg=demo.closest('.dh-stage')?.querySelector(`dialog[data-dh-modal="${target}"]`);if(dlg&&typeof dlg.showModal==='function'){if(!dlg.open)dlg.showModal();}return;}if(kind==='close-modal'){const dlg=demo.closest('dialog');if(dlg&&dlg.open)dlg.close();return;}if(kind==='menu-item'){const st=demo.closest('.dh-stage')?.querySelector('[data-dh-menu-status]');if(st)st.textContent='已触发：'+demo.textContent.trim();return;}if(kind==='retry'){const st=demo.closest('.error-state')?.querySelector('[data-dh-retry-status]');if(st)st.textContent='已发起重试（示例）';return;}const grp=demo.parentElement;if(grp){if(kind==='tab'){grp.querySelectorAll('[data-dh-demo="tab"]').forEach(b=>b.setAttribute('aria-selected',String(b===demo)));}else{grp.querySelectorAll(`[data-dh-demo="${kind}"]`).forEach(b=>b.setAttribute('aria-pressed',String(b===demo)));}window.piSegSync?.();}return;}const el=e.target.closest('[data-action]');if(!el||!shell.contains(el))return;const m=/^(\w+)\((?:(\d+)|'([a-z0-9-]+)')?\)/.exec(el.dataset.action);if(!m||!ACTIONS[m[1]])return;e.preventDefault();ACTIONS[m[1]](m[2]!==undefined?Number(m[2]):m[3]);});shell.addEventListener('input',e=>{if(e.target.id==='contract-designmd'&&contractEditor)contractEditor.text=e.target.value;else if(e.target.id==='review-route')reviewForm.route=e.target.value.trim();});shell.addEventListener('change',e=>{const p=e.target.dataset?.acceptPath;if(p&&contractDetail?.changes){const skip=contractDetail.skip||(contractDetail.skip=new Set());if(e.target.checked)skip.delete(p);else skip.add(p);home();[...app.querySelectorAll('[data-accept-path]')].find(n=>n.dataset.acceptPath===p)?.focus({preventScroll:true});}});shell.addEventListener('keydown',e=>{if((e.key==='Enter'||e.key===' ')&&e.target.matches?.('g[data-action]')){e.preventDefault();e.target.dispatchEvent(new MouseEvent('click',{bubbles:true}));return;}const group=e.target.closest('[role="tablist"],.rt-chips');if(!group||!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;e.preventDefault();const bs=[...group.querySelectorAll('button')],from=bs.indexOf(e.target);const to=e.key==='Home'?0:e.key==='End'?bs.length-1:Math.max(0,Math.min(bs.length-1,from+(e.key==='ArrowRight'?1:-1)));bs[to]?.click();const key=bs[to]?.dataset.action;[...shell.querySelectorAll('button')].find(b=>b.dataset.action===key)?.focus();});}syncRoute();shell.querySelector('.dh-desktop-title').hidden=routeInfo().kind!=='root';if(!catalog&&!loading&&!loadError)void refreshCatalog();return shell;}
const ACTIONS={goSection,goLoop,chooseLoopArea,chooseAssetApp,chooseAssetTheme,chooseCompFamily,chooseContractApp,contractDraft,contractActivate,contractRollback,contractCancel,contractSubmit,contractDetail:contractDetailOpen,contractCloseDetail,contractsRetry,contractEdit,contractEditCancel,contractEditSave,contractAccept,contractLandOpen,contractShotsRequest,contractRefOpen,contractRefCancel,contractRefSubmit,contractExportLoad,reviewStart,reviewsRetry,reviewZoom,openLayer,openFlow,chooseFlow,readFile,chooseLoop,chooseInheritance,refreshCatalog,retryFile};
window.piDesignHarness={render,navigation};window.piRouteModules?.register('design-harness',{render});
})();
