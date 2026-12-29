/**
 * Heji A2UI P1 host protocol contract, catalog schemas, atomic transaction reducer,
 * and action submission validator.
 *
 * Shared by Runtime publishing (`platform_ui` / legacy `render_compound`) and HTTP routes.
 */

export const A2UI_PROTOCOL_VERSION = '1.0';
export const COMPOUND_CATALOG = 'urn:heji:a2ui:compound:1';
export const BASIC_SAFE_CATALOG = 'urn:heji:a2ui:basic-safe:1';
export const CALC_CATALOG = 'urn:heji:a2ui:basic-safe:2';
export const DATA_CATALOG = 'urn:heji:a2ui:basic-safe:3';
const DATA_LIMITS = { maxPoints: 24, maxSlices: 6, maxRows: 40, maxColumns: 8, maxCellsPerSurface: 320 } as const;
const CALC_LIMITS = { maxDepth: 3, maxNodes: 64, maxArgs: 8 } as const;
export const SUPPORTED_CATALOG_IDS = [BASIC_SAFE_CATALOG, COMPOUND_CATALOG, CALC_CATALOG, DATA_CATALOG] as const;
export type SupportedCatalogId = (typeof SUPPORTED_CATALOG_IDS)[number];

export const A2UI_LIMITS = Object.freeze({
  maxNodes: 60,
  maxDepth: 5,
  maxTransactionBytes: 32_768,
  maxDataModelBytes: 32_768,
  maxActiveSurfaces: 16,
  maxMessagesPerTransaction: 20,
  maxTextLength: 4_000,
  maxOptions: 30,
  maxActionContextKeys: 32,
});

export const BASIC_SAFE_COMPONENTS = [
  'Column',
  'Row',
  'Card',
  'Divider',
  'Text',
  'TextField',
  'CheckBox',
  'ChoicePicker',
  'Slider',
  'DateTimeInput',
  'Button',
] as const;
export type BasicSafeComponentType = (typeof BASIC_SAFE_COMPONENTS)[number];

export const BANNED_COMPONENTS = ['Image', 'Video', 'AudioPlayer', 'Modal', 'openUrl', 'iframe', 'script'] as const;

const BASIC_SAFE_SET = new Set<string>(BASIC_SAFE_COMPONENTS);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SURFACE_ID_RE = /^[-\w]{1,64}$/;
const COMPONENT_ID_RE = /^[-\w.]{1,64}$/;
const ACTION_NAME_RE = /^[-\w.]{1,64}$/;
const CONTEXT_KEY_RE = /^[A-Za-z_][-\w]{0,63}$/;

export interface CompoundValues {
  principal: number;
  rate: number;
  years: number;
}

export interface CompoundSurface {
  surfaceId: string;
  values: CompoundValues;
}

export type A2uiBinding = { '@path': string };
export type A2uiBoundText = string | A2uiBinding;
export type A2uiPrimitive = string | number | boolean | null | string[];
export type A2uiBoundValue = A2uiPrimitive | A2uiBinding;

export interface A2uiOption {
  label: string;
  value: string;
}

export interface A2uiActionDef {
  name: string;
  context: Record<string, A2uiBoundValue>;
}

export interface A2uiComponent {
  id: string;
  component: string;
  [key: string]: unknown;
}

export type A2uiSurfaceStatus = 'active' | 'deleted';

export interface A2uiSurfaceState {
  surfaceId: string;
  catalogId: SupportedCatalogId;
  title?: string;
  revision: number;
  status: A2uiSurfaceStatus;
  deletedReason?: string;
  components: A2uiComponent[];
  dataModel: Record<string, unknown>;
  declaredActions: Record<string, A2uiActionDef>;
  lastChangedPaths: string[];
}

export interface A2uiTransactionResult {
  surfaceId: string;
  revision: number;
  status: A2uiSurfaceStatus;
  surface: A2uiSurfaceState;
  changedPaths: string[];
  messages: Record<string, unknown>[];
  source: string;
}

export class A2uiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: Record<string, unknown>;
  constructor(message: string, code = 'A2UI_INVALID', status = 400, details?: Record<string, unknown>) {
    super(message);
    this.name = 'A2uiError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

/* -------------------------------------------------------------------------- */
/* Helpers: plain object, JSON Pointer, prototype pollution guard              */
/* -------------------------------------------------------------------------- */

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertSafeKeys(obj: Record<string, unknown>, allowed?: readonly string[], label = '字段'): void {
  const allowSet = allowed ? new Set(allowed) : undefined;
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.has(key)) throw new A2uiError(`禁止使用非法键名 ${key}`, 'A2UI_FORBIDDEN_KEY');
    if (allowSet && !allowSet.has(key)) {
      throw new A2uiError(`${label}包含未声明的属性: ${key}`, 'A2UI_UNKNOWN_FIELD', 400, { field: key, allowed: [...allowSet] });
    }
  }
}

function assertSafeDataValue(value: unknown, depth = 0): void {
  if (depth > 8) throw new A2uiError('数据模型嵌套层级过深', 'A2UI_DATA_TOO_DEEP');
  if (value === null || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new A2uiError('数据模型不允许 NaN 或 Infinity', 'A2UI_INVALID_DATA');
    return;
  }
  if (typeof value === 'string') {
    if (value.length > A2UI_LIMITS.maxTextLength) throw new A2uiError('数据模型字符串超出长度上限', 'A2UI_DATA_TOO_LARGE');
    return;
  }
  if (Array.isArray(value)) {
    if (value.length > 200) throw new A2uiError('数据模型数组超出长度上限', 'A2UI_DATA_TOO_LARGE');
    for (const item of value) assertSafeDataValue(item, depth + 1);
    return;
  }
  if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(k)) throw new A2uiError(`数据模型禁止键名 ${k}`, 'A2UI_FORBIDDEN_KEY');
      assertSafeDataValue(v, depth + 1);
    }
    return;
  }
  throw new A2uiError('数据模型包含不支持的值类型', 'A2UI_INVALID_DATA');
}

export function parseJsonPointer(pointer: unknown): string[] {
  if (typeof pointer !== 'string' || !pointer.startsWith('/')) {
    throw new A2uiError('JSON Pointer 必须以 "/" 开头', 'A2UI_INVALID_POINTER');
  }
  if (pointer.length > 256) throw new A2uiError('JSON Pointer 过长', 'A2UI_INVALID_POINTER');
  if (pointer === '/') return [];
  const rawSegments = pointer.slice(1).split('/');
  if (rawSegments.length > 8) throw new A2uiError('JSON Pointer 层级过深', 'A2UI_INVALID_POINTER');
  const segments: string[] = [];
  for (const raw of rawSegments) {
    if (!raw) throw new A2uiError(`无效的 JSON Pointer: ${pointer}`, 'A2UI_INVALID_POINTER');
    const decoded = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (FORBIDDEN_KEYS.has(decoded)) throw new A2uiError(`JSON Pointer 禁止包含 ${decoded}`, 'A2UI_FORBIDDEN_KEY');
    segments.push(decoded);
  }
  return segments;
}

export function getJsonPointer(root: Record<string, unknown>, pointer: string): unknown {
  const segments = parseJsonPointer(pointer);
  let cur: unknown = root;
  for (const seg of segments) {
    if (Array.isArray(cur)) {
      const idx = /^\d+$/.test(seg) ? Number(seg) : -1;
      if (idx < 0 || idx >= cur.length) return undefined;
      cur = cur[idx];
    } else if (isPlainObject(cur)) {
      if (!Object.prototype.hasOwnProperty.call(cur, seg)) return undefined;
      cur = cur[seg];
    } else {
      return undefined;
    }
  }
  return cur;
}

export function setJsonPointer(root: Record<string, unknown>, pointer: string, value: unknown, hasValue: boolean): Record<string, unknown> {
  const segments = parseJsonPointer(pointer);
  if (segments.length === 0) {
    if (!hasValue) return {};
    if (!isPlainObject(value)) throw new A2uiError('根路径 "/" 的数据模型必须是对象', 'A2UI_INVALID_DATA');
    assertSafeDataValue(value);
    return structuredClone(value);
  }
  const cloned = structuredClone(root);
  let cur: unknown = cloned;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i]!;
    if (Array.isArray(cur)) {
      if (!/^\d+$/.test(seg)) throw new A2uiError(`数组路径段无效: ${seg}`, 'A2UI_INVALID_POINTER');
      const idx = Number(seg);
      if (idx < 0 || idx >= cur.length) throw new A2uiError(`数组索引越界: ${pointer}`, 'A2UI_INVALID_POINTER');
      cur = cur[idx];
    } else if (isPlainObject(cur)) {
      if (cur[seg] === undefined || cur[seg] === null) {
        if (!hasValue) return cloned;
        cur[seg] = {};
      }
      if (!isPlainObject(cur[seg]) && !Array.isArray(cur[seg])) {
        if (!hasValue) return cloned;
        throw new A2uiError(`路径中间节点不是对象或数组: ${pointer}`, 'A2UI_INVALID_POINTER');
      }
      cur = cur[seg];
    } else {
      throw new A2uiError(`路径中间节点不可遍历: ${pointer}`, 'A2UI_INVALID_POINTER');
    }
  }
  const last = segments[segments.length - 1]!;
  if (Array.isArray(cur)) {
    if (last === '-' && hasValue) {
      if (cur.length >= 200) throw new A2uiError('数据模型数组超出长度上限', 'A2UI_DATA_TOO_LARGE');
      assertSafeDataValue(value);
      cur.push(structuredClone(value));
      return cloned;
    }
    if (!/^\d+$/.test(last)) throw new A2uiError(`数组路径段无效: ${last}`, 'A2UI_INVALID_POINTER');
    const idx = Number(last);
    if (!hasValue) {
      if (idx >= 0 && idx < cur.length) cur.splice(idx, 1);
      return cloned;
    }
    if (idx < 0 || idx > cur.length || idx >= 200) throw new A2uiError(`数组索引越界: ${pointer}`, 'A2UI_INVALID_POINTER');
    assertSafeDataValue(value);
    cur[idx] = structuredClone(value);
    return cloned;
  }
  if (!isPlainObject(cur)) throw new A2uiError(`目标父节点不是对象: ${pointer}`, 'A2UI_INVALID_POINTER');
  if (!hasValue) {
    delete cur[last];
    return cloned;
  }
  assertSafeDataValue(value);
  cur[last] = structuredClone(value);
  return cloned;
}

