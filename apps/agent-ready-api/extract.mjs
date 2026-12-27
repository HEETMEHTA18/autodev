import { parse } from "parse5";
import { createHash } from "node:crypto";
import { renderMarkdown } from "./markdown.mjs";
import { hasUrlCredentials } from "./network.mjs";

const ignored = new Set(["head", "nav", "aside", "footer", "script", "style", "template", "noscript", "svg", "iframe"]);
const productFields = ["name", "sku", "description", "price", "priceCurrency", "availability"];

function* elements(root) {
  const pending = [root];
  while (pending.length) {
    const node = pending.pop();
    if (node.tagName) yield node;
    for (let i = (node.childNodes?.length ?? 0) - 1; i >= 0; i--) pending.push(node.childNodes[i]);
  }
}

function attribute(node, name) {
  return node?.attrs?.find((item) => item.name === name)?.value;
}

function textContent(root, readable = false) {
  const pending = [root];
  const result = [];
  let length = 0;
  while (pending.length && length < 16_000) {
    const node = pending.pop();
    if (readable && (ignored.has(node.tagName) || attribute(node, "hidden") !== undefined ||
        attribute(node, "aria-hidden") === "true")) continue;
    if (node.nodeName === "#text") {
      result.push(node.value);
      length += node.value.length;
    }
    for (let i = (node.childNodes?.length ?? 0) - 1; i >= 0; i--) pending.push(node.childNodes[i]);
  }
  return result.join(" ").replace(/\s+/g, " ").trim().slice(0, 16_000);
}

function webLink(value, base) {
  if (!value) return null;
  try {
    const url = new URL(value, base);
    if (!["http:", "https:"].includes(url.protocol) || hasUrlCredentials(url)) return null;
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

function structuredFields(nodes, sourceUrl, extractedAt) {
  const entities = [];
  let invalid = 0;
  for (const node of nodes.filter((item) =>
    item.tagName === "script" && attribute(item, "type")?.trim().toLowerCase() === "application/ld+json"
  ).slice(0, 20)) {
    try {
      const raw = node.childNodes?.map((child) => child.value ?? "").join("") ?? "";
      const pending = [JSON.parse(raw)];
      let visited = 0;
      while (pending.length && entities.length < 40 && visited++ < 2000) {
        const value = pending.pop();
        if (!value || typeof value !== "object") continue;
        if (Array.isArray(value)) {
          for (const child of value.slice(0, 200)) pending.push(child);
          continue;
        }
        const types = [value["@type"]].flat().filter((type) => typeof type === "string")
          .map((type) => type.replace(/^https?:\/\/schema\.org\//, "").slice(0, 80));
        if (types.length) {
          const fields = {};
          for (const name of productFields) {
            const field = value[name];
            if (typeof field === "string" || (typeof field === "number" && Number.isFinite(field))) {
              fields[name] = { value: typeof field === "string" ? field.slice(0, 500) : field,
                sourceUrl, extractedAt, confidence: "declared", validation: "unverified" };
            }
          }
          entities.push({ types: types.slice(0, 10), fields, sourceUrl, extractedAt });
        }
        for (const key of ["@graph", "offers", "mainEntity", "itemListElement", "item"]) pending.push(value[key]);
      }
    } catch {
      invalid++;
    }
  }
  return { entities, invalid };
}

export function extractPage(html, url, extractedAt) {
  const nodes = [...elements(parse(html))];
  const first = (tag) => nodes.find((node) => node.tagName === tag);
  const contentRoot = first("main") ?? first("body");
  const text = textContent(contentRoot, true);
  const title = first("title") ? textContent(first("title")).slice(0, 300) : "";
  const description = attribute(nodes.find((node) => node.tagName === "meta" &&
    attribute(node, "name")?.toLowerCase() === "description") ?? {}, "content")?.slice(0, 500) ?? "";
  const headings = nodes.filter((node) => /^h[1-6]$/.test(node.tagName))
    .slice(0, 50).map((node) => ({ level: Number(node.tagName[1]), text: textContent(node, true).slice(0, 250) }));
  const links = [...new Set(nodes.filter((node) => node.tagName === "a")
    .slice(0, 600).map((node) => webLink(attribute(node, "href"), url)).filter(Boolean))];
  const canonical = webLink(attribute(nodes.find((node) => node.tagName === "link" &&
    attribute(node, "rel")?.toLowerCase().split(/\s+/).includes("canonical")) ?? {}, "href"), url);
  const content = structuredFields(nodes, url, extractedAt);
  const images = nodes.filter((node) => node.tagName === "img");
  return {
    url, extractedAt, title, description, text, headings, links, canonical,
    markdown: renderMarkdown(contentRoot, url),
    contentHash: createHash("sha256").update(text).digest("hex"),
    hasMain: Boolean(first("main") || nodes.some((node) => attribute(node, "role") === "main")),
    hasLanguage: Boolean(attribute(first("html"), "lang")?.trim()),
    hasOpenGraph: nodes.some((node) => node.tagName === "meta" &&
      attribute(node, "property")?.toLowerCase() === "og:title" && attribute(node, "content")?.trim()),
    imageCount: images.length,
    missingAlt: images.filter((node) => attribute(node, "alt") === undefined).length,
    scripts: nodes.filter((node) => node.tagName === "script").length,
    ...content,
  };
}
