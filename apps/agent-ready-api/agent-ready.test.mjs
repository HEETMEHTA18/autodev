import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { once } from "node:events";
import { crawl } from "./crawl.mjs";
import { extractPage } from "./extract.mjs";
import { isPublicAddress, publicUrl } from "./network.mjs";
import { buildReport } from "./report.mjs";
import { createAgentReadyServer } from "./server.mjs";

const site = "https://store.example.com";
const html = `<!doctype html><html lang="en"><head><title>Fixture store</title>
<link rel="canonical" href="/"><meta property="og:title" content="Fixture store">
<script type="application/ld+json">{"@type":"Product","name":"Trail bag","offers":{"@type":"Offer","price":25,"priceCurrency":"USD","availability":"https://schema.org/InStock"}}</script>
</head><body><nav>Unrelated navigation</nav><main><h1>Trail bag</h1><p>A waterproof hiking bag. The product description is available in the original HTML without JavaScript.</p>
<a href="/products">Products</a><a href="/restricted">Restricted</a><a href="/out">Redirect</a></main></body></html>`;
const fixture = {
  "/robots.txt": [200, "text/plain", "User-agent: AutoDevsAgentReady\nDisallow: /restricted\nSitemap: https://store.example.com/sitemap.xml"],
  "/llms.txt": [404, "text/plain", ""],
  "/sitemap.xml": [200, "application/xml", `<urlset><url><loc>${site}/products</loc></url></urlset>`],
  "/": [200, "text/html", html],
  "/products": [200, "text/html", html],
  "/out": [302, "text/plain", "", "https://other.example.com/"],
};

function fixtureReader(seen = [], overrides = {}) {
  return async (url) => {
    seen.push(url.href);
    assert.equal(url.origin, site);
    const [status, type, text, location] = overrides[url.pathname] ?? fixture[url.pathname] ?? [404, "text/plain", ""];
    return { status, type, text, location };
  };
}

test("enforces a public hostname and excludes reserved addresses", () => {
  assert.equal(publicUrl(site).hostname, "store.example.com");
  assert.throws(() => publicUrl("https://localhost"));
  assert.throws(() => publicUrl("https://store.example.com:8080"));
  assert.throws(() => publicUrl("file:///tmp/example"));
  const credentialedUrl = new URL(site);
  credentialedUrl.username = "fixture-user";
  assert.throws(() => publicUrl(credentialedUrl.href), /Credentials/);
  credentialedUrl.username = "";
  credentialedUrl.password = crypto.randomUUID();
  assert.throws(() => publicUrl(credentialedUrl.href), /Credentials/);
  for (const address of ["127.0.0.1", "10.0.0.1", "169.254.169.254", "100.64.0.1", "192.0.0.1", "::1", "fc00::1", "fe80::1", "::ffff:8.8.8.8"]) {
    assert.equal(isPublicAddress(address), false, address);
  }
  assert.equal(isPublicAddress("8.8.8.8"), true);
  assert.equal(isPublicAddress("2606:4700:4700::1111"), true);
});

test("extracts typed observations with provenance and without executing HTML", () => {
  const page = extractPage(html, site, "2026-01-01T00:00:00.000Z");
  assert.equal(page.title, "Fixture store");
  assert.equal(page.canonical, site + "/");
  assert.doesNotMatch(page.text, /Unrelated navigation|application\/ld/);
  const offer = page.entities.find(({ types }) => types.includes("Offer"));
  assert.deepEqual(offer.fields.price, {
    value: 25, sourceUrl: site, extractedAt: "2026-01-01T00:00:00.000Z",
    confidence: "declared", validation: "unverified",
  });
});