function normalizeBinding(input: unknown, requireNonRoot = false): A2uiBinding | undefined {
  if (!isPlainObject(input)) return undefined;
  const keys = Object.keys(input);
  if (keys.length !== 1) return undefined;
  const key = keys[0]!;
  if (key !== '@path' && key !== 'path') return undefined;
  const rawPath = input[key];
  const segments = parseJsonPointer(rawPath);
  if (requireNonRoot && segments.length === 0) {
    throw new A2uiError('输入绑定路径不能指向根路径 "/"', 'A2UI_INVALID_POINTER');
  }
  return { '@path': rawPath as string };
}

function validateBoundText(input: unknown, fieldName: string): A2uiBoundText {
  if (typeof input === 'string') {
    if (input.length > A2UI_LIMITS.maxTextLength) throw new A2uiError(`${fieldName} 超出长度上限`, 'A2UI_TEXT_TOO_LONG');
    return input;
  }
  const binding = normalizeBinding(input, true);
  if (binding) return binding;
  throw new A2uiError(`${fieldName} 必须是纯文本或 { "@path": "/..." } 绑定`, 'A2UI_INVALID_FIELD');
}

function validateBoundValue(input: unknown, fieldName: string): A2uiBoundValue {
  const binding = normalizeBinding(input, true);
  if (binding) return binding;
  if (input === null || typeof input === 'boolean') return input;
  if (typeof input === 'number' && Number.isFinite(input)) return input;
  if (typeof input === 'string' && input.length <= A2UI_LIMITS.maxTextLength) return input;
  if (Array.isArray(input) && input.length <= A2UI_LIMITS.maxOptions && input.every(v => typeof v === 'string' && v.length <= 200)) {
    return [...input];
  }
  throw new A2uiError(`${fieldName} 必须是字面量或 { "@path": "/..." } 绑定`, 'A2UI_INVALID_FIELD');
}

function validateOptionalString(input: unknown, fieldName: string, maxLen = 400): string | undefined {
  if (input === undefined) return undefined;
  if (typeof input !== 'string' || input.length > maxLen) {
    throw new A2uiError(`${fieldName} 必须是长度不超过 ${maxLen} 的字符串`, 'A2UI_INVALID_FIELD');
  }
  return input;
}

function validateOptionalBoolean(input: unknown, fieldName: string): boolean | undefined {
  if (input === undefined) return undefined;
  if (typeof input !== 'boolean') throw new A2uiError(`${fieldName} 必须是布尔值`, 'A2UI_INVALID_FIELD');
  return input;
}

function validateOptionalNumber(input: unknown, fieldName: string): number | undefined {
  if (input === undefined) return undefined;
  if (typeof input !== 'number' || !Number.isFinite(input)) throw new A2uiError(`${fieldName} 必须是有限数字`, 'A2UI_INVALID_FIELD');
  return input;
}

function validateIdList(input: unknown, fieldName: string): string[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > A2UI_LIMITS.maxNodes) {
    throw new A2uiError(`${fieldName} 必须是非空组件 ID 数组`, 'A2UI_INVALID_FIELD');
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of input) {
    if (typeof item !== 'string' || !COMPONENT_ID_RE.test(item)) {
      throw new A2uiError(`${fieldName} 包含无效组件 ID`, 'A2UI_INVALID_FIELD');
    }
    if (seen.has(item)) throw new A2uiError(`${fieldName} 包含重复子组件 ID: ${item}`, 'A2UI_DUPLICATE_CHILD');
    seen.add(item);
    out.push(item);
  }
  return out;
}

function validateActionDef(input: unknown): A2uiActionDef {
  if (!isPlainObject(input)) throw new A2uiError('Button.action 必须是对象', 'A2UI_INVALID_ACTION');
  assertSafeKeys(input, ['name', 'context'], 'Button.action');
  if (typeof input['name'] !== 'string' || !ACTION_NAME_RE.test(input['name'])) {
    throw new A2uiError('Button.action.name 格式无效', 'A2UI_INVALID_ACTION');
  }
  const context: Record<string, A2uiBoundValue> = {};
  const rawCtx = input['context'];
  if (rawCtx !== undefined) {
    if (Array.isArray(rawCtx)) {
      if (rawCtx.length > A2UI_LIMITS.maxActionContextKeys) throw new A2uiError('action.context 字段过多', 'A2UI_INVALID_ACTION');
      for (const entry of rawCtx) {
        if (!isPlainObject(entry)) throw new A2uiError('action.context 数组项必须是 { key, value }', 'A2UI_INVALID_ACTION');
        assertSafeKeys(entry, ['key', 'value'], 'action.context[]');
        const k = entry['key'];
        if (typeof k !== 'string' || !CONTEXT_KEY_RE.test(k) || FORBIDDEN_KEYS.has(k)) {
          throw new A2uiError(`action.context 字段名无效: ${String(k)}`, 'A2UI_INVALID_ACTION');
        }
        if (Object.prototype.hasOwnProperty.call(context, k)) {
          throw new A2uiError(`action.context 字段名重复: ${k}`, 'A2UI_INVALID_ACTION');
        }
        context[k] = validateBoundValue(entry['value'], `action.context.${k}`);
      }
    } else if (isPlainObject(rawCtx)) {
      const keys = Object.keys(rawCtx);
      if (keys.length > A2UI_LIMITS.maxActionContextKeys) throw new A2uiError('action.context 字段过多', 'A2UI_INVALID_ACTION');
      for (const k of keys) {
        if (!CONTEXT_KEY_RE.test(k) || FORBIDDEN_KEYS.has(k)) {
          throw new A2uiError(`action.context 字段名无效: ${k}`, 'A2UI_INVALID_ACTION');
        }
        context[k] = validateBoundValue(rawCtx[k], `action.context.${k}`);
      }
    } else {
      throw new A2uiError('Button.action.context 必须是对象或 { key, value }[] 数组', 'A2UI_INVALID_ACTION');
    }
  }
  return { name: input['name'], context };
}

/* -------------------------------------------------------------------------- */
/* Component validation (basic-safe:1)                                        */
/* -------------------------------------------------------------------------- */

type NumericSpec = number | A2uiBinding | Calculation;
type Calculation = { '@calc': { op: 'add' | 'sub' | 'mul'; args: NumericSpec[] } };

function invalidCalc(message: string): never {
  throw new A2uiError(message, 'A2UI_INVALID_CALC');
}

// v3 additionally allows integer constants. No source strings or writable results.
function parseCalculation(raw: Record<string, unknown>, constants: boolean, depth = 1): Calculation {
  assertSafeKeys(raw, ['@calc'], 'Text.text');
  const expr = raw['@calc'];
  if (!isPlainObject(expr) || depth > CALC_LIMITS.maxDepth) invalidCalc('计算格式无效或嵌套过深');
  assertSafeKeys(expr, ['op', 'args'], '@calc');
  const { op, args } = expr;
  if (op !== 'add' && op !== 'sub' && op !== 'mul') invalidCalc('仅支持 add、sub、mul');
  if (!Array.isArray(args) || args.length < 2 || args.length > CALC_LIMITS.maxArgs || (op === 'sub' && args.length !== 2)) {
    invalidCalc('计算需要 2 至 8 个参数，减法只接受 2 个');
  }
  const parsed = args.map(arg => {
    if (constants && Number.isSafeInteger(arg)) return arg as number;
    const binding = normalizeBinding(arg, true);
    if (binding) return binding;
    if (!isPlainObject(arg)) invalidCalc('参数必须绑定数字输入或嵌套计算');
    return parseCalculation(arg, constants, depth + 1);
  });
  return { '@calc': { op, args: parsed } };
}

type DataRow = { key?: number | string; cells: (string | NumericSpec)[] };

function dataLabel(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 120) invalidCalc('名称须为 1 到 120 字符的文字');
  return value;
}

function dataNumber(value: unknown): NumericSpec {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  if (!isPlainObject(value)) invalidCalc('数据必须为安全整数、数字绑定或计算式');
  return normalizeBinding(value, true) ?? parseCalculation(value, true);
}

function validateDataComponent(raw: Record<string, unknown>, id: string, component: 'Chart' | 'Table'): A2uiComponent {
  const label = dataLabel(raw['label']);
  if (component === 'Chart') {
    assertSafeKeys(raw, ['id', 'component', 'label', 'variant', 'points'], component);
    const { variant, points } = raw;
    if (variant !== 'bar' && variant !== 'line' && variant !== 'pie') invalidCalc('Chart.variant 仅支持 bar、line、pie');
    const limit = variant === 'pie' ? DATA_LIMITS.maxSlices : DATA_LIMITS.maxPoints;
    if (!Array.isArray(points) || !points.length || points.length > limit) invalidCalc('图表数据点数量无效');
    return { id, component, label, variant, points: points.map(point => {
      if (!isPlainObject(point)) invalidCalc('图表数据点无效');
      assertSafeKeys(point, ['label', 'value'], 'Chart.points');
      const value = dataNumber(point['value']);
      if (variant === 'pie' && typeof value === 'number' && value < 0) invalidCalc('饼图不能有负数');
      return { label: dataLabel(point['label']), value };
    }) };
  }
  assertSafeKeys(raw, ['id', 'component', 'label', 'columns', 'rows', 'value'], component);
  const { columns, rows } = raw;
  if (!Array.isArray(columns) || !columns.length || columns.length > DATA_LIMITS.maxColumns ||
      !Array.isArray(rows) || !rows.length || rows.length > DATA_LIMITS.maxRows) invalidCalc('表格行列数无效');
  const value = normalizeBinding(raw['value'], true);
  if (raw['value'] !== undefined && !value) invalidCalc('Table.value 必须绑定选中行');
  const keys = new Set<string | number>();
  const types = new Map<number, boolean>();
  const parsed = rows.map((row): DataRow => {
    if (!isPlainObject(row)) invalidCalc('表格行无效');
    assertSafeKeys(row, value ? ['key', 'cells'] : ['cells'], 'Table.rows');
    const { key, cells } = row;
    if (!Array.isArray(cells) || cells.length !== columns.length) invalidCalc('表格行与列数不一致');
    const result: DataRow = { cells: cells.map((cell, i) => {
      const text = typeof cell === 'string';
      if (types.has(i) && types.get(i) !== text) invalidCalc('同列数据类型须一致');
      types.set(i, text);
      return text ? dataLabel(cell) : dataNumber(cell);
    }) };
    if (value) {
      const k = typeof key === 'number' && Number.isSafeInteger(key) ? key : dataLabel(key);
      if (keys.has(k) || (keys.size && typeof keys.values().next().value !== typeof k)) invalidCalc('行键必须唯一且同类型');
      keys.add(k);
      result.key = k;
    }
    return result;
  });
  return { id, component, label, columns: columns.map(dataLabel), rows: parsed, ...(value ? { value } : {}) };
}

