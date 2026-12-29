/** Static Python read checks. The isolated checker parses AST only; it never executes model code. */
import { spawnSync } from 'node:child_process';

const CHECK = String.raw`
import ast, builtins, json, sys

SAFE_CALLS = {'print', 'len', 'str', 'int', 'float', 'bool', 'list', 'dict', 'tuple', 'set',
              'sorted', 'enumerate', 'range', 'sum', 'min', 'max', 'any', 'all', 'reversed', 'abs', 'round',
              'isinstance', 'zip'}
METHODS = {'get', 'items', 'values', 'keys', 'splitlines', 'split', 'rsplit', 'join', 'strip', 'lstrip', 'rstrip',
           'startswith', 'endswith', 'lower', 'upper', 'replace', 'find', 'rfind', 'count', 'isdigit',
           'sort', 'append', 'extend', 'add', 'setdefault', 'read', 'readline', 'readlines', 'close'}
PROTECTED = SAFE_CALLS | {'open', 'json', 'Exception', 'ValueError', 'KeyError', 'TypeError'}
NODES = (ast.Module, ast.Import, ast.alias, ast.Assign, ast.AnnAssign, ast.AugAssign, ast.Expr, ast.With, ast.withitem,
         ast.For, ast.If, ast.IfExp, ast.Try, ast.ExceptHandler, ast.Pass, ast.Break, ast.Continue,
         ast.Lambda, ast.arguments, ast.arg,
         ast.Name, ast.Load, ast.Store, ast.Constant, ast.List, ast.Tuple, ast.Set, ast.Dict,
         ast.Subscript, ast.Slice, ast.Call, ast.keyword, ast.Attribute, ast.BinOp, ast.UnaryOp,
         ast.BoolOp, ast.Compare, ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp, ast.comprehension,
         ast.JoinedStr, ast.FormattedValue, ast.Add, ast.Sub, ast.Mult, ast.Div, ast.FloorDiv, ast.Mod,
         ast.USub, ast.UAdd, ast.Not, ast.And, ast.Or, ast.Eq, ast.NotEq, ast.Lt, ast.LtE, ast.Gt, ast.GtE,
         ast.In, ast.NotIn, ast.Is, ast.IsNot)

def literal(node, values=None):
    return isinstance(node, ast.Constant) and isinstance(node.value, str) and (values is None or node.value in values)

def check(source):
    tree = ast.parse(source)
    nodes = list(ast.walk(tree))
    if len(nodes) > 2500:
        raise ValueError('too many nodes')
    parents = {child: parent for parent in nodes for child in ast.iter_child_nodes(parent)}
    bound = {n.id for n in nodes if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Store)}
    bound |= {n.name for n in nodes if isinstance(n, ast.ExceptHandler) and n.name}
    bound |= {n.arg for n in nodes if isinstance(n, ast.arg) and n.arg}
    paths = []
    for n in nodes:
        if not isinstance(n, NODES):
            raise ValueError('unsupported syntax')
        if isinstance(n, ast.Import):
            if any(a.name != 'json' or a.asname for a in n.names):
                raise ValueError('unsupported import')
        if isinstance(n, ast.arg) and (n.arg in PROTECTED or n.arg.startswith('_')):
            raise ValueError('protected arg name')
        if isinstance(n, ast.Name) and (n.id.startswith('_') or isinstance(n.ctx, ast.Store) and n.id in PROTECTED):
            raise ValueError('protected name')
        if isinstance(n, ast.Name):
            if n.id not in PROTECTED and (n.id not in bound or hasattr(builtins, n.id)):
                raise ValueError('unknown name')
            if n.id == 'open' and not (isinstance(parents.get(n), ast.Call) and parents[n].func is n):
                raise ValueError('indirect open')
        if isinstance(n, ast.ExceptHandler) and n.name and (n.name in PROTECTED or n.name.startswith('_')):
            raise ValueError('protected handler name')
        if isinstance(n, (ast.Assign, ast.AnnAssign, ast.AugAssign)):
            targets = n.targets if isinstance(n, ast.Assign) else [n.target]
            if any(not isinstance(t, (ast.Name, ast.Tuple, ast.List)) for t in targets):
                raise ValueError('unsupported assignment')
        if isinstance(n, ast.Attribute) and n.attr not in METHODS | {'load', 'loads', 'dumps', 'JSONDecodeError'}:
            raise ValueError('unsupported attribute')
        if isinstance(n, (ast.Attribute, ast.Subscript)) and isinstance(n.ctx, ast.Store):
            raise ValueError('indirect assignment')
        if not isinstance(n, ast.Call):
            continue
        if any(k.arg is None for k in n.keywords) or any(isinstance(a, ast.Starred) for a in n.args):
            raise ValueError('expanded arguments')
        if isinstance(n.func, ast.Name) and n.func.id == 'open':
            # Files must be literal, read-only paths; no fd access, custom opener or arbitrary mode.
            if not 1 <= len(n.args) <= 2 or not literal(n.args[0]):
                raise ValueError('nonliteral file')
            if len(n.args) == 2 and not literal(n.args[1], {'r', 'rt', 'rb'}):
                raise ValueError('write mode')
            for k in n.keywords:
                if k.arg == 'mode' and literal(k.value, {'r', 'rt', 'rb'}):
                    continue
                if k.arg in {'encoding', 'errors'} and literal(k.value):
                    continue
                raise ValueError('unsupported open option')
            paths.append(n.args[0].value)
        elif isinstance(n.func, ast.Name) and n.func.id in SAFE_CALLS:
            if n.func.id == 'print' and any(k.arg not in {'sep', 'end', 'flush'} for k in n.keywords):
                raise ValueError('print destination')
        elif isinstance(n.func, ast.Attribute):
            if isinstance(n.func.value, ast.Name) and n.func.value.id == 'json':
                if n.func.attr not in {'load', 'loads', 'dumps'} or any(k.arg not in {'ensure_ascii', 'indent', 'sort_keys'} for k in n.keywords):
                    raise ValueError('unsupported json call')
            elif n.func.attr not in METHODS:
                raise ValueError('unsupported method')
        else:
            raise ValueError('unsupported call')
    return paths

try:
    print(json.dumps({'paths': check(sys.stdin.read())}))
except Exception:
    sys.exit(1)
`;

/** Requires isolated startup, no site hooks/bytecode, and inline code; scripts/modules stay blocked. */
export function pythonReadOnlyPaths(args) {
  const flags = new Set();
  let i = 0;
  while (/^-[ISB]+$/.test(args[i] ?? '')) {
    for (const flag of args[i++].slice(1)) flags.add(flag);
  }
  if (!['I', 'S', 'B'].every(f => flags.has(f)) || args[i] !== '-c' || args.length !== i + 2) return undefined;
  const source = args[i + 1];
  if (typeof source !== 'string' || source.length > 24000) return undefined;
  const result = spawnSync('python3', ['-I', '-S', '-B', '-c', CHECK], {
    input: source, encoding: 'utf8', timeout: 1500, maxBuffer: 128 * 1024
  });
  if (result.error || result.status !== 0) return undefined;
  try {
    const value = JSON.parse(result.stdout);
    return Array.isArray(value.paths) && value.paths.every(p => typeof p === 'string') ? value.paths : undefined;
  } catch { return undefined; }
}
