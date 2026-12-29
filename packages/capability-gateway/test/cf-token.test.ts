import {afterEach,it,expect,vi} from 'vitest';
import {chmodSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CliCredentials,CloudflareCliTokens,GatewayError,RestAdapters} from '../src/index.js';
const roots:string[]=[];
afterEach(()=>{for(const r of roots.splice(0))rmSync(r,{recursive:true,force:true});});

const zoneId='a'.repeat(32),accountId='b'.repeat(32);
const groups=[
 {id:'c8fed203ed3043cba015a93ad1616f1f',name:'Zone Read'},
 {id:'82e64a83756745bbbb1c9c2701bf816b',name:'DNS Read'},
 {id:'4755a26eedb94da69e1066d98aa820be',name:'DNS Write'},
 {id:'1a71c399035b4950a1bd1466bbe4f420',name:'Workers Scripts Read'},
 {id:'e247aedd66bd41cc9193af0213416666',name:'Pages Read'},
 {id:'8d28297797f24fb8a0c332fe0866ec89',name:'Pages Write'},
 {id:'b89a480218d04ceb98b4fe57ca29dc1f',name:'Account Analytics Read'},
 {id:'9c88f9c5bce24ce7af9a958ba9c504db',name:'Analytics Read'},
 {id:'e6d2666161e84845a636613608cee8d5',name:'Zone Write'} // 不在平台清单里，不该被申请
];

function fake(options:{zones?:unknown;groups?:unknown;create?:unknown;whoami?:unknown}={}){
 const calls:string[][]=[];
 const run=vi.fn(async (file:string,args:string[])=>{
  calls.push([file,...args]);
  expect(file).toBe('cf');
  expect(args.at(-1)).toBe('-q');
  if(args[0]==='auth')return {stdout:JSON.stringify(options.whoami??{authenticated:true,email:'owner@example.com'})};
  if(args[1]==='list'&&args[0]==='zones')return {stdout:JSON.stringify(options.zones??[{id:zoneId,account:{id:accountId}}])};
  if(args.includes('permission-groups'))return {stdout:JSON.stringify(options.groups??groups)};
  if(args[0]==='accounts'&&args[2]==='create')return {stdout:JSON.stringify(options.create??{id:'d'.repeat(32),value:'synthetic-platform-token-value'})};
  return {stdout:'{}'};
 });
 return {cli:new CloudflareCliTokens({run,home:'/nonexistent',now:()=>Date.parse('2026-11-28T00:00:00.000Z')}),calls,run};
}

it('用已登录的 cf 建令牌：只申请平台用到的权限组，账号级与区域级分开限权',async()=>{
 const {cli,calls}=fake();
 const created=await cli.create({accountId,zones:[zoneId],name:'pi-agent 平台令牌 2026-11-28'});
 expect(created).toEqual({token:'synthetic-platform-token-value',tokenId:'d'.repeat(32),expiresAt:'2027-02-26T00:00:00Z'});
 const createCall=calls.find(args=>args[3]==='create')!;
 expect(createCall.slice(0,3)).toEqual(['cf','accounts','tokens']);
 expect(createCall).toContain('--expires-on');
 expect(createCall[createCall.indexOf('--expires-on')+1]).toBe('2027-02-26T00:00:00Z');
 expect(createCall[createCall.indexOf('--name')+1]).toBe('pi-agent 平台令牌 2026-11-28');
 const policies=JSON.parse(createCall[createCall.indexOf('--policies')+1]) as {effect:string;permission_groups:{id:string}[];resources:Record<string,string>}[];
 // 每个权限组一条策略：账号级只点到这个账号，区域级只点到选中的区域。
 expect(policies).toHaveLength(8);
 const account=policies.filter(p=>Object.keys(p.resources).join()==='com.cloudflare.api.account.'+accountId);
 const zone=policies.filter(p=>Object.keys(p.resources).join()==='com.cloudflare.api.account.zone.'+zoneId);
 expect(account).toHaveLength(4);
 expect(zone).toHaveLength(4);
 expect(policies.every(p=>p.effect==='allow'&&p.permission_groups.length===1&&Object.values(p.resources).join()==='*')).toBe(true);
 expect(account.map(p=>p.permission_groups[0].id).sort()).toEqual(['1a71c399035b4950a1bd1466bbe4f420','8d28297797f24fb8a0c332fe0866ec89','b89a480218d04ceb98b4fe57ca29dc1f','e247aedd66bd41cc9193af0213416666']);
 expect(zone.map(p=>p.permission_groups[0].id).sort()).toEqual(['4755a26eedb94da69e1066d98aa820be','82e64a83756745bbbb1c9c2701bf816b','9c88f9c5bce24ce7af9a958ba9c504db','c8fed203ed3043cba015a93ad1616f1f']);
 // 平台清单外的权限组（如 Zone Write）一律不申请。
 expect(JSON.stringify(policies)).not.toContain('e6d2666161e84845a636613608cee8d5');
});

