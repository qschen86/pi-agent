import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const api = call => async (path, method = 'GET', body) => {
    const response = await call(path, method, body);
    assert.ok(response.ok, `Core acceptance HTTP failure at ${path.split('?')[0]} (${response.status})`);
    return response.json();
};
export async function verifyLocalFlows(call) {
  const json = api(call);
  await json('/api/apps/notes', 'PUT', { enabled: true });
  const label = 'Release ' + randomUUID().slice(0, 12);
  const imported = await json('/api/notes/import', 'POST', { notes: [{ text: label, createdAt: '2026-01-01T00:00:00.000Z' }], classify: false });
  assert.ok(JSON.stringify(await json('/api/notes')).includes(label));
  await json('/api/notes/' + imported.ids[0], 'PATCH', { kind: 'todo', schedule: { start: '2030-01-15', allDay: true } });
  assert.ok(JSON.stringify(await json('/api/calendar/local?from=2030-01-01&to=2030-02-01')).includes(label));
  for (const path of ['/api/memory/public', '/api/artifacts', '/api/artifact-collections', '/api/runtime-settings', '/api/navigation', '/api/apps', '/api/rooms']) await json(path);
  const memoryIndex = await call('/api/memory/public/index');
  assert.ok(memoryIndex.ok && (await memoryIndex.text()).length > 10, 'Memory index unavailable');
  const categories = await json('/api/artifact-collections/categories', 'POST', { name: label });
  const category = categories.categories.find(item => item.name === label);
  assert.ok(category, 'Artifact category was not persisted');
  await json('/api/artifact-collections/categories/' + category.id, 'PATCH', { name: label + ' updated' });
  assert.ok(JSON.stringify(await json('/api/artifact-collections')).includes(label + ' updated'));
  const memory = await json('/api/memory/public');
  await json('/api/memory/public/settings', 'POST', { expectedVersion: memory.mutationVersion, injectEnabled: false });
  assert.equal((await json('/api/memory/public')).settings.injectEnabled, false);
  return { label, localFlows: true };
}

// Only synthetic content is sent to the model. Credentials stay in the isolated instance.
export async function verifyCoreFlows(call, workspace, { timeoutMs = 180_000 } = {}) {
  const local = await verifyLocalFlows(call), json = api(call);
  const profile = await json('/api/runtime-profiles/pi/probe', 'POST', {});
  assert.ok(['executable', 'connectable'].includes(profile.state), 'Pi is not executable');
  const model = profile.models.find(item => item.isDefault) ?? profile.models[0];
  assert.ok(model, 'No usable Pi model');
  const nonce = randomUUID(), file = 'release-acceptance-' + randomUUID() + '.txt';
  const created = await json('/api/runtime-sessions', 'POST', {
    idempotencyKey: 'acceptance_' + randomUUID(), runtimeKind: 'pi', workspace,
    title: 'Synthetic release acceptance', model: model.id, permissionMode: 'pi-ask', confirmedProfileVersion: profile.checkedAt,
    prompt: `Release verification in a disposable workspace. Use a file-writing tool to create ${file} in this workspace containing exactly ${nonce}. Then read that file with a tool and reply with its exact contents. Do not read anything else or use network tools.`,
  });
  const id = created.session?.platformSessionId;
  assert.ok(id, 'Session creation failed');
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const view = await json('/api/runtime-sessions/' + id);
    const turn = view.session.turns.at(-1);
    if (turn?.status === 'completed') break;
    assert.ok(!['failed', 'cancelled', 'interrupted', 'waiting-input'].includes(turn?.status), 'Model/tool task failed or needs approval');
    assert.ok(Date.now() < deadline, 'Model/tool task timed out');
    await delay(1000);
  }
  const messages = await json(`/api/runtime-sessions/${id}/messages?limit=200`);
  assert.ok(messages.events.some(event => event.kind === 'message' && event.role === 'assistant' && event.text?.includes(nonce)), 'No verified model response');
  assert.ok(messages.events.some(event => event.kind === 'tool' && event.tool?.status === 'completed'), 'No completed tool execution');
  assert.ok(existsSync(join(workspace, file)), 'Tool did not create the expected file');
  assert.ok(readFileSync(join(workspace, file), 'utf8').trim() === nonce, 'Tool result mismatch');
  return { ...local, coreFlows: true, modelTask: 'passed', toolTask: 'passed', coverage: ['Pi session and file tools', 'notes and todo calendar write', 'memory settings write', 'artifact category create and rename', 'settings read', 'navigation read', 'rooms read'] };
}
