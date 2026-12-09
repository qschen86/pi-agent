#!/usr/bin/env node
/** The context path is public; its credential is never accepted in CLI arguments or printed. */
import {readFileSync,lstatSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
export async function recordFromContext(file,input,{fetchImpl=fetch}={}){
 const st=lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||(st.mode&0o077)!==0)throw new Error('记录上下文权限无效');
 let c;try{c=JSON.parse(readFileSync(file,'utf8'));}catch{throw new Error('记录上下文损坏');}let u;try{u=new URL(c.origin);}catch{throw new Error('记录上下文无效');}
 if(u.protocol!=='http:'||u.hostname!=='127.0.0.1'||u.username||u.password||u.pathname!=='/'||!/^rt-[\w-]+$/.test(c.sessionId)||typeof c.capability!=='string')throw new Error('记录上下文无效');
 if(!input||typeof input!=='object'||typeof input.idempotencyKey!=='string'||!input.idempotencyKey)throw new Error('需要 JSON 输入和稳定幂等键');
 const res=await fetchImpl(`${u.origin}/api/runtime-sessions/${encodeURIComponent(c.sessionId)}/records`,{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),headers:{'content-type':'application/json','x-pi-record-capability':c.capability},body:JSON.stringify(input)});
 const value=await res.json();if(!res.ok)throw new Error(`记录失败（${res.status}）：${String(value.error??'请重试').slice(0,200)}`);return value;
}
export const RECORD_HELP = [
  '用法：node runtime-record.mjs --context <上下文文件>',
  '从 stdin 读取 JSON 并创建笔记 / 待办 / 日程。',
  '',
  'JSON 字段：',
  '  text               必填，正文内容；只写事项本身，不要带「记录一下」「提醒我」「帮我」这类指令或提醒词',
  '                     （提醒由提醒字段表达；例如「记录一下，明天三点提醒我开会」→ 「开会」）',
  '  kind               必填，"note" | "todo"',
  '  idempotencyKey     必填，稳定幂等键（同一次创建重试保持不变）',
  '  generationSummary  可选，简短生成依据',
  '  schedule           可选，日程安排对象（起止时间 / 重复规则等）',
  '  schedulePending    可选，已判定为日程但缺起算日期的周期安排，格式：',
  '                     {"reason":"missing-anchor","repeat":{"freq":"daily","interval":90},"suggest":"YYYY-MM-DD","hint":"还在等什么"}',
  '                     周期安排缺起算日期时，先在会话里问一句（「上次是哪天？」）拿到日期再用 schedule；',
  '                     问不到也不要降级为待办，用 schedulePending 记成「日程 · 待定时间」提醒用户补日期。',
  '  sourceRefs         可选，从新条目衍生时传，用于替代默认继承的会话来源（禁止按正文相似度猜来源）。',
  '',
  '安全约定：不要读取、输出或改写上下文文件中的凭据。'
].join('\n');
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){try{if(process.argv.includes('--help')||process.argv.includes('-h')){process.stdout.write(RECORD_HELP+'\n');process.exitCode=0;}else{if(process.argv[2]!=='--context'||!process.argv[3]||process.argv.length!==4)throw new Error('用法：runtime-record.mjs --context <上下文文件>，从 stdin 读取 JSON（加 --help 查看字段）');let text='';for await(const chunk of process.stdin){text+=chunk;if(text.length>200000)throw new Error('输入过大');}const result=await recordFromContext(process.argv[3],JSON.parse(text));process.stdout.write(JSON.stringify({id:result.id,relationCount:result.relationCount})+'\n');}}catch(e){process.stderr.write((e.message??'记录失败')+'\n');process.exitCode=1;}}
