# AutoDevs AgentReady

AgentReady audits up to eight unique public HTML pages on one origin and shows what the crawler observed. Each report includes page-level evidence, a readiness score with coverage, and downloadable artifacts. Start with the final public URL, run the audit, and use the Findings filters to review a particular page or severity outcome. Save a baseline in Compare to evaluate a second audit during the same session. In Retrieval test, run the same deterministic keyword query on both audits and compare matched evidence, pages examined, and local search latency.

## Architecture

```mermaid
flowchart LR
  Browser -->|GET /agent-ready| Static[AutoDevs static website]
  Browser -->|POST and poll scans| Proxy[Same-origin reverse proxy]
  Proxy --> API[AgentReady Node service]
  API --> Jobs[Bounded in-memory jobs]
  API --> Crawler[DNS-pinned public HTTP crawler]
  Crawler --> Extract[HTML and JSON-LD observations]
  Extract --> Score[Versioned scoring and artifacts]
```

The service performs read-only HTTP requests. It has no database migrations or new authentication requirements. The scan credential provides access to that job only and is held in browser memory. Reports expire ten minutes after a job finishes or on restart. Export the report before leaving the page if you want to keep it.

## Local development

Use Node 22 or later, the repository's pinned pnpm version, and a network that permits public outbound HTTP and HTTPS from the service.

```sh
pnpm install --frozen-lockfile
AGENT_READY_ALLOWED_ORIGIN=http://localhost:3000 pnpm --filter agent-ready-api start
```

In another shell, build or run the site with the local API origin.

```sh
NEXT_PUBLIC_AGENT_READY_API_ORIGIN=http://localhost:3001 pnpm --filter website dev
```

Open `http://localhost:3000/agent-ready`. Use the same hostname in the page URL and the API's allowed-origin setting.

## Deployment

Build the existing website with `pnpm --filter website build` and deploy `apps/website/out` through the existing static hosting flow. For production, leave `NEXT_PUBLIC_AGENT_READY_API_ORIGIN` unset. On the public website origin, proxy `/api/agent-ready/*` to the Node service while preserving the path, HTTP method, body, and Authorization header. Keep the existing static host paths and security headers. The API should sit behind TLS and an edge rate limiter with a per-client policy. Requests behind the same reverse proxy share the API's socket-based rate limit. Configure host-level network policies that block local and cloud metadata destinations as a second layer.

Run one API process with `pnpm --filter agent-ready-api start`. Keep a single replica until job state is externalized or requests use sticky routing. Required production configuration and optional settings follow.

| Variable | Default | Purpose |
| --- | --- | --- |
| `AGENT_READY_ALLOWED_ORIGIN` | Unset | Exact browser origin, for example `https://autodevs.dev`. Required for browser scan creation. |
| `AGENT_READY_BIND` | `127.0.0.1` | API listen address. Set explicitly if the reverse proxy is on another host. |
| `AGENT_READY_PORT` | `3001` | API listen port. |
| `AGENT_READY_CONNECT_PROXY` | Unset | Optional operator-controlled HTTP CONNECT proxy for HTTPS destinations. The target sent to the proxy is the validated numeric IP. TLS verifies the original hostname. |
| `NEXT_PUBLIC_AGENT_READY_API_ORIGIN` | Same origin | Optional build-time API origin for local development. If used in production, explicitly configure the deployed CSP and TLS for that origin. |

Users can export JSON before rollback. Remove the API route mapping, stop the API, and redeploy the previous static build together. There is no persistent state to migrate.

## HTTP API

| Method and path | Input | Result |
| --- | --- | --- |
| `POST /api/agent-ready/scans` | JSON with `url` and optional `profile` | 202 with `id` and a job-specific `token` |
| `GET /api/agent-ready/scans/{id}` | Bearer job token | Running progress, completed report, failure, or cancellation |
| `DELETE /api/agent-ready/scans/{id}` | Bearer job token | Cancels an active crawl or returns its terminal state |

Input errors return HTTP 400, unsupported request media returns 415, and capacity limits return 429. Missing, invalid, or expired job credentials return 404. Browser requests from an unconfigured origin return 403. Do not log the Authorization header.

## Scoring model 1.0.0-draft

AutoDevs defines these weights for its own rubric. Scores use a bounded sample and should be compared using the same profile, rubric version, and similar assessment coverage. Profile auto-detection uses sampled Product or SoftwareApplication JSON-LD types and documentation heading patterns. Select a profile manually if that heuristic misses the site type.

| Category | E-commerce | SaaS | Documentation | Business |
| --- | ---: | ---: | ---: | ---: |
| Discoverability | 15 | 20 | 25 | 25 |
| Content readability | 15 | 25 | 40 | 25 |
| Structured information | 20 | 10 | 10 | 10 |
| Pricing and inventory | 15 | 10 | 0 | 0 |
| Checkout accessibility | 15 | 0 | 0 | 0 |
| Agent access and security | 10 | 20 | 20 | 20 |
| Business policies | 10 | 15 | 5 | 20 |

