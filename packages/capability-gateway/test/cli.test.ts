import {it,expect,afterEach,vi} from 'vitest';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createRequire} from 'node:module';
import {CapabilityGateway,GatewayError,GatewayStore,FileVault,RestAdapters,CliCredentials,WorkspaceCli,type CloudflareCliTokens} from '../src/index.js';
const {DatabaseSync}=createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
const roots:string[]=[];const stores:GatewayStore[]=[];
afterEach(()=>{for(const s of stores.splice(0))s.close();for(const r of roots.splice(0))rmSync(r,{recursive:true,force:true});});
const cliToken='synthetic-cli-token-do-not-log';

function claim(){const root=mkdtempSync(join(tmpdir(),'capability-cli-'));roots.push(root);return root;}

function adapters(provider:'github'|'cloudflare'='github'){
 const fetcher=vi.fn(async(url:unknown)=>{
  const path=String(url);
  if(provider==='github'){
   if(path.endsWith('/user'))return new Response(JSON.stringify({login:'cli-owner'}));
   if(path.includes('/user/repos'))return new Response(JSON.stringify([{full_name:'owner/repo'},{full_name:'owner/other'}]));
   return new Response(JSON.stringify({name:'fixture'}));
  }
  if(path.endsWith('/user/tokens/verify'))return new Response(JSON.stringify({success:true,result:{id:'token-id',status:'active'}}));
  if(path.includes('/zones?'))return new Response(JSON.stringify({success:true,result:[{id:'a'.repeat(32)}]}));
  if(path.includes('/accounts?'))return new Response(JSON.stringify({success:true,result:[{id:'b'.repeat(32)}]}));
  return new Response(JSON.stringify({success:true,result:{name:'fixture'}}));
 });
 return {fetcher,rest:new RestAdapters(fetcher as unknown as typeof fetch)};
}

it('用已登录的 cf 建一个平台专属令牌：只读登录态、限定账号与区域、令牌进凭据库不下发',async()=>{
 const fake=fakeCf();
 const t=gatewayFor('cloudflare',new CliCredentials({run:async()=>({stdout:''}),home:claim()}),claim(),fake.cf);
 const connection=await t.gateway.connectCli({provider:'cloudflare',cli:'cf',resources:['zone:'+'a'.repeat(32),'account:'+'b'.repeat(32)]},'owner');
 expect(connection).toMatchObject({provider:'cloudflare',mode:'cli',cliName:'cf',source:{kind:'cli',label:'Cloudflare CLI'},status:'connected',expired:false,expiresAt:'2027-02-26T00:00:00.000Z'});
 expect(fake.created[0]).toMatchObject({accountId:'b'.repeat(32),zones:['a'.repeat(32)]});
 expect(fake.created[0].name).toContain('pi-agent');
 // 令牌只进凭据库，连接与审计都不带它，令牌 ID 也不下发浏览器。
 expect(JSON.stringify(t.gateway.connections())).not.toContain(cliToken);
 expect(JSON.stringify(t.gateway.connections())).not.toContain('cccccccc');
 expect(JSON.stringify(t.gateway.audits())).not.toContain(cliToken);
 expect(readFileSync(join(t.root,'db.sqlite')).includes(cliToken)).toBe(false);
 expect(t.store.connection(connection.id)?.cliTokenRef).toBe('c'.repeat(32));
});

it('刷新 cf 连接时换新令牌并撤销旧的，断开也撤令牌',async()=>{
 const fake=fakeCf({tokenId:'d'.repeat(32)});
 const t=gatewayFor('cloudflare',new CliCredentials({run:async()=>({stdout:''}),home:claim()}),claim(),fake.cf);
 const first=await t.gateway.connectCli({provider:'cloudflare',cli:'cf',resources:['zone:'+'a'.repeat(32),'account:'+'b'.repeat(32)]},'owner');
 const refreshed=await t.gateway.refreshCli(first.id,'owner');
 expect(refreshed.id).toBe(first.id);
 expect(fake.created).toHaveLength(2);
 expect(t.store.connection(first.id)?.cliTokenRef).toBe('d'.repeat(32));
 t.gateway.disconnect(first.id,'owner');
 await fake.settle();
 expect(fake.revoked).toEqual(['d'.repeat(32)]);
});

