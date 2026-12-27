import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import tls from "node:tls";
import { MIMEType } from "node:util";
import ipaddr from "ipaddr.js";

export const crawlerName = "AutoDevsAgentReady";

export function publicUrl(value) {
  if (typeof value !== "string" || value.length > 2048) throw new Error("Enter a valid website URL.");
  const url = new URL(value);
  const host = url.hostname;
  rejectUrlCredentials(url);
  if (!["http:", "https:"].includes(url.protocol) || url.port ||
      !host.includes(".") || host.endsWith(".") || ipaddr.isValid(host) ||
      /\.(localhost|local|internal|test|invalid|example|onion|home|lan|arpa)$/.test(host)) {
    throw new Error("Enter a public HTTP or HTTPS website hostname on its standard port.");
  }
  url.hash = "";
  return url;
}

export function hasUrlCredentials(url) {
  const authority = url.href.slice(url.protocol.length + 2).split(/[/?#]/, 1)[0];
  return authority.includes("@");
}

function rejectUrlCredentials(url) {
  if (hasUrlCredentials(url)) {
    throw new Error("Credentials in crawl URLs are forbidden.");
  }
}

export function isPublicAddress(address) {
  if (!ipaddr.isValid(address)) return false;
  const ip = ipaddr.parse(address);
  if (ip.range() !== "unicast") return false;
  if (ip.kind() !== "ipv6") return true;
  return ip.match(ipaddr.parse("2000::"), 3) &&
    !ip.match(ipaddr.parse("2001::"), 23) &&
    !ip.match(ipaddr.parse("3fff::"), 20);
}

async function resolveHost(host, signal) {
  signal.throwIfAborted();
  const addresses = await new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    lookup(host, { all: true }).then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", abort);
    });
  });
  if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) {
    throw new Error("The destination does not resolve exclusively to public addresses.");
  }
  return addresses.find(({ family }) => family === 4) ?? addresses[0];
}

function createPinnedAgent(transport, url, pinned, signal) {
  const agent = new transport.Agent({ keepAlive: false });
  const configuredProxy = process.env.AGENT_READY_CONNECT_PROXY;
  if (!configuredProxy) return agent;
  const proxy = new URL(configuredProxy);
  rejectUrlCredentials(proxy);
  if (proxy.protocol !== "http:" || proxy.pathname !== "/" ||
      proxy.search || proxy.hash || url.protocol !== "https:") {
    throw new Error("The configured crawl proxy requires an HTTP proxy URL and an HTTPS destination.");
  }

  agent.createConnection = (_options, callback) => {
    const authority = pinned.family === 6 ? `[${pinned.address}]:443` : `${pinned.address}:443`;
    const proxyAgent = new http.Agent({ keepAlive: false });
    const connect = http.request(proxy, {
      agent: proxyAgent, method: "CONNECT", path: authority, signal,
      headers: { host: authority }, maxHeaderSize: 8192,
    });
    connect.once("error", (error) => {
      proxyAgent.destroy();
      callback(error);
    });
    connect.once("connect", (response, socket, head) => {
      proxyAgent.destroy();
      if (response.statusCode !== 200 || head.length) {
        socket.destroy();
        callback(new Error("The crawl proxy rejected the destination."));
        return;
      }
      const connection = tls.connect({ socket, servername: url.hostname, rejectUnauthorized: true });
      const onError = (error) => callback(error);
      const abort = () => connection.destroy(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      connection.once("close", () => signal.removeEventListener("abort", abort));
      connection.once("error", onError);
      connection.once("secureConnect", () => {
        connection.removeListener("error", onError);
        callback(null, connection);
      });
      if (signal.aborted) abort();
    });
    connect.end();
  };
  return agent;
}

export async function readPublic(url, parentSignal, accept = "*/*") {
  url = publicUrl(url.href);
  const signal = AbortSignal.any([parentSignal, AbortSignal.timeout(4500)]);
  const pinned = await resolveHost(url.hostname, signal);
  const transport = url.protocol === "https:" ? https : http;
  const agent = createPinnedAgent(transport, url, pinned, signal);
  try {
    return await new Promise((resolve, reject) => {
      // Connect to the checked IP. Use the original hostname for HTTP routing and TLS identity.
      const request = transport.get({
        hostname: pinned.address,
        port: transport === https ? 443 : 80,
        servername: url.hostname,
        path: url.pathname + url.search,
        agent,
        signal,
        maxHeaderSize: 16_384,
        headers: { host: url.hostname, "user-agent": crawlerName, accept, "accept-encoding": "identity" },
      }, (response) => {
        const { statusCode: status, headers } = response;
        const location = headers.location;
        let type = "";
        let charset;
        try {
          const mime = new MIMEType(headers["content-type"] ?? "");
          type = mime.essence;
          charset = mime.params.get("charset") ?? undefined;
        } catch {
          // A missing or invalid media type cannot be used as crawl evidence.
        }
        if (status === 200 && headers["content-encoding"] && headers["content-encoding"] !== "identity") {
          resolve({ status: 0, issue: "Unsupported response encoding", location, type: "", text: "" });
          response.destroy();
          return;
        }
        if (status !== 200 || !/^(text\/|application\/(xhtml\+xml|xml)$)/.test(type)) {
          resolve({ status, location, type, text: "" });
          response.destroy();
          return;
        }
        const chunks = [];
        let bytes = 0;
        response.on("error", reject);
        response.on("data", (chunk) => {
          bytes += chunk.length;
          if (bytes > 768 * 1024) response.destroy(new Error("Response exceeded the crawl size limit."));
          else chunks.push(chunk);
        });
        response.on("end", () => {
          try {
            const text = new TextDecoder(charset).decode(Buffer.concat(chunks));
            resolve({ status, location, type, text });
          } catch (error) {
            reject(error);
          }
        });
      });
      request.on("error", reject);
    });
  } finally {
    agent.destroy();
  }
}
