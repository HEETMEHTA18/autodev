import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdtemp, open, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { publicUrl } from "./network.mjs";
import { escapeText } from "./markdown.mjs";

const maxReportSize = 8 * 1024 * 1024;

async function readFileBounded(path, maximum) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > maximum) throw new Error("Expected a regular file within the size limit.");
    const data = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await file.read(data, offset, data.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== info.size) throw new Error("File changed while it was being read.");
    return data.subarray(0, offset).toString("utf8");
  } finally {
    await file.close();
  }
}

function renderIndex(report, site) {
  if (report?.version !== "1.0.0-draft" || !Array.isArray(report.pages) ||
      !report.pages.length || report.pages.length > 8) {
    throw new Error("Use an AgentReady 1.0.0-draft JSON report containing audited pages.");
  }
  const age = Date.now() - Date.parse(report.assessedAt);
  if (!Number.isFinite(age) || age < -60_000 || age > 24 * 60 * 60_000) {
    throw new Error("Run a fresh audit. Reports used for AutoFix must be less than 24 hours old.");
  }
  const entry = publicUrl(report.url);
  if (entry.origin !== site.origin) throw new Error("The report origin must match --site.");
  const evidence = Array.isArray(report.findings) && report.findings.find((finding) => finding?.id === "llms");
  const indexUrl = new URL("/llms.txt", site).href;
  if (evidence?.status !== "warning" || !["HTTP 404", "HTTP 410"].includes(evidence.evidence) ||
      !Array.isArray(evidence.urls) || !evidence.urls.includes(indexUrl)) {
    throw new Error("Use a report that observed a missing /llms.txt.");
  }

  const links = new Map();
  for (const page of report.pages) {
    const url = publicUrl(page?.url);
    if (url.origin !== site.origin) throw new Error("The report includes an off-origin page.");
    if (url.search || links.has(url.href)) continue;
    const title = typeof page.title === "string" ? page.title.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim().slice(0, 240) : "";
    links.set(url.href, title || url.pathname);
  }
  if (!links.size) throw new Error("The report has no eligible public links without query parameters.");
  const title = links.get(entry.href) || site.hostname;
  return [
    "# " + escapeText(title),
    "",
    "## Public pages",
    "",
    ...Array.from(links, ([url, label]) => `- [${escapeText(label)}](<${url}>)`),
    "",
  ].join("\n");
}

async function destination(project, layout) {
  const root = await realpath(project);
  if (!(await lstat(root)).isDirectory()) throw new Error("--project must be a directory.");
  if (layout === "static") return root;
  if (layout !== "public") throw new Error("--layout must be public or static.");
  const directory = join(root, "public");
  if (!(await lstat(directory)).isDirectory()) throw new Error("public/ must be an existing directory, without symlinks.");
  return directory;
}

async function inspect(path, content) {
  let info;
  try { info = await lstat(path); } catch (error) {
    if (error.code === "ENOENT") return "create";
    throw error;
  }
  if (!info.isFile()) throw new Error("The output path already exists and is not a regular file.");
  if (await readFileBounded(path, 24_000) === content) return "unchanged";
  throw new Error("An existing llms.txt differs from this plan. Review and edit it manually.");
}

export async function runAutofix(command, { report, site, project, layout, approve }) {
  if (!["plan", "apply"].includes(command) || !report || !site || !project || !layout) {
    throw new Error("Usage: autofix <plan|apply> --report FILE --site URL --project DIR --layout <public|static> [--approve SHA256]");
  }
  const origin = publicUrl(site);
  if (origin.pathname !== "/" || origin.search) throw new Error("--site must be a website origin.");
  const text = await readFileBounded(report, maxReportSize);
  let source;
  try { source = JSON.parse(text); } catch { throw new Error("The report is not valid JSON."); }
  const content = renderIndex(source, origin);
  const directory = await destination(project, layout);
  const path = join(directory, "llms.txt");
  const digest = createHash("sha256").update(JSON.stringify([origin.origin, path, source.assessedAt, content])).digest("hex");
  if (command === "apply" && approve !== digest) {
    throw new Error("Approval digest does not match. Run plan and review the current preview.");
  }
  const state = await inspect(path, content);
  if (command === "plan" || state === "unchanged") return { state, path, digest, content };

  const temporary = await mkdtemp(join(directory, ".agentready-"));
  try {
    const prepared = join(temporary, "llms.txt");
    await writeFile(prepared, content, { flag: "wx", mode: 0o644 });
    if (await destination(project, layout) !== directory) throw new Error("The output directory changed. Run plan again.");
    try {
      await link(prepared, path);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      return { state: await inspect(path, content), path, digest, content };
    }
    return { state: "created", path, digest, content };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
