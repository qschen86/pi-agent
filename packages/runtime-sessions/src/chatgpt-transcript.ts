import { parse, type DefaultTreeAdapterTypes as Tree } from "parse5";
import type { ShareMessage } from "./chatgpt-share-render.js";

const omit = new Set(["head", "script", "template", "style", "noscript", "svg", "button", "input", "nav", "aside", "header", "footer"]);
const block = new Set(["p", "div", "br", "li", "pre", "blockquote", "tr", "h1", "h2", "h3", "h4", "h5", "h6"]);
const attr = (el: Tree.Element, key: string) => el.attrs.find(a => a.name === key)?.value;
function skip(el: Tree.Element) {
  return omit.has(el.tagName) || attr(el, "role") === "button" || attr(el, "aria-hidden") === "true"
    || el.attrs.some(a => ["hidden", "inert", "data-conversation-recovery", "data-message-attribution",
      "data-assistant-message-actions", "data-message-actions"].includes(a.name))
    || /(?:^|\s)(?:hidden|sr-only)(?:\s|$)/.test(attr(el, "class") ?? "")
    || /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(attr(el, "style") ?? "");
}

// Walk inert HTML only. Never combine recovery status rows with the active transcript.
function* visible(root: Tree.Node) {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop()!;
    if ("tagName" in node && skip(node)) continue;
    yield node;
    if ("childNodes" in node) for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]!);
  }
}

function textOf(node: Tree.Element, role: ShareMessage["role"]): string {
  const key = role === "user" ? "data-user-message-bubble" : "data-assistant-markdown-root";
  let body = node;
  for (const child of visible(node)) {
    if ("tagName" in child && attr(child, key) !== undefined) { body = child; break; }
  }
  const parts: string[] = [];
  for (const child of visible(body)) {
    if ("value" in child) parts.push(child.value);
    if ("tagName" in child && block.has(child.tagName)) parts.push(child.tagName === "p" ? "\n\n" : "\n");
    if ("tagName" in child && ["th", "td"].includes(child.tagName)) parts.push("\t");
  }
  return parts.join("").replace(/\n{3,}/g, "\n\n").trim();
}

export function extractTranscript(html: string): ShareMessage[] {
  if (!html.includes("data-conversation-transcript")) return [];
  const messages: ShareMessage[] = [];
  for (const node of visible(parse(html))) {
    if (!("tagName" in node) || attr(node, "data-conversation-transcript") === undefined) continue;
    for (const row of node.childNodes) {
      if (!("tagName" in row) || skip(row)) continue;
      const role = attr(row, "data-message-role");
      if (role !== "user" && role !== "assistant") continue;
      // Let Chromium finish hydration instead of accepting a partially loaded answer.
      for (const child of visible(row)) {
        if ("tagName" in child && attr(child, "aria-busy") === "true") return [];
      }
      const text = textOf(row, role);
      if (!text) return [];
      messages.push({ role, text });
    }
    if (messages.length) break;
  }
  return messages;
}