function numericInput(node: A2uiComponent): boolean {
  return (node.component === 'Table' && typeof (node['rows'] as DataRow[])[0]?.key === 'number') ||
    node.component === 'Slider' || (node.component === 'TextField' && node['variant'] === 'number');
}

// Recheck the merged graph, including expressions kept from earlier transactions.
function validateCalculations(nodes: Map<string, A2uiComponent>, reachable: ReadonlyMap<string, unknown>) {
  const inputs = new Map<string, A2uiComponent>();
  for (const node of nodes.values()) {
    if (node.component === 'Button' && node['child'] && nodes.get(String(node['child']))?.component !== 'Text') {
      invalidCalc('按钮子组件只能为文字');
    }
    const path = normalizeBinding(node['value'], true)?.['@path'];
    if (!path) continue;
    if (/~(?![01])|\/0\d+(?:\/|$)/.test(path)) invalidCalc('输入路径必须使用规范写法');
    for (const other of inputs.keys()) {
      if (other === path || other.startsWith(path + '/') || path.startsWith(other + '/')) invalidCalc('输入路径存在歧义');
    }
    if (numericInput(node) && ['min', 'max', 'step'].some(k => node[k] !== undefined && !Number.isSafeInteger(node[k]))) {
      invalidCalc('数字范围和步长必须是安全整数');
    }
    inputs.set(path, node);
  }
  let count = 0;
  let cells = 0;
  function visit(arg: NumericSpec) {
    if (++count > CALC_LIMITS.maxNodes) invalidCalc('单卡计算节点过多');
    if (typeof arg === 'number') return;
    if ('@calc' in arg) return arg['@calc'].args.forEach(visit);
    const input = inputs.get(arg['@path']);
    if (!input || !reachable.has(input.id) || !numericInput(input)) invalidCalc('计算只能引用当前卡片中的数字输入');
  }
  for (const node of nodes.values()) {
    if (node.component === 'Chart') {
      for (const point of node['points'] as { value: NumericSpec }[]) {
        cells++;
        if (typeof point.value !== 'number') visit(point.value);
      }
    }
    if (node.component === 'Table') {
      for (const row of node['rows'] as DataRow[]) {
        cells += row.cells.length;
        for (const cell of row.cells) if (typeof cell === 'object') visit(cell);
      }
    }
    if (cells > DATA_LIMITS.maxCellsPerSurface) invalidCalc('单卡数据点和单元格过多');
    const text = node['text'];
    if (node.component === 'Text' && isPlainObject(text) && '@calc' in text) visit(text as Calculation);
    if (node.component === 'Button' && reachable.has(node.id)) {
      const action = node['action'] as A2uiActionDef;
      for (const value of Object.values(action.context)) {
        const binding = normalizeBinding(value, true);
        if (binding && !reachable.has(inputs.get(binding['@path'])?.id ?? '')) invalidCalc('提交绑定只能引用当前卡片中的输入');
      }
    }
  }
}

