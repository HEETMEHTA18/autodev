import { setTimeout as delay } from "node:timers/promises";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import robotsParser from "robots-parser";
import { crawlerName, publicUrl, readPublic } from "./network.mjs";
import { extractPage } from "./extract.mjs";

const sitemapParser = new XMLParser({ processEntities: false, parseTagValue: false });

function sitemapEntries(text) {
  if (/<!DOCTYPE|<!ENTITY/i.test(text) || XMLValidator.validate(text) !== true) return null;
  const xml = sitemapParser.parse(text);
  if (!(Object.hasOwn(xml, "urlset") || Object.hasOwn(xml, "sitemapindex"))) return null;
  const list = [xml.urlset?.url ?? xml.sitemapindex?.sitemap ?? []].flat();
  return { index: Boolean(xml.sitemapindex), locations: list.slice(0, 80)
    .map((entry) => entry?.loc).filter((location) => typeof location === "string") };
}

export async function crawl(input, { signal, onProgress, read = readPublic, pageLimit = 8, maxDepth = 2 }) {
  const start = publicUrl(input);
  const pinnedOrigin = start.origin;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(35_000)]);
  const pages = [];
  const skipped = [];
  const visited = new Set();
  const hashes = new Map();
  const queue = [{ url: start, depth: 0 }];
  const files = {};
  let lastRequest = 0;
  let rules;
  let attempts = 0;

  function withinScope(candidate, base = start) {
    try {
      const url = publicUrl(new URL(candidate, base).href);
      return url.origin === pinnedOrigin ? url : null;
    } catch {
      return null;
    }
  }

  async function request(url, { robots = false, accept } = {}) {
    for (let hop = 0; hop < 4; hop++) {
      if (!robots && rules.isAllowed(url.href, crawlerName) === false) {
        return { status: 0, issue: "Blocked by robots.txt", url: url.href };
      }
      let response;
      for (let retry = 0; retry < 2; retry++) {
        const interval = Math.max(250, (rules?.getCrawlDelay(crawlerName) ?? 0) * 1000);
        await delay(Math.max(interval - (Date.now() - lastRequest), retry * 700, 0), undefined, { signal: deadline });
        deadline.throwIfAborted();
        lastRequest = Date.now();
        try {
          response = await read(url, deadline, accept);
        } catch (error) {
          if (retry === 0 && error.code && !deadline.aborted) continue;
          throw error;
        }
        if (![502, 503, 504].includes(response.status)) break;
      }
      if (![301, 302, 303, 307, 308].includes(response.status)) return { ...response, url: url.href };
      const next = response.location && withinScope(response.location, url);
      if (!next) return { status: 0, issue: "Redirect left the requested origin", url: url.href };
      url = next;
    }
    return { status: 0, issue: "Redirect limit reached", url: url.href };
  }

  async function probe(url, options) {
    try {
      return await request(url, options);
    } catch {
      signal.throwIfAborted();
      return { status: 0, issue: "Request failed or timed out", url: url.href };
    }
  }

  const robotsUrl = new URL("/robots.txt", start);
  onProgress({ stage: "Checking crawler permissions", pages: 0, attempts: 0 });
  const robots = await probe(robotsUrl, { robots: true, accept: "text/plain" });
  const canReadRobots = robots.status === 200 && robots.type === "text/plain";
  files.robots = { url: robotsUrl.href, status: robots.status, available: canReadRobots };
  if (!canReadRobots && ![404, 410].includes(robots.status)) {
    throw new Error("Crawler permissions could not be verified. Enter the final public URL and try again.");
  }
  rules = robotsParser(robotsUrl.href, canReadRobots ? robots.text : "");
  if (rules.isAllowed(start.href, crawlerName) === false) {
    throw new Error("The website’s robots.txt disallows auditing the requested page.");
  }
  const crawlDelay = rules.getCrawlDelay(crawlerName);
  if (Number.isFinite(crawlDelay) && crawlDelay > 5) {
    throw new Error("The website requests a crawl delay longer than this audit supports.");
  }

  onProgress({ stage: "Discovering site resources", pages: 0, attempts: 0 });
  const llms = await probe(new URL("/llms.txt", start), { accept: "text/plain, text/markdown" });
  files.llms = {
    url: llms.url, status: llms.status, issue: llms.issue,
    available: llms.status === 200 && ["text/plain", "text/markdown"].includes(llms.type),
    hasHeading: /^#\s+\S/m.test(llms.text ?? ""),
    hasLinks: /\[[^\]]+\]\(<?https?:\/\//.test(llms.text ?? ""),
    text: llms.status === 200 && ["text/plain", "text/markdown"].includes(llms.type)
      ? llms.text.slice(0, 12_000) : null,
  };
  const sitemapUrls = [...new Set([...rules.getSitemaps(), "/sitemap.xml"])]
    .map((location) => withinScope(location)).filter(Boolean);
  const sitemapPages = [];
  const readSitemaps = new Set();
  const sitemapEvidence = [];
  for (const url of sitemapUrls) {
    if (readSitemaps.size >= 3 || deadline.aborted) break;
    if (readSitemaps.has(url.href)) continue;
    readSitemaps.add(url.href);
    const response = await probe(url, { accept: "application/xml, text/xml" });
    let entries;
    if (response.status === 200 && ["application/xml", "text/xml"].includes(response.type)) {
      try { entries = sitemapEntries(response.text); } catch { /* Invalid XML. */ }
    }
    sitemapEvidence.push({ url: url.href, status: response.status, valid: Boolean(entries), issue: response.issue });
    for (const location of entries?.locations ?? []) {
      const candidate = withinScope(location);
      if (candidate && entries.index) sitemapUrls.push(candidate);
      else if (candidate && sitemapPages.length < 50) sitemapPages.push(candidate);
    }
  }
  files.sitemaps = sitemapEvidence;

  onProgress({ stage: "Reading public HTML", pages: 0, attempts: 0 });
  let sitemapQueued = false;
  while (queue.length && !deadline.aborted && pages.length < pageLimit && attempts < pageLimit + 4) {
    const { url, depth } = queue.shift();
    if (visited.has(url.href)) continue;
    visited.add(url.href);
    attempts++;
    const response = await probe(url, { accept: "text/html, application/xhtml+xml" });
    if (response.status !== 200 || !["text/html", "application/xhtml+xml"].includes(response.type)) {
      skipped.push({ url: url.href, reason: response.issue ?? `HTTP ${response.status} (${response.type || "unknown type"})` });
      if (attempts === 1) break;
    } else {
      visited.add(response.url);
      const page = extractPage(response.text, response.url, new Date().toISOString());
      const duplicateOf = page.text ? hashes.get(page.contentHash) : undefined;
      if (duplicateOf) skipped.push({ url: page.url, reason: `Duplicate of ${duplicateOf}` });
      else {
        if (page.text) hashes.set(page.contentHash, page.url);
        pages.push(page);
        if (depth < maxDepth) {
          for (const link of page.links) {
            const candidate = withinScope(link);
            if (candidate && !visited.has(candidate.href) && queue.length < 100) {
              queue.push({ url: candidate, depth: depth + 1 });
            }
          }
        }
      }
    }
    if (!sitemapQueued && maxDepth > 0) {
      queue.splice(Math.min(3, queue.length), 0, ...sitemapPages.map((entry) => ({ url: entry, depth: 1 })));
      sitemapQueued = true;
    }
    onProgress({ stage: "Reading public HTML", pages: pages.length, attempts });
  }

  signal.throwIfAborted();
  if (!pages.length) throw new Error(`No public HTML could be audited. ${skipped[0]?.reason ?? "The crawl time limit was reached."}.`);
  const markdown = deadline.aborted ? null : await probe(start, { accept: "text/markdown" });
  files.markdown = markdown && { url: markdown.url, status: markdown.status, type: markdown.type,
    available: markdown.status === 200 && markdown.type === "text/markdown" && Boolean(markdown.text.trim()) };

  signal.throwIfAborted();
  return { url: start.href, pages, skipped, files, attempts, pageLimit,
    truncated: deadline.aborted || queue.some(({ url }) => !visited.has(url.href)) };
}
