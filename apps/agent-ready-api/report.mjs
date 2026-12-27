import { escapeText } from "./markdown.mjs";

const profiles = {
  ecommerce: [15, 15, 20, 15, 15, 10, 10],
  saas: [20, 25, 10, 10, 0, 20, 15],
  documentation: [25, 40, 10, 0, 0, 20, 5],
  business: [25, 25, 10, 0, 0, 20, 20],
};

const categories = [
  "Discoverability", "Content readability", "Structured information", "Pricing and inventory",
  "Checkout accessibility", "Agent access and security", "Business policies",
];

const credit = { pass: 1, warning: 0.5, fail: 0 };
const sections = (report) => report.pages.flatMap((page) => page.headings.map((heading) => heading.text));
export const profileNames = ["auto", ...Object.keys(profiles)];

function selectProfile(report) {
  if (report.pages.some((page) => page.entities.some(({ types }) => types.includes("Product")))) return "ecommerce";
  if (sections(report).some((heading) => /api reference|documentation|developer guide/i.test(heading))) return "documentation";
  if (report.pages.some((page) => page.entities.some(({ types }) => types.includes("SoftwareApplication")))) return "saas";
  return "business";
}

function score(findings, profile) {
  let earned = 0;
  let assessedWeight = 0;
  let applicableWeight = 0;
  const breakdown = categories.map((name, index) => {
    const weight = profiles[profile][index];
    const relevant = findings.filter((finding) => finding.category === name && finding.status !== "not-applicable");
    const known = relevant.filter((finding) => Object.hasOwn(credit, finding.status));
    const points = known.reduce((total, finding) => total + credit[finding.status], 0);
    if (relevant.length) {
      earned += weight * points / relevant.length;
      assessedWeight += weight * known.length / relevant.length;
      applicableWeight += weight;
    }
    return { name, weight, score: known.length ? Math.round(100 * points / known.length) : null,
      coverage: relevant.length ? Math.round(100 * known.length / relevant.length) : null };
  });
  return { version: "1.0.0-draft", overall: assessedWeight ? Math.round(100 * earned / assessedWeight) : null,
    coverage: applicableWeight ? Math.round(100 * assessedWeight / applicableWeight) : 0, categories: breakdown };
}

const shown = (present, text) => present ? text : "Missing in the HTML response.";
const observed = (present) => present ? "pass" : "warning";
function resourceStatus(file, missing = "warning") {
  if (file?.available) return "pass";
  if (file && [200, 404, 410].includes(file.status)) return missing;
  return "unknown";
}