function validateBasicSafeComponent(raw: unknown, catalog: SupportedCatalogId): A2uiComponent {
  if (!isPlainObject(raw)) throw new A2uiError('组件定义必须是对象', 'A2UI_INVALID_COMPONENT');
  const id = raw['id'];
  const component = raw['component'];
  if (typeof id !== 'string' || !COMPONENT_ID_RE.test(id)) {
    throw new A2uiError(`无效的组件 id: ${String(id)}`, 'A2UI_INVALID_COMPONENT');
  }
  if (typeof component !== 'string') {
    throw new A2uiError(`组件 ${id} 缺少 component 类型`, 'A2UI_INVALID_COMPONENT');
  }
  if (catalog === DATA_CATALOG && (component === 'Chart' || component === 'Table')) {
    return validateDataComponent(raw, id, component);
  }
  if (!BASIC_SAFE_SET.has(component)) {
    const allowed = catalog === DATA_CATALOG ? [...BASIC_SAFE_COMPONENTS, 'Chart', 'Table'] : BASIC_SAFE_COMPONENTS;
    const banned = (BANNED_COMPONENTS as readonly string[]).includes(component);
    throw new A2uiError(
      banned
        ? `组件 ${component} 已被安全策略封禁；仅允许：${allowed.join(', ')}`
        : `不支持的组件 ${component}；仅允许：${allowed.join(', ')}`,
      banned ? 'A2UI_BANNED_COMPONENT' : 'A2UI_UNKNOWN_COMPONENT',
      400,
      { component, allowedComponents: [...allowed] }
    );
  }

  switch (component as BasicSafeComponentType) {
    case 'Column': {
      assertSafeKeys(raw, ['id', 'component', 'children', 'gap', 'align'], 'Column');
      const children = validateIdList(raw['children'], `Column(${id}).children`);
      const gap = raw['gap'];
      if (gap !== undefined && !['sm', 'md', 'lg'].includes(String(gap))) throw new A2uiError('Column.gap 仅支持 sm/md/lg', 'A2UI_INVALID_FIELD');
      const align = raw['align'];
      if (align !== undefined && !['start', 'center', 'end', 'stretch'].includes(String(align))) throw new A2uiError('Column.align 无效', 'A2UI_INVALID_FIELD');
      return { id, component, children, ...(gap ? { gap } : {}), ...(align ? { align } : {}) };
    }
    case 'Row': {
      assertSafeKeys(raw, ['id', 'component', 'children', 'gap', 'align', 'wrap'], 'Row');
      const children = validateIdList(raw['children'], `Row(${id}).children`);
      const gap = raw['gap'];
      if (gap !== undefined && !['sm', 'md', 'lg'].includes(String(gap))) throw new A2uiError('Row.gap 仅支持 sm/md/lg', 'A2UI_INVALID_FIELD');
      const align = raw['align'];
      if (align !== undefined && !['start', 'center', 'end', 'stretch'].includes(String(align))) throw new A2uiError('Row.align 无效', 'A2UI_INVALID_FIELD');
      const wrap = validateOptionalBoolean(raw['wrap'], 'Row.wrap');
      return { id, component, children, ...(gap ? { gap } : {}), ...(align ? { align } : {}), ...(wrap !== undefined ? { wrap } : {}) };
    }
    case 'Card': {
      assertSafeKeys(raw, ['id', 'component', 'title', 'subtitle', 'child', 'children'], 'Card');
      const title = raw['title'] !== undefined ? validateBoundText(raw['title'], `Card(${id}).title`) : undefined;
      const subtitle = raw['subtitle'] !== undefined ? validateBoundText(raw['subtitle'], `Card(${id}).subtitle`) : undefined;
      const hasChild = raw['child'] !== undefined;
      const hasChildren = raw['children'] !== undefined;
      if (hasChild === hasChildren) throw new A2uiError(`Card(${id}) 必须指定 child 或 children 之一`, 'A2UI_INVALID_FIELD');
      if (hasChild) {
        if (typeof raw['child'] !== 'string' || !COMPONENT_ID_RE.test(raw['child'])) throw new A2uiError(`Card(${id}).child 无效`, 'A2UI_INVALID_FIELD');
        return { id, component, ...(title !== undefined ? { title } : {}), ...(subtitle !== undefined ? { subtitle } : {}), child: raw['child'] };
      }
      const children = validateIdList(raw['children'], `Card(${id}).children`);
      return { id, component, ...(title !== undefined ? { title } : {}), ...(subtitle !== undefined ? { subtitle } : {}), children };
    }
    case 'Divider': {
      assertSafeKeys(raw, ['id', 'component', 'label'], 'Divider');
      const label = raw['label'] !== undefined ? validateBoundText(raw['label'], `Divider(${id}).label`) : undefined;
      return { id, component, ...(label !== undefined ? { label } : {}) };
    }
    case 'Text': {
      assertSafeKeys(raw, ['id', 'component', 'text', 'variant', 'label'], 'Text');
      const spec = raw['text'];
      const text = (catalog === CALC_CATALOG || catalog === DATA_CATALOG) && isPlainObject(spec) && '@calc' in spec
        ? parseCalculation(spec, catalog === DATA_CATALOG) : validateBoundText(spec, `Text(${id}).text`);
      const variant = raw['variant'];
      if (variant !== undefined && !['h1', 'h2', 'h3', 'body', 'caption', 'metric'].includes(String(variant))) {
        throw new A2uiError('Text.variant 仅支持 h1/h2/h3/body/caption/metric', 'A2UI_INVALID_FIELD');
      }
      const label = raw['label'] !== undefined ? validateBoundText(raw['label'], `Text(${id}).label`) : undefined;
      return { id, component, text, ...(variant ? { variant } : {}), ...(label !== undefined ? { label } : {}) };
    }
    case 'TextField': {
      assertSafeKeys(raw, ['id', 'component', 'label', 'value', 'variant', 'placeholder', 'helperText', 'required', 'min', 'max', 'step', 'minLength', 'maxLength'], 'TextField');
      const label = validateBoundText(raw['label'], `TextField(${id}).label`);
      const value = normalizeBinding(raw['value'], true);
      if (!value) throw new A2uiError(`TextField(${id}).value 必须是 { "@path": "/..." } 绑定`, 'A2UI_INVALID_FIELD');
      const variant = raw['variant'] === undefined ? 'shortText' : String(raw['variant']);
      if (!['shortText', 'number', 'longText'].includes(variant)) {
        throw new A2uiError('TextField.variant 仅支持 shortText/number/longText', 'A2UI_INVALID_FIELD');
      }
      const placeholder = validateOptionalString(raw['placeholder'], 'TextField.placeholder', 200);
      const helperText = validateOptionalString(raw['helperText'], 'TextField.helperText', 300);
      const required = validateOptionalBoolean(raw['required'], 'TextField.required');
      const min = validateOptionalNumber(raw['min'], 'TextField.min');
      const max = validateOptionalNumber(raw['max'], 'TextField.max');
      const step = validateOptionalNumber(raw['step'], 'TextField.step');
      const minLength = validateOptionalNumber(raw['minLength'], 'TextField.minLength');
      const maxLength = validateOptionalNumber(raw['maxLength'], 'TextField.maxLength');
      if (min !== undefined && max !== undefined && min > max) throw new A2uiError('TextField.min 不能大于 max', 'A2UI_INVALID_FIELD');
      if (step !== undefined && step <= 0) throw new A2uiError('TextField.step 必须大于 0', 'A2UI_INVALID_FIELD');
      if (minLength !== undefined && (!Number.isInteger(minLength) || minLength < 0)) throw new A2uiError('TextField.minLength 无效', 'A2UI_INVALID_FIELD');
      if (maxLength !== undefined && (!Number.isInteger(maxLength) || maxLength < 1 || maxLength > A2UI_LIMITS.maxTextLength)) throw new A2uiError('TextField.maxLength 无效', 'A2UI_INVALID_FIELD');
      if (minLength !== undefined && maxLength !== undefined && minLength > maxLength) throw new A2uiError('TextField.minLength 不能大于 maxLength', 'A2UI_INVALID_FIELD');
      return {
        id, component, label, value, variant,
        ...(placeholder !== undefined ? { placeholder } : {}),
        ...(helperText !== undefined ? { helperText } : {}),
        ...(required !== undefined ? { required } : {}),
        ...(min !== undefined ? { min } : {}),
        ...(max !== undefined ? { max } : {}),
        ...(step !== undefined ? { step } : {}),
        ...(minLength !== undefined ? { minLength } : {}),
        ...(maxLength !== undefined ? { maxLength } : {}),
      };
    }
    case 'CheckBox': {
      assertSafeKeys(raw, ['id', 'component', 'label', 'value', 'helperText'], 'CheckBox');
      const label = validateBoundText(raw['label'], `CheckBox(${id}).label`);
      const value = normalizeBinding(raw['value'], true);
      if (!value) throw new A2uiError(`CheckBox(${id}).value 必须是 { "@path": "/..." } 绑定`, 'A2UI_INVALID_FIELD');
      const helperText = validateOptionalString(raw['helperText'], 'CheckBox.helperText', 300);
      return { id, component, label, value, ...(helperText !== undefined ? { helperText } : {}) };
    }
    case 'ChoicePicker': {
      assertSafeKeys(raw, ['id', 'component', 'label', 'value', 'options', 'variant', 'required', 'helperText'], 'ChoicePicker');
      const label = validateBoundText(raw['label'], `ChoicePicker(${id}).label`);
      const value = normalizeBinding(raw['value'], true);
      if (!value) throw new A2uiError(`ChoicePicker(${id}).value 必须是 { "@path": "/..." } 绑定`, 'A2UI_INVALID_FIELD');
      const rawOptions = raw['options'];
      if (!Array.isArray(rawOptions) || rawOptions.length === 0 || rawOptions.length > A2UI_LIMITS.maxOptions) {
        throw new A2uiError(`ChoicePicker(${id}).options 必须是 1~${A2UI_LIMITS.maxOptions} 项数组`, 'A2UI_INVALID_FIELD');
      }
      const seenValues = new Set<string>();
      const options: A2uiOption[] = [];
      for (const opt of rawOptions) {
        if (!isPlainObject(opt)) throw new A2uiError('ChoicePicker.options 项必须是 { label, value }', 'A2UI_INVALID_FIELD');
        assertSafeKeys(opt, ['label', 'value'], 'ChoicePicker.options[]');
        const optLabel = opt['label'];
        const optVal = opt['value'];
        if (typeof optLabel !== 'string' || !optLabel.trim() || optLabel.length > 200) throw new A2uiError('ChoicePicker option.label 无效', 'A2UI_INVALID_FIELD');
        if (typeof optVal !== 'string' || !optVal || optVal.length > 120) throw new A2uiError('ChoicePicker option.value 无效', 'A2UI_INVALID_FIELD');
        if (seenValues.has(optVal)) throw new A2uiError(`ChoicePicker option.value 重复: ${optVal}`, 'A2UI_INVALID_FIELD');
        seenValues.add(optVal);
        options.push({ label: optLabel, value: optVal });
      }
      const rawVariant = raw['variant'] === undefined ? 'single' : String(raw['variant']);
      const variant = rawVariant === 'mutuallyExclusive' ? 'single' : rawVariant === 'multipleSelection' ? 'multiple' : rawVariant;
      if (variant !== 'single' && variant !== 'multiple') {
        throw new A2uiError('ChoicePicker.variant 仅支持 single / multiple', 'A2UI_INVALID_FIELD');
      }
      const required = validateOptionalBoolean(raw['required'], 'ChoicePicker.required');
      const helperText = validateOptionalString(raw['helperText'], 'ChoicePicker.helperText', 300);
      return {
        id, component, label, value, options, variant,
        ...(required !== undefined ? { required } : {}),
        ...(helperText !== undefined ? { helperText } : {}),
      };
    }
    case 'Slider': {
      assertSafeKeys(raw, ['id', 'component', 'label', 'value', 'min', 'max', 'step', 'unit', 'helperText'], 'Slider');
      const label = validateBoundText(raw['label'], `Slider(${id}).label`);
      const value = normalizeBinding(raw['value'], true);
      if (!value) throw new A2uiError(`Slider(${id}).value 必须是 { "@path": "/..." } 绑定`, 'A2UI_INVALID_FIELD');
      const min = validateOptionalNumber(raw['min'], 'Slider.min');
      const max = validateOptionalNumber(raw['max'], 'Slider.max');
      if (min === undefined || max === undefined || min >= max) {
        throw new A2uiError(`Slider(${id}) 需要有效的 min < max`, 'A2UI_INVALID_FIELD');
      }
      const step = validateOptionalNumber(raw['step'], 'Slider.step') ?? 1;
      if (step <= 0) throw new A2uiError('Slider.step 必须大于 0', 'A2UI_INVALID_FIELD');
      const unit = validateOptionalString(raw['unit'], 'Slider.unit', 32);
      const helperText = validateOptionalString(raw['helperText'], 'Slider.helperText', 300);
      return {
        id, component, label, value, min, max, step,
        ...(unit !== undefined ? { unit } : {}),
        ...(helperText !== undefined ? { helperText } : {}),
      };
    }
    case 'DateTimeInput': {
      assertSafeKeys(raw, ['id', 'component', 'label', 'value', 'enableDate', 'enableTime', 'min', 'max', 'required', 'helperText'], 'DateTimeInput');
      const label = validateBoundText(raw['label'], `DateTimeInput(${id}).label`);
      const value = normalizeBinding(raw['value'], true);
      if (!value) throw new A2uiError(`DateTimeInput(${id}).value 必须是 { "@path": "/..." } 绑定`, 'A2UI_INVALID_FIELD');
      const enableDate = validateOptionalBoolean(raw['enableDate'], 'DateTimeInput.enableDate') ?? true;
      const enableTime = validateOptionalBoolean(raw['enableTime'], 'DateTimeInput.enableTime') ?? false;
      if (!enableDate && !enableTime) throw new A2uiError('DateTimeInput 必须至少启用日期或时间之一', 'A2UI_INVALID_FIELD');
      const min = validateOptionalString(raw['min'], 'DateTimeInput.min', 32);
      const max = validateOptionalString(raw['max'], 'DateTimeInput.max', 32);
      const required = validateOptionalBoolean(raw['required'], 'DateTimeInput.required');
      const helperText = validateOptionalString(raw['helperText'], 'DateTimeInput.helperText', 300);
      return {
        id, component, label, value, enableDate, enableTime,
        ...(min !== undefined ? { min } : {}),
        ...(max !== undefined ? { max } : {}),
        ...(required !== undefined ? { required } : {}),
        ...(helperText !== undefined ? { helperText } : {}),
      };
    }
    case 'Button': {
      assertSafeKeys(raw, ['id', 'component', 'label', 'child', 'variant', 'action'], 'Button');
      const label = raw['label'] !== undefined ? validateBoundText(raw['label'], `Button(${id}).label`) : undefined;
      const child = raw['child'] !== undefined ? String(raw['child']) : undefined;
      if (label === undefined && child === undefined) throw new A2uiError(`Button(${id}) 必须指定 label 或 child`, 'A2UI_INVALID_FIELD');
      if (child !== undefined && !COMPONENT_ID_RE.test(child)) throw new A2uiError(`Button(${id}).child 无效`, 'A2UI_INVALID_FIELD');
      const variant = raw['variant'] === undefined ? 'primary' : String(raw['variant']);
      if (!['primary', 'secondary', 'ghost', 'danger'].includes(variant)) {
        throw new A2uiError('Button.variant 仅支持 primary/secondary/ghost/danger', 'A2UI_INVALID_FIELD');
      }
      const action = validateActionDef(raw['action']);
      return {
        id, component, variant, action,
        ...(label !== undefined ? { label } : {}),
        ...(child !== undefined ? { child } : {}),
      };
    }
  }
}

function childIdsOf(node: A2uiComponent): string[] {
  const ids: string[] = [];
  if (typeof node['child'] === 'string') ids.push(node['child']);
  if (Array.isArray(node['children'])) {
    for (const c of node['children']) if (typeof c === 'string') ids.push(c);
  }
  return ids;
}

