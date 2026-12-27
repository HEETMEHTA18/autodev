import { hasUrlCredentials } from "./network.mjs";

const ignored = new Set(["head", "nav", "aside", "footer", "script", "style", "template", "noscript", "svg", "iframe", "form", "button", "input"]);
const block = new Set(["article", "blockquote", "div", "header", "main", "p", "section"]);
const maxOutput = 24_000;

export function escapeText(value) {
  return String(value).replace(/[\\`*_{}\[\]()<>#+.!|&]/g, "\\$&");
}

function attribute(node, name) {
  return node.attrs?.find((item) => item.name === name)?.value;
}

function codeFence(text) {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((part) => part.length));
  return "`".repeat(Math.max(3, longest + 1));
}

function renderedLink(href, label, base) {
  if (!href || !label) return label;
  try {
    const target = new URL(href, base);
    if (!["http:", "https:"].includes(target.protocol) || hasUrlCredentials(target)) return label;
    const destination = target.href.replace(/[<>\s]/g, (character) => encodeURIComponent(character));
    return `[${label}](<${destination}>)`;
  } catch {
    return label;
  }
}

function descendants(node, tag, stop) {
  const pending = [node];
  const found = [];
  let remainingNodes = 3500;
  while (pending.length && found.length < 30 && remainingNodes-- > 0) {
    const child = pending.pop();
    if (child.tagName === tag) found.push(child);
    else if (child === node || !stop.has(child.tagName)) {
      for (let i = (child.childNodes?.length ?? 0) - 1; i >= 0; i--) pending.push(child.childNodes[i]);
    }
  }
  return found;
}

export function renderMarkdown(root, base) {
  const budget = { nodes: 3500, characters: maxOutput };

  function render(node, depth = 0) {
    const tag = node.tagName;
    if (depth > 40 || budget.nodes-- <= 0 || budget.characters <= 0 || ignored.has(tag) ||
        attribute(node, "hidden") !== undefined || attribute(node, "aria-hidden") === "true") return "";
    if (node.nodeName === "#text") {
      const text = escapeText(node.value.replace(/\s+/g, " ").slice(0, budget.characters));
      budget.characters -= text.length;
      return text;
    }
    if (tag === "pre") {
      const text = collectCode(node, Math.min(4000, budget.characters));
      budget.characters -= text.length;
      const fence = codeFence(text);
      return `\n\n${fence}\n${text}\n${fence}\n\n`;
    }
    if (tag === "table") {
      const rows = descendants(node, "tr", new Set(["table"])).map((row) =>
        (row.childNodes ?? []).filter((cell) => cell.tagName === "th" || cell.tagName === "td")
          .slice(0, 15).map((cell) => render(cell, depth + 1).replace(/\s+/g, " ").trim()));
      if (!rows.length || !rows[0].length) return "";
      const width = rows[0].length;
      const line = (cells) => "| " + Array.from({ length: width }, (_, i) => cells[i] ?? "").join(" | ") + " |";
      return "\n\n" + [line(rows[0]), line(Array(width).fill("---")), ...rows.slice(1).map(line)].join("\n") + "\n\n";
    }
    const children = [];
    for (const child of node.childNodes ?? []) {
      if (budget.nodes <= 0 || budget.characters <= 0) break;
      children.push(render(child, depth + 1));
    }
    const content = children.join("");
    if (/^h[1-6]$/.test(tag)) {
      const heading = content.replace(/\s+/g, " ").trim();
      return heading ? `\n\n${"#".repeat(Math.min(6, Number(tag[1]) + 1))} ${heading}\n\n` : "";
    }
    if (tag === "a") return renderedLink(attribute(node, "href"), content.trim(), base);
    if (tag === "li") return content.trim() ? "\n- " + content.trim().replaceAll("\n", "\n  ") : "";
    if (tag === "br") return "\n";
    return block.has(tag) && content.trim() ? "\n\n" + content.trim() + "\n\n" : content;
  }
  return render(root).trim();
}

function collectCode(root, limit) {
  const pending = [root];
  const chunks = [];
  let length = 0;
  let remainingNodes = 1000;
  while (pending.length && length < limit && remainingNodes-- > 0) {
    const node = pending.pop();
    if (ignored.has(node.tagName)) continue;
    if (node.nodeName === "#text") {
      const part = node.value.slice(0, limit - length);
      chunks.push(part);
      length += part.length;
    }
    for (let i = (node.childNodes?.length ?? 0) - 1; i >= 0; i--) pending.push(node.childNodes[i]);
  }
  return chunks.join("").trimEnd();
}