export function buildReport(crawl, requestedProfile) {
  const profile = requestedProfile === "auto" ? selectProfile(crawl) : requestedProfile;
  const findings = [];
  const add = (category, id, title, status, evidence, urls, remediation, impact, severity = "medium", effort = "low", convention = "established practice") =>
    findings.push({ category: categories[category], id, title, status, evidence, urls, remediation, impact, severity, effort, convention });
  const { files, pages, url } = crawl;
  for (const page of pages) {
    const affected = [page.url];
    add(0, "title", "Page title", observed(page.title), shown(page.title, page.title), affected,
      "Give each page a descriptive title.", "Agents use titles to identify relevant pages.");
    add(0, "canonical", "Canonical URL", observed(page.canonical), shown(page.canonical, page.canonical), affected,
      "Declare the preferred URL for the page.", "Canonical URLs identify the preferred copy.");
    add(0, "open-graph", "Open Graph title", observed(page.hasOpenGraph), shown(page.hasOpenGraph, "og:title is present."), affected,
      "Add an accurate og:title.", "Metadata helps systems label shared pages.", "low", "low", "optional convention");
    add(1, "main", "Main landmark", observed(page.hasMain), shown(page.hasMain, "Main landmark found."), affected,
      "Wrap primary content in a main landmark.", "A landmark helps agents locate primary content.");
    add(1, "language", "Document language", observed(page.hasLanguage), shown(page.hasLanguage, "HTML lang attribute is set."), affected,
      "Declare the document language on the html element.", "Assistive technology can select the correct language.");
    add(1, "image-alt", "Image text alternatives", page.imageCount ? observed(!page.missingAlt) : "not-applicable",
      `${page.missingAlt} of ${page.imageCount} images lack an alt attribute.`, affected,
      "Add appropriate alt text or mark decorative images with empty alt.", "Image text can convey information when pixels are unavailable.");
    add(1, "static-content", "Content in the initial response", page.text.length >= 80 ? "pass" : page.scripts ? "warning" : "unknown",
      `${page.text.length} readable characters and ${page.scripts} script elements in the HTML sample.`, affected,
      "Server-render critical text and links if they depend on JavaScript.", "HTTP-only agents depend on readable initial HTML.");
    add(2, "json-ld", "JSON-LD syntax and types", page.invalid ? "fail" : observed(page.entities.length),
      `${page.entities.length} typed nodes and ${page.invalid} invalid JSON blocks sampled.`, affected,
      "Correct JSON syntax and only publish metadata supported by the visible page.",
      "Structured evidence makes machine interpretation more reliable.");
  }
  const validSitemap = files.sitemaps.some(({ valid }) => valid);
  add(0, "sitemap", "XML sitemap", validSitemap ? "pass" : files.sitemaps.some(({ status }) => status === 0) ? "unknown" : "warning",
    files.sitemaps.map(({ status, valid }) => `HTTP ${status || "unavailable"}${valid ? ", XML parsed" : ""}`).join("; ") || "No sitemap was read.",
    files.sitemaps.map((file) => file.url), "Publish a valid XML sitemap with public canonical pages.", "A sitemap helps discover pages beyond common navigation.");
  add(0, "llms", "llms.txt", files.llms.available && !(files.llms.hasHeading && files.llms.hasLinks) ? "warning" : resourceStatus(files.llms),
    files.llms.issue ?? (files.llms.available ? "Text response checked for a title and absolute links." : `HTTP ${files.llms.status || "unavailable"}`),
    [files.llms.url], "Consider a curated index linking to key public pages.", "A maintained index can aid systems that opt in.", "low", "low", "experimental convention");
  add(1, "markdown", "Markdown negotiation", resourceStatus(files.markdown), files.markdown?.type || "No usable response.", [url],
    "If the host supports negotiation, serve text/markdown for an explicit Accept header and set Vary: Accept.",
    "Markdown can improve retrieval for clients that request it.", "low", "medium", "optional convention");
  add(5, "robots", "Crawler permissions", files.robots.available ? "pass" : "warning",
    files.robots.available ? "robots.txt was parsed and the entry page was allowed for AutoDevsAgentReady." : `HTTP ${files.robots.status}; no robots file was available.`,
    [files.robots.url], "Document crawler rules and make intended public paths discoverable.", "Agents can honor explicit access rules.");
  add(5, "https", "HTTPS entry point", url.startsWith("https:") ? "pass" : "fail", url, [url],
    "Expose public content over HTTPS.", "TLS authenticates the host and protects traffic in transit.", "high");
  add(5, "gateway", "Agent authentication and tool discovery", "unknown", "Requires an authorized integration review.", [url],
    "Review scoped credentials and published tool schemas with the site owner.", "Credentials control access to merchant-authorized data.", "high", "high");
  if (profile === "ecommerce") {
    const offers = pages.flatMap((page) => page.entities).filter(({ types }) => types.includes("Offer"));
    const complete = offers.filter(({ fields }) => fields.price && fields.priceCurrency && fields.availability);
    add(3, "offers", "Declared offer completeness", offers.length ? observed(complete.length === offers.length) : "unknown",
      `${complete.length} of ${offers.length} sampled Offer nodes declare price, currency and availability. Values are unverified.`,
      [...new Set(offers.map((offer) => offer.sourceUrl))], "Publish accurate offers and validate each value against its source.",
      "Offer fields support retrieval of price and stock.");
    add(4, "checkout", "Guest checkout", "unknown", "Public read-only crawl did not enter checkout.", [url],
      "Evaluate guest checkout in a merchant-authorized sandbox.", "Authentication and form requirements can prevent task completion.", "high", "high");
  } else if (profile === "saas") {
    add(3, "plans", "Subscription plan accuracy", "unknown", "Plan pricing has not been reconciled against a verified source.", [url],
      "Publish current plan terms and verify them against billing.", "Agents need accurate plan terms to compare subscriptions.");
  }
  add(6, "policies", "Policy discovery", "unknown",
    "Policy completeness requires verification against the relevant public terms.", [url],
    "Link to current terms and any applicable shipping or return policies.", "Agents need sufficient evidence to answer policy questions.");

  const generated = [
    "# " + escapeText(pages[0].title || new URL(url).hostname),
    "", "## Public pages", "",
    ...pages.map((page) => `- [${escapeText(page.title || new URL(page.url).pathname)}](<${page.url}>)`),
    "",
  ].join("\n");
  const markdown = pages.map((page) =>
    `# ${escapeText(page.title || "Page")}\n\nSource: <${page.url}>\n\n${page.markdown}\n`).join("\n");
  const scoreNow = score(findings, profile);
  const llmsFinding = findings.find(({ id }) => id === "llms");
  const fix = llmsFinding.status === "warning" && !files.llms.available && [404, 410].includes(files.llms.status)
    ? { status: "manual", path: "/llms.txt", before: `HTTP ${files.llms.status}`, after: generated,
      patch: ["diff --git a/llms.txt b/llms.txt", "new file mode 100644", "--- /dev/null", "+++ b/llms.txt",
        `@@ -0,0 +1,${generated.trimEnd().split("\n").length} @@`, ...generated.trimEnd().split("\n").map((line) => "+" + line), ""].join("\n"),
      estimatedScore: score(findings.map((finding) => finding === llmsFinding ? { ...finding, status: "pass" } : finding), profile).overall,
      instructions: "Review the proposed file, then publish it at the website root. For Next.js or Vite, add public/llms.txt. For other hosts, upload it at the document root using your deployment process.",
      rollback: "Remove the added file from the deployment and redeploy." } : null;
  return {
    url, profile, assessedAt: new Date().toISOString(), ...scoreNow, findings,
    pages: pages.map(({ url, title, description, headings, canonical, entities, extractedAt }) =>
      ({ url, title, description, headings, canonical, entities, extractedAt })),
    skipped: crawl.skipped, truncated: crawl.truncated, attempts: crawl.attempts, pageLimit: crawl.pageLimit,
    artifacts: [
      { name: "llms.txt", text: generated },
      { name: "site-content.md", text: markdown },
      { name: "llms-full.txt", text: generated + "\n" + markdown },
      { name: "observations.json", text: JSON.stringify({
        website: url, profile, pages: pages.map(({ url, title, description, extractedAt, entities }) =>
          ({ url, title, description, extractedAt, entities })),
      }, null, 2) },
    ],
    fix,
  };
}