test("Markdown preserves document structure and sanitizes exported links", () => {
  const { markdown } = extractPage(`<main><h1>Getting started</h1>
    <p>Use the <a href="/guide">guide</a> or <a href="javascript:void(0)">other text</a>.</p>
    <table><tr><th>Name</th><th>Value</th></tr><tr><td>Color</td><td>Red</td></tr></table>
    <pre><code>const value = 1;</code></pre><aside>Unrelated sidebar</aside></main>`, site, "2026-01-01");
  assert.match(markdown, /## Getting started/);
  assert.ok(markdown.includes("[guide](<" + site + "/guide>)"));
  assert.match(markdown, /\| Name \| Value \|/);
  assert.match(markdown, /const value = 1;/);
  assert.doesNotMatch(markdown, /javascript:|Unrelated sidebar/);
});

test("honors robots, refuses off-origin redirects, deduplicates, and scores evidence", async () => {
  const seen = [];
  const result = await crawl(site, {
    signal: new AbortController().signal, onProgress() {}, read: fixtureReader(seen),
  });
  assert.equal(result.pages.length, 1);
  assert.equal(seen.includes(site + "/restricted"), false);
  assert.match(result.skipped.find((entry) => entry.url.endsWith("/out")).reason, /Redirect/);
  assert.match(result.skipped.find((entry) => entry.url.endsWith("/products")).reason, /Duplicate/);
  const report = buildReport(result, "auto");
  assert.equal(report.profile, "ecommerce");
  assert.equal(report.findings.find((finding) => finding.id === "checkout").status, "unknown");
  assert.equal(report.findings.find((finding) => finding.id === "sitemap").status, "pass");
  assert.ok(report.coverage < 100);
  assert.ok(report.fix.estimatedScore > report.overall);
  assert.equal(report.fix.after, report.artifacts[0].text);
  assert.ok(report.fix.patch.includes("+++ b/llms.txt"));
  assert.doesNotMatch(report.artifacts[1].text, /Unrelated navigation/);
  assert.equal(buildReport(result, "auto").overall, report.overall);
});

test("generated llms.txt clears the finding on a repeat crawl", async () => {
  const options = { signal: new AbortController().signal, onProgress() {}, pageLimit: 1 };
  const baseline = buildReport(await crawl(site, { ...options, read: fixtureReader() }), "business");
  const after = buildReport(await crawl(site, {
    ...options, read: fixtureReader([], { "/llms.txt": [200, "text/plain", baseline.fix.after] }),
  }), "business");
  assert.equal(after.findings.find((finding) => finding.id === "llms").status, "pass");
  assert.equal(after.overall, baseline.fix.estimatedScore);
  assert.equal(after.fix, null);
});

test("stops before fetching the entry when robots denies access", async () => {
  const seen = [];
  await assert.rejects(crawl(site, {
    signal: new AbortController().signal, onProgress() {},
    read: fixtureReader(seen, { "/robots.txt": [200, "text/plain", "User-agent: *\nDisallow: /"] }),
  }), /disallows/);
  assert.deepEqual(seen, [site + "/robots.txt"]);
});

let server;
let base;
before(async () => {
  server = createAgentReadyServer({
    allowedOrigin: "https://autodevs.dev",
    runCrawl: (url, options) => crawl(url, { ...options, read: fixtureReader() }),
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${server.address().port}/api/agent-ready/scans`;
});

after(() => new Promise((resolve) => server.close(resolve)));

async function startScan(url = site, origin = "https://autodevs.dev") {
  return fetch(base, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ url, profile: "auto" }),
  });
}

test("authorized API flow returns a real report and rejects unknown capability tokens", async () => {
  const started = await startScan();
  assert.equal(started.status, 202);
  const { id, token } = await started.json();
  const url = base + "/" + id;
  assert.equal((await fetch(url)).status, 404);
  assert.equal((await fetch(url, { headers: { Authorization: "Bearer " + "a".repeat(43) } })).status, 404);
  const headers = { Authorization: `Bearer ${token}` };
  let result;
  for (let i = 0; i < 50; i++) {
    const response = await fetch(url, { headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    result = await response.json();
    if (result.state !== "running") break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(result.state, "complete", JSON.stringify(result));
  assert.equal(result.report.pages[0].title, "Fixture store");
});

test("checks origins, rejects private URL input and permits cancellation", async () => {
  assert.equal((await startScan(site, "https://different.example.com")).status, 403);
  assert.equal((await startScan("http://127.0.0.1")).status, 400);
  const response = await startScan();
  assert.equal(response.status, 202);
  const { id, token } = await response.json();
  const url = base + "/" + id;
  const headers = { Authorization: `Bearer ${token}` };
  const cancelled = await fetch(url, { method: "DELETE", headers });
  assert.equal((await cancelled.json()).state, "cancelled");
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal((await (await fetch(url, { headers })).json()).state, "cancelled");
});
