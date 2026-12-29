// Run only in the isolated gate process. A clean instance has no model account or saved tasks.
import { createServer } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdirSync, writeFileSync } from 'node:fs';

const [payloadRoot, root] = process.argv.slice(2);
const { createCore } = await import(pathToFileURL(join(payloadRoot, 'bundle/core.mjs')));
for (const path of ['credentials', 'workspaces', 'data/apps']) mkdirSync(join(root, path), { recursive: true });
writeFileSync(join(root, 'credentials/admin.json'), '{}');
writeFileSync(join(root, 'installation.json'), JSON.stringify({ runtimeKind: 'pi', acceptance: {} }));
writeFileSync(join(root, 'data/.data-layout'), 'apps\n');
let core, origin;
const server = createServer(async (req, res) => {
  try {
    const response = await core.fetch(new Request(origin + req.url));
    res.writeHead(response.status);
    res.end(await response.text());
  } catch { res.writeHead(500); res.end(); }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const port = server.address().port;
origin = 'http://127.0.0.1:' + port;
try {
  core = await createCore({ payloadRoot, root, port });
  for (const path of ['/', '/settings.js']) {
    const response = await fetch(origin + path, { redirect: 'error' });
    const body = await response.text();
    if (!response.ok || !body.trim() || (path === '/' && !/<html/i.test(body))) throw Error('HTTP ' + path + ' ' + response.status);
  }
} finally { server.close(); await core?.close(); }
process.exit(0);
