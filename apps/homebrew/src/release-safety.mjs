import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

// Reviewed upstream declaration files contain documentation-only example credentials.
// Exact path AND bytes must match; dependency upgrades require a new review.
const reviewedDeclarations = {
  "node_modules/@aws-sdk/nested-clients/dist-types/submodules/sso-oidc/commands/CreateTokenCommand.d.ts": ["8fe8f076a7acd3ce108c090daff013c07dfe23fe89113408caa789f7c7fcedb5", "2ef32c49f5e3689932fa2b313f8104e074cb1dad9559c597f65a84b36b6bbcf6"],
  "node_modules/@aws-sdk/nested-clients/dist-types/submodules/sts/commands/AssumeRoleCommand.d.ts": ["3d7ab66995737862524d4d9d43da48e60a915fc673042f644dc24db5b0cd03fe", "774d4ad9be9ac63139ad5c27b6a44d6d3bc4c576a1c93cc611a52dff9bdcc98a"],
  "node_modules/@aws-sdk/nested-clients/dist-types/submodules/sts/commands/AssumeRoleWithWebIdentityCommand.d.ts": ["fcd637ca89b240cc3a7271fcffdbf58c33c87489d92348135d8147649f3bc0b7", "56ae343e9ea638b55ce9084aa6ebfc59195a44ab9e557092a400ac36a62952a4"],
  "node_modules/@types/node/http.d.ts": "ad50512520720d10294c629cb4e2df23891c3fcbeaca00fbfb9e6bbea65f3dd6",
  "node_modules/@types/node/https.d.ts": "2c2bdaa1d8ead9f68628d6d9d250e46ee8e81aa4898b4769a36956ae15e060fe",
  "node_modules/@types/node/url.d.ts": "9027194484de015bd82294dd0eba2253afaca834e314b514fdfe56623a877488"
};

// Findings deliberately contain locations and rule IDs only, never matched bytes.
const rules = [
  ['provider-token', /\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{24,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|npm_[A-Za-z0-9]{30,}|AIza[A-Za-z0-9_-]{35}|(?:AKIA|ASIA)[A-Z0-9]{16}|xox[baprs]-[A-Za-z0-9-]{20,})\b/g],
  ['private-key', /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----[\s\r\n]+[A-Za-z0-9+/=]{20,}/g],
  ['credential-url', /https?:\/\/[^\s/"']+:[^\s/@"']+@/g],
  ['assigned-secret', /["']?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|_authToken|password)["']?\s*[:=]\s*["']([A-Za-z0-9_+/.=-]{32,})["']/gi],
];
export const sensitivePath = /(?:^|\/)(?:\.env(?:\.[^/]*)?|\.npmrc|\.netrc|\.pypirc|credentials|\.aws|\.ssh|id_rsa|id_ed25519|auth\.json|service-account\.json|google-services\.json)(?:\/|$)|\.(?:pem|key|p12|pfx|keystore|jks|db|sqlite|sqlite3|jsonl|log)$/i;

export function scanSecrets(file, content) {
  // Decode escaped text too: bundlers and JSON may otherwise conceal token prefixes.
  const text = content.replace(/\\u([0-9a-f]{4})/gi, (_, n) => String.fromCharCode(parseInt(n, 16))).replace(/\\[nr]/g, '\n');
  const findings = [];
  for (const [rule, pattern] of rules) for (const match of text.matchAll(pattern)) {
    // Existing regression fixtures use these exact, deliberately invalid values.
    if (rule === 'assigned-secret' && match[1] === 'synthetic-key-not-a-real-credential') continue;
    if (rule === 'provider-token' && ['sk-' + 'proj-abcdefghijklmnopqrstuvwxyz123456', 'sk-' + 'ant-api03-abcdefghijklmnopqrstuvwx', 'ghp' + '_abcdefghijklmnopqrstuvwxyz0123'].includes(match[0])) continue;
    if (rule === 'credential-url' && ['https://' + 'user:pass@some.company.org/', 'https://' + 'user:pw@a.com'].some(url => text.slice(match.index).startsWith(url))) continue;
    findings.push({ file, line: text.slice(0, match.index).split('\n').length, rule });
  }
  return findings;
}

export function assertSafeTree(root, { skipDependencies = false } = {}) {
  const findings = [];
  let files = 0;
  const walk = (dir, prefix = '') => {
    for (const name of readdirSync(dir)) {
      const file = prefix + name;
      if (name === '.git' || skipDependencies && name === 'node_modules') continue;
      const path = join(dir, name), stat = lstatSync(path);
      if (stat.isSymbolicLink() || !stat.isDirectory() && !stat.isFile()) throw Error('发布内容包含链接或特殊文件');
      // Source code schemas and upstream dependency code are not instance data.
      const dependency = file.startsWith('node_modules/');
      const dependencyCode = dependency && (stat.isDirectory() && !/\.(?:db|sqlite|log)$/.test(file) || /\.[cm]?[jt]s$/.test(file));
      if (!dependencyCode && sensitivePath.test(file)) findings.push({ file, line: 0, rule: 'credential-or-user-data-file' });
      if (stat.isDirectory()) walk(path, file + '/');
      else {
        files++;
        const bytes = readFileSync(path);
        if ([reviewedDeclarations[file]].flat().includes(createHash('sha256').update(bytes).digest('hex'))) continue;
        // Scan printable material inside binaries/images too; a NUL byte must not hide a token.
        findings.push(...scanSecrets(file, bytes.toString('utf8')));
      }
    }
  };
  walk(root);
  if (findings.length) {
    // Paths themselves could be attacker-controlled. Do not print their contents.
    const error = new Error(`发布安全检查失败：${findings.length} 处命中（敏感值已隐藏）`);
    error.findings = findings.map(({ file, line, rule }) => ({ file: file.replace(/[\r\n]/g, '_').replace(/(?:sk-|github_pat_|npm_)[\w-]+/g, '[REDACTED]'), line, rule }));
    throw error;
  }
  return { status: 'passed', files };
}
