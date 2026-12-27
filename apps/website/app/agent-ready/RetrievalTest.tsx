"use client";

import { useState, type FormEvent } from "react";
import { retrieve, type Page, type Scenario } from "./retrieval";
import styles from "./agent-ready.module.css";

type Result = ReturnType<typeof retrieve>;
type Run = { current: Result; previous: Result | null; query: string };

export default function RetrievalTest({ pages, baseline }: { pages: Page[]; baseline?: Page[] }) {
  const [scenario, setScenario] = useState<Scenario>("documentation");
  const [query, setQuery] = useState("");
  const [run, setRun] = useState<Run | null>(null);

  function test(event: FormEvent) {
    event.preventDefault();
    setRun({
      current: retrieve(pages, scenario, query),
      previous: baseline ? retrieve(baseline, scenario, query) : null,
      query: query.trim(),
    });
  }

  function result(label: string, value: Result) {
    return <div>
      <h4>{label}</h4>
      <p>{value.match ? "Match found" : "No match"} · {value.examined} sampled pages examined · {value.elapsedMs.toFixed(2)} ms</p>
      {value.match && <>
        <p><strong>{value.match.label}</strong> · {value.match.evidence}</p>
        <p className={styles.wrap}>{value.match.source}</p>
      </>}
    </div>;
  }

  return <section className={styles.artifact} aria-label="Retrieval test">
    <h3>Retrieval test</h3>
    <p>Test whether a repeatable keyword search can find evidence in this audit. Set a baseline in Compare to run the same search on both reports.</p>
    <form className={styles.filters} onSubmit={test}>
      <label>Scenario
        <select value={scenario} onChange={(event) => { setScenario(event.target.value as Scenario); setRun(null); }}>
          <option value="documentation">Find a page or documentation heading</option>
          <option value="product">Find a declared product by name</option>
        </select>
      </label>
      <label>Search terms
        <input value={query} required maxLength={120} onChange={(event) => { setQuery(event.target.value); setRun(null); }} />
      </label>
      <button disabled={!query.trim()}>Run retrieval test</button>
    </form>
    {run && <div aria-live="polite">
      <p>Results for “{run.query}”</p>
      {run.previous && result("Baseline audit", run.previous)}
      {result("Current audit", run.current)}
    </div>}
  </section>;
}