function validateComponentGraph(catalogId: SupportedCatalogId, components: A2uiComponent[]): Record<string, A2uiActionDef> {
  if (components.length === 0) throw new A2uiError('Surface 缺少组件树', 'A2UI_EMPTY_COMPONENTS');
  if (components.length > A2UI_LIMITS.maxNodes) {
    throw new A2uiError(`单 Surface 组件数超过上限（${A2UI_LIMITS.maxNodes}）`, 'A2UI_TOO_MANY_NODES');
  }
  const byId = new Map<string, A2uiComponent>();
  for (const c of components) byId.set(c.id, c);
  const root = byId.get('root');
  if (!root) throw new A2uiError('组件树必须包含 id 为 "root" 的根节点', 'A2UI_MISSING_ROOT');

  if (catalogId === COMPOUND_CATALOG) {
    if (components.length !== 1 || root.component !== 'CompoundCard') {
      throw new A2uiError('不支持的组件', 'A2UI_INVALID_COMPONENT');
    }
    return {
      submitCompound: {
        name: 'submitCompound',
        context: {
          principal: { '@path': '/principal' },
          rate: { '@path': '/rate' },
          years: { '@path': '/years' },
        },
      },
    };
  }

  // Validate all referenced children exist and detect cycles & depth from root.
  for (const node of components) {
    for (const cid of childIdsOf(node)) {
      if (!byId.has(cid)) throw new A2uiError(`组件 ${node.id} 引用了不存在的子组件 ${cid}`, 'A2UI_BROKEN_REF');
    }
  }

  const state = new Map<string, 'visiting' | 'visited'>();
  const visit = (id: string, depth: number) => {
    if (depth > A2UI_LIMITS.maxDepth) {
      throw new A2uiError(`组件嵌套深度超过上限（${A2UI_LIMITS.maxDepth} 层）`, 'A2UI_TOO_DEEP');
    }
    const s = state.get(id);
    if (s === 'visiting') throw new A2uiError(`组件树存在循环引用: ${id}`, 'A2UI_CYCLE');
    if (s === 'visited') return;
    state.set(id, 'visiting');
    const node = byId.get(id)!;
    for (const cid of childIdsOf(node)) visit(cid, depth + 1);
    state.set(id, 'visited');
  };
  visit('root', 1);

  // Also ensure no cycle in unreachable components.
  const globalState = new Map<string, 'visiting' | 'visited'>();
  const checkCycle = (id: string) => {
    const s = globalState.get(id);
    if (s === 'visiting') throw new A2uiError(`组件树存在循环引用: ${id}`, 'A2UI_CYCLE');
    if (s === 'visited') return;
    globalState.set(id, 'visiting');
    const node = byId.get(id)!;
    for (const cid of childIdsOf(node)) checkCycle(cid);
    globalState.set(id, 'visited');
  };
  for (const node of components) checkCycle(node.id);

  if (catalogId === CALC_CATALOG || catalogId === DATA_CATALOG) validateCalculations(byId, state);

  // Collect declared actions from reachable Button components.
  const declaredActions: Record<string, A2uiActionDef> = {};
  for (const id of state.keys()) {
    const node = byId.get(id)!;
    if (node.component === 'Button') {
      const action = node['action'] as A2uiActionDef;
      if (declaredActions[action.name] && JSON.stringify(declaredActions[action.name]) !== JSON.stringify(action)) {
        throw new A2uiError(`重复声明且定义冲突的 Action: ${action.name}`, 'A2UI_DUPLICATE_ACTION');
      }
      declaredActions[action.name] = structuredClone(action);
    }
  }
  return declaredActions;
}

/* -------------------------------------------------------------------------- */
/* P0 Compound Catalog contract (preserved 100% compatible)                   */
/* -------------------------------------------------------------------------- */

export function compoundValues(input: unknown): CompoundValues {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('复利参数无效');
  const v = input as Record<string, unknown>;
  if (Object.keys(v).sort().join(',') !== 'principal,rate,years') throw new Error('只允许声明的三个字段');
  for (const k of ['principal', 'rate', 'years']) {
    if (typeof v[k] !== 'number' || !Number.isFinite(v[k])) throw new Error('参数必须是有限数字');
  }
  const { principal, rate, years } = v as unknown as CompoundValues;
  if (principal < 0 || principal > 1e12 || rate < 0 || rate > 100 || years < 0 || years > 100 || !Number.isInteger(years)) {
    throw new Error('参数超出范围');
  }
  return { principal, rate, years };
}

export function parseCompound(source: string): CompoundSurface {
  if (source.length > 16000) throw new Error('Surface 过大');
  const messages = JSON.parse(source);
  if (!Array.isArray(messages) || messages.length !== 3) throw new Error('需要完整初始事务');
  const [create, components, data] = messages;
  for (const [i, key] of ['createSurface', 'updateComponents', 'updateDataModel'].entries()) {
    const m = messages[i];
    if (!m || m.version !== '1.0' || Object.keys(m).sort().join(',') !== [key, 'version'].sort().join(',')) {
      throw new Error('不支持的协议消息');
    }
  }
  const c = create.createSurface, u = components.updateComponents, d = data.updateDataModel;
  if (!c || Object.keys(c).sort().join(',') !== 'catalogId,surfaceId' || c.catalogId !== COMPOUND_CATALOG || !SURFACE_ID_RE.test(c.surfaceId)) {
    throw new Error('不支持的 Surface');
  }
  if (!u || Object.keys(u).sort().join(',') !== 'components,surfaceId' || u.surfaceId !== c.surfaceId || JSON.stringify(u.components) !== JSON.stringify([{ id: 'root', component: 'CompoundCard' }])) {
    throw new Error('不支持的组件');
  }
  if (!d || Object.keys(d).sort().join(',') !== 'path,surfaceId,value' || d.surfaceId !== c.surfaceId || d.path !== '/') {
    throw new Error('不支持的数据更新');
  }
  return { surfaceId: c.surfaceId, values: compoundValues(d.value) };
}

/** The host, never the model, builds the initial Surface transaction for render_compound. */
export function compoundTransaction(input: unknown): { surfaceId: string; source: string; messages: Record<string, unknown>[] } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid compound request');
  const p = input as Record<string, unknown>;
  if (Object.keys(p).sort().join(',') !== 'surfaceId,values' || typeof p['surfaceId'] !== 'string' || !SURFACE_ID_RE.test(p['surfaceId'])) {
    throw new Error('Invalid compound fields');
  }
  const surfaceId = p['surfaceId'], value = compoundValues(p['values']);
  const messages: Record<string, unknown>[] = [
    { version: '1.0', createSurface: { surfaceId, catalogId: COMPOUND_CATALOG } },
    { version: '1.0', updateComponents: { surfaceId, components: [{ id: 'root', component: 'CompoundCard' }] } },
    { version: '1.0', updateDataModel: { surfaceId, path: '/', value } },
  ];
  const source = JSON.stringify(messages);
  parseCompound(source);
  return { surfaceId, source, messages };
}

/* -------------------------------------------------------------------------- */
/* P1 Atomic Transaction Reducer & Event Projection                           */
/* -------------------------------------------------------------------------- */

export interface ApplyTransactionOptions {
  /** Allow legacy P0 replay where an active compound surface receives a full createSurface again. */
  allowLegacyCompoundReinit?: boolean;
}

function inferTitle(state: A2uiSurfaceState): string | undefined {
  if (state.title) return state.title;
  if (state.catalogId === COMPOUND_CATALOG) return '复利计算';
  const root = state.components.find(c => c.id === 'root');
  if (root && typeof root['title'] === 'string' && root['title'].trim()) return root['title'].trim();
  const firstHeading = state.components.find(c => c.component === 'Text' && typeof c['text'] === 'string' && ['h1', 'h2', 'h3'].includes(String(c['variant'] ?? '')));
  if (firstHeading && typeof firstHeading['text'] === 'string' && firstHeading['text'].trim()) return firstHeading['text'].trim().slice(0, 80);
  return undefined;
}

