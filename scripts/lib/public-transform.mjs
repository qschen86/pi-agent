// 公开版（Homebrew）的两个纯转换：未发布应用的空桩、index.html 裁剪。
// 发行载荷构建（build-homebrew-payload）用它；不含任何个人信息，随公开源码包一起发布（需求 v3.123）。
import ts from 'typescript';
import { PUBLIC_SAMPLE_IDS } from './homebrew-resources.mjs';
import { omittedAssetPattern, omittedViews } from '../../apps/web/src/app-manifest.mjs';

const EDITION = 'homebrew';

/**
 * 独立版（Homebrew）的产物库：整份换成空目录桩——独立版不带小游戏，产物页显示空目录。
 * 名称 / 分类 / 概览 / 标签这类分类器要用的纯数据在 apps/web/src/artifact-products.ts，不在这里，
 * 否则任何一个公开模块 import artifacts.ts 就会在独立版构建时缺导出（v0.1.3 候选的真实故障）。
 */
export const ARTIFACTS_STUB = 'export const ARTIFACT_CSP = "default-src none"; export class ArtifactLibrary {catalog(){return {schema:1,categories:[],items:[] as Array<{id:string;name:string}>}}version(_id?:string){return null}versionManifest(_id?:string){return null}read(_id?:string,_rel?:string){return null}}';

/**
 * 独立版（Homebrew）的产物词表空桩：不携带维护者私有/未发布小游戏的名称、年级或地区标签。
 */
export const ARTIFACT_PRODUCTS_STUB = 'export interface ArtifactProduct { id: string; category: string; name: string; summary: string; tags: string[]; }\nexport const ARTIFACT_PRODUCTS: ArtifactProduct[] = [];\n';


/** 公开发行的示例白名单；源码导出和二进制载荷共用。 */
export { PUBLIC_SAMPLE_IDS };

/** 按 AST 裁剪登记，避免把私有描述留在生成文件里；对公开树重复执行保持幂等。 */
export function transformArtifactRegistry(source, path) {
  const ast = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const target = path.endsWith('artifact-products.ts') ? 'ARTIFACT_PRODUCTS' : 'SOURCES';
  let array;
  for (const statement of ast.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (declaration.name.getText(ast) === target && declaration.initializer && ts.isArrayLiteralExpression(declaration.initializer)) array = declaration.initializer;
    }
  }
  if (!array) throw Error(`公开产物登记点缺失：${path}`);
  const entries = array.elements.filter(element => {
    if (!ts.isObjectLiteralExpression(element)) return false;
    return element.properties.some(property => {
      if (ts.isPropertyAssignment(property) && property.name.getText(ast) === 'id') return PUBLIC_SAMPLE_IDS.includes(property.initializer.text);
      if (ts.isSpreadAssignment(property) && ts.isCallExpression(property.expression) && property.expression.expression.getText(ast) === 'product') return PUBLIC_SAMPLE_IDS.includes(property.expression.arguments[0]?.text);
      return false;
    });
  });
  if (entries.length !== PUBLIC_SAMPLE_IDS.length) throw Error(`公开示例登记不完整：${path}`);
  const output = source.slice(0, array.getStart(ast)) + '[\n' + entries.map(entry => entry.getText(ast)).join(',\n') + '\n]' + source.slice(array.end);
  return ts.createPrinter({ removeComments: true }).printFile(ts.createSourceFile(path, output, ts.ScriptTarget.Latest, true));
}

/** 发行时内联生成的运行样式，私有合同目录不进入包。公开树重建时 tokens 为空。 */
export function transformSampleAsset(relative, source, tokens = '') {
  if (relative === 'styles.css' && tokens) return tokens + '\n' + source;
  if (relative === 'index.html') return source.replace(/^[ \t]*<link\b[^>]*href=["']\.design\/design-tokens\.css["'][^>]*>\s*$/gm, '');
  return source;
}

export function genericSampleText(source) {
  return source;
}

/** 私有应用 / 公开版没带的应用的 TS 源文件：只留空桩，不带真实代码。 */
// Signatures used by shared code survive the public cut. No private implementation is emitted.
const classBodies = {
  CommunicationsStore: 'devices(): { enabled: boolean }[] { return [] }',
  GameCompanionError: 'declare message: string; declare code: string; declare status: 400;',
  GameCompanionService: 'async chat(..._args: unknown[]): Promise<never> { throw Error("Unavailable") }',
  OpenSourceRelease: `declare localJobs: () => Promise<object[]>; declare status: () => Promise<{
    plan: {id:string; version:string; changes:unknown[]; assessment:{features:{title:string; [k:string]:unknown}[]; [k:string]:unknown}; [k:string]:unknown} | null;
    job: {phase:string; startedAt:number; error?:string; approved:string[]; plan:{id:string;version:string}} | null
  }>; declare inspect: (refresh?: boolean, autostart?: boolean, repairId?: unknown) => Promise<unknown>; declare approve: (id:unknown, selected:unknown) => Promise<unknown>;
  declare cancel: (id:unknown) => Promise<unknown>; declare dismiss: this["cancel"]; declare retry: this["cancel"];`
};
const parameters = {
  mountBrowserSubscriptions: '..._args: unknown[]',
  registerCommunications: '_registry: unknown, _service: unknown',
  registerFootprints: '_registry: unknown, _service: unknown',

  probePort: '_env: unknown', loadProbeKey: '_dir: string', lanAppPort: '_env: unknown',
  mountFootprintRoutes: '..._args: unknown[]',
  mountCommunicationsRoutes: '_app: unknown, _store: unknown, _options: { reader(c: import("hono").Context): boolean; device(c: import("hono").Context): string | undefined }',
  mountLanNetworkRoute: '_app: unknown, _options: { canRead(c: import("hono").Context): boolean; key: unknown; port: unknown; appPort: unknown }'
};
export function stubExports(source, path = 'stub.ts') {
  const ast = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const names = [];
  const constants = [];
  for (const statement of ast.statements) if (statement.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) {
    if (ts.isClassDeclaration(statement) && statement.name) {
      const name = statement.name.text;
      let body = 'constructor(..._args: unknown[]){} ' + (classBodies[name] ?? '');
      names.push(`export class ${name} { ${body} }`);
    }
    else if (ts.isFunctionDeclaration(statement) && statement.name) {
      // An empty body still returns undefined. Keep that precise type instead of inferring void.
      names.push(`export function ${statement.name.text}(${parameters[statement.name.text] ?? ''}):undefined{}`);
    }
    else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) constants.push(`${declaration.name.text}=undefined`);
      }
    }
  }
  if (constants.length) names.push(`export const ${constants.join(',')};`);
  return names.map(entry => entry.replace(/\n[ \t]*/g, '')).join('\n');
}

/** 公开版的 index.html：去掉未发布应用的底栏按钮和静态资源引用（对已经裁剪过的文件是幂等的）。 */
export function transformIndexHtml(html) {
  const hiddenViews = omittedViews(EDITION), excluded = omittedAssetPattern(EDITION);
  let out = html.replace(/[ \t]*<button\b[^>]*data-view="([^"]+)"[\s\S]*?<\/button>/g, (all, view) => hiddenViews.includes(view) ? '' : all);
  out = out.split('\n').filter(line => { const asset = line.match(/(?:src|href)="\/([^"?]+\.(?:js|css))/)?.[1]; return !(asset && excluded.test(asset)); }).join('\n');
  return out;
}
