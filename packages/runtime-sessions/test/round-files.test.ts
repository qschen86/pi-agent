import { describe, expect, it } from 'vitest';
import { deliverableReferences, readableFileName, roundFiles } from '../src/round-files.js';
import type { ProjectedEvent } from '../src/types.js';

const event = (seq: number, extra: Partial<ProjectedEvent>): ProjectedEvent => ({ key: `event-${seq}`, seq, kind: 'message', role: 'assistant', recordedAt: '', source: 'history', parserVersion: 'test', availability: 'recorded', ...extra });
const user = (seq: number, text: string) => event(seq, { role: 'user', text });

describe('轮次目录的文件名称', () => {
  it('链接文字优先，其次是同一行引用前面的说明，都没有就不给 label', () => {
    const refs = deliverableReferences([
      '- [改后 · 手机浅色](evidence/after-light.png)',
      '- **手机夜间**：`evidence/after-dark.png`（receiptId 1）',
      '我画了一版低保真示意图，先定结构，还不是高保真稿：`.ui-refinement-runs/ui-1/preview.html`',
      '![](docs/a/flow.png)'
    ].join('\n'));
    expect(refs.map(r => [r.path, r.label])).toEqual([
      ['evidence/after-light.png', '改后 · 手机浅色'],
      ['evidence/after-dark.png', '手机夜间'],
      ['.ui-refinement-runs/ui-1/preview.html', undefined],
      ['docs/a/flow.png', undefined]
    ]);
  });

  it('同一行有多个引用时，各自只取自己前面那段说明', () => {
    const refs = deliverableReferences('截图：手机 `/tmp/m.png`，PC `/tmp/p.png`');
    expect(refs.map(r => r.label)).toEqual(['手机', 'PC']);
    expect(deliverableReferences('- 手机：`/tmp/m.png`')[0]?.label).toBe('手机');
    // 「说明见」「保存在」是半句话，不当名字（留给文档标题）
    expect(deliverableReferences('说明见 `docs/x/README.md`')[0]?.label).toBeUndefined();
    expect(deliverableReferences('截图保存在 `/tmp/a.png`')[0]?.label).toBeUndefined();
  });

  it('链接文字只是文件名或路径时不当名字，退回同一行的说明', () => {
    const refs = deliverableReferences('方案稿：[preview.html](.ui-refinement-runs/ui-1/preview.html)');
    expect(refs[0]).toMatchObject({ path: '.ui-refinement-runs/ui-1/preview.html', label: '方案稿' });
  });

  it('兜底文件名去掉哈希、uuid 和随机串，带上一级目录', () => {
    expect(readableFileName('.platform-browser/rt-adae37cd2d114eef/26db892a-f5c2-4e4c-a5b2-f1bf9d180596.png')).toBe('platform-browser');
    expect(readableFileName('docs/requirements/round-dir/evidence/after-light-390.png')).toBe('evidence/after-light-390');
    expect(readableFileName('/tmp/report-1734501234567.pdf')).toBe('tmp/report');
    expect(readableFileName('卡片间距调整说明.md')).toBe('卡片间距调整说明');
  });

  it('代码块、远程链接和非可读类型不算', () => {
    const refs = deliverableReferences('```\nnode x.mjs --out /tmp/a.png\n```\nhttps://example.test/b.png `src/app.ts` `data/x.json` [日志](/tmp/run.log)');
    expect(refs).toEqual([]);
  });
});

describe('轮次目录按轮归档文件', () => {
  it('文件挂到之前最近的一轮，按消息先后排，同一轮同一文件只出现一次', () => {
    const events = [
      event(1, { text: '[开场前的图](/tmp/before.png)' }),
      user(2, '第一轮'),
      event(3, { text: '[改前 · 手机浅色](/tmp/a.png) 和 [说明](docs/x/notes.md)' }),
      event(4, { kind: 'tool', tool: { name: 'bash', input: 'open /tmp/tool.png', output: '/tmp/tool.png' } }),
      event(5, { text: '再看一次 /tmp/a.png' }),
      user(6, '第二轮 /tmp/user-upload.png'),
      event(7, { kind: 'notice', source: 'platform', text: '[pi-agent 自动部署通知] 已上线：abc1234' }),
      event(8, { text: '`/tmp/b.png`' }),
      event(9, { kind: 'image', image: { path: '/tmp/generated.png', status: 'completed' } }),
      event(10, { text: '[A](/tmp/a.png)' }),
      event(11, { text: '[子 Agent 的图](/tmp/sub.png)', subagent: 'helper' })
    ];
    const map = roundFiles(events, new Set(['event-2', 'event-6']));
    expect(map.get('event-2')?.map(f => [f.path, f.kind, f.label ?? null, f.seq])).toEqual([
      ['/tmp/a.png', 'image', '改前 · 手机浅色', 3],
      ['docs/x/notes.md', 'md', '说明', 3]
    ]);
    expect(map.get('event-6')?.map(f => f.path)).toEqual(['/tmp/b.png', '/tmp/generated.png', '/tmp/a.png']);
  });

  it('同一轮里后面的消息给文件写了名字，补上名字但位置不变', () => {
    const map = roundFiles([user(1, 'go'), event(2, { text: '`/tmp/x.png` `/tmp/y.png`' }), event(3, { text: '[终版](/tmp/x.png)' })], new Set(['event-1']));
    expect(map.get('event-1')?.map(f => [f.path, f.label ?? null])).toEqual([['/tmp/x.png', '终版'], ['/tmp/y.png', null]]);
  });

  it('相对路径带上同一条消息里写过的目录提示', () => {
    const map = roundFiles([user(1, 'go'), event(2, { text: '截图在 `docs/r/evidence/` 下：[浅色](light.png)' })], new Set(['event-1']));
    expect(map.get('event-1')?.[0]).toMatchObject({ path: 'light.png', hints: ['docs/r/evidence'] });
  });
});