export function applyA2uiTransaction(
  existingSurfaces: ReadonlyMap<string, A2uiSurfaceState>,
  rawMessages: unknown,
  options?: ApplyTransactionOptions
): A2uiTransactionResult {
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
    throw new A2uiError('messages 必须是非空数组', 'A2UI_INVALID_MESSAGES');
  }
  if (rawMessages.length > A2UI_LIMITS.maxMessagesPerTransaction) {
    throw new A2uiError(`单笔事务消息数不能超过 ${A2UI_LIMITS.maxMessagesPerTransaction}`, 'A2UI_TOO_MANY_MESSAGES');
  }
  const rawBytes = Buffer.byteLength(JSON.stringify(rawMessages), 'utf8');
  if (rawBytes > A2UI_LIMITS.maxTransactionBytes) {
    throw new A2uiError(`单笔事务体积超过上限（${A2UI_LIMITS.maxTransactionBytes} 字节）`, 'A2UI_TRANSACTION_TOO_LARGE');
  }

  let targetSurfaceId: string | undefined;
  let draft: A2uiSurfaceState | undefined;
  const normalizedMessages: Record<string, unknown>[] = [];
  const changedPaths = new Set<string>();
  let sawDelete = false;

  const activeCount = [...existingSurfaces.values()].filter(s => s.status === 'active').length;

  for (const rawMsg of rawMessages) {
    if (!isPlainObject(rawMsg)) throw new A2uiError('每条协议消息必须是对象', 'A2UI_INVALID_MESSAGE');
    if (rawMsg['version'] !== A2UI_PROTOCOL_VERSION) {
      throw new A2uiError(`不支持的协议版本: ${String(rawMsg['version'])}，需要 "${A2UI_PROTOCOL_VERSION}"`, 'A2UI_INVALID_VERSION');
    }
    const keys = Object.keys(rawMsg).filter(k => k !== 'version');
    if (keys.length !== 1) throw new A2uiError('每条消息必须只包含一个操作字段', 'A2UI_INVALID_MESSAGE');
    const op = keys[0]!;
    if (!['createSurface', 'updateComponents', 'updateDataModel', 'deleteSurface'].includes(op)) {
      throw new A2uiError(`不支持的协议消息类型: ${op}`, 'A2UI_UNKNOWN_OP');
    }
    const payload = rawMsg[op];
    if (!isPlainObject(payload)) throw new A2uiError(`${op} 载荷必须是对象`, 'A2UI_INVALID_MESSAGE');
    const sid = payload['surfaceId'];
    if (typeof sid !== 'string' || !SURFACE_ID_RE.test(sid)) {
      throw new A2uiError(`无效的 surfaceId: ${String(sid)}`, 'A2UI_INVALID_SURFACE_ID');
    }
    if (targetSurfaceId === undefined) {
      targetSurfaceId = sid;
      const prior = existingSurfaces.get(sid);
      if (prior) draft = structuredClone(prior);
    } else if (targetSurfaceId !== sid) {
      throw new A2uiError('单笔事务中的所有消息必须属于同一个 surfaceId', 'A2UI_MIXED_SURFACE_ID');
    }

    if (sawDelete) {
      throw new A2uiError('deleteSurface 后不能再追加同一 Surface 的消息', 'SURFACE_DELETED', 410);
    }
    if (draft?.status === 'deleted') {
      throw new A2uiError(`Surface ${sid} 已关闭，不可复活；请换用新的 surfaceId`, 'SURFACE_DELETED', 410);
    }

    if (op === 'createSurface') {
      assertSafeKeys(payload, ['surfaceId', 'catalogId', 'title'], 'createSurface');
      const catalogId = payload['catalogId'];
      if (typeof catalogId !== 'string' || !(SUPPORTED_CATALOG_IDS as readonly string[]).includes(catalogId)) {
        throw new A2uiError(
          `不支持的 catalogId: ${String(catalogId)}；支持：${SUPPORTED_CATALOG_IDS.join(', ')}`,
          'A2UI_UNSUPPORTED_CATALOG',
          400,
          { supportedCatalogIds: [...SUPPORTED_CATALOG_IDS] }
        );
      }
      const title = validateOptionalString(payload['title'], 'createSurface.title', 120);
      if (draft) {
        if (options?.allowLegacyCompoundReinit && draft.catalogId === COMPOUND_CATALOG && catalogId === COMPOUND_CATALOG) {
          draft = {
            ...draft,
            ...(title !== undefined ? { title } : {}),
            components: [],
            dataModel: {},
            declaredActions: {},
          };
        } else {
          throw new A2uiError(`Surface ${sid} 已存在，请使用 updateComponents 或 updateDataModel 更新`, 'SURFACE_EXISTS', 409);
        }
      } else {
        if (activeCount >= A2UI_LIMITS.maxActiveSurfaces) {
          throw new A2uiError(`单会话活跃 Surface 已达上限（${A2UI_LIMITS.maxActiveSurfaces} 个），请先 deleteSurface 关闭旧卡片`, 'SURFACE_LIMIT_EXCEEDED', 400);
        }
        draft = {
          surfaceId: sid,
          catalogId: catalogId as SupportedCatalogId,
          ...(title !== undefined ? { title } : {}),
          revision: 0,
          status: 'active',
          components: [],
          dataModel: {},
          declaredActions: {},
          lastChangedPaths: [],
        };
      }
      normalizedMessages.push({
        version: A2UI_PROTOCOL_VERSION,
        createSurface: { surfaceId: sid, catalogId, ...(title !== undefined ? { title } : {}) },
      });
    } else if (op === 'updateComponents') {
      assertSafeKeys(payload, ['surfaceId', 'components'], 'updateComponents');
      if (!draft) throw new A2uiError(`Surface ${sid} 尚未创建，请先 createSurface`, 'SURFACE_NOT_FOUND', 404);
      const rawComponents = payload['components'];
      if (!Array.isArray(rawComponents) || rawComponents.length === 0) {
        throw new A2uiError('updateComponents.components 必须是非空数组', 'A2UI_INVALID_COMPONENT');
      }
      if (draft.catalogId === COMPOUND_CATALOG) {
        if (JSON.stringify(rawComponents) !== JSON.stringify([{ id: 'root', component: 'CompoundCard' }])) {
          throw new A2uiError('不支持的组件', 'A2UI_INVALID_COMPONENT');
        }
        draft.components = [{ id: 'root', component: 'CompoundCard' }];
        normalizedMessages.push({
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: { surfaceId: sid, components: [{ id: 'root', component: 'CompoundCard' }] },
        });
      } else {
        const seenBatchIds = new Set<string>();
        const validatedBatch: A2uiComponent[] = [];
        for (const item of rawComponents) {
          const comp = validateBasicSafeComponent(item, draft.catalogId);
          if (seenBatchIds.has(comp.id)) throw new A2uiError(`updateComponents 中存在重复组件 id: ${comp.id}`, 'A2UI_DUPLICATE_COMPONENT');
          seenBatchIds.add(comp.id);
          validatedBatch.push(comp);
        }
        const merged = new Map<string, A2uiComponent>();
        for (const existing of draft.components) merged.set(existing.id, existing);
        for (const next of validatedBatch) merged.set(next.id, next);
        draft.components = [...merged.values()];
        normalizedMessages.push({
          version: A2UI_PROTOCOL_VERSION,
          updateComponents: { surfaceId: sid, components: validatedBatch },
        });
      }
    } else if (op === 'updateDataModel') {
      assertSafeKeys(payload, ['surfaceId', 'path', 'value'], 'updateDataModel');
      if (!draft) throw new A2uiError(`Surface ${sid} 尚未创建，请先 createSurface`, 'SURFACE_NOT_FOUND', 404);
      const path = payload['path'] === undefined ? '/' : payload['path'];
      parseJsonPointer(path);
      const hasValue = Object.prototype.hasOwnProperty.call(payload, 'value');
      draft.dataModel = setJsonPointer(draft.dataModel, path as string, payload['value'], hasValue);
      const dataBytes = Buffer.byteLength(JSON.stringify(draft.dataModel), 'utf8');
      if (dataBytes > A2UI_LIMITS.maxDataModelBytes) {
        throw new A2uiError(`Surface 数据模型体积超过上限（${A2UI_LIMITS.maxDataModelBytes} 字节）`, 'A2UI_DATA_TOO_LARGE');
      }
      changedPaths.add(path as string);
      normalizedMessages.push({
        version: A2UI_PROTOCOL_VERSION,
        updateDataModel: {
          surfaceId: sid,
          path: path as string,
          ...(hasValue ? { value: payload['value'] } : {}),
        },
      });
    } else if (op === 'deleteSurface') {
      assertSafeKeys(payload, ['surfaceId', 'reason'], 'deleteSurface');
      if (!draft) throw new A2uiError(`Surface ${sid} 尚未创建，无法删除`, 'SURFACE_NOT_FOUND', 404);
      const reason = validateOptionalString(payload['reason'], 'deleteSurface.reason', 200);
      draft.status = 'deleted';
      draft.components = [];
      draft.dataModel = {};
      draft.declaredActions = {};
      if (reason) draft.deletedReason = reason;
      sawDelete = true;
      normalizedMessages.push({
        version: A2UI_PROTOCOL_VERSION,
        deleteSurface: { surfaceId: sid, ...(reason ? { reason } : {}) },
      });
    }
  }

  if (!draft || !targetSurfaceId) throw new A2uiError('无效的 A2UI 事务', 'A2UI_INVALID_MESSAGES');

  if (draft.status === 'active') {
    draft.declaredActions = validateComponentGraph(draft.catalogId, draft.components);
    if (draft.catalogId === COMPOUND_CATALOG) {
      draft.dataModel = { ...compoundValues(draft.dataModel) };
    }
    if (draft.catalogId === DATA_CATALOG) {
      for (const node of draft.components) {
        if (node.component !== 'Table' || !node['value']) continue;
        const path = (node['value'] as A2uiBinding)['@path'];
        validateValueAgainstComponent(node, getJsonPointer(draft.dataModel, path), path);
      }
    }
    const inferred = inferTitle(draft);
    if (inferred && !draft.title) draft.title = inferred;
  }

  const priorRev = existingSurfaces.get(targetSurfaceId)?.revision ?? 0;
  draft.revision = priorRev + 1;
  draft.lastChangedPaths = [...changedPaths];

  return {
    surfaceId: targetSurfaceId,
    revision: draft.revision,
    status: draft.status,
    surface: draft,
    changedPaths: draft.lastChangedPaths,
    messages: normalizedMessages,
    source: JSON.stringify(normalizedMessages),
  };
}

export function projectA2uiSurfaces(
  events: readonly { kind: string; role?: string; text?: string; partial?: boolean }[]
): Map<string, A2uiSurfaceState> {
  const surfaces = new Map<string, A2uiSurfaceState>();
  for (const e of events) {
    if (e.kind !== 'message' || e.role !== 'assistant' || e.partial) continue;
    for (const match of (e.text ?? '').matchAll(/```a2ui\s*\n([\s\S]*?)```/g)) {
      try {
        const parsed = JSON.parse(match[1]!);
        const applied = applyA2uiTransaction(surfaces, parsed, { allowLegacyCompoundReinit: true });
        surfaces.set(applied.surfaceId, applied.surface);
      } catch {
        /* Invalid transactions never overwrite prior valid surface state. */
      }
    }
  }
  return surfaces;
}

