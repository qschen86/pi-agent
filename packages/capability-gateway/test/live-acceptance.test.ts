/**
 * 真实账号验收（默认跳过）：CAPABILITY_LIVE=1 时用本机真实凭据跑
 * 「连接 → 换一种连接方式（候选切换）→ 撤销」，全部是只读调用，不写任何外部状态。
 * 数据库与凭据库都建在临时目录，绝不碰 ~/.pi-agent-gui 下的线上 gateway.sqlite。
 *
 * 用法：CAPABILITY_LIVE=1 HOME=/Users/<真实用户> npx vitest run packages/capability-gateway/test/live-acceptance.test.ts
 * 未登录（gh / aliyun profile 不可用）时对应用例跳过，不算通过。
 */
import {describe,expect,it,afterAll} from 'vitest';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {CapabilityGateway,GatewayError,GatewayStore,FileVault} from '../src/index.js';

const live=process.env['CAPABILITY_LIVE']==='1';
const cleanup:Array<()=>void>=[];
afterAll(()=>{for(const fn of cleanup.splice(0).reverse())fn();});

function fixture(){
 const root=mkdtempSync(join(tmpdir(),'capability-live-')),store=new GatewayStore(join(root,'db.sqlite'));
 // 真实适配器与真实 CLI 桥接：验收要打真实接口，不能注入 fake。
 const gateway=new CapabilityGateway(store,new FileVault(join(root,'vault')));
 cleanup.push(()=>{store.close();rmSync(root,{recursive:true,force:true});});
 return {gateway,store,root};
}

describe.skipIf(!live)('真实账号验收：GitHub CLI',()=>{
 it('连接（gh 导入）→ 候选切换到平台令牌 → 撤销，全程只读且不回显凭据',async()=>{
  const {gateway}=fixture();
  const status=await gateway.cliStatus() as {cli:string;detected:boolean;account?:string;reason?:string}[];
  const gh=status.find(x=>x.cli==='gh');
  expect(gh?.detected,`gh 未登录：${JSON.stringify(gh)}`).toBe(true);
  const account=String(gh!.account);
  const repos=await gateway.availableResources({cli:'gh'});
  expect(repos.length).toBeGreaterThan(0);
  expect(repos.every(r=>r.startsWith('repo:'))).toBe(true);
  const repo=repos[0]!;

  // 1. 连接：账号与资源验证通过，默认只读基线。
  const first=await gateway.connectCli({provider:'github',cli:'gh',resources:[repo]},'acceptance');
  expect(first).toMatchObject({provider:'github',status:'connected',driverId:'gh-rest',account,resourceKey:`github:${account}:default`});
  const readPolicy=gateway.policies().find(p=>p.connectionId===first.id)!;
  expect(readPolicy.allowedCapabilityIds).toContain('github.repo.read');
  expect(readPolicy.allowedCapabilityIds).not.toContain('github.pr.create');

  // 2. 真实只读调用：证明连接真的能打上游。
  gateway.grant({subject:'acceptance',connectionId:first.id,capabilities:['github.repo.read'],resources:[repo],approval:'AUTO'},'acceptance');
  const read=await gateway.invoke({sessionId:'acceptance',turnId:'t1'},{connectionId:first.id,capabilityId:'github.repo.read',resource:repo,input:{}});
  expect(read.result).toBeTruthy();
  expect(JSON.stringify(read)).not.toContain('gho_');

  // 3. 换一种连接方式：候选先不上线，旧连接继续可用，确认后才替换。
  const token=execFileSync('gh',['auth','token'],{encoding:'utf8'}).trim();
  const candidate=await gateway.startSwitch({connectionId:first.id,token},'acceptance');
  expect(candidate).toMatchObject({status:'pending',pendingReason:'awaiting_confirmation',driverId:'manual-token',replaces:first.id});
  expect(gateway.connections().find(c=>c.id===first.id)?.status).toBe('connected');
  const switched=gateway.confirmSwitch({candidateId:candidate.id},'acceptance');
  expect(switched).toMatchObject({id:candidate.id,status:'connected',driverId:'manual-token',custody:'vault',driver:{label:'访问令牌'}});
  const old=gateway.connections().find(c=>c.id===first.id)!;
  expect(old.status).toBe('disconnected');
  // 旧连接的 Grant 随切换一起撤销，新连接必须重新授权。
  await expect(gateway.invoke({sessionId:'acceptance',turnId:'t2'},{connectionId:first.id,capabilityId:'github.repo.read',resource:repo,input:{}})).rejects.toMatchObject({code:'POLICY_DENIED'});
  gateway.grant({subject:'acceptance',connectionId:switched.id,capabilities:['github.repo.read'],resources:[repo],approval:'AUTO'},'acceptance');
  const reseeded=await gateway.invoke({sessionId:'acceptance',turnId:'t3'},{connectionId:switched.id,capabilityId:'github.repo.read',resource:repo,input:{}});
  expect(reseeded.result).toBeTruthy();

  // 4. 详情不含凭据引用。
  const detail=gateway.detail(switched.id);
  expect(detail.connection).toMatchObject({driver:{id:'manual-token'},custodyLabel:'平台凭据库'});
  expect(JSON.stringify(detail)).not.toMatch(/credentialRef|gho_/);

  // 5. 撤销：断开后新调用立即被拒。
  gateway.disconnect(switched.id,'acceptance');
  expect(gateway.connections().find(c=>c.id===switched.id)?.status).toBe('disconnected');
  await expect(gateway.invoke({sessionId:'acceptance',turnId:'t4'},{connectionId:switched.id,capabilityId:'github.repo.read',resource:repo,input:{}})).rejects.toMatchObject({code:'POLICY_DENIED'});
  expect(gateway.audits().map(a=>a.event)).toEqual(expect.arrayContaining(['connection.import','connection.switch','connection.disconnect']));
 },120_000);
});