Pass earns full credit, warning earns half, and fail earns zero. Unknown findings receive no weight in the observed score and lower coverage. Not-applicable findings are excluded. Within each category its weight is divided evenly across applicable findings. The overall score divides earned weight by assessed weight. Coverage divides assessed weight by applicable weight. Optional and experimental conventions are labeled in the report.

## Security model and limits

- The crawler accepts public HTTP(S) hostnames on default ports. It validates every DNS result, pins each request to a validated address, and refuses off-origin redirects. Robots rules are checked before crawling and on every internal redirect. Rate limits, crawl depth, response size, requests, and execution time are bounded.
- Source content is parsed as data. HTML is never rendered or executed by the service or injected into the results page. JSON-LD values are marked unverified and retain source URLs and timestamps. The scan accepts no authentication credentials.
- Convert missing-llms.txt findings into a proposed file only when the site returned 404 or 410. The preview includes the proposed file and a downloadable Git patch. Approve the file before downloading either from the Remediation tab. The estimate assumes the finding would pass after publishing. It leaves other findings fixed in the calculation.
- The API stores scan results for ten minutes and supports three active origins. It does not persist client records or plan usage. Use edge controls before exposing the service publicly.

## Framework and protocol support

| Feature | Current coverage |
| --- | --- |
| Static HTML | Read-only audit and manual document-root deployment |
| Next.js and Vite-based React | Read-only initial HTML audit and manual public-directory deployment |
| WordPress, WooCommerce, Shopify, and other platforms | Read-only initial HTML audit if the public origin permits crawling. Deployment depends on the host. |
| JSON-LD and Open Graph | Syntax and presence checks. Merchant values remain unverified. |
| Markdown, llms.txt, robots.txt, XML sitemap | Read-only detection. Generated Markdown preserves sampled headings, lists, web links, tables and code blocks. Existing negotiation can be observed, with deployment managed by the site owner. |
| MCP, UCP, ACP, merchant APIs and payment flows | Integration support is pending. |

JavaScript rendering, LLM extraction and model-driven simulation, merchant ownership verification, GitHub remediation PRs, verified Schema.org generation, persistent scan history, scheduled monitoring, tenant gateway, merchant commerce adapters, agency tools, and billing remain open. Automated code changes and customer deployment are outside the current workflow.

## Troubleshooting

When a site redirects to a different hostname, enter the final URL. If the robots file is inaccessible, the audit stops. Browser challenges, access control, and JavaScript-only content can reduce the evidence available. If the UI reports that the service is unavailable, check the API listener, route mapping, allowed origin and security headers. If only outbound requests fail, test the service network's public egress and TLS trust chain.

## Verification

```sh
pnpm --filter agent-ready-api test
pnpm --filter website lint
pnpm --filter website typecheck
pnpm --filter website build
```


For a live browser smoke test, point `AGENT_READY_E2E_ORIGIN` at an already running web deployment and set `AGENT_READY_CHROMIUM` to the installed Chromium executable. When the frontend uses a different development API origin, set `AGENT_READY_E2E_API_ORIGIN` too. Run `pnpm --filter agent-ready-api test:e2e`. The smoke test audits the public IANA example site and checks the report, downloads, baseline, and retrieval workflow. Assign an existing directory to `AGENT_READY_SCREENSHOTS` to capture desktop and mobile screenshots.

## Apply an approved fix from the command line

Run these commands from the AutoDevs checkout after installing dependencies. Audit the public site and export its JSON report within 24 hours of the audit. Use `public` for a website with an existing `public/` directory (including Next.js and Vite) or `static` with the directory the host publishes. Start with a clean target Git working tree so you can review the generated file.

```sh
pnpm --filter agent-ready-api autofix plan \
  --report /absolute/path/agentready-report.json \
  --site https://example.com \
  --project /absolute/path/my-site \
  --layout public

pnpm --filter agent-ready-api autofix apply \
  --report /absolute/path/agentready-report.json \
  --site https://example.com \
  --project /absolute/path/my-site \
  --layout public \
  --approve PASTE_REVIEWED_PLAN_SHA256
```

The plan previews an `llms.txt` built from eligible same-origin pages in a report that observed HTTP 404 or 410 for that file. The apply command binds approval to the origin, destination and proposed bytes. It creates the file atomically, refuses symlink destinations or a differing existing file, and leaves identical files intact. Run your project's usual build, review and deploy the change, then re-audit the public origin. The command itself edits one local file. Remove that file from the next deployment to roll it back.
