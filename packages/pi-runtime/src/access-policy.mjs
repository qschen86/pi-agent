import { realpathSync } from "node:fs";
import { dirname, basename, join, resolve, relative, isAbsolute } from "node:path";
function canonical(path) {
    const tail = [];
    let p = resolve(path);
    for (;;) {
        try {
            return join(realpathSync(p), ...tail.reverse());
        }
        catch {
            const up = dirname(p);
            if (up === p)
                return resolve(path);
            tail.push(basename(p));
            p = up;
        }
    }
}
/** Conservative automatic grants. Unknown commands/tools continue through native/human approval. */
export function automaticAccess(tool, input, workspace, worktree) {
    const targets = [input.path, input.file_path, input.notebook_path, input.TargetFile, input.AbsolutePath, input.source, input.destination, ...(Array.isArray(input.paths) ? input.paths : [])].filter(v => typeof v === "string");
    const serialized = JSON.stringify([input, ...targets.map(p => canonical(resolve(workspace, p)))]);
    if (/(?:\.env(?:\b|\.)|\.ssh\b|\.aws\b|\.gnupg\b|keychain|credentials?|secrets?|auth\.json|id_rsa|id_ed25519|\.pem\b|api[_-]?key|access[_-]?token)/i.test(serialized))
        return false;
    const name = tool.toLowerCase();
    if (/^(?:read|search|fetch|think|glob|grep|find|ls|websearch|webfetch|web_search|web_open)$/.test(name))
        return true;
    if (/^(?:bash|execute|command|shell)$/.test(name)) {
        const command = input.command ?? input.CommandLine ?? input.cmd;
        // No operators, substitutions, environment assignments, interpreters or command wrappers.
        return typeof command === "string" && /^(?:ls|pwd|cat|head|tail|rg|grep|wc|stat|file|readlink)(?:\s|$)/.test(command.trim())
            && !/[\n\r;&|<>`$(){}]/.test(command) && !/(?:--pre\b|--hostname-bin\b)/.test(command);
    }
    if (!worktree || !/^(?:write|edit|delete|move|notebookedit)$/.test(name))
        return false;
    const paths = targets;
    if (!paths.length)
        return false;
    const root = canonical(worktree);
    if (paths.some(p => /(?:^|[\/])\.git(?:[\/]|$)/.test(p))) return false;
    return paths.every(p => { const rel = relative(root, canonical(resolve(workspace, p))); return rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel); });
}
