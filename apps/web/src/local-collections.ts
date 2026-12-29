/** Session data adapters. Keep the stores owned by createWebApp, shared with the UI. */
import { randomUUID } from 'node:crypto';
import { GatewayError, text, type LocalCollection, type LocalDataRegistry } from '@pi-agent/capability-gateway';
import type { RuntimeSessionManager } from '@pi-agent/runtime-sessions';
import type { ConsoleService } from './console.js';
import type { ChallengeStore } from './challenge-store.js';
import type { ArtifactCollections } from './artifact-collections.js';
import type { RoomService } from './room-service.js';
import type { PipelineService } from './memory/public/pipeline/service.js';
import { resolveRecordSources } from './note-relation-service.js';

export const fields = (names: string) => (names ? names.split(' ') : []);
export function requireValue(condition: unknown): asserts condition {
  if (!condition) throw new GatewayError('INVALID_INPUT');
}
type Writer = NonNullable<NonNullable<LocalCollection['writes']>['update']>;
export function write(keys: string, run: Writer['run']): Writer {
  return { fields: fields(keys), run };
}

export function registerNotes(reg: LocalDataRegistry, svc: ConsoleService, runtime: RuntimeSessionManager) {
  const notes = () =>
    svc.notes.list().map((n) => ({
      ...n,
      kind: n.kind ?? 'todo',
      done: !!n.done,
      pinned: !!n.pinned,
      scheduled: !!(n.schedule || n.schedulePending),
      start: n.schedule?.start,
    }));
  for (const calendar of [false, true]) {
    const check = (id: string) => {
      const note = svc.notes.get(id);
      requireValue(note && (!calendar || note.schedule || note.schedulePending));
    };
    reg.register({
      app: calendar ? 'calendar' : 'notes',
      name: calendar ? 'events' : 'entries',
      sensitive: true,
      title: calendar ? '本地日历 日程 提醒' : '笔记 待办 日程 记录',
      fields: fields('id kind text createdAt updatedAt done doneAt pinned scheduled start schedule schedulePending'),
      rows: () => notes().filter((n) => !calendar || n.scheduled),
      help: 'kind 为 note 或 todo。日程用 schedule.start，缺起算日用 schedulePending。新增需唯一 idempotencyKey，来源由当前会话确定。删除日程会删除对应记录。',
      writes: {
        create: write('text kind pinned schedule schedulePending timeZone idempotencyKey', async (_, d, ctx) => {
          const binding = runtime.store.binding(ctx.sessionId);
          requireValue(binding && (!calendar || d.schedule || d.schedulePending));
          const key = text(d.idempotencyKey);
          const note = await svc.noteRelations.create(
            { ...d, idempotencyKey: key, sourceRefs: resolveRecordSources(binding, undefined) },
            {
              actor: { kind: 'runtime', scopeId: ctx.sessionId },
              channel: 'runtime',
              evidence: { ...ctx, toolCallId: key },
            }
          );
          return { id: note.id };
        }),
        update: write(
          'text kind pinned done schedule schedulePending timeZone categoryIds categoryVersion',
          (id, d) => {
            check(id);
            svc.updateNote(id, d);
          }
        ),
        delete: write('', (id) => {
          check(id);
          svc.deleteNote(id);
        }),
      },
    });
  }
  reg.register({
    app: 'notes',
    name: 'categories',
    title: '笔记 待办 日程分类',
    sensitive: true,
    fields: fields('id name parentId scope version'),
    rows: () => {
      const { version, categories } = svc.noteCategories.snapshot();
      return categories.map((c) => ({ ...c, version }));
    },
    writes: {
      create: write('primaryId primary secondary scope version', (_, d) => ({
        id: svc.noteCategories.create(d).createdCategoryId,
      })),
      update: write('name parentId version', (id, d) => {
        svc.noteCategories.manage(id, { ...d, action: 'update' });
      }),
      delete: write('version', (id, d) => {
        svc.noteCategories.manage(id, { ...d, action: 'delete' });
      }),
    },
  });
  reg.register({
    app: 'notes',
    name: 'iterations',
    title: '待办推荐 迭代任务',
    sensitive: true,
    fields: fields('id title summary status revision noteIds launchable'),
    rows: () => svc.noteIterations.snapshot().tasks,
    writes: {
      update: write('done', (id, d) => {
        svc.noteIterations.setDone(id, d.done, runtime.store.allBindings());
      }),
    },
  });
}

export function registerArtifacts(reg: LocalDataRegistry, store: ArtifactCollections) {
  reg.register({
    app: 'artifacts',
    name: 'categories',
    title: '产物分类 标签',
    fields: fields('id name parentId createdAt'),
    rows: () => store.list().categories,
    writes: {
      create: write('name parentId', (_, d) => {
        const { categories } = store.createCategory(d.name, d.parentId);
        return {
          id: categories.find((c) => c.name === String(d.name).trim() && (c.parentId ?? '') === (d.parentId ?? ''))?.id,
        };
      }),
      update: write('name', (id, d) => {
        store.renameCategory(id, d.name);
      }),
      delete: write('', (id) => {
        store.deleteCategory(id);
      }),
    },
  });
  reg.register({
    app: 'artifacts',
    name: 'items',
    title: '我的产物 收藏 文档 图片 视频',
    sensitive: true,
    fields: fields('id title kind categoryIds createdAt updatedAt sessionId'),
    rows: () => store.list().items.map((i) => ({ ...i, sessionId: i.source.sessionId })),
    help: '新增仅接受当前会话的 attachment 或 generated 来源，source 不传 sessionId。',
    writes: {
      create: write('title categoryIds source', (_, d, ctx) => {
        const source = d.source as Record<string, unknown>;
        requireValue(
          source && (source.type === 'attachment' || source.type === 'generated') && !('sessionId' in source)
        );
        const { item } = store.add({ ...d, source: { ...source, sessionId: ctx.sessionId } });
        return { id: item.id };
      }),
      update: write('title categoryIds', (id, d) => {
        store.update(id, d);
      }),
      delete: write('', (id) => {
        store.remove(id);
      }),
    },
  });
}

