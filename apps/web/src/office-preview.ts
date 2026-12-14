import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import type { Context } from 'hono';
import { parse, type DefaultTreeAdapterMap } from 'parse5';

const run = promisify(execFile);
const MiB = 1024 * 1024;
const office = '/Applications/LibreOffice.app/Contents/MacOS/soffice';
// LibreOffice probes /private/tmp and creates its own local IPC socket there.
// The directory permission is literal, not recursive. Each job gets a fresh profile.
const profile = `(version 1)
(allow default)
(deny network-outbound (remote ip "*:*"))
(deny process-fork)
(deny file-write*)
(deny file-read-data (require-all
 (require-any (subpath "/Users") (subpath "/Volumes") (subpath "/private/tmp")
 (subpath "/private/var/folders") (subpath "/private/var/root") (subpath "/opt/homebrew/etc"))
 (require-not (subpath (param "DIR")))))
(allow file-read-data file-write* (subpath (param "DIR")) (literal "/dev/null"))
(allow file-write* (literal "/private/tmp"))
(allow file-write* file-read-data (regex #"^/private/tmp/OSL_PIPE_[0-9]+_SingleOfficeIPC_[a-f0-9]+$"))`;

// Only accept the two Office container signatures. No arbitrary input paths or filter names.
export function officeKind(name: string, bytes: Buffer) {
  const ext = extname(name).toLowerCase();
  if (!/^\.(doc|ppt|xls)x?$/.test(ext)) return;
  const signature = ext.endsWith('x') ? '504b0304' : 'd0cf11e0a1b11ae1';
  if (bytes.subarray(0, signature.length / 2).toString('hex') !== signature) return;
  return ext.startsWith('.xls') ? 'sheet' : ext.startsWith('.ppt') ? 'slides' : 'document';
}

type Sheet = { name: string; rows: string[][] };
type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];
function elements(root: Node, tags: string[]): Element[] {
  const found: Element[] = [], stack = [root];
  while (stack.length) {
    const node = stack.pop()!;
    if ('tagName' in node && tags.includes(node.tagName)) found.push(node);
    else if ('childNodes' in node) for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]!);
  }
  return found;
}
function plain(node: Node, depth = 0): string {
  if (depth > 64) throw Error('nesting');
  if ('value' in node) return node.value;
  if (node.nodeName === 'br') return '\n';
  if (['comment','style','script'].includes(node.nodeName)) return '';
  return 'childNodes' in node ? node.childNodes.map(n => plain(n, depth + 1)).join('') : '';
}

