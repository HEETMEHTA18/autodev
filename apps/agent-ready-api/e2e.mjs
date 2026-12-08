import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { resolve } from "node:path";

const root = new URL(process.env.AGENT_READY_E2E_ORIGIN ?? "http://localhost:3000").origin;
const apiOrigin = process.env.AGENT_READY_E2E_API_ORIGIN ? new URL(process.env.AGENT_READY_E2E_API_ORIGIN).origin : root;
const browser = await chromium.launch({ executablePath: process.env.AGENT_READY_CHROMIUM });
try {
  const page = await browser.newPage({ viewport: { width: 1350, height: 1000 }, acceptDownloads: true });
  page.setDefaultTimeout(12_000);
  await page.route("**/*", (route) => {
    const origin = new URL(route.request().url()).origin;
    return origin === root || origin === apiOrigin ? route.continue() : route.abort();
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(root + "/agent-ready");
  const output = process.env.AGENT_READY_SCREENSHOTS;
  await page.getByRole("heading", { name: "AgentReady", exact: true }).waitFor();
  await page.getByLabel("Website URL").fill("example.com");
  await page.getByRole("button", { name: "Run audit" }).click();
  await page.getByText("Readiness report", { exact: true }).or(page.locator("main [role=alert]")).waitFor({timeout: 55_000});
  assert.equal(await page.locator("main [role=alert]").count(), 0, (await page.locator("main [role=alert]").allTextContents()).join(" "));
  const readiness = page.getByRole("region", { name: "Audit report" });
  assert.match(await readiness.innerText(), /https:\/\/example\.com\//);
  assert.match(await readiness.innerText(), /assessment coverage/);
  await readiness.scrollIntoViewIfNeeded();
  if (output) await page.screenshot({ path: resolve(output, "audit-desktop.jpg"), type: "jpeg", quality: 82 });
  const [reportDownload] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Export JSON" }).click(),
  ]);
  assert.equal(reportDownload.suggestedFilename(), "agentready-report.json");
  await page.getByRole("button", { name: "Content", exact: true }).click();
  assert.match(await page.getByRole("region", { name: "Generated content" }).innerText(), /llms\.txt/);
  await page.getByRole("button", { name: "Remediation", exact: true }).click();
  await page.getByRole("checkbox", { name: "Approve this file for download" }).check();
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download approved file" }).click(),
  ]);
  assert.equal(file.suggestedFilename(), "llms.txt");
  const [patch] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download patch" }).click(),
  ]);
  assert.equal(patch.suggestedFilename(), "llms.patch");
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  await page.getByRole("button", { name: "Set baseline" }).click();
  assert.match(await page.getByRole("region", { name: "Compare reports" }).innerText(), /Score change · 0 points/);
  await page.getByRole("button", { name: "Retrieval test", exact: true }).click();
  await page.getByLabel("Search terms").fill("Example Domain");
  await page.getByRole("button", { name: "Run retrieval test" }).click();
  const retrieval = await page.getByRole("region", { name: "Retrieval test" }).innerText();
  assert.equal((retrieval.match(/Match found/g) ?? []).length, 2);
  console.log("Chromium smoke passed: public crawl, readiness report, JSON export, content preview, remediation approval/download, baseline, retrieval.");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Findings", exact: true }).click();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.evaluate(() => window.scrollTo(0, 0));
  if (output) await page.screenshot({ path: resolve(output, "audit-mobile.jpg"), type: "jpeg", quality: 82 });
  assert.deepEqual(errors, []);
  console.log("Mobile smoke passed at 390px without horizontal overflow.");
} finally {
  await browser.close();
}
