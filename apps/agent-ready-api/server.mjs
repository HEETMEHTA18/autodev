import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { crawl } from "./crawl.mjs";
import { publicUrl } from "./network.mjs";
import { buildReport, profileNames } from "./report.mjs";

const prefix = "/api/agent-ready/scans";
const maxJobs = 40;
const retentionMs = 10 * 60_000;

function send(response, status, payload, headers = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    ...headers,
  });
  response.end(JSON.stringify(payload));
}

function jsonBody(request) {
  return new Promise((resolve, reject) => {
    const length = Number(request.headers["content-length"]);
    if (!Number.isInteger(length) || length <= 0 || length > 4096) {
      request.resume();
      reject(new Error("Provide a JSON request of at most 4 KB."));
      return;
    }
    const buffers = [];
    request.on("data", (chunk) => buffers.push(chunk));
    request.on("end", () => {
      try { resolve(JSON.parse(Buffer.concat(buffers).toString("utf8"))); } catch { reject(new Error("Provide valid JSON.")); }
    });
    request.on("error", reject);
  });
}

export function createAgentReadyServer({
  runCrawl = crawl,
  allowedOrigin = process.env.AGENT_READY_ALLOWED_ORIGIN,
} = {}) {
  const jobs = new Map();
  const starts = new Map();
  const origins = new Set();

  return createServer({ requestTimeout: 10_000, headersTimeout: 5_000, maxHeaderSize: 8192 }, async (request, response) => {
    const { method, url, headers, socket } = request;
    if (headers.origin && headers.origin !== allowedOrigin) {
      return send(response, 403, { error: "This request origin is not allowed." });
    }
    if (headers.origin === allowedOrigin && allowedOrigin) {
      response.setHeader("Access-Control-Allow-Origin", allowedOrigin);
      response.setHeader("Vary", "Origin");
    }
    if (method === "OPTIONS" && headers.origin) {
      response.writeHead(204, {
        "Access-Control-Allow-Methods": "POST, GET, DELETE",
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
      });
      return response.end();
    }
    const now = Date.now();
    for (const [id, job] of jobs) {
      if (job.finishedAt && now - job.finishedAt > retentionMs) jobs.delete(id);
    }
    for (const [address, entry] of starts) {
      if (entry.until <= now) starts.delete(address);
    }

    if (method === "POST" && url === prefix) {
      if (headers["content-type"]?.split(";")[0].trim() !== "application/json") {
        return send(response, 415, { error: "A JSON request is required." });
      }
      const client = socket.remoteAddress;
      const rate = starts.get(client);
      if (rate?.count >= 6 || (!rate && starts.size >= 500) || jobs.size >= maxJobs || origins.size >= 3) {
        return send(response, 429, { error: "Scan capacity reached. Wait a moment and try again." }, { "Retry-After": "60" });
      }
      starts.set(client, { count: (rate?.count ?? 0) + 1, until: rate?.until ?? now + 60_000 });

      let target;
      let profile;
      try {
        const body = await jsonBody(request);
        target = publicUrl(body.url);
        if (target.search) throw new Error("Use a public URL without query parameters.");
        profile = body.profile ?? "auto";
        if (!profileNames.includes(profile)) throw new Error("Select a supported audit profile.");
      } catch (error) {
        return send(response, 400, { error: error instanceof Error ? error.message : "Invalid scan request." });
      }

      if (jobs.size >= maxJobs || origins.size >= 3 || origins.has(target.hostname)) {
        return send(response, 429, { error: "The crawler is busy. Wait a moment and try again." }, { "Retry-After": "30" });
      }
      const id = randomUUID();
      const token = randomBytes(32);
      const controller = new AbortController();
      const job = {
        token, controller,
        data: { state: "running", progress: { stage: "Starting audit", pages: 0, attempts: 0 } },
      };
      jobs.set(id, job);
      origins.add(target.hostname);
      send(response, 202, { id, token: token.toString("base64url") });

      try {
        const result = await runCrawl(target.href, {
          signal: controller.signal,
          onProgress(progress) { job.data.progress = progress; },
        });
        controller.signal.throwIfAborted();
        job.data = { state: "complete", report: buildReport(result, profile) };
      } catch (error) {
        job.data = controller.signal.aborted ? { state: "cancelled" } : {
          state: "failed", error: error instanceof Error ? error.message : "The audit could not complete.",
        };
      } finally {
        origins.delete(target.hostname);
        job.finishedAt = Date.now();
      }
      return;
    }

    const id = url?.startsWith(prefix + "/") ? url.slice(prefix.length + 1) : "";
    const job = jobs.get(id);
    const auth = headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/);
    if (!job || !auth || !timingSafeEqual(job.token, Buffer.from(auth[1], "base64url"))) {
      return send(response, 404, { error: "Scan not found or expired." });
    }
    if (method === "GET") return send(response, 200, job.data);
    if (method === "DELETE") {
      if (job.data.state === "running") job.controller.abort();
      return send(response, 200, { state: job.controller.signal.aborted ? "cancelled" : job.data.state });
    }
    return send(response, 405, { error: "Unsupported method." }, { Allow: "GET, DELETE" });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.AGENT_READY_PORT ?? 3001);
  createAgentReadyServer().listen(port, process.env.AGENT_READY_BIND ?? "127.0.0.1", () => {
    console.info(`AgentReady API is listening on port ${port}.`);
  });
}