it('cf 不导出令牌：取凭据直接拒绝，建不了令牌时整次导入失败且不落库',async()=>{
 const cli=new CliCredentials({run:async()=>({stdout:JSON.stringify({authenticated:false})}),home:claim()});
 expect(await cli.probe('cf')).toMatchObject({detected:false,reason:'not-authorized'});
 await expect(cli.credential('cf')).rejects.toMatchObject({code:'CLI_TOKEN_UNAVAILABLE'});
 // 真实情况：cf 没登录时 create 会失败。平台不得落库半个连接。
 const t=gatewayFor('cloudflare',cli,claim(),{accountOf:async()=>'b'.repeat(32),listResources:async()=>[],create:async()=>{throw new GatewayError('CLI_NOT_SIGNED_IN');},revoke:async()=>{}} as unknown as CloudflareCliTokens);
 await expect(t.gateway.connectCli({provider:'cloudflare',cli:'cf',resources:['zone:'+'a'.repeat(32)]},'owner')).rejects.toMatchObject({code:'CLI_NOT_SIGNED_IN'});
 expect(t.gateway.connections()).toEqual([]);
});

it('已登录的 cf 只报登录状态与邮箱，不报令牌',async()=>{
 const run=vi.fn(async (file:string,args:string[])=>{expect(file).toBe('cf');expect(args).toEqual(['auth','whoami']);return {stdout:JSON.stringify({authenticated:true,email:'owner@example.com',authSource:'encrypted'})};});
 const cli=new CliCredentials({run,home:claim()});
 expect(await cli.probe('cf')).toMatchObject({cli:'cf',provider:'cloudflare',detected:true,account:'owner@example.com'});
});

/** Tests must never spawn a real CLI: the Google bridge is injected as "not installed". */
const absentWorkspace=()=>new WorkspaceCli({run:async()=>{throw Object.assign(new Error('spawn gwscli ENOENT'),{code:'ENOENT'});},ttlMs:0});
function gatewayFor(provider:'github'|'cloudflare',cli:CliCredentials,root=claim(),cf?:CloudflareCliTokens){
 const store=new GatewayStore(join(root,'db.sqlite'));stores.push(store);
 const {fetcher,rest}=adapters(provider);
 return {root,store,gateway:new CapabilityGateway(store,new FileVault(join(root,'vault')),rest,undefined,cli,cf,absentWorkspace()),fetcher};
}

/** cf 不能导出自己的登录令牌，平台代它建一个限定范围的令牌；这里用假 cf 验证协议。 */
function fakeCf(options:{expiresAt?:string;tokenId?:string}={}){
 const created:{accountId:string;zones:string[];name:string}[]=[];const revoked:string[]=[];
 const cf={
  accountOf:async(resources:string[])=>resources.map(value=>/^account:([a-f0-9]{32})$/.exec(value)?.[1]).find(Boolean)??'b'.repeat(32),
  listResources:async()=>['zone:'+'a'.repeat(32),'account:'+'b'.repeat(32)],
  create:async(input:{accountId:string;zones:string[];name:string})=>{created.push(input);return {token:cliToken,tokenId:options.tokenId??'c'.repeat(32),expiresAt:options.expiresAt??'2027-02-26T00:00:00.000Z'};},
  revoke:async(tokenId:string)=>{revoked.push(tokenId);}
 };
 return {cf:cf as unknown as CloudflareCliTokens,created,revoked,settle:()=>new Promise<void>(yes=>setTimeout(yes,0))};
}

it('imports an already-authorized gh login as a CLI connection without leaking the token',async()=>{
 const run=vi.fn(async (file:string,args:string[])=>{expect(file).toBe('gh');expect(args).toEqual(['auth','token','--hostname','github.com']);return {stdout:cliToken+'\n'};});
 const cli=new CliCredentials({run,home:claim()});
 const t=gatewayFor('github',cli);
 const connection=await t.gateway.connectCli({provider:'github',cli:'gh',resources:['repo:owner/repo']},'owner');
 expect(connection).toMatchObject({provider:'github',mode:'cli',cliName:'gh',source:{kind:'cli',label:'GitHub CLI'},status:'connected',account:'cli-owner',expired:false});
 expect((connection as {credentialRef?:string}).credentialRef).toBeUndefined();
 expect(JSON.stringify(t.gateway.connections())).not.toContain(cliToken);
 expect(readFileSync(join(t.root,'db.sqlite')).includes(cliToken)).toBe(false);
 expect(JSON.stringify(t.gateway.audits())).not.toContain(cliToken);
 expect(t.gateway.audits().map(x=>x.event)).toContain('connection.import');
 const status=await t.gateway.cliStatus();
 expect(status.find(x=>x.cli==='gh')).toMatchObject({detected:true,account:'cli-owner'});
 expect(JSON.stringify(status)).not.toContain(cliToken);
});

