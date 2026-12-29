import { describe, it, expect } from "vitest";
import { automaticAccess } from "../src/access-policy.js";
describe("shared automatic authorization", () => {
  it.each(["read", "Read", "search", "WebFetch", "ls"])("allows ordinary %s", name => {
    expect(automaticAccess(name, {path:"docs/a.md"}, "/work")).toBe(true);
    expect(automaticAccess(name, {path:".env"}, "/work")).toBe(false);
  });
  it.each(["command", "execute", "Bash", "bash"])("allows ls through %s", name => {
    expect(automaticAccess(name, {command:"ls -la ./docs"}, "/work")).toBe(true);
    for (const command of ["ls; touch x", "cat ~/.ssh/id_rsa", "rg --pre sh foo", "ls $(touch x)", "python script.py"]) expect(automaticAccess(name, {command}, "/work")).toBe(false);
  });
  it.each(["write", "Write", "edit", "delete"])("limits %s to current worktree", name => {
    expect(automaticAccess(name, {path:"src/a.ts"}, "/work/tree", "/work/tree")).toBe(true);
    for (const path of ["../a.ts", "/work/tree-other/a.ts", ".env"]) expect(automaticAccess(name, {path}, "/work/tree", "/work/tree")).toBe(false);
    expect(automaticAccess(name, {path:"a.ts"}, "/work/tree")).toBe(false);
  });
});