export function compoundSurfaces(events: readonly { kind: string; role?: string; text?: string; partial?: boolean }[]): Map<string, CompoundSurface> {
  const projected = projectA2uiSurfaces(events);
  const out = new Map<string, CompoundSurface>();
  for (const [id, surface] of projected.entries()) {
    if (surface.status === 'active' && surface.catalogId === COMPOUND_CATALOG) {
      try {
        out.set(id, { surfaceId: id, values: compoundValues(surface.dataModel) });
      } catch {
        /* ignore */
      }
    }
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Action Validation (P0 + P1 versioned submission)                           */
/* -------------------------------------------------------------------------- */

export function compoundAction(surface: CompoundSurface | undefined, values: unknown, archived: boolean): string {
  if (archived || !surface) throw new Error('Surface 已失效');
  return JSON.stringify({ action: 'submitCompound', surfaceId: surface.surfaceId, context: compoundValues(values) });
}

function validateValueAgainstComponent(comp: A2uiComponent | undefined, value: unknown, key: string): A2uiPrimitive {
  if (!comp) {
    if (value === null || typeof value === 'boolean') return value;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.length <= A2UI_LIMITS.maxTextLength) return value;
    if (Array.isArray(value) && value.length <= A2UI_LIMITS.maxOptions && value.every(v => typeof v === 'string' && v.length <= 200)) return [...value];
    throw new A2uiError(`字段 ${key} 的值无效`, 'A2UI_INVALID_ACTION_VALUE');
  }
  switch (comp.component) {
    case 'Table': {
      if ((typeof value !== 'number' && typeof value !== 'string') ||
          !(comp['rows'] as DataRow[]).some(row => row.key === value)) {
        throw new A2uiError(`字段 ${key} 选中行无效`, 'A2UI_INVALID_ACTION_VALUE');
      }
      return value;
    }
    case 'TextField': {
      const variant = String(comp['variant'] ?? 'shortText');
      if (variant === 'number') {
        if (typeof value !== 'number' || !Number.isFinite(value)) throw new A2uiError(`字段 ${key} 必须是有限数字`, 'A2UI_INVALID_ACTION_VALUE');
        if (typeof comp['min'] === 'number' && value < comp['min']) throw new A2uiError(`字段 ${key} 小于最小值 ${comp['min']}`, 'A2UI_INVALID_ACTION_VALUE');
        if (typeof comp['max'] === 'number' && value > comp['max']) throw new A2uiError(`字段 ${key} 大于最大值 ${comp['max']}`, 'A2UI_INVALID_ACTION_VALUE');
        return value;
      }
      if (typeof value !== 'string') throw new A2uiError(`字段 ${key} 必须是字符串`, 'A2UI_INVALID_ACTION_VALUE');
      if (comp['required'] === true && !value.trim()) throw new A2uiError(`字段 ${key} 不能为空`, 'A2UI_INVALID_ACTION_VALUE');
      if (typeof comp['minLength'] === 'number' && value.length < comp['minLength']) throw new A2uiError(`字段 ${key} 长度不足`, 'A2UI_INVALID_ACTION_VALUE');
      const maxLen = typeof comp['maxLength'] === 'number' ? comp['maxLength'] : A2UI_LIMITS.maxTextLength;
      if (value.length > maxLen) throw new A2uiError(`字段 ${key} 超出最大长度`, 'A2UI_INVALID_ACTION_VALUE');
      return value;
    }
    case 'CheckBox': {
      if (typeof value !== 'boolean') throw new A2uiError(`字段 ${key} 必须是布尔值`, 'A2UI_INVALID_ACTION_VALUE');
      return value;
    }
    case 'ChoicePicker': {
      const options = new Set(((comp['options'] as A2uiOption[]) ?? []).map(o => o.value));
      const variant = String(comp['variant'] ?? 'single');
      if (variant === 'multiple') {
        if (!Array.isArray(value) || !value.every(v => typeof v === 'string' && options.has(v))) {
          throw new A2uiError(`字段 ${key} 包含非法选项`, 'A2UI_INVALID_ACTION_VALUE');
        }
        const unique = [...new Set(value)];
        if (comp['required'] === true && unique.length === 0) throw new A2uiError(`字段 ${key} 至少选择一项`, 'A2UI_INVALID_ACTION_VALUE');
        return unique;
      }
      if (typeof value !== 'string' || (value === '' ? comp['required'] === true : !options.has(value))) {
        throw new A2uiError(`字段 ${key} 选项无效`, 'A2UI_INVALID_ACTION_VALUE');
      }
      return value;
    }
    case 'Slider': {
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new A2uiError(`字段 ${key} 必须是有限数字`, 'A2UI_INVALID_ACTION_VALUE');
      const min = Number(comp['min']), max = Number(comp['max']);
      if (value < min || value > max) throw new A2uiError(`字段 ${key} 超出滑块范围 [${min}, ${max}]`, 'A2UI_INVALID_ACTION_VALUE');
      return value;
    }
    case 'DateTimeInput': {
      if (typeof value !== 'string' || value.length > 64) throw new A2uiError(`字段 ${key} 日期时间格式无效`, 'A2UI_INVALID_ACTION_VALUE');
      if (comp['required'] === true && !value.trim()) throw new A2uiError(`字段 ${key} 不能为空`, 'A2UI_INVALID_ACTION_VALUE');
      if (value !== '' && !/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)?$|^\d{2}:\d{2}(?::\d{2})?$/.test(value)) {
        throw new A2uiError(`字段 ${key} 日期时间格式无效`, 'A2UI_INVALID_ACTION_VALUE');
      }
      return value;
    }
    default:
      return validateValueAgainstComponent(undefined, value, key);
  }
}

export interface A2uiSubmitRequest {
  surfaceId: string;
  surfaceVersion?: number;
  action?: string;
  values?: Record<string, unknown>;
}

export function validateA2uiSubmission(
  surface: A2uiSurfaceState | undefined,
  rawRequest: unknown,
  archived: boolean
): { prompt: string; action: string; surfaceId: string; surfaceVersion: number } {
  if (!isPlainObject(rawRequest)) throw new A2uiError('Action 字段无效', 'RT_INPUT', 400);
  assertSafeKeys(rawRequest, ['surfaceId', 'surfaceVersion', 'action', 'values'], 'a2ui');

  const surfaceId = rawRequest['surfaceId'];
  if (typeof surfaceId !== 'string' || !SURFACE_ID_RE.test(surfaceId)) {
    throw new A2uiError('Action 字段无效', 'RT_INPUT', 400);
  }
  if (archived || !surface) {
    throw new A2uiError('Surface 已失效', 'RT_INPUT', 400);
  }
  if (surface.status === 'deleted') {
    throw new A2uiError('Surface 已关闭', 'SURFACE_DELETED', 410, { surface });
  }

  const rawVersion = rawRequest['surfaceVersion'];
  const hasVersion = rawVersion !== undefined;
  if (hasVersion) {
    if (typeof rawVersion !== 'number' || !Number.isInteger(rawVersion) || rawVersion < 1) {
      throw new A2uiError('surfaceVersion 必须是正整数', 'RT_INPUT', 400);
    }
    if (rawVersion !== surface.revision) {
      throw new A2uiError('内容已更新，请核对后再提交', 'SURFACE_STALE', 409, {
        surface,
        expectedVersion: rawVersion,
        currentVersion: surface.revision,
      });
    }
  }

  if (surface.catalogId === COMPOUND_CATALOG) {
    const rawAction = rawRequest['action'];
    if (rawAction !== undefined && rawAction !== 'submitCompound') {
      throw new A2uiError('不支持的 Action', 'RT_INPUT', 400);
    }
    const vals = compoundValues(rawRequest['values']);
    const payload = hasVersion
      ? { action: 'submitCompound', surfaceId: surface.surfaceId, surfaceVersion: surface.revision, context: vals }
      : { action: 'submitCompound', surfaceId: surface.surfaceId, context: vals };
    return {
      prompt: JSON.stringify(payload),
      action: 'submitCompound',
      surfaceId: surface.surfaceId,
      surfaceVersion: surface.revision,
    };
  }

  // All basic-safe catalogs require explicit surfaceVersion & declared action
  if (!hasVersion) {
    throw new A2uiError('缺少 surfaceVersion', 'RT_INPUT', 400);
  }
  const actionName = rawRequest['action'];
  if (typeof actionName !== 'string' || !ACTION_NAME_RE.test(actionName)) {
    throw new A2uiError('缺少有效的 action', 'RT_INPUT', 400);
  }
  const declared = surface.declaredActions[actionName];
  if (!declared) {
    throw new A2uiError(`未声明的 Action: ${actionName}`, 'A2UI_UNDECLARED_ACTION', 400);
  }

  const rawValues = rawRequest['values'] === undefined ? {} : rawRequest['values'];
  if (!isPlainObject(rawValues)) throw new A2uiError('values 必须是对象', 'RT_INPUT', 400);
  const declaredKeys = Object.keys(declared.context);
  assertSafeKeys(rawValues, declaredKeys, 'Action values');

  // Index input components by bound data path so each submitted value is checked against its control constraints.
  const inputByPath = new Map<string, A2uiComponent>();
  for (const comp of surface.components) {
    const binding = normalizeBinding(comp['value'], true);
    if (binding) inputByPath.set(binding['@path'], comp);
  }

  const sanitizedContext: Record<string, A2uiPrimitive> = {};
  for (const [k, spec] of Object.entries(declared.context)) {
    const binding = normalizeBinding(spec, true);
    if (binding) {
      const input = inputByPath.get(binding['@path']);
      const explicit = Object.prototype.hasOwnProperty.call(rawValues, k);
      const strict = surface.catalogId === CALC_CATALOG || surface.catalogId === DATA_CATALOG;
      if (strict && !explicit && input && (numericInput(input) || input.component === 'Table' || input['required'] === true)) {
        throw new A2uiError(`缺少提交字段 ${k}`, 'A2UI_INVALID_ACTION_VALUE');
      }
      const provided = explicit ? rawValues[k] : getJsonPointer(surface.dataModel, binding['@path']);
      const value = validateValueAgainstComponent(input, provided, k);
      if (strict && input && numericInput(input)) {
        const min = Number(input['min'] ?? 0), step = Number(input['step'] ?? 1);
        if (typeof value !== 'number' || !Number.isSafeInteger(value) || (BigInt(value) - BigInt(min)) % BigInt(step) !== 0n) {
          throw new A2uiError(`字段 ${k} 必须是符合步长的安全整数`, 'A2UI_INVALID_ACTION_VALUE');
        }
      }
      sanitizedContext[k] = value;
    } else {
      // Static literal context declared on the button: ignore client tampering or require exact match.
      if (Object.prototype.hasOwnProperty.call(rawValues, k) && JSON.stringify(rawValues[k]) !== JSON.stringify(spec)) {
        throw new A2uiError(`静态字段 ${k} 不允许篡改`, 'A2UI_INVALID_ACTION_VALUE', 400);
      }
      sanitizedContext[k] = spec as A2uiPrimitive;
    }
  }

  const payload = {
    action: declared.name,
    surfaceId: surface.surfaceId,
    surfaceVersion: surface.revision,
    context: sanitizedContext,
  };
  return {
    prompt: JSON.stringify(payload),
    action: declared.name,
    surfaceId: surface.surfaceId,
    surfaceVersion: surface.revision,
  };
}

/* -------------------------------------------------------------------------- */
/* Capability Discovery (`platform_ui.describe`)                              */
/* -------------------------------------------------------------------------- */

function subscriptionExample() {
  const surfaceId = 'team-subscription';
  const seats = { '@path': '/seats' }, months = { '@path': '/months' }, price = { '@path': '/price' };
  return [
    { version: '1.0', createSurface: { surfaceId, catalogId: CALC_CATALOG, title: '团队订阅预算' } },
    { version: '1.0', updateComponents: { surfaceId, components: [
      { id: 'root', component: 'Card', children: ['seats', 'months', 'price', 'total', 'confirm'] },
      { id: 'seats', component: 'Slider', label: '人数', min: 1, max: 100, step: 1, unit: '人', value: seats },
      { id: 'months', component: 'Slider', label: '订阅时长', min: 1, max: 12, step: 1, unit: '个月', value: months },
      { id: 'price', component: 'TextField', variant: 'number', label: '每人每月单价（元）', required: true, min: 0, max: 10000, step: 1, value: price },
      { id: 'total', component: 'Text', variant: 'metric', label: '预计总额（元）', text: { '@calc': { op: 'mul', args: [seats, months, price] } } },
      { id: 'confirm', component: 'Button', label: '按这个预算继续', action: { name: 'confirmBudget', context: { seats, months, price } } },
    ] } },
    { version: '1.0', updateDataModel: { surfaceId, path: '/', value: { seats: 5, months: 12, price: 80 } } },
  ];
}