// Parse only local Calc output. Never hand generated HTML, links or formula markup to the browser.
export function parseCalc(html: string): Sheet[] {
  const sheets: Sheet[] = [];
  let name = '', budget = 100_000;
  for (const el of elements(parse(html), ['h1','h2','table'])) {
    if (el.tagName !== 'table') {
      name = plain(el).trim().replace(/^.*?:\s*/, '').replace(/^['"](.*)['"]$/, '$1');
      continue;
    }
    if (sheets.length >= 64) throw Error('sheets');
    const rows: string[][] = [], occupied: number[] = [];
    for (const tr of elements(el, ['tr'])) {
      const row: string[] = [];
      if (rows.length >= 10000) throw Error('rows');
      for (const td of elements(tr, ['td','th'])) {
        while ((occupied[row.length] ?? 0) > rows.length) row.push('');
        const span = (key: string) => Number(td.attrs.find(a => a.name === key)?.value ?? 1);
        const width = span('colspan'), height = span('rowspan');
        if (![width,height].every(n => Number.isSafeInteger(n) && n > 0) || row.length + width > 1024) throw Error('span');
        const text = plain(td).replace(/^\n|\n$/g,'');
        for (let i = 0; i < width; i++) {
          occupied[row.length] = rows.length + height;
          row.push(i ? '' : text);
        }
      }
      if ((budget -= row.length) < 0) throw Error('cells');
      rows.push(row);
    }
    sheets.push({ name: name || '工作表 ' + (sheets.length + 1), rows });
    name = '';
  }
  if (!sheets.length) throw Error('empty');
  return sheets;
}

async function isolated<T>(work: (dir: string, execute: (binary: string, args: string[]) => Promise<string>) => Promise<T>) {
  const dir = await mkdtemp('/private/tmp/heji-office-');
  try {
    return await work(dir, async (binary, args) => {
      const { stdout } = await run('/usr/bin/sandbox-exec', ['-D','DIR=' + dir,'-p',profile,binary,...args], {
        cwd: dir, env: { HOME: dir, TMPDIR: dir + '/', PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' },
        timeout: 30000, killSignal: 'SIGKILL', maxBuffer: MiB
      });
      return stdout;
    });
  } finally { await rm(dir, { recursive: true, force: true }); }
}
async function output(path: string, max: number) {
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = await fd.stat();
    if (!st.isFile() || !st.size || st.size > max) throw Error('size');
    return await fd.readFile();
  } finally { await fd.close(); }
}

async function convert(ext: string, bytes: Buffer, kind: NonNullable<ReturnType<typeof officeKind>>) {
  return isolated(async (dir, execute) => {
    const input = join(dir, 'source' + ext), user = join(dir, 'profile');
    await mkdir(join(user,'user'), { recursive:true });
    await writeFile(join(user,'user','registrymodifications.xcu'), `<oor:items xmlns:oor="http://openoffice.org/2001/registry">
<item oor:path="/org.openoffice.Office.Common/Security/Scripting">
<prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop>
<prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop>
</item></oor:items>`);
    await writeFile(input, bytes);
    const format = kind === 'sheet' ? 'html' : 'pdf';
    await execute(office, ['-env:UserInstallation=' + pathToFileURL(user).href,'--headless','--norestore','--nolockcheck',
      '--convert-to', format, '--outdir', dir, input]);
    const path = join(dir, 'source.' + format);
    const data = await output(path, format === 'html' ? 12 * MiB : 40 * MiB);
    if (kind === 'sheet') return { data:Buffer.from(JSON.stringify({ kind, sheets:parseCalc(data.toString('utf8')) })) };
    const info = await execute('/opt/homebrew/bin/pdfinfo', [path]);
    const pages = Number(/^Pages:\s+(\d+)/m.exec(info)?.[1]);
    if (!pages || pages > 500 || !data.subarray(0,5).equals(Buffer.from('%PDF-'))) throw Error('pages');
    return { data, pages };
  });
}

type Preview = { data: Buffer; pages?: number };
const cache = new Map<string,Preview & { timer: NodeJS.Timeout }>();
const pending = new Map<string,Promise<Preview>>();
let total = 0;

function evict(key: string) {
  const entry = cache.get(key);
  if (!entry) return;
  clearTimeout(entry.timer);
  total -= entry.data.length;
  cache.delete(key);
}

// Call only after reading the source through its normal authorization path.
async function cached(key: string, make: () => Promise<Preview>) {
  const hit = cache.get(key) ?? pending.get(key);
  if (hit) return hit;
  if (pending.size >= 3) throw Error('busy');
  const job = make();
  pending.set(key, job);
  try {
    const result = await job;
    const timer = setTimeout(() => evict(key), 300_000);
    timer.unref();
    cache.set(key,{ ...result, timer });
    total += result.data.length;
    while (cache.size > 64 || total > 80 * MiB) evict(cache.keys().next().value!);
    return result;
  } finally { pending.delete(key); }
}

export async function serveOffice(c:Context, name:string, bytes:Buffer) {
  const kind = officeKind(name,bytes), ext = extname(name).toLowerCase();
  const headers = {'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'};
  const page = c.req.query('page');
  if (!kind) return c.json({error:'文件格式不匹配'},415,headers);
  if (bytes.length > 25 * MiB) return c.json({error:'预览上限为 25 MB'},413,headers);
  if (page !== undefined && (kind === 'sheet' || !/^[1-9]\d{0,2}$/.test(page))) return c.json({error:'无效页码'},400,headers);
  const id = createHash('sha256').update(ext).update(bytes).digest('hex');
  if (c.req.query('version') && c.req.query('version') !== id) return c.json({error:'文件已更新，请重新打开'},409,headers);
  try {
    const { data, pages } = await cached(id,()=>convert(ext,bytes,kind));
    if (kind === 'sheet') return c.body(new Uint8Array(data),200,{...headers,'Content-Type':'application/json; charset=utf-8'});
    if (!pages) throw Error('pages');
    if (!page) return c.json({kind,pages,version:id},200,headers);
    if (Number(page)>pages) return c.json({error:'无效页码'},400,headers);
    const { data: png } = await cached(id+':'+page,()=>isolated(async (dir,execute)=>{
      await writeFile(join(dir,'doc.pdf'),data);
      await execute('/opt/homebrew/bin/pdftocairo',['-png','-singlefile','-scale-to','1800','-f',page,'-l',page,'doc.pdf','page']);
      return { data: await output(join(dir,'page.png'),16*MiB) };
    }));
    return c.body(new Uint8Array(png),200,{...headers,'Content-Type':'image/png'});
  } catch (e) {
    if (e instanceof Error && e.message === 'busy') return c.json({error:'预览繁忙，请稍后重试'},503,headers);
    return c.json({error:'暂时无法预览，请下载原文件查看',code:'OFFICE_PREVIEW_UNAVAILABLE'},422,headers);
  }
}