it('只选账号资源时不建区域级策略，只选区域时用账号兜底',async()=>{
 const only=fake();
 const created=await only.cli.create({accountId,zones:[],name:'pi-agent'});
 expect(created.tokenId).toBe('d'.repeat(32));
 const createCall=only.calls.find(args=>args[3]==='create')!;
 const policies=JSON.parse(createCall[createCall.indexOf('--policies')+1]) as {resources:Record<string,string>}[];
 expect(policies).toHaveLength(4);
 expect(policies.every(p=>Object.keys(p.resources)[0]==='com.cloudflare.api.account.'+accountId)).toBe(true);
 expect(await only.cli.accountOf(['zone:'+zoneId])).toBe(accountId);
 expect(await only.cli.accountOf(['account:'+accountId,'zone:'+zoneId])).toBe(accountId);
 const empty=fake({zones:[]});
 await expect(empty.cli.accountOf(['zone:'+zoneId])).rejects.toMatchObject({code:'CLI_NO_RESOURCES'});
});

it('撤销令牌用固定的 delete 命令，令牌 ID 不接受任意字符串',async()=>{
 const {cli,calls}=fake();
 await cli.revoke('d'.repeat(32));
 expect(calls.at(-1)!.slice(0,4)).toEqual(['cf','accounts','tokens','delete']);
 expect(calls.at(-1)![4]).toBe('d'.repeat(32));
 await expect(cli.revoke('../../etc/passwd')).rejects.toMatchObject({code:'INVALID_INPUT'});
});

it('cf 不可用、超时、输出不可解析都收敛成错误码，且不回传 stderr 原文',async()=>{
 const missing=new CloudflareCliTokens({run:async()=>{throw Object.assign(new Error('spawn cf ENOENT'),{code:'ENOENT'});}});
 await expect(missing.login()).rejects.toMatchObject({code:'CLI_UNAVAILABLE'});
 const timeout=new CloudflareCliTokens({run:async()=>{throw Object.assign(new Error('timed out after 20000ms'),{killed:true,signal:'SIGTERM'});}});
 await expect(timeout.login()).rejects.toMatchObject({code:'CLI_TIMEOUT'});
 const noise=new CloudflareCliTokens({run:async()=>({stdout:'AGENT COMMAND DISCOVERY ... not json'})});
 await expect(noise.login()).rejects.toMatchObject({code:'CLI_OUTPUT_INVALID'});
 const noValue=new CloudflareCliTokens({run:async(file,args)=>args.includes('permission-groups')?{stdout:JSON.stringify(groups)}:{stdout:JSON.stringify({id:'d'.repeat(32)})}});
 await expect(noValue.create({accountId,zones:[zoneId],name:'pi-agent'})).rejects.toMatchObject({code:'CLI_OUTPUT_INVALID'});
});

it('登录态只报状态与邮箱，只读资源列表带出去重后的账号与区域',async()=>{
 const {cli}=fake({whoami:{authenticated:true,email:'owner@example.com',expiresAt:'2027-01-01T00:00:00.000Z'}});
 expect(await cli.login()).toEqual({authenticated:true,email:'owner@example.com'});
 const signedOut=fake({whoami:{authenticated:false}});
 expect(await signedOut.cli.login()).toEqual({authenticated:false});
 const many=fake({zones:[{id:zoneId,account:{id:accountId}},{id:zoneId,account:{id:accountId}},{id:'not-an-id',account:{id:accountId}}]});
 expect(await many.cli.listResources()).toEqual(['zone:'+zoneId,'account:'+accountId]);
});

// 回归：cf 默认退出前发遥测会在受限网络卡满 10 秒，传入 DO_NOT_TRACK=1 关闭遥测；多资源验证也应并发执行。
it('调用真实 cf 进程时传入 DO_NOT_TRACK=1，且 RestAdapters.verify 并发校验多个资源',async()=>{
 const bin=mkdtempSync(join(tmpdir(),'cf-dnt-'));roots.push(bin);
 const script=join(bin,'cf');
 writeFileSync(script,'#!/bin/sh\nif [ "$DO_NOT_TRACK" != "1" ]; then echo "missing DO_NOT_TRACK" >&2; exit 2; fi\necho \'{"authenticated":true,"email":"dnt@example.com"}\'\n');
 chmodSync(script,0o755);
 const probed=await new CliCredentials({env:{PATH:bin}}).probe('cf');
 expect(probed).toMatchObject({detected:true,account:'dnt@example.com'});
 const loggedIn=await new CloudflareCliTokens({command:script}).login();
 expect(loggedIn).toEqual({authenticated:true,email:'dnt@example.com'});

 const adapters=new RestAdapters((async(url:unknown)=>{
  const path=String(url);
  if(path.endsWith('/user'))return new Response(JSON.stringify({login:'owner'}));
  await new Promise(r=>setTimeout(r,120));
  return new Response(JSON.stringify({full_name:'a/b'}));
 }) as unknown as typeof fetch);
 const started=Date.now();
 expect(await adapters.verify('github','synthetic',['repo:a/1','repo:a/2','repo:a/3'])).toBe('owner');
 // 串行至少 360ms；并发约 120ms。
 expect(Date.now()-started).toBeLessThan(300);
});