describe.skipIf(!live)('真实账号验收：阿里云 CLI',()=>{
 it('连接（本机 profile）→ 候选切换资源范围 → 撤销，账号身份取自云端',async()=>{
  const {gateway}=fixture();
  const status=await gateway.cliStatus() as {cli:string;detected:boolean;profiles?:{name:string;region?:string}[];reason?:string}[];
  const aliyun=status.find(x=>x.cli==='aliyun');
  const profile=aliyun?.profiles?.find(p=>p.name&&p.name!=='default');
  expect(profile,`aliyun 没有可用 profile：${JSON.stringify(aliyun)}`).toBeTruthy();
  const name=profile!.name;
  const resources=await gateway.availableResources({cli:'aliyun',profile:name});
  const region=resources.find(r=>r.startsWith('region:'));
  expect(region,`profile ${name} 拿不到任何地域：${JSON.stringify(resources)}`).toBeTruthy();

  // 1. 连接：账号由云端 GetCallerIdentity 决定，凭据仍在本机 CLI 配置里。
  const first=await gateway.connectCli({provider:'aliyun',cli:'aliyun',profile:name,resources:[region!]},'acceptance');
  expect(first).toMatchObject({provider:'aliyun',status:'connected',driverId:'aliyun-cli',custody:'cli-profile',cliProfile:name});
  expect(first.account).toMatch(/^\d{6,}$/);
  expect(JSON.stringify(first)).not.toMatch(/OAuth|MASKED|AccessKey/);

  // 2. 真实只读调用。
  gateway.grant({subject:'acceptance',connectionId:first.id,capabilities:['aliyun.region.read'],resources:[region!],approval:'AUTO'},'acceptance');
  const read=await gateway.invoke({sessionId:'acceptance',turnId:'t1'},{connectionId:first.id,capabilityId:'aliyun.region.read',resource:region!,input:{}});
  expect(JSON.stringify(read.result)).toContain('cn-');

  // 3. 候选切换：阿里云只有一个驱动，切换落在资源范围上（新增一个能看到的资源）。
  const extra=resources.find(r=>r!==region&&r.startsWith('region:'))??resources.find(r=>r!==region);
  const candidate=await gateway.startSwitch({connectionId:first.id,resources:extra?[region!,extra]:[region!]},'acceptance');
  expect(candidate).toMatchObject({status:'pending',driverId:'aliyun-cli'});
  expect(gateway.connections().find(c=>c.id===first.id)?.status).toBe('connected');
  const switched=gateway.confirmSwitch({candidateId:candidate.id},'acceptance');
  expect(switched.status).toBe('connected');
  expect(gateway.connections().find(c=>c.id===first.id)?.status).toBe('disconnected');
  expect(switched.resources).toEqual(extra?[region!,extra]:[region!]);

  // 4. 撤销。
  gateway.disconnect(switched.id,'acceptance');
  expect(gateway.connections().find(c=>c.id===switched.id)?.status).toBe('disconnected');
  await expect(gateway.invoke({sessionId:'acceptance',turnId:'t2'},{connectionId:switched.id,capabilityId:'aliyun.region.read',resource:region!,input:{}})).rejects.toBeInstanceOf(GatewayError);
 },180_000);
});