it('refuses a CLI that is not installed, not authorized, or paired with the wrong service',async()=>{
 const notInstalled=new CliCredentials({run:async()=>{throw Object.assign(new Error('spawn gh ENOENT'),{code:'ENOENT'});},home:claim()});
 await expect(gatewayFor('github',notInstalled).gateway.connectCli({provider:'github',cli:'gh',resources:['repo:a/b']},'owner')).rejects.toMatchObject({code:'CLI_NOT_INSTALLED'});
 const notAuthorized=new CliCredentials({run:async()=>({stdout:''}),home:claim()});
 await expect(gatewayFor('github',notAuthorized).gateway.connectCli({provider:'github',cli:'gh',resources:['repo:a/b']},'owner')).rejects.toMatchObject({code:'CLI_NOT_AUTHORIZED'});
 const ok=new CliCredentials({run:async()=>({stdout:cliToken}),home:claim()});
 await expect(gatewayFor('github',ok).gateway.connectCli({provider:'github',cli:'cf',resources:['repo:a/b']},'owner')).rejects.toMatchObject({code:'CLI_PROVIDER_MISMATCH'});
 await expect(gatewayFor('github',ok).gateway.connectCli({provider:'github',cli:'gh',resources:['repo:a/b'],token:cliToken},'owner')).rejects.toMatchObject({code:'INVALID_INPUT'});
});

it('an expired CLI connection denies search and invocation until refreshed',async()=>{
 const run=vi.fn(async()=>({stdout:cliToken}));
 const cli=new CliCredentials({run,home:claim()});
 const t=gatewayFor('github',cli);
 const connection=await t.gateway.connectCli({provider:'github',cli:'gh',resources:['repo:owner/repo']},'owner');
 t.store.put('connections',{...t.store.connection(connection.id)!,expiresAt:new Date(0).toISOString()});
 expect(t.gateway.connections()[0]).toMatchObject({expired:true});
 expect(t.gateway.search({sessionId:'s',turnId:'t'})).toEqual([]);
 await expect(t.gateway.invoke({sessionId:'s',turnId:'t'},{connectionId:connection.id,capabilityId:'github.repo.read',resource:'repo:owner/repo',input:{}})).rejects.toMatchObject({code:'CONNECTION_EXPIRED'});
});

it('lists what the credential can see so the user can narrow the resources',async()=>{
 const run=vi.fn(async()=>({stdout:cliToken}));
 const cli=new CliCredentials({run,home:claim()});
 const github=gatewayFor('github',cli);
 expect(await github.gateway.availableResources({cli:'gh'})).toEqual(['repo:owner/repo','repo:owner/other']);
 const cloudflare=gatewayFor('cloudflare',new CliCredentials({run:async()=>({stdout:''}),home:claim()}),claim());
 const t=gatewayFor('cloudflare',new CliCredentials({run:async()=>({stdout:''}),home:claim()}),claim(),fakeCf().cf);
 expect(await t.gateway.availableResources({cli:'cf'})).toEqual(['zone:'+'a'.repeat(32),'account:'+'b'.repeat(32)]);
 expect(cloudflare.gateway.services().map(x=>x.id)).toEqual(['github','cloudflare','google','aliyun','bing']);
});

