"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import styles from "./agent-ready.module.css";
import RetrievalTest from "./RetrievalTest";
import type { Page } from "./retrieval";

type Job = { id: string; token: string };
type Progress = { stage: string; pages: number; attempts: number };
type Finding = {
  category: string; id: string; title: string; status: string; evidence: string;
  urls: string[]; remediation: string; impact: string; severity: string; effort: string; convention: string;
};
type Report = {
  url: string; profile: string; version: string; overall: number | null; coverage: number;
  categories: { name: string; weight: number; score: number | null; coverage: number | null }[];
  findings: Finding[];
  pages: Page[];
  skipped: { url: string; reason: string }[];
  truncated: boolean;
  attempts: number;
  pageLimit: number;
  artifacts: { name: string; text: string }[];
  fix: null | { status: string; path: string; before: string; after: string; patch: string; estimatedScore: number | null; instructions: string; rollback: string };
};
type JobStatus =
  | { state: "running"; progress: Progress }
  | { state: "complete"; report: Report }
  | { state: "failed"; error: string }
  | { state: "cancelled" };

const profiles = {
  auto: "Auto-detect", ecommerce: "E-commerce", saas: "SaaS",
  documentation: "Documentation", business: "General business",
};
const endpoint = (process.env.NEXT_PUBLIC_AGENT_READY_API_ORIGIN ?? "").replace(/\/$/, "") + "/api/agent-ready/scans";
const states = ["fail", "warning", "unknown", "pass", "not-applicable"];
const labels: Record<string, string> = { fail: "Fail", warning: "Warning", unknown: "Unknown", pass: "Pass", "not-applicable": "Not applicable" };
const initialProgress = { stage: "Starting audit", pages: 0, attempts: 0 };

