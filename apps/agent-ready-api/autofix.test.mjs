import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runAutofix } from "./autofix.mjs";

const site = "https://example.com/";
const data = {
  version: "1.0.0-draft", url: site, assessedAt: new Date().toISOString(),
  pages: [{ url: site, title: "Home" }, { url: site + "guide", title: "Setup\nGuide" }],
  findings: [{ id: "llms", status: "warning", evidence: "HTTP 404", urls: [site + "llms.txt"] }],
};

async function fixture(t) {
  const project = await mkdtemp(join(tmpdir(), "agentready-fix-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  await mkdir(join(project, "public"));
  const report = join(project, "report.json");
  await writeFile(report, JSON.stringify(data));
  return { report, site, project, layout: "public" };
}

test("command previews bytes, applies once, and reruns without overwriting", async (t) => {
  const config = await fixture(t);
  const path = join(config.project, "public", "llms.txt");
  const { digest, state } = await runAutofix("plan", config);
  assert.equal(state, "create");
  await assert.rejects(readFile(path), { code: "ENOENT" });
  assert.equal((await runAutofix("apply", { ...config, approve: digest })).state, "created");
  assert.match(await readFile(path, "utf8"), /\[Setup Guide\]/);
  assert.equal((await runAutofix("apply", { ...config, approve: digest })).state, "unchanged");
  await writeFile(path, "merchant edited");
  await assert.rejects(runAutofix("apply", { ...config, approve: digest }), /differs/);
  assert.equal(await readFile(path, "utf8"), "merchant edited");
});

test("rejects stale approval, unknown evidence, and a mismatched site", async (t) => {
  const config = await fixture(t);
  const { digest } = await runAutofix("plan", config);
  await assert.rejects(runAutofix("plan", { ...config, site: "https://example.org" }), /match/);
  await writeFile(config.report, JSON.stringify({ ...data, pages: [{ url: site, title: "Changed" }] }));
  await assert.rejects(runAutofix("apply", { ...config, approve: digest }), /digest does not match/);
  await writeFile(config.report, JSON.stringify({ ...data, findings: [] }));
  await assert.rejects(runAutofix("plan", config), /observed a missing/);
  await writeFile(config.report, JSON.stringify({ ...data, assessedAt: "2020-01-01T00:00:00Z" }));
  await assert.rejects(runAutofix("plan", config), /fresh audit/);
});

test("refuses symlink destinations and off-origin pages", async (t) => {
  const config = await fixture(t);
  const path = join(config.project, "public", "llms.txt");
  await symlink(config.report, path);
  await assert.rejects(runAutofix("plan", config), /not a regular file/);
  await rm(path);
  await rm(join(config.project, "public"), { recursive: true });
  await symlink(config.project, join(config.project, "public"), "dir");
  await assert.rejects(runAutofix("plan", config), /without symlinks/);
  await writeFile(config.report, JSON.stringify({ ...data, pages: [{ url: "https://example.org/" }] }));
  await assert.rejects(runAutofix("plan", { ...config, layout: "static" }), /off-origin/);
});

test("concurrent approved runs create a single complete file and exclude query links", async (t) => {
  const config = await fixture(t);
  config.layout = "static";
  await writeFile(config.report, JSON.stringify({ ...data, pages: [...data.pages, { url: site + "guide?ref=temporary" }] }));
  const plan = await runAutofix("plan", config);
  const states = await Promise.all(Array.from({ length: 3 }, () => runAutofix("apply", { ...config, approve: plan.digest })));
  assert.deepEqual(states.map(({ state }) => state).sort(), ["created", "unchanged", "unchanged"]);
  const contents = await readFile(join(config.project, "llms.txt"), "utf8");
  assert.equal(contents, plan.content);
  assert.doesNotMatch(contents, /\?ref=/);
});
