import {createRequire} from 'node:module';
import {mkdirSync,chmodSync} from 'node:fs';
import {dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import type {Connection,ConnectionPolicy,Grant,Execution,ApprovalRequest,AuditRecord} from './contracts.js';
import {ACTIVE_STATUSES,fillConnection} from './drivers/derive.js';
const {DatabaseSync}=createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
const TABLES=['connectors','connections','connection_policies','capabilities','grants','app_bindings','executions','approval_requests','subscriptions','sync_cursors','sync_events','audit_records'] as const;
type Table=typeof TABLES[number];
const SCHEMA_VERSION=3;
export class GatewayStore {
 readonly db:InstanceType<typeof DatabaseSync>;
 constructor(file:string){
  mkdirSync(dirname(file),{recursive:true,mode:0o700});this.db=new DatabaseSync(file);chmodSync(file,0o600);
  this.db.exec('PRAGMA busy_timeout=2000; PRAGMA journal_mode=DELETE;');
  const version=Number(this.db.prepare('PRAGMA user_version').get()?.user_version??0);
  if(version>SCHEMA_VERSION){this.db.close();throw new Error('Unsupported capability schema');}
  if(version===SCHEMA_VERSION&&this.hasCurrentColumns())return;
  this.db.exec('BEGIN IMMEDIATE');try{
   for(const table of TABLES)this.db.exec(`CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY, data TEXT NOT NULL)`);
   // v2 adds the connection mode (cli / mcp / api) and its source label; v1 rows were all plain tokens.
   if(version<2){
    const update=this.db.prepare('UPDATE connections SET data=? WHERE id=?');
    for(const row of this.db.prepare('SELECT data FROM connections').all() as {data:string}[]){
     const value=JSON.parse(row.data) as {id:string;mode?:string;source?:unknown};
     if(!value.mode)value.mode='api';if(!value.source)value.source={kind:'token',label:'访问令牌'};
     update.run(JSON.stringify(value),value.id);
    }
   }
   // v3 adds driverId / authId / resourceKey / custody and the 6-state status:
   // 旧行按「服务 + 连接方式 + 导入的 CLI」补出驱动，Auth 与资源键都由同一份规则派生。
   if(version<3)this.migrateToV3();
   this.db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS connections_resource_active ON connections(json_extract(data,'$.resourceKey')) WHERE json_extract(data,'$.status') IN (${ACTIVE_STATUSES.map(s=>`'${s}'`).join(',')})`);
   this.db.exec(`PRAGMA user_version=${SCHEMA_VERSION}; COMMIT`);
  }catch(e){this.db.exec('ROLLBACK');throw e;}
 }
 /** 旧库可能没有 resourceKey 列（v2 行），先补齐再建唯一索引。 */
 private hasCurrentColumns(){
  const row=this.db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='index' AND name='connections_resource_active'").get() as {n?:number}|undefined;
  return Number(row?.n??0)===1;
 }
 private migrateToV3(){
  const rows=this.db.prepare('SELECT data FROM connections').all() as {data:string}[];
  const update=this.db.prepare('UPDATE connections SET data=? WHERE id=?');
  const filled=rows.map(row=>fillConnection(JSON.parse(row.data) as Connection));
  // v2 的 invalid 合到「需要重新授权」：旧值只用于展示，从没被写过。
  for(const c of filled)if((c as {status:string}).status==='invalid')c.status='needs_reauth';
  // 同一资源键多条有效连接是旧版本留下的冲突：保留最近验证的一条，其余转成候选（不可发现、不可执行），
  // 交用户在设置页选择保留哪条——绝不自动合并，也不静默删除凭据。
  const kept=new Map<string,Connection>();
  for(const c of [...filled].sort((a,b)=>Date.parse(b.verifiedAt||'')-Date.parse(a.verifiedAt||''))){
   if(!(ACTIVE_STATUSES as readonly string[]).includes(c.status))continue;
   const owner=kept.get(c.resourceKey);
   if(!owner){kept.set(c.resourceKey,c);continue;}
   c.status='pending';c.pendingReason='duplicate_resource';c.pendingSince=new Date().toISOString();
  }
  for(const c of filled)update.run(JSON.stringify(c),c.id);
 }
 put<T extends {id:string}>(table:Table,value:T){this.db.prepare(`INSERT INTO ${table}(id,data) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data`).run(value.id,JSON.stringify(value));}
 get<T>(table:Table,id:string):T|undefined{const row=this.db.prepare(`SELECT data FROM ${table} WHERE id=?`).get(id);return row?JSON.parse(String(row.data)) as T:undefined;}
 list<T>(table:Table):T[]{return this.db.prepare(`SELECT data FROM ${table} ORDER BY rowid DESC LIMIT 5000`).all().map(row=>JSON.parse(String(row.data)) as T);}
 /** 切换连接要走「旧连接下线 + 候选上线」的原子提交，不能出现两条同时有效。 */
 transaction<T>(run:()=>T):T{this.db.exec('BEGIN IMMEDIATE');try{const value=run();this.db.exec('COMMIT');return value;}catch(e){this.db.exec('ROLLBACK');throw e;}}
 connection(id:string){return this.get<Connection>('connections',id);}
 connections(){return this.list<Connection>('connections');}
 /** 一条连接一条 policy，id 固定为 `policy:<connectionId>`，因此不需要扫描全表。 */
 policy(connectionId:string){return this.get<ConnectionPolicy>('connection_policies','policy:'+connectionId);}
 policies(){const rows=this.list<ConnectionPolicy>('connection_policies');return rows.sort((a,b)=>a.connectionId.localeCompare(b.connectionId));}
 grants(){return this.list<Grant>('grants');}
 execution(value:Execution){this.put('executions',value);}
 approval(value:ApprovalRequest){this.put('approval_requests',value);}
 audit(value:Omit<AuditRecord,'id'|'at'>){const row={...value,id:randomUUID(),at:new Date().toISOString()};this.put('audit_records',row);return row;}
 close(){this.db.close();}
}
