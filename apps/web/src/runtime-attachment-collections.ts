import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GatewayError, LocalValidationError, text, type ExecutionContext, type LocalDataRegistry } from '@pi-agent/capability-gateway';
import { AttachmentError, extractUserContent, resolveFileSpec, type ImageAttachment, type RuntimeSessionManager } from '@pi-agent/runtime-sessions';
import { fields, write } from './local-collections.js';

type HistoryRuntime = Pick<RuntimeSessionManager, 'store' | 'attachments'>;
type Identity = Pick<ExecutionContext, 'sessionId' | 'turnId'>;

// rtSessionReference 的标题和工作目录可能含指令或其他会话 ID，仅保留链接里的来源 ID。
function normalizeSessionReferences(text: string) {
  return text.replace(/\[@(?:\\.|[^\\\]\n])*\]\(https?:\/\/[^\s)]+\/#\/rt\/(rt-[0-9a-f]{16})\)(?:（会话 ID：[^）\n]*）)?/g, '$1');
}

// 只认本轮用户直接提出的查找或复用请求。无法确定时由用户重述，不接受工具自报的授权。
function requestsHistory(text: string) {
  const request = text.replace(/^(?:rt-[0-9a-f]{16}[\s，,：:]*)+/, '').trim();
  const negative = /不要|不必|不许|不用|别(?!的)|禁止|不能|无需|不想|不准|勿|\b(?:not|never|don't)\b/i;
  const indirect = /[\n`]|为何|为什么|怎么|如何|是否|功能|实现|支持|示例|举例|翻译[「“"]|假如|如果|这句话|\b(?:example|how|why|if)\b/i;
  if (!request || negative.test(request) || indirect.test(request)) return false;
  const command = request.replace(/^(?:请|麻烦|帮我|给我|你|先|再|去|直接|继续|为我|替我|一下|\s)+/, '');
  const action = /^(?:(?:从|在|把|将).{1,90}?)?(?:搜|找|查|看|分析|总结|整理|对比|比较|汇总|处理|编辑|修改|翻译|解析|转换|参考|下载|调取|获取|列出|用|使用|复用|关联|导入|提取|读取|打开|挂到|加到|加入|移到|放到|带过来|拿过来|拿来|转过来)/;
  const english = /^(?:please )?(?:search|find|list|use|attach|link|retrieve|read|open|analy[sz]e|summari[sz]e|compare|download|reuse)\b/i;
  if (!action.test(command) && !english.test(command)) return false;

  const source = /(?:之前|以前|上次|曾经|过去|此前|原来|历史|旧|其他|别的|其它|归档|上个|上一个|跨)(?:的|我|那个|的那个)?(?:会话|对话|聊天|上传|发过|发的|附件|文件|原件|文档|图片|照片|截图|表格|幻灯片|报告|PDF|Word|Excel|PPT|CSV)/i;
  const englishSource = /\b(?:previous|past|earlier|archived|other|old)\s+(?:chats?|sessions?|conversations?|uploads?|attachments?|files?|documents?|images?|spreadsheets?|photos?|pdfs?)\b/i;
  const file = /附件|文件|原件|文档|图片|照片|截图|表格|幻灯片|PDF|Word|Excel|PPT|CSV|上传|发过|\b(?:attachments?|files?|images?|uploads?|documents?|spreadsheets?|photos?|pdfs?)\b/i;
  return (source.test(command) || englishSource.test(command) || /rt-[0-9a-f]{16}/.test(text)) && file.test(command);
}

function attachmentHistory(runtime: HistoryRuntime) {
  // 无需保存搜索结果。引用仅在本进程、本会话、本轮、同一来源与原件上有效。
  const key = randomBytes(32);
  function lookup(ctx: Identity, id?: string) {
    const { store, attachments } = runtime;
    const current = store.binding(ctx.sessionId);
    const turn = current?.turns.find(t => t.clientMessageId === ctx.turnId);
    const event = turn && store.events(ctx.sessionId).find(e => e.key === 'user:' + ctx.turnId);
    const origin = turn?.origin;
    const owner = origin?.actorId;
    const text = event && normalizeSessionReferences(extractUserContent(event, { requireVerified: true }));
    if (!current || current.archived || current.internal || current.role || current.roomRef || current.evaluation ||
        current.projectRef || current.comparisonRef || !turn || !['running', 'waiting-input'].includes(turn.status) ||
        !owner || owner === 'public' || owner.startsWith('la-') || !origin.verified || origin.channel !== 'web' ||
        origin.producer !== 'user.send' || !event || event.source !== 'platform' || event.turnNo !== turn.turnNo ||
        event.origin?.actorId !== owner || !text || !requestsHistory(text)) {
      throw new LocalValidationError('HISTORY_REQUEST_REQUIRED', '仅限用户本轮明确要求查找历史附件，例如“帮我找之前会话里的附件”。');
    }
    const requested = new Set(text.match(/rt-[0-9a-f]{16}/g));
    const sessions = id === undefined ? new Map(store.allBindings().map(s => [s.platformSessionId, s])) : undefined;
    const rows = attachments.ownedHistory(owner, ctx.sessionId, id).flatMap(({ attachment, sessionIds }) => {
      const source = sessionIds
        .filter(sessionId => !requested.size || requested.has(sessionId))
        .map(sessionId => sessions ? sessions.get(sessionId) : store.binding(sessionId))
        .find(s => s && !s.internal && !s.roomRef && !s.evaluation);
      if (!source) return [];
      const { attachmentId, originalName, mimeType, byteSize, kind = 'image' } = attachment;
      const sourceSessionId = source.platformSessionId;
      const historyRef = createHmac('sha256', key)
        .update(JSON.stringify([owner, ctx.sessionId, ctx.turnId, sourceSessionId, attachmentId, attachment.sha256]))
        .digest('base64url');
      return [{ attachmentId, originalName, mimeType, byteSize, kind, sourceSessionId, sourceTitle: source.title, historyRef }];
    });
    return { owner, rows };
  }
  function authorize(ctx: Identity, id: string, ref: string) {
    const { owner, rows } = lookup(ctx, id);
    const row = rows[0];
    if (!ref || !row || row.historyRef !== ref) throw new AttachmentError('历史附件引用无效，请在本轮重新查询', 403);
    return { owner, row };
  }
  return {
    list: (ctx: Identity) => lookup(ctx).rows,
    read(ctx: Identity, id: string, ref: string, accepts?: (item: Pick<ImageAttachment, 'byteSize' | 'mimeType'>) => boolean) {
      const { owner, row } = authorize(ctx, id, ref);
      if (accepts && !accepts(row)) throw new AttachmentError('该应用不支持此附件的类型或大小', 400);
      return runtime.attachments.read(id, owner);
    },
    bind(ctx: Identity, id: string, ref: string) {
      const { owner } = authorize(ctx, id, ref);
      // attach rechecks the original and its digest. Only this one attachment gets a durable reference.
      runtime.attachments.attach([id], owner, ctx.sessionId);
      return { id };
    },
  };
}

export type AttachmentHistory = ReturnType<typeof attachmentHistory>;

export function attachmentResult<T>(run: () => T): T {
  try { return run(); }
  catch (err) {
    if (!(err instanceof AttachmentError)) throw err;
    const code = err.status === 403 ? 'ATTACHMENT_FORBIDDEN' : err.status === 404 ? 'ATTACHMENT_NOT_FOUND'
      : err.status === 410 ? 'ATTACHMENT_EXPIRED_OR_UNAVAILABLE' : 'ATTACHMENT_INVALID';
    throw new GatewayError(code, err.message);
  }
}

// Copy verified bytes instead of hard-linking a writable runtime to the stored original.
function download(dir: string, file: ReturnType<HistoryRuntime['attachments']['read']>) {
  const { bytes, mimeType, originalName } = file;
  const ext = mimeType === 'image/jpeg' ? '.jpg' : mimeType === 'image/png' ? '.png' : mimeType === 'image/webp'
    ? '.webp' : resolveFileSpec(mimeType, originalName)?.ext;
  if (!ext) throw new GatewayError('ATTACHMENT_INVALID');
  const path = join(dir, randomUUID() + ext);
  writeFileSync(path, bytes, { mode: 0o400, flag: 'wx' });
  return { path, originalName, mimeType, byteSize: bytes.length };
}

export function registerRuntimeAttachments(reg: LocalDataRegistry, runtime: HistoryRuntime) {
  const history = attachmentHistory(runtime);
  const app = 'runtime-sessions';
  const metadata = 'attachmentId originalName mimeType byteSize kind';
  const selection = 'attachmentId historyRef';
  reg.register({
    app, name: 'history-attachments', title: '跨会话附件复用 历史附件 之前上传的文件 其他会话 图片 文档 表格 PDF', sensitive: true,
    fields: fields(metadata + ' sourceSessionId sourceTitle historyRef'),
    rows: history.list,
    download: {
      fields: fields(selection),
      run: (data, ctx, dir) => attachmentResult(() =>
        download(dir, history.read(ctx, text(data.attachmentId), text(data.historyRef)))),
    },
    help: '用户本轮明确要求查找或使用以前上传的附件时，用 q 搜文件名或会话标题，或 where.sourceSessionId 指定来源。仅同一登录身份，含归档。重名或不明确先确认。用 {op:"download",data:{attachmentId,historyRef}} 临时读取选中的原件，返回本轮只读副本路径，不改变会话权限。应用可直接接受 historyRef 时优先使用对应业务操作。需要后续继续使用才用 local.runtime-sessions.attachments 的 create。',
  });
  reg.register({
    app, name: 'attachments', title: '当前会话附件 读取文件 图片 文档 复用历史附件', approvalTitle: '将选中的历史附件加入当前会话',
    sensitive: true, fields: fields(metadata),
    rows: ctx => runtime.attachments.listSession(ctx.sessionId).map(a => ({ ...a, kind: a.kind ?? 'image' })),
    download: {
      fields: ['attachmentId'],
      run: (data, ctx, dir) => attachmentResult(() =>
        download(dir, runtime.attachments.read(text(data.attachmentId), '', false, ctx.sessionId))),
    },
    writes: {
      create: write(selection, (_, data, ctx) => attachmentResult(() =>
        history.bind(ctx, text(data.attachmentId), text(data.historyRef)))),
    },
    help: 'query 查询当前会话附件。{op:"download",data:{attachmentId}} 返回本轮只读副本路径。仅在用户要求保留附件供本会话后续使用时，用 create 在 data 同传本轮 history-attachments 结果的 attachmentId 与 historyRef，需写入授权。不会加入来源会话的其他文件，不代替目标应用的写入授权。',
  });
  return history;
}