it('migrates v1 rows to the api mode and stays idempotent',async()=>{
 const root=claim(),file=join(root,'db.sqlite');
 const db=new DatabaseSync(file);
 db.exec("CREATE TABLE connections (id TEXT PRIMARY KEY, data TEXT NOT NULL); PRAGMA user_version=1;");
 db.prepare('INSERT INTO connections(id,data) VALUES (?,?)').run('legacy',JSON.stringify({id:'legacy',provider:'github',label:'旧连接',account:'a',credentialRef:'00000000-0000-0000-0000-000000000000',resources:['repo:a/b'],status:'disconnected',verifiedAt:new Date(0).toISOString(),revision:1}));
 db.close();
 const store=new GatewayStore(file);stores.push(store);
 // v3 沿一条规则补出驱动、Auth 与资源键：旧行不需要人工改数据。
 expect(store.connection('legacy')).toMatchObject({mode:'api',source:{kind:'token',label:'访问令牌'},status:'disconnected',driverId:'manual-token',authId:'auth:manual-token:legacy',resourceKey:'github:a:default',custody:'vault'});
 store.close();stores.splice(stores.indexOf(store),1);
 const again=new GatewayStore(file);stores.push(again);
 expect(again.connection('legacy')).toMatchObject({mode:'api',driverId:'manual-token'});
 const newer=new DatabaseSync(file);const version=newer.prepare('PRAGMA user_version').get() as {user_version:number};newer.close();
 expect(version.user_version).toBe(3);
});

it('finds the CLI outside the GUI PATH and still runs it with a fixed argv, never a shell',async()=>{
 const home=claim(),bin=join(home,'bin');mkdirSync(bin,{recursive:true});
 const file=join(bin,'gh');
 writeFileSync(file,'#!/bin/sh\n[ "$1" = auth ] && [ "$2" = token ] || exit 9\necho '+cliToken+'\n',{mode:0o755});
 const cli=new CliCredentials({home,env:{PATH:bin}});
 expect(cli.resolveExecutable('gh')).toBe(file);
 const probe=await cli.probe('gh');
 expect(probe).toMatchObject({detected:true});
 expect((await cli.credential('gh')).token).toBe(cliToken);
 // 没有 PATH 命中时，按常见安装位置继续找（不会因为 GUI 进程 PATH 干净就误报未安装）。
 const local=join(home,'.local/bin');mkdirSync(local,{recursive:true});
 writeFileSync(join(local,'pi-test-cli'),'#!/bin/sh\nexit 0\n',{mode:0o755});
 expect(new CliCredentials({home,env:{PATH:'/nonexistent'}}).resolveExecutable('pi-test-cli')).toBe(join(local,'pi-test-cli'));
});

it('a CLI that answers with an error is not authorized, not silently trusted',async()=>{
 const home=claim(),bin=join(home,'bin');mkdirSync(bin,{recursive:true});
 writeFileSync(join(bin,'gh'),'#!/bin/sh\necho "no oauth token found for github.com" >&2\nexit 1\n',{mode:0o755});
 const cli=new CliCredentials({home,env:{PATH:bin}});
 expect(await cli.probe('gh')).toMatchObject({detected:false,reason:'not-authorized'});
 await expect(cli.credential('gh')).rejects.toMatchObject({code:'CLI_NOT_AUTHORIZED'});
});

it('平台自建的账号级令牌按账号端点核对，账号名称来自账号详情',async()=>{
 // 账号级令牌在 /user/tokens/verify 上永远返回 1000 Invalid API Token，只认账号端点。
 const fetcher=vi.fn(async (url:unknown)=>{
  const path=String(url);
  if(path.endsWith('/user/tokens/verify'))return new Response(JSON.stringify({success:false,errors:[{code:1000,message:'Invalid API Token'}],result:null}),{status:403});
  if(path.endsWith('/tokens/verify'))return new Response(JSON.stringify({success:true,result:{id:'d'.repeat(32),status:'active'}}));
  if(path.endsWith('/accounts/'+'b'.repeat(32)))return new Response(JSON.stringify({success:true,result:{id:'b'.repeat(32),name:"Example Owner's Account"}}));
  if(path.includes('/zones/'))return new Response(JSON.stringify({success:true,result:{id:'a'.repeat(32)}}));
  return new Response(JSON.stringify({success:false,result:null}),{status:404});
 });
 const rest=new RestAdapters(fetcher as unknown as typeof fetch);
 const fake=fakeCf();
 const t=gatewayFor('cloudflare',new CliCredentials({run:async()=>({stdout:''}),home:claim()}),claim(),fake.cf);
 (t.gateway as unknown as {adapters:RestAdapters}).adapters=rest;
 const connection=await (t.gateway as unknown as {connectCli:(raw:unknown,actor:string)=>Promise<unknown>}).connectCli({provider:'cloudflare',cli:'cf',resources:['account:'+'b'.repeat(32),'zone:'+'a'.repeat(32)]},'owner');
 expect(connection).toMatchObject({account:"Example Owner's Account",mode:'cli',cliName:'cf'});
});