function comparisonExample() {
  const surfaceId = 'team-comparison';
  const seats = { '@path': '/seats' }, months = { '@path': '/months' }, price = { '@path': '/price' };
  const mul = (...args: NumericSpec[]): Calculation => ({ '@calc': { op: 'mul', args } });
  const plans = [['基础版', 50], ['专业版', 80], ['团队版', 120]] as const;
  return [
    { version: '1.0', createSurface: { surfaceId, catalogId: DATA_CATALOG, title: '团队订阅预算' } },
    { version: '1.0', updateComponents: { surfaceId, components: [
      { id: 'root', component: 'Card', children: ['seats', 'months', 'total', 'forecast', 'plans', 'confirm'] },
      { id: 'seats', component: 'Slider', label: '人数', min: 1, max: 100, step: 1, unit: '人', value: seats },
      { id: 'months', component: 'Slider', label: '订阅时长', min: 1, max: 12, step: 1, unit: '个月', value: months },
      { id: 'total', component: 'Text', variant: 'metric', label: '所选套餐总额（元）', text: mul(seats, months, price) },
      { id: 'forecast', component: 'Chart', variant: 'bar', label: '扩员后的订阅总额（元）',
        points: [0, 2, 5].map(n => ({ label: n ? `增加 ${n} 人` : '当前人数',
          value: mul(n ? { '@calc': { op: 'add', args: [seats, n] } } : seats, months, price) })) },
      { id: 'plans', component: 'Table', label: '选择套餐（元）', value: price,
        columns: ['套餐', '每人每月', '月费', '总额'],
        rows: plans.map(([name, key]) => ({ key, cells: [name, key, mul(seats, key), mul(seats, months, key)] })) },
      { id: 'confirm', component: 'Button', label: '按这个预算继续', action: { name: 'confirmBudget', context: { seats, months, price } } },
    ] } },
    { version: '1.0', updateDataModel: { surfaceId, path: '/', value: { seats: 8, months: 6, price: 80 } } },
  ];
}

export function describeA2uiCatalog(catalogId?: unknown): Record<string, unknown> {
  if (catalogId === undefined || catalogId === null || catalogId === '') {
    return {
      ok: true,
      protocolVersion: A2UI_PROTOCOL_VERSION,
      supportedCatalogIds: [...SUPPORTED_CATALOG_IDS],
      limits: { ...A2UI_LIMITS },
      operations: ['createSurface', 'updateComponents', 'updateDataModel', 'deleteSurface'],
      catalogs: [
        {
          id: BASIC_SAFE_CATALOG,
          summary: 'A2UI v1.0 安全基础子集（11 个原生组件：Column/Row/Card/Divider/Text/TextField/CheckBox/ChoicePicker/Slider/DateTimeInput/Button），支持增量更新与删除。',
        },
        {
          id: CALC_CATALOG,
          summary: '基础组件加本地整数试算，Text.text 可绑定 @calc，修改参数不会自动提交。',
        },
        {
          id: DATA_CATALOG,
          summary: '本地联动图表 Chart（折线、柱状、饼图）与 Table（排序、筛选、单选），支持整数试算。',
        },
        {
          id: COMPOUND_CATALOG,
          summary: 'P0 复利试算卡（CompoundCard：principal/rate/years 本地实时复利重算）。',
        },
      ],
      usage: '首次绘制某目录卡片前调用 platform_ui(action="describe", catalogId="...") 获取字段约束与示例，然后调用 platform_ui(action="emit", messages=[...]) 发布原子事务。',
    };
  }
  if (catalogId === BASIC_SAFE_CATALOG || catalogId === CALC_CATALOG || catalogId === DATA_CATALOG) {
    const data = catalogId === DATA_CATALOG;
    const calc = data || catalogId === CALC_CATALOG;
    return {
      ok: true,
      protocolVersion: A2UI_PROTOCOL_VERSION,
      catalogId,
      ...(calc ? { calculation: {
        ...CALC_LIMITS,
        syntax: data ? 'Text.text、图表数值和表格数字单元格支持 {"@calc":{"op":"add|sub|mul","args":[...]}}，2 到 8 个参数，sub 限 2 个。可嵌套，参数可用安全整数或 @path 引用 Slider、数字 TextField、数字键 Table。' : '仅 Text.text 支持 {"@calc":{"op":"add|sub|mul","args":[...]}}。2 到 8 个参数，sub 限 2 个。可嵌套或用 @path 引用本卡 Slider、数字 TextField。输入及范围、步长限安全整数（默认步长 1）。',
        submission: '输入路径不可重叠。context 只声明要发送的原始输入或常量，不提交计算结果。',
      } } : {}),
      limits: { ...A2UI_LIMITS },
      bannedComponents: [...BANNED_COMPONENTS],
      components: {
        ...(data ? {
          Chart: { required: ['id', 'component', 'label', 'variant(bar|line|pie)', 'points([{label,value}])'],
            value: '安全整数、@path 或 @calc，饼图非负', limits: DATA_LIMITS },
          Table: { required: ['id', 'component', 'label', 'columns(string[])', 'rows([{cells:[...]}])'],
            optional: ['value(@path)'], cells: '每列统一为文本或数字（安全整数、@path、@calc），标签与文字 1~120 字符',
            selection: '绑定 value 时每行另需唯一 key（同类型字符串或安全整数），dataModel 初值须为有效 key。', limits: DATA_LIMITS },
        } : {}),
        Column: { required: ['id', 'component', 'children'], optional: ['gap(sm|md|lg)', 'align(start|center|end|stretch)'] },
        Row: { required: ['id', 'component', 'children'], optional: ['gap(sm|md|lg)', 'align', 'wrap(boolean)'] },
        Card: { required: ['id', 'component', 'child|children'], optional: ['title', 'subtitle'] },
        Divider: { required: ['id', 'component'], optional: ['label'] },
        Text: { required: ['id', 'component', calc ? 'text(string|@path|@calc)' : 'text(string|{"@path":"/..."})'], optional: ['variant(h1|h2|h3|body|caption|metric)', 'label'] },
        TextField: { required: ['id', 'component', 'label', 'value({"@path":"/..."})'], optional: ['variant(shortText|number|longText)', 'placeholder', 'helperText', 'required', 'min', 'max', 'step', 'minLength', 'maxLength'] },
        CheckBox: { required: ['id', 'component', 'label', 'value({"@path":"/..."})'], optional: ['helperText'] },
        ChoicePicker: { required: ['id', 'component', 'label', 'value({"@path":"/..."})', 'options([{label,value}])'], optional: ['variant(single|multiple)', 'required', 'helperText'] },
        Slider: { required: ['id', 'component', 'label', 'value({"@path":"/..."})', 'min', 'max'], optional: ['step', 'unit', 'helperText'] },
        DateTimeInput: { required: ['id', 'component', 'label', 'value({"@path":"/..."})'], optional: ['enableDate', 'enableTime', 'min', 'max', 'required', 'helperText'] },
        Button: { required: ['id', 'component', 'label|child', 'action({name,context})'], optional: ['variant(primary|secondary|ghost|danger)'] },
      },
      lifecycleRules: [
        '单次 emit 为原子事务；必须包含 id="root" 的根节点，总节点 <= 60、嵌套深度 <= 5。',
        '增量更新直接发送 updateComponents（按 id upsert）和/或 updateDataModel（JSON Pointer 局部更新，省略 value 表示删除该键）。',
        'deleteSurface 将 Surface 置为终态 deleted，同一会话内不可复活，重建请换新 surfaceId。',
        'Button.action.context 显式声明要回传给 Agent 的字段绑定，服务端只放行声明字段。',
      ],
      example: data ? comparisonExample() : calc ? subscriptionExample() : [
        { version: '1.0', createSurface: { surfaceId: 'plan-picker', catalogId: BASIC_SAFE_CATALOG, title: '方案确认' } },
        {
          version: '1.0',
          updateComponents: {
            surfaceId: 'plan-picker',
            components: [
              { id: 'root', component: 'Card', title: '方案确认', children: ['budget', 'mode', 'submit'] },
              { id: 'budget', component: 'Slider', label: '月度预算', value: { '@path': '/budget' }, min: 500, max: 10000, step: 500, unit: '元' },
              { id: 'mode', component: 'ChoicePicker', label: '偏好', value: { '@path': '/mode' }, variant: 'single', options: [{ label: '稳健', value: 'steady' }, { label: '进取', value: 'growth' }] },
              { id: 'submit', component: 'Button', label: '提交方案给 Agent', variant: 'primary', action: { name: 'submitPlan', context: { budget: { '@path': '/budget' }, mode: { '@path': '/mode' } } } },
            ],
          },
        },
        { version: '1.0', updateDataModel: { surfaceId: 'plan-picker', path: '/', value: { budget: 3000, mode: 'steady' } } },
      ],
    };
  }
  if (catalogId === COMPOUND_CATALOG) {
    return {
      ok: true,
      protocolVersion: A2UI_PROTOCOL_VERSION,
      catalogId: COMPOUND_CATALOG,
      components: {
        CompoundCard: { required: ['id="root"', 'component="CompoundCard"'], dataModel: { principal: '0..1e12', rate: '0..100', years: 'int 0..100' } },
      },
      example: [
        { version: '1.0', createSurface: { surfaceId: 'compound-1', catalogId: COMPOUND_CATALOG } },
        { version: '1.0', updateComponents: { surfaceId: 'compound-1', components: [{ id: 'root', component: 'CompoundCard' }] } },
        { version: '1.0', updateDataModel: { surfaceId: 'compound-1', path: '/', value: { principal: 1000, rate: 5, years: 10 } } },
      ],
    };
  }
  throw new A2uiError(
    `未知的 catalogId: ${String(catalogId)}；支持：${SUPPORTED_CATALOG_IDS.join(', ')}`,
    'A2UI_UNSUPPORTED_CATALOG',
    400,
    { supportedCatalogIds: [...SUPPORTED_CATALOG_IDS] }
  );
}
