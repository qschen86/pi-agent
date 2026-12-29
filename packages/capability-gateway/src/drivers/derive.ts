/**
 * 驱动 / Auth / 资源键的派生规则。纯函数，store 迁移与网关共用同一份定义，
 * 避免迁移和运行时各算一套（那会让唯一索引和 authId 对不上）。
 */
import type {Auth,AuthCustody,Connection,DriverId,Provider,ServiceMode,CliName} from '../contracts.js';

/** 哪些驱动是平台持有凭据的。其余是 CLI 自持（delegated）或 CLI 本机配置（cli-profile）。 */
export const CUSTODY:Record<DriverId,AuthCustody>={
 'manual-token':'vault','gh-rest':'vault','cf-rest':'vault',gwscli:'delegated','aliyun-cli':'cli-profile','google-oauth':'vault','bing-key':'vault',
};
/**
 * 由「服务 + 连接方式 + 导入的 CLI」决定驱动。同一个服务可以有多条驱动，
 * 但一条连接只走一条：换驱动＝新建连接＋新 Auth（V2 §4）。
 */
export function driverIdOf(provider:Provider,mode:ServiceMode,cliName?:CliName):DriverId{
 // Google 两条驱动：委托型 gwscli 只读，平台 OAuth（api）才能产草稿与发信。
 if(provider==='google')return mode==='cli'||cliName==='gwscli'?'gwscli':'google-oauth';
 if(provider==='aliyun')return 'aliyun-cli';
 if(provider==='cloudflare')return 'cf-rest';
 if(provider==='bing')return 'bing-key';
 return cliName==='gh'?'gh-rest':'manual-token';
}
/** Auth 与连接 1:1：id 里带驱动与连接，所以结构上无法被另一条连接或另一个驱动复用。 */
export const authIdOf=(driverId:DriverId,connectionId:string)=>`auth:${driverId}:${connectionId}`;
/** 资源实例键：服务 + 账号 + 租户。阿里云用本地 CLI profile 区分租户，其余是单租户。 */
export const resourceKeyOf=(provider:Provider,account:string,tenant:string|undefined)=>`${provider}:${account}:${tenant||'default'}`;
/** 旧行（v2 及更早）补齐新字段；只在迁移与读取兜底时使用，不改变已有取值。 */
export function fillConnection<T extends Partial<Connection>&{id:string;provider:Provider;account:string}>(c:T):T&{driverId:DriverId;authId:string;resourceKey:string;custody:AuthCustody;status:NonNullable<Connection['status']>}{
 const driverId=c.driverId??driverIdOf(c.provider,c.mode??'api',c.cliName);
 return {
  ...c,
  driverId,
  authId:c.authId??authIdOf(driverId,c.id),
  resourceKey:c.resourceKey??resourceKeyOf(c.provider,c.account,c.cliProfile),
  custody:c.custody??CUSTODY[driverId],
  status:c.status??'connected',
 };
}
/** 同一资源键同时只允许这些状态各一条；pending/verifying 不占位，候选连接因此可以和旧连接并存。 */
export const ACTIVE_STATUSES=['connected','needs_reauth','refreshing'] as const;
/** 凭据视图：只描述凭据由谁保管、何时到期，不含任何秘密。 */
export const authOf=(c:Connection):Auth=>({id:c.authId,driverId:c.driverId,connectionId:c.id,custody:c.custody,...(c.credentialRef?{credentialRef:c.credentialRef}:{}),...(c.cliProfile?{cliProfile:c.cliProfile}:{}),...(c.cliTokenRef?{tokenRef:c.cliTokenRef}:{}),...(c.expiresAt?{expiresAt:c.expiresAt}:{}),...(c.oauthScopes?{scopes:[...c.oauthScopes]}:{})});