function download(name: string, content: string, type = "text/plain") {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const element = document.createElement("a");
  element.href = url;
  element.download = name;
  element.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function api<T>(path: string, init: RequestInit): Promise<T> {
  const response = await fetch(endpoint + path, { ...init, cache: "no-store", credentials: "omit" });
  if (!response.headers.get("content-type")?.includes("application/json")) {
    throw new Error("The audit service is unavailable on this deployment.");
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "The audit service could not complete the request.");
  return data as T;
}

export default function AgentReady() {
  const [url, setUrl] = useState("");
  const [profile, setProfile] = useState("auto");
  const [job, setJob] = useState<Job | null>(null);
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [progress, setProgress] = useState(initialProgress);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [report, setReport] = useState<Report | null>(null);
  const [comparison, setComparison] = useState<Report | null>(null);
  const [filter, setFilter] = useState("all");
  const [pageFilter, setPageFilter] = useState("all");
  const [tab, setTab] = useState("Findings");
  const [approved, setApproved] = useState(false);
  const activeRequest = useRef<AbortController | null>(null);
  const busy = starting || Boolean(job);

  useEffect(() => {
    if (!job) return;
    const controller = new AbortController();
    let timer: number;
    let failures = 0;
    async function poll(scan: Job) {
      try {
        const status = await api<JobStatus>("/" + scan.id, {
          headers: { Authorization: "Bearer " + scan.token }, signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        failures = 0;
        if (status.state === "running") {
          setProgress(status.progress);
          timer = window.setTimeout(() => void poll(scan), 800);
          return;
        }
        if (status.state === "complete") {
          setReport(status.report);
          setTab("Findings");
        } else if (status.state === "failed") setError(status.error);
        else setNotice("The audit was cancelled.");
        setJob(null);
      } catch (error) {
        if (controller.signal.aborted) return;
        if (++failures < 3) {
          timer = window.setTimeout(() => void poll(scan), 1200);
          return;
        }
        setError(error instanceof Error ? error.message : "Could not retrieve the audit.");
        setJob(null);
      }
    }
    void poll(job);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [job]);

  useEffect(() => () => activeRequest.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    setStarting(true);
    setProgress(initialProgress);
    setError("");
    setNotice("");
    setFilter("all");
    setPageFilter("all");
    setApproved(false);
    try {
      const target = url.trim();
      const next = await api<Job>("", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: /^[a-z][a-z\d+.-]*:\/\//i.test(target) ? target : "https://" + target, profile }),
        signal: controller.signal,
      });
      setJob(next);
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "Could not start the audit.");
    } finally {
      setStarting(false);
    }
  }

  async function cancel() {
    if (!job || cancelling) return;
    setCancelling(true);
    try {
      await api("/" + job.id, { method: "DELETE", headers: { Authorization: "Bearer " + job.token } });
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not cancel the audit.");
    } finally {
      setCancelling(false);
    }
  }

  const findings = report?.findings.filter((finding) =>
    (filter === "all" || finding.status === filter) && (pageFilter === "all" || finding.urls.includes(pageFilter))
  ).sort((a, b) => states.indexOf(a.status) - states.indexOf(b.status));

  return (
    <main className={styles.root}>
      <section className={styles.hero}>
        <div className={styles.heroContent}>
          <p className={styles.eyebrow}>AUTODEVS / WEBSITE INTELLIGENCE</p>
          <h1>Agent<span>Ready</span></h1>
          <p>See what AI agents can discover, read, and verify on your website.</p>
          <form className={styles.form} onSubmit={submit}>
            <label>Website URL
              <input required value={url} onChange={(event) => setUrl(event.target.value)} maxLength={2048}
                inputMode="url" placeholder="https://your-website.com" disabled={busy} />
            </label>
            <label>Audit profile
              <select value={profile} onChange={(event) => setProfile(event.target.value)} disabled={busy}>
                {Object.entries(profiles).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            </label>
            <button className={styles.primary} disabled={busy}>{busy ? "Auditing…" : "Run audit"}</button>
          </form>
          <p className={styles.hint}>Public HTML only · Up to eight pages · Respects robots.txt</p>
          {busy && <div className={styles.progress} role="status">
            <span>{progress.stage} · {progress.pages} pages read · {progress.attempts} attempted</span>
            {job && <button onClick={cancel} disabled={cancelling}>{cancelling ? "Cancelling…" : "Cancel"}</button>}
          </div>}
          {error && <p className={styles.error} role="alert">{error}</p>}
          {notice && <p role="status">{notice}</p>}
        </div>
      </section>

      {report && <section className={styles.results} aria-label="Audit report">
        <header className={styles.resultHeader}>
          <div className={styles.score} aria-label={`Readiness score ${report.overall ?? "unavailable"} out of 100`}>
            <strong>{report.overall ?? "—"}</strong><span>/ 100</span>
          </div>
          <div>
            <h2>Readiness report</h2>
            <p className={styles.wrap}>{report.url}</p>
            <p>{profiles[report.profile as keyof typeof profiles]} · {report.coverage}% assessment coverage · {report.pages.length} pages sampled</p>
          </div>
          <button onClick={() => download("agentready-report.json", JSON.stringify(report, null, 2), "application/json")}>Export JSON</button>
        </header>
        <p className={styles.hint}>AutoDevs scoring model {report.version}. Coverage shows how much of the applicable rubric was assessed.</p>
        {report.truncated && <p role="status">The crawl reached a sample or time limit. Additional pages may contain other findings.</p>}
        <div className={styles.categories}>
          {report.categories.filter(({ weight }) => weight > 0).map(({ name, weight, score, coverage }) =>
            <article key={name}><h3>{name}</h3><strong>{score === null ? "—" : `${score}/100`}</strong>
              <p>{weight}% weight · {coverage ?? 0}% assessed</p></article>)}
        </div>

        <nav className={styles.tabs} aria-label="Report sections">
          {["Findings", "Content", "Remediation", "Retrieval test", "Compare"].map((label) =>
            <button key={label} aria-pressed={tab === label} onClick={() => setTab(label)}>{label}</button>)}
        </nav>
        {tab === "Findings" && <section aria-label="Findings">
          <div className={styles.filters}>
            <label>Status
              <select value={filter} onChange={(event) => setFilter(event.target.value)}>
                <option value="all">All statuses</option>
                {states.map((state) => <option key={state} value={state}>{labels[state]}</option>)}
              </select>
            </label>
            <label>Page
              <select value={pageFilter} onChange={(event) => setPageFilter(event.target.value)}>
                <option value="all">All pages</option>
                {report.pages.map((page) => <option key={page.url} value={page.url}>{page.title || new URL(page.url).pathname}</option>)}
              </select>
            </label>
          </div>
          {findings?.length === 0 && <p>No findings match these filters.</p>}
          {findings?.map((finding, index) => (
            <details key={finding.id + "-" + index} className={styles.finding}>
              <summary><strong>{finding.title}</strong><span data-status={finding.status}>{labels[finding.status]}</span></summary>
              <div className={styles.findingBody}>
                <p>{finding.category} · {finding.severity} severity · {finding.effort} effort · {finding.convention}</p>
                <p><strong>Evidence</strong> {finding.evidence}</p>
                <p><strong>Impact</strong> {finding.impact}</p>
                <p><strong>Remediation</strong> {finding.remediation}</p>
                <ul>{finding.urls.map((source) => <li className={styles.wrap} key={source}>{source}</li>)}</ul>
              </div>
            </details>
          ))}
          {!!report.skipped.length && <details className={styles.finding}>
            <summary><strong>Skipped pages</strong><span>{report.skipped.length}</span></summary>
            <ul className={styles.findingBody}>{report.skipped.map((entry, index) =>
              <li className={styles.wrap} key={index}>{entry.url} · {entry.reason}</li>)}</ul>
          </details>}
        </section>}
        {tab === "Content" && <section aria-label="Generated content">
          {report.artifacts.map((file) => <article className={styles.artifact} key={file.name}>
            <header><h3>{file.name}</h3><button onClick={() => download(file.name, file.text)}>Download</button></header>
            <pre>{file.text}</pre>
          </article>)}
        </section>}
        {tab === "Remediation" && <section aria-label="Remediation" className={styles.artifact}>
          {report.fix ? <>
            <h3>Publish {report.fix.path}</h3>
            <p>Manual deployment · Estimated score {report.fix.estimatedScore ?? "unavailable"} after a successful re-audit</p>
            <p>{report.fix.instructions}</p>
            <p>Current evidence · {report.fix.before}</p>
            <pre>{report.fix.after}</pre>
            <details><summary>Preview patch</summary><pre>{report.fix.patch}</pre></details>
            <p>{report.fix.rollback}</p>
            <label className={styles.check}><input type="checkbox" checked={approved} onChange={(event) => setApproved(event.target.checked)} /> Approve this file for download</label>
            <button disabled={!approved} onClick={() => download("llms.txt", report.fix!.after)}>Download approved file</button>
            <button disabled={!approved} onClick={() => download("llms.patch", report.fix!.patch)}>Download patch</button>
          </> : <p>This audit has no supported file remediation. Review the findings for recommended changes.</p>}
        </section>}
        {tab === "Retrieval test" && <RetrievalTest pages={report.pages} baseline={comparison?.pages} />}
        {tab === "Compare" && <section aria-label="Compare reports" className={styles.artifact}>
          <h3>Compare a second audit</h3>
          <p>Set this audit as the baseline, then audit the same site after changes or enter another public website. Use the same audit profile.</p>
          <button onClick={() => setComparison(report)}>Set baseline</button>
          {comparison && <div aria-live="polite">
            <p className={styles.wrap}>Baseline · {comparison.url} · {comparison.overall ?? "—"}/100 · {comparison.coverage}% coverage</p>
            <p className={styles.wrap}>Current · {report.url} · {report.overall ?? "—"}/100 · {report.coverage}% coverage</p>
            {comparison.profile === report.profile && comparison.version === report.version && comparison.overall !== null && report.overall !== null
              ? <p>Score change · {report.overall - comparison.overall} points</p>
              : <p>Use the same scoring profile and version to calculate a score change.</p>}
          </div>}
        </section>}
      </section>}
    </main>
  );
}