export function registerChallenge(reg: LocalDataRegistry, store: ChallengeStore) {
  const collections = [
    ['children', 'child', '小朋友', 'name emoji color', 'active'],
    ['goals', 'goal', '目标', 'title emoji period points bonus target photoRequired', 'active'],
    ['gifts', 'gift', '心愿 礼物', 'name emoji cost stock', 'active'],
    ['penalties', 'penalty', '惩罚任务', 'title emoji points photoRequired', 'active'],
    ['checkins', 'checkin', '打卡', 'goalId at photoId points note backfill', ''],
    ['penaltyLogs', 'penaltyLog', '扣分记录', 'penaltyId at photoId note', ''],
    ['redemptions', 'redemption', '兑换', 'giftId cost at note', ''],
  ] as const;
  for (const [key, entity, title, common, extra] of collections) {
    const create = (entity === 'child' || entity === 'gift' ? '' : 'childId ') + common;
    const operation = (verb: string, keys: string) =>
      write(keys, (id, d) => {
        const requestId = randomUUID();
        const result = store.applyOps([
          { ...d, id: requestId, type: entity + '.' + verb, ...(id ? { [entity + 'Id']: id } : {}) },
        ]).results[0];
        if (!result.ok) throw new GatewayError(result.code);
        return { id: id || requestId };
      });
    reg.register({
      app: 'challenge',
      name: key.toLowerCase(),
      title: '心愿挑战岛 ' + title,
      sensitive: true,
      fields: fields(
        'id ' +
          create +
          (extra ? ' ' + extra : '') +
          ' createdAt updatedAt dayKey weekKey' +
          (entity === 'penaltyLog'
            ? ' points title'
            : entity === 'checkin'
              ? ' bonus'
              : entity === 'redemption'
                ? ' giftName'
                : '')
      ),
      rows: () => store.snapshot().state[key],
      writes: {
        create: operation('add', create),
        ...(extra ? { update: operation('update', common + ' ' + extra) } : {}),
        delete: operation('remove', ''),
      },
    });
  }
}

export function registerRooms(reg: LocalDataRegistry, rooms: RoomService) {
  reg.register({
    app: 'rooms',
    name: 'rooms',
    title: '群聊 房间',
    sensitive: true,
    fields: fields('id title createdAt archived'),
    rows: () => rooms.list().map((r) => ({ ...r, id: r.roomId })),
    writes: {
      update: write('title', async (id, d, ctx) => {
        await rooms.rename(id, text(d.title), ctx.sessionId);
      }),
    },
  });
  reg.register({
    app: 'rooms',
    name: 'board',
    title: '群聊 共识板',
    sensitive: true,
    fields: fields('id roomId kind text state ownerMemberId done createdAt updatedAt'),
    rows: () => rooms.list().flatMap((r) => (r.board ?? []).map((item) => ({ ...item, roomId: r.roomId }))),
    help: 'kind 为 decided/open/owner，删除按驳回处理。',
    writes: {
      create: write('roomId kind text ownerMemberId', async (_, d, ctx) => {
        requireValue(d.kind === 'decided' || d.kind === 'open' || d.kind === 'owner');
        const item = await rooms.addBoardItem(
          text(d.roomId),
          { kind: d.kind, text: text(d.text, 2000), ownerMemberId: d.ownerMemberId ? text(d.ownerMemberId) : null },
          ctx.sessionId
        );
        return { id: item.id };
      }),
      update: write('roomId text done', async (id, d, ctx) => {
        requireValue(typeof d.text === 'string' || typeof d.done === 'boolean');
        await rooms.updateBoardItem(
          text(d.roomId),
          id,
          {
            ...(typeof d.text === 'string' ? { text: d.text } : {}),
            ...(typeof d.done === 'boolean' ? { done: d.done } : {}),
          },
          ctx.sessionId
        );
      }),
      delete: write('roomId', async (id, d, ctx) => {
        await rooms.updateBoardItem(text(d.roomId), id, { state: 'dismissed' }, ctx.sessionId);
      }),
    },
  });
}

export function registerMemory(reg: LocalDataRegistry, pipeline: PipelineService) {
  reg.register({
    app: 'memory',
    name: 'topics',
    title: '平台公共记忆 个人偏好 项目约定',
    sensitive: true,
    fields: fields('id topic statement project module domain tier asOf'),
    rows: () => pipeline.topics(),
    help: '仅在用户明确要求记忆时写入。新增需唯一 key。更改会影响后续会话注入，删除会退役关联依据。',
    writes: {
      create: write('key statement project', (_, d, ctx) => ({
        id: pipeline.addAlignedTopic({
          statement: text(d.statement, 400),
          project: d.project ? text(d.project) : null,
          key: 'session:' + ctx.sessionId + ':' + text(d.key),
          evidence: '会话授权 ' + ctx.sessionId + ' ' + ctx.turnId,
        }).topicId,
      })),
      update: write('statement', (id, d, ctx) => {
        pipeline.alignStatement(id, text(d.statement, 400), '会话授权 ' + ctx.sessionId);
      }),
      delete: write('', (id, _, ctx) => {
        pipeline.removeTopic(id, { note: '会话授权 ' + ctx.sessionId });
      }),
    },
  });
}
