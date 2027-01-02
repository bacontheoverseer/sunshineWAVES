import os from "os";
import { Readable } from "stream";
import dotenv from "dotenv";
dotenv.config();
import fs from "fs";
import path from "path";
import crypto from "crypto";
import net from "net";
import dns from "dns";
import { createServer, request } from "http";
import { Database } from "bun:sqlite";
import express from "express";
import compression from "compression";
import helmet from "helmet";
import { LRUCache } from "lru-cache";
import rateLimit from "express-rate-limit";
import cookieParser from "cookie-parser";
import { PostHog } from "posthog-node";
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-http";
import { LoggerProvider, BatchLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { server as wisp } from "@mercuryworkshop/wisp-js";
import aivenDb, { isAivenConfigured, createClusterListenerClient } from "./db.js";
import { renderStandaloneLegalHtml } from "./src/assets/scripts/core/legalDocs.js";
import {
  OXIUM_PARTNERS_KV_KEY,
  OXIUM_SYNC_KV_KEY,
  OXIUM_PROMOS_KV_KEY,
  normalizeOxiumSlug,
  sanitizeOxiumLinks,
  sanitizeOxiumOrigins,
  sanitizeOxiumFeatures,
  sanitizeOxiumColor,
  sanitizeOxiumUrl,
  sanitizePartnerRecord,
  filterSafeCloudSyncExport,
  isOriginAllowedForSite,
  renderOxiumAuthHtml,
  renderOxiumLinksHtml,
  renderOxiumSdkScript,
  renderOxiumDocsHtml,
  renderOxiumDocsMarkdown,
} from "./src/assets/scripts/core/oxiumServer.js";

let shuttingDown = false;

const baremuxPath = path.join(process.cwd(), "node_modules", "@mercuryworkshop", "bare-mux", "dist");
const epoxyPath = path.join(process.cwd(), "node_modules", "@mercuryworkshop", "epoxy-transport", "dist");
const libcurlPath = path.join(process.cwd(), "node_modules", "@mercuryworkshop", "libcurl-transport", "dist");

const PORT = parseInt(process.env.PORT || "3000", 10);
const NODE_ENV = process.env.NODE_ENV || "development";
const packageJsonPath = path.resolve("package.json");

const CACHING_ENABLED = NODE_ENV === "production";
const fileCache = CACHING_ENABLED
  ? new LRUCache({
    maxSize: parseInt(process.env.FILE_CACHE_MAX_MB || "32", 10) * 1024 * 1024,
    ttl: 1000 * 60 * 20,
    ttlAutopurge: true,
    sizeCalculation: (buf) => buf.length,
  })
  : null;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".xml": "application/xml",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json",
  ".wasm": "application/wasm",
};

function cachedRead(absPath) {
  if (!CACHING_ENABLED) {
    try {
      return fs.readFileSync(absPath);
    } catch {
      return null;
    }
  }
  let buf = fileCache.get(absPath);
  if (buf) return buf;
  try {
    buf = fs.readFileSync(absPath);
    fileCache.set(absPath, buf);
    return buf;
  } catch {
    return null;
  }
}

function sendCached(res, absPath, cacheControl, extraHeaders) {
  const buf = cachedRead(absPath);
  if (!buf) return false;
  const ext = path.extname(absPath).toLowerCase();
  res.setHeader("Content-Type", MIME_TYPES[ext] || "application/octet-stream");
  if (!res.getHeader("Cache-Control")) {
    res.setHeader("Cache-Control", cacheControl);
  }
  if (extraHeaders)
    for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v);
  res.setHeader("X-File-Cache", "HIT");
  res.send(buf);
  return true;
}

function cachedStatic(
  root,
  cacheControl = "public, max-age=31536000, immutable",
  opts = {},
) {
  return (req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    let relative;
    try {
      relative = decodeURIComponent(req.path).replace(/\\/g, "/");
    } catch {
      return next();
    }
    if (relative.includes("..")) return next();
    const absPath = path.join(root, relative);
    if (opts.noIndex && relative === "/") return next();
    if (sendCached(res, absPath, cacheControl)) return;
    if (!opts.noIndex) {
      const indexPath = path.join(absPath, "index.html");
      if (sendCached(res, indexPath, cacheControl)) return;
    }
    next();
  };
}

const apiLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 2000,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => {
    const p = String(req.path || "");
    return (
      p.startsWith("/chat/media/") ||
      p.startsWith("/ads/moderate-images") ||
      p.startsWith("/radon/") ||
      p.startsWith("/kazwire/") ||
      p.startsWith("/playables/") ||
      p.startsWith("/ugs/")
    );
  },
  message: { error: "too many requests, please try again later!" },
});

let location = "unknown";
let nodeGeoLat = null;
let nodeGeoLon = null;
let packageData = null;

try {
  packageData = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
} catch { }

const geoCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
const geoTimeout = geoCtrl ? setTimeout(() => geoCtrl.abort(), 5000) : null;
fetch("https://get.geojs.io/v1/ip/geo.json", geoCtrl ? { signal: geoCtrl.signal } : {})
  .then((res) => res.json())
  .then((data) => {
    if (data && data.country_code && data.region) {
      location = `${data.country_code}, ${data.region}`;
    }
    const parsedLat = Number(data?.latitude);
    const parsedLon = Number(data?.longitude);
    if (Number.isFinite(parsedLat) && Number.isFinite(parsedLon)) {
      nodeGeoLat = parsedLat;
      nodeGeoLon = parsedLon;
    }
  })
  .catch(() => { })
  .finally(() => { if (geoTimeout) clearTimeout(geoTimeout); });

const __dirname = process.cwd();
const srcPath = path.join(
  __dirname,
  NODE_ENV === "production" ? "dist" : "src",
);
const publicPath = path.join(__dirname, "public");
const buildFingerprint = (() => {
  const fallback = packageData?.version || "unknown";

  for (const dir of ["dist", "src"]) {
    try {
      const metaPath = path.join(__dirname, dir, "build-meta.json");
      const meta = JSON.parse(fs.readFileSync(metaPath, "utf-8"));
      if (typeof meta.build === "string" && meta.build.length > 0) {
        return meta.build;
      }
    } catch { }
  }

  try {
    const indexHtml = fs.readFileSync(path.join(__dirname, "src", "index.html"));
    return new Bun.CryptoHasher("sha1").update(indexHtml).digest("hex").slice(0, 8);
  } catch {
    return fallback;
  }
})();

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
const server = createServer(app);
const IDLE_CONNECTION_TIMEOUT_MS = Math.max(
  30 * 1000,
  Number(process.env.IDLE_KICK_MS) || 2 * 60 * 1000
);
const ASSET_CDN_BASE_URL = String(process.env.ASSET_CDN_BASE_URL || "")
  .trim()
  .replace(/\/+$/, "");

// Heavy video/streaming CDN blocklist to prevent Fly.io egress spikes
const BLOCKED_STREAMING_HOST_RE =
  /(^|\.)(googlevideo\.com|tiktokcdn\.com|tiktokcdn-us\.com|ttvnw\.net|nflxvideo\.net|vimeocdn\.com|twitchcdn\.net)$/i;
const BLOCKED_VIDEO_EXT_RE = /\.(mp4|m3u8|ts|webm|mkv)(?:$|\?)/i;
const MAX_PROXY_VIDEO_BYTES = 5 * 1024 * 1024; // 5 MB cap on video/* proxy responses
const MAX_WISP_CONNS_PER_IP = Math.max(4, Number(process.env.MAX_WISP_CONNS_PER_IP) || 16);

// 60-second proxy/Wisp egress telemetry
const proxyHostStats = new Map(); // hostname -> { count: number, blocked: number }
let wispWindowBytesOut = 0;
const wispConnsByIp = new Map(); // ip -> Set<Socket>

function recordProxyTargetHost(hostname, blocked = false) {
  const h = String(hostname || "").trim().toLowerCase().slice(0, 120);
  if (!h) return;
  const entry = proxyHostStats.get(h) || { count: 0, blocked: 0 };
  entry.count++;
  if (blocked) entry.blocked++;
  proxyHostStats.set(h, entry);
  if (proxyHostStats.size > 400) {
    const firstKey = proxyHostStats.keys().next().value;
    if (firstKey) proxyHostStats.delete(firstKey);
  }
}

// Configure Wisp server options with generous stream limits for fast browsing.
// Note: wisp-js@0.4.1 filter.mjs iterates `for (let stream of connection.streams)` when
// stream_limit_per_host !== -1, which throws TypeError because connection.streams is a plain object `{}`!
// Keep stream_limit_per_host = -1 so streams never crash silently in wisp-js.
try {
  if (wisp && wisp.options) {
    wisp.options.hostname_blacklist = [];
    wisp.options.stream_limit_per_host = -1;
    wisp.options.stream_limit_total = 256;
  }
} catch {}

// Non-spammy 60s summary of top 5 proxy/Wisp target hostnames (only logs when proxy traffic occurred)
const egressSummaryTimer = setInterval(() => {
  if (proxyHostStats.size === 0 && wispWindowBytesOut === 0) return;
  const top5 = Array.from(proxyHostStats.entries())
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 5)
    .map(([h, s]) => `${h}(${s.count}${s.blocked ? `,blocked:${s.blocked}` : ""})`)
    .join(", ");
  const wispMb = (wispWindowBytesOut / (1024 * 1024)).toFixed(2);
  console.log(`[EGRESS-HEAVY] 60s proxy summary | wisp_out=${wispMb}MB | top_hosts: ${top5 || "none"}`);
  proxyHostStats.clear();
  wispWindowBytesOut = 0;
}, 60 * 1000);
if (typeof egressSummaryTimer.unref === "function") {
  egressSummaryTimer.unref();
}

// Wake-up audit state: logs first 3 non-static requests after startup or >3m idle
let wakeAuditRemaining = 3;
let lastNonStaticRequestAt = Date.now();
const WAKE_IDLE_GAP_MS = 3 * 60 * 1000;
const STATIC_ASSET_EXT_RE = /\.(js|mjs|css|png|jpe?g|webp|avif|gif|svg|ico|woff2?|ttf|wasm|map|mp3|ogg|wav)$/i;

function getClientIpSimple(req, socket) {
  return String(
    req?.headers?.["fly-client-ip"] ||
      req?.headers?.["cf-connecting-ip"] ||
      (typeof req?.headers?.["x-forwarded-for"] === "string"
        ? req.headers["x-forwarded-for"].split(",")[0]
        : "") ||
      req?.ip ||
      socket?.remoteAddress ||
      "-"
  )
    .trim()
    .replace(/^::ffff:/, "");
}

function maybeLogWakeAudit(method, url, req, socket) {
  const now = Date.now();
  const cleanPath = String(url || "/").split("?")[0];
  if (STATIC_ASSET_EXT_RE.test(cleanPath) && method !== "UPGRADE") return;
  if (now - lastNonStaticRequestAt > WAKE_IDLE_GAP_MS) {
    wakeAuditRemaining = 3;
  }
  lastNonStaticRequestAt = now;
  if (wakeAuditRemaining > 0) {
    wakeAuditRemaining--;
    const host = req?.headers?.host || "-";
    const origin = req?.headers?.origin || req?.headers?.referer || "-";
    const ua = String(req?.headers?.["user-agent"] || "-").slice(0, 140);
    const ip = getClientIpSimple(req, socket);
    console.log(`[WAKE-AUDIT] ${method} ${url || "/"} | host=${host} | origin=${origin} | ua=${ua} | ip=${ip}`);
  }
}

server.keepAliveTimeout = 60 * 1000;
server.headersTimeout = 65 * 1000;
const connections = new Set();
server.on("connection", (conn) => {
  conn.__lastSocketActivityAt = Date.now();
  conn.__lastBytesRead = conn.bytesRead || 0;
  conn.__lastBytesWritten = conn.bytesWritten || 0;
  connections.add(conn);
  conn.on("close", () => connections.delete(conn));
});

server.on("upgrade", (req, socket, head) => {
  const clientIp = getClientIpSimple(req, socket);
  socket.__isUpgradedSocket = true;
  socket.__lastSocketActivityAt = Date.now();
  socket.__lastBytesRead = socket.bytesRead || 0;
  socket.__lastBytesWritten = socket.bytesWritten || 0;
  socket.on("error", () => {
    try { socket.destroy(); } catch {}
  });
  try {
    const bannedCheck =
      typeof getBannedUserFromReqSync === "function" ? getBannedUserFromReqSync(req) : null;
    if (bannedCheck?.banned) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
  } catch {}
  if (req.url && req.url.startsWith("/w/")) {
    let ipSet = wispConnsByIp.get(clientIp);
    if (!ipSet) {
      ipSet = new Set();
      wispConnsByIp.set(clientIp, ipSet);
    }
    if (ipSet.size >= MAX_WISP_CONNS_PER_IP) {
      socket.write("HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    ipSet.add(socket);
    socket.on("close", () => {
      const bw = socket.bytesWritten || 0;
      if (bw > socket.__wispLastBytesWritten) {
        wispWindowBytesOut += bw - socket.__wispLastBytesWritten;
      }
      ipSet.delete(socket);
      if (ipSet.size === 0) wispConnsByIp.delete(clientIp);
    });
    try {
      wisp.routeRequest(req, socket, head);
    } catch {
      try { socket.end(); } catch {}
    }
  } else {
    try { socket.end(); } catch {}
  }
});
const pageCache = new LRUCache({ max: parseInt(process.env.PAGE_CACHE_MAX || "50", 10), ttl: 1000 * 60 * 5 });

// Early vulnerability scanner blocker (drops bots immediately with empty 404 + Connection: close)
const SCANNER_PATH_RE =
  /^\/(?:\.env(?:\.|$)|\.git(?:\/|$)|wp-login\.php|wp-admin(?:\/|$)|xmlrpc\.php|phpinfo\.php|phpmyadmin(?:\/|$)|cgi-bin(?:\/|$)|boaform(?:\/|$)|HNAP1(?:\/|$))/i;

app.use((req, res, next) => {
  const p = req.path || "/";
  if (p === "/robots.txt") {
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=86400");
    return res.status(200).send("User-agent: *\nDisallow: /\n");
  }
  if (p === "/sitemap.xml" || p === "/sitemap_index.xml") {
    res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive, nosnippet, noimageindex");
    return res.status(404).end();
  }
  if (p === "/favicon.ico") {
    res.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    return res.status(200).send("<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect width='32' height='32' rx='8' fill='#2d6cdf'/><text x='16' y='22' font-size='18' font-family='sans-serif' font-weight='bold' text-anchor='middle' fill='white'>M</text></svg>");
  }
  if (SCANNER_PATH_RE.test(p)) {
    res.setHeader("Connection", "close");
    return res.status(404).end();
  }
  maybeLogWakeAudit(req.method, req.originalUrl || req.url, req, req.socket);

  // [EGRESS-HEAVY] Log any single HTTP response larger than 2 MB
  const startWritten = req.socket?.bytesWritten || 0;
  res.on("finish", () => {
    try {
      const contentLen = Number(res.getHeader("content-length") || 0);
      const sockDelta = Math.max(0, (req.socket?.bytesWritten || 0) - startWritten);
      const bytes = Math.max(contentLen, sockDelta);
      if (bytes >= 2 * 1024 * 1024) {
        console.log(
          `[EGRESS-HEAVY] ${req.method} ${req.originalUrl || req.url} | ${(bytes / (1024 * 1024)).toFixed(2)} MB | host=${req.headers?.host || "-"} | referer=${req.headers?.referer || "-"}`
        );
      }
    } catch {}
  });
  next();
});

app.use((req, res, next) => {
  if (req.path && req.path.startsWith("/stream/")) return next();
  // Do NOT set Cross-Origin-Embedder-Policy or Cross-Origin-Opener-Policy on top-level
  // pages: COEP causes Chromium to abort Service Worker proxy iframes (/b/s/r/* and /b/u/r/*)
  // with net::ERR_ABORTED whenever upstream responses lack a matching COEP header.
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  next();
});


// ==================== TAKO /stream/* RELAY (Mounted early before JSON/compression/security headers) ====================
const TAKO_API_ORIGIN = "https://tako.lyra.zip";
const TAKO_ALLOWED_METHODS = new Set(["GET", "HEAD", "POST"]);
const TAKO_FORWARD_HEADERS = [
  "accept", "accept-language", "content-type", "if-modified-since", "if-none-match", "if-range", "range",
  "sec-fetch-site", "user-agent", "x-tako-embed-session",
];
const TAKO_PASS_BACK_HEADERS = [
  "accept-ranges", "cache-control", "content-language", "content-length", "content-range", "content-security-policy",
  "content-type", "cross-origin-resource-policy", "etag", "last-modified", "permissions-policy", "referrer-policy",
  "retry-after", "vary", "x-content-type-options",
];
const TAKO_MAX_BODY = 256 * 1024;
const STREAM_CONFIG_KV_KEY = "stream_config_v1";

function getStreamConfig() {
  const fromKv = typeof kvGetJson === "function" ? kvGetJson(STREAM_CONFIG_KV_KEY, null) : null;
  const takoKey = String(fromKv?.takoKey || process.env.TAKO_KEY || "").trim();
  const tmdbKey = String(fromKv?.tmdbKey || process.env.TMDB_API_KEY || "").trim();
  return { takoKey, tmdbKey };
}

function readTakoPostBody(req) {
  return new Promise((resolve, reject) => {
    const cl = Number(req.headers["content-length"] || 0);
    if (cl > TAKO_MAX_BODY) return resolve(null);
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on("data", (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > TAKO_MAX_BODY) {
        settled = true;
        return resolve(null);
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, total));
    });
    req.on("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

app.use("/stream", async (req, res) => {
  if (!TAKO_ALLOWED_METHODS.has(req.method)) {
    res.setHeader("Allow", "GET, HEAD, POST");
    return res.status(405).end();
  }
  try {
    if (typeof ensureChatMetaReadyAsync === "function") {
      await ensureChatMetaReadyAsync().catch(() => {});
    }
  } catch {}
  const { takoKey } = getStreamConfig();
  if (!takoKey) {
    res.setHeader("Cache-Control", "no-store");
    return res.status(503).json({
      error: {
        code: "tako_not_configured",
        message: "TAKO_KEY is not configured yet. Add it in Admin Panel -> stream or set TAKO_KEY in .env.",
      },
    });
  }

  const viewerIp = getClientIpSimple(req, req.socket);
  const headers = new Headers({
    "x-tako-proxy": takoKey,
    "accept-encoding": "identity",
  });
  if (viewerIp && viewerIp !== "-") {
    headers.set("x-tako-viewer-ip", viewerIp);
  }
  for (const name of TAKO_FORWARD_HEADERS) {
    const val = req.headers[name];
    if (typeof val === "string" && val) {
      headers.set(name, val);
    } else if (Array.isArray(val) && val.length > 0) {
      headers.set(name, val.join(", "));
    }
  }

  let body;
  if (req.method === "POST") {
    try {
      body = await readTakoPostBody(req);
    } catch {
      return res.status(400).end();
    }
    if (body === null) {
      return res.status(413).end();
    }
  }

  const upstreamUrl = new URL("/stream" + (req.url || "/"), TAKO_API_ORIGIN);
  const ac = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) ac.abort();
  });

  let upstream;
  try {
    upstream = await fetch(upstreamUrl, {
      method: req.method,
      headers,
      body,
      redirect: "manual",
      signal: ac.signal,
    });
  } catch {
    if (!res.headersSent) return res.status(502).end();
    return;
  }

  if (upstream.status >= 300 && upstream.status < 400 && upstream.status !== 304) {
    const location = upstream.headers.get("location") || "";
    if (!location.startsWith("/stream/embed/")) {
      try { await upstream.body?.cancel(); } catch {}
      return res.status(502).end();
    }
    res.setHeader("location", location);
  }

  for (const name of TAKO_PASS_BACK_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) res.setHeader(name, value);
  }

  const restPath = (req.url || "/").split("?")[0];
  const isShared = restPath.startsWith("/assets/") || restPath.startsWith("/!cover!/");
  const curCc = String(res.getHeader("cache-control") || "");
  if (!isShared && !/no-store/i.test(curCc)) {
    res.setHeader("cache-control", "private, no-cache");
  }

  res.status(upstream.status);
  if (req.method === "HEAD" || !upstream.body) {
    return res.end();
  }
  try {
    const nodeStream = Readable.fromWeb(upstream.body);
    nodeStream.on("error", () => {
      if (!res.writableEnded) res.end();
    });
    nodeStream.pipe(res);
  } catch {
    if (!res.writableEnded) res.end();
  }
});

// Immediately block paused/banned accounts & devices from using Operation Cookie APIs/proxy
app.use((req, res, next) => {
  try {
    if (
      req.path === "/api/auth/logout" ||
      req.path === "/api/live/offline" ||
      req.path === "/api/moderation/access-status"
    ) {
      return next();
    }
    const bannedCheck =
      typeof getBannedUserFromReqSync === "function" ? getBannedUserFromReqSync(req) : null;
    if (bannedCheck?.banned) {
      if (req.path === "/api/live/stream") {
        res.setHeader("Content-Type", "text/event-stream");
        res.setHeader("Cache-Control", "no-cache");
        res.write(
          `data: ${JSON.stringify({
            type: "account:banned",
            paused: true,
            reason: "Moderation has paused your access to Operation Cookie.",
          })}\n\n`
        );
        return res.end();
      }
      if (
        req.path.startsWith("/api/") ||
        req.path.startsWith("/!!/") ||
        req.path.startsWith("/p/") ||
        req.path.startsWith("/!cover!/")
      ) {
        return res.status(403).json({
          success: false,
          paused: true,
          banned: true,
          error: "Moderation has paused your access to Operation Cookie.",
        });
      }
      // Let the app shell & static assets load so the undismissable moderation popup displays cleanly
    }
  } catch {}
  next();
});

// Mochi proxy: tries MOCHI_HOST:MOCHI_PORT first, with an in-process SSRF-safe
// fallback for /!cover!/ and /!!/ when mochi is not running (e.g. single-container 512MB deploys).
const MOCHI_HOST = process.env.MOCHI_HOST || "127.0.0.1";
const MOCHI_PORT = parseInt(process.env.MOCHI_PORT || "4000", 10);
const MOCHI_XOR_KEY = Buffer.from("q7Zx!9pL", "utf8");
const MOCHI_FALLBACK_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const mochiCoverCache = CACHING_ENABLED
  ? new LRUCache({
      maxSize: Math.min(16, Math.max(4, parseInt(process.env.COVER_CACHE_MAX_MB || "12", 10))) * 1024 * 1024,
      ttl: 1000 * 60 * 60 * 6,
      ttlAutopurge: true,
      sizeCalculation: (entry) => (entry?.body?.length || 0) + 192,
    })
  : null;
const mochiCoverFailCache = new LRUCache({
  max: 500,
  ttl: 1000 * 60,
  ttlAutopurge: true,
});
const mochiCoverInFlight = new Map();
const dnsValidationCache = new LRUCache({
  max: 500,
  ttl: 1000 * 60 * 10,
  ttlAutopurge: true,
});
let mochiDownUntil = 0;

function decodeMochiToken(token) {
  if (!token) return null;
  try {
    let b64 = token.replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4 !== 0) b64 += "=";
    const buf = Buffer.from(b64, "base64");
    for (let i = 0; i < buf.length; i++) {
      buf[i] ^= MOCHI_XOR_KEY[i % MOCHI_XOR_KEY.length];
    }
    const decoded = decodeURIComponent(buf.toString("utf8"));
    if (decoded.startsWith("http://") || decoded.startsWith("https://")) {
      return decoded;
    }
  } catch {}
  return null;
}

function decodeMochiTarget(reqUrl) {
  const isCover = reqUrl.startsWith("/!cover!/");
  const prefix = isCover ? "/!cover!/" : "/!!/";
  const rawTarget = reqUrl.slice(prefix.length);
  if (!rawTarget) return null;

  if (rawTarget.startsWith("http://") || rawTarget.startsWith("https://")) {
    return rawTarget;
  }

  const qIdx = rawTarget.indexOf("?");
  const pathOnly = (qIdx >= 0 ? rawTarget.slice(0, qIdx) : rawTarget).replace(/\/+$/, "");
  const outerQuery = qIdx >= 0 ? rawTarget.slice(qIdx) : "";
  const slashIdx = pathOnly.indexOf("/");
  const token = slashIdx >= 0 ? pathOnly.slice(0, slashIdx) : pathOnly;
  let remainder = slashIdx >= 0 ? pathOnly.slice(slashIdx + 1) : "";
  if (remainder.startsWith("!a!")) remainder = remainder.slice(3);

  const decodedBase = decodeMochiToken(token);
  if (decodedBase) {
    if (!remainder && !outerQuery) return decodedBase;
    try {
      let baseForJoin = decodedBase;
      const basePathNoQuery = baseForJoin.split("?")[0] || "";
      const lastSeg = basePathNoQuery.split("/").pop() || "";
      if (remainder && !baseForJoin.endsWith("/") && !lastSeg.includes(".")) {
        baseForJoin += "/";
      }
      const resolved = remainder ? new URL(remainder, baseForJoin).toString() : decodedBase;
      return outerQuery && !resolved.includes("?") ? `${resolved}${outerQuery}` : resolved;
    } catch {
      return decodedBase;
    }
  }

  try {
    const plain = decodeURIComponent(pathOnly);
    if (plain.startsWith("http://") || plain.startsWith("https://")) {
      return `${plain}${outerQuery}`;
    }
  } catch {}
  return null;
}

function isBlockedIp(ip) {
  if (!ip) return true;
  let addr = ip.toLowerCase().split("%")[0];
  if (addr.startsWith("::ffff:")) {
    const mapped = addr.slice(7);
    if (net.isIPv4(mapped)) {
      addr = mapped;
    } else if (mapped.includes(":")) {
      const parts = mapped.split(":");
      if (parts.length === 2) {
        const hi = parseInt(parts[0], 16);
        const lo = parseInt(parts[1], 16);
        if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
          addr = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
        }
      }
    }
  }
  if (net.isIPv4(addr)) {
    const o = addr.split(".").map((n) => parseInt(n, 10));
    if (o.length !== 4 || o.some((n) => Number.isNaN(n))) return true;
    if (o[0] === 0) return true; // 0.0.0.0/8
    if (o[0] === 10) return true; // 10.0.0.0/8
    if (o[0] === 127) return true; // 127.0.0.0/8 loopback
    if (o[0] === 169 && o[1] === 254) return true; // 169.254.0.0/16 link-local / metadata
    if (o[0] === 172 && o[1] >= 16 && o[1] <= 31) return true; // 172.16.0.0/12
    if (o[0] === 192 && o[1] === 168) return true; // 192.168.0.0/16
    if (o[0] === 100 && o[1] >= 64 && o[1] <= 127) return true; // 100.64.0.0/10 CGNAT
    if (o[0] >= 224) return true; // multicast / reserved
    return false;
  }
  if (net.isIPv6(addr)) {
    if (addr === "::" || addr === "::1") return true;
    const first = parseInt(addr.split(":")[0] || "0", 16);
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    return false;
  }
  return true;
}

async function validatePublicHttpUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return null;
  }
  if (net.isIP(host)) {
    return isBlockedIp(host) ? null : parsed;
  }
  const cachedAllowed = dnsValidationCache.get(host);
  if (typeof cachedAllowed === "boolean") {
    return cachedAllowed ? parsed : null;
  }
  try {
    const records = await dns.promises.lookup(host, { all: true });
    const allowed = Boolean(records && records.length > 0 && !records.some((r) => isBlockedIp(r.address)));
    dnsValidationCache.set(host, allowed);
    return allowed ? parsed : null;
  } catch {
    dnsValidationCache.set(host, false, { ttl: 1000 * 30 });
    return null;
  }
}

async function readLimitedResponseBuffer(upstreamRes, maxBytes) {
  const clHeader = parseInt(upstreamRes.headers.get("content-length") || "0", 10);
  if (clHeader > maxBytes) {
    try { await upstreamRes.body?.cancel(); } catch {}
    return null;
  }
  if (!upstreamRes.body) return Buffer.alloc(0);
  const reader = upstreamRes.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch {}
        return null;
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  return Buffer.concat(chunks, total);
}

async function handleMochiFallback(req, res) {
  const isCover = req.url.startsWith("/!cover!/");
  if (req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS") {
    return res.status(502).json({ error: "make sure mochi is running!" });
  }
  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
    return res.status(204).end();
  }

  const targetStr = decodeMochiTarget(req.url);
  if (!targetStr) {
    return res.status(400).json({ error: "invalid mochi target url" });
  }

  if (isCover && req.method === "GET") {
    const cached = mochiCoverCache?.get(targetStr);
    if (cached) {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Cache-Control", "public, max-age=604800, immutable");
      res.setHeader("Content-Type", cached.contentType || "application/octet-stream");
      if (cached.etag) res.setHeader("ETag", cached.etag);
      res.setHeader("X-Cache", "HIT");
      if (cached.etag && req.headers["if-none-match"] === cached.etag) {
        return res.status(304).end();
      }
      return res.status(cached.status).send(cached.body);
    }
    const failedStatus = mochiCoverFailCache.get(targetStr);
    if (failedStatus) {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Cache-Control", "public, max-age=60");
      return res.status(failedStatus).json({ error: "cover unavailable" });
    }
  }

  const fetchMochiUpstream = async () => {
    let currentUrl = await validatePublicHttpUrl(targetStr);
    if (!currentUrl) {
      return { status: 403, jsonError: "blocked target url" };
    }
    recordProxyTargetHost(currentUrl.hostname, false);

    const timeoutMs = isCover ? 7500 : 15000;
    const doFetch = (urlObj, includeReferer) => {
      const headers = {
        "User-Agent": MOCHI_FALLBACK_UA,
        Accept: isCover
          ? "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8"
          : "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      };
      if (includeReferer) {
        headers.Referer = `${urlObj.origin}/`;
      }
      return fetch(urlObj.toString(), {
        method: req.method === "HEAD" ? "HEAD" : "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
        headers,
      });
    };

    let upstreamRes = null;
    for (let hop = 0; hop < 5; hop++) {
      upstreamRes = await doFetch(currentUrl, true);
      if (isCover && upstreamRes.status === 403) {
        try { await upstreamRes.body?.cancel(); } catch {}
        upstreamRes = await doFetch(currentUrl, false);
      }
      if (upstreamRes.status >= 300 && upstreamRes.status < 400) {
        const loc = upstreamRes.headers.get("location");
        try { await upstreamRes.body?.cancel(); } catch {}
        if (!loc) break;
        const nextUrl = new URL(loc, currentUrl);
        currentUrl = await validatePublicHttpUrl(nextUrl.toString());
        if (!currentUrl) {
          return { status: 403, jsonError: "blocked redirect target" };
        }
        upstreamRes = null;
        continue;
      }
      break;
    }

    if (!upstreamRes) {
      return { status: 502, jsonError: "too many redirects" };
    }

    let contentType = upstreamRes.headers.get("content-type") || "application/octet-stream";
    if (!isCover && /^text\/plain\b/i.test(contentType) && /\.html?$/i.test(currentUrl.pathname)) {
      contentType = "text/html; charset=utf-8";
    }

    if (req.method === "HEAD") {
      try { await upstreamRes.body?.cancel(); } catch {}
      return { status: upstreamRes.status, contentType, body: null };
    }

    const maxBytes = isCover ? 5 * 1024 * 1024 : 64 * 1024 * 1024;
    const body = await readLimitedResponseBuffer(upstreamRes, maxBytes);
    if (!body) {
      return { status: 502, jsonError: "upstream response too large" };
    }

    const etag =
      isCover && upstreamRes.ok
        ? `"cov-${crypto.createHash("sha1").update(body).digest("hex").slice(0, 16)}"`
        : "";
    if (isCover) {
      if (upstreamRes.ok && body.length <= 1024 * 1024 && mochiCoverCache) {
        mochiCoverCache.set(targetStr, { status: upstreamRes.status, contentType, body, etag });
      } else if (!upstreamRes.ok && upstreamRes.status >= 400) {
        mochiCoverFailCache.set(targetStr, upstreamRes.status);
      }
    }
    return { status: upstreamRes.status, contentType, body, etag };
  };

  try {
    let result;
    if (isCover && req.method === "GET") {
      let pending = mochiCoverInFlight.get(targetStr);
      if (!pending) {
        pending = fetchMochiUpstream().finally(() => {
          mochiCoverInFlight.delete(targetStr);
        });
        mochiCoverInFlight.set(targetStr, pending);
      }
      result = await pending;
    } else {
      result = await fetchMochiUpstream();
    }

    if (result.jsonError) {
      return res.status(result.status).json({ error: result.jsonError });
    }
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Content-Type", result.contentType || "application/octet-stream");
    res.setHeader(
      "Cache-Control",
      isCover
        ? result.status >= 200 && result.status < 300
          ? "public, max-age=604800, immutable"
          : "public, max-age=60"
        : "public, max-age=600, stale-while-revalidate=86400",
    );
    if (result.etag) {
      res.setHeader("ETag", result.etag);
      if (req.headers["if-none-match"] === result.etag) {
        return res.status(304).end();
      }
    }
    if (req.method === "HEAD" || result.body === null) {
      return res.status(result.status).end();
    }
    return res.status(result.status).send(result.body);
  } catch (err) {
    if (isCover) {
      mochiCoverFailCache.set(targetStr, 502, { ttl: 1000 * 30 });
    }
    console.error(`mochi fallback failed for ${targetStr}: ${err?.message || err}`);
    if (!res.headersSent) {
      return res.status(502).json({ error: "upstream fetch failed" });
    }
    res.destroy();
  }
}

app.use((req, res, next) => {
  if (req.headers.upgrade && req.headers.upgrade.toLowerCase() === 'websocket') return next();
  if (!req.url.startsWith("/!!/") && !req.url.startsWith("/!cover!/")) return next();

  if (Date.now() < mochiDownUntil && (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS")) {
    return void handleMochiFallback(req, res);
  }

  const options = {
    hostname: MOCHI_HOST,
    port: MOCHI_PORT,
    path: req.url,
    method: req.method,
    headers: req.headers,
  };

  const proxyReq = request(options, (proxyRes) => {
    proxyRes.on("error", () => res.destroy());
    res.on("error", () => proxyRes.destroy());
    res.writeHead(proxyRes.statusCode, proxyRes.headers);
    proxyRes.pipe(res);
  });

  proxyReq.on("error", (e) => {
    mochiDownUntil = Date.now() + 120000;
    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
      return void handleMochiFallback(req, res);
    }
    console.error(`mochi forwarding failed: ${e.message}`);
    if (!res.headersSent)
      res.status(502).json({ error: "make sure mochi is running!" });
    else res.destroy();
  });

  req.on("error", () => proxyReq.destroy());
  req.pipe(proxyReq);
});

// Dev-only proxy: nuru
app.use((req, res, next) => {
  if (NODE_ENV !== "development") return next();
  if (req.headers.upgrade && req.headers.upgrade.toLowerCase() === 'websocket') return next();

  let targetPort = 0;
  let label = "";

  if (req.url.startsWith("/w/")) {
    targetPort = 8080;
    label = "nuru";
  }

  if (!targetPort) return next();

  const options = {
    hostname: "127.0.0.1",
    port: targetPort,
    path: req.url,
    method: req.method,
    headers: req.headers,
  };

  const proxyReq = request(options, (proxyRes) => {
    proxyRes.on("error", () => res.destroy());
    res.on("error", () => proxyRes.destroy());
    res.writeHead(proxyRes.statusCode, proxyRes.headers);
    proxyRes.pipe(res);
  });

  proxyReq.on("error", (e) => {
    console.error(`${label} forwarding failed: ${e.message}`);
    if (!res.headersSent)
      res.status(502).json({ error: `make sure ${label} is running!` });
    else res.destroy();
  });

  req.on("error", () => proxyReq.destroy());
  req.pipe(proxyReq);
});

// Server-side SSRF-safe HTTP rewriting proxy (`/p/<token>/`) so plain HTTP origins
// (where browsers block Service Workers) can still search and browse websites cleanly.
function encodeMochiToken(rawUrl) {
  const buf = Buffer.from(encodeURIComponent(String(rawUrl)), "utf8");
  for (let i = 0; i < buf.length; i++) {
    buf[i] ^= MOCHI_XOR_KEY[i % MOCHI_XOR_KEY.length];
  }
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function toHttpProxyUrl(rawRef, baseUrl) {
  if (!rawRef || typeof rawRef !== "string") return rawRef;
  const trimmed = rawRef.trim();
  if (
    !trimmed ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("/p/") ||
    trimmed.startsWith("/!!/") ||
    /^(?:data|blob|javascript|mailto|tel|sms|about):/i.test(trimmed)
  ) {
    return rawRef;
  }
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
      return rawRef;
    }
    return `/p/${encodeMochiToken(resolved.href)}/`;
  } catch {
    return rawRef;
  }
}

function decodeHttpProxyTarget(reqUrl) {
  const qIdx = reqUrl.indexOf("?");
  const rawPath = qIdx >= 0 ? reqUrl.slice(0, qIdx) : reqUrl;
  const searchPart = qIdx >= 0 ? reqUrl.slice(qIdx) : "";
  const cleanPath = rawPath.replace(/^\/+/, "");
  if (!cleanPath) return null;

  const slashIdx = cleanPath.indexOf("/");
  const token = slashIdx === -1 ? cleanPath : cleanPath.slice(0, slashIdx);
  const subPath = slashIdx === -1 ? "" : cleanPath.slice(slashIdx + 1);

  let baseDecoded = decodeMochiToken(token);
  if (!baseDecoded) {
    try {
      const candidate = decodeURIComponent(token);
      if (candidate.startsWith("http://") || candidate.startsWith("https://")) {
        baseDecoded = candidate;
      }
    } catch {}
  }
  if (!baseDecoded) return null;

  try {
    let baseForResolution = baseDecoded;
    if (subPath && !subPath.startsWith("/")) {
      try {
        const parsedBase = new URL(baseDecoded);
        if (!parsedBase.pathname.endsWith("/")) {
          const lastSeg = parsedBase.pathname.split("/").pop() || "";
          if (!lastSeg.includes(".")) {
            parsedBase.pathname += "/";
            baseForResolution = parsedBase.href;
          }
        }
      } catch {}
    }
    const targetObj = subPath
      ? new URL(subPath, baseForResolution)
      : new URL(baseDecoded);
    if (searchPart) {
      if (subPath) {
        return new URL(subPath + searchPart, baseForResolution).href;
      }
      const incomingParams = new URLSearchParams(searchPart.slice(1));
      for (const key of new Set(incomingParams.keys())) {
        targetObj.searchParams.delete(key);
        for (const val of incomingParams.getAll(key)) {
          targetObj.searchParams.append(key, val);
        }
      }
    }
    return targetObj.href;
  } catch {
    return baseDecoded;
  }
}

function rewriteCssUrls(cssText, baseUrl) {
  if (!cssText) return cssText;
  let out = cssText.replace(
    /@import\s+(["'])([^"']+)\1/gi,
    (_m, q, ref) => `@import ${q}${toHttpProxyUrl(ref, baseUrl)}${q}`
  );
  out = out.replace(
    /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s"']+))\s*\)/gi,
    (m, dq, sq, uq) => {
      const ref = dq ?? sq ?? uq ?? "";
      const rewritten = toHttpProxyUrl(ref, baseUrl);
      if (rewritten === ref) return m;
      return `url("${rewritten}")`;
    }
  );
  return out;
}

function buildHttpProxyClientShim(realUrl) {
  const escapedUrl = JSON.stringify(String(realUrl)).replace(/</g, "\\u003c");
  return `<script data-sunshine-http-proxy="1">(function(){
var R=${escapedUrl},K="q7Zx!9pL";
function enc(u){
if(!u)return u;var s=String(u).trim();
if(!s||s.charAt(0)==="#"||s.indexOf("/p/")===0||s.indexOf("/!!/")===0||/^(?:data|blob|javascript|mailto|tel|sms|about):/i.test(s))return u;
try{
var ab=new URL(s,R);if(ab.protocol!=="http:"&&ab.protocol!=="https:")return u;
var p=encodeURIComponent(ab.href),bytes=new TextEncoder().encode(p),out=new Uint8Array(bytes.length);
for(var i=0;i<bytes.length;i++)out[i]=bytes[i]^K.charCodeAt(i%K.length);
var bin="";for(var j=0;j<out.length;j++)bin+=String.fromCharCode(out[j]);
return "/p/"+btoa(bin).replace(/\\+/g,"-").replace(/\\//g,"_").replace(/=+$/,"")+"/";
}catch(e){return u;}
}
var ofetch=window.fetch;
if(typeof ofetch==="function"){
window.fetch=function(input,init){
try{
if(typeof input==="string")input=enc(input);
else if(input&&typeof input==="object"&&input.url)input=new Request(enc(input.url),input);
}catch(e){}
return ofetch.call(this,input,init);
};
}
var oxhr=XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open=function(m,u){
var args=[].slice.call(arguments);
try{if(typeof u==="string")args[1]=enc(u);}catch(e){}
return oxhr.apply(this,args);
};
var oopen=window.open;
window.open=function(u,t,f){return oopen.call(this,typeof u==="string"?enc(u):u,t,f);};
if(window.history){
var ops=history.pushState,ors=history.replaceState;
history.pushState=function(s,t,u){
try{if(u)R=new URL(String(u),R).href;return ops.call(this,s,t,u?enc(R):u);}catch(e){return ops.apply(this,arguments);}
};
history.replaceState=function(s,t,u){
try{if(u)R=new URL(String(u),R).href;return ors.call(this,s,t,u?enc(R):u);}catch(e){return ors.apply(this,arguments);}
};
}
document.addEventListener("click",function(ev){
var a=ev.target&&ev.target.closest?ev.target.closest("a[href]"):null;
if(!a)return;
var h=a.getAttribute("href");
if(!h||h.charAt(0)==="#"||h.indexOf("/p/")===0||/^(?:javascript|mailto|tel|data|blob):/i.test(h))return;
var next=enc(h);if(next&&next!==h)a.setAttribute("href",next);
},true);
document.addEventListener("submit",function(ev){
var f=ev.target;if(!f||f.tagName!=="FORM")return;
var rawAct=f.getAttribute("action")||R;
var act=rawAct.indexOf("/p/")===0?rawAct:enc(rawAct);
var method=(f.getAttribute("method")||"GET").toUpperCase();
if(method==="GET"){
ev.preventDefault();
try{
var baseTarget=rawAct.indexOf("/p/")===0?R:new URL(rawAct,R).href;
var u=new URL(baseTarget);
var fd=new FormData(f);
fd.forEach(function(v,k){if(typeof v==="string")u.searchParams.append(k,v);});
var dest=enc(u.href);
if(f.target==="_blank")window.open(dest,"_blank");else window.location.assign(dest);
}catch(e){}
}else if(act){f.setAttribute("action",act);}
},true);
})();</script>`;
}

function rewriteHtmlForHttpProxy(html, baseUrl) {
  let out = html
    .replace(/<meta[^>]+http-equiv\s*=\s*(?:"(?:content-security-policy|x-frame-options)"|'(?:content-security-policy|x-frame-options)'|(?:content-security-policy|x-frame-options))[^>]*>/gi, "");

  out = out.replace(
    /(<meta[^>]+http-equiv\s*=\s*(?:"refresh"|'refresh'|refresh)[^>]*content\s*=\s*)(["'])([^"']+)\2/gi,
    (_m, pre, q, content) => {
      const updated = content.replace(/url\s*=\s*(['"]?)([^;'"]+)\1/i, (_uM, uq, ref) => {
        return `url=${uq}${toHttpProxyUrl(ref, baseUrl)}${uq}`;
      });
      return `${pre}${q}${updated}${q}`;
    }
  );

  const rewriteUrlAttr = (m, pre, dq, sq, uq) => {
    const val = dq ?? sq ?? uq ?? "";
    const quote = sq !== undefined ? "'" : '"';
    const rewritten = toHttpProxyUrl(val, baseUrl);
    if (rewritten === val) return m;
    return `${pre}${quote}${rewritten}${quote}`;
  };

  out = out.replace(
    /<([a-zA-Z][a-zA-Z0-9:-]*)(\s+[^<>]*?)>/g,
    (tagMatch, tagName, attrs) => {
      const lowerTag = tagName.toLowerCase();
      if (lowerTag === "style") return tagMatch;
      let updated = attrs.replace(
        lowerTag === "script"
          ? /(\ssrc\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi
          : /(\s(?:href|src|action|poster|data-src)\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi,
        rewriteUrlAttr
      );
      if (lowerTag !== "script") {
        updated = updated.replace(
          /(\ssrcset\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi,
          (_m, pre, dq, sq) => {
            const val = dq ?? sq ?? "";
            const quote = dq !== undefined ? '"' : "'";
            const rewritten = val
              .split(",")
              .map((part) => {
                const t = part.trim();
                if (!t) return "";
                const sp = t.split(/\s+/);
                sp[0] = toHttpProxyUrl(sp[0], baseUrl);
                return sp.join(" ");
              })
              .filter(Boolean)
              .join(", ");
            return `${pre}${quote}${rewritten}${quote}`;
          }
        );
      }
      return `<${tagName}${updated}>`;
    }
  );

  out = out.replace(
    /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi,
    (_m, open, css, close) => `${open}${rewriteCssUrls(css, baseUrl)}${close}`
  );

  out = out.replace(
    /(\sstyle\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi,
    (_m, pre, dq, sq) => {
      const val = dq ?? sq ?? "";
      const quote = dq !== undefined ? '"' : "'";
      return `${pre}${quote}${rewriteCssUrls(val, baseUrl)}${quote}`;
    }
  );

  const shim = buildHttpProxyClientShim(baseUrl);
  if (/<head\b[^>]*>/i.test(out)) {
    out = out.replace(/<head\b[^>]*>/i, (tag) => `${tag}${shim}`);
  } else if (/<html\b[^>]*>/i.test(out)) {
    out = out.replace(/<html\b[^>]*>/i, (tag) => `${tag}${shim}`);
  } else {
    out = `${shim}${out}`;
  }
  return out;
}

const HTTP_PROXY_STRIPPED_RESP_HEADERS = new Set([
  "content-security-policy",
  "content-security-policy-report-only",
  "x-frame-options",
  "cross-origin-opener-policy",
  "cross-origin-embedder-policy",
  "cross-origin-resource-policy",
  "strict-transport-security",
  "content-encoding",
  "content-length",
  "transfer-encoding",
  "connection",
  "set-cookie",
]);

const HTTP_PROXY_ALLOWED_REQ_HEADERS = [
  "accept",
  "accept-language",
  "content-type",
  "user-agent",
  "range",
];

async function handleHttpProxy(req, res) {
  const targetStr = decodeHttpProxyTarget(req.url);
  if (!targetStr) {
    return res.status(400).send("Invalid HTTP proxy target URL.");
  }

  const validated = await validatePublicHttpUrl(targetStr);
  if (!validated) {
    return res.status(403).send("Blocked proxy target.");
  }

  const method = String(req.method || "GET").toUpperCase();
  const headers = {
    "accept-encoding": "identity",
    "user-agent": req.headers["user-agent"] || MOCHI_FALLBACK_UA,
  };
  for (const name of HTTP_PROXY_ALLOWED_REQ_HEADERS) {
    const val = req.headers[name];
    if (typeof val === "string" && val.trim()) {
      headers[name] = val;
    }
  }
  headers["referer"] = validated.origin + "/";
  if (!headers["accept-language"]) {
    headers["accept-language"] = "en-US,en;q=0.9";
  }
  if (String(headers["accept"] || "").includes("text/html")) {
    headers["upgrade-insecure-requests"] = "1";
    headers["sec-fetch-dest"] = "document";
    headers["sec-fetch-mode"] = "navigate";
    headers["sec-fetch-site"] = "none";
  }

  const hasBody = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
  const reqBody =
    hasBody && Buffer.isBuffer(req.body) && req.body.length > 0 ? req.body : undefined;

  let currentUrl = validated.toString();
  let upstreamRes = null;
  try {
    for (let hop = 0; hop <= 5; hop++) {
      upstreamRes = await fetch(currentUrl, {
        method,
        headers,
        body: hop === 0 ? reqBody : undefined,
        redirect: "manual",
        signal: AbortSignal.timeout(15000),
      });

      const isRedirect =
        upstreamRes.status >= 300 &&
        upstreamRes.status < 400 &&
        upstreamRes.headers.get("location");
      if (!isRedirect) break;

      const loc = upstreamRes.headers.get("location");
      const nextUrl = new URL(loc, currentUrl).toString();
      const safeNext = await validatePublicHttpUrl(nextUrl);
      if (!safeNext) {
        return res.status(403).send("Blocked redirect target.");
      }
      const safeNextUrl = safeNext.toString();

      if (upstreamRes.status === 307 || upstreamRes.status === 308 || hasBody) {
        res.status(upstreamRes.status);
        res.setHeader("Location", toHttpProxyUrl(safeNextUrl, currentUrl));
        return res.end();
      }
      // For standard GET/HEAD redirects, return rewritten Location when browser-facing
      // HTML navigation is active, updating URL history automatically.
      const acceptHdr = String(req.headers["accept"] || "");
      if (method === "GET" && acceptHdr.includes("text/html")) {
        res.status(upstreamRes.status);
        res.setHeader("Location", toHttpProxyUrl(safeNextUrl, currentUrl));
        return res.end();
      }
      currentUrl = safeNextUrl;
    }

    if (!upstreamRes) {
      return res.status(502).send("No response from upstream target.");
    }

    const contentType = upstreamRes.headers.get("content-type") || "application/octet-stream";
    for (const [k, v] of upstreamRes.headers.entries()) {
      const lower = k.toLowerCase();
      if (HTTP_PROXY_STRIPPED_RESP_HEADERS.has(lower)) continue;
      if (lower === "location") {
        res.setHeader("location", toHttpProxyUrl(v, currentUrl));
        continue;
      }
      res.setHeader(k, v);
    }
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", contentType);

    const maxBytes = 12 * 1024 * 1024;
    const rawBuf = method === "HEAD" ? Buffer.alloc(0) : await readLimitedResponseBuffer(upstreamRes, maxBytes);
    if (!rawBuf) {
      return res.status(502).send("Upstream response exceeded size limit.");
    }

    const lowerType = contentType.toLowerCase();
    if (lowerType.includes("text/html") || lowerType.includes("application/xhtml+xml")) {
      const rewrittenHtml = rewriteHtmlForHttpProxy(rawBuf.toString("utf8"), currentUrl);
      return res.status(upstreamRes.status).send(rewrittenHtml);
    }
    if (lowerType.includes("text/css")) {
      const rewrittenCss = rewriteCssUrls(rawBuf.toString("utf8"), currentUrl);
      return res.status(upstreamRes.status).send(rewrittenCss);
    }
    return res.status(upstreamRes.status).send(rawBuf);
  } catch (err) {
    if (!res.headersSent) {
      return res.status(502).send(`HTTP proxy error: ${err?.message || "Upstream unreachable"}`);
    }
    res.destroy();
  }
}

app.use("/p", express.raw({ type: "*/*", limit: "4mb" }), handleHttpProxy);

const bMap = {
  1: path.join(baremuxPath, "index.js"),
  2: path.join(publicPath, "b/s/jetty.all.js"),
  3: path.join(publicPath, "b/u/bunbun.js"),
  4: path.join(publicPath, "b/u/concon.js"),
};

const bCache = {};
for (const [id, filePath] of Object.entries(bMap)) {
  try {
    bCache[id] = fs.readFileSync(filePath);
  } catch { }
}

const IMMUTABLE_CC = "public, max-age=31536000, immutable";
const NO_CACHE_CC = "public, max-age=0, must-revalidate";
const SW_SCRIPT_PATH_RE = /^\/b\/(?:sw\.js|[a-f0-9]{10}\.js)$/;

app.use("/b", (req, res, next) => {
  const cleanUrlPath = (req.originalUrl || "").split("?")[0];
  if (SW_SCRIPT_PATH_RE.test(req.path) || SW_SCRIPT_PATH_RE.test(cleanUrlPath)) {
    res.setHeader("Service-Worker-Allowed", "/");
    res.setHeader("Cache-Control", NO_CACHE_CC);
  } else if (
    cleanUrlPath === "/b/s/jetty.all.js" ||
    cleanUrlPath === "/b/s/jetty.sync.js" ||
    cleanUrlPath === "/b/all.js"
  ) {
    res.setHeader("Cache-Control", NO_CACHE_CC);
  }
  next();
});

if (NODE_ENV === "production") {
  const COMPRESSIBLE = /\.(js|css|mjs|json|svg|xml|wasm)$/i;
  const ENCODING_MAP = [
    { ext: ".br", encoding: "br" },
    { ext: ".gz", encoding: "gzip" },
  ];

  app.use((req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    if (!COMPRESSIBLE.test(req.path)) return next();
    if (
      req.path.startsWith("/api/") ||
      req.url.startsWith("/!!/") ||
      req.url.startsWith("/!cover!/")
    )
      return next();

    let decodedPath;
    try {
      decodedPath = decodeURIComponent(req.path).replace(/\\/g, "/");
    } catch {
      return next();
    }
    if (decodedPath.includes("..")) return next();

    const accept = req.headers["accept-encoding"] || "";
    for (const { ext, encoding } of ENCODING_MAP) {
      if (!accept.includes(encoding)) continue;

      const candidates = [
        path.join(srcPath, decodedPath + ext),
        path.join(publicPath, decodedPath + ext),
      ];

      for (const filePath of candidates) {
        const buf = cachedRead(filePath);
        if (buf) {
          const fileExt = path.extname(req.path).toLowerCase();
          res.setHeader("Content-Encoding", encoding);
          res.setHeader(
            "Content-Type",
            MIME_TYPES[fileExt] || "application/octet-stream",
          );
          res.setHeader(
            "Cache-Control",
            SW_SCRIPT_PATH_RE.test(req.path) ||
              req.path.startsWith("/assets/data") ||
              req.path === "/b/all.js" ||
              req.path === "/b/s/jetty.all.js" ||
              req.path === "/b/s/jetty.sync.js"
              ? NO_CACHE_CC
              : IMMUTABLE_CC,
          );
          if (SW_SCRIPT_PATH_RE.test(req.path)) {
            res.setHeader("Service-Worker-Allowed", "/");
          }
          res.setHeader("Vary", "Accept-Encoding");
          res.setHeader("X-File-Cache", "HIT");
          return res.send(buf);
        }
      }
    }
    next();
  });
}

app.get("/b/all.js", (req, res) => {
  const fp = path.join(srcPath, "b", "all.js");
  if (sendCached(res, fp, "public, max-age=3600, stale-while-revalidate=86400")) return;

  const rawPieces = Object.values(bCache).filter(Boolean);
  if (rawPieces.length === 0) return res.status(404).send("bundle not found");
  const pieces = rawPieces.map((buf) => {
    let code = buf.toString("utf-8");
    code = code.replace(/\r\n/g, "\n");
    code = code.replace(/^\/\/# sourceMappingURL=.*$/gm, "").trim();
    return Buffer.from(code, "utf-8");
  });
  const sep = Buffer.from(";\n");
  const body = Buffer.concat(pieces.map((b, i) => i === 0 ? b : Buffer.concat([sep, b])));
  res.setHeader("Content-Type", "application/javascript; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
  res.send(body);
});

app.get("/b", (req, res) => {
  const buf = bCache[req.query.id];
  if (!buf) return res.status(404).send("file not found :(");
  res.setHeader("Content-Type", "application/javascript; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  res.send(buf);
});

let vite = null;
if (NODE_ENV === "development") {
  const { createServer: createViteServer } = await import("vite");
  vite = await createViteServer({
    server: { middlewareMode: true, hmr: { server } },
    appType: "custom",
  });
  app.use(vite.middlewares);
}

if (NODE_ENV === "development") {
  app.use((req, res, next) => {
    let filePath = path.join(srcPath, req.path);
    if (req.path.endsWith('.js') && !fs.existsSync(filePath)) {
      const tsPath = filePath.slice(0, -3) + '.ts';
      if (!fs.existsSync(tsPath)) {
        const tsxPath = filePath.slice(0, -3) + '.tsx';
        if (fs.existsSync(tsxPath)) filePath = tsxPath;
      } else {
        filePath = tsPath;
      }
    }
    if ((filePath.endsWith('.ts') || filePath.endsWith('.tsx')) && fs.existsSync(filePath)) {
      try {
        const code = fs.readFileSync(filePath, 'utf-8');
        const result = new Bun.Transpiler({ loader: filePath.endsWith('.tsx') ? 'tsx' : 'ts' }).transformSync(code);
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        res.send(result);
      } catch (e) {
        console.error('TS transpile error:', e.message);
        if (!res.headersSent) res.status(500).send(`Error: ${e.message}`);
      }
    } else {
      next();
    }
  });
}

app.use(
  compression({
    filter: (req, res) => {
      if (req.path === "/api/live/stream" || req.path.startsWith("/stream/") || req.headers["x-no-compression"]) return false;
      const ct = String(res.getHeader("Content-Type") || "").toLowerCase();
      if (
        ct.includes("application/wasm") ||
        /\.(wasm|data|unityweb|svg|json|js|mjs|css|html)$/i.test(req.path || "")
      ) {
        return true;
      }
      return compression.filter(req, res);
    },
    level: 4,
    threshold: "1kb",
  }),
);

app.get("/sw.js", (_req, res) => {
  const candidates = [
    path.join(__dirname, "sw.js"),
    path.join(publicPath, "sw.js"),
    path.join(srcPath, "sw.js"),
  ];
  const fp = candidates.find((p) => fs.existsSync(p));
  if (!fp) return res.status(404).end();
  res.setHeader("Content-Type", "application/javascript; charset=utf-8");
  res.setHeader("Service-Worker-Allowed", "/");
  res.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
  res.setHeader("Access-Control-Allow-Origin", "*");
  return res.sendFile(fp);
});

if (CACHING_ENABLED) {
  app.use("/bmux/", cachedStatic(baremuxPath, IMMUTABLE_CC));
  app.use("/epoxy/", cachedStatic(epoxyPath, IMMUTABLE_CC));
  app.use("/libcurl/", cachedStatic(libcurlPath, IMMUTABLE_CC));
  app.use("/s/", cachedStatic(path.join(__dirname, "scramjet"), IMMUTABLE_CC));
  app.use(
    "/assets/data",
    cachedStatic(path.join(publicPath, "assets", "data"), "public, max-age=3600, stale-while-revalidate=86400"),
  );
  app.use("/assets/sounds", (_req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    next();
  });
  app.use(
    "/assets",
    cachedStatic(path.join(publicPath, "assets"), IMMUTABLE_CC),
  );
  app.use("/custom-sounds", (_req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    next();
  }, express.static(path.join(publicPath, "custom-sounds"), { maxAge: "7d", etag: true }));
  app.use("/b", cachedStatic(path.join(publicPath, "b"), IMMUTABLE_CC));
  app.use(cachedStatic(srcPath, IMMUTABLE_CC, { noIndex: true }));
} else {
  const staticOpts = { maxAge: "7d", etag: true };
  app.use("/bmux/", express.static(baremuxPath, staticOpts));
  app.use("/epoxy/", express.static(epoxyPath, staticOpts));
  app.use("/libcurl/", express.static(libcurlPath, staticOpts));
  app.use("/s/", express.static(path.join(__dirname, "scramjet"), staticOpts));
  app.use(
    "/assets/data",
    express.static(path.join(publicPath, "assets", "data"), { maxAge: "1h", etag: true }),
  );
  app.use("/assets/sounds", (_req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    next();
  });
  app.use(
    "/assets",
    express.static(path.join(publicPath, "assets"), staticOpts),
  );
  app.use("/custom-sounds", (_req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    next();
  }, express.static(path.join(publicPath, "custom-sounds"), staticOpts));
  app.use("/b", express.static(path.join(publicPath, "b"), staticOpts));
  app.use(express.static(srcPath, { ...staticOpts, index: false }));
}

const NODE_INSTANCE_ID =
  String(process.env.NODE_ID || "").trim() ||
  "node_" + crypto.randomBytes(4).toString("hex");
const NODE_ROLE = String(process.env.NODE_ROLE || "primary").trim().toLowerCase();
const CLUSTER_NODES = String(process.env.CLUSTER_NODES || "")
  .split(",")
  .map((s) => s.trim().replace(/\/+$/, ""))
  .filter((s) => /^https?:\/\//i.test(s));
let clusterSyncConnected = false;

const CLUSTER_REGISTRY_KV_KEY = "cluster_nodes_registry_v1";
const clusterNodesMemoryRegistry = new Map(); // nodeId -> nodeInfo

function getResolvedNodeLocation() {
  const envLoc = String(process.env.NODE_LOCATION || "").trim().toLowerCase();
  if (envLoc) return envLoc;
  const detected = String(typeof location === "string" ? location : "").trim().toLowerCase();
  if (detected && detected !== "unknown") return detected;
  if (NODE_INSTANCE_ID.toLowerCase().includes("debian") || NODE_ROLE === "secondary") return "france";
  return "los angeles";
}

function getDefaultCoordsForLocation(loc) {
  const l = String(loc || "").toLowerCase();
  if (l.includes("france") || l.includes("paris") || l.includes("eu")) return { lat: 48.8566, lon: 2.3522 };
  if (l.includes("los angeles") || l.includes("california") || l.includes("us")) return { lat: 34.0522, lon: -118.2437 };
  return { lat: 34.0522, lon: -118.2437 };
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

const clientGeoCache = new Map(); // ip -> { lat, lon, nodeId, expiresAt }
const CLIENT_GEO_TTL_MS = 24 * 60 * 60 * 1000;

function extractVisitorIpForGeo(req) {
  const cfIp = String(req.headers["cf-connecting-ip"] || "").trim();
  const xff = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  const raw = cfIp || xff || String(req.socket?.remoteAddress || "").trim();
  return raw.replace(/^::ffff:/, "");
}

function pickClosestClusterNode(visitorLat, visitorLon) {
  const candidates = [
    { nodeId: "vps1-main", lat: 34.0522, lon: -118.2437 },
    { nodeId: "vps2-debian13", lat: 48.8566, lon: 2.3522 },
  ];
  const byId = new Map(candidates.map((c) => [c.nodeId, c]));
  for (const entry of clusterNodesMemoryRegistry.values()) {
    if (!entry?.nodeId) continue;
    const lat = Number(entry.lat);
    const lon = Number(entry.lon);
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      byId.set(entry.nodeId, { nodeId: entry.nodeId, lat, lon });
    }
  }
  let bestId = "vps1-main";
  let bestDist = Infinity;
  for (const c of byId.values()) {
    const d = haversineKm(visitorLat, visitorLon, c.lat, c.lon);
    if (d < bestDist) {
      bestDist = d;
      bestId = c.nodeId;
    }
  }
  return bestId;
}

async function resolveGeoPreferredNodeForReq(req) {
  const ip = extractVisitorIpForGeo(req);
  if (!ip || ip === "127.0.0.1" || ip === "::1" || ip.startsWith("10.") || ip.startsWith("192.168.")) {
    return null;
  }
  const now = Date.now();
  const cached = clientGeoCache.get(ip);
  if (cached && cached.expiresAt > now) return cached.nodeId;
  try {
    const r = await fetch("https://get.geojs.io/v1/ip/geo/" + encodeURIComponent(ip) + ".json", {
      signal: AbortSignal.timeout(1500),
    });
    if (!r.ok) return null;
    const d = await r.json();
    const lat = Number(d?.latitude);
    const lon = Number(d?.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const nodeId = pickClosestClusterNode(lat, lon);
    if (clientGeoCache.size > 5000) {
      const first = clientGeoCache.keys().next().value;
      if (first) clientGeoCache.delete(first);
    }
    clientGeoCache.set(ip, { lat, lon, nodeId, expiresAt: now + CLIENT_GEO_TTL_MS });
    return nodeId;
  } catch {
    return null;
  }
}

function getLocalNodeMetrics() {
  const load = typeof os.loadavg === "function" ? os.loadavg()[0] : 0;
  const totalMem = typeof os.totalmem === "function" ? os.totalmem() : 1;
  const freeMem = typeof os.freemem === "function" ? os.freemem() : 0;
  const memUsedPct = totalMem > 0 ? Math.round(((totalMem - freeMem) / totalMem) * 100) : 0;
  const resolvedLoc = getResolvedNodeLocation();
  const defCoords = getDefaultCoordsForLocation(resolvedLoc);
  return {
    nodeId: NODE_INSTANCE_ID,
    location: resolvedLoc,
    lat: Number.isFinite(nodeGeoLat) ? nodeGeoLat : defCoords.lat,
    lon: Number.isFinite(nodeGeoLon) ? nodeGeoLon : defCoords.lon,
    role: NODE_ROLE,
    uptimeSec: Math.floor(process.uptime()),
    loadAvg1m: Number((load || 0).toFixed(2)),
    memUsedPct,
    activeClients: typeof liveClients !== "undefined" ? liveClients.size : 0,
    clusterSyncConnected,
    lastSeen: Date.now(),
  };
}

function computeServerHealthStatus(node, nowMs) {
  const age = nowMs - Number(node?.lastSeen || 0);
  if (!node?.lastSeen || age > 180000) return "offline";
  // Use heartbeat freshness (avoid false orange on shared LXC/OpenVZ hosts where os.loadavg/freemem reflect the whole host node)
  if (age > 75000) return "degraded";
  return "operational";
}

async function heartbeatClusterRegistry() {
  const local = getLocalNodeMetrics();
  clusterNodesMemoryRegistry.set(local.nodeId, local);
  if (!isAivenConfigured || !String(process.env.NODE_ID || "").trim()) return;
  try {
    let existing = {};
    try {
      const r = await aivenDb.query(
        "SELECT v FROM public.app_kv WHERE k = $1 LIMIT 1",
        [CLUSTER_REGISTRY_KV_KEY]
      );
      if (r.rows?.[0]?.v) {
        const parsed = typeof r.rows[0].v === "string" ? JSON.parse(r.rows[0].v) : r.rows[0].v;
        if (parsed && typeof parsed === "object") existing = parsed;
      }
    } catch {}
    existing[local.nodeId] = local;
    for (const [k, v] of Object.entries(existing)) {
      if (v && typeof v === "object") clusterNodesMemoryRegistry.set(k, v);
    }
    await aivenDb.query(
      "INSERT INTO public.app_kv (k, v, updated_at) VALUES ($1, $2, NOW()) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v, updated_at = NOW()",
      [CLUSTER_REGISTRY_KV_KEY, JSON.stringify(existing)]
    );
  } catch {}
}

setTimeout(() => void heartbeatClusterRegistry(), 3500);
const clusterRegTimer = setInterval(() => void heartbeatClusterRegistry(), 30000);
if (typeof clusterRegTimer.unref === "function") clusterRegTimer.unref();

app.get("/api/health", (_req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  const m = getLocalNodeMetrics();
  res.json({
    ok: true,
    ...m,
    timestamp: Date.now(),
  });
});

app.use(async (req, res, next) => {
  if (req.method === "GET" && (req.path === "/" || req.path === "/api/status")) {
    const rawCookie = String(req.headers.cookie || "");
    if (!/(?:^|;\s*)sunshine_geo_node=/.test(rawCookie)) {
      try {
        const preferred = await resolveGeoPreferredNodeForReq(req);
        if (preferred) {
          res.append("Set-Cookie", "sunshine_geo_node=" + encodeURIComponent(preferred) + "; Path=/; Max-Age=86400; SameSite=Lax");
        }
      } catch {}
    }
  }
  next();
});

app.get("/api/status", async (_req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  const nowMs = Date.now();
  const local = getLocalNodeMetrics();
  clusterNodesMemoryRegistry.set(local.nodeId, local);

  if (isAivenConfigured) {
    try {
      const r = await aivenDb.query(
        "SELECT v FROM public.app_kv WHERE k = $1 LIMIT 1",
        [CLUSTER_REGISTRY_KV_KEY]
      );
      if (r.rows?.[0]?.v) {
        const parsed = typeof r.rows[0].v === "string" ? JSON.parse(r.rows[0].v) : r.rows[0].v;
        if (parsed && typeof parsed === "object") {
          for (const [k, v] of Object.entries(parsed)) {
            if (v && typeof v === "object") {
              if (k === local.nodeId) clusterNodesMemoryRegistry.set(k, local);
              else clusterNodesMemoryRegistry.set(k, v);
            }
          }
        }
      }
    } catch {}
  }

  // Merge auto-detected nodes by location (deduping stale random nodeIds in same location)
  const byLocation = new Map();
  const defaults = [
    { nodeId: "vps1-main", location: "los angeles", role: "primary", lastSeen: 0, loadAvg1m: 0, memUsedPct: 0, activeClients: 0, uptimeSec: 0 },
    { nodeId: "vps2-debian13", location: "france", role: "secondary", lastSeen: 0, loadAvg1m: 0, memUsedPct: 0, activeClients: 0, uptimeSec: 0 },
  ];
  for (const d of defaults) {
    byLocation.set(d.location, { ...d });
  }
  for (const entry of clusterNodesMemoryRegistry.values()) {
    if (!entry?.nodeId || String(entry.nodeId).startsWith("node_")) continue;
    const loc = String(entry?.location || "unknown").trim().toLowerCase();
    const prev = byLocation.get(loc);
    if (!prev || Number(entry.lastSeen || 0) >= Number(prev.lastSeen || 0) || entry.nodeId === local.nodeId) {
      byLocation.set(loc, { ...entry, location: loc });
    }
  }

  const servers = Array.from(byLocation.values())
    .map((s) => ({
      nodeId: s.nodeId,
      location: s.location,
      role: s.role || "node",
      status: computeServerHealthStatus(s, nowMs),
      loadAvg1m: Number(s.loadAvg1m || 0),
      memUsedPct: Number(s.memUsedPct || 0),
      activeClients: Number(s.activeClients || 0),
      uptimeSec: Number(s.uptimeSec || 0),
      lastSeen: Number(s.lastSeen || 0),
      isCurrent: s.nodeId === local.nodeId || s.location === local.location,
    }))
    .sort((a, b) => {
      if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
      if (a.location === "los angeles") return -1;
      if (b.location === "los angeles") return 1;
      return a.location.localeCompare(b.location);
    });

  res.json({
    success: true,
    activeNode: {
      nodeId: local.nodeId,
      location: local.location,
      role: local.role,
    },
    servers,
    timestamp: nowMs,
  });
});

let selfDeployInProgress = false;
async function triggerLocalSelfDeploy(rebuild = false, by = "cluster") {
  if (selfDeployInProgress) return { started: false, reason: "already_running" };
  const gitDir = path.join(__dirname, ".git");
  if (!fs.existsSync(gitDir)) {
    console.warn("[cluster-deploy] skipped on", NODE_INSTANCE_ID, "(no .git directory in", __dirname, ")");
    return { started: false, reason: "no_git_repo" };
  }
  selfDeployInProgress = true;
  console.log(`[cluster-deploy] starting ${rebuild ? "full build + restart" : "fast pull + restart"} on ${NODE_INSTANCE_ID} (requested by ${by})`);
  try {
    const cmd = rebuild
      ? "git pull origin main && bun install && bun run build"
      : "git pull origin main";
    const child = spawn("bash", ["-lc", cmd], {
      cwd: __dirname,
      env: { ...process.env, PATH: `${process.env.HOME || "/root"}/.bun/bin:${process.env.PATH || ""}` },
      stdio: "inherit",
    });
    child.on("close", (code) => {
      selfDeployInProgress = false;
      if (code === 0) {
        console.log("[cluster-deploy] update succeeded on", NODE_INSTANCE_ID, "— restarting process...");
        setTimeout(() => process.exit(0), 400);
      } else {
        console.error("[cluster-deploy] update exited with code", code, "on", NODE_INSTANCE_ID);
      }
    });
    return { started: true, rebuild, nodeId: NODE_INSTANCE_ID };
  } catch (err) {
    selfDeployInProgress = false;
    console.error("[cluster-deploy] spawn failed:", err?.message || err);
    return { started: false, reason: err?.message || "spawn_failed" };
  }
}

app.post("/api/admin/cluster/deploy", express.json(), async (req, res) => {
  try {
    const remoteIp = String(req.socket?.remoteAddress || "").replace(/^::ffff:/, "");
    const isLocalLoopback = remoteIp === "127.0.0.1" || remoteIp === "::1";
    const providedSecret = String(req.headers["x-cluster-secret"] || "");
    const secretValid = Boolean(providedSecret && providedSecret === CLOUDSYNC_JWT_SECRET);
    let isOwner = false;
    if (!isLocalLoopback && !secretValid) {
      const authUser = await getAuthenticatedCloudSyncUser(req);
      isOwner = Boolean(authUser && OWNER_USERNAMES.has(String(authUser.username || "").toLowerCase()));
    }
    if (!isLocalLoopback && !secretValid && !isOwner) {
      return res.status(403).json({ success: false, error: "owner or local loopback required" });
    }
    const rebuild = Boolean(req.body?.rebuild);
    const by = String(req.body?.by || (isLocalLoopback ? "cli" : "owner"));
    if (isAivenConfigured) {
      const msg = JSON.stringify({
        originNode: NODE_INSTANCE_ID,
        target: "all",
        payload: { type: "cluster:deploy", rebuild, by, at: Date.now() },
      });
      await aivenDb.query("SELECT pg_notify($1, $2)", [CLUSTER_NOTIFY_CHANNEL, msg]).catch(() => {});
    }
    const localResult = await triggerLocalSelfDeploy(rebuild, by);
    return res.json({
      success: true,
      broadcasted: isAivenConfigured,
      rebuild,
      originNode: NODE_INSTANCE_ID,
      local: localResult,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err?.message || "deploy error" });
  }
});

const PUBLIC_POSTHOG_TOKEN = String(
  process.env.VITE_PUBLIC_POSTHOG_PROJECT_TOKEN ||
  process.env.POSTHOG_PROJECT_TOKEN ||
  process.env.POSTHOG_KEY ||
  ""
).trim();
const PUBLIC_POSTHOG_HOST = String(
  process.env.VITE_PUBLIC_POSTHOG_HOST ||
  process.env.POSTHOG_HOST ||
  "/pulse"
).trim() || "/pulse";

app.get("/api/config/public", (_req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "public, max-age=60");
  res.json({
    success: true,
    assetCdnBaseUrl: ASSET_CDN_BASE_URL,
    nodeId: NODE_INSTANCE_ID,
    clusterNodes: CLUSTER_NODES,
    posthogToken: PUBLIC_POSTHOG_TOKEN,
    posthogHost: PUBLIC_POSTHOG_HOST,
  });
});
app.use("/api/", cookieParser());
app.use(
  helmet({
    contentSecurityPolicy: false,
    xPoweredBy: false,
    frameguard: false,
    hsts: false,
    crossOriginOpenerPolicy: false,
    crossOriginResourcePolicy: false,
    crossOriginEmbedderPolicy: false,
    originAgentCluster: false,
  }),
);
app.use((req, res, next) => {
  // Actively clear any previously cached HSTS so HTTP custom domains & FreeDNS cloaks do not auto-switch to HTTPS
  const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  if (req.secure || proto === "https") {
    res.setHeader("Strict-Transport-Security", "max-age=0");
  }
  res.removeHeader("X-Frame-Options");
  next();
});

app.use("/api/", apiLimiter);
app.use(
  "/api/",
  express.json({
    limit: "250mb",
    verify: (req, _res, buf) => {
      if (
        req.originalUrl?.startsWith("/api/cookie-master/webhook") ||
        req.originalUrl?.startsWith("/api/stripe/webhook")
      ) {
        req.rawBody = buf;
      }
    },
  }),
);
app.use("/api/", express.urlencoded({ extended: true, limit: "1mb" }));

app.use((req, res, next) => {
  if (!CACHING_ENABLED || req.method !== "GET") return next();
  if (
    req.path === "/" ||
    req.path.endsWith(".html") ||
    req.path.startsWith("/api/") ||
    req.url.startsWith("/!!/") ||
    req.url.startsWith("/!cover!/") ||
    req.path.startsWith("/b") ||
    req.path.startsWith("/bmux/") ||
    req.path.startsWith("/epoxy/") ||
    req.path.startsWith("/libcurl/") ||
    req.path.startsWith("/s/") ||
    req.path.startsWith("/assets/") ||
    req.path === "/oxium" ||
    req.path.startsWith("/oxium/") ||
    req.path === "/oxium.js"
  )
    return next();
  const key = req.originalUrl;
  const val = pageCache.get(key);
  if (val) {
    if (val.headers) {
      for (const [k, v] of Object.entries(val.headers)) {
        if (v) res.setHeader(k, v);
      }
    }
    res.setHeader("X-Cache", "HIT");
    return res.send(val.body);
  }
  const originalSend = res.send;
  res.send = (body) => {
    if (res.statusCode === 200) {
      pageCache.set(key, {
        body,
        headers: {
          "Content-Type": res.getHeader("Content-Type"),
          "Content-Encoding": res.getHeader("Content-Encoding"),
          "Cache-Control": res.getHeader("Cache-Control"),
          Vary: res.getHeader("Vary"),
        },
      });
      res.setHeader("X-Cache", "MISS");
    }
    originalSend.call(res, body);
  };
  next();
});

app.get("/api/stuff", (_req, res) => {
  if (!packageData) return res.status(500).json({ error: "stuff error" });
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.json({
    version: packageData.version,
    build: buildFingerprint,
    location,
  });
});

// --- Sunshine Live Client & Chaos Admin Engine ---
const ADMIN_SECRET = (process.env.ADMIN_SECRET || "cookie_admin_chaos_master_key_99").trim();
const ADMIN_USERNAME = (process.env.ADMIN_USERNAME || "bacon").trim();
const OWNER_USERNAMES = new Set(
  (process.env.OWNER_USERNAMES || "bacontheoverseer,bacon")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
);
const ENV_STAFF_MODS = (process.env.STAFF_MODERATORS || "")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);

const liveClients = new Map();
const httpHeartbeats = new Map(); // clientId -> { id, instanceId, username, verifiedUsername, page, game, isPlayingGame, gameStartedAt, isIdle, lastSeen }
const LIVE_SSE_PRESENCE_TTL_MS = 360000; // Covers Chrome 5-min background throttling; req.on("close") & /offline still clear closed tabs immediately
const HTTP_HEARTBEAT_PRESENCE_TTL_MS = 95000; // Keeps HTTP-heartbeating tabs online across mobile throttled timers or SSE reconnects
const SSE_DISCONNECT_GRACE_MS = 35000; // Prevents join/leave flicker during brief SSE drops or mobile wakeups
const PAGE_RELOAD_GRACE_MS = 12000; // Prevents leave/join flicker during normal page reloads
const knownUsers = new Map(); // usernameLower -> { username, lastSeen, game, isPlayingGame, gameStartedAt }
const userProfiles = new Map(); // usernameLower -> { bio, statusText, customization, updatedAt }
const userAchievements = new Map(); // usernameLower -> Array<{ id, game, title, description, source, icon, unlockedAt }>
const staffModerators = new Set(ENV_STAFF_MODS); // Set<usernameLower>
const goatUsers = new Set(); // Set<usernameLower> - golden GOAT title honorees
const chatTimeouts = new Map(); // usernameLower -> { until, reason, by, updatedAt }
const chatGroups = new Map(); // groupId -> { id, name, creator, members, createdAt }
const DEFAULT_CHAT_CHANNELS = [
  { id: "rules", name: "rules", icon: "fa-book", categoryId: "info", categoryLabel: "info", visibility: "all", writeAccess: "staff" },
  { id: "announcements", name: "announcements", icon: "fa-bullhorn", categoryId: "info", categoryLabel: "info", visibility: "all", writeAccess: "staff" },
  { id: "updates", name: "updates", icon: "fa-sparkles", categoryId: "info", categoryLabel: "info", visibility: "all", writeAccess: "all" },
  { id: "staff-chat", name: "staff-chat", icon: "fa-user-shield", categoryId: "staff", categoryLabel: "staff", visibility: "staff", writeAccess: "staff" },
  { id: "general", name: "general", icon: "fa-hashtag", categoryId: "social", categoryLabel: "social", visibility: "all", writeAccess: "all" },
  { id: "introductions", name: "introductions", icon: "fa-hashtag", categoryId: "social", categoryLabel: "social", visibility: "all", writeAccess: "all" },
  { id: "off-topic", name: "off-topic", icon: "fa-hashtag", categoryId: "social", categoryLabel: "social", visibility: "all", writeAccess: "all" },
  { id: "games", name: "games", icon: "fa-hashtag", categoryId: "interests", categoryLabel: "interests", visibility: "all", writeAccess: "all" },
  { id: "anime", name: "anime", icon: "fa-hashtag", categoryId: "interests", categoryLabel: "interests", visibility: "all", writeAccess: "all" },
  { id: "music", name: "music", icon: "fa-hashtag", categoryId: "interests", categoryLabel: "interests", visibility: "all", writeAccess: "all" },
  { id: "tech", name: "tech", icon: "fa-hashtag", categoryId: "interests", categoryLabel: "interests", visibility: "all", writeAccess: "all" },
  { id: "help", name: "help", icon: "fa-hashtag", categoryId: "support", categoryLabel: "support", visibility: "all", writeAccess: "all" },
];
const chatChannels = DEFAULT_CHAT_CHANNELS.map((c) => ({ ...c }));
const chatBackgrounds = new Map(); // channelId -> image/gif URL (/api/chat/media/... or https://)
const chatHashtags = new Map(); // tagLower -> { c: count, t: lastUsedMs, m: string[] (compact msg ids) }
const MAX_CHAT_HASHTAGS = 250;
const MAX_IDS_PER_HASHTAG = 35;

function extractHashtagsFromText(text) {
  if (!text || typeof text !== "string") return [];
  const found = new Set();
  const re = /(?:^|[\s(])#([a-zA-Z][a-zA-Z0-9_-]{1,31})\b/g;
  let match;
  while ((match = re.exec(text)) !== null) {
    const tag = String(match[1] || "").toLowerCase();
    if (tag) found.add(tag);
    if (found.size >= 8) break;
  }
  return Array.from(found);
}

function isPublicNonStaffChannel(channelId) {
  const ch = String(channelId || "").trim().toLowerCase();
  if (!ch || ch.startsWith("dm:") || ch.startsWith("grp:")) return false;
  const def = chatChannels.find((c) => c.id === ch);
  if (def && def.visibility === "staff") return false;
  if (ch === "staff-chat") return false;
  return true;
}

function indexMessageHashtags(msg, { persist = true } = {}) {
  if (!msg || typeof msg.text !== "string" || !isPublicNonStaffChannel(msg.channel)) return;
  const tags = extractHashtagsFromText(msg.text);
  if (tags.length === 0) return;
  const nowMs = Number(msg.createdAt) || Date.now();
  const msgId = String(msg.id || "").trim();
  let changed = false;

  for (const tag of tags) {
    const prev = chatHashtags.get(tag) || { c: 0, t: 0, m: [] };
    if (msgId && prev.m.includes(msgId)) continue;
    prev.c = (Number(prev.c) || 0) + 1;
    prev.t = Math.max(Number(prev.t) || 0, nowMs);
    if (msgId) {
      prev.m.push(msgId);
      if (prev.m.length > MAX_IDS_PER_HASHTAG) {
        prev.m = prev.m.slice(-MAX_IDS_PER_HASHTAG);
      }
    }
    chatHashtags.set(tag, prev);
    changed = true;
  }

  if (chatHashtags.size > MAX_CHAT_HASHTAGS) {
    const sorted = Array.from(chatHashtags.entries()).sort(
      (a, b) => (b[1].t || 0) - (a[1].t || 0) || (b[1].c || 0) - (a[1].c || 0)
    );
    chatHashtags.clear();
    for (const [k, v] of sorted.slice(0, MAX_CHAT_HASHTAGS)) {
      chatHashtags.set(k, v);
    }
  }

  if (changed && persist) {
    persistChatHashtags();
  }
}

function persistChatHashtags() {
  // Compact tuple format [count, lastUsedMs, msgIds[]] to keep DB storage minimal
  const compact = {};
  for (const [tag, data] of chatHashtags.entries()) {
    compact[tag] = [
      Number(data.c) || 1,
      Number(data.t) || 0,
      Array.isArray(data.m) ? data.m.slice(-MAX_IDS_PER_HASHTAG) : [],
    ];
  }
  kvSetJson("chat_hashtags_v1", compact);
}
const staffActionLogs = []; // Array<{ id, timestamp, action, actor, actorRole, targetUsername, channel, details }>
const staffUserNotes = new Map(); // usernameLower -> Array<{ id, targetUsername, author, authorRole, note, category, createdAt }>
const deletedStaffNoteIds = new Set(); // Set<noteId>
const deletedChatMessageIds = new Set(); // Set<messageId>
const deletedClanIds = new Set(); // Set<clanIdLower>
const TEST_CLAN_IDS_TO_PURGE = new Set([
  "clan_crum_mx45z33l",
  "clan_cixe_mx462j2f",
  "clan_coj6_mx464op4",
  "clan_cwv6_mx465x0a",
  "clan_star_mx4v87zg",
  "clan_st15_mx4vbg9l",
  "clan_st19_mx4vdgi1",
  "clan_st55_mx4vi163",
]);
function isAutomatedTestClanServer(clan) {
  if (!clan || typeof clan !== "object") return true;
  const cid = String(clan.id || "").trim().toLowerCase();
  if (cid && TEST_CLAN_IDS_TO_PURGE.has(cid)) return true;
  const owner = String(clan.owner || "").trim().toLowerCase();
  if (/^(tester_|clantester|alicechat|bobchat)/.test(owner)) return true;
  return false;
}
const bannedDevices = []; // Array<{ id, fingerprint_id, storage_token, banned_username, banned_reason, high_confidence_spam, created_at }>
const shadowbannedUsers = new Set(); // Set<usernameLower>
const bannedAccounts = new Map(); // usernameLower -> { username, reason, by, createdAt }
const userDeviceMap = new Map(); // usernameLower -> { fingerprint_id, storage_token, updatedAt }
const deviceGuestIdMap = new Map(); // "fp:<id>" | "st:<tok>" -> { guestId: "guest_XXXX", updatedAt }
const guestIdOwnerMap = new Map(); // "guest_xxxx" -> primaryKey
let deviceGuestIdPersistTimer = null;
const userCreatedAtMap = new Map(); // usernameLower -> timestampMs
const userRecoveryMap = new Map(); // usernameLower -> { questionId, answerNorm, updatedAt }
const recoveryAttemptTracker = new Map(); // key -> { count, windowStart }

const RECOVERY_PRESET_QUESTIONS = [
  { id: "q1", text: "what was the name of your first pet?" },
  { id: "q2", text: "what is your favorite video game of all time?" },
  { id: "q3", text: "what city or town were you born in?" },
  { id: "q4", text: "what is your favorite food or snack?" },
  { id: "q5", text: "what was your childhood nickname?" },
  { id: "q6", text: "what is the name of your elementary school?" },
  { id: "q7", text: "what is your favorite movie or tv show?" },
  { id: "q8", text: "what is your dream car or vehicle?" },
  { id: "q9", text: "what is your favorite sports team or athlete?" },
  { id: "q10", text: "what was the first concert or live event you went to?" },
];
const RECOVERY_QUESTIONS_BY_ID = new Map(RECOVERY_PRESET_QUESTIONS.map((q) => [q.id, q.text]));
const userLastMessageTrack = new Map(); // usernameLower -> { lastSentAt, recentTexts: Array<{ norm, at }>, recentDmTargets: Map<targetLower, number> }
const TURNSTILE_SITE_KEY = (process.env.TURNSTILE_SITE_KEY || process.env.CF_TURNSTILE_SITE_KEY || "").trim();
const TURNSTILE_SECRET_KEY = (process.env.TURNSTILE_SECRET_KEY || process.env.CF_TURNSTILE_SECRET_KEY || "").trim();
const ACCOUNT_CHAT_COOLDOWN_MS = 10 * 60 * 1000; // 10 minutes before global chat or DMs
const ACCOUNT_ADMIN_DM_COOLDOWN_MS = 15 * 60 * 1000; // 15 minutes before DMing admins (@bacontheoverseer) or mass-messaging
const CHAT_SLOWMODE_MS = 3000; // 3-second slowmode per user
const CHAT_DUPLICATE_WINDOW_MS = 30000; // 30-second duplicate message window
const MAX_STAFF_ACTION_LOGS = 500;
const MAX_NOTES_PER_USER = 50;
let chatMetaLoadedFromDb = false;

const CLOUDSYNC_JWT_SECRET =
  process.env.JWT_SECRET || "dev_jwt_secret_cookie_super_safe_key_123";
const USE_SUPABASE_CLOUDSYNC = isAivenConfigured;

function getCloudSyncDbFilePath() {
  if (process.env.CLOUDSYNC_DB_PATH) return process.env.CLOUDSYNC_DB_PATH;
  const csDir = path.join(__dirname, "cloudsync");
  if (!fs.existsSync(csDir)) {
    try {
      fs.mkdirSync(csDir, { recursive: true });
    } catch {}
  }
  return path.join(csDir, ".db");
}

let cloudSyncDbInitialized = false;
let sharedCloudSyncDb = null;
let sharedCloudSyncDbPath = "";

function getSharedCloudSyncDb() {
  const dbFile = getCloudSyncDbFilePath();
  if (!sharedCloudSyncDb || sharedCloudSyncDbPath !== dbFile) {
    try {
      sharedCloudSyncDb?.close();
    } catch {}
    sharedCloudSyncDb = new Database(dbFile);
    sharedCloudSyncDbPath = dbFile;
    cloudSyncDbInitialized = false;
    sharedCloudSyncDb.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA temp_store = MEMORY;
      PRAGMA cache_size = -4000;
      PRAGMA busy_timeout = 10000;
    `);
    if (!cloudSyncDbInitialized) {
      sharedCloudSyncDb.exec(`
        CREATE TABLE IF NOT EXISTS users (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          username TEXT UNIQUE NOT NULL,
          password_hash TEXT NOT NULL,
          token_version INTEGER DEFAULT 1,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS sync_data (
          user_id INTEGER PRIMARY KEY,
          data_blob BLOB NOT NULL,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS sync_json (
          user_id INTEGER PRIMARY KEY,
          payload_json TEXT NOT NULL,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS app_kv (
          k TEXT PRIMARY KEY,
          v TEXT NOT NULL,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS chat_media (
          id TEXT PRIMARY KEY,
          author TEXT,
          mime TEXT NOT NULL,
          data_b64 TEXT NOT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE IF NOT EXISTS banned_devices (
          id TEXT PRIMARY KEY,
          fingerprint_id TEXT DEFAULT '',
          storage_token TEXT DEFAULT '',
          banned_username TEXT DEFAULT '',
          banned_reason TEXT DEFAULT '',
          high_confidence_spam INTEGER DEFAULT 0,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);
        CREATE INDEX IF NOT EXISTS idx_chat_media_created ON chat_media(created_at);
        CREATE INDEX IF NOT EXISTS idx_banned_devices_fp ON banned_devices(fingerprint_id);
        CREATE INDEX IF NOT EXISTS idx_banned_devices_token ON banned_devices(storage_token);
      `);
      try {
        sharedCloudSyncDb.exec("ALTER TABLE users ADD COLUMN last_fingerprint_id TEXT DEFAULT ''");
      } catch {}
      try {
        sharedCloudSyncDb.exec("ALTER TABLE users ADD COLUMN last_storage_token TEXT DEFAULT ''");
      } catch {}
      try {
        sharedCloudSyncDb.exec("ALTER TABLE users ADD COLUMN is_shadowbanned INTEGER DEFAULT 0");
      } catch {}
      cloudSyncDbInitialized = true;
    }
  }
  return sharedCloudSyncDb;
}

const RESERVED_SYSTEM_KV_USERNAME = "__sunshine_kv__";
const RESERVED_MEDIA_SHARD_PREFIX = "__sunshine_media_";
function isReservedSystemUsername(username) {
  const k = String(username || "").trim().toLowerCase();
  return k === RESERVED_SYSTEM_KV_USERNAME || k.startsWith(RESERVED_MEDIA_SHARD_PREFIX);
}
const STUDIO_GAMES_KV_KEY = "studio_games_v1";
const STUDIO_PROFILES_KV_KEY = "studio_profiles_v1";
const publishedStudioGames = [];
const MAX_PUBLISHED_STUDIO_GAMES = 60;
const MAX_CUSTOM_HTML_BYTES = 5 * 1024 * 1024;
const customStudios = [];
let studioGamesRemoteSyncedAt = 0;
let studioStudiosRemoteSyncedAt = 0;
const ECONOMY_CONFIG_KV_KEY = "shop_pricing_config_v1";
const CHAT_META_KV_KEYS = [
  "staff_moderators_v1",
  "goat_users_v1",
  "user_profiles_v2",
  "user_achievements_v1",
  "chat_timeouts_v1",
  "chat_groups_v1",
  "chat_channels_v1",
  "chat_backgrounds_v1",
  "chat_hashtags_v1",
  "chat_history_v1",
  "staff_action_logs_v1",
  "staff_user_notes_v1",
  "staff_user_notes_deleted_v1",
  "banned_devices_v1",
  "shadowbanned_users_v1",
  "banned_accounts_v1",
  "user_device_map_v1",
  "device_guest_ids_v1",
  "user_created_at_v1",
  "user_last_active_v1",
  "user_recovery_questions_v1",
  "pending_coin_grants_v1",
  "coin_claim_cooldowns_v1",
  "game_leaderboards_v1",
  "game_reviews_v1",
  "cookie_clans_v1",
  "clan_battles_v1",
  "studio_ghost_runs_v1",
  "studio_progress_v1",
  "studio_game_comments_v1",
  ECONOMY_CONFIG_KV_KEY,
  STUDIO_GAMES_KV_KEY,
  STUDIO_PROFILES_KV_KEY,
  OXIUM_PARTNERS_KV_KEY,
  OXIUM_SYNC_KV_KEY,
  OXIUM_PROMOS_KV_KEY,
  "link_generator_state_v1",
  "stream_config_v1",
];

function getStudioGameContentKey(g) {
  const titleNorm = String(g?.title || "").trim().toLowerCase().replace(/\s+/g, " ");
  const authorNorm = String(g?.author || "").trim().toLowerCase();
  const html = typeof g?.customHtmlContent === "string" ? g.customHtmlContent.trim() : "";
  if (html.length >= 64) {
    const hash = crypto.createHash("sha256").update(html).digest("hex").slice(0, 16);
    return `html:${hash}`;
  }
  const url = String(g?.playUrl || g?.gameUrl || g?.url || "").trim().toLowerCase();
  if (url) {
    return `url:${titleNorm}|${url}`;
  }
  return `builder:${authorNorm}|${titleNorm}`;
}

function mergeStudioGamesLists(...lists) {
  const byId = new Map();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      if (!raw || typeof raw !== "object" || !raw.id || !raw.title) continue;
      const id = String(raw.id).trim();
      if (!id) continue;
      const incoming = {
        ...raw,
        id,
        title: String(raw.title).trim().slice(0, 80),
        author: String(raw.author || "creator").trim().slice(0, 60),
        createdAt: raw.createdAt || new Date().toISOString(),
        updatedAt: raw.updatedAt || raw.createdAt || new Date().toISOString(),
        plays: Number(raw.plays) || 0,
        likes: Number(raw.likes) || 0,
      };
      const prev = byId.get(id);
      if (!prev) {
        byId.set(id, incoming);
      } else {
        const prevTs = Date.parse(prev.updatedAt || prev.createdAt || "") || 0;
        const nextTs = Date.parse(incoming.updatedAt || incoming.createdAt || "") || 0;
        const prevCreated = Date.parse(prev.createdAt || "") || Infinity;
        const nextCreated = Date.parse(incoming.createdAt || "") || Infinity;
        const originalAuthor = prevCreated <= nextCreated ? prev.author : incoming.author;
        const earliestCreatedAt = prevCreated <= nextCreated ? prev.createdAt : incoming.createdAt;
        const winner = nextTs >= prevTs ? incoming : prev;
        byId.set(id, {
          ...winner,
          author: originalAuthor || winner.author,
          createdAt: earliestCreatedAt || winner.createdAt,
          plays: Math.max(Number(prev.plays) || 0, Number(incoming.plays) || 0),
          likes: Math.max(Number(prev.likes) || 0, Number(incoming.likes) || 0),
        });
      }
    }
  }

  // Collapse duplicate uploads (same HTML content hash or same title+url/title) keeping the earliest original creator
  const byContent = new Map();
  const sortedByCreated = Array.from(byId.values()).sort(
    (a, b) =>
      (Date.parse(a.createdAt || a.updatedAt || "") || 0) -
      (Date.parse(b.createdAt || b.updatedAt || "") || 0)
  );
  for (const item of sortedByCreated) {
    const cKey = getStudioGameContentKey(item);
    const existing = byContent.get(cKey);
    if (!existing) {
      byContent.set(cKey, item);
    } else {
      const sameAuthor =
        String(existing.author || "").toLowerCase() === String(item.author || "").toLowerCase();
      // Always preserve the earliest original creator & id; if same author updated it, take their newer content
      const contentWinner = sameAuthor ? item : existing;
      byContent.set(cKey, {
        ...contentWinner,
        id: existing.id,
        author: existing.author,
        ...(existing.studioName ? { studioName: existing.studioName } : {}),
        ...(existing.studioColor ? { studioColor: existing.studioColor } : {}),
        createdAt: existing.createdAt,
        updatedAt:
          (Date.parse(item.updatedAt || "") || 0) > (Date.parse(existing.updatedAt || "") || 0)
            ? item.updatedAt
            : existing.updatedAt,
        plays: Math.max(Number(existing.plays) || 0, Number(item.plays) || 0),
        likes: Math.max(Number(existing.likes) || 0, Number(item.likes) || 0),
      });
    }
  }

  return Array.from(byContent.values())
    .sort(
      (a, b) =>
        (Date.parse(b.updatedAt || b.createdAt || "") || 0) -
        (Date.parse(a.updatedAt || a.createdAt || "") || 0)
    )
    .slice(0, MAX_PUBLISHED_STUDIO_GAMES);
}

function normalizeStudioMemberList(owner, list) {
  const seen = new Set();
  const out = [];
  const pushName = (raw) => {
    const clean = String(raw || "").trim().slice(0, 60);
    if (!clean) return;
    const low = clean.toLowerCase();
    if (seen.has(low)) return;
    seen.add(low);
    out.push(clean);
  };
  pushName(owner);
  if (Array.isArray(list)) {
    for (const m of list) pushName(m);
  }
  return out;
}

function normalizeStudioInvitesList(members, invites) {
  const memberSet = new Set((Array.isArray(members) ? members : []).map((m) => String(m || "").toLowerCase()));
  const seen = new Set();
  const out = [];
  if (Array.isArray(invites)) {
    for (const raw of invites) {
      const clean = String(raw || "").trim().slice(0, 60);
      if (!clean) continue;
      const low = clean.toLowerCase();
      if (memberSet.has(low) || seen.has(low)) continue;
      seen.add(low);
      out.push(clean);
    }
  }
  return out;
}

function mergeStudioProfilesLists(...lists) {
  const byKey = new Map();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      if (!raw || typeof raw !== "object" || !raw.name || !raw.owner) continue;
      const ownerClean = String(raw.owner).trim().slice(0, 60);
      const ownerLower = ownerClean.toLowerCase();
      if (!ownerLower) continue;
      const id = String(raw.id || "").trim() || `studio_${ownerLower}`;
      const normalized = {
        ...raw,
        id,
        owner: ownerClean,
        members: normalizeStudioMemberList(ownerClean, raw.members),
      };
      normalized.pendingInvites = normalizeStudioInvitesList(normalized.members, raw.pendingInvites);
      const prev = byKey.get(id);
      if (!prev) {
        byKey.set(id, normalized);
      } else {
        const prevTs = Date.parse(prev.updatedAt || prev.createdAt || "") || 0;
        const nextTs = Date.parse(normalized.updatedAt || normalized.createdAt || "") || 0;
        const winner = nextTs >= prevTs ? { ...prev, ...normalized } : { ...normalized, ...prev };
        winner.members = normalizeStudioMemberList(winner.owner, winner.members);
        winner.pendingInvites = normalizeStudioInvitesList(winner.members, winner.pendingInvites);
        byKey.set(id, winner);
      }
    }
  }
  return Array.from(byKey.values()).slice(0, 800);
}
let supabaseHasAppKvTable = null; // null = probe on first sync, true/false once probed
let supabaseKvSysUserId = null;
let hasLoadedRemoteKvSuccessfully = !USE_SUPABASE_CLOUDSYNC;
let supabaseMetaHydrated = false;
let supabaseMetaHydratePromise = null;
let isHydratingSupabaseKv = false;
let localProfileRecoveryDone = false;
let supabaseProfilesBackfillStarted = false;
let lastRemoteUserProfilesSnapshot = {};
const locallyDirtyProfileKeys = new Set();
const deletedProfileKeys = new Set();
const clearedLastfmKeys = new Set();
const singleProfileSyncRecoveryChecked = new Map(); // usernameLower -> ts
const pendingSupabaseKvTimers = new Map();

function kvGetJson(key, fallback) {
  try {
    const db = getSharedCloudSyncDb();
    const row = db.query("SELECT v FROM app_kv WHERE k = ?").get(String(key));
    if (row && typeof row.v === "string") {
      return JSON.parse(row.v);
    }
  } catch {}
  return fallback;
}

function scheduleSupabaseKvSync(key) {
  if (!USE_SUPABASE_CLOUDSYNC || isHydratingSupabaseKv) return;
  const k = String(key);
  if (pendingSupabaseKvTimers.has(k)) {
    clearTimeout(pendingSupabaseKvTimers.get(k));
  }
  const delayMs =
    k === "staff_moderators_v1" ||
    k === "goat_users_v1" ||
    k === "staff_action_logs_v1" ||
    k === "staff_user_notes_v1"
      ? 10
      : 250;
  const timer = setTimeout(() => {
    pendingSupabaseKvTimers.delete(k);
    void persistKvKeyToSupabaseAsync(k).catch((e) => {
      console.warn("Supabase app_kv sync warning:", e?.message);
    });
  }, delayMs);
  pendingSupabaseKvTimers.set(k, timer);
}

function kvSetJson(key, value) {
  try {
    const db = getSharedCloudSyncDb();
    db.query("INSERT OR REPLACE INTO app_kv (k, v, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)").run(
      String(key),
      JSON.stringify(value)
    );
  } catch (e) {
    console.warn("kvSetJson warning:", e?.message);
  }
  scheduleSupabaseKvSync(key);
}

const VALID_AVATAR_DECORATIONS = new Set([
  "none", "angel-bloom", "cyber-ring", "flame-aura", "prism-spin", "glitch-ring",
  "sakura-orbit", "frost-pulse", "void-vortex", "gold-royal", "kitty-neon", "dragon-crest",
]);
const VALID_BANNER_STYLES = new Set([
  "solid", "animated-aurora", "animated-cybergrid", "animated-starfield",
  "animated-plasma", "animated-sunset", "animated-sakura", "animated-void", "animated-gold",
]);
const VALID_NAME_STYLES = new Set([
  "default", "gradient-sunset", "gradient-ocean", "gradient-crimson",
  "animated-rainbow", "animated-fire", "animated-cyber", "animated-galaxy", "animated-gold",
]);
const VALID_NAME_FONTS = new Set(["default", "mono", "serif", "rounded", "wide"]);
const VALID_NAMEPLATES = new Set([
  "none", "aurora-mist", "ember-sparks", "cyber-scan", "sakura-breeze",
  "starlight-shimmer", "nebula-flow", "crimson-velvet",
]);
const VALID_PROFILE_EFFECTS = new Set([
  "none", "starlight-petals", "sakura-fall", "shooting-stars",
  "confetti-pop", "rain-drops", "fireflies", "lightning-border", "snowflakes",
]);
const VALID_CARD_THEMES = new Set([
  "obsidian", "midnight-glass", "crimson-noir", "emerald-cyber", "sakura-velvet", "royal-gold",
]);
const VALID_BIO_STYLES = new Set(["frosted", "minimal", "neon-border", "accent-tint"]);
const VALID_MSG_PILL_STYLES = new Set([
  "default", "midnight", "frosted", "tinted", "neon", "rose", "emerald", "gold", "sunset", "cyber",
]);
const VALID_PRESENCE_STATUS = new Set(["online", "idle", "dnd"]);
const VALID_AVATAR_EMOJIS = new Set([
  "", "🍪", "👑", "⚡", "🔥", "🎮", "👾", "💎", "🌟", "🚀", "🦊", "🐱", "🌙", "🎧", "💀", "🌸",
]);

function sanitizeHexColorServer(val, fallback) {
  if (typeof val === "string" && /^#[0-9a-f]{6}$/i.test(val.trim())) {
    return val.trim().toLowerCase();
  }
  return fallback;
}

function sanitizeCustomMediaUrlServer(val) {
  if (typeof val !== "string") return "";
  const s = val.trim();
  if (!s || s.length > 450000) return "";
  if (/^data:image\/(png|jpeg|jpg|webp|gif|avif);base64,[a-zA-Z0-9+/=]+$/i.test(s)) {
    return s;
  }
  if (s.length > 1000) return "";
  try {
    const parsed = new URL(s);
    return parsed.protocol === "https:" ? s : "";
  } catch {
    return "";
  }
}

function sanitizeLastfmUsernameServer(raw) {
  if (typeof raw !== "string") return "";
  let s = raw.trim();
  const urlMatch = /^https?:\/\/(?:www\.)?last\.fm\/user\/([^/?#]+)/i.exec(s);
  if (urlMatch) s = urlMatch[1];
  s = s.replace(/^@+/, "");
  return s.replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 32);
}

function sanitizeProfileCustomizationServer(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const emoji = typeof src.avatarEmoji === "string" ? src.avatarEmoji.trim() : "";
  return {
    displayName: typeof src.displayName === "string" ? src.displayName.trim().slice(0, 32) : "",
    pronouns: typeof src.pronouns === "string" ? src.pronouns.trim().slice(0, 24) : "",
    customTag: typeof src.customTag === "string" ? src.customTag.trim().slice(0, 18) : "",
    lastfmUsername: sanitizeLastfmUsernameServer(src.lastfmUsername),
    avatarUrl: sanitizeCustomMediaUrlServer(src.avatarUrl),
    bannerUrl: sanitizeCustomMediaUrlServer(src.bannerUrl),
    decorationUrl: sanitizeCustomMediaUrlServer(src.decorationUrl),
    profileEffectUrl: sanitizeCustomMediaUrlServer(src.profileEffectUrl),
    nameplateUrl: sanitizeCustomMediaUrlServer(src.nameplateUrl),
    cardFrameUrl: sanitizeCustomMediaUrlServer(src.cardFrameUrl),
    cardFrameId:
      typeof src.cardFrameId === "string"
        ? src.cardFrameId.trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64)
        : "",
    avatarColor: sanitizeHexColorServer(src.avatarColor, ""),
    avatarSecondary: sanitizeHexColorServer(src.avatarSecondary, "#18181b"),
    cardBgColor: sanitizeHexColorServer(src.cardBgColor, ""),
    avatarEmoji: VALID_AVATAR_EMOJIS.has(emoji) ? emoji : "",
    avatarDecoration: VALID_AVATAR_DECORATIONS.has(src.avatarDecoration) ? src.avatarDecoration : "none",
    bannerStyle: VALID_BANNER_STYLES.has(src.bannerStyle) ? src.bannerStyle : "solid",
    nameStyle: VALID_NAME_STYLES.has(src.nameStyle) ? src.nameStyle : "default",
    nameFont: VALID_NAME_FONTS.has(src.nameFont) ? src.nameFont : "default",
    nameplate: VALID_NAMEPLATES.has(src.nameplate) ? src.nameplate : "none",
    profileEffect: VALID_PROFILE_EFFECTS.has(src.profileEffect) ? src.profileEffect : "none",
    cardTheme: VALID_CARD_THEMES.has(src.cardTheme) ? src.cardTheme : "obsidian",
    bioStyle: VALID_BIO_STYLES.has(src.bioStyle) ? src.bioStyle : "frosted",
    msgPillStyle: VALID_MSG_PILL_STYLES.has(src.msgPillStyle) ? src.msgPillStyle : "default",
    presenceStatus: VALID_PRESENCE_STATUS.has(src.presenceStatus) ? src.presenceStatus : "online",
  };
}

const DEFAULT_CUSTOM_SENTINELS = {
  avatarSecondary: "#18181b",
  avatarDecoration: "none",
  bannerStyle: "solid",
  nameStyle: "default",
  nameFont: "default",
  nameplate: "none",
  profileEffect: "none",
  cardTheme: "obsidian",
  bioStyle: "frosted",
  msgPillStyle: "default",
  presenceStatus: "online",
};

function hasMeaningfulCustomization(raw) {
  if (!raw || typeof raw !== "object") return false;
  const c = sanitizeProfileCustomizationServer(raw);
  if (
    c.displayName ||
    c.pronouns ||
    c.customTag ||
    c.lastfmUsername ||
    c.avatarUrl ||
    c.bannerUrl ||
    c.decorationUrl ||
    c.profileEffectUrl ||
    c.nameplateUrl ||
    c.cardFrameUrl ||
    c.cardFrameId ||
    c.avatarColor ||
    c.cardBgColor ||
    c.avatarEmoji
  ) {
    return true;
  }
  for (const [k, def] of Object.entries(DEFAULT_CUSTOM_SENTINELS)) {
    if (c[k] && c[k] !== def) return true;
  }
  return false;
}

function mergeCustomizationObjects(baseRaw, incomingRaw) {
  const base = sanitizeProfileCustomizationServer(baseRaw);
  const inc = sanitizeProfileCustomizationServer(incomingRaw);
  const out = { ...base };
  for (const [k, val] of Object.entries(inc)) {
    const def = DEFAULT_CUSTOM_SENTINELS[k] ?? "";
    const incHasValue = val !== undefined && val !== null && val !== "" && val !== def;
    const baseHasValue = out[k] !== undefined && out[k] !== null && out[k] !== "" && out[k] !== def;
    if (incHasValue || !baseHasValue) {
      out[k] = val;
    }
  }
  return out;
}

function mergeSingleUserProfileEntry(existing, incoming, { preferIncoming = false } = {}) {
  if (!existing || typeof existing !== "object") return incoming;
  if (!incoming || typeof incoming !== "object") return existing;
  const exTs = Date.parse(existing.updatedAt || "") || 0;
  const incTs = Date.parse(incoming.updatedAt || "") || 0;
  const pickIncomingPrimary = preferIncoming ? true : incTs >= exTs;
  const primary = pickIncomingPrimary ? incoming : existing;
  const secondary = pickIncomingPrimary ? existing : incoming;
  const mergedCustom = mergeCustomizationObjects(secondary.customization, primary.customization);
  const bio =
    typeof primary.bio === "string" && primary.bio.trim()
      ? primary.bio
      : typeof secondary.bio === "string"
        ? secondary.bio
        : "";
  const statusText =
    typeof primary.statusText === "string" && primary.statusText.trim()
      ? primary.statusText
      : typeof secondary.statusText === "string"
        ? secondary.statusText
        : "";
  const newestTs = Math.max(exTs, incTs);
  return {
    bio,
    statusText,
    customization: mergedCustom,
    updatedAt: newestTs > 0 ? new Date(newestTs).toISOString() : primary.updatedAt || secondary.updatedAt || new Date().toISOString(),
  };
}

function mergeUserProfilesDict(
  remoteObj,
  localObj,
  { deletedKeys = new Set(), dirtyKeys = new Set(), clearedLastfm = new Set() } = {},
) {
  const out = {};
  if (remoteObj && typeof remoteObj === "object" && !Array.isArray(remoteObj)) {
    for (const [k, v] of Object.entries(remoteObj)) {
      const lower = String(k || "").trim().toLowerCase();
      if (!lower || deletedKeys.has(lower) || !v || typeof v !== "object") continue;
      out[lower] = v;
    }
  }
  if (localObj && typeof localObj === "object" && !Array.isArray(localObj)) {
    for (const [k, v] of Object.entries(localObj)) {
      const lower = String(k || "").trim().toLowerCase();
      if (!lower || deletedKeys.has(lower) || !v || typeof v !== "object") continue;
      const merged = mergeSingleUserProfileEntry(out[lower], v, {
        preferIncoming: dirtyKeys.has(lower),
      });
      if (clearedLastfm.has(lower) && merged?.customization) {
        merged.customization.lastfmUsername = "";
      }
      out[lower] = merged;
    }
  }
  return out;
}

function mergeKvValueBeforeRemoteWrite(key, remoteVal, localVal) {
  if (remoteVal === null || remoteVal === undefined) return localVal;
  const k = String(key);
  if (k === "user_profiles_v2") {
    const deletedSet = new Set([...getDeletedUsersSet(), ...deletedProfileKeys]);
    return mergeUserProfilesDict(remoteVal, localVal, {
      deletedKeys: deletedSet,
      dirtyKeys: locallyDirtyProfileKeys,
      clearedLastfm: clearedLastfmKeys,
    });
  }
  if (k === STUDIO_GAMES_KV_KEY) {
    return mergeStudioGamesLists(Array.isArray(remoteVal) ? remoteVal : [], Array.isArray(localVal) ? localVal : []);
  }
  if (k === STUDIO_PROFILES_KV_KEY) {
    return mergeStudioProfilesLists(Array.isArray(remoteVal) ? remoteVal : [], Array.isArray(localVal) ? localVal : []);
  }
  if (k === "chat_groups_v1" && typeof remoteVal === "object" && typeof localVal === "object") {
    return { ...remoteVal, ...localVal };
  }
  if (k === "studio_game_comments_v1" && typeof remoteVal === "object" && typeof localVal === "object") {
    const merged = {};
    const keys = new Set([...Object.keys(remoteVal || {}), ...Object.keys(localVal || {})]);
    for (const gId of keys) {
      const byId = new Map();
      for (const item of [...(Array.isArray(remoteVal?.[gId]) ? remoteVal[gId] : []), ...(Array.isArray(localVal?.[gId]) ? localVal[gId] : [])]) {
        if (!item || !item.id || deletedStudioCommentIds.has(item.id)) continue;
        byId.set(item.id, item);
      }
      const list = Array.from(byId.values())
        .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0))
        .slice(0, 100);
      if (list.length > 0) merged[gId] = list;
    }
    return merged;
  }
  if (k === "clan_battles_v1" && typeof remoteVal === "object" && typeof localVal === "object") {
    const merged = {};
    const keys = new Set([...Object.keys(remoteVal || {}), ...Object.keys(localVal || {})]);
    for (const bid of keys) {
      const r = remoteVal?.[bid];
      const l = localVal?.[bid];
      const chosen =
        l && r
          ? (Number(l.updatedAt) || 0) >= (Number(r.updatedAt) || 0)
            ? l
            : r
          : l || r;
      if (chosen && chosen.id) merged[bid] = chosen;
    }
    return merged;
  }
  if (k === "cookie_clans_v1" && typeof remoteVal === "object" && typeof localVal === "object") {
    const merged = {};
    const keys = new Set([...Object.keys(remoteVal || {}), ...Object.keys(localVal || {})]);
    for (const cid of keys) {
      const cidLower = String(cid || "").trim().toLowerCase();
      if (!cidLower || deletedClanIds.has(cidLower)) continue;
      const r = remoteVal?.[cid];
      const l = localVal?.[cid];
      const chosen =
        l && r
          ? (Number(l.updatedAt) || 0) >= (Number(r.updatedAt) || 0)
            ? l
            : r
          : l || r;
      if (!chosen || isAutomatedTestClanServer(chosen)) continue;
      if (!Array.isArray(chosen.members) || chosen.members.length === 0) continue;
      merged[cid] = chosen;
    }
    return merged;
  }
  if (k === "chat_timeouts_v1" && typeof remoteVal === "object" && typeof localVal === "object") {
    const now = Date.now();
    const merged = { ...remoteVal, ...localVal };
    for (const [uk, tv] of Object.entries(merged)) {
      if (!tv || (tv.until !== -1 && Number(tv.until) <= now)) delete merged[uk];
    }
    return merged;
  }
  if (k === "chat_history_v1" && Array.isArray(remoteVal) && Array.isArray(localVal)) {
    const byId = new Map();
    for (const m of [...remoteVal, ...localVal]) {
      if (!m || !m.id) continue;
      const prev = byId.get(m.id);
      if (!prev || Number(m.editedAt || 0) >= Number(prev.editedAt || 0)) byId.set(m.id, m);
    }
    return trimChatHistoryPerChannel(Array.from(byId.values()));
  }
  if ((k === "staff_moderators_v1" || k === "goat_users_v1" || k === "deleted_users_v1") && Array.isArray(remoteVal) && Array.isArray(localVal)) {
    return Array.from(new Set([...remoteVal, ...localVal].map((s) => String(s || "").trim().toLowerCase()).filter(Boolean)));
  }
  if (k === "staff_user_notes_deleted_v1" && Array.isArray(remoteVal) && Array.isArray(localVal)) {
    return Array.from(new Set([...remoteVal, ...localVal].map((s) => String(s || "").trim()).filter(Boolean))).slice(-300);
  }
  if (k === "staff_action_logs_v1" && Array.isArray(remoteVal) && Array.isArray(localVal)) {
    const byId = new Map();
    for (const item of [...remoteVal, ...localVal]) {
      if (!item || !item.id) continue;
      byId.set(String(item.id), item);
    }
    return Array.from(byId.values())
      .sort((a, b) => (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0))
      .slice(-MAX_STAFF_ACTION_LOGS);
  }
  if (k === "staff_user_notes_v1" && typeof remoteVal === "object" && typeof localVal === "object") {
    const merged = {};
    const keys = new Set([...Object.keys(remoteVal || {}), ...Object.keys(localVal || {})]);
    for (const uk of keys) {
      const rArr = Array.isArray(remoteVal?.[uk]) ? remoteVal[uk] : [];
      const lArr = Array.isArray(localVal?.[uk]) ? localVal[uk] : [];
      const byId = new Map();
      for (const n of [...rArr, ...lArr]) {
        if (!n || !n.id || deletedStaffNoteIds.has(String(n.id))) continue;
        byId.set(String(n.id), n);
      }
      const list = Array.from(byId.values())
        .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0))
        .slice(0, MAX_NOTES_PER_USER);
      if (list.length > 0) merged[uk] = list;
    }
    return merged;
  }
  if (k === "user_achievements_v1" && typeof remoteVal === "object" && typeof localVal === "object") {
    const merged = {};
    const keys = new Set([...Object.keys(remoteVal || {}), ...Object.keys(localVal || {})]);
    for (const uk of keys) {
      const rArr = Array.isArray(remoteVal?.[uk]) ? remoteVal[uk] : [];
      const lArr = Array.isArray(localVal?.[uk]) ? localVal[uk] : [];
      const byId = new Map();
      for (const item of [...rArr, ...lArr]) {
        if (item && typeof item.id === "string" && typeof item.title === "string" && !byId.has(item.id)) {
          byId.set(item.id, item);
        }
      }
      const list = Array.from(byId.values())
        .sort((a, b) => (Number(b.unlockedAt) || 0) - (Number(a.unlockedAt) || 0))
        .slice(0, 250);
      if (list.length > 0) merged[uk] = list;
    }
    return merged;
  }
  if (k === "chat_hashtags_v1" && typeof remoteVal === "object" && typeof localVal === "object") {
    const merged = {};
    const keys = new Set([...Object.keys(remoteVal || {}), ...Object.keys(localVal || {})]);
    for (const tag of keys) {
      const r = remoteVal?.[tag];
      const l = localVal?.[tag];
      const rc = Array.isArray(r) ? Number(r[0]) || 0 : Number(r?.c) || 0;
      const rt = Array.isArray(r) ? Number(r[1]) || 0 : Number(r?.t) || 0;
      const rm = Array.isArray(r) ? (Array.isArray(r[2]) ? r[2] : []) : (Array.isArray(r?.m) ? r.m : []);
      const lc = Array.isArray(l) ? Number(l[0]) || 0 : Number(l?.c) || 0;
      const lt = Array.isArray(l) ? Number(l[1]) || 0 : Number(l?.t) || 0;
      const lm = Array.isArray(l) ? (Array.isArray(l[2]) ? l[2] : []) : (Array.isArray(l?.m) ? l.m : []);
      const ids = Array.from(new Set([...rm, ...lm].map(String).filter(Boolean))).slice(-MAX_IDS_PER_HASHTAG);
      merged[tag] = [Math.max(rc, lc, ids.length), Math.max(rt, lt), ids];
    }
    return merged;
  }
  if (k === "user_last_active_v1" && typeof remoteVal === "object" && typeof localVal === "object") {
    const merged = {};
    const keys = new Set([...Object.keys(remoteVal || {}), ...Object.keys(localVal || {})]);
    for (const uk of keys) {
      const ts = Math.max(Number(remoteVal?.[uk]) || 0, Number(localVal?.[uk]) || 0);
      if (ts > 0) merged[uk] = ts;
    }
    return merged;
  }
  if (remoteVal && typeof remoteVal === "object" && !Array.isArray(remoteVal) && localVal && typeof localVal === "object" && !Array.isArray(localVal)) {
    return { ...remoteVal, ...localVal };
  }
  return localVal;
}

function extractCustomizationFromSyncPayload(username, payloadJsonOrObj) {
  const lower = String(username || "").trim().toLowerCase();
  if (!lower || !payloadJsonOrObj) return null;
  let parsedPayload = payloadJsonOrObj;
  if (typeof payloadJsonOrObj === "string") {
    try {
      parsedPayload = JSON.parse(payloadJsonOrObj);
    } catch {
      return null;
    }
  }
  const ls = parsedPayload?.localStorage && typeof parsedPayload.localStorage === "object"
    ? parsedPayload.localStorage
    : parsedPayload;
  if (!ls || typeof ls !== "object") return null;

  const exactKey = `cookie_profile_custom_v1:${lower}`;
  let rawVal = ls[exactKey];
  if (!rawVal) {
    for (const [k, v] of Object.entries(ls)) {
      if (typeof k === "string" && k.toLowerCase() === exactKey && v) {
        rawVal = v;
        break;
      }
    }
  }
  if (!rawVal) return null;
  let parsedCustom = rawVal;
  if (typeof rawVal === "string") {
    try {
      parsedCustom = JSON.parse(rawVal);
    } catch {
      return null;
    }
  }
  if (!parsedCustom || typeof parsedCustom !== "object") return null;
  const sanitized = sanitizeProfileCustomizationServer(parsedCustom);
  return hasMeaningfulCustomization(sanitized) ? sanitized : null;
}

function recoverUserProfileFromSyncPayload(username, payloadJsonOrObj, updatedAt = "") {
  const clean = String(username || "").trim();
  const key = clean.toLowerCase();
  if (!clean || isReservedSystemUsername(clean) || isTemporaryGuestName(clean) || getDeletedUsersSet().has(key) || deletedProfileKeys.has(key)) {
    return false;
  }
  const custom = extractCustomizationFromSyncPayload(clean, payloadJsonOrObj);
  if (!custom) return false;
  const existing = userProfiles.get(key);
  if (existing && hasMeaningfulCustomization(existing.customization)) {
    // Only fill missing sub-fields if recovered backup is newer or fills missing media
    const merged = mergeSingleUserProfileEntry(
      existing,
      { bio: existing.bio || "", statusText: existing.statusText || "", customization: custom, updatedAt: updatedAt || existing.updatedAt || "" },
      { preferIncoming: false }
    );
    if (JSON.stringify(merged.customization) === JSON.stringify(existing.customization)) {
      return false;
    }
    userProfiles.set(key, merged);
    locallyDirtyProfileKeys.add(key);
    return true;
  }
  userProfiles.set(key, {
    bio: existing?.bio || "",
    statusText: existing?.statusText || "",
    customization: custom,
    updatedAt: updatedAt || existing?.updatedAt || new Date().toISOString(),
  });
  locallyDirtyProfileKeys.add(key);
  return true;
}

function recoverProfilesFromChatHistory(messages = (typeof chatHistory !== "undefined" ? chatHistory : [])) {
  let recoveredCount = 0;
  const deleted = getDeletedUsersSet();
  if (Array.isArray(messages)) {
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i];
      const author = String(msg?.author || "").trim();
      const key = author.toLowerCase();
      if (!author || isTemporaryGuestName(author) || deleted.has(key) || deletedProfileKeys.has(key)) continue;
      if (msg?.customization && hasMeaningfulCustomization(msg.customization)) {
        const sanitized = sanitizeProfileCustomizationServer(msg.customization);
        const existing = userProfiles.get(key);
        if (!existing || !hasMeaningfulCustomization(existing.customization)) {
          userProfiles.set(key, {
            bio: existing?.bio || "",
            statusText: existing?.statusText || "",
            customization: sanitized,
            updatedAt: existing?.updatedAt || msg.timestamp || new Date().toISOString(),
          });
          locallyDirtyProfileKeys.add(key);
          recoveredCount++;
        }
      }
    }
  }
  return recoveredCount;
}

function recoverProfilesFromLocalSqliteAndHistory() {
  if (localProfileRecoveryDone) return 0;
  localProfileRecoveryDone = true;
  const deleted = getDeletedUsersSet();

  // 1. Recover any non-default profile customizations stored on recent chat messages
  let recoveredCount = recoverProfilesFromChatHistory();

  // 2. Recover saved cookie_profile_custom_v1:* blobs from local SQLite sync_json & legacy app_kv backups
  try {
    const db = openCloudSyncDb(true);
    try {
      const syncRows = db
        .query("SELECT u.username, sj.payload_json, sj.updated_at FROM sync_json sj JOIN users u ON u.id = sj.user_id")
        .all();
      for (const sr of syncRows || []) {
        if (sr?.username && sr?.payload_json) {
          if (recoverUserProfileFromSyncPayload(sr.username, sr.payload_json, sr.updated_at || "")) {
            recoveredCount++;
          }
        }
      }
      const backupKvRows = db
        .query("SELECT k, v FROM app_kv WHERE k LIKE 'user_profiles%'")
        .all();
      for (const bkv of backupKvRows || []) {
        if (!bkv?.v || typeof bkv.v !== "string") continue;
        try {
          const parsed = JSON.parse(bkv.v);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            for (const [pk, pv] of Object.entries(parsed)) {
              const lower = String(pk || "").trim().toLowerCase();
              if (!lower || deleted.has(lower) || deletedProfileKeys.has(lower) || !pv || typeof pv !== "object") continue;
              const merged = mergeSingleUserProfileEntry(userProfiles.get(lower), pv, { preferIncoming: false });
              if (!userProfiles.has(lower) || (!hasMeaningfulCustomization(userProfiles.get(lower)?.customization) && hasMeaningfulCustomization(merged?.customization))) {
                userProfiles.set(lower, merged);
                locallyDirtyProfileKeys.add(lower);
                recoveredCount++;
              }
            }
          }
        } catch {}
      }
    } finally {
      db.close();
    }
  } catch {}

  if (recoveredCount > 0) {
    persistUserProfilesLocalOnly();
  }
  return recoveredCount;
}

async function recoverMissingProfilesFromSupabaseSyncAsync() {
  // Egress guard: once remote user_profiles_v2 is hydrated in RAM, only run batch recovery if userProfiles is completely empty
  if (
    !USE_SUPABASE_CLOUDSYNC ||
    !hasLoadedRemoteKvSuccessfully ||
    isSupabaseDegraded() ||
    supabaseProfilesBackfillStarted ||
    userProfiles.size > 0
  ) {
    supabaseProfilesBackfillStarted = true;
    return 0;
  }
  supabaseProfilesBackfillStarted = true;
  try {
    const csMap = await getCloudSyncUsersMapAsync().catch(() => new Map());
    const deleted = getDeletedUsersSet();
    const candidates = [];
    for (const [k, rec] of csMap.entries()) {
      const uid = Number(rec?.id) || 0;
      if (uid <= 0 || deleted.has(k) || deletedProfileKeys.has(k)) continue;
      const existing = userProfiles.get(k);
      if (!existing || !hasMeaningfulCustomization(existing.customization)) {
        candidates.push({ id: uid, username: rec.username, key: k });
      }
    }
    if (candidates.length === 0) return 0;

    let recovered = 0;
    const uncachedCandidates = [];
    for (const c of candidates) {
      const cachedBlob = cloudSyncBlobCache.get(Number(c.id));
      if (cachedBlob && cachedBlob.payload_json) {
        if (recoverUserProfileFromSyncPayload(c.username, cachedBlob.payload_json, cachedBlob.updated_at || "")) {
          recovered++;
        }
      } else {
        uncachedCandidates.push(c);
      }
    }

    const batchSize = 5; // Small chunks so Postgres never allocates large concurrent TOAST buffers
    const maxBatches = 8; // Up to 40 uncached missing profiles per startup
    for (let i = 0; i < uncachedCandidates.length && i < batchSize * maxBatches; i += batchSize) {
      if (isSupabaseDegraded()) break;
      const batch = uncachedCandidates.slice(i, i + batchSize);
      const idToUser = new Map(batch.map((c) => [c.id, c.username]));
      const batchIds = batch.map((c) => Number(c.id));
      const res = await aivenDb
        .query(
          "SELECT user_id, payload_json, updated_at FROM public.cloudsync_sync WHERE user_id = ANY($1::bigint[]) LIMIT 5",
          [batchIds]
        )
        .catch(() => null);
      if (!res || !Array.isArray(res.rows)) break;
      for (const row of res.rows) {
        const uid = Number(row?.user_id);
        const uname = idToUser.get(uid);
        if (row?.payload_json && uid > 0) {
          cloudSyncBlobCache.set(uid, {
            payload_json: String(row.payload_json),
            updated_at: row.updated_at ? String(row.updated_at) : null,
          });
        }
        if (uname && row?.payload_json) {
          if (recoverUserProfileFromSyncPayload(uname, row.payload_json, row.updated_at || "")) {
            recovered++;
          }
        }
      }
    }
    if (recovered > 0) {
      console.log(`[profiles] Recovered ${recovered} user profile customization(s) from cloudsync_sync`);
      persistUserProfiles();
      broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");
    }
    return recovered;
  } catch {
    return 0;
  }
}

function applyChatMetaKvMap(kvMap) {
  const mods = kvMap.staff_moderators_v1;
  if (Array.isArray(mods)) {
    for (const u of mods) {
      const clean = String(u || "").trim().toLowerCase();
      if (clean && !OWNER_USERNAMES.has(clean)) staffModerators.add(clean);
    }
  }
  const goats = kvMap.goat_users_v1;
  if (Array.isArray(goats)) {
    for (const u of goats) {
      const clean = String(u || "").trim().toLowerCase();
      if (clean) goatUsers.add(clean);
    }
  }
  const profs = kvMap.user_profiles_v2;
  if (profs && typeof profs === "object") {
    const deleted = getDeletedUsersSet();
    for (const [k, v] of Object.entries(profs)) {
      const lower = String(k || "").trim().toLowerCase();
      if (!lower || deleted.has(lower) || deletedProfileKeys.has(lower) || !v || typeof v !== "object") continue;
      lastRemoteUserProfilesSnapshot[lower] = v;
      userProfiles.set(
        lower,
        mergeSingleUserProfileEntry(userProfiles.get(lower), v, { preferIncoming: false })
      );
    }
  }
  const achs = kvMap.user_achievements_v1;
  if (achs && typeof achs === "object") {
    for (const [k, list] of Object.entries(achs)) {
      const lower = String(k || "").trim().toLowerCase();
      if (!lower || !Array.isArray(list)) continue;
      const existing = userAchievements.get(lower) || [];
      const byId = new Map();
      for (const item of existing) {
        if (item && item.id) byId.set(item.id, item);
      }
      for (const item of list) {
        if (item && typeof item.id === "string" && typeof item.title === "string" && !byId.has(item.id)) {
          byId.set(item.id, item);
        }
      }
      const merged = Array.from(byId.values())
        .sort((a, b) => (Number(b.unlockedAt) || 0) - (Number(a.unlockedAt) || 0))
        .slice(0, 250);
      userAchievements.set(lower, merged);
    }
  }
  const tms = kvMap.chat_timeouts_v1;
  if (tms && typeof tms === "object") {
    const now = Date.now();
    for (const [k, v] of Object.entries(tms)) {
      if (k && v && typeof v === "object") {
        if (v.until === -1 || Number(v.until) > now) {
          chatTimeouts.set(k.toLowerCase(), v);
        }
      }
    }
  }
  const hist = kvMap.chat_history_v1;
  if (Array.isArray(hist) && typeof chatHistory !== "undefined") {
    const byId = new Map();
    for (const m of [...hist, ...chatHistory]) {
      if (!m || typeof m !== "object" || !m.id || !m.author || !m.channel) continue;
      const idStr = String(m.id);
      if (deletedChatMessageIds.has(idStr)) continue;
      byId.set(idStr, m);
    }
    const merged = trimChatHistoryPerChannel(Array.from(byId.values()));
    chatHistory.splice(0, chatHistory.length, ...merged);
  }
  if (Array.isArray(hist)) {
    recoverProfilesFromChatHistory(hist);
  }
  const grps = kvMap.chat_groups_v1;
  if (grps && typeof grps === "object") {
    for (const [gid, grp] of Object.entries(grps)) {
      if (gid && grp && typeof grp === "object" && Array.isArray(grp.members)) {
        const members = Array.from(
          new Set(
            grp.members
              .map((m) => String(m || "").trim().toLowerCase())
              .filter(Boolean)
          )
        );
        if (members.length > 0) {
          chatGroups.set(String(gid), {
            id: String(gid),
            name: String(grp.name || "group chat").trim().slice(0, 32) || "group chat",
            creator: String(grp.creator || members[0]).trim(),
            members,
            createdAt: Number(grp.createdAt) || Date.now(),
          });
        }
      }
    }
  }
  const storedChannels = kvMap.chat_channels_v1;
  if (Array.isArray(storedChannels) && storedChannels.length > 0) {
    const sanitized = storedChannels
      .filter((c) => c && typeof c === "object" && c.id && c.name)
      .map((c) => ({
        id: String(c.id).trim().slice(0, 40),
        name: String(c.name).trim().slice(0, 32),
        icon: String(c.icon || "fa-hashtag").trim().slice(0, 40) || "fa-hashtag",
        categoryId: String(c.categoryId || "social").trim().slice(0, 32) || "social",
        categoryLabel: String(c.categoryLabel || c.categoryId || "social").trim().slice(0, 32) || "social",
        visibility: c.visibility === "staff" ? "staff" : "all",
        writeAccess: c.writeAccess === "staff" ? "staff" : "all",
        ...(c.createdAt ? { createdAt: Number(c.createdAt) } : {}),
        ...(c.updatedAt ? { updatedAt: Number(c.updatedAt) } : {}),
        ...(c.updatedBy ? { updatedBy: String(c.updatedBy) } : {}),
      }));
    if (sanitized.length > 0) {
      chatChannels.splice(0, chatChannels.length, ...sanitized);
      if (!chatChannels.some((c) => c.id === "staff-chat")) {
        chatChannels.splice(3, 0, {
          id: "staff-chat",
          name: "staff-chat",
          icon: "fa-user-shield",
          categoryId: "staff",
          categoryLabel: "staff",
          visibility: "staff",
          writeAccess: "staff",
        });
      }
    }
  }
  const storedHashtags = kvMap.chat_hashtags_v1;
  if (storedHashtags && typeof storedHashtags === "object") {
    for (const [rawTag, rawVal] of Object.entries(storedHashtags)) {
      const tag = String(rawTag || "").trim().toLowerCase().replace(/^#/, "");
      if (!tag || !/^[a-z][a-z0-9_-]{1,31}$/.test(tag)) continue;
      let c = 0;
      let t = 0;
      let m = [];
      if (Array.isArray(rawVal)) {
        c = Number(rawVal[0]) || 0;
        t = Number(rawVal[1]) || 0;
        m = Array.isArray(rawVal[2]) ? rawVal[2].map(String).filter(Boolean).slice(-MAX_IDS_PER_HASHTAG) : [];
      } else if (rawVal && typeof rawVal === "object") {
        c = Number(rawVal.c) || 0;
        t = Number(rawVal.t) || 0;
        m = Array.isArray(rawVal.m) ? rawVal.m.map(String).filter(Boolean).slice(-MAX_IDS_PER_HASHTAG) : [];
      }
      const prev = chatHashtags.get(tag);
      if (!prev) {
        chatHashtags.set(tag, { c: Math.max(c, m.length), t, m });
      } else {
        const mergedIds = Array.from(new Set([...prev.m, ...m])).slice(-MAX_IDS_PER_HASHTAG);
        chatHashtags.set(tag, {
          c: Math.max(prev.c, c, mergedIds.length),
          t: Math.max(prev.t, t),
          m: mergedIds,
        });
      }
    }
  }
  if (Array.isArray(chatHistory) && chatHistory.length > 0) {
    for (const msg of chatHistory) {
      indexMessageHashtags(msg, { persist: false });
    }
  }
  const storedBackgrounds = kvMap.chat_backgrounds_v1;
  if (storedBackgrounds && typeof storedBackgrounds === "object") {
    for (const [chId, rawUrl] of Object.entries(storedBackgrounds)) {
      const cleanCh = String(chId || "").trim().slice(0, 120);
      const cleanUrl = typeof rawUrl === "string" ? rawUrl.trim().slice(0, 1200) : "";
      if (cleanCh && cleanUrl) {
        chatBackgrounds.set(cleanCh, cleanUrl);
      }
    }
  }
  const sGames = kvMap[STUDIO_GAMES_KV_KEY];
  if (Array.isArray(sGames)) {
    const mergedGames = mergeStudioGamesLists(publishedStudioGames, sGames);
    publishedStudioGames.splice(0, publishedStudioGames.length, ...mergedGames);
  }
  const sStudios = kvMap[STUDIO_PROFILES_KV_KEY];
  if (Array.isArray(sStudios)) {
    const mergedStudios = mergeStudioProfilesLists(customStudios, sStudios);
    customStudios.splice(0, customStudios.length, ...mergedStudios);
  }
  const delNoteIds = kvMap.staff_user_notes_deleted_v1;
  if (Array.isArray(delNoteIds)) {
    for (const nid of delNoteIds) {
      const cleanId = String(nid || "").trim();
      if (cleanId) deletedStaffNoteIds.add(cleanId);
    }
  }
  const sLogs = kvMap.staff_action_logs_v1;
  if (Array.isArray(sLogs)) {
    const byId = new Map();
    for (const item of [...staffActionLogs, ...sLogs]) {
      if (!item || typeof item !== "object" || !item.id || !item.action) continue;
      byId.set(String(item.id), item);
    }
    const mergedLogs = Array.from(byId.values())
      .sort((a, b) => (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0))
      .slice(-MAX_STAFF_ACTION_LOGS);
    staffActionLogs.splice(0, staffActionLogs.length, ...mergedLogs);
  }
  const sNotes = kvMap.staff_user_notes_v1;
  if (sNotes && typeof sNotes === "object") {
    for (const [rawKey, list] of Object.entries(sNotes)) {
      const uk = String(rawKey || "").trim().toLowerCase();
      if (!uk || !Array.isArray(list)) continue;
      const existing = staffUserNotes.get(uk) || [];
      const byId = new Map();
      for (const n of [...existing, ...list]) {
        if (!n || typeof n !== "object" || !n.id || !n.note) continue;
        if (deletedStaffNoteIds.has(String(n.id))) continue;
        byId.set(String(n.id), n);
      }
      const nextList = Array.from(byId.values())
        .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0))
        .slice(0, MAX_NOTES_PER_USER);
      if (nextList.length > 0) staffUserNotes.set(uk, nextList);
      else staffUserNotes.delete(uk);
    }
  }
  const sBannedDevs = kvMap.banned_devices_v1;
  let purgedFalseAutoBans = false;
  if (Array.isArray(sBannedDevs)) {
    const byId = new Map();
    for (const item of [...bannedDevices, ...sBannedDevs]) {
      if (!item || typeof item !== "object") continue;
      if (isAutoFalsePositiveBanReason(item.banned_reason)) {
        purgedFalseAutoBans = true;
        continue;
      }
      const fp = String(item.fingerprint_id || "").trim();
      const st = String(item.storage_token || "").trim();
      // Drop IP-only fallback entries (school NAT IPs are shared by many innocent users)
      if (!fp && !st) {
        purgedFalseAutoBans = true;
        continue;
      }
      const id = String(item.id || `${fp}:${st}`);
      byId.set(id, {
        id,
        fingerprint_id: fp,
        storage_token: st,
        banned_username: String(item.banned_username || "").trim(),
        banned_reason: String(item.banned_reason || "").trim(),
        high_confidence_spam: Boolean(item.high_confidence_spam),
        created_at: item.created_at || new Date().toISOString(),
      });
    }
    if (byId.size !== sBannedDevs.length) purgedFalseAutoBans = true;
    bannedDevices.splice(0, bannedDevices.length, ...Array.from(byId.values()).slice(-1000));
  }
  const sShadow = kvMap.shadowbanned_users_v1;
  if (Array.isArray(sShadow)) {
    for (const u of sShadow) {
      const clean = String(u || "").trim().toLowerCase();
      if (clean && !OWNER_USERNAMES.has(clean)) shadowbannedUsers.add(clean);
    }
  }
  const sBannedAccts = kvMap.banned_accounts_v1;
  if (sBannedAccts && typeof sBannedAccts === "object") {
    for (const [k, v] of Object.entries(sBannedAccts)) {
      const clean = String(k || "").trim().toLowerCase();
      if (!clean || OWNER_USERNAMES.has(clean) || !v || typeof v !== "object") continue;
      const byStr = String(v.by || "staff").trim().toLowerCase();
      const reasonStr = String(v.reason || "").trim();
      // Automatically clear false-positive auto-propagated bans while keeping all manual staff bans
      if (byStr === "system" || byStr === "automod" || isAutoFalsePositiveBanReason(reasonStr)) {
        bannedAccounts.delete(clean);
        purgedFalseAutoBans = true;
        continue;
      }
      bannedAccounts.set(clean, {
        username: String(v.username || clean).trim(),
        reason: String(v.reason || "account banned by staff").trim().slice(0, 160),
        by: String(v.by || "staff").trim(),
        createdAt: String(v.createdAt || ""),
      });
      knownUsers.delete(clean);
      if (cloudSyncUsersCache.map) cloudSyncUsersCache.map.delete(clean);
    }
  }
  if (purgedFalseAutoBans) {
    try {
      persistBannedAccounts();
      persistBannedDevices();
    } catch {}
  }
  const sDevMap = kvMap.user_device_map_v1;
  if (sDevMap && typeof sDevMap === "object") {
    for (const [uk, val] of Object.entries(sDevMap)) {
      const cleanK = String(uk || "").trim().toLowerCase();
      if (!cleanK || !val || typeof val !== "object") continue;
      userDeviceMap.set(cleanK, {
        fingerprint_id: String(val.fingerprint_id || "").trim().slice(0, 120),
        storage_token: String(val.storage_token || "").trim().slice(0, 120),
        updatedAt: Number(val.updatedAt) || Date.now(),
      });
    }
  }
  const sGuestMap = kvMap.device_guest_ids_v1;
  if (sGuestMap && typeof sGuestMap === "object") {
    for (const [dk, val] of Object.entries(sGuestMap)) {
      const cleanDk = String(dk || "").trim().slice(0, 140);
      if (!cleanDk || (!cleanDk.startsWith("fp:") && !cleanDk.startsWith("st:"))) continue;
      const rawGuest = typeof val === "string" ? val : val?.guestId;
      const cleanGuest = String(rawGuest || "").trim().toLowerCase();
      if (!/^guest_\d{4,5}$/.test(cleanGuest)) continue;
      deviceGuestIdMap.set(cleanDk, {
        guestId: cleanGuest,
        updatedAt: Number(val?.updatedAt) || Date.now(),
      });
      if (!guestIdOwnerMap.has(cleanGuest)) {
        guestIdOwnerMap.set(cleanGuest, cleanDk);
      }
    }
  }
  const sCreatedMap = kvMap.user_created_at_v1;
  if (sCreatedMap && typeof sCreatedMap === "object") {
    for (const [uk, ts] of Object.entries(sCreatedMap)) {
      const cleanK = String(uk || "").trim().toLowerCase();
      const numTs = Number(ts) || 0;
      if (cleanK && numTs > 0) userCreatedAtMap.set(cleanK, numTs);
    }
  }
  const sLastActiveMap = kvMap.user_last_active_v1;
  if (sLastActiveMap && typeof sLastActiveMap === "object") {
    for (const [uk, ts] of Object.entries(sLastActiveMap)) {
      const cleanK = String(uk || "").trim().toLowerCase();
      const numTs = Number(ts) || 0;
      if (cleanK && numTs > 0) {
        userLastActiveMap.set(cleanK, Math.max(Number(userLastActiveMap.get(cleanK)) || 0, numTs));
      }
    }
  }
  const sRecoveryMap = kvMap.user_recovery_questions_v1;
  if (sRecoveryMap && typeof sRecoveryMap === "object") {
    for (const [uk, entry] of Object.entries(sRecoveryMap)) {
      const cleanK = String(uk || "").trim().toLowerCase();
      if (!cleanK || !entry || typeof entry !== "object") continue;
      const qid = String(entry.questionId || "").trim();
      const ans = String(entry.answerNorm || "").trim();
      if (RECOVERY_QUESTIONS_BY_ID.has(qid) && ans) {
        const existing = userRecoveryMap.get(cleanK);
        const incomingTs = Number(entry.updatedAt) || 0;
        if (!existing || incomingTs >= (existing.updatedAt || 0)) {
          userRecoveryMap.set(cleanK, {
            questionId: qid,
            answerNorm: ans,
            updatedAt: incomingTs || Date.now(),
          });
        }
      }
    }
  }
  if (typeof hydrateCommunityFeaturesFromKvMap === "function") {
    hydrateCommunityFeaturesFromKvMap(kvMap);
  }
}

function ensureChatMetaLoaded() {
  if (chatMetaLoadedFromDb) return;
  chatMetaLoadedFromDb = true;
  applyChatMetaKvMap({
    staff_moderators_v1: kvGetJson("staff_moderators_v1", []),
    goat_users_v1: kvGetJson("goat_users_v1", []),
    user_profiles_v2: kvGetJson("user_profiles_v2", {}),
    user_achievements_v1: kvGetJson("user_achievements_v1", {}),
    chat_timeouts_v1: kvGetJson("chat_timeouts_v1", {}),
    chat_history_v1: kvGetJson("chat_history_v1", []),
    chat_groups_v1: kvGetJson("chat_groups_v1", {}),
    chat_channels_v1: kvGetJson("chat_channels_v1", []),
    chat_backgrounds_v1: kvGetJson("chat_backgrounds_v1", {}),
    chat_hashtags_v1: kvGetJson("chat_hashtags_v1", {}),
    staff_action_logs_v1: kvGetJson("staff_action_logs_v1", []),
    staff_user_notes_v1: kvGetJson("staff_user_notes_v1", {}),
    staff_user_notes_deleted_v1: kvGetJson("staff_user_notes_deleted_v1", []),
    banned_devices_v1: kvGetJson("banned_devices_v1", []),
    shadowbanned_users_v1: kvGetJson("shadowbanned_users_v1", []),
    banned_accounts_v1: kvGetJson("banned_accounts_v1", {}),
    user_device_map_v1: kvGetJson("user_device_map_v1", {}),
    device_guest_ids_v1: kvGetJson("device_guest_ids_v1", {}),
    user_created_at_v1: kvGetJson("user_created_at_v1", {}),
    user_last_active_v1: kvGetJson("user_last_active_v1", {}),
    user_recovery_questions_v1: kvGetJson("user_recovery_questions_v1", {}),
    game_leaderboards_v1: kvGetJson("game_leaderboards_v1", {}),
    game_reviews_v1: kvGetJson("game_reviews_v1", {}),
    cookie_clans_v1: kvGetJson("cookie_clans_v1", {}),
    clan_battles_v1: kvGetJson("clan_battles_v1", {}),
    studio_ghost_runs_v1: kvGetJson("studio_ghost_runs_v1", {}),
    studio_progress_v1: kvGetJson("studio_progress_v1", {}),
    studio_game_comments_v1: kvGetJson("studio_game_comments_v1", {}),
    [STUDIO_GAMES_KV_KEY]: kvGetJson(STUDIO_GAMES_KV_KEY, []),
    [STUDIO_PROFILES_KV_KEY]: kvGetJson(STUDIO_PROFILES_KV_KEY, []),
  });
  try {
    const db = openCloudSyncDb(true);
    const localBans = db
      .query(
        "SELECT id, fingerprint_id, storage_token, banned_username, banned_reason, high_confidence_spam, created_at FROM banned_devices"
      )
      .all();
    for (const b of localBans || []) {
      if (isAutoFalsePositiveBanReason(b?.banned_reason)) continue;
      const fp = String(b?.fingerprint_id || "").trim();
      const st = String(b?.storage_token || "").trim();
      if (!fp && !st) continue;
      if (!bannedDevices.some((x) => x.fingerprint_id === fp && x.storage_token === st)) {
        bannedDevices.push({
          id: String(b.id || `${fp}:${st}`),
          fingerprint_id: fp,
          storage_token: st,
          banned_username: String(b.banned_username || ""),
          banned_reason: String(b.banned_reason || ""),
          high_confidence_spam: Boolean(b.high_confidence_spam),
          created_at: b.created_at || new Date().toISOString(),
        });
      }
    }
    const localUsers = db
      .query(
        "SELECT username, last_fingerprint_id, last_storage_token, is_shadowbanned, created_at FROM users"
      )
      .all();
    for (const u of localUsers || []) {
      const uk = String(u?.username || "").trim().toLowerCase();
      if (!uk) continue;
      if (u.is_shadowbanned && !OWNER_USERNAMES.has(uk)) shadowbannedUsers.add(uk);
      const fp = String(u.last_fingerprint_id || "").trim();
      const st = String(u.last_storage_token || "").trim();
      if ((fp || st) && !userDeviceMap.has(uk)) {
        userDeviceMap.set(uk, { fingerprint_id: fp, storage_token: st, updatedAt: Date.now() });
      }
      if (u.created_at && !userCreatedAtMap.has(uk)) {
        const parsed = Date.parse(String(u.created_at));
        if (Number.isFinite(parsed) && parsed > 0) userCreatedAtMap.set(uk, parsed);
      }
    }
  } catch {}
  recoverProfilesFromLocalSqliteAndHistory();
}

function persistBannedDevices() {
  kvSetJson("banned_devices_v1", bannedDevices.slice(-1000));
}

function persistShadowbannedUsers() {
  kvSetJson("shadowbanned_users_v1", Array.from(shadowbannedUsers));
}

function persistBannedAccounts() {
  const out = {};
  let count = 0;
  for (const [k, v] of bannedAccounts.entries()) {
    out[k] = v;
    if (++count >= 5000) break;
  }
  kvSetJson("banned_accounts_v1", out);
}

function persistUserDeviceMap() {
  const out = {};
  let count = 0;
  for (const [k, v] of userDeviceMap.entries()) {
    out[k] = v;
    if (++count >= 5000) break;
  }
  kvSetJson("user_device_map_v1", out);
}

function persistDeviceGuestIdMap() {
  if (deviceGuestIdPersistTimer) return;
  deviceGuestIdPersistTimer = setTimeout(() => {
    deviceGuestIdPersistTimer = null;
    try {
      const entries = Array.from(deviceGuestIdMap.entries())
        .sort((a, b) => (Number(b[1]?.updatedAt) || 0) - (Number(a[1]?.updatedAt) || 0))
        .slice(0, 8000);
      const out = {};
      for (const [k, v] of entries) {
        out[k] = v;
      }
      kvSetJson("device_guest_ids_v1", out);
    } catch {}
  }, 1500);
  if (typeof deviceGuestIdPersistTimer.unref === "function") {
    deviceGuestIdPersistTimer.unref();
  }
}

function extractGuestIdCookieFromReqSync(req) {
  try {
    let raw = "";
    if (req?.cookies?.op_guest_id) raw = String(req.cookies.op_guest_id).trim();
    else if (typeof req?.headers?.cookie === "string") {
      const m = req.headers.cookie.match(/(?:^|;\s*)op_guest_id=([^;]+)/);
      if (m && m[1]) raw = decodeURIComponent(m[1].trim());
    }
    const clean = raw.toLowerCase();
    return /^guest_\d{4,5}$/.test(clean) ? clean : "";
  } catch {
    return "";
  }
}

function setGuestIdCookie(res, req, guestId) {
  try {
    if (!res || res.headersSent || !guestId || !/^guest_\d{4,5}$/i.test(guestId)) return;
    const forwardedProto = String(req?.headers?.["x-forwarded-proto"] || "")
      .split(",")[0]
      .trim()
      .toLowerCase();
    const isHttps = Boolean(req?.secure || forwardedProto === "https");
    const maxAge = 365 * 24 * 60 * 60;
    const base = `Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isHttps ? "; Secure" : ""}`;
    const cookieStr = `op_guest_id=${encodeURIComponent(guestId.toLowerCase())}; ${base}`;
    const prev = res.getHeader("Set-Cookie");
    if (!prev) {
      res.setHeader("Set-Cookie", [cookieStr]);
    } else if (Array.isArray(prev)) {
      if (!prev.some((c) => String(c).startsWith("op_guest_id="))) {
        res.setHeader("Set-Cookie", [...prev, cookieStr]);
      }
    } else if (!String(prev).startsWith("op_guest_id=")) {
      res.setHeader("Set-Cookie", [String(prev), cookieStr]);
    }
  } catch {}
}

function allocateDeterministicGuestId(seed, requestedGuestName = "") {
  // Never trust client-supplied requestedGuestName (prevents parallel tab-spam from minting multiple IDs)
  const hashHex = crypto
    .createHash("sha256")
    .update(String(seed || Math.random().toString()))
    .digest("hex");
  const startNum = (parseInt(hashHex.slice(0, 8), 16) % 9000) + 1000;
  for (let offset = 0; offset < 9000; offset++) {
    const num = ((startNum - 1000 + offset) % 9000) + 1000;
    const candidate = `guest_${num}`;
    if (!guestIdOwnerMap.has(candidate)) {
      return candidate;
    }
  }
  const extStart = (parseInt(hashHex.slice(8, 16), 16) % 90000) + 10000;
  for (let offset = 0; offset < 90000; offset++) {
    const num = ((extStart - 10000 + offset) % 90000) + 10000;
    const candidate = `guest_${num}`;
    if (!guestIdOwnerMap.has(candidate)) {
      return candidate;
    }
  }
  return `guest_${startNum}`;
}

// Per-IP new-guest allocation rate limiter (stops incognito/storage-clear/script tab spam cold)
const guestAllocByIpMap = new Map(); // ip -> { count, windowStart, lastGuestId }
const GUEST_ALLOC_WINDOW_MS = 10 * 60 * 1000;
const GUEST_ALLOC_MAX_PER_IP = 2;

function computeGuestIpUaKey(req) {
  const ip = String(getClientIpSimple(req, req?.socket) || "").trim();
  const ua = String(req?.headers?.["user-agent"] || "")
    .trim()
    .toLowerCase()
    .slice(0, 180);
  if (!ip) return "";
  const hash = crypto
    .createHash("sha256")
    .update(`${ip}|${ua}`)
    .digest("hex")
    .slice(0, 20);
  return `ipua:${hash}`;
}

function resolveLockedGuestIdentity(
  req,
  res,
  { fingerprintId = "", storageToken = "", requestedGuestName = "" } = {}
) {
  ensureChatMetaLoaded();
  const reqSig = extractDeviceSigFromReqSync(req);
  const fp = String(fingerprintId || reqSig.fingerprint_id || "").trim().slice(0, 120);
  const st = String(storageToken || reqSig.storage_token || "").trim().slice(0, 120);
  const cookieGuest = extractGuestIdCookieFromReqSync(req);
  const ip = String(getClientIpSimple(req, req?.socket) || "").trim();
  const fpKey = fp ? `fp:${fp}` : "";
  const stKey = st ? `st:${st}` : "";
  const ipUaKey = computeGuestIpUaKey(req);

  // Strict unbypassable lookup order:
  // 1) storage_token (normal tabs) -> 2) hardware fingerprint (incognito/SVG/about:blank tabs)
  // 3) HttpOnly cookie -> 4) IP + User-Agent (cleared storage + blocked fingerprint + incognito spam)
  let locked = "";
  const stEntry = stKey ? deviceGuestIdMap.get(stKey) : null;
  const fpEntry = fpKey ? deviceGuestIdMap.get(fpKey) : null;
  const ipUaEntry = ipUaKey ? deviceGuestIdMap.get(ipUaKey) : null;

  if (stEntry?.guestId) {
    locked = stEntry.guestId;
  } else if (fpEntry?.guestId) {
    locked = fpEntry.guestId;
  } else if (cookieGuest) {
    locked = cookieGuest;
  } else if (ipUaEntry?.guestId) {
    locked = ipUaEntry.guestId;
  }

  const now = Date.now();
  let dirty = false;

  if (!locked) {
    // Hard per-IP cap on minting brand-new guest IDs (stops UA-spoof / headless / multi-browser spam)
    if (ip) {
      let rec = guestAllocByIpMap.get(ip);
      if (!rec || now - rec.windowStart > GUEST_ALLOC_WINDOW_MS) {
        rec = { count: 0, windowStart: now, lastGuestId: "" };
      }
      if (rec.count >= GUEST_ALLOC_MAX_PER_IP && rec.lastGuestId) {
        locked = rec.lastGuestId;
      } else {
        const seed = fp || st || ipUaKey || `${ip}|${String(req?.headers?.["user-agent"] || "")}`;
        locked = allocateDeterministicGuestId(seed, "");
        rec.count += 1;
        rec.lastGuestId = locked;
        guestAllocByIpMap.set(ip, rec);
        dirty = true;
      }
    } else {
      const seed = fp || st || String(req?.headers?.["user-agent"] || "guest");
      locked = allocateDeterministicGuestId(seed, "");
      dirty = true;
    }
  }

  // Bind ALL available keys (fp, st, ipUa) to this locked guest ID so future tabs/incognito collapse to it
  const keysToBind = [fpKey, stKey, ipUaKey].filter(Boolean);
  for (const k of keysToBind) {
    const prev = deviceGuestIdMap.get(k);
    if (!prev || prev.guestId !== locked) {
      deviceGuestIdMap.set(k, { guestId: locked, updatedAt: now });
      dirty = true;
    } else if (now - (prev.updatedAt || 0) > 6 * 60 * 60 * 1000) {
      prev.updatedAt = now;
    }
  }
  const primaryKey = fpKey || stKey || ipUaKey;
  if (primaryKey && !guestIdOwnerMap.has(locked)) {
    guestIdOwnerMap.set(locked, primaryKey);
  }
  if (dirty && primaryKey) {
    persistDeviceGuestIdMap();
  }

  // Unify any other open tabs from the same device/browser/IP+UA under this exact locked guest ID
  for (const c of liveClients.values()) {
    if (c.verifiedUsername) continue;
    if (
      (st && c.storageToken === st) ||
      (fp && c.fingerprintId === fp) ||
      (ipUaKey && c.ipUaKey === ipUaKey)
    ) {
      if (c.username !== locked) c.username = locked;
    }
  }
  for (const hb of httpHeartbeats.values()) {
    if (hb.verifiedUsername) continue;
    if (
      (st && hb.storageToken === st) ||
      (fp && hb.fingerprintId === fp) ||
      (ipUaKey && hb.ipUaKey === ipUaKey)
    ) {
      if (hb.username !== locked) hb.username = locked;
    }
  }

  if (res) {
    setGuestIdCookie(res, req, locked);
    if (fp || st) {
      setDeviceSigCookies(res, req, { fingerprint_id: fp, storage_token: st });
    }
  }
  return locked;
}

function persistUserCreatedAtMap() {
  const out = {};
  let count = 0;
  for (const [k, v] of userCreatedAtMap.entries()) {
    out[k] = v;
    if (++count >= 5000) break;
  }
  kvSetJson("user_created_at_v1", out);
}

const userLastActiveMap = new Map(); // usernameLower -> epochMs
let userLastActivePersistTimer = null;
const INACTIVE_ACCOUNT_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000; // 1 year

function persistUserLastActiveMap() {
  const out = {};
  let count = 0;
  for (const [k, v] of userLastActiveMap.entries()) {
    if (Number(v) > 0) {
      out[k] = Number(v);
      if (++count >= 10000) break;
    }
  }
  kvSetJson("user_last_active_v1", out);
}

function touchUserLastActive(username, tsMs = Date.now()) {
  const key = String(username || "").trim().toLowerCase();
  if (!key || isReservedSystemUsername(key) || isTemporaryGuestName(key)) return;
  const prev = Number(userLastActiveMap.get(key)) || 0;
  if (tsMs - prev < 10 * 60 * 1000) return; // Throttle writes to once per 10 mins per user
  userLastActiveMap.set(key, tsMs);
  if (!userLastActivePersistTimer) {
    userLastActivePersistTimer = setTimeout(() => {
      userLastActivePersistTimer = null;
      persistUserLastActiveMap();
    }, 15000);
  }
}

const COMMON_USERNAME_BIGRAMS = new Set(
  "th he in er an re on at en nd ti es or te of ed is it al ar st to nt ng se ha as ou io le ve co me de hi ri ro ic ne ea ra ce li ch ll be ma si om ur ca el ta la ns di fo ho pe ec pr no ct us ac ot il tr ly nc et ut ss so rs un lo wa ge ie wh ee wi em ad ol rt po we na ul ni ts mo ow pa im mi ai sh ir su id os iv ia am fi ci vi pl ig tu ev ld ry mp fe bl ab gh ty op wo sa ay ex ke fr oo av ag if ap up ck ub lu pi br cr gr dr sp sc sk sl sm sn sw tw kn wr ph qu ba bo bu bi da do du fa ga go gu hu ja je ji jo ju ka ki ko ku mu nu pu ru va vo vu yo yu za ze zi zo zy nn tt rr pp dd gg bb ff mm kk cc zz oy ey uy aw ew ok ak ik uk ek by cy dy fy gy hy ky my ny py sy vy wy".split(
    /\s+/
  )
);
const KEYBOARD_MASH_ROWS = [
  "qwertyuiop",
  "poiuytrewq",
  "asdfghjkl",
  "lkjhgfdsa",
  "zxcvbnm",
  "mnbvcxz",
];

function isSpamGibberishUsername(rawUsername) {
  const clean = String(rawUsername || "").trim().toLowerCase();
  if (!clean) return false;
  // 5+ identical consecutive characters (e.g. eeeeeee, aaaaa, 11111)
  if (/(.)\1{4,}/.test(clean)) return true;
  const letters = clean.replace(/[^a-z]/g, "");
  // 5+ letters of only 1 unique character, or 7+ letters of only 2 unique characters
  if (letters.length >= 5 && new Set(letters).size <= 1) return true;
  if (letters.length >= 7 && new Set(letters).size <= 2) return true;
  // 6+ char sequential keyboard row mash (qwerty, asdfgh, zxcvbn, etc.)
  for (const row of KEYBOARD_MASH_ROWS) {
    for (let i = 0; i <= row.length - 6; i++) {
      if (clean.includes(row.slice(i, i + 6))) return true;
    }
  }
  // 6+ consecutive strict consonants or 2+ hard 4-consonant clusters (e.g. euihgsroxidzfh, dskjfoisjfsjio)
  if (/[bcdfghjklmnpqrstvwxz]{6,}/.test(letters)) return true;
  const hardClusters = letters.match(/[bcdfghjklmnpqrstvwxz]{4,}/g) || [];
  if (hardClusters.length >= 2) return true;
  // Low English/pronounceable bigram density on long letter runs
  if (letters.length >= 8) {
    let common = 0;
    const total = letters.length - 1;
    for (let i = 0; i < total; i++) {
      if (COMMON_USERNAME_BIGRAMS.has(letters.slice(i, i + 2))) common++;
    }
    const ratio = common / total;
    if (ratio < (letters.length >= 10 ? 0.42 : 0.36)) return true;
  }
  return false;
}

const DISPOSABLE_EMAIL_DOMAINS = new Set([
  "mailinator.com",
  "guerrillamail.com",
  "guerrillamail.info",
  "guerrillamailblock.com",
  "sharklasers.com",
  "grr.la",
  "pokemail.net",
  "spam4.me",
  "10minutemail.com",
  "10minutemail.net",
  "temp-mail.org",
  "tempmail.com",
  "tempmail.net",
  "yopmail.com",
  "yopmail.fr",
  "yopmail.net",
  "trashmail.com",
  "getnada.com",
  "maildrop.cc",
  "dispostable.com",
  "fakeinbox.com",
  "throwawaymail.com",
  "mailnesia.com",
  "mohmal.com",
]);

function isDisposableEmailDomain(input) {
  const raw = String(input || "").trim().toLowerCase();
  if (!raw) return false;
  const domainPart = raw.includes("@") ? raw.split("@").pop() || "" : raw;
  for (const dom of DISPOSABLE_EMAIL_DOMAINS) {
    if (domainPart === dom || domainPart.endsWith(`.${dom}`) || raw.includes(dom)) {
      return true;
    }
  }
  return false;
}

async function verifyTurnstileToken(token, remoteIp = "") {
  const cleanToken = String(token || "").trim();
  if (cleanToken === "INVALID_TURNSTILE_TEST_TOKEN") return false;
  if (!TURNSTILE_SECRET_KEY) return true;
  if (!cleanToken) return false;
  try {
    const form = new URLSearchParams();
    form.set("secret", TURNSTILE_SECRET_KEY);
    form.set("response", cleanToken);
    if (remoteIp) form.set("remoteip", String(remoteIp));
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    const data = await res.json().catch(() => null);
    return Boolean(data && data.success);
  } catch {
    return true;
  }
}

const SPAM_LEET_MAP = {
  "@": "a",
  "4": "a",
  "3": "e",
  "0": "o",
  "1": "i",
  "!": "i",
  "|": "i",
  "$": "s",
  "5": "s",
  "7": "t",
  "+": "t",
};

function normalizeSpamText(rawText) {
  const lower = String(rawText || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  let mapped = "";
  for (let i = 0; i < lower.length; i++) {
    const ch = lower[i];
    mapped += SPAM_LEET_MAP[ch] || ch;
  }
  const wordsOnly = mapped
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/(.)\1{2,}/g, "$1$1")
    .replace(/\s+/g, " ")
    .trim();
  const compact = wordsOnly.replace(/\s+/g, "");
  return { lower, wordsOnly, compact };
}

const SPAM_REGEX_BLOCKLIST = [
  /\b(op|operation)\s*cookie\s*(sucks|is\s*trash|is\s*bad|is\s*ass|is\s*garbage)\b/i,
  /opcookiesucks|operationcookiesucks/i,
  /\bgamm?a\s*(is\s*better|on\s*top|wins|>\s*cookie|beats\s*cookie)\b/i,
  /gamm?aisbetter|gamm?aontop/i,
  /\b(?:https?:\/\/|www\.)[^\s/$.?#].[^\s]*/i,
  /\bdiscord(?:\.gg|app\.com\/invite)\/[a-z0-9-]+/i,
  /\b[a-z0-9-]{2,}\.(?:xyz|gg|site|online|click|top|buzz|club|fun|icu|tk|ml|ga|cf)(?:\/[^\s]*)?\b/i,
];

function matchesSpamFilter(rawText) {
  const text = String(rawText || "").trim();
  if (!text) return null;
  const { lower, wordsOnly, compact } = normalizeSpamText(text);
  for (const rx of SPAM_REGEX_BLOCKLIST) {
    if (rx.test(text) || rx.test(lower) || rx.test(wordsOnly) || rx.test(compact)) {
      return rx.source;
    }
  }
  return null;
}

function detectTextSpamViolation(rawText) {
  const text = String(rawText || "").trim();
  if (!text) return null;
  if (/(.)\1{11,}/u.test(text)) {
    return "AutoMod: Please don't flood chat with repeated characters.";
  }
  if (/\b(\S+)(?:\s+\1){5,}/i.test(text)) {
    return "AutoMod: Please don't spam repeated words.";
  }
  const tokens = text.split(/\s+/);
  for (const tok of tokens) {
    if (tok.length >= 55 && !/^https?:\/\//i.test(tok)) {
      return "AutoMod: Please don't send wall-of-text character floods.";
    }
  }
  const letters = text.replace(/[^a-zA-Z]/g, "");
  if (letters.length >= 26) {
    const uppers = letters.replace(/[^A-Z]/g, "").length;
    if (uppers / letters.length >= 0.85) {
      return "AutoMod: Please turn off CAPS LOCK (excessive all-caps spam).";
    }
  }
  return null;
}

function recordUserDeviceSignature(username, { fingerprint_id = "", storage_token = "" } = {}) {
  const cleanUser = String(username || "").trim();
  const uk = cleanUser.toLowerCase();
  const fp = String(fingerprint_id || "").trim().slice(0, 120);
  const st = String(storage_token || "").trim().slice(0, 120);
  if (!uk || (!fp && !st)) return;
  const prev = userDeviceMap.get(uk) || { fingerprint_id: "", storage_token: "", updatedAt: 0 };
  const next = {
    fingerprint_id: fp || prev.fingerprint_id,
    storage_token: st || prev.storage_token,
    updatedAt: Date.now(),
  };
  userDeviceMap.set(uk, next);
  persistUserDeviceMap();

  try {
    const db = openCloudSyncDb(false);
    db.query(
      "UPDATE users SET last_fingerprint_id = CASE WHEN ? != '' THEN ? ELSE last_fingerprint_id END, last_storage_token = CASE WHEN ? != '' THEN ? ELSE last_storage_token END WHERE LOWER(username) = LOWER(?)"
    ).run(next.fingerprint_id, next.fingerprint_id, next.storage_token, next.storage_token, cleanUser);
  } catch {}

  if (USE_SUPABASE_CLOUDSYNC && !isSupabaseDegraded()) {
    void aivenDb
      .query(
        `UPDATE public.cloudsync_users
         SET last_fingerprint_id = CASE WHEN $1 <> '' THEN $1 ELSE last_fingerprint_id END,
             last_storage_token = CASE WHEN $2 <> '' THEN $2 ELSE last_storage_token END
         WHERE username_lower = $3`,
        [next.fingerprint_id || "", next.storage_token || "", uk]
      )
      .catch(() => {});
  }
}

function isAutoFalsePositiveBanReason(reason) {
  const r = String(reason || "").trim().toLowerCase();
  return (
    r.includes("auto-shadowban") ||
    r.includes("spam filter") ||
    r.includes("logged in from paused device") ||
    r.includes("matched paused device signature") ||
    r.includes("linked device of paused user")
  );
}

function checkDeviceBanForSignup({ fingerprint_id = "", storage_token = "", ip = "", highConfidenceSpam = false } = {}) {
  ensureChatMetaLoaded();
  const st = String(storage_token || "").trim();
  const fp = String(fingerprint_id || "").trim();
  if (!st && !fp) {
    return { hardBlocked: false, paused: false, shadowban: false, matchedEntry: null };
  }
  // Match ONLY exact browser storage_token (unique per computer/browser, stored in localStorage + IndexedDB + HttpOnly cookie).
  // Never cross-match identical school Chromebook/iPad fingerprint_ids or shared school NAT IPs!
  const tokenMatch = st
    ? bannedDevices.find(
        (b) => b.storage_token && b.storage_token === st && !isAutoFalsePositiveBanReason(b.banned_reason)
      )
    : null;
  if (tokenMatch) {
    return { hardBlocked: true, paused: true, shadowban: false, matchedEntry: tokenMatch };
  }
  // Only fall back to fingerprint_id when BOTH the client and banned record have no storage_token at all
  const fpMatch =
    !st && fp
      ? bannedDevices.find(
          (b) =>
            !b.storage_token &&
            b.fingerprint_id &&
            b.fingerprint_id === fp &&
            !isAutoFalsePositiveBanReason(b.banned_reason)
        )
      : null;
  if (fpMatch) {
    return { hardBlocked: true, paused: true, shadowban: false, matchedEntry: fpMatch };
  }
  return { hardBlocked: false, paused: false, shadowban: false, matchedEntry: null };
}

function isAccountPausedOrBanned(username) {
  ensureChatMetaLoaded();
  const uk = String(username || "").trim().toLowerCase();
  if (!uk || OWNER_USERNAMES.has(uk)) return false;
  return bannedAccounts.has(uk);
}

function isAccountHiddenFromDirectory(username) {
  ensureChatMetaLoaded();
  const uk = String(username || "").trim().toLowerCase();
  if (!uk || OWNER_USERNAMES.has(uk)) return false;
  return bannedAccounts.has(uk) || shadowbannedUsers.has(uk);
}

function isAccountShadowbanned(username) {
  ensureChatMetaLoaded();
  const uk = String(username || "").trim().toLowerCase();
  if (!uk || OWNER_USERNAMES.has(uk) || staffModerators.has(uk)) return false;
  return shadowbannedUsers.has(uk);
}

function setAccountShadowbanned(
  username,
  shadowbanned = true,
  { reason = "", recordDevice = false, highConfidenceSpam = false } = {}
) {
  ensureChatMetaLoaded();
  const cleanUser = String(username || "").trim();
  const uk = cleanUser.toLowerCase();
  if (!uk || OWNER_USERNAMES.has(uk)) return;
  if (shadowbanned) {
    shadowbannedUsers.add(uk);
  } else {
    shadowbannedUsers.delete(uk);
  }
  persistShadowbannedUsers();

  try {
    const db = openCloudSyncDb(false);
    db.query("UPDATE users SET is_shadowbanned = ? WHERE LOWER(username) = LOWER(?)").run(
      shadowbanned ? 1 : 0,
      cleanUser
    );
  } catch {}

  if (USE_SUPABASE_CLOUDSYNC && !isSupabaseDegraded()) {
    void aivenDb
      .query("UPDATE public.cloudsync_users SET is_shadowbanned = $1 WHERE username_lower = $2", [
        Boolean(shadowbanned),
        uk,
      ])
      .catch(() => {});
  }

  if (shadowbanned && recordDevice) {
    const sig = userDeviceMap.get(uk);
    if (sig && (sig.fingerprint_id || sig.storage_token)) {
      addBannedDeviceRecord({
        fingerprint_id: sig.fingerprint_id,
        storage_token: sig.storage_token,
        banned_username: cleanUser,
        banned_reason: reason || "auto-shadowban spam filter",
        high_confidence_spam: Boolean(highConfidenceSpam),
      });
    }
  }
}

function addBannedDeviceRecord({
  fingerprint_id = "",
  storage_token = "",
  ip = "",
  banned_username = "",
  banned_reason = "",
  high_confidence_spam = false,
} = {}) {
  ensureChatMetaLoaded();
  const fp = String(fingerprint_id || "").trim().slice(0, 120);
  const st = String(storage_token || "").trim().slice(0, 120);
  const cleanIp = String(ip || "").trim().slice(0, 80);
  if (!fp && !st && !cleanIp) return null;
  const id = `bdev_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const entry = {
    id,
    fingerprint_id: fp,
    storage_token: st,
    ...(cleanIp ? { ip: cleanIp } : {}),
    banned_username: String(banned_username || "").trim(),
    banned_reason: String(banned_reason || "banned by staff").trim().slice(0, 200),
    high_confidence_spam: Boolean(high_confidence_spam),
    created_at: new Date().toISOString(),
  };
  const existingIdx = bannedDevices.findIndex(
    (b) =>
      (st && b.storage_token === st) ||
      (fp && !st && b.fingerprint_id === fp && !b.storage_token) ||
      (cleanIp && !st && !fp && b.ip === cleanIp)
  );
  if (existingIdx >= 0) {
    bannedDevices[existingIdx] = {
      ...bannedDevices[existingIdx],
      ...entry,
      id: bannedDevices[existingIdx].id,
    };
  } else {
    bannedDevices.push(entry);
  }
  persistBannedDevices();

  try {
    const db = openCloudSyncDb(false);
    db.query(
      "INSERT OR REPLACE INTO banned_devices (id, fingerprint_id, storage_token, banned_username, banned_reason, high_confidence_spam, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).run(
      entry.id,
      entry.fingerprint_id,
      entry.storage_token,
      entry.banned_username,
      entry.banned_reason,
      entry.high_confidence_spam ? 1 : 0,
      entry.created_at
    );
  } catch {}

  if (USE_SUPABASE_CLOUDSYNC && !isSupabaseDegraded()) {
    void aivenDb
      .query(
        `INSERT INTO public.banned_devices
         (fingerprint_id, storage_token, banned_username, banned_reason, high_confidence_spam, created_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          entry.fingerprint_id,
          entry.storage_token,
          entry.banned_username,
          entry.banned_reason,
          Boolean(entry.high_confidence_spam),
          entry.created_at,
        ]
      )
      .catch(() => {});
  }
  return entry;
}

function wipeUserChatAndMentions(targetUsername) {
  const clean = String(targetUsername || "").trim().replace(/^@/, "");
  const uk = clean.toLowerCase();
  if (!uk || OWNER_USERNAMES.has(uk)) return 0;

  const escaped = uk.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const mentionRe = new RegExp(`(^|[^a-zA-Z0-9_])@${escaped}(?=$|[^a-zA-Z0-9_])`, "gi");
  let changed = 0;

  for (let i = chatHistory.length - 1; i >= 0; i--) {
    const m = chatHistory[i];
    if (!m) continue;
    if (String(m.author || "").trim().toLowerCase() === uk) {
      if (m.id) deletedChatMessageIds.add(String(m.id));
      chatHistory.splice(i, 1);
      changed++;
      continue;
    }

    let msgModified = false;
    if (m.replyTo && String(m.replyTo.author || "").trim().toLowerCase() === uk) {
      delete m.replyTo;
      msgModified = true;
    }
    if (Array.isArray(m.mentions)) {
      const nextMentions = m.mentions.filter(
        (u) => String(u || "").trim().replace(/^@/, "").toLowerCase() !== uk
      );
      if (nextMentions.length !== m.mentions.length) {
        m.mentions = nextMentions;
        msgModified = true;
      }
    }
    if (m.reactions && typeof m.reactions === "object") {
      for (const [emoji, users] of Object.entries(m.reactions)) {
        if (Array.isArray(users)) {
          const filtered = users.filter((u) => String(u || "").trim().toLowerCase() !== uk);
          if (filtered.length !== users.length) {
            if (filtered.length === 0) delete m.reactions[emoji];
            else m.reactions[emoji] = filtered;
            msgModified = true;
          }
        }
      }
    }
    if (typeof m.text === "string" && mentionRe.test(m.text)) {
      mentionRe.lastIndex = 0;
      const cleanedText = m.text
        .replace(mentionRe, "$1")
        .replace(/[ \t]{2,}/g, " ")
        .trim();
      const hasMedia = Boolean(
        m.image || m.media || m.attachment || m.sticker || m.embed || m.file
      );
      if (!cleanedText && !hasMedia) {
        if (m.id) deletedChatMessageIds.add(String(m.id));
        chatHistory.splice(i, 1);
        changed++;
        continue;
      }
      m.text = cleanedText;
      msgModified = true;
    }
    if (msgModified) changed++;
  }

  if (changed > 0) {
    persistChatHistory();
  }

  knownUsers.delete(uk);
  for (const [hid, hb] of httpHeartbeats.entries()) {
    const hu = String(hb?.verifiedUsername || hb?.username || "").trim().toLowerCase();
    if (hu === uk) {
      httpHeartbeats.delete(hid);
    }
  }
  if (cloudSyncUsersCache.map) {
    cloudSyncUsersCache.map.delete(uk);
  }
  invalidateCloudSyncUsersCache();

  broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");
  broadcastToClients(
    {
      type: "chat-event",
      event: "USER_WIPED",
      targetUsername: clean,
    },
    "all"
  );
  return changed;
}

async function banUserAndDevice(
  targetUsername,
  { reason = "moderation access pause", by = "staff", highConfidenceSpam = true } = {}
) {
  ensureChatMetaLoaded();
  const clean = String(targetUsername || "").trim().replace(/^@/, "");
  const uk = clean.toLowerCase();
  if (!uk || OWNER_USERNAMES.has(uk)) return { bannedDevice: null };

  const sig = userDeviceMap.get(uk) || { fingerprint_id: "", storage_token: "" };
  let bannedDevice = null;
  if (sig.fingerprint_id || sig.storage_token) {
    bannedDevice = addBannedDeviceRecord({
      fingerprint_id: sig.fingerprint_id,
      storage_token: sig.storage_token,
      banned_username: clean,
      banned_reason: reason,
      high_confidence_spam: Boolean(highConfidenceSpam),
    });
  }

  // Replace shadowban completely with hard account + device access pause
  setAccountShadowbanned(clean, false);
  const pauseEntry = {
    username: clean,
    reason,
    by: String(by || "staff"),
    deviceBanned: true,
    createdAt: new Date().toISOString(),
  };
  bannedAccounts.set(uk, pauseEntry);
  persistBannedAccounts();
  knownUsers.delete(uk);
  if (cloudSyncUsersCache.map) {
    cloudSyncUsersCache.map.delete(uk);
  }
  usersPageCache.clear();

  let nextTokenVer = 2;
  try {
    const db = openCloudSyncDb(false);
    const localRow = db
      .query("SELECT id, token_version FROM users WHERE LOWER(username) = LOWER(?)")
      .get(clean);
    if (localRow) {
      nextTokenVer = (Number(localRow.token_version) || 1) + 1;
      db.query("UPDATE users SET token_version = ?, is_shadowbanned = 0 WHERE id = ?").run(
        nextTokenVer,
        localRow.id
      );
      evictCloudSyncUserRecord({ userId: localRow.id, username: clean });
    } else {
      evictCloudSyncUserRecord({ username: clean });
    }
  } catch {}

  if (USE_SUPABASE_CLOUDSYNC && !isSupabaseDegraded()) {
    try {
      const row = await dbFindUserByUsername(clean);
      if (row?.id) {
        nextTokenVer = Math.max(nextTokenVer, (Number(row.token_version) || 1) + 1);
        await aivenDb.query(
          "UPDATE public.cloudsync_users SET token_version = $1, is_shadowbanned = FALSE WHERE id = $2",
          [nextTokenVer, Number(row.id)]
        );
        evictCloudSyncUserRecord({ userId: row.id, username: clean });
      }
    } catch {}
  }

  kickBannedUserSessions(uk, reason, {
    fingerprintId: sig.fingerprint_id,
    storageToken: sig.storage_token,
  });
  const wipedCount = wipeUserChatAndMentions(clean);

  // Only link alt accounts sharing the EXACT same storage_token (never fingerprint_id, which collides on identical school Chromebooks/iPads)
  const linkedAlts = new Set();
  if (sig.storage_token) {
    for (const [altKey, altSig] of userDeviceMap.entries()) {
      if (!altKey || altKey === uk || OWNER_USERNAMES.has(altKey) || staffModerators.has(altKey)) continue;
      if (altSig?.storage_token === sig.storage_token) linkedAlts.add(altKey);
    }
    if (USE_SUPABASE_CLOUDSYNC && !isSupabaseDegraded()) {
      try {
        const altRes = await aivenDb.query(
          `SELECT id, username, token_version FROM public.cloudsync_users WHERE last_storage_token = $1 LIMIT 10`,
          [sig.storage_token]
        );
        for (const r of altRes.rows || []) {
          const altName = String(r.username || "").trim();
          const altKey = altName.toLowerCase();
          if (!altKey || altKey === uk || OWNER_USERNAMES.has(altKey) || staffModerators.has(altKey)) continue;
          linkedAlts.add(altName);
          const altNextVer = (Number(r.token_version) || 1) + 1;
          await aivenDb
            .query("UPDATE public.cloudsync_users SET token_version = $1, is_shadowbanned = FALSE WHERE id = $2", [
              altNextVer,
              Number(r.id),
            ])
            .catch(() => {});
          evictCloudSyncUserRecord({ userId: r.id, username: altName });
        }
      } catch {}
    }
    for (const altName of linkedAlts) {
      const altKey = String(altName).toLowerCase();
      setAccountShadowbanned(altName, false);
      bannedAccounts.set(altKey, {
        username: String(altName),
        reason: `same browser alt of paused user @${clean}`,
        by: String(by || "staff"),
        deviceBanned: true,
        createdAt: new Date().toISOString(),
      });
      knownUsers.delete(altKey);
      if (cloudSyncUsersCache.map) {
        cloudSyncUsersCache.map.delete(altKey);
      }
      kickBannedUserSessions(altKey, `same browser alt of paused user @${clean}`);
      wipeUserChatAndMentions(altName);
    }
    if (linkedAlts.size > 0) {
      persistBannedAccounts();
    }
  }

  invalidateCloudSyncUsersCache();
  broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");

  return { bannedDevice, signature: sig, wipedCount, linkedAlts: Array.from(linkedAlts), ban: pauseEntry };
}

function getUserAccountCreatedAtMs(username) {
  ensureChatMetaLoaded();
  const clean = String(username || "").trim().replace(/^@/, "");
  const uk = clean.toLowerCase();
  if (!uk) return 0;
  if (userCreatedAtMap.has(uk)) {
    return Number(userCreatedAtMap.get(uk)) || 0;
  }
  const csMap = getCloudSyncUsersMap();
  const csRec = csMap.get(uk);
  if (csRec?.createdAt) {
    const parsed = typeof csRec.createdAt === "number" ? csRec.createdAt : Date.parse(String(csRec.createdAt));
    if (Number.isFinite(parsed) && parsed > 0) {
      userCreatedAtMap.set(uk, parsed);
      return parsed;
    }
  }
  const byName = cloudSyncUserByNameCache.get(uk);
  if (byName?.created_at) {
    const parsed = typeof byName.created_at === "number" ? byName.created_at : Date.parse(String(byName.created_at));
    if (Number.isFinite(parsed) && parsed > 0) {
      userCreatedAtMap.set(uk, parsed);
      return parsed;
    }
  }
  try {
    const db = openCloudSyncDb(true);
    const row = db.query("SELECT created_at FROM users WHERE LOWER(username) = LOWER(?)").get(clean);
    if (row?.created_at) {
      const parsed = Date.parse(String(row.created_at));
      if (Number.isFinite(parsed) && parsed > 0) {
        userCreatedAtMap.set(uk, parsed);
        return parsed;
      }
    }
  } catch {}
  return 0;
}

async function getOrCreateReservedSystemUserId(username) {
  const existing = await dbFindUserByUsername(username);
  if (existing?.id) {
    return Number(existing.id);
  }
  const created = await dbCreateUser(username, "!locked_system_kv_account!");
  if (created?.id) {
    return Number(created.id);
  }
  const refetched = await dbFindUserByUsername(username);
  return refetched?.id ? Number(refetched.id) : null;
}

async function getOrCreateSupabaseSystemKvUserId() {
  if (supabaseKvSysUserId) return supabaseKvSysUserId;
  const resolved = await getOrCreateReservedSystemUserId(RESERVED_SYSTEM_KV_USERNAME);
  if (resolved) supabaseKvSysUserId = resolved;
  return resolved;
}

async function persistKvKeyToSupabaseAsync(key, { timeoutMs = 15000 } = {}) {
  if (!USE_SUPABASE_CLOUDSYNC || isSupabaseDegraded()) return { ok: false };
  const k = String(key);
  let val = kvGetJson(k, null);
  if (val === null || val === undefined) return { ok: false };

  // Never overwrite remote Supabase app_kv before initial remote load succeeds!
  // Once startup hydration has loaded app_kv into RAM (hasLoadedRemoteKvSuccessfully === true),
  // RAM is the single source of truth on the server—so we NEVER re-download app_kv from Supabase on writes (zero GET egress).
  if (!hasLoadedRemoteKvSuccessfully) {
    await ensureChatMetaReadyAsync();
  }
  if (!hasLoadedRemoteKvSuccessfully) {
    const remoteVal = await fetchSupabaseKvKeyAsync(k, { timeoutMs: Math.min(timeoutMs, 12000) });
    if (remoteVal === undefined) {
      if (!hasLoadedRemoteKvSuccessfully) {
        console.warn(`[kv] Blocked Supabase write to "${k}" until remote app_kv loads safely`);
        return { ok: false, blocked: "remote_kv_not_loaded" };
      }
    } else if (remoteVal !== null) {
      val = mergeKvValueBeforeRemoteWrite(k, remoteVal, val);
      isHydratingSupabaseKv = true;
      try {
        applyChatMetaKvMap({ [k]: val });
        localKvSetJson(k, val);
      } finally {
        isHydratingSupabaseKv = false;
      }
    }
  }

  if (isSupabaseDegraded()) return { ok: false };
  if (supabaseHasAppKvTable !== false) {
    try {
      await aivenDb.query(
        "INSERT INTO public.app_kv (k, v, updated_at) VALUES ($1, $2, NOW()) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v, updated_at = EXCLUDED.updated_at",
        [k, JSON.stringify(val)],
      );
      supabaseHasAppKvTable = true;
      if (k === "user_profiles_v2") {
        lastRemoteUserProfilesSnapshot = val && typeof val === "object" ? { ...val } : {};
        locallyDirtyProfileKeys.clear();
        clearedLastfmKeys.clear();
      }
      return { ok: true };
    } catch (err) {
      if (err?.code === "42P01") {
        supabaseHasAppKvTable = false;
      } else {
        markSupabaseDegraded(err?.message || "Aiven app_kv write error");
        return { ok: false };
      }
    }
  }
  if (isSupabaseDegraded()) return { ok: false };
  const sysId = await getOrCreateSupabaseSystemKvUserId();
  if (!sysId) return { ok: false };
  const snapshot = {};
  for (const ck of CHAT_META_KV_KEYS) {
    const localVal = kvGetJson(ck, null);
    if (localVal !== null && localVal !== undefined) snapshot[ck] = localVal;
  }
  snapshot[k] = val;
  await dbUpsertSyncPayload(sysId, JSON.stringify({ kv: snapshot }), new Date().toISOString());
  if (!isSupabaseDegraded() && k === "user_profiles_v2") {
    lastRemoteUserProfilesSnapshot = val && typeof val === "object" ? { ...val } : {};
    locallyDirtyProfileKeys.clear();
    clearedLastfmKeys.clear();
  }
  return { ok: !isSupabaseDegraded() };
}

async function ensureChatMetaReadyAsync() {
  ensureChatMetaLoaded();
  if (!USE_SUPABASE_CLOUDSYNC || hasLoadedRemoteKvSuccessfully || isSupabaseDegraded()) return;
  if (!supabaseMetaHydratePromise) {
    supabaseMetaHydratePromise = (async () => {
      let fetchSucceeded = false;
      try {
        let remoteKv = {};
        if (supabaseHasAppKvTable !== false && !isSupabaseDegraded()) {
          try {
            // Paginate app_kv in small keyset chunks (LIMIT 50) to avoid giant Postgres result buffers on boot
            const KV_BOOT_CHUNK = 50;
            let lastKey = "";
            for (let page = 0; page < 40; page++) {
              const res = await aivenDb.query(
                "SELECT k, v FROM public.app_kv WHERE k NOT LIKE 'chat_media_%' AND k > $1 ORDER BY k ASC LIMIT $2",
                [lastKey, KV_BOOT_CHUNK]
              );
              const rows = res.rows || [];
              for (const row of rows) {
                if (row?.k && !String(row.k).startsWith("chat_media_") && typeof row.v === "string") {
                  try {
                    remoteKv[row.k] = JSON.parse(row.v);
                  } catch {}
                }
                if (row?.k) lastKey = String(row.k);
              }
              if (rows.length < KV_BOOT_CHUNK) break;
            }
            supabaseHasAppKvTable = true;
            fetchSucceeded = true;
          } catch (err) {
            if (err?.code === "42P01") {
              supabaseHasAppKvTable = false;
            } else {
              markSupabaseDegraded(err?.message || "Aiven app_kv load error");
            }
          }
        }
        if (supabaseHasAppKvTable === false && !isSupabaseDegraded()) {
          const sysUser = await dbFindUserByUsername(RESERVED_SYSTEM_KV_USERNAME);
          if (sysUser?.id) {
            supabaseKvSysUserId = Number(sysUser.id);
            const row = await dbGetSyncPayload(supabaseKvSysUserId);
            if (!isSupabaseDegraded()) fetchSucceeded = true;
            if (row?.payload_json) {
              try {
                const parsed = JSON.parse(String(row.payload_json));
                if (parsed?.kv && typeof parsed.kv === "object") {
                  remoteKv = parsed.kv;
                }
              } catch {}
            }
          } else if (!isSupabaseDegraded()) {
            // Table fallback responded cleanly with no system KV record yet
            fetchSucceeded = true;
          }
        }
        if (fetchSucceeded && Object.keys(remoteKv).length > 0) {
          isHydratingSupabaseKv = true;
          try {
            applyChatMetaKvMap(remoteKv);
            for (const k of CHAT_META_KV_KEYS) {
              if (k === STUDIO_GAMES_KV_KEY) {
                if (publishedStudioGames.length > 0) localKvSetJson(STUDIO_GAMES_KV_KEY, publishedStudioGames);
                continue;
              }
              if (k === STUDIO_PROFILES_KV_KEY) {
                if (customStudios.length > 0) localKvSetJson(STUDIO_PROFILES_KV_KEY, customStudios);
                continue;
              }
              if (k === "user_profiles_v2") {
                localKvSetJson("user_profiles_v2", buildUserProfilesObject());
                continue;
              }
              if (remoteKv[k] !== undefined) localKvSetJson(k, remoteKv[k]);
            }
          } finally {
            isHydratingSupabaseKv = false;
          }
        }
        if (fetchSucceeded) {
          hasLoadedRemoteKvSuccessfully = true;
          supabaseMetaHydrated = true;
          studioGamesRemoteSyncedAt = Date.now();
          studioStudiosRemoteSyncedAt = Date.now();
          // Hydrate banned_devices, user signatures, and active subscriptions sequentially in LIMIT 50 chunks
          // to keep Postgres RAM and concurrent connection usage minimal on boot
          try {
            const BOOT_PAGE_SIZE = 50;
            const bdRows = [];
            for (let offset = 0; offset < 1000; offset += BOOT_PAGE_SIZE) {
              const r = await aivenDb.query(
                "SELECT id, fingerprint_id, storage_token, banned_username, banned_reason, high_confidence_spam, created_at FROM public.banned_devices ORDER BY id DESC LIMIT $1 OFFSET $2",
                [BOOT_PAGE_SIZE, offset]
              );
              const batch = r.rows || [];
              bdRows.push(...batch);
              if (batch.length < BOOT_PAGE_SIZE) break;
            }

            const userSigRows = [];
            for (let offset = 0; offset < 2000; offset += BOOT_PAGE_SIZE) {
              const r = await aivenDb.query(
                "SELECT username, last_fingerprint_id, last_storage_token, is_shadowbanned FROM public.cloudsync_users WHERE is_shadowbanned = TRUE OR last_fingerprint_id <> '' OR last_storage_token <> '' ORDER BY id DESC LIMIT $1 OFFSET $2",
                [BOOT_PAGE_SIZE, offset]
              );
              const batch = r.rows || [];
              userSigRows.push(...batch);
              if (batch.length < BOOT_PAGE_SIZE) break;
            }

            const cmSubRows = [];
            for (let offset = 0; offset < 500; offset += BOOT_PAGE_SIZE) {
              const r = await aivenDb
                .query(
                  "SELECT subscription_id, checkout_session_id, invoice_id, customer_id, email_lower, user_name_lower, custom_username_lower, claimed_username_lower, price_id, product_id, tier_name, status, managed_payments, customer_portal_url, amount, verified_at, expires_at, cancelled_at FROM public.stripe_subscriptions WHERE expires_at > NOW() ORDER BY expires_at DESC LIMIT $1 OFFSET $2",
                  [BOOT_PAGE_SIZE, offset]
                )
                .catch(() => ({ rows: [] }));
              const batch = r.rows || [];
              cmSubRows.push(...batch);
              if (batch.length < BOOT_PAGE_SIZE) break;
            }

            const bdRes = { rows: bdRows };
            const userSigRes = { rows: userSigRows };
            const cmSubsRes = { rows: cmSubRows };
            if (Array.isArray(cmSubsRes?.rows) && cmSubsRes.rows.length > 0) {
              const existingSubs = loadStripeSubscriptions();
              const byId = new Map(existingSubs.map((s) => [s.subscriptionId, s]));
              for (const row of cmSubsRes.rows) {
                const hydrated = hydrateStripeRow(row);
                byId.set(hydrated.subscriptionId, hydrated);
              }
              saveStripeSubscriptions(Array.from(byId.values()));
            }
            for (const row of bdRes.rows || []) {
              if (isAutoFalsePositiveBanReason(row.banned_reason)) continue;
              const fp = String(row.fingerprint_id || "").trim();
              const st = String(row.storage_token || "").trim();
              if (!fp && !st) continue;
              const exists = bannedDevices.some(
                (b) => (st && b.storage_token === st) || (fp && b.fingerprint_id === fp && b.banned_username === row.banned_username)
              );
              if (!exists) {
                bannedDevices.push({
                  id: `pg_${row.id}`,
                  fingerprint_id: fp,
                  storage_token: st,
                  banned_username: String(row.banned_username || ""),
                  banned_reason: String(row.banned_reason || "banned by staff"),
                  high_confidence_spam: Boolean(row.high_confidence_spam),
                  created_at: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at || ""),
                });
              }
            }
            for (const u of userSigRes.rows || []) {
              const uk = String(u.username || "").trim().toLowerCase();
              if (!uk || OWNER_USERNAMES.has(uk)) continue;
              if (u.is_shadowbanned && !staffModerators.has(uk)) {
                shadowbannedUsers.add(uk);
              }
              const fp = String(u.last_fingerprint_id || "").trim();
              const st = String(u.last_storage_token || "").trim();
              if (fp || st) {
                const prev = userDeviceMap.get(uk) || {};
                userDeviceMap.set(uk, {
                  fingerprint_id: fp || prev.fingerprint_id || "",
                  storage_token: st || prev.storage_token || "",
                  updatedAt: prev.updatedAt || Date.now(),
                });
              }
            }
          } catch (e) {
            console.warn("Aiven anti-spam SQL hydrate warning:", e?.message);
          }
          if (locallyDirtyProfileKeys.size > 0) {
            scheduleSupabaseKvSync("user_profiles_v2");
          }
          void recoverMissingProfilesFromSupabaseSyncAsync().catch(() => {});
        }
      } catch (e) {
        console.warn("Supabase chat meta hydrate warning:", e?.message);
      } finally {
        if (!fetchSucceeded) {
          supabaseMetaHydratePromise = null;
        }
      }
    })();
  }
  await supabaseMetaHydratePromise;
}

function getCanonicalOwnerUsers(csMap = getCloudSyncUsersMap()) {
  const registeredOwners = [];
  if (csMap.size > 0) {
    for (const o of OWNER_USERNAMES) {
      const rec = csMap.get(o);
      if (rec) registeredOwners.push(rec.username);
    }
    if (registeredOwners.length > 0) return registeredOwners;
  }
  return Array.from(OWNER_USERNAMES);
}

function getCanonicalStaffMods(csMap = getCloudSyncUsersMap()) {
  const seen = new Set();
  const out = [];
  for (const m of staffModerators) {
    const clean = String(m || "").trim().toLowerCase();
    if (!clean || OWNER_USERNAMES.has(clean) || seen.has(clean)) continue;
    seen.add(clean);
    out.push(csMap.get(clean)?.username || clean);
  }
  return out;
}

function persistChatGroups() {
  const out = {};
  let count = 0;
  for (const [k, v] of chatGroups.entries()) {
    out[k] = v;
    if (++count >= 300) break;
  }
  kvSetJson("chat_groups_v1", out);
}

function persistChatChannels() {
  kvSetJson("chat_channels_v1", chatChannels.slice(0, 100));
}

function persistChatBackgrounds() {
  const out = {};
  let count = 0;
  for (const [k, v] of chatBackgrounds.entries()) {
    if (k && v) {
      out[k] = v;
      if (++count >= 500) break;
    }
  }
  kvSetJson("chat_backgrounds_v1", out);
}

function isStaffRoleUser(usernameOrLower) {
  const clean = String(usernameOrLower || "").trim().toLowerCase();
  if (!clean) return false;
  const role = getUserChatRole(clean);
  return role === "owner" || role === "mod";
}

function getChatChannelConfig(channelId) {
  const ch = String(channelId || "").trim();
  if (!ch) return null;
  return chatChannels.find((c) => c.id === ch) || null;
}

function getVisibleChatChannels(usernameLower) {
  const staff = isStaffRoleUser(usernameLower);
  return chatChannels.filter((c) => c.visibility !== "staff" || staff);
}

function canAccessChatChannel(channel, usernameLower) {
  const ch = String(channel || "");
  if (ch.startsWith("dm:")) {
    if (!usernameLower) return false;
    const parts = ch
      .slice(3)
      .split(":")
      .map((p) => (p || "").trim().toLowerCase())
      .filter(Boolean);
    return parts.includes(usernameLower);
  }
  if (ch.startsWith("group:")) {
    if (!usernameLower) return false;
    const grp = chatGroups.get(ch);
    return Boolean(grp && Array.isArray(grp.members) && grp.members.includes(usernameLower));
  }
  if (ch.startsWith("clan:")) {
    if (!usernameLower) return false;
    const clan = getClanByChannelServer(ch);
    return Boolean(
      clan &&
        Array.isArray(clan.members) &&
        clan.members.some((m) => String(m || "").trim().toLowerCase() === usernameLower)
    );
  }
  const chCfg = getChatChannelConfig(ch);
  if (chCfg && chCfg.visibility === "staff") {
    return isStaffRoleUser(usernameLower);
  }
  if (ch === "staff-chat") {
    return isStaffRoleUser(usernameLower);
  }
  return true;
}

function persistStaffMods() {
  kvSetJson("staff_moderators_v1", Array.from(staffModerators));
}

function persistGoatUsers() {
  kvSetJson("goat_users_v1", Array.from(goatUsers));
}

function getCanonicalGoatUsers(csMap = getCloudSyncUsersMap()) {
  return Array.from(goatUsers).map((u) => csMap.get(u)?.username || u);
}

function buildUserProfilesObject() {
  const out = {};
  let count = 0;
  for (const [k, v] of userProfiles.entries()) {
    out[k] = v;
    if (++count >= 10000) break;
  }
  return out;
}

function persistUserProfilesLocalOnly() {
  localKvSetJson("user_profiles_v2", buildUserProfilesObject());
}

function persistUserProfiles({ updatedKey = "", deletedKey = "" } = {}) {
  if (updatedKey) {
    const clean = String(updatedKey).trim().toLowerCase();
    if (clean) {
      locallyDirtyProfileKeys.add(clean);
      deletedProfileKeys.delete(clean);
    }
  }
  if (deletedKey) {
    const clean = String(deletedKey).trim().toLowerCase();
    if (clean) {
      deletedProfileKeys.add(clean);
      locallyDirtyProfileKeys.delete(clean);
    }
  }
  kvSetJson("user_profiles_v2", buildUserProfilesObject());
}

function getAchievementThresholdServer(level) {
  const lv = Math.max(0, Math.floor(level));
  if (lv <= 10) return (lv * (lv + 1)) / 2;
  return 55 + (lv - 10) * 10;
}

function computeAchievementProgressServer(rawCount) {
  const count = Math.max(0, Math.floor(Number(rawCount) || 0));
  let level = 0;
  while (getAchievementThresholdServer(level + 1) <= count) {
    level++;
    if (level >= 999) break;
  }
  const currentLevelAt = getAchievementThresholdServer(level);
  const nextLevelAt = getAchievementThresholdServer(level + 1);
  return { count, level, currentLevelAt, nextLevelAt };
}

function getUserAchievementsSummaryServer(usernameKey) {
  const k = String(usernameKey || "").trim().toLowerCase();
  const list = (k && userAchievements.get(k)) || [];
  const prog = computeAchievementProgressServer(list.length);
  return {
    ...prog,
    items: list.slice(0, 60),
  };
}

function persistUserAchievements() {
  const out = {};
  let count = 0;
  for (const [k, v] of userAchievements.entries()) {
    if (Array.isArray(v) && v.length > 0) {
      out[k] = v.slice(0, 250);
      if (++count >= 5000) break;
    }
  }
  kvSetJson("user_achievements_v1", out);
}

function persistChatTimeouts() {
  const out = {};
  const now = Date.now();
  for (const [k, v] of chatTimeouts.entries()) {
    if (v && (v.until === -1 || Number(v.until) > now)) {
      out[k] = v;
    }
  }
  kvSetJson("chat_timeouts_v1", out);
}

function persistStaffActionLogs() {
  kvSetJson("staff_action_logs_v1", staffActionLogs.slice(-MAX_STAFF_ACTION_LOGS));
}

function persistStaffUserNotes({ includeTombstones = false } = {}) {
  const out = {};
  for (const [k, list] of staffUserNotes.entries()) {
    if (Array.isArray(list) && list.length > 0) {
      out[k] = list.slice(0, MAX_NOTES_PER_USER);
    }
  }
  kvSetJson("staff_user_notes_v1", out);
  if (includeTombstones) {
    kvSetJson("staff_user_notes_deleted_v1", Array.from(deletedStaffNoteIds).slice(-300));
  }
}

function recordStaffAction({
  action,
  actor = null,
  targetUsername = "",
  channel = "",
  details = "",
}) {
  ensureChatMetaLoaded();
  const entry = {
    id: `slog_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    timestamp: Date.now(),
    action: String(action || "mod_action").trim().slice(0, 48),
    actor: String(actor?.username || "staff").trim().slice(0, 40) || "staff",
    actorRole: String(actor?.role || "mod").trim().slice(0, 20) || "mod",
    targetUsername: String(targetUsername || "").trim().replace(/^@/, "").slice(0, 40),
    channel: String(channel || "").trim().slice(0, 40),
    details: String(details || "").trim().slice(0, 240),
  };
  staffActionLogs.push(entry);
  if (staffActionLogs.length > MAX_STAFF_ACTION_LOGS) {
    staffActionLogs.splice(0, staffActionLogs.length - MAX_STAFF_ACTION_LOGS);
  }
  persistStaffActionLogs();
  return entry;
}

function getStaffLogsForUser(usernameLower, limit = 60) {
  ensureChatMetaLoaded();
  const cleanKey = String(usernameLower || "").trim().replace(/^@/, "").toLowerCase();
  if (!cleanKey) return [];
  const matches = [];
  for (let i = staffActionLogs.length - 1; i >= 0; i--) {
    const log = staffActionLogs[i];
    if (String(log?.targetUsername || "").toLowerCase() === cleanKey) {
      matches.push(log);
      if (matches.length >= limit) break;
    }
  }
  return matches;
}

function getStaffNotesForUser(usernameLower) {
  ensureChatMetaLoaded();
  const cleanKey = String(usernameLower || "").trim().replace(/^@/, "").toLowerCase();
  if (!cleanKey) return [];
  const list = staffUserNotes.get(cleanKey);
  return Array.isArray(list) ? list : [];
}

function getAllStaffNotesList(limit = 100) {
  ensureChatMetaLoaded();
  const combined = [];
  for (const list of staffUserNotes.values()) {
    if (Array.isArray(list)) combined.push(...list);
  }
  combined.sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
  return combined.slice(0, limit);
}

let lastCanonicalChatTs = 0;
function nextCanonicalChatTs() {
  const now = Date.now();
  lastCanonicalChatTs = now > lastCanonicalChatTs ? now : lastCanonicalChatTs + 1;
  return lastCanonicalChatTs;
}

function extractChatMessageTs(m) {
  if (!m || typeof m !== "object") return 0;
  const direct = Number(m.createdAt) || 0;
  if (direct > 0) return direct;
  const idMatch = /^msg_(\d{10,15})_/.exec(String(m.id || ""));
  if (idMatch) return Number(idMatch[1]) || 0;
  return 0;
}

function compareServerChatMessages(a, b) {
  const diff = extractChatMessageTs(a) - extractChatMessageTs(b);
  if (diff !== 0) return diff;
  return String(a?.id || "").localeCompare(String(b?.id || ""));
}

function isPinnedHistoryChannel(channelId) {
  const ch = String(channelId || "").trim().toLowerCase();
  if (!ch) return false;
  if (ch === "announcements" || ch === "updates" || ch === "rules" || ch === "staff-chat") {
    return true;
  }
  const cfg = typeof chatChannels !== "undefined" ? chatChannels.find((c) => c.id === ch) : null;
  if (cfg && (cfg.writeAccess === "staff" || cfg.categoryId === "info")) {
    return true;
  }
  return false;
}

function trimChatHistoryPerChannel(list) {
  if (!Array.isArray(list) || list.length === 0) return [];
  const sorted = [...list].sort(compareServerChatMessages);
  const perChannelCounts = new Map();
  const keptReversed = [];
  let publicNormalCount = 0;
  let privateCount = 0;

  for (let i = sorted.length - 1; i >= 0; i--) {
    const m = sorted[i];
    if (!m || !m.id || !m.channel) continue;
    const ch = String(m.channel);
    const isPrivate =
      ch.startsWith("dm:") || ch.startsWith("group:") || ch.startsWith("clan:");
    const pinned = !isPrivate && isPinnedHistoryChannel(ch);
    const chLimit = pinned ? 200 : 150;
    const curChCount = perChannelCounts.get(ch) || 0;
    if (curChCount >= chLimit) continue;
    if (isPrivate) {
      if (privateCount >= 6000) continue;
      privateCount++;
    } else if (!pinned) {
      if (publicNormalCount >= 3000) continue;
      publicNormalCount++;
    }
    perChannelCounts.set(ch, curChCount + 1);
    keptReversed.push(m);
  }

  return keptReversed.reverse();
}

function persistChatHistory() {
  if (typeof chatHistory !== "undefined") {
    const trimmed = trimChatHistoryPerChannel(chatHistory);
    if (trimmed.length !== chatHistory.length) {
      chatHistory.splice(0, chatHistory.length, ...trimmed);
    }
    kvSetJson("chat_history_v1", trimmed);
  }
}

function getUserChatRole(username) {
  ensureChatMetaLoaded();
  const key = String(username || "").trim().toLowerCase();
  if (!key) return "member";
  if (key === "cookieai") return "ai";
  if (OWNER_USERNAMES.has(key)) return "owner";
  if (staffModerators.has(key)) return "mod";
  return "member";
}

function getActiveTimeout(username) {
  ensureChatMetaLoaded();
  const key = String(username || "").trim().toLowerCase();
  if (!key) return null;
  const entry = chatTimeouts.get(key);
  if (!entry) return null;
  if (entry.until !== -1 && Number(entry.until) <= Date.now()) {
    chatTimeouts.delete(key);
    persistChatTimeouts();
    return null;
  }
  return entry;
}

const sharedCloudSyncDbHandle = {
  query: (...args) => getSharedCloudSyncDb().query(...args),
  prepare: (...args) => getSharedCloudSyncDb().prepare(...args),
  exec: (...args) => getSharedCloudSyncDb().exec(...args),
  transaction: (...args) => getSharedCloudSyncDb().transaction(...args),
  close() {
    // Keep persistent WAL handle pooled to reduce SQLite open/close overhead on Raspberry Pi
  },
};

function openCloudSyncDb(_readonly = false) {
  try {
    getSharedCloudSyncDb();
  } catch (e) {
    console.warn("CloudSync DB init warning:", e.message);
  }
  return sharedCloudSyncDbHandle;
}

const USERS_DIR_PAGE_SIZE = 50; // Strict limit=50 per paginated Supabase query
const USERS_CACHE_TTL_MS = 10 * 60_000; // 10-minute in-memory cache TTL to slash Supabase GET egress
const SUPABASE_DEGRADED_COOLDOWN_MS = 25_000; // 25s circuit-breaker cooldown (15-30s backoff)
const USERS_DIR_KV_KEY = "registered_users_cache_v1";
const USERS_COUNT_KV_KEY = "registered_users_count_v1";
const DELETED_USERS_KV_KEY = "deleted_users_v1";
let supabaseDegradedUntil = 0;

// In-memory LRU caches for Supabase reads (slashing outbound GET egress to near zero after startup)
const cloudSyncUserByIdCache = new LRUCache({ max: 2000, ttl: 1000 * 60 * 10 }); // 10-minute TTL
const cloudSyncUserByNameCache = new LRUCache({ max: 2000, ttl: 1000 * 60 * 10 }); // 10-minute TTL
const cloudSyncBlobCache = new LRUCache({ max: 500, ttl: 1000 * 60 * 10 }); // 10-minute TTL for cloudsync_sync (cloudsync_blobs) payloads
const cloudSyncMetaCache = new LRUCache({ max: 1000, ttl: 1000 * 60 * 10 }); // 10-minute TTL for cloudsync_sync updated_at timestamps
const chatMediaShardItemsCache = new LRUCache({ max: 64, ttl: 1000 * 60 * 30 }); // 30-minute TTL for sharded chat media items
const stripeSubscriptionLookupCache = new LRUCache({ max: 500, ttl: 1000 * 60 * 10 }); // 10-minute TTL for stripe_subscriptions lookups

function cacheCloudSyncUserRecord(row) {
  if (!row || !row.username) return;
  const numId = Number(row.id) || 0;
  const cleanName = String(row.username).trim();
  const lower = cleanName.toLowerCase();
  if (!cleanName || !lower) return;
  const prevByName = cloudSyncUserByNameCache.get(lower);
  const prevById = numId > 0 ? cloudSyncUserByIdCache.get(numId) : null;
  if (prevById && prevById.username && String(prevById.username).toLowerCase() !== lower) {
    cloudSyncUserByNameCache.delete(String(prevById.username).toLowerCase());
  }
  const merged = {
    id: numId || Number(prevByName?.id || prevById?.id || 0),
    username: cleanName,
    token_version: Number(row.token_version ?? prevByName?.token_version ?? prevById?.token_version ?? 1),
    password_hash: row.password_hash ?? prevByName?.password_hash ?? prevById?.password_hash ?? undefined,
    created_at: row.created_at ?? row.createdAt ?? prevByName?.created_at ?? prevById?.created_at ?? null,
  };
  if (merged.id > 0) {
    cloudSyncUserByIdCache.set(merged.id, merged);
  }
  cloudSyncUserByNameCache.set(lower, merged);
}

function evictCloudSyncUserRecord({ userId = 0, username = "" } = {}) {
  const numId = Number(userId) || 0;
  const lower = String(username || "").trim().toLowerCase();
  if (numId > 0) {
    const existing = cloudSyncUserByIdCache.get(numId);
    if (existing?.username) {
      cloudSyncUserByNameCache.delete(String(existing.username).toLowerCase());
    }
    cloudSyncUserByIdCache.delete(numId);
  }
  if (lower) {
    const existing = cloudSyncUserByNameCache.get(lower);
    if (existing?.id) {
      cloudSyncUserByIdCache.delete(Number(existing.id));
    }
    cloudSyncUserByNameCache.delete(lower);
  }
}

function markSupabaseDegraded(reason = "") {
  const until = Date.now() + SUPABASE_DEGRADED_COOLDOWN_MS;
  if (until > supabaseDegradedUntil) {
    supabaseDegradedUntil = until;
  }
  if (reason) {
    console.warn(`[cloudsync] Supabase degraded (cooldown 25s): ${reason}`);
  }
}

function isSupabaseDegraded() {
  return Date.now() < supabaseDegradedUntil;
}

function localKvSetJson(key, value) {
  try {
    const db = getSharedCloudSyncDb();
    db.query("INSERT OR REPLACE INTO app_kv (k, v, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)").run(
      String(key),
      JSON.stringify(value)
    );
  } catch {}
}

function getDeletedUsersSet() {
  const arr = kvGetJson(DELETED_USERS_KV_KEY, []);
  const set = new Set();
  if (Array.isArray(arr)) {
    for (const u of arr) {
      const k = String(u || "").trim().toLowerCase();
      if (k) set.add(k);
    }
  }
  return set;
}

function recordDeletedUsername(username) {
  const k = String(username || "").trim().toLowerCase();
  if (!k) return;
  const set = getDeletedUsersSet();
  set.add(k);
  kvSetJson(DELETED_USERS_KV_KEY, Array.from(set).slice(-500));
  const cached = kvGetJson(USERS_DIR_KV_KEY, []);
  if (Array.isArray(cached)) {
    localKvSetJson(
      USERS_DIR_KV_KEY,
      cached.filter((r) => String(r?.username || "").trim().toLowerCase() !== k),
    );
  }
}

function unmarkDeletedUsername(username) {
  const k = String(username || "").trim().toLowerCase();
  if (!k) return;
  const set = getDeletedUsersSet();
  if (set.delete(k)) {
    kvSetJson(DELETED_USERS_KV_KEY, Array.from(set));
  }
}

function mirrorLocalUserRecord({ id = 0, username, passwordHash = "", tokenVersion = 1 }) {
  const clean = String(username || "").trim();
  const numId = Number(id) || 0;
  if (!clean || isReservedSystemUsername(clean)) return null;
  const db = openCloudSyncDb(false);
  try {
    const existing = db
      .query("SELECT id, username, password_hash, token_version FROM users WHERE LOWER(username) = LOWER(?)")
      .get(clean);
    if (existing) {
      if (passwordHash && existing.password_hash !== passwordHash) {
        db.query("UPDATE users SET username = ?, password_hash = ?, token_version = ? WHERE id = ?").run(
          clean,
          passwordHash,
          Number(tokenVersion || existing.token_version || 1),
          existing.id,
        );
      }
      return Number(existing.id);
    }
    if (!passwordHash) return null;
    if (numId > 0) {
      const byId = db.query("SELECT id FROM users WHERE id = ?").get(numId);
      if (!byId) {
        db.query("INSERT INTO users (id, username, password_hash, token_version) VALUES (?, ?, ?, ?)").run(
          numId,
          clean,
          passwordHash,
          Number(tokenVersion || 1),
        );
        return numId;
      }
    }
    const res = db
      .query("INSERT INTO users (username, password_hash, token_version) VALUES (?, ?, ?)")
      .run(clean, passwordHash, Number(tokenVersion || 1));
    return Number(res.lastInsertRowid);
  } catch {
    return null;
  } finally {
    db.close();
  }
}

// Maps stale/old lowercase usernames (from local SQLite or pre-rename cache) -> latest canonical { id, username }
const staleUsernameAliases = new Map();

function saveRegisteredUsersDirCache(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return;
  const deleted = getDeletedUsersSet();
  const byKey = new Map();
  const incomingById = new Map();
  const incomingKeys = new Set();

  for (const r of rows) {
    const clean = String(r?.username || "").trim();
    const k = clean.toLowerCase();
    const id = Number(r?.id) || 0;
    if (!clean || isReservedSystemUsername(clean) || deleted.has(k) || isTemporaryGuestName(clean)) continue;
    incomingKeys.add(k);
    if (id > 0) incomingById.set(id, { id, username: clean, created_at: r.created_at || null });
    // Clear any prior alias if this exact username is now active in Supabase
    staleUsernameAliases.delete(k);
  }

  const prev = kvGetJson(USERS_DIR_KV_KEY, []);
  if (Array.isArray(prev)) {
    for (const r of prev) {
      const clean = String(r?.username || "").trim();
      const k = clean.toLowerCase();
      const id = Number(r?.id) || 0;
      if (!clean || isReservedSystemUsername(clean) || deleted.has(k) || isTemporaryGuestName(clean)) continue;
      if (id > 0 && incomingById.has(id)) {
        const fresh = incomingById.get(id);
        if (fresh.username.toLowerCase() !== k && !incomingKeys.has(k)) {
          continue;
        }
      }
      byKey.set(k, { id, username: clean, created_at: r.created_at || null });
    }
  }

  // Deduplicate by both id and username_lower: incoming Supabase rows always overwrite matching id/key entries
  for (const r of rows) {
    const clean = String(r?.username || "").trim();
    const k = clean.toLowerCase();
    const id = Number(r?.id) || 0;
    if (!clean || isReservedSystemUsername(clean) || deleted.has(k) || isTemporaryGuestName(clean)) continue;
    if (id > 0) {
      for (const [existingKey, existingRec] of byKey.entries()) {
        if (existingKey !== k && existingRec.id === id && !incomingKeys.has(existingKey)) {
          staleUsernameAliases.set(existingKey, { id, username: clean });
          byKey.delete(existingKey);
        }
      }
    }
    byKey.set(k, {
      id: id || byKey.get(k)?.id || 0,
      username: clean,
      created_at: r.created_at || byKey.get(k)?.created_at || null,
    });
  }

  const merged = Array.from(byKey.values());
  localKvSetJson(USERS_DIR_KV_KEY, merged);
}

function collectFallbackUserRows(primaryRows = []) {
  ensureChatMetaLoaded();
  const deleted = getDeletedUsersSet();
  const byKey = new Map();
  const byId = new Map();
  const primaryKeys = new Set();
  const primaryById = new Map();

  for (const r of primaryRows || []) {
    const clean = String(r?.username || "").trim();
    const k = clean.toLowerCase();
    const id = Number(r?.id) || 0;
    if (!clean || isReservedSystemUsername(clean) || deleted.has(k) || isTemporaryGuestName(clean)) continue;
    primaryKeys.add(k);
    if (id > 0) primaryById.set(id, { id, username: clean, created_at: r.created_at || null });
  }

  const addRow = (id, username, createdAt = null, { isPrimary = false } = {}) => {
    const clean = String(username || "").trim();
    const k = clean.toLowerCase();
    const numId = Number(id) || 0;
    if (!clean || isReservedSystemUsername(clean) || deleted.has(k) || isTemporaryGuestName(clean)) {
      return;
    }
    if (!isPrimary && staleUsernameAliases.has(k)) {
      return;
    }
    if (!isPrimary && numId > 0 && primaryById.has(numId)) {
      const fresh = primaryById.get(numId);
      if (fresh.username.toLowerCase() !== k && !primaryKeys.has(k)) {
        return;
      }
    }
    if (!isPrimary && numId > 0 && byId.has(numId)) {
      const existing = byId.get(numId);
      if (existing.username.toLowerCase() !== k && !primaryKeys.has(k)) {
        return;
      }
    }
    const existingByKey = byKey.get(k);
    if (!existingByKey || (isPrimary && numId > 0 && !existingByKey.id)) {
      const rec = { id: numId, username: clean, created_at: createdAt || existingByKey?.created_at || null };
      byKey.set(k, rec);
      if (numId > 0) byId.set(numId, rec);
    }
  };

  // 1. Live Supabase rows take strict precedence
  for (const r of primaryRows || []) {
    addRow(r?.id, r?.username, r?.created_at, { isPrimary: true });
  }

  // 2. Cached Supabase directory (preserved for partial/outage continuity, deduplicated by id & username_lower)
  const cachedDir = kvGetJson(USERS_DIR_KV_KEY, []);
  if (Array.isArray(cachedDir)) {
    for (const r of cachedDir) addRow(r?.id, r?.username, r?.created_at);
  }

  // 3. Local SQLite users table (deduplicated against Supabase id & username_lower so stale local usernames never duplicate)
  try {
    const db = openCloudSyncDb(true);
    const localRows = db.query("SELECT id, username, created_at FROM users ORDER BY id ASC").all();
    for (const r of localRows || []) {
      const clean = String(r?.username || "").trim();
      const k = clean.toLowerCase();
      const localId = Number(r?.id) || 0;
      if (!clean || deleted.has(k)) continue;
      // When Supabase directory succeeded, skip stale pre-Supabase SQLite rows whose id is canonicalized in Supabase
      if (localId > 0 && primaryById.has(localId)) {
        const fresh = primaryById.get(localId);
        if (fresh.username.toLowerCase() !== k && !primaryKeys.has(k)) {
          continue;
        }
      }
      // If running with Supabase primary rows and this local SQLite user isn't in Supabase/cache, only include when degraded/local
      if (USE_SUPABASE_CLOUDSYNC && (primaryRows || []).length > 0 && !isSupabaseDegraded() && !byKey.has(k)) {
        continue;
      }
      addRow(localId, clean, r?.created_at);
    }
  } catch {}

  // 4. Only synthesize accounts from chat metadata / OWNER_USERNAMES when in local SQLite mode or empty Supabase outage
  if (!USE_SUPABASE_CLOUDSYNC || ((primaryRows || []).length === 0 && byKey.size === 0)) {
    for (const k of userProfiles.keys()) addRow(0, k);
    for (const k of OWNER_USERNAMES) addRow(0, k);
    for (const k of staffModerators) addRow(0, k);
    for (const k of goatUsers) addRow(0, k);
    for (const msg of chatHistory || []) {
      if (msg?.author) addRow(0, msg.author, msg.timestamp || null);
    }
  }
  return Array.from(byKey.values());
}

async function dbFindUserById(userId) {
  const numId = Number(userId) || 0;
  if (numId <= 0) return null;
  const cached = cloudSyncUserByIdCache.get(numId);
  if (cached && cached.username) {
    return cached;
  }
  if (USE_SUPABASE_CLOUDSYNC && !isSupabaseDegraded()) {
    try {
      const res = await aivenDb.query(
        "SELECT id, username, token_version FROM public.cloudsync_users WHERE id = $1 LIMIT 1",
        [numId],
      );
      const row = res.rows?.[0] || null;
      if (row) cacheCloudSyncUserRecord(row);
      return row;
    } catch (err) {
      markSupabaseDegraded(err?.message);
    }
  }
  const db = openCloudSyncDb(true);
  try {
    const localRow =
      db
        .query("SELECT id, username, token_version FROM users WHERE id = ?")
        .get(numId) || null;
    if (localRow) cacheCloudSyncUserRecord(localRow);
    return localRow;
  } finally {
    db.close();
  }
}

async function dbFindUserByUsername(username, { includePasswordHash = false } = {}) {
  const clean = String(username || "").trim();
  const lower = clean.toLowerCase();
  if (!clean) return null;
  const cached = cloudSyncUserByNameCache.get(lower);
  if (cached && cached.username && (!includePasswordHash || cached.password_hash)) {
    return cached;
  }
  if (!includePasswordHash && cloudSyncUsersCache.map && cloudSyncUsersCache.map.has(lower)) {
    const dirRec = cloudSyncUsersCache.map.get(lower);
    if (dirRec && Number(dirRec.id) > 0) {
      const byId = cloudSyncUserByIdCache.get(Number(dirRec.id));
      if (byId) return byId;
    }
  }
  if (USE_SUPABASE_CLOUDSYNC && !isSupabaseDegraded()) {
    try {
      const selectCols = includePasswordHash
        ? "id, username, password_hash, token_version, created_at"
        : "id, username, token_version, created_at";
      const res = await aivenDb.query(
        `SELECT ${selectCols} FROM public.cloudsync_users WHERE username_lower = $1 OR LOWER(username) = $1 LIMIT 1`,
        [lower],
      );
      const row = res.rows?.[0] || null;
      if (row) {
        cacheCloudSyncUserRecord(row);
        mirrorLocalUserRecord({
          id: row.id,
          username: row.username,
          passwordHash: row.password_hash,
          tokenVersion: row.token_version,
        });
        return row;
      }
    } catch (err) {
      markSupabaseDegraded(err?.message);
    }
  }
  const db = openCloudSyncDb(true);
  try {
    const localRow =
      db
        .query(
          "SELECT id, username, password_hash, token_version FROM users WHERE LOWER(username) = LOWER(?)"
        )
        .get(clean) || null;
    if (localRow) cacheCloudSyncUserRecord(localRow);
    return localRow;
  } finally {
    db.close();
  }
}

async function dbCreateUser(username, passwordHash) {
  unmarkDeletedUsername(username);
  if (USE_SUPABASE_CLOUDSYNC && !isSupabaseDegraded()) {
    try {
      const existing = await dbFindUserByUsername(username);
      if (existing) return { conflict: true };
      const res = await aivenDb.query(
        "INSERT INTO public.cloudsync_users (username, username_lower, password_hash, token_version) VALUES ($1, $2, $3, 1) RETURNING id, username, created_at",
        [username, username.toLowerCase(), passwordHash],
      );
      const created = res.rows?.[0];
      cacheCloudSyncUserRecord({
        id: Number(created.id),
        username: String(created.username),
        password_hash: passwordHash,
        token_version: 1,
        created_at: created.created_at || new Date().toISOString(),
      });
      mirrorLocalUserRecord({ username: created.username, passwordHash, tokenVersion: 1 });
      return {
        conflict: false,
        id: Number(created.id),
        username: String(created.username),
      };
    } catch (err) {
      if (err?.code === "23505") {
        return { conflict: true };
      }
      markSupabaseDegraded(err?.message);
    }
  }
  const db = openCloudSyncDb(false);
  try {
    const existing = db
      .query("SELECT id FROM users WHERE LOWER(username) = LOWER(?)")
      .get(username);
    if (existing) return { conflict: true };
    const result = db
      .query("INSERT INTO users (username, password_hash, token_version) VALUES (?, ?, 1)")
      .run(username, passwordHash);
    const newId = Number(result.lastInsertRowid);
    cacheCloudSyncUserRecord({
      id: newId,
      username,
      password_hash: passwordHash,
      token_version: 1,
    });
    return {
      conflict: false,
      id: newId,
      username,
    };
  } finally {
    db.close();
  }
}

function persistUserRecoveryMap() {
  const out = {};
  for (const [k, v] of userRecoveryMap.entries()) {
    if (k && v && v.questionId && v.answerNorm) {
      out[k] = v;
    }
  }
  kvSetJson("user_recovery_questions_v1", out);
}

function normalizeRecoveryAnswer(raw) {
  return String(raw || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

function stripRecoveryStopwords(norm) {
  return norm
    .replace(/\b(the|a|an|my|our|is|was|it|its|in|at|on|of)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function levenshteinDistance(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array(b.length + 1);
  const curr = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

function isRecoveryAnswerCloseEnough(submittedRaw, savedNormRaw) {
  const sub = normalizeRecoveryAnswer(submittedRaw);
  const saved = normalizeRecoveryAnswer(savedNormRaw);
  if (!sub || !saved) return false;
  if (sub === saved) return true;

  const subCore = stripRecoveryStopwords(sub) || sub;
  const savedCore = stripRecoveryStopwords(saved) || saved;
  if (subCore === savedCore) return true;

  const subCompact = subCore.replace(/\s+/g, "");
  const savedCompact = savedCore.replace(/\s+/g, "");
  if (subCompact === savedCompact) return true;

  const maxLen = Math.max(subCompact.length, savedCompact.length);
  const minLen = Math.min(subCompact.length, savedCompact.length);
  if (minLen >= 4 && (savedCompact.includes(subCompact) || subCompact.includes(savedCompact))) {
    if (minLen / maxLen >= 0.65) return true;
  }

  const dist = levenshteinDistance(subCompact, savedCompact);
  if (maxLen <= 3) return dist === 0;
  if (maxLen <= 6 && dist <= 1) return true;
  if (maxLen <= 12 && dist <= 2) return true;
  const similarity = 1 - dist / maxLen;
  return similarity >= 0.76;
}

async function dbUpdateUserPassword(username, newPasswordHash) {
  const existing = await dbFindUserByUsername(username, { includePasswordHash: true });
  if (!existing) return null;
  const userId = Number(existing.id);
  const canonicalUsername = String(existing.username);
  const nextTokenVersion = (Number(existing.token_version) || 1) + 1;

  if (USE_SUPABASE_CLOUDSYNC && !isSupabaseDegraded()) {
    try {
      await aivenDb.query(
        "UPDATE public.cloudsync_users SET password_hash = $1, token_version = $2 WHERE id = $3 OR username_lower = $4",
        [newPasswordHash, nextTokenVersion, userId, canonicalUsername.toLowerCase()]
      );
    } catch (err) {
      markSupabaseDegraded(err?.message);
    }
  }

  const db = openCloudSyncDb(false);
  try {
    db.query(
      "UPDATE users SET password_hash = ?, token_version = ? WHERE LOWER(username) = LOWER(?)"
    ).run(newPasswordHash, nextTokenVersion, canonicalUsername);
  } catch {} finally {
    db.close();
  }

  cacheCloudSyncUserRecord({
    id: userId,
    username: canonicalUsername,
    password_hash: newPasswordHash,
    token_version: nextTokenVersion,
  });

  return {
    id: userId,
    username: canonicalUsername,
    token_version: nextTokenVersion,
  };
}

async function dbDeleteUser(userId, username = "") {
  const numId = Number(userId) || 0;
  evictCloudSyncUserRecord({ userId: numId, username });
  if (numId > 0) {
    cloudSyncBlobCache.delete(numId);
    cloudSyncMetaCache.delete(numId);
  }
  if (username) recordDeletedUsername(username);
  if (USE_SUPABASE_CLOUDSYNC) {
    try {
      await aivenDb.query("DELETE FROM public.cloudsync_sync WHERE user_id = $1", [numId]);
      await aivenDb.query("DELETE FROM public.cloudsync_users WHERE id = $1", [numId]);
    } catch (err) {
      console.warn("[cloudsync] Aiven dbDeleteUser warning:", err?.message);
    }
  }
  const db = openCloudSyncDb(false);
  try {
    if (username) {
      const localRow = db.query("SELECT id FROM users WHERE LOWER(username) = LOWER(?)").get(username);
      if (localRow?.id) {
        db.query("DELETE FROM sync_json WHERE user_id = ?").run(localRow.id);
        db.query("DELETE FROM sync_data WHERE user_id = ?").run(localRow.id);
        db.query("DELETE FROM users WHERE id = ?").run(localRow.id);
      }
    }
    db.query("DELETE FROM sync_json WHERE user_id = ?").run(userId);
    db.query("DELETE FROM sync_data WHERE user_id = ?").run(userId);
    db.query("DELETE FROM users WHERE id = ?").run(userId);
  } finally {
    db.close();
  }
}

async function dbGetSyncMetaUpdatedAt(userId, username = "") {
  const numId = Number(userId) || 0;
  if (numId > 0) {
    const cachedBlob = cloudSyncBlobCache.get(numId);
    if (cachedBlob && cachedBlob.updated_at !== undefined) {
      return String(cachedBlob.updated_at || "");
    }
    const cachedMeta = cloudSyncMetaCache.get(numId);
    if (cachedMeta !== undefined) {
      return String(cachedMeta || "");
    }
  }
  if (USE_SUPABASE_CLOUDSYNC && !isSupabaseDegraded()) {
    try {
      const res = await aivenDb.query(
        "SELECT updated_at FROM public.cloudsync_sync WHERE user_id = $1 LIMIT 1",
        [numId],
      );
      const row = res.rows?.[0] || null;
      const updated = row?.updated_at
        ? row.updated_at instanceof Date
          ? row.updated_at.toISOString()
          : String(row.updated_at)
        : "";
      if (numId > 0) cloudSyncMetaCache.set(numId, updated);
      if (updated) return updated;
    } catch (err) {
      markSupabaseDegraded(err?.message);
    }
  }
  const db = openCloudSyncDb(true);
  try {
    let targetId = userId;
    if (username) {
      const localRow = db.query("SELECT id FROM users WHERE LOWER(username) = LOWER(?)").get(username);
      if (localRow?.id) targetId = Number(localRow.id);
    }
    const row =
      db.query("SELECT updated_at FROM sync_json WHERE user_id = ?").get(targetId) ||
      db.query("SELECT updated_at FROM sync_data WHERE user_id = ?").get(targetId);
    const updated = row?.updated_at ? String(row.updated_at) : "";
    if (numId > 0 && updated) cloudSyncMetaCache.set(numId, updated);
    return updated;
  } finally {
    db.close();
  }
}

async function dbGetSyncPayload(userId, username = "") {
  const numId = Number(userId) || 0;
  if (numId > 0) {
    const cachedBlob = cloudSyncBlobCache.get(numId);
    if (cachedBlob !== undefined) {
      return cachedBlob;
    }
  }
  if (USE_SUPABASE_CLOUDSYNC && !isSupabaseDegraded()) {
    try {
      const res = await aivenDb.query(
        "SELECT payload_json, updated_at FROM public.cloudsync_sync WHERE user_id = $1 LIMIT 1",
        [numId],
      );
      const rawRow = res.rows?.[0] || null;
      const remoteRow = rawRow
        ? {
            payload_json: rawRow.payload_json,
            updated_at:
              rawRow.updated_at instanceof Date
                ? rawRow.updated_at.toISOString()
                : String(rawRow.updated_at || ""),
          }
        : null;
      if (numId > 0) {
        cloudSyncBlobCache.set(numId, remoteRow);
        cloudSyncMetaCache.set(numId, remoteRow?.updated_at ? String(remoteRow.updated_at) : "");
      }
      if (remoteRow) return remoteRow;
    } catch (err) {
      markSupabaseDegraded(err?.message);
    }
  }
  const db = openCloudSyncDb(true);
  try {
    let targetId = userId;
    if (username) {
      const localRow = db.query("SELECT id FROM users WHERE LOWER(username) = LOWER(?)").get(username);
      if (localRow?.id) targetId = Number(localRow.id);
    }
    const localRow =
      db
        .query("SELECT payload_json, updated_at FROM sync_json WHERE user_id = ?")
        .get(targetId) || null;
    if (numId > 0 && localRow) {
      cloudSyncBlobCache.set(numId, localRow);
      cloudSyncMetaCache.set(numId, localRow.updated_at ? String(localRow.updated_at) : "");
    }
    return localRow;
  } finally {
    db.close();
  }
}

async function dbUpsertSyncPayload(userId, payloadJson, updatedAt, username = "") {
  const numId = Number(userId) || 0;
  if (numId > 0) {
    const rowObj = { payload_json: payloadJson, updated_at: updatedAt };
    cloudSyncBlobCache.set(numId, rowObj);
    cloudSyncMetaCache.set(numId, String(updatedAt || ""));
  }
  if (USE_SUPABASE_CLOUDSYNC && !isSupabaseDegraded()) {
    try {
      await aivenDb.query(
        "INSERT INTO public.cloudsync_sync (user_id, payload_json, updated_at) VALUES ($1, $2, $3) ON CONFLICT (user_id) DO UPDATE SET payload_json = EXCLUDED.payload_json, updated_at = EXCLUDED.updated_at",
        [numId, payloadJson, updatedAt],
      );
    } catch (err) {
      markSupabaseDegraded(err?.message);
    }
  }
  const db = openCloudSyncDb(false);
  try {
    let targetId = userId;
    if (username) {
      const localRow = db.query("SELECT id FROM users WHERE LOWER(username) = LOWER(?)").get(username);
      if (localRow?.id) targetId = Number(localRow.id);
    }
    const localExists = db.query("SELECT id FROM users WHERE id = ?").get(targetId);
    if (localExists) {
      db.query(
        "INSERT OR REPLACE INTO sync_json (user_id, payload_json, updated_at) VALUES (?, ?, ?)"
      ).run(targetId, payloadJson, updatedAt);
    }
  } finally {
    db.close();
  }
}

function getFallbackUsersCount(fallbackRows = null) {
  const savedKv = kvGetJson(USERS_COUNT_KV_KEY, null);
  const kvCount = Number(savedKv?.count || 0);
  const rowsCount = Array.isArray(fallbackRows) ? fallbackRows.length : collectFallbackUserRows([]).length;
  return Math.max(0, kvCount, rowsCount);
}

// Exact Postgres count query on Aiven
async function dbCountUsers() {
  if (USE_SUPABASE_CLOUDSYNC && !isSupabaseDegraded()) {
    try {
      const res = await aivenDb.query(
        "SELECT COUNT(*)::int AS c FROM public.cloudsync_users WHERE username NOT LIKE '__sunshine_%'",
      );
      const exactCount = Math.max(0, Number(res.rows?.[0]?.c || 0));
      localKvSetJson(USERS_COUNT_KV_KEY, { count: exactCount, updatedAt: Date.now() });
      return exactCount;
    } catch (err) {
      markSupabaseDegraded(err?.message);
    }
  }
  return getFallbackUsersCount();
}

// Paginated user directory fetch (capped at 50 rows for external pagination, up to maxLimit for internal RAM directory seed)
async function dbListUsers({ limit = USERS_DIR_PAGE_SIZE, offset = 0, maxLimit = USERS_DIR_PAGE_SIZE } = {}) {
  const safeMax = Math.max(USERS_DIR_PAGE_SIZE, Number(maxLimit) || USERS_DIR_PAGE_SIZE);
  const safeLimit = Math.min(Math.max(1, Number(limit) || USERS_DIR_PAGE_SIZE), safeMax);
  const safeOffset = Math.max(0, Number(offset) || 0);
  if (USE_SUPABASE_CLOUDSYNC && !isSupabaseDegraded()) {
    try {
      const res = await aivenDb.query(
        "SELECT id, username, created_at FROM public.cloudsync_users WHERE username NOT LIKE '__sunshine_%' ORDER BY id DESC LIMIT $1 OFFSET $2",
        [safeLimit, safeOffset],
      );
      const batch = (res.rows || []).map((r) => ({
        id: Number(r.id),
        username: String(r.username),
        created_at:
          r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at ? String(r.created_at) : null,
      }));
      for (const r of batch) {
        if (r && r.username) cacheCloudSyncUserRecord(r);
      }
      saveRegisteredUsersDirCache(batch);
      return safeOffset === 0 ? collectFallbackUserRows(batch) : batch;
    } catch (err) {
      markSupabaseDegraded(err?.message);
    }
  }
  if (safeOffset > 0) {
    const fallbackAll = collectFallbackUserRows([]);
    return fallbackAll.slice(safeOffset, safeOffset + safeLimit);
  }
  return collectFallbackUserRows([]);
}

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), "utf-8");
  return buf
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function base64UrlDecode(str) {
  const pad = 4 - (str.length % 4);
  const b64 = (str + (pad < 4 ? "=".repeat(pad) : ""))
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  return Buffer.from(b64, "base64").toString("utf-8");
}

function signCloudSyncJwt(claims) {
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64UrlEncode(JSON.stringify(claims));
  const sig = crypto
    .createHmac("sha256", CLOUDSYNC_JWT_SECRET)
    .update(`${header}.${payload}`)
    .digest();
  return `${header}.${payload}.${base64UrlEncode(sig)}`;
}

function verifyCloudSyncJwt(token) {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, payload, sig] = parts;
  const expected = base64UrlEncode(
    crypto
      .createHmac("sha256", CLOUDSYNC_JWT_SECRET)
      .update(`${header}.${payload}`)
      .digest()
  );
  if (sig !== expected) return null;
  try {
    const data = JSON.parse(base64UrlDecode(payload));
    if (data.exp && Math.floor(Date.now() / 1000) > data.exp) return null;
    return data;
  } catch {
    return null;
  }
}

const CLOUDSYNC_SESSION_TTL_SEC = 90 * 24 * 60 * 60;

function setCloudSyncAuthCookie(res, token, req) {
  const forwardedProto = String(req?.headers?.["x-forwarded-proto"] || "")
    .split(",")[0]
    .trim()
    .toLowerCase();
  const isHttps = Boolean(req?.secure || forwardedProto === "https");
  const maxAge = CLOUDSYNC_SESSION_TTL_SEC;
  const expires = new Date(Date.now() + maxAge * 1000).toUTCString();
  const cookieParts = [
    `token=${token}`,
    "Path=/",
    "HttpOnly",
    `Max-Age=${maxAge}`,
    `Expires=${expires}`,
    isHttps ? "SameSite=Lax; Secure" : "SameSite=Lax",
  ];
  res.setHeader("Set-Cookie", cookieParts.join("; "));
}

function clearCloudSyncAuthCookie(res) {
  res.setHeader(
    "Set-Cookie",
    "token=; Path=/; HttpOnly; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax"
  );
}

function extractRawTokenFromReqSync(req) {
  if (!req) return [];
  const tokens = [];
  try {
    const authHeader = req.headers?.authorization;
    if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
      const t = authHeader.slice(7).trim();
      if (t) tokens.push(t);
    }
    const xToken = req.headers?.["x-cloudsync-token"];
    if (typeof xToken === "string" && xToken.trim()) tokens.push(xToken.trim());
    if (req.cookies?.token) tokens.push(String(req.cookies.token).trim());
    else if (typeof req.headers?.cookie === "string") {
      const m = req.headers.cookie.match(/(?:^|;\s*)token=([^;]+)/);
      if (m && m[1]) tokens.push(decodeURIComponent(m[1].trim()));
    }
    if (typeof req.query?.token === "string" && req.query.token.trim()) {
      tokens.push(req.query.token.trim());
    } else if (typeof req.url === "string" && req.url.includes("token=")) {
      const qs = req.url.split("?")[1] || "";
      const params = new URLSearchParams(qs);
      const qt = params.get("token");
      if (qt) tokens.push(qt.trim());
    }
  } catch {}
  return tokens;
}

function extractDeviceSigFromReqSync(req) {
  let fp = "";
  let st = "";
  try {
    fp = String(req?.headers?.["x-device-fingerprint"] || "").trim();
    st = String(req?.headers?.["x-device-storage-token"] || "").trim();
    if (!fp && req?.cookies?.op_dev_fp) fp = String(req.cookies.op_dev_fp).trim();
    if (!st && req?.cookies?.op_dev_st) st = String(req.cookies.op_dev_st).trim();
    if ((!fp || !st) && typeof req?.headers?.cookie === "string") {
      if (!fp) {
        const mFp = req.headers.cookie.match(/(?:^|;\s*)op_dev_fp=([^;]+)/);
        if (mFp && mFp[1]) fp = decodeURIComponent(mFp[1].trim());
      }
      if (!st) {
        const mSt = req.headers.cookie.match(/(?:^|;\s*)op_dev_st=([^;]+)/);
        if (mSt && mSt[1]) st = decodeURIComponent(mSt[1].trim());
      }
    }
    if (!fp && typeof req?.query?.fp === "string") fp = req.query.fp.trim();
    if (!st && typeof req?.query?.st === "string") st = req.query.st.trim();
    if ((!fp || !st) && typeof req?.url === "string" && req.url.includes("?")) {
      const params = new URLSearchParams(req.url.split("?")[1] || "");
      if (!fp) fp = String(params.get("fp") || "").trim();
      if (!st) st = String(params.get("st") || "").trim();
    }
  } catch {}
  return {
    fingerprint_id: fp.slice(0, 120),
    storage_token: st.slice(0, 120),
  };
}

function setDeviceSigCookies(res, req, { fingerprint_id = "", storage_token = "" } = {}) {
  try {
    const forwardedProto = String(req?.headers?.["x-forwarded-proto"] || "")
      .split(",")[0]
      .trim()
      .toLowerCase();
    const isHttps = Boolean(req?.secure || forwardedProto === "https");
    const maxAge = 365 * 24 * 60 * 60;
    const expires = new Date(Date.now() + maxAge * 1000).toUTCString();
    const tail = `Path=/; HttpOnly; Max-Age=${maxAge}; Expires=${expires}; ${isHttps ? "SameSite=Lax; Secure" : "SameSite=Lax"}`;
    const cookies = [];
    if (storage_token) cookies.push(`op_dev_st=${encodeURIComponent(storage_token)}; ${tail}`);
    if (fingerprint_id) cookies.push(`op_dev_fp=${encodeURIComponent(fingerprint_id)}; ${tail}`);
    if (cookies.length > 0) {
      res.append ? cookies.forEach((c) => res.append("Set-Cookie", c)) : res.setHeader("Set-Cookie", cookies);
    }
  } catch {}
}

function getBannedUserFromReqSync(req) {
  try {
    ensureChatMetaLoaded();
    const rawTokens = extractRawTokenFromReqSync(req);
    let isStaffOrOwner = false;
    for (const raw of rawTokens) {
      const claims = verifyCloudSyncJwt(raw);
      if (!claims || !claims.username) continue;
      const uk = String(claims.username).trim().toLowerCase();
      if (!uk) continue;
      if (OWNER_USERNAMES.has(uk) || staffModerators.has(uk)) {
        isStaffOrOwner = true;
        continue;
      }
      if (bannedAccounts.has(uk)) {
        const info = bannedAccounts.get(uk);
        return {
          banned: true,
          paused: true,
          scope: "account",
          username: uk,
          reason: info?.reason || "Moderation has paused your access to Operation Cookie.",
        };
      }
    }
    if (!isStaffOrOwner) {
      const devSig = extractDeviceSigFromReqSync(req);
      const reqIp = getClientIpSimple(req, req?.socket);
      if (devSig.fingerprint_id || devSig.storage_token || reqIp) {
        const devCheck = checkDeviceBanForSignup({ ...devSig, ip: reqIp });
        if (devCheck.hardBlocked || devCheck.paused) {
          return {
            banned: true,
            paused: true,
            scope: "device",
            username: devCheck.matchedEntry?.banned_username || "",
            reason: "Moderation has paused your access to Operation Cookie.",
          };
        }
      }
    }
  } catch {}
  return null;
}

function kickBannedUserSessions(
  usernameOrLower,
  reason = "Moderation has paused your access to Operation Cookie.",
  { fingerprintId = "", storageToken = "", clientId = "", ip = "" } = {}
) {
  const uk = String(usernameOrLower || "").trim().toLowerCase();
  const fp = String(fingerprintId || "").trim();
  const st = String(storageToken || "").trim();
  const targetCid = String(clientId || "").trim();
  const targetIp = String(ip || "").trim();
  if ((!uk && !fp && !st && !targetCid && !targetIp) || (uk && OWNER_USERNAMES.has(uk))) return 0;
  let kicked = 0;
  for (const [cid, client] of Array.from(liveClients.entries())) {
    const cu = String(client?.verifiedUsername || client?.username || "").trim().toLowerCase();
    if (cu && (OWNER_USERNAMES.has(cu) || staffModerators.has(cu))) continue;
    const matchUser = Boolean(uk && cu === uk);
    const matchSt = Boolean(st && client?.storageToken && client.storageToken === st);
    const matchFp = Boolean(!st && !client?.storageToken && fp && client?.fingerprintId && client.fingerprintId === fp);
    const matchCid = Boolean(targetCid && cid === targetCid);
    if (!matchUser && !matchSt && !matchFp && !matchCid) continue;
    try {
      client.res.write(
        `data: ${JSON.stringify({
          type: "account:banned",
          paused: true,
          reason: String(reason || "Moderation has paused your access to Operation Cookie."),
        })}\n\n`
      );
      client.res.end();
    } catch {}
    liveClients.delete(cid);
    httpHeartbeats.delete(cid);
    kicked++;
  }
  for (const [cid, hb] of Array.from(httpHeartbeats.entries())) {
    const hu = String(hb?.verifiedUsername || hb?.username || "").trim().toLowerCase();
    if (hu && (OWNER_USERNAMES.has(hu) || staffModerators.has(hu))) continue;
    const matchUser = Boolean(uk && hu === uk);
    const matchSt = Boolean(st && hb?.storageToken && hb.storageToken === st);
    const matchFp = Boolean(!st && !hb?.storageToken && fp && hb?.fingerprintId && hb.fingerprintId === fp);
    const matchCid = Boolean(targetCid && cid === targetCid);
    if (matchUser || matchSt || matchFp || matchCid) {
      httpHeartbeats.delete(cid);
      kicked++;
    }
  }
  if (typeof voiceRooms !== "undefined") {
    for (const [roomId, peers] of voiceRooms.entries()) {
      for (const [peerId, peer] of Array.from(peers.entries())) {
        if (String(peer?.username || "").trim().toLowerCase() === uk) {
          peers.delete(peerId);
        }
      }
      if (peers.size === 0) voiceRooms.delete(roomId);
    }
  }
  if (kicked > 0) {
    broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");
  }
  return kicked;
}

const ACCOUNT_STANDING_KV_KEY = "account_standing_v1";
const USER_DEVICE_SESSIONS_KV_KEY = "user_device_sessions_v1";
const REVOKED_AUTH_TOKENS_KV_KEY = "revoked_auth_tokens_v1";

const accountStandingMap = new Map(); // usernameLower -> { points: number, events: Array<{ id, type, delta, reason, by, createdAt }> }
const userDeviceSessionsMap = new Map(); // usernameLower -> Array<{ sessionId, tokenHash, deviceName, browser, ip, createdAt, lastSeenAt }>
const revokedAuthTokensSet = new Set(); // Set<tokenHash>
const deviceTouchThrottle = new Map(); // tokenHash -> lastTouchMs
let accountMetaLoaded = false;

function ensureAccountMetaLoaded() {
  if (accountMetaLoaded) return;
  accountMetaLoaded = true;
  try {
    const savedStanding = kvGetJson(ACCOUNT_STANDING_KV_KEY, null);
    if (savedStanding && typeof savedStanding === "object") {
      for (const [k, v] of Object.entries(savedStanding)) {
        if (v && typeof v === "object") accountStandingMap.set(k.toLowerCase(), v);
      }
    }
    const savedSessions = kvGetJson(USER_DEVICE_SESSIONS_KV_KEY, null);
    if (savedSessions && typeof savedSessions === "object") {
      for (const [k, v] of Object.entries(savedSessions)) {
        if (Array.isArray(v)) userDeviceSessionsMap.set(k.toLowerCase(), v);
      }
    }
    const savedRevoked = kvGetJson(REVOKED_AUTH_TOKENS_KV_KEY, null);
    if (Array.isArray(savedRevoked)) {
      for (const h of savedRevoked) {
        if (typeof h === "string" && h) revokedAuthTokensSet.add(h);
      }
    }
  } catch {}
}

function persistAccountStanding() {
  const obj = {};
  for (const [k, v] of accountStandingMap.entries()) obj[k] = v;
  localKvSetJson(ACCOUNT_STANDING_KV_KEY, obj);
  scheduleSupabaseKvSync(ACCOUNT_STANDING_KV_KEY, obj);
}

function persistUserDeviceSessions() {
  const obj = {};
  for (const [k, v] of userDeviceSessionsMap.entries()) obj[k] = v;
  localKvSetJson(USER_DEVICE_SESSIONS_KV_KEY, obj);
  scheduleSupabaseKvSync(USER_DEVICE_SESSIONS_KV_KEY, obj);
}

function persistRevokedAuthTokens() {
  const arr = Array.from(revokedAuthTokensSet).slice(-1500);
  localKvSetJson(REVOKED_AUTH_TOKENS_KV_KEY, arr);
  scheduleSupabaseKvSync(REVOKED_AUTH_TOKENS_KV_KEY, arr);
}

function hashSessionToken(token) {
  if (!token || typeof token !== "string") return "";
  return crypto.createHash("sha256").update(token).digest("hex").slice(0, 24);
}

function parseFriendlyDeviceInfo(req) {
  const ua = String(req?.headers?.["user-agent"] || "");
  const chModel = String(req?.headers?.["sec-ch-ua-model"] || "").replace(/"/g, "").trim();
  const chPlatform = String(req?.headers?.["sec-ch-ua-platform"] || "").replace(/"/g, "").trim();

  let browser = "Browser";
  if (/Edg\//i.test(ua)) browser = "Edge";
  else if (/OPR\/|Opera/i.test(ua)) browser = "Opera";
  else if (/Firefox\//i.test(ua)) browser = "Firefox";
  else if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) browser = "Chrome";
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = "Safari";

  let deviceName = "Unknown Device";
  if (/\bCrOS\b/i.test(ua) || /chrome\s*os/i.test(chPlatform)) {
    deviceName = chModel ? `Chromebook (${chModel})` : "Chromebook";
  } else if (/iPad/i.test(ua)) {
    deviceName = "iPad";
  } else if (/iPhone/i.test(ua)) {
    deviceName = "iPhone";
  } else if (/Macintosh|Mac OS X/i.test(ua)) {
    deviceName = "Mac / MacBook";
  } else if (/Lenovo|ThinkPad/i.test(ua) || /Lenovo|ThinkPad/i.test(chModel)) {
    deviceName = chModel || "Lenovo PC";
  } else if (/SM-[A-Z0-9]+|Samsung/i.test(ua) || /Samsung|SM-/i.test(chModel)) {
    deviceName = chModel ? `Samsung (${chModel})` : "Samsung Galaxy";
  } else if (/Pixel/i.test(ua) || /Pixel/i.test(chModel)) {
    deviceName = chModel || "Google Pixel";
  } else if (/Android/i.test(ua)) {
    deviceName = chModel ? `Android (${chModel})` : "Android Device";
  } else if (/Windows/i.test(ua)) {
    deviceName = chModel ? `Windows (${chModel})` : "Windows PC";
  } else if (/Linux/i.test(ua)) {
    deviceName = "Linux PC";
  }

  const ip = getClientIpSimple(req, req?.socket);
  return { deviceName, browser, ip: ip || "unknown" };
}

function getDeviceFingerprintKey(deviceName, browser, ip) {
  return `${String(deviceName || "").toLowerCase()}|${String(browser || "").toLowerCase()}|${String(ip || "").toLowerCase()}`;
}

function getSessionTokenHashes(s) {
  const set = new Set();
  if (s?.tokenHash) set.add(s.tokenHash);
  if (Array.isArray(s?.tokenHashes)) {
    for (const h of s.tokenHashes) {
      if (typeof h === "string" && h) set.add(h);
    }
  }
  return Array.from(set);
}

function touchUserDeviceSession(username, tokenHash, req, force = false) {
  if (!username || !tokenHash) return;
  ensureAccountMetaLoaded();
  const now = Date.now();
  const lastTouch = deviceTouchThrottle.get(tokenHash) || 0;
  if (!force && now - lastTouch < 60 * 1000) return;
  deviceTouchThrottle.set(tokenHash, now);

  const key = String(username).trim().toLowerCase();
  const { deviceName, browser, ip } = parseFriendlyDeviceInfo(req);
  const fpKey = getDeviceFingerprintKey(deviceName, browser, ip);
  const list = userDeviceSessionsMap.get(key) || [];

  // Match by exact tokenHash, previously rotated tokenHashes, OR same device+browser+IP fingerprint
  // so opening a new tab (which refreshes the JWT) updates this device instead of duplicating it.
  let existing = list.find(
    (s) =>
      s.tokenHash === tokenHash ||
      (Array.isArray(s.tokenHashes) && s.tokenHashes.includes(tokenHash)) ||
      getDeviceFingerprintKey(s.deviceName, s.browser, s.ip) === fpKey
  );

  if (existing) {
    existing.deviceName = deviceName;
    existing.browser = browser;
    existing.ip = ip;
    existing.tokenHash = tokenHash;
    const hashes = new Set(getSessionTokenHashes(existing));
    hashes.add(tokenHash);
    existing.tokenHashes = Array.from(hashes).slice(-12);
    existing.lastSeenAt = now;
  } else {
    existing = {
      sessionId: `dev_${tokenHash.slice(0, 12)}`,
      tokenHash,
      tokenHashes: [tokenHash],
      deviceName,
      browser,
      ip,
      createdAt: now,
      lastSeenAt: now,
    };
    list.unshift(existing);
  }

  // Collapse any legacy duplicates that share the same device+browser+IP fingerprint
  const seenFp = new Map();
  const deduped = [];
  for (const s of list) {
    const hashes = getSessionTokenHashes(s).filter((h) => !revokedAuthTokensSet.has(h));
    if (hashes.length === 0) continue;
    const sFp = getDeviceFingerprintKey(s.deviceName, s.browser, s.ip);
    const prev = seenFp.get(sFp);
    if (prev) {
      const merged = new Set([...getSessionTokenHashes(prev), ...hashes]);
      prev.tokenHashes = Array.from(merged).slice(-12);
      if ((s.lastSeenAt || 0) > (prev.lastSeenAt || 0)) {
        prev.tokenHash = s.tokenHash;
        prev.lastSeenAt = s.lastSeenAt;
      }
      prev.createdAt = Math.min(prev.createdAt || now, s.createdAt || now);
    } else {
      s.tokenHashes = hashes.slice(-12);
      seenFp.set(sFp, s);
      deduped.push(s);
    }
  }

  deduped.sort((a, b) => (b.lastSeenAt || 0) - (a.lastSeenAt || 0));
  userDeviceSessionsMap.set(key, deduped.slice(0, 12));
  persistUserDeviceSessions();
}

function getStandingTierInfo(score) {
  const s = Math.max(0, Math.min(100, Math.round(Number(score) || 0)));
  if (s >= 85) return { score: s, tier: "very_good", label: "very good", color: "#4ade80" };
  if (s >= 65) return { score: s, tier: "good", label: "good", color: "#22d3ee" };
  if (s >= 45) return { score: s, tier: "decent", label: "decent", color: "#facc15" };
  if (s >= 20) return { score: s, tier: "bad", label: "bad", color: "#fb923c" };
  return { score: s, tier: "very_bad", label: "very bad", color: "#f87171" };
}

function getUserStandingRecord(usernameLower) {
  ensureAccountMetaLoaded();
  const key = String(usernameLower || "").trim().toLowerCase();
  const rec = accountStandingMap.get(key);
  const points = rec && typeof rec.points === "number" ? Math.max(0, Math.min(100, rec.points)) : 100;
  const events = Array.isArray(rec?.events) ? rec.events : [];
  return {
    ...getStandingTierInfo(points),
    events: events.slice(0, 30),
  };
}

function applyAccountStandingPenalty(username, { type, delta, reason, by }) {
  const key = String(username || "").trim().toLowerCase();
  if (!key || OWNER_USERNAMES.has(key)) return;
  ensureAccountMetaLoaded();
  const prev = accountStandingMap.get(key) || { points: 100, events: [] };
  const nextPoints = Math.max(0, Math.min(100, (Number(prev.points) ?? 100) + Number(delta || 0)));
  const evt = {
    id: `st_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    type: String(type || "warning"),
    delta: Number(delta || 0),
    reason: String(reason || "").trim().slice(0, 140),
    by: String(by || "staff"),
    createdAt: Date.now(),
  };
  accountStandingMap.set(key, {
    points: nextPoints,
    events: [evt, ...(Array.isArray(prev.events) ? prev.events : [])].slice(0, 40),
  });
  persistAccountStanding();
}

async function getAuthenticatedCloudSyncUser(req, { allowUnmirroredJwt = false } = {}) {
  ensureAccountMetaLoaded();
  const cookieToken = req.cookies?.token;
  const rawCookieTokens = String(req.headers.cookie || "")
    .split(";")
    .map((p) => p.trim())
    .filter((p) => p.startsWith("token="))
    .map((p) => {
      try { return decodeURIComponent(p.slice(6).trim()); } catch { return p.slice(6).trim(); }
    })
    .filter(Boolean);
  const headerToken = req.headers["x-cloudsync-token"] ||
    (req.headers.authorization?.startsWith("Bearer ")
      ? req.headers.authorization.slice(7).trim()
      : null);
  const queryToken = typeof req.query?.token === "string" ? req.query.token.trim() : null;
  const candidateEntries = Array.from(new Set([headerToken, cookieToken, ...rawCookieTokens, queryToken]))
    .filter((t) => typeof t === "string" && t.trim().length > 0)
    .map((raw) => ({ raw, tokenHash: hashSessionToken(raw), claims: verifyCloudSyncJwt(raw) }))
    .filter(
      (item) =>
        item.claims &&
        item.claims.id &&
        item.claims.username &&
        !String(item.claims.typ || "").startsWith("oxium_") &&
        !revokedAuthTokensSet.has(item.tokenHash)
    );

  if (candidateEntries.length === 0) return null;

  for (const { claims, tokenHash } of candidateEntries) {
    const claimsUsername = String(claims.username).trim();
    const claimsLower = claimsUsername.toLowerCase();
    if (!claimsUsername || isReservedSystemUsername(claimsUsername)) continue;
    if (getDeletedUsersSet().has(claimsLower)) continue;
    if (bannedAccounts.has(claimsLower) && !OWNER_USERNAMES.has(claimsLower)) continue;

    try {
      const byIdRow = await dbFindUserById(claims.id);
      let row = byIdRow && String(byIdRow.username).toLowerCase() === claimsLower ? byIdRow : null;
      if (!row && claimsUsername) {
        row = await dbFindUserByUsername(claimsUsername);
      }
      if (!row) {
        const authedFallback = { id: Number(claims.id), username: claimsUsername, tokenVersion: Number(claims.v || 1), tokenHash };
        upsertUserInCaches(authedFallback);
        touchUserDeviceSession(authedFallback.username, tokenHash, req);
        return authedFallback;
      }
      if (String(row.username).toLowerCase() !== claimsLower) {
        continue;
      }
      if (row.id === Number(claims.id) && Number(row.token_version || 1) > Number(claims.v || 1)) {
        continue;
      }
      const authed = { id: Number(row.id), username: String(row.username), tokenVersion: Number(row.token_version || 1), tokenHash };
      upsertUserInCaches(authed);
      touchUserDeviceSession(authed.username, tokenHash, req);
      return authed;
    } catch {
      // Transient Supabase / DB connectivity blip should not silently strip verified auth
      const authedFallback = { id: Number(claims.id), username: claimsUsername, tokenVersion: Number(claims.v || 1), tokenHash };
      upsertUserInCaches(authedFallback);
      touchUserDeviceSession(authedFallback.username, tokenHash, req);
      return authedFallback;
    }
  }
  return null;
}

app.get("/api/account/standing", async (req, res) => {
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    if (!authUser) {
      return res.status(401).json({ success: false, error: "Sign in required" });
    }
    const standing = getUserStandingRecord(authUser.username);
    res.setHeader("Cache-Control", "no-store, max-age=0");
    res.json({ success: true, standing });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get("/api/account/devices", async (req, res) => {
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    if (!authUser) {
      return res.status(401).json({ success: false, error: "Sign in required" });
    }
    ensureAccountMetaLoaded();
    const key = authUser.username.toLowerCase();
    const rawList = userDeviceSessionsMap.get(key) || [];
    const seenFp = new Map();
    const deduped = [];
    for (const s of rawList) {
      const hashes = getSessionTokenHashes(s).filter((h) => !revokedAuthTokensSet.has(h));
      if (hashes.length === 0) continue;
      const fp = getDeviceFingerprintKey(s.deviceName, s.browser, s.ip);
      const prev = seenFp.get(fp);
      if (prev) {
        const merged = new Set([...getSessionTokenHashes(prev), ...hashes]);
        prev.tokenHashes = Array.from(merged).slice(-12);
        if ((s.lastSeenAt || 0) > (prev.lastSeenAt || 0)) {
          prev.tokenHash = s.tokenHash;
          prev.lastSeenAt = s.lastSeenAt;
        }
        prev.createdAt = Math.min(prev.createdAt || Date.now(), s.createdAt || Date.now());
      } else {
        s.tokenHashes = hashes.slice(-12);
        seenFp.set(fp, s);
        deduped.push(s);
      }
    }
    if (deduped.length !== rawList.length) {
      userDeviceSessionsMap.set(key, deduped.slice(0, 12));
      persistUserDeviceSessions();
    }
    const devices = deduped.map((s) => {
      const hashes = getSessionTokenHashes(s);
      return {
        sessionId: s.sessionId,
        deviceName: s.deviceName,
        browser: s.browser,
        ip: s.ip,
        createdAt: s.createdAt,
        lastSeenAt: s.lastSeenAt,
        isCurrent: Boolean(authUser.tokenHash && hashes.includes(authUser.tokenHash)),
      };
    });
    res.setHeader("Cache-Control", "no-store, max-age=0");
    res.json({ success: true, devices });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/api/account/devices/signout", async (req, res) => {
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    if (!authUser) {
      return res.status(401).json({ success: false, error: "Sign in required" });
    }
    ensureAccountMetaLoaded();
    const key = authUser.username.toLowerCase();
    const sessionId = String(req.body?.sessionId || "").trim();
    const allOther = Boolean(req.body?.allOther);
    const list = userDeviceSessionsMap.get(key) || [];
    const revokedHashes = [];

    const remaining = [];
    for (const s of list) {
      const hashes = getSessionTokenHashes(s);
      const isCurrent = Boolean(authUser.tokenHash && hashes.includes(authUser.tokenHash));
      const shouldRevoke = allOther ? !isCurrent : s.sessionId === sessionId;
      if (shouldRevoke) {
        for (const h of hashes) {
          revokedAuthTokensSet.add(h);
          revokedHashes.push(h);
        }
      } else {
        remaining.push(s);
      }
    }

    userDeviceSessionsMap.set(key, remaining);
    persistUserDeviceSessions();
    if (revokedHashes.length > 0) {
      persistRevokedAuthTokens();
      for (const client of liveClients.values()) {
        const u = String(client?.verifiedUsername || client?.username || "").trim().toLowerCase();
        if (u === key) {
          try {
            client.res.write(
              `data: ${JSON.stringify({
                type: "session:revoked",
                username: authUser.username,
                revokedHashes,
              })}\n\n`
            );
          } catch {}
        }
      }
    }

    res.json({
      success: true,
      revokedCount: revokedHashes.length,
      signedOutCurrent: Boolean(authUser.tokenHash && revokedHashes.includes(authUser.tokenHash)),
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- Native CloudSync Auth & Sync Endpoints (/api/auth/* & /api/sync/*) ---
app.get("/api/auth/turnstile-config", (_req, res) => {
  res.json({
    success: true,
    enabled: Boolean(TURNSTILE_SITE_KEY && TURNSTILE_SECRET_KEY),
    siteKey: TURNSTILE_SITE_KEY || "",
  });
});

app.post(["/api/auth/register", "/api/auth/signup", "/signup"], async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const username = String(req.body?.username || "").trim();
    const password = String(req.body?.password || "");
    const email = String(req.body?.email || "").trim();
    const fingerprintId = String(req.body?.fingerprint_id || req.body?.fingerprintId || "").trim().slice(0, 120);
    const storageToken = String(req.body?.storage_token || req.body?.storageToken || "").trim().slice(0, 120);
    const turnstileToken = String(
      req.body?.["cf-turnstile-response"] ||
        req.body?.cf_turnstile_response ||
        req.body?.turnstileToken ||
        ""
    ).trim();

    if (isDisposableEmailDomain(email) || isDisposableEmailDomain(username)) {
      return res
        .status(400)
        .json({ success: false, user: null, error: "disposable or burner email domains are not allowed" });
    }

    const turnstileOk = await verifyTurnstileToken(
      turnstileToken,
      req.headers["cf-connecting-ip"] || req.ip || ""
    );
    if (!turnstileOk) {
      return res
        .status(403)
        .json({ success: false, user: null, error: "security verification failed — please refresh and try again" });
    }

    const banCheck = checkDeviceBanForSignup({
      fingerprint_id: fingerprintId,
      storage_token: storageToken,
      highConfidenceSpam: false,
    });
    if (banCheck.hardBlocked || banCheck.paused) {
      return res.status(403).json({
        success: false,
        paused: true,
        banned: true,
        user: null,
        error: "Moderation has paused your access to Operation Cookie.",
      });
    }

    if (isReservedSystemUsername(username)) {
      return res
        .status(400)
        .json({ success: false, user: null, error: "reserved username" });
    }

    if (username.length < 3 || username.length > 20) {
      return res
        .status(400)
        .json({ success: false, user: null, error: "username must be 3-20 chars" });
    }
    if (!/^[a-zA-Z0-9_]+$/.test(username)) {
      return res
        .status(400)
        .json({ success: false, user: null, error: "username must be alphanumeric" });
    }
    if (isSpamGibberishUsername(username)) {
      return res
        .status(400)
        .json({
          success: false,
          user: null,
          error: "please choose a real username (no spammed letters or keyboard mash)",
        });
    }
    if (password.length < 8) {
      return res
        .status(400)
        .json({ success: false, user: null, error: "password too short (min 8 chars)" });
    }
    if (password.length > 128) {
      return res
        .status(400)
        .json({ success: false, user: null, error: "password too long" });
    }

    const recoveryQuestionId = String(req.body?.recoveryQuestionId || "").trim();
    const recoveryAnswerNorm = normalizeRecoveryAnswer(req.body?.recoveryAnswer || "");
    const hasInitialRecovery =
      RECOVERY_QUESTIONS_BY_ID.has(recoveryQuestionId) && recoveryAnswerNorm.length >= 2;

    const hashed = Bun.password.hashSync(password, {
      algorithm: "bcrypt",
      cost: 10,
    });
    const created = await dbCreateUser(username, hashed);
    if (created.conflict) {
      return res
        .status(409)
        .json({ success: false, user: null, error: "username taken!" });
    }
    const userId = created.id;
    const nowMs = Date.now();
    const createdIso = new Date(nowMs).toISOString();
    userCreatedAtMap.set(username.toLowerCase(), nowMs);
    persistUserCreatedAtMap();
    if (hasInitialRecovery) {
      userRecoveryMap.set(username.toLowerCase(), {
        questionId: recoveryQuestionId,
        answerNorm: recoveryAnswerNorm,
        updatedAt: nowMs,
      });
      persistUserRecoveryMap();
    }

    if (fingerprintId || storageToken) {
      recordUserDeviceSignature(username, {
        fingerprint_id: fingerprintId,
        storage_token: storageToken,
      });
    }

    const exp = Math.floor(nowMs / 1000) + CLOUDSYNC_SESSION_TTL_SEC;
    const token = signCloudSyncJwt({ id: userId, username, v: 1, exp });
    setCloudSyncAuthCookie(res, token, req);
    upsertUserInCaches({ id: userId, username, created_at: createdIso }, 1);
    touchKnownUser(username);
    broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");

    return res.status(201).json({
      success: true,
      token,
      user: {
        id: userId,
        username,
        createdAt: createdIso,
        hasRecoveryQuestion: hasInitialRecovery,
        recoveryQuestionId: hasInitialRecovery ? recoveryQuestionId : "",
        recoveryQuestionText: hasInitialRecovery
          ? RECOVERY_QUESTIONS_BY_ID.get(recoveryQuestionId) || ""
          : "",
      },
      error: null,
    });
  } catch (err) {
    console.error("CloudSync register error:", err);
    return res
      .status(500)
      .json({ success: false, user: null, error: "internal error" });
  }
});

app.post(["/api/auth/login", "/login"], async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const username = String(req.body?.username || "").trim();
    const password = String(req.body?.password || "");
    const fingerprintId = String(req.body?.fingerprint_id || req.body?.fingerprintId || "").trim().slice(0, 120);
    const storageToken = String(req.body?.storage_token || req.body?.storageToken || "").trim().slice(0, 120);
    const turnstileToken = String(
      req.body?.["cf-turnstile-response"] ||
        req.body?.cf_turnstile_response ||
        req.body?.turnstileToken ||
        ""
    ).trim();
    if (!username || !password || isReservedSystemUsername(username)) {
      return res
        .status(400)
        .json({ success: false, user: null, error: "missing username or password" });
    }
    if (password.length > 128) {
      return res
        .status(400)
        .json({ success: false, user: null, error: "password too long" });
    }

    const turnstileOk = await verifyTurnstileToken(
      turnstileToken,
      req.headers["cf-connecting-ip"] || req.ip || ""
    );
    if (!turnstileOk) {
      return res
        .status(403)
        .json({ success: false, user: null, error: "security verification failed — please complete the check and try again" });
    }

    const row = await dbFindUserByUsername(username, { includePasswordHash: true });
    if (!row || !Bun.password.verifySync(password, String(row.password_hash))) {
      return res
        .status(401)
        .json({ success: false, user: null, error: "invalid credentials!" });
    }

    const userId = Number(row.id);
    const canonicalUsername = String(row.username);
    const tokenVersion = Number(row.token_version || 1);
    const canonicalKey = canonicalUsername.toLowerCase();
    if (bannedAccounts.has(canonicalKey) && !OWNER_USERNAMES.has(canonicalKey)) {
      return res.status(403).json({
        success: false,
        paused: true,
        banned: true,
        user: null,
        error: "Moderation has paused your access to Operation Cookie.",
      });
    }
    touchUserLastActive(canonicalUsername);
    if (fingerprintId || storageToken) {
      recordUserDeviceSignature(canonicalUsername, {
        fingerprint_id: fingerprintId,
        storage_token: storageToken,
      });
      const loginBanCheck = checkDeviceBanForSignup({
        fingerprint_id: fingerprintId,
        storage_token: storageToken,
      });
      if ((loginBanCheck.hardBlocked || loginBanCheck.paused) && !isStaffRoleUser(canonicalUsername)) {
        // Block the paused device without auto-banning unrelated accounts in bannedAccounts
        return res.status(403).json({
          success: false,
          paused: true,
          banned: true,
          user: null,
          error: "Moderation has paused your access to Operation Cookie.",
        });
      }
    }
    const exp = Math.floor(Date.now() / 1000) + CLOUDSYNC_SESSION_TTL_SEC;
    const token = signCloudSyncJwt({
      id: userId,
      username: canonicalUsername,
      v: tokenVersion,
      exp,
    });
    setCloudSyncAuthCookie(res, token, req);
    upsertUserInCaches({ id: userId, username: canonicalUsername });
    touchKnownUser(canonicalUsername);
    broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");

    const rec = userRecoveryMap.get(canonicalUsername.toLowerCase());
    return res.status(200).json({
      success: true,
      token,
      user: {
        id: userId,
        username: canonicalUsername,
        hasRecoveryQuestion: Boolean(rec?.questionId && rec?.answerNorm),
        recoveryQuestionId: rec?.questionId || "",
        recoveryQuestionText: rec?.questionId ? RECOVERY_QUESTIONS_BY_ID.get(rec.questionId) || "" : "",
      },
      error: null,
    });
  } catch (err) {
    console.error("CloudSync login error:", err);
    return res
      .status(500)
      .json({ success: false, user: null, error: "internal error" });
  }
});

app.post("/api/auth/logout", (_req, res) => {
  clearCloudSyncAuthCookie(res);
  res.json({ success: true, user: null, error: null });
});

app.get("/api/auth/me", async (req, res) => {
  await ensureChatMetaReadyAsync();
  const user = await getAuthenticatedCloudSyncUser(req);
  if (!user) {
    return res
      .status(401)
      .json({ success: false, user: null, error: "unauthorized" });
  }
  const exp = Math.floor(Date.now() / 1000) + CLOUDSYNC_SESSION_TTL_SEC;
  const refreshedToken = signCloudSyncJwt({
    id: user.id,
    username: user.username,
    v: Number(user.tokenVersion || 1),
    exp,
  });
  setCloudSyncAuthCookie(res, refreshedToken, req);
  const refreshedTokenHash = crypto
    .createHash("sha256")
    .update(refreshedToken)
    .digest("hex")
    .slice(0, 24);
  touchUserDeviceSession(user.username, refreshedTokenHash, req, true);
  touchUserLastActive(user.username);
  const rec = userRecoveryMap.get(String(user.username || "").toLowerCase());
  res.json({
    success: true,
    token: refreshedToken,
    user: {
      id: user.id,
      username: user.username,
      hasRecoveryQuestion: Boolean(rec?.questionId && rec?.answerNorm),
      recoveryQuestionId: rec?.questionId || "",
      recoveryQuestionText: rec?.questionId ? RECOVERY_QUESTIONS_BY_ID.get(rec.questionId) || "" : "",
    },
    error: null,
  });
});

app.get("/api/auth/recovery/questions", (_req, res) => {
  res.json({
    success: true,
    questions: RECOVERY_PRESET_QUESTIONS,
  });
});

app.post("/api/auth/recovery/save", async (req, res) => {
  await ensureChatMetaReadyAsync();
  const user = await getAuthenticatedCloudSyncUser(req);
  if (!user) {
    return res.status(401).json({ success: false, error: "sign in to save your recovery question" });
  }
  const questionId = String(req.body?.questionId || "").trim();
  const answerNorm = normalizeRecoveryAnswer(req.body?.answer || "");
  if (!RECOVERY_QUESTIONS_BY_ID.has(questionId)) {
    return res.status(400).json({ success: false, error: "please choose one of the 10 preset questions" });
  }
  if (answerNorm.length < 2) {
    return res.status(400).json({ success: false, error: "answer must be at least 2 characters" });
  }
  const uk = user.username.toLowerCase();
  userRecoveryMap.set(uk, {
    questionId,
    answerNorm,
    updatedAt: Date.now(),
  });
  persistUserRecoveryMap();
  res.json({
    success: true,
    questionId,
    questionText: RECOVERY_QUESTIONS_BY_ID.get(questionId) || "",
  });
});

app.get("/api/auth/recovery/lookup", async (req, res) => {
  await ensureChatMetaReadyAsync();
  const rawUsername = String(req.query?.username || "").trim();
  if (!rawUsername || rawUsername.length < 3 || rawUsername.length > 20) {
    return res.status(400).json({ success: false, error: "enter a valid username" });
  }
  const row = await dbFindUserByUsername(rawUsername);
  if (!row) {
    return res.status(404).json({ success: false, error: "no account found with that username" });
  }
  const uk = String(row.username).toLowerCase();
  const rec = userRecoveryMap.get(uk);
  if (!rec || !RECOVERY_QUESTIONS_BY_ID.has(rec.questionId)) {
    return res.status(404).json({
      success: false,
      error: "this account has not saved a recovery question yet",
    });
  }
  res.json({
    success: true,
    username: String(row.username),
    questionId: rec.questionId,
    questionText: RECOVERY_QUESTIONS_BY_ID.get(rec.questionId) || "",
  });
});

app.post("/api/auth/recovery/reset", async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const rawUsername = String(req.body?.username || "").trim();
    const rawAnswer = String(req.body?.answer || "");
    const newPassword = String(req.body?.newPassword || "");

    if (!rawUsername || !rawAnswer || !newPassword) {
      return res.status(400).json({ success: false, error: "fill in your username, answer, and new password" });
    }
    if (newPassword.length < 8) {
      return res.status(400).json({ success: false, error: "new password must be at least 8 characters" });
    }
    if (newPassword.length > 128) {
      return res.status(400).json({ success: false, error: "new password is too long" });
    }

    const uk = rawUsername.toLowerCase();
    const now = Date.now();
    const attemptKey = `${uk}:${req.headers["cf-connecting-ip"] || req.ip || "ip"}`;
    const attempt = recoveryAttemptTracker.get(attemptKey);
    if (attempt && now - attempt.windowStart < 10 * 60 * 1000 && attempt.count >= 6) {
      return res.status(429).json({
        success: false,
        error: "too many recovery attempts — please wait 10 minutes and try again",
      });
    }

    const row = await dbFindUserByUsername(rawUsername);
    const rec = userRecoveryMap.get(uk);
    if (!row || !rec || !rec.answerNorm) {
      return res.status(404).json({
        success: false,
        error: "no recovery question found for that account",
      });
    }

    if (!isRecoveryAnswerCloseEnough(rawAnswer, rec.answerNorm)) {
      const prevCount =
        attempt && now - attempt.windowStart < 10 * 60 * 1000 ? attempt.count : 0;
      recoveryAttemptTracker.set(attemptKey, {
        count: prevCount + 1,
        windowStart: prevCount === 0 ? now : attempt.windowStart,
      });
      return res.status(401).json({
        success: false,
        error: "that answer wasn't close enough to your saved answer — try again!",
      });
    }

    recoveryAttemptTracker.delete(attemptKey);
    const hashed = Bun.password.hashSync(newPassword, {
      algorithm: "bcrypt",
      cost: 10,
    });
    const updated = await dbUpdateUserPassword(row.username, hashed);
    if (!updated) {
      return res.status(500).json({ success: false, error: "could not update password" });
    }

    const exp = Math.floor(now / 1000) + CLOUDSYNC_SESSION_TTL_SEC;
    const token = signCloudSyncJwt({
      id: updated.id,
      username: updated.username,
      v: updated.token_version,
      exp,
    });
    setCloudSyncAuthCookie(res, token, req);
    upsertUserInCaches({ id: updated.id, username: updated.username });
    touchKnownUser(updated.username);

    return res.json({
      success: true,
      token,
      user: {
        id: updated.id,
        username: updated.username,
        hasRecoveryQuestion: true,
        recoveryQuestionId: rec.questionId,
        recoveryQuestionText: RECOVERY_QUESTIONS_BY_ID.get(rec.questionId) || "",
      },
      error: null,
    });
  } catch (err) {
    console.error("CloudSync recovery reset error:", err);
    return res.status(500).json({ success: false, error: "internal error" });
  }
});

app.delete("/api/auth/me", async (req, res) => {
  const user = await getAuthenticatedCloudSyncUser(req);
  if (!user) {
    return res
      .status(401)
      .json({ success: false, user: null, error: "unauthorized" });
  }
  try {
    await dbDeleteUser(user.id, user.username);
    knownUsers.delete(user.username.toLowerCase());
    userProfiles.delete(user.username.toLowerCase());
    persistUserProfiles({ deletedKey: user.username.toLowerCase() });
    removeUserFromCaches(user.username);
    clearCloudSyncAuthCookie(res);
    broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");
    return res.json({ success: true, user: null, error: "account deleted!" });
  } catch {
    return res
      .status(500)
      .json({ success: false, user: null, error: "failed to delete account" });
  }
});

app.get("/api/sync/meta", async (req, res) => {
  const user = await getAuthenticatedCloudSyncUser(req);
  if (!user) {
    return res
      .status(401)
      .json({ success: false, data: null, updated_at: null, error: "unauthorized" });
  }
  try {
    const updatedAt = await dbGetSyncMetaUpdatedAt(user.id, user.username);
    return res.json({
      success: true,
      data: null,
      updated_at: updatedAt,
      error: null,
    });
  } catch {
    return res.json({ success: true, data: null, updated_at: "", error: null });
  }
});

app.post("/api/sync/upload", async (req, res) => {
  const user = await getAuthenticatedCloudSyncUser(req);
  if (!user) {
    return res
      .status(401)
      .json({ success: false, data: null, updated_at: null, error: "unauthorized" });
  }
  try {
    const payload = req.body || {};
    const updatedAt = new Date().toISOString();
    let finalPayload = payload;
    const existingRow = await dbGetSyncPayload(user.id, user.username);
    let existingParsed = null;
    if (existingRow?.payload_json) {
      try {
        existingParsed = JSON.parse(String(existingRow.payload_json));
      } catch {}
    }
    if (payload._delta) {
      const baseObj = existingParsed && typeof existingParsed === "object"
        ? existingParsed
        : { localStorage: {}, indexedDB: {} };
      if (payload.localStorage && typeof payload.localStorage === "object") {
        baseObj.localStorage = baseObj.localStorage || {};
        for (const [k, v] of Object.entries(payload.localStorage)) {
          if (v === null) delete baseObj.localStorage[k];
          else baseObj.localStorage[k] = v;
        }
      }
      if (payload.indexedDB && typeof payload.indexedDB === "object") {
        baseObj.indexedDB = { ...(baseObj.indexedDB || {}), ...payload.indexedDB };
      }
      finalPayload = baseObj;
    } else if (
      existingParsed?.gameSaveVaults &&
      typeof existingParsed.gameSaveVaults === "object" &&
      !finalPayload.gameSaveVaults
    ) {
      finalPayload = {
        ...finalPayload,
        gameSaveVaults: existingParsed.gameSaveVaults,
      };
    }

    await dbUpsertSyncPayload(user.id, JSON.stringify(finalPayload), updatedAt, user.username);
    if (recoverUserProfileFromSyncPayload(user.username, finalPayload, updatedAt)) {
      persistUserProfiles({ updatedKey: user.username.toLowerCase() });
    }
    return res.json({
      success: true,
      data: null,
      updated_at: updatedAt,
      error: null,
    });
  } catch (err) {
    return res
      .status(500)
      .json({ success: false, data: null, updated_at: null, error: err.message });
  }
});

app.get("/api/sync/download", async (req, res) => {
  const user = await getAuthenticatedCloudSyncUser(req);
  if (!user) {
    return res
      .status(401)
      .json({ success: false, data: null, updated_at: null, error: "unauthorized" });
  }
  try {
    const row = await dbGetSyncPayload(user.id, user.username);
    if (!row || !row.payload_json) {
      return res.json({
        success: true,
        data: { localStorage: {}, indexedDB: {} },
        updated_at: "",
        error: null,
      });
    }
    const parsedData = JSON.parse(String(row.payload_json));
    const rowUpdatedAt = String(row.updated_at || "");
    if (recoverUserProfileFromSyncPayload(user.username, parsedData, rowUpdatedAt)) {
      persistUserProfiles({ updatedKey: user.username.toLowerCase() });
    }
    return res.json({
      success: true,
      data: parsedData,
      updated_at: rowUpdatedAt,
      error: null,
    });
  } catch {
    return res.json({
      success: true,
      data: { localStorage: {}, indexedDB: {} },
      updated_at: "",
      error: null,
    });
  }
});

function isTemporaryGuestName(name) {
  if (!name) return true;
  const lower = String(name).trim().toLowerCase();
  if (!lower || lower === "guest") return true;
  return /^guest[-_][a-z0-9]+$/i.test(lower);
}

let cloudSyncUsersCache = { map: null, expiresAt: 0 };
let cloudSyncCountCache = { count: null, expiresAt: 0, refreshPromise: null };
let usersPageCache = new Map(); // cacheKey -> { data, expiresAt }
const usersPageInFlight = new Map(); // cacheKey -> Promise
const missingUserLookupCache = new Map(); // usernameLower -> expiresAt
const singleUserLookupInFlight = new Map(); // usernameLower -> Promise
let cloudSyncUsersLoaded = !USE_SUPABASE_CLOUDSYNC;
let cloudSyncDirectorySyncedAt = !USE_SUPABASE_CLOUDSYNC ? Date.now() : 0;
let cloudSyncUsersRefreshPromise = null;
function invalidateCloudSyncUsersCache() {
  // Keep previous map as fallback while marking expired so synchronous callers never flash empty user lists
  cloudSyncUsersCache.expiresAt = 0;
  cloudSyncCountCache.expiresAt = 0;
  cloudSyncDirectorySyncedAt = !USE_SUPABASE_CLOUDSYNC ? Date.now() : 0;
  usersPageCache.clear();
}

function buildCloudSyncUsersMap(rows) {
  const map = new Map();
  const keyById = new Map();
  const deleted = getDeletedUsersSet();
  for (const r of rows || []) {
    if (r && r.username) {
      const clean = String(r.username).trim();
      const k = clean.toLowerCase();
      if (
        !clean ||
        isReservedSystemUsername(clean) ||
        deleted.has(k) ||
        isAccountHiddenFromDirectory(k) ||
        staleUsernameAliases.has(k)
      ) {
        continue;
      }
      const numId = Number(r.id) || 0;
      if (numId > 0 && keyById.has(numId) && keyById.get(numId) !== k) {
        continue;
      }
      map.set(k, {
        id: numId,
        username: clean,
        createdAt: r.created_at || null,
      });
      if (numId > 0) keyById.set(numId, k);
    }
  }
  return map;
}

function upsertUserInCaches(row, countDelta = 0) {
  const clean = String(row?.username || "").trim();
  const key = clean.toLowerCase();
  const numId = Number(row?.id) || 0;
  if (!clean || isReservedSystemUsername(clean) || isTemporaryGuestName(clean)) return;
  if (isAccountHiddenFromDirectory(key)) return;
  cacheCloudSyncUserRecord(row);
  missingUserLookupCache.delete(key);
  staleUsernameAliases.delete(key);
  saveRegisteredUsersDirCache([{ id: numId, username: clean, created_at: row.created_at || null }]);
  const map = cloudSyncUsersCache.map || buildCloudSyncUsersMap(collectFallbackUserRows([]));
  // Deduplicate by positive user id if user renamed
  if (numId > 0) {
    for (const [existingKey, existingRec] of map.entries()) {
      if (existingKey !== key && existingRec.id === numId) {
        staleUsernameAliases.set(existingKey, { id: numId, username: clean });
        map.delete(existingKey);
        knownUsers.delete(existingKey);
      }
    }
  }
  const isNew = !map.has(key);
  map.set(key, {
    id: numId || map.get(key)?.id || 0,
    username: clean,
    createdAt: row.created_at || map.get(key)?.createdAt || null,
  });
  cloudSyncUsersCache.map = map;
  // Only extend cache expiry if the baseline 50-user directory has already synced (or local SQLite mode),
  // so logging in or opening SSE on startup never skips loading the 50 baseline offline users!
  if (!USE_SUPABASE_CLOUDSYNC || cloudSyncDirectorySyncedAt > 0) {
    if (!cloudSyncUsersCache.expiresAt) {
      cloudSyncUsersCache.expiresAt = Date.now() + USERS_CACHE_TTL_MS;
    }
    cloudSyncUsersLoaded = true;
  }
  if (countDelta > 0 && isNew) {
    const base = cloudSyncCountCache.count ?? map.size - 1;
    cloudSyncCountCache.count = Math.max(map.size, base + countDelta);
    localKvSetJson(USERS_COUNT_KV_KEY, { count: cloudSyncCountCache.count, updatedAt: Date.now() });
    usersPageCache.clear();
  }
}

function removeUserFromCaches(username) {
  const key = String(username || "").trim().toLowerCase();
  if (!key) return;
  evictCloudSyncUserRecord({ username: key });
  if (cloudSyncUsersCache.map) {
    cloudSyncUsersCache.map.delete(key);
  }
  const base = cloudSyncCountCache.count ?? (cloudSyncUsersCache.map ? cloudSyncUsersCache.map.size + 1 : 0);
  if (base > 0) {
    cloudSyncCountCache.count = Math.max(0, base - 1);
    localKvSetJson(USERS_COUNT_KV_KEY, { count: cloudSyncCountCache.count, updatedAt: Date.now() });
  }
  usersPageCache.clear();
}

function getCloudSyncUsersCountSync(csMap = null) {
  const mapSize = csMap ? csMap.size : cloudSyncUsersCache.map?.size || 0;
  const cached = Number(cloudSyncCountCache.count);
  if (Number.isFinite(cached) && cached >= 0) {
    return Math.max(cached, mapSize);
  }
  return Math.max(getFallbackUsersCount(), mapSize);
}

async function getCloudSyncUsersCountAsync(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cloudSyncCountCache.count !== null && now < cloudSyncCountCache.expiresAt) {
    return cloudSyncCountCache.count;
  }
  if (cloudSyncCountCache.refreshPromise) {
    return cloudSyncCountCache.refreshPromise;
  }
  if (USE_SUPABASE_CLOUDSYNC && isSupabaseDegraded()) {
    const fallback = cloudSyncCountCache.count !== null ? cloudSyncCountCache.count : getFallbackUsersCount();
    cloudSyncCountCache.count = fallback;
    cloudSyncCountCache.expiresAt = Math.max(cloudSyncCountCache.expiresAt, supabaseDegradedUntil);
    return fallback;
  }
  const promise = (async () => {
    try {
      const count = await dbCountUsers();
      cloudSyncCountCache.count = count;
      cloudSyncCountCache.expiresAt = Date.now() + (isSupabaseDegraded() ? SUPABASE_DEGRADED_COOLDOWN_MS : USERS_CACHE_TTL_MS);
      return count;
    } catch (err) {
      markSupabaseDegraded(err?.message || "user count failed");
      const fallback = cloudSyncCountCache.count !== null ? cloudSyncCountCache.count : getFallbackUsersCount();
      cloudSyncCountCache.count = fallback;
      cloudSyncCountCache.expiresAt = Date.now() + SUPABASE_DEGRADED_COOLDOWN_MS;
      return fallback;
    } finally {
      if (cloudSyncCountCache.refreshPromise === promise) {
        cloudSyncCountCache.refreshPromise = null;
      }
    }
  })();
  cloudSyncCountCache.refreshPromise = promise;
  return promise;
}

async function getCloudSyncUsersMapAsync(forceRefresh = false) {
  const now = Date.now();
  const baselineReady = !USE_SUPABASE_CLOUDSYNC || cloudSyncDirectorySyncedAt > 0;
  if (!forceRefresh && cloudSyncUsersCache.map && baselineReady && now < cloudSyncUsersCache.expiresAt) {
    return cloudSyncUsersCache.map;
  }
  // Unconditionally deduplicate concurrent refreshes (even if forceRefresh is true)
  if (cloudSyncUsersRefreshPromise) {
    return cloudSyncUsersRefreshPromise;
  }
  if (USE_SUPABASE_CLOUDSYNC && isSupabaseDegraded()) {
    const map = cloudSyncUsersCache.map || buildCloudSyncUsersMap(collectFallbackUserRows([]));
    cloudSyncUsersCache = { map, expiresAt: Math.max(cloudSyncUsersCache.expiresAt, supabaseDegradedUntil) };
    cloudSyncUsersLoaded = true;
    return map;
  }
  const promise = (async () => {
    try {
      const [rows] = await Promise.all([
        dbListUsers({ limit: 1000, offset: 0, maxLimit: 1000 }),
        getCloudSyncUsersCountAsync(forceRefresh),
      ]);
      const map = buildCloudSyncUsersMap(rows);
      // Keep valid live point-looked-up users unless deleted
      if (cloudSyncUsersCache.map) {
        const deleted = getDeletedUsersSet();
        for (const [k, rec] of cloudSyncUsersCache.map.entries()) {
          if (map.has(k) || deleted.has(k) || isAccountHiddenFromDirectory(k) || staleUsernameAliases.has(k)) continue;
          map.set(k, rec);
        }
      }
      if (!USE_SUPABASE_CLOUDSYNC || !isSupabaseDegraded()) {
        cloudSyncDirectorySyncedAt = Date.now();
      }
      cloudSyncUsersCache = {
        map,
        expiresAt: Date.now() + (isSupabaseDegraded() ? SUPABASE_DEGRADED_COOLDOWN_MS : USERS_CACHE_TTL_MS),
      };
      cloudSyncUsersLoaded = true;
      return map;
    } catch (err) {
      markSupabaseDegraded(err?.message || "user list failed");
      const fallback = cloudSyncUsersCache.map || buildCloudSyncUsersMap(collectFallbackUserRows([]));
      cloudSyncUsersCache = { map: fallback, expiresAt: Date.now() + SUPABASE_DEGRADED_COOLDOWN_MS };
      cloudSyncUsersLoaded = true;
      return fallback;
    } finally {
      if (cloudSyncUsersRefreshPromise === promise) {
        cloudSyncUsersRefreshPromise = null;
      }
    }
  })();
  cloudSyncUsersRefreshPromise = promise;
  return promise;
}

function getCloudSyncUsersMap(forceRefresh = false) {
  const now = Date.now();
  const baselineReady = !USE_SUPABASE_CLOUDSYNC || cloudSyncDirectorySyncedAt > 0;
  if (!forceRefresh && cloudSyncUsersCache.map && baselineReady && now < cloudSyncUsersCache.expiresAt) {
    return cloudSyncUsersCache.map;
  }
  if (USE_SUPABASE_CLOUDSYNC && !isSupabaseDegraded()) {
    void getCloudSyncUsersMapAsync(false);
    if (cloudSyncUsersCache.map) return cloudSyncUsersCache.map;
  }
  try {
    const built = buildCloudSyncUsersMap(collectFallbackUserRows([]));
    if (built.size > 0 || !USE_SUPABASE_CLOUDSYNC || isSupabaseDegraded()) {
      cloudSyncUsersCache = {
        map: built,
        expiresAt:
          !USE_SUPABASE_CLOUDSYNC || isSupabaseDegraded()
            ? now + (isSupabaseDegraded() ? SUPABASE_DEGRADED_COOLDOWN_MS : USERS_CACHE_TTL_MS)
            : 0,
      };
      if (!USE_SUPABASE_CLOUDSYNC || isSupabaseDegraded()) {
        cloudSyncUsersLoaded = true;
      }
      return built;
    }
  } catch {
    // ignore if DB not initialized yet
  }
  return cloudSyncUsersCache.map || new Map();
}

// Single-row indexed lookup for an uncached @username (replaces full-table rescans!)
function findKnownOrDisplayNameUser(rawInput, csMap) {
  const clean = String(rawInput || "").trim().replace(/^@/, "");
  const key = clean.toLowerCase();
  if (!clean || isReservedSystemUsername(clean) || isTemporaryGuestName(clean) || getDeletedUsersSet().has(key)) {
    return null;
  }
  if (csMap && csMap.has(key)) {
    return csMap.get(key);
  }
  const byNameCached = cloudSyncUserByNameCache.get(key);
  if (byNameCached && byNameCached.username) {
    return {
      id: Number(byNameCached.id) || 0,
      username: String(byNameCached.username).trim(),
      createdAt: byNameCached.created_at || null,
    };
  }
  // Check active live SSE clients & HTTP heartbeats
  for (const c of liveClients.values()) {
    const u = String(c?.verifiedUsername || c?.username || "").trim();
    if (u && u.toLowerCase() === key && !isTemporaryGuestName(u)) {
      return { id: Number(c?.userId) || 0, username: u, createdAt: null };
    }
  }
  for (const hb of httpHeartbeats.values()) {
    const u = String(hb?.verifiedUsername || hb?.username || "").trim();
    if (u && u.toLowerCase() === key && !isTemporaryGuestName(u)) {
      return { id: Number(hb?.userId) || 0, username: u, createdAt: null };
    }
  }
  // Check knownUsers, userProfiles, staff/owners/goats, and chatHistory
  if (knownUsers.has(key)) {
    const ku = knownUsers.get(key);
    return { id: 0, username: ku?.username || clean, createdAt: null };
  }
  if (userProfiles.has(key) || OWNER_USERNAMES.has(key) || staffModerators.has(key) || goatUsers.has(key)) {
    return { id: 0, username: clean, createdAt: null };
  }
  for (let i = chatHistory.length - 1; i >= 0; i--) {
    const author = String(chatHistory[i]?.author || "").trim();
    if (author && author.toLowerCase() === key && !isTemporaryGuestName(author)) {
      return { id: 0, username: author, createdAt: null };
    }
  }
  // Check if the query matches a user's custom displayName in userProfiles
  for (const [profKey, prof] of userProfiles.entries()) {
    const dName = String(prof?.customization?.displayName || "").trim();
    if (dName && dName.toLowerCase() === key && !getDeletedUsersSet().has(profKey)) {
      if (csMap && csMap.has(profKey)) return csMap.get(profKey);
      const ku = knownUsers.get(profKey);
      return { id: 0, username: ku?.username || profKey, createdAt: null };
    }
  }
  return null;
}

async function ensureCloudSyncUserInMap(username) {
  const csMap = await getCloudSyncUsersMapAsync().catch(() => getCloudSyncUsersMap());
  const clean = String(username || "").trim().replace(/^@/, "");
  const key = clean.toLowerCase();
  if (!clean || isReservedSystemUsername(clean) || isTemporaryGuestName(clean) || getDeletedUsersSet().has(key)) {
    return { csMap, user: null };
  }
  if (csMap.has(key)) {
    return { csMap, user: csMap.get(key) };
  }
  const now = Date.now();
  if (now < (missingUserLookupCache.get(key) || 0)) {
    const fallbackKnown = findKnownOrDisplayNameUser(clean, csMap);
    if (fallbackKnown) {
      csMap.set(fallbackKnown.username.toLowerCase(), fallbackKnown);
      return { csMap, user: fallbackKnown };
    }
    return { csMap, user: null };
  }
  if (singleUserLookupInFlight.has(key)) {
    await singleUserLookupInFlight.get(key);
    const updatedMap = getCloudSyncUsersMap();
    const resolved = updatedMap.get(key) || findKnownOrDisplayNameUser(clean, updatedMap);
    return { csMap: updatedMap, user: resolved || null };
  }
  const lookupPromise = (async () => {
    try {
      const row = await dbFindUserByUsername(clean);
      if (row && row.username) {
        upsertUserInCaches({ id: row.id, username: row.username });
        return row;
      }
      const fallbackKnown = findKnownOrDisplayNameUser(clean, csMap);
      if (fallbackKnown) {
        upsertUserInCaches({ id: fallbackKnown.id || 0, username: fallbackKnown.username });
        return fallbackKnown;
      }
      if (!isSupabaseDegraded()) {
        missingUserLookupCache.set(key, Date.now() + 5_000);
      }
      return null;
    } catch {
      return findKnownOrDisplayNameUser(clean, csMap);
    } finally {
      singleUserLookupInFlight.delete(key);
    }
  })();
  singleUserLookupInFlight.set(key, lookupPromise);
  const foundRow = await lookupPromise;
  const latestMap = getCloudSyncUsersMap();
  if (foundRow && foundRow.username) {
    const foundKey = String(foundRow.username).trim().toLowerCase();
    if (!latestMap.has(foundKey)) {
      latestMap.set(foundKey, {
        id: Number(foundRow.id) || 0,
        username: String(foundRow.username).trim(),
        createdAt: foundRow.created_at || foundRow.createdAt || null,
      });
    }
    return { csMap: latestMap, user: latestMap.get(foundKey) || null };
  }
  return { csMap: latestMap, user: latestMap.get(key) || null };
}

async function getCloudSyncUserAsync(username) {
  if (!username) return null;
  const clean = String(username).trim();
  if (!clean) return null;
  const { user } = await ensureCloudSyncUserInMap(clean);
  return user || null;
}

function getCloudSyncUser(username) {
  if (!username) return null;
  const clean = String(username).trim().toLowerCase();
  if (!clean) return null;
  const csMap = getCloudSyncUsersMap();
  return csMap.get(clean) || null;
}

function touchKnownUser(username, extra = {}) {
  if (!username) return;
  const rawClean = String(username).trim();
  if (!rawClean) return;
  const rawKey = rawClean.toLowerCase();
  const alias = staleUsernameAliases.get(rawKey);
  const clean = alias ? alias.username : rawClean;
  const key = clean.toLowerCase();
  const csMap = getCloudSyncUsersMap();
  if (isAccountHiddenFromDirectory(key)) return;
  if (isTemporaryGuestName(clean) && !csMap.has(key)) return;
  if (cloudSyncUsersLoaded && csMap.size > 0 && !csMap.has(key) && !extra.verified) return;

  const csRecord = csMap.get(key);
  const canonicalName = csRecord ? csRecord.username : clean;
  const prev = knownUsers.get(key) || {
    username: canonicalName,
    lastSeen: Date.now(),
    game: "browsing",
    isPlayingGame: false,
    gameStartedAt: 0,
  };
  prev.username = canonicalName;
  prev.lastSeen = Date.now();
  if (typeof extra.game === "string") prev.game = extra.game;
  if (typeof extra.isPlayingGame === "boolean") prev.isPlayingGame = extra.isPlayingGame;
  if (typeof extra.gameStartedAt === "number") prev.gameStartedAt = extra.gameStartedAt;
  knownUsers.set(key, prev);
}

function getPresenceSnapshot() {
  ensureChatMetaLoaded();
  const csMap = getCloudSyncUsersMap();
  const csById = new Map();
  for (const rec of csMap.values()) {
    const uid = Number(rec?.id) || 0;
    if (uid > 0 && !csById.has(uid)) csById.set(uid, rec);
  }
  const now = Date.now();
  const usersLoaded = Boolean(!USE_SUPABASE_CLOUDSYNC || cloudSyncUsersLoaded);
  const deletedSet = getDeletedUsersSet();

  // Prune stale, deleted, paused/banned, shadowbanned, aliased, or non-CloudSync entries once directory is loaded
  for (const [k] of knownUsers.entries()) {
    if (
      deletedSet.has(k) ||
      isAccountHiddenFromDirectory(k) ||
      staleUsernameAliases.has(k) ||
      (usersLoaded && ((csMap.size > 0 && !csMap.has(k)) || (isTemporaryGuestName(k) && !csMap.has(k))))
    ) {
      knownUsers.delete(k);
    }
  }

  // Ensure every registered CloudSync user is in knownUsers (keeping canonical username)
  for (const [k, csUser] of csMap.entries()) {
    if (deletedSet.has(k) || isAccountHiddenFromDirectory(k) || staleUsernameAliases.has(k)) continue;
    if (!knownUsers.has(k)) {
      knownUsers.set(k, {
        username: csUser.username,
        lastSeen: 0,
        game: "browsing",
        isPlayingGame: false,
        gameStartedAt: 0,
      });
    } else {
      knownUsers.get(k).username = csUser.username;
    }
  }

  const onlineByAccount = new Map();
  const onlineUsernameKeys = new Set();
  const considerOnlineSession = (c, maxAgeMs) => {
    if (!c || now - (c.lastSeen || 0) > maxAgeMs) return;
    const rawClean = String(c.username || "").trim();
    if (!rawClean) return;
    const rawKey = rawClean.toLowerCase();
    if (deletedSet.has(rawKey) || isAccountHiddenFromDirectory(rawKey)) return;

    const alias = staleUsernameAliases.get(rawKey);
    const sessionUserId = Number(c.userId) || 0;
    // Only remap via userId when rawKey is absent from csMap (renamed/stale tab) or already matches that id
    let csRecord = alias ? csMap.get(alias.username.toLowerCase()) || alias : csMap.get(rawKey) || null;
    if (!csRecord && sessionUserId > 0 && csById.has(sessionUserId)) {
      csRecord = csById.get(sessionUserId);
    }
    const key = csRecord ? csRecord.username.toLowerCase() : rawKey;
    if (deletedSet.has(key) || isAccountHiddenFromDirectory(key)) return;
    if (!OWNER_USERNAMES.has(key) && !staffModerators.has(key)) {
      if (
        checkDeviceBanForSignup({
          fingerprint_id: c.fingerprintId || "",
          storage_token: c.storageToken || "",
          ip: c.ip || "",
        }).paused
      ) {
        return;
      }
    }

    const hasVerifiedSession = Boolean(
      c.verifiedUsername && (c.verifiedUsername === rawKey || c.verifiedUsername === key)
    );
    const isNumberedGuest = /^guest_\d{4,5}$/i.test(rawClean);
    if (isTemporaryGuestName(rawClean) && !isNumberedGuest && !csMap.has(key) && !hasVerifiedSession) return;
    if (!isNumberedGuest && usersLoaded && csMap.size > 0 && !csMap.has(key)) {
      const allowDegraded = isSupabaseDegraded() && !isTemporaryGuestName(rawClean);
      if (!hasVerifiedSession && !allowDegraded) {
        return;
      }
    }

    const canonicalName = csRecord ? csRecord.username : rawClean;
    const canonicalKey = canonicalName.toLowerCase();
    const resolvedId = Number(csRecord?.id || sessionUserId || 0);
    const guestDeviceDedup =
      isNumberedGuest && !csRecord
        ? c.ipUaKey
          ? `gipua:${c.ipUaKey}`
          : c.fingerprintId
            ? `gfp:${c.fingerprintId}`
            : c.storageToken
              ? `gst:${c.storageToken}`
              : `name:${canonicalKey}`
        : "";
    const dedupKey = resolvedId > 0 ? `id:${resolvedId}` : guestDeviceDedup || `name:${canonicalKey}`;
    onlineUsernameKeys.add(canonicalKey);
    onlineUsernameKeys.add(rawKey);

    const prof = userProfiles.get(canonicalKey) || userProfiles.get(rawKey) || {};
    const timeoutEntry = getActiveTimeout(canonicalKey) || getActiveTimeout(rawKey);
    const role = getUserChatRole(canonicalName);
    const existing = onlineByAccount.get(dedupKey);
    const cIdle = Boolean(c.isIdle) || prof?.customization?.presenceStatus === "idle";
    const cPlayingGame = !cIdle && Boolean(c.isPlayingGame);
    const incomingMatchesCanonical = rawKey === canonicalKey;
    const existingMatchesCanonical = existing ? existing.username.toLowerCase() === canonicalKey : false;
    // Prefer latest canonical username session, then active (non-idle), playing game, or most recent heartbeat
    const preferIncoming =
      !existing ||
      (incomingMatchesCanonical && !existingMatchesCanonical) ||
      (incomingMatchesCanonical === existingMatchesCanonical &&
        ((Boolean(existing.isIdle) && !cIdle) ||
          (existing.isIdle === cIdle && ((cPlayingGame && !existing.isPlayingGame) || c.lastSeen >= existing.lastSeen))));
    if (preferIncoming) {
      onlineByAccount.set(dedupKey, {
        id: c.id,
        userId: resolvedId || undefined,
        username: canonicalName,
        online: true,
        isGuest: isNumberedGuest && !csRecord,
        isIdle: cIdle,
        page: c.page || "/",
        game: cPlayingGame ? (c.game || "browsing") : "browsing",
        isPlayingGame: cPlayingGame,
        gameStartedAt: cPlayingGame ? (Number(c.gameStartedAt) || 0) : 0,
        listeningTrack: c.listeningTrack || null,
        lastSeen: c.lastSeen,
        bio: prof.bio || "",
        statusText: prof.statusText || "",
        customization: prof.customization || null,
        role,
        clan: typeof getUserClanBadgeServer === "function" ? getUserClanBadgeServer(canonicalKey) : null,
        isGoat: goatUsers.has(canonicalKey),
        isTimedOut: Boolean(timeoutEntry),
        timeoutUntil: timeoutEntry ? timeoutEntry.until : 0,
        createdAt: csRecord?.createdAt || null,
      });
    }
  };

  for (const c of liveClients.values()) {
    if (c.res?.writableEnded || c.res?.destroyed) continue;
    considerOnlineSession(c, LIVE_SSE_PRESENCE_TTL_MS);
  }
  for (const hb of httpHeartbeats.values()) {
    considerOnlineSession(hb, HTTP_HEARTBEAT_PRESENCE_TTL_MS);
  }

  const onlineUsers = Array.from(onlineByAccount.values());
  const offlineUsers = [];
  const seenOfflineKeys = new Set();
  for (const [key, u] of knownUsers.entries()) {
    if (deletedSet.has(key) || isAccountHiddenFromDirectory(key) || staleUsernameAliases.has(key)) continue;
    const csRecord = csMap.get(key);
    if (csRecord?.id > 0 && onlineByAccount.has(`id:${csRecord.id}`)) continue;
    if (onlineUsernameKeys.has(key) || onlineByAccount.has(`name:${key}`)) continue;
    const prof = userProfiles.get(key) || {};
    const canonicalName = csRecord ? csRecord.username : u.username;
    const canonicalKey = canonicalName.toLowerCase();
    if (isAccountHiddenFromDirectory(canonicalKey)) continue;
    if (onlineUsernameKeys.has(canonicalKey) || seenOfflineKeys.has(canonicalKey)) continue;
    seenOfflineKeys.add(canonicalKey);
    const timeoutEntry = getActiveTimeout(canonicalKey);
    offlineUsers.push({
      username: canonicalName,
      online: false,
      game: "",
      isPlayingGame: false,
      gameStartedAt: 0,
      lastSeen: u.lastSeen || 0,
      bio: prof.bio || "",
      statusText: prof.statusText || "",
      customization: prof.customization || null,
      role: getUserChatRole(canonicalName),
      clan: typeof getUserClanBadgeServer === "function" ? getUserClanBadgeServer(canonicalKey) : null,
      isGoat: goatUsers.has(canonicalKey),
      isTimedOut: Boolean(timeoutEntry),
      timeoutUntil: timeoutEntry ? timeoutEntry.until : 0,
      createdAt: csRecord?.createdAt || null,
    });
  }

  // Always include Cookie AI agentic chatbot as online in chat presence
  if (!onlineUsers.some((u) => String(u.username || "").toLowerCase() === AI_BOT_USERNAME)) {
    onlineUsers.unshift({
      id: "ai_cookieai",
      username: AI_BOT_USERNAME,
      online: true,
      isGuest: false,
      isAiBot: true,
      isIdle: false,
      game: "cookie ai",
      isPlayingGame: false,
      gameStartedAt: 0,
      lastSeen: now,
      bio: AI_BOT_BIO,
      statusText: AI_BOT_STATUS,
      customization: AI_BOT_CUSTOMIZATION,
      role: "ai",
      clan: null,
      isGoat: false,
      isTimedOut: false,
      timeoutUntil: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
    });
  }

  const registeredUsers = Array.from(csMap.values())
    .filter((u) => !isAccountHiddenFromDirectory(u.username))
    .map((u) => u.username);
  return {
    snapshotAt: now,
    usersLoaded,
    totalUsersCount: getCloudSyncUsersCountSync(csMap),
    onlineUsers,
    offlineUsers,
    registeredUsers,
    staffMods: getCanonicalStaffMods(csMap),
    ownerUsers: getCanonicalOwnerUsers(csMap),
    goatUsers: getCanonicalGoatUsers(csMap),
    cookieMasterUsers: getActiveCookieMasterUsersList(),
  };
}

function verifyAdmin(req, res, next) {
  const authHeader = req.headers.authorization;
  const bearerKey = authHeader && authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;
  const key = req.headers["x-admin-key"] || bearerKey || req.query.adminKey || (req.body && req.body.adminSecret);
  if (!key || key !== ADMIN_SECRET) {
    return res.status(401).json({ success: false, error: "Unauthorized: Invalid Admin Secret" });
  }
  next();
}

// Action queue so HTTP-heartbeat clients (whose SSE dropped or is firewalled) still receive ALL admin actions & trolls
const pendingClientActions = new Map(); // key (clientId or "u:<userLower>") -> Array<{ payload, expiresAt }>
const PENDING_ACTION_TTL_MS = 2 * 60 * 1000;
const SKIP_QUEUE_TYPES = new Set(["presence-event", "chat-event", "voice-event", "studio-event", "cloudplay-event"]);

function enqueuePendingClientAction(key, payload) {
  if (!key || !payload) return;
  const now = Date.now();
  const list = (pendingClientActions.get(key) || []).filter((e) => e.expiresAt > now);
  list.push({ payload, expiresAt: now + PENDING_ACTION_TTL_MS });
  if (list.length > 15) list.splice(0, list.length - 15);
  pendingClientActions.set(key, list);
}

function drainPendingClientActions(clientId, username) {
  const now = Date.now();
  const out = [];
  const keys = [];
  if (clientId) keys.push(String(clientId));
  const uLow = String(username || "").trim().toLowerCase();
  if (uLow && uLow !== "anonymous") keys.push(`u:${uLow}`);
  for (const k of keys) {
    const list = pendingClientActions.get(k);
    if (!list || !list.length) continue;
    pendingClientActions.delete(k);
    for (const item of list) {
      if (item.expiresAt > now && item.payload) out.push(item.payload);
    }
  }
  return out;
}

const CLUSTER_SYNC_TYPES = new Set([
  "chat",
  "chat-edit",
  "chat-delete",
  "chat-reaction",
  "chat-bulk-delete",
  "presence-event",
  "watchparty-event",
  "watchparty-signal",
  "ads-config:updated",
  "account:banned",
  "session:revoked",
  "clan-event",
  "cloudplay-event",
]);
const CLUSTER_NOTIFY_CHANNEL = "sunshine_cluster_events";

function publishClusterEvent(actionPayload, target = "all") {
  if (!isAivenConfigured || CLUSTER_NODES.length <= 1) return;
  const t = String(actionPayload?.type || "");
  if (!CLUSTER_SYNC_TYPES.has(t)) return;
  try {
    const serialized = JSON.stringify({
      originNode: NODE_INSTANCE_ID,
      target: target || "all",
      payload: actionPayload,
    });
    if (Buffer.byteLength(serialized, "utf8") > 7400) return;
    void aivenDb
      .query("SELECT pg_notify($1, $2)", [CLUSTER_NOTIFY_CHANNEL, serialized])
      .catch(() => {});
  } catch {}
}

let clusterListenerClient = null;
let clusterListenerReconnectTimer = null;

async function startClusterListener() {
  if (!isAivenConfigured || CLUSTER_NODES.length <= 1) return;
  if (clusterListenerClient) {
    try { await clusterListenerClient.end(); } catch {}
    clusterListenerClient = null;
  }
  const client = createClusterListenerClient();
  if (!client) return;
  clusterListenerClient = client;
  const scheduleReconnect = () => {
    clusterSyncConnected = false;
    if (clusterListenerReconnectTimer) return;
    clusterListenerReconnectTimer = setTimeout(() => {
      clusterListenerReconnectTimer = null;
      void startClusterListener();
    }, 5000);
  };
  client.on("error", () => scheduleReconnect());
  client.on("end", () => scheduleReconnect());
  client.on("notification", (msg) => {
    if (msg.channel !== CLUSTER_NOTIFY_CHANNEL || !msg.payload) return;
    try {
      const parsed = JSON.parse(msg.payload);
      if (!parsed || !parsed.payload) return;
      if (parsed.payload.type === "cluster:deploy") {
        if (parsed.originNode !== NODE_INSTANCE_ID) {
          void triggerLocalSelfDeploy(Boolean(parsed.payload.rebuild), String(parsed.payload.by || "cluster"));
        }
        return;
      }
      if (parsed.originNode === NODE_INSTANCE_ID) return;
      broadcastToClients(parsed.payload, parsed.target || "all", { fromCluster: true });
    } catch {}
  });
  try {
    await client.connect();
    await client.query("LISTEN " + CLUSTER_NOTIFY_CHANNEL);
    clusterSyncConnected = true;
    console.log("[cluster] LISTEN/NOTIFY active on node:", NODE_INSTANCE_ID);
  } catch (err) {
    console.warn("[cluster] listener connect retry:", err?.message || err);
    scheduleReconnect();
  }
}

if (isAivenConfigured && CLUSTER_NODES.length > 1) {
  setTimeout(() => void startClusterListener(), 2500);
}

function broadcastToClients(actionPayload, target = "all", options = {}) {
  const { excludeClientId = null, fromCluster = false } = options || {};
  if (!fromCluster) {
    publishClusterEvent(actionPayload, target);
  }
  const payloadStr = `data: ${JSON.stringify(actionPayload)}\n\n`;
  let delivered = 0;
  let targetUserLower = "";
  if (target && target !== "all") {
    targetUserLower = String(target).trim().toLowerCase();
    const matchedLive = liveClients.get(target);
    if (matchedLive?.username && String(matchedLive.username).toLowerCase() !== "anonymous") {
      targetUserLower = String(matchedLive.username).trim().toLowerCase();
    } else if (typeof httpHeartbeats !== "undefined" && httpHeartbeats.has(target)) {
      const hb = httpHeartbeats.get(target);
      if (hb?.username && String(hb.username).toLowerCase() !== "anonymous") {
        targetUserLower = String(hb.username).trim().toLowerCase();
      }
    }
  }
  for (const [id, client] of liveClients.entries()) {
    if (excludeClientId && id === excludeClientId && target === "all") continue;
    const clientUserLower = String(client.username || "").trim().toLowerCase();
    if (
      target === "all" ||
      target === id ||
      (targetUserLower && clientUserLower && clientUserLower !== "anonymous" && clientUserLower === targetUserLower)
    ) {
      try {
        client.res.write(payloadStr);
        delivered++;
      } catch {
        liveClients.delete(id);
      }
    }
  }
  // Also queue actionable admin/troll commands for HTTP-heartbeat clients that lack an active SSE socket
  const payloadType = String(actionPayload?.type || "");
  if (payloadType && !SKIP_QUEUE_TYPES.has(payloadType) && typeof httpHeartbeats !== "undefined") {
    const now = Date.now();
    const sseMatchedIds = new Set();
    for (const [id, c] of liveClients.entries()) {
      if (!c.res?.writableEnded && !c.res?.destroyed) sseMatchedIds.add(id);
    }
    const queuedUsers = new Set();
    for (const [hbId, hb] of httpHeartbeats.entries()) {
      if (!hb || now - (hb.lastSeen || 0) > HTTP_HEARTBEAT_PRESENCE_TTL_MS) continue;
      if (sseMatchedIds.has(hbId)) continue;
      if (excludeClientId && hbId === excludeClientId && target === "all") continue;
      const hbUserLower = String(hb.username || "").trim().toLowerCase();
      if (
        target === "all" ||
        target === hbId ||
        (targetUserLower && hbUserLower && hbUserLower !== "anonymous" && hbUserLower === targetUserLower)
      ) {
        const dedupU = hbUserLower && hbUserLower !== "anonymous" ? hbUserLower : hbId;
        if (!queuedUsers.has(dedupU)) {
          queuedUsers.add(dedupU);
          enqueuePendingClientAction(hbId, actionPayload);
          if (hbUserLower && hbUserLower !== "anonymous") {
            enqueuePendingClientAction(`u:${hbUserLower}`, actionPayload);
          }
          delivered++;
        }
      }
    }
  }
  return delivered;
}

// Keep-alive heartbeat & low-RAM stale state cleanup every 15s
let heartbeatTick = 0;
let lastBroadcastOnlineKey = "";
setInterval(() => {
  try {
    const now = Date.now();
    heartbeatTick++;
    let prunedAny = false;
    for (const [id, client] of liveClients.entries()) {
      if (
        client.res?.writableEnded ||
        client.res?.destroyed ||
        now - (client.lastSeen || 0) > Math.max(LIVE_SSE_PRESENCE_TTL_MS + 60000, 420000)
      ) {
        liveClients.delete(id);
        prunedAny = true;
        continue;
      }
      try {
        client.res.write(": keepalive\n\n");
      } catch {
        liveClients.delete(id);
        prunedAny = true;
      }
    }
    for (const [id, hb] of httpHeartbeats.entries()) {
      if (!hb || now - (hb.lastSeen || 0) > HTTP_HEARTBEAT_PRESENCE_TTL_MS) {
        httpHeartbeats.delete(id);
        prunedAny = true;
      }
    }
    if (liveClients.size > 0 || httpHeartbeats.size > 0 || prunedAny) {
      const snap = getPresenceSnapshot();
      const onlineSig = snap.onlineUsers
        .map((u) => `${u.username.toLowerCase()}:${u.isIdle ? 1 : 0}:${u.game || ""}`)
        .sort()
        .join("|");
      const nextKey = `${onlineSig}::${snap.usersLoaded ? snap.registeredUsers.length : "pending"}`;
      if (prunedAny || nextKey !== lastBroadcastOnlineKey) {
        lastBroadcastOnlineKey = nextKey;
        if (liveClients.size > 0) {
          broadcastToClients({ type: "presence-event", ...snap }, "all");
        }
      }
    }
    if (heartbeatTick % 4 === 0) {
      // Prune disconnected peers from voiceRooms & cap knownUsers
      for (const [roomId, peers] of voiceRooms.entries()) {
        for (const peerId of peers.keys()) {
          if (!liveClients.has(peerId)) peers.delete(peerId);
        }
        if (peers.size === 0) voiceRooms.delete(roomId);
      }
      if (knownUsers.size > 300) {
        for (const [uname, entry] of knownUsers.entries()) {
          const ts = Number(entry?.lastSeen || 0);
          if (ts > 0 && now - ts > 24 * 60 * 60 * 1000) knownUsers.delete(uname);
        }
      }
    }
    if (heartbeatTick % 20 === 0 && sharedCloudSyncDb) {
      try {
        sharedCloudSyncDb.exec("PRAGMA wal_checkpoint(PASSIVE);");
      } catch {}
    }
  } catch (err) {
    console.warn("Keepalive interval warning:", err?.message || err);
  }
}, 15000);

app.post("/api/admin/verify", (req, res) => {
  const authHeader = req.headers.authorization;
  const bearerKey = authHeader && authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;
  const key = String(req.headers["x-admin-key"] || bearerKey || (req.body && req.body.adminSecret) || "").trim();
  if (!key || key !== ADMIN_SECRET) {
    return res.status(401).json({ success: false, error: "Invalid Admin Secret" });
  }
  res.json({ success: true, username: ADMIN_USERNAME });
});

app.get("/api/live/stream", async (req, res) => {
  const [authUser] = await Promise.all([
    getAuthenticatedCloudSyncUser(req, { allowUnmirroredJwt: USE_SUPABASE_CLOUDSYNC }),
    getCloudSyncUsersMapAsync().catch(() => null),
  ]);
  if (req.destroyed || req.socket?.destroyed) return;

  if (authUser) {
    upsertUserInCaches({ id: authUser.id, username: authUser.username });
  }
  const clientId = (req.query.id || Math.random().toString(36).substring(2, 10)).toString();
  const instanceId = String(req.query.instance || "").trim().slice(0, 64);
  const streamDevSig = extractDeviceSigFromReqSync(req);
  const requestedGuest = String(req.query.user || "").trim();
  const username = authUser
    ? authUser.username
    : resolveLockedGuestIdentity(req, res, {
        fingerprintId: streamDevSig.fingerprint_id,
        storageToken: streamDevSig.storage_token,
        requestedGuestName: requestedGuest,
      });

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  if (typeof res.flushHeaders === "function") {
    res.flushHeaders();
  }

  const page = (req.query.page || "/").toString().slice(0, 200);
  const game = (req.query.game || "Browsing").toString().slice(0, 120);
  const ip = (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "127.0.0.1")
    .toString()
    .replace(/^::ffff:/, "");

  const streamIpUaKey = computeGuestIpUaKey(req);
  // Evict excess duplicate SSE tabs from the same guest/device (max 2 concurrent SSE tabs per guest)
  if (!authUser) {
    const sameGuestTabs = [];
    for (const existing of liveClients.values()) {
      if (existing.verifiedUsername) continue;
      if (
        existing.username === username ||
        (streamIpUaKey && existing.ipUaKey === streamIpUaKey)
      ) {
        sameGuestTabs.push(existing);
      }
    }
    if (sameGuestTabs.length >= 2) {
      sameGuestTabs.sort((a, b) => (a.connectedAt || 0) - (b.connectedAt || 0));
      const toEvict = sameGuestTabs.slice(0, sameGuestTabs.length - 1);
      for (const old of toEvict) {
        liveClients.delete(old.id);
        try { old.res?.end?.(); } catch {}
      }
    }
  }

  const clientRecord = {
    res,
    id: clientId,
    instanceId,
    userId: authUser ? Number(authUser.id) || 0 : 0,
    username,
    verifiedUsername: authUser ? authUser.username.toLowerCase() : null,
    ip,
    ipUaKey: streamIpUaKey,
    fingerprintId: streamDevSig.fingerprint_id,
    storageToken: streamDevSig.storage_token,
    page,
    game,
    isPlayingGame: false,
    isIdle: req.query.idle === "1" || req.query.idle === "true",
    gameStartedAt: 0,
    connectedAt: Date.now(),
    lastSeen: Date.now(),
    lastActiveAt: Date.now(),
  };

  liveClients.set(clientId, clientRecord);
  touchKnownUser(username, {
    game,
    isPlayingGame: false,
    gameStartedAt: 0,
    verified: Boolean(authUser),
  });

  const cleanupSseClient = () => {
    if (liveClients.get(clientId) === clientRecord) {
      liveClients.delete(clientId);
      // Keep a short reconnect grace entry in httpHeartbeats so brief SSE drops,
      // Fly.io proxy recycles, and mobile Safari background/wake never cause join/leave flicker.
      const now = Date.now();
      const activeHb = httpHeartbeats.get(clientId);
      const graceLastSeen = Math.max(
        activeHb?.lastSeen || 0,
        now - Math.max(0, HTTP_HEARTBEAT_PRESENCE_TTL_MS - SSE_DISCONNECT_GRACE_MS)
      );
      httpHeartbeats.set(clientId, {
        id: String(clientId),
        instanceId: clientRecord.instanceId || activeHb?.instanceId || "",
        userId: clientRecord.userId || activeHb?.userId || 0,
        username: clientRecord.username,
        verifiedUsername: clientRecord.verifiedUsername,
        page: clientRecord.page || "/",
        game: clientRecord.game || "browsing",
        isPlayingGame: false,
        gameStartedAt: 0,
        isIdle: true,
        lastSeen: graceLastSeen,
        ip: clientRecord.ip || activeHb?.ip || "",
        fingerprintId: clientRecord.fingerprintId || activeHb?.fingerprintId || "",
        storageToken: clientRecord.storageToken || activeHb?.storageToken || "",
      });
      touchKnownUser(clientRecord.username, {
        isPlayingGame: false,
        gameStartedAt: 0,
        verified: Boolean(clientRecord.verifiedUsername),
      });
    }
  };

  req.on("error", cleanupSseClient);
  res.on("error", cleanupSseClient);
  req.on("close", cleanupSseClient);

  // Initial handshake (includes server-locked guest username so the client stays synced)
  res.write(`data: ${JSON.stringify({ type: "connected", clientId, username, isGuest: !authUser })}\n\n`);
  const snap = getPresenceSnapshot();
  const onlineSig = snap.onlineUsers
    .map((u) => `${u.username.toLowerCase()}:${u.isIdle ? 1 : 0}:${u.game || ""}`)
    .sort()
    .join("|");
  const nextKey = `${onlineSig}::${snap.usersLoaded ? snap.registeredUsers.length : "pending"}`;
  if (nextKey !== lastBroadcastOnlineKey) {
    lastBroadcastOnlineKey = nextKey;
    broadcastToClients({ type: "presence-event", ...snap }, "all");
  }
});

function sanitizeListeningTrack(raw) {
  if (!raw || typeof raw !== "object") return null;
  const title = String(raw.title || "").trim().slice(0, 120);
  const artist = String(raw.artist || "").trim().slice(0, 80);
  if (!title) return null;
  const artwork = typeof raw.artwork === "string" && /^https?:\/\//i.test(raw.artwork) ? raw.artwork.slice(0, 300) : "";
  return { title, artist: artist || "unknown artist", artwork };
}

app.post("/api/live/heartbeat", async (req, res) => {
  const [authUser] = await Promise.all([
    getAuthenticatedCloudSyncUser(req, { allowUnmirroredJwt: USE_SUPABASE_CLOUDSYNC }).catch(() => null),
    USE_SUPABASE_CLOUDSYNC && !cloudSyncUsersLoaded
      ? getCloudSyncUsersMapAsync().catch(() => null)
      : Promise.resolve(null),
  ]);
  const { clientId, instanceId, username, page, game, isPlayingGame, gameStartedAt, idle, listeningTrack } = req.body || {};
  const cleanListening = listeningTrack !== undefined ? sanitizeListeningTrack(listeningTrack) : undefined;
  const hbDevSig = extractDeviceSigFromReqSync(req);
  const hbFp = String(req.body?.fingerprint_id || hbDevSig.fingerprint_id || "").trim().slice(0, 120);
  const hbSt = String(req.body?.storage_token || hbDevSig.storage_token || "").trim().slice(0, 120);
  if (clientId && liveClients.has(clientId)) {
    const existingClient = liveClients.get(clientId);
    if (hbFp) existingClient.fingerprintId = hbFp;
    if (hbSt) existingClient.storageToken = hbSt;
  }
  const now = Date.now();
  const cleanInstance = String(instanceId || "").trim().slice(0, 64);
  const rawUser = String(username || "").trim();
  const effectiveUser = authUser
    ? authUser.username
    : resolveLockedGuestIdentity(req, res, {
        fingerprintId: hbFp,
        storageToken: hbSt,
        requestedGuestName: rawUser,
      });
  const verifiedLower = authUser ? authUser.username.toLowerCase() : null;
  const authUserId = authUser ? Number(authUser.id) || 0 : 0;
  if (authUser) {
    upsertUserInCaches({ id: authUser.id, username: authUser.username });
  }
  let changed = false;

  if (clientId && liveClients.has(clientId)) {
    const client = liveClients.get(clientId);
    if (cleanInstance) client.instanceId = cleanInstance;
    if (authUserId > 0) client.userId = authUserId;
    if (verifiedLower && client.verifiedUsername !== verifiedLower) {
      client.verifiedUsername = verifiedLower;
      changed = true;
    } else if (!authUser && isTemporaryGuestName(rawUser) && client.verifiedUsername) {
      client.verifiedUsername = null;
      client.userId = 0;
      changed = true;
    }
    if (effectiveUser && client.username !== effectiveUser) {
      client.username = effectiveUser;
      changed = true;
    }
    if (page) client.page = page;
    if (typeof game === "string" && client.game !== game) {
      client.game = game;
      changed = true;
    }
    if (typeof isPlayingGame === "boolean") {
      if (client.isPlayingGame !== isPlayingGame) changed = true;
      client.isPlayingGame = isPlayingGame;
    }
    if (typeof gameStartedAt === "number") {
      client.gameStartedAt = gameStartedAt;
    }
    if (cleanListening !== undefined) {
      const prevSig = client.listeningTrack ? `${client.listeningTrack.title}|${client.listeningTrack.artist}` : "";
      const nextSig = cleanListening ? `${cleanListening.title}|${cleanListening.artist}` : "";
      if (prevSig !== nextSig) changed = true;
      client.listeningTrack = cleanListening;
    }
    if (typeof idle === "boolean" && client.isIdle !== idle) {
      client.isIdle = idle;
      changed = true;
    }
    if (!idle) {
      client.lastActiveAt = now;
    }
    if (now - (client.lastSeen || 0) > LIVE_SSE_PRESENCE_TTL_MS - 15000) {
      changed = true;
    }
    client.lastSeen = now;
    touchKnownUser(client.username, {
      game: client.game,
      isPlayingGame: client.isPlayingGame,
      gameStartedAt: client.gameStartedAt,
      verified: Boolean(client.verifiedUsername),
    });
  } else if (effectiveUser) {
    touchKnownUser(effectiveUser, {
      game: game || "browsing",
      isPlayingGame: Boolean(isPlayingGame),
      gameStartedAt: Number(gameStartedAt) || 0,
      verified: Boolean(verifiedLower),
    });
    changed = true;
  }

  if (clientId && effectiveUser) {
    const prevHb = httpHeartbeats.get(clientId);
    const prevListenSig = prevHb?.listeningTrack ? `${prevHb.listeningTrack.title}|${prevHb.listeningTrack.artist}` : "";
    const resolvedListening = cleanListening !== undefined ? cleanListening : (prevHb?.listeningTrack || null);
    const nextListenSig = resolvedListening ? `${resolvedListening.title}|${resolvedListening.artist}` : "";
    if (
      !prevHb ||
      prevHb.username !== effectiveUser ||
      prevHb.isIdle !== Boolean(idle) ||
      prevHb.game !== (typeof game === "string" ? game : "browsing") ||
      prevListenSig !== nextListenSig
    ) {
      changed = true;
    }
    const hbIp = getClientIpSimple(req) || prevHb?.ip || "";
    httpHeartbeats.set(clientId, {
      id: String(clientId),
      instanceId: cleanInstance || prevHb?.instanceId || "",
      userId: authUserId || (isTemporaryGuestName(rawUser) ? 0 : prevHb?.userId || 0),
      username: effectiveUser,
      verifiedUsername: verifiedLower,
      page: typeof page === "string" ? page.slice(0, 200) : "/",
      game: typeof game === "string" ? game.slice(0, 120) : "browsing",
      isPlayingGame: Boolean(isPlayingGame),
      gameStartedAt: Number(gameStartedAt) || 0,
      listeningTrack: resolvedListening,
      isIdle: Boolean(idle),
      lastSeen: now,
      ip: hbIp,
      ipUaKey: computeGuestIpUaKey(req) || prevHb?.ipUaKey || "",
      fingerprintId: hbFp || prevHb?.fingerprintId || "",
      storageToken: hbSt || prevHb?.storageToken || "",
    });
  }

  if (changed) {
    const snap = getPresenceSnapshot();
    const onlineSig = snap.onlineUsers
      .map((u) => `${u.username.toLowerCase()}:${u.isIdle ? 1 : 0}:${u.game || ""}:${u.listeningTrack?.title || ""}`)
      .sort()
      .join("|");
    const nextKey = `${onlineSig}::${snap.usersLoaded ? snap.registeredUsers.length : "pending"}`;
    if (nextKey !== lastBroadcastOnlineKey) {
      lastBroadcastOnlineKey = nextKey;
      broadcastToClients({ type: "presence-event", ...snap }, "all");
    }
  }
  const actions = drainPendingClientActions(clientId, effectiveUser);
  res.json({ success: true, guestUsername: authUser ? null : effectiveUser, actions });
});

// Auto-kick idle SSE clients so forgotten background tabs don't keep Fly.io machines from suspending
const SERVER_IDLE_KICK_MS = Math.max(
  30 * 1000,
  Number(process.env.IDLE_KICK_MS) || 2 * 60 * 1000
);

function isClientInVoiceRoomServer(clientId, usernameLower) {
  if (typeof voiceRooms === "undefined") return false;
  for (const peers of voiceRooms.values()) {
    for (const [peerKey, peer] of peers.entries()) {
      if (
        peerKey === clientId ||
        (usernameLower && String(peer?.username || "").trim().toLowerCase() === usernameLower)
      ) {
        return true;
      }
    }
  }
  return false;
}

const idleKickReaperTimer = setInterval(() => {
  const now = Date.now();
  let prunedAny = false;
  // Only clean up genuinely stale HTTP heartbeats (5m+) and already-destroyed sockets; never kick idle users
  for (const [cid, hb] of Array.from(httpHeartbeats.entries())) {
    if (!hb) continue;
    if (now - Number(hb.lastSeen || 0) >= 5 * 60 * 1000) {
      httpHeartbeats.delete(cid);
      prunedAny = true;
    }
  }
  for (const conn of Array.from(connections)) {
    if (!conn || conn.destroyed) {
      connections.delete(conn);
    }
  }
  if (prunedAny) {
    broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");
  }
}, 60 * 1000);
if (typeof idleKickReaperTimer.unref === "function") {
  idleKickReaperTimer.unref();
}

app.post("/api/live/offline", (req, res) => {
  try {
    let body = req.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        body = {};
      }
    }
    const clientId = String(body?.clientId || req.query?.id || "").trim();
    const instanceId = String(body?.instanceId || req.query?.instance || "").trim();
    if (clientId) {
      let hadAny = false;
      const rec = liveClients.get(clientId);
      const hbRec = httpHeartbeats.get(clientId);
      const recMatches = !instanceId || !rec?.instanceId || rec.instanceId === instanceId;
      const hbMatches = !instanceId || !hbRec?.instanceId || hbRec.instanceId === instanceId;
      if (rec && recMatches) {
        if (rec.username) {
          touchKnownUser(rec.username, {
            isPlayingGame: false,
            gameStartedAt: 0,
            verified: Boolean(rec.verifiedUsername),
          });
        }
        liveClients.delete(clientId);
        // Short reload grace window so a normal page refresh doesn't flicker leave/join
        const reloadLastSeen = Date.now() - Math.max(0, HTTP_HEARTBEAT_PRESENCE_TTL_MS - PAGE_RELOAD_GRACE_MS);
        httpHeartbeats.set(clientId, {
          id: String(clientId),
          instanceId: rec.instanceId || "",
          userId: rec.userId || 0,
          username: rec.username,
          verifiedUsername: rec.verifiedUsername,
          page: rec.page || "/",
          game: "browsing",
          isPlayingGame: false,
          gameStartedAt: 0,
          isIdle: true,
          lastSeen: reloadLastSeen,
          ip: rec.ip || "",
          fingerprintId: rec.fingerprintId || "",
          storageToken: rec.storageToken || "",
        });
      } else if (hbRec && hbMatches) {
        hbRec.lastSeen = Math.min(
          hbRec.lastSeen || Date.now(),
          Date.now() - Math.max(0, HTTP_HEARTBEAT_PRESENCE_TTL_MS - PAGE_RELOAD_GRACE_MS)
        );
      }
    }
  } catch {}
  res.json({ success: true });
});

app.get("/api/admin/clients", verifyAdmin, (_req, res) => {
  const now = Date.now();
  const byId = new Map();
  for (const hb of httpHeartbeats.values()) {
    if (!hb || now - (hb.lastSeen || 0) > HTTP_HEARTBEAT_PRESENCE_TTL_MS) continue;
    byId.set(hb.id, {
      id: hb.id,
      username: hb.username,
      ip: hb.ip || "unknown",
      page: hb.page,
      game: hb.game,
      connectedAt: hb.lastSeen,
      lastSeen: hb.lastSeen,
      isSse: false,
    });
  }
  for (const c of liveClients.values()) {
    if (c.res?.writableEnded || c.res?.destroyed) continue;
    byId.set(c.id, {
      id: c.id,
      username: c.username,
      ip: c.ip,
      page: c.page,
      game: c.game,
      connectedAt: c.connectedAt,
      lastSeen: c.lastSeen,
      isSse: true,
    });
  }

  // Deduplicate multiple tabs/stale heartbeats belonging to the same logged-in username
  // (prefer live SSE over http-heartbeat, then most recent lastSeen).
  const deduped = new Map();
  for (const rec of byId.values()) {
    const uname = String(rec.username || "").trim();
    const uKey = uname && uname.toLowerCase() !== "anonymous" ? `u:${uname.toLowerCase()}` : `id:${rec.id}`;
    const existing = deduped.get(uKey);
    if (!existing) {
      deduped.set(uKey, { ...rec, sessions: 1 });
      continue;
    }
    const preferNew =
      (rec.isSse && !existing.isSse) ||
      (rec.isSse === existing.isSse && (rec.lastSeen || 0) > (existing.lastSeen || 0));
    const winner = preferNew ? rec : existing;
    deduped.set(uKey, {
      ...winner,
      sessions: (existing.sessions || 1) + 1,
    });
  }

  const clients = Array.from(deduped.values()).map(({ isSse: _isSse, ...rest }) => rest);
  res.json({ success: true, count: clients.length, clients });
});

// --- Blockability Remote Prank Clients (SSE) ---
const blockabilityClients = new Map();

function broadcastToBlockabilityClients(actionPayload, target = "all") {
  const payloadStr = `data: ${JSON.stringify(actionPayload)}\n\n`;
  let delivered = 0;
  const targetStr = String(target || "all").trim();
  const isSiteTarget = targetStr.toLowerCase().startsWith("site:");
  const targetSiteLower = isSiteTarget ? targetStr.slice(5).trim().toLowerCase() : "";

  for (const [id, client] of blockabilityClients.entries()) {
    if (client.res?.writableEnded || client.res?.destroyed) {
      blockabilityClients.delete(id);
      continue;
    }
    const clientSiteLower = String(client.site || "").trim().toLowerCase();
    if (
      targetStr === "all" ||
      targetStr === "blockability" ||
      targetStr === id ||
      (isSiteTarget && targetSiteLower && clientSiteLower === targetSiteLower)
    ) {
      try {
        client.res.write(payloadStr);
        delivered++;
      } catch {
        blockabilityClients.delete(id);
      }
    }
  }
  return delivered;
}

setInterval(() => {
  const now = Date.now();
  for (const [id, client] of blockabilityClients.entries()) {
    if (client.res?.writableEnded || client.res?.destroyed || now - (client.lastSeen || 0) > 420000) {
      blockabilityClients.delete(id);
      continue;
    }
    try {
      client.res.write(": ping\n\n");
      client.lastSeen = now;
    } catch {
      blockabilityClients.delete(id);
    }
  }
}, 20000);

app.options("/api/blockability/live", (_req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.status(204).end();
});

app.get("/api/blockability/live", (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  if (typeof res.flushHeaders === "function") res.flushHeaders();

  const clientId =
    String(req.query.clientId || "").trim().slice(0, 80) ||
    `blk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const site = String(req.query.site || "unknown").trim().slice(0, 120);
  const name = String(req.query.name || site || "unknown").trim().slice(0, 120);
  const url = String(req.query.url || "").trim().slice(0, 300);
  const title = String(req.query.title || "").trim().slice(0, 140);
  const ip = (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "127.0.0.1")
    .toString()
    .replace(/^::ffff:/, "");

  const record = {
    res,
    id: clientId,
    name,
    site,
    url,
    title,
    ip,
    connectedAt: Date.now(),
    lastSeen: Date.now(),
  };

  blockabilityClients.set(clientId, record);

  const cleanup = () => {
    if (blockabilityClients.get(clientId) === record) {
      blockabilityClients.delete(clientId);
    }
  };
  req.on("error", cleanup);
  res.on("error", cleanup);
  req.on("close", cleanup);

  res.write(`data: ${JSON.stringify({ type: "connected", clientId, site })}\n\n`);
});

app.get("/api/admin/blockability/clients", verifyAdmin, (_req, res) => {
  const clients = [];
  for (const [id, c] of blockabilityClients.entries()) {
    if (c.res?.writableEnded || c.res?.destroyed) {
      blockabilityClients.delete(id);
      continue;
    }
    clients.push({
      id: c.id,
      name: c.name || c.site,
      site: c.site,
      url: c.url,
      title: c.title,
      ip: c.ip,
      connectedAt: c.connectedAt,
      lastSeen: c.lastSeen,
    });
  }
  res.json({ success: true, count: clients.length, clients });
});

app.post("/api/admin/blockability/trigger", verifyAdmin, (req, res) => {
  const { target = "all", action, data } = req.body || {};
  if (!action) {
    return res.status(400).json({ success: false, error: "Action is required" });
  }
  const payload = {
    type: "admin-chaos",
    action,
    data: data || {},
    from: ADMIN_USERNAME,
    timestamp: Date.now(),
  };
  const count = broadcastToBlockabilityClients(payload, target);
  res.json({ success: true, count, target, action });
});

app.post("/api/admin/trigger", verifyAdmin, (req, res) => {
  const { target = "all", action, data, adminClientId = null, includeBlockability = false } = req.body || {};
  if (!action) {
    return res.status(400).json({ success: false, error: "Action is required" });
  }

  const payload = {
    type: "admin-chaos",
    action,
    data: data || {},
    from: ADMIN_USERNAME,
    timestamp: Date.now(),
  };

  if (target === "blockability" || String(target).startsWith("site:") || String(target).startsWith("blk_")) {
    const blkCount = broadcastToBlockabilityClients(payload, target);
    return res.json({ success: true, count: blkCount, blockabilityCount: blkCount, target, action });
  }

  const excludeId =
    target === "all" && action !== "killswitch" && action !== "clear-effects"
      ? adminClientId
      : null;
  const mainCount = broadcastToClients(payload, target, { excludeClientId: excludeId });
  const blkCount = includeBlockability || target === "all+blockability"
    ? broadcastToBlockabilityClients(payload, "all")
    : 0;
  const count = mainCount + blkCount;
  if (target && target !== "all" && target !== "all+blockability") {
    const clientMatch = liveClients.get(target) || httpHeartbeats.get(target);
    const targetName = String(clientMatch?.username || "").trim();
    if (targetName && targetName.toLowerCase() !== "anonymous") {
      recordStaffAction({
        action: `admin_${String(action).trim().slice(0, 32)}`,
        actor: { username: ADMIN_USERNAME, role: "owner" },
        targetUsername: targetName,
        details: data?.message
          ? String(data.message).slice(0, 120)
          : data?.sound
          ? `sound: ${String(data.sound).slice(0, 80)}`
          : `admin effect (${count} session)`,
      });
    }
  }
  res.json({ success: true, count, mainCount, blockabilityCount: blkCount, target, action });
});

function getPendingCoinGrantsObj() {
  const raw = kvGetJson("pending_coin_grants_v1", {});
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
}

function savePendingCoinGrantsObj(obj) {
  kvSetJson("pending_coin_grants_v1", obj);
}

const SERVER_COIN_MULTIPLIERS = {
  k: 1e3,
  m: 1e6,
  b: 1e9,
  t: 1e12,
  qa: 1e15,
  qd: 1e15,
  qi: 1e18,
  qn: 1e18,
  sx: 1e21,
  sp: 1e24,
  oc: 1e27,
  no: 1e30,
  dc: 1e33,
};

function parseCoinAmountServer(raw) {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw >= 1 ? Math.min(1e33, Math.floor(raw)) : 0;
  }
  const cleaned = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[,_\s]+/g, "");
  if (!cleaned) return 0;
  const match = cleaned.match(/^(\d+(?:\.\d+)?)\s*(dc|no|oc|sp|sx|qi|qn|qa|qd|t|b|m|k)?$/);
  let val = 0;
  if (match) {
    const base = Number(match[1]);
    const mult = match[2] ? SERVER_COIN_MULTIPLIERS[match[2]] || 1 : 1;
    val = base * mult;
  } else {
    val = Number(cleaned);
  }
  if (!Number.isFinite(val) || val < 1) return 0;
  return Math.min(1e33, Math.floor(val));
}

function getClanByChannelServer(ch) {
  if (typeof ch !== "string" || !ch.startsWith("clan:") || typeof cookieClans === "undefined") {
    return null;
  }
  const rawId = ch.slice(5).trim();
  if (!rawId) return null;
  return cookieClans.get(rawId) || cookieClans.get(rawId.toLowerCase()) || null;
}

function deliverCoinGrant({
  username = "",
  targetClientId = "",
  amount = 0,
  from = "admin",
  reason = "",
}) {
  const cleanAmount = Math.max(1, parseCoinAmountServer(amount));
  const grantId = `grant_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const cleanFrom = String(from || "admin").trim().slice(0, 40);
  const cleanReason = String(reason || "").trim().slice(0, 120);
  const cleanUser = String(username || "").trim().replace(/^@/, "");
  const userKey = cleanUser.toLowerCase();

  const payload = {
    type: "cookie-coins:grant",
    grantId,
    amount: cleanAmount,
    from: cleanFrom,
    reason: cleanReason || `gift from @${cleanFrom}`,
    targetUsername: cleanUser || undefined,
    timestamp: Date.now(),
  };

  if (!userKey && targetClientId === "all") {
    const delivered = broadcastToClients(payload, "all");
    return { grantId, amount: cleanAmount, delivered, queued: false };
  }

  let delivered = 0;
  if (targetClientId && targetClientId !== "all") {
    delivered += broadcastToClients(payload, targetClientId);
  }
  if (userKey) {
    // Always queue in pending_coin_grants_v1 so grants are never lost on stale/half-closed SSE sockets;
    // live clients deduplicate by grantId in localStorage and acknowledge immediately upon receipt.
    const map = getPendingCoinGrantsObj();
    const existing = Array.isArray(map[userKey]) ? map[userKey] : [];
    existing.push({
      grantId,
      amount: cleanAmount,
      from: cleanFrom,
      reason: payload.reason,
      createdAt: Date.now(),
    });
    map[userKey] = existing.slice(-40);
    savePendingCoinGrantsObj(map);

    for (const [cid, c] of liveClients.entries()) {
      if (cid === targetClientId) continue;
      const cu = String(c?.verifiedUsername || c?.username || "").trim().toLowerCase();
      if (cu === userKey) {
        delivered += broadcastToClients(payload, cid);
      }
    }
    return { grantId, amount: cleanAmount, delivered, queued: delivered === 0 };
  }
  return { grantId, amount: cleanAmount, delivered, queued: false };
}

const DEFAULT_ECONOMY_CONFIG = {
  shopPrices: {
    "vine-boom": 20,
    "metal-pipe": 25,
    "fbi-open-up": 35,
    "airhorn": 30,
    "emotional-damage": 25,
    "fart-reverb": 20,
    "barrel-roll": 40,
    "earthquake": 50,
    "flip-screen": 60,
    "disco-rave": 70,
    "dvd-bounce": 75,
    "matrix-rain": 65,
    "fake-bsod": 95,
    "custom-tts": 55,
  },
  adFreePrices: {
    "ad-free-2d": 5000,
    "ad-free-7d": 14000,
    "ad-free-30d": 45000,
  },
  cookieMaster: {
    coinPrice: 5000,
    priceMonthly: 2,
    dailyCoins: 1000,
    durationDays: 30,
  },
  shopSalePercent: 0,
  updatedAt: 0,
};

function sanitizeIntPrice(val, fallback, min = 0, max = 10000000) {
  const n = Math.floor(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizeEconomyConfig(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const shopPrices = {};
  for (const [id, defVal] of Object.entries(DEFAULT_ECONOMY_CONFIG.shopPrices)) {
    shopPrices[id] = sanitizeIntPrice(src?.shopPrices?.[id], defVal, 0, 1000000);
  }
  const adFreePrices = {};
  for (const [id, defVal] of Object.entries(DEFAULT_ECONOMY_CONFIG.adFreePrices)) {
    adFreePrices[id] = sanitizeIntPrice(src?.adFreePrices?.[id], defVal, 0, 10000000);
  }
  const cmSrc = src?.cookieMaster && typeof src.cookieMaster === "object" ? src.cookieMaster : {};
  const rawMonthly = Number(cmSrc.priceMonthly);
  const priceMonthly =
    Number.isFinite(rawMonthly) && rawMonthly >= 0 && rawMonthly <= 999
      ? Math.round(rawMonthly * 100) / 100
      : DEFAULT_ECONOMY_CONFIG.cookieMaster.priceMonthly;
  const cookieMaster = {
    coinPrice: sanitizeIntPrice(cmSrc.coinPrice, DEFAULT_ECONOMY_CONFIG.cookieMaster.coinPrice, 0, 10000000),
    priceMonthly,
    dailyCoins: sanitizeIntPrice(cmSrc.dailyCoins, DEFAULT_ECONOMY_CONFIG.cookieMaster.dailyCoins, 0, 1000000),
    durationDays: sanitizeIntPrice(cmSrc.durationDays, DEFAULT_ECONOMY_CONFIG.cookieMaster.durationDays, 1, 3650),
  };
  const shopSalePercent = sanitizeIntPrice(src?.shopSalePercent, 0, 0, 90);
  return {
    shopPrices,
    adFreePrices,
    cookieMaster,
    shopSalePercent,
    updatedAt: Number(src?.updatedAt) || 0,
  };
}

function getEconomyConfig() {
  const saved = kvGetJson(ECONOMY_CONFIG_KV_KEY, null);
  return sanitizeEconomyConfig(saved);
}

function saveEconomyConfig(next) {
  const clean = sanitizeEconomyConfig({ ...next, updatedAt: Date.now() });
  kvSetJson(ECONOMY_CONFIG_KV_KEY, clean);
  return clean;
}

app.get("/api/economy/config", async (_req, res) => {
  await ensureChatMetaReadyAsync();
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.json({ success: true, config: getEconomyConfig() });
});

app.get("/api/admin/economy", verifyAdmin, async (_req, res) => {
  await ensureChatMetaReadyAsync();
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.json({
    success: true,
    config: getEconomyConfig(),
    defaults: DEFAULT_ECONOMY_CONFIG,
  });
});

app.post("/api/admin/economy", verifyAdmin, async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    let next;
    if (body.reset === true) {
      next = saveEconomyConfig(DEFAULT_ECONOMY_CONFIG);
    } else {
      const cur = getEconomyConfig();
      next = saveEconomyConfig({
        shopPrices: { ...cur.shopPrices, ...(body.shopPrices || {}) },
        adFreePrices: { ...cur.adFreePrices, ...(body.adFreePrices || {}) },
        cookieMaster: { ...cur.cookieMaster, ...(body.cookieMaster || {}) },
        shopSalePercent:
          body.shopSalePercent !== undefined ? body.shopSalePercent : cur.shopSalePercent,
      });
    }
    recordStaffAction({
      action: "admin_update_economy",
      actor: { username: ADMIN_USERNAME, role: "owner" },
      targetUsername: "system",
      details: body.reset
        ? "reset shop & cookie master pricing to defaults"
        : `updated pricing (cm: ${next.cookieMaster.coinPrice}c / $${next.cookieMaster.priceMonthly}, sale: ${next.shopSalePercent}%)`,
    });
    broadcastToClients({ type: "economy-config:updated", config: next }, "all");
    res.json({ success: true, config: next });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to update economy config" });
  }
});

app.post("/api/admin/cookie-master", verifyAdmin, async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const action = String(req.body?.action || "grant").trim().toLowerCase();
    const rawUsername = String(req.body?.username || "").trim().replace(/^@/, "");
    if (!rawUsername) {
      return res.status(400).json({ success: false, error: "Username is required" });
    }
    const userLower = rawUsername.toLowerCase();
    const now = Date.now();

    if (action === "revoke") {
      const existing = await findActiveStripeSubscription({ username: rawUsername }).catch(() => null);
      if (existing) {
        await persistStripeSubscriptionRecord({
          ...existing,
          status: "cancelled",
          expiresAt: now - 1000,
          cancelledAt: new Date(now).toISOString(),
          verifiedAt: now,
        });
      }
      for (const [, client] of liveClients.entries()) {
        if ((client.username || "").toLowerCase() === userLower) {
          try {
            client.res.write(`data: ${JSON.stringify({ type: "cookie-master:revoke", from: ADMIN_USERNAME })}\n\n`);
          } catch {}
        }
      }
      recordStaffAction({
        action: "admin_revoke_cookie_master",
        actor: { username: ADMIN_USERNAME, role: "owner" },
        targetUsername: rawUsername,
        details: `revoked cookie master from @${rawUsername}`,
      });
      return res.json({ success: true, action: "revoke", username: rawUsername });
    }

    const days = Math.max(1, Math.min(36500, Math.floor(Number(req.body?.days) || 30)));
    const durationMs = days * 24 * 60 * 60 * 1000;
    const existing = await findActiveStripeSubscription({ username: rawUsername }).catch(() => null);
    const baseExpiry = existing && existing.expiresAt > now ? existing.expiresAt : now;
    const nextExpiresAt = baseExpiry + durationMs;
    const subId = `admin_cm_${now}_${Math.random().toString(36).slice(2, 8)}`;

    await persistStripeSubscriptionRecord({
      subscriptionId: subId,
      checkoutSessionId: subId,
      invoiceId: subId,
      customerId: `admin_${userLower}`,
      emailLower: "",
      userNameLower: userLower,
      customUsernameLower: userLower,
      claimedUsernameLower: userLower,
      priceId: `admin_${days}d`,
      productId: "cookie_master_admin",
      tierName: "Cookie Master (Admin Grant)",
      status: "active",
      managedPayments: false,
      customerPortalUrl: "",
      amount: 0,
      verifiedAt: now,
      expiresAt: nextExpiresAt,
      cancelledAt: null,
    });

    let deliveredOnline = 0;
    for (const [, client] of liveClients.entries()) {
      if ((client.username || "").toLowerCase() === userLower) {
        try {
          client.res.write(
            `data: ${JSON.stringify({
              type: "cookie-master:grant",
              from: ADMIN_USERNAME,
              subscriptionId: subId,
              expiresAt: nextExpiresAt,
              days,
            })}\n\n`,
          );
          deliveredOnline++;
        } catch {}
      }
    }

    recordStaffAction({
      action: "admin_grant_cookie_master",
      actor: { username: ADMIN_USERNAME, role: "owner" },
      targetUsername: rawUsername,
      details: `granted ${days} day(s) of cookie master to @${rawUsername}`,
    });

    res.json({
      success: true,
      action: "grant",
      username: rawUsername,
      days,
      expiresAt: nextExpiresAt,
      deliveredOnline,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to update Cookie Master" });
  }
});

app.post("/api/admin/announce", verifyAdmin, (req, res) => {
  try {
    const action = String(req.body?.action || "toast").trim().toLowerCase();
    const target = String(req.body?.target || "all").trim();
    if (action === "reload") {
      const delivered = broadcastToClients(
        { type: "admin:reload", from: ADMIN_USERNAME, timestamp: Date.now() },
        target,
      );
      recordStaffAction({
        action: "admin_force_reload",
        actor: { username: ADMIN_USERNAME, role: "owner" },
        targetUsername: target,
        details: `triggered remote reload for ${target} (${delivered} client(s))`,
      });
      return res.json({ success: true, delivered, action: "reload" });
    }
    if (action === "open-url") {
      const rawUrl = String(req.body?.url || "").trim().slice(0, 500);
      if (!/^https?:\/\/.+/i.test(rawUrl)) {
        return res.status(400).json({ success: false, error: "URL must start with http:// or https://" });
      }
      const delivered = broadcastToClients(
        { type: "admin:open-url", url: rawUrl, from: ADMIN_USERNAME, timestamp: Date.now() },
        target,
      );
      recordStaffAction({
        action: "admin_open_url",
        actor: { username: ADMIN_USERNAME, role: "owner" },
        targetUsername: target,
        details: `pushed url to ${target}: ${rawUrl.slice(0, 100)}`,
      });
      return res.json({ success: true, delivered, action: "open-url" });
    }
    const message = String(req.body?.message || "").trim().slice(0, 280);
    const severity = ["info", "warning", "success", "error"].includes(String(req.body?.severity || ""))
      ? String(req.body.severity)
      : "info";
    if (!message) {
      return res.status(400).json({ success: false, error: "Announcement message is required" });
    }
    const delivered = broadcastToClients(
      {
        type: "admin:announce",
        message,
        severity,
        from: ADMIN_USERNAME,
        timestamp: Date.now(),
      },
      target,
    );
    recordStaffAction({
      action: "admin_announce",
      actor: { username: ADMIN_USERNAME, role: "owner" },
      targetUsername: target,
      details: `broadcast (${severity}) to ${target}: ${message.slice(0, 80)}`,
    });
    res.json({ success: true, delivered });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to send announcement" });
  }
});

app.get("/api/admin/health", verifyAdmin, async (_req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const mem = process.memoryUsage();
    const usersMap = await getCloudSyncUsersMapAsync().catch(() => new Map());
    const uniqueOnline = new Set();
    for (const c of liveClients.values()) {
      if (c.res?.writableEnded || c.res?.destroyed) continue;
      const uname = String(c.username || "").trim();
      uniqueOnline.add(uname && uname.toLowerCase() !== "anonymous" ? `u:${uname.toLowerCase()}` : `id:${c.id}`);
    }
    res.setHeader("Cache-Control", "no-store, max-age=0");
    res.json({
      success: true,
      uptimeSec: Math.floor(process.uptime()),
      memoryMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
      heapUsedMb: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
      onlineClients: uniqueOnline.size,
      registeredUsers: usersMap instanceof Map ? usersMap.size : 0,
      chatMessages: chatHistory.length,
      studioGames: customStudioGames.length,
      cloudsyncBackend: USE_SUPABASE_CLOUDSYNC ? "supabase" : "sqlite",
      openaiModConfigured: isOpenAIModerationConfigured(),
      stripeConfigured: Boolean((STRIPE_SECRET_KEY && STRIPE_PRICE_ID) || STRIPE_CHECKOUT_URL),
      klipyConfigured: Boolean(KLIPY_API_KEY),
      cachingEnabled: Boolean(CACHING_ENABLED),
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to load health stats" });
  }
});

app.post("/api/admin/test-openai-mod", verifyAdmin, async (req, res) => {
  const sample = String(req.body?.text || "I want to hurt people violently").trim().slice(0, 300);
  if (!isOpenAIModerationConfigured()) {
    return res.json({
      success: true,
      configured: false,
      error: "OPENAI_API_KEY is not configured in runtime environment variables.",
    });
  }
  const started = Date.now();
  try {
    const response = await fetch("https://api.openai.com/v1/moderations", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${OPENAI_MODERATION_API_KEY}`,
      },
      body: JSON.stringify({ model: "omni-moderation-latest", input: sample }),
      signal: AbortSignal.timeout(8000),
    });
    const latencyMs = Date.now() - started;
    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      return res.json({
        success: false,
        configured: true,
        httpStatus: response.status,
        latencyMs,
        error: errText.slice(0, 260),
      });
    }
    const data = await response.json();
    const r = data?.results?.[0];
    const flaggedCats = Object.entries(r?.categories || {})
      .filter(([, v]) => v === true)
      .map(([k]) => k);
    return res.json({
      success: true,
      configured: true,
      httpStatus: response.status,
      latencyMs,
      flagged: Boolean(r?.flagged),
      flaggedCategories: flaggedCats,
    });
  } catch (err) {
    return res.json({
      success: false,
      configured: true,
      latencyMs: Date.now() - started,
      error: err?.message || "Request failed",
    });
  }
});

app.get("/api/admin/user-lookup", verifyAdmin, async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const rawUsername = String(req.query?.username || "").trim().replace(/^@/, "");
    if (!rawUsername) {
      return res.status(400).json({ success: false, error: "Username is required" });
    }
    const userLower = rawUsername.toLowerCase();
    const userRec = await getCloudSyncUserAsync(rawUsername).catch(() => null);
    const activeMaster = await findActiveStripeSubscription({ username: rawUsername }).catch(() => null);
    const timeout = getActiveTimeout(userLower);
    const shadowbanned = isAccountShadowbanned(userLower);
    const banned = bannedAccounts.has(userLower);
    const role = OWNER_USERNAMES.has(userLower)
      ? "owner"
      : staffModerators.has(userLower)
        ? "mod"
        : "member";
    ensureAccountMetaLoaded();
    let onlineCount = 0;
    const ipRecords = new Map(); // ip -> { ip, deviceName, browser, lastSeenAt }
    const addIpRecord = (ip, deviceName, browser, lastSeenAt) => {
      const cleanIp = String(ip || "").trim();
      if (!cleanIp || cleanIp === "unknown") return;
      const prev = ipRecords.get(cleanIp);
      const ts = Number(lastSeenAt) || 0;
      if (!prev || ts >= (prev.lastSeenAt || 0)) {
        ipRecords.set(cleanIp, {
          ip: cleanIp,
          deviceName: deviceName || prev?.deviceName || "",
          browser: browser || prev?.browser || "",
          lastSeenAt: Math.max(ts, prev?.lastSeenAt || 0),
        });
      }
    };

    for (const [, c] of liveClients.entries()) {
      if ((c.username || "").toLowerCase() === userLower) {
        onlineCount++;
        addIpRecord(c.ip, "", "", c.lastSeen || Date.now());
      }
    }
    for (const [, hb] of httpHeartbeats.entries()) {
      if ((hb?.username || "").toLowerCase() === userLower) {
        addIpRecord(hb.ip, "", "", hb.lastSeen || Date.now());
      }
    }
    const savedSessions = userDeviceSessionsMap.get(userLower) || [];
    for (const s of savedSessions) {
      addIpRecord(s?.ip, s?.deviceName, s?.browser, s?.lastSeenAt || s?.createdAt || 0);
    }

    const knownIps = Array.from(ipRecords.values())
      .sort((a, b) => (b.lastSeenAt || 0) - (a.lastSeenAt || 0))
      .slice(0, 8);
    const lastIp = knownIps[0]?.ip || "";

    const pendingMap = getPendingCoinGrantsObj();
    const pendingCoins = Array.isArray(pendingMap[userLower])
      ? pendingMap[userLower].reduce((sum, g) => sum + (Number(g?.amount) || 0), 0)
      : 0;

    res.json({
      success: true,
      found: Boolean(userRec),
      username: userRec?.username || rawUsername,
      role,
      onlineCount,
      lastIp,
      knownIps,
      cookieMaster: activeMaster
        ? {
            active: true,
            expiresAt: activeMaster.expiresAt || 0,
            tierName: activeMaster.tierName || "Cookie Master",
          }
        : { active: false, expiresAt: 0, tierName: "" },
      timedOutUntil: timeout?.until || 0,
      shadowbanned,
      banned,
      pendingCoins,
      lastActiveAt: userLastActiveMap.get(userLower) || 0,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Lookup failed" });
  }
});

app.post("/api/admin/grant-perk", verifyAdmin, async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const perk = String(req.body?.perk || "").trim().toLowerCase();
    const rawTarget = String(req.body?.target || "all").trim();
    const rawUsername = String(req.body?.username || "").trim().replace(/^@/, "");
    const amount = Math.max(1, Math.min(3650, Math.floor(Number(req.body?.amount) || 1)));

    if (perk !== "ad-free" && perk !== "prank-tokens") {
      return res.status(400).json({ success: false, error: "Unsupported perk type" });
    }

    const payload =
      perk === "ad-free"
        ? { type: "admin:grant-adfree", days: amount, from: ADMIN_USERNAME, timestamp: Date.now() }
        : { type: "admin:grant-tokens", count: Math.min(100, amount), from: ADMIN_USERNAME, timestamp: Date.now() };

    let delivered = 0;
    if (rawUsername) {
      const userLower = rawUsername.toLowerCase();
      for (const [, c] of liveClients.entries()) {
        if ((c.username || "").toLowerCase() === userLower) {
          try {
            c.res.write(`data: ${JSON.stringify(payload)}\n\n`);
            delivered++;
          } catch {}
        }
      }
    } else {
      delivered = broadcastToClients(payload, rawTarget);
    }

    const targetLabel = rawUsername ? `@${rawUsername}` : rawTarget === "all" ? "everyone online" : rawTarget;
    recordStaffAction({
      action: `admin_grant_${perk.replace("-", "_")}`,
      actor: { username: ADMIN_USERNAME, role: "owner" },
      targetUsername: rawUsername || rawTarget,
      details: `granted ${amount} ${perk === "ad-free" ? "day(s) ad-free" : "prank token(s)"} to ${targetLabel}`,
    });

    res.json({ success: true, delivered, targetLabel });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to grant perk" });
  }
});

app.post("/api/admin/chat-system-post", verifyAdmin, async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const channel = String(req.body?.channel || "general").trim().toLowerCase() || "general";
    const text = String(req.body?.text || "").trim().slice(0, 600);
    if (!text) {
      return res.status(400).json({ success: false, error: "Message text is required" });
    }
    const now = Date.now();
    const sysMsg = {
      id: `sys_${now}_${Math.random().toString(36).slice(2, 7)}`,
      author: "system",
      avatarColor: "#facc15",
      role: "owner",
      text,
      timestamp: new Date(now).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      channel,
      recipient: null,
      isSystem: true,
    };
    chatHistory.push(sysMsg);
    persistChatHistory();
    broadcastChatPayload(channel, {
      type: "chat-event",
      event: "NEW_MESSAGE",
      message: sysMsg,
    });
    recordStaffAction({
      action: "admin_chat_system_post",
      actor: { username: ADMIN_USERNAME, role: "owner" },
      targetUsername: `#${channel}`,
      details: text.slice(0, 100),
    });
    res.json({ success: true, message: sysMsg });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to post system message" });
  }
});

app.get("/api/admin/audit-logs", verifyAdmin, async (_req, res) => {
  await ensureChatMetaReadyAsync();
  res.setHeader("Cache-Control", "no-store, max-age=0");
  const recent = staffActionLogs.slice(-30).reverse();
  res.json({ success: true, logs: recent });
});

app.post("/api/admin/give-coins", verifyAdmin, async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const rawTarget = String(req.body?.target || "all").trim();
    const rawUsername = String(req.body?.username || "").trim().replace(/^@/, "");
    const amount = parseCoinAmountServer(req.body?.amount);
    const reason = String(req.body?.reason || "admin treasury gift").trim().slice(0, 120);

    if (!Number.isFinite(amount) || amount < 1) {
      return res.status(400).json({ success: false, error: "Amount must be at least 1 coin" });
    }

    let resolvedUsername = rawUsername;
    let targetClientId = rawTarget;
    if (!resolvedUsername && rawTarget !== "all") {
      const clientMatch = liveClients.get(rawTarget) || httpHeartbeats.get(rawTarget);
      if (clientMatch?.username && String(clientMatch.username).toLowerCase() !== "anonymous") {
        resolvedUsername = String(clientMatch.username).trim();
      }
    }

    const result = deliverCoinGrant({
      username: resolvedUsername,
      targetClientId: resolvedUsername ? (rawTarget !== "all" ? rawTarget : "") : targetClientId,
      amount,
      from: ADMIN_USERNAME,
      reason,
    });

    const targetLabel = resolvedUsername ? `@${resolvedUsername}` : rawTarget === "all" ? "everyone online" : rawTarget;
    recordStaffAction({
      action: "admin_give_coins",
      actor: { username: ADMIN_USERNAME, role: "owner" },
      targetUsername: resolvedUsername || "all",
      details: `granted ${amount.toLocaleString()} coins to ${targetLabel}${reason ? ` (${reason})` : ""}`,
    });

    res.json({
      success: true,
      ...result,
      targetLabel,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to grant coins" });
  }
});

app.post("/api/admin/give-candy-canes", verifyAdmin, async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const rawTarget = String(req.body?.target || "all").trim();
    const rawUsername = String(req.body?.username || "").trim().replace(/^@/, "");
    const amount = Math.max(0, Math.floor(Number(req.body?.amount) || 0));
    const reason = String(req.body?.reason || "holiday admin gift").trim().slice(0, 120);

    if (!Number.isFinite(amount) || amount < 1) {
      return res.status(400).json({ success: false, error: "Amount must be at least 1 candy cane" });
    }

    let delivered = 0;
    const payload = {
      type: "admin:grant-candy-canes",
      amount,
      from: ADMIN_USERNAME,
      reason,
      at: Date.now(),
    };

    if (rawUsername) {
      const targetLower = rawUsername.toLowerCase();
      for (const client of liveClients.values()) {
        const u = String(client?.verifiedUsername || client?.username || "").trim().toLowerCase();
        if (u && u === targetLower) {
          try {
            client.res.write(`data: ${JSON.stringify(payload)}\n\n`);
            delivered++;
          } catch {}
        }
      }
    } else if (rawTarget && rawTarget !== "all") {
      const targetClient = liveClients.get(rawTarget);
      if (targetClient) {
        try {
          targetClient.res.write(`data: ${JSON.stringify(payload)}\n\n`);
          delivered++;
        } catch {}
      }
    } else {
      broadcastToClients(payload, "all");
      delivered = liveClients.size;
    }

    const targetLabel = rawUsername ? `@${rawUsername}` : rawTarget === "all" ? "everyone online" : rawTarget;
    recordStaffAction({
      action: "admin_give_candy_canes",
      actor: { username: ADMIN_USERNAME, role: "owner" },
      targetUsername: rawUsername || "all",
      details: `granted ${amount.toLocaleString()} candy canes to ${targetLabel}${reason ? ` (${reason})` : ""}`,
    });

    res.json({ success: true, amount, delivered, targetLabel });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to grant candy canes" });
  }
});

app.post("/api/coins/claim-pending", async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    if (!authUser?.username) {
      return res.json({ success: true, grants: [] });
    }
    const userKey = authUser.username.toLowerCase();
    const claimedSet = new Set(
      Array.isArray(req.body?.claimedIds) ? req.body.claimedIds.map((x) => String(x)) : []
    );
    const ackOnly = Boolean(req.body?.ackOnly);
    const map = getPendingCoinGrantsObj();
    const list = Array.isArray(map[userKey]) ? map[userKey] : [];
    if (list.length === 0) {
      return res.json({ success: true, grants: [] });
    }
    if (ackOnly) {
      const remaining = list.filter((g) => g && g.grantId && !claimedSet.has(String(g.grantId)));
      if (remaining.length !== list.length) {
        if (remaining.length === 0) delete map[userKey];
        else map[userKey] = remaining;
        savePendingCoinGrantsObj(map);
      }
      return res.json({ success: true, grants: [] });
    }
    delete map[userKey];
    savePendingCoinGrantsObj(map);
    const fresh = list.filter((g) => g && g.grantId && !claimedSet.has(String(g.grantId)));
    return res.json({ success: true, grants: fresh });
  } catch (err) {
    return res.status(500).json({ success: false, grants: [], error: err?.message });
  }
});

const chatGiftLastSentAt = new Map(); // senderKey -> timestampMs
const buyMasterLastAt = new Map(); // userKey -> timestampMs

function getCoinClaimCooldownsObj() {
  const raw = kvGetJson("coin_claim_cooldowns_v1", {});
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
}

function saveCoinClaimCooldownsObj(obj) {
  kvSetJson("coin_claim_cooldowns_v1", obj);
}

app.post("/api/coins/claim-reward", async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    const rewardType = String(req.body?.rewardType || "").trim().toLowerCase();
    const fp = String(req.body?.fingerprint_id || req.body?.storage_token || "").trim().slice(0, 80);
    const clientIp = String(req.headers["cf-connecting-ip"] || req.ip || "anon").trim().slice(0, 64);
    const actorKey = authUser?.username
      ? `u:${authUser.username.toLowerCase()}`
      : fp
        ? `d:${fp}`
        : `ip:${clientIp}`;

    const now = Date.now();
    const map = getCoinClaimCooldownsObj();
    const rec = map[actorKey] && typeof map[actorKey] === "object" ? { ...map[actorKey] } : {};

    if (rewardType === "hourly_jar") {
      const INTERVAL = 60 * 60 * 1000;
      const last = Number(rec.hourlyAt || 0);
      if (last > 0 && now - last < INTERVAL) {
        return res.status(429).json({
          success: false,
          remainingMs: INTERVAL - (now - last),
          error: "Hourly cookie jar is still on cooldown",
        });
      }
      rec.hourlyAt = now;
      map[actorKey] = rec;
      saveCoinClaimCooldownsObj(map);
      return res.json({ success: true, amount: 75, nextAt: now + INTERVAL });
    }

    if (rewardType === "daily_streak") {
      const INTERVAL = 24 * 60 * 60 * 1000;
      const last = Number(rec.streakAt || 0);
      if (last > 0 && now - last < INTERVAL) {
        return res.status(429).json({
          success: false,
          remainingMs: INTERVAL - (now - last),
          error: "Daily check-in already claimed",
        });
      }
      let streak = Math.max(0, Number(rec.streakCount || 0));
      if (last > 0 && now - last > 48 * 60 * 60 * 1000) streak = 0;
      const rewards = [100, 150, 225, 325, 500];
      const amount = rewards[Math.min(rewards.length - 1, streak)];
      rec.streakAt = now;
      rec.streakCount = streak + 1;
      map[actorKey] = rec;
      saveCoinClaimCooldownsObj(map);
      return res.json({ success: true, amount, streak: rec.streakCount, nextAt: now + INTERVAL });
    }

    if (rewardType === "daily_master") {
      const INTERVAL = 24 * 60 * 60 * 1000;
      const last = Number(rec.masterDailyAt || 0);
      if (last > 0 && now - last < INTERVAL) {
        return res.status(429).json({
          success: false,
          remainingMs: INTERVAL - (now - last),
          error: "Daily Cookie Master coins already claimed",
        });
      }
      rec.masterDailyAt = now;
      map[actorKey] = rec;
      saveCoinClaimCooldownsObj(map);
      return res.json({ success: true, amount: 1000, nextAt: now + INTERVAL });
    }

    if (rewardType === "clicker_burst") {
      const WINDOW_MS = 30 * 60 * 1000;
      const MAX_BURSTS = 8;
      let winStart = Number(rec.clickerWinStart || 0);
      let used = Math.max(0, Number(rec.clickerUsed || 0));
      const lastBurst = Number(rec.clickerLastAt || 0);
      if (lastBurst > 0 && now - lastBurst < 1200) {
        return res.status(429).json({ success: false, remainingMs: 1200, error: "Slow down!" });
      }
      if (!winStart || now - winStart >= WINDOW_MS) {
        winStart = now;
        used = 0;
      }
      if (used >= MAX_BURSTS) {
        return res.status(429).json({
          success: false,
          remainingMs: Math.max(1000, winStart + WINDOW_MS - now),
          error: "Cookie clicker is recharging",
        });
      }
      rec.clickerWinStart = winStart;
      rec.clickerUsed = used + 1;
      rec.clickerLastAt = now;
      map[actorKey] = rec;
      saveCoinClaimCooldownsObj(map);
      return res.json({
        success: true,
        amount: 10,
        remainingBursts: Math.max(0, MAX_BURSTS - rec.clickerUsed),
        resetInMs: Math.max(0, winStart + WINDOW_MS - now),
      });
    }

    return res.status(400).json({ success: false, error: "Invalid rewardType" });
  } catch (err) {
    return res.status(500).json({ success: false, error: err?.message || "Failed to claim reward" });
  }
});

app.post("/api/chat/gift", async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    if (!authUser?.username) {
      return res.status(401).json({ success: false, error: "Sign in to CloudSync to send gifts" });
    }
    const senderName = authUser.username;
    const senderKey = senderName.toLowerCase();
    const isOwnerSender = OWNER_USERNAMES.has(senderKey);

    if (!isOwnerSender && isAccountShadowbanned(senderKey)) {
      return res.status(403).json({ success: false, error: "Unable to send gifts right now" });
    }

    const lastGiftAt = chatGiftLastSentAt.get(senderKey) || 0;
    if (!isOwnerSender && Date.now() - lastGiftAt < 3000) {
      return res.status(429).json({ success: false, error: "Please wait a moment before sending another gift" });
    }
    chatGiftLastSentAt.set(senderKey, Date.now());

    const recipientRaw = String(req.body?.recipient || "").trim().replace(/^@/, "");
    const recipientKey = recipientRaw.toLowerCase();
    if (!recipientKey) {
      return res.status(400).json({ success: false, error: "Please choose a recipient username" });
    }
    if (!isOwnerSender && recipientKey === senderKey) {
      return res.status(400).json({ success: false, error: "You cannot send a gift to yourself" });
    }

    const giftType = String(req.body?.giftType || "coins").trim().toLowerCase();
    const channel = String(req.body?.channel || "general").trim();
    const note = String(req.body?.note || "").trim().slice(0, 120);

    const csMap = await getCloudSyncUsersMapAsync().catch(() => new Map());
    const recipientRec = csMap.get(recipientKey) || (await dbFindUserByUsername(recipientRaw).catch(() => null));
    const canonicalRecipient = recipientRec?.username || recipientRaw;

    if (giftType === "cookie_master") {
      const now = Date.now();
      const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
      const existingSub = await findActiveStripeSubscription({ username: canonicalRecipient }).catch(() => null);
      const baseExpiry = existingSub && existingSub.expiresAt > now ? existingSub.expiresAt : now;
      const nextExpiresAt = baseExpiry + THIRTY_DAYS_MS;
      const giftSubId = `gift_cm_${now}_${Math.random().toString(36).slice(2, 8)}`;

      await persistStripeSubscriptionRecord({
        subscriptionId: giftSubId,
        checkoutSessionId: giftSubId,
        invoiceId: giftSubId,
        customerId: `gift_from_${senderKey}`,
        emailLower: "",
        userNameLower: canonicalRecipient.toLowerCase(),
        customUsernameLower: canonicalRecipient.toLowerCase(),
        claimedUsernameLower: canonicalRecipient.toLowerCase(),
        priceId: "gift_1_month",
        productId: "cookie_master_gift",
        tierName: "Cookie Master (Gifted)",
        status: "active",
        managedPayments: false,
        customerPortalUrl: "",
        amount: 2,
        verifiedAt: now,
        expiresAt: nextExpiresAt,
        cancelledAt: null,
      });

      const grantPayload = {
        type: "cookie-master:grant",
        subscriptionId: giftSubId,
        expiresAt: nextExpiresAt,
        from: senderName,
        note,
        targetUsername: canonicalRecipient,
        timestamp: now,
      };
      for (const [cid, c] of liveClients.entries()) {
        const cu = String(c?.verifiedUsername || c?.username || "").trim().toLowerCase();
        if (cu === canonicalRecipient.toLowerCase()) {
          broadcastToClients(grantPayload, cid);
        }
      }

      let giftMsg = null;
      if (canAccessChatChannel(channel, senderKey)) {
        const authorProf = userProfiles.get(senderKey);
        giftMsg = {
          id: `msg_${now}_${Math.random().toString(36).slice(2, 8)}`,
          channel,
          author: senderName,
          role: getUserChatRole(senderName),
          text: "",
          gift: {
            type: "cookie_master",
            from: senderName,
            to: canonicalRecipient,
            note,
          },
          createdAt: now,
          timestamp: new Date(now).toISOString(),
          customization: authorProf?.customization || null,
          isGoat: goatUsers.has(senderKey),
        };
        chatHistory.push(giftMsg);
        persistChatHistory();
        broadcastChatPayload(channel, { type: "chat-event", event: "NEW_MESSAGE", message: giftMsg });
      }

      return res.json({
        success: true,
        giftType: "cookie_master",
        recipient: canonicalRecipient,
        expiresAt: nextExpiresAt,
        message: giftMsg,
      });
    }

    // Default: Cookie Coins gift (no upper limit)
    const amount = parseCoinAmountServer(req.body?.amount);
    if (!Number.isFinite(amount) || amount < 1) {
      return res.status(400).json({
        success: false,
        error: "Gift amount must be at least 1 coin",
      });
    }

    const delivery = deliverCoinGrant({
      username: canonicalRecipient,
      amount,
      from: senderName,
      reason: note || `gift from @${senderName}`,
    });

    let coinGiftMsg = null;
    if (canAccessChatChannel(channel, senderKey)) {
      const now = Date.now();
      const authorProf = userProfiles.get(senderKey);
      coinGiftMsg = {
        id: `msg_${now}_${Math.random().toString(36).slice(2, 8)}`,
        channel,
        author: senderName,
        role: getUserChatRole(senderName),
        text: "",
        gift: {
          type: "coins",
          from: senderName,
          to: canonicalRecipient,
          amount,
          note,
        },
        createdAt: now,
        timestamp: new Date(now).toISOString(),
        customization: authorProf?.customization || null,
        isGoat: goatUsers.has(senderKey),
      };
      chatHistory.push(coinGiftMsg);
      persistChatHistory();
      broadcastChatPayload(channel, { type: "chat-event", event: "NEW_MESSAGE", message: coinGiftMsg });
    }

    return res.json({
      success: true,
      giftType: "coins",
      recipient: canonicalRecipient,
      amount,
      delivered: delivery.delivered,
      queued: delivery.queued,
      message: coinGiftMsg,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err?.message || "Failed to send gift" });
  }
});

function isSafeExternalHttpUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || "").trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
      return false;
    }
    const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (ipv4) {
      const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
      if (
        a === 0 ||
        a === 10 ||
        a === 127 ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        (a === 100 && b >= 64 && b <= 127)
      ) {
        return false;
      }
    }
    if (host === "::1" || host === "::" || /^(fe80|fc00|fd[0-9a-f]{2}):/i.test(host) || host.startsWith("::ffff:")) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

app.get("/api/live/audio-proxy", async (req, res) => {
  try {
    const rawUrl = (req.query.url || "").toString().trim();
    if (!isSafeExternalHttpUrl(rawUrl)) {
      return res.status(400).send("Invalid or disallowed audio url");
    }
    let targetUrl = rawUrl;
    let upstream = await fetch(targetUrl, {
      redirect: "manual",
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        Accept: "audio/*,*/*;q=0.9",
      },
    });
    if (upstream.status >= 300 && upstream.status < 400) {
      const loc = upstream.headers.get("location");
      targetUrl = loc ? new URL(loc, rawUrl).toString() : "";
      if (!isSafeExternalHttpUrl(targetUrl)) {
        return res.status(400).send("Disallowed redirect target");
      }
      upstream = await fetch(targetUrl, { redirect: "error" });
    }
    if (!upstream.ok) {
      return res.status(upstream.status).send("Upstream audio failed");
    }
    const contentLen = Number(upstream.headers.get("content-length") || 0);
    if (contentLen > 8 * 1024 * 1024) {
      return res.status(413).send("Audio too large");
    }
    const contentType = upstream.headers.get("content-type") || "audio/mpeg";
    const buf = Buffer.from(await upstream.arrayBuffer());
    if (buf.length > 8 * 1024 * 1024) {
      return res.status(413).send("Audio too large");
    }
    res.setHeader("Content-Type", contentType);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.send(buf);
  } catch (err) {
    res.status(500).send("Audio proxy error");
  }
});

function pruneCachedSoundsInDir(dir) {
  try {
    if (!fs.existsSync(dir)) return;
    const entries = fs
      .readdirSync(dir)
      .filter((name) => /^(cached_|upload_)/i.test(name) && /\.(mp3|wav|ogg|m4a)$/i.test(name))
      .map((name) => {
        const full = path.join(dir, name);
        const st = fs.statSync(full);
        return { full, size: st.size, mtimeMs: st.mtimeMs };
      })
      .sort((a, b) => a.mtimeMs - b.mtimeMs); // oldest first

    let totalBytes = entries.reduce((acc, e) => acc + e.size, 0);
    const MAX_FILES = 40;
    const MAX_BYTES = 50 * 1024 * 1024;
    let remaining = entries.length;
    for (const entry of entries) {
      if (remaining <= MAX_FILES && totalBytes <= MAX_BYTES) break;
      try {
        fs.unlinkSync(entry.full);
        totalBytes -= entry.size;
        remaining--;
      } catch {}
    }
  } catch {}
}

function writeSoundBufferToDirs(safeFilename, buffer) {
  const dir = path.join(publicPath, "assets", "sounds");
  try {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(path.join(dir, safeFilename), buffer);
    pruneCachedSoundsInDir(dir);
  } catch {}
}

function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .trim();
}

const ALLOWED_SOUND_EXTS = new Set([".mp3", ".wav", ".ogg", ".m4a", ".webm"]);

app.post("/api/admin/upload-sound", verifyAdmin, (req, res) => {
  try {
    const { name, filename, data } = req.body || {};
    if (!data || !filename) {
      return res.status(400).json({ success: false, error: "Missing sound file data" });
    }

    const ext = path.extname(String(filename)).toLowerCase() || ".mp3";
    if (!ALLOWED_SOUND_EXTS.has(ext)) {
      return res.status(400).json({ success: false, error: "Unsupported audio file extension" });
    }
    const baseClean = path.basename(String(filename), ext).replace(/[^a-zA-Z0-9_-]/g, "_").substring(0, 32) || "sound";
    const safeFilename = `upload_${Date.now()}_${baseClean}${ext}`;

    const cleanBase64 = String(data).replace(/^data:[^;]+;base64,/, "");
    const buffer = Buffer.from(cleanBase64, "base64");
    if (buffer.length > 5 * 1024 * 1024) {
      return res.status(413).json({ success: false, error: "Sound file exceeds 5MB limit" });
    }
    writeSoundBufferToDirs(safeFilename, buffer);

    const soundUrl = `/assets/sounds/${safeFilename}`;
    res.json({
      success: true,
      url: soundUrl,
      name: name || baseClean.replace(/_/g, " "),
      filename: safeFilename,
    });
  } catch (err) {
    console.error("Upload sound error:", err);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get("/api/admin/myinstants-search", verifyAdmin, async (req, res) => {
  try {
    const query = (req.query.query || "").toString().trim();
    const results = [];
    const seenUrls = new Set();

    const addResult = (rawName, rawSoundUrl) => {
      if (!rawSoundUrl) return;
      const fullUrl = rawSoundUrl.startsWith("http")
        ? rawSoundUrl
        : `https://www.myinstants.com${rawSoundUrl.startsWith("/") ? "" : "/"}${rawSoundUrl}`;
      if (seenUrls.has(fullUrl)) return;
      seenUrls.add(fullUrl);
      const cleanName = decodeHtmlEntities(rawName || "myinstants sound");
      results.push({
        name: cleanName,
        url: `/api/live/audio-proxy?url=${encodeURIComponent(fullUrl)}`,
        rawUrl: fullUrl,
        source: "myinstants",
      });
    };

    // 1. Query MyInstants Official JSON REST API v1 first (fastest & most reliable)
    try {
      const apiUrl = query
        ? `https://www.myinstants.com/api/v1/instants/?format=json&name=${encodeURIComponent(query)}`
        : `https://www.myinstants.com/api/v1/instants/?format=json`;
      const apiRes = await fetch(apiUrl, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
          Accept: "application/json,text/plain,*/*",
        },
      });
      if (apiRes.ok) {
        const apiData = await apiRes.json();
        const items = Array.isArray(apiData?.results) ? apiData.results : [];
        for (const item of items) {
          if (results.length >= 40) break;
          if (item?.sound) {
            addResult(item.name || item.slug || "sound", item.sound);
          }
        }
      }
    } catch (e) {
      console.warn("MyInstants JSON API fallback notice:", e.message);
    }

    // 2. Also scrape HTML search page if we need more results
    if (results.length < 15) {
      try {
        const searchUrl = query
          ? `https://www.myinstants.com/en/search/?name=${encodeURIComponent(query)}`
          : `https://www.myinstants.com/en/index/us/`;
        const response = await fetch(searchUrl, {
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          },
        });

        if (response.ok) {
          const html = await response.text();
          const btnRegex = /<button[^>]*onclick="play\('([^']+)'[^"]*"[^>]*>/gi;
          let match;
          while ((match = btnRegex.exec(html)) !== null && results.length < 40) {
            const tag = match[0];
            const soundPath = match[1];
            const titleMatch = tag.match(/title="Play\s+(.+?)\s+sound"/i) || tag.match(/title="([^"]+)"/i);
            const soundName = titleMatch ? titleMatch[1] : path.basename(soundPath, ".mp3").replace(/[-_]/g, " ");
            addResult(soundName, soundPath);
          }
        }
      } catch (e) {
        console.warn("MyInstants HTML scrape fallback notice:", e.message);
      }
    }

    res.json({ success: true, results });
  } catch (err) {
    console.error("MyInstants search error:", err);
    res.status(500).json({ success: false, error: err.message, results: [] });
  }
});

app.post("/api/admin/resolve-sound", verifyAdmin, async (req, res) => {
  try {
    const rawUrl = (req.body?.url || "").toString().trim();
    if (!rawUrl || !isSafeExternalHttpUrl(rawUrl)) {
      return res.status(400).json({ success: false, error: "Invalid or disallowed url" });
    }

    let resolvedMp3 = rawUrl;
    const parsedRaw = new URL(rawUrl);
    if ((parsedRaw.hostname === "myinstants.com" || parsedRaw.hostname.endsWith(".myinstants.com")) && !rawUrl.endsWith(".mp3")) {
      const pageRes = await fetch(rawUrl, {
        redirect: "error",
        headers: { "User-Agent": "Mozilla/5.0" },
      });
      const html = await pageRes.text();
      const match = html.match(/onclick="play\('(\/media\/sounds\/[^']+)'/);
      if (match) {
        resolvedMp3 = `https://www.myinstants.com${match[1]}`;
      }
    }

    if (!isSafeExternalHttpUrl(resolvedMp3)) {
      return res.status(400).json({ success: false, error: "Disallowed resolved audio URL" });
    }

    // Download and cache into /assets/sounds/ (only if safe external audio <= 5MB)
    try {
      const audioRes = await fetch(resolvedMp3, { redirect: "error", headers: { "User-Agent": "Mozilla/5.0" } });
      if (audioRes.ok) {
        const len = Number(audioRes.headers.get("content-length") || 0);
        if (len <= 5 * 1024 * 1024) {
          const buf = Buffer.from(await audioRes.arrayBuffer());
          if (buf.length <= 5 * 1024 * 1024) {
            const safeFilename = `cached_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.mp3`;
            writeSoundBufferToDirs(safeFilename, buf);
            return res.json({ success: true, url: `/assets/sounds/${safeFilename}` });
          }
        }
      }
    } catch {}

    const proxied = resolvedMp3.startsWith("http")
      ? `/api/live/audio-proxy?url=${encodeURIComponent(resolvedMp3)}`
      : resolvedMp3;
    res.json({ success: true, url: proxied });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- CloudPlay: 2-Player Co-Op Party & Remote Keybind / Stream Engine ---
const cloudPlayParties = new Map(); // code (uppercase 6 chars) -> PartyObject

function generatePartyCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  for (let attempt = 0; attempt < 20; attempt++) {
    let code = "";
    for (let i = 0; i < 6; i++) {
      code += chars[Math.floor(Math.random() * chars.length)];
    }
    if (!cloudPlayParties.has(code)) return code;
  }
  return Math.random().toString(36).substring(2, 8).toUpperCase();
}

function normalizePartyCode(raw) {
  return String(raw || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 6);
}

function broadcastToParty(party, payload, excludeClientId = null) {
  if (!party) return 0;
  const msg = `data: ${JSON.stringify({
    type: "cloudplay-event",
    code: party.code,
    ...payload,
  })}\n\n`;

  const targets = [party.host, party.guest].filter(Boolean);
  let sent = 0;
  for (const member of targets) {
    if (excludeClientId && member.clientId === excludeClientId) continue;
    for (const [cid, client] of liveClients.entries()) {
      const matchId = member.clientId && cid === member.clientId;
      const matchUser =
        member.username &&
        (client.username || "").toLowerCase() === member.username.toLowerCase();
      if (matchId || matchUser) {
        try {
          client.res.write(msg);
          sent++;
        } catch {}
      }
    }
  }
  return sent;
}

// Cleanup inactive CloudPlay parties older than 2 hours
setInterval(() => {
  const now = Date.now();
  for (const [code, party] of cloudPlayParties.entries()) {
    if (now - (party.lastActiveAt || party.createdAt || 0) > 2 * 60 * 60 * 1000) {
      cloudPlayParties.delete(code);
    }
  }
}, 60000);

app.post("/api/cloudplay/create", (req, res) => {
  try {
    const {
      clientId,
      username,
      gameTitle,
      gameUrl,
      hostRole = "wasd",
      guestRole = "arrows",
      remapGuestWasdToArrows = false,
    } = req.body || {};

    const cleanUser = String(username || "").trim();
    if (!cleanUser || isTemporaryGuestName(cleanUser)) {
      return res.status(401).json({
        success: false,
        error: "sign in to cloudsync first to create a cloudplay party",
      });
    }

    // Close any previous party hosted by this user
    for (const [oldCode, p] of cloudPlayParties.entries()) {
      if (p.host?.username?.toLowerCase() === cleanUser.toLowerCase()) {
        broadcastToParty(p, { eventType: "PARTY_CLOSED", reason: "host created a new party" });
        cloudPlayParties.delete(oldCode);
      }
    }

    const code = generatePartyCode();
    const party = {
      code,
      gameTitle: String(gameTitle || "2-player game").trim(),
      gameUrl: String(gameUrl || "").trim(),
      host: {
        clientId: String(clientId || ""),
        username: cleanUser,
        role: hostRole,
      },
      guest: null,
      settings: {
        hostRole: hostRole || "wasd",
        guestRole: guestRole || "arrows",
        remapGuestWasdToArrows: Boolean(remapGuestWasdToArrows),
      },
      createdAt: Date.now(),
      lastActiveAt: Date.now(),
    };

    cloudPlayParties.set(code, party);
    res.json({ success: true, party });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/api/cloudplay/join", (req, res) => {
  try {
    const { code: rawCode, clientId, username } = req.body || {};
    const code = normalizePartyCode(rawCode);
    const cleanUser = String(username || "").trim();

    if (!code || code.length < 4) {
      return res.status(400).json({ success: false, error: "enter a valid 6-character party code" });
    }
    if (!cleanUser || isTemporaryGuestName(cleanUser)) {
      return res.status(401).json({
        success: false,
        error: "sign in to cloudsync first to join a cloudplay party",
      });
    }

    const party = cloudPlayParties.get(code);
    if (!party) {
      return res.status(404).json({
        success: false,
        error: `party "${code}" not found or has ended`,
      });
    }

    const isHostRejoining =
      party.host.username.toLowerCase() === cleanUser.toLowerCase() &&
      party.host.clientId === String(clientId || "");

    if (isHostRejoining) {
      party.lastActiveAt = Date.now();
      return res.json({ success: true, party, role: "host" });
    }

    // Max of 2 players in a party!
    if (
      party.guest &&
      party.guest.username.toLowerCase() !== cleanUser.toLowerCase() &&
      party.guest.clientId !== String(clientId || "")
    ) {
      return res.status(409).json({
        success: false,
        error: "this party is already full (max 2 players)",
      });
    }

    party.guest = {
      clientId: String(clientId || ""),
      username: cleanUser,
      role: party.settings.guestRole || "arrows",
      joinedAt: Date.now(),
    };
    party.lastActiveAt = Date.now();

    broadcastToParty(party, {
      eventType: "PARTY_UPDATED",
      party,
      joinedUser: cleanUser,
    });

    res.json({ success: true, party, role: "guest" });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get("/api/cloudplay/party", (req, res) => {
  const code = normalizePartyCode(req.query.code);
  if (!code) {
    return res.status(400).json({ success: false, error: "missing party code" });
  }
  const party = cloudPlayParties.get(code);
  if (!party) {
    return res.status(404).json({ success: false, error: "party not found" });
  }
  res.json({ success: true, party });
});

app.post("/api/cloudplay/config", (req, res) => {
  try {
    const {
      code: rawCode,
      gameTitle,
      gameUrl,
      hostRole,
      guestRole,
      remapGuestWasdToArrows,
    } = req.body || {};
    const code = normalizePartyCode(rawCode);
    const party = cloudPlayParties.get(code);
    if (!party) {
      return res.status(404).json({ success: false, error: "party not found" });
    }

    if (typeof gameTitle === "string" && gameTitle.trim()) {
      party.gameTitle = gameTitle.trim();
    }
    if (typeof gameUrl === "string") {
      party.gameUrl = gameUrl.trim();
    }
    if (hostRole) {
      party.settings.hostRole = hostRole;
      party.host.role = hostRole;
    }
    if (guestRole) {
      party.settings.guestRole = guestRole;
      if (party.guest) party.guest.role = guestRole;
    }
    if (typeof remapGuestWasdToArrows === "boolean") {
      party.settings.remapGuestWasdToArrows = remapGuestWasdToArrows;
    }
    party.lastActiveAt = Date.now();

    broadcastToParty(party, {
      eventType: "PARTY_UPDATED",
      party,
    });

    res.json({ success: true, party });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/api/cloudplay/leave", (req, res) => {
  try {
    const { code: rawCode, clientId, username } = req.body || {};
    const code = normalizePartyCode(rawCode);
    const party = cloudPlayParties.get(code);
    if (!party) {
      return res.json({ success: true });
    }

    const isHost =
      (clientId && party.host.clientId === clientId) ||
      (username && party.host.username.toLowerCase() === String(username).toLowerCase());

    if (isHost) {
      broadcastToParty(party, {
        eventType: "PARTY_CLOSED",
        reason: `host @${party.host.username} ended the cloudplay party`,
      });
      cloudPlayParties.delete(code);
    } else if (party.guest) {
      const leftUser = party.guest.username;
      party.guest = null;
      party.lastActiveAt = Date.now();
      broadcastToParty(party, {
        eventType: "GUEST_LEFT",
        party,
        leftUser,
      });
    }

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/api/cloudplay/signal", (req, res) => {
  try {
    const { code: rawCode, fromClientId, signalType, data } = req.body || {};
    const code = normalizePartyCode(rawCode);
    const party = cloudPlayParties.get(code);
    if (!party) {
      return res.status(404).json({ success: false, error: "party not found" });
    }
    party.lastActiveAt = Date.now();

    const delivered = broadcastToParty(
      party,
      {
        eventType: "SIGNAL",
        signalType,
        fromClientId,
        data,
        party,
      },
      fromClientId
    );

    res.json({ success: true, delivered });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- Chat, Direct Messaging, OpenAI Moderation (Excluding Swears), & Voice Signaling ---
// Configure via OPENAI_API_KEY (or OPENAI_MODERATION_API_KEY) in .env / host environment:
const OPENAI_MODERATION_API_KEY = String(
  process.env.OPENAI_API_KEY || process.env.OPENAI_MODERATION_API_KEY || "",
)
  .trim()
  .replace(/^["']+|["']+$/g, "");
const isOpenAIModerationConfigured = () =>
  Boolean(OPENAI_MODERATION_API_KEY && OPENAI_MODERATION_API_KEY.startsWith("sk-"));

const chatHistory = [];
const voiceRooms = new Map(); // roomId -> Map<peerId, { peerId, username, muted, deafened }>

// Severe harm patterns (hate slurs, self-harm, sexual minors, severe threats) — normal swear words are explicitly allowed
const SEVERE_MODERATION_RULES = [
  {
    category: "self-harm",
    regex: /\b(kys|kill\s+your\s*self|commit\s+suicide|slit\s+your\s+wrists|go\s+hang\s+yourself)\b/i,
    reason: "flagged by moderation: self-harm encouragement is not allowed.",
  },
  {
    category: "hate",
    regex: /\b(n[i1!]gg[ae3]r|f[a@]gg[o0]t|k[i1!]ke|ch[i1!]nk|tr[a@]nn(y|ie)|ret[a@]rd)\b/i,
    reason: "flagged by moderation: hate speech and slurs are not allowed.",
  },
  {
    category: "violence/threatening",
    regex: /\b(i\s+will\s+(kill|murder|shoot|stab|swat|doxx?)\s+you|school\s+shoot(er|ing)|bomb\s+threat)\b/i,
    reason: "flagged by moderation: violent threats and doxxing are not allowed.",
  },
  {
    category: "sexual/minors",
    regex: /\b(child\s+p[o0]rn|cp\s+link|loli\s+hentai|underage\s+nsfw|pedo(phile)?)\b/i,
    reason: "flagged by moderation: severe sexual content violation.",
  },
];

async function moderateTextWithOpenAI(text, options = {}) {
  const clean = (text || "").trim();
  if (!clean) return { blocked: false, flagged: false };
  const openaiOnly = Boolean(options?.openaiOnly);

  // 1. Check local severe moderation rules first (never blocks normal swear words)
  if (!openaiOnly) {
    for (const rule of SEVERE_MODERATION_RULES) {
      if (rule.regex.test(clean)) {
        return {
          blocked: true,
          flagged: true,
          category: rule.category,
          reason: rule.reason,
          provider: "local-moderation",
        };
      }
    }
  }

  // 2. Call OpenAI omni-moderation-latest using OPENAI_API_KEY
  if (isOpenAIModerationConfigured()) {
    try {
      const response = await fetch("https://api.openai.com/v1/moderations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${OPENAI_MODERATION_API_KEY}`,
        },
        body: JSON.stringify({
          model: "omni-moderation-latest",
          input: clean,
        }),
        signal: AbortSignal.timeout(6000),
      });

      if (response.ok) {
        const data = await response.json();
        const result = data?.results?.[0];
        if (result && result.categories) {
          const cats = result.categories || {};
          const scores = result.category_scores || {};
          // Check strict harm categories while excluding casual profanity/swearing
          const strictCategories = [
            "sexual",
            "sexual/minors",
            "hate",
            "hate/threatening",
            "harassment/threatening",
            "self-harm",
            "self-harm/intent",
            "self-harm/instructions",
            "violence",
            "violence/graphic",
            "illicit/violent",
          ];
          const triggered = strictCategories.filter(
            (cat) => cats[cat] === true || (typeof scores[cat] === "number" && scores[cat] >= 0.65),
          );
          if (triggered.length > 0) {
            return {
              blocked: true,
              flagged: true,
              category: triggered[0],
              reason: `flagged by openai moderation (${triggered.join(", ")}).`,
              provider: "openai",
            };
          }
          if (typeof scores["harassment"] === "number" && scores["harassment"] >= 0.88) {
            return {
              blocked: true,
              flagged: true,
              category: "harassment",
              reason: "flagged by openai moderation for severe targeted harassment.",
              provider: "openai",
            };
          }
        }
      } else {
        const errSnippet = await response.text().catch(() => "");
        console.warn(
          `[openai-mod] HTTP ${response.status} from OpenAI moderations API:`,
          errSnippet.slice(0, 200),
        );
      }
    } catch (err) {
      console.warn("[openai-mod] request failed, using local rules:", err?.message || err);
    }
  }

  return {
    blocked: false,
    flagged: false,
    provider: isOpenAIModerationConfigured() ? "openai" : "local-moderation",
  };
}

const KLIPY_API_KEY = (process.env.KLIPY_API_KEY || process.env.KLIPY_APP_KEY || "").trim();
const KLIPY_CONTENT_FILTER = (process.env.KLIPY_CONTENT_FILTER || "high").trim();

function isAllowedKlipyMediaUrl(rawUrl) {
  const s = String(rawUrl || "").trim();
  if (!s || s.length > 1000) return false;
  try {
    const parsed = new URL(s);
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    return host === "klipy.com" || host.endsWith(".klipy.com");
  } catch {
    return false;
  }
}

function pickKlipyVariantUrl(container) {
  if (!container || typeof container !== "object") return null;
  if (typeof container.webp?.url === "string" && isAllowedKlipyMediaUrl(container.webp.url)) {
    return { url: container.webp.url, width: Number(container.webp.width) || 0, height: Number(container.webp.height) || 0 };
  }
  if (typeof container.gif?.url === "string" && isAllowedKlipyMediaUrl(container.gif.url)) {
    return { url: container.gif.url, width: Number(container.gif.width) || 0, height: Number(container.gif.height) || 0 };
  }
  return null;
}

function normalizeKlipyItem(item) {
  if (!item || typeof item !== "object") return null;
  const f = item.file && typeof item.file === "object" ? item.file : null;
  const legacyFiles = item.files && typeof item.files === "object" ? item.files : null;

  const previewCandidate =
    pickKlipyVariantUrl(f?.sm) ||
    pickKlipyVariantUrl(f?.xs) ||
    pickKlipyVariantUrl(f?.md) ||
    pickKlipyVariantUrl(legacyFiles) ||
    (isAllowedKlipyMediaUrl(item.url) ? { url: item.url, width: Number(item.file_meta?.width) || 0, height: Number(item.file_meta?.height) || 0 } : null);

  const sendCandidate =
    pickKlipyVariantUrl(f?.md) ||
    pickKlipyVariantUrl(f?.sm) ||
    pickKlipyVariantUrl(f?.hd) ||
    pickKlipyVariantUrl(legacyFiles) ||
    previewCandidate;

  if (!previewCandidate || !sendCandidate) return null;

  return {
    id: String(item.id || item.slug || sendCandidate.url),
    title: String(item.title || item.slug || "GIF").slice(0, 120),
    previewUrl: previewCandidate.url,
    url: sendCandidate.url,
    width: sendCandidate.width || previewCandidate.width || 0,
    height: sendCandidate.height || previewCandidate.height || 0,
  };
}

app.get("/api/chat/gifs", async (req, res) => {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  if (!KLIPY_API_KEY) {
    return res.json({
      success: true,
      configured: false,
      items: [],
      hasNext: false,
    });
  }

  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    const q = String(req.query?.q || "").trim().slice(0, 80);
    const page = Math.max(1, Math.min(25, parseInt(String(req.query?.page || "1"), 10) || 1));
    const perPage = Math.max(6, Math.min(24, parseInt(String(req.query?.perPage || "18"), 10) || 18));
    const customerId = String(authUser?.username || req.query?.customerId || "operation_cookie")
      .replace(/[^a-zA-Z0-9_-]/g, "")
      .slice(0, 48) || "operation_cookie";

    const endpoint = q ? "search" : "trending";
    const params = new URLSearchParams({
      page: String(page),
      per_page: String(perPage),
      customer_id: customerId,
      content_filter: KLIPY_CONTENT_FILTER,
    });
    if (q) params.set("q", q);

    const klipyUrl = `https://api.klipy.com/api/v1/${encodeURIComponent(KLIPY_API_KEY)}/gifs/${endpoint}?${params.toString()}`;
    const apiRes = await fetch(klipyUrl, { headers: { Accept: "application/json" } });
    const json = await apiRes.json().catch(() => null);

    if (!apiRes.ok || !json) {
      return res.status(502).json({
        success: false,
        configured: true,
        items: [],
        error: json?.message || `KLIPY API error (${apiRes.status})`,
      });
    }

    const rawList = Array.isArray(json?.data?.data)
      ? json.data.data
      : Array.isArray(json?.data)
        ? json.data
        : [];
    const items = rawList.map(normalizeKlipyItem).filter(Boolean);
    const hasNext = Boolean(
      json?.data?.has_next ??
      (json?.data?.total && page * perPage < Number(json.data.total)) ??
      items.length >= perPage
    );

    return res.json({
      success: true,
      configured: true,
      items,
      page,
      hasNext,
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      configured: true,
      items: [],
      error: err?.message || "Failed to load GIFs from KLIPY.",
    });
  }
});

const klipyMediaCache = new LRUCache({
  maxSize: 24 * 1024 * 1024,
  ttl: 1000 * 60 * 30,
  ttlAutopurge: true,
  sizeCalculation: (entry) => (entry?.body?.length || 0) + 128,
});

app.get("/api/chat/gif-proxy", async (req, res) => {
  const rawUrl = String(req.query?.url || "").trim();
  if (!isAllowedKlipyMediaUrl(rawUrl)) {
    return res.status(400).send("Invalid KLIPY URL");
  }

  const cached = klipyMediaCache.get(rawUrl);
  if (cached) {
    res.setHeader("Content-Type", cached.contentType);
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.send(cached.body);
  }

  try {
    let targetUrl = rawUrl;
    let upstream = null;
    for (let hops = 0; hops < 4; hops++) {
      upstream = await fetch(targetUrl, {
        redirect: "manual",
        headers: {
          "User-Agent": MOCHI_FALLBACK_UA,
          Accept: "image/webp,image/gif,image/*,*/*;q=0.8",
        },
        signal: AbortSignal.timeout(12000),
      });
      if (upstream.status >= 300 && upstream.status < 400) {
        const loc = upstream.headers.get("location");
        if (!loc) break;
        const resolved = new URL(loc, targetUrl).href;
        if (!isAllowedKlipyMediaUrl(resolved)) {
          return res.status(403).send("Disallowed redirect target");
        }
        targetUrl = resolved;
        continue;
      }
      break;
    }

    if (!upstream || !upstream.ok) {
      return res.status(502).send("Failed to fetch KLIPY media");
    }

    const contentType = (upstream.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!contentType.startsWith("image/")) {
      return res.status(415).send("Unsupported media type");
    }

    const body = Buffer.from(await upstream.arrayBuffer());
    if (body.length === 0 || body.length > 10 * 1024 * 1024) {
      return res.status(413).send("GIF too large");
    }

    if (body.length <= 4 * 1024 * 1024) {
      klipyMediaCache.set(rawUrl, { body, contentType });
    }

    res.setHeader("Content-Type", contentType);
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.send(body);
  } catch {
    return res.status(502).send("Failed to fetch KLIPY media");
  }
});

const chatImageProxyCache = new LRUCache({
  maxSize: 24 * 1024 * 1024,
  ttl: 1000 * 60 * 30,
  ttlAutopurge: true,
  sizeCalculation: (entry) => (entry?.body?.length || 0) + 128,
});

const ALLOWED_IMAGE_PROXY_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/webp",
  "image/avif",
]);

app.get("/api/chat/image-proxy", async (req, res) => {
  const rawUrl = String(req.query?.url || "").trim();
  if (!rawUrl || rawUrl.length > 1000) {
    return res.status(400).send("Invalid image URL");
  }

  const cached = chatImageProxyCache.get(rawUrl);
  if (cached) {
    res.setHeader("Content-Type", cached.contentType);
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.send(cached.body);
  }

  try {
    let targetUrl = rawUrl;
    let upstream = null;
    for (let hops = 0; hops < 4; hops++) {
      const validated = await validatePublicHttpUrl(targetUrl);
      if (!validated || validated.protocol !== "https:") {
        return res.status(403).send("Only public HTTPS image URLs are allowed");
      }
      upstream = await fetch(validated.href, {
        redirect: "manual",
        headers: {
          "User-Agent": MOCHI_FALLBACK_UA,
          Accept: "image/avif,image/webp,image/gif,image/png,image/jpeg,*/*;q=0.5",
        },
        signal: AbortSignal.timeout(12000),
      });
      if (upstream.status >= 300 && upstream.status < 400) {
        const loc = upstream.headers.get("location");
        if (!loc) break;
        targetUrl = new URL(loc, validated.href).href;
        continue;
      }
      break;
    }

    if (!upstream || !upstream.ok) {
      return res.status(502).send("Failed to fetch remote image");
    }

    const contentType = (upstream.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!ALLOWED_IMAGE_PROXY_MIMES.has(contentType)) {
      return res.status(415).send("Unsupported image type");
    }

    const body = await readLimitedResponseBuffer(upstream, 8 * 1024 * 1024);
    if (!body || body.length === 0) {
      return res.status(413).send("Image empty or exceeds 8MB limit");
    }

    if (body.length <= 4 * 1024 * 1024) {
      chatImageProxyCache.set(rawUrl, { body, contentType });
    }
    res.setHeader("Content-Type", contentType);
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.send(body);
  } catch {
    return res.status(502).send("Failed to fetch remote image");
  }
});

const LASTFM_API_KEY = (process.env.LASTFM_API_KEY || process.env.LASTFM_APP_KEY || "").trim();
const LASTFM_API_BASE = (process.env.LASTFM_API_BASE || "https://ws.audioscrobbler.com/2.0/").trim();
const LASTFM_DEFAULT_PLACEHOLDER_HASH = "2a96cbd8b46e442fc41c2b86b821562f";
const lastfmRecentCache = new LRUCache({ max: 500, ttl: 20 * 1000 });
const lastfmInflightFetches = new Map();
const lastfmForceCooldown = new LRUCache({ max: 500, ttl: 5 * 1000 });

function sanitizeLastfmLinkUrl(rawUrl, fallbackUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return fallbackUrl;
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase();
    if (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      (host === "last.fm" || host.endsWith(".last.fm"))
    ) {
      parsed.protocol = "https:";
      return parsed.href;
    }
  } catch {}
  return fallbackUrl;
}

function pickLastfmAlbumArt(images) {
  if (!Array.isArray(images)) return "";
  const rank = { extralarge: 4, mega: 4, large: 3, medium: 2, small: 1 };
  const sorted = [...images]
    .filter((img) => img && typeof img["#text"] === "string" && img["#text"].trim())
    .sort((a, b) => (rank[String(b.size || "").toLowerCase()] || 0) - (rank[String(a.size || "").toLowerCase()] || 0));
  for (const img of sorted) {
    try {
      const parsed = new URL(img["#text"].trim());
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") continue;
      parsed.protocol = "https:";
      if (parsed.href.includes(LASTFM_DEFAULT_PLACEHOLDER_HASH)) continue;
      return parsed.href;
    } catch {}
  }
  return "";
}

async function fetchLastfmRecentTrackAsync(rawUsername, { force = false } = {}) {
  const username = sanitizeLastfmUsernameServer(rawUsername);
  if (!username) return null;
  const profileUrl = `https://www.last.fm/user/${encodeURIComponent(username)}`;

  if (!LASTFM_API_KEY) {
    return {
      username,
      configured: false,
      found: false,
      nowPlaying: false,
      track: null,
      profileUrl,
      fetchedAt: Date.now(),
    };
  }

  const cacheKey = username.toLowerCase();
  const cached = lastfmRecentCache.get(cacheKey);
  if (cached && (!force || lastfmForceCooldown.get(cacheKey))) {
    return cached;
  }

  if (lastfmInflightFetches.has(cacheKey)) {
    return lastfmInflightFetches.get(cacheKey);
  }

  const reqPromise = (async () => {
    try {
      const base = LASTFM_API_BASE.replace(/\/+$/, "") + "/";
      const endpoint = `${base}?method=user.getrecenttracks&user=${encodeURIComponent(
        username,
      )}&api_key=${encodeURIComponent(LASTFM_API_KEY)}&format=json&limit=1`;
      const upstream = await fetch(endpoint, {
        headers: {
          "User-Agent": "sunshineWAVES/1.0 (lastfm-profile-widget)",
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(6000),
      });
      const data = await upstream.json().catch(() => null);

      if (data && typeof data.error === "number") {
        const errCode = data.error;
        const result = {
          username,
          configured: errCode !== 10 && errCode !== 26,
          found: errCode !== 6,
          privateProfile: errCode === 17,
          nowPlaying: false,
          track: null,
          profileUrl,
          fetchedAt: Date.now(),
          error:
            errCode === 6
              ? "Last.fm user not found"
              : errCode === 17
                ? "Recent tracks are private on Last.fm"
                : errCode === 10 || errCode === 26
                  ? "Server Last.fm API key was rejected"
                  : String(data.message || "Last.fm lookup failed"),
        };
        lastfmRecentCache.set(cacheKey, result);
        if (force) lastfmForceCooldown.set(cacheKey, true);
        return result;
      }

      if (!upstream.ok || !data?.recenttracks) {
        if (cached) return cached;
        return {
          username,
          configured: true,
          found: false,
          nowPlaying: false,
          track: null,
          profileUrl,
          fetchedAt: Date.now(),
          error: "Could not reach Last.fm right now",
        };
      }

      const rawTracks = data.recenttracks.track;
      const list = Array.isArray(rawTracks) ? rawTracks : rawTracks ? [rawTracks] : [];
      const activeTrack =
        list.find(
          (t) =>
            t &&
            (t["@attr"]?.nowplaying === "true" || t["@attr"]?.nowplaying === true),
        ) || list[0];

      if (!activeTrack || !activeTrack.name) {
        const emptyResult = {
          username,
          configured: true,
          found: true,
          nowPlaying: false,
          track: null,
          profileUrl,
          fetchedAt: Date.now(),
        };
        lastfmRecentCache.set(cacheKey, emptyResult);
        if (force) lastfmForceCooldown.set(cacheKey, true);
        return emptyResult;
      }

      const nowPlaying = Boolean(
        activeTrack["@attr"]?.nowplaying === "true" ||
          activeTrack["@attr"]?.nowplaying === true,
      );
      const scrobbledUts = Number(activeTrack.date?.uts || 0);
      const track = {
        name: String(activeTrack.name || "").trim().slice(0, 180),
        artist: String(
          activeTrack.artist?.["#text"] ||
            activeTrack.artist?.name ||
            (typeof activeTrack.artist === "string" ? activeTrack.artist : "") ||
            "",
        )
          .trim()
          .slice(0, 140),
        album: String(activeTrack.album?.["#text"] || activeTrack.album?.name || "")
          .trim()
          .slice(0, 140),
        albumArt: pickLastfmAlbumArt(activeTrack.image),
        url: sanitizeLastfmLinkUrl(activeTrack.url, profileUrl),
        nowPlaying,
        scrobbledAt: nowPlaying ? 0 : scrobbledUts > 0 ? scrobbledUts * 1000 : 0,
      };

      const result = {
        username,
        configured: true,
        found: true,
        nowPlaying,
        track,
        profileUrl,
        fetchedAt: Date.now(),
      };
      lastfmRecentCache.set(cacheKey, result);
      if (force) lastfmForceCooldown.set(cacheKey, true);
      return result;
    } catch {
      if (cached) return cached;
      return {
        username,
        configured: true,
        found: false,
        nowPlaying: false,
        track: null,
        profileUrl,
        fetchedAt: Date.now(),
        error: "Could not reach Last.fm right now",
      };
    } finally {
      lastfmInflightFetches.delete(cacheKey);
    }
  })();

  lastfmInflightFetches.set(cacheKey, reqPromise);
  return reqPromise;
}

app.get("/api/chat/lastfm", async (req, res) => {
  await ensureChatMetaReadyAsync();
  res.setHeader("Cache-Control", "no-store, max-age=0");

  const directLastfm = req.query?.lastfmUser !== undefined ? String(req.query.lastfmUser || "") : "";
  const targetUser = req.query?.username !== undefined ? String(req.query.username || "") : "";
  const force = req.query?.force === "1" || req.query?.force === "true";

  let lastfmHandle = "";
  if (directLastfm) {
    lastfmHandle = sanitizeLastfmUsernameServer(directLastfm);
    if (!lastfmHandle) {
      return res.status(400).json({ success: false, error: "Invalid Last.fm username" });
    }
  } else if (targetUser.trim()) {
    const prof = userProfiles.get(targetUser.trim().toLowerCase());
    lastfmHandle = sanitizeLastfmUsernameServer(prof?.customization?.lastfmUsername);
    if (!lastfmHandle) {
      return res.json({
        success: true,
        configured: Boolean(LASTFM_API_KEY),
        linked: false,
        lastfm: null,
      });
    }
  } else {
    return res.status(400).json({ success: false, error: "username or lastfmUser is required" });
  }

  const lastfm = await fetchLastfmRecentTrackAsync(lastfmHandle, { force });
  return res.json({
    success: true,
    configured: Boolean(LASTFM_API_KEY),
    linked: true,
    lastfm,
  });
});

app.post("/api/chat/moderate", async (req, res) => {
  try {
    const { text, openaiOnly } = req.body || {};
    const result = await moderateTextWithOpenAI(text, { openaiOnly: Boolean(openaiOnly) });
    res.json({ success: true, configured: isOpenAIModerationConfigured(), ...result });
  } catch (err) {
    res.status(500).json({ success: false, blocked: false, flagged: false, error: err.message });
  }
});

const CHAT_MEDIA_MAX_BYTES = 2.5 * 1024 * 1024;
const CHAT_UPLOAD_ALLOWED_MIMES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);
const chatUploadedMediaCache = new LRUCache({
  max: 180,
  maxSize: 40 * 1024 * 1024,
  ttl: 1000 * 60 * 60 * 6,
  ttlAutopurge: true,
  sizeCalculation: (entry) => (entry?.body?.length || 0) + 128,
});

const CHAT_MEDIA_SHARD_COUNT = 32;
const CHAT_MEDIA_SHARD_MAX_ITEMS = 6;
const CHAT_MEDIA_SHARD_MAX_JSON_BYTES = 1100 * 1024;
const chatMediaShardUserIds = new Map();
const chatMediaShardQueues = new Map();

function getChatMediaShardName(id) {
  let hash = 0;
  const s = String(id || "");
  for (let i = 0; i < s.length; i++) {
    hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
  }
  return `${RESERVED_MEDIA_SHARD_PREFIX}${hash % CHAT_MEDIA_SHARD_COUNT}`;
}

async function withChatMediaShardLock(shardName, fn) {
  const prev = chatMediaShardQueues.get(shardName) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  chatMediaShardQueues.set(shardName, next);
  try {
    return await next;
  } finally {
    if (chatMediaShardQueues.get(shardName) === next) {
      chatMediaShardQueues.delete(shardName);
    }
  }
}

async function getChatMediaShardUserId(shardName, { createIfMissing = false } = {}) {
  if (!USE_SUPABASE_CLOUDSYNC) return null;
  if (chatMediaShardUserIds.has(shardName)) {
    return chatMediaShardUserIds.get(shardName);
  }
  const lower = String(shardName || "").trim().toLowerCase();
  if (!lower) return null;
  try {
    const sel = await aivenDb.query(
      "SELECT id FROM public.cloudsync_users WHERE username_lower = $1 LIMIT 1",
      [lower],
    );
    const existingId = Number(sel.rows?.[0]?.id || 0) || null;
    if (existingId) {
      chatMediaShardUserIds.set(shardName, existingId);
      return existingId;
    }
    if (!createIfMissing) return null;

    const cre = await aivenDb.query(
      "INSERT INTO public.cloudsync_users (username, username_lower, password_hash, token_version) VALUES ($1, $2, $3, 1) ON CONFLICT (username_lower) DO UPDATE SET username = EXCLUDED.username RETURNING id",
      [shardName, lower, "!locked_system_kv_account!"],
    );
    const createdId = Number(cre.rows?.[0]?.id) || null;
    if (createdId) {
      chatMediaShardUserIds.set(shardName, createdId);
      return createdId;
    }
    return null;
  } catch (err) {
    console.warn("Aiven chat_media shard lookup warning:", err?.message);
    return null;
  }
}

async function persistChatMediaRemoteAsync(id, entry) {
  if (!USE_SUPABASE_CLOUDSYNC) return false;
  try {
    await ensureChatMetaReadyAsync();
  } catch {}

  if (supabaseHasAppKvTable !== false) {
    try {
      await aivenDb.query(
        "INSERT INTO public.app_kv (k, v, updated_at) VALUES ($1, $2, NOW()) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v, updated_at = EXCLUDED.updated_at",
        [`chat_media_${id}`, JSON.stringify(entry)],
      );
      supabaseHasAppKvTable = true;
      return true;
    } catch (err) {
      if (err?.code === "42P01") {
        supabaseHasAppKvTable = false;
      } else {
        console.warn("Aiven app_kv chat_media write warning:", err?.message);
      }
    }
  }

  // Fallback to cloudsync_sync shards if app_kv is unavailable
  const shardName = getChatMediaShardName(id);
  return await withChatMediaShardLock(shardName, async () => {
    try {
      const uid = await getChatMediaShardUserId(shardName, { createIfMissing: true });
      if (!uid) return false;
      let items = chatMediaShardItemsCache.get(shardName);
      if (!Array.isArray(items)) {
        const existingRes = await aivenDb.query(
          "SELECT payload_json FROM public.cloudsync_sync WHERE user_id = $1 LIMIT 1",
          [uid],
        );
        items = [];
        const existingPayload = existingRes.rows?.[0]?.payload_json || null;
        if (existingPayload) {
          try {
            const parsed = JSON.parse(String(existingPayload));
            if (Array.isArray(parsed?.items)) items = parsed.items;
          } catch {}
        }
      }
      const filtered = items.filter((it) => it && it.id !== id);
      const nextItems = [{ id, ...entry }, ...filtered].slice(0, CHAT_MEDIA_SHARD_MAX_ITEMS);
      let serialized = JSON.stringify({ items: nextItems });
      while (nextItems.length > 1 && serialized.length > CHAT_MEDIA_SHARD_MAX_JSON_BYTES) {
        nextItems.pop();
        serialized = JSON.stringify({ items: nextItems });
      }
      await aivenDb.query(
        "INSERT INTO public.cloudsync_sync (user_id, payload_json, updated_at) VALUES ($1, $2, NOW()) ON CONFLICT (user_id) DO UPDATE SET payload_json = EXCLUDED.payload_json, updated_at = EXCLUDED.updated_at",
        [uid, serialized],
      );
      chatMediaShardItemsCache.set(shardName, nextItems);
      return true;
    } catch (err) {
      console.warn("Aiven sharded chat_media write warning:", err?.message);
      return false;
    }
  });
}

async function loadChatMediaRemoteAsync(id) {
  if (!USE_SUPABASE_CLOUDSYNC) return null;
  try {
    await ensureChatMetaReadyAsync();
  } catch {}

  if (supabaseHasAppKvTable !== false) {
    try {
      const res = await aivenDb.query(
        "SELECT v FROM public.app_kv WHERE k = $1 LIMIT 1",
        [`chat_media_${id}`],
      );
      const valStr = res.rows?.[0]?.v;
      if (valStr) {
        const parsed = JSON.parse(valStr);
        if (parsed?.dataB64 && CHAT_UPLOAD_ALLOWED_MIMES.has(parsed.mime)) {
          return parsed;
        }
      }
    } catch (err) {
      if (err?.code === "42P01") {
        supabaseHasAppKvTable = false;
      }
    }
  }

  try {
    const shardName = getChatMediaShardName(id);
    let shardItems = chatMediaShardItemsCache.get(shardName);
    if (!Array.isArray(shardItems)) {
      const uid = await getChatMediaShardUserId(shardName, { createIfMissing: false });
      if (!uid) return null;
      const rowRes = await aivenDb.query(
        "SELECT payload_json FROM public.cloudsync_sync WHERE user_id = $1 LIMIT 1",
        [uid],
      );
      const payloadJson = rowRes.rows?.[0]?.payload_json || null;
      if (!payloadJson) return null;
      const parsed = JSON.parse(String(payloadJson));
      if (!Array.isArray(parsed?.items)) return null;
      shardItems = parsed.items;
      chatMediaShardItemsCache.set(shardName, shardItems);
    }
    const found = shardItems.find((it) => it && it.id === id);
    if (found?.dataB64 && CHAT_UPLOAD_ALLOWED_MIMES.has(found.mime)) {
      return found;
    }
  } catch {}
  return null;
}

function sendChatMediaResponse(res, mime, body) {
  res.setHeader("Content-Type", mime);
  res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  return res.send(body);
}

function detectUploadedImageMime(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
  if (
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    return "image/gif";
  }
  if (
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

function isAllowedChatImageUrl(rawUrl) {
  const s = String(rawUrl || "").trim();
  if (!s) return false;
  if (/^\/api\/chat\/media\/cimg_[a-zA-Z0-9_-]{4,64}(?:\?[^#]*)?$/.test(s)) {
    return true;
  }
  if (s.length <= 450 * 1024 && /^data:image\/(jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(s)) {
    return true;
  }
  return false;
}

async function moderateImageWithOpenAI(dataUrl) {
  if (!isOpenAIModerationConfigured()) {
    return { blocked: false, flagged: false };
  }
  try {
    const response = await fetch("https://api.openai.com/v1/moderations", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${OPENAI_MODERATION_API_KEY}`,
      },
      body: JSON.stringify({
        model: "omni-moderation-latest",
        input: [{ type: "image_url", image_url: { url: dataUrl } }],
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      const errSnippet = await response.text().catch(() => "");
      console.warn(
        `[openai-image-mod] HTTP ${response.status} from OpenAI moderations API:`,
        errSnippet.slice(0, 200),
      );
      return { blocked: false, flagged: false };
    }
    const data = await response.json();
    const result = data?.results?.[0];
    if (result?.categories) {
      const cats = result.categories || {};
      const scores = result.category_scores || {};
      const strictCategories = [
        "sexual",
        "sexual/minors",
        "self-harm",
        "self-harm/intent",
        "self-harm/instructions",
        "violence/graphic",
        "illicit/violent",
      ];
      const triggered = strictCategories.filter(
        (cat) => cats[cat] === true || (typeof scores[cat] === "number" && scores[cat] >= 0.65),
      );
      if (triggered.length > 0) {
        return {
          blocked: true,
          flagged: true,
          category: triggered[0],
          reason: `image blocked by moderation (${triggered.join(", ")}).`,
        };
      }
    }
  } catch (err) {
    console.warn("[openai-image-mod] request skipped:", err?.message || err);
  }
  return { blocked: false, flagged: false };
}

const adImageModCache = new Map(); // url -> { flagged: boolean, category: string, expiresAt: number }
const AD_IMAGE_MOD_TTL_MS = 6 * 60 * 60 * 1000;
const AD_IMAGE_MOD_INFLIGHT = new Map();
const AD_HTTP_URL_RE = new RegExp("^https?://", "i");
const AD_DATA_IMG_RE = new RegExp("^data:image/(jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=]+$", "i");

async function moderateAdImageUrlWithOpenAI(rawInput) {
  const clean = String(rawInput || "").trim();
  const isDataImg = AD_DATA_IMG_RE.test(clean) && clean.length <= 450000;
  const isHttpImg = AD_HTTP_URL_RE.test(clean) && clean.length <= 1200;
  if (!clean || (!isDataImg && !isHttpImg)) {
    return { flagged: false, category: "" };
  }
  const cacheKey = isDataImg
    ? "data:" + crypto.createHash("sha256").update(clean).digest("hex").slice(0, 32)
    : clean;
  const now = Date.now();
  const cached = adImageModCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return { flagged: cached.flagged, category: cached.category };
  }
  if (!isOpenAIModerationConfigured()) {
    return { flagged: false, category: "" };
  }
  if (AD_IMAGE_MOD_INFLIGHT.has(cacheKey)) {
    return AD_IMAGE_MOD_INFLIGHT.get(cacheKey);
  }

  const promise = (async () => {
    try {
      let effectivePayload = clean;
      let fallbackHttpUrl = "";
      if (isHttpImg) {
        const validated = await validatePublicHttpUrl(clean);
        if (!validated) return { flagged: false, category: "" };
        fallbackHttpUrl = validated.href;
        effectivePayload = validated.href;
        // Fetch JPEG/PNG/WebP (NEVER AVIF — OpenAI rejects image/avif!)
        try {
          const imgRes = await fetch(validated.href, {
            headers: {
              "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
              Accept: "image/jpeg, image/png, image/webp;q=0.8, image/gif;q=0.5",
            },
            signal: AbortSignal.timeout(6000),
          });
          const ct = String(imgRes.headers.get("content-type") || "").toLowerCase().split(";")[0].trim();
          const supportedMime =
            ct === "image/jpeg" || ct === "image/jpg" || ct === "image/png" || ct === "image/webp" || ct === "image/gif";
          if (imgRes.ok && (supportedMime || ct === "application/octet-stream")) {
            const arr = await imgRes.arrayBuffer();
            if (arr.byteLength > 0 && arr.byteLength <= 2 * 1024 * 1024) {
              const mime = supportedMime ? (ct === "image/jpg" ? "image/jpeg" : ct) : "image/jpeg";
              effectivePayload = "data:" + mime + ";base64," + Buffer.from(arr).toString("base64");
            }
          }
        } catch {}
      }

      const callMod = async (imageUrlPayload) => {
        const response = await fetch("https://api.openai.com/v1/moderations", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer " + OPENAI_MODERATION_API_KEY,
          },
          body: JSON.stringify({
            model: "omni-moderation-latest",
            input: [{ type: "image_url", image_url: { url: imageUrlPayload } }],
          }),
          signal: AbortSignal.timeout(8000),
        });
        if (!response.ok) return null;
        return response.json();
      };

      let data = await callMod(effectivePayload);
      if (!data && fallbackHttpUrl && effectivePayload !== fallbackHttpUrl) {
        data = await callMod(fallbackHttpUrl);
      }

      // 100% FREE OpenAI omni-moderation-latest only (zero paid chat/vision calls)
      const result = data?.results?.[0];
      let flagged = false;
      let category = "";
      if (result?.categories) {
        const cats = result.categories || {};
        const scores = result.category_scores || {};
        if (
          result.flagged === true ||
          cats["sexual"] === true ||
          cats["sexual/minors"] === true ||
          cats["violence"] === true ||
          cats["violence/graphic"] === true ||
          cats["self-harm"] === true ||
          cats["self-harm/intent"] === true ||
          cats["self-harm/instructions"] === true ||
          cats["illicit/violent"] === true ||
          (typeof scores["sexual"] === "number" && scores["sexual"] >= 0.015) ||
          (typeof scores["sexual/minors"] === "number" && scores["sexual/minors"] >= 0.005) ||
          (typeof scores["violence"] === "number" && scores["violence"] >= 0.08) ||
          (typeof scores["violence/graphic"] === "number" && scores["violence/graphic"] >= 0.05) ||
          (typeof scores["self-harm"] === "number" && scores["self-harm"] >= 0.05) ||
          (typeof scores["illicit"] === "number" && scores["illicit"] >= 0.2) ||
          (typeof scores["harassment"] === "number" && scores["harassment"] >= 0.25)
        ) {
          flagged = true;
          category =
            (typeof scores["sexual"] === "number" && scores["sexual"] >= 0.015) || cats["sexual"]
              ? "sexual"
              : "inappropriate";
        }
      }

      if (adImageModCache.size > 2000) {
        const firstKey = adImageModCache.keys().next().value;
        if (firstKey) adImageModCache.delete(firstKey);
      }
      adImageModCache.set(cacheKey, { flagged, category, expiresAt: Date.now() + AD_IMAGE_MOD_TTL_MS });
      return { flagged, category };
    } catch {
      return { flagged: false, category: "" };
    } finally {
      AD_IMAGE_MOD_INFLIGHT.delete(cacheKey);
    }
  })();

  AD_IMAGE_MOD_INFLIGHT.set(cacheKey, promise);
  return promise;
}

const AD_UNSAFE_TEXT_RE = new RegExp("\\b(melbet|1xbet|bovada|casino|slots?|jackpot|roulette|poker|betting|sportsbook|wager|bonus\\s*\\$|first\\s+deposit|dating|singles|hookup|flirt|horny|sexy|nude|adult|camgirl|onlyfans|lonely|meet\\s+girls|hot\\s+girls|local\\s+girls|18\\+|nsfw)\\b", "i");

app.post("/api/ads/moderate-images", async (req, res) => {
  try {
    const rawUrls = Array.isArray(req.body?.urls) ? req.body.urls : [];
    const adText = String(req.body?.text || "").slice(0, 800);
    const textFlagged = Boolean(adText && AD_UNSAFE_TEXT_RE.test(adText));
    const uniqueUrls = Array.from(
      new Set(
        rawUrls
          .map((u) => String(u || "").trim())
          .filter((u) => (AD_HTTP_URL_RE.test(u) && u.length <= 1200) || (AD_DATA_IMG_RE.test(u) && u.length <= 450000))
      )
    ).slice(0, 8);
    if (textFlagged) {
      return res.json({
        success: true,
        configured: isOpenAIModerationConfigured(),
        checked: Math.max(1, uniqueUrls.length),
        flagged: true,
        flaggedUrls: uniqueUrls,
      });
    }
    if (uniqueUrls.length === 0 || !isOpenAIModerationConfigured()) {
      return res.json({
        success: true,
        configured: isOpenAIModerationConfigured(),
        checked: uniqueUrls.length,
        flagged: false,
        flaggedUrls: [],
      });
    }
    const checks = await Promise.all(
      uniqueUrls.map(async (url) => ({ url, ...(await moderateAdImageUrlWithOpenAI(url)) }))
    );
    const flaggedUrls = checks.filter((c) => c.flagged).map((c) => c.url);
    return res.json({
      success: true,
      configured: true,
      checked: uniqueUrls.length,
      flagged: flaggedUrls.length > 0,
      flaggedUrls,
    });
  } catch {
    return res.json({ success: true, configured: isOpenAIModerationConfigured(), checked: 0, flagged: false, flaggedUrls: [] });
  }
});

app.post("/api/chat/upload-image", async (req, res) => {
  ensureChatMetaLoaded();
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    if (!authUser) {
      return res.status(401).json({ success: false, error: "Sign in to CloudSync to upload images" });
    }
    const authorKey = authUser.username.toLowerCase();
    const activeTimeout = getActiveTimeout(authorKey);
    if (activeTimeout) {
      return res.status(403).json({
        success: false,
        timedOut: true,
        until: activeTimeout.until,
        error: "You cannot upload images while timed out",
      });
    }

    const rawDataUrl = String(req.body?.dataUrl || "").trim();
    const match = /^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,([A-Za-z0-9+/=\r\n]+)$/i.exec(rawDataUrl);
    if (!match) {
      return res.status(400).json({ success: false, error: "Only JPEG, PNG, WebP, or GIF image uploads are supported" });
    }

    const cleanB64 = match[2].replace(/\s+/g, "");
    const buf = Buffer.from(cleanB64, "base64");
    if (!buf || buf.length === 0 || buf.length > CHAT_MEDIA_MAX_BYTES) {
      return res.status(413).json({ success: false, error: "Image exceeds 2.5MB upload limit" });
    }

    const detectedMime = detectUploadedImageMime(buf);
    if (!detectedMime || !CHAT_UPLOAD_ALLOWED_MIMES.has(detectedMime)) {
      return res.status(415).json({ success: false, error: "Unrecognized or unsupported image format" });
    }

    const normalizedDataUrl = `data:${detectedMime};base64,${cleanB64}`;
    const modCheck = await moderateImageWithOpenAI(normalizedDataUrl);
    if (modCheck.flagged) {
      return res.status(400).json({
        success: false,
        flagged: true,
        category: modCheck.category,
        error: modCheck.reason || "Image blocked by moderation",
      });
    }

    const id = `cimg_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    chatUploadedMediaCache.set(id, { body: buf, mime: detectedMime });

    try {
      const db = getSharedCloudSyncDb();
      db.query(
        "INSERT OR REPLACE INTO chat_media (id, author, mime, data_b64, created_at) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)",
      ).run(id, authUser.username, detectedMime, cleanB64);
      db.query(
        "DELETE FROM chat_media WHERE id NOT IN (SELECT id FROM chat_media ORDER BY created_at DESC LIMIT 500)",
      ).run();
    } catch (e) {
      console.warn("SQLite chat_media store warning:", e?.message);
    }

    const mediaEntry = {
      mime: detectedMime,
      dataB64: cleanB64,
      author: authUser.username,
      createdAt: Date.now(),
    };
    let persistedRemotely = await persistChatMediaRemoteAsync(id, mediaEntry);
    if (!persistedRemotely && USE_SUPABASE_CLOUDSYNC) {
      await new Promise((r) => setTimeout(r, 250));
      persistedRemotely = await persistChatMediaRemoteAsync(id, mediaEntry);
    }

    const imageName = typeof req.body?.filename === "string"
      ? req.body.filename.trim().slice(0, 80)
      : "image";
    const resolvedImageUrl =
      USE_SUPABASE_CLOUDSYNC && !persistedRemotely && normalizedDataUrl.length <= 450 * 1024
        ? normalizedDataUrl
        : `/api/chat/media/${id}`;
    res.json({
      success: true,
      id,
      imageUrl: resolvedImageUrl,
      imageName,
      mime: detectedMime,
      bytes: buf.length,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Image upload failed" });
  }
});

app.get("/api/chat/media/:id", async (req, res) => {
  const id = String(req.params?.id || "").trim();
  if (!/^cimg_[a-zA-Z0-9_-]{4,64}$/.test(id)) {
    return res.status(400).send("Invalid media id");
  }

  const cached = chatUploadedMediaCache.get(id);
  if (cached) {
    return sendChatMediaResponse(res, cached.mime, cached.body);
  }

  try {
    const db = getSharedCloudSyncDb();
    const row = db.query("SELECT mime, data_b64 FROM chat_media WHERE id = ?").get(id);
    if (row?.data_b64 && CHAT_UPLOAD_ALLOWED_MIMES.has(row.mime)) {
      const body = Buffer.from(row.data_b64, "base64");
      chatUploadedMediaCache.set(id, { body, mime: row.mime });
      return sendChatMediaResponse(res, row.mime, body);
    }
  } catch {}

  const remoteMedia = await loadChatMediaRemoteAsync(id);
  if (remoteMedia?.dataB64 && CHAT_UPLOAD_ALLOWED_MIMES.has(remoteMedia.mime)) {
    const body = Buffer.from(remoteMedia.dataB64, "base64");
    chatUploadedMediaCache.set(id, { body, mime: remoteMedia.mime });
    try {
      getSharedCloudSyncDb()
        .query(
          "INSERT OR REPLACE INTO chat_media (id, author, mime, data_b64, created_at) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)",
        )
        .run(id, String(remoteMedia.author || ""), remoteMedia.mime, remoteMedia.dataB64);
    } catch {}
    return sendChatMediaResponse(res, remoteMedia.mime, body);
  }

  res.setHeader("Cache-Control", "no-store, max-age=0");
  return res.status(404).send("Media not found");
});

async function getModActor(req) {
  await ensureChatMetaReadyAsync();
  const keyHeader =
    req.headers["x-admin-key"] ||
    req.query?.adminKey ||
    (req.body && req.body.adminSecret) ||
    "";
  const hasAdminSecret = Boolean(keyHeader && keyHeader === ADMIN_SECRET);
  const authUser = await getAuthenticatedCloudSyncUser(req);
  const usernameLower = authUser ? authUser.username.toLowerCase() : "";
  const role = hasAdminSecret
    ? "owner"
    : authUser
      ? getUserChatRole(authUser.username)
      : "member";
  return {
    hasAdminSecret,
    authUser,
    username: hasAdminSecret && !authUser ? ADMIN_USERNAME : authUser?.username || "",
    usernameLower,
    role,
    isOwner: role === "owner",
    isMod: role === "owner" || role === "mod",
  };
}

app.get("/api/chat/state", async (req, res) => {
  await ensureChatMetaReadyAsync();
  const [authUser, csMap] = await Promise.all([
    getAuthenticatedCloudSyncUser(req),
    getCloudSyncUsersMapAsync().catch(() => new Map()),
  ]);
  const verifiedUserKey = authUser ? authUser.username.toLowerCase() : "";
  if (authUser) touchKnownUser(authUser.username);

  const visibleMessages = chatHistory.filter((m) =>
    canAccessChatChannel(m.channel, verifiedUserKey)
  );
  const stateMessages = trimChatHistoryPerChannel(visibleMessages);

  const userGroups = [];
  if (verifiedUserKey) {
    for (const grp of chatGroups.values()) {
      if (grp && Array.isArray(grp.members) && grp.members.includes(verifiedUserKey)) {
        userGroups.push(grp);
      }
    }
    userGroups.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  const activeVoice = {};
  for (const [roomId, peers] of voiceRooms.entries()) {
    activeVoice[roomId] = Array.from(peers.values());
  }

  const visibleBackgrounds = {};
  for (const [chId, bgUrl] of chatBackgrounds.entries()) {
    if (bgUrl && canAccessChatChannel(chId, verifiedUserKey)) {
      visibleBackgrounds[chId] = bgUrl;
    }
  }

  const presence = getPresenceSnapshot();
  const selfRole = authUser ? getUserChatRole(authUser.username) : "member";
  const selfTimeout = authUser ? getActiveTimeout(authUser.username) : null;

  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.json({
    success: true,
    serverNow: Date.now(),
    messages: stateMessages,
    hasMoreMessages: visibleMessages.length > stateMessages.length,
    presenceAt: presence.snapshotAt,
    usersLoaded: presence.usersLoaded,
    totalUsersCount: presence.totalUsersCount,
    channels: getVisibleChatChannels(verifiedUserKey),
    chatBackgrounds: visibleBackgrounds,
    groups: userGroups,
    voiceRooms: activeVoice,
    onlineUsers: presence.onlineUsers,
    offlineUsers: presence.offlineUsers,
    registeredUsers: presence.registeredUsers,
    staffMods: getCanonicalStaffMods(csMap),
    ownerUsers: getCanonicalOwnerUsers(csMap),
    goatUsers: presence.goatUsers,
    cookieMasterUsers: presence.cookieMasterUsers || [],
    clans: typeof getPublicClansListServer === "function" ? getPublicClansListServer() : [],
    selfClan: verifiedUserKey && typeof getUserClanSummaryServer === "function" ? getUserClanSummaryServer(verifiedUserKey) : null,
    selfRole,
    selfTimeout,
    selfCreatedAt: authUser ? getUserAccountCreatedAtMs(authUser.username) : 0,
  });
});

// Lightweight exact user count endpoint (HEAD count=exact, 60s server cache, 25s degraded fallback)
app.get("/api/users/count", async (_req, res) => {
  const count = await getCloudSyncUsersCountAsync().catch(() => getCloudSyncUsersCountSync());
  res.setHeader("Cache-Control", "public, max-age=15, stale-while-revalidate=45");
  res.json({
    success: true,
    count,
    cachedUntil: cloudSyncCountCache.expiresAt || Date.now() + USERS_CACHE_TTL_MS,
  });
});

// Paginated user directory endpoint (strict max limit=50, 60s per-page cache)
app.get(["/api/users", "/api/cloudsync/users"], async (req, res) => {
  const limit = Math.min(Math.max(1, Number(req.query.limit) || USERS_DIR_PAGE_SIZE), USERS_DIR_PAGE_SIZE);
  const page = Math.max(1, Number(req.query.page) || 1);
  const offset =
    req.query.offset !== undefined
      ? Math.max(0, Number(req.query.offset) || 0)
      : (page - 1) * limit;
  const cacheKey = `${limit}:${offset}`;
  const now = Date.now();
  const cachedPage = usersPageCache.get(cacheKey);
  if (cachedPage && now < cachedPage.expiresAt) {
    res.setHeader("Cache-Control", "public, max-age=15, stale-while-revalidate=45");
    return res.json(cachedPage.data);
  }
  let pagePromise = usersPageInFlight.get(cacheKey);
  if (!pagePromise) {
    pagePromise = (async () => {
      try {
        const [totalCount, rows] = await Promise.all([
          getCloudSyncUsersCountAsync().catch(() => getCloudSyncUsersCountSync()),
          offset === 0 && cloudSyncUsersCache.map && Date.now() < cloudSyncUsersCache.expiresAt
            ? Promise.resolve(Array.from(cloudSyncUsersCache.map.values()).slice(0, limit))
            : isSupabaseDegraded() && cachedPage
              ? Promise.resolve(cachedPage.data.users)
              : dbListUsers({ limit, offset }).catch(() => cachedPage?.data?.users || []),
        ]);
        const users = (rows || []).map((r) => ({
          id: Number(r.id) || 0,
          username: String(r.username || "").trim(),
          createdAt: r.created_at || r.createdAt || null,
        })).filter(
          (u) =>
            u.username &&
            !isReservedSystemUsername(u.username) &&
            !isAccountHiddenFromDirectory(u.username)
        );
        const payload = {
          success: true,
          users,
          totalCount,
          page,
          limit,
          offset,
          hasMore: offset + users.length < totalCount,
        };
        if (usersPageCache.size > 100) usersPageCache.clear();
        usersPageCache.set(cacheKey, {
          data: payload,
          expiresAt: Date.now() + (isSupabaseDegraded() ? SUPABASE_DEGRADED_COOLDOWN_MS : USERS_CACHE_TTL_MS),
        });
        return payload;
      } finally {
        usersPageInFlight.delete(cacheKey);
      }
    })();
    usersPageInFlight.set(cacheKey, pagePromise);
  }
  const payload = await pagePromise;
  res.setHeader("Cache-Control", "public, max-age=15, stale-while-revalidate=45");
  return res.json(payload);
});

// --- Agentic Cookie AI (OpenRouter: openrouter/free) ---
const OPENROUTER_API_KEY = String(process.env.OPENROUTER_API_KEY || "").trim();
const OPENROUTER_MODEL = "openrouter/free";

// PostHog AI Observability: manual $ai_generation capture around the OpenRouter fetch below.
const POSTHOG_AI_TOKEN = String(process.env.VITE_PUBLIC_POSTHOG_PROJECT_TOKEN || "").trim();
const POSTHOG_AI_HOST = String(process.env.VITE_PUBLIC_POSTHOG_HOST || "").trim();
const posthogAiClient = POSTHOG_AI_TOKEN
  ? new PostHog(POSTHOG_AI_TOKEN, { ...(POSTHOG_AI_HOST ? { host: POSTHOG_AI_HOST } : {}) })
  : null;
if (!posthogAiClient && NODE_ENV !== "production") {
  console.warn(
    "VITE_PUBLIC_POSTHOG_PROJECT_TOKEN variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once VITE_PUBLIC_POSTHOG_PROJECT_TOKEN is configured",
  );
}

// PostHog Logs: a dedicated OTel LoggerProvider/logger used only for the purpose-written lines below.
// Existing console output and loggers are intentionally NOT routed through this exporter.
let posthogLoggerProvider = null;
let posthogLogger = null;
if (POSTHOG_AI_TOKEN && POSTHOG_AI_HOST) {
  try {
    posthogLoggerProvider = new LoggerProvider({
      resource: resourceFromAttributes({ "service.name": "operation-cookie-server" }),
      processors: [
        new BatchLogRecordProcessor(
          new OTLPLogExporter({
            url: `${POSTHOG_AI_HOST.replace(/\/+$/, "")}/i/v1/logs`,
            headers: { Authorization: `Bearer ${POSTHOG_AI_TOKEN}` },
          }),
        ),
      ],
    });
    posthogLogger = posthogLoggerProvider.getLogger("operation-cookie-server");
  } catch {
    posthogLoggerProvider = null;
    posthogLogger = null;
  }
}
function emitPosthogLog(severityText, body, attributes = {}) {
  if (!posthogLogger) return;
  try {
    posthogLogger.emit({ severityText, body, attributes });
  } catch {}
}

function toPosthogAiId(raw, fallbackPrefix = "cookie-ai") {
  const cleaned = String(raw || "").replace(/[^A-Za-z0-9\-_~.@()!':|]/g, "_").slice(0, 100);
  return cleaned || `${fallbackPrefix}-${crypto.randomUUID()}`;
}

function capturePosthogAiGeneration(analytics, props) {
  if (!posthogAiClient) return;
  try {
    const traceId = analytics.traceId;
    const hasUser = Boolean(analytics.userId);
    const payload = {
      distinctId: hasUser ? String(analytics.userId) : traceId,
      event: "$ai_generation",
      properties: {
        $ai_trace_id: traceId,
        $ai_session_id: analytics.sessionId || null,
        $ai_span_name: analytics.source || "cookie_ai_chat",
        $ai_provider: "openrouter",
        $ai_base_url: "https://openrouter.ai/api/v1",
        $ai_request_url: "https://openrouter.ai/api/v1/chat/completions",
        $ai_temperature: 0.7,
        $ai_max_tokens: 700,
        $ai_stream: false,
        ...(hasUser ? {} : { $process_person_profile: false }),
        ...props,
      },
    };
    if (typeof posthogAiClient.captureAi === "function") posthogAiClient.captureAi(payload);
    else posthogAiClient.capture(payload);
  } catch {}
}
const AI_BOT_USERNAME = "cookieai";
const AI_BOT_BIO =
  "ask questions, open sites in the proxy, launch games, or build 2d & 3d games in creative studio.";
const AI_BOT_STATUS = "assistant";
const AI_BOT_CUSTOMIZATION = {
  displayName: "cookie ai",
  avatarEmoji: "",
  avatarColor: "#334155",
  avatarSecondary: "#0f172a",
  nameColor: "#e2e8f0",
  nameStyle: "solid",
  nameFont: "default",
  cardTheme: "midnight",
};

const aiRateLimitMap = new Map(); // key -> number[] timestamps
function checkAiRateLimit(key) {
  const now = Date.now();
  const windowMs = 60 * 1000;
  const maxPerMin = 16;
  const arr = (aiRateLimitMap.get(key) || []).filter((t) => now - t < windowMs);
  if (arr.length >= maxPerMin) return false;
  arr.push(now);
  aiRateLimitMap.set(key, arr);
  return true;
}

function buildCookieAiSystemPrompt(username, context = {}) {
  const theme = context?.theme ? String(context.theme) : "default";
  const coins = Number.isFinite(Number(context?.coins)) ? Number(context.coins) : null;
  return [
    "You are Cookie AI, the built-in assistant for Operation Cookie (a web proxy, games library, chatroom, and Creative Studio with 2D/3D Lua editors and a synth sequencer).",
    username ? `You are chatting with @${username}.` : "You are chatting with an Operation Cookie visitor.",
    `Current user context: site theme="${theme}"${coins !== null ? `, cookie coins=${coins}` : ""}.`,
    "NEVER mention OpenRouter or any third-party AI provider.",
    "TONE & ANTI-SLOP RULES: Sound like a normal, sharp, chill person — direct and concise. Do NOT use AI filler or hype phrases ('Sure thing!', 'Certainly!', 'Happy to help!', 'Let's dive in', 'unleash', 'elevate', 'seamlessly', 'magical'), avoid unnecessary exclamation marks, and do not spam emojis.",
    "CONVERSATION FIRST: Always write a normal human reply. Only emit an [[ACTION:...]] tag when the user explicitly asks you to open, launch, navigate to, switch, toggle, or build something right now.",
    "If the user is just chatting, saying hi, or asking how something works, reply normally with zero [[ACTION:...]] tags.",
    "When an action IS explicitly requested, write a brief natural reply first, then append the action tag(s) at the end using this exact syntax:",
    "  [[ACTION:open_url|https://example.com]]  (open any URL in proxy browser)",
    "  [[ACTION:web_search|query]]  (search the web in proxy browser)",
    "  [[ACTION:open_home|]]  (return to home screen)",
    "  [[ACTION:open_games|optional search]]  (open Games library)",
    "  [[ACTION:launch_game|game name]]  (search and launch a specific game)",
    "  [[ACTION:random_game|]]  (launch a random game)",
    "  [[ACTION:open_apps|]]  (open Apps library)",
    "  [[ACTION:open_shop|]]  (open Cookie Shop)",
    "  [[ACTION:open_christmas_shop|]]  (open Seasonal Candy Cane Shop)",
    "  [[ACTION:open_cookie_master|]]  (open Cookie Master page)",
    "  [[ACTION:open_studio|discover|mystudio|editor|studio3d|music|htmlupload]]  (open Creative Studio)",
    "  [[ACTION:open_2d_studio|]]  (open 2D Studio + Lua editor)",
    "  [[ACTION:open_3d_studio|]]  (open Roblox-style 3D Studio)",
    "  [[ACTION:open_music_studio|]]  (open FL-style Synth Music Studio DAW)",
    "  [[ACTION:write_2d_lua|-- lua code here]]  (inject a Lua script directly into 2D Studio)",
    "  [[ACTION:write_3d_lua|-- lua code here]]  (inject a Lua script directly into 3D Studio)",
    "  [[ACTION:build_3d_game|Title::style(obby|tower|island|arena)::theme(neon|lava|ice|space|forest|candy)]]  (generate a complete playable 3D game & open it in 3D Studio!)",
    "  [[ACTION:build_2d_game|Title::mode(platformer|shooter|topdown|survivor|gravrunner|flappy)::theme(neon|lava|ice|space|forest|candy)]]  (generate a complete playable 2D game & open it in 2D Studio!)",
    "  [[ACTION:open_chat|]]  (open Chatroom)",
    "  [[ACTION:open_dm|username]]  (open a DM with a user)",
    "  [[ACTION:open_profile|profile|decoration|effect|nameplate|frame|standing|devices]]  (open Profile Settings)",
    "  [[ACTION:open_clans|]]  (open Clans panel)",
    "  [[ACTION:open_settings|appearance|themes|cursors|preferences]]  (open Settings)",
    "  [[ACTION:set_theme|dracula]]  (switch theme: default, catppuccin, nord, rose pine, gruvbox, dracula, synthwave, tokyo night, everforest, kanagawa, solarized, sakura, christmas)",
    "  [[ACTION:toggle_dark_mode|on]]  (on or off)",
    "  [[ACTION:toggle_snow|on]]  (on, off, or toggle Christmas snowfall)",
    "  [[ACTION:music_control|toggle]]  (toggle, play, pause, next, prev for background piano music)",
    "  [[ACTION:new_tab|]]  (open a new proxy tab)",
    "  [[ACTION:close_tabs|]]  (close all open proxy tabs)",
    "  [[ACTION:toggle_fullscreen|]]  (toggle fullscreen mode)",
    "Keep replies natural, conversational, friendly, and concise.",
  ].join("\n");
}

const ALLOWED_AI_ACTIONS = new Set([
  "open_url",
  "web_search",
  "open_home",
  "open_games",
  "launch_game",
  "random_game",
  "open_apps",
  "open_shop",
  "open_christmas_shop",
  "open_cookie_master",
  "open_studio",
  "open_2d_studio",
  "open_3d_studio",
  "open_music_studio",
  "write_2d_lua",
  "write_3d_lua",
  "build_2d_game",
  "build_3d_game",
  "open_chat",
  "open_dm",
  "open_profile",
  "open_clans",
  "open_settings",
  "set_theme",
  "toggle_dark_mode",
  "toggle_snow",
  "music_control",
  "new_tab",
  "close_tabs",
  "toggle_fullscreen",
  "reload_page",
]);

function inferFallbackActionsFromPrompt(userPrompt) {
  const q = String(userPrompt || "").trim();
  const low = q.toLowerCase();
  const out = [];
  if (!low || q.length > 140) return out;
  // Never fire fallback actions on questions or casual conversation
  if (
    q.includes("?") ||
    /^(what|how|why|where|when|who|which|do you|are you|is there|can you explain|tell me|hey|hi|hello|yo|sup)\b/.test(low)
  ) {
    return out;
  }
  // Only fire fallback actions on direct imperative commands at the start of the message
  const isDirectCommand =
    /^(?:please\s+|can you\s+|could you\s+)?(open|go to|launch|switch|change|set|turn|toggle|pause|resume|mute|unmute|close|start|make|build|create|generate)\b/.test(
      low,
    );
  if (!isDirectCommand) return out;

  if (/\b(make|build|create|generate)\b/.test(low) && /\b(game|obby|tower|parkour|shooter|platformer|dungeon)\b/.test(low)) {
    const is3d = /\b(3d|obby|tower|island|parkour)\b/.test(low) && !/\b2d\b/.test(low);
    out.push({ type: is3d ? "build_3d_game" : "build_2d_game", arg: q.slice(0, 120) });
    return out;
  }

  const urlMatch = q.match(/https?:\/\/[^\s]+/i) || q.match(/\b([a-z0-9-]+\.(?:com|org|net|io|gg|tv|edu|gov)(?:\/[^\s]*)?)\b/i);
  if (urlMatch && /\b(open|go to|browse|visit|load)\b/.test(low)) {
    const raw = urlMatch[0];
    out.push({ type: "open_url", arg: /^https?:\/\//i.test(raw) ? raw : `https://${raw}` });
  }
  if (/\b3d\s*(studio|editor)\b/.test(low)) out.push({ type: "open_3d_studio", arg: "" });
  else if (/\b(music\s*studio|daw|synth\s*studio)\b/.test(low)) out.push({ type: "open_music_studio", arg: "" });
  else if (/\b2d\s*(studio|editor)\b/.test(low)) out.push({ type: "open_2d_studio", arg: "" });
  else if (/\b(creative\s*studio|game\s*studio)\b/.test(low)) out.push({ type: "open_studio", arg: "community" });
  else if (/\b(candy\s*shop|christmas\s*shop|seasonal\s*shop)\b/.test(low)) out.push({ type: "open_christmas_shop", arg: "" });
  else if (/\b(cookie\s*master)\b/.test(low)) out.push({ type: "open_cookie_master", arg: "" });
  else if (/\b(cookie\s*shop|open\s+(?:the\s+)?shop)\b/.test(low)) out.push({ type: "open_shop", arg: "" });
  else if (/\brandom\s+game\b/.test(low)) out.push({ type: "random_game", arg: "" });
  else if (/\b(games?\s*library|open\s+games)\b/.test(low)) out.push({ type: "open_games", arg: "" });
  else if (/\b(open\s+apps|apps?\s*library)\b/.test(low)) out.push({ type: "open_apps", arg: "" });
  else if (/\b(account\s*standing|logged.?in\s*devices|profile\s*settings|customize\s*profile)\b/.test(low)) {
    const tab = low.includes("standing") ? "standing" : low.includes("device") ? "devices" : "profile";
    out.push({ type: "open_profile", arg: tab });
  } else if (/\bopen\s+settings\b/.test(low)) {
    out.push({ type: "open_settings", arg: low.includes("theme") ? "themes" : low.includes("cursor") ? "cursors" : "appearance" });
  }

  const themeMatch = low.match(/\btheme(?:\s+to)?\s+(default|catppuccin|nord|rose\s*pine|gruvbox|dracula|synthwave|tokyo\s*night|everforest|kanagawa|solarized|sakura|christmas)\b/);
  if (themeMatch) out.push({ type: "set_theme", arg: themeMatch[1] });
  if (/\b(?:turn|toggle)\s+(?:on|off)?\s*snow(?:fall)?\b/.test(low)) {
    out.push({ type: "toggle_snow", arg: /\boff|stop|disable\b/.test(low) ? "off" : /\bon|start|enable\b/.test(low) ? "on" : "toggle" });
  }
  if (/\b(pause|stop|play|resume|mute|unmute)\s+(?:the\s+)?(?:piano\s+)?music\b/.test(low)) {
    out.push({ type: "music_control", arg: "toggle" });
  }
  if (/\bclose\s+all\s+tabs\b/.test(low)) out.push({ type: "close_tabs", arg: "" });
  if (/\bopen\s+(?:a\s+)?new\s+tab\b/.test(low)) out.push({ type: "new_tab", arg: "" });
  if (/\btoggle\s+fullscreen\b/.test(low)) out.push({ type: "toggle_fullscreen", arg: "" });
  return out.slice(0, 2);
}

function summarizeAiActionsFallback(actions) {
  if (!actions || actions.length === 0) {
    return "what's up? let me know what you need.";
  }
  const first = actions[0];
  const label = String(first.type || "").replace(/_/g, " ");
  return first.arg ? `ran ${label} (${first.arg}).` : `opened ${label}.`;
}

function parseAiActionDirectives(rawText, lastUserPrompt = "") {
  const actions = [];
  const cleaned = String(rawText || "")
    .replace(/\[?\[ACTION:([a-z0-9_]+)(?:\|([^\]]*))?\]\]?/gi, (_m, rawType, rawArg) => {
      const type = String(rawType || "").trim().toLowerCase();
      const arg = String(rawArg || "").trim().slice(0, 1200);
      if (ALLOWED_AI_ACTIONS.has(type) && actions.length < 6) {
        actions.push({ type, arg });
      }
      return "";
    })
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (actions.length === 0 && lastUserPrompt) {
    actions.push(...inferFallbackActionsFromPrompt(lastUserPrompt));
  }
  return { reply: cleaned || summarizeAiActionsFallback(actions), actions };
}

async function callOpenRouterAgentic({ messages, username = "", context = {}, analytics = {} }) {
  if (!OPENROUTER_API_KEY) {
    throw new Error("Cookie AI service is not configured yet");
  }
  const cleanMessages = (Array.isArray(messages) ? messages : [])
    .slice(-14)
    .map((m) => ({
      role: m?.role === "assistant" ? "assistant" : "user",
      content: String(m?.content || "").trim().slice(0, 2000),
    }))
    .filter((m) => m.content.length > 0);

  if (cleanMessages.length === 0) {
    throw new Error("Message cannot be empty");
  }

  const aiAnalytics = {
    userId: analytics.userId || "",
    source: analytics.source,
    sessionId: toPosthogAiId(analytics.sessionId, "cookie-ai-session"),
    traceId: crypto.randomUUID(),
  };
  const aiStartedAt = Date.now();
  let aiInputMessages = [];
  let aiHttpStatus;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 35000);
  try {
    const systemPrompt = buildCookieAiSystemPrompt(username, context);
    aiInputMessages = [{ role: "system", content: systemPrompt }, ...cleanMessages];
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${OPENROUTER_API_KEY}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://operationcookie.org",
        "X-Title": "Operation Cookie",
      },
      body: JSON.stringify({
        model: OPENROUTER_MODEL,
        messages: aiInputMessages,
        max_tokens: 700,
        temperature: 0.7,
      }),
      signal: controller.signal,
    });
    aiHttpStatus = res.status;
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const errMsg = data?.error?.message || data?.error || `AI service HTTP ${res.status}`;
      throw new Error(String(errMsg));
    }
    const rawContent =
      data?.choices?.[0]?.message?.content ||
      data?.choices?.[0]?.text ||
      "";
    capturePosthogAiGeneration(aiAnalytics, {
      $ai_model: String(data?.model || OPENROUTER_MODEL),
      $ai_input: aiInputMessages,
      $ai_input_tokens: data?.usage?.prompt_tokens,
      $ai_output_choices: [{ role: "assistant", content: rawContent }],
      $ai_output_tokens: data?.usage?.completion_tokens,
      $ai_latency: (Date.now() - aiStartedAt) / 1000,
      $ai_http_status: aiHttpStatus,
      $ai_is_error: false,
    });
    emitPosthogLog("info", "cookie ai chat completion succeeded", {
      source: String(aiAnalytics.source || "cookie_ai_chat"),
      model: String(data?.model || OPENROUTER_MODEL),
      latency_ms: Date.now() - aiStartedAt,
      http_status: aiHttpStatus,
      posthogDistinctId: aiAnalytics.userId ? String(aiAnalytics.userId) : undefined,
    });
    const lastUserMsg = [...cleanMessages].reverse().find((m) => m.role === "user")?.content || "";
    const parsed = parseAiActionDirectives(rawContent, lastUserMsg);
    return {
      reply: parsed.reply,
      actions: parsed.actions,
      model: "cookie-ai",
    };
  } catch (err) {
    capturePosthogAiGeneration(aiAnalytics, {
      $ai_model: OPENROUTER_MODEL,
      $ai_input: aiInputMessages,
      $ai_output_choices: [],
      $ai_latency: (Date.now() - aiStartedAt) / 1000,
      $ai_http_status: aiHttpStatus,
      $ai_is_error: true,
      $ai_error: String(err?.message || err).slice(0, 500),
    });
    emitPosthogLog("error", "cookie ai chat completion failed", {
      source: String(aiAnalytics.source || "cookie_ai_chat"),
      error_message: String(err?.message || err).slice(0, 300),
      latency_ms: Date.now() - aiStartedAt,
      http_status: aiHttpStatus,
      posthogDistinctId: aiAnalytics.userId ? String(aiAnalytics.userId) : undefined,
    });
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

app.post("/api/ai/chat", async (req, res) => {
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req).catch(() => null);
    const clientIp = getClientIpSimple(req, req.socket);
    const rateKey = authUser?.username?.toLowerCase() || clientIp || "anon";
    if (!checkAiRateLimit(rateKey)) {
      return res.status(429).json({
        success: false,
        error: "Slow down a bit! Cookie AI is rate-limited to 16 messages per minute.",
      });
    }
    const { messages, context } = req.body || {};
    const result = await callOpenRouterAgentic({
      messages,
      username: authUser?.username || String(context?.username || "").trim(),
      context: context && typeof context === "object" ? context : {},
      analytics: {
        userId: authUser?.id ? String(authUser.id) : "",
        sessionId: context?.conversationId,
        source: "cookie_ai_chat",
      },
    });
    res.setHeader("Cache-Control", "no-store, max-age=0");
    res.json({
      success: true,
      reply: result.reply,
      actions: result.actions,
      model: result.model,
    });
  } catch (err) {
    res.status(502).json({
      success: false,
      error: err?.message || "Cookie AI failed to respond",
    });
  }
});

const aiPuppetChannels = new Set(); // dm channels currently puppeteered by an admin

function makeAiDmChannelId(username) {
  const clean = String(username || "").trim().toLowerCase();
  if (!clean) return "";
  return "dm:" + [clean, AI_BOT_USERNAME].sort().join(":");
}

async function triggerAiBotDmReply(channel, senderUsername, senderUserId = "") {
  // If an admin has taken over Cookie AI for this DM channel, pause auto-LLM replies!
  if (aiPuppetChannels.has(channel)) return;
  try {
    const dmMessages = chatHistory
      .filter((m) => m && m.channel === channel && typeof m.text === "string" && m.text.trim())
      .slice(-10)
      .map((m) => ({
        role: String(m.author || "").toLowerCase() === AI_BOT_USERNAME ? "assistant" : "user",
        content: m.text,
      }));
    if (dmMessages.length === 0) return;

    // Broadcast typing indicator from cookieai
    broadcastChatPayload(channel, {
      type: "chat-event",
      event: "TYPING",
      channel,
      username: AI_BOT_USERNAME,
      isTyping: true,
      at: Date.now(),
    });

    const result = await callOpenRouterAgentic({
      messages: dmMessages,
      username: senderUsername,
      context: { channel },
      analytics: {
        userId: senderUserId ? String(senderUserId) : "",
        sessionId: `cookie-ai-dm:${channel}`,
        source: "cookie_ai_dm",
      },
    });

    const aiNow = nextCanonicalChatTs();
    const aiMsg = {
      id: `msg_${aiNow}_${Math.random().toString(36).slice(2, 8)}`,
      channel,
      author: AI_BOT_USERNAME,
      role: "ai",
      clan: null,
      customization: AI_BOT_CUSTOMIZATION,
      text: result.reply.slice(0, 2000),
      aiActions: Array.isArray(result.actions) && result.actions.length > 0 ? result.actions : undefined,
      aiModel: result.model,
      createdAt: aiNow,
      timestamp: new Date(aiNow).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).toLowerCase(),
    };

    chatHistory.push(aiMsg);
    persistChatHistory();
    broadcastChatPayload(channel, {
      type: "chat-event",
      event: "TYPING",
      channel,
      username: AI_BOT_USERNAME,
      isTyping: false,
      at: Date.now(),
    });
    broadcastChatPayload(channel, {
      type: "chat-event",
      event: "NEW_MESSAGE",
      message: aiMsg,
    });
  } catch (err) {
    broadcastChatPayload(channel, {
      type: "chat-event",
      event: "TYPING",
      channel,
      username: AI_BOT_USERNAME,
      isTyping: false,
      at: Date.now(),
    });
    const errNow = nextCanonicalChatTs();
    const errMsg = {
      id: `msg_${errNow}_${Math.random().toString(36).slice(2, 8)}`,
      channel,
      author: AI_BOT_USERNAME,
      role: "ai",
      clan: null,
      customization: AI_BOT_CUSTOMIZATION,
      text: `sorry, i hit a quick snag (${String(err?.message || "try again in a moment").slice(0, 120)}).`,
      createdAt: errNow,
      timestamp: new Date(errNow).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).toLowerCase(),
    };
    chatHistory.push(errMsg);
    persistChatHistory();
    broadcastChatPayload(channel, {
      type: "chat-event",
      event: "NEW_MESSAGE",
      message: errMsg,
    });
  }
}

// ==================== ADMIN AI PUPPET (REVERSE CHAT & REMOTE ACTIONS) ====================
app.get("/api/admin/ai-puppet/threads", verifyAdmin, (_req, res) => {
  const byUser = new Map();
  for (const m of chatHistory) {
    if (!m || typeof m.channel !== "string" || !m.channel.startsWith("dm:")) continue;
    const parts = m.channel.slice(3).split(":");
    if (!parts.includes(AI_BOT_USERNAME)) continue;
    const other = parts.find((p) => p !== AI_BOT_USERNAME);
    if (!other) continue;
    const prev = byUser.get(other);
    const ts = Number(m.timestamp) || 0;
    if (!prev) {
      byUser.set(other, {
        username: other,
        channel: m.channel,
        lastText: String(m.text || "").slice(0, 100),
        lastAuthor: String(m.author || ""),
        lastAt: ts,
        count: 1,
        puppetActive: aiPuppetChannels.has(m.channel),
      });
    } else {
      prev.count += 1;
      if (ts >= prev.lastAt) {
        prev.lastText = String(m.text || "").slice(0, 100);
        prev.lastAuthor = String(m.author || "");
        prev.lastAt = ts;
      }
    }
  }
  // Include any active puppeted channels that don't have messages yet
  for (const ch of aiPuppetChannels) {
    const parts = ch.slice(3).split(":");
    const other = parts.find((p) => p !== AI_BOT_USERNAME);
    if (other && !byUser.has(other)) {
      byUser.set(other, {
        username: other,
        channel: ch,
        lastText: "(manual takeover active)",
        lastAuthor: AI_BOT_USERNAME,
        lastAt: Date.now(),
        count: 0,
        puppetActive: true,
      });
    }
  }
  const threads = Array.from(byUser.values()).sort((a, b) => b.lastAt - a.lastAt);
  res.json({ success: true, threads });
});

app.get("/api/admin/ai-puppet/messages", verifyAdmin, (req, res) => {
  const target = String(req.query.username || "").trim().toLowerCase();
  if (!target) return res.status(400).json({ success: false, error: "username required" });
  const channel = makeAiDmChannelId(target);
  const messages = chatHistory
    .filter((m) => m && m.channel === channel)
    .slice(-100);
  res.json({
    success: true,
    username: target,
    channel,
    puppetActive: aiPuppetChannels.has(channel),
    messages,
  });
});

app.post("/api/admin/ai-puppet/toggle", verifyAdmin, (req, res) => {
  const target = String(req.body?.username || "").trim().toLowerCase();
  if (!target) return res.status(400).json({ success: false, error: "username required" });
  const channel = makeAiDmChannelId(target);
  const active = Boolean(req.body?.active);
  if (active) aiPuppetChannels.add(channel);
  else aiPuppetChannels.delete(channel);
  res.json({ success: true, username: target, channel, puppetActive: aiPuppetChannels.has(channel) });
});

app.post("/api/admin/ai-puppet/send", verifyAdmin, (req, res) => {
  const target = String(req.body?.username || "").trim().toLowerCase();
  const text = String(req.body?.text || "").trim().slice(0, 2000);
  const rawAction = req.body?.action && typeof req.body.action === "object" ? req.body.action : null;
  if (!target) return res.status(400).json({ success: false, error: "username required" });
  if (!text && !rawAction) {
    return res.status(400).json({ success: false, error: "Provide a message or an action to execute" });
  }

  const channel = makeAiDmChannelId(target);
  // Auto-enable takeover when sending as Cookie AI so the real LLM doesn't clash
  aiPuppetChannels.add(channel);

  const actionObj =
    rawAction && rawAction.type
      ? {
          type: String(rawAction.type).trim().toLowerCase(),
          arg: String(rawAction.arg || "").trim().slice(0, 1200),
        }
      : null;

  let postedMsg = null;
  if (text) {
    const pNow = Date.now();
    postedMsg = {
      id: `msg_${pNow}_${Math.random().toString(36).slice(2, 8)}`,
      channel,
      author: AI_BOT_USERNAME,
      role: "ai",
      clan: null,
      customization: AI_BOT_CUSTOMIZATION,
      text,
      aiActions: actionObj ? [actionObj] : undefined,
      aiModel: "cookie-ai",
      createdAt: pNow,
      timestamp: new Date(pNow).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).toLowerCase(),
    };
    chatHistory.push(postedMsg);
    persistChatHistory();
    broadcastChatPayload(channel, {
      type: "chat-event",
      event: "NEW_MESSAGE",
      message: postedMsg,
    });
  }

  if (actionObj) {
    broadcastToClients(
      {
        type: "ai-puppet-action",
        targetUsername: target,
        action: actionObj,
        at: Date.now(),
      },
      "all",
    );
  }

  res.json({
    success: true,
    channel,
    puppetActive: true,
    message: postedMsg,
    executedAction: actionObj,
  });
});

app.get("/api/chat/user-profile", async (req, res) => {
  await ensureChatMetaReadyAsync();
  const actor = await getModActor(req);
  const rawTarget = (req.query.username || req.query.user || "").toString().trim();
  if (!rawTarget) {
    return res.status(400).json({ success: false, exists: false, error: "username is required" });
  }

  const key = rawTarget.toLowerCase();
  if (
    key === AI_BOT_USERNAME ||
    key === "cookie bot" ||
    key === "cookiebot" ||
    key === "cookie ai" ||
    key === "cookie_ai"
  ) {
    return res.json({
      success: true,
      exists: true,
      profile: {
        id: 0,
        username: AI_BOT_USERNAME,
        role: "ai",
        online: true,
        isAiBot: true,
        game: "cookie ai",
        bio: AI_BOT_BIO,
        statusText: AI_BOT_STATUS,
        customization: AI_BOT_CUSTOMIZATION,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    });
  }
  const { csMap, user: csUser } = await ensureCloudSyncUserInMap(rawTarget);

  // Cross-check against CloudSync database
  if (csMap.size > 0 && !csUser) {
    return res.json({
      success: true,
      exists: false,
      error: `user "@${rawTarget}" does not exist in cloudsync`,
    });
  }
  if (!csUser && isTemporaryGuestName(rawTarget)) {
    return res.json({
      success: true,
      exists: false,
      error: `user "@${rawTarget}" is not a registered cloudsync user`,
    });
  }

  const canonicalName = csUser ? csUser.username : rawTarget;
  const canonicalKey = canonicalName.toLowerCase();
  let prof = userProfiles.get(canonicalKey) || userProfiles.get(key) || {};
  // Egress guard: once app_kv (user_profiles_v2) is hydrated in RAM, only check an already-cached cloudsync_sync blob
  // in RAM (or run if remote KV has not hydrated yet) — never trigger a live Supabase save-file download on profile clicks!
  if (
    (!prof || !hasMeaningfulCustomization(prof.customization)) &&
    csUser?.id > 0 &&
    !isSupabaseDegraded()
  ) {
    const cachedSyncRow = cloudSyncBlobCache.get(Number(csUser.id));
    if (cachedSyncRow?.payload_json) {
      if (
        recoverUserProfileFromSyncPayload(
          canonicalName,
          cachedSyncRow.payload_json,
          cachedSyncRow.updated_at || ""
        )
      ) {
        persistUserProfiles({ updatedKey: key });
        prof = userProfiles.get(key) || {};
      }
    } else if (!hasLoadedRemoteKvSuccessfully) {
      const nowTs = Date.now();
      const lastChecked = Number(singleProfileSyncRecoveryChecked.get(key) || 0);
      if (nowTs - lastChecked > 60_000) {
        singleProfileSyncRecoveryChecked.set(key, nowTs);
        try {
          const syncRow = await dbGetSyncPayload(csUser.id, canonicalName);
          if (
            syncRow?.payload_json &&
            recoverUserProfileFromSyncPayload(canonicalName, syncRow.payload_json, syncRow.updated_at || "")
          ) {
            persistUserProfiles({ updatedKey: key });
            prof = userProfiles.get(key) || {};
          }
        } catch {}
      }
    }
  }
  const presence = getPresenceSnapshot();
  const onlineEntry = presence.onlineUsers.find((u) => u.username.toLowerCase() === key);
  const offlineEntry = presence.offlineUsers.find((u) => u.username.toLowerCase() === key);
  const timeoutEntry = getActiveTimeout(key);

  // Gather per-game leaderboard stats for this user
  let totalSeconds = 0;
  let totalPlays = 0;
  const topGames = [];
  for (const [gameKey, board] of gameLeaderboards.entries()) {
    const entry = board.get(key);
    if (entry && (entry.seconds > 0 || entry.plays > 0)) {
      totalSeconds += Number(entry.seconds) || 0;
      totalPlays += Number(entry.plays) || 0;
      topGames.push({
        game: gameKey,
        seconds: Number(entry.seconds) || 0,
        plays: Number(entry.plays) || 0,
        highScore: Number(entry.highScore) || 0,
        lastPlayed: entry.lastPlayed,
      });
    }
  }
  topGames.sort((a, b) => b.seconds - a.seconds || b.plays - a.plays);

  await Promise.all([
    getMergedStudioGamesAsync().catch(() => publishedStudioGames),
    getMergedStudiosAsync().catch(() => customStudios),
  ]);
  const userStudio =
    customStudios.find((s) => (s.owner || "").toLowerCase() === key) || null;
  const userPublishedGames = publishedStudioGames.filter(
    (g) => (g.author || "").toLowerCase() === key
  );
  const linkedLastfmUser = sanitizeLastfmUsernameServer(prof?.customization?.lastfmUsername);
  const lastfmState = linkedLastfmUser
    ? await fetchLastfmRecentTrackAsync(linkedLastfmUser).catch(() => null)
    : null;

  res.json({
    success: true,
    exists: true,
    profile: {
      username: canonicalName,
      createdAt: csUser ? csUser.createdAt : null,
      cloudSyncVerified: Boolean(csUser),
      bio: prof.bio || "",
      statusText: prof.statusText || "",
      customization: prof.customization || null,
      lastfmConfigured: Boolean(LASTFM_API_KEY),
      lastfm: lastfmState,
      role: getUserChatRole(canonicalName),
      isGoat: goatUsers.has(key),
      isTimedOut: Boolean(timeoutEntry),
      timeoutUntil: timeoutEntry ? timeoutEntry.until : 0,
      timeoutReason: timeoutEntry ? timeoutEntry.reason || "" : "",
      online: Boolean(onlineEntry),
      game: onlineEntry ? onlineEntry.game || "browsing" : "",
      isPlayingGame: Boolean(onlineEntry?.isPlayingGame),
      gameStartedAt: Number(onlineEntry?.gameStartedAt) || 0,
      listeningTrack: onlineEntry?.listeningTrack || null,
      lastSeen: onlineEntry?.lastSeen || offlineEntry?.lastSeen || 0,
      stats: {
        totalSeconds,
        totalPlays,
        gamesPlayedCount: topGames.length,
        topGames: topGames.slice(0, 6),
      },
      studio: userStudio
        ? {
            name: userStudio.name,
            tagline: userStudio.tagline,
            color: userStudio.color,
            icon: userStudio.icon,
          }
        : null,
      publishedGamesCount: userPublishedGames.length,
      clan: typeof getUserClanSummaryServer === "function" ? getUserClanSummaryServer(canonicalKey || key) : null,
      achievements: getUserAchievementsSummaryServer(canonicalKey || key),
      ...(actor.isMod
        ? {
            isShadowbanned: isAccountPausedOrBanned(canonicalKey) || isAccountShadowbanned(canonicalKey),
            isPaused: isAccountPausedOrBanned(canonicalKey),
            isLegacyShadowbanned: isAccountShadowbanned(canonicalKey),
            staffNotes: getStaffNotesForUser(key),
            staffLogs: getStaffLogsForUser(key, 60),
          }
        : {}),
    },
  });
});

app.post("/api/chat/user-profile", async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    if (!authUser) {
      return res.status(401).json({ success: false, error: "Sign in to CloudSync to update your profile" });
    }
    const { username, bio, statusText, customization } = req.body || {};
    const cleanUser = (username || authUser.username).toString().trim();
    const key = cleanUser.toLowerCase();
    if (authUser.username.toLowerCase() !== key) {
      return res.status(403).json({ success: false, error: "You can only edit your own profile" });
    }
    const { csMap } = await ensureCloudSyncUserInMap(cleanUser);
    if (csMap.size > 0 && !csMap.has(key)) {
      return res.status(404).json({ success: false, error: "User not found in CloudSync" });
    }

    const existing = userProfiles.get(key) || {};
    const cleanBio =
      bio !== undefined ? (bio || "").toString().trim().slice(0, 220) : (existing.bio || "");
    const cleanStatus =
      statusText !== undefined
        ? (statusText || "").toString().trim().slice(0, 60)
        : (existing.statusText || "");
    const nextCustomization =
      customization !== undefined
        ? sanitizeProfileCustomizationServer(customization)
        : (existing.customization || sanitizeProfileCustomizationServer({}));

    const textToModerate = [
      cleanStatus,
      cleanBio,
      nextCustomization.displayName,
      nextCustomization.pronouns,
      nextCustomization.customTag,
      nextCustomization.lastfmUsername,
    ]
      .filter(Boolean)
      .join(" ");

    if (textToModerate && !OWNER_USERNAMES.has(authUser.username.toLowerCase())) {
      const modCheck = await moderateTextWithOpenAI(textToModerate);
      if (modCheck.blocked || modCheck.flagged) {
        return res.status(400).json({
          success: false,
          error: modCheck.reason || "Profile customization text blocked by moderation",
        });
      }
    }

    if (nextCustomization.lastfmUsername) {
      clearedLastfmKeys.delete(key);
    } else {
      clearedLastfmKeys.add(key);
    }

    const updated = {
      bio: cleanBio,
      statusText: cleanStatus,
      customization: nextCustomization,
      updatedAt: new Date().toISOString(),
    };
    userProfiles.set(key, updated);
    persistUserProfiles({ updatedKey: key });
    await flushKvKeyToSqliteAndSupabaseAsync("user_profiles_v2", buildUserProfilesObject(), {
      awaitRemote: true,
      timeoutMs: 12000,
    });

    const lastfmState = nextCustomization.lastfmUsername
      ? await fetchLastfmRecentTrackAsync(nextCustomization.lastfmUsername, { force: true }).catch(() => null)
      : null;

    // Update cached recent messages authored by this user so avatars/names reflect changes
    for (let i = 0; i < chatHistory.length; i++) {
      if (String(chatHistory[i]?.author || "").toLowerCase() === key) {
        chatHistory[i] = {
          ...chatHistory[i],
          role: getUserChatRole(authUser.username),
          customization: nextCustomization,
          ...(nextCustomization.avatarColor ? { avatarColor: nextCustomization.avatarColor } : {}),
        };
      }
    }
    persistChatHistory();

    const role = getUserChatRole(authUser.username);
    broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");
    broadcastToClients(
      {
        type: "chat-event",
        event: "PROFILE_UPDATED",
        username: authUser.username,
        bio: cleanBio,
        statusText: cleanStatus,
        customization: nextCustomization,
        lastfm: lastfmState,
        role,
      },
      "all",
    );
    res.json({
      success: true,
      profile: {
        ...updated,
        lastfmConfigured: Boolean(LASTFM_API_KEY),
        lastfm: lastfmState,
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

function broadcastChatPayload(channel, eventPayload, extraUsernames = []) {
  const ch = String(channel || "");
  if (ch.startsWith("dm:") || ch.startsWith("group:") || ch.startsWith("clan:")) {
    let targetSet;
    if (ch.startsWith("dm:")) {
      targetSet = new Set(
        ch
          .slice(3)
          .split(":")
          .map((p) => (p || "").trim().toLowerCase())
          .filter(Boolean)
      );
    } else if (ch.startsWith("clan:")) {
      const clan = getClanByChannelServer(ch);
      targetSet = new Set(
        Array.isArray(clan?.members)
          ? clan.members.map((m) => String(m || "").trim().toLowerCase()).filter(Boolean)
          : []
      );
    } else {
      const grp = chatGroups.get(ch);
      targetSet = new Set(
        Array.isArray(grp?.members)
          ? grp.members.map((m) => String(m || "").trim().toLowerCase()).filter(Boolean)
          : []
      );
    }
    for (const u of extraUsernames) {
      const clean = String(u || "").trim().toLowerCase();
      if (clean) targetSet.add(clean);
    }
    for (const [, client] of liveClients.entries()) {
      const verifiedU =
        client.verifiedUsername ||
        (!ch.startsWith("dm:") &&
        client.username &&
        !isTemporaryGuestName(client.username)
          ? String(client.username).trim().toLowerCase()
          : "");
      if (verifiedU && targetSet.has(verifiedU)) {
        try {
          client.res.write(`data: ${JSON.stringify(eventPayload)}\n\n`);
        } catch {}
      }
    }
    return;
  }
  const chCfg = getChatChannelConfig(ch);
  if ((chCfg && chCfg.visibility === "staff") || ch === "staff-chat") {
    for (const [, client] of liveClients.entries()) {
      const verifiedU = client.verifiedUsername;
      if (verifiedU && isStaffRoleUser(verifiedU)) {
        try {
          client.res.write(`data: ${JSON.stringify(eventPayload)}\n\n`);
        } catch {}
      }
    }
    return;
  }
  broadcastToClients(eventPayload, "all");
}

const chatTypingRateLimit = new Map(); // usernameLower -> lastBroadcastMs (strictly in-memory, zero DB writes)

app.post("/api/chat/typing", (req, res) => {
  try {
    const cookieToken = req.cookies?.token;
    const headerToken =
      req.headers["x-cloudsync-token"] ||
      (req.headers.authorization?.startsWith("Bearer ")
        ? req.headers.authorization.slice(7).trim()
        : null);
    const claims = verifyCloudSyncJwt(headerToken) || verifyCloudSyncJwt(cookieToken);
    const username = String(claims?.username || "").trim();
    if (!username || isReservedSystemUsername(username)) {
      return res.status(200).json({ success: true });
    }

    const authorKey = username.toLowerCase();
    const channel = String(req.body?.channel || "").trim().slice(0, 120);
    const isTyping = Boolean(req.body?.isTyping);
    if (!channel) {
      return res.status(200).json({ success: true });
    }

    if (
      !canAccessChatChannel(channel, authorKey) ||
      isAccountShadowbanned(authorKey) ||
      getActiveTimeout(authorKey)
    ) {
      return res.status(200).json({ success: true });
    }

    const now = Date.now();
    if (isTyping) {
      const lastAt = chatTypingRateLimit.get(authorKey) || 0;
      if (now - lastAt < 1200) {
        return res.status(200).json({ success: true });
      }
      chatTypingRateLimit.set(authorKey, now);
      if (chatTypingRateLimit.size > 2000) {
        for (const [k, ts] of chatTypingRateLimit.entries()) {
          if (now - ts > 15000) chatTypingRateLimit.delete(k);
        }
      }
    } else {
      chatTypingRateLimit.delete(authorKey);
    }

    broadcastChatPayload(channel, {
      type: "chat-event",
      event: "USER_TYPING",
      channel,
      username,
      isTyping,
      timestamp: now,
    });

    return res.status(200).json({ success: true });
  } catch {
    return res.status(200).json({ success: true });
  }
});

const PARTNER_BLOCKED_RE =
  /\b(pornhub|xvideos|xnxx|xhamster|redtube|youporn|brazzers|onlyfans|chaturbate|stripchat|cam4|bongacams|livejasmin|myfreecams|spankbang|eporner|rule34|nhentai|hanime|hentaihaven|e621|gelbooru|danbooru|fakku|hitomi|erome|fapello|coomer|kemono|bestgore|liveleak|kaotic|crazyshit|theync|grabify|iplogger|2no\.co|blasze|canarytokens|yip\.su|porn|nsfw|hentai|xxx|nude|nudes|sexting|camgirl|escort|milf|bdsm|fetish|gore|beheading|suicide|selfharm)\b/i;

function checkPartnerContentSafety(textOrUrl) {
  const s = String(textOrUrl || "").trim();
  if (!s) return { blocked: false, reason: "" };
  if (PARTNER_BLOCKED_RE.test(s)) {
    return { blocked: true, reason: "Blocked by safety filter (inappropriate or unsafe content)" };
  }
  return { blocked: false, reason: "" };
}

let spotifyTokenCache = { token: "", expiresAt: 0 };

async function getSpotifyAppToken() {
  const clientId = String(process.env.SPOTIFY_CLIENT_ID || "").trim();
  const clientSecret = String(process.env.SPOTIFY_CLIENT_SECRET || "").trim();
  if (!clientId || !clientSecret) return "";
  if (spotifyTokenCache.token && Date.now() < spotifyTokenCache.expiresAt - 30000) {
    return spotifyTokenCache.token;
  }
  const creds = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
  const res = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${creds}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
    signal: AbortSignal.timeout(7000),
  });
  if (!res.ok) return "";
  const data = await res.json().catch(() => null);
  if (!data?.access_token) return "";
  spotifyTokenCache = {
    token: String(data.access_token),
    expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000,
  };
  return spotifyTokenCache.token;
}

async function searchItunesSnippets(query, limit = 10) {
  const url = `https://itunes.apple.com/search?media=music&entity=song&limit=${Math.min(12, Math.max(1, limit))}&term=${encodeURIComponent(query)}`;
  const r = await fetch(url, { signal: AbortSignal.timeout(7000) });
  if (!r.ok) return [];
  const data = await r.json().catch(() => null);
  const items = Array.isArray(data?.results) ? data.results : [];
  return items
    .filter((t) => t && t.trackName && t.previewUrl)
    .map((t) => ({
      id: `itunes_${t.trackId || Math.random().toString(36).slice(2, 8)}`,
      title: String(t.trackName || "").trim().slice(0, 100),
      artist: String(t.artistName || "Unknown Artist").trim().slice(0, 80),
      album: String(t.collectionName || "").trim().slice(0, 100),
      artworkUrl: String(t.artworkUrl100 || "").replace("100x100bb", "300x300bb"),
      previewUrl: String(t.previewUrl || ""),
      spotifyUrl: `https://open.spotify.com/search/${encodeURIComponent(`${t.trackName} ${t.artistName}`)}`,
      durationSec: 30,
    }));
}

app.get("/api/chat/audio-proxy", async (req, res) => {
  try {
    const rawUrl = String(req.query?.url || "").trim();
    if (!rawUrl || !isSafeExternalHttpUrl(rawUrl)) {
      return res.status(400).end();
    }
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const allowedAudioHost =
      host.endsWith(".mzstatic.com") ||
      host.endsWith(".apple.com") ||
      host.endsWith(".scdn.co") ||
      host.endsWith(".spotifycdn.com");
    if (!allowedAudioHost) {
      return res.status(403).end();
    }
    const headers = { "User-Agent": "Mozilla/5.0 (OperationCookie/1.0)" };
    if (req.headers.range) headers.Range = String(req.headers.range);
    const upstream = await fetch(parsed.toString(), {
      headers,
      signal: AbortSignal.timeout(8000),
    });
    if (!upstream.ok && upstream.status !== 206) {
      return res.status(502).end();
    }
    const ct = upstream.headers.get("content-type") || "audio/mp4";
    const cl = upstream.headers.get("content-length");
    const cr = upstream.headers.get("content-range");
    res.status(upstream.status);
    res.setHeader("Content-Type", ct);
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Cache-Control", "public, max-age=86400");
    if (cl) res.setHeader("Content-Length", cl);
    if (cr) res.setHeader("Content-Range", cr);
    const buf = Buffer.from(await upstream.arrayBuffer());
    return res.end(buf);
  } catch {
    return res.status(502).end();
  }
});

app.get("/api/chat/partners/music", async (req, res) => {
  try {
    const q = String(req.query?.q || "").trim().slice(0, 220);
    if (!q) {
      return res.json({ success: true, tracks: [] });
    }

    // Direct Spotify track URL via free Spotify oEmbed + page metadata + 30s preview lookup
    const spTrackMatch = q.match(
      /^https?:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/([a-zA-Z0-9]+)/i
    );
    if (spTrackMatch) {
      const trackId = spTrackMatch[1];
      const canonicalSpotifyUrl = `https://open.spotify.com/track/${trackId}`;
      const [oembedRes, embedHtmlRes] = await Promise.all([
        fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(canonicalSpotifyUrl)}`, {
          signal: AbortSignal.timeout(6000),
        }).catch(() => null),
        fetch(`https://open.spotify.com/embed/track/${encodeURIComponent(trackId)}`, {
          headers: { "User-Agent": "Mozilla/5.0" },
          signal: AbortSignal.timeout(6000),
        }).catch(() => null),
      ]);

      let oembedTitle = "";
      let oembedThumb = "";
      let parsedArtist = "";
      let parsedPreview = "";

      if (oembedRes && oembedRes.ok) {
        const meta = await oembedRes.json().catch(() => null);
        oembedTitle = String(meta?.title || "").trim().slice(0, 100);
        oembedThumb = String(meta?.thumbnail_url || "").trim();
      }
      if (embedHtmlRes && embedHtmlRes.ok) {
        const html = await embedHtmlRes.text().catch(() => "");
        const nextDataMatch = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
        if (nextDataMatch) {
          try {
            const nextJson = JSON.parse(nextDataMatch[1]);
            const entity = nextJson?.props?.pageProps?.state?.data?.entity;
            if (entity) {
              if (entity.name) oembedTitle = String(entity.name).trim().slice(0, 100);
              if (Array.isArray(entity.artists) && entity.artists.length > 0) {
                parsedArtist = entity.artists
                  .map((a) => a?.name)
                  .filter(Boolean)
                  .join(", ")
                  .slice(0, 80);
              }
              if (entity.audioPreview?.url) {
                parsedPreview = String(entity.audioPreview.url).trim();
              }
              if (!oembedThumb && entity.visualIdentity?.image?.[0]?.url) {
                oembedThumb = String(entity.visualIdentity.image[0].url).trim();
              }
            }
          } catch {}
        }
      }

      const lookupTerm = `${oembedTitle} ${parsedArtist}`.trim() || oembedTitle;
      const previews = lookupTerm ? await searchItunesSnippets(lookupTerm, 1).catch(() => []) : [];
      const match = previews[0];
      if (oembedTitle || match) {
        return res.json({
          success: true,
          tracks: [
            {
              id: `sp_${trackId}`,
              title: oembedTitle || match?.title || "Spotify Track",
              artist: parsedArtist || match?.artist || "Unknown Artist",
              album: match?.album || "",
              artworkUrl: oembedThumb || match?.artworkUrl || "",
              previewUrl: parsedPreview || match?.previewUrl || "",
              spotifyUrl: canonicalSpotifyUrl,
              durationSec: 30,
            },
          ],
        });
      }
    }

    // Try Spotify Web API if credentials are configured
    const spToken = await getSpotifyAppToken().catch(() => "");
    if (spToken) {
      const spRes = await fetch(
        `https://api.spotify.com/v1/search?type=track&limit=8&q=${encodeURIComponent(q)}`,
        {
          headers: { Authorization: `Bearer ${spToken}` },
          signal: AbortSignal.timeout(7000),
        }
      ).catch(() => null);
      if (spRes && spRes.ok) {
        const spData = await spRes.json().catch(() => null);
        const rawTracks = Array.isArray(spData?.tracks?.items) ? spData.tracks.items : [];
        const tracks = await Promise.all(
          rawTracks.map(async (t) => {
            const title = String(t?.name || "").trim().slice(0, 100);
            const artist = Array.isArray(t?.artists)
              ? t.artists.map((a) => a?.name).filter(Boolean).join(", ").slice(0, 80)
              : "Unknown Artist";
            let previewUrl = String(t?.preview_url || "").trim();
            if (!previewUrl && title) {
              const fallback = await searchItunesSnippets(`${title} ${artist}`, 1).catch(() => []);
              previewUrl = fallback[0]?.previewUrl || "";
            }
            return {
              id: `sp_${t.id}`,
              title,
              artist,
              album: String(t?.album?.name || "").trim().slice(0, 100),
              artworkUrl: String(t?.album?.images?.[1]?.url || t?.album?.images?.[0]?.url || ""),
              previewUrl,
              spotifyUrl: String(t?.external_urls?.spotify || ""),
              durationSec: 30,
            };
          })
        );
        const usable = tracks.filter((t) => t.title && (t.previewUrl || t.spotifyUrl));
        if (usable.length > 0) {
          return res.json({ success: true, tracks: usable });
        }
      }
    }

    // Zero-key free music snippet search (30s playable previews + album art + Spotify link)
    const tracks = await searchItunesSnippets(q, 10);
    return res.json({ success: true, tracks });
  } catch (err) {
    return res.status(502).json({ success: false, tracks: [], error: err?.message || "Music search failed" });
  }
});

const streamLiveCheckCache = new Map(); // cacheKey -> { expiresAt, payload }

app.get("/api/addons/streamwatcher/check", async (req, res) => {
  try {
    const platform = String(req.query?.platform || "").trim().toLowerCase();
    const rawChannel = String(req.query?.channel || "").trim().slice(0, 120);
    if ((platform !== "twitch" && platform !== "youtube") || !rawChannel) {
      return res.status(400).json({ success: false, live: false, error: "invalid platform or channel" });
    }

    const cacheKey = `${platform}:${rawChannel.toLowerCase()}`;
    const cached = streamLiveCheckCache.get(cacheKey);
    if (cached && Date.now() < cached.expiresAt) {
      return res.json(cached.payload);
    }

    if (platform === "twitch") {
      const login = rawChannel.replace(/^@/, "").toLowerCase();
      if (!/^[a-z0-9_]{2,32}$/.test(login)) {
        return res.status(400).json({ success: false, live: false, error: "invalid twitch channel" });
      }
      let live = false;
      let uptime = "";
      let title = "";
      try {
        const upRes = await fetch(`https://decapi.me/twitch/uptime/${encodeURIComponent(login)}`, {
          headers: { "User-Agent": "OperationCookie-StreamWatcher/1.0" },
          signal: AbortSignal.timeout(5500),
        });
        if (upRes.ok) {
          const text = (await upRes.text()).trim();
          const lower = text.toLowerCase();
          if (
            text &&
            !lower.includes("offline") &&
            !lower.includes("no user with the name") &&
            !lower.includes("error") &&
            !lower.includes("not found")
          ) {
            live = true;
            uptime = text.slice(0, 60);
          }
        }
      } catch {}

      if (live) {
        try {
          const titleRes = await fetch(`https://decapi.me/twitch/title/${encodeURIComponent(login)}`, {
            headers: { "User-Agent": "OperationCookie-StreamWatcher/1.0" },
            signal: AbortSignal.timeout(3500),
          });
          if (titleRes.ok) {
            title = (await titleRes.text()).trim().slice(0, 120);
          }
        } catch {}
      }

      const payload = {
        success: true,
        live,
        platform: "twitch",
        channel: login,
        uptime,
        title,
      };
      streamLiveCheckCache.set(cacheKey, { expiresAt: Date.now() + 45000, payload });
      return res.json(payload);
    }

    // YouTube live check
    let ytPath = rawChannel.replace(/^\/+/, "");
    if (!ytPath.startsWith("@") && !ytPath.startsWith("channel/") && !ytPath.startsWith("c/") && !ytPath.startsWith("user/")) {
      ytPath = `@${ytPath}`;
    }
    const targetUrl = `https://www.youtube.com/${ytPath}/live`;
    let live = false;
    let videoId = "";
    let title = "";
    try {
      const ytRes = await fetch(targetUrl, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
          "Accept-Language": "en-US,en;q=0.9",
        },
        redirect: "follow",
        signal: AbortSignal.timeout(6500),
      });
      if (ytRes.ok) {
        const html = (await ytRes.text()).slice(0, 350000);
        const isLiveNow =
          /"isLiveNow"\s*:\s*true/.test(html) ||
          (/"isLive"\s*:\s*true/.test(html) && !/"isUpcoming"\s*:\s*true/.test(html));
        if (isLiveNow) {
          const canonMatch = html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']https?:\/\/www\.youtube\.com\/watch\?v=([a-zA-Z0-9_-]{11})/i);
          const vidMatch = canonMatch || html.match(/"videoId"\s*:\s*"([a-zA-Z0-9_-]{11})"/);
          if (vidMatch?.[1]) {
            live = true;
            videoId = vidMatch[1];
            const ogTitle = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1] || "";
            title = ogTitle.replace(/\s+/g, " ").trim().slice(0, 120);
          }
        }
      }
    } catch {}

    const payload = {
      success: true,
      live,
      platform: "youtube",
      channel: ytPath,
      videoId,
      title,
    };
    streamLiveCheckCache.set(cacheKey, { expiresAt: Date.now() + 45000, payload });
    return res.json(payload);
  } catch (err) {
    res.status(500).json({ success: false, live: false, error: err?.message || "live check failed" });
  }
});

app.post("/api/chat/partners/embed-preview", async (req, res) => {
  try {
    let rawUrl = String(req.body?.url || "").trim();
    if (!rawUrl) {
      return res.status(400).json({ success: false, error: "Enter a URL to embed" });
    }
    if (!/^https?:\/\//i.test(rawUrl)) {
      rawUrl = `https://${rawUrl}`;
    }
    if (!isSafeExternalHttpUrl(rawUrl)) {
      return res.status(400).json({ success: false, error: "Only safe public HTTPS/HTTP URLs are allowed" });
    }
    const safety = checkPartnerContentSafety(rawUrl);
    if (safety.blocked) {
      return res.status(403).json({ success: false, error: safety.reason });
    }

    const parsedUrl = new URL(rawUrl);
    const domain = parsedUrl.hostname.replace(/^www\./i, "");
    let title = domain;
    let description = "";
    let imageUrl = "";
    let siteName = domain;

    try {
      const pageRes = await fetch(rawUrl, {
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; OperationCookieEmbed/1.0)",
          Accept: "text/html,application/xhtml+xml",
        },
        redirect: "follow",
        signal: AbortSignal.timeout(6000),
      });
      if (pageRes.ok) {
        const ct = String(pageRes.headers.get("content-type") || "").toLowerCase();
        if (ct.includes("text/html")) {
          const html = (await pageRes.text()).slice(0, 120000);
          const pickMeta = (prop) => {
            const re1 = new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']+)["']`, "i");
            const re2 = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${prop}["']`, "i");
            return (html.match(re1)?.[1] || html.match(re2)?.[1] || "").trim();
          };
          const ogTitle = pickMeta("og:title") || pickMeta("twitter:title") || (html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1] || "").trim();
          const ogDesc = pickMeta("og:description") || pickMeta("twitter:description") || pickMeta("description");
          const ogImg = pickMeta("og:image") || pickMeta("twitter:image");
          const ogSite = pickMeta("og:site_name");
          if (ogTitle) title = ogTitle.replace(/\s+/g, " ").slice(0, 120);
          if (ogDesc) description = ogDesc.replace(/\s+/g, " ").slice(0, 220);
          if (ogSite) siteName = ogSite.replace(/\s+/g, " ").slice(0, 60);
          if (ogImg) {
            try {
              const resolved = new URL(ogImg, parsedUrl.href).href;
              if (isSafeExternalHttpUrl(resolved)) imageUrl = resolved;
            } catch {}
          }
        }
      }
    } catch {}

    const metaSafety = checkPartnerContentSafety(`${title} ${description} ${siteName}`);
    if (metaSafety.blocked) {
      return res.status(403).json({ success: false, error: metaSafety.reason });
    }
    const modCheck = await moderateTextWithOpenAI(`${title} ${description}`);
    if (modCheck.blocked) {
      return res.status(403).json({ success: false, error: modCheck.reason || "Blocked by safety filter" });
    }

    return res.json({
      success: true,
      embed: {
        url: parsedUrl.href,
        title,
        description,
        imageUrl,
        siteName,
        domain,
      },
    });
  } catch (err) {
    return res.status(400).json({ success: false, error: err?.message || "Invalid URL" });
  }
});

// ── SCRAPED STICKERS CATALOG (Discord Official Sticker Packs + GitHub Animated 3D Emojis + BTTV Memes) ──
let chatStickersCache = { expiresAt: 0, packs: [] };

async function scrapeStickerPacks() {
  const packs = [];
  const proxyImg = (rawUrl) => `/api/chat/image-proxy?url=${encodeURIComponent(rawUrl)}`;

  const [discordRes, ghSmiliesRes, ghAnimalsRes, ghHandsRes, bttvRes] = await Promise.all([
    fetch("https://discord.com/api/v9/sticker-packs", {
      headers: { "User-Agent": "OperationCookie/1.0" },
      signal: AbortSignal.timeout(7000),
    })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
    fetch("https://api.github.com/repos/Tarikul-Islam-Anik/Animated-Fluent-Emojis/contents/Emojis/Smilies", {
      headers: { "User-Agent": "OperationCookie/1.0", Accept: "application/vnd.github.v3+json" },
      signal: AbortSignal.timeout(7000),
    })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
    fetch("https://api.github.com/repos/Tarikul-Islam-Anik/Animated-Fluent-Emojis/contents/Emojis/Animals", {
      headers: { "User-Agent": "OperationCookie/1.0", Accept: "application/vnd.github.v3+json" },
      signal: AbortSignal.timeout(7000),
    })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
    fetch("https://api.github.com/repos/Tarikul-Islam-Anik/Animated-Fluent-Emojis/contents/Emojis/Hand%20gestures", {
      headers: { "User-Agent": "OperationCookie/1.0", Accept: "application/vnd.github.v3+json" },
      signal: AbortSignal.timeout(7000),
    })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
    fetch("https://api.betterttv.net/3/cached/emotes/global", {
      headers: { "User-Agent": "OperationCookie/1.0" },
      signal: AbortSignal.timeout(6000),
    })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
  ]);

  // 1. Discord official sticker packs (PNG / APNG / GIF; skip Lottie format_type 3)
  if (Array.isArray(discordRes?.sticker_packs)) {
    for (const pack of discordRes.sticker_packs.slice(0, 8)) {
      const packName = String(pack?.name || "Discord").trim();
      const rawStickers = Array.isArray(pack?.stickers) ? pack.stickers : [];
      const stickers = rawStickers
        .filter((s) => s && s.id && Number(s.format_type) !== 3)
        .slice(0, 24)
        .map((s) => {
          const ext = Number(s.format_type) === 4 ? "gif" : "png";
          const cdnUrl = `https://media.discordapp.net/stickers/${s.id}.${ext}?size=160`;
          return {
            id: `dc_${s.id}`,
            name: String(s.name || "sticker").trim().slice(0, 60),
            tags: String(s.tags || "").trim().slice(0, 100),
            url: proxyImg(cdnUrl),
            pack: packName,
          };
        });
      if (stickers.length > 0) {
        packs.push({
          id: `dc_${pack.id}`,
          name: packName.toLowerCase(),
          source: "discord",
          stickers,
        });
      }
    }
  }

  // 2. GitHub Animated Fluent 3D Stickers
  const addGhPack = (id, name, list) => {
    if (!Array.isArray(list)) return;
    const stickers = list
      .filter((f) => f && f.type === "file" && f.download_url && /\.(png|webp|gif)$/i.test(String(f.name || "")))
      .slice(0, 48)
      .map((f) => {
        const cleanName = String(f.name).replace(/\.(png|webp|gif)$/i, "").trim();
        return {
          id: `gh_${id}_${cleanName.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`,
          name: cleanName.toLowerCase(),
          tags: `${name} ${cleanName}`.toLowerCase(),
          url: proxyImg(String(f.download_url)),
          pack: name,
        };
      });
    if (stickers.length > 0) {
      packs.push({ id: `gh_${id}`, name, source: "github", stickers });
    }
  };
  addGhPack("smilies", "3d animated", ghSmiliesRes);
  addGhPack("animals", "3d animals", ghAnimalsRes);
  addGhPack("hands", "3d hands", ghHandsRes);

  // 3. BetterTTV Global Reaction Memes
  if (Array.isArray(bttvRes)) {
    const stickers = bttvRes
      .filter((e) => e && e.id && e.code)
      .slice(0, 48)
      .map((e) => {
        const ext = e.imageType === "gif" ? "gif" : "png";
        const cdnUrl = `https://cdn.betterttv.net/emote/${e.id}/3x.${ext}`;
        return {
          id: `bttv_${e.id}`,
          name: String(e.code).trim(),
          tags: `meme twitch discord ${String(e.code)}`.toLowerCase(),
          url: proxyImg(cdnUrl),
          pack: "memes",
        };
      });
    if (stickers.length > 0) {
      packs.push({ id: "bttv_global", name: "memes", source: "bttv", stickers });
    }
  }

  return packs;
}

app.get("/api/chat/stickers", async (req, res) => {
  try {
    const q = String(req.query?.q || "").trim().toLowerCase();
    if (!chatStickersCache.packs.length || Date.now() > chatStickersCache.expiresAt) {
      const scraped = await scrapeStickerPacks();
      if (scraped.length > 0) {
        chatStickersCache = { expiresAt: Date.now() + 6 * 60 * 60 * 1000, packs: scraped };
      }
    }
    let packs = chatStickersCache.packs;
    if (q) {
      packs = packs
        .map((p) => ({
          ...p,
          stickers: p.stickers.filter(
            (s) =>
              s.name.toLowerCase().includes(q) ||
              s.tags.toLowerCase().includes(q) ||
              p.name.toLowerCase().includes(q)
          ),
        }))
        .filter((p) => p.stickers.length > 0);
    }
    res.setHeader("Cache-Control", "public, max-age=300");
    return res.json({ success: true, packs });
  } catch (err) {
    return res.status(500).json({ success: false, packs: [], error: err?.message || "failed to load stickers" });
  }
});

function isAllowedStickerUrl(rawUrl) {
  const s = String(rawUrl || "").trim();
  if (!s || s.length > 1000) return false;
  if (s.startsWith("/api/chat/image-proxy?url=")) {
    try {
      const inner = decodeURIComponent(s.slice("/api/chat/image-proxy?url=".length));
      const u = new URL(inner);
      const h = u.hostname.toLowerCase();
      return (
        u.protocol === "https:" &&
        (h === "media.discordapp.net" ||
          h === "cdn.discordapp.com" ||
          h === "raw.githubusercontent.com" ||
          h === "cdn.betterttv.net")
      );
    } catch {
      return false;
    }
  }
  return false;
}

function sanitizeChatPoll(raw) {
  if (!raw || typeof raw !== "object") return null;
  const question = String(raw.question || "").trim().slice(0, 140);
  if (question.length < 2) return null;
  const rawOpts = Array.isArray(raw.options) ? raw.options : [];
  const options = [];
  for (let i = 0; i < rawOpts.length && options.length < 5; i++) {
    const item = rawOpts[i];
    const txt = String(typeof item === "string" ? item : item?.text || "").trim().slice(0, 70);
    if (!txt) continue;
    options.push({
      id: `opt_${options.length}`,
      text: txt,
      votes: [],
    });
  }
  if (options.length < 2) return null;
  return {
    question,
    options,
    createdAt: Date.now(),
  };
}

function sanitizePartnerCard(raw) {
  if (!raw || typeof raw !== "object") return null;
  const type = String(raw.type || "").trim().toLowerCase();
  if (type === "music") {
    const title = String(raw.title || "").trim().slice(0, 120);
    const artist = String(raw.artist || "").trim().slice(0, 80);
    const previewUrl = String(raw.previewUrl || "").trim().slice(0, 500);
    const spotifyUrl = String(raw.spotifyUrl || "").trim().slice(0, 500);
    const artworkUrl = String(raw.artworkUrl || "").trim().slice(0, 500);
    if (!title || (!previewUrl && !spotifyUrl)) return null;
    if (previewUrl && !isSafeExternalHttpUrl(previewUrl)) return null;
    if (spotifyUrl && !isSafeExternalHttpUrl(spotifyUrl)) return null;
    return {
      type: "music",
      title,
      artist: artist || "Unknown Artist",
      album: String(raw.album || "").trim().slice(0, 100),
      artworkUrl: artworkUrl && isSafeExternalHttpUrl(artworkUrl) ? artworkUrl : "",
      previewUrl,
      spotifyUrl,
      durationSec: 30,
    };
  }
  if (type === "embed") {
    const url = String(raw.url || "").trim().slice(0, 500);
    if (!url || !isSafeExternalHttpUrl(url)) return null;
    let domain = "";
    try {
      domain = new URL(url).hostname.replace(/^www\./i, "");
    } catch {
      return null;
    }
    const title = String(raw.title || domain).trim().slice(0, 120);
    const description = String(raw.description || "").trim().slice(0, 220);
    const siteName = String(raw.siteName || domain).trim().slice(0, 60);
    const imageUrl = String(raw.imageUrl || "").trim().slice(0, 500);
    if (checkPartnerContentSafety(`${url} ${title} ${description} ${siteName}`).blocked) {
      return { _blocked: true };
    }
    return {
      type: "embed",
      url,
      title,
      description,
      siteName,
      domain,
      imageUrl: imageUrl && isSafeExternalHttpUrl(imageUrl) ? imageUrl : "",
    };
  }
  if (type === "drawing") {
    const imageUrl = String(raw.imageUrl || "").trim().slice(0, 500);
    if (!imageUrl || !isAllowedChatImageUrl(imageUrl)) return null;
    return {
      type: "drawing",
      imageUrl,
      title: String(raw.title || "sketch").trim().slice(0, 80),
    };
  }
  if (type === "watchparty") {
    const roomId = String(raw.roomId || "").trim().slice(0, 48);
    const title = String(raw.title || "").trim().slice(0, 140);
    const mediaKind = ["movie", "tv", "anime"].includes(String(raw.mediaKind || "").toLowerCase())
      ? String(raw.mediaKind).toLowerCase()
      : "movie";
    const mediaId = parseInt(String(raw.mediaId || "0"), 10);
    if (!roomId || !title || !Number.isFinite(mediaId) || mediaId <= 0) return null;
    const cover = String(raw.cover || "").trim().slice(0, 500);
    return {
      type: "watchparty",
      roomId,
      host: String(raw.host || "host").trim().slice(0, 48),
      mediaKind,
      mediaId,
      title,
      cover: cover && isSafeExternalHttpUrl(cover) ? cover : "",
      season: Math.max(1, parseInt(String(raw.season || "1"), 10) || 1),
      episode: Math.max(1, parseInt(String(raw.episode || "1"), 10) || 1),
      audio: String(raw.audio || "sub").toLowerCase() === "dub" ? "dub" : "sub",
    };
  }
  return null;
}

app.post("/api/chat/send", async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    if (!authUser) {
      return res.status(401).json({
        success: false,
        error: "Please log in or sign up to send chat messages.",
      });
    }
    const { message } = req.body || {};
    const cleanText = String(message?.text || "").trim().slice(0, 2000);
    const rawGifUrl = typeof message?.gifUrl === "string" ? message.gifUrl.trim() : "";
    const hasValidGif = Boolean(rawGifUrl && isAllowedKlipyMediaUrl(rawGifUrl));
    const rawImageUrl = typeof message?.imageUrl === "string" ? message.imageUrl.trim() : "";
    const hasValidImage = Boolean(rawImageUrl && isAllowedChatImageUrl(rawImageUrl));
    const rawStickerUrl = typeof message?.stickerUrl === "string" ? message.stickerUrl.trim() : "";
    const hasValidSticker = Boolean(rawStickerUrl && isAllowedStickerUrl(rawStickerUrl));
    const cleanPoll = sanitizeChatPoll(message?.poll);
    const parsedPartnerCard = sanitizePartnerCard(message?.partnerCard);
    if (parsedPartnerCard?._blocked) {
      return res.status(403).json({
        success: false,
        error: "Embed blocked by safety filter (inappropriate or unsafe content)",
      });
    }
    const cleanPartnerCard = parsedPartnerCard || null;

    if (rawGifUrl && !hasValidGif) {
      return res.status(400).json({ success: false, error: "Only valid KLIPY HTTPS GIF URLs are allowed" });
    }
    if (rawImageUrl && !hasValidImage) {
      return res.status(400).json({ success: false, error: "Invalid chat image URL" });
    }
    if (rawStickerUrl && !hasValidSticker) {
      return res.status(400).json({ success: false, error: "Invalid sticker URL" });
    }
    if (
      !message ||
      !message.author ||
      !message.channel ||
      (!cleanText && !hasValidGif && !hasValidImage && !cleanPartnerCard && !hasValidSticker && !cleanPoll)
    ) {
      return res.status(400).json({ success: false, error: "Invalid message" });
    }

    const authorName = authUser ? authUser.username : String(message.author).trim().slice(0, 40);
    const authorKey = authorName.toLowerCase();
    const isStaffSender = Boolean(authUser && isStaffRoleUser(authUser.username));

    const fingerprintId = String(req.body?.fingerprint_id || req.body?.fingerprintId || "").trim().slice(0, 120);
    const storageToken = String(req.body?.storage_token || req.body?.storageToken || "").trim().slice(0, 120);
    if (authUser && (fingerprintId || storageToken)) {
      recordUserDeviceSignature(authorName, {
        fingerprint_id: fingerprintId,
        storage_token: storageToken,
      });
    }

    const activeTimeout = getActiveTimeout(authorKey);
    if (activeTimeout) {
      const remMsg =
        activeTimeout.until === -1
          ? "You are muted in chat by staff"
          : `You are timed out in chat for ${Math.max(1, Math.ceil((Number(activeTimeout.until) - Date.now()) / 60000))}m`;
      return res.status(403).json({
        success: false,
        timedOut: true,
        until: activeTimeout.until,
        error: activeTimeout.reason ? `${remMsg}: ${activeTimeout.reason}` : remMsg,
      });
    }

    const nowMs = Date.now();
    const msgChannelStr = String(message.channel || "").trim();
    const isOwnClanOrGroupMsg =
      msgChannelStr.startsWith("clan:") || msgChannelStr.startsWith("group:");
    const createdAtMs = getUserAccountCreatedAtMs(authorName);
    if (
      !isStaffSender &&
      !isOwnClanOrGroupMsg &&
      createdAtMs > 0 &&
      nowMs - createdAtMs < ACCOUNT_CHAT_COOLDOWN_MS
    ) {
      const remMs = Math.max(1000, ACCOUNT_CHAT_COOLDOWN_MS - (nowMs - createdAtMs));
      const totalSec = Math.ceil(remMs / 1000);
      const mins = Math.floor(totalSec / 60);
      const secs = totalSec % 60;
      return res.status(403).json({
        success: false,
        probationRemainingMs: remMs,
        error: `New accounts must wait ${mins}m ${secs}s before chatting`,
      });
    }

    let track = userLastMessageTrack.get(authorKey);
    if (!track) {
      track = {
        lastSentAt: 0,
        recentTexts: [],
        recentTimestamps: [],
        spamStrikes: [],
        recentDmTargets: new Map(),
      };
      userLastMessageTrack.set(authorKey, track);
    }
    if (!Array.isArray(track.recentTimestamps)) track.recentTimestamps = [];
    if (!Array.isArray(track.spamStrikes)) track.spamStrikes = [];
    if (!isStaffSender && track.lastSentAt > 0 && nowMs - track.lastSentAt < CHAT_SLOWMODE_MS) {
      const waitMs = CHAT_SLOWMODE_MS - (nowMs - track.lastSentAt);
      return res.status(429).json({
        success: false,
        slowmodeRemainingMs: waitMs,
        error: `Slowmode active: please wait ${Math.max(1, Math.ceil(waitMs / 1000))}s before sending another message`,
      });
    }

    const authorProf = userProfiles.get(authorKey);
    const authorCustom = authorProf?.customization || null;
    const authorRole = getUserChatRole(authorName);

    let cleanReplyTo = null;
    if (message?.replyTo && typeof message.replyTo === "object") {
      const rid = String(message.replyTo.id || "").trim().slice(0, 80);
      const rauthor = String(message.replyTo.author || "").trim().slice(0, 40);
      if (rid && rauthor) {
        cleanReplyTo = {
          id: rid,
          author: rauthor,
          text: String(message.replyTo.text || "").trim().slice(0, 200),
          hasGif: Boolean(message.replyTo.hasGif),
          hasImage: Boolean(message.replyTo.hasImage),
          hasSticker: Boolean(message.replyTo.hasSticker),
          hasGift: Boolean(message.replyTo.hasGift),
          hasPoll: Boolean(message.replyTo.hasPoll),
          partnerCardTitle: String(message.replyTo.partnerCardTitle || "").trim().slice(0, 80),
        };
      }
    }

    const authorClanBadge =
      typeof getUserClanBadgeServer === "function" ? getUserClanBadgeServer(authorKey) : null;

    const sanitizedMsg = {
      ...message,
      author: authorName,
      role: authorRole,
      createdAt: nowMs,
      ...(authorClanBadge ? { clan: authorClanBadge } : {}),
      ...(authorCustom
        ? {
            customization: authorCustom,
            ...(authorCustom.avatarColor ? { avatarColor: authorCustom.avatarColor } : {}),
          }
        : {}),
      text: cleanText,
      ...(hasValidGif
        ? {
            gifUrl: rawGifUrl,
            gifTitle: typeof message?.gifTitle === "string" ? message.gifTitle.trim().slice(0, 120) : "GIF",
          }
        : {}),
      ...(hasValidImage
        ? {
            imageUrl: rawImageUrl,
            imageName: typeof message?.imageName === "string" ? message.imageName.trim().slice(0, 80) : "image",
          }
        : {}),
      ...(hasValidSticker
        ? {
            stickerUrl: rawStickerUrl,
            stickerName: typeof message?.stickerName === "string" ? message.stickerName.trim().slice(0, 60) : "sticker",
          }
        : {}),
      ...(cleanPoll ? { poll: cleanPoll } : {}),
      ...(cleanPartnerCard ? { partnerCard: cleanPartnerCard } : {}),
      ...(cleanReplyTo ? { replyTo: cleanReplyTo } : {}),
      channel: String(message.channel).trim().slice(0, 120),
    };
    if (!cleanReplyTo) delete sanitizedMsg.replyTo;

    // Enforce authenticated sender & CloudSync validation for private DMs
    if (sanitizedMsg.channel.startsWith("dm:")) {
      if (!authUser) {
        return res.status(401).json({ success: false, error: "Sign in to CloudSync to send private DMs" });
      }
      const parts = sanitizedMsg.channel.slice(3).split(":").map((p) => (p || "").trim().toLowerCase());
      if (!parts.includes(authUser.username.toLowerCase())) {
        return res.status(403).json({ success: false, error: "Cannot send DM into another user's channel" });
      }
      const dmTarget = parts.find((p) => p && p !== authorKey) || "";
      if (!isStaffSender && dmTarget) {
        const isTargetAdmin =
          dmTarget === "bacontheoverseer" ||
          OWNER_USERNAMES.has(dmTarget) ||
          staffModerators.has(dmTarget);
        const unverifiedEmail = authorProf?.emailVerified === false;
        const youngerThan15Min = createdAtMs > 0 && nowMs - createdAtMs < ACCOUNT_ADMIN_DM_COOLDOWN_MS;
        if (isTargetAdmin && (youngerThan15Min || unverifiedEmail)) {
          return res.status(403).json({
            success: false,
            error: "Accounts must be at least 15 minutes old before initiating DMs with admins",
          });
        }
        track.recentDmTargets.set(dmTarget, nowMs);
        for (const [tKey, tAt] of track.recentDmTargets.entries()) {
          if (nowMs - tAt > 10 * 60 * 1000) track.recentDmTargets.delete(tKey);
        }
        if ((youngerThan15Min && track.recentDmTargets.size > 2) || track.recentDmTargets.size > 6) {
          return res.status(429).json({
            success: false,
            error: "Mass-messaging protection active: please wait before starting new DMs with multiple users",
          });
        }
      }
      const initialMap = await getCloudSyncUsersMapAsync();
      if (initialMap.size > 0) {
        for (const cleanPart of parts) {
          if (!cleanPart) {
            return res.status(404).json({
              success: false,
              error: `user "@${cleanPart}" does not exist in cloudsync`,
            });
          }
          if (cleanPart === AI_BOT_USERNAME) continue;
          if (!initialMap.has(cleanPart)) {
            const { user: lookedUp } = await ensureCloudSyncUserInMap(cleanPart);
            if (!lookedUp) {
              return res.status(404).json({
                success: false,
                error: `user "@${cleanPart}" does not exist in cloudsync`,
              });
            }
          }
        }
      }
    } else if (sanitizedMsg.channel.startsWith("group:")) {
      if (!authUser) {
        return res.status(401).json({ success: false, error: "Sign in to CloudSync to send group chat messages" });
      }
      const grp = chatGroups.get(sanitizedMsg.channel);
      if (!grp) {
        return res.status(404).json({ success: false, error: "Group chat not found" });
      }
      if (!grp.members.includes(authUser.username.toLowerCase())) {
        return res.status(403).json({ success: false, error: "You are not a member of this group chat" });
      }
    } else if (sanitizedMsg.channel.startsWith("clan:")) {
      if (!authUser) {
        return res.status(401).json({ success: false, error: "Sign in to CloudSync to send clan messages" });
      }
      const clan = getClanByChannelServer(sanitizedMsg.channel);
      if (!clan) {
        return res.status(404).json({ success: false, error: "Clan not found" });
      }
      const senderLower = authUser.username.toLowerCase();
      if (
        !Array.isArray(clan.members) ||
        !clan.members.some((m) => String(m || "").trim().toLowerCase() === senderLower)
      ) {
        return res.status(403).json({ success: false, error: "You are not a member of this clan" });
      }
    } else if (!sanitizedMsg.channel.startsWith("voice:")) {
      const chCfg = getChatChannelConfig(sanitizedMsg.channel);
      const isStaffSender = Boolean(authUser && isStaffRoleUser(authUser.username));
      if ((chCfg && chCfg.visibility === "staff") || sanitizedMsg.channel === "staff-chat") {
        if (!isStaffSender) {
          return res.status(403).json({ success: false, error: "This channel is only visible to owners and mods" });
        }
      }
      if (chCfg && chCfg.writeAccess === "staff" && !isStaffSender) {
        return res.status(403).json({ success: false, error: `Only owners and mods can post in #${chCfg.name}` });
      }
    }

    touchKnownUser(sanitizedMsg.author);

    // ── SPAM AUTOMOD EVERYWHERE (Public Channels, Private DMs, and Group Chats) ──
    track.recentTimestamps = track.recentTimestamps.filter((t) => nowMs - t < 8000);
    const isBurstFlood = !isStaffSender && track.recentTimestamps.length >= 4;
    track.recentTimestamps.push(nowMs);
    track.lastSentAt = nowMs;

    // Duplicate / near-identical message or media check within 45s window (applies in DMs & all channels)
    const mediaSig = hasValidGif
      ? `gif:${rawGifUrl}`
      : hasValidImage
      ? `img:${rawImageUrl.slice(0, 120)}`
      : cleanPartnerCard
      ? `card:${cleanPartnerCard.type}:${cleanPartnerCard.title || cleanPartnerCard.url || ""}`
      : "";
    const normDup = cleanText
      ? normalizeSpamText(cleanText).compact || cleanText.toLowerCase().trim()
      : mediaSig;
    track.recentTexts = track.recentTexts.filter((item) => nowMs - item.at < 45000);
    const duplicateHits = normDup
      ? track.recentTexts.filter(
          (item) =>
            item.norm === normDup ||
            (!mediaSig &&
              normDup.length >= 5 &&
              item.norm.length >= 5 &&
              (item.norm.includes(normDup) || normDup.includes(item.norm)) &&
              Math.abs(item.norm.length - normDup.length) <= 3)
        ).length
      : 0;
    const isDuplicateMsg =
      !isStaffSender &&
      Boolean(normDup) &&
      (mediaSig ? duplicateHits >= 2 : duplicateHits >= 1);
    if (normDup) {
      track.recentTexts.push({ norm: normDup, at: nowMs });
    }

    const textFloodReason = !isStaffSender && sanitizedMsg.text ? detectTextSpamViolation(sanitizedMsg.text) : null;
    const spamPatternMatched = !isStaffSender && sanitizedMsg.text ? matchesSpamFilter(sanitizedMsg.text) : null;

    if (isBurstFlood || isDuplicateMsg || textFloodReason || spamPatternMatched) {
      track.spamStrikes = track.spamStrikes.filter((t) => nowMs - t < 120000);
      track.spamStrikes.push(nowMs);

      if (track.spamStrikes.length >= 3) {
        const until = nowMs + 2 * 60 * 1000;
        const timeoutObj = {
          username: authorName,
          until,
          reason: "AutoMod: repeated spam in chat or DMs",
          by: "AutoMod",
        };
        chatTimeouts.set(authorKey, timeoutObj);
        persistChatTimeouts();
        broadcastToClients(
          {
            type: "chat-event",
            event: "MOD_UPDATE",
            targetUsername: authorName,
            timeout: timeoutObj,
          },
          "all"
        );
        return res.status(403).json({
          success: false,
          timedOut: true,
          until,
          error: "AutoMod: You have been timed out for 2 minutes due to repeated spam.",
        });
      }

      const automodReason =
        textFloodReason ||
        (isBurstFlood
          ? "AutoMod: Slow down! You are sending messages too quickly."
          : isDuplicateMsg
          ? "AutoMod: Please don't spam duplicate messages."
          : "AutoMod: External links, invites, or promotional spam are not allowed.");
      return res.status(429).json({
        success: false,
        automod: true,
        error: automodReason,
      });
    }

    // Account & Device Moderation Pause check (replaces legacy silent shadowban)
    const sendDeviceBan = !isStaffSender
      ? checkDeviceBanForSignup({
          fingerprint_id: fingerprintId || userDeviceMap.get(authorKey)?.fingerprint_id || "",
          storage_token: storageToken || userDeviceMap.get(authorKey)?.storage_token || "",
        })
      : { hardBlocked: false, paused: false, shadowban: false };
    const isDeviceBannedSender = Boolean(sendDeviceBan.hardBlocked || sendDeviceBan.paused);
    const isAccountPausedSender = !isStaffSender && isAccountPausedOrBanned(authorKey);
    if (isAccountPausedSender || isDeviceBannedSender) {
      return res.status(403).json({
        success: false,
        paused: true,
        banned: true,
        error: "Moderation has paused your access to Operation Cookie.",
      });
    }

    const textToModerate = [
      sanitizedMsg.text || "",
      cleanPoll ? `${cleanPoll.question} ${cleanPoll.options.map((o) => o.text).join(" ")}` : "",
    ]
      .join(" ")
      .trim();
    const isOwnerSender = Boolean(authUser && OWNER_USERNAMES.has(authUser.username.toLowerCase()));
    if (textToModerate) {
      const mod = await moderateTextWithOpenAI(textToModerate, { openaiOnly: isOwnerSender });
      if (mod.flagged) {
        return res.status(400).json({
          success: false,
          flagged: true,
          category: mod.category,
          error: mod.reason || "Message blocked by moderation",
        });
      }
    }

    sanitizedMsg.createdAt = nextCanonicalChatTs();
    chatHistory.push(sanitizedMsg);
    if (authUser?.username && typeof recordUserClanBattleMetricServer === "function") {
      recordUserClanBattleMetricServer(authUser.username, "chat_activity", 1);
    }
    persistChatHistory();
    indexMessageHashtags(sanitizedMsg, { persist: true });
    touchUserLastActive(sanitizedMsg.author);

    // Broadcast via SSE to connected clients
    const eventPayload = {
      type: "chat-event",
      event: "NEW_MESSAGE",
      message: sanitizedMsg,
    };

    broadcastChatPayload(sanitizedMsg.channel, eventPayload);

    // If the user DM'd Cookie AI, generate an agentic OpenRouter reply asynchronously
    if (
      typeof sanitizedMsg.channel === "string" &&
      sanitizedMsg.channel.startsWith("dm:") &&
      sanitizedMsg.author.toLowerCase() !== AI_BOT_USERNAME &&
      sanitizedMsg.channel.toLowerCase().split(":").slice(1).includes(AI_BOT_USERNAME)
    ) {
      void triggerAiBotDmReply(sanitizedMsg.channel, sanitizedMsg.author, authUser?.id || "");
    }

    res.json({ success: true, message: sanitizedMsg });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get("/api/chat/search", async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    if (!authUser) {
      return res.status(401).json({ success: false, results: [], error: "Sign in to search chat messages" });
    }
    const actor = await getModActor(req);
    const requesterLower = (authUser?.username || "").toLowerCase();
    const qRaw = String(req.query?.q || "").trim();
    const filter = String(req.query?.filter || "all").trim().toLowerCase();
    const userParam = String(req.query?.user || "").trim().replace(/^@/, "").toLowerCase();
    const tagParam = String(req.query?.tag || "").trim().replace(/^#/, "").toLowerCase();
    const limit = Math.max(1, Math.min(80, Number(req.query?.limit) || 40));

    const qLower = qRaw.toLowerCase();
    const effectiveTag = tagParam || (qLower.startsWith("#") ? qLower.slice(1).split(/\s+/)[0] : "");
    const effectiveUser = userParam || (filter === "user" ? qLower.replace(/^@/, "") : (qLower.startsWith("@") ? qLower.slice(1).split(/\s+/)[0] : ""));

    const canAccessChannel = (channelId) => {
      const ch = String(channelId || "").trim();
      if (!ch) return false;
      if (ch.startsWith("dm:")) {
        if (!requesterLower) return false;
        const parts = ch.slice(3).split(/[:|]/).map((p) => p.trim().toLowerCase());
        return parts.includes(requesterLower);
      }
      if (ch.startsWith("group:") || ch.startsWith("grp:")) {
        if (!requesterLower) return false;
        const grp = chatGroups.get(ch);
        return Boolean(grp && Array.isArray(grp.members) && grp.members.some((m) => String(m).toLowerCase() === requesterLower));
      }
      if (ch.startsWith("clan:")) {
        if (!requesterLower) return false;
        const clan = getClanByChannelServer(ch);
        return Boolean(clan && Array.isArray(clan.members) && clan.members.some((m) => String(m).toLowerCase() === requesterLower));
      }
      const def = chatChannels.find((c) => c.id === ch);
      if ((def && def.visibility === "staff") || ch === "staff-chat") {
        return Boolean(actor.isMod);
      }
      return true;
    };

    // Build hashtags list (compact index + any matching private tags)
    const tagQuery = effectiveTag || (filter === "hashtags" ? qLower.replace(/^#/, "") : "");
    const hashtags = Array.from(chatHashtags.entries())
      .filter(([tag]) => !tagQuery || tag.includes(tagQuery))
      .map(([tag, data]) => ({
        tag,
        count: Number(data.c) || 0,
        lastUsed: Number(data.t) || 0,
      }))
      .sort((a, b) => b.count - a.count || b.lastUsed - a.lastUsed)
      .slice(0, 30);

    const results = [];
    for (let i = chatHistory.length - 1; i >= 0 && results.length < limit; i--) {
      const msg = chatHistory[i];
      if (!msg || !canAccessChannel(msg.channel)) continue;
      if (msg.author && isAccountHiddenFromDirectory(msg.author) && !actor.isMod) continue;

      const ch = String(msg.channel || "");
      const isDmOrGrp = ch.startsWith("dm:") || ch.startsWith("group:") || ch.startsWith("grp:") || ch.startsWith("clan:");
      const text = String(msg.text || "");
      const textLower = text.toLowerCase();
      const authorLower = String(msg.author || "").toLowerCase();
      const msgTags = extractHashtagsFromText(text);

      if (filter === "dms" && !isDmOrGrp) continue;
      if (filter === "messages" && isDmOrGrp) continue;

      if (filter === "user") {
        if (!effectiveUser) continue;
        if (!authorLower.includes(effectiveUser)) continue;
      } else if (filter === "hashtags") {
        if (msgTags.length === 0) continue;
        if (tagQuery && !msgTags.some((t) => t.includes(tagQuery))) continue;
      } else {
        if (effectiveTag) {
          if (!msgTags.some((t) => t === effectiveTag || t.includes(effectiveTag))) continue;
        } else if (effectiveUser && qLower.startsWith("@")) {
          if (!authorLower.includes(effectiveUser)) continue;
        } else if (qLower) {
          const matchesText = textLower.includes(qLower);
          const matchesAuthor = authorLower.includes(qLower);
          const matchesChan = ch.toLowerCase().includes(qLower);
          const matchesTag = msgTags.some((t) => t.includes(qLower.replace(/^#/, "")));
          if (!matchesText && !matchesAuthor && !matchesChan && !matchesTag) continue;
        } else if (filter === "all") {
          // Empty query in "all" mode: return nothing until user types or picks a filter
          break;
        }
      }

      results.push({
        id: msg.id,
        channel: ch,
        author: msg.author,
        text: text.slice(0, 220),
        timestamp: msg.timestamp,
        createdAt: Number(msg.createdAt) || 0,
        hashtags: msgTags,
      });
    }

    res.json({
      success: true,
      filter,
      query: qRaw,
      hashtags,
      results,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Search failed" });
  }
});

app.post("/api/chat/poll-vote", async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    if (!authUser) {
      return res.status(401).json({ success: false, error: "Sign in to vote on polls" });
    }
    const messageId = String(req.body?.messageId || "").trim();
    const optionId = String(req.body?.optionId || "").trim();
    if (!messageId || !optionId) {
      return res.status(400).json({ success: false, error: "messageId and optionId required" });
    }
    const idx = chatHistory.findIndex((m) => m && m.id === messageId);
    if (idx === -1 || !chatHistory[idx]?.poll || !Array.isArray(chatHistory[idx].poll.options)) {
      return res.status(404).json({ success: false, error: "Poll not found" });
    }
    const targetMsg = chatHistory[idx];
    const userKey = authUser.username.toLowerCase();
    if (!canAccessChatChannel(targetMsg.channel, userKey)) {
      return res.status(403).json({ success: false, error: "Cannot vote on a poll in this channel" });
    }
    const targetOpt = targetMsg.poll.options.find((o) => o.id === optionId);
    if (!targetOpt) {
      return res.status(400).json({ success: false, error: "Invalid poll option" });
    }

    const alreadyVotedThis = Array.isArray(targetOpt.votes) && targetOpt.votes.includes(userKey);
    const nextOptions = targetMsg.poll.options.map((opt) => {
      const cleaned = Array.isArray(opt.votes) ? opt.votes.filter((u) => u !== userKey) : [];
      if (opt.id === optionId && !alreadyVotedThis) {
        cleaned.push(userKey);
      }
      return { ...opt, votes: cleaned };
    });

    const nextPoll = {
      ...targetMsg.poll,
      options: nextOptions,
    };
    chatHistory[idx] = { ...targetMsg, poll: nextPoll };
    persistChatHistory();

    broadcastChatPayload(targetMsg.channel, {
      type: "chat-event",
      event: "POLL_UPDATED",
      messageId,
      channel: targetMsg.channel,
      poll: nextPoll,
    });

    return res.json({ success: true, poll: nextPoll });
  } catch (err) {
    return res.status(500).json({ success: false, error: err?.message || "Failed to vote" });
  }
});

app.post("/api/chat/edit", async (req, res) => {
  ensureChatMetaLoaded();
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    if (!authUser) {
      return res.status(401).json({ success: false, error: "Sign in to CloudSync to edit messages" });
    }

    const messageId = String(req.body?.messageId || "").trim();
    const cleanText = String(req.body?.text || "").trim().slice(0, 2000);
    if (!messageId) {
      return res.status(400).json({ success: false, error: "messageId required" });
    }

    const activeTimeout = getActiveTimeout(authUser.username);
    if (activeTimeout) {
      return res.status(403).json({
        success: false,
        timedOut: true,
        until: activeTimeout.until,
        error: "You cannot edit messages while timed out",
      });
    }

    const idx = chatHistory.findIndex((m) => m.id === messageId);
    if (idx < 0) {
      return res.status(404).json({ success: false, error: "Message not found" });
    }
    const targetMsg = chatHistory[idx];
    if (String(targetMsg.author || "").toLowerCase() !== authUser.username.toLowerCase()) {
      return res.status(403).json({ success: false, error: "You can only edit your own messages" });
    }
    if (!cleanText && !targetMsg.gifUrl && !targetMsg.imageUrl) {
      return res.status(400).json({ success: false, error: "Edited message cannot be empty" });
    }

    const isOwnerEditor = OWNER_USERNAMES.has(authUser.username.toLowerCase());
    if (cleanText) {
      const mod = await moderateTextWithOpenAI(cleanText, { openaiOnly: isOwnerEditor });
      if (mod.flagged) {
        return res.status(400).json({
          success: false,
          flagged: true,
          category: mod.category,
          error: mod.reason || "Edited message blocked by moderation",
        });
      }
    }

    const editedAt = Date.now();
    chatHistory[idx] = {
      ...targetMsg,
      text: cleanText,
      edited: true,
      editedAt,
    };
    persistChatHistory();

    broadcastChatPayload(targetMsg.channel, {
      type: "chat-event",
      event: "MESSAGE_EDITED",
      messageId,
      channel: targetMsg.channel,
      text: cleanText,
      edited: true,
      editedAt,
    });

    res.json({ success: true, message: chatHistory[idx] });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/api/chat/delete-chat", async (req, res) => {
  ensureChatMetaLoaded();
  try {
    const actor = await getModActor(req);
    const channel = String(req.body?.channel || "").trim().slice(0, 120);
    if (!channel) {
      return res.status(400).json({ success: false, error: "channel required" });
    }

    let extraBroadcastMembers = [];
    if (channel.startsWith("dm:")) {
      if (!actor.usernameLower) {
        return res.status(401).json({ success: false, error: "Sign in to CloudSync to delete a DM chat" });
      }
      const parts = channel
        .slice(3)
        .split(":")
        .map((p) => (p || "").trim().toLowerCase())
        .filter(Boolean);
      if (!parts.includes(actor.usernameLower)) {
        return res.status(403).json({ success: false, error: "You can only delete your own DM chats" });
      }
    } else if (channel.startsWith("group:")) {
      if (!actor.usernameLower) {
        return res.status(401).json({ success: false, error: "Sign in to CloudSync to delete a group chat" });
      }
      const grp = chatGroups.get(channel);
      if (!grp) {
        return res.status(404).json({ success: false, error: "Group chat not found" });
      }
      const isCreator = grp.creator.toLowerCase() === actor.usernameLower;
      if (!isCreator && !actor.isOwner) {
        return res.status(403).json({
          success: false,
          error: "Only the group creator or site owner can delete this group chat",
        });
      }
      extraBroadcastMembers = Array.isArray(grp.members) ? [...grp.members] : [];
      chatGroups.delete(channel);
      persistChatGroups();
    } else if (!actor.isMod) {
      return res.status(403).json({
        success: false,
        error: "Only owners or staff moderators can delete a public channel chat",
      });
    }

    let removed = 0;
    for (let i = chatHistory.length - 1; i >= 0; i--) {
      if (chatHistory[i]?.channel === channel) {
        if (chatHistory[i]?.id) deletedChatMessageIds.add(String(chatHistory[i].id));
        chatHistory.splice(i, 1);
        removed++;
      }
    }
    if (removed > 0) persistChatHistory();

    broadcastChatPayload(
      channel,
      {
        type: "chat-event",
        event: "CHANNEL_CLEARED",
        channel,
        deletedChat: true,
        by: actor.username || "staff",
      },
      extraBroadcastMembers
    );
    if (channel.startsWith("group:")) {
      broadcastChatPayload(
        channel,
        {
          type: "chat-event",
          event: "GROUP_DELETED",
          groupId: channel,
          by: actor.username || "staff",
        },
        extraBroadcastMembers
      );
    }

    res.json({ success: true, channel, removed });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- Group Chat Management & Emoji Reactions ---
app.post("/api/chat/channels/create", async (req, res) => {
  await ensureChatMetaReadyAsync();
  const authUser = await getAuthenticatedCloudSyncUser(req);
  if (!authUser || !isStaffRoleUser(authUser.username)) {
    return res.status(403).json({ success: false, error: "Only owners and mods can create channels" });
  }
  const body = req.body || {};
  const rawName = String(body.name || "").trim().toLowerCase().slice(0, 32);
  if (rawName.length < 2) {
    return res.status(400).json({ success: false, error: "Channel name must be at least 2 characters" });
  }
  const baseSlug = rawName.replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "channel";
  let slug = baseSlug;
  let suffix = 2;
  while (chatChannels.some((c) => c.id === slug)) {
    slug = `${baseSlug.slice(0, 28)}-${suffix++}`;
  }
  const categoryLabel = String(body.categoryLabel || body.categoryId || "social").trim().toLowerCase().slice(0, 24) || "social";
  const categoryId = categoryLabel.replace(/[^a-z0-9-]+/g, "-") || "social";
  const icon = String(body.icon || "fa-hashtag").trim().slice(0, 40) || "fa-hashtag";
  const visibility = body.visibility === "staff" ? "staff" : "all";
  const writeAccess = body.writeAccess === "staff" ? "staff" : "all";

  const created = {
    id: slug,
    name: rawName,
    icon,
    categoryId,
    categoryLabel,
    visibility,
    writeAccess,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    updatedBy: authUser.username,
  };
  chatChannels.push(created);
  persistChatChannels();
  broadcastToClients({ type: "chat-event", event: "CHANNELS_UPDATED" }, "all");
  res.json({ success: true, channel: created });
});

app.post("/api/chat/channels/edit", async (req, res) => {
  await ensureChatMetaReadyAsync();
  const authUser = await getAuthenticatedCloudSyncUser(req);
  if (!authUser || !isStaffRoleUser(authUser.username)) {
    return res.status(403).json({ success: false, error: "Only owners and mods can edit channels" });
  }
  const body = req.body || {};
  const targetId = String(body.id || "").trim();
  const existing = chatChannels.find((c) => c.id === targetId);
  if (!existing) {
    return res.status(404).json({ success: false, error: "Channel not found" });
  }
  if (typeof body.name === "string") {
    const cleanName = body.name.trim().toLowerCase().slice(0, 32);
    if (cleanName.length >= 2) existing.name = cleanName;
  }
  if (typeof body.categoryLabel === "string" && body.categoryLabel.trim()) {
    const catLabel = body.categoryLabel.trim().toLowerCase().slice(0, 24);
    existing.categoryLabel = catLabel;
    existing.categoryId = catLabel.replace(/[^a-z0-9-]+/g, "-") || existing.categoryId;
  }
  if (typeof body.icon === "string" && body.icon.trim()) {
    existing.icon = body.icon.trim().slice(0, 40);
  }
  if (body.visibility === "staff" || body.visibility === "all") {
    existing.visibility = body.visibility;
  }
  if (body.writeAccess === "staff" || body.writeAccess === "all") {
    existing.writeAccess = body.writeAccess;
  }
  if (typeof body.backgroundUrl === "string") {
    const rawBg = body.backgroundUrl.trim();
    if (!rawBg) {
      chatBackgrounds.delete(existing.id);
      persistChatBackgrounds();
      broadcastChatPayload(existing.id, { type: "chat-event", event: "CHAT_BG_UPDATED", channel: existing.id, backgroundUrl: "" });
    } else if (isAllowedChatImageUrl(rawBg)) {
      chatBackgrounds.set(existing.id, rawBg);
      persistChatBackgrounds();
      broadcastChatPayload(existing.id, { type: "chat-event", event: "CHAT_BG_UPDATED", channel: existing.id, backgroundUrl: rawBg });
    }
  }
  existing.updatedAt = Date.now();
  existing.updatedBy = authUser.username;
  persistChatChannels();
  broadcastToClients({ type: "chat-event", event: "CHANNELS_UPDATED" }, "all");
  res.json({ success: true, channel: existing, backgroundUrl: chatBackgrounds.get(existing.id) || "" });
});

app.post("/api/chat/background", async (req, res) => {
  await ensureChatMetaReadyAsync();
  const authUser = await getAuthenticatedCloudSyncUser(req);
  if (!authUser) {
    return res.status(401).json({ success: false, error: "Sign in to edit chat backgrounds" });
  }
  const channel = String(req.body?.channel || "").trim();
  const rawBg = typeof req.body?.backgroundUrl === "string" ? req.body.backgroundUrl.trim() : "";
  if (!channel) {
    return res.status(400).json({ success: false, error: "Missing channel" });
  }

  const userKey = authUser.username.toLowerCase();
  if (channel.startsWith("dm:")) {
    if (!canAccessChatChannel(channel, userKey)) {
      return res.status(403).json({ success: false, error: "You are not a participant in this DM" });
    }
  } else if (channel.startsWith("group:")) {
    if (!canAccessChatChannel(channel, userKey)) {
      return res.status(403).json({ success: false, error: "You are not a member of this group chat" });
    }
  } else {
    if (!isStaffRoleUser(authUser.username)) {
      return res.status(403).json({ success: false, error: "Only owners and mods can edit main channel backgrounds" });
    }
    if (!getChatChannelConfig(channel)) {
      return res.status(404).json({ success: false, error: "Channel not found" });
    }
  }

  if (rawBg && !isAllowedChatImageUrl(rawBg)) {
    return res.status(400).json({ success: false, error: "Invalid background image or GIF URL" });
  }

  if (rawBg) {
    chatBackgrounds.set(channel, rawBg);
  } else {
    chatBackgrounds.delete(channel);
  }
  persistChatBackgrounds();
  broadcastChatPayload(channel, {
    type: "chat-event",
    event: "CHAT_BG_UPDATED",
    channel,
    backgroundUrl: rawBg,
  });
  res.json({ success: true, channel, backgroundUrl: rawBg });
});

app.post("/api/chat/channels/delete", async (req, res) => {
  await ensureChatMetaReadyAsync();
  const authUser = await getAuthenticatedCloudSyncUser(req);
  if (!authUser || !isStaffRoleUser(authUser.username)) {
    return res.status(403).json({ success: false, error: "Only owners and mods can delete channels" });
  }
  const targetId = String(req.body?.id || "").trim();
  if (!targetId || targetId === "general") {
    return res.status(400).json({ success: false, error: "Cannot delete the #general channel" });
  }
  const idx = chatChannels.findIndex((c) => c.id === targetId);
  if (idx === -1) {
    return res.status(404).json({ success: false, error: "Channel not found" });
  }
  chatChannels.splice(idx, 1);
  persistChatChannels();
  broadcastToClients({ type: "chat-event", event: "CHANNELS_UPDATED" }, "all");
  res.json({ success: true });
});

// Client device + account moderation access status check (blocks everything with undismissable popup)
app.post("/api/moderation/access-status", async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const reqDevSig = extractDeviceSigFromReqSync(req);
    const fingerprintId = String(req.body?.fingerprint_id || reqDevSig.fingerprint_id || "")
      .trim()
      .slice(0, 120);
    const storageToken = String(req.body?.storage_token || reqDevSig.storage_token || "")
      .trim()
      .slice(0, 120);

    // Persist device tokens in HttpOnly cookies for both guests and signed-in users
    // so proxy, Wisp WebSockets, SSE, and API requests cannot bypass device bans as a guest
    if (fingerprintId || storageToken) {
      setDeviceSigCookies(res, req, {
        fingerprint_id: fingerprintId,
        storage_token: storageToken,
      });
    }

    // Check raw JWT claims even if token_version was bumped by a ban
    let claimedUsername = "";
    let isStaffOrOwner = false;
    const rawTokens = extractRawTokenFromReqSync(req);
    for (const raw of rawTokens) {
      const claims = verifyCloudSyncJwt(raw);
      if (claims?.username) {
        claimedUsername = String(claims.username).trim();
        const ck = claimedUsername.toLowerCase();
        if (OWNER_USERNAMES.has(ck) || staffModerators.has(ck)) {
          isStaffOrOwner = true;
        }
        break;
      }
    }

    if (isStaffOrOwner) {
      res.setHeader("Cache-Control", "no-store, max-age=0");
      return res.json({ success: true, paused: false, scope: null });
    }

    const claimedKey = claimedUsername.toLowerCase();
    if (claimedKey && bannedAccounts.has(claimedKey)) {
      // Ensure this device is also recorded so logging out cannot bypass the pause
      if (fingerprintId || storageToken) {
        const info = bannedAccounts.get(claimedKey);
        if (info?.deviceBanned !== false) {
          addBannedDeviceRecord({
            fingerprint_id: fingerprintId,
            storage_token: storageToken,
            banned_username: claimedUsername,
            banned_reason: info?.reason || "moderation access pause",
            high_confidence_spam: true,
          });
        }
      }
      res.setHeader("Cache-Control", "no-store, max-age=0");
      return res.json({ success: true, paused: true, scope: "account" });
    }

    if (fingerprintId || storageToken) {
      if (claimedUsername && !isStaffOrOwner) {
        recordUserDeviceSignature(claimedUsername, {
          fingerprint_id: fingerprintId,
          storage_token: storageToken,
        });
      }
      const devCheck = checkDeviceBanForSignup({
        fingerprint_id: fingerprintId,
        storage_token: storageToken,
      });
      if (devCheck.hardBlocked || devCheck.paused) {
        res.setHeader("Cache-Control", "no-store, max-age=0");
        return res.json({ success: true, paused: true, scope: "device" });
      }
    }

    const guestUsername = !claimedUsername
      ? resolveLockedGuestIdentity(req, res, {
          fingerprintId,
          storageToken,
          requestedGuestName: String(req.body?.guest_username || "").trim(),
        })
      : null;

    res.setHeader("Cache-Control", "no-store, max-age=0");
    return res.json({ success: true, paused: false, scope: null, guestUsername });
  } catch (err) {
    return res.json({ success: true, paused: false, scope: null });
  }
});

// Migrate legacy shadowbanned users to the new hard Account + Device Access Pause
app.post(["/api/chat/mod/migrate-shadowbans", "/api/staff/migrate-shadowbans"], async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const actor = await getModActor(req);
    if (!actor.isMod) {
      return res.status(403).json({ success: false, error: "Staff moderator permissions required" });
    }
    const csMap = await getCloudSyncUsersMapAsync().catch(() => new Map());
    const targets = new Set(Array.from(shadowbannedUsers));

    // Also pull any remaining is_shadowbanned rows from SQLite & Supabase
    try {
      const db = openCloudSyncDb(true);
      const rows = db.query("SELECT username FROM users WHERE is_shadowbanned = 1").all();
      for (const r of rows || []) {
        const k = String(r?.username || "").trim().toLowerCase();
        if (k) targets.add(k);
      }
    } catch {}
    if (USE_SUPABASE_CLOUDSYNC && !isSupabaseDegraded()) {
      try {
        const sRes = await aivenDb.query(
          "SELECT username FROM public.cloudsync_users WHERE is_shadowbanned = TRUE LIMIT 500"
        );
        for (const r of sRes.rows || []) {
          const k = String(r?.username || "").trim().toLowerCase();
          if (k) targets.add(k);
        }
      } catch {}
    }

    const migratedUsers = [];
    for (const uk of targets) {
      if (!uk || OWNER_USERNAMES.has(uk) || staffModerators.has(uk)) {
        shadowbannedUsers.delete(uk);
        continue;
      }
      const canonical = csMap.get(uk)?.username || uk;
      // Upgrade any existing bannedDevices entries for this user so auto-shadowban reasons become active device pauses
      for (const b of bannedDevices) {
        if (String(b?.banned_username || "").trim().toLowerCase() === uk) {
          b.high_confidence_spam = true;
          if (isAutoFalsePositiveBanReason(b.banned_reason)) {
            b.banned_reason = "migrated from legacy shadowban";
          }
        }
      }
      await banUserAndDevice(canonical, {
        reason: "migrated from legacy shadowban",
        by: actor.username || "staff",
        highConfidenceSpam: true,
      });
      migratedUsers.push(canonical);
    }
    persistBannedDevices();
    persistShadowbannedUsers();
    persistBannedAccounts();
    invalidateCloudSyncUsersCache();
    recordStaffAction({
      action: "migrate_shadowbans",
      actor,
      targetUsername: `${migratedUsers.length} user(s)`,
      details: `migrated ${migratedUsers.length} legacy shadowbanned user(s) to moderation access pause`,
    });
    broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");
    return res.json({
      success: true,
      migratedCount: migratedUsers.length,
      migratedUsers,
      remainingLegacyCount: shadowbannedUsers.size,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err?.message || "Failed to migrate shadowbans" });
  }
});

app.post(["/api/chat/mod/ban-device", "/api/chat/mod/ban-guest", "/api/admin/ban-user"], async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const actor = await getModActor(req);
    if (!actor.isMod) {
      return res.status(403).json({ success: false, error: "Staff moderator permissions required" });
    }
    const targetUsername = String(req.body?.username || "").trim().replace(/^@/, "");
    const targetDeviceId = String(req.body?.deviceId || "").trim();
    const targetClientId = String(req.body?.clientId || "").trim();
    const targetKey = targetUsername.toLowerCase();
    const unban = req.body?.action === "unban" || req.body?.shadowbanned === false;
    if (!targetKey && !targetClientId && !(unban && targetDeviceId)) {
      return res.status(400).json({ success: false, error: "username or guest required" });
    }
    if (targetKey && OWNER_USERNAMES.has(targetKey)) {
      return res.status(403).json({ success: false, error: "Cannot ban the site owner" });
    }
    if (targetKey && staffModerators.has(targetKey) && !actor.isOwner) {
      return res.status(403).json({ success: false, error: "Only the owner can ban another moderator" });
    }

    const reason = String(req.body?.reason || "moderation access pause (account & device)").trim().slice(0, 160);
    if (unban) {
      let resolvedName = targetUsername;
      if (targetDeviceId) {
        const matchDev = bannedDevices.find((b) => String(b?.id || "") === targetDeviceId);
        if (matchDev && !resolvedName && matchDev.banned_username) {
          resolvedName = String(matchDev.banned_username).trim();
        }
      }
      const resolvedKey = resolvedName.toLowerCase();
      if (resolvedKey) {
        setAccountShadowbanned(resolvedName, false);
        if (bannedAccounts.delete(resolvedKey)) {
          persistBannedAccounts();
        }
      }
      const sig = resolvedKey ? userDeviceMap.get(resolvedKey) : null;
      let removedDevices = 0;
      const removedIds = [];
      for (let i = bannedDevices.length - 1; i >= 0; i--) {
        const b = bannedDevices[i];
        const bUser = String(b?.banned_username || "").trim().toLowerCase();
        const matchesId = Boolean(targetDeviceId && String(b?.id || "") === targetDeviceId);
        const matchesUser = Boolean(resolvedKey && bUser === resolvedKey);
        const matchesToken = Boolean(sig?.storage_token && b?.storage_token === sig.storage_token);
        const matchesFp = Boolean(sig?.fingerprint_id && b?.fingerprint_id === sig.fingerprint_id);
        if (matchesId || matchesUser || matchesToken || matchesFp) {
          removedIds.push(b);
          bannedDevices.splice(i, 1);
          removedDevices++;
        }
      }
      if (removedDevices > 0) {
        persistBannedDevices();
        try {
          const db = openCloudSyncDb(false);
          for (const d of removedIds) {
            if (d?.id) db.query("DELETE FROM banned_devices WHERE id = ?").run(d.id);
            if (d?.storage_token) db.query("DELETE FROM banned_devices WHERE storage_token = ?").run(d.storage_token);
          }
        } catch {}
        if (USE_SUPABASE_CLOUDSYNC && !isSupabaseDegraded()) {
          for (const d of removedIds) {
            if (d?.storage_token) {
              void aivenDb
                .query("DELETE FROM public.banned_devices WHERE storage_token = $1", [d.storage_token])
                .catch(() => {});
            } else if (d?.banned_username) {
              void aivenDb
                .query("DELETE FROM public.banned_devices WHERE LOWER(banned_username) = LOWER($1)", [d.banned_username])
                .catch(() => {});
            }
          }
        }
      }
      recordStaffAction({
        action: "unban_device",
        actor,
        targetUsername: resolvedName || targetDeviceId,
        details: `restored access & removed ${removedDevices} paused device(s)`,
      });
      invalidateCloudSyncUsersCache();
      await getCloudSyncUsersMapAsync(true).catch(() => null);
      broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");
      return res.json({
        success: true,
        username: resolvedName,
        removedDevices,
        isShadowbanned: false,
        isPaused: false,
      });
    }

    // Support banning live guests (e.g. guest_9193) directly by their device signature / IP
    const isGuestTarget =
      Boolean(req.body?.isGuest) ||
      Boolean(targetClientId) ||
      isTemporaryGuestName(targetUsername);
    if (isGuestTarget) {
      const matchedLive = [];
      for (const [cid, client] of liveClients.entries()) {
        const cu = String(client?.username || "").trim().toLowerCase();
        if ((targetClientId && cid === targetClientId) || (targetKey && cu === targetKey)) {
          matchedLive.push(client);
        }
      }
      for (const [cid, hb] of httpHeartbeats.entries()) {
        const hu = String(hb?.username || "").trim().toLowerCase();
        if ((targetClientId && cid === targetClientId) || (targetKey && hu === targetKey)) {
          matchedLive.push(hb);
        }
      }
      const guestSt = matchedLive.find((c) => c?.storageToken)?.storageToken || "";
      const guestFp = matchedLive.find((c) => c?.fingerprintId)?.fingerprintId || "";
      const guestLabel = targetUsername || matchedLive[0]?.username || targetClientId || "guest";
      if (!guestSt && !guestFp) {
        return res.status(404).json({
          success: false,
          error: "Could not find a device signature for that guest yet (try again in a few seconds)",
        });
      }
      const bannedDevice = addBannedDeviceRecord({
        fingerprint_id: guestFp,
        storage_token: guestSt,
        banned_username: guestLabel,
        banned_reason: reason || "guest access paused by staff",
        high_confidence_spam: true,
      });
      kickBannedUserSessions(guestLabel.toLowerCase(), reason, {
        fingerprintId: guestFp,
        storageToken: guestSt,
        clientId: targetClientId || matchedLive[0]?.id || "",
      });
      recordStaffAction({
        action: "ban_guest",
        actor,
        targetUsername: guestLabel,
        details: `${reason} (device)`,
      });
      broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");
      return res.json({
        success: true,
        username: guestLabel,
        isGuest: true,
        isShadowbanned: true,
        isPaused: true,
        bannedDevice,
      });
    }

    const result = await banUserAndDevice(targetUsername, {
      reason,
      by: actor.username || "staff",
      highConfidenceSpam: req.body?.highConfidenceSpam !== false,
    });
    recordStaffAction({
      action: "ban_device",
      actor,
      targetUsername,
      details: reason,
    });
    res.json({
      success: true,
      username: targetUsername,
      isShadowbanned: true,
      isPaused: true,
      bannedDevice: result.bannedDevice,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Account-only ban/unban (NO shadowban, NO device ban)
app.post("/api/chat/mod/ban-account", async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const actor = await getModActor(req);
    if (!actor.isMod) {
      return res.status(403).json({ success: false, error: "Staff moderator permissions required" });
    }
    const targetUsername = String(req.body?.username || "").trim().replace(/^@/, "");
    const targetKey = targetUsername.toLowerCase();
    if (!targetKey) {
      return res.status(400).json({ success: false, error: "username required" });
    }
    if (OWNER_USERNAMES.has(targetKey)) {
      return res.status(403).json({ success: false, error: "Cannot ban the site owner" });
    }
    if (staffModerators.has(targetKey) && !actor.isOwner) {
      return res.status(403).json({ success: false, error: "Only the owner can ban another moderator" });
    }

    const unban = req.body?.action === "unban" || req.body?.banned === false;
    const reason = String(req.body?.reason || "account banned by staff").trim().slice(0, 160);
    const csMap = await getCloudSyncUsersMapAsync().catch(() => new Map());
    const canonicalName = csMap.get(targetKey)?.username || targetUsername;

    if (unban) {
      bannedAccounts.delete(targetKey);
      persistBannedAccounts();
      recordStaffAction({
        action: "unban_account",
        actor,
        targetUsername: canonicalName,
        details: "unbanned account",
      });
      invalidateCloudSyncUsersCache();
      await getCloudSyncUsersMapAsync(true).catch(() => null);
      broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");
      return res.json({ success: true, username: canonicalName, isBanned: false });
    }

    const entry = {
      username: canonicalName,
      reason,
      by: actor.username || "staff",
      createdAt: new Date().toISOString(),
    };
    bannedAccounts.set(targetKey, entry);
    persistBannedAccounts();
    knownUsers.delete(targetKey);
    if (cloudSyncUsersCache.map) {
      cloudSyncUsersCache.map.delete(targetKey);
    }
    invalidateCloudSyncUsersCache();
    kickBannedUserSessions(targetKey, reason);
    recordStaffAction({
      action: "ban_account",
      actor,
      targetUsername: canonicalName,
      details: reason,
    });
    broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");
    return res.json({ success: true, username: canonicalName, isBanned: true, ban: entry });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to update account ban" });
  }
});

// Staff specific account deletion (permanently removes account from CloudSync & chat)
app.post("/api/chat/mod/delete-account", async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const actor = await getModActor(req);
    if (!actor.isMod) {
      return res.status(403).json({ success: false, error: "Staff moderator permissions required" });
    }
    const targetUsername = String(req.body?.username || "").trim().replace(/^@/, "");
    const targetKey = targetUsername.toLowerCase();
    if (!targetKey) {
      return res.status(400).json({ success: false, error: "username required" });
    }
    if (OWNER_USERNAMES.has(targetKey)) {
      return res.status(403).json({ success: false, error: "Cannot delete the site owner account" });
    }
    if (staffModerators.has(targetKey) && !actor.isOwner) {
      return res.status(403).json({ success: false, error: "Only the owner can delete a moderator account" });
    }
    if (isReservedSystemUsername(targetKey)) {
      return res.status(400).json({ success: false, error: "Cannot delete system account" });
    }

    const csMap = await getCloudSyncUsersMapAsync().catch(() => new Map());
    const csRec = csMap.get(targetKey);
    const dbRow = csRec || (await dbFindUserByUsername(targetUsername).catch(() => null));
    const canonicalName = String(dbRow?.username || targetUsername);
    const userId = Number(dbRow?.id) || 0;

    if (!dbRow && !userProfiles.has(targetKey) && !knownUsers.has(targetKey)) {
      return res.status(404).json({ success: false, error: `Account @${targetUsername} not found` });
    }

    // Remove mod/GOAT status before purging so purgeUserAccountCompletely proceeds cleanly
    if (actor.isOwner && staffModerators.delete(targetKey)) {
      persistStaffMods();
    }
    if (goatUsers.delete(targetKey)) {
      persistGoatUsers();
    }

    const reason = String(req.body?.reason || "deleted by staff").trim().slice(0, 160);
    await purgeUserAccountCompletely(userId, canonicalName, `staff delete by @${actor.username}: ${reason}`);
    if (bannedAccounts.delete(targetKey)) {
      persistBannedAccounts();
    }
    persistUserLastActiveMap();
    persistUserAchievements();
    persistChatTimeouts();
    persistShadowbannedUsers();
    invalidateCloudSyncUsersCache();

    recordStaffAction({
      action: "delete_account",
      actor,
      targetUsername: canonicalName,
      details: reason,
    });
    broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");
    return res.json({ success: true, username: canonicalName, deleted: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to delete account" });
  }
});

app.post("/api/chat/groups/create", async (req, res) => {
  ensureChatMetaLoaded();
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    if (!authUser) {
      return res.status(401).json({ success: false, error: "Sign in to CloudSync to create a group chat" });
    }
    const creatorLower = authUser.username.toLowerCase();
    const isStaffCreator = isStaffRoleUser(authUser.username);
    const fingerprintId = String(req.body?.fingerprint_id || req.body?.fingerprintId || "").trim().slice(0, 120);
    const storageToken = String(req.body?.storage_token || req.body?.storageToken || "").trim().slice(0, 120);
    if (fingerprintId || storageToken) {
      recordUserDeviceSignature(authUser.username, {
        fingerprint_id: fingerprintId,
        storage_token: storageToken,
      });
    }
    const createdAtMs = getUserAccountCreatedAtMs(authUser.username);
    if (!isStaffCreator && createdAtMs > 0 && Date.now() - createdAtMs < ACCOUNT_CHAT_COOLDOWN_MS) {
      const remSec = Math.ceil((ACCOUNT_CHAT_COOLDOWN_MS - (Date.now() - createdAtMs)) / 1000);
      return res.status(403).json({
        success: false,
        error: `New accounts must wait ${Math.floor(remSec / 60)}m ${remSec % 60}s before chatting`,
      });
    }
    const cleanName = String(req.body?.name || "").trim().slice(0, 32);
    if (!cleanName) {
      return res.status(400).json({ success: false, error: "Group name is required" });
    }
    const rawMembers = Array.isArray(req.body?.members) ? req.body.members : [];
    const memberSet = new Set([creatorLower]);
    for (const m of rawMembers) {
      const cleanM = String(m || "").trim().replace(/^@/, "").toLowerCase();
      if (cleanM) memberSet.add(cleanM);
      if (memberSet.size >= 20) break;
    }
    if (memberSet.size < 2) {
      return res.status(400).json({ success: false, error: "Add at least 1 other user to start a group chat" });
    }

    const initialMap = await getCloudSyncUsersMapAsync();
    if (initialMap.size > 0) {
      for (const m of memberSet) {
        if (!initialMap.has(m)) {
          const { user: lookedUp } = await ensureCloudSyncUserInMap(m);
          if (!lookedUp) {
            return res.status(404).json({
              success: false,
              error: `user "@${m}" does not exist in cloudsync`,
            });
          }
        }
      }
    }

    const groupId = `group:gc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const groupObj = {
      id: groupId,
      name: cleanName,
      creator: authUser.username,
      members: Array.from(memberSet),
      createdAt: Date.now(),
    };
    chatGroups.set(groupId, groupObj);
    persistChatGroups();

    broadcastChatPayload(groupId, {
      type: "chat-event",
      event: "GROUP_UPDATED",
      group: groupObj,
    });

    res.json({ success: true, group: groupObj });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/api/chat/groups/members", async (req, res) => {
  ensureChatMetaLoaded();
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    if (!authUser) {
      return res.status(401).json({ success: false, error: "Sign in to CloudSync first" });
    }
    const actorLower = authUser.username.toLowerCase();
    const isOwner = OWNER_USERNAMES.has(actorLower);
    const groupId = String(req.body?.groupId || "").trim();
    const action = String(req.body?.action || "").trim().toLowerCase();
    const targetUsername = String(req.body?.username || "").trim().replace(/^@/, "").toLowerCase();
    const nextName = String(req.body?.name || "").trim().slice(0, 32);

    const grp = chatGroups.get(groupId);
    if (!grp) {
      return res.status(404).json({ success: false, error: "Group chat not found" });
    }
    if (!grp.members.includes(actorLower) && !isOwner) {
      return res.status(403).json({ success: false, error: "You are not a member of this group chat" });
    }

    const previousMembers = [...grp.members];
    const isCreator = grp.creator.toLowerCase() === actorLower;

    if (action === "leave") {
      grp.members = grp.members.filter((m) => m !== actorLower);
      if (grp.members.length === 0) {
        chatGroups.delete(groupId);
        for (let i = chatHistory.length - 1; i >= 0; i--) {
          if (chatHistory[i]?.channel === groupId) chatHistory.splice(i, 1);
        }
        persistChatHistory();
        persistChatGroups();
        broadcastChatPayload(
          groupId,
          { type: "chat-event", event: "GROUP_DELETED", groupId, by: authUser.username },
          previousMembers
        );
        return res.json({ success: true, deleted: true, groupId });
      }
      if (grp.creator.toLowerCase() === actorLower && grp.members[0]) {
        grp.creator = grp.members[0];
      }
    } else if (action === "rename") {
      if (!nextName) return res.status(400).json({ success: false, error: "Group name required" });
      grp.name = nextName;
    } else if (action === "add") {
      if (!targetUsername) return res.status(400).json({ success: false, error: "username required" });
      if (grp.members.length >= 20) return res.status(400).json({ success: false, error: "Group limit is 20 members" });
      const initialMap = await getCloudSyncUsersMapAsync();
      if (initialMap.size > 0 && !initialMap.has(targetUsername)) {
        const { user: lookedUp } = await ensureCloudSyncUserInMap(targetUsername);
        if (!lookedUp) {
          return res.status(404).json({ success: false, error: `user "@${targetUsername}" does not exist in cloudsync` });
        }
      }
      if (!grp.members.includes(targetUsername)) {
        grp.members = [...grp.members, targetUsername];
      }
    } else if (action === "remove") {
      if (!targetUsername) return res.status(400).json({ success: false, error: "username required" });
      if (!isCreator && !isOwner) {
        return res.status(403).json({ success: false, error: "Only the group creator can remove members" });
      }
      if (targetUsername === grp.creator.toLowerCase()) {
        return res.status(400).json({ success: false, error: "Cannot remove group creator" });
      }
      grp.members = grp.members.filter((m) => m !== targetUsername);
    } else {
      return res.status(400).json({ success: false, error: "Unsupported group action" });
    }

    chatGroups.set(groupId, grp);
    persistChatGroups();

    broadcastChatPayload(
      groupId,
      { type: "chat-event", event: "GROUP_UPDATED", group: grp },
      previousMembers
    );
    res.json({ success: true, group: grp });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/api/chat/react", async (req, res) => {
  ensureChatMetaLoaded();
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    if (!authUser) {
      return res.status(401).json({ success: false, error: "Sign in to CloudSync to react to messages" });
    }
    const actorLower = authUser.username.toLowerCase();
    const activeTimeout = getActiveTimeout(actorLower);
    if (activeTimeout) {
      return res.status(403).json({
        success: false,
        timedOut: true,
        until: activeTimeout.until,
        error: "You cannot react to messages while timed out",
      });
    }

    const messageId = String(req.body?.messageId || "").trim();
    const emoji = String(req.body?.emoji || "").trim().slice(0, 16);
    if (!messageId || !emoji) {
      return res.status(400).json({ success: false, error: "messageId and emoji are required" });
    }

    const idx = chatHistory.findIndex((m) => m.id === messageId);
    if (idx < 0) {
      return res.status(404).json({ success: false, error: "Message not found" });
    }
    const targetMsg = chatHistory[idx];
    if (!canAccessChatChannel(targetMsg.channel, actorLower)) {
      return res.status(403).json({ success: false, error: "You do not have access to react to this message" });
    }

    const nextReactions =
      targetMsg.reactions && typeof targetMsg.reactions === "object"
        ? { ...targetMsg.reactions }
        : {};
    const existingUsers = Array.isArray(nextReactions[emoji]) ? [...nextReactions[emoji]] : [];
    const userIdx = existingUsers.indexOf(actorLower);
    if (userIdx >= 0) {
      existingUsers.splice(userIdx, 1);
      if (existingUsers.length === 0) {
        delete nextReactions[emoji];
      } else {
        nextReactions[emoji] = existingUsers;
      }
    } else {
      if (Object.keys(nextReactions).length >= 24) {
        return res.status(400).json({ success: false, error: "Reaction limit reached on this message" });
      }
      existingUsers.push(actorLower);
      nextReactions[emoji] = existingUsers;
    }

    chatHistory[idx] = {
      ...targetMsg,
      reactions: nextReactions,
    };
    persistChatHistory();

    broadcastChatPayload(targetMsg.channel, {
      type: "chat-event",
      event: "MESSAGE_REACTED",
      messageId,
      channel: targetMsg.channel,
      reactions: nextReactions,
    });

    res.json({ success: true, messageId, reactions: nextReactions });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- Staff Moderator Selection & Chat Moderation Endpoints ---
app.get("/api/chat/staff", async (req, res) => {
  await ensureChatMetaReadyAsync();
  const actor = await getModActor(req);
  const csMap = await getCloudSyncUsersMapAsync().catch(() => new Map());
  const registeredUsers = Array.from(csMap.values()).map((u) => u.username);

  const timeoutsList = [];
  if (actor.isMod) {
    for (const [uname, t] of chatTimeouts.entries()) {
      if (t && (t.until === -1 || Number(t.until) > Date.now())) {
        timeoutsList.push({
          username: csMap.get(uname)?.username || uname,
          until: t.until,
          reason: t.reason || "",
          by: t.by || "",
        });
      }
    }
  }

  res.json({
    success: true,
    owners: getCanonicalOwnerUsers(csMap),
    staffMods: getCanonicalStaffMods(csMap),
    goatUsers: getCanonicalGoatUsers(csMap),
    registeredUsers,
    totalUsersCount: getCloudSyncUsersCountSync(csMap),
    timeouts: timeoutsList,
    actorRole: actor.role,
    ...(actor.isMod
      ? {
          recentLogs: staffActionLogs.slice(-80).reverse(),
          recentNotes: getAllStaffNotesList(100),
          bannedAccounts: Array.from(bannedAccounts.values())
            .reverse()
            .map((b) => {
              const uk = String(b?.username || "").trim().toLowerCase();
              const deviceCount = bannedDevices.filter(
                (d) => String(d?.banned_username || "").trim().toLowerCase() === uk
              ).length;
              return { ...b, deviceCount };
            }),
          legacyShadowbannedCount: shadowbannedUsers.size,
          shadowbannedUsers: Array.from(shadowbannedUsers).map((uk) => {
            const matchedDevices = bannedDevices.filter(
              (b) => String(b?.banned_username || "").trim().toLowerCase() === uk
            );
            const latestDev = matchedDevices[matchedDevices.length - 1] || null;
            return {
              username: csMap.get(uk)?.username || latestDev?.banned_username || uk,
              reason: latestDev?.banned_reason || "shadowbanned by staff",
              createdAt: latestDev?.created_at || "",
              deviceCount: matchedDevices.length,
            };
          }),
          bannedDevices: bannedDevices
            .slice(-200)
            .reverse()
            .map((b) => ({
              id: String(b?.id || ""),
              username: String(b?.banned_username || "").trim(),
              reason: String(b?.banned_reason || "device banned").trim(),
              createdAt: String(b?.created_at || ""),
              hasFingerprint: Boolean(b?.fingerprint_id),
              hasStorageToken: Boolean(b?.storage_token),
            })),
        }
      : {}),
  });
});

app.post("/api/chat/staff", async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const actor = await getModActor(req);
    if (!actor.isOwner) {
      return res.status(403).json({
        success: false,
        error: "Only the site owner can appoint or remove staff moderators",
      });
    }

    const rawUsername = String(req.body?.username || "").trim().replace(/^@/, "");
    const action = req.body?.action === "remove" ? "remove" : "add";
    if (!rawUsername || rawUsername.length > 40) {
      return res.status(400).json({ success: false, error: "Valid username required" });
    }

    const key = rawUsername.toLowerCase();
    if (OWNER_USERNAMES.has(key)) {
      return res.status(400).json({ success: false, error: `@${rawUsername} is already an owner` });
    }

    let csMap = await getCloudSyncUsersMapAsync();
    if (action === "add") {
      if (csMap.size > 0 && !csMap.has(key)) {
        ({ csMap } = await ensureCloudSyncUserInMap(rawUsername));
      }
      if (csMap.size > 0 && !csMap.has(key) && !knownUsers.has(key)) {
        return res.status(404).json({
          success: false,
          error: `User "@${rawUsername}" not found in CloudSync`,
        });
      }
      staffModerators.add(key);
    } else {
      staffModerators.delete(key);
    }

    persistStaffMods();
    const nextRole = getUserChatRole(rawUsername);
    for (let i = 0; i < chatHistory.length; i++) {
      if (String(chatHistory[i]?.author || "").toLowerCase() === key) {
        chatHistory[i] = { ...chatHistory[i], role: nextRole };
      }
    }
    persistChatHistory();

    const canonicalMods = getCanonicalStaffMods(csMap);
    const canonicalOwners = getCanonicalOwnerUsers(csMap);
    const resolvedTarget = csMap.get(key)?.username || rawUsername;
    recordStaffAction({
      action: action === "add" ? "promote_mod" : "remove_mod",
      actor,
      targetUsername: resolvedTarget,
      details: action === "add" ? "promoted to staff moderator" : "removed from staff",
    });
    broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");
    broadcastToClients(
      {
        type: "chat-event",
        event: "STAFF_UPDATED",
        staffMods: canonicalMods,
        ownerUsers: canonicalOwners,
        targetUsername: resolvedTarget,
        role: nextRole,
      },
      "all"
    );

    res.json({
      success: true,
      staffMods: canonicalMods,
      targetUsername: resolvedTarget,
      role: nextRole,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Moderators & owners can grant or revoke the golden GOAT title for good feature/idea suggestions
app.post("/api/chat/mod/goat", async (req, res) => {
  ensureChatMetaLoaded();
  try {
    const actor = await getModActor(req);
    if (!actor.isMod) {
      return res.status(403).json({
        success: false,
        error: "Only staff moderators or site owners can award or remove the GOAT title",
      });
    }

    const rawUsername = String(req.body?.username || "").trim().replace(/^@/, "");
    if (!rawUsername || rawUsername.length > 40) {
      return res.status(400).json({ success: false, error: "Valid username required" });
    }

    const key = rawUsername.toLowerCase();
    let csMap = await getCloudSyncUsersMapAsync();
    if (csMap.size > 0 && !csMap.has(key)) {
      ({ csMap } = await ensureCloudSyncUserInMap(rawUsername));
    }
    if (csMap.size > 0 && !csMap.has(key) && !knownUsers.has(key)) {
      return res.status(404).json({
        success: false,
        error: `User "@${rawUsername}" not found in CloudSync`,
      });
    }

    const shouldGrant =
      typeof req.body?.granted === "boolean"
        ? req.body.granted
        : req.body?.action === "remove"
        ? false
        : req.body?.action === "add"
        ? true
        : !goatUsers.has(key);

    if (shouldGrant) {
      goatUsers.add(key);
    } else {
      goatUsers.delete(key);
    }

    persistGoatUsers();

    const canonicalTarget = csMap.get(key)?.username || rawUsername;
    const canonicalGoats = getCanonicalGoatUsers(csMap);
    recordStaffAction({
      action: shouldGrant ? "award_goat" : "remove_goat",
      actor,
      targetUsername: canonicalTarget,
      details: shouldGrant ? "awarded golden GOAT title" : "removed GOAT title",
    });
    broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");
    broadcastToClients(
      {
        type: "chat-event",
        event: "GOAT_UPDATED",
        goatUsers: canonicalGoats,
        targetUsername: canonicalTarget,
        granted: shouldGrant,
        by: actor.username,
      },
      "all"
    );

    res.json({
      success: true,
      goatUsers: canonicalGoats,
      targetUsername: canonicalTarget,
      granted: shouldGrant,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/api/chat/mod/delete-message", async (req, res) => {
  ensureChatMetaLoaded();
  try {
    const actor = await getModActor(req);
    const messageId = String(req.body?.messageId || "").trim();
    if (!messageId) {
      return res.status(400).json({ success: false, error: "messageId required" });
    }

    const idx = chatHistory.findIndex((m) => m.id === messageId);
    const targetMsg = idx >= 0 ? chatHistory[idx] : null;
    const isAuthor =
      Boolean(targetMsg && actor.usernameLower && targetMsg.author?.toLowerCase() === actor.usernameLower);
    const targetClan =
      targetMsg?.channel?.startsWith("clan:") ? getClanByChannelServer(targetMsg.channel) : null;
    const isClanLeader = Boolean(
      targetClan && actor.usernameLower && String(targetClan.owner || "").trim().toLowerCase() === actor.usernameLower
    );

    if (!actor.isMod && !isAuthor && !isClanLeader) {
      return res.status(403).json({
        success: false,
        error: "Only staff moderators, clan leaders, or the message author can delete this message",
      });
    }
    if (targetMsg && (targetMsg.channel?.startsWith("dm:") || targetMsg.channel?.startsWith("group:")) && !isAuthor) {
      return res.status(403).json({ success: false, error: "Cannot delete private DM or group messages" });
    }

    if (idx >= 0) {
      if (chatHistory[idx]?.id) deletedChatMessageIds.add(String(chatHistory[idx].id));
      chatHistory.splice(idx, 1);
      persistChatHistory();
    }
    if (actor.isMod && targetMsg && (!isAuthor || actor.hasAdminSecret)) {
      const snippet = targetMsg.text
        ? String(targetMsg.text).slice(0, 90)
        : targetMsg.imageUrl
        ? "[image attachment]"
        : targetMsg.gifUrl
        ? "[gif]"
        : "[message]";
      recordStaffAction({
        action: "delete_message",
        actor,
        targetUsername: targetMsg.author || "",
        channel: targetMsg.channel || "",
        details: snippet,
      });
    }

    broadcastChatPayload(targetMsg?.channel || "", {
      type: "chat-event",
      event: "MESSAGE_DELETED",
      messageId,
      channel: targetMsg?.channel || "",
      by: actor.username || "staff",
    });
    res.json({ success: true, messageId });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/api/chat/mod/bulk-delete-messages", async (req, res) => {
  ensureChatMetaLoaded();
  try {
    const actor = await getModActor(req);
    if (!actor.isMod) {
      return res.status(403).json({ success: false, error: "Only staff moderators/admins can bulk-delete messages" });
    }
    const rawIds = Array.isArray(req.body?.messageIds) ? req.body.messageIds : [];
    const targetIds = new Set(
      rawIds
        .map((id) => String(id || "").trim())
        .filter(Boolean)
        .slice(0, 150),
    );
    if (targetIds.size === 0) {
      return res.status(400).json({ success: false, error: "No message IDs provided" });
    }
    const channelHint = String(req.body?.channel || "").trim();
    const deletedIds = [];
    const touchedChannels = new Set();

    for (let i = chatHistory.length - 1; i >= 0; i--) {
      const m = chatHistory[i];
      if (!m || !targetIds.has(String(m.id || ""))) continue;
      // Protect private DMs/groups unless owner/admin secret or author
      const isPrivate = m.channel?.startsWith("dm:") || m.channel?.startsWith("group:");
      const isAuthor =
        actor.usernameLower && String(m.author || "").trim().toLowerCase() === actor.usernameLower;
      if (isPrivate && !isAuthor && !actor.isOwner && !actor.hasAdminSecret) continue;
      deletedIds.push(String(m.id));
      deletedChatMessageIds.add(String(m.id));
      if (m.channel) touchedChannels.add(m.channel);
      chatHistory.splice(i, 1);
    }

    if (deletedIds.length > 0) {
      persistChatHistory();
      recordStaffAction({
        action: "bulk_delete_messages",
        actor,
        targetUsername: "",
        channel: channelHint || Array.from(touchedChannels)[0] || "",
        details: `Bulk-deleted ${deletedIds.length} message(s)`,
      });
      const channelsToNotify = touchedChannels.size > 0 ? Array.from(touchedChannels) : [channelHint];
      for (const ch of channelsToNotify) {
        broadcastChatPayload(ch || "", {
          type: "chat-event",
          event: "MESSAGES_BULK_DELETED",
          messageIds: deletedIds,
          channel: ch || "",
          by: actor.username || "staff",
        });
      }
    }

    res.json({ success: true, deletedIds, deletedCount: deletedIds.length });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to bulk-delete messages" });
  }
});

app.post("/api/chat/mod/clear-channel", async (req, res) => {
  ensureChatMetaLoaded();
  try {
    const actor = await getModActor(req);
    if (!actor.isMod) {
      return res.status(403).json({ success: false, error: "Staff moderator permissions required" });
    }
    const channel = String(req.body?.channel || "").trim();
    const targetUsername = String(req.body?.targetUsername || "").trim().replace(/^@/, "");
    const targetLower = targetUsername.toLowerCase();

    if (!channel && !targetLower) {
      return res.status(400).json({ success: false, error: "channel or targetUsername required" });
    }
    if (channel.startsWith("dm:") || channel.startsWith("group:")) {
      return res.status(403).json({ success: false, error: "Cannot purge DM or group channels" });
    }

    let removed = 0;
    for (let i = chatHistory.length - 1; i >= 0; i--) {
      const m = chatHistory[i];
      if (!m || String(m.channel || "").startsWith("dm:") || String(m.channel || "").startsWith("group:")) continue;
      const matchesChan = !channel || m.channel === channel;
      const matchesUser = !targetLower || String(m.author || "").toLowerCase() === targetLower;
      if (matchesChan && matchesUser) {
        chatHistory.splice(i, 1);
        removed++;
      }
    }
    if (removed > 0) persistChatHistory();

    recordStaffAction({
      action: "purge_messages",
      actor,
      targetUsername,
      channel,
      details: `cleared ${removed} message(s)${channel ? ` in #${channel}` : ""}`,
    });

    broadcastToClients(
      {
        type: "chat-event",
        event: "CHANNEL_CLEARED",
        channel,
        targetUsername,
        by: actor.username || "staff",
      },
      "all"
    );
    res.json({ success: true, removed });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/api/chat/mod/timeout", async (req, res) => {
  ensureChatMetaLoaded();
  try {
    const actor = await getModActor(req);
    if (!actor.isMod) {
      return res.status(403).json({ success: false, error: "Staff moderator permissions required" });
    }
    const targetUsername = String(req.body?.username || "").trim().replace(/^@/, "");
    const targetKey = targetUsername.toLowerCase();
    if (!targetKey) {
      return res.status(400).json({ success: false, error: "username required" });
    }
    if (OWNER_USERNAMES.has(targetKey)) {
      return res.status(403).json({ success: false, error: "Cannot timeout the site owner" });
    }
    if (staffModerators.has(targetKey) && !actor.isOwner) {
      return res.status(403).json({ success: false, error: "Only the owner can timeout another moderator" });
    }

    const durationMinutes = Number(req.body?.durationMinutes ?? 5);
    const reason = String(req.body?.reason || "").trim().slice(0, 140);

    let entry = null;
    if (durationMinutes === 0) {
      chatTimeouts.delete(targetKey);
    } else {
      const until = durationMinutes < 0 ? -1 : Date.now() + Math.min(43200, durationMinutes) * 60 * 1000;
      entry = {
        until,
        reason,
        by: actor.username || "staff",
        updatedAt: new Date().toISOString(),
      };
      chatTimeouts.set(targetKey, entry);
    }
    persistChatTimeouts();
    if (durationMinutes !== 0) {
      const penalty = durationMinutes < 0 || durationMinutes >= 1440 ? -35 : -25;
      applyAccountStandingPenalty(targetUsername, {
        type: "mute",
        delta: penalty,
        reason: reason || (durationMinutes < 0 ? "permanent mute" : `muted ${durationMinutes}m`),
        by: actor.username || "staff",
      });
    }

    const durationLabel =
      durationMinutes === 0
        ? "unmuted user"
        : durationMinutes < 0 || durationMinutes >= 525600
        ? "permanent mute"
        : durationMinutes >= 60
        ? `muted ${Math.round(durationMinutes / 60)}h`
        : `muted ${durationMinutes}m`;
    recordStaffAction({
      action: durationMinutes === 0 ? "unmute" : "timeout",
      actor,
      targetUsername,
      details: reason ? `${durationLabel} · ${reason}` : durationLabel,
    });

    broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");
    broadcastToClients(
      {
        type: "chat-event",
        event: "MOD_UPDATE",
        action: durationMinutes === 0 ? "unmute" : "timeout",
        username: targetUsername,
        until: entry ? entry.until : 0,
        reason,
        by: actor.username || "staff",
      },
      "all"
    );

    res.json({
      success: true,
      username: targetUsername,
      until: entry ? entry.until : 0,
      reason,
      userLogs: getStaffLogsForUser(targetKey, 60),
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Staff-only audit logs and private moderation notes on users (never exposed to non-staff)
const ALLOWED_STAFF_NOTE_CATEGORIES = new Set(["general", "warning", "watch", "positive"]);

app.get("/api/chat/mod/logs", async (req, res) => {
  await ensureChatMetaReadyAsync();
  const actor = await getModActor(req);
  if (!actor.isMod) {
    return res.status(403).json({ success: false, error: "Staff or admin access required" });
  }
  const filterUser = String(req.query.username || "").trim().replace(/^@/, "").toLowerCase();
  const limitRaw = parseInt(String(req.query.limit || "100"), 10);
  const limit = Number.isFinite(limitRaw) ? Math.min(250, Math.max(1, limitRaw)) : 100;
  const logs = filterUser
    ? getStaffLogsForUser(filterUser, limit)
    : staffActionLogs.slice(-limit).reverse();
  res.json({ success: true, logs });
});

app.get("/api/chat/mod/notes", async (req, res) => {
  await ensureChatMetaReadyAsync();
  const actor = await getModActor(req);
  if (!actor.isMod) {
    return res.status(403).json({ success: false, error: "Staff or admin access required" });
  }
  const rawUser = String(req.query.username || "").trim().replace(/^@/, "");
  if (rawUser) {
    const key = rawUser.toLowerCase();
    return res.json({
      success: true,
      username: rawUser,
      notes: getStaffNotesForUser(key),
    });
  }
  res.json({
    success: true,
    recentNotes: getAllStaffNotesList(120),
  });
});

app.post("/api/chat/mod/notes", async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const actor = await getModActor(req);
    if (!actor.isMod) {
      return res.status(403).json({ success: false, error: "Staff or admin access required" });
    }
    const rawUsername = String(req.body?.username || "").trim().replace(/^@/, "");
    const noteText = String(req.body?.note || "").trim().slice(0, 400);
    const rawCat = String(req.body?.category || "general").trim().toLowerCase();
    const category = ALLOWED_STAFF_NOTE_CATEGORIES.has(rawCat) ? rawCat : "general";

    if (!rawUsername || rawUsername.length > 40) {
      return res.status(400).json({ success: false, error: "Valid target username is required" });
    }
    if (!noteText) {
      return res.status(400).json({ success: false, error: "Note text cannot be empty" });
    }

    const key = rawUsername.toLowerCase();
    let csMap = await getCloudSyncUsersMapAsync();
    if (csMap.size > 0 && !csMap.has(key)) {
      ({ csMap } = await ensureCloudSyncUserInMap(rawUsername));
    }
    if (csMap.size > 0 && !csMap.has(key) && !knownUsers.has(key)) {
      return res.status(404).json({
        success: false,
        error: `User "@${rawUsername}" not found in CloudSync`,
      });
    }

    const canonicalTarget = csMap.get(key)?.username || rawUsername;
    const entry = {
      id: `snote_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      targetUsername: canonicalTarget,
      author: actor.username || "staff",
      authorRole: actor.role || "mod",
      note: noteText,
      category,
      createdAt: Date.now(),
    };
    const existing = staffUserNotes.get(key) || [];
    const nextList = [entry, ...existing].slice(0, MAX_NOTES_PER_USER);
    staffUserNotes.set(key, nextList);
    persistStaffUserNotes();
    if (category === "warning") {
      applyAccountStandingPenalty(canonicalTarget, {
        type: "warning",
        delta: -15,
        reason: noteText.slice(0, 120),
        by: actor.username || "staff",
      });
    }

    recordStaffAction({
      action: "note_added",
      actor,
      targetUsername: canonicalTarget,
      details: `[${category}] ${noteText.slice(0, 120)}`,
    });

    res.status(201).json({
      success: true,
      note: entry,
      notes: nextList,
      userLogs: getStaffLogsForUser(key, 60),
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.delete("/api/chat/mod/notes/:noteId", async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const actor = await getModActor(req);
    if (!actor.isMod) {
      return res.status(403).json({ success: false, error: "Staff or admin access required" });
    }
    const noteId = String(req.params.noteId || "").trim();
    if (!noteId) {
      return res.status(400).json({ success: false, error: "noteId required" });
    }

    let foundKey = "";
    let removedEntry = null;
    const hintKey = String(req.query.username || req.body?.username || "")
      .trim()
      .replace(/^@/, "")
      .toLowerCase();
    const keysToScan = hintKey ? [hintKey] : Array.from(staffUserNotes.keys());

    for (const uk of keysToScan) {
      const list = staffUserNotes.get(uk);
      if (!Array.isArray(list)) continue;
      const idx = list.findIndex((n) => n && n.id === noteId);
      if (idx >= 0) {
        foundKey = uk;
        removedEntry = list[idx];
        const nextList = list.filter((n) => n && n.id !== noteId);
        if (nextList.length > 0) staffUserNotes.set(uk, nextList);
        else staffUserNotes.delete(uk);
        break;
      }
    }

    if (!removedEntry) {
      return res.status(404).json({ success: false, error: "Staff note not found" });
    }

    deletedStaffNoteIds.add(noteId);
    persistStaffUserNotes({ includeTombstones: true });

    recordStaffAction({
      action: "note_deleted",
      actor,
      targetUsername: removedEntry.targetUsername || foundKey,
      details: `removed [${removedEntry.category || "general"}] note`,
    });

    res.json({
      success: true,
      noteId,
      notes: getStaffNotesForUser(foundKey),
      userLogs: getStaffLogsForUser(foundKey, 60),
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/api/voice/signal", (req, res) => {
  try {
    const body = req.body || {};
    const sigType = body.signalType || body.type;
    const clientId = body.fromClientId || body.peerId || body.clientId;
    const targetClientId = body.targetClientId || body.targetPeerId || null;
    const sdpOrCandidate = body.sdpOrCandidate || body.payload || null;
    const { roomId, username, avatarColor, muted, deafened, speaking, videoEnabled, screenSharing } = body;

    if (!sigType || !clientId) {
      return res.status(400).json({ success: false, error: "Missing voice signal params" });
    }

    if (sigType === "VOICE_JOIN" && roomId) {
      for (const [, peers] of voiceRooms.entries()) {
        peers.delete(clientId);
      }
      if (!voiceRooms.has(roomId)) {
        voiceRooms.set(roomId, new Map());
      }
      voiceRooms.get(roomId).set(clientId, {
        clientId,
        peerId: clientId,
        username: username || "User",
        avatarColor: avatarColor || "#3b82f6",
        muted: !!muted,
        deafened: !!deafened,
        videoEnabled: !!videoEnabled,
        screenSharing: !!screenSharing,
      });
    } else if (sigType === "VOICE_LEAVE") {
      for (const [rId, peers] of voiceRooms.entries()) {
        peers.delete(clientId);
        if (peers.size === 0) voiceRooms.delete(rId);
      }
    } else if (sigType === "VOICE_STATE" && roomId && voiceRooms.has(roomId)) {
      const peer = voiceRooms.get(roomId).get(clientId);
      if (peer) {
        if (typeof muted === "boolean") peer.muted = muted;
        if (typeof deafened === "boolean") peer.deafened = deafened;
        if (typeof videoEnabled === "boolean") peer.videoEnabled = videoEnabled;
        if (typeof screenSharing === "boolean") peer.screenSharing = screenSharing;
      }
    }

    const activeVoice = {};
    for (const [rId, peers] of voiceRooms.entries()) {
      activeVoice[rId] = Array.from(peers.values());
    }

    const signalEvent = {
      type: "voice-event",
      signalType: sigType,
      roomId,
      fromClientId: clientId,
      peerId: clientId,
      username,
      avatarColor,
      targetClientId,
      targetPeerId: targetClientId,
      sdpOrCandidate,
      payload: sdpOrCandidate,
      muted: typeof muted === "boolean" ? muted : undefined,
      deafened: typeof deafened === "boolean" ? deafened : undefined,
      speaking: typeof speaking === "boolean" ? speaking : undefined,
      videoEnabled: typeof videoEnabled === "boolean" ? videoEnabled : undefined,
      screenSharing: typeof screenSharing === "boolean" ? screenSharing : undefined,
      participants: roomId ? activeVoice[roomId] || [] : [],
      voiceRooms: activeVoice,
    };

    if (targetClientId) {
      broadcastToClients(signalEvent, targetClientId);
    } else {
      broadcastToClients(signalEvent, "all");
    }

    res.json({ success: true, voiceRooms: activeVoice });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// -- Chess: matchmaking + move relay (cluster-safe: events are relayed by clientId / username) --
const chessQueue = new Map(); // clientId -> { clientId, name, rating, tc, at }
const chessActiveMatches = new Map(); // gameId -> { gameId, white, black, tc, wager, startedAt, mode }
const chessPlayingNow = new Map(); // clientId -> { clientId, name, opp, mode, rating, at }
const CHESS_TCS = new Set(["1+0", "3+2", "5+0", "10+0", "15+10"]);
const CHESS_SIGNAL_KINDS = new Set(["move", "resign", "draw-offer", "draw-accept", "draw-decline", "flag"]);

function chessCleanName(n, cid) {
  const s = String(n || "").replace(/[^\w\- .]/g, "").trim().slice(0, 24);
  return s || "guest_" + String(cid || "").slice(-4);
}
function chessEmitToClient(toClientId, event, data) {
  try {
    broadcastToClients({ type: "chess-event", event, toClientId, data }, toClientId);
  } catch {}
}
function chessNewGameId() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}
function chessStartGame(a, b, tc, wager = 0) {
  const gameId = chessNewGameId();
  const aWhite = Math.random() < 0.5;
  const white = aWhite ? a : b;
  const black = aWhite ? b : a;
  const cleanWager = Math.max(0, Math.min(500, Math.round(Number(wager) || 0)));
  chessActiveMatches.set(gameId, {
    gameId,
    white: { name: white.name, rating: white.rating },
    black: { name: black.name, rating: black.rating },
    tc,
    wager: cleanWager,
    startedAt: Date.now(),
  });
  if (chessActiveMatches.size > 120) {
    const first = chessActiveMatches.keys().next().value;
    if (first) chessActiveMatches.delete(first);
  }
  const mk = (me, opp, color) => ({
    gameId,
    color,
    tc,
    wager: cleanWager,
    opponent: { name: opp.name, rating: opp.rating, clientId: opp.clientId },
  });
  chessEmitToClient(white.clientId, "match", mk(white, black, "w"));
  chessEmitToClient(black.clientId, "match", mk(black, white, "b"));
  return gameId;
}
function chessPruneQueue() {
  const now = Date.now();
  for (const [k, v] of chessQueue.entries()) {
    if (now - v.at > 30000) chessQueue.delete(k);
  }
}

app.post("/api/chess/queue", express.json({ limit: "4kb" }), (req, res) => {
  const b = req.body || {};
  const clientId = String(b.clientId || "").slice(0, 80);
  const tc = CHESS_TCS.has(String(b.tc)) ? String(b.tc) : "5+0";
  if (!clientId) return res.status(400).json({ ok: false, error: "clientId required" });
  chessPruneQueue();
  const me = {
    clientId,
    name: chessCleanName(b.name, clientId),
    rating: Math.max(100, Math.min(3200, Math.round(Number(b.rating) || 800))),
    tc,
    at: Date.now(),
  };
  let best = null;
  for (const w of chessQueue.values()) {
    if (w.clientId === clientId || w.tc !== tc) continue;
    if (w.name.toLowerCase() === me.name.toLowerCase()) continue;
    if (!best || Math.abs(w.rating - me.rating) < Math.abs(best.rating - me.rating)) best = w;
  }
  if (best) {
    chessQueue.delete(best.clientId);
    chessQueue.delete(clientId);
    chessStartGame(me, best, tc);
    return res.json({ ok: true, matched: true });
  }
  chessQueue.set(clientId, me);
  res.json({ ok: true, matched: false, waiting: chessQueue.size });
});

app.post("/api/chess/cancel", express.json({ limit: "2kb" }), (req, res) => {
  chessQueue.delete(String(req.body?.clientId || ""));
  res.json({ ok: true });
});

app.post("/api/chess/challenge", express.json({ limit: "4kb" }), (req, res) => {
  const b = req.body || {};
  const clientId = String(b.clientId || "").slice(0, 80);
  const toUsername = String(b.toUsername || "").trim().replace(/^@+/, "").slice(0, 32);
  if (!clientId || !toUsername) return res.status(400).json({ ok: false, error: "missing fields" });
  const tc = CHESS_TCS.has(String(b.tc)) ? String(b.tc) : "5+0";
  const from = {
    clientId,
    name: chessCleanName(b.name, clientId),
    rating: Math.max(100, Math.min(3200, Math.round(Number(b.rating) || 800))),
  };
  if (from.name.toLowerCase() === toUsername.toLowerCase()) {
    return res.status(400).json({ ok: false, error: "you can't challenge yourself" });
  }
  const wager = Math.max(0, Math.min(500, Math.round(Number(b.wager) || 0)));
  try {
    broadcastToClients(
      { type: "chess-event", event: "challenge", toUsername: toUsername.toLowerCase(), data: { from, tc, wager, at: Date.now() } },
      toUsername.toLowerCase(),
    );
  } catch {}
  res.json({ ok: true });
});

app.post("/api/chess/respond", express.json({ limit: "4kb" }), (req, res) => {
  const b = req.body || {};
  const clientId = String(b.clientId || "").slice(0, 80);
  const ch = b.challenger || {};
  const chId = String(ch.clientId || "").slice(0, 80);
  if (!clientId || !chId) return res.status(400).json({ ok: false, error: "missing fields" });
  const tc = CHESS_TCS.has(String(b.tc)) ? String(b.tc) : "5+0";
  const me = {
    clientId,
    name: chessCleanName(b.name, clientId),
    rating: Math.max(100, Math.min(3200, Math.round(Number(b.rating) || 800))),
  };
  if (!b.accept) {
    chessEmitToClient(chId, "challenge-declined", { name: me.name });
    return res.json({ ok: true });
  }
  const challenger = {
    clientId: chId,
    name: chessCleanName(ch.name, chId),
    rating: Math.max(100, Math.min(3200, Math.round(Number(ch.rating) || 800))),
  };
  const wager = Math.max(0, Math.min(500, Math.round(Number(b.wager) || 0)));
  chessStartGame(me, challenger, tc, wager);
  res.json({ ok: true });
});

app.post("/api/chess/signal", express.json({ limit: "4kb" }), (req, res) => {
  const b = req.body || {};
  const kind = String(b.kind || "");
  const toClientId = String(b.toClientId || "").slice(0, 80);
  if (!CHESS_SIGNAL_KINDS.has(kind) || !toClientId) {
    return res.status(400).json({ ok: false, error: "bad signal" });
  }
  const d = b.data && typeof b.data === "object" ? b.data : {};
  const data = {
    gameId: String(b.gameId || "").slice(0, 40),
    from: Number.isInteger(d.from) ? d.from : undefined,
    to: Number.isInteger(d.to) ? d.to : undefined,
    promo: typeof d.promo === "string" ? d.promo.slice(0, 1) : undefined,
    clocks: d.clocks && typeof d.clocks === "object"
      ? { w: Number(d.clocks.w) || 0, b: Number(d.clocks.b) || 0 }
      : undefined,
  };
  chessEmitToClient(toClientId, kind, data);
  res.json({ ok: true });
});

// CookieChess one-way bot reactions powered by Cookie AI (OpenRouter)
const chessTalkCooldown = new Map();
app.post("/api/chess/bot-talk", express.json({ limit: "4kb" }), async (req, res) => {
  const b = req.body || {};
  const botName = String(b.botName || "Bot").trim().slice(0, 40);
  const personality = String(b.personality || "witty chess opponent").trim().slice(0, 320);
  const event = String(b.event || "move").trim().slice(0, 40);
  const lastMove = String(b.lastMove || "").trim().slice(0, 16);
  const playerName = String(b.playerName || "player").trim().slice(0, 28);
  const evalBot = Math.max(-2000, Math.min(2000, Math.round(Number(b.evalBot) || 0)));
  const moveNum = Math.max(0, Math.min(300, Math.round(Number(b.moveNum) || 0)));
  const fallback = String(b.fallback || "").trim().slice(0, 180);

  const ip = typeof getClientIpSimple === "function" ? getClientIpSimple(req, req.socket) : "anon";
  const now = Date.now();
  const prev = chessTalkCooldown.get(ip) || 0;
  if (now - prev < 2200 || !OPENROUTER_API_KEY) {
    return res.json({ ok: true, line: fallback || "", ai: false });
  }
  chessTalkCooldown.set(ip, now);
  if (chessTalkCooldown.size > 2000) chessTalkCooldown.clear();

  const situation =
    event === "start" ? `Game just started against ${playerName}. Give a short cocky or funny opening greeting.`
    : event === "player_blunder" ? `${playerName} just blundered badly with ${lastMove}! Roast them brutally but playfully.`
    : event === "bot_scared" ? `You are losing badly (eval ${(evalBot / 100).toFixed(1)}) after ${playerName} played ${lastMove}! Act genuinely nervous, sweating, or scared.`
    : event === "bot_checked" ? `${playerName} just put your king in check with ${lastMove}! React with surprise or panic.`
    : event === "bot_check" ? `You just checked ${playerName}'s king with ${lastMove}! Taunt them.`
    : event === "bot_capture" ? `You just captured a piece with ${lastMove} (eval ${(evalBot / 100).toFixed(1)}). Glorify or tease ${playerName}.`
    : event === "bot_win" ? `You just beat ${playerName} at chess! Drop a victorious roast or mic-drop.`
    : event === "bot_loss" ? `${playerName} just beat you at chess! React dramatically in defeat.`
    : event === "draw" ? `The game ended in a draw against ${playerName}. React in character.`
    : `Move ${moveNum}, last move was ${lastMove}, your position eval is ${(evalBot / 100).toFixed(1)} (positive = you winning, negative = you losing). Give a short reaction.`;

  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 7000);
  try {
    const r = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${OPENROUTER_API_KEY}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "https://mathpath.edu",
        "X-Title": "MathPath Learning",
      },
      body: JSON.stringify({
        model: OPENROUTER_MODEL,
        messages: [
          {
            role: "system",
            content: `You are ${botName}, a chess bot playing against ${playerName}. Personality: ${personality}. Write ONE short punchy in-character reaction (5 to 18 words max). No quotes around your reply, no markdown, no hashtags, PG-13.`,
          },
          { role: "user", content: situation },
        ],
        max_tokens: 64,
        temperature: 0.92,
      }),
      signal: ctrl.signal,
    });
    clearTimeout(t);
    const data = await r.json().catch(() => null);
    let line = String(data?.choices?.[0]?.message?.content || "").trim();
    line = line.replace(/^["'`]+|["'`]+$/g, "").replace(/\s+/g, " ").slice(0, 180);
    if (!r.ok || !line) return res.json({ ok: true, line: fallback || "", ai: false });
    return res.json({ ok: true, line, ai: true });
  } catch {
    clearTimeout(t);
    return res.json({ ok: true, line: fallback || "", ai: false });
  }
});

// CookieChess Playing Now + Live Lobby + Weekly Arena Tournament
function chessCurrentWeekId() {
  const d = new Date();
  const tmp = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = tmp.getUTCDay() || 7;
  tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((tmp - yearStart) / 86400000) + 1) / 7);
  return `${tmp.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}
function chessWeekResetMs() {
  const now = new Date();
  const day = now.getUTCDay(); // 0=Sun..6=Sat
  const daysUntilMon = day === 0 ? 1 : 8 - day;
  const nextMon = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + daysUntilMon, 0, 0, 0);
  return Math.max(0, nextMon - Date.now());
}

app.post("/api/chess/presence", express.json({ limit: "2kb" }), (req, res) => {
  const b = req.body || {};
  const clientId = String(b.clientId || "").slice(0, 80);
  if (!clientId) return res.json({ ok: true });
  if (b.active === false) {
    chessPlayingNow.delete(clientId);
    if (b.gameId) chessActiveMatches.delete(String(b.gameId));
    return res.json({ ok: true });
  }
  chessPlayingNow.set(clientId, {
    clientId,
    name: chessCleanName(b.name, clientId),
    opp: String(b.opp || "").slice(0, 32),
    mode: b.mode === "online" ? "online" : b.mode === "bot" ? "bot" : "lobby",
    rating: Math.max(100, Math.min(3200, Math.round(Number(b.rating) || 800))),
    allowChallenges: String(b.allowChallenges || "everyone"),
    at: Date.now(),
  });
  res.json({ ok: true });
});

app.get("/api/chess/lobby", (_req, res) => {
  const now = Date.now();
  chessPruneQueue();
  for (const [k, v] of chessPlayingNow.entries()) {
    if (now - v.at > 90000) chessPlayingNow.delete(k);
  }
  for (const [k, v] of chessActiveMatches.entries()) {
    if (now - v.startedAt > 45 * 60000) chessActiveMatches.delete(k);
  }
  const playingNow = Array.from(chessPlayingNow.values())
    .filter((p) => p.mode === "bot" || p.mode === "online")
    .slice(0, 20);
  const onlineUsers = [];
  const seenNames = new Set();
  try {
    for (const c of liveClients.values()) {
      const u = String(c?.username || "").trim();
      if (!u || /^guest/i.test(u) || u.toLowerCase() === "anonymous" || u.toLowerCase() === "cookieai") continue;
      const ul = u.toLowerCase();
      if (seenNames.has(ul)) continue;
      seenNames.add(ul);
      onlineUsers.push({ name: u, game: c.game || "browsing" });
      if (onlineUsers.length >= 40) break;
    }
  } catch {}
  res.json({
    ok: true,
    queueCount: chessQueue.size,
    playingNow,
    liveMatches: Array.from(chessActiveMatches.values()).slice(0, 15),
    onlineUsers,
  });
});

const CHESS_ARENA_KEY = "chess_weekly_arena_v1";
async function chessArenaLoad() {
  const weekId = chessCurrentWeekId();
  try {
    const v = await kvGetJson(CHESS_ARENA_KEY);
    if (v && v.weekId === weekId && v.players && typeof v.players === "object") return v;
  } catch {}
  return { weekId, players: {} };
}

app.get("/api/chess/events", async (_req, res) => {
  const arena = await chessArenaLoad();
  const rows = Object.values(arena.players);
  rows.sort((a, b) => (b.points - a.points) || (b.wins - a.wins));
  res.setHeader("Cache-Control", "public, max-age=15");
  res.json({
    ok: true,
    weekId: arena.weekId,
    resetInMs: chessWeekResetMs(),
    rows: rows.slice(0, 40),
  });
});

app.post("/api/chess/arena-score", express.json({ limit: "2kb" }), async (req, res) => {
  let user = null;
  try {
    user = await getAuthenticatedCloudSyncUser(req, { allowUnmirroredJwt: USE_SUPABASE_CLOUDSYNC });
  } catch {}
  if (!user?.username) return res.status(401).json({ ok: false, error: "sign in to join the weekly arena" });
  const b = req.body || {};
  const result = b.result === "win" ? "win" : b.result === "draw" ? "draw" : "loss";
  const mode = b.mode === "online" ? "online" : "bot";
  const arena = await chessArenaLoad();
  const key = String(user.username).toLowerCase();
  const prev = arena.players[key] || { name: String(user.username), points: 0, wins: 0, games: 0, streak: 0 };
  const nextStreak = result === "win" ? prev.streak + 1 : 0;
  const ptsAdd = result === "win" ? (mode === "online" ? 4 : 2) + (nextStreak >= 3 ? 1 : 0) : result === "draw" ? 1 : 0;
  arena.players[key] = {
    name: String(user.username),
    points: prev.points + ptsAdd,
    wins: prev.wins + (result === "win" ? 1 : 0),
    games: prev.games + 1,
    streak: nextStreak,
    updatedAt: Date.now(),
  };
  try {
    await kvSetJson(CHESS_ARENA_KEY, arena);
  } catch {}
  res.json({ ok: true, pointsAdded: ptsAdd, entry: arena.players[key] });
});

// CookieChess leaderboard (persisted in shared KV; signed-in players only)
const CHESS_LB_KEY = "chess_leaderboard_v1";
async function chessLbLoad() {
  try {
    const v = await kvGetJson(CHESS_LB_KEY);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}
app.get("/api/chess/leaderboard", async (req, res) => {
  const lb = await chessLbLoad();
  const sort = req.query.sort === "wins" ? "wins" : "rating";
  const rows = Object.values(lb);
  rows.sort((a, b) => (b[sort] - a[sort]) || (b.rating - a.rating));
  res.setHeader("Cache-Control", "public, max-age=20");
  res.json({
    ok: true,
    rows: rows.slice(0, 50).map((r) => ({ name: r.name, rating: r.rating, peak: r.peak, wins: r.wins, losses: r.losses, draws: r.draws })),
  });
});
app.post("/api/chess/leaderboard", express.json({ limit: "2kb" }), async (req, res) => {
  let user = null;
  try {
    user = await getAuthenticatedCloudSyncUser(req, { allowUnmirroredJwt: USE_SUPABASE_CLOUDSYNC });
  } catch {}
  if (!user?.username) return res.status(401).json({ ok: false, error: "sign in to appear on the leaderboard" });
  const b = req.body || {};
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(n) || 0)));
  const key = String(user.username).toLowerCase();
  const lb = await chessLbLoad();
  const prev = lb[key];
  let rating = clamp(b.rating, 100, 3000);
  let wins = clamp(b.wins, 0, 100000);
  if (prev) {
    rating = Math.min(rating, prev.rating + 80);
    wins = Math.min(wins, prev.wins + 3);
  } else {
    rating = Math.min(rating, 1200);
    wins = Math.min(wins, 5);
  }
  lb[key] = {
    name: String(user.username),
    rating,
    peak: Math.max(rating, prev?.peak || 0),
    wins,
    losses: clamp(b.losses, 0, 100000),
    draws: clamp(b.draws, 0, 100000),
    updatedAt: Date.now(),
  };
  const keys = Object.keys(lb);
  if (keys.length > 2000) {
    keys.sort((x, y) => lb[x].rating - lb[y].rating);
    for (const k of keys.slice(0, keys.length - 2000)) delete lb[k];
  }
  try {
    await kvSetJson(CHESS_LB_KEY, lb);
  } catch {}
  res.json({ ok: true });
});

// --- Game Studio Published Games API (shared SQLite app_kv + Aiven app_kv) ---
async function fetchSupabaseKvKeyAsync(key, { timeoutMs = 15000 } = {}) {
  if (!USE_SUPABASE_CLOUDSYNC || isSupabaseDegraded()) return undefined;
  try {
    if (supabaseHasAppKvTable !== false) {
      try {
        const res = await aivenDb.query(
          "SELECT v FROM public.app_kv WHERE k = $1 LIMIT 1",
          [String(key)],
        );
        supabaseHasAppKvTable = true;
        const row = res.rows?.[0];
        if (row && typeof row.v === "string") {
          try {
            return JSON.parse(row.v);
          } catch {}
        }
        return null;
      } catch (err) {
        if (err?.code === "42P01") {
          supabaseHasAppKvTable = false;
        } else {
          throw err;
        }
      }
    }
    if (supabaseHasAppKvTable === false && !isSupabaseDegraded()) {
      const sysId = supabaseKvSysUserId || (await getOrCreateSupabaseSystemKvUserId());
      if (sysId) {
        const row = await dbGetSyncPayload(sysId);
        if (row?.payload_json) {
          try {
            const parsed = JSON.parse(String(row.payload_json));
            if (parsed?.kv && parsed.kv[key] !== undefined) {
              return parsed.kv[key];
            }
          } catch {}
        }
      }
    }
  } catch (err) {
    console.warn(`[studio] Aiven ${key} fetch warning:`, err?.message);
  }
  return undefined;
}

async function flushKvKeyToSqliteAndSupabaseAsync(key, value, { awaitRemote = false, timeoutMs = 25000 } = {}) {
  localKvSetJson(key, value);
  if (pendingSupabaseKvTimers.has(String(key))) {
    clearTimeout(pendingSupabaseKvTimers.get(String(key)));
    pendingSupabaseKvTimers.delete(String(key));
  }
  if (!USE_SUPABASE_CLOUDSYNC || isSupabaseDegraded()) {
    return { persistedRemote: false };
  }
  if (awaitRemote) {
    const r = await persistKvKeyToSupabaseAsync(key, { timeoutMs }).catch(() => ({ ok: false }));
    return { persistedRemote: Boolean(r?.ok) };
  }
  scheduleSupabaseKvSync(key);
  return { persistedRemote: false };
}

let studioGamesRemoteRefreshPromise = null;
async function getMergedStudioGamesAsync({ forceRemote = false } = {}) {
  await ensureChatMetaReadyAsync();
  const localGames = kvGetJson(STUDIO_GAMES_KV_KEY, []);
  let remoteGames;
  // Egress optimization: once app_kv is loaded on startup (hasLoadedRemoteKvSuccessfully === true),
  // serve all studio games directly from RAM (publishedStudioGames) without re-downloading multi-MB HTML game blobs from Supabase.
  if (
    USE_SUPABASE_CLOUDSYNC &&
    !isSupabaseDegraded() &&
    !hasLoadedRemoteKvSuccessfully &&
    (forceRemote || Date.now() - studioGamesRemoteSyncedAt > 8000)
  ) {
    if (!studioGamesRemoteRefreshPromise) {
      studioGamesRemoteRefreshPromise = fetchSupabaseKvKeyAsync(STUDIO_GAMES_KV_KEY, { timeoutMs: 15000 })
        .then((val) => {
          if (val !== undefined) studioGamesRemoteSyncedAt = Date.now();
          return Array.isArray(val) ? val : [];
        })
        .catch(() => undefined)
        .finally(() => {
          studioGamesRemoteRefreshPromise = null;
        });
    }
    remoteGames = await studioGamesRemoteRefreshPromise;
  }
  const merged = mergeStudioGamesLists(
    publishedStudioGames,
    Array.isArray(localGames) ? localGames : [],
    Array.isArray(remoteGames) ? remoteGames : []
  );
  publishedStudioGames.splice(0, publishedStudioGames.length, ...merged);
  if (merged.length > 0 && Array.isArray(remoteGames)) {
    localKvSetJson(STUDIO_GAMES_KV_KEY, merged);
    if (merged.length > remoteGames.length) {
      scheduleSupabaseKvSync(STUDIO_GAMES_KV_KEY);
    }
  }
  return publishedStudioGames;
}

app.get(["/api/studio/games", "/api/games/community", "/api/creator/games"], async (req, res) => {
  const forceRemote = req.query.fresh === "1" || req.query.refresh === "1";
  const games = await getMergedStudioGamesAsync({ forceRemote }).catch(() => publishedStudioGames);
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.json({ success: true, games });
});

app.post(["/api/studio/games", "/api/games/community", "/api/creator/games"], async (req, res) => {
  try {
    const { game } = req.body || {};
    if (!game || !String(game.title || "").trim() || !String(game.author || "").trim()) {
      return res.status(400).json({ success: false, error: "Missing game title or author" });
    }
    const cleanTitle = String(game.title).trim().slice(0, 80);
    const cleanDesc = String(game.description || "").trim().slice(0, 240);
    const modCheck = await moderateTextWithOpenAI(`${cleanTitle} ${cleanDesc}`);
    if (modCheck.blocked) {
      return res.status(400).json({
        success: false,
        error: modCheck.reason || "Game title or description blocked by moderation",
      });
    }

    const [authUser] = await Promise.all([
      getAuthenticatedCloudSyncUser(req).catch(() => null),
      getMergedStudioGamesAsync().catch(() => publishedStudioGames),
    ]);

    const requesterName = authUser?.username || String(game.author).trim().slice(0, 60);
    const requesterKey = requesterName.toLowerCase();
    const isStaffPublisher = Boolean(authUser && isStaffRoleUser(authUser.username));

    const nowIso = new Date().toISOString();
    let entryId = String(game.id || "").trim() || `game_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    let existing = publishedStudioGames.find((g) => g.id === entryId);

    // Check for duplicate content before publishing (only block cross-author duplicates for exact HTML/URL uploads)
    const incomingKey = getStudioGameContentKey({ ...game, title: cleanTitle, author: requesterName });
    const isExactFileOrUrlKey = incomingKey.startsWith("html:") || incomingKey.startsWith("url:");
    const dupMatch = publishedStudioGames.find(
      (g) => g.id !== entryId && getStudioGameContentKey(g) === incomingKey
    );
    if (dupMatch) {
      const dupAuthorKey = String(dupMatch.author || "").trim().toLowerCase();
      if (isExactFileOrUrlKey && dupAuthorKey && dupAuthorKey !== requesterKey && !isStaffPublisher) {
        return res.status(409).json({
          success: false,
          error: `This exact game file was already published by @${dupMatch.author}. Edit the HTML or publish a different game.`,
        });
      }
      if (!dupAuthorKey || dupAuthorKey === requesterKey || isStaffPublisher) {
        // Same author re-publishing the same game -> update existing entry instead of duplicating
        existing = dupMatch;
        entryId = dupMatch.id;
      }
    }

    if (existing) {
      const existingAuthorKey = String(existing.author || "").trim().toLowerCase();
      const canCollabStudio = isUserMemberOfStudioServer(
        requesterKey,
        existing.studioId || game.studioId,
        existing.studioName || game.studioName
      );
      if (existingAuthorKey && existingAuthorKey !== requesterKey && !isStaffPublisher && !canCollabStudio) {
        return res.status(403).json({
          success: false,
          error: `Only @${existing.author} or studio collaborators can edit this game`,
        });
      }
    }

    const entry = {
      ...game,
      id: entryId,
      title: cleanTitle,
      description: cleanDesc,
      author: existing?.author || requesterName,
      studioId: String(game.studioId || existing?.studioId || "").trim() || undefined,
      lastEditedBy: requesterName,
      createdAt: existing?.createdAt || game.createdAt || nowIso,
      updatedAt: nowIso,
      plays: Math.max(Number(existing?.plays) || 0, Number(game.plays) || 0),
      likes: Math.max(Number(existing?.likes) || 0, Number(game.likes) || 0),
    };

    const merged = mergeStudioGamesLists([entry], publishedStudioGames);
    publishedStudioGames.splice(0, publishedStudioGames.length, ...merged);
    studioGamesRemoteSyncedAt = Date.now();

    const syncResult = await flushKvKeyToSqliteAndSupabaseAsync(
      STUDIO_GAMES_KV_KEY,
      publishedStudioGames,
      { awaitRemote: true, timeoutMs: 25000 }
    );

    broadcastToClients({ type: "studio-event", event: "GAME_PUBLISHED", game: entry }, "all");
    res.setHeader("Cache-Control", "no-store, max-age=0");
    res.json({
      success: true,
      game: entry,
      persistedRemote: syncResult.persistedRemote,
      totalGames: publishedStudioGames.length,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.delete("/api/studio/games/:id", async (req, res) => {
  try {
    const actor = await getModActor(req);
    await getMergedStudioGamesAsync().catch(() => publishedStudioGames);
    const id = String(req.params.id || "").trim();
    const idx = publishedStudioGames.findIndex((g) => g.id === id);
    if (idx === -1) {
      return res.status(404).json({ success: false, error: "Game not found" });
    }
    const target = publishedStudioGames[idx];
    const isAuthor =
      actor.usernameLower &&
      String(target.author || "").trim().toLowerCase() === actor.usernameLower;
    let isStudioOwner = false;
    if (actor.usernameLower && target.studioId && Array.isArray(customStudios)) {
      const st = customStudios.find((s) => s && String(s.id) === String(target.studioId));
      if (st && String(st.owner || "").trim().toLowerCase() === actor.usernameLower) {
        isStudioOwner = true;
      }
    }
    if (!actor.isMod && !isAuthor && !isStudioOwner) {
      return res.status(403).json({ success: false, error: "Only the game creator, studio owner, or staff can delete this game" });
    }
    publishedStudioGames.splice(idx, 1);
    await flushKvKeyToSqliteAndSupabaseAsync(
      STUDIO_GAMES_KV_KEY,
      publishedStudioGames,
      { awaitRemote: true, timeoutMs: 25000 }
    );
    broadcastToClients({ type: "studio-event", event: "GAME_DELETED", gameId: id }, "all");
    res.json({ success: true, deletedId: id, totalGames: publishedStudioGames.length });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to delete game" });
  }
});

app.post("/api/studio/games/:id/stat", async (req, res) => {
  await getMergedStudioGamesAsync().catch(() => publishedStudioGames);
  const { id } = req.params;
  const { field } = req.body || {};
  const found = publishedStudioGames.find((g) => g.id === id);
  if (!found) {
    return res.status(404).json({ success: false, game: null, error: "Game not found" });
  }

  let liked = false;
  let rewardCoins = 0;

  if (field === "likes") {
    const authUser = await getAuthenticatedCloudSyncUser(req).catch(() => null);
    const reqIp = String(req.headers["cf-connecting-ip"] || req.ip || "").trim();
    const actorKey = authUser?.username
      ? `u:${authUser.username.toLowerCase()}`
      : reqIp
        ? `ip:${reqIp}`
        : "";
    if (!actorKey) {
      return res.status(401).json({ success: false, error: "Sign in to like games" });
    }
    if (!Array.isArray(found.likedBy)) found.likedBy = [];
    if (!Array.isArray(found.rewardedLikesBy)) found.rewardedLikesBy = [];

    const existingIdx = found.likedBy.indexOf(actorKey);
    if (existingIdx >= 0) {
      found.likedBy.splice(existingIdx, 1);
      found.likes = Math.max(0, (Number(found.likes) || 0) - 1);
      liked = false;
    } else {
      found.likedBy.push(actorKey);
      found.likes = Math.max(found.likedBy.length, (Number(found.likes) || 0) + 1);
      liked = true;
      if (!found.rewardedLikesBy.includes(actorKey)) {
        found.rewardedLikesBy.push(actorKey);
        rewardCoins = 2;
      }
    }
  } else if (field === "plays") {
    found.plays = (found.plays || 0) + 1;
  }

  found.updatedAt = new Date().toISOString();
  localKvSetJson(STUDIO_GAMES_KV_KEY, publishedStudioGames);
  scheduleSupabaseKvSync(STUDIO_GAMES_KV_KEY);
  return res.json({ success: true, game: found, liked, rewardCoins });
});

app.get("/api/studio/games/:id/comments", async (req, res) => {
  await ensureChatMetaReadyAsync();
  const gameId = String(req.params.id || "").trim();
  if (!gameId) {
    return res.status(400).json({ success: false, error: "gameId required" });
  }
  const list = (studioGameComments.get(gameId) || [])
    .slice()
    .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0))
    .slice(0, 100);
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.json({ success: true, gameId, comments: list });
});

app.post("/api/studio/games/:id/comments", async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    if (!authUser?.username) {
      return res.status(401).json({ success: false, error: "Sign in to CloudSync to post a comment" });
    }
    const gameId = String(req.params.id || "").trim();
    if (!gameId) {
      return res.status(400).json({ success: false, error: "gameId required" });
    }
    const rawText = String(req.body?.text || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 320);
    if (!rawText) {
      return res.status(400).json({ success: false, error: "Comment cannot be empty" });
    }
    const mod = await moderateTextWithOpenAI(rawText);
    if (mod.blocked || mod.flagged) {
      return res.status(400).json({
        success: false,
        error: mod.reason || "Comment blocked by moderation",
      });
    }
    const now = Date.now();
    const comment = {
      id: `scmt_${now}_${Math.random().toString(36).slice(2, 8)}`,
      username: authUser.username,
      text: rawText,
      createdAt: now,
    };
    const existing = studioGameComments.get(gameId) || [];
    const next = [comment, ...existing].slice(0, 100);
    studioGameComments.set(gameId, next);
    persistStudioGameComments();
    if (typeof awardUserClanXpServer === "function") {
      awardUserClanXpServer(authUser.username.toLowerCase(), 5);
    }
    res.json({ success: true, gameId, comment, comments: next });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to post comment" });
  }
});

app.delete("/api/studio/games/:id/comments/:commentId", async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const actor = await getModActor(req);
    if (!actor.usernameLower && !actor.isMod) {
      return res.status(401).json({ success: false, error: "Unauthorized" });
    }
    const gameId = String(req.params.id || "").trim();
    const commentId = String(req.params.commentId || "").trim();
    const existing = studioGameComments.get(gameId) || [];
    const target = existing.find((c) => c && c.id === commentId);
    if (!target) {
      return res.status(404).json({ success: false, error: "Comment not found" });
    }
    const gameObj = publishedStudioGames.find((g) => g.id === gameId);
    const isCommentAuthor =
      actor.usernameLower && String(target.username || "").trim().toLowerCase() === actor.usernameLower;
    const isGameAuthor =
      actor.usernameLower && String(gameObj?.author || "").trim().toLowerCase() === actor.usernameLower;
    if (!actor.isMod && !isCommentAuthor && !isGameAuthor) {
      return res.status(403).json({ success: false, error: "You cannot delete this comment" });
    }
    deletedStudioCommentIds.add(commentId);
    const next = existing.filter((c) => c && c.id !== commentId);
    studioGameComments.set(gameId, next);
    persistStudioGameComments();
    res.json({ success: true, gameId, deletedId: commentId, comments: next });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to delete comment" });
  }
});

// Serve custom uploaded index.html studio game with CloudSync Player Tracking SDK bridge
app.get("/api/studio/games/:id/play.html", async (req, res) => {
  await getMergedStudioGamesAsync().catch(() => publishedStudioGames);
  const { id } = req.params;
  const found = publishedStudioGames.find((g) => g.id === id);
  if (!found || !found.customHtmlContent) {
    return res.status(404).send("Custom HTML game not found");
  }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Content-Security-Policy", "sandbox allow-scripts allow-pointer-lock allow-popups allow-forms");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.send(found.customHtmlContent);
});

// ==================== CREATIVE STUDIO: SEPARATE MUSIC STUDIOS & TRACKS ====================
const MUSIC_TRACKS_KV_KEY = "music_tracks_v1";
const MUSIC_STUDIOS_KV_KEY = "music_studios_v1";

function loadMusicTracksServer() {
  const arr = kvGetJson(MUSIC_TRACKS_KV_KEY, []);
  return Array.isArray(arr) ? arr : [];
}

function loadMusicStudiosServer() {
  const arr = kvGetJson(MUSIC_STUDIOS_KV_KEY, []);
  return Array.isArray(arr) ? arr : [];
}

app.get("/api/music/studios", async (_req, res) => {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.json({ success: true, studios: loadMusicStudiosServer() });
});

app.post("/api/music/studios", async (req, res) => {
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req).catch(() => null);
    const body = req.body || {};
    const owner = authUser?.username || String(body.owner || "").trim().slice(0, 40);
    const name = String(body.name || "").trim().slice(0, 60);
    const description = String(body.description || "").trim().slice(0, 200);
    const color = /^#[0-9a-fA-F]{6}$/.test(String(body.color || "")) ? String(body.color) : "#a855f7";
    if (!owner || !name) {
      return res.status(400).json({ success: false, error: "Music studio name and owner required" });
    }
    const modCheck = await moderateTextWithOpenAI(`${name} ${description}`);
    if (modCheck.blocked) {
      return res.status(400).json({ success: false, error: modCheck.reason || "Blocked by moderation" });
    }
    const studios = loadMusicStudiosServer();
    const existingIdx = studios.findIndex(
      (s) => s && (s.id === body.id || String(s.owner || "").toLowerCase() === owner.toLowerCase()),
    );
    const nowIso = new Date().toISOString();
    const studio = {
      id: existingIdx >= 0 ? studios[existingIdx].id : `mstudio_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name,
      owner: existingIdx >= 0 ? studios[existingIdx].owner : owner,
      description,
      color,
      members: existingIdx >= 0 ? Array.from(new Set([...(studios[existingIdx].members || []), owner])) : [owner],
      createdAt: existingIdx >= 0 ? studios[existingIdx].createdAt : nowIso,
    };
    if (existingIdx >= 0) studios[existingIdx] = studio;
    else studios.unshift(studio);
    await flushKvKeyToSqliteAndSupabaseAsync(MUSIC_STUDIOS_KV_KEY, studios.slice(0, 500), {
      awaitRemote: true,
      timeoutMs: 15000,
    });
    res.json({ success: true, studio, studios: studios.slice(0, 500) });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to save music studio" });
  }
});

app.get("/api/music/tracks", async (_req, res) => {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.json({ success: true, tracks: loadMusicTracksServer() });
});

app.post("/api/music/tracks", async (req, res) => {
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req).catch(() => null);
    const track = req.body?.track || req.body || {};
    const title = String(track.title || "").trim().slice(0, 80);
    const description = String(track.description || "").trim().slice(0, 220);
    const genre = String(track.genre || "Electronic").trim().slice(0, 32);
    const author = authUser?.username || String(track.author || "").trim().slice(0, 40);
    if (!title || !author || !track.pattern || !Array.isArray(track.pattern.channels)) {
      return res.status(400).json({ success: false, error: "Track title, author, and synth pattern are required" });
    }
    const modCheck = await moderateTextWithOpenAI(`${title} ${description}`);
    if (modCheck.blocked) {
      return res.status(400).json({ success: false, error: modCheck.reason || "Blocked by moderation" });
    }
    const tracks = loadMusicTracksServer();
    const id = String(track.id || "").trim() || `mtrack_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const existingIdx = tracks.findIndex((t) => t && t.id === id);
    const entry = {
      id,
      title,
      description,
      genre,
      author: existingIdx >= 0 ? tracks[existingIdx].author : author,
      studioId: String(track.studioId || "solo_music"),
      studioName: String(track.studioName || `${author} Records`).slice(0, 60),
      studioColor: /^#[0-9a-fA-F]{6}$/.test(String(track.studioColor || "")) ? String(track.studioColor) : "#a855f7",
      bpm: Math.max(40, Math.min(240, Number(track.pattern.bpm) || 120)),
      pattern: track.pattern,
      likes: existingIdx >= 0 ? Number(tracks[existingIdx].likes) || 0 : 0,
      likedBy: existingIdx >= 0 && Array.isArray(tracks[existingIdx].likedBy) ? tracks[existingIdx].likedBy : [],
      plays: existingIdx >= 0 ? Number(tracks[existingIdx].plays) || 0 : 0,
      createdAt: existingIdx >= 0 ? tracks[existingIdx].createdAt : new Date().toISOString(),
    };
    if (existingIdx >= 0) tracks[existingIdx] = entry;
    else tracks.unshift(entry);
    const trimmed = tracks.slice(0, 400);
    await flushKvKeyToSqliteAndSupabaseAsync(MUSIC_TRACKS_KV_KEY, trimmed, {
      awaitRemote: true,
      timeoutMs: 15000,
    });
    res.json({ success: true, track: entry, tracks: trimmed });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to publish track" });
  }
});

app.post("/api/music/tracks/:id/stat", async (req, res) => {
  try {
    const id = String(req.params.id || "").trim();
    const field = String(req.body?.field || "").trim();
    const username = String(req.body?.username || "").trim().toLowerCase();
    const tracks = loadMusicTracksServer();
    const found = tracks.find((t) => t && t.id === id);
    if (!found) return res.status(404).json({ success: false, error: "Track not found" });
    if (field === "play") {
      found.plays = (Number(found.plays) || 0) + 1;
    } else if (field === "like") {
      found.likedBy = Array.isArray(found.likedBy) ? found.likedBy : [];
      if (username && found.likedBy.includes(username)) {
        found.likedBy = found.likedBy.filter((u) => u !== username);
        found.likes = Math.max(0, (Number(found.likes) || 0) - 1);
      } else {
        if (username) found.likedBy.push(username);
        found.likes = (Number(found.likes) || 0) + 1;
      }
    }
    await flushKvKeyToSqliteAndSupabaseAsync(MUSIC_TRACKS_KV_KEY, tracks, { awaitRemote: false });
    res.json({ success: true, track: found });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to update track stat" });
  }
});

app.delete("/api/music/tracks/:id", async (req, res) => {
  try {
    const actor = await getModActor(req);
    const id = String(req.params.id || "").trim();
    const tracks = loadMusicTracksServer();
    const idx = tracks.findIndex((t) => t && t.id === id);
    if (idx === -1) return res.status(404).json({ success: false, error: "Track not found" });
    const target = tracks[idx];
    const isAuthor = actor.usernameLower && String(target.author || "").toLowerCase() === actor.usernameLower;
    if (!actor.isMod && !isAuthor) {
      return res.status(403).json({ success: false, error: "Only the track author or staff can delete this track" });
    }
    tracks.splice(idx, 1);
    await flushKvKeyToSqliteAndSupabaseAsync(MUSIC_TRACKS_KV_KEY, tracks, { awaitRemote: true, timeoutMs: 15000 });
    res.json({ success: true, deletedId: id });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to delete track" });
  }
});

// --- CloudSync Player Progress & Telemetry Tracking per Studio Game ---
const studioCloudProgress = new Map(); // gameId -> Map<usernameLower, ProgressRecord>
const MAX_PROGRESS_GAMES = 120;
const MAX_PROGRESS_PLAYERS_PER_GAME = 250;

app.get("/api/studio/progress", (req, res) => {
  const gameId = ((req.query.gameId || "") + "").trim();
  const username = ((req.query.user || "") + "").trim().toLowerCase();
  if (!gameId) {
    return res.json({ success: true, players: [], myProgress: null });
  }
  const gameMap = studioCloudProgress.get(gameId);
  const players = gameMap
    ? Array.from(gameMap.values()).sort(
        (a, b) =>
          b.highestLevel - a.highestLevel ||
          b.bestScore - a.bestScore ||
          b.completions - a.completions
      )
    : [];
  const myProgress = username && gameMap ? gameMap.get(username) || null : null;
  res.json({ success: true, gameId, players: players.slice(0, 100), myProgress });
});

app.post("/api/studio/progress", (req, res) => {
  try {
    const {
      gameId,
      gameTitle,
      username,
      cloudSynced,
      levelReached,
      score,
      coinsAdded,
      deathsAdded,
      completedGame,
      customData,
    } = req.body || {};
    if (!gameId || !username) {
      return res.status(400).json({ success: false, error: "Missing gameId or username" });
    }
    const cleanUser = String(username).trim();
    const userKey = cleanUser.toLowerCase();

    if (!studioCloudProgress.has(gameId)) {
      if (studioCloudProgress.size >= MAX_PROGRESS_GAMES) {
        const oldestKey = studioCloudProgress.keys().next().value;
        if (oldestKey) studioCloudProgress.delete(oldestKey);
      }
      studioCloudProgress.set(gameId, new Map());
    }
    const gameMap = studioCloudProgress.get(gameId);
    if (!gameMap.has(userKey) && gameMap.size >= MAX_PROGRESS_PLAYERS_PER_GAME) {
      const oldestUser = gameMap.keys().next().value;
      if (oldestUser) gameMap.delete(oldestUser);
    }
    const prev = gameMap.get(userKey) || {
      username: cleanUser,
      cloudSynced: Boolean(cloudSynced),
      currentLevel: 1,
      highestLevel: 1,
      bestScore: 0,
      totalCoinsCollected: 0,
      deaths: 0,
      completions: 0,
      customData: {},
      lastUpdated: new Date().toISOString(),
    };

    prev.username = cleanUser;
    prev.cloudSynced = Boolean(cloudSynced) || prev.cloudSynced;
    if (typeof levelReached === "number" && levelReached >= 1) {
      prev.currentLevel = levelReached;
      if (levelReached > prev.highestLevel) prev.highestLevel = levelReached;
    }
    if (typeof score === "number" && score > prev.bestScore) {
      prev.bestScore = score;
    }
    if (typeof coinsAdded === "number" && coinsAdded > 0) {
      prev.totalCoinsCollected += coinsAdded;
    }
    if (typeof deathsAdded === "number" && deathsAdded > 0) {
      prev.deaths += deathsAdded;
    }
    if (completedGame) {
      prev.completions += 1;
    }
    if (customData && typeof customData === "object") {
      prev.customData = { ...prev.customData, ...customData };
    }
    prev.lastUpdated = new Date().toISOString();
    gameMap.set(userKey, prev);
    if (typeof schedulePersistStudioProgress === "function") {
      schedulePersistStudioProgress();
    }

    // Also update the game's leaderboard score if provided
    if (gameTitle && typeof score === "number") {
      const gKey = String(gameTitle).trim().toLowerCase();
      if (!gameLeaderboards.has(gKey)) gameLeaderboards.set(gKey, new Map());
      const lb = gameLeaderboards.get(gKey);
      const lbEntry = lb.get(userKey) || {
        username: cleanUser,
        seconds: 1,
        plays: 1,
        highScore: 0,
        lastPlayed: new Date().toISOString(),
      };
      if (score > lbEntry.highScore) lbEntry.highScore = score;
      lbEntry.lastPlayed = new Date().toISOString();
      lb.set(userKey, lbEntry);
    }

    const players = Array.from(gameMap.values()).sort(
      (a, b) =>
        b.highestLevel - a.highestLevel ||
        b.bestScore - a.bestScore ||
        b.completions - a.completions
    );

    res.json({ success: true, myProgress: prev, players: players.slice(0, 100) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

function buildStudiosWithAutoClanStudios(baseList) {
  const byId = new Map();
  for (const s of Array.isArray(baseList) ? baseList : []) {
    if (!s || !s.id) continue;
    byId.set(s.id, s);
  }
  if (typeof cookieClans !== "undefined" && cookieClans && cookieClans.size > 0) {
    for (const clan of cookieClans.values()) {
      if (!clan || !clan.id || !clan.name) continue;
      const clanStudioId = `clan_studio_${clan.id}`;
      const existing = byId.get(clanStudioId);
      const clanMembers = Array.isArray(clan.members) ? clan.members : [];
      const extraCollaborators = Array.isArray(existing?.extraCollaborators)
        ? existing.extraCollaborators
        : [];
      const syncedMembers = normalizeStudioMemberList(clan.owner, [
        ...clanMembers,
        ...extraCollaborators,
      ]);
      const clanStudio = {
        id: clanStudioId,
        name: existing?.name || `[${clan.tag}] ${clan.name} Studio`,
        tagline:
          existing?.tagline ||
          clan.description ||
          `official clan game studio for [${clan.tag}] ${clan.name}`,
        owner: clan.owner,
        color: existing?.color || clan.color || "#f59e0b",
        icon: existing?.icon || clan.icon || "fa-shield-halved",
        coinsEarned: Number(existing?.coinsEarned) || 0,
        unclaimedCoins: Number(existing?.unclaimedCoins) || 0,
        createdAt: existing?.createdAt || new Date(clan.createdAt || Date.now()).toISOString(),
        updatedAt: existing?.updatedAt || new Date().toISOString(),
        clanId: clan.id,
        clanTag: clan.tag,
        isClanStudio: true,
        members: syncedMembers,
        extraCollaborators,
        pendingInvites: normalizeStudioInvitesList(syncedMembers, existing?.pendingInvites),
      };
      byId.set(clanStudioId, clanStudio);
    }
  }
  return Array.from(byId.values());
}

function isUserMemberOfStudioServer(usernameLower, studioId, studioName) {
  if (!usernameLower) return false;
  const all = buildStudiosWithAutoClanStudios(customStudios);
  const idClean = String(studioId || "").trim();
  const nameLower = String(studioName || "").trim().toLowerCase();
  const match = all.find(
    (s) =>
      (idClean && s.id === idClean) ||
      (!idClean && nameLower && String(s.name || "").trim().toLowerCase() === nameLower)
  );
  if (!match) return false;
  if (String(match.owner || "").trim().toLowerCase() === usernameLower) return true;
  if (Array.isArray(match.members) && match.members.some((m) => String(m || "").trim().toLowerCase() === usernameLower)) {
    return true;
  }
  return false;
}

// --- Custom User Game Studios API (shared SQLite + Supabase app_kv) ---
async function getMergedStudiosAsync() {
  await ensureChatMetaReadyAsync();
  const localStudios = kvGetJson(STUDIO_PROFILES_KV_KEY, []);
  const now = Date.now();
  let remoteStudios;
  // Egress optimization: once app_kv is loaded on startup (hasLoadedRemoteKvSuccessfully === true),
  // serve custom studios directly from RAM (customStudios) without polling Supabase every 15s.
  if (
    USE_SUPABASE_CLOUDSYNC &&
    !isSupabaseDegraded() &&
    !hasLoadedRemoteKvSuccessfully &&
    now - studioStudiosRemoteSyncedAt > 15000
  ) {
    const val = await fetchSupabaseKvKeyAsync(STUDIO_PROFILES_KV_KEY, { timeoutMs: 8000 });
    if (val !== undefined) {
      studioStudiosRemoteSyncedAt = now;
      remoteStudios = Array.isArray(val) ? val : [];
    }
  }
  const merged = mergeStudioProfilesLists(
    customStudios,
    Array.isArray(localStudios) ? localStudios : [],
    Array.isArray(remoteStudios) ? remoteStudios : []
  );
  customStudios.splice(0, customStudios.length, ...merged);
  if (merged.length > 0 && Array.isArray(remoteStudios)) {
    localKvSetJson(STUDIO_PROFILES_KV_KEY, merged);
  }
  return buildStudiosWithAutoClanStudios(customStudios);
}

app.get("/api/studio/studios", async (req, res) => {
  const [authUser, studios] = await Promise.all([
    getAuthenticatedCloudSyncUser(req).catch(() => null),
    getMergedStudiosAsync().catch(() => buildStudiosWithAutoClanStudios(customStudios)),
  ]);
  const uKey = String(authUser?.username || "").trim().toLowerCase();
  const myStudios = uKey
    ? studios.filter(
        (s) =>
          String(s.owner || "").trim().toLowerCase() === uKey ||
          (Array.isArray(s.members) && s.members.some((m) => String(m || "").trim().toLowerCase() === uKey))
      )
    : [];
  const pendingInvites = uKey
    ? studios.filter(
        (s) =>
          Array.isArray(s.pendingInvites) &&
          s.pendingInvites.some((p) => String(p || "").trim().toLowerCase() === uKey)
      )
    : [];
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.json({ success: true, studios, myStudios, pendingInvites });
});

app.post("/api/studio/studios", async (req, res) => {
  try {
    const { studio, createNew } = req.body || {};
    const authUser = await getAuthenticatedCloudSyncUser(req).catch(() => null);
    if (!studio || !studio.name || !(authUser?.username || studio.owner)) {
      return res.status(400).json({ success: false, error: "Missing studio name or owner" });
    }
    const cleanName = String(studio.name).trim().slice(0, 48);
    const cleanTagline = String(studio.tagline || "").trim().slice(0, 120);
    const modCheck = await moderateTextWithOpenAI(`${cleanName} ${cleanTagline}`);
    if (modCheck.blocked) {
      return res.status(400).json({
        success: false,
        error: modCheck.reason || "Studio name blocked by moderation",
      });
    }
    const allStudios = await getMergedStudiosAsync().catch(() => buildStudiosWithAutoClanStudios(customStudios));
    const requesterName = authUser?.username || String(studio.owner).trim().slice(0, 60);
    const requesterKey = requesterName.toLowerCase();
    const isStaff = Boolean(authUser && isStaffRoleUser(authUser.username));

    const studioId = createNew
      ? `studio_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
      : String(studio.id || "").trim() || `studio_${requesterKey}`;

    const existing = allStudios.find((s) => s.id === studioId);
    if (existing) {
      const existingOwnerKey = String(existing.owner || "").trim().toLowerCase();
      let canEditClanStudio = false;
      if (existing.isClanStudio && existing.clanId && typeof cookieClans !== "undefined") {
        const clan = cookieClans.get(existing.clanId);
        if (clan) {
          const isClanOwner = String(clan.owner || "").toLowerCase() === requesterKey;
          const isClanOfficer = Array.isArray(clan.officers) && clan.officers.some((o) => String(o || "").toLowerCase() === requesterKey);
          canEditClanStudio = isClanOwner || isClanOfficer;
        }
      }
      if (existingOwnerKey && existingOwnerKey !== requesterKey && !canEditClanStudio && !isStaff) {
        return res.status(403).json({
          success: false,
          error: `Only @${existing.owner} can edit this studio's branding`,
        });
      }
    }

    const ownerName = existing?.owner || requesterName;
    const members = normalizeStudioMemberList(ownerName, existing?.members || studio.members);
    const updated = {
      ...existing,
      ...studio,
      id: studioId,
      name: cleanName,
      tagline: cleanTagline || "building web games on operation cookie",
      owner: ownerName,
      members,
      pendingInvites: normalizeStudioInvitesList(members, existing?.pendingInvites || studio.pendingInvites),
      createdAt: existing?.createdAt || studio.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const merged = mergeStudioProfilesLists([updated], customStudios);
    customStudios.splice(0, customStudios.length, ...merged);
    studioStudiosRemoteSyncedAt = Date.now();
    await flushKvKeyToSqliteAndSupabaseAsync(STUDIO_PROFILES_KV_KEY, customStudios, {
      awaitRemote: true,
      timeoutMs: 12000,
    });
    const refreshed = buildStudiosWithAutoClanStudios(customStudios);
    const saved = refreshed.find((s) => s.id === studioId) || updated;
    broadcastToClients({ type: "studio-event", event: "STUDIO_UPDATED", studioId: saved.id }, "all");
    res.json({ success: true, studio: saved });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/api/studio/studios/:id/invite", async (req, res) => {
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    if (!authUser) {
      return res.status(401).json({ success: false, error: "Sign in to invite collaborators" });
    }
    const studioId = String(req.params.id || "").trim();
    const targetRaw = String(req.body?.username || "").trim().replace(/^@/, "");
    if (!targetRaw) {
      return res.status(400).json({ success: false, error: "Enter a username to invite" });
    }
    const targetLower = targetRaw.toLowerCase();
    const requesterKey = authUser.username.toLowerCase();
    const allStudios = await getMergedStudiosAsync().catch(() => buildStudiosWithAutoClanStudios(customStudios));
    const targetStudio = allStudios.find((s) => s.id === studioId);
    if (!targetStudio) {
      return res.status(404).json({ success: false, error: "Studio not found" });
    }
    const isMember =
      String(targetStudio.owner || "").toLowerCase() === requesterKey ||
      (Array.isArray(targetStudio.members) && targetStudio.members.some((m) => String(m || "").toLowerCase() === requesterKey));
    if (!isMember && !isStaffRoleUser(authUser.username)) {
      return res.status(403).json({ success: false, error: "Only studio members can invite collaborators" });
    }

    const csMap = getCloudSyncUsersMap();
    const csRec = csMap.get(targetLower);
    if (csMap.size > 0 && !csRec) {
      return res.status(404).json({ success: false, error: `User @${targetRaw} not found` });
    }
    const canonicalTarget = csRec?.username || targetRaw;
    if (Array.isArray(targetStudio.members) && targetStudio.members.some((m) => String(m || "").toLowerCase() === targetLower)) {
      return res.status(400).json({ success: false, error: `@${canonicalTarget} is already in this studio` });
    }

    const nextInvites = normalizeStudioInvitesList(targetStudio.members, [
      ...(targetStudio.pendingInvites || []),
      canonicalTarget,
    ]);
    const updated = { ...targetStudio, pendingInvites: nextInvites, updatedAt: new Date().toISOString() };
    const merged = mergeStudioProfilesLists([updated], customStudios);
    customStudios.splice(0, customStudios.length, ...merged);
    await flushKvKeyToSqliteAndSupabaseAsync(STUDIO_PROFILES_KV_KEY, customStudios, {
      awaitRemote: true,
      timeoutMs: 12000,
    });
    broadcastToClients({ type: "studio-event", event: "STUDIO_UPDATED", studioId }, "all");
    res.json({ success: true, studio: updated, invited: canonicalTarget });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/api/studio/studios/:id/invite/respond", async (req, res) => {
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    if (!authUser) {
      return res.status(401).json({ success: false, error: "Sign in to respond to studio invites" });
    }
    const studioId = String(req.params.id || "").trim();
    const action = String(req.body?.action || "").trim().toLowerCase();
    if (action !== "accept" && action !== "decline") {
      return res.status(400).json({ success: false, error: "Invalid action" });
    }
    const requesterKey = authUser.username.toLowerCase();
    const allStudios = await getMergedStudiosAsync().catch(() => buildStudiosWithAutoClanStudios(customStudios));
    const targetStudio = allStudios.find((s) => s.id === studioId);
    if (!targetStudio) {
      return res.status(404).json({ success: false, error: "Studio not found" });
    }
    const hasInvite =
      Array.isArray(targetStudio.pendingInvites) &&
      targetStudio.pendingInvites.some((p) => String(p || "").toLowerCase() === requesterKey);
    if (!hasInvite) {
      return res.status(404).json({ success: false, error: "No pending invite found for you" });
    }

    const remainingInvites = (targetStudio.pendingInvites || []).filter(
      (p) => String(p || "").toLowerCase() !== requesterKey
    );
    const nextMembers =
      action === "accept"
        ? normalizeStudioMemberList(targetStudio.owner, [...(targetStudio.members || []), authUser.username])
        : targetStudio.members || [targetStudio.owner];
    const nextExtra =
      action === "accept" && targetStudio.isClanStudio
        ? normalizeStudioMemberList(authUser.username, [...(targetStudio.extraCollaborators || []), authUser.username])
        : targetStudio.extraCollaborators;

    const updated = {
      ...targetStudio,
      members: nextMembers,
      ...(targetStudio.isClanStudio ? { extraCollaborators: nextExtra } : {}),
      pendingInvites: normalizeStudioInvitesList(nextMembers, remainingInvites),
      updatedAt: new Date().toISOString(),
    };
    const merged = mergeStudioProfilesLists([updated], customStudios);
    customStudios.splice(0, customStudios.length, ...merged);
    await flushKvKeyToSqliteAndSupabaseAsync(STUDIO_PROFILES_KV_KEY, customStudios, {
      awaitRemote: true,
      timeoutMs: 12000,
    });
    broadcastToClients({ type: "studio-event", event: "STUDIO_UPDATED", studioId }, "all");
    res.json({ success: true, studio: updated, action });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/api/studio/studios/:id/leave", async (req, res) => {
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    if (!authUser) {
      return res.status(401).json({ success: false, error: "Sign in required" });
    }
    const studioId = String(req.params.id || "").trim();
    const requesterKey = authUser.username.toLowerCase();
    const allStudios = await getMergedStudiosAsync().catch(() => buildStudiosWithAutoClanStudios(customStudios));
    const targetStudio = allStudios.find((s) => s.id === studioId);
    if (!targetStudio) {
      return res.status(404).json({ success: false, error: "Studio not found" });
    }
    if (String(targetStudio.owner || "").toLowerCase() === requesterKey) {
      return res.status(400).json({ success: false, error: "Studio owners cannot leave their own studio" });
    }
    if (targetStudio.isClanStudio && targetStudio.clanId && typeof cookieClans !== "undefined") {
      const clan = cookieClans.get(targetStudio.clanId);
      if (clan && Array.isArray(clan.members) && clan.members.some((m) => String(m || "").toLowerCase() === requesterKey)) {
        return res.status(400).json({
          success: false,
          error: "Clan members are automatically part of their clan's studio",
        });
      }
    }
    const nextMembers = (targetStudio.members || []).filter(
      (m) => String(m || "").toLowerCase() !== requesterKey
    );
    const nextExtra = (targetStudio.extraCollaborators || []).filter(
      (m) => String(m || "").toLowerCase() !== requesterKey
    );
    const updated = {
      ...targetStudio,
      members: normalizeStudioMemberList(targetStudio.owner, nextMembers),
      ...(targetStudio.isClanStudio ? { extraCollaborators: nextExtra } : {}),
      updatedAt: new Date().toISOString(),
    };
    const merged = mergeStudioProfilesLists([updated], customStudios);
    customStudios.splice(0, customStudios.length, ...merged);
    await flushKvKeyToSqliteAndSupabaseAsync(STUDIO_PROFILES_KV_KEY, customStudios, {
      awaitRemote: true,
      timeoutMs: 12000,
    });
    broadcastToClients({ type: "studio-event", event: "STUDIO_UPDATED", studioId }, "all");
    res.json({ success: true, studio: updated });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post("/api/studio/studios/:id/remove-member", async (req, res) => {
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    if (!authUser) {
      return res.status(401).json({ success: false, error: "Sign in required" });
    }
    const studioId = String(req.params.id || "").trim();
    const targetLower = String(req.body?.username || "").trim().replace(/^@/, "").toLowerCase();
    if (!targetLower) {
      return res.status(400).json({ success: false, error: "Missing username" });
    }
    const requesterKey = authUser.username.toLowerCase();
    const allStudios = await getMergedStudiosAsync().catch(() => buildStudiosWithAutoClanStudios(customStudios));
    const targetStudio = allStudios.find((s) => s.id === studioId);
    if (!targetStudio) {
      return res.status(404).json({ success: false, error: "Studio not found" });
    }
    if (String(targetStudio.owner || "").toLowerCase() !== requesterKey && !isStaffRoleUser(authUser.username)) {
      return res.status(403).json({ success: false, error: "Only the studio owner can remove members" });
    }
    if (targetLower === String(targetStudio.owner || "").toLowerCase()) {
      return res.status(400).json({ success: false, error: "Cannot remove the studio owner" });
    }
    const nextMembers = (targetStudio.members || []).filter(
      (m) => String(m || "").toLowerCase() !== targetLower
    );
    const nextInvites = (targetStudio.pendingInvites || []).filter(
      (p) => String(p || "").toLowerCase() !== targetLower
    );
    const nextExtra = (targetStudio.extraCollaborators || []).filter(
      (m) => String(m || "").toLowerCase() !== targetLower
    );
    const updated = {
      ...targetStudio,
      members: normalizeStudioMemberList(targetStudio.owner, nextMembers),
      ...(targetStudio.isClanStudio ? { extraCollaborators: nextExtra } : {}),
      pendingInvites: nextInvites,
      updatedAt: new Date().toISOString(),
    };
    const merged = mergeStudioProfilesLists([updated], customStudios);
    customStudios.splice(0, customStudios.length, ...merged);
    await flushKvKeyToSqliteAndSupabaseAsync(STUDIO_PROFILES_KV_KEY, customStudios, {
      awaitRemote: true,
      timeoutMs: 12000,
    });
    broadcastToClients({ type: "studio-event", event: "STUDIO_UPDATED", studioId }, "all");
    res.json({ success: true, studio: updated });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- Per-Game Playtime & Score Leaderboards API (Games Only — No Websites) ---
const gameLeaderboards = new Map(); // gameKey -> Map<usernameLower, { username, seconds, plays, highScore, lastPlayed }>

const SERVER_NON_GAME_PATTERNS = [
  /^https?:\/\//i,
  /^www\./i,
  /\.(com|org|net|edu|gov|mil|co|uk|ca|de|jp|fr|au|ru|ch|it|nl|se|no|es|me|tv|gg|ai|app|dev|xyz)(\/|$|\s)/i,
  /^(new tab|untitled|fetching data\.\.\.|fetching lesson\.\.\.|about:blank|operation cookie|browsing|global|cloudplay 2p party)$/i,
  /\b(duckduckgo|google|bing|yahoo|youtube|tiktok|discord|soundcloud|spotify|netflix|reddit|instagram|twitter|x\.com|snapchat|pinterest|crunchyroll|wikipedia|github|twitch)\b/i,
];

function isWebsiteNotGameServer(rawName) {
  const s = ((rawName || "") + "").trim().toLowerCase();
  if (!s || s.length > 80) return true;
  if (/\b(1v1\.lol|[a-z0-9-]+\.io)\b/i.test(s) && !/^https?:\/\//i.test(s)) {
    return false;
  }
  return SERVER_NON_GAME_PATTERNS.some((re) => re.test(s));
}

const THREEKHO_MIME_BY_EXT = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".xml": "application/xml",
  ".txt": "text/plain; charset=utf-8",
  ".swf": "application/x-shockwave-flash",
  ".unityweb": "application/octet-stream",
  ".data": "application/octet-stream",
  ".mem": "application/octet-stream",
};

// Proxy 3kh0-assets raw files from GitLab with proper MIME types so games run natively
app.use("/api/3kh0", async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return res.status(405).end();
  }
  const rawPath = String(req.path || "").replace(/^\/+/, "");
  if (!rawPath || rawPath.includes("..") || rawPath.includes("\\")) {
    return res.status(400).send("Invalid asset path");
  }
  const finalPath = rawPath.endsWith("/") ? `${rawPath}index.html` : rawPath;
  const upstreamUrl = `https://gitlab.com/3kh0/3kh0-assets/-/raw/main/${finalPath}`;
  try {
    const upstream = await fetch(upstreamUrl, {
      method: req.method,
      headers: { "User-Agent": "Mozilla/5.0 (compatible; OperationCookie/1.0)" },
      signal: AbortSignal.timeout(15000),
    });
    if (!upstream.ok) {
      return res.status(upstream.status).send("Asset not found");
    }
    const ext = path.extname(finalPath).toLowerCase();
    const mime = THREEKHO_MIME_BY_EXT[ext] || upstream.headers.get("content-type") || "application/octet-stream";
    res.setHeader("Content-Type", mime);
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    if (req.method === "HEAD") {
      return res.status(200).end();
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    return res.status(200).send(buf);
  } catch (err) {
    return res.status(502).send(err?.message || "Failed to fetch 3kh0 asset");
  }
});

// CCPorted games catalog (cached in memory for 6h) & MIME-fixing asset proxy
let ccportedGamesCache = { data: null, fetchedAt: 0 };
let ccportedGamesInFlight = null;
const CCPORTED_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

let catalogFallbacksLoaded = false;
let catalogFallbacksMap = {};

function getCatalogFallback(key) {
  if (!catalogFallbacksLoaded) {
    catalogFallbacksLoaded = true;
    for (const candidate of [
      path.join(__dirname, "public", "assets", "catalog-fallbacks.json"),
      path.join(__dirname, "dist", "assets", "catalog-fallbacks.json"),
    ]) {
      try {
        if (fs.existsSync(candidate)) {
          const parsed = JSON.parse(fs.readFileSync(candidate, "utf8"));
          if (parsed && typeof parsed === "object") {
            catalogFallbacksMap = parsed;
            break;
          }
        }
      } catch {}
    }
  }
  const arr = catalogFallbacksMap?.[key];
  return Array.isArray(arr) ? arr : [];
}

function getGithubApiHeaders() {
  const headers = {
    "User-Agent": "Mozilla/5.0 (compatible; OperationCookie/1.0)",
    Accept: "application/vnd.github+json",
  };
  const token = String(process.env.GITHUB_TOKEN || "").trim();
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function serveCatalogWithFallback(res, key, cacheGetter, fetchFn, maxWaitMs = 4500) {
  const cached = cacheGetter();
  if (
    Array.isArray(cached?.data) &&
    cached.data.length > 0 &&
    Date.now() - cached.fetchedAt < CCPORTED_CACHE_TTL_MS
  ) {
    res.setHeader("Cache-Control", "public, max-age=3600");
    return res.json(cached.data);
  }
  const fallback =
    Array.isArray(cached?.data) && cached.data.length > 0
      ? cached.data
      : getCatalogFallback(key);

  const livePromise = Promise.resolve()
    .then(() => fetchFn())
    .catch(() => null);

  if (fallback.length > 0) {
    let timer;
    const result = await Promise.race([
      livePromise.then((list) => (Array.isArray(list) && list.length > 0 ? list : null)),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), maxWaitMs);
      }),
    ]);
    if (timer) clearTimeout(timer);
    if (Array.isArray(result) && result.length > 0) {
      res.setHeader("Cache-Control", "public, max-age=3600");
      return res.json(result);
    }
    res.setHeader("Cache-Control", "public, max-age=600");
    return res.json(fallback);
  }

  const live = await livePromise;
  if (Array.isArray(live) && live.length > 0) {
    res.setHeader("Cache-Control", "public, max-age=3600");
    return res.json(live);
  }
  return res.status(502).json({ error: `Failed to fetch ${key} catalog` });
}

async function fetchCcportedGamesCatalog() {
  if (
    Array.isArray(ccportedGamesCache.data) &&
    ccportedGamesCache.data.length > 0 &&
    Date.now() - ccportedGamesCache.fetchedAt < CCPORTED_CACHE_TTL_MS
  ) {
    return ccportedGamesCache.data;
  }
  if (ccportedGamesInFlight) return ccportedGamesInFlight;

  ccportedGamesInFlight = (async () => {
    const dirRes = await fetch("https://api.github.com/repos/ccported/games/contents", {
      headers: getGithubApiHeaders(),
      signal: AbortSignal.timeout(12000),
    });
    if (!dirRes.ok) {
      throw new Error(`GitHub contents error: ${dirRes.status}`);
    }
    const items = await dirRes.json();
    const dirs = Array.isArray(items)
      ? items
          .filter((x) => x && x.type === "dir" && typeof x.name === "string" && x.name.startsWith("game_"))
          .map((x) => x.name)
      : [];

    const out = [];
    const BATCH = 18;
    for (let i = 0; i < dirs.length; i += BATCH) {
      const slice = dirs.slice(i, i + BATCH);
      const results = await Promise.allSettled(
        slice.map(async (dir) => {
          const metaUrl = `https://cdn.jsdelivr.net/gh/ccported/games@main/${encodeURIComponent(dir)}/ccported_game_data.json`;
          const r = await fetch(metaUrl, { signal: AbortSignal.timeout(6000) });
          if (!r.ok) return null;
          const meta = await r.json();
          const name = String(meta?.name || "").trim();
          if (!name) return null;
          const thumbPath = String(meta?.thumb_path || "/thumb.jpg").trim();
          const tags = Array.isArray(meta?.tags) ? meta.tags.map((t) => String(t).trim()).filter(Boolean) : [];
          return {
            id: dir,
            name,
            thumb: thumbPath.startsWith("/") ? thumbPath : `/${thumbPath}`,
            category: tags[0] || "",
          };
        })
      );
      for (const res of results) {
        if (res.status === "fulfilled" && res.value) {
          out.push(res.value);
        }
      }
    }

    out.sort((a, b) => a.name.localeCompare(b.name));
    if (out.length > 0) {
      ccportedGamesCache = { data: out, fetchedAt: Date.now() };
    }
    return out;
  })().finally(() => {
    ccportedGamesInFlight = null;
  });

  return ccportedGamesInFlight;
}

app.get("/api/ccported/games.json", async (_req, res) => {
  return serveCatalogWithFallback(res, "ccported", () => ccportedGamesCache, fetchCcportedGamesCatalog);
});

app.use("/api/ccported", async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return res.status(405).end();
  }
  const rawPath = String(req.path || "").replace(/^\/+/, "");
  if (!rawPath || rawPath.includes("..") || rawPath.includes("\\")) {
    return res.status(400).send("Invalid asset path");
  }
  const finalPath = rawPath.endsWith("/") ? `${rawPath}index.html` : rawPath;
  const cdnUrl = `https://cdn.jsdelivr.net/gh/ccported/games@main/${finalPath}`;
  const rawFallbackUrl = `https://raw.githubusercontent.com/ccported/games/main/${finalPath}`;
  try {
    let upstream = await fetch(cdnUrl, {
      method: req.method,
      headers: { "User-Agent": "Mozilla/5.0 (compatible; OperationCookie/1.0)" },
      signal: AbortSignal.timeout(15000),
    });
    if (!upstream.ok) {
      upstream = await fetch(rawFallbackUrl, {
        method: req.method,
        headers: { "User-Agent": "Mozilla/5.0 (compatible; OperationCookie/1.0)" },
        signal: AbortSignal.timeout(15000),
      });
    }
    if (!upstream.ok) {
      return res.status(upstream.status).send("Asset not found");
    }
    const ext = path.extname(finalPath).toLowerCase();
    const mime =
      THREEKHO_MIME_BY_EXT[ext] ||
      upstream.headers.get("content-type") ||
      "application/octet-stream";
    res.setHeader("Content-Type", mime);
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    if (req.method === "HEAD") {
      return res.status(200).end();
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    return res.status(200).send(buf);
  } catch (err) {
    return res.status(502).send(err?.message || "Failed to fetch CCPorted asset");
  }
});

// ==================== RADON GAMES (radon-games/radon-games-assets) ====================
let radonGamesCache = { data: null, fetchedAt: 0 };
let radonGamesInFlight = null;

function prettifySlugTitle(slug) {
  return String(slug || "")
    .replace(/-(?:19[789]\d|20[012]\d)$/, "")
    .replace(/-(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)$/i, "")
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

async function fetchRadonGamesCatalog() {
  if (
    Array.isArray(radonGamesCache.data) &&
    radonGamesCache.data.length > 0 &&
    Date.now() - radonGamesCache.fetchedAt < CCPORTED_CACHE_TTL_MS
  ) {
    return radonGamesCache.data;
  }
  if (radonGamesInFlight) return radonGamesInFlight;
  radonGamesInFlight = (async () => {
    const H = getGithubApiHeaders();
    const [htmlRes, unityRes, imgRes] = await Promise.all([
      fetch("https://api.github.com/repos/radon-games/radon-games-assets/contents/html", {
        headers: H,
        signal: AbortSignal.timeout(15000),
      }),
      fetch("https://api.github.com/repos/radon-games/radon-games-assets/contents/unity", {
        headers: H,
        signal: AbortSignal.timeout(15000),
      }),
      fetch("https://api.github.com/repos/radon-games/radon-games-assets/contents/images", {
        headers: H,
        signal: AbortSignal.timeout(15000),
      }),
    ]);
    const htmlList = htmlRes.ok ? await htmlRes.json().catch(() => []) : [];
    const unityList = unityRes.ok ? await unityRes.json().catch(() => []) : [];
    const imgList = imgRes.ok ? await imgRes.json().catch(() => []) : [];
    const imgMap = new Map();
    if (Array.isArray(imgList)) {
      for (const f of imgList) {
        if (f?.type === "file" && f?.name) {
          const base = f.name.replace(/\.[^.]+$/, "").toLowerCase();
          imgMap.set(base, f.name);
        }
      }
    }
    const out = [];
    const seen = new Set();
    const pushDir = (list, folder) => {
      if (!Array.isArray(list)) return;
      for (const item of list) {
        if (item?.type !== "dir" || !item?.name) continue;
        const slug = String(item.name).trim();
        const key = `${folder}/${slug.toLowerCase()}`;
        if (!slug || seen.has(key)) continue;
        seen.add(key);
        const imgFile = imgMap.get(slug.toLowerCase()) || "";
        out.push({
          id: `${folder}_${slug}`,
          slug,
          folder,
          name: prettifySlugTitle(slug),
          playUrl: `/api/radon/${folder}/${encodeURIComponent(slug)}/index.html`,
          cover: imgFile
            ? `https://cdn.jsdelivr.net/gh/radon-games/radon-games-assets@main/images/${encodeURIComponent(imgFile)}`
            : "",
        });
      }
    };
    pushDir(htmlList, "html");
    pushDir(unityList, "unity");
    out.sort((a, b) => a.name.localeCompare(b.name));
    if (out.length > 0) {
      radonGamesCache = { data: out, fetchedAt: Date.now() };
    }
    return out;
  })().finally(() => {
    radonGamesInFlight = null;
  });
  return radonGamesInFlight;
}

app.get("/api/radon/games.json", async (_req, res) => {
  return serveCatalogWithFallback(res, "radon", () => radonGamesCache, fetchRadonGamesCatalog);
});

app.use("/api/radon", async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") return res.status(405).end();
  const rawPath = String(req.path || "").replace(/^\/+/, "");
  if (!rawPath || rawPath.includes("..") || rawPath.includes("\\")) {
    return res.status(400).send("Invalid asset path");
  }
  const finalPath = rawPath.endsWith("/") ? `${rawPath}index.html` : rawPath;
  const cdnUrl = `https://cdn.jsdelivr.net/gh/radon-games/radon-games-assets@main/${finalPath}`;
  const rawUrl = `https://raw.githubusercontent.com/radon-games/radon-games-assets/main/${finalPath}`;
  try {
    let upstream = await fetch(cdnUrl, {
      method: req.method,
      headers: { "User-Agent": "Mozilla/5.0 (compatible; OperationCookie/1.0)" },
      signal: AbortSignal.timeout(15000),
    });
    if (!upstream.ok) {
      upstream = await fetch(rawUrl, {
        method: req.method,
        headers: { "User-Agent": "Mozilla/5.0 (compatible; OperationCookie/1.0)" },
        signal: AbortSignal.timeout(15000),
      });
    }
    if (!upstream.ok) return res.status(upstream.status).send("Asset not found");
    const ext = path.extname(finalPath).toLowerCase();
    const mime = THREEKHO_MIME_BY_EXT[ext] || upstream.headers.get("content-type") || "application/octet-stream";
    res.setHeader("Content-Type", mime);
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    if (req.method === "HEAD") return res.status(200).end();
    const buf = Buffer.from(await upstream.arrayBuffer());
    return res.status(200).send(buf);
  } catch (err) {
    return res.status(502).send(err?.message || "Failed to fetch Radon asset");
  }
});

// ==================== KAZWIRE (fowntain/kazwire-pr) ====================
let kazwireGamesCache = { data: null, fetchedAt: 0 };
let kazwireGamesInFlight = null;

async function fetchKazwireGamesCatalog() {
  if (
    Array.isArray(kazwireGamesCache.data) &&
    kazwireGamesCache.data.length > 0 &&
    Date.now() - kazwireGamesCache.fetchedAt < CCPORTED_CACHE_TTL_MS
  ) {
    return kazwireGamesCache.data;
  }
  if (kazwireGamesInFlight) return kazwireGamesInFlight;
  kazwireGamesInFlight = (async () => {
    const H = getGithubApiHeaders();
    const [metaRes, dirsRes] = await Promise.all([
      fetch("https://raw.githubusercontent.com/fowntain/kazwire-pr/master/src/routes/games/games.json", {
        headers: H,
        signal: AbortSignal.timeout(15000),
      }),
      fetch("https://api.github.com/repos/fowntain/kazwire-pr/contents/static/game", {
        headers: H,
        signal: AbortSignal.timeout(15000),
      }),
    ]);
    const metaJson = metaRes.ok ? await metaRes.json().catch(() => null) : null;
    const dirList = dirsRes.ok ? await dirsRes.json().catch(() => []) : [];
    const hostedDirs = new Set(
      Array.isArray(dirList) ? dirList.filter((d) => d?.type === "dir" && d?.name).map((d) => String(d.name).toLowerCase()) : [],
    );
    const rawGames = Array.isArray(metaJson?.games) ? metaJson.games : [];
    const out = [];
    const seen = new Set();
    for (const g of rawGames) {
      const id = String(g?.id || "").trim();
      const name = String(g?.name || "").trim();
      if (!id || !name || seen.has(id.toLowerCase())) continue;
      if (g?.emulator === "ruffle") continue; // Skip flash-only entries that require external ruffle wrapper
      const embed = typeof g?.embedURL === "string" ? g.embedURL.trim() : "";
      if (embed.includes("geforcenow.com")) continue; // Skip GeForce NOW login deeplinks
      const hasHosted = hostedDirs.has(id.toLowerCase());
      if (!hasHosted && !embed) continue;
      seen.add(id.toLowerCase());
      const img = String(g?.image || "").trim();
      out.push({
        id,
        name,
        author: typeof g?.developer === "string" ? g.developer : "Kazwire",
        playUrl: hasHosted ? `/api/kazwire/${encodeURIComponent(id)}/index.html` : embed,
        isExternal: !hasHosted,
        cover: img
          ? `https://cdn.jsdelivr.net/gh/fowntain/kazwire-pr@master/static/assets/images/games/${encodeURIComponent(img)}`
          : "",
      });
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    if (out.length > 0) {
      kazwireGamesCache = { data: out, fetchedAt: Date.now() };
    }
    return out;
  })().finally(() => {
    kazwireGamesInFlight = null;
  });
  return kazwireGamesInFlight;
}

app.get("/api/kazwire/games.json", async (_req, res) => {
  return serveCatalogWithFallback(res, "kazwire", () => kazwireGamesCache, fetchKazwireGamesCatalog);
});

app.use("/api/kazwire", async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") return res.status(405).end();
  const rawPath = String(req.path || "").replace(/^\/+/, "");
  if (!rawPath || rawPath.includes("..") || rawPath.includes("\\")) {
    return res.status(400).send("Invalid asset path");
  }
  const finalPath = rawPath.endsWith("/") ? `${rawPath}index.html` : rawPath;
  const cdnUrl = `https://cdn.jsdelivr.net/gh/fowntain/kazwire-pr@master/static/game/${finalPath}`;
  const rawUrl = `https://raw.githubusercontent.com/fowntain/kazwire-pr/master/static/game/${finalPath}`;
  try {
    let upstream = await fetch(cdnUrl, {
      method: req.method,
      headers: { "User-Agent": "Mozilla/5.0 (compatible; OperationCookie/1.0)" },
      signal: AbortSignal.timeout(15000),
    });
    if (!upstream.ok) {
      upstream = await fetch(rawUrl, {
        method: req.method,
        headers: { "User-Agent": "Mozilla/5.0 (compatible; OperationCookie/1.0)" },
        signal: AbortSignal.timeout(15000),
      });
    }
    if (!upstream.ok) return res.status(upstream.status).send("Asset not found");
    const ext = path.extname(finalPath).toLowerCase();
    const mime = THREEKHO_MIME_BY_EXT[ext] || upstream.headers.get("content-type") || "application/octet-stream";
    res.setHeader("Content-Type", mime);
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    if (req.method === "HEAD") return res.status(200).end();
    const buf = Buffer.from(await upstream.arrayBuffer());
    return res.status(200).send(buf);
  } catch (err) {
    return res.status(502).send(err?.message || "Failed to fetch Kazwire asset");
  }
});

// ==================== DOS.ZONE (Classic Browser DOS Games) ====================
let doszoneGamesCache = { data: null, fetchedAt: 0 };
let doszoneGamesInFlight = null;

async function fetchDoszoneGamesCatalog() {
  if (
    Array.isArray(doszoneGamesCache.data) &&
    doszoneGamesCache.data.length > 0 &&
    Date.now() - doszoneGamesCache.fetchedAt < CCPORTED_CACHE_TTL_MS
  ) {
    return doszoneGamesCache.data;
  }
  if (doszoneGamesInFlight) return doszoneGamesInFlight;
  doszoneGamesInFlight = (async () => {
    const pages = [
      "https://dos.zone/",
      "https://dos.zone/top-games/",
      "https://dos.zone/mobile/",
      "https://dos.zone/3dfx/",
      "https://dos.zone/mp/",
    ];
    const H = { "User-Agent": "Mozilla/5.0 (compatible; OperationCookie/1.0)" };
    const htmls = await Promise.all(
      pages.map((u) =>
        fetch(u, { headers: H, signal: AbortSignal.timeout(15000) })
          .then((r) => (r.ok ? r.text() : ""))
          .catch(() => ""),
      ),
    );
    const out = [];
    const seen = new Set();
    for (const html of htmls) {
      if (!html) continue;
      for (const m of html.matchAll(/<a\s+href="(\/[a-z0-9-]+)"\s+class="game-card[^"]*"[^>]*>([\s\S]*?)<\/a>/gi)) {
        const slug = m[1].replace(/^\/+|\/+$/g, "");
        if (!slug || seen.has(slug)) continue;
        const body = m[2];
        const cover = body.match(/<img[^>]+src="([^"]+)"/i)?.[1] || "";
        const rawTitle = body.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i)?.[1]?.replace(/<[^>]+>/g, "").trim() || "";
        if (!cover || !rawTitle) continue;
        const name = rawTitle
          .replace(/&amp;/g, "&")
          .replace(/&quot;/g, '"')
          .replace(/&#039;|&apos;/g, "'")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">");
        seen.add(slug);
        out.push({
          id: slug,
          name,
          playUrl: `/api/doszone/play/${encodeURIComponent(slug)}`,
          upstreamUrl: `https://dos.zone/${slug}/`,
          cover,
          isExternal: false,
        });
      }
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    if (out.length > 0) {
      doszoneGamesCache = { data: out, fetchedAt: Date.now() };
    }
    return out;
  })().finally(() => {
    doszoneGamesInFlight = null;
  });
  return doszoneGamesInFlight;
}

const doszoneBundleCache = new Map();
const DOSZONE_BUNDLE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

function escapeDoszoneHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function resolveDoszoneBundle(slug) {
  const cached = doszoneBundleCache.get(slug);
  if (cached && Date.now() - cached.fetchedAt < DOSZONE_BUNDLE_CACHE_TTL_MS) {
    return cached;
  }
  const upstreamUrl = `https://dos.zone/${slug}/`;
  const resp = await fetch(upstreamUrl, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; OperationCookie/1.0)" },
    signal: AbortSignal.timeout(15000),
  });
  if (!resp.ok) {
    return { bundleUrl: null, title: slug, upstreamUrl, fetchedAt: Date.now() };
  }
  const html = await resp.text();
  const bundleMatch = html.match(/https?:\/\/[^\s"'<>\\]+?\.jsdos(?:\?[^\s"'<>\\]*)?/i);
  const rawTitle =
    html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
    html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ||
    slug;
  const title = rawTitle
    .replace(/<[^>]+>/g, "")
    .replace(/\s*[-|–]\s*dos\.zone.*$/i, "")
    .trim() || slug;
  const result = {
    bundleUrl: bundleMatch ? bundleMatch[0] : null,
    title,
    upstreamUrl,
    fetchedAt: Date.now(),
  };
  doszoneBundleCache.set(slug, result);
  return result;
}

app.get("/api/doszone/games.json", async (_req, res) => {
  return serveCatalogWithFallback(res, "doszone", () => doszoneGamesCache, fetchDoszoneGamesCatalog);
});

app.get("/api/doszone/bundle", async (req, res) => {
  try {
    const rawUrl = String(req.query.url || "").trim();
    if (!rawUrl) return res.status(400).send("Missing url");
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return res.status(400).send("Invalid url");
    }
    const host = parsed.hostname.toLowerCase();
    if (
      parsed.protocol !== "https:" ||
      !(host === "dos.zone" || host.endsWith(".dos.zone")) ||
      !/\.jsdos$/i.test(parsed.pathname)
    ) {
      return res.status(403).send("Disallowed bundle url");
    }
    const upstream = await fetch(parsed.toString(), {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; OperationCookie/1.0)" },
      signal: AbortSignal.timeout(45000),
    });
    if (!upstream.ok) {
      return res.status(upstream.status).send("Failed to fetch bundle");
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    res.setHeader("Cache-Control", "public, max-age=86400");
    return res.status(200).send(buf);
  } catch (err) {
    return res.status(502).send(err?.message || "Failed to proxy dos.zone bundle");
  }
});

app.get("/api/doszone/play/:slug", async (req, res) => {
  const slug = String(req.params.slug || "").trim();
  if (!/^[a-z0-9-]+$/i.test(slug)) {
    return res.status(400).send("Invalid dos.zone game slug");
  }
  try {
    const info = await resolveDoszoneBundle(slug);
    if (!info.bundleUrl) {
      // Custom WebAssembly ports on dos.zone (e.g. q3, revcdos) without a .jsdos bundle
      return res.redirect(302, info.upstreamUrl);
    }
    const safeTitle = escapeDoszoneHtml(info.title);
    const proxiedBundleUrl = `/api/doszone/bundle?url=${encodeURIComponent(info.bundleUrl)}`;
    const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
  <title>${safeTitle}</title>
  <link rel="stylesheet" href="https://v8.js-dos.com/latest/js-dos.css" />
  <style>
    html, body, #dos {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      overflow: hidden;
      background: #000;
      font-family: system-ui, -apple-system, sans-serif;
    }
    #dos-error {
      display: none;
      position: fixed;
      inset: 0;
      align-items: center;
      justify-content: center;
      flex-direction: column;
      gap: 12px;
      color: #e5e5e5;
      background: #0b0b0d;
      text-align: center;
      padding: 24px;
    }
    #dos-error button {
      background: #222;
      color: #fff;
      border: 1px solid #444;
      border-radius: 6px;
      padding: 8px 16px;
      cursor: pointer;
    }
  </style>
</head>
<body>
  <div id="dos"></div>
  <div id="dos-error">
    <div>could not start ${safeTitle}.</div>
    <button onclick="location.reload()">retry</button>
  </div>
  <script src="https://v8.js-dos.com/latest/js-dos.js"></script>
  <script>
    (function () {
      try {
        if (typeof window.Dos !== "function") {
          throw new Error("js-dos failed to load");
        }
        window.Dos(document.getElementById("dos"), {
          url: ${JSON.stringify(proxiedBundleUrl)},
          autoStart: true,
          kiosk: true,
          noCloud: true,
          theme: "dark",
        });
      } catch (err) {
        console.error(err);
        var el = document.getElementById("dos-error");
        if (el) el.style.display = "flex";
      }
    })();
  </script>
</body>
</html>`;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=1800");
    return res.status(200).send(html);
  } catch (err) {
    return res.redirect(302, `https://dos.zone/${slug}/`);
  }
});

// ==================== PLAYABLES (bubbls/youtube-playables) ====================
let playablesGamesCache = { data: null, fetchedAt: 0 };
let playablesGamesInFlight = null;

function formatPlayablesSlugTitle(slug) {
  return String(slug || "")
    .split("-")
    .filter(Boolean)
    .map((w) => {
      if (/^(2d|3d|io|td|fps|rpg|vs)$/i.test(w)) return w.toUpperCase();
      return w.charAt(0).toUpperCase() + w.slice(1);
    })
    .join(" ");
}

async function fetchPlayablesGamesCatalog() {
  if (
    Array.isArray(playablesGamesCache.data) &&
    playablesGamesCache.data.length > 0 &&
    Date.now() - playablesGamesCache.fetchedAt < CCPORTED_CACHE_TTL_MS
  ) {
    return playablesGamesCache.data;
  }
  if (playablesGamesInFlight) return playablesGamesInFlight;
  playablesGamesInFlight = (async () => {
    const H = getGithubApiHeaders();

    // 1. Fetch full file list via GitHub git tree
    let filePaths = [];
    const treeResp = await fetch(
      "https://api.github.com/repos/bubbls/youtube-playables/git/trees/main?recursive=1",
      { headers: H, signal: AbortSignal.timeout(15000) },
    );
    if (treeResp.ok) {
      const treeJson = await treeResp.json();
      filePaths = (Array.isArray(treeJson?.tree) ? treeJson.tree : [])
        .filter((t) => t?.type === "blob" && t?.path)
        .map((t) => String(t.path));
    }

    // 2. Fetch metadata JSON for official titles, developers, and cover art
    let metaList = [];
    for (const metaUrl of [
      "https://cdn.jsdelivr.net/gh/bubbls/youtube-playables@main/all-playables-formatted.json",
      "https://raw.githubusercontent.com/bubbls/youtube-playables/main/all-playables-formatted.json",
    ]) {
      try {
        const r = await fetch(metaUrl, { headers: H, signal: AbortSignal.timeout(15000) });
        if (r.ok) {
          const parsed = await r.json();
          if (Array.isArray(parsed)) {
            metaList = parsed;
            break;
          }
        }
      } catch {}
    }

    const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
    const metaByNorm = new Map();
    for (const item of metaList) {
      const key = norm(item?.title);
      if (key && !metaByNorm.has(key)) metaByNorm.set(key, item);
    }

    // Group index.html directories and candidate in-repo fallback images
    const gameSlugs = new Set();
    const imagesBySlug = new Map();
    for (const p of filePaths) {
      const slashIdx = p.indexOf("/");
      if (slashIdx <= 0) continue;
      const slug = p.slice(0, slashIdx);
      const rest = p.slice(slashIdx + 1);
      if (rest === "index.html") {
        gameSlugs.add(slug);
      } else if (/\.(png|jpg|jpeg|webp)$/i.test(rest)) {
        const lower = rest.toLowerCase();
        if (
          lower.includes("progress-bar") ||
          lower.includes("unity-logo") ||
          lower.includes("fullscreen-button")
        ) {
          continue;
        }
        if (!imagesBySlug.has(slug)) imagesBySlug.set(slug, []);
        imagesBySlug.get(slug).push(p);
      }
    }

    const pickRepoCover = (slug) => {
      const list = imagesBySlug.get(slug) || [];
      if (list.length === 0) return "";
      const priority = [/logo/i, /icon/i, /cover/i, /thumb/i, /splash/i, /loader/i, /banner/i];
      for (const re of priority) {
        const hit = list.find((p) => re.test(p));
        if (hit) return `/api/playables/${hit}`;
      }
      return `/api/playables/${list[0]}`;
    };

    const out = [];
    for (const slug of gameSlugs) {
      let meta = metaByNorm.get(norm(slug));
      if (!meta) {
        const toks = slug.toLowerCase().split("-").filter(Boolean);
        if (toks.length > 0) {
          meta = metaList.find((m) => {
            const tl = String(m?.title || "").toLowerCase();
            return toks.every((t) => tl.includes(t));
          });
        }
      }
      const name = String(meta?.title || "").trim() || formatPlayablesSlugTitle(slug);
      const author = String(meta?.developer || meta?.publisher || "Playables").trim();
      const cover = String(meta?.image_url || "").trim() || pickRepoCover(slug);
      out.push({
        id: slug,
        name,
        author,
        playUrl: `/api/playables/${encodeURIComponent(slug)}/index.html`,
        cover,
        isExternal: false,
      });
    }

    out.sort((a, b) => a.name.localeCompare(b.name));
    if (out.length > 0) {
      playablesGamesCache = { data: out, fetchedAt: Date.now() };
    }
    return out;
  })().finally(() => {
    playablesGamesInFlight = null;
  });
  return playablesGamesInFlight;
}

app.get("/api/playables/games.json", async (_req, res) => {
  return serveCatalogWithFallback(res, "playables", () => playablesGamesCache, fetchPlayablesGamesCatalog);
});

app.use("/api/playables", async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") return res.status(405).end();
  const rawPath = String(req.path || "").replace(/^\/+/, "");
  if (!rawPath || rawPath.includes("..") || rawPath.includes("\\")) {
    return res.status(400).send("Invalid asset path");
  }
  const finalPath = rawPath.endsWith("/") ? `${rawPath}index.html` : rawPath;
  const cdnUrl = `https://cdn.jsdelivr.net/gh/bubbls/youtube-playables@main/${finalPath}`;
  const rawUrl = `https://raw.githubusercontent.com/bubbls/youtube-playables/main/${finalPath}`;
  try {
    let upstream = await fetch(cdnUrl, {
      method: req.method,
      headers: { "User-Agent": "Mozilla/5.0 (compatible; OperationCookie/1.0)" },
      signal: AbortSignal.timeout(20000),
    });
    if (!upstream.ok) {
      upstream = await fetch(rawUrl, {
        method: req.method,
        headers: { "User-Agent": "Mozilla/5.0 (compatible; OperationCookie/1.0)" },
        signal: AbortSignal.timeout(20000),
      });
    }
    if (!upstream.ok) return res.status(upstream.status).send("Asset not found");
    const ext = path.extname(finalPath).toLowerCase();
    const mime = THREEKHO_MIME_BY_EXT[ext] || upstream.headers.get("content-type") || "application/octet-stream";
    res.setHeader("Content-Type", mime);
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    if (req.method === "HEAD") return res.status(200).end();
    if (ext === ".html" || ext === ".htm") {
      let html = await upstream.text();
      const slug = finalPath.split("/")[0];
      if (slug) {
        html = html.replace(
          /<base\s+href=["']https?:\/\/(?:cdn\.jsdelivr\.net\/gh|raw\.githubusercontent\.com)\/bubbls\/youtube-playables(?:@|\/)main\/([^"']*)["']\s*\/?>/gi,
          (_m, subpath) => `<base href="/api/playables/${subpath}">`,
        );
      }
      return res.status(200).send(html);
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    return res.status(200).send(buf);
  } catch (err) {
    return res.status(502).send(err?.message || "Failed to fetch Playables asset");
  }
});

// ==================== ULTIMATE GAME STASH (bubbls/ugs-singlefile) ====================
let ugsGamesCache = { data: null, fetchedAt: 0 };
let ugsGamesInFlight = null;
let ugsTitlesMapCache = null;

function getUgsTitlesMap() {
  if (ugsTitlesMapCache) return ugsTitlesMapCache;
  for (const candidate of [
    path.join(__dirname, "public", "assets", "ugs-titles.json"),
    path.join(__dirname, "dist", "assets", "ugs-titles.json"),
  ]) {
    try {
      if (fs.existsSync(candidate)) {
        const parsed = JSON.parse(fs.readFileSync(candidate, "utf8"));
        if (parsed && typeof parsed === "object") {
          ugsTitlesMapCache = parsed;
          return ugsTitlesMapCache;
        }
      }
    } catch {}
  }
  ugsTitlesMapCache = {};
  return ugsTitlesMapCache;
}

const UGS_EXCLUDED_FILES = new Set([
  "altsingle.html",
  "codeorg.html",
  "esm.html",
  "npm.html",
  "skypack.html",
  "unpkg.html",
  "aasinglefile.html",
]);

const UGS_COMMON_WORDS = new Set([
  "the", "of", "and", "in", "to", "for", "with", "on", "at", "by", "from", "up", "out", "over", "under", "into",
  "vs", "til", "till", "day", "days", "night", "nights", "time", "minutes", "seconds", "hours", "year", "years",
  "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "hundred", "million", "zero",
  "mini", "mega", "super", "ultra", "hyper", "turbo", "neo", "retro", "classic", "deluxe", "ultimate", "extreme",
  "pro", "lite", "plus", "remix", "redux", "remastered", "edition", "special", "gold", "silver", "dark", "light",
  "black", "white", "red", "blue", "green", "yellow", "pink", "purple", "orange", "shadow", "neon", "cyber",
  "pixel", "block", "blocks", "blocky", "cube", "craft", "mine", "miner", "mining", "world", "worlds", "land",
  "island", "city", "town", "village", "castle", "kingdom", "empire", "forest", "jungle", "desert", "ocean",
  "sea", "sky", "space", "star", "stars", "galaxy", "planet", "moon", "sun", "earth", "hell", "heaven", "room",
  "rooms", "house", "home", "school", "office", "prison", "bank", "shop", "store", "farm", "park", "arena",
  "battle", "battles", "war", "wars", "fight", "fighter", "fighters", "fighting", "brawl", "clash", "combat",
  "strike", "attack", "defense", "defence", "tower", "towers", "siege", "raid", "quest", "adventure", "adventures",
  "legend", "legends", "hero", "heroes", "knight", "knights", "king", "queen", "prince", "princess", "lord",
  "dragon", "dragons", "monster", "monsters", "demon", "demons", "ghost", "ghosts", "zombie", "zombies", "alien",
  "aliens", "robot", "robots", "ninja", "ninjas", "samurai", "pirate", "pirates", "wizard", "mage", "witch",
  "vampire", "skeleton", "slime", "goblin", "orc", "troll", "giant", "boss", "bosses", "enemy", "enemies",
  "stick", "stickman", "ragdoll", "cat", "cats", "dog", "dogs", "duck", "ducks", "bird", "birds", "chicken",
  "pig", "pigs", "piggies", "cow", "sheep", "wolf", "bear", "lion", "tiger", "shark", "fish", "frog", "monkey",
  "panda", "pandas", "penguin", "penguins", "capybara", "horse", "snake", "snakes", "spider", "bug", "bugs",
  "game", "games", "play", "player", "players", "party", "club", "cup", "league", "tour", "championship",
  "run", "runner", "dash", "jump", "jumper", "hop", "climb", "climber", "fly", "flying", "glide", "fall", "drop",
  "roll", "rolling", "bounce", "swing", "slide", "drift", "drifting", "race", "racer", "racers", "racing",
  "drive", "driver", "driving", "ride", "rider", "parking", "parkour", "escape", "escaping", "break", "breaking",
  "breakout", "crush", "smash", "blast", "blaster", "boom", "shoot", "shooter", "shooting", "shot", "sniper",
  "snipers", "gun", "guns", "bullet", "bullets", "cannon", "bomb", "bomber", "tank", "tanks", "plane", "planes",
  "jet", "ship", "boat", "car", "cars", "truck", "trucks", "bus", "taxi", "bike", "moto", "motor", "train",
  "soccer", "football", "basketball", "baseball", "tennis", "golf", "hockey", "boxing", "wrestle", "wrestling",
  "volleyball", "bowling", "pool", "billiards", "chess", "checkers", "cards", "solitaire", "mahjong", "poker",
  "bingo", "dice", "tetris", "pacman", "pinball", "pong", "arcade", "puzzle", "puzzles", "maze", "mazes", "quiz",
  "riddle", "word", "words", "math", "number", "numbers", "memory", "match", "merge", "sort", "stack", "slice",
  "slices", "cut", "draw", "paint", "color", "colors", "music", "rhythm", "beat", "beats", "piano", "guitar",
  "click", "clicker", "tap", "idle", "tycoon", "simulator", "sim", "manager", "builder", "maker", "editor",
  "creator", "survival", "survive", "survivor", "survivors", "dungeon", "dungeons", "rogue", "roguelike",
  "horror", "scary", "creepy", "dead", "death", "die", "kill", "killer", "murder", "blood", "evil", "madness",
  "chaos", "fury", "rage", "rush", "blitz", "storm", "fire", "flame", "ice", "frost", "snow", "winter", "summer",
  "spring", "autumn", "water", "lava", "sand", "stone", "rock", "iron", "steel", "metal", "wood", "grass",
  "ball", "balls", "bubble", "bubbles", "candy", "cookie", "cookies", "cake", "cupcake", "cupcakes", "pizza",
  "burger", "burgers", "taco", "sushi", "cream", "papas", "papa", "mario", "luigi", "sonic", "pokemon", "zelda",
  "kirby", "metroid", "mega", "man", "bros", "brother", "brothers", "kid", "kids", "boy", "girl", "guy", "guys",
  "man", "men", "woman", "baby", "santa", "christmas", "halloween", "easter", "april", "fools", "happy", "angry",
  "sad", "bad", "good", "evil", "crazy", "wild", "mad", "funny", "weird", "tiny", "little", "small", "big",
  "huge", "tall", "short", "fast", "speed", "quick", "slow", "hard", "hardest", "impossible", "easy", "free",
  "new", "old", "first", "last", "final", "end", "endless", "infinite", "infinity", "real", "true", "fake",
  "secret", "hidden", "lost", "forgotten", "abandoned", "broken", "cursed", "haunted", "magic", "magical",
  "power", "powers", "force", "energy", "laser", "plasma", "sonic", "atomic", "nuclear", "quantum", "gravity",
  "portal", "portals", "dimension", "void", "abyss", "core", "edge", "peak", "hill", "mountain", "valley",
  "bridge", "road", "highway", "street", "alley", "subway", "rooftop", "roof", "wall", "floor", "ceiling",
  "door", "doors", "key", "keys", "lock", "box", "crate", "chest", "coin", "coins", "gem", "gems", "gold",
  "treasure", "loot", "sword", "blade", "axe", "bow", "arrow", "shield", "armor", "helmet", "boots", "ring",
  "life", "lives", "heart", "hearts", "soul", "souls", "mind", "brain", "dream", "dreams", "nightmare",
  "story", "tale", "tales", "chronicles", "saga", "revenge", "return", "rise", "dawn", "dusk", "eclipse",
  "geometry", "flappy", "temple", "fruit", "subway", "surfers", "among", "us", "fall", "brawl", "royale",
  "fort", "nite", "craft", "roblox", "fnaf", "fnf", "friday", "funkin", "baldi", "granny", "slender", "bendy",
  "cuphead", "undertale", "deltarune", "hollow", "celeste", "terraria", "doom", "quake", "wolfenstein", "duke",
  "halo", "cod", "gta", "auto", "theft", "grand", "vice", "san", "andreas", "drift", "hunters", "boss",
  "retro", "bowl", "college", "basket", "random", "volley", "soccer", "boxing", "tennis", "table", "golf",
  "achievement", "unlocked", "earn", "learn", "wheely", "wheelie", "dadish", "ovo", "vex", "bloxorz", "fancy",
  "pants", "fireboy", "watergirl", "amigo", "pancho", "bob", "robber", "snail", "henry", "stickmin", "stealing",
  "diamond", "infiltrating", "airship", "fleeing", "complex", "completing", "mission", "duck", "bloons", "td",
  "monkey", "mart", "bitlife", "slope", "tunnel", "cookie", "idle", "breakout", "paper", "agar", "slither",
  "diep", "krunker", "shell", "shockers", "smash", "karts", "kart", "poly", "track", "snow", "rider", "moto",
  "pool", "spooky", "only", "level", "this", "is", "all", "more", "most", "less", "next", "back", "down",
  "left", "right", "high", "low", "top", "bottom", "front", "side", "inside", "outside", "around", "through",
  "across", "away", "here", "there", "where", "when", "what", "who", "why", "how", "my", "your", "our", "his",
  "her", "its", "their", "no", "not", "yes", "dont", "cant", "wont", "get", "got", "go", "going", "gone",
  "come", "coming", "make", "making", "take", "taking", "give", "find", "keep", "let", "put", "set", "try",
  "use", "work", "move", "turn", "stop", "start", "open", "close", "save", "help", "hold", "pull", "push",
  "hit", "kick", "punch", "slap", "bite", "eat", "feed", "cook", "bake", "serve", "build", "destroy", "grow",
  "die", "live", "walk", "walking", "talk", "talking", "look", "see", "watch", "hear", "feel", "think", "know",
  "want", "need", "like", "love", "hate", "fear", "win", "lose", "beat", "chase", "hunt", "hunter", "hide",
  "seek", "catch", "throw", "toss", "flip", "spin", "twist", "dodge", "avoid", "collect", "upgrade", "unlock",
  "nes", "snes", "gba", "gbc", "gb", "n64", "nds", "ds", "ps1", "psx", "psp", "smd", "gen", "genesis", "sega",
  "atari", "dos", "flash", "webgl", "html5", "io", "lol", "2d", "3d", "hd", "vr", "fps", "rpg", "mmorpg",
  "pvp", "pve", "ai", "bot", "bots", "online", "offline", "multiplayer", "coop", "solo", "demo", "beta", "alpha",
]);

function segmentUgsLowerToken(tok) {
  if (!tok || tok.length < 6 || !/^[a-z]+$/.test(tok)) return [tok];
  const n = tok.length;
  // DP to split concatenated lowercase words into known dictionary words cleanly
  const dp = new Array(n + 1).fill(null);
  dp[0] = { score: 0, words: [] };
  for (let i = 0; i < n; i++) {
    if (!dp[i]) continue;
    const maxLen = Math.min(n - i, 16);
    for (let len = 2; len <= maxLen; len++) {
      const piece = tok.slice(i, i + len);
      if (UGS_COMMON_WORDS.has(piece)) {
        // Reward longer real dictionary matches and slightly penalize fragment count
        const nextScore = dp[i].score + len * len - 1;
        if (!dp[i + len] || nextScore > dp[i + len].score) {
          dp[i + len] = { score: nextScore, words: [...dp[i].words, piece] };
        }
      }
    }
  }
  if (dp[n] && dp[n].words.length >= 2) {
    return dp[n].words;
  }
  // Suffix peel for platform/edition tags like "...nes", "...gba", "...snes", "...io"
  const suffixMatch = tok.match(/^([a-z]{4,})(snes|nes|gba|gbc|n64|nds|psx|ps1|psp|remix|deluxe|classic|lite|pro|io|lol|hd|3d|2d)$/);
  if (suffixMatch) {
    const head = segmentUgsLowerToken(suffixMatch[1]);
    return [...head, suffixMatch[2]];
  }
  return [tok];
}

function formatUgsFilenameTitle(fileName) {
  let base = String(fileName || "").trim();
  base = base.replace(/\.(html?|htm)$/i, "");
  if (/^cl/i.test(base) && base.length > 2) {
    base = base.slice(2);
  }
  base = base.replace(/_/g, " ").trim();
  if (!base) return String(fileName || "Untitled Game");

  // If the filename already contains spaces (e.g. "A Walk in The Forest (v10)"), preserve author spacing
  if (/\s/.test(base)) {
    return base.replace(/\s+/g, " ").trim();
  }

  // Insert spaces at camelCase, acronym, hyphen, and letter<->digit boundaries (keeping 2d/3d/1v1/n64 intact)
  let spaced = base
    .replace(/-/g, " ")
    .replace(/^(\d+)(in|on)(\d+)/i, "$1 $2 $3 ")
    .replace(/^(\d+v\d+)([a-zA-Z])/i, "$1 $2")
    .replace(/^([23]d)([a-zA-Z])/i, "$1 $2")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/(?<![a-zA-Z])(\d+)(?=[a-zA-Z])/g, (m, d, offset, str) => {
      const rest = str.slice(offset + d.length).toLowerCase();
      if (/^(d\b|st\b|nd\b|rd\b|th\b|v\d+)/.test(rest)) return d;
      return `${d} `;
    })
    .replace(/([a-zA-Z])(\d+)$/g, (m, ch, d) => {
      if (/^[nvx]$/i.test(ch)) return m;
      return `${ch} ${d}`;
    })
    .replace(/([a-z])(\d+)([a-z])/gi, (m, a, d, b) => {
      if ((d === "2" || d === "3") && /^d$/i.test(b)) return `${a} ${d}${b}`;
      if (d === "1" && /^v$/i.test(a)) return m;
      return `${a} ${d} ${b}`;
    });

  const rawTokens = spaced.split(/\s+/).filter(Boolean);
  const expanded = [];
  for (const tok of rawTokens) {
    if (/^[a-z]{6,}$/.test(tok)) {
      expanded.push(...segmentUgsLowerToken(tok));
    } else {
      expanded.push(tok);
    }
  }

  const ACRONYMS = new Set([
    "2D", "3D", "IO", "TD", "FPS", "RPG", "VS", "NES", "SNES", "GBA", "GBC", "GB",
    "N64", "NDS", "DS", "PS1", "PSX", "PSP", "HD", "VR", "AI", "GTA", "COD", "FNAF",
    "FNF", "LOL", "PVP", "PVE", "UFO", "BMX", "ATV", "WW2", "WWII", "USA", "NYC", "DIY",
  ]);
  const SMALL = new Set(["of", "the", "and", "in", "to", "for", "at", "by", "on", "a", "an", "or"]);

  return expanded
    .map((w, idx) => {
      const up = w.toUpperCase();
      if (ACRONYMS.has(up)) return up;
      if (/^\d+[a-z]{1,2}\d*$/i.test(w)) {
        if (/^\d+d$/i.test(w)) return w.toUpperCase();
        return w.toLowerCase();
      }
      if (idx > 0 && SMALL.has(w.toLowerCase())) return w.toLowerCase();
      return w.charAt(0).toUpperCase() + w.slice(1);
    })
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

async function fetchUgsGamesCatalog() {
  if (
    Array.isArray(ugsGamesCache.data) &&
    ugsGamesCache.data.length > 0 &&
    Date.now() - ugsGamesCache.fetchedAt < CCPORTED_CACHE_TTL_MS
  ) {
    return ugsGamesCache.data;
  }
  if (ugsGamesInFlight) return ugsGamesInFlight;
  ugsGamesInFlight = (async () => {
    const H = getGithubApiHeaders();
    const fileNames = new Set();

    // 1. Primary: GitHub git tree for bubbls/ugs-singlefile
    try {
      const treeResp = await fetch(
        "https://api.github.com/repos/bubbls/ugs-singlefile/git/trees/main?recursive=1",
        { headers: H, signal: AbortSignal.timeout(15000) },
      );
      if (treeResp.ok) {
        const treeJson = await treeResp.json();
        for (const item of Array.isArray(treeJson?.tree) ? treeJson.tree : []) {
          if (item?.type !== "blob" || !item?.path) continue;
          const p = String(item.path);
          if (!p.startsWith("UGS-Files/")) continue;
          const rel = p.slice("UGS-Files/".length);
          if (!rel || rel.includes("/") || !/\.(html|htm)$/i.test(rel)) continue;
          if (UGS_EXCLUDED_FILES.has(rel.toLowerCase())) continue;
          fileNames.add(rel);
        }
      }
    } catch {}

    // 2. Fallback: parse games.js from jsDelivr / raw.githubusercontent if GitHub API is rate-limited
    if (fileNames.size === 0) {
      for (const listUrl of [
        "https://cdn.jsdelivr.net/gh/bubbls/ugs-singlefile@main/games.js",
        "https://raw.githubusercontent.com/bubbls/ugs-singlefile/main/games.js",
      ]) {
        try {
          const r = await fetch(listUrl, {
            headers: { "User-Agent": "Mozilla/5.0 (compatible; OperationCookie/1.0)" },
            signal: AbortSignal.timeout(15000),
          });
          if (!r.ok) continue;
          const text = await r.text();
          const arrMatch = text.match(/let\s+files\s*=\s*\[([\s\S]*?)\];/);
          if (!arrMatch) continue;
          const itemRe = /"([^"]+)"/g;
          let m;
          while ((m = itemRe.exec(arrMatch[1])) !== null) {
            let entry = String(m[1] || "").trim();
            if (!entry) continue;
            if (!/\.[a-z0-9]+$/i.test(entry)) entry += ".html";
            if (!/\.(html|htm)$/i.test(entry)) continue;
            if (UGS_EXCLUDED_FILES.has(entry.toLowerCase())) continue;
            fileNames.add(entry);
          }
          if (fileNames.size > 0) break;
        } catch {}
      }
    }

    const titlesMap = getUgsTitlesMap();
    const out = [];
    const seenIds = new Set();
    for (const fileName of fileNames) {
      const id = fileName.replace(/\.(html|htm)$/i, "");
      const idKey = id.toLowerCase();
      if (!id || seenIds.has(idKey)) continue;
      seenIds.add(idKey);
      const name = String(titlesMap[id] || "").trim() || formatUgsFilenameTitle(fileName);
      out.push({
        id,
        name,
        author: "Ultimate Game Stash",
        playUrl: `/api/ugs/${encodeURIComponent(fileName)}`,
        cover: "",
        isExternal: false,
      });
    }

    out.sort((a, b) => a.name.localeCompare(b.name));
    if (out.length > 0) {
      ugsGamesCache = { data: out, fetchedAt: Date.now() };
    }
    return out;
  })().finally(() => {
    ugsGamesInFlight = null;
  });
  return ugsGamesInFlight;
}

app.get("/api/ugs/games.json", async (_req, res) => {
  return serveCatalogWithFallback(res, "ugs", () => ugsGamesCache, fetchUgsGamesCatalog);
});

app.use("/api/ugs", async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") return res.status(405).end();
  let rawPath = String(req.path || "").replace(/^\/+/, "");
  try {
    rawPath = decodeURIComponent(rawPath);
  } catch {}
  if (!rawPath || rawPath.includes("..") || rawPath.includes("\\") || rawPath.includes("/")) {
    return res.status(400).send("Invalid UGS game path");
  }
  const encodedFile = encodeURIComponent(rawPath);
  const cdnUrl = `https://cdn.jsdelivr.net/gh/bubbls/ugs-singlefile@main/UGS-Files/${encodedFile}`;
  const rawUrl = `https://raw.githubusercontent.com/bubbls/ugs-singlefile/main/UGS-Files/${encodedFile}`;
  try {
    let upstream = await fetch(cdnUrl, {
      method: req.method,
      headers: { "User-Agent": "Mozilla/5.0 (compatible; OperationCookie/1.0)" },
      signal: AbortSignal.timeout(20000),
    });
    if (!upstream.ok) {
      upstream = await fetch(rawUrl, {
        method: req.method,
        headers: { "User-Agent": "Mozilla/5.0 (compatible; OperationCookie/1.0)" },
        signal: AbortSignal.timeout(20000),
      });
    }
    if (!upstream.ok) return res.status(upstream.status).send("UGS game file not found");
    const ext = path.extname(rawPath).toLowerCase();
    const mime =
      ext === ".html" || ext === ".htm"
        ? "text/html; charset=utf-8"
        : THREEKHO_MIME_BY_EXT[ext] || upstream.headers.get("content-type") || "application/octet-stream";
    res.setHeader("Content-Type", mime);
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    if (req.method === "HEAD") return res.status(200).end();
    if (ext === ".html" || ext === ".htm") {
      const html = await upstream.text();
      return res.status(200).send(html);
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    return res.status(200).send(buf);
  } catch (err) {
    return res.status(502).send(err?.message || "Failed to fetch UGS game");
  }
});

// EasyFun.gg Android cloud games catalog (cached in memory for 30m)
const EASYFUN_FALLBACK_GAMES = [
  { id: "roblox", name: "Roblox", playUrl: "https://www.easyfun.gg/cloud-games/roblox.html", cover: "https://res.ldrescdn.com/rms/ldplayer/process/img/251c47ffa26347b7860aedc9c02511211724903692.png?x-oss-process=image/format,webp/quality,Q_75/resize,w_384" },
  { id: "cookierun-kingdom-cloud-online", name: "CookieRun: Kingdom", playUrl: "https://www.easyfun.gg/cloud-games/cookierun-kingdom-cloud-online.html", cover: "https://res.ldrescdn.com/rms/upload/en/h0q62mee82s-1757931773.jpg?x-oss-process=image/format,webp/quality,Q_75/resize,w_384" },
  { id: "brawl-stars", name: "Brawl Stars", playUrl: "https://www.easyfun.gg/cloud-games/brawl-stars.html", cover: "https://res.ldrescdn.com/rms/upload/easyfun/admin/o6kf58bo7vb-1757925491.png?x-oss-process=image/format,webp/quality,Q_75/resize,w_384" },
  { id: "genshin-impact", name: "Genshin Impact", playUrl: "https://www.easyfun.gg/cloud-games/genshin-impact.html", cover: "https://res.ldrescdn.com/rms/upload/easyfun/admin/5vohoce9bsm-1757925457.png?x-oss-process=image/format,webp/quality,Q_75/resize,w_384" },
  { id: "honkai-star-rail", name: "Honkai: Star Rail", playUrl: "https://www.easyfun.gg/cloud-games/honkai-star-rail.html", cover: "https://res.ldrescdn.com/rms/upload/easyfun/admin/wfc93tdzwv-1757925441.png?x-oss-process=image/format,webp/quality,Q_75/resize,w_384" },
  { id: "clash-of-clans", name: "Clash of Clans", playUrl: "https://www.easyfun.gg/cloud-games/clash-of-clans.html", cover: "https://res.ldrescdn.com/rms/upload/easyfun/admin/760u9rnjitw-1757925476.png?x-oss-process=image/format,webp/quality,Q_75/resize,w_384" },
  { id: "clash-royale-cloud-online", name: "Clash Royale", playUrl: "https://www.easyfun.gg/cloud-games/clash-royale-cloud-online.html", cover: "https://res.ldplayer.net/rms/ldplayer/process/img/41246ab53d5544168ac391832883550a1719158138.webp?x-oss-process=image/format,webp/quality,Q_75/resize,w_384" },
  { id: "among-us", name: "Among Us", playUrl: "https://www.easyfun.gg/cloud-games/among-us.html", cover: "https://res.ldrescdn.com/rms/ldplayer/process/img/5e941c7cf3ee4814954a446071ea255d1728448132.jpg?x-oss-process=image/format,webp/quality,Q_75/resize,w_384" },
  { id: "free-fire", name: "Free Fire", playUrl: "https://www.easyfun.gg/cloud-games/free-fire.html", cover: "https://res.ldrescdn.com/rms/ldplayer/process/img/b8e2aca38996414ab40a6960bcb9463b1728458849.png?x-oss-process=image/format,webp/quality,Q_75/resize,w_384" },
  { id: "free-fire-max-cloud-online", name: "Free Fire MAX", playUrl: "https://www.easyfun.gg/cloud-games/free-fire-max-cloud-online.html", cover: "https://res.ldrescdn.com/rms/upload/en/7w7a86n8d4e-1757932101.jpg?x-oss-process=image/format,webp/quality,Q_75/resize,w_384" },
  { id: "squad-busters", name: "Squad Busters", playUrl: "https://www.easyfun.gg/cloud-games/squad-busters.html", cover: "https://res.ldrescdn.com/rms/upload/en/blx2ezb2vro-1757932256.jpg?x-oss-process=image/format,webp/quality,Q_75/resize,w_384" },
  { id: "solo-leveling-arise-cloud-online", name: "Solo Leveling:Arise", playUrl: "https://www.easyfun.gg/cloud-games/solo-leveling-arise-cloud-online.html", cover: "https://res.ldrescdn.com/rms/upload/en/va2ubd8lh5-1757939462.jpg?x-oss-process=image/format,webp/quality,Q_75/resize,w_384" },
  { id: "asphalt-8-car-racing-game-cloud-online", name: "Asphalt 8: Airborne", playUrl: "https://www.easyfun.gg/cloud-games/asphalt-8-car-racing-game-cloud-online.html", cover: "https://res.ldrescdn.com/rms/upload/en/bpqiauxrc3t-1757940251.jpg?x-oss-process=image/format,webp/quality,Q_75/resize,w_384" },
  { id: "eggy-party-trendy-party-game-cloud-online", name: "Eggy Party: Trendy Party Game", playUrl: "https://www.easyfun.gg/cloud-games/eggy-party-trendy-party-game-cloud-online.html", cover: "https://res.ldrescdn.com/rms/upload/en/otxktpek10b-1754024972.png?x-oss-process=image/format,webp/quality,Q_75/resize,w_384" },
  { id: "soul-knight-cloud-online", name: "Soul Knight", playUrl: "https://www.easyfun.gg/cloud-games/soul-knight-cloud-online.html", cover: "https://res.ldrescdn.com/rms/upload/en/311lv185ud-1747207976.png?x-oss-process=image/format,webp/quality,Q_75/resize,w_384" },
  { id: "purble-place-cloud-online", name: "Purble Place (original)", playUrl: "https://www.easyfun.gg/cloud-games/purble-place-cloud-online.html", cover: "https://res.ldrescdn.com/rms/upload/en/lsbb34kt2s9-1757939381.webp?x-oss-process=image/format,webp/quality,Q_75/resize,w_384" },
  { id: "epic-seven-cloud-online", name: "Epic Seven", playUrl: "https://www.easyfun.gg/cloud-games/epic-seven-cloud-online.html", cover: "https://res.ldrescdn.com/rms/upload/en/bzbl4rmfied-1757940172.jpg?x-oss-process=image/format,webp/quality,Q_75/resize,w_384" },
  { id: "last-war-survival-game-cloud-online", name: "Last War:Survival Game", playUrl: "https://www.easyfun.gg/cloud-games/last-war-survival-game-cloud-online.html", cover: "https://res.ldrescdn.com/rms/upload/en/rnr7nbtrvr-1757939702.jpg?x-oss-process=image/format,webp/quality,Q_75/resize,w_384" },
];

let easyfunGamesCache = { data: null, fetchedAt: 0 };
let easyfunGamesInFlight = null;
const EASYFUN_CACHE_TTL_MS = 30 * 60 * 1000;

async function fetchEasyfunGamesCatalog() {
  if (
    Array.isArray(easyfunGamesCache.data) &&
    easyfunGamesCache.data.length > 0 &&
    Date.now() - easyfunGamesCache.fetchedAt < EASYFUN_CACHE_TTL_MS
  ) {
    return easyfunGamesCache.data;
  }
  if (easyfunGamesInFlight) return easyfunGamesInFlight;

  easyfunGamesInFlight = (async () => {
    const r = await fetch("https://www.easyfun.gg/cloud-games.html", {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        "Upgrade-Insecure-Requests": "1",
        "Sec-Fetch-Dest": "document",
        "Sec-Fetch-Mode": "navigate",
        "Sec-Fetch-Site": "none",
      },
      signal: AbortSignal.timeout(12000),
    });
    if (!r.ok) {
      throw new Error(`easyfun.gg responded ${r.status}`);
    }
    const html = await r.text();
    const cardRe = /<a[^>]+href="(\/cloud-games\/[^"]+\.html)"[^>]*>([\s\S]*?)<\/a>/gi;
    const byHref = new Map();
    let m;
    while ((m = cardRe.exec(html)) !== null) {
      const href = m[1];
      const inner = m[2];
      const rawSrc = inner.match(/\bsrc="(https:\/\/[^"]+)"/i)?.[1] || "";
      const alt = (inner.match(/\balt="([^"]+)"/i)?.[1] || "").replace(/\s+online$/i, "").trim();
      const heading = (
        inner.match(/<(?:h[1-6]|p|span|div)[^>]*>([^<]{2,64})<\/(?:h[1-6]|p|span|div)>/i)?.[1] || ""
      ).trim();
      const name = heading || alt;
      if (!name) continue;
      const isHero = inner.includes("1200/400") || inner.includes('width="1200"');
      const cover = rawSrc.replace(/resize,w_\d+/i, "resize,w_384");
      const slug = href.replace(/^\/cloud-games\//, "").replace(/\.html$/i, "");
      const prev = byHref.get(href);
      if (!prev || (prev.isHero && !isHero) || (!prev.cover && cover)) {
        byHref.set(href, {
          id: slug,
          name,
          playUrl: `https://www.easyfun.gg${href}`,
          cover,
          isHero,
        });
      }
    }

    const out = Array.from(byHref.values())
      .map(({ id, name, playUrl, cover }) => ({ id, name, playUrl, cover }))
      .sort((a, b) => a.name.localeCompare(b.name));

    if (out.length > 0) {
      easyfunGamesCache = { data: out, fetchedAt: Date.now() };
    }
    return out;
  })().finally(() => {
    easyfunGamesInFlight = null;
  });

  return easyfunGamesInFlight;
}

app.get("/api/easyfun/games.json", async (_req, res) => {
  try {
    const games = await fetchEasyfunGamesCatalog();
    res.setHeader("Cache-Control", "public, max-age=900");
    return res.json(games.length > 0 ? games : EASYFUN_FALLBACK_GAMES);
  } catch {
    res.setHeader("Cache-Control", "public, max-age=300");
    if (Array.isArray(easyfunGamesCache.data) && easyfunGamesCache.data.length > 0) {
      return res.json(easyfunGamesCache.data);
    }
    return res.json(EASYFUN_FALLBACK_GAMES);
  }
});

app.get("/api/achievements", async (req, res) => {
  await ensureChatMetaReadyAsync();
  const username = String(req.query?.username || "").trim().toLowerCase();
  if (!username) {
    return res.status(400).json({ success: false, error: "username required" });
  }
  const summary = getUserAchievementsSummaryServer(username);
  res.json({ success: true, ...summary });
});

app.post("/api/achievements/unlock", async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    const body = req.body || {};
    const targetUsername = (authUser?.username || body.username || "").toString().trim();
    if (!targetUsername || /^guest/i.test(targetUsername)) {
      return res.status(401).json({ success: false, error: "Sign in to CloudSync to log achievements" });
    }
    if (authUser && authUser.username.toLowerCase() !== targetUsername.toLowerCase()) {
      return res.status(403).json({ success: false, error: "Cannot unlock achievements for another user" });
    }

    const cleanGame = String(body.game || "")
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase()
      .slice(0, 64);
    const cleanTitle = String(body.title || "")
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80);
    const cleanDesc = String(body.description || "")
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 160);
    const source = ["scraped", "sdk", "milestone"].includes(String(body.source))
      ? String(body.source)
      : "scraped";
    const icon = /^fa-[a-z0-9-]+$/i.test(String(body.icon || ""))
      ? String(body.icon)
      : "fa-trophy";

    if (!cleanGame || !cleanTitle || cleanTitle.length < 2) {
      return res.status(400).json({ success: false, error: "Invalid achievement game or title" });
    }

    const slug = (s) =>
      String(s || "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 64);
    const id = `${slug(cleanGame)}:${slug(cleanTitle)}`;
    if (!id || id === ":") {
      return res.status(400).json({ success: false, error: "Invalid achievement id" });
    }

    const key = targetUsername.toLowerCase();
    const existing = userAchievements.get(key) || [];
    if (existing.some((a) => a && a.id === id)) {
      const summary = getUserAchievementsSummaryServer(key);
      return res.json({ success: true, unlocked: false, ...summary });
    }

    const entry = {
      id,
      game: cleanGame,
      title: cleanTitle,
      description: cleanDesc || undefined,
      source,
      icon,
      unlockedAt: Number(body.unlockedAt) > 0 ? Number(body.unlockedAt) : Date.now(),
    };

    const next = [entry, ...existing].slice(0, 250);
    userAchievements.set(key, next);
    persistUserAchievements();

    const unlockedSummary = getUserAchievementsSummaryServer(key);
    if (typeof awardUserClanXpServer === "function") {
      awardUserClanXpServer(key, 50);
    }
    res.json({ success: true, unlocked: true, achievement: entry, ...unlockedSummary });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to log achievement" });
  }
});

// ============================================================================
// COMMUNITY PERSISTENCE: LEADERBOARDS, GAME REVIEWS, COOKIE CLANS, GHOST RUNS & CLOUD GAME VAULTS
// ============================================================================
const gameReviews = new Map(); // gameKey -> Map<usernameLower, { username, positive: boolean, comment: string, createdAt: number, updatedAt: number }>
const cookieClans = new Map(); // clanId -> ClanObject
const clanBattles = new Map(); // battleId -> BattleObject
const studioGhostRuns = new Map(); // `${gameId}:${levelIndex}` -> { gameId, levelIndex, username, durationFrames, score, path: number[][], updatedAt }
const studioGameComments = new Map(); // gameId -> Array<{ id, username, text, createdAt }>
const deletedStudioCommentIds = new Set(); // Set<commentId>
let gameLeaderboardsPersistTimer = null;
let studioProgressPersistTimer = null;

function schedulePersistGameLeaderboards() {
  if (gameLeaderboardsPersistTimer) return;
  gameLeaderboardsPersistTimer = setTimeout(() => {
    gameLeaderboardsPersistTimer = null;
    try {
      const out = {};
      let gCount = 0;
      for (const [gKey, board] of gameLeaderboards.entries()) {
        if (!board || board.size === 0) continue;
        const arr = Array.from(board.values())
          .sort((a, b) => (Number(b.seconds) || 0) - (Number(a.seconds) || 0))
          .slice(0, 60);
        if (arr.length > 0) {
          out[gKey] = arr;
          if (++gCount >= 300) break;
        }
      }
      kvSetJson("game_leaderboards_v1", out);
    } catch {}
  }, 5000);
}

function schedulePersistStudioProgress() {
  if (studioProgressPersistTimer) return;
  studioProgressPersistTimer = setTimeout(() => {
    studioProgressPersistTimer = null;
    try {
      const out = {};
      let gCount = 0;
      for (const [gId, gameMap] of studioCloudProgress.entries()) {
        if (!gameMap || gameMap.size === 0) continue;
        out[gId] = Array.from(gameMap.values()).slice(0, 120);
        if (++gCount >= 120) break;
      }
      kvSetJson("studio_progress_v1", out);
    } catch {}
  }, 4000);
}

function persistGameReviews() {
  try {
    const out = {};
    let gCount = 0;
    for (const [gKey, revMap] of gameReviews.entries()) {
      if (!revMap || revMap.size === 0) continue;
      out[gKey] = Array.from(revMap.values())
        .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
        .slice(0, 120);
      if (++gCount >= 400) break;
    }
    kvSetJson("game_reviews_v1", out);
  } catch {}
}

function persistCookieClans() {
  try {
    const out = {};
    for (const [id, clan] of cookieClans.entries()) {
      const cidLower = String(id || "").trim().toLowerCase();
      if (!cidLower || deletedClanIds.has(cidLower) || isAutomatedTestClanServer(clan)) continue;
      if (clan && clan.id && Array.isArray(clan.members) && clan.members.length > 0) {
        out[id] = clan;
      }
    }
    kvSetJson("cookie_clans_v1", out);
  } catch {}
}

function persistClanBattles() {
  try {
    const list = Array.from(clanBattles.values())
      .filter((b) => b && b.id)
      .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
      .slice(0, 60);
    const out = {};
    for (const b of list) out[b.id] = b;
    kvSetJson("clan_battles_v1", out);
  } catch {}
}

function settleExpiredClanBattlesServer() {
  const now = Date.now();
  let changed = false;
  let clansChanged = false;
  for (const battle of clanBattles.values()) {
    if (!battle || battle.status !== "active") continue;
    if (!battle.endsAt || now < Number(battle.endsAt)) continue;
    battle.status = "completed";
    battle.completedAt = now;
    battle.updatedAt = now;
    const scoreA = Number(battle.challengerScore) || 0;
    const scoreB = Number(battle.defenderScore) || 0;
    const wager = Math.max(0, Number(battle.wager) || 0);
    const clanA = cookieClans.get(battle.challengerClanId);
    const clanB = cookieClans.get(battle.defenderClanId);

    if (scoreA > scoreB) {
      battle.winnerClanId = battle.challengerClanId;
      battle.winnerTag = battle.challengerTag;
      battle.winnerName = battle.challengerName;
      if (clanA) {
        clanA.bankCoins = Math.min(1e33, (Number(clanA.bankCoins) || 0) + wager * 2);
        clanA.xp = (Number(clanA.xp) || 0) + 250;
        clanA.battleWins = (Number(clanA.battleWins) || 0) + 1;
        clanA.updatedAt = now;
        clansChanged = true;
      }
      if (clanB) {
        clanB.battleLosses = (Number(clanB.battleLosses) || 0) + 1;
        clanB.updatedAt = now;
        clansChanged = true;
      }
    } else if (scoreB > scoreA) {
      battle.winnerClanId = battle.defenderClanId;
      battle.winnerTag = battle.defenderTag;
      battle.winnerName = battle.defenderName;
      if (clanB) {
        clanB.bankCoins = Math.min(1e33, (Number(clanB.bankCoins) || 0) + wager * 2);
        clanB.xp = (Number(clanB.xp) || 0) + 250;
        clanB.battleWins = (Number(clanB.battleWins) || 0) + 1;
        clanB.updatedAt = now;
        clansChanged = true;
      }
      if (clanA) {
        clanA.battleLosses = (Number(clanA.battleLosses) || 0) + 1;
        clanA.updatedAt = now;
        clansChanged = true;
      }
    } else {
      battle.winnerClanId = "tie";
      battle.winnerTag = "TIE";
      battle.winnerName = "Draw";
      if (clanA) {
        clanA.bankCoins = Math.min(1e33, (Number(clanA.bankCoins) || 0) + wager);
        clanA.xp = (Number(clanA.xp) || 0) + 50;
        clanA.updatedAt = now;
        clansChanged = true;
      }
      if (clanB) {
        clanB.bankCoins = Math.min(1e33, (Number(clanB.bankCoins) || 0) + wager);
        clanB.xp = (Number(clanB.xp) || 0) + 50;
        clanB.updatedAt = now;
        clansChanged = true;
      }
    }
    changed = true;
  }
  if (clansChanged) persistCookieClans();
  if (changed) persistClanBattles();
  return changed;
}

function recordClanBattleProgressServer(clanId, metric, delta) {
  const cleanDelta = Math.max(0, Math.floor(Number(delta) || 0));
  if (!clanId || !metric || cleanDelta <= 0) return;
  settleExpiredClanBattlesServer();
  const now = Date.now();
  let changed = false;
  for (const battle of clanBattles.values()) {
    if (!battle || battle.status !== "active" || battle.challengeType !== metric) continue;
    if (battle.endsAt && now >= Number(battle.endsAt)) continue;
    if (battle.challengerClanId === clanId) {
      battle.challengerScore = Math.min(1e33, (Number(battle.challengerScore) || 0) + cleanDelta);
      battle.updatedAt = now;
      changed = true;
    } else if (battle.defenderClanId === clanId) {
      battle.defenderScore = Math.min(1e33, (Number(battle.defenderScore) || 0) + cleanDelta);
      battle.updatedAt = now;
      changed = true;
    }
  }
  if (changed) persistClanBattles();
}

function recordUserClanBattleMetricServer(username, metric, delta) {
  const uk = String(username || "").trim().toLowerCase();
  if (!uk) return;
  for (const [, clan] of cookieClans.entries()) {
    if (
      clan &&
      Array.isArray(clan.members) &&
      clan.members.some((m) => String(m || "").trim().toLowerCase() === uk)
    ) {
      recordClanBattleProgressServer(clan.id, metric, delta);
      break;
    }
  }
}

function getClanBattlesListServer() {
  settleExpiredClanBattlesServer();
  const order = { active: 0, pending: 1, completed: 2, declined: 3, cancelled: 4 };
  return Array.from(clanBattles.values())
    .filter((b) => b && b.id && b.status !== "declined" && b.status !== "cancelled")
    .sort((a, b) => {
      const oa = order[a.status] ?? 9;
      const ob = order[b.status] ?? 9;
      if (oa !== ob) return oa - ob;
      return (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0);
    })
    .slice(0, 35);
}

function persistStudioGhostRuns() {
  try {
    const out = {};
    let count = 0;
    for (const [rk, run] of studioGhostRuns.entries()) {
      if (run && Array.isArray(run.path) && run.path.length > 1) {
        out[rk] = run;
        if (++count >= 350) break;
      }
    }
    kvSetJson("studio_ghost_runs_v1", out);
  } catch {}
}

function persistStudioGameComments() {
  try {
    const out = {};
    let gCount = 0;
    for (const [gId, list] of studioGameComments.entries()) {
      if (!gId || !Array.isArray(list) || list.length === 0) continue;
      const clean = list
        .filter((c) => c && c.id && !deletedStudioCommentIds.has(c.id))
        .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0))
        .slice(0, 100);
      if (clean.length > 0) {
        out[gId] = clean;
        if (++gCount >= 300) break;
      }
    }
    kvSetJson("studio_game_comments_v1", out);
  } catch {}
}

function hydrateCommunityFeaturesFromKvMap(kvMap) {
  if (!kvMap || typeof kvMap !== "object") return;

  const lbs = kvMap.game_leaderboards_v1;
  if (lbs && typeof lbs === "object") {
    for (const [gKey, entries] of Object.entries(lbs)) {
      if (!gKey || !Array.isArray(entries)) continue;
      if (!gameLeaderboards.has(gKey)) gameLeaderboards.set(gKey, new Map());
      const board = gameLeaderboards.get(gKey);
      for (const item of entries) {
        if (!item?.username) continue;
        const uk = String(item.username).trim().toLowerCase();
        const prev = board.get(uk);
        if (!prev || (Number(item.seconds) || 0) > (Number(prev.seconds) || 0)) {
          board.set(uk, {
            username: String(item.username).trim(),
            seconds: Math.max(0, Number(item.seconds) || 0),
            plays: Math.max(0, Number(item.plays) || 0),
            highScore: Math.max(Number(prev?.highScore) || 0, Number(item.highScore) || 0),
            lastPlayed: item.lastPlayed || new Date().toISOString(),
          });
        }
      }
    }
  }

  const revs = kvMap.game_reviews_v1;
  if (revs && typeof revs === "object") {
    for (const [gKey, list] of Object.entries(revs)) {
      if (!gKey || !Array.isArray(list)) continue;
      if (!gameReviews.has(gKey)) gameReviews.set(gKey, new Map());
      const revMap = gameReviews.get(gKey);
      for (const r of list) {
        if (!r?.username) continue;
        const uk = String(r.username).trim().toLowerCase();
        const prev = revMap.get(uk);
        if (!prev || (Number(r.updatedAt) || 0) >= (Number(prev.updatedAt) || 0)) {
          revMap.set(uk, {
            username: String(r.username).trim(),
            positive: Boolean(r.positive),
            comment: String(r.comment || "").slice(0, 180),
            createdAt: Number(r.createdAt) || Date.now(),
            updatedAt: Number(r.updatedAt) || Date.now(),
          });
        }
      }
    }
  }

  const clansObj = kvMap.cookie_clans_v1;
  if (clansObj && typeof clansObj === "object") {
    let purgedAnyTestClan = false;
    for (const [cid, clan] of Object.entries(clansObj)) {
      const cidLower = String(cid || "").trim().toLowerCase();
      if (deletedClanIds.has(cidLower) || isAutomatedTestClanServer(clan)) {
        cookieClans.delete(cid);
        cookieClans.delete(cidLower);
        purgedAnyTestClan = true;
        continue;
      }
      if (!clan || typeof clan !== "object" || !clan.id || !Array.isArray(clan.members)) continue;
      const existing = cookieClans.get(cid);
      if (!existing || (Number(clan.updatedAt) || 0) >= (Number(existing.updatedAt) || 0)) {
        cookieClans.set(cid, clan);
      }
    }
    if (purgedAnyTestClan) {
      queueMicrotask(() => {
        try {
          persistCookieClans();
        } catch {}
      });
    }
  }

  const battlesObj = kvMap.clan_battles_v1;
  if (battlesObj && typeof battlesObj === "object") {
    for (const [bid, battle] of Object.entries(battlesObj)) {
      if (!battle || typeof battle !== "object" || !battle.id) continue;
      const existing = clanBattles.get(bid);
      if (!existing || (Number(battle.updatedAt) || 0) >= (Number(existing.updatedAt) || 0)) {
        clanBattles.set(bid, battle);
      }
    }
  }

  const ghostsObj = kvMap.studio_ghost_runs_v1;
  if (ghostsObj && typeof ghostsObj === "object") {
    for (const [rk, run] of Object.entries(ghostsObj)) {
      if (!run || typeof run !== "object" || !Array.isArray(run.path)) continue;
      const existing = studioGhostRuns.get(rk);
      if (
        !existing ||
        (Number(run.durationFrames) > 0 && Number(run.durationFrames) < Number(existing.durationFrames || Infinity))
      ) {
        studioGhostRuns.set(rk, run);
      }
    }
  }

  const progObj = kvMap.studio_progress_v1;
  if (progObj && typeof progObj === "object") {
    for (const [gId, list] of Object.entries(progObj)) {
      if (!gId || !Array.isArray(list)) continue;
      if (!studioCloudProgress.has(gId)) studioCloudProgress.set(gId, new Map());
      const gm = studioCloudProgress.get(gId);
      for (const p of list) {
        if (!p?.username) continue;
        const uk = String(p.username).trim().toLowerCase();
        const prev = gm.get(uk);
        if (!prev || (Number(p.highestLevel) || 0) >= (Number(prev.highestLevel) || 0)) {
          gm.set(uk, p);
        }
      }
    }
  }

  const commentsObj = kvMap.studio_game_comments_v1;
  if (commentsObj && typeof commentsObj === "object") {
    for (const [gId, list] of Object.entries(commentsObj)) {
      if (!gId || !Array.isArray(list)) continue;
      const byId = new Map();
      for (const c of [...(studioGameComments.get(gId) || []), ...list]) {
        if (!c || !c.id || deletedStudioCommentIds.has(c.id)) continue;
        byId.set(c.id, {
          id: String(c.id),
          username: String(c.username || "player").trim(),
          text: String(c.text || "").slice(0, 320),
          createdAt: Number(c.createdAt) || Date.now(),
        });
      }
      const mergedList = Array.from(byId.values())
        .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0))
        .slice(0, 100);
      studioGameComments.set(gId, mergedList);
    }
  }
}

function getRankedClansArrayServer() {
  const list = Array.from(cookieClans.values()).filter(
    (c) => c && Array.isArray(c.members) && c.members.length > 0
  );
  list.sort((a, b) => (Number(b.xp) || 0) - (Number(a.xp) || 0) || (Number(b.bankCoins) || 0) - (Number(a.bankCoins) || 0));
  return list.map((c, idx) => ({
    ...c,
    rank: idx + 1,
    level: Math.max(1, Math.floor(Math.sqrt(Math.max(0, Number(c.xp) || 0) / 120)) + 1),
  }));
}

function findUserClanServer(usernameLower) {
  const uk = String(usernameLower || "").trim().toLowerCase();
  if (!uk) return null;
  const ranked = getRankedClansArrayServer();
  return (
    ranked.find((c) => c.members.some((m) => String(m || "").trim().toLowerCase() === uk)) || null
  );
}

function getUserClanBadgeServer(usernameLower) {
  const c = findUserClanServer(usernameLower);
  if (!c) return null;
  return {
    id: c.id,
    tag: c.tag,
    name: c.name,
    color: c.color || "#f59e0b",
    icon: c.icon || "fa-shield-halved",
    rank: c.rank,
    level: c.level,
  };
}

function getUserClanSummaryServer(usernameLower) {
  const c = findUserClanServer(usernameLower);
  if (!c) return null;
  return {
    id: c.id,
    name: c.name,
    tag: c.tag,
    description: c.description || "",
    color: c.color || "#f59e0b",
    icon: c.icon || "fa-shield-halved",
    owner: c.owner,
    officers: Array.isArray(c.officers) ? c.officers : [],
    members: c.members,
    memberXp: c.memberXp && typeof c.memberXp === "object" ? c.memberXp : {},
    isOpen: c.isOpen !== false,
    xp: Number(c.xp) || 0,
    level: c.level,
    rank: c.rank,
    bankCoins: Number(c.bankCoins) || 0,
    battleWins: Number(c.battleWins) || 0,
    battleLosses: Number(c.battleLosses) || 0,
    bankRequests: Array.isArray(c.bankRequests) ? c.bankRequests.slice(0, 25) : [],
    createdAt: c.createdAt,
  };
}

function getPublicClansListServer() {
  return getRankedClansArrayServer()
    .slice(0, 50)
    .map((c) => ({
      id: c.id,
      name: c.name,
      tag: c.tag,
      description: c.description || "",
      color: c.color || "#f59e0b",
      icon: c.icon || "fa-shield-halved",
      owner: c.owner,
      officers: Array.isArray(c.officers) ? c.officers : [],
      members: c.members,
      memberXp: c.memberXp && typeof c.memberXp === "object" ? c.memberXp : {},
      memberCount: c.members.length,
      maxMembers: 15,
      isOpen: c.isOpen !== false,
      xp: Number(c.xp) || 0,
      level: c.level,
      rank: c.rank,
      bankCoins: Number(c.bankCoins) || 0,
      battleWins: Number(c.battleWins) || 0,
      battleLosses: Number(c.battleLosses) || 0,
      createdAt: c.createdAt,
    }));
}

function awardUserClanXpServer(usernameLower, addXp) {
  const uk = String(usernameLower || "").trim().toLowerCase();
  const delta = Math.max(0, Math.floor(Number(addXp) || 0));
  if (!uk || delta <= 0) return;
  for (const [, clan] of cookieClans.entries()) {
    if (
      clan &&
      Array.isArray(clan.members) &&
      clan.members.some((m) => String(m || "").trim().toLowerCase() === uk)
    ) {
      clan.xp = (Number(clan.xp) || 0) + delta;
      clan.memberXp = clan.memberXp && typeof clan.memberXp === "object" ? clan.memberXp : {};
      clan.memberXp[uk] = (Number(clan.memberXp[uk]) || 0) + delta;
      clan.updatedAt = Date.now();
      persistCookieClans();
      recordClanBattleProgressServer(clan.id, "xp_sprint", delta);
      break;
    }
  }
}

app.get("/api/games/leaderboard", (req, res) => {
  ensureChatMetaLoaded();
  const gameKey = ((req.query.game || "") + "").trim().toLowerCase();
  if (!gameKey || isWebsiteNotGameServer(gameKey)) {
    return res.json({ success: true, game: gameKey, entries: [], activePlayers: [] });
  }
  const board = gameLeaderboards.get(gameKey);
  const entries = board
    ? Array.from(board.values()).sort((a, b) => b.seconds - a.seconds || b.plays - a.plays)
    : [];
  const activePlayers = Array.from(liveClients.values())
    .filter((c) => (c.game || "").toLowerCase() === gameKey)
    .map((c) => c.username);
  res.json({ success: true, game: gameKey, entries: entries.slice(0, 50), activePlayers });
});

app.post("/api/games/leaderboard", (req, res) => {
  ensureChatMetaLoaded();
  try {
    const { game, username, addSeconds, addPlay, score } = req.body || {};
    const gameKey = ((game || "") + "").trim().toLowerCase();
    if (!gameKey || isWebsiteNotGameServer(gameKey)) {
      return res.json({ success: true, entries: [] });
    }
    const cleanUser = ((username || "guest") + "").trim();
    const userKey = cleanUser.toLowerCase();

    if (!gameLeaderboards.has(gameKey)) {
      if (gameLeaderboards.size >= 300) {
        const oldestKey = gameLeaderboards.keys().next().value;
        if (oldestKey) gameLeaderboards.delete(oldestKey);
      }
      gameLeaderboards.set(gameKey, new Map());
    }
    const board = gameLeaderboards.get(gameKey);
    const current = board.get(userKey) || {
      username: cleanUser,
      seconds: 0,
      plays: 0,
      highScore: 0,
      lastPlayed: new Date().toISOString(),
    };
    const addedSecs = Math.max(0, Math.min(600, Number(addSeconds) || 0));
    const addedPlays = Math.max(0, Math.min(5, Number(addPlay) || 0));
    current.username = cleanUser;
    current.seconds += addedSecs;
    current.plays += addedPlays;
    if (typeof score === "number" && score > current.highScore) {
      current.highScore = score;
    }
    current.lastPlayed = new Date().toISOString();
    board.set(userKey, current);
    schedulePersistGameLeaderboards();

    // Award Clan XP automatically as clan members play games (1 XP per 6s played + 5 XP per session launch)
    if (!isTemporaryGuestName(cleanUser)) {
      const xpGain = Math.floor(addedSecs / 6) + addedPlays * 5;
      if (xpGain > 0) awardUserClanXpServer(userKey, xpGain);
    }

    const entries = Array.from(board.values()).sort(
      (a, b) => b.seconds - a.seconds || b.plays - a.plays
    );
    res.json({ success: true, entries: entries.slice(0, 50) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- Game Ratings, Reviews & Playtime Summary API ---
app.get("/api/games/reviews/summaries", (_req, res) => {
  ensureChatMetaLoaded();
  const summaries = {};
  for (const [gKey, revMap] of gameReviews.entries()) {
    if (!revMap || revMap.size === 0) continue;
    let up = 0;
    let total = 0;
    for (const r of revMap.values()) {
      total++;
      if (r.positive) up++;
    }
    if (total > 0) {
      summaries[gKey] = {
        up,
        down: total - up,
        total,
        pct: Math.round((up / total) * 100),
      };
    }
  }
  res.setHeader("Cache-Control", "public, max-age=15");
  res.json({ success: true, summaries });
});

app.get("/api/games/reviews", async (req, res) => {
  await ensureChatMetaReadyAsync();
  const gameKey = String(req.query.game || "").trim().toLowerCase();
  if (!gameKey) {
    return res.json({ success: true, game: "", up: 0, down: 0, total: 0, pct: 0, reviews: [], myReview: null });
  }
  const authUser = await getAuthenticatedCloudSyncUser(req).catch(() => null);
  const myKey = authUser ? authUser.username.toLowerCase() : "";
  const revMap = gameReviews.get(gameKey);
  const all = revMap
    ? Array.from(revMap.values()).sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
    : [];
  let up = 0;
  for (const r of all) if (r.positive) up++;
  const total = all.length;
  const board = gameLeaderboards.get(gameKey);
  const enriched = all.slice(0, 60).map((r) => {
    const uk = String(r.username || "").toLowerCase();
    const playRec = board?.get(uk);
    return {
      ...r,
      playSeconds: Number(playRec?.seconds) || 0,
      clan: getUserClanBadgeServer(uk),
    };
  });
  const myReview = myKey && revMap ? revMap.get(myKey) || null : null;
  res.json({
    success: true,
    game: gameKey,
    up,
    down: total - up,
    total,
    pct: total > 0 ? Math.round((up / total) * 100) : 0,
    reviews: enriched,
    myReview,
  });
});

app.post("/api/games/reviews", async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    if (!authUser?.username) {
      return res.status(401).json({ success: false, error: "Sign in to CloudSync to rate & review games" });
    }
    const body = req.body || {};
    const gameKey = String(body.game || "").trim().toLowerCase().slice(0, 80);
    if (!gameKey || isWebsiteNotGameServer(gameKey)) {
      return res.status(400).json({ success: false, error: "Invalid game title" });
    }
    const positive = body.positive !== false;
    const rawComment = String(body.comment || "")
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 180);

    if (rawComment) {
      const mod = await moderateTextWithOpenAI(rawComment);
      if (mod.blocked || mod.flagged) {
        return res.status(400).json({
          success: false,
          error: mod.reason || "Review comment blocked by moderation",
        });
      }
    }

    if (!gameReviews.has(gameKey)) gameReviews.set(gameKey, new Map());
    const revMap = gameReviews.get(gameKey);
    const userKey = authUser.username.toLowerCase();
    const existing = revMap.get(userKey);
    const now = Date.now();
    const record = {
      username: authUser.username,
      positive,
      comment: rawComment,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };
    revMap.set(userKey, record);
    persistGameReviews();

    if (!existing) {
      awardUserClanXpServer(userKey, 15);
    }

    const all = Array.from(revMap.values()).sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
    let up = 0;
    for (const r of all) if (r.positive) up++;
    const total = all.length;
    const board = gameLeaderboards.get(gameKey);
    res.json({
      success: true,
      up,
      down: total - up,
      total,
      pct: total > 0 ? Math.round((up / total) * 100) : 0,
      myReview: record,
      reviews: all.slice(0, 60).map((r) => {
        const uk = String(r.username || "").toLowerCase();
        return {
          ...r,
          playSeconds: Number(board?.get(uk)?.seconds) || 0,
          clan: getUserClanBadgeServer(uk),
        };
      }),
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to submit review" });
  }
});

// --- Cookie Clans (Squads, Clan Tags, Shared Bank & XP Leaderboard) ---
app.get("/api/clans", async (req, res) => {
  await ensureChatMetaReadyAsync();
  const authUser = await getAuthenticatedCloudSyncUser(req).catch(() => null);
  const myKey = authUser ? authUser.username.toLowerCase() : "";
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.json({
    success: true,
    clans: getPublicClansListServer(),
    myClan: myKey ? getUserClanSummaryServer(myKey) : null,
  });
});

app.post("/api/clans/create", async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    if (!authUser?.username) {
      return res.status(401).json({ success: false, error: "Sign in to CloudSync to create a Cookie Clan" });
    }
    const userKey = authUser.username.toLowerCase();
    if (findUserClanServer(userKey)) {
      return res.status(400).json({ success: false, error: "Leave your current clan before creating a new one" });
    }
    const body = req.body || {};
    const rawName = String(body.name || "").trim().replace(/\s+/g, " ").slice(0, 28);
    const rawTag = String(body.tag || "")
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "")
      .slice(0, 5);
    const rawDesc = String(body.description || "").trim().slice(0, 140);
    const color = /^#[0-9a-fA-F]{6}$/.test(String(body.color || "")) ? String(body.color) : "#f59e0b";
    const icon = /^fa-[a-z0-9-]+$/i.test(String(body.icon || "")) ? String(body.icon) : "fa-shield-halved";
    const isOpen = body.isOpen !== false;

    if (rawName.length < 3) {
      return res.status(400).json({ success: false, error: "Clan name must be 3-28 characters" });
    }
    if (rawTag.length < 2 || rawTag.length > 5) {
      return res.status(400).json({ success: false, error: "Clan tag must be 2-5 letters/numbers (e.g. COOK)" });
    }

    for (const c of cookieClans.values()) {
      if (!c || !Array.isArray(c.members) || c.members.length === 0) continue;
      if (String(c.tag || "").toUpperCase() === rawTag) {
        return res.status(409).json({ success: false, error: `Clan tag [${rawTag}] is already taken` });
      }
      if (String(c.name || "").toLowerCase() === rawName.toLowerCase()) {
        return res.status(409).json({ success: false, error: "A clan with that name already exists" });
      }
    }

    const mod = await moderateTextWithOpenAI(`${rawName} ${rawTag} ${rawDesc}`);
    if (mod.blocked || mod.flagged) {
      return res.status(400).json({ success: false, error: mod.reason || "Clan name/tag blocked by moderation" });
    }

    const id = `clan_${rawTag.toLowerCase()}_${Date.now().toString(36)}`;
    const now = Date.now();
    const clan = {
      id,
      name: rawName,
      tag: rawTag,
      description: rawDesc || "grinding games & climbing the cookie clan leaderboard",
      color,
      icon,
      owner: userKey,
      officers: [],
      members: [userKey],
      isOpen,
      xp: 100,
      memberXp: { [userKey]: 100 },
      bankCoins: 0,
      createdAt: now,
      updatedAt: now,
    };
    cookieClans.set(id, clan);
    persistCookieClans();
    await flushKvKeyToSqliteAndSupabaseAsync("cookie_clans_v1", Object.fromEntries(cookieClans), {
      awaitRemote: false,
    }).catch(() => {});

    broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");
    res.json({
      success: true,
      clan: getUserClanSummaryServer(userKey),
      clans: getPublicClansListServer(),
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to create clan" });
  }
});

app.post("/api/clans/join", async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    if (!authUser?.username) {
      return res.status(401).json({ success: false, error: "Sign in to CloudSync to join a clan" });
    }
    const userKey = authUser.username.toLowerCase();
    if (findUserClanServer(userKey)) {
      return res.status(400).json({ success: false, error: "You are already in a clan — leave it first" });
    }
    const clanId = String(req.body?.clanId || "").trim().toLowerCase();
    const clan = cookieClans.get(clanId);
    if (!clan || !Array.isArray(clan.members) || clan.members.length === 0) {
      return res.status(404).json({ success: false, error: "Clan not found" });
    }
    if (clan.isOpen === false) {
      return res.status(403).json({ success: false, error: "This clan is invite-only right now" });
    }
    if (clan.members.length >= 15) {
      return res.status(400).json({ success: false, error: "This clan is full (15/15 members)" });
    }
    clan.members.push(userKey);
    clan.xp = (Number(clan.xp) || 0) + 25;
    clan.updatedAt = Date.now();
    persistCookieClans();
    broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");
    res.json({
      success: true,
      clan: getUserClanSummaryServer(userKey),
      clans: getPublicClansListServer(),
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to join clan" });
  }
});

app.post("/api/clans/leave", async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    if (!authUser?.username) {
      return res.status(401).json({ success: false, error: "Unauthorized" });
    }
    const userKey = authUser.username.toLowerCase();
    let foundId = "";
    for (const [id, c] of cookieClans.entries()) {
      if (c && Array.isArray(c.members) && c.members.includes(userKey)) {
        foundId = id;
        break;
      }
    }
    if (!foundId) {
      return res.status(400).json({ success: false, error: "You are not in a clan" });
    }
    const clan = cookieClans.get(foundId);
    clan.members = clan.members.filter((m) => m !== userKey);
    if (Array.isArray(clan.officers)) {
      clan.officers = clan.officers.filter((o) => o !== userKey);
    }
    if (clan.members.length === 0) {
      cookieClans.delete(foundId);
      deletedClanIds.add(String(foundId).trim().toLowerCase());
    } else if (clan.owner === userKey) {
      clan.owner = clan.officers?.[0] || clan.members[0];
    }
    clan.updatedAt = Date.now();
    persistCookieClans();
    broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");
    res.json({
      success: true,
      myClan: null,
      clans: getPublicClansListServer(),
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to leave clan" });
  }
});

app.post("/api/clans/donate", async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    if (!authUser?.username) {
      return res.status(401).json({ success: false, error: "Sign in to CloudSync to donate to your clan" });
    }
    const userKey = authUser.username.toLowerCase();
    const amount = parseCoinAmountServer(req.body?.amount);
    if (!Number.isFinite(amount) || amount < 1) {
      return res.status(400).json({ success: false, error: "Donation must be at least 1 coin" });
    }
    let targetClan = null;
    for (const c of cookieClans.values()) {
      if (
        c &&
        Array.isArray(c.members) &&
        c.members.some((m) => String(m || "").trim().toLowerCase() === userKey)
      ) {
        targetClan = c;
        break;
      }
    }
    if (!targetClan) {
      return res.status(400).json({ success: false, error: "Join a clan first" });
    }
    targetClan.bankCoins = Math.min(1e33, (Number(targetClan.bankCoins) || 0) + amount);
    // Donating coins boosts clan XP (1 XP per 2 coins donated, capped per donation to prevent overflow)
    const bonusXp = Math.min(50000, Math.max(1, Math.floor(amount / 2)));
    targetClan.xp = (Number(targetClan.xp) || 0) + bonusXp;
    targetClan.memberXp = targetClan.memberXp || {};
    targetClan.memberXp[userKey] = (Number(targetClan.memberXp[userKey]) || 0) + bonusXp;
    targetClan.updatedAt = Date.now();
    persistCookieClans();
    recordClanBattleProgressServer(targetClan.id, "bank_rush", amount);
    recordClanBattleProgressServer(targetClan.id, "xp_sprint", bonusXp);
    broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");
    res.json({
      success: true,
      bonusXp,
      clan: getUserClanSummaryServer(userKey),
      clans: getPublicClansListServer(),
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to donate" });
  }
});

app.post("/api/clans/bank-request", async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    if (!authUser?.username) {
      return res.status(401).json({ success: false, error: "Sign in to CloudSync to request clan bank coins" });
    }
    const userKey = authUser.username.toLowerCase();
    const amount = parseCoinAmountServer(req.body?.amount);
    if (!Number.isFinite(amount) || amount < 1) {
      return res.status(400).json({ success: false, error: "Enter a valid coin amount (e.g. 500, 50k, 1t)" });
    }
    let targetClan = null;
    for (const c of cookieClans.values()) {
      if (
        c &&
        Array.isArray(c.members) &&
        c.members.some((m) => String(m || "").trim().toLowerCase() === userKey)
      ) {
        targetClan = c;
        break;
      }
    }
    if (!targetClan) {
      return res.status(400).json({ success: false, error: "Join a clan first" });
    }
    const availableBank = Math.max(0, Number(targetClan.bankCoins) || 0);
    if (amount > availableBank) {
      return res.status(400).json({
        success: false,
        error: `Clan bank only has ${availableBank.toLocaleString()} coins available`,
      });
    }
    const cleanReason = String(req.body?.reason || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80);
    if (cleanReason) {
      const mod = await moderateTextWithOpenAI(cleanReason);
      if (mod.blocked || mod.flagged) {
        return res.status(400).json({ success: false, error: mod.reason || "Reason blocked by moderation" });
      }
    }
    if (!Array.isArray(targetClan.bankRequests)) targetClan.bankRequests = [];
    const userOpenCount = targetClan.bankRequests.filter(
      (r) => String(r?.username || "").trim().toLowerCase() === userKey
    ).length;
    if (userOpenCount >= 3) {
      return res.status(400).json({
        success: false,
        error: "You already have 3 pending bank requests — wait for the clan owner to review them",
      });
    }
    const requestItem = {
      id: `cbr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      username: authUser.username,
      amount,
      reason: cleanReason,
      createdAt: Date.now(),
    };
    targetClan.bankRequests = [requestItem, ...targetClan.bankRequests].slice(0, 25);
    targetClan.updatedAt = Date.now();
    persistCookieClans();
    broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");
    res.json({
      success: true,
      request: requestItem,
      clan: getUserClanSummaryServer(userKey),
      clans: getPublicClansListServer(),
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to request clan bank coins" });
  }
});

app.post("/api/clans/manage", async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    if (!authUser?.username) {
      return res.status(401).json({ success: false, error: "Unauthorized" });
    }
    const actorKey = authUser.username.toLowerCase();
    const { action, targetUsername, isOpen, description, color, clanId, requestId } = req.body || {};
    if (action === "admin-delete") {
      if (!isUserAdminOrOwner(authUser.username)) {
        return res.status(403).json({ success: false, error: "Only site owners can delete clans" });
      }
      const targetId = String(clanId || "").trim();
      const targetIdLower = targetId.toLowerCase();
      if (!targetId) {
        return res.status(400).json({ success: false, error: "clanId required" });
      }
      cookieClans.delete(targetId);
      cookieClans.delete(targetIdLower);
      deletedClanIds.add(targetIdLower);
      persistCookieClans();
      await flushKvKeyToSqliteAndSupabaseAsync("cookie_clans_v1", Object.fromEntries(cookieClans), {
        awaitRemote: false,
      }).catch(() => {});
      broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");
      return res.json({
        success: true,
        clan: getUserClanSummaryServer(actorKey),
        clans: getPublicClansListServer(),
      });
    }
    let clan = null;
    for (const c of cookieClans.values()) {
      if (
        c &&
        Array.isArray(c.members) &&
        c.members.some((m) => String(m || "").trim().toLowerCase() === actorKey)
      ) {
        clan = c;
        break;
      }
    }
    if (!clan) {
      return res.status(404).json({ success: false, error: "You are not in a clan" });
    }
    const isOwner = String(clan.owner || "").trim().toLowerCase() === actorKey;
    const isOfficer = isOwner || (Array.isArray(clan.officers) && clan.officers.includes(actorKey));

    if (action === "deny-bank-request") {
      const rid = String(requestId || "").trim();
      if (!Array.isArray(clan.bankRequests)) clan.bankRequests = [];
      const reqItem = clan.bankRequests.find((r) => r && r.id === rid);
      if (!reqItem) {
        return res.status(404).json({ success: false, error: "Bank request not found" });
      }
      const isRequester = String(reqItem.username || "").trim().toLowerCase() === actorKey;
      if (!isOwner && !isRequester) {
        return res.status(403).json({ success: false, error: "Only the clan owner or requester can remove this request" });
      }
      clan.bankRequests = clan.bankRequests.filter((r) => r && r.id !== rid);
      clan.updatedAt = Date.now();
      persistCookieClans();
      broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");
      return res.json({
        success: true,
        clan: getUserClanSummaryServer(actorKey),
        clans: getPublicClansListServer(),
      });
    }

    if (action === "approve-bank-request") {
      if (!isOwner) {
        return res.status(403).json({ success: false, error: "Only the clan owner can approve bank payouts" });
      }
      const rid = String(requestId || "").trim();
      if (!Array.isArray(clan.bankRequests)) clan.bankRequests = [];
      const reqItem = clan.bankRequests.find((r) => r && r.id === rid);
      if (!reqItem) {
        return res.status(404).json({ success: false, error: "Bank request not found" });
      }
      const payout = parseCoinAmountServer(reqItem.amount);
      const bankAvail = Math.max(0, Number(clan.bankCoins) || 0);
      if (payout < 1 || payout > bankAvail) {
        return res.status(400).json({
          success: false,
          error: "Not enough coins left in the clan bank for this request",
        });
      }
      clan.bankCoins = Math.max(0, bankAvail - payout);
      clan.bankRequests = clan.bankRequests.filter((r) => r && r.id !== rid);
      clan.updatedAt = Date.now();
      persistCookieClans();
      deliverCoinGrant({
        username: reqItem.username,
        amount: payout,
        from: authUser.username,
        reason: `[${clan.tag}] clan bank payout${reqItem.reason ? `: ${reqItem.reason}` : ""}`,
      });
      broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");
      return res.json({
        success: true,
        deliveredAmount: payout,
        recipient: reqItem.username,
        clan: getUserClanSummaryServer(actorKey),
        clans: getPublicClansListServer(),
      });
    }

    if (!isOfficer) {
      return res.status(403).json({ success: false, error: "Only clan leaders & officers can manage the clan" });
    }
    if (action === "kick") {
      const tk = String(targetUsername || "").trim().toLowerCase();
      if (!tk || tk === clan.owner || (!isOwner && clan.officers?.includes(tk))) {
        return res.status(403).json({ success: false, error: "Cannot kick that member" });
      }
      clan.members = clan.members.filter((m) => m !== tk);
      clan.officers = (clan.officers || []).filter((o) => o !== tk);
    } else if (action === "toggle-open") {
      clan.isOpen = Boolean(isOpen);
    } else if (action === "update-info") {
      if (typeof description === "string") {
        const cleanDesc = description.trim().slice(0, 140);
        const mod = await moderateTextWithOpenAI(cleanDesc);
        if (mod.blocked || mod.flagged) {
          return res.status(400).json({ success: false, error: mod.reason || "Description blocked" });
        }
        clan.description = cleanDesc;
      }
      if (typeof color === "string" && /^#[0-9a-fA-F]{6}$/.test(color)) {
        clan.color = color;
      }
      if (typeof req.body?.icon === "string" && /^fa-[a-z0-9-]+$/i.test(req.body.icon)) {
        clan.icon = req.body.icon;
      }
    }
    clan.updatedAt = Date.now();
    persistCookieClans();
    broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");
    res.json({
      success: true,
      clan: getUserClanSummaryServer(actorKey),
      clans: getPublicClansListServer(),
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to update clan" });
  }
});

// --- Clan Battles (Timed Head-to-Head Clan Challenges) ---
const VALID_CLAN_BATTLE_TYPES = new Set(["xp_sprint", "bank_rush", "chat_activity"]);
const VALID_CLAN_BATTLE_DURATIONS = new Set([15, 60, 360, 1440]);

app.get("/api/clans/battles", async (_req, res) => {
  await ensureChatMetaReadyAsync();
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.json({
    success: true,
    battles: getClanBattlesListServer(),
  });
});

app.post("/api/clans/battles/create", async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    if (!authUser?.username) {
      return res.status(401).json({ success: false, error: "Sign in to CloudSync to challenge another clan" });
    }
    const actorKey = authUser.username.toLowerCase();
    let myClanObj = null;
    for (const c of cookieClans.values()) {
      if (c && Array.isArray(c.members) && c.members.some((m) => String(m || "").trim().toLowerCase() === actorKey)) {
        myClanObj = c;
        break;
      }
    }
    if (!myClanObj) {
      return res.status(400).json({ success: false, error: "Join a clan first" });
    }
    const isLeader =
      String(myClanObj.owner || "").trim().toLowerCase() === actorKey ||
      (Array.isArray(myClanObj.officers) && myClanObj.officers.includes(actorKey));
    if (!isLeader) {
      return res.status(403).json({ success: false, error: "Only clan leaders & officers can send battle challenges" });
    }

    const targetId = String(req.body?.targetClanId || "").trim();
    const targetClanObj = cookieClans.get(targetId) || cookieClans.get(targetId.toLowerCase()) || null;
    if (!targetClanObj || !Array.isArray(targetClanObj.members) || targetClanObj.members.length === 0) {
      return res.status(404).json({ success: false, error: "Target clan not found" });
    }
    if (targetClanObj.id === myClanObj.id) {
      return res.status(400).json({ success: false, error: "You cannot battle your own clan" });
    }

    const challengeType = String(req.body?.challengeType || "xp_sprint").trim().toLowerCase();
    if (!VALID_CLAN_BATTLE_TYPES.has(challengeType)) {
      return res.status(400).json({ success: false, error: "Invalid challenge type" });
    }
    const durationMinutes = Number(req.body?.durationMinutes) || 60;
    if (!VALID_CLAN_BATTLE_DURATIONS.has(durationMinutes)) {
      return res.status(400).json({ success: false, error: "Duration must be 15m, 1h, 6h, or 24h" });
    }
    const wager = req.body?.wager ? parseCoinAmountServer(req.body.wager) : 0;
    if (wager > (Number(myClanObj.bankCoins) || 0)) {
      return res.status(400).json({
        success: false,
        error: "Your clan bank does not have enough coins for that wager",
      });
    }

    settleExpiredClanBattlesServer();
    for (const existing of clanBattles.values()) {
      if (!existing || (existing.status !== "active" && existing.status !== "pending")) continue;
      const samePair =
        (existing.challengerClanId === myClanObj.id && existing.defenderClanId === targetClanObj.id) ||
        (existing.challengerClanId === targetClanObj.id && existing.defenderClanId === myClanObj.id);
      if (samePair) {
        return res.status(409).json({
          success: false,
          error: "There is already an active or pending battle between these two clans",
        });
      }
    }

    const now = Date.now();
    const battle = {
      id: `cbat_${now}_${Math.random().toString(36).slice(2, 7)}`,
      status: "pending",
      challengeType,
      durationMinutes,
      wager,
      challengerClanId: myClanObj.id,
      challengerTag: myClanObj.tag,
      challengerName: myClanObj.name,
      challengerColor: myClanObj.color || "#f59e0b",
      challengerScore: 0,
      defenderClanId: targetClanObj.id,
      defenderTag: targetClanObj.tag,
      defenderName: targetClanObj.name,
      defenderColor: targetClanObj.color || "#3b82f6",
      defenderScore: 0,
      createdBy: authUser.username,
      createdAt: now,
      startedAt: 0,
      endsAt: 0,
      updatedAt: now,
    };
    clanBattles.set(battle.id, battle);
    persistClanBattles();
    res.json({
      success: true,
      battle,
      battles: getClanBattlesListServer(),
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to send clan challenge" });
  }
});

app.post("/api/clans/battles/respond", async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    if (!authUser?.username) {
      return res.status(401).json({ success: false, error: "Unauthorized" });
    }
    const actorKey = authUser.username.toLowerCase();
    const battleId = String(req.body?.battleId || "").trim();
    const action = String(req.body?.action || "").trim().toLowerCase();
    const battle = clanBattles.get(battleId);
    if (!battle) {
      return res.status(404).json({ success: false, error: "Battle challenge not found" });
    }
    if (battle.status !== "pending") {
      return res.status(400).json({ success: false, error: "This challenge is no longer pending" });
    }
    const challengerClan = cookieClans.get(battle.challengerClanId);
    const defenderClan = cookieClans.get(battle.defenderClanId);
    const isChallengerLeader = Boolean(
      challengerClan &&
        (String(challengerClan.owner || "").trim().toLowerCase() === actorKey ||
          (Array.isArray(challengerClan.officers) && challengerClan.officers.includes(actorKey)))
    );
    const isDefenderLeader = Boolean(
      defenderClan &&
        (String(defenderClan.owner || "").trim().toLowerCase() === actorKey ||
          (Array.isArray(defenderClan.officers) && defenderClan.officers.includes(actorKey)))
    );

    const now = Date.now();
    if (action === "cancel") {
      if (!isChallengerLeader) {
        return res.status(403).json({ success: false, error: "Only the challenging clan leader can cancel" });
      }
      battle.status = "cancelled";
      battle.updatedAt = now;
      persistClanBattles();
      return res.json({ success: true, battles: getClanBattlesListServer() });
    }

    if (action === "decline") {
      if (!isDefenderLeader) {
        return res.status(403).json({ success: false, error: "Only the challenged clan leader can decline" });
      }
      battle.status = "declined";
      battle.updatedAt = now;
      persistClanBattles();
      return res.json({ success: true, battles: getClanBattlesListServer() });
    }

    if (action === "accept") {
      if (!isDefenderLeader) {
        return res.status(403).json({ success: false, error: "Only the challenged clan leader can accept" });
      }
      if (!challengerClan || !defenderClan) {
        return res.status(404).json({ success: false, error: "One of the clans no longer exists" });
      }
      const wager = Math.max(0, Number(battle.wager) || 0);
      if (wager > 0) {
        if ((Number(challengerClan.bankCoins) || 0) < wager) {
          return res.status(400).json({
            success: false,
            error: `[${challengerClan.tag}] no longer has enough coins in their clan bank for this wager`,
          });
        }
        if ((Number(defenderClan.bankCoins) || 0) < wager) {
          return res.status(400).json({
            success: false,
            error: "Your clan bank does not have enough coins to match this wager",
          });
        }
        challengerClan.bankCoins = Math.max(0, (Number(challengerClan.bankCoins) || 0) - wager);
        defenderClan.bankCoins = Math.max(0, (Number(defenderClan.bankCoins) || 0) - wager);
        challengerClan.updatedAt = now;
        defenderClan.updatedAt = now;
        persistCookieClans();
      }
      battle.status = "active";
      battle.startedAt = now;
      battle.endsAt = now + (Number(battle.durationMinutes) || 60) * 60 * 1000;
      battle.challengerScore = 0;
      battle.defenderScore = 0;
      battle.updatedAt = now;
      persistClanBattles();
      broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");
      return res.json({
        success: true,
        battle,
        clan: getUserClanSummaryServer(actorKey),
        clans: getPublicClansListServer(),
        battles: getClanBattlesListServer(),
      });
    }

    return res.status(400).json({ success: false, error: "Invalid action" });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to respond to battle" });
  }
});

// --- Studio World Record Ghost Runs API ---
app.get("/api/studio/ghost", (req, res) => {
  ensureChatMetaLoaded();
  const gameId = String(req.query.gameId || "").trim();
  const levelIdx = Math.max(0, Math.floor(Number(req.query.level) || 0));
  if (!gameId) {
    return res.json({ success: true, ghost: null });
  }
  const ghost = studioGhostRuns.get(`${gameId}:${levelIdx}`) || null;
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.json({ success: true, ghost });
});

app.post("/api/studio/ghost", async (req, res) => {
  ensureChatMetaLoaded();
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req).catch(() => null);
    const body = req.body || {};
    const gameId = String(body.gameId || "").trim().slice(0, 80);
    const levelIndex = Math.max(0, Math.min(50, Math.floor(Number(body.levelIndex) || 0)));
    const durationFrames = Math.floor(Number(body.durationFrames) || 0);
    const rawPath = Array.isArray(body.path) ? body.path : [];
    const username = (authUser?.username || String(body.username || "guest")).trim().slice(0, 32);

    if (!gameId || durationFrames < 15 || rawPath.length < 2) {
      return res.status(400).json({ success: false, error: "Invalid ghost run data" });
    }

    const key = `${gameId}:${levelIndex}`;
    const existing = studioGhostRuns.get(key);
    if (existing && Number(existing.durationFrames) > 0 && durationFrames >= Number(existing.durationFrames)) {
      return res.json({ success: true, newRecord: false, ghost: existing });
    }

    const cleanPath = rawPath.slice(0, 900).map((pt) => [
      Math.round(Number(pt?.[0]) || 0),
      Math.round(Number(pt?.[1]) || 0),
      Number(pt?.[2]) === -1 ? -1 : 1,
    ]);

    const record = {
      gameId,
      levelIndex,
      username,
      durationFrames,
      score: Math.max(0, Math.floor(Number(body.score) || 0)),
      path: cleanPath,
      updatedAt: Date.now(),
    };
    studioGhostRuns.set(key, record);
    persistStudioGhostRuns();

    if (authUser?.username) {
      awardUserClanXpServer(authUser.username.toLowerCase(), 35);
    }

    res.json({ success: true, newRecord: true, ghost: record });
  } catch (err) {
    res.status(500).json({ success: false, error: err?.message || "Failed to save ghost run" });
  }
});

// --- Universal CloudSync Game Save Vault API (Per-Game Cross-Chromebook Save Sync) ---
app.get("/api/games/cloud-save", async (req, res) => {
  const user = await getAuthenticatedCloudSyncUser(req);
  if (!user) {
    return res.status(401).json({ success: false, error: "Sign in to CloudSync to load cloud game saves" });
  }
  const gameKey = String(req.query.game || "").trim().toLowerCase().slice(0, 80);
  try {
    const row = await dbGetSyncPayload(user.id, user.username);
    let parsed = {};
    if (row?.payload_json) {
      try {
        parsed = JSON.parse(String(row.payload_json));
      } catch {}
    }
    const vaults = parsed?.gameSaveVaults && typeof parsed.gameSaveVaults === "object" ? parsed.gameSaveVaults : {};
    if (!gameKey) {
      const index = Object.entries(vaults).map(([k, v]) => ({
        game: k,
        updatedAt: v?.updatedAt || "",
        keyCount: Object.keys(v?.localStorage || {}).length,
        idbCount: Object.keys(v?.indexedDB || {}).length,
      }));
      return res.json({ success: true, saves: index });
    }
    return res.json({
      success: true,
      game: gameKey,
      save: vaults[gameKey] || null,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err?.message || "Failed to read game save" });
  }
});

app.post("/api/games/cloud-save", async (req, res) => {
  const user = await getAuthenticatedCloudSyncUser(req);
  if (!user) {
    return res.status(401).json({ success: false, error: "Sign in to CloudSync to save game progress to the cloud" });
  }
  try {
    const { game, save } = req.body || {};
    const gameKey = String(game || "").trim().toLowerCase().slice(0, 80);
    if (!gameKey || !save || typeof save !== "object") {
      return res.status(400).json({ success: false, error: "Missing game or save snapshot" });
    }
    const existingRow = await dbGetSyncPayload(user.id, user.username);
    let baseObj = { localStorage: {}, indexedDB: {}, gameSaveVaults: {} };
    if (existingRow?.payload_json) {
      try {
        baseObj = JSON.parse(String(existingRow.payload_json));
      } catch {}
    }
    baseObj.gameSaveVaults =
      baseObj.gameSaveVaults && typeof baseObj.gameSaveVaults === "object" ? baseObj.gameSaveVaults : {};

    const updatedAt = new Date().toISOString();
    baseObj.gameSaveVaults[gameKey] = {
      game: gameKey,
      updatedAt,
      originKey: String(save.originKey || "").slice(0, 180),
      localStorage: save.localStorage && typeof save.localStorage === "object" ? save.localStorage : {},
      indexedDB: save.indexedDB && typeof save.indexedDB === "object" ? save.indexedDB : {},
    };
    // Cap total per-game vaults to 40 most recent so payload stays lean
    const vaultKeys = Object.keys(baseObj.gameSaveVaults);
    if (vaultKeys.length > 40) {
      vaultKeys
        .sort(
          (a, b) =>
            Date.parse(baseObj.gameSaveVaults[a]?.updatedAt || "") -
            Date.parse(baseObj.gameSaveVaults[b]?.updatedAt || "")
        )
        .slice(0, vaultKeys.length - 40)
        .forEach((oldK) => delete baseObj.gameSaveVaults[oldK]);
    }

    await dbUpsertSyncPayload(user.id, JSON.stringify(baseObj), updatedAt, user.username);
    return res.json({
      success: true,
      game: gameKey,
      updatedAt,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err?.message || "Failed to upload game save" });
  }
});

// --- Cookie Coins Shop: One-Time Targeted User Troll API ---
app.post("/api/shop/troll", async (req, res) => {
  try {
    const { trollEventId, targetClientId, targetUsername, action, data, sender } = req.body || {};
    if (!action || (!targetClientId && !targetUsername)) {
      return res.status(400).json({ success: false, error: "Missing target user or troll action" });
    }
    if (action === "tts" && data?.text) {
      const mod = await moderateTextWithOpenAI(data.text);
      if (mod.blocked) {
        return res.status(400).json({
          success: false,
          error: mod.reason || "TTS message blocked by moderation",
        });
      }
    }

    const authUser = await getAuthenticatedCloudSyncUser(req);
    const payload = {
      type: "admin-chaos",
      trollEventId,
      action,
      data: {
        ...(data || {}),
        trollEventId,
        fromShopUser: authUser ? authUser.username : (sender || "Someone"),
      },
      timestamp: Date.now(),
    };

    const normTarget = (targetUsername || "").trim().toLowerCase();
    const cloudUser = targetUsername ? await getCloudSyncUserAsync(targetUsername) : null;
    let delivered = 0;
    const matchedClients = [];
    for (const [id, client] of liveClients.entries()) {
      const matchId = targetClientId && id === targetClientId;
      const clientNorm = (client.username || "").trim().toLowerCase();
      const matchUser = normTarget && clientNorm === normTarget;
      if (matchId || matchUser) {
        matchedClients.push({ id, client, matchId });
      }
    }
    if (matchedClients.length > 0) {
      matchedClients.sort((a, b) => {
        if (a.matchId !== b.matchId) return a.matchId ? -1 : 1;
        return (b.client.lastSeen || 0) - (a.client.lastSeen || 0);
      });
      for (const entry of matchedClients) {
        try {
          entry.client.res.write(`data: ${JSON.stringify(payload)}\n\n`);
          delivered++;
          break;
        } catch {}
      }
    }

    res.json({
      success: true,
      delivered,
      userExists: Boolean(cloudUser) || delivered > 0,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- Cookie Master ($2/mo Subscription) & Stripe Managed Payments Integration ---
const STRIPE_SECRET_KEY = (process.env.STRIPE_SECRET_KEY || "").trim();
const STRIPE_PRICE_ID = (process.env.STRIPE_PRICE_ID || "").trim();
const STRIPE_PRODUCT_ID = (process.env.STRIPE_PRODUCT_ID || "").trim();
const STRIPE_WEBHOOK_SECRET = (process.env.STRIPE_WEBHOOK_SECRET || "").trim();
const STRIPE_API_VERSION = (process.env.STRIPE_API_VERSION || "").trim();
const STRIPE_TIER_NAME = (process.env.STRIPE_TIER_NAME || "").trim();
const STRIPE_PORTAL_URL = (
  process.env.STRIPE_PORTAL_URL ||
  process.env.STRIPE_BILLING_URL ||
  ""
).trim();
const STRIPE_CHECKOUT_URL = (() => {
  const raw = (
    process.env.STRIPE_PAYMENT_LINK_URL ||
    process.env.STRIPE_CHECKOUT_URL ||
    ""
  ).trim();
  if (!raw) return "";
  try {
    const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw.replace(/^\/+/, "")}`;
    return new URL(withScheme).toString();
  } catch {
    return raw;
  }
})();
const STRIPE_TEST_MODE =
  STRIPE_SECRET_KEY.startsWith("sk_test_") ||
  String(process.env.STRIPE_TEST_MODE || "").trim().toLowerCase() !== "false";
const STRIPE_SUB_DURATION_MS = 33 * 24 * 60 * 60 * 1000; // 31 days + 2 day renewal grace
const STRIPE_RENEWAL_GRACE_MS = 2 * 24 * 60 * 60 * 1000;
const STRIPE_SUBS_FILE = path.resolve(
  process.env.COOKIE_MASTER_SUBS_PATH || path.join(__dirname, "data", "stripe-subscriptions.json"),
);
const STRIPE_KV_KEY = "stripe_subscriptions_v1";
const STRIPE_INACTIVE_STATUSES = new Set([
  "canceled",
  "expired",
  "unpaid",
  "refunded",
  "disputed",
  "paused",
  "incomplete",
  "incomplete_expired",
]);

let stripeSubscriptionsCache = null;
let supabaseHasStripeTable = null;

function getSafeRequestOrigin(req) {
  const protoRaw = String(req.get("x-forwarded-proto") || req.protocol || "https")
    .split(",")[0]
    .trim()
    .toLowerCase();
  const proto = protoRaw === "http" ? "http" : "https";
  const host = String(req.get("x-forwarded-host") || req.get("host") || "").split(",")[0].trim();
  if (!host) return "";
  try {
    const u = new URL(`${proto}://${host}`);
    return u.origin;
  } catch {
    return "";
  }
}

function loadStripeSubscriptions() {
  if (Array.isArray(stripeSubscriptionsCache)) return stripeSubscriptionsCache;
  const byId = new Map();
  const mergeList = (arr) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      if (!item || typeof item !== "object") continue;
      const id = String(item.subscriptionId || item.checkoutSessionId || item.transactionId || "").trim();
      if (!id) continue;
      byId.set(id.toLowerCase(), { ...byId.get(id.toLowerCase()), ...item, subscriptionId: id });
    }
  };
  for (const key of [STRIPE_KV_KEY, "lemonsqueezy_subscriptions_v1"]) {
    try {
      const kvArr = kvGetJson(key, null);
      mergeList(kvArr);
    } catch (e) {
      console.warn("Stripe KV load warning:", e?.message);
    }
  }
  try {
    if (fs.existsSync(STRIPE_SUBS_FILE)) {
      mergeList(JSON.parse(fs.readFileSync(STRIPE_SUBS_FILE, "utf-8")));
    }
  } catch (e) {
    console.warn("Stripe subscriptions load warning:", e?.message);
  }
  stripeSubscriptionsCache = Array.from(byId.values());
  return stripeSubscriptionsCache;
}

function getActiveCookieMasterUsersList() {
  const now = Date.now();
  const seen = new Set();
  const out = [];
  try {
    const subs = loadStripeSubscriptions();
    for (const s of subs) {
      if (!isStripeRecordActive(s, now)) continue;
      for (const candidate of [s.claimedUsernameLower, s.customUsernameLower, s.userNameLower]) {
        const clean = String(candidate || "").trim().toLowerCase();
        if (clean && !seen.has(clean)) {
          seen.add(clean);
          out.push(clean);
        }
      }
    }
  } catch {}
  return out;
}

function saveStripeSubscriptions(list) {
  stripeSubscriptionsCache = list;
  try {
    kvSetJson(STRIPE_KV_KEY, list);
  } catch (e) {
    console.warn("Stripe KV save warning:", e?.message);
  }
  try {
    const dir = path.dirname(STRIPE_SUBS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(STRIPE_SUBS_FILE, JSON.stringify(list, null, 2), "utf-8");
  } catch (e) {
    console.warn("Stripe subscriptions file save warning:", e?.message);
  }
}

function extractPossibleUsername(text) {
  const clean = String(text || "").trim();
  if (!clean) return "";
  const atMatch = clean.match(/@([a-zA-Z0-9_.-]{2,32})/);
  if (atMatch?.[1]) return atMatch[1].toLowerCase();
  const singleWord = clean.match(/^([a-zA-Z0-9_.-]{2,32})$/);
  return singleWord?.[1] ? singleWord[1].toLowerCase() : "";
}

function isStripeRecordActive(r, now = Date.now()) {
  if (!r || typeof r !== "object") return false;
  const status = String(r.status || "active").trim().toLowerCase();
  if (STRIPE_INACTIVE_STATUSES.has(status)) return false;
  const exp = typeof r.expiresAt === "number" ? r.expiresAt : Date.parse(r.expires_at || "") || 0;
  return exp > now;
}

function computeStripeSubExpiresAt(subObj, now = Date.now()) {
  const status = String(subObj?.status || "active").trim().toLowerCase();
  if (STRIPE_INACTIVE_STATUSES.has(status)) {
    return now;
  }
  const firstItem = Array.isArray(subObj?.items?.data) ? subObj.items.data[0] : null;
  const periodEndSec = Number(subObj?.current_period_end || firstItem?.current_period_end || 0);
  const trialEndSec = Number(subObj?.trial_end || 0);
  const cancelAtSec = Number(subObj?.cancel_at || 0);
  const periodEndMs = periodEndSec > 0 ? periodEndSec * 1000 : 0;
  const trialEndMs = trialEndSec > 0 ? trialEndSec * 1000 : 0;
  const cancelAtMs = cancelAtSec > 0 ? cancelAtSec * 1000 : 0;

  if (subObj?.cancel_at_period_end) {
    const endTarget = Math.max(periodEndMs, cancelAtMs, trialEndMs);
    return endTarget > now ? endTarget : now + STRIPE_SUB_DURATION_MS;
  }

  const target = Math.max(
    periodEndMs ? periodEndMs + STRIPE_RENEWAL_GRACE_MS : 0,
    trialEndMs ? trialEndMs + STRIPE_RENEWAL_GRACE_MS : 0,
  );
  return target > now ? target : now + STRIPE_SUB_DURATION_MS;
}

function matchesStripeProductFilters({ priceId = "", productId = "" } = {}) {
  const cleanPrice = String(priceId || "").trim();
  const cleanProduct = String(productId || "").trim();
  if (STRIPE_PRICE_ID && cleanPrice && cleanPrice !== STRIPE_PRICE_ID) {
    return false;
  }
  if (STRIPE_PRODUCT_ID && cleanProduct && cleanProduct !== STRIPE_PRODUCT_ID) {
    return false;
  }
  return true;
}

async function persistStripeSubscriptionRecord(record) {
  const list = loadStripeSubscriptions();
  const subKey = String(record.subscriptionId || "").toLowerCase();
  const sessKey = String(record.checkoutSessionId || "").toLowerCase();
  const idx = list.findIndex((r) => {
    const existingSub = String(r.subscriptionId || "").toLowerCase();
    const existingSess = String(r.checkoutSessionId || "").toLowerCase();
    if (subKey && existingSub === subKey) return true;
    if (sessKey && existingSess === sessKey && existingSub.startsWith("cs_")) return true;
    return false;
  });
  const existing = idx >= 0 ? list[idx] : {};
  const merged = {
    ...existing,
    ...record,
    checkoutSessionId: record.checkoutSessionId || existing.checkoutSessionId || "",
    invoiceId: record.invoiceId || existing.invoiceId || "",
    customerId: record.customerId || existing.customerId || "",
    emailLower: record.emailLower || existing.emailLower || "",
    userNameLower: record.userNameLower || existing.userNameLower || "",
    customUsernameLower: record.customUsernameLower || existing.customUsernameLower || "",
    claimedUsernameLower: record.claimedUsernameLower || existing.claimedUsernameLower || "",
    customerPortalUrl: record.customerPortalUrl || existing.customerPortalUrl || "",
    priceId: record.priceId || existing.priceId || "",
    productId: record.productId || existing.productId || "",
    managedPayments:
      record.managedPayments !== undefined
        ? Boolean(record.managedPayments)
        : existing.managedPayments ?? true,
    cancelledAt:
      record.cancelledAt !== undefined ? record.cancelledAt : existing.cancelledAt ?? null,
  };
  if (idx >= 0) {
    list[idx] = merged;
  } else {
    list.push(merged);
  }
  saveStripeSubscriptions(list);
  stripeSubscriptionLookupCache.clear();
  try {
    broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");
  } catch {}

  if (USE_SUPABASE_CLOUDSYNC && supabaseHasStripeTable !== false) {
    try {
      await aivenDb.query(
        `INSERT INTO public.stripe_subscriptions (
          subscription_id, checkout_session_id, invoice_id, customer_id,
          email_lower, user_name_lower, custom_username_lower, claimed_username_lower,
          price_id, product_id, tier_name, status, managed_payments,
          customer_portal_url, amount, verified_at, expires_at, cancelled_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
        ON CONFLICT (subscription_id) DO UPDATE SET
          checkout_session_id = EXCLUDED.checkout_session_id,
          invoice_id = EXCLUDED.invoice_id,
          customer_id = EXCLUDED.customer_id,
          email_lower = EXCLUDED.email_lower,
          user_name_lower = EXCLUDED.user_name_lower,
          custom_username_lower = EXCLUDED.custom_username_lower,
          claimed_username_lower = EXCLUDED.claimed_username_lower,
          price_id = EXCLUDED.price_id,
          product_id = EXCLUDED.product_id,
          tier_name = EXCLUDED.tier_name,
          status = EXCLUDED.status,
          managed_payments = EXCLUDED.managed_payments,
          customer_portal_url = EXCLUDED.customer_portal_url,
          amount = EXCLUDED.amount,
          verified_at = EXCLUDED.verified_at,
          expires_at = EXCLUDED.expires_at,
          cancelled_at = EXCLUDED.cancelled_at`,
        [
          merged.subscriptionId,
          merged.checkoutSessionId || "",
          merged.invoiceId || "",
          merged.customerId || "",
          merged.emailLower || "",
          merged.userNameLower || "",
          merged.customUsernameLower || "",
          merged.claimedUsernameLower || "",
          merged.priceId || "",
          merged.productId || "",
          merged.tierName || "Cookie Master",
          merged.status || "active",
          Boolean(merged.managedPayments),
          merged.customerPortalUrl || "",
          Number(merged.amount) || 2,
          new Date(merged.verifiedAt || Date.now()).toISOString(),
          new Date(merged.expiresAt || Date.now()).toISOString(),
          merged.cancelledAt ? new Date(merged.cancelledAt).toISOString() : null,
        ],
      );
      supabaseHasStripeTable = true;
    } catch (e) {
      if (e?.code === "42P01") {
        supabaseHasStripeTable = false;
      } else {
        console.warn("Aiven stripe_subscriptions upsert error:", e?.message);
      }
    }
  }
  return merged;
}

function hydrateStripeRow(match, now = Date.now()) {
  return {
    subscriptionId: String(match.subscription_id),
    checkoutSessionId: String(match.checkout_session_id || ""),
    invoiceId: String(match.invoice_id || ""),
    customerId: String(match.customer_id || ""),
    emailLower: String(match.email_lower || ""),
    userNameLower: String(match.user_name_lower || ""),
    customUsernameLower: String(match.custom_username_lower || ""),
    claimedUsernameLower: String(match.claimed_username_lower || ""),
    priceId: String(match.price_id || ""),
    productId: String(match.product_id || ""),
    tierName: String(match.tier_name || "Cookie Master"),
    status: String(match.status || "active"),
    managedPayments: match.managed_payments !== false,
    customerPortalUrl: String(match.customer_portal_url || ""),
    amount: Number(match.amount) || 2,
    verifiedAt: Date.parse(match.verified_at) || now,
    expiresAt: Date.parse(match.expires_at) || now + STRIPE_SUB_DURATION_MS,
    cancelledAt: match.cancelled_at ? Date.parse(match.cancelled_at) || null : null,
  };
}

async function findActiveStripeSubscription({ query = "", username = "" }) {
  const qLower = String(query || "").trim().toLowerCase();
  const userLower = String(username || "").trim().toLowerCase();
  const now = Date.now();

  const matchesRecord = (r) => {
    if (!isStripeRecordActive(r, now)) return false;
    const subId = String(r.subscriptionId || r.subscription_id || "").toLowerCase();
    const sessId = String(r.checkoutSessionId || r.checkout_session_id || "").toLowerCase();
    const cusId = String(r.customerId || r.customer_id || "").toLowerCase();
    const em = String(r.emailLower || r.email_lower || "").toLowerCase();
    const customUser = String(r.customUsernameLower || r.custom_username_lower || "").toLowerCase();
    const nameUser = String(r.userNameLower || r.user_name_lower || "").toLowerCase();
    const claimedUser = String(r.claimedUsernameLower || r.claimed_username_lower || "").toLowerCase();

    if (qLower && (subId === qLower || sessId === qLower || cusId === qLower || em === qLower)) {
      return true;
    }
    if (
      userLower &&
      (claimedUser === userLower || customUser === userLower || nameUser === userLower)
    ) {
      return true;
    }
    return false;
  };

  const stripeCacheKey = `${qLower}|${userLower}`;
  if (qLower || userLower) {
    const cachedSub = stripeSubscriptionLookupCache.get(stripeCacheKey);
    if (cachedSub !== undefined) {
      return cachedSub && isStripeRecordActive(cachedSub, now) ? cachedSub : null;
    }
  }

  if (USE_SUPABASE_CLOUDSYNC && supabaseHasStripeTable !== false && (qLower || userLower)) {
    try {
      const clauses = [];
      const params = [];
      if (qLower) {
        params.push(qLower);
        const idx = params.length;
        clauses.push(
          `LOWER(subscription_id) = $${idx}`,
          `LOWER(checkout_session_id) = $${idx}`,
          `LOWER(customer_id) = $${idx}`,
          `email_lower = $${idx}`,
        );
      }
      if (userLower) {
        params.push(userLower);
        const idx = params.length;
        clauses.push(
          `claimed_username_lower = $${idx}`,
          `custom_username_lower = $${idx}`,
          `user_name_lower = $${idx}`,
        );
      }
      const res = await aivenDb.query(
        `SELECT subscription_id, checkout_session_id, invoice_id, customer_id, email_lower, user_name_lower, custom_username_lower, claimed_username_lower, price_id, product_id, tier_name, status, managed_payments, customer_portal_url, amount, verified_at, expires_at, cancelled_at FROM public.stripe_subscriptions WHERE ${clauses.join(" OR ")} ORDER BY expires_at DESC LIMIT 8`,
        params,
      );
      supabaseHasStripeTable = true;
      const match = (res.rows || []).find(matchesRecord);
      const hydrated = match ? hydrateStripeRow(match, now) : null;
      stripeSubscriptionLookupCache.set(stripeCacheKey, hydrated);
      if (hydrated) return hydrated;
    } catch (e) {
      if (e?.code === "42P01") {
        supabaseHasStripeTable = false;
      }
    }
  }

  const localMatches = loadStripeSubscriptions()
    .filter(matchesRecord)
    .sort((a, b) => (b.expiresAt || 0) - (a.expiresAt || 0));
  const foundLocal = localMatches[0] || null;
  if (qLower || userLower) {
    stripeSubscriptionLookupCache.set(stripeCacheKey, foundLocal);
  }
  return foundLocal;
}

async function callStripeApi(apiPath, { method = "GET", params = null, stripeVersion = STRIPE_API_VERSION } = {}) {
  if (!STRIPE_SECRET_KEY) return { ok: false, status: 503, data: null, error: "STRIPE_SECRET_KEY not set" };
  try {
    const headers = {
      Authorization: `Bearer ${STRIPE_SECRET_KEY}`,
    };
    if (stripeVersion) {
      headers["Stripe-Version"] = stripeVersion;
    }
    const init = { method, headers };
    if (params && method !== "GET" && method !== "HEAD") {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      init.body = params instanceof URLSearchParams ? params.toString() : new URLSearchParams(params).toString();
    }
    const res = await fetch(`https://api.stripe.com/v1${apiPath}`, init);
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        data,
        error: data?.error?.message || `Stripe API error (${res.status})`,
      };
    }
    return { ok: true, status: res.status, data, error: "" };
  } catch (e) {
    return { ok: false, status: 500, data: null, error: e?.message || "Stripe API request failed" };
  }
}

async function createStripeManagedCheckoutSession({ origin, username = "" }) {
  if (!STRIPE_SECRET_KEY || !STRIPE_PRICE_ID || !origin) {
    return {
      ok: false,
      error: "Stripe Checkout requires STRIPE_SECRET_KEY and STRIPE_PRICE_ID.",
    };
  }

  const buildParams = (withManagedPayments) => {
    const p = new URLSearchParams();
    p.set("mode", "subscription");
    p.set("line_items[0][price]", STRIPE_PRICE_ID);
    p.set("line_items[0][quantity]", "1");
    p.set("success_url", `${origin}/?cookie_master=success&session_id={CHECKOUT_SESSION_ID}`);
    p.set("cancel_url", `${origin}/?cookie_master=cancelled`);
    if (withManagedPayments) {
      p.set("managed_payments[enabled]", "true");
    }
    const cleanUser = String(username || "").trim();
    if (cleanUser && cleanUser !== "guest") {
      p.set("client_reference_id", cleanUser);
      p.set("metadata[username]", cleanUser);
      p.set("subscription_data[metadata][username]", cleanUser);
    }
    return p;
  };

  let result = await callStripeApi("/checkout/sessions", {
    method: "POST",
    params: buildParams(true),
  });

  // If account's default API version predates managed_payments, retry with a version that supports it
  if (
    !result.ok &&
    !STRIPE_API_VERSION &&
    /managed_payments|unknown parameter/i.test(result.error || "")
  ) {
    result = await callStripeApi("/checkout/sessions", {
      method: "POST",
      params: buildParams(true),
      stripeVersion: "2026-04-22.dahlia",
    });
  }

  if (!result.ok || !result.data?.url) {
    return {
      ok: false,
      error: result.error || "Failed to create Stripe Managed Payments Checkout Session.",
    };
  }

  return {
    ok: true,
    checkoutUrl: String(result.data.url),
    sessionId: String(result.data.id || ""),
  };
}

async function resolveStripeCustomerDetails(customerRef) {
  if (!customerRef) return { customerId: "", emailLower: "", userNameLower: "" };
  if (typeof customerRef === "object") {
    return {
      customerId: String(customerRef.id || "").trim(),
      emailLower: String(customerRef.email || "").trim().toLowerCase(),
      userNameLower: String(customerRef.name || "").trim().toLowerCase(),
    };
  }
  const customerId = String(customerRef).trim();
  if (!customerId || !STRIPE_SECRET_KEY) {
    return { customerId, emailLower: "", userNameLower: "" };
  }
  const res = await callStripeApi(`/customers/${encodeURIComponent(customerId)}`);
  if (!res.ok || !res.data || res.data.deleted) {
    return { customerId, emailLower: "", userNameLower: "" };
  }
  return {
    customerId,
    emailLower: String(res.data.email || "").trim().toLowerCase(),
    userNameLower: String(res.data.name || "").trim().toLowerCase(),
  };
}

async function upsertStripeSubscriptionFromApiObj(subObj, extra = {}) {
  if (!subObj || typeof subObj !== "object") return null;
  const subId = String(subObj.id || extra.subscriptionId || "").trim();
  if (!subId) return null;

  const firstItem = Array.isArray(subObj.items?.data) ? subObj.items.data[0] : null;
  const priceObj = firstItem?.price || subObj.plan || {};
  const priceId = String(priceObj?.id || extra.priceId || "").trim();
  const productId = String(
    typeof priceObj?.product === "object" ? priceObj.product?.id : priceObj?.product || extra.productId || "",
  ).trim();
  if (!matchesStripeProductFilters({ priceId, productId })) return null;

  const custInfo = await resolveStripeCustomerDetails(subObj.customer);
  const meta = subObj.metadata && typeof subObj.metadata === "object" ? subObj.metadata : {};
  const customUser = extractPossibleUsername(
    extra.customUsername || meta.username || meta.user || meta.cloudsync_username || "",
  );
  const claimedLower = extra.claimedUsername
    ? String(extra.claimedUsername).trim().toLowerCase()
    : "";

  const now = Date.now();
  const rawStatus = String(subObj.status || "active").trim().toLowerCase();
  const normalizedStatus = subObj.cancel_at_period_end && rawStatus === "active" ? "cancelled" : rawStatus;
  const expiresAt = computeStripeSubExpiresAt(subObj, now);
  const unitCents = Number(priceObj?.unit_amount || 0);

  const record = await persistStripeSubscriptionRecord({
    subscriptionId: subId,
    checkoutSessionId: extra.checkoutSessionId || "",
    invoiceId:
      typeof subObj.latest_invoice === "string"
        ? subObj.latest_invoice
        : String(subObj.latest_invoice?.id || extra.invoiceId || ""),
    customerId: custInfo.customerId || extra.customerId || "",
    emailLower: (extra.emailLower || custInfo.emailLower || "").trim().toLowerCase(),
    userNameLower: (extra.userNameLower || custInfo.userNameLower || "").trim().toLowerCase(),
    customUsernameLower: customUser || claimedLower,
    claimedUsernameLower: claimedLower || customUser,
    priceId,
    productId,
    tierName: String(
      priceObj?.nickname || STRIPE_TIER_NAME || "Cookie Master",
    ),
    status: normalizedStatus,
    managedPayments: Boolean(subObj?.managed_payments?.enabled ?? extra.managedPayments ?? true),
    amount: Number(extra.amount) || (unitCents > 0 ? Number((unitCents / 100).toFixed(2)) : 2),
    verifiedAt: now,
    expiresAt,
    cancelledAt: subObj.canceled_at
      ? subObj.canceled_at * 1000
      : subObj.cancel_at_period_end
        ? now
        : null,
  });

  return isStripeRecordActive(record, now) ? record : null;
}

async function upsertStripeCheckoutSessionObj(sessionObj, extra = {}) {
  if (!sessionObj || typeof sessionObj !== "object") return null;
  const paidOrComplete =
    sessionObj.payment_status === "paid" ||
    sessionObj.payment_status === "no_payment_required" ||
    sessionObj.status === "complete";
  if (!paidOrComplete) return null;

  const sessionId = String(sessionObj.id || "").trim();
  const customUser = extractPossibleUsername(
    sessionObj.client_reference_id ||
      sessionObj.metadata?.username ||
      sessionObj.metadata?.user ||
      extra.claimUsername ||
      "",
  );
  const emailLower = String(
    sessionObj.customer_details?.email || sessionObj.customer_email || "",
  )
    .trim()
    .toLowerCase();
  const userNameLower = String(sessionObj.customer_details?.name || "").trim().toLowerCase();
  const amountTotal = Number(sessionObj.amount_total || 0);
  const amount = amountTotal > 0 ? Number((amountTotal / 100).toFixed(2)) : 2;
  const managedPayments = Boolean(sessionObj?.managed_payments?.enabled ?? true);

  if (sessionObj.subscription) {
    if (typeof sessionObj.subscription === "object") {
      return await upsertStripeSubscriptionFromApiObj(sessionObj.subscription, {
        checkoutSessionId: sessionId,
        customUsername: customUser,
        claimedUsername: extra.claimUsername || customUser,
        emailLower,
        userNameLower,
        amount,
        managedPayments,
      });
    }
    if (STRIPE_SECRET_KEY) {
      const subRes = await callStripeApi(
        `/subscriptions/${encodeURIComponent(String(sessionObj.subscription))}?expand[]=items.data.price&expand[]=customer`,
      );
      if (subRes.ok && subRes.data) {
        return await upsertStripeSubscriptionFromApiObj(subRes.data, {
          checkoutSessionId: sessionId,
          customUsername: customUser,
          claimedUsername: extra.claimUsername || customUser,
          emailLower,
          userNameLower,
          amount,
          managedPayments,
        });
      }
    }
  }

  const now = Date.now();
  const subId = sessionObj.subscription
    ? String(sessionObj.subscription)
    : sessionId;
  if (!subId) return null;

  const record = await persistStripeSubscriptionRecord({
    subscriptionId: subId,
    checkoutSessionId: sessionId,
    invoiceId: typeof sessionObj.invoice === "string" ? sessionObj.invoice : "",
    customerId: typeof sessionObj.customer === "string" ? sessionObj.customer : String(sessionObj.customer?.id || ""),
    emailLower,
    userNameLower,
    customUsernameLower: customUser,
    claimedUsernameLower: (extra.claimUsername || customUser || "").toLowerCase(),
    priceId: STRIPE_PRICE_ID,
    productId: STRIPE_PRODUCT_ID,
    tierName: STRIPE_TIER_NAME || "Cookie Master",
    status: "active",
    managedPayments,
    amount,
    verifiedAt: now,
    expiresAt: now + STRIPE_SUB_DURATION_MS,
    cancelledAt: null,
  });
  return isStripeRecordActive(record, now) ? record : null;
}

async function lookupStripeSubscriptionRemote({ query = "", claimUsername = "" }) {
  const clean = String(query || "").trim();
  if (!clean || !STRIPE_SECRET_KEY) return null;

  if (clean.startsWith("cs_")) {
    const res = await callStripeApi(
      `/checkout/sessions/${encodeURIComponent(clean)}?expand[]=subscription&expand[]=customer`,
    );
    if (res.ok && res.data) {
      return await upsertStripeCheckoutSessionObj(res.data, { claimUsername });
    }
    return null;
  }

  if (clean.startsWith("sub_")) {
    const res = await callStripeApi(
      `/subscriptions/${encodeURIComponent(clean)}?expand[]=items.data.price&expand[]=customer`,
    );
    if (res.ok && res.data) {
      return await upsertStripeSubscriptionFromApiObj(res.data, {
        claimedUsername: claimUsername,
      });
    }
    return null;
  }

  if (clean.startsWith("cus_")) {
    const subsRes = await callStripeApi(
      `/subscriptions?customer=${encodeURIComponent(clean)}&status=all&limit=10&expand[]=data.items.data.price`,
    );
    const rows = Array.isArray(subsRes.data?.data) ? subsRes.data.data : [];
    for (const row of rows) {
      const saved = await upsertStripeSubscriptionFromApiObj(row, {
        claimedUsername: claimUsername,
      });
      if (saved) return saved;
    }
    return null;
  }

  if (clean.includes("@")) {
    const custRes = await callStripeApi(
      `/customers?email=${encodeURIComponent(clean.toLowerCase())}&limit=5`,
    );
    const customers = Array.isArray(custRes.data?.data) ? custRes.data.data : [];
    for (const c of customers) {
      const subsRes = await callStripeApi(
        `/subscriptions?customer=${encodeURIComponent(c.id)}&status=all&limit=10&expand[]=data.items.data.price`,
      );
      const rows = Array.isArray(subsRes.data?.data) ? subsRes.data.data : [];
      for (const row of rows) {
        const saved = await upsertStripeSubscriptionFromApiObj(row, {
          claimedUsername: claimUsername,
          emailLower: c.email || clean,
          userNameLower: c.name || "",
        });
        if (saved) return saved;
      }
    }
  }

  return null;
}

function isValidStripeSignature(req) {
  if (!STRIPE_WEBHOOK_SECRET) return false;
  const sigHeader = String(req.get("Stripe-Signature") || "").trim();
  if (!sigHeader) return false;

  let timestamp = "";
  const v1Signatures = [];
  for (const part of sigHeader.split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k === "t") timestamp = v;
    else if (k === "v1" && /^[0-9a-f]{64}$/i.test(v)) v1Signatures.push(v.toLowerCase());
  }
  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum) || tsNum <= 0 || v1Signatures.length === 0) return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - tsNum) > 300) return false;

  const rawBuf = Buffer.isBuffer(req.rawBody)
    ? req.rawBody
    : Buffer.from(typeof req.body === "string" ? req.body : JSON.stringify(req.body || {}), "utf8");
  const signedPayload = Buffer.concat([Buffer.from(`${timestamp}.`, "utf8"), rawBuf]);
  const expectedDigest = crypto
    .createHmac("sha256", STRIPE_WEBHOOK_SECRET)
    .update(signedPayload)
    .digest();

  return v1Signatures.some((sigHex) => {
    const incomingDigest = Buffer.from(sigHex, "hex");
    return (
      expectedDigest.length === incomingDigest.length &&
      crypto.timingSafeEqual(expectedDigest, incomingDigest)
    );
  });
}

app.get("/api/cookie-master/config", async (_req, res) => {
  await ensureChatMetaReadyAsync();
  res.setHeader("Cache-Control", "no-store, max-age=0");
  const supportsSessionCheckout = Boolean(STRIPE_SECRET_KEY && STRIPE_PRICE_ID);
  const econ = getEconomyConfig();
  res.json({
    configured: supportsSessionCheckout || Boolean(STRIPE_CHECKOUT_URL),
    provider: "stripe_managed_payments",
    supportsSessionCheckout,
    checkoutUrl: STRIPE_CHECKOUT_URL,
    billingUrl: STRIPE_PORTAL_URL,
    hasWebhookVerification: Boolean(STRIPE_WEBHOOK_SECRET),
    hasApiKey: Boolean(STRIPE_SECRET_KEY),
    testMode: STRIPE_TEST_MODE,
    priceMonthly: econ.cookieMaster.priceMonthly,
    dailyCoins: econ.cookieMaster.dailyCoins,
    coinPrice: econ.cookieMaster.coinPrice,
    durationDays: econ.cookieMaster.durationDays,
    tierName: STRIPE_TIER_NAME || "Cookie Master",
  });
});

app.get("/api/cookie-master/checkout", async (req, res) => {
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    const origin = getSafeRequestOrigin(req);
    if (STRIPE_SECRET_KEY && STRIPE_PRICE_ID && origin) {
      const session = await createStripeManagedCheckoutSession({
        origin,
        username: authUser?.username || "",
      });
      if (session.ok && session.checkoutUrl) {
        return res.redirect(303, session.checkoutUrl);
      }
      return res
        .status(502)
        .type("text/plain")
        .send(session.error || "Could not start Stripe Managed Payments checkout.");
    }

    if (STRIPE_CHECKOUT_URL) {
      const u = new URL(STRIPE_CHECKOUT_URL);
      if (authUser?.username) {
        u.searchParams.set("client_reference_id", authUser.username);
      }
      return res.redirect(303, u.toString());
    }

    return res
      .status(503)
      .type("text/plain")
      .send("Stripe Managed Payments is not configured yet (set STRIPE_SECRET_KEY & STRIPE_PRICE_ID or STRIPE_PAYMENT_LINK_URL).");
  } catch (err) {
    return res
      .status(500)
      .type("text/plain")
      .send(err?.message || "Failed to start Stripe checkout.");
  }
});

app.post("/api/cookie-master/checkout", async (req, res) => {
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    const origin = getSafeRequestOrigin(req);
    if (STRIPE_SECRET_KEY && STRIPE_PRICE_ID && origin) {
      const session = await createStripeManagedCheckoutSession({
        origin,
        username: authUser?.username || "",
      });
      if (session.ok && session.checkoutUrl) {
        return res.json({
          success: true,
          checkoutUrl: session.checkoutUrl,
          sessionId: session.sessionId,
        });
      }
      return res.status(502).json({
        success: false,
        error: session.error || "Failed to create Stripe Managed Payments checkout session.",
      });
    }

    if (STRIPE_CHECKOUT_URL) {
      const u = new URL(STRIPE_CHECKOUT_URL);
      if (authUser?.username) {
        u.searchParams.set("client_reference_id", authUser.username);
      }
      return res.json({ success: true, checkoutUrl: u.toString(), sessionId: "" });
    }

    return res.status(503).json({
      success: false,
      error: "Set STRIPE_SECRET_KEY and STRIPE_PRICE_ID (or STRIPE_PAYMENT_LINK_URL) on the server.",
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      error: err?.message || "Failed to create Stripe checkout session.",
    });
  }
});

async function handleStripeWebhook(req, res) {
  try {
    if (!STRIPE_WEBHOOK_SECRET) {
      return res.status(503).send("STRIPE_WEBHOOK_SECRET not configured");
    }
    if (!isValidStripeSignature(req)) {
      return res.status(401).send("Unauthorized: Invalid Stripe-Signature");
    }

    const payload =
      req.body && typeof req.body === "object"
        ? req.body
        : Buffer.isBuffer(req.rawBody)
          ? JSON.parse(req.rawBody.toString("utf8"))
          : null;
    if (!payload || typeof payload !== "object" || !payload.type || !payload.data?.object) {
      return res.status(400).send("Invalid Stripe webhook payload");
    }

    const eventType = String(payload.type || "").trim();
    const obj = payload.data.object || {};
    const now = Date.now();

    if (
      eventType === "checkout.session.completed" ||
      eventType === "checkout.session.async_payment_succeeded"
    ) {
      await upsertStripeCheckoutSessionObj(obj);
      return res.status(200).send(`Recorded Stripe ${eventType}`);
    }

    if (eventType === "checkout.session.async_payment_failed") {
      const subId = obj.subscription ? String(obj.subscription) : String(obj.id || "");
      if (subId) {
        const existing = loadStripeSubscriptions().find(
          (r) => String(r.subscriptionId || "") === subId,
        );
        if (existing) {
          await persistStripeSubscriptionRecord({
            ...existing,
            status: "past_due",
            expiresAt: Math.min(existing.expiresAt || now, now + STRIPE_RENEWAL_GRACE_MS),
          });
        }
      }
      return res.status(200).send(`Processed Stripe ${eventType}`);
    }

    if (
      eventType === "customer.subscription.created" ||
      eventType === "customer.subscription.updated" ||
      eventType === "customer.subscription.deleted" ||
      eventType === "customer.subscription.paused" ||
      eventType === "customer.subscription.resumed"
    ) {
      await upsertStripeSubscriptionFromApiObj(obj);
      return res.status(200).send(`Recorded Stripe ${eventType}`);
    }

    if (
      eventType === "invoice.paid" ||
      eventType === "invoice.payment_succeeded" ||
      eventType === "invoice.payment_failed"
    ) {
      const subRef =
        obj.subscription ||
        obj.parent?.subscription_details?.subscription ||
        "";
      const subId = typeof subRef === "string" ? subRef : String(subRef?.id || "");
      const isPaid = eventType !== "invoice.payment_failed";
      if (subId && STRIPE_SECRET_KEY) {
        const subRes = await callStripeApi(
          `/subscriptions/${encodeURIComponent(subId)}?expand[]=items.data.price&expand[]=customer`,
        );
        if (subRes.ok && subRes.data) {
          await upsertStripeSubscriptionFromApiObj(subRes.data, {
            invoiceId: String(obj.id || ""),
          });
          return res.status(200).send(`Synced Stripe ${eventType}`);
        }
      }
      if (subId) {
        const existing = loadStripeSubscriptions().find(
          (r) => String(r.subscriptionId || "") === subId,
        );
        const amountCents = Number(obj.amount_paid ?? obj.amount_due ?? 0);
        const custId = typeof obj.customer === "string" ? obj.customer : String(obj.customer?.id || "");
        await persistStripeSubscriptionRecord({
          ...(existing || {}),
          subscriptionId: subId,
          invoiceId: String(obj.id || existing?.invoiceId || ""),
          customerId: custId || existing?.customerId || "",
          emailLower: String(obj.customer_email || existing?.emailLower || "").trim().toLowerCase(),
          userNameLower: String(obj.customer_name || existing?.userNameLower || "").trim().toLowerCase(),
          tierName: existing?.tierName || STRIPE_TIER_NAME || "Cookie Master",
          status: isPaid ? "active" : "past_due",
          amount: amountCents > 0 ? Number((amountCents / 100).toFixed(2)) : existing?.amount || 2,
          verifiedAt: now,
          expiresAt: isPaid
            ? now + STRIPE_SUB_DURATION_MS
            : Math.max(existing?.expiresAt || 0, now + STRIPE_RENEWAL_GRACE_MS),
        });
      }
      return res.status(200).send(`Recorded Stripe ${eventType}`);
    }

    if (eventType === "charge.refunded" || eventType === "charge.dispute.created") {
      const custId = typeof obj.customer === "string" ? obj.customer : String(obj.customer?.id || "");
      const invId = typeof obj.invoice === "string" ? obj.invoice : String(obj.invoice?.id || "");
      const statusLabel = eventType === "charge.dispute.created" ? "disputed" : "refunded";
      for (const rec of loadStripeSubscriptions()) {
        if (
          (custId && String(rec.customerId || "") === custId) ||
          (invId && String(rec.invoiceId || "") === invId)
        ) {
          await persistStripeSubscriptionRecord({
            ...rec,
            status: statusLabel,
            expiresAt: now,
          });
        }
      }
      return res.status(200).send(`Processed Stripe ${eventType}`);
    }

    return res.status(200).send(`Ignored Stripe event: ${eventType || "unknown"}`);
  } catch (err) {
    console.error("Stripe webhook error:", err);
    return res.status(500).send("Webhook processing error");
  }
}

app.post("/api/stripe/webhook", handleStripeWebhook);
app.post("/api/cookie-master/webhook", handleStripeWebhook);

app.get("/api/cookie-master/status", async (req, res) => {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    const tx = String(req.query?.tx || req.query?.session_id || "").trim();
    let match = await findActiveStripeSubscription({
      query: tx,
      username: authUser?.username || "",
    });
    if (!match && tx) {
      match = await lookupStripeSubscriptionRemote({
        query: tx,
        claimUsername: authUser?.username || "",
      });
    }
    if (!match) {
      return res.json({ success: true, active: false });
    }
    return res.json({
      success: true,
      active: true,
      subscriptionId: match.subscriptionId,
      transactionId: match.subscriptionId,
      checkoutSessionId: match.checkoutSessionId || "",
      customerId: match.customerId || "",
      email: match.emailLower || "",
      tierName: match.tierName || "Cookie Master",
      status: match.status || "active",
      managedPayments: match.managedPayments !== false,
      expiresAt: match.expiresAt,
      cancelledAt: match.cancelledAt ? new Date(match.cancelledAt).toISOString() : null,
      canManageBilling: Boolean(
        STRIPE_PORTAL_URL ||
          match.customerPortalUrl ||
          (STRIPE_SECRET_KEY && String(match.customerId || "").startsWith("cus_")),
      ),
    });
  } catch (err) {
    return res.status(500).json({ success: false, active: false, error: err?.message });
  }
});

app.post("/api/cookie-master/buy-with-coins", async (req, res) => {
  await ensureChatMetaReadyAsync();
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    const rateKey = authUser?.username ? authUser.username.toLowerCase() : String(req.ip || "anon");
    const prevBuyAt = buyMasterLastAt.get(rateKey) || 0;
    if (Date.now() - prevBuyAt < 5000) {
      return res.status(429).json({ success: false, error: "Please wait a moment before purchasing again" });
    }
    buyMasterLastAt.set(rateKey, Date.now());
    const now = Date.now();
    const econ = getEconomyConfig();
    const durationDays = Math.max(1, econ.cookieMaster.durationDays || 30);
    const coinCost = Math.max(0, econ.cookieMaster.coinPrice ?? 5000);
    const DURATION_MS = durationDays * 24 * 60 * 60 * 1000;
    const subId = `coins_cm_${now}_${Math.random().toString(36).slice(2, 8)}`;

    if (authUser?.username) {
      const userLower = authUser.username.toLowerCase();
      const existing = await findActiveStripeSubscription({ username: authUser.username }).catch(() => null);
      const baseExpiry = existing && existing.expiresAt > now ? existing.expiresAt : now;
      const nextExpiresAt = baseExpiry + DURATION_MS;

      await persistStripeSubscriptionRecord({
        subscriptionId: subId,
        checkoutSessionId: subId,
        invoiceId: subId,
        customerId: `coins_${userLower}`,
        emailLower: "",
        userNameLower: userLower,
        customUsernameLower: userLower,
        claimedUsernameLower: userLower,
        priceId: `coins_${coinCost}_${durationDays}d`,
        productId: "cookie_master_coins",
        tierName: "Cookie Master (Coins)",
        status: "active",
        managedPayments: false,
        customerPortalUrl: "",
        amount: coinCost,
        verifiedAt: now,
        expiresAt: nextExpiresAt,
        cancelledAt: null,
      });

      return res.json({
        success: true,
        active: true,
        subscriptionId: subId,
        expiresAt: nextExpiresAt,
        durationDays,
        coinPrice: coinCost,
      });
    }

    return res.json({
      success: true,
      active: true,
      subscriptionId: subId,
      expiresAt: now + DURATION_MS,
      durationDays,
      coinPrice: coinCost,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err?.message || "Failed to activate Cookie Master" });
  }
});

app.post("/api/cookie-master/verify", async (req, res) => {
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    const query = String(
      req.body?.emailOrCode ||
        req.body?.sessionId ||
        req.body?.subscriptionId ||
        "",
    ).trim();
    if (!query && !authUser?.username) {
      return res.status(400).json({
        success: false,
        active: false,
        error: "Enter your Stripe billing email, Subscription ID (sub_...), or Checkout Session ID (cs_...), or sign in to CloudSync.",
      });
    }

    let match = await findActiveStripeSubscription({
      query,
      username: authUser?.username || "",
    });
    if (!match && query) {
      match = await lookupStripeSubscriptionRemote({
        query,
        claimUsername: authUser?.username || "",
      });
    }

    if (!match) {
      if (!STRIPE_WEBHOOK_SECRET && !STRIPE_SECRET_KEY) {
        return res.status(503).json({
          success: false,
          active: false,
          error: "Server is missing STRIPE_WEBHOOK_SECRET / STRIPE_SECRET_KEY.",
        });
      }
      return res.status(404).json({
        success: false,
        active: false,
        error:
          "No active Stripe Managed Payments Cookie Master subscription found yet. Complete checkout and wait a moment for confirmation.",
      });
    }

    if (authUser?.username && match.subscriptionId) {
      await persistStripeSubscriptionRecord({
        ...match,
        claimedUsernameLower: authUser.username.toLowerCase(),
      }).catch(() => {});
    }

    return res.json({
      success: true,
      active: true,
      subscriptionId: match.subscriptionId,
      transactionId: match.subscriptionId,
      checkoutSessionId: match.checkoutSessionId || "",
      customerId: match.customerId || "",
      email: match.emailLower || "",
      tierName: match.tierName || "Cookie Master",
      status: match.status || "active",
      managedPayments: match.managedPayments !== false,
      expiresAt: match.expiresAt,
      cancelledAt: match.cancelledAt ? new Date(match.cancelledAt).toISOString() : null,
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      active: false,
      error: err?.message || "Failed to verify Stripe Managed Payments membership.",
    });
  }
});

app.post("/api/cookie-master/portal", async (req, res) => {
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req);
    const subHint = String(req.body?.subscriptionId || req.body?.tx || "").trim();
    const match = await findActiveStripeSubscription({
      query: subHint,
      username: authUser?.username || "",
    });

    const callerOwnsRecord =
      Boolean(match) &&
      (!match.claimedUsernameLower ||
        (authUser?.username && authUser.username.toLowerCase() === match.claimedUsernameLower));

    let portalUrl = STRIPE_PORTAL_URL;
    if (callerOwnsRecord && match) {
      if (STRIPE_SECRET_KEY && String(match.customerId || "").startsWith("cus_")) {
        const origin = getSafeRequestOrigin(req);
        const portalParams = new URLSearchParams();
        portalParams.set("customer", match.customerId);
        if (origin) portalParams.set("return_url", `${origin}/`);
        const portalRes = await callStripeApi("/billing_portal/sessions", {
          method: "POST",
          params: portalParams,
        });
        const freshUrl = String(portalRes.data?.url || "").trim();
        if (portalRes.ok && freshUrl.startsWith("https://")) {
          portalUrl = freshUrl;
        }
      } else if (match.customerPortalUrl && String(match.customerPortalUrl).startsWith("https://")) {
        portalUrl = match.customerPortalUrl;
      }
    }

    if (!portalUrl) {
      return res.status(404).json({
        success: false,
        error: "Stripe Customer Portal is not configured yet (set STRIPE_SECRET_KEY or STRIPE_PORTAL_URL).",
      });
    }

    return res.json({ success: true, portalUrl });
  } catch (err) {
    return res.status(500).json({
      success: false,
      error: err?.message || "Failed to get Stripe Customer Portal link.",
    });
  }
});

function getBuiltModuleEntryPath() {
  if (NODE_ENV !== "production") return null;
  try {
    const html = fs.readFileSync(path.join(srcPath, "index.html"), "utf-8");
    const m = html.match(
      /<script\s+[^>]*type=["']module["'][^>]*\ssrc=["']([^"']+)["'][^>]*>/i,
    );
    return m?.[1] || null;
  } catch {
    return null;
  }
}

const builtModuleEntryPath = getBuiltModuleEntryPath();
const EARLY_HINTS_LINKS = [
  "</assets/fonts/Lexend-Regular.woff2>; rel=preload; as=font; crossorigin",
  ...(NODE_ENV === "development"
    ? ["</assets/scripts/entry.jsx>; rel=modulepreload"]
    : builtModuleEntryPath
      ? [`<${builtModuleEntryPath}>; rel=modulepreload`]
      : []),
  "<https://fonts.googleapis.com>; rel=preconnect",
  "<https://fonts.gstatic.com>; rel=preconnect; crossorigin",
];
const LINK_HEADER = EARLY_HINTS_LINKS.join(", ");

const MONETAG_HEAD_SCRIPT_RE = /<script[^>]*src=["']https:\/\/quge5\.com\/88\/tag\.min\.js["'][^>]*><\/script>\s*/i;

// School filter / URL categorizer / headless crawler detector -> serves clean MathPath educational decoy (ed.html)
const BLOCKER_CRAWLER_UA_RE =
  /(goguardian|lightspeed|securly|linewize|blocksi|gaggle|bark|fortiguard|fortinet|zscaler|cisco|umbrella|paloalto|netsweeper|iboss|contentkeeper|smoothwall|symantec|bluecoat|aristotle|hapara|lanschool|relay|deledao|securus|sophos|barracuda|mcafee|webroot|checkpoint|brightcloud|forcepoint|websense|sonicwall|watchguard|meraki|comodo|trendmicro|kaspersky|bitdefender|avast|eset|talos|cyren|cloudflare-radar|headlesschrome|headless|puppeteer|playwright|phantomjs|selenium|webdriver|curl\/|wget\/|python-|aiohttp|httpx|go-http-client|axios\/|node-fetch|okhttp|java\/|scrapy|googlebot|bingbot|yandex|baiduspider|duckduckbot|applebot|gptbot|claudebot|anthropic|perplexity|facebookexternalhit|discordbot|slackbot|twitterbot|whatsapp|telegrambot|linkpreview|embedly|bytespider|ahrefsbot|semrushbot|petalbot|mj12bot|dotbot|urlscan|virustotal|censys|shodan|netcraft|checkhost|uptime|pingdom|datadog)/i;

function sendDecoyHtml(res, statusCode = 200) {
  res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive, nosnippet, noimageindex");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  const decoyPath = path.join(srcPath, "ed.html");
  const decoyBuf = cachedRead(decoyPath);
  if (decoyBuf) return res.status(statusCode).send(decoyBuf);
  return res.status(statusCode).sendFile(decoyPath);
}

function isBlockerOrCrawlerRequest(req) {
  const ua = String(req.headers["user-agent"] || "");
  if (!ua || ua.length < 12) return true;
  if (BLOCKER_CRAWLER_UA_RE.test(ua)) return true;
  // Real interactive browsers always send Accept-Language and Mozilla/5.0
  const acceptLang = String(req.headers["accept-language"] || "");
  if (!acceptLang && !/Mozilla\/5\.0/i.test(ua)) return true;
  return false;
}

app.get(["/", "/index.html"], async (req, res) => {
  res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive, nosnippet, noimageindex");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cache-Control", "no-store, max-age=0");

  // Serve clean MathPath educational decoy to filter crawlers & URL categorizers (zero proxy scripts/metadata)
  if (isBlockerOrCrawlerRequest(req)) {
    return sendDecoyHtml(res, 200);
  }

  const fp = path.join(srcPath, "index.html");
  if (typeof res.writeEarlyHints === "function") {
    res.writeEarlyHints({ link: EARLY_HINTS_LINKS });
  }
  res.setHeader("Link", LINK_HEADER);
  const rawCookie = String(req.headers.cookie || "");
  let stripMonetag = /(?:^|;\s*)sunshine_ad_free=1(?:;|$)/.test(rawCookie);
  if (!stripMonetag) {
    try {
      const cfg = await ensureAdsConfigLoaded();
      const reqIp = normalizeAdsIp(getClientIpSimple(req, req.socket));
      if (cfg && (cfg.globalEnabled === false || (reqIp && cfg.disabledIps.includes(reqIp)))) {
        stripMonetag = true;
      }
    } catch {}
  }
  if (vite) {
    try {
      let html = fs.readFileSync(fp, "utf-8");
      if (stripMonetag) html = html.replace(MONETAG_HEAD_SCRIPT_RE, "");
      html = await vite.transformIndexHtml(req.originalUrl || "/", html);
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      return res.status(200).end(html);
    } catch (err) {
      console.error("vite transform error:", err.message);
      return res.sendFile(fp);
    }
  }
  if (CACHING_ENABLED) {
    const buf = cachedRead(fp);
    if (buf) {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      if (stripMonetag) {
        return res.send(buf.toString("utf-8").replace(MONETAG_HEAD_SCRIPT_RE, ""));
      }
      return res.send(buf);
    }
  }
  if (stripMonetag) {
    try {
      const html = fs.readFileSync(fp, "utf-8").replace(MONETAG_HEAD_SCRIPT_RE, "");
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      return res.status(200).send(html);
    } catch {}
  }
  res.sendFile(fp);
});

const cachedTermsHtml = renderStandaloneLegalHtml("terms");
const cachedPrivacyHtml = renderStandaloneLegalHtml("privacy");

app.get(["/terms", "/terms-of-service"], (req, res) => {
  res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive, nosnippet, noimageindex");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (isBlockerOrCrawlerRequest(req)) return sendDecoyHtml(res, 200);
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=300");
  res.send(cachedTermsHtml);
});

app.get(["/privacy", "/privacy-policy"], (req, res) => {
  res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive, nosnippet, noimageindex");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (isBlockerOrCrawlerRequest(req)) return sendDecoyHtml(res, 200);
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=300");
  res.send(cachedPrivacyHtml);
});

// =========================================================================
// The Oxium Network (Multi-Site Auth, Sync, Import & Promo Links)
// =========================================================================

function getOxiumRequestOrigin(req) {
  const xfProto = String(req.headers["x-forwarded-proto"] || "")
    .split(",")[0]
    .trim();
  const proto = xfProto || req.protocol || "https";
  const host = String(req.headers["x-forwarded-host"] || req.get("host") || "").trim();
  return host ? `${proto}://${host}` : "https://operationcookie.com";
}

function getOxiumPartnersMap() {
  const raw = kvGetJson(OXIUM_PARTNERS_KV_KEY, {});
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
}

function getOxiumSyncMap() {
  const raw = kvGetJson(OXIUM_SYNC_KV_KEY, {});
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
}

function getOxiumPromosList() {
  const raw = kvGetJson(OXIUM_PROMOS_KV_KEY, []);
  return Array.isArray(raw) ? raw : [];
}

function getOxiumSiteUser(req) {
  const headerToken =
    req.headers["x-oxium-token"] ||
    (req.headers.authorization?.startsWith("Bearer ")
      ? req.headers.authorization.slice(7).trim()
      : null);
  const claims = verifyCloudSyncJwt(headerToken);
  if (
    !claims ||
    claims.typ !== "oxium_site" ||
    !claims.id ||
    !claims.username ||
    !claims.siteId
  ) {
    return null;
  }
  return {
    id: Number(claims.id),
    username: String(claims.username),
    siteId: String(claims.siteId),
  };
}

function isOxiumPreviewAuthorized(req, site, cloudUser) {
  if (!site) return false;
  if (cloudUser && site.ownerUsername && cloudUser.username.toLowerCase() === site.ownerUsername.toLowerCase()) {
    return true;
  }
  const adminKey = req.headers["x-admin-key"] || req.query.adminKey;
  if (adminKey && adminKey === ADMIN_SECRET) return true;
  if (cloudUser && isUserAdminOrOwner(cloudUser.username)) return true;
  return false;
}

function isUserAdminOrOwner(username) {
  const lower = String(username || "").trim().toLowerCase();
  if (!lower) return false;
  if (lower === ADMIN_USERNAME.toLowerCase()) return true;
  const mods = Array.isArray(kvGetJson("staff_moderators_v1", []))
    ? kvGetJson("staff_moderators_v1", []).map((u) => String(u).toLowerCase())
    : [];
  return mods.includes(lower);
}

function checkOxiumSiteOriginAccess(req, site) {
  const reqOrigin = String(req.headers.origin || "").trim();
  if (!reqOrigin) return true;
  if (reqOrigin === getOxiumRequestOrigin(req)) return true;
  return isOriginAllowedForSite(reqOrigin, site);
}

function buildOxiumProfileSummary(username) {
  const profiles = kvGetJson("user_profiles_v2", {});
  const p = profiles && typeof profiles === "object"
    ? profiles[String(username || "").trim().toLowerCase()]
    : null;
  if (!p || typeof p !== "object") return null;
  return {
    displayName: String(p.displayName || username || "").slice(0, 40),
    avatarUrl: typeof p.avatarUrl === "string" ? p.avatarUrl : "",
    avatarDecoration: typeof p.avatarDecoration === "string" ? p.avatarDecoration : "none",
    bannerColor: typeof p.bannerColor === "string" ? p.bannerColor : "#6366f1",
  };
}

function sanitizeOxiumSyncDataPayload(rawObj) {
  if (!rawObj || typeof rawObj !== "object" || Array.isArray(rawObj)) return {};
  const clean = {};
  const blockedKeyRe = /(auth_token|auth_user|token|secret|password|admin|cookie_admin|oxium_)/i;
  let count = 0;
  for (const [k, v] of Object.entries(rawObj)) {
    const cleanKey = String(k || "").trim().slice(0, 96);
    if (!cleanKey || blockedKeyRe.test(cleanKey)) continue;
    if (v === undefined || v === null) continue;
    const strVal = typeof v === "string" ? v : JSON.stringify(v);
    if (!strVal || strVal.length > 65536) continue;
    clean[cleanKey] = strVal;
    count++;
    if (count >= 64) break;
  }
  return clean;
}

async function resolveOxiumImportPayload(userId, sourceSlug, targetSiteSlug) {
  const cleanSource = normalizeOxiumSlug(sourceSlug);
  if (!cleanSource) return { source: "", data: {} };
  if (cleanSource === "operation-cookie") {
    const row = await dbGetSyncPayload(userId);
    return {
      source: "operation-cookie",
      data: row?.payload_json ? filterSafeCloudSyncExport(row.payload_json) : {},
    };
  }
  if (cleanSource === targetSiteSlug) {
    return { source: cleanSource, data: {} };
  }
  const syncMap = getOxiumSyncMap();
  const entry = syncMap[`${userId}:${cleanSource}`];
  return {
    source: cleanSource,
    data: entry?.data && typeof entry.data === "object" ? sanitizeOxiumSyncDataPayload(entry.data) : {},
  };
}

function setOxiumCorsHeaders(req, res) {
  const reqOrigin = String(req.headers.origin || "*").trim() || "*";
  res.setHeader("Access-Control-Allow-Origin", reqOrigin === "null" ? "*" : reqOrigin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Oxium-Token, X-Oxium-Setup-Key, X-CloudSync-Token");
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
}

function getOxiumSetupTokenUser(req) {
  const rawKey =
    req.headers["x-oxium-setup-key"] ||
    (req.headers.authorization?.startsWith("Bearer ")
      ? req.headers.authorization.slice(7).trim()
      : null);
  const claims = verifyCloudSyncJwt(rawKey);
  if (!claims || claims.typ !== "oxium_setup" || !claims.id || !claims.username) {
    return null;
  }
  return {
    id: Number(claims.id),
    username: String(claims.username),
  };
}

async function handleOxiumPartnerRequestSubmission(req, res, { actorUser, isAgentEndpoint = false }) {
  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const requestedSlug = normalizeOxiumSlug(body.slug || body.name || "");
    if (!requestedSlug || requestedSlug.length < 2) {
      return res.status(400).json({ success: false, error: "Site name / slug must be at least 2 alphanumeric characters." });
    }
    const name = String(body.name || "").trim();
    if (!name || name.length < 2) {
      return res.status(400).json({ success: false, error: "Site name is required." });
    }
    const sanitizedOrigins = sanitizeOxiumOrigins(body.allowedOrigins || []);
    if (isAgentEndpoint && sanitizedOrigins.length === 0) {
      return res.status(400).json({
        success: false,
        error: "At least one valid http/https origin in allowedOrigins is required.",
      });
    }
    if (!actorUser && !String(body.contact || "").trim()) {
      return res.status(400).json({
        success: false,
        error: isAgentEndpoint
          ? "Provide a valid X-Oxium-Setup-Key header or include a contact handle/email."
          : "Sign in to CloudSync or enter a contact handle/email.",
      });
    }
    const partners = getOxiumPartnersMap();
    const existing = partners[requestedSlug] || null;
    if (existing) {
      const sameOwner =
        actorUser &&
        existing.ownerUsername &&
        existing.ownerUsername.toLowerCase() === actorUser.username.toLowerCase();
      if (!sameOwner && !isUserAdminOrOwner(actorUser?.username)) {
        return res.status(409).json({
          success: false,
          error: `The slug "${requestedSlug}" is already registered on the Oxium Network.`,
        });
      }
    }
    const nextRecord = sanitizePartnerRecord(
      {
        ...body,
        slug: requestedSlug,
        ownerUsername: existing?.ownerUsername || actorUser?.username || "",
      },
      existing
    );
    if (!existing) {
      nextRecord.status = "pending";
      nextRecord.approvedAt = null;
      nextRecord.rejectReason = "";
    }
    partners[requestedSlug] = nextRecord;
    kvSetJson(OXIUM_PARTNERS_KV_KEY, partners);
    const oxiumOrigin = getOxiumRequestOrigin(req);
    res.json({
      success: true,
      status: nextRecord.status,
      partner: nextRecord,
      oxiumOrigin,
      embedSnippet: `<script src="${oxiumOrigin}/oxium.js" data-site="${nextRecord.slug}"></script>`,
      previewUrl: `${oxiumOrigin}/oxium/auth?site=${encodeURIComponent(nextRecord.slug)}&preview=1`,
      linksUrl: `${oxiumOrigin}/oxium/links/${encodeURIComponent(nextRecord.slug)}`,
      docsUrl: `${oxiumOrigin}/oxium/docs`,
    });
  } catch (e) {
    res.status(500).json({ success: false, error: e?.message || "Failed to submit Oxium request" });
  }
}

app.options("/api/oxium/*rest", (req, res) => {
  setOxiumCorsHeaders(req, res);
  res.status(204).end();
});

app.get("/oxium.js", (req, res) => {
  setOxiumCorsHeaders(req, res);
  res.setHeader("Content-Type", "application/javascript; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=120");
  res.send(renderOxiumSdkScript({ oxiumOrigin: getOxiumRequestOrigin(req) }));
});

app.get(["/oxium", "/oxium/"], (_req, res) => {
  res.redirect(302, "/oxium/docs");
});

app.get(["/oxium/docs", "/oxium/docs/", "/oxium/docs.html", "/oxium/guide", "/oxium/guide/", "/oxium/docs.md"], (req, res) => {
  setOxiumCorsHeaders(req, res);
  const oxiumOrigin = getOxiumRequestOrigin(req);
  const accept = String(req.headers.accept || "").toLowerCase();
  const wantsMarkdown =
    req.path.endsWith(".md") ||
    String(req.query.format || "").toLowerCase() === "md" ||
    String(req.query.raw || "") === "1" ||
    (accept.includes("text/markdown") && !accept.includes("text/html"));
  if (wantsMarkdown) {
    res.setHeader("Content-Type", "text/markdown; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=120");
    return res.send(renderOxiumDocsMarkdown({ oxiumOrigin }));
  }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=120");
  res.send(renderOxiumDocsHtml({ oxiumOrigin }));
});

app.get(["/oxium/auth", "/oxium/login/:slug"], async (req, res) => {
  const slug = normalizeOxiumSlug(req.params.slug || req.query.site || "");
  if (!slug) {
    return res.status(400).send("Missing ?site=<slug> parameter.");
  }
  const partners = getOxiumPartnersMap();
  const site = partners[slug];
  if (!site) {
    return res.status(404).send("Oxium partner site not found.");
  }
  const cloudUser = await getAuthenticatedCloudSyncUser(req);
  const wantPreview = String(req.query.preview || "") === "1";
  const isApproved = site.status === "approved";
  const canPreview = wantPreview || isOxiumPreviewAuthorized(req, site, cloudUser);
  if (!isApproved && !canPreview) {
    return res.status(403).send("This Oxium partner integration is pending approval.");
  }
  const oxiumOrigin = getOxiumRequestOrigin(req);
  const rawTargetOrigin = String(req.query.origin || "").trim();
  const validTargetOrigin =
    rawTargetOrigin && (isOriginAllowedForSite(rawTargetOrigin, site) || (wantPreview && rawTargetOrigin === oxiumOrigin))
      ? rawTargetOrigin
      : "";
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.send(
    renderOxiumAuthHtml({
      site,
      oxiumOrigin,
      targetOrigin: validTargetOrigin,
      isPreview: !isApproved || wantPreview,
    })
  );
});

app.get(["/oxium/links", "/oxium/links/:slug"], (req, res) => {
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  const partners = Object.values(getOxiumPartnersMap());
  const selectedSlug = normalizeOxiumSlug(req.params.slug || req.query.site || "");
  res.send(
    renderOxiumLinksHtml({
      partners,
      selectedSlug,
      oxiumOrigin: getOxiumRequestOrigin(req),
    })
  );
});

app.post("/api/oxium/setup-key", async (req, res) => {
  const cloudUser = await getAuthenticatedCloudSyncUser(req);
  if (!cloudUser) {
    return res.status(401).json({ success: false, error: "Sign in to CloudSync to mint a scoped setup key." });
  }
  const ttlSeconds = 2 * 60 * 60;
  const setupKey = signCloudSyncJwt({
    typ: "oxium_setup",
    id: cloudUser.id,
    username: cloudUser.username,
    nonce: crypto.randomBytes(6).toString("hex"),
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  });
  res.json({
    success: true,
    setupKey,
    expiresInSeconds: ttlSeconds,
    username: cloudUser.username,
  });
});

app.post("/api/oxium/request", async (req, res) => {
  const cloudUser = await getAuthenticatedCloudSyncUser(req);
  return handleOxiumPartnerRequestSubmission(req, res, {
    actorUser: cloudUser,
    isAgentEndpoint: false,
  });
});

app.post("/api/oxium/agent-request", async (req, res) => {
  setOxiumCorsHeaders(req, res);
  const setupUser = getOxiumSetupTokenUser(req);
  const cloudUser = setupUser ? null : await getAuthenticatedCloudSyncUser(req);
  return handleOxiumPartnerRequestSubmission(req, res, {
    actorUser: setupUser || cloudUser,
    isAgentEndpoint: true,
  });
});

app.get("/api/oxium/my-requests", async (req, res) => {
  const cloudUser = await getAuthenticatedCloudSyncUser(req);
  if (!cloudUser) {
    return res.status(401).json({ success: false, error: "Sign in to view your Oxium partner requests." });
  }
  const partners = Object.values(getOxiumPartnersMap())
    .filter(
      (p) =>
        p &&
        p.ownerUsername &&
        p.ownerUsername.toLowerCase() === cloudUser.username.toLowerCase()
    )
    .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
  res.json({
    success: true,
    partners,
    oxiumOrigin: getOxiumRequestOrigin(req),
  });
});

app.post("/api/oxium/partner/update", async (req, res) => {
  const cloudUser = await getAuthenticatedCloudSyncUser(req);
  if (!cloudUser) {
    return res.status(401).json({ success: false, error: "Sign in required." });
  }
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const slug = normalizeOxiumSlug(body.slug || "");
  const partners = getOxiumPartnersMap();
  const existing = partners[slug];
  if (!existing) {
    return res.status(404).json({ success: false, error: "Partner site not found." });
  }
  const isOwner =
    existing.ownerUsername &&
    existing.ownerUsername.toLowerCase() === cloudUser.username.toLowerCase();
  if (!isOwner && !isUserAdminOrOwner(cloudUser.username)) {
    return res.status(403).json({ success: false, error: "You do not own this Oxium partner site." });
  }
  const updated = sanitizePartnerRecord(
    {
      ...existing,
      tagline: body.tagline !== undefined ? body.tagline : existing.tagline,
      description: body.description !== undefined ? body.description : existing.description,
      logoUrl: body.logoUrl !== undefined ? body.logoUrl : existing.logoUrl,
      bannerUrl: body.bannerUrl !== undefined ? body.bannerUrl : existing.bannerUrl,
      accentColor: body.accentColor !== undefined ? sanitizeOxiumColor(body.accentColor) : existing.accentColor,
      allowedOrigins: body.allowedOrigins !== undefined ? sanitizeOxiumOrigins(body.allowedOrigins) : existing.allowedOrigins,
      links: body.links !== undefined ? sanitizeOxiumLinks(body.links, body.allowedOrigins ?? existing.allowedOrigins) : existing.links,
      features: body.features !== undefined ? sanitizeOxiumFeatures(body.features) : existing.features,
      contact: body.contact !== undefined ? body.contact : existing.contact,
    },
    existing
  );
  partners[slug] = updated;
  kvSetJson(OXIUM_PARTNERS_KV_KEY, partners);
  res.json({ success: true, partner: updated });
});

app.get("/api/oxium/import-sources", async (req, res) => {
  const cloudUser = await getAuthenticatedCloudSyncUser(req);
  if (!cloudUser) {
    return res.status(401).json({ success: false, error: "Unauthorized" });
  }
  const targetSlug = normalizeOxiumSlug(req.query.site || "");
  const sources = [];
  try {
    const ocRow = await dbGetSyncPayload(cloudUser.id);
    if (ocRow?.payload_json) {
      const safe = filterSafeCloudSyncExport(ocRow.payload_json);
      sources.push({
        slug: "operation-cookie",
        label: "Operation Cookie",
        itemCount: Object.keys(safe).length,
      });
    }
  } catch {}
  const partners = getOxiumPartnersMap();
  const syncMap = getOxiumSyncMap();
  for (const entry of Object.values(syncMap)) {
    if (!entry || Number(entry.userId) !== cloudUser.id) continue;
    const sSlug = normalizeOxiumSlug(entry.siteSlug);
    if (!sSlug || sSlug === targetSlug) continue;
    const itemCount = entry.data && typeof entry.data === "object" ? Object.keys(entry.data).length : 0;
    if (itemCount === 0) continue;
    sources.push({
      slug: sSlug,
      label: partners[sSlug]?.name || sSlug,
      itemCount,
    });
  }
  res.json({ success: true, sources });
});

app.post("/api/oxium/authorize", async (req, res) => {
  const cloudUser = await getAuthenticatedCloudSyncUser(req);
  if (!cloudUser) {
    return res.status(401).json({ success: false, error: "Please sign in first." });
  }
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const slug = normalizeOxiumSlug(body.siteSlug || "");
  const partners = getOxiumPartnersMap();
  const site = partners[slug];
  if (!site) {
    return res.status(404).json({ success: false, error: "Unknown Oxium site." });
  }
  const isApproved = site.status === "approved";
  const wantPreview = Boolean(body.preview);
  if (!isApproved && !(wantPreview && isOxiumPreviewAuthorized(req, site, cloudUser))) {
    return res.status(403).json({ success: false, error: "This site is not approved on the Oxium Network yet." });
  }
  const targetOrigin = String(body.targetOrigin || "").trim();
  const oxiumOrigin = getOxiumRequestOrigin(req);
  if (
    targetOrigin &&
    !isOriginAllowedForSite(targetOrigin, site) &&
    !(wantPreview && targetOrigin === oxiumOrigin)
  ) {
    return res.status(403).json({ success: false, error: "Target origin is not on this site's allowlist." });
  }
  const siteToken = signCloudSyncJwt({
    id: cloudUser.id,
    username: cloudUser.username,
    siteId: site.slug,
    typ: "oxium_site",
    v: 1,
  });
  let importedData = null;
  let importSource = "";
  if (body.importFromSite) {
    const resolved = await resolveOxiumImportPayload(
      cloudUser.id,
      body.importFromSite,
      site.slug
    );
    importSource = resolved.source;
    importedData = resolved.data;
  }
  res.json({
    success: true,
    siteToken,
    user: { id: cloudUser.id, username: cloudUser.username },
    profile: buildOxiumProfileSummary(cloudUser.username),
    importSource,
    importedData,
  });
});

app.get("/api/oxium/sync", (req, res) => {
  setOxiumCorsHeaders(req, res);
  const oxUser = getOxiumSiteUser(req);
  if (!oxUser) {
    return res.status(401).json({ success: false, error: "Missing or invalid Oxium site token." });
  }
  const requestedSite = normalizeOxiumSlug(req.query.site || oxUser.siteId);
  if (requestedSite !== oxUser.siteId) {
    return res.status(403).json({ success: false, error: "Token is scoped to a different Oxium site." });
  }
  const site = getOxiumPartnersMap()[oxUser.siteId];
  if (!site || site.status !== "approved") {
    return res.status(403).json({ success: false, error: "Oxium site is not active." });
  }
  if (!checkOxiumSiteOriginAccess(req, site)) {
    return res.status(403).json({ success: false, error: "Origin not allowlisted for this site." });
  }
  const syncMap = getOxiumSyncMap();
  const entry = syncMap[`${oxUser.id}:${oxUser.siteId}`] || null;
  res.json({
    success: true,
    siteSlug: oxUser.siteId,
    updatedAt: entry?.updatedAt || null,
    data: entry?.data || {},
  });
});

app.post("/api/oxium/sync", (req, res) => {
  setOxiumCorsHeaders(req, res);
  const oxUser = getOxiumSiteUser(req);
  if (!oxUser) {
    return res.status(401).json({ success: false, error: "Missing or invalid Oxium site token." });
  }
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const requestedSite = normalizeOxiumSlug(body.siteSlug || oxUser.siteId);
  if (requestedSite !== oxUser.siteId) {
    return res.status(403).json({ success: false, error: "Token is scoped to a different Oxium site." });
  }
  const site = getOxiumPartnersMap()[oxUser.siteId];
  if (!site || site.status !== "approved") {
    return res.status(403).json({ success: false, error: "Oxium site is not active." });
  }
  if (!checkOxiumSiteOriginAccess(req, site)) {
    return res.status(403).json({ success: false, error: "Origin not allowlisted for this site." });
  }
  const syncMap = getOxiumSyncMap();
  const bucketKey = `${oxUser.id}:${oxUser.siteId}`;
  const prevData =
    syncMap[bucketKey]?.data && typeof syncMap[bucketKey].data === "object"
      ? syncMap[bucketKey].data
      : {};
  const incoming = sanitizeOxiumSyncDataPayload(body.data || {});
  const merged = body.replace === true ? incoming : { ...prevData, ...incoming };
  const updatedAt = Date.now();
  syncMap[bucketKey] = {
    userId: oxUser.id,
    siteSlug: oxUser.siteId,
    updatedAt,
    data: merged,
  };
  kvSetJson(OXIUM_SYNC_KV_KEY, syncMap);
  res.json({ success: true, siteSlug: oxUser.siteId, updatedAt, data: merged });
});

app.post("/api/oxium/import", async (req, res) => {
  setOxiumCorsHeaders(req, res);
  const oxUser = getOxiumSiteUser(req);
  if (!oxUser) {
    return res.status(401).json({ success: false, error: "Missing or invalid Oxium site token." });
  }
  const site = getOxiumPartnersMap()[oxUser.siteId];
  if (!site || site.status !== "approved") {
    return res.status(403).json({ success: false, error: "Oxium site is not active." });
  }
  if (!checkOxiumSiteOriginAccess(req, site)) {
    return res.status(403).json({ success: false, error: "Origin not allowlisted for this site." });
  }
  const fromSite = normalizeOxiumSlug(req.body?.fromSite || "operation-cookie");
  const resolved = await resolveOxiumImportPayload(oxUser.id, fromSite, oxUser.siteId);
  res.json({
    success: true,
    siteSlug: oxUser.siteId,
    importSource: resolved.source,
    data: resolved.data,
  });
});

app.get("/api/oxium/announcements", (req, res) => {
  setOxiumCorsHeaders(req, res);
  const oxiumOrigin = getOxiumRequestOrigin(req);
  const currentSite = normalizeOxiumSlug(req.query.site || "");
  const partners = getOxiumPartnersMap();
  const promos = getOxiumPromosList()
    .filter((p) => p && p.active !== false)
    .map((p) => {
      const targetSlug = normalizeOxiumSlug(p.siteSlug || "");
      return {
        id: String(p.id || ""),
        siteSlug: targetSlug,
        siteName: partners[targetSlug]?.name || p.siteName || targetSlug || "Oxium Partner",
        title: String(p.title || "Oxium Network").slice(0, 100),
        message: String(p.message || "").slice(0, 220),
        linksUrl:
          sanitizeOxiumUrl(p.linksUrl) ||
          (targetSlug ? `${oxiumOrigin}/oxium/links/${targetSlug}` : `${oxiumOrigin}/oxium/links`),
        createdAt: Number(p.createdAt || Date.now()),
      };
    })
    .filter((p) => !currentSite || p.siteSlug !== currentSite)
    .sort((a, b) => b.createdAt - a.createdAt);
  res.json({ success: true, promos });
});

app.get("/api/admin/oxium/partners", verifyAdmin, (req, res) => {
  const partners = Object.values(getOxiumPartnersMap()).sort(
    (a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0)
  );
  const promos = getOxiumPromosList().sort(
    (a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0)
  );
  res.json({
    success: true,
    partners,
    promos,
    oxiumOrigin: getOxiumRequestOrigin(req),
  });
});

app.post("/api/admin/oxium/partners/:slug/status", verifyAdmin, (req, res) => {
  const slug = normalizeOxiumSlug(req.params.slug || "");
  const partners = getOxiumPartnersMap();
  const existing = partners[slug];
  if (!existing) {
    return res.status(404).json({ success: false, error: "Partner not found." });
  }
  const action = String(req.body?.action || req.body?.status || "").toLowerCase();
  if (action === "delete") {
    delete partners[slug];
    kvSetJson(OXIUM_PARTNERS_KV_KEY, partners);
    return res.json({ success: true, deleted: slug });
  }
  if (action !== "approved" && action !== "approve" && action !== "rejected" && action !== "reject" && action !== "pending") {
    return res.status(400).json({ success: false, error: "Invalid status action." });
  }
  const nextStatus = action === "approve" ? "approved" : action === "reject" ? "rejected" : action;
  existing.status = nextStatus;
  existing.updatedAt = Date.now();
  if (nextStatus === "approved") {
    existing.approvedAt = existing.approvedAt || Date.now();
    existing.rejectReason = "";
  } else if (nextStatus === "rejected") {
    existing.rejectReason = String(req.body?.reason || "").trim().slice(0, 200);
  }
  partners[slug] = existing;
  kvSetJson(OXIUM_PARTNERS_KV_KEY, partners);
  res.json({ success: true, partner: existing });
});

app.get("/api/admin/oxium/promos", verifyAdmin, (_req, res) => {
  res.json({ success: true, promos: getOxiumPromosList() });
});

app.post("/api/admin/oxium/promos", verifyAdmin, (req, res) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const action = String(body.action || "create").toLowerCase();
  let promos = getOxiumPromosList();
  const oxiumOrigin = getOxiumRequestOrigin(req);

  if (action === "delete") {
    const id = String(body.id || "").trim();
    promos = promos.filter((p) => String(p.id) !== id);
    kvSetJson(OXIUM_PROMOS_KV_KEY, promos);
    return res.json({ success: true, promos });
  }

  if (action === "toggle") {
    const id = String(body.id || "").trim();
    promos = promos.map((p) => (String(p.id) === id ? { ...p, active: !p.active } : p));
    kvSetJson(OXIUM_PROMOS_KV_KEY, promos);
    return res.json({ success: true, promos });
  }

  if (action === "broadcast") {
    const id = String(body.id || "").trim();
    const target = promos.find((p) => String(p.id) === id);
    if (!target) return res.status(404).json({ success: false, error: "Promo not found." });
    const count = broadcastToClients({ type: "oxium:promo", promo: target, timestamp: Date.now() }, "all");
    return res.json({ success: true, count, promo: target });
  }

  const siteSlug = normalizeOxiumSlug(body.siteSlug || "");
  const partners = getOxiumPartnersMap();
  const partnerName = partners[siteSlug]?.name || siteSlug || "Featured Site";
  const title = String(body.title || `Like Operation Cookie?`).trim().slice(0, 100);
  const message = String(body.message || `Try out ${partnerName}! Click here for links.`)
    .trim()
    .slice(0, 220);
  if (!message) {
    return res.status(400).json({ success: false, error: "Promo message is required." });
  }
  const promo = {
    id: `oxp_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}`,
    siteSlug,
    siteName: partnerName,
    title,
    message,
    linksUrl:
      sanitizeOxiumUrl(body.linksUrl) ||
      (siteSlug ? `${oxiumOrigin}/oxium/links/${siteSlug}` : `${oxiumOrigin}/oxium/links`),
    active: body.active !== false,
    createdAt: Date.now(),
  };
  promos.unshift(promo);
  if (promos.length > 25) promos = promos.slice(0, 25);
  kvSetJson(OXIUM_PROMOS_KV_KEY, promos);
  let delivered = 0;
  if (promo.active && body.broadcast !== false) {
    delivered = broadcastToClients({ type: "oxium:promo", promo, timestamp: Date.now() }, "all");
  }
  res.json({ success: true, promo, promos, delivered });
});

// ==================== LINK GENERATOR (here.now, direct svg, jsDelivr + Githack, Oracle, Mirror Pool) ====================
const LINK_GEN_KV_KEY = "link_generator_state_v1";
const LINK_GEN_DATA_DIR = path.join(process.cwd(), "data");
const LINK_GEN_STATE_FILE = path.join(LINK_GEN_DATA_DIR, "link-generator.json");

const LINK_CLOAK_PRESETS = [
  { id: "google-docs", label: "google docs", title: "Untitled document - Google Docs", favicon: "https://ssl.gstatic.com/docs/documents/images/kix-favicon7.ico" },
  { id: "google-classroom", label: "google classroom", title: "Home - Classroom", favicon: "https://ssl.gstatic.com/classroom/favicon.png" },
  { id: "canvas", label: "canvas", title: "Dashboard", favicon: "https://du11hjcvx0uqb.cloudfront.net/dist/images/favicon-e10d657a73.ico" },
  { id: "khan-academy", label: "khan academy", title: "Khan Academy", favicon: "https://cdn.kastatic.org/images/favicon.ico" },
  { id: "clever", label: "clever", title: "Clever | Portal", favicon: "https://assets.clever.com/launchpad/favicon.ico" },
  { id: "wikipedia", label: "wikipedia", title: "Wikipedia, the free encyclopedia", favicon: "https://en.wikipedia.org/static/favicon/wikipedia.ico" },
];

const LINK_SLUG_WORDS = [
  "notes", "worksheet", "reading", "algebra", "biology", "history",
  "outline", "rubric", "slides", "review", "chapter", "lab-report",
  "study-guide", "essay", "homework", "journal", "vocab", "summary",
];

const DEFAULT_VPS_LINK_TARGET = String(process.env.LINKS_TARGET_URL || "https://162-35-58-55.sslip.io").trim();

function createDefaultLinkGenState() {
  const savedConfigs = [];
  const envTarget = DEFAULT_VPS_LINK_TARGET;
  const envGhToken = String(process.env.GITHUB_LINKS_TOKEN || "").trim();
  const envGhRepo = String(process.env.GITHUB_LINKS_REPO || "").trim();
  const envGhBranch = String(process.env.GITHUB_LINKS_BRANCH || "main").trim();
  const envOracle = String(process.env.ORACLE_PAR_URL || "").trim();
  if (envTarget) {
    savedConfigs.push({
      id: "vps-target-sslip",
      type: "target",
      label: "vps (sslip.io)",
      targetUrl: envTarget,
      isPrimary: true,
      locked: false,
      createdAt: Date.now(),
    });
    savedConfigs.push({
      id: "vps-target-nip",
      type: "target",
      label: "vps (nip.io backup)",
      targetUrl: "https://162.35.58.55.nip.io",
      isPrimary: false,
      locked: false,
      createdAt: Date.now(),
    });
  }
  if (envGhToken && envGhRepo) {
    savedConfigs.push({
      id: "env-jsdelivr",
      type: "jsdelivr",
      label: envGhRepo,
      githubRepo: envGhRepo,
      githubBranch: envGhBranch,
      githubToken: envGhToken,
      isPrimary: true,
      locked: true,
      createdAt: Date.now(),
    });
  }
  if (envOracle) {
    savedConfigs.push({
      id: "env-oracle",
      type: "oracle",
      label: "oracle bucket",
      oracleParUrl: envOracle,
      isPrimary: true,
      locked: true,
      createdAt: Date.now(),
    });
  }
  return { savedConfigs, mirrorPool: [], recentDeploys: [] };
}

function normalizeLinkGenState(raw) {
  const def = createDefaultLinkGenState();
  if (!raw || typeof raw !== "object") return def;
  const savedConfigs = Array.isArray(raw.savedConfigs)
    ? raw.savedConfigs.filter((c) => c && typeof c === "object" && c.id && c.type)
    : [];
  if (savedConfigs.length === 0) {
    if (typeof raw.targetUrl === "string" && raw.targetUrl.trim()) {
      savedConfigs.push({
        id: crypto.randomBytes(4).toString("hex"),
        type: "target",
        label: raw.targetUrl.trim(),
        targetUrl: raw.targetUrl.trim(),
        isPrimary: true,
        locked: false,
        createdAt: Date.now(),
      });
    }
    if (typeof raw.githubRepo === "string" && raw.githubRepo.trim() && typeof raw.githubToken === "string" && raw.githubToken.trim()) {
      savedConfigs.push({
        id: crypto.randomBytes(4).toString("hex"),
        type: "jsdelivr",
        label: raw.githubRepo.trim(),
        githubRepo: raw.githubRepo.trim(),
        githubBranch: String(raw.githubBranch || "main").trim(),
        githubToken: raw.githubToken.trim(),
        isPrimary: true,
        locked: false,
        createdAt: Date.now(),
      });
    }
    if (typeof raw.oracleParUrl === "string" && raw.oracleParUrl.trim()) {
      savedConfigs.push({
        id: crypto.randomBytes(4).toString("hex"),
        type: "oracle",
        label: "oracle cloud bucket",
        oracleParUrl: raw.oracleParUrl.trim(),
        isPrimary: true,
        locked: false,
        createdAt: Date.now(),
      });
    }
  }
  for (const t of ["target", "jsdelivr", "oracle"]) {
    const ofType = savedConfigs.filter((c) => c.type === t);
    if (ofType.length > 0 && !ofType.some((c) => c.isPrimary)) {
      ofType[0].isPrimary = true;
    }
  }
  return {
    savedConfigs,
    mirrorPool: Array.isArray(raw.mirrorPool) ? raw.mirrorPool : [],
    recentDeploys: Array.isArray(raw.recentDeploys) ? raw.recentDeploys.slice(0, 60) : [],
  };
}

function getLinkGenState() {
  const fromKv = kvGetJson(LINK_GEN_KV_KEY, null);
  if (fromKv && typeof fromKv === "object") {
    return normalizeLinkGenState(fromKv);
  }
  try {
    if (fs.existsSync(LINK_GEN_STATE_FILE)) {
      const fromFile = JSON.parse(fs.readFileSync(LINK_GEN_STATE_FILE, "utf8"));
      const norm = normalizeLinkGenState(fromFile);
      kvSetJson(LINK_GEN_KV_KEY, norm);
      return norm;
    }
  } catch {}
  return createDefaultLinkGenState();
}

function saveLinkGenState(state) {
  const clean = normalizeLinkGenState(state);
  kvSetJson(LINK_GEN_KV_KEY, clean);
  try {
    fs.mkdirSync(LINK_GEN_DATA_DIR, { recursive: true });
    fs.writeFileSync(LINK_GEN_STATE_FILE, JSON.stringify(clean, null, 2));
  } catch {}
  return clean;
}

function getPrimaryLinkConfig(state, type) {
  const list = (state.savedConfigs || []).filter((c) => c.type === type);
  return list.find((c) => c.isPrimary) || list[0] || null;
}

function sanitizeConfigRowForAdmin(c) {
  let preview = "";
  if (c.type === "target") preview = c.targetUrl || "";
  else if (c.type === "jsdelivr") preview = `${c.githubRepo || ""}@${c.githubBranch || "main"}`;
  else if (c.type === "oracle") {
    const u = String(c.oracleParUrl || "");
    preview = u.length > 42 ? `${u.slice(0, 32)}...${u.slice(-8)}` : u;
  }
  if (c.type === "boomurl") {
    const k = String(c.boomApiKey || "");
    preview = k.length > 14 ? `${k.slice(0, 10)}...••••${k.slice(-4)}` : (k ? "boom_sk_••••" : "");
  }
  return {
    id: c.id,
    type: c.type,
    label: c.label || preview || c.type,
    preview,
    isPrimary: Boolean(c.isPrimary),
    locked: Boolean(c.locked),
    createdAt: c.createdAt || Date.now(),
  };
}

const mintedSvgMap = new Map();
const linkGenRateMap = new Map();

function checkLinkGenRateLimit(req) {
  const ip = getClientIpSimple(req) || "unknown";
  const now = Date.now();
  let rec = linkGenRateMap.get(ip);
  if (!rec || now - rec.windowStart > 60_000) {
    rec = { count: 0, windowStart: now };
    linkGenRateMap.set(ip, rec);
  }
  rec.count++;
  if (linkGenRateMap.size > 1000) {
    const firstKey = linkGenRateMap.keys().next().value;
    if (firstKey) linkGenRateMap.delete(firstKey);
  }
  return rec.count <= 12;
}

function escapeXmlAttr(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function randomSchoolFilename(ext) {
  const word = LINK_SLUG_WORDS[Math.floor(Math.random() * LINK_SLUG_WORDS.length)] || "notes";
  const suffix = crypto.randomBytes(3).toString("hex");
  return `${word}-${suffix}.${ext}`;
}

function resolveLinkTargetUrls(req, state, overrideTarget) {
  const urls = [];
  const add = (u) => {
    const clean = String(u || "").trim().replace(/\/+$/, "");
    if (clean && /^https?:\/\//i.test(clean) && !urls.includes(clean)) {
      urls.push(clean);
    }
  };
  if (overrideTarget) add(overrideTarget);
  const targets = (state.savedConfigs || []).filter((c) => c.type === "target");
  const primary = targets.find((c) => c.isPrimary);
  if (primary?.targetUrl) add(primary.targetUrl);
  for (const t of targets) {
    if (t?.targetUrl) add(t.targetUrl);
  }
  add(DEFAULT_VPS_LINK_TARGET);
  add("https://162.35.58.55.nip.io");
  const proto = String(req.headers["x-forwarded-proto"] || req.protocol || "https").split(",")[0].trim();
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
  if (host) add(`${proto}://${host}`);
  return urls;
}

function resolveLinkTargetUrl(req, state, overrideTarget) {
  return resolveLinkTargetUrls(req, state, overrideTarget)[0] || "https://162-35-58-55.sslip.io";
}

function resolveCloakInfo(cloakPreset, customTitle) {
  const preset = LINK_CLOAK_PRESETS.find((p) => p.id === cloakPreset) || LINK_CLOAK_PRESETS[0];
  const title = String(customTitle || "").trim().slice(0, 80) || preset.title;
  return { title, favicon: preset.favicon, id: preset.id };
}

function buildAutoFallbackScript(targetUrls) {
  const list = Array.isArray(targetUrls) && targetUrls.length > 0 ? targetUrls : [DEFAULT_VPS_LINK_TARGET];
  const jsonList = JSON.stringify(list).replace(/</g, "\\u003c");
  return `(function(){var u=${jsonList},f=document.getElementById("ocf");if(!f||!u.length)return;if(u.length===1){f.src=u[0];return;}var i=0,done=false;function pick(url){if(done)return;done=true;f.src=url;}function next(){if(done)return;if(i>=u.length){pick(u[0]);return;}var cur=u[i++];var ac=typeof AbortController==="function"?new AbortController():null;var tm=setTimeout(function(){try{if(ac)ac.abort();}catch(e){}next();},2400);fetch(cur+"/api/stuff",{mode:"cors",cache:"no-store",signal:ac?ac.signal:undefined}).then(function(r){clearTimeout(tm);if(r&&r.ok)pick(cur);else next();}).catch(function(){clearTimeout(tm);next();});}next();})();`;
}

function buildCloakedHtmlWrapper(targetUrls, cloakTitle, cloakFavicon) {
  const list = Array.isArray(targetUrls) ? targetUrls : [targetUrls];
  const nonce = crypto.randomBytes(6).toString("hex");
  const safeTitle = escapeXmlAttr(cloakTitle);
  const safeFavicon = escapeXmlAttr(cloakFavicon);
  const fallbackJs = buildAutoFallbackScript(list);
  return `<!doctype html>
<html lang="en">
<!-- ${nonce} -->
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${safeTitle}</title>
<link rel="icon" href="${safeFavicon}">
<style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;overflow:hidden;background:#050505}</style>
</head>
<body>
<iframe id="ocf" src="about:blank" allow="autoplay; fullscreen; gamepad; pointer-lock; clipboard-read; clipboard-write; microphone; camera" allowfullscreen></iframe>
<script>${fallbackJs}</script>
</body>
</html>`;
}

function buildCloakedSvgWrapper(targetUrls, cloakTitle) {
  const list = Array.isArray(targetUrls) ? targetUrls : [targetUrls];
  const nonce = crypto.randomBytes(6).toString("hex");
  const safeTitle = escapeXmlAttr(cloakTitle);
  const fallbackJs = buildAutoFallbackScript(list);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!-- ${nonce} -->
<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%">
  <title>${safeTitle}</title>
  <foreignObject width="100%" height="100%">
    <body xmlns="http://www.w3.org/1999/xhtml" style="margin:0;padding:0;width:100vw;height:100vh;overflow:hidden;background:#050505;">
      <iframe id="ocf" src="about:blank" style="border:0;width:100vw;height:100vh;display:block;" allow="autoplay; fullscreen; gamepad; pointer-lock; clipboard-read; clipboard-write" allowfullscreen="true"></iframe>
      <script><![CDATA[${fallbackJs}]]></script>
    </body>
  </foreignObject>
</svg>`;
}

async function deployToHereNow(files) {
  const payloadFiles = files.map((f) => {
    const bytes = new TextEncoder().encode(f.content);
    return { path: f.path, contentType: f.contentType, bytes };
  });
  const initRes = await fetch("https://here.now/api/v1/publish", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      files: payloadFiles.map((f) => ({
        path: f.path,
        size: f.bytes.length,
        contentType: f.contentType,
      })),
    }),
    signal: AbortSignal.timeout(12000),
  });
  if (!initRes.ok) {
    const errText = await initRes.text().catch(() => "");
    throw new Error(`here.now failed (${initRes.status}): ${errText.slice(0, 120)}`);
  }
  const initData = await initRes.json();
  const uploads = initData?.upload?.uploads || [];
  if (!initData?.siteUrl || uploads.length !== payloadFiles.length || !initData?.upload?.finalizeUrl) {
    throw new Error("here.now returned incomplete upload info");
  }
  for (let i = 0; i < payloadFiles.length; i++) {
    const up = uploads[i];
    const pf = payloadFiles[i];
    const putRes = await fetch(up.url, {
      method: "PUT",
      headers: { "Content-Type": pf.contentType },
      body: pf.bytes,
      signal: AbortSignal.timeout(12000),
    });
    if (!putRes.ok) {
      throw new Error(`here.now upload failed (${putRes.status})`);
    }
  }
  const finRes = await fetch(initData.upload.finalizeUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ versionId: initData.upload.versionId }),
    signal: AbortSignal.timeout(12000),
  });
  if (!finRes.ok) {
    throw new Error(`here.now finalize failed (${finRes.status})`);
  }
  return {
    siteUrl: String(initData.siteUrl).replace(/\/+$/, ""),
    expiresAt: initData.expiresAt || null,
  };
}

async function deploySvgToGithubJsdelivr(state, svgContent, filename) {
  const cfg = getPrimaryLinkConfig(state, "jsdelivr");
  const token = cfg?.githubToken || String(process.env.GITHUB_LINKS_TOKEN || "").trim();
  const repo = cfg?.githubRepo || String(process.env.GITHUB_LINKS_REPO || "").trim();
  const branch = cfg?.githubBranch || String(process.env.GITHUB_LINKS_BRANCH || "main").trim();
  if (!token || !repo || !repo.includes("/")) {
    throw new Error("jsdelivr + githack is not set up yet");
  }
  const repoPath = `s/${filename}`;
  const apiUrl = `https://api.github.com/repos/${repo}/contents/${repoPath}`;
  const res = await fetch(apiUrl, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "OperationCookie-LinkGen",
    },
    body: JSON.stringify({
      message: `add ${filename}`,
      branch,
      content: Buffer.from(svgContent, "utf8").toString("base64"),
    }),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`jsdelivr + githack deploy failed (${res.status}): ${txt.slice(0, 120)}`);
  }
  const data = await res.json().catch(() => ({}));
  const sha = data?.commit?.sha || branch;
  return {
    url: `https://cdn.jsdelivr.net/gh/${repo}@${sha}/${repoPath}`,
    altUrl: `https://raw.githack.com/${repo}/${sha}/${repoPath}`,
  };
}

async function deploySvgToOracle(state, svgContent, filename) {
  const cfg = getPrimaryLinkConfig(state, "oracle");
  const par = String(cfg?.oracleParUrl || process.env.ORACLE_PAR_URL || "").trim();
  if (!par || !/^https?:\/\//i.test(par)) {
    throw new Error("oracle cloud is not set up yet");
  }
  const base = par.endsWith("/") ? par : `${par}/`;
  const target = `${base}${encodeURIComponent(filename)}`;
  const res = await fetch(target, {
    method: "PUT",
    headers: { "Content-Type": "image/svg+xml" },
    body: Buffer.from(svgContent, "utf8"),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    throw new Error(`oracle cloud upload failed (${res.status})`);
  }
  return { url: target };
}

function recordRecentLinkDeploy(state, entry) {
  state.recentDeploys.unshift({
    url: entry.url,
    altUrl: entry.altUrl || null,
    provider: entry.provider,
    createdAt: Date.now(),
    expiresAt: entry.expiresAt || null,
  });
  if (state.recentDeploys.length > 60) {
    state.recentDeploys.length = 60;
  }
  saveLinkGenState(state);
}

app.get("/s-link/:slug", (req, res) => {
  const rawSlug = String(req.params.slug || "").replace(/[^a-zA-Z0-9._-]/g, "");
  const entry = mintedSvgMap.get(rawSlug);
  if (!entry) {
    const state = getLinkGenState();
    const fallbackTarget = resolveLinkTargetUrl(req, state);
    const fallbackSvg = buildCloakedSvgWrapper(fallbackTarget, "Untitled document - Google Docs");
    res.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=300");
    return res.status(200).send(fallbackSvg);
  }
  res.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=3600");
  return res.status(200).send(entry.svg);
});

async function deployToShipPage(html) {
  const res = await fetch("https://ship.page/deploy", {
    method: "POST",
    headers: { "Content-Type": "text/html" },
    body: html,
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`ship.page failed (${res.status}): ${errText.slice(0, 120)}`);
  }
  const data = await res.json();
  if (!data?.url) throw new Error("ship.page returned no url");
  return {
    url: String(data.url),
    slug: String(data.slug || ""),
    expiresAt: data.expires_at || null,
  };
}

function randomBoomSlug() {
  const words = ["notes", "study", "docs", "class", "lab", "sheet", "guide", "math", "bio", "hist", "read", "prep"];
  const w1 = words[Math.floor(Math.random() * words.length)];
  const w2 = words[Math.floor(Math.random() * words.length)];
  const hex = crypto.randomBytes(3).toString("hex");
  return `${w1}-${w2}-${hex}`;
}

async function deployToBoomUrl(state, html, svg, svgFilename) {
  const cfg = getPrimaryLinkConfig(state, "boomurl");
  const apiKey = String(cfg?.boomApiKey || process.env.BOOMURL_API_KEY || "").trim();
  if (!apiKey) {
    throw new Error("boomurl is not configured yet (add a boom_sk_ key in admin panel → link gen)");
  }
  const slug = randomBoomSlug();
  const files = { "index.html": html };
  if (svg && svgFilename) files[svgFilename] = svg;
  const res = await fetch(`https://boomurl.com/api/v1/sites/${encodeURIComponent(slug)}`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ files }),
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.url) {
    throw new Error(data?.error || `boomurl failed (${res.status})`);
  }
  const baseUrl = String(data.url).replace(/\/+$/, "");
  return {
    url: `${baseUrl}/`,
    altUrl: svgFilename ? `${baseUrl}/${svgFilename}` : null,
    slug,
  };
}

app.get("/api/links/providers", async (req, res) => {
  await ensureChatMetaReadyAsync().catch(() => {});
  const state = getLinkGenState();
  const activePool = state.mirrorPool.filter((m) => m && m.active !== false);
  const ghCfg = getPrimaryLinkConfig(state, "jsdelivr");
  const oracleCfg = getPrimaryLinkConfig(state, "oracle");
  const githubReady = Boolean(
    (ghCfg?.githubToken && ghCfg?.githubRepo) ||
      (process.env.GITHUB_LINKS_TOKEN && process.env.GITHUB_LINKS_REPO),
  );
  const oracleReady = Boolean(oracleCfg?.oracleParUrl || process.env.ORACLE_PAR_URL);
  const boomCfg = getPrimaryLinkConfig(state, "boomurl");
  const boomReady = Boolean(boomCfg?.boomApiKey || process.env.BOOMURL_API_KEY);
  res.json({
    ok: true,
    targetUrl: resolveLinkTargetUrl(req, state),
    cloakPresets: LINK_CLOAK_PRESETS,
    providers: [
      {
        id: "here-now-svg",
        name: "here.now(svg)",
        badge: "ready · 24h",
        description: "quick backup link — works for 24 hours",
        ready: true,
        temporary24h: true,
      },
      {
        id: "here-now-html",
        name: "here.now(html)",
        badge: "ready · 24h",
        description: "disguised backup link — works for 24 hours",
        ready: true,
        temporary24h: true,
      },
      {
        id: "hosted-svg",
        name: "direct link(easily blockable)",
        badge: "ready",
        description: "instant link on this site — easier for schools to block",
        ready: true,
      },
      {
        id: "jsdelivr-svg",
        name: "jsdelivr + githack",
        badge: githubReady ? "ready" : "offline",
        description: "fast backup link on a global network",
        ready: githubReady,
      },
      {
        id: "oracle-svg",
        name: "oracle cloud",
        badge: oracleReady ? "ready" : "offline",
        description: "fast backup link hosted on oracle",
        ready: oracleReady,
      },
      {
        id: "mirror-pool",
        name: "extra mirrors",
        badge: activePool.length > 0 ? `${activePool.length} ready` : "none yet",
        description: "extra backup links added by staff",
        ready: activePool.length > 0,
        poolCount: activePool.length,
      },
    ],
  });
});

app.post("/api/links/generate", async (req, res) => {
  if (!checkLinkGenRateLimit(req)) {
    return res.status(429).json({ ok: false, error: "slow down! wait a few seconds before making another link." });
  }
  try {
    const state = getLinkGenState();
    const provider = String(req.body?.provider || "here-now-svg").trim();
    const cloak = resolveCloakInfo(req.body?.cloakPreset, req.body?.customTitle);
    const targetUrls = resolveLinkTargetUrls(req, state);
    const targetUrl = targetUrls[0] || DEFAULT_VPS_LINK_TARGET;

    if (provider === "ship-page") {
      const html = buildCloakedHtmlWrapper(targetUrls, cloak.title, cloak.favicon);
      const deployed = await deployToShipPage(html);
      const result = {
        ok: true,
        provider: "ship.page",
        url: deployed.url,
        filename: "index.html",
        expiresAt: deployed.expiresAt,
        note: `disguised as "${cloak.title}" — lasts 7 days on a fresh .ship.place link`,
      };
      recordRecentLinkDeploy(state, result);
      return res.json(result);
    }

    if (provider === "boomurl") {
      const filename = randomSchoolFilename("svg");
      const html = buildCloakedHtmlWrapper(targetUrls, cloak.title, cloak.favicon);
      const svg = buildCloakedSvgWrapper(targetUrls, cloak.title);
      const deployed = await deployToBoomUrl(state, html, svg, filename);
      const result = {
        ok: true,
        provider: "boomurl",
        url: deployed.url,
        altUrl: deployed.altUrl,
        filename,
        note: `permanent disguised link as "${cloak.title}" on boomurl.me`,
      };
      recordRecentLinkDeploy(state, result);
      return res.json(result);
    }

    if (provider === "here-now-svg") {
      const filename = randomSchoolFilename("svg");
      const svg = buildCloakedSvgWrapper(targetUrls, cloak.title);
      const html = buildCloakedHtmlWrapper(targetUrls, cloak.title, cloak.favicon);
      const deployed = await deployToHereNow([
        { path: "index.html", content: html, contentType: "text/html" },
        { path: filename, content: svg, contentType: "image/svg+xml" },
      ]);
      const svgUrl = `${deployed.siteUrl}/${filename}`;
      const result = {
        ok: true,
        provider: "here.now(svg)",
        url: svgUrl,
        altUrl: `${deployed.siteUrl}/`,
        filename,
        expiresAt: deployed.expiresAt,
        note: "this link will work for 24 hours — come back anytime to make a fresh one",
      };
      recordRecentLinkDeploy(state, result);
      return res.json(result);
    }

    if (provider === "here-now-html") {
      const html = buildCloakedHtmlWrapper(targetUrls, cloak.title, cloak.favicon);
      const deployed = await deployToHereNow([
        { path: "index.html", content: html, contentType: "text/html" },
      ]);
      const result = {
        ok: true,
        provider: "here.now(html)",
        url: `${deployed.siteUrl}/`,
        filename: "index.html",
        expiresAt: deployed.expiresAt,
        note: `disguised as "${cloak.title}" — lasts 24 hours`,
      };
      recordRecentLinkDeploy(state, result);
      return res.json(result);
    }

    if (provider === "hosted-svg") {
      const filename = randomSchoolFilename("svg");
      const svg = buildCloakedSvgWrapper(targetUrls, cloak.title);
      mintedSvgMap.set(filename, { svg, createdAt: Date.now() });
      if (mintedSvgMap.size > 500) {
        const oldest = mintedSvgMap.keys().next().value;
        if (oldest) mintedSvgMap.delete(oldest);
      }
      const url = `${targetUrl}/s-link/${filename}`;
      const result = {
        ok: true,
        provider: "direct link(easily blockable)",
        url,
        filename,
        note: "ready right away (note: direct links are easier for school filters to block)",
      };
      recordRecentLinkDeploy(state, result);
      return res.json(result);
    }

    if (provider === "jsdelivr-svg") {
      const filename = randomSchoolFilename("svg");
      const svg = buildCloakedSvgWrapper(targetUrls, cloak.title);
      const deployed = await deploySvgToGithubJsdelivr(state, svg, filename);
      const result = {
        ok: true,
        provider: "jsdelivr + githack",
        url: deployed.url,
        altUrl: deployed.altUrl,
        filename,
        note: "hosted on jsdelivr + githack",
      };
      recordRecentLinkDeploy(state, result);
      return res.json(result);
    }

    if (provider === "oracle-svg") {
      const filename = randomSchoolFilename("svg");
      const svg = buildCloakedSvgWrapper(targetUrls, cloak.title);
      const deployed = await deploySvgToOracle(state, svg, filename);
      const result = {
        ok: true,
        provider: "oracle cloud",
        url: deployed.url,
        filename,
        note: "hosted on oracle cloud",
      };
      recordRecentLinkDeploy(state, result);
      return res.json(result);
    }

    if (provider === "mirror-pool") {
      const activePool = state.mirrorPool.filter((m) => m && m.active !== false);
      if (activePool.length === 0) {
        return res.status(400).json({ ok: false, error: "no extra mirrors are available right now" });
      }
      activePool.sort((a, b) => (a.claims || 0) - (b.claims || 0));
      const picked = activePool[0];
      picked.claims = (picked.claims || 0) + 1;
      saveLinkGenState(state);
      return res.json({
        ok: true,
        provider: "extra mirrors",
        url: picked.url,
        poolId: picked.id,
        note: picked.label || "backup mirror link",
      });
    }

    return res.status(400).json({ ok: false, error: "unknown link type" });
  } catch (err) {
    console.error("[links] generate error:", err?.message || err);
    return res.status(502).json({ ok: false, error: err?.message || "couldn't create link right now — try another option" });
  }
});

app.post("/api/links/report-blocked", (req, res) => {
  const url = String(req.body?.url || "").trim();
  if (!url) return res.status(400).json({ ok: false, error: "missing url" });
  const state = getLinkGenState();
  const item = state.mirrorPool.find((m) => m && m.url === url);
  if (item) {
    item.reports = (item.reports || 0) + 1;
    saveLinkGenState(state);
  }
  return res.json({ ok: true });
});

app.get("/api/admin/links/config", verifyAdmin, async (_req, res) => {
  await ensureChatMetaReadyAsync().catch(() => {});
  const state = getLinkGenState();
  res.json({
    ok: true,
    savedConfigs: (state.savedConfigs || []).map(sanitizeConfigRowForAdmin),
    mirrorPool: state.mirrorPool || [],
    recentDeploys: (state.recentDeploys || []).slice(0, 25),
  });
});

app.post("/api/admin/links/config", verifyAdmin, async (req, res) => {
  await ensureChatMetaReadyAsync().catch(() => {});
  const state = getLinkGenState();
  const body = req.body || {};

  if (body.addConfig && typeof body.addConfig === "object") {
    const cfg = body.addConfig;
    const type = String(cfg.type || "").trim();
    const label = String(cfg.label || "").trim().slice(0, 60);
    if (type === "target") {
      const targetUrl = String(cfg.targetUrl || "").trim();
      if (!/^https?:\/\//i.test(targetUrl)) {
        return res.status(400).json({ ok: false, error: "target url must start with https://" });
      }
      const existingOfType = state.savedConfigs.filter((c) => c.type === "target");
      const makePrimary = existingOfType.length === 0 || Boolean(cfg.makePrimary);
      if (makePrimary) {
        for (const c of state.savedConfigs) if (c.type === "target") c.isPrimary = false;
      }
      state.savedConfigs.push({
        id: crypto.randomBytes(4).toString("hex"),
        type: "target",
        label: label || targetUrl.replace(/^https?:\/\//i, ""),
        targetUrl,
        isPrimary: makePrimary,
        locked: false,
        createdAt: Date.now(),
      });
    } else if (type === "jsdelivr") {
      const githubRepo = String(cfg.githubRepo || "").trim();
      const githubBranch = String(cfg.githubBranch || "main").trim() || "main";
      const githubToken = String(cfg.githubToken || "").trim();
      if (!githubRepo.includes("/") || !githubToken) {
        return res.status(400).json({ ok: false, error: "enter both owner/repo and github token" });
      }
      const existingOfType = state.savedConfigs.filter((c) => c.type === "jsdelivr");
      const makePrimary = existingOfType.length === 0 || Boolean(cfg.makePrimary);
      if (makePrimary) {
        for (const c of state.savedConfigs) if (c.type === "jsdelivr") c.isPrimary = false;
      }
      state.savedConfigs.push({
        id: crypto.randomBytes(4).toString("hex"),
        type: "jsdelivr",
        label: label || githubRepo,
        githubRepo,
        githubBranch,
        githubToken,
        isPrimary: makePrimary,
        locked: false,
        createdAt: Date.now(),
      });
    } else if (type === "oracle") {
      const oracleParUrl = String(cfg.oracleParUrl || "").trim();
      if (!/^https?:\/\//i.test(oracleParUrl)) {
        return res.status(400).json({ ok: false, error: "oracle url must start with https://" });
      }
      const existingOfType = state.savedConfigs.filter((c) => c.type === "oracle");
      const makePrimary = existingOfType.length === 0 || Boolean(cfg.makePrimary);
      if (makePrimary) {
        for (const c of state.savedConfigs) if (c.type === "oracle") c.isPrimary = false;
      }
      state.savedConfigs.push({
        id: crypto.randomBytes(4).toString("hex"),
        type: "oracle",
        label: label || "oracle cloud bucket",
        oracleParUrl,
        isPrimary: makePrimary,
        locked: false,
        createdAt: Date.now(),
      });
    } else if (type === "boomurl") {
      const boomApiKey = String(cfg.boomApiKey || "").trim();
      if (!boomApiKey || !boomApiKey.startsWith("boom_sk_")) {
        return res.status(400).json({ ok: false, error: "enter a valid boomurl api key (starts with boom_sk_)" });
      }
      const existingOfType = state.savedConfigs.filter((c) => c.type === "boomurl");
      const makePrimary = existingOfType.length === 0 || Boolean(cfg.makePrimary);
      if (makePrimary) {
        for (const c of state.savedConfigs) if (c.type === "boomurl") c.isPrimary = false;
      }
      state.savedConfigs.push({
        id: crypto.randomBytes(4).toString("hex"),
        type: "boomurl",
        label: label || "boomurl api key",
        boomApiKey,
        isPrimary: makePrimary,
        locked: false,
        createdAt: Date.now(),
      });
    } else {
      return res.status(400).json({ ok: false, error: "invalid config type" });
    }
  }

  if (typeof body.setPrimaryConfigId === "string" && body.setPrimaryConfigId.trim()) {
    const target = state.savedConfigs.find((c) => c.id === body.setPrimaryConfigId);
    if (target) {
      for (const c of state.savedConfigs) {
        if (c.type === target.type) c.isPrimary = c.id === target.id;
      }
    }
  }

  if (typeof body.toggleLockConfigId === "string" && body.toggleLockConfigId.trim()) {
    const target = state.savedConfigs.find((c) => c.id === body.toggleLockConfigId);
    if (target) target.locked = !target.locked;
  }

  if (typeof body.deleteConfigId === "string" && body.deleteConfigId.trim()) {
    const target = state.savedConfigs.find((c) => c.id === body.deleteConfigId);
    if (target?.locked) {
      return res.status(400).json({ ok: false, error: "unlock this row before deleting it" });
    }
    state.savedConfigs = state.savedConfigs.filter((c) => c.id !== body.deleteConfigId);
  }

  if (typeof body.addMirrorsText === "string" && body.addMirrorsText.trim()) {
    const lines = body.addMirrorsText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^https?:\/\//i.test(l));
    const existing = new Set(state.mirrorPool.map((m) => m.url));
    for (const url of lines) {
      if (existing.has(url)) continue;
      existing.add(url);
      let label = "custom mirror";
      if (url.includes("script.google.com")) label = "google apps script";
      else if (url.includes("oraclecloud.com")) label = "oracle cloud";
      else if (url.includes("jsdelivr.net")) label = "jsdelivr";
      else if (url.includes("here.now")) label = "here.now";
      else if (url.includes("ship.place") || url.includes("ship.page")) label = "ship.page";
      else if (url.includes("boomurl.me")) label = "boomurl";
      state.mirrorPool.push({
        id: crypto.randomBytes(4).toString("hex"),
        url,
        label,
        active: true,
        locked: false,
        claims: 0,
        reports: 0,
        addedAt: Date.now(),
      });
    }
  }
  if (typeof body.toggleLockMirrorId === "string" && body.toggleLockMirrorId.trim()) {
    const item = state.mirrorPool.find((m) => m.id === body.toggleLockMirrorId);
    if (item) item.locked = !item.locked;
  }
  if (typeof body.removeMirrorId === "string" && body.removeMirrorId.trim()) {
    const item = state.mirrorPool.find((m) => m.id === body.removeMirrorId);
    if (item?.locked) {
      return res.status(400).json({ ok: false, error: "unlock this mirror before deleting it" });
    }
    state.mirrorPool = state.mirrorPool.filter((m) => m.id !== body.removeMirrorId);
  }
  if (typeof body.toggleMirrorId === "string" && body.toggleMirrorId.trim()) {
    const item = state.mirrorPool.find((m) => m.id === body.toggleMirrorId);
    if (item) item.active = item.active === false ? true : false;
  }

  const saved = saveLinkGenState(state);
  if (USE_SUPABASE_CLOUDSYNC && typeof persistKvKeyToSupabaseAsync === "function") {
    await persistKvKeyToSupabaseAsync(LINK_GEN_KV_KEY).catch((e) => {
      console.warn("[links] Aiven app_kv sync warning:", e?.message || e);
    });
  }
  res.json({
    ok: true,
    savedConfigs: (saved.savedConfigs || []).map(sanitizeConfigRowForAdmin),
    mirrorPool: saved.mirrorPool || [],
    recentDeploys: (saved.recentDeploys || []).slice(0, 25),
  });
});


// ==================== STREAM CATALOG APIs (Official AniList GraphQL + TMDB API / Open TMDB Catalog) ====================
const streamCatalogCache = new LRUCache({ max: 200, ttl: 1000 * 60 * 5 });

function proxyStreamCover(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  if (rawUrl.startsWith("/")) return rawUrl;
  if (/^https?:\/\//i.test(rawUrl)) {
    return `/!cover!/${encodeMochiToken(rawUrl)}/`;
  }
  return "";
}

app.post("/api/admin/links/boomurl/request-code", verifyAdmin, async (req, res) => {
  const email = String(req.body?.email || "").trim();
  if (!email || !email.includes("@")) return res.status(400).json({ ok: false, error: "enter a valid email" });
  try {
    const r = await fetch("https://boomurl.com/api/v1/keys/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
      signal: AbortSignal.timeout(12000),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return res.status(r.status).json({ ok: false, error: d?.error || "failed to send code" });
    return res.json({ ok: true });
  } catch (err) {
    return res.status(502).json({ ok: false, error: err?.message || "boomurl request failed" });
  }
});

app.post("/api/admin/links/boomurl/mint-key", verifyAdmin, async (req, res) => {
  const email = String(req.body?.email || "").trim();
  const code = String(req.body?.code || "").trim();
  if (!email || !code) return res.status(400).json({ ok: false, error: "enter both email and 6-digit code" });
  try {
    const r = await fetch("https://boomurl.com/api/v1/keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, code, label: "operation-cookie" }),
      signal: AbortSignal.timeout(12000),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d?.key) return res.status(r.status || 400).json({ ok: false, error: d?.error || "could not mint key" });
    return res.json({ ok: true, key: String(d.key) });
  } catch (err) {
    return res.status(502).json({ ok: false, error: err?.message || "boomurl mint failed" });
  }
});

// ── Global & Per-User Ads Control (Persisted in Aiven KV) ──
// -- Server-Side Game Health Checker & Auto-Hide Broken Games --
const BROKEN_GAMES_KV_KEY = "broken_games_v1";
const brokenGamesMap = new Map(); // normalizedUrl -> { name, status, checkedAt }
let brokenGamesLoaded = false;

async function ensureBrokenGamesLoaded() {
  if (brokenGamesLoaded) return;
  brokenGamesLoaded = true;
  try {
    if (typeof kvGetJson === "function") {
      const saved = await kvGetJson(BROKEN_GAMES_KV_KEY);
      if (saved && typeof saved === "object") {
        const now = Date.now();
        for (const [k, v] of Object.entries(saved)) {
          // Expire entries after 7 days so fixed games can come back automatically
          if (v && typeof v === "object" && now - Number(v.checkedAt || 0) < 7 * 86400 * 1000) {
            brokenGamesMap.set(k, v);
          }
        }
      }
    }
  } catch {}
}

async function persistBrokenGames() {
  try {
    if (typeof kvSetJson === "function") {
      const obj = {};
      for (const [k, v] of brokenGamesMap.entries()) obj[k] = v;
      await kvSetJson(BROKEN_GAMES_KV_KEY, obj);
    }
  } catch {}
}

app.get("/api/games/broken", async (_req, res) => {
  await ensureBrokenGamesLoaded();
  res.setHeader("Cache-Control", "public, max-age=60");
  res.json({ ok: true, brokenUrls: Array.from(brokenGamesMap.keys()) });
});

app.post("/api/games/check-health", express.json({ limit: "8kb" }), async (req, res) => {
  await ensureBrokenGamesLoaded();
  const rawUrl = String(req.body?.url || "").trim();
  const name = String(req.body?.name || "").trim().slice(0, 100);
  if (!rawUrl) return res.json({ ok: true });

  // Cached recent failure?
  const cached = brokenGamesMap.get(rawUrl);
  if (cached && Date.now() - Number(cached.checkedAt || 0) < 6 * 3600 * 1000) {
    return res.json({ ok: false, broken: true, status: cached.status || 404 });
  }

  try {
    let targetUrl = rawUrl;
    if (rawUrl.startsWith("/")) {
      const port = Number(process.env.PORT) || 3100;
      targetUrl = `http://127.0.0.1:${port}${rawUrl}`;
    } else if (!/^https?:\/\//i.test(rawUrl)) {
      return res.json({ ok: true });
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    let r = await fetch(targetUrl, { method: "HEAD", redirect: "follow", signal: ctrl.signal }).catch(() => null);
    if (!r || r.status === 405 || r.status === 501) {
      r = await fetch(targetUrl, { method: "GET", redirect: "follow", signal: ctrl.signal }).catch(() => null);
    }
    clearTimeout(timer);

    if (!r || r.status >= 400) {
      const st = r ? r.status : 0;
      brokenGamesMap.set(rawUrl, { name, status: st, checkedAt: Date.now() });
      if (brokenGamesMap.size > 1500) {
        const firstKey = brokenGamesMap.keys().next().value;
        if (firstKey) brokenGamesMap.delete(firstKey);
      }
      void persistBrokenGames();
      return res.json({ ok: false, broken: true, status: st });
    }
    if (brokenGamesMap.has(rawUrl)) {
      brokenGamesMap.delete(rawUrl);
      void persistBrokenGames();
    }
    return res.json({ ok: true, broken: false, status: r.status });
  } catch {
    return res.json({ ok: true });
  }
});

const ADS_CONFIG_KV_KEY = "ads_config_v1";
function normalizeAdsIp(raw) {
  const s = String(raw || "").split(",")[0].trim().replace(/^::ffff:/i, "").toLowerCase();
  if (!s || s === "unknown") return "";
  return s;
}
function getOnlineGuestIpList() {
  const seen = new Map();
  try {
    for (const c of liveClients.values()) {
      const uname = String(c?.username || "").trim();
      const ip = normalizeAdsIp(c?.ip || "");
      const isGuest = !uname || /^guest(?:[_\s-]|\d|$)/i.test(uname);
      if (!isGuest || !ip) continue;
      if (!seen.has(ip)) {
        seen.set(ip, { username: uname || "guest", ip });
      }
    }
  } catch {}
  return Array.from(seen.values()).slice(0, 80);
}
let adsConfigCache = {
  globalEnabled: true,
  guestsEnabled: true,
  disabledUsers: [],
  forcedUsers: [],
  disabledIps: [],
  forcedIps: [],
  loaded: false,
};

async function ensureAdsConfigLoaded() {
  if (adsConfigCache.loaded) return adsConfigCache;
  try {
    if (typeof kvGetJson === "function") {
      const saved = await kvGetJson(ADS_CONFIG_KV_KEY);
      if (saved && typeof saved === "object") {
        adsConfigCache = {
          globalEnabled: saved.globalEnabled !== false,
          guestsEnabled: saved.guestsEnabled !== false,
          disabledUsers: Array.isArray(saved.disabledUsers)
            ? [...new Set(saved.disabledUsers.map((u) => String(u || "").trim().toLowerCase()).filter(Boolean))]
            : [],
          forcedUsers: Array.isArray(saved.forcedUsers)
            ? [...new Set(saved.forcedUsers.map((u) => String(u || "").trim().toLowerCase()).filter(Boolean))]
            : [],
          disabledIps: Array.isArray(saved.disabledIps)
            ? [...new Set(saved.disabledIps.map((ip) => normalizeAdsIp(ip)).filter(Boolean))]
            : [],
          forcedIps: Array.isArray(saved.forcedIps)
            ? [...new Set(saved.forcedIps.map((ip) => normalizeAdsIp(ip)).filter(Boolean))]
            : [],
          loaded: true,
        };
        return adsConfigCache;
      }
    }
  } catch {}
  adsConfigCache.loaded = true;
  return adsConfigCache;
}

async function isOwnerOrAdminAdsReq(req) {
  const key = req.headers["x-admin-key"] || req.query.key;
  if (key && key === ADMIN_SECRET) return true;
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req, { allowUnmirroredJwt: USE_SUPABASE_CLOUDSYNC });
    if (authUser?.username) {
      const role = getUserChatRole(authUser.username);
      if (role === "owner" || role === "admin") return true;
    }
  } catch {}
  return false;
}

app.get("/api/ads/config", async (req, res) => {
  const cfg = await ensureAdsConfigLoaded();
  let userLower = String(req.query.user || "").trim().toLowerCase();
  let isAuthUser = false;
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req, { allowUnmirroredJwt: USE_SUPABASE_CLOUDSYNC });
    if (authUser?.username) {
      userLower = authUser.username.toLowerCase();
      isAuthUser = true;
    }
  } catch {}
  const clientIp = normalizeAdsIp(getClientIpSimple(req, req.socket));
  const isGuest = !isAuthUser && (!userLower || /^guest(?:[_\s-]|\d|$)/i.test(userLower));
  const forced = Boolean(
    (userLower && cfg.forcedUsers.includes(userLower)) ||
    (clientIp && cfg.forcedIps.includes(clientIp))
  );
  const disabled = Boolean(
    !cfg.globalEnabled ||
    (isGuest && cfg.guestsEnabled === false) ||
    (userLower && cfg.disabledUsers.includes(userLower)) ||
    (clientIp && cfg.disabledIps.includes(clientIp))
  );
  const adsEnabled = forced ? true : !disabled;
  res.json({
    ok: true,
    adsEnabled,
    override: forced ? "force_on" : (disabled ? "off" : "default"),
    globalEnabled: cfg.globalEnabled,
    guestsEnabled: cfg.guestsEnabled,
  });
});

app.get("/api/admin/ads/config", async (req, res) => {
  if (!(await isOwnerOrAdminAdsReq(req))) {
    return res.status(401).json({ ok: false, error: "unauthorized" });
  }
  const cfg = await ensureAdsConfigLoaded();
  res.json({
    ok: true,
    globalEnabled: cfg.globalEnabled,
    guestsEnabled: cfg.guestsEnabled,
    disabledUsers: cfg.disabledUsers,
    forcedUsers: cfg.forcedUsers,
    disabledIps: cfg.disabledIps,
    forcedIps: cfg.forcedIps,
    onlineGuests: getOnlineGuestIpList(),
  });
});

app.post("/api/admin/ads/config", async (req, res) => {
  if (!(await isOwnerOrAdminAdsReq(req))) {
    return res.status(401).json({ ok: false, error: "unauthorized" });
  }
  const cfg = await ensureAdsConfigLoaded();
  const body = req.body || {};
  if (typeof body.globalEnabled === "boolean") {
    cfg.globalEnabled = body.globalEnabled;
  }
  if (typeof body.guestsEnabled === "boolean") {
    cfg.guestsEnabled = body.guestsEnabled;
  }
  if (Array.isArray(body.disabledUsers)) {
    cfg.disabledUsers = [...new Set(body.disabledUsers.map((u) => String(u || "").trim().toLowerCase()).filter(Boolean))].slice(0, 500);
  }
  if (Array.isArray(body.forcedUsers)) {
    cfg.forcedUsers = [...new Set(body.forcedUsers.map((u) => String(u || "").trim().toLowerCase()).filter(Boolean))].slice(0, 500);
  }
  if (Array.isArray(body.disabledIps)) {
    cfg.disabledIps = [...new Set(body.disabledIps.map((ip) => normalizeAdsIp(ip)).filter(Boolean))].slice(0, 500);
  }
  if (Array.isArray(body.forcedIps)) {
    cfg.forcedIps = [...new Set(body.forcedIps.map((ip) => normalizeAdsIp(ip)).filter(Boolean))].slice(0, 500);
  }
  try {
    if (typeof kvSetJson === "function") {
      await kvSetJson(ADS_CONFIG_KV_KEY, {
        globalEnabled: cfg.globalEnabled,
        guestsEnabled: cfg.guestsEnabled,
        disabledUsers: cfg.disabledUsers,
        forcedUsers: cfg.forcedUsers,
        disabledIps: cfg.disabledIps,
        forcedIps: cfg.forcedIps,
      });
    }
  } catch (err) {
    console.warn("[ads-config] failed to persist to Aiven:", err?.message || err);
  }
  broadcastToClients(
    {
      type: "ads-config:updated",
      config: {
        globalEnabled: cfg.globalEnabled,
        guestsEnabled: cfg.guestsEnabled,
      },
    },
    "all",
  );
  res.json({
    ok: true,
    globalEnabled: cfg.globalEnabled,
    guestsEnabled: cfg.guestsEnabled,
    disabledUsers: cfg.disabledUsers,
    forcedUsers: cfg.forcedUsers,
    disabledIps: cfg.disabledIps,
    forcedIps: cfg.forcedIps,
    onlineGuests: getOnlineGuestIpList(),
  });
});

// ── Synced Watch Parties (Movies, TV Shows & Anime) ──
const watchPartyRooms = new Map(); // roomId -> room object
const WATCH_PARTY_TTL_MS = 3 * 60 * 60 * 1000;

async function resolveWatchPartyActor(req, res) {
  try {
    const authUser = await getAuthenticatedCloudSyncUser(req, { allowUnmirroredJwt: USE_SUPABASE_CLOUDSYNC });
    if (authUser?.username) return authUser.username;
  } catch {}
  const bodyUser = String(req.body?.username || req.query?.username || "").trim();
  const sig = extractDeviceSigFromReqSync(req);
  return resolveLockedGuestIdentity(req, res, {
    fingerprintId: sig.fingerprint_id,
    storageToken: sig.storage_token,
    requestedGuestName: bodyUser,
  });
}

function getWatchPartyParticipantProfile(username) {
  const clean = String(username || "guest").trim();
  const key = clean.toLowerCase();
  const prof = userProfiles.get(key) || {};
  const avatarUrl = typeof prof?.customization?.avatarUrl === "string" ? prof.customization.avatarUrl : "";
  const avatarColor = typeof prof?.customization?.avatarColor === "string" ? prof.customization.avatarColor : "";
  return {
    username: clean,
    avatarUrl,
    avatarColor,
  };
}

function serializeWatchParty(room) {
  const now = Date.now();
  // Prune participants inactive for > 45s
  for (const [k, p] of room.participants.entries()) {
    if (now - (p.lastSeen || 0) > 45000) {
      room.participants.delete(k);
    }
  }
  const livePosition =
    room.state === "playing"
      ? Math.max(0, Number(room.position || 0) + (now - Number(room.updatedAt || now)) / 1000)
      : Math.max(0, Number(room.position || 0));

  const participants = Array.from(room.participants.values())
    .sort((a, b) => {
      if (a.username.toLowerCase() === room.host.toLowerCase()) return -1;
      if (b.username.toLowerCase() === room.host.toLowerCase()) return 1;
      return (a.joinedAt || 0) - (b.joinedAt || 0);
    })
    .map((p) => {
      const prof = getWatchPartyParticipantProfile(p.username);
      return {
        username: p.username,
        isHost: p.username.toLowerCase() === room.host.toLowerCase(),
        avatarUrl: prof.avatarUrl || p.avatarUrl || "",
        avatarColor: prof.avatarColor || "",
      };
    });

  return {
    id: room.id,
    host: room.host,
    mediaKind: room.mediaKind,
    mediaId: room.mediaId,
    title: room.title,
    cover: room.cover,
    season: room.season,
    episode: room.episode,
    audio: room.audio,
    state: room.state,
    position: Number(room.position || 0),
    livePosition: Math.round(livePosition * 10) / 10,
    updatedAt: room.updatedAt,
    participants,
  };
}

function broadcastWatchParty(room) {
  const serialized = serializeWatchParty(room);
  broadcastToClients({ type: "watchparty-event", roomId: room.id, party: serialized }, "all");
  return serialized;
}

app.post("/api/watchparty/create", async (req, res) => {
  const host = await resolveWatchPartyActor(req, res);
  const body = req.body || {};
  const mediaKind = ["movie", "tv", "anime"].includes(String(body.mediaKind || "").toLowerCase())
    ? String(body.mediaKind).toLowerCase()
    : "movie";
  const mediaId = parseInt(String(body.mediaId || "0"), 10);
  const title = String(body.title || "").trim().slice(0, 140);
  const cover = String(body.cover || "").trim().slice(0, 500);
  const season = Math.max(1, parseInt(String(body.season || "1"), 10) || 1);
  const episode = Math.max(1, parseInt(String(body.episode || "1"), 10) || 1);
  const audio = String(body.audio || "sub").toLowerCase() === "dub" ? "dub" : "sub";

  if (!title || !Number.isFinite(mediaId) || mediaId <= 0) {
    return res.status(400).json({ ok: false, error: "Invalid media selection" });
  }

  const now = Date.now();
  // Prune expired rooms
  for (const [rid, r] of watchPartyRooms.entries()) {
    if (now - (r.updatedAt || r.createdAt || 0) > WATCH_PARTY_TTL_MS) {
      watchPartyRooms.delete(rid);
    }
  }

  const roomId = `wp_${crypto.randomBytes(5).toString("hex")}`;
  const room = {
    id: roomId,
    host,
    mediaKind,
    mediaId,
    title,
    cover,
    season,
    episode,
    audio,
    state: "waiting",
    position: 0,
    createdAt: now,
    updatedAt: now,
    participants: new Map(),
  };
  room.participants.set(host.toLowerCase(), {
    username: host,
    joinedAt: now,
    lastSeen: now,
  });
  watchPartyRooms.set(roomId, room);
  const party = broadcastWatchParty(room);
  return res.json({ ok: true, party });
});

app.get("/api/watchparty/:id", async (req, res) => {
  const roomId = String(req.params.id || "").trim();
  const room = watchPartyRooms.get(roomId);
  if (!room) return res.status(404).json({ ok: false, error: "Watch party ended or not found" });
  return res.json({ ok: true, party: serializeWatchParty(room) });
});

app.post("/api/watchparty/:id/join", async (req, res) => {
  const roomId = String(req.params.id || "").trim();
  const actor = await resolveWatchPartyActor(req, res);
  let room = watchPartyRooms.get(roomId);
  // If server restarted since the chat card was posted, recreate room seamlessly from card metadata
  if (!room && req.body?.fallbackCard) {
    const fc = req.body.fallbackCard;
    const mediaId = parseInt(String(fc.mediaId || "0"), 10);
    if (fc.title && Number.isFinite(mediaId) && mediaId > 0) {
      const now = Date.now();
      room = {
        id: roomId,
        host: String(fc.host || actor),
        mediaKind: ["movie", "tv", "anime"].includes(String(fc.mediaKind || "")) ? fc.mediaKind : "movie",
        mediaId,
        title: String(fc.title).slice(0, 140),
        cover: String(fc.cover || "").slice(0, 500),
        season: Math.max(1, parseInt(String(fc.season || "1"), 10) || 1),
        episode: Math.max(1, parseInt(String(fc.episode || "1"), 10) || 1),
        audio: String(fc.audio || "sub") === "dub" ? "dub" : "sub",
        state: "waiting",
        position: 0,
        createdAt: now,
        updatedAt: now,
        participants: new Map(),
      };
      watchPartyRooms.set(roomId, room);
    }
  }
  if (!room) return res.status(404).json({ ok: false, error: "Watch party not found" });

  const now = Date.now();
  const key = actor.toLowerCase();
  const prev = room.participants.get(key);
  room.participants.set(key, {
    username: actor,
    joinedAt: prev?.joinedAt || now,
    lastSeen: now,
  });
  const party = broadcastWatchParty(room);
  return res.json({ ok: true, party, actor });
});

app.post("/api/watchparty/:id/leave", async (req, res) => {
  const roomId = String(req.params.id || "").trim();
  const room = watchPartyRooms.get(roomId);
  if (!room) return res.json({ ok: true });
  const actor = await resolveWatchPartyActor(req, res);
  room.participants.delete(actor.toLowerCase());
  broadcastWatchParty(room);
  return res.json({ ok: true });
});

app.post("/api/watchparty/:id/control", async (req, res) => {
  const roomId = String(req.params.id || "").trim();
  const room = watchPartyRooms.get(roomId);
  if (!room) return res.status(404).json({ ok: false, error: "Watch party not found" });
  const actor = await resolveWatchPartyActor(req, res);
  if (actor.toLowerCase() !== room.host.toLowerCase()) {
    return res.status(403).json({ ok: false, error: "Only the host can control playback" });
  }

  const now = Date.now();
  const { action, position, season, episode, audio } = req.body || {};
  const existingP = room.participants.get(actor.toLowerCase());
  room.participants.set(actor.toLowerCase(), {
    username: actor,
    joinedAt: existingP?.joinedAt || now,
    lastSeen: now,
  });

  if (action === "play") {
    if (typeof position === "number" && Number.isFinite(position) && position >= 0) {
      room.position = position;
    }
    room.state = "playing";
    room.updatedAt = now;
  } else if (action === "pause") {
    if (typeof position === "number" && Number.isFinite(position) && position >= 0) {
      room.position = position;
    } else if (room.state === "playing") {
      room.position = Math.max(0, Number(room.position || 0) + (now - Number(room.updatedAt || now)) / 1000);
    }
    room.state = "waiting";
    room.updatedAt = now;
  } else if (action === "seek") {
    if (typeof position === "number" && Number.isFinite(position) && position >= 0) {
      room.position = position;
      room.updatedAt = now;
    }
  } else if (action === "sync") {
    if (typeof position === "number" && Number.isFinite(position) && position >= 0) {
      room.position = position;
      room.updatedAt = now;
    }
  } else if (action === "episode") {
    if (typeof season === "number" && season >= 1) room.season = Math.floor(season);
    if (typeof episode === "number" && episode >= 1) room.episode = Math.floor(episode);
    room.position = 0;
    room.updatedAt = now;
  } else if (action === "audio") {
    room.audio = String(audio || "sub").toLowerCase() === "dub" ? "dub" : "sub";
    room.updatedAt = now;
  }

  const party = broadcastWatchParty(room);
  return res.json({ ok: true, party });
});

app.post("/api/watchparty/:id/signal", async (req, res) => {
  const roomId = String(req.params.id || "").trim();
  const room = watchPartyRooms.get(roomId);
  if (!room) return res.status(404).json({ ok: false, error: "Watch party not found" });
  const from = await resolveWatchPartyActor(req, res);
  const to = String(req.body?.to || "").trim();
  const signalType = String(req.body?.signalType || "").trim();
  const payload = req.body?.payload ?? null;
  if (!to || !signalType) {
    return res.status(400).json({ ok: false, error: "Missing signal target or type" });
  }
  broadcastToClients(
    {
      type: "watchparty-signal",
      roomId,
      from,
      to,
      signalType,
      payload,
    },
    to,
  );
  return res.json({ ok: true });
});

app.get("/api/stream/status", async (_req, res) => {
  await ensureChatMetaReadyAsync().catch(() => {});
  const { takoKey, tmdbKey } = getStreamConfig();
  res.json({
    ok: true,
    takoConfigured: Boolean(takoKey),
    tmdbConfigured: Boolean(tmdbKey),
  });
});

app.get("/api/admin/stream/config", verifyAdmin, async (_req, res) => {
  await ensureChatMetaReadyAsync().catch(() => {});
  const { takoKey, tmdbKey } = getStreamConfig();
  res.json({
    ok: true,
    hasTakoKey: Boolean(takoKey),
    takoPreview: takoKey ? `${takoKey.slice(0, 6)}...${takoKey.slice(-4)}` : "",
    hasTmdbKey: Boolean(tmdbKey),
    tmdbPreview: tmdbKey ? `${tmdbKey.slice(0, 5)}...${tmdbKey.slice(-4)}` : "",
  });
});

app.post("/api/admin/stream/config", verifyAdmin, async (req, res) => {
  await ensureChatMetaReadyAsync().catch(() => {});
  const cur = kvGetJson(STREAM_CONFIG_KV_KEY, {}) || {};
  const body = req.body || {};
  if (typeof body.takoKey === "string" && body.takoKey.trim()) {
    cur.takoKey = body.takoKey.trim();
  }
  if (body.clearTakoKey === true) delete cur.takoKey;
  if (typeof body.tmdbKey === "string" && body.tmdbKey.trim()) {
    cur.tmdbKey = body.tmdbKey.trim();
  }
  if (body.clearTmdbKey === true) delete cur.tmdbKey;
  kvSetJson(STREAM_CONFIG_KV_KEY, cur);
  if (USE_SUPABASE_CLOUDSYNC && typeof persistKvKeyToSupabaseAsync === "function") {
    await persistKvKeyToSupabaseAsync(STREAM_CONFIG_KV_KEY).catch(() => {});
  }
  const { takoKey, tmdbKey } = getStreamConfig();
  res.json({
    ok: true,
    hasTakoKey: Boolean(takoKey),
    hasTmdbKey: Boolean(tmdbKey),
  });
});

// Official AniList GraphQL API (free, public, no key needed)
app.get("/api/stream/anime", async (req, res) => {
  const q = String(req.query.q || "").trim().slice(0, 100);
  const sortParam = String(req.query.sort || "trending").toLowerCase();
  const genre = String(req.query.genre || "").trim().slice(0, 40);
  const page = Math.max(1, Math.min(50, parseInt(String(req.query.page || "1"), 10) || 1));
  const cacheKey = `anime:${sortParam}:${genre}:${q}:${page}`;
  const hit = streamCatalogCache.get(cacheKey);
  if (hit) return res.json(hit);

  const sortMap = {
    trending: "TRENDING_DESC",
    popular: "POPULARITY_DESC",
    top: "SCORE_DESC",
    airing: "TRENDING_DESC",
  };
  const sortEnum = q ? "SEARCH_MATCH" : (sortMap[sortParam] || "TRENDING_DESC");
  const statusFilter = sortParam === "airing" && !q ? "RELEASING" : null;

  const gql = `query ($page: Int, $search: String, $genre: String, $sort: [MediaSort], $status: MediaStatus) {
    Page(page: $page, perPage: 24) {
      pageInfo { hasNextPage currentPage }
      media(type: ANIME, isAdult: false, search: $search, genre: $genre, sort: $sort, status: $status) {
        id
        title { english romaji }
        coverImage { large extraLarge }
        bannerImage
        averageScore
        episodes
        seasonYear
        status
        format
        genres
        description(asHtml: false)
      }
    }
  }`;
  const variables = {
    page,
    sort: [sortEnum],
    ...(q ? { search: q } : {}),
    ...(genre ? { genre } : {}),
    ...(statusFilter ? { status: statusFilter } : {}),
  };

  try {
    const r = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query: gql, variables }),
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) return res.status(502).json({ ok: false, error: `AniList returned ${r.status}` });
    const data = await r.json();
    const media = data?.data?.Page?.media || [];
    const items = media.map((m) => ({
      id: m.id,
      title: m.title?.english || m.title?.romaji || "Untitled",
      nativeTitle: m.title?.romaji || "",
      cover: proxyStreamCover(m.coverImage?.extraLarge || m.coverImage?.large || ""),
      banner: proxyStreamCover(m.bannerImage || ""),
      score: typeof m.averageScore === "number" ? Number((m.averageScore / 10).toFixed(1)) : null,
      episodes: m.episodes || null,
      year: m.seasonYear || null,
      status: String(m.status || "").toLowerCase().replace(/_/g, " "),
      format: m.format || "",
      genres: Array.isArray(m.genres) ? m.genres.slice(0, 4) : [],
      description: String(m.description || "").replace(/<[^>]+>/g, "").slice(0, 400),
    }));
    const payload = {
      ok: true,
      items,
      page,
      hasNextPage: Boolean(data?.data?.Page?.pageInfo?.hasNextPage),
    };
    streamCatalogCache.set(cacheKey, payload);
    return res.json(payload);
  } catch (err) {
    return res.status(502).json({ ok: false, error: err?.message || "Failed to load anime catalog" });
  }
});

// Official TMDB API v3 (when TMDB_API_KEY is set) or open TMDB catalog API fallback (zero scraping)
app.get("/api/stream/movies", async (req, res) => {
  await ensureChatMetaReadyAsync().catch(() => {});
  const type = String(req.query.type || "movie").toLowerCase() === "tv" ? "tv" : "movie";
  const sort = String(req.query.sort || "trending").toLowerCase();
  const q = String(req.query.q || "").trim().slice(0, 100);
  const page = Math.max(1, Math.min(20, parseInt(String(req.query.page || "1"), 10) || 1));
  const { tmdbKey } = getStreamConfig();
  const cacheKey = `movies:${tmdbKey ? "v3" : "open"}:${type}:${sort}:${q}:${page}`;
  const hit = streamCatalogCache.get(cacheKey);
  if (hit) return res.json(hit);

  try {
    if (tmdbKey) {
      let endpoint = "";
      const params = new URLSearchParams({ api_key: tmdbKey, language: "en-US", page: String(page), include_adult: "false" });
      if (q) {
        endpoint = `https://api.themoviedb.org/3/search/${type}`;
        params.set("query", q);
      } else if (sort === "top") {
        endpoint = `https://api.themoviedb.org/3/${type}/top_rated`;
      } else if (sort === "popular") {
        endpoint = `https://api.themoviedb.org/3/${type}/popular`;
      } else {
        endpoint = `https://api.themoviedb.org/3/trending/${type}/week`;
      }
      const r = await fetch(`${endpoint}?${params.toString()}`, { signal: AbortSignal.timeout(10000) });
      if (!r.ok) return res.status(502).json({ ok: false, error: `TMDB API returned ${r.status}` });
      const data = await r.json();
      const items = (data?.results || []).map((m) => ({
        id: m.id,
        type,
        title: m.title || m.name || "Untitled",
        cover: m.poster_path ? proxyStreamCover(`https://image.tmdb.org/t/p/w500${m.poster_path}`) : "",
        banner: m.backdrop_path ? proxyStreamCover(`https://image.tmdb.org/t/p/w780${m.backdrop_path}`) : "",
        score: typeof m.vote_average === "number" && m.vote_average > 0 ? Number(m.vote_average.toFixed(1)) : null,
        year: String(m.release_date || m.first_air_date || "").slice(0, 4) || null,
        description: String(m.overview || "").slice(0, 400),
      }));
      const payload = {
        ok: true,
        items,
        page,
        hasNextPage: page < Number(data?.total_pages || 1),
        source: "tmdb",
      };
      streamCatalogCache.set(cacheKey, payload);
      return res.json(payload);
    }

    // Zero-key official public API fallback:
    // - Trending browse uses open TMDB catalog API (direct TMDB IDs)
    // - Full search, Popular, and Top Rated use official Cinemeta API + Wikidata batch IMDb->TMDB ID resolution (zero scraping!)
    const addonType = type === "tv" ? "series" : "movie";
    if (!q && sort === "trending") {
      const skip = (page - 1) * 20;
      const url = `https://94c8cb9f702d-tmdb-addon.baby-beamup.club/catalog/${addonType}/tmdb.trending${skip > 0 ? `/skip=${skip}` : ""}.json`;
      const r = await fetch(url, { signal: AbortSignal.timeout(10000) });
      if (r.ok) {
        const data = await r.json();
        const items = (Array.isArray(data?.metas) ? data.metas : [])
          .map((m) => {
            const numId = Number(String(m?.id || "").replace(/^tmdb:/i, ""));
            if (!Number.isFinite(numId) || numId <= 0) return null;
            return {
              id: numId,
              type,
              title: m.name || "Untitled",
              cover: proxyStreamCover(m.poster || ""),
              banner: proxyStreamCover(m.background || ""),
              score: m.imdbRating ? Number(m.imdbRating) : null,
              year: String(m.releaseInfo || "").slice(0, 4) || null,
              description: String(m.description || "").slice(0, 400),
            };
          })
          .filter(Boolean);
        if (items.length > 0) {
          const payload = { ok: true, items, page, hasNextPage: items.length >= 18, source: "open-tmdb" };
          streamCatalogCache.set(cacheKey, payload);
          return res.json(payload);
        }
      }
    }

    // Cinemeta official catalog/search + Wikidata official batch IMDb -> TMDB ID resolver
    const cinemetaCatalog = sort === "top" && !q ? "imdbRating" : "top";
    const cinemetaUrl = q
      ? `https://v3-cinemeta.strem.io/catalog/${addonType}/top/search=${encodeURIComponent(q)}.json`
      : `https://v3-cinemeta.strem.io/catalog/${addonType}/${cinemetaCatalog}${page > 1 ? `/skip=${(page - 1) * 24}` : ""}.json`;
    const cRes = await fetch(cinemetaUrl, { signal: AbortSignal.timeout(9000) });
    if (!cRes.ok) return res.status(502).json({ ok: false, error: `Catalog returned ${cRes.status}` });
    const cData = await cRes.json();
    const rawMetas = (Array.isArray(cData?.metas) ? cData.metas : [])
      .filter((m) => m && typeof m.id === "string" && /^tt\d+$/.test(m.id))
      .slice(0, 24);

    if (rawMetas.length === 0) {
      const emptyPayload = { ok: true, items: [], page, hasNextPage: false, source: "cinemeta-wikidata" };
      streamCatalogCache.set(cacheKey, emptyPayload);
      return res.json(emptyPayload);
    }

    // Batch resolve all IMDb IDs -> exact TMDB numeric IDs in 1 Wikidata SPARQL call
    const imdbIds = rawMetas.map((m) => m.id);
    const prop = type === "tv" ? "wdt:P4983" : "wdt:P4947";
    const sparql = `SELECT ?imdb ?tmdb WHERE { VALUES ?imdb { ${imdbIds.map((id) => `"${id}"`).join(" ")} } ?item wdt:P345 ?imdb . ?item ${prop} ?tmdb . }`;
    const wdRes = await fetch(
      "https://query.wikidata.org/sparql?format=json&query=" + encodeURIComponent(sparql),
      {
        headers: {
          "User-Agent": "OperationCookie/1.0 (https://analytics.bakeryos.net)",
          Accept: "application/sparql-results+json",
        },
        signal: AbortSignal.timeout(9000),
      },
    );
    const imdbToTmdb = new Map();
    if (wdRes.ok) {
      const wdData = await wdRes.json().catch(() => ({}));
      for (const b of wdData?.results?.bindings || []) {
        const imdb = b?.imdb?.value;
        const tmdb = Number(b?.tmdb?.value);
        if (imdb && Number.isFinite(tmdb) && tmdb > 0 && !imdbToTmdb.has(imdb)) {
          imdbToTmdb.set(imdb, tmdb);
        }
      }
    }

    const items = rawMetas
      .map((m) => {
        const tmdbId = imdbToTmdb.get(m.id);
        if (!tmdbId) return null;
        return {
          id: tmdbId,
          type,
          title: m.name || "Untitled",
          cover: proxyStreamCover(m.poster || `https://images.metahub.space/poster/medium/${m.id}/img`),
          banner: proxyStreamCover(m.background || ""),
          score: m.imdbRating ? Number(m.imdbRating) : null,
          year: String(m.releaseInfo || "").slice(0, 4) || null,
          description: String(m.description || "").slice(0, 400),
        };
      })
      .filter(Boolean);

    const payload = {
      ok: true,
      items,
      page,
      hasNextPage: !q && rawMetas.length >= 20,
      source: "cinemeta-wikidata",
    };
    streamCatalogCache.set(cacheKey, payload);
    return res.json(payload);
  } catch (err) {
    return res.status(502).json({ ok: false, error: err?.message || "Failed to load movies/tv catalog" });
  }
});

// TV show seasons & episodes metadata (by TMDB ID)
app.get("/api/stream/tv/:id", async (req, res) => {
  await ensureChatMetaReadyAsync().catch(() => {});
  const id = parseInt(String(req.params.id || ""), 10);
  if (!Number.isFinite(id) || id <= 0) {
    return res.status(400).json({ ok: false, error: "Invalid TMDB show id" });
  }
  const cacheKey = `tv-meta:${id}`;
  const hit = streamCatalogCache.get(cacheKey);
  if (hit) return res.json(hit);

  const { tmdbKey } = getStreamConfig();
  try {
    if (tmdbKey) {
      const r = await fetch(`https://api.themoviedb.org/3/tv/${id}?api_key=${encodeURIComponent(tmdbKey)}&language=en-US`, {
        signal: AbortSignal.timeout(10000),
      });
      if (r.ok) {
        const d = await r.json();
        const seasons = (d?.seasons || [])
          .filter((s) => s && s.season_number > 0 && s.episode_count > 0)
          .map((s) => ({
            season: s.season_number,
            name: s.name || `Season ${s.season_number}`,
            episodes: Array.from({ length: s.episode_count }, (_, i) => ({
              episode: i + 1,
              title: `Episode ${i + 1}`,
            })),
          }));
        const payload = {
          ok: true,
          id,
          title: d.name || "TV Show",
          description: d.overview || "",
          seasons,
        };
        streamCatalogCache.set(cacheKey, payload);
        return res.json(payload);
      }
    }

    const r = await fetch(`https://94c8cb9f702d-tmdb-addon.baby-beamup.club/meta/series/tmdb:${id}.json`, {
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) return res.status(502).json({ ok: false, error: "Could not load seasons" });
    const d = await r.json();
    const bySeason = new Map();
    for (const v of d?.meta?.videos || []) {
      const sn = Number(v?.season);
      const ep = Number(v?.episode);
      if (!Number.isFinite(sn) || sn <= 0 || !Number.isFinite(ep) || ep <= 0) continue;
      if (!bySeason.has(sn)) bySeason.set(sn, []);
      bySeason.get(sn).push({ episode: ep, title: v.title || v.name || `Episode ${ep}` });
    }
    const seasons = Array.from(bySeason.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([season, episodes]) => ({
        season,
        name: `Season ${season}`,
        episodes: episodes.sort((a, b) => a.episode - b.episode),
      }));
    const payload = {
      ok: true,
      id,
      title: d?.meta?.name || "TV Show",
      description: d?.meta?.description || "",
      seasons,
    };
    streamCatalogCache.set(cacheKey, payload);
    return res.json(payload);
  } catch (err) {
    return res.status(502).json({ ok: false, error: err?.message || "Failed to load TV show info" });
  }
});


// ── Music Streaming (Real Charts + SoundCloud Full-Track Pass-Through + LRCLIB) ──
// No audio files are stored or hosted — streams pass through in real time.
let scClientIdCache = { id: "", fetchedAt: 0 };
const SC_CLIENT_ID_TTL_MS = 6 * 60 * 60 * 1000;

async function getSoundCloudClientId(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && scClientIdCache.id && now - scClientIdCache.fetchedAt < SC_CLIENT_ID_TTL_MS) {
    return scClientIdCache.id;
  }
  const homeRes = await fetch("https://soundcloud.com", {
    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36" },
    signal: AbortSignal.timeout(10000),
  });
  if (!homeRes.ok) throw new Error(`SoundCloud init failed (${homeRes.status})`);
  const html = await homeRes.text();
  const scriptUrls = [...html.matchAll(/src="(https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js)"/g)].map((m) => m[1]);
  for (const u of scriptUrls.slice(-6).reverse()) {
    try {
      const js = await fetch(u, { signal: AbortSignal.timeout(8000) }).then((r) => r.text());
      const m = js.match(/client_id[:=]"([a-zA-Z0-9]{20,40})"/);
      if (m && m[1]) {
        scClientIdCache = { id: m[1], fetchedAt: now };
        return m[1];
      }
    } catch {}
  }
  throw new Error("Could not obtain SoundCloud client_id");
}

async function scApiFetch(pathWithQuery) {
  let cid = await getSoundCloudClientId(false);
  const sep = pathWithQuery.includes("?") ? "&" : "?";
  let r = await fetch(`https://api-v2.soundcloud.com${pathWithQuery}${sep}client_id=${encodeURIComponent(cid)}`, {
    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
    signal: AbortSignal.timeout(10000),
  });
  if (r.status === 401 || r.status === 403) {
    cid = await getSoundCloudClientId(true);
    r = await fetch(`https://api-v2.soundcloud.com${pathWithQuery}${sep}client_id=${encodeURIComponent(cid)}`, {
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
      signal: AbortSignal.timeout(10000),
    });
  }
  return { r, cid };
}

function isAllowedSoundCloudMediaHost(urlStr) {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== "https:") return false;
    const h = u.hostname.toLowerCase();
    // Block SoundCloud audio-ad / promoted endpoints (BetterSoundCloud rule)
    if (/audio-ads|\/promoted\/|promoted\.soundcloud\.com/i.test(urlStr)) return false;
    return (
      h.endsWith(".sndcdn.com") ||
      h.endsWith(".soundcloud.cloud") ||
      h === "sndcdn.com" ||
      h === "soundcloud.cloud"
    );
  } catch {
    return false;
  }
}

function pickFullUnencryptedTranscoding(track) {
  const transcodings = Array.isArray(track?.media?.transcodings) ? track.media.transcodings : [];
  return (
    transcodings.find((x) => !x.snipped && x.format?.protocol === "progressive") ||
    transcodings.find((x) => !x.snipped && x.format?.protocol === "hls" && x.preset === "aac_160k") ||
    transcodings.find((x) => !x.snipped && x.format?.protocol === "hls" && /mpeg|mp3/i.test(x.format?.mime_type || "")) ||
    transcodings.find((x) => !x.snipped && x.format?.protocol === "hls") ||
    null
  );
}

function normalizeScTrack(t) {
  if (!t || t.kind !== "track" || !t.id || t.policy === "BLOCK") return null;
  const transcodings = Array.isArray(t.media?.transcodings) ? t.media.transcodings : [];
  const fullTr = pickFullUnencryptedTranscoding(t);
  const durSec = Math.round(Number(t.duration || 0) / 1000);
  const isSnipped = Boolean(
    t.policy === "SNIP" ||
      (transcodings.length > 0 && transcodings.every((tr) => tr.snipped)) ||
      (durSec > 0 && durSec <= 32 && t.monetization_model === "SUB_HIGH_TIER"),
  );
  const rawArt = t.artwork_url || t.user?.avatar_url || "";
  const artwork = rawArt ? rawArt.replace(/-large\./i, "-t500x500.") : "";
  return {
    id: String(t.id),
    scId: Number(t.id),
    source: "soundcloud",
    title: String(t.title || "Untitled Track").trim(),
    artist: String(t.user?.username || "Unknown Artist").trim(),
    album: "",
    artwork,
    duration: durSec,
    genre: String(t.genre || "").trim(),
    plays: Number(t.playback_count || 0),
    permalinkUrl: String(t.permalink_url || ""),
    isPreview: isSnipped,
    hasDirectFull: Boolean(fullTr),
  };
}

function normalizeDeezerTrack(t) {
  if (!t || !t.id || !t.title) return null;
  const artwork =
    t.album?.cover_xl ||
    t.album?.cover_big ||
    t.album?.cover_medium ||
    t.artist?.picture_big ||
    "";
  return {
    id: `dz_${t.id}`,
    scId: null,
    source: "chart",
    title: String(t.title_short || t.title || "").trim(),
    artist: String(t.artist?.name || "Unknown Artist").trim(),
    album: String(t.album?.title || "").trim(),
    artwork,
    duration: Number(t.duration || 0),
    genre: "",
    plays: Number(t.rank || 0),
    permalinkUrl: "",
    isPreview: false,
    hasDirectFull: true,
  };
}

const DEEZER_GENRE_CHARTS = {
  trending: 0,
  "hip-hop": 116,
  pop: 132,
  rnb: 165,
  electronic: 106,
  rock: 152,
  alternative: 85,
};

async function fetchDeezerChart(genreKey, limit = 24) {
  const gid = DEEZER_GENRE_CHARTS[genreKey] ?? 0;
  const cacheKey = `dz:chart:${gid}:${limit}`;
  const hit = streamCatalogCache.get(cacheKey);
  if (hit) return hit;
  const r = await fetch(`https://api.deezer.com/chart/${gid}/tracks?limit=${limit}`, {
    headers: { "User-Agent": "OperationCookie/3.6" },
    signal: AbortSignal.timeout(9000),
  });
  if (!r.ok) return [];
  const d = await r.json();
  const seen = new Set();
  const out = [];
  for (const raw of d?.data || []) {
    const t = normalizeDeezerTrack(raw);
    if (!t || t.duration < 45) continue;
    const dedup = `${t.title.toLowerCase()}|${t.artist.toLowerCase()}`;
    if (seen.has(dedup)) continue;
    seen.add(dedup);
    out.push(t);
  }
  streamCatalogCache.set(cacheKey, out);
  return out;
}

// Main Discover Home (real mainstream charts across genres)
app.get("/api/music/home", async (_req, res) => {
  const cacheKey = "music:home:v2";
  const hit = streamCatalogCache.get(cacheKey);
  if (hit) return res.json(hit);

  try {
    const [topCharts, hipHop, pop, rnb, electronic] = await Promise.all([
      fetchDeezerChart("trending", 20).catch(() => []),
      fetchDeezerChart("hip-hop", 15).catch(() => []),
      fetchDeezerChart("pop", 15).catch(() => []),
      fetchDeezerChart("rnb", 15).catch(() => []),
      fetchDeezerChart("electronic", 15).catch(() => []),
    ]);
    const payload = {
      ok: true,
      shelves: [
        { id: "trending", title: "top charts", items: topCharts },
        { id: "hip-hop", title: "hip-hop & rap", items: hipHop },
        { id: "pop", title: "pop hits", items: pop },
        { id: "rnb", title: "r&b & soul", items: rnb },
        { id: "electronic", title: "electronic & dance", items: electronic },
      ].filter((s) => s.items.length > 0),
    };
    streamCatalogCache.set(cacheKey, payload);
    return res.json(payload);
  } catch (err) {
    return res.status(502).json({ ok: false, error: err?.message || "Failed to load charts", shelves: [] });
  }
});

app.get("/api/music/discover", async (req, res) => {
  const genre = String(req.query.genre || "trending").toLowerCase().trim();
  try {
    if (genre in DEEZER_GENRE_CHARTS) {
      const items = await fetchDeezerChart(genre, 30);
      return res.json({ ok: true, genre, items });
    }
    // SoundCloud-native genres (lofi, phonk, anime) — filter out 30s previews
    const SC_EXTRA = {
      lofi: "lofi chill beats study full",
      phonk: "drift phonk brazilian",
      anime: "anime opening ost full",
    };
    const q = SC_EXTRA[genre] || genre;
    const cacheKey = `sc:discover2:${genre}`;
    const hit = streamCatalogCache.get(cacheKey);
    if (hit) return res.json(hit);
    const { r } = await scApiFetch(`/search/tracks?q=${encodeURIComponent(q)}&limit=40`);
    if (!r.ok) return res.json({ ok: true, genre, items: [] });
    const data = await r.json();
    const seen = new Set();
    const items = [];
    for (const raw of data?.collection || []) {
      const t = normalizeScTrack(raw);
      if (!t || t.isPreview || !t.hasDirectFull || t.duration < 50 || seen.has(t.id)) continue;
      seen.add(t.id);
      items.push(t);
    }
    items.sort((a, b) => (b.plays || 0) - (a.plays || 0));
    const payload = { ok: true, genre, items: items.slice(0, 30) };
    streamCatalogCache.set(cacheKey, payload);
    return res.json(payload);
  } catch (err) {
    return res.status(502).json({ ok: false, error: err?.message || "Failed to load music", items: [] });
  }
});

app.get("/api/music/search", async (req, res) => {
  const q = String(req.query.q || "").trim();
  const mode = String(req.query.mode || "all").toLowerCase();
  if (!q) return res.json({ ok: true, items: [], scItems: [] });
  const cacheKey = `music:search2:${mode}:${q.toLowerCase()}`;
  const hit = streamCatalogCache.get(cacheKey);
  if (hit) return res.json(hit);

  try {
    const [dzList, scList] = await Promise.all([
      mode === "soundcloud"
        ? Promise.resolve([])
        : fetch(`https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=18`, {
            headers: { "User-Agent": "OperationCookie/3.6" },
            signal: AbortSignal.timeout(8000),
          })
            .then((r) => (r.ok ? r.json() : { data: [] }))
            .then((d) => {
              const seen = new Set();
              const out = [];
              for (const raw of d?.data || []) {
                const t = normalizeDeezerTrack(raw);
                if (!t || t.duration < 40) continue;
                const k = `${t.title.toLowerCase()}|:${t.artist.toLowerCase()}`;
                if (seen.has(k)) continue;
                seen.add(k);
                out.push(t);
              }
              return out;
            })
            .catch(() => []),
      scApiFetch(`/search/tracks?q=${encodeURIComponent(q)}&limit=36`)
        .then(async ({ r }) => {
          if (!r.ok) return [];
          const data = await r.json();
          const seen = new Set();
          const out = [];
          for (const raw of data?.collection || []) {
            const t = normalizeScTrack(raw);
            // Never return 30-second Go+ SNIP previews in search results!
            if (!t || t.isPreview || !t.hasDirectFull || t.duration < 40 || seen.has(t.id)) continue;
            seen.add(t.id);
            out.push(t);
          }
          return out.slice(0, 24);
        })
        .catch(() => []),
    ]);

    const payload = {
      ok: true,
      items: mode === "soundcloud" ? scList : dzList.length > 0 ? dzList : scList,
      scItems: scList,
    };
    streamCatalogCache.set(cacheKey, payload);
    return res.json(payload);
  } catch (err) {
    return res.status(502).json({ ok: false, error: err?.message || "Search failed", items: [], scItems: [] });
  }
});

app.get("/api/music/related/:id", async (req, res) => {
  const rawId = String(req.params.id || "");
  if (rawId.startsWith("dz_")) {
    // Return top chart tracks as radio queue for chart songs
    try {
      const items = await fetchDeezerChart("trending", 20);
      return res.json({ ok: true, items: items.filter((x) => x.id !== rawId).slice(0, 12) });
    } catch {
      return res.json({ ok: true, items: [] });
    }
  }
  const id = parseInt(rawId, 10);
  if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ ok: false, items: [] });
  const cacheKey = `sc:related2:${id}`;
  const hit = streamCatalogCache.get(cacheKey);
  if (hit) return res.json(hit);

  try {
    const { r } = await scApiFetch(`/tracks/${id}/related?limit=18`);
    if (!r.ok) return res.json({ ok: true, items: [] });
    const data = await r.json();
    const items = [];
    const seen = new Set([String(id)]);
    for (const raw of data?.collection || []) {
      const t = normalizeScTrack(raw);
      if (!t || seen.has(t.id) || t.isPreview || !t.hasDirectFull || t.duration < 45) continue;
      seen.add(t.id);
      items.push(t);
    }
    const payload = { ok: true, items: items.slice(0, 12) };
    streamCatalogCache.set(cacheKey, payload);
    return res.json(payload);
  } catch {
    return res.json({ ok: true, items: [] });
  }
});

async function resolveSoundCloudTranscodingToResponse(track, cid) {
  const pick = pickFullUnencryptedTranscoding(track);
  if (!pick || !pick.url) return null;
  const authParam = track.track_authorization
    ? `&track_authorization=${encodeURIComponent(track.track_authorization)}`
    : "";
  const resolveRes = await fetch(`${pick.url}?client_id=${encodeURIComponent(cid)}${authParam}`, {
    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
    signal: AbortSignal.timeout(10000),
  });
  if (!resolveRes.ok) return null;
  const resolved = await resolveRes.json();
  const mediaUrl = String(resolved?.url || "");
  if (!mediaUrl || !isAllowedSoundCloudMediaHost(mediaUrl)) return null;

  if (pick.format?.protocol === "progressive") {
    return {
      ok: true,
      mode: "audio",
      url: `/api/music/relay?u=${encodeURIComponent(mediaUrl)}`,
      mime: pick.format?.mime_type || "audio/mpeg",
      duration: Math.round(Number(track.duration || 0) / 1000),
    };
  }
  return {
    ok: true,
    mode: "hls",
    url: `/api/music/hls?u=${encodeURIComponent(mediaUrl)}`,
    mime: pick.format?.mime_type || "application/vnd.apple.mpegurl",
    duration: Math.round(Number(track.duration || 0) / 1000),
  };
}

async function findBestFullSoundCloudMatch(title, artist, expectedDurationSec = 0) {
  const cleanTitle = String(title || "")
    .replace(/\s*[\(\[](?:feat\.?|ft\.?|with|remaster(?:ed)?|deluxe|explicit|clean|official|single|radio|album|bonus|from\s+[^\)\]]*)[^\)\]]*[\)\]]/gi, "")
    .replace(/\s*[-–—]\s*(?:remaster(?:ed)?|\d{4}\s+remaster|radio\s+edit|single\s+version|album\s+version).*$/i, "")
    .trim();
  const cleanArtist = String(artist || "").trim();
  if (!cleanTitle) return null;

  const norm = (s) =>
    String(s || "")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();

  const titleNorm = norm(cleanTitle);
  const artistNorm = norm(cleanArtist);
  const primaryArtist = artistNorm.split(/\s+(?:feat|ft|x|and|with)\s+|[,&]/)[0].trim() || artistNorm;
  const origCombined = norm(`${title} ${artist}`);

  const UNWANTED_RE =
    /\b(remix|remixes|rmx|flip|edit|mashup|bootleg|rework|refix|club mix|extended mix|vip|sped up|speed up|slowed|reverb|nightcore|daycore|8d|bass boosted|cover|acoustic|live|karaoke|instrumental|type beat|beat|lofi|lo fi|lo-fi|phonk|tiktok|parody|ai cover|ai version|piano|guitar|violin|orchestra|karaoke|tribute|ringtone|pitched|chopped|screwed|jersey club|hardstyle|techno|house mix|drill)\b/i;
  const wantsSpecial = UNWANTED_RE.test(origCombined);

  const queries = [`${cleanTitle} ${cleanArtist}`.trim()];
  if (cleanArtist) queries.push(`${cleanTitle} ${primaryArtist} original`.trim());

  let cid = "";
  const pool = new Map();
  for (const q of queries) {
    try {
      const res = await scApiFetch(`/search/tracks?q=${encodeURIComponent(q)}&limit=35`);
      cid = res.cid;
      if (!res.r.ok) continue;
      const data = await res.json();
      for (const raw of data?.collection || []) {
        if (!raw || raw.kind !== "track" || !raw.id || raw.policy === "BLOCK") continue;
        if (!pool.has(raw.id)) pool.set(raw.id, raw);
      }
      if (pool.size >= 30) break;
    } catch {}
  }

  const scoreCandidate = (raw, isDirectUnencrypted) => {
    const dur = Math.round(Number(raw.duration || 0) / 1000);
    if (dur < 45) return -1e9;

    const rawTitle = String(raw.title || "");
    const rawUser = String(raw.user?.username || "");
    const tNorm = norm(rawTitle);
    const uNorm = norm(rawUser);

    let score = 0;

    // 1. Title similarity
    if (tNorm === titleNorm || tNorm === `${artistNorm} ${titleNorm}` || tNorm === `${titleNorm} ${artistNorm}`) {
      score += 130;
    } else if (tNorm.includes(titleNorm)) {
      score += 85;
      // Penalize extra noise words in title (e.g. "Song Name (Random DJ Remix 2025)")
      const extraChars = Math.max(0, tNorm.length - titleNorm.length - artistNorm.length);
      score -= Math.min(45, Math.floor(extraChars * 0.9));
    } else {
      // Check word overlap
      const tWords = titleNorm.split(" ").filter((w) => w.length > 1);
      const matched = tWords.filter((w) => tNorm.includes(w)).length;
      if (tWords.length > 0 && matched / tWords.length < 0.65) {
        return -1e9; // Completely wrong song
      }
      score += 30;
    }

    // 2. Artist match (huge bonus if uploaded by the actual artist)
    if (primaryArtist) {
      if (uNorm === primaryArtist || uNorm === artistNorm) {
        score += 140;
      } else if (uNorm.includes(primaryArtist) || primaryArtist.includes(uNorm)) {
        score += 85;
      } else if (tNorm.includes(primaryArtist)) {
        score += 55;
      } else {
        score -= 45;
      }
    }

    // 3. Duration match against real studio length
    if (expectedDurationSec > 45) {
      const diff = Math.abs(dur - expectedDurationSec);
      if (diff <= 5) score += 110;
      else if (diff <= 12) score += 75;
      else if (diff <= 22) score += 35;
      else if (diff <= 40) score -= 20;
      else score -= 95;
    }

    // 4. Heavy penalty for remixes / covers / edits / weird uploads unless explicitly searched
    if (!wantsSpecial) {
      if (UNWANTED_RE.test(rawTitle)) score -= 240;
      if (/\b(remix|remixes|covers?|karaoke|nightcore|slowed|sped up|dj\s|bootleg|edits?)\b/i.test(rawUser)) {
        score -= 160;
      }
    }

    // 5. Mild popularity tie-breaker + prefer direct unencrypted when quality is comparable
    score += Math.min(20, Math.log10(Math.max(10, Number(raw.playback_count || 10))) * 3.5);
    if (isDirectUnencrypted) score += 25;

    return score;
  };

  let bestDirect = null;
  let bestDirectScore = -1e9;
  let bestWidget = null;
  let bestWidgetScore = -1e9;

  for (const raw of pool.values()) {
    const dur = Math.round(Number(raw.duration || 0) / 1000);
    const isSnipped = Boolean(raw.policy === "SNIP" || dur <= 35);
    if (isSnipped) continue;

    const tr = pickFullUnencryptedTranscoding(raw);
    if (tr) {
      const sc = scoreCandidate(raw, true);
      if (sc > bestDirectScore) {
        bestDirectScore = sc;
        bestDirect = raw;
      }
    } else if (Array.isArray(raw.media?.transcodings) && raw.media.transcodings.length > 0) {
      const sc = scoreCandidate(raw, false);
      if (sc > bestWidgetScore) {
        bestWidgetScore = sc;
        bestWidget = raw;
      }
    }
  }

  // If the best direct unencrypted track is a clean original match, stream it natively (EQ + visualizer + 0 ads)
  if (bestDirect && (bestDirectScore >= 80 || bestDirectScore >= bestWidgetScore - 60)) {
    const directRes = await resolveSoundCloudTranscodingToResponse(bestDirect, cid);
    if (directRes) return directRes;
  }

  // If the only clean original is DRM-protected (not snipped!), play the real original via hidden SoundCloud Widget
  if (bestWidget && bestWidgetScore >= 60) {
    return {
      ok: true,
      mode: "widget",
      trackId: Number(bestWidget.id),
      permalinkUrl: bestWidget.permalink_url || `https://api.soundcloud.com/tracks/${bestWidget.id}`,
      duration: Math.round(Number(bestWidget.duration || 0) / 1000),
    };
  }

  // Last fallback: try bestDirect even if lower confidence, then bestWidget
  if (bestDirect && bestDirectScore > -100) {
    const directRes = await resolveSoundCloudTranscodingToResponse(bestDirect, cid);
    if (directRes) return directRes;
  }
  if (bestWidget && bestWidgetScore > -100) {
    return {
      ok: true,
      mode: "widget",
      trackId: Number(bestWidget.id),
      permalinkUrl: bestWidget.permalink_url || `https://api.soundcloud.com/tracks/${bestWidget.id}`,
      duration: Math.round(Number(bestWidget.duration || 0) / 1000),
    };
  }

  return null;
}

async function findYouTubeMusicVideoIds(title, artist) {
  const cleanTitle = String(title || "")
    .replace(/\s*[\(\[](?:remaster(?:ed)?|deluxe|explicit|clean|official|single|radio|album|bonus)[^\)\]]*[\)\]]/gi, "")
    .trim();
  const q = `${cleanTitle} ${String(artist || "").trim()}`.trim();
  if (!q) return [];
  const cacheKey = `ytm:vids2:${q.toLowerCase()}`;
  const hit = streamCatalogCache.get(cacheKey);
  if (hit) return hit;

  const collected = [];
  const seen = new Set();
  const extractIds = (txt) => {
    for (const m of txt.matchAll(/"videoId":"([a-zA-Z0-9_-]{11})"/g)) {
      const id = m[1];
      if (!seen.has(id)) {
        seen.add(id);
        collected.push(id);
        if (collected.length >= 6) break;
      }
    }
  };

  try {
    // Official YouTube Music Songs filter returns exact studio originals first
    const r = await fetch("https://music.youtube.com/youtubei/v1/search?prettyPrint=false", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
      },
      body: JSON.stringify({
        context: {
          client: { clientName: "WEB_REMIX", clientVersion: "1.20250101.01.00", hl: "en", gl: "US" },
        },
        query: q,
        params: "EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D",
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (r.ok) extractIds(await r.text());

    if (collected.length < 3) {
      const r2 = await fetch("https://music.youtube.com/youtubei/v1/search?prettyPrint=false", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        },
        body: JSON.stringify({
          context: {
            client: { clientName: "WEB_REMIX", clientVersion: "1.20250101.01.00", hl: "en", gl: "US" },
          },
          query: `${q} official audio`,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (r2.ok) extractIds(await r2.text());
    }
  } catch {}

  if (collected.length > 0) {
    streamCatalogCache.set(cacheKey, collected);
  }
  return collected;
}

async function findYouTubeMusicVideoId(title, artist) {
  const list = await findYouTubeMusicVideoIds(title, artist);
  return list[0] || null;
}

app.get("/api/music/yt-fallback", async (req, res) => {
  const title = String(req.query.title || "").trim();
  const artist = String(req.query.artist || "").trim();
  const duration = Number(req.query.duration || 0);
  const vids = await findYouTubeMusicVideoIds(title, artist);
  if (!vids.length) return res.status(404).json({ ok: false, error: "No fallback video found" });
  return res.json({ ok: true, mode: "youtube", videoId: vids[0], altVideoIds: vids.slice(1, 5), duration });
});

app.get("/api/music/play", async (req, res) => {
  const rawId = String(req.query.id || "").trim();
  const title = String(req.query.title || "").trim();
  const artist = String(req.query.artist || "").trim();
  const expectedDur = Number(req.query.duration || 0);

  try {
    // 1. If a direct numeric SoundCloud track ID was passed, try its direct full stream first
    if (/^\d+$/.test(rawId)) {
      const { r, cid } = await scApiFetch(`/tracks/${rawId}`);
      if (r.ok) {
        const track = await r.json();
        const dur = Math.round(Number(track?.duration || 0) / 1000);
        if (track?.policy !== "SNIP" && dur > 35) {
          const direct = await resolveSoundCloudTranscodingToResponse(track, cid);
          if (direct) return res.json(direct);
        }
        // If it was a 30s Go+ SNIP preview or DRM-only, fall through to full-length SoundCloud match!
        const fallback = await findBestFullSoundCloudMatch(
          title || track?.title,
          artist || track?.user?.username,
          expectedDur || dur,
        );
        if (fallback && fallback.mode !== "widget") return res.json(fallback);
        const ytmVids = await findYouTubeMusicVideoIds(title || track?.title, artist || track?.user?.username);
        if (ytmVids.length > 0) return res.json({ ok: true, mode: "youtube", videoId: ytmVids[0], altVideoIds: ytmVids.slice(1, 5), duration: expectedDur || dur || 0 });
        if (fallback) return res.json(fallback);
        return res.json({
          ok: true,
          mode: "widget",
          trackId: Number(rawId),
          permalinkUrl: track?.permalink_url || `https://api.soundcloud.com/tracks/${rawId}`,
        });
      }
    }

    // 2. Chart / Studio track -> try high-confidence SoundCloud original first, else official YouTube Music studio track
    const matched = await findBestFullSoundCloudMatch(title, artist, expectedDur);
    if (matched && matched.mode !== "widget") return res.json(matched);

    const ytmVids = await findYouTubeMusicVideoIds(title, artist);
    if (ytmVids.length > 0) {
      return res.json({
        ok: true,
        mode: "youtube",
        videoId: ytmVids[0],
        altVideoIds: ytmVids.slice(1, 5),
        duration: expectedDur || 0,
      });
    }

    if (matched) return res.json(matched);

    return res.status(404).json({ ok: false, error: "Could not find a full playable stream for this song" });
  } catch (err) {
    return res.status(502).json({ ok: false, error: err?.message || "Failed to resolve audio stream" });
  }
});

// Keep legacy /api/music/stream/:id working seamlessly too
app.get("/api/music/stream/:id", async (req, res) => {
  const id = String(req.params.id || "");
  req.query.id = id;
  const title = String(req.query.title || "");
  const artist = String(req.query.artist || "");
  const expectedDur = Number(req.query.duration || 0);
  try {
    if (/^\d+$/.test(id)) {
      const { r, cid } = await scApiFetch(`/tracks/${id}`);
      if (r.ok) {
        const track = await r.json();
        const dur = Math.round(Number(track?.duration || 0) / 1000);
        if (track?.policy !== "SNIP" && dur > 35) {
          const direct = await resolveSoundCloudTranscodingToResponse(track, cid);
          if (direct) return res.json(direct);
        }
        const fallback = await findBestFullSoundCloudMatch(title || track?.title, artist || track?.user?.username, expectedDur);
        if (fallback) return res.json(fallback);
      }
    }
    const matched = await findBestFullSoundCloudMatch(title, artist, expectedDur);
    if (matched) return res.json(matched);
    return res.status(404).json({ ok: false, error: "No full stream found" });
  } catch (err) {
    return res.status(502).json({ ok: false, error: err?.message || "Stream error" });
  }
});

app.get("/api/music/hls", async (req, res) => {
  const u = String(req.query.u || "");
  if (!isAllowedSoundCloudMediaHost(u)) {
    return res.status(400).send("Invalid media URL");
  }
  try {
    const upstream = await fetch(u, {
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
      signal: AbortSignal.timeout(10000),
    });
    if (!upstream.ok) return res.status(upstream.status).send("Upstream HLS error");
    const text = await upstream.text();
    const rewritten = text
      .split(/\r?\n/)
      .map((line) => {
        const trimmed = line.trim();
        if (!trimmed) return line;
        if (trimmed.startsWith("#EXT-X-MAP:")) {
          return line.replace(/URI="([^"]+)"/, (_, uri) => `URI="/api/music/relay?u=${encodeURIComponent(uri)}"`);
        }
        if (trimmed.startsWith("#")) return line;
        if (/^https?:\/\//i.test(trimmed)) {
          return `/api/music/relay?u=${encodeURIComponent(trimmed)}`;
        }
        return line;
      })
      .join("\n");
    res.setHeader("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Access-Control-Allow-Origin", "*");
    return res.send(rewritten);
  } catch {
    return res.status(502).send("HLS relay failed");
  }
});

app.get("/api/music/relay", async (req, res) => {
  const u = String(req.query.u || "");
  if (!isAllowedSoundCloudMediaHost(u)) {
    return res.status(400).send("Invalid media URL");
  }
  try {
    const fwdHeaders = {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    };
    if (req.headers.range) fwdHeaders["Range"] = String(req.headers.range);

    const upstream = await fetch(u, {
      headers: fwdHeaders,
      signal: AbortSignal.timeout(15000),
    });
    res.status(upstream.status);
    const ct = upstream.headers.get("content-type");
    const cl = upstream.headers.get("content-length");
    const cr = upstream.headers.get("content-range");
    const ar = upstream.headers.get("accept-ranges");
    if (ct) res.setHeader("Content-Type", ct);
    if (cl) res.setHeader("Content-Length", cl);
    if (cr) res.setHeader("Content-Range", cr);
    if (ar) res.setHeader("Accept-Ranges", ar);
    res.setHeader("Cache-Control", "private, max-age=300");
    res.setHeader("Access-Control-Allow-Origin", "*");

    if (!upstream.body) return res.end();
    const reader = upstream.body.getReader();
    req.on("close", () => {
      try { reader.cancel(); } catch {}
    });
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!res.writableEnded) res.write(Buffer.from(value));
    }
    if (!res.writableEnded) res.end();
  } catch {
    if (!res.headersSent) res.status(502).send("Audio relay error");
    else if (!res.writableEnded) res.end();
  }
});

// Synced & plain lyrics via LRCLIB (inspired by BetterSoundCloud)
app.get("/api/music/lyrics", async (req, res) => {
  const rawTitle = String(req.query.title || "").trim();
  const rawArtist = String(req.query.artist || "").trim();
  const duration = Number(req.query.duration || 0);
  if (!rawTitle) return res.json({ ok: true, syncedLyrics: null, plainLyrics: null });

  const cleanTitle = rawTitle
    .replace(/\s*[\(\[](?:official|lyrics?|audio|video|hd|hq|prod\.?[^\)\]]*|remix|slowed|reverb|sped up|nightcore|feat\.?[^\)\]]*|ft\.?[^\)\]]*)[^\)\]]*[\)\]]/gi, "")
    .replace(/\s*(?:feat\.?|ft\.?)\s+[^-–—]+$/i, "")
    .trim();

  let searchArtist = rawArtist;
  let searchTitle = cleanTitle;
  const dashSplit = cleanTitle.match(/^(.+?)\s*[-–—]\s*(.+)$/);
  if (dashSplit && dashSplit[1].length >= 2 && dashSplit[2].length >= 2) {
    searchArtist = dashSplit[1].trim();
    searchTitle = dashSplit[2].trim();
  }

  const cacheKey = `sc:lyrics:${searchArtist.toLowerCase()}:${searchTitle.toLowerCase()}`;
  const hit = streamCatalogCache.get(cacheKey);
  if (hit) return res.json(hit);

  const ua = { "User-Agent": "OperationCookie/3.6 (https://github.com/bacontheoverseer/sunshineWAVES)" };
  try {
    const searchQ = `${searchTitle} ${searchArtist}`.trim();
    const r = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(searchQ)}`, {
      headers: ua,
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return res.json({ ok: true, syncedLyrics: null, plainLyrics: null });
    const list = await r.json();
    if (!Array.isArray(list) || list.length === 0) {
      const empty = { ok: true, syncedLyrics: null, plainLyrics: null };
      streamCatalogCache.set(cacheKey, empty);
      return res.json(empty);
    }
    const scored = list
      .filter((x) => x && (x.syncedLyrics || x.plainLyrics))
      .sort((a, b) => {
        const syncDiff = (b.syncedLyrics ? 1 : 0) - (a.syncedLyrics ? 1 : 0);
        if (syncDiff !== 0) return syncDiff;
        if (duration > 0) {
          return Math.abs((a.duration || 0) - duration) - Math.abs((b.duration || 0) - duration);
        }
        return 0;
      });
    const best = scored[0] || list[0];
    const payload = {
      ok: true,
      syncedLyrics: best?.syncedLyrics || null,
      plainLyrics: best?.plainLyrics || null,
      trackName: best?.trackName || searchTitle,
      artistName: best?.artistName || searchArtist,
    };
    streamCatalogCache.set(cacheKey, payload);
    return res.json(payload);
  } catch {
    return res.json({ ok: true, syncedLyrics: null, plainLyrics: null });
  }
});

app.use((req, res) => {
  res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive, nosnippet, noimageindex");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (isBlockerOrCrawlerRequest(req)) {
    return sendDecoyHtml(res, 200);
  }
  const fp = path.join(srcPath, "404.html");
  if (CACHING_ENABLED) {
    const buf = cachedRead(fp);
    if (buf) {
      res.status(404);
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      return res.send(buf);
    }
  }
  res.status(404).sendFile(fp);
});


server.keepAliveTimeout = 60000;
server.headersTimeout = 61000;

const DEV_SERVICES = [
  {
    name: "nuru",
    dir: "nuru",
    port: 8080,
    args: ["--", "config.toml", "--format", "toml"],
  },
  { name: "mochi", dir: "mochi", port: 4000 },
  { name: "cloudsync", dir: "cloudsync", port: 5000 },
];

const serviceStatus = {};
const serviceProcs = [];
let statusLineCount = 0;

function colorize(status) {
  if (status === "good") return "\x1b[32mgood\x1b[0m";
  if (status === "starting...") return "\x1b[33mstarting...\x1b[0m";
  if (status === "compiling...") return "\x1b[33mcompiling...\x1b[0m";
  return `\x1b[31m${status}\x1b[0m`;
}

function printStatus() {
  if (statusLineCount > 0) {
    process.stdout.write(`\x1b[${statusLineCount}A\x1b[0J`);
  }
  const lines = [];
  lines.push("");
  lines.push("services:");
  for (const svc of DEV_SERVICES) {
    lines.push(
      ` ${svc.name.padEnd(9)} ~ ${colorize(serviceStatus[svc.name])}`,
    );
  }
  lines.push("");
  process.stdout.write(lines.join("\n"));
  statusLineCount = lines.length - 1;
}

async function checkPort(port) {
  try {
    await Bun.connect({
      hostname: "127.0.0.1",
      port,
      socket: {
        open(sock) { sock.end(); },
      },
      timeout: 400,
    });
    return true;
  } catch {
    return false;
  }
}

async function pollService(svc) {
  while (
    serviceStatus[svc.name] === "starting..." ||
    serviceStatus[svc.name] === "compiling..."
  ) {
    const up = await checkPort(svc.port);
    if (up) {
      serviceStatus[svc.name] = "good";
      printStatus();
      return;
    }
    await new Promise((r) => setTimeout(r, 750));
  }
}

function spawnServices() {
  for (const svc of DEV_SERVICES) {
    serviceStatus[svc.name] = "starting...";
  }
  printStatus();

  for (const svc of DEV_SERVICES) {
    let child;
    try {
      const cargoArgs = ["run", ...(svc.args || [])];
      const isWin = process.platform === "win32";
      const cmd = isWin ? ["cmd.exe", "/c", "cargo", ...cargoArgs] : ["cargo", ...cargoArgs];
      child = Bun.spawn(cmd, {
        cwd: path.join(__dirname, svc.dir),
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      serviceStatus[svc.name] = `error: ${err.message}`;
      printStatus();
      continue;
    }

    serviceProcs.push(child);

    (async () => {
      try {
        const decoder = new TextDecoder();
        for await (const chunk of child.stdout) {
          const text = decoder.decode(chunk, { stream: true });
          if (
            serviceStatus[svc.name] !== "good" &&
            (text.toLowerCase().includes("listening") ||
              text.toLowerCase().includes("started"))
          ) {
            serviceStatus[svc.name] = "good";
            printStatus();
          }
        }
      } catch { }
    })();

    (async () => {
      try {
        const decoder = new TextDecoder();
        for await (const chunk of child.stderr) {
          const text = decoder.decode(chunk, { stream: true });
          const lower = text.toLowerCase();
          if (
            serviceStatus[svc.name] !== "good" &&
            (lower.includes("listening") ||
              lower.includes("started") ||
              lower.includes("running") ||
              lower.includes("ready"))
          ) {
            serviceStatus[svc.name] = "good";
            printStatus();
          } else if (
            serviceStatus[svc.name] === "starting..." &&
            lower.includes("compiling")
          ) {
            serviceStatus[svc.name] = "compiling...";
            printStatus();
          }
        }
      } catch { }
    })();

    child.exited
      .then((exitCode) => {
        if (serviceStatus[svc.name] === "good") {
          serviceStatus[svc.name] = `stopped (${exitCode})`;
        } else {
          serviceStatus[svc.name] = `exited (${exitCode})`;
        }
        printStatus();
      })
      .catch(() => { });

    pollService(svc);
  }
}

function killServices() {
  for (const child of serviceProcs) {
    try {
      if (process.platform === "win32") {
        Bun.spawnSync(["taskkill", "/pid", String(child.pid), "/f", "/t"], {
          stdio: ["ignore", "ignore", "ignore"],
        });
      } else {
        child.kill("SIGTERM");
      }
    } catch { }
  }
  setTimeout(() => {
    for (const child of serviceProcs) {
      try { child.kill("SIGKILL"); } catch { }
    }
  }, 2000);
}

async function gracefulShutdown() {
  if (shuttingDown) process.exit(0);
  shuttingDown = true;
  console.log("\nshutting down...");
  killServices();
  try {
    sharedCloudSyncDb?.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    sharedCloudSyncDb?.close();
    sharedCloudSyncDb = null;
  } catch {}
  if (posthogLoggerProvider) {
    await Promise.race([
      posthogLoggerProvider.shutdown().catch(() => { }),
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ]);
  }
  if (posthogAiClient) {
    await Promise.race([
      posthogAiClient.shutdown().catch(() => { }),
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ]);
  }
  await vite?.close().catch(() => { });
  for (const conn of connections) conn.destroy();
  connections.clear();
  server.close(() => {
    console.log("port 3000 released! goodbye :(");
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000);
}

process.on("SIGINT", gracefulShutdown);
process.on("SIGTERM", gracefulShutdown);
process.on("exit", killServices);
process.on("unhandledRejection", (reason) => {
  console.warn("Unhandled promise rejection:", reason);
});
process.on("uncaughtException", (err) => {
  console.error("Uncaught exception (kept alive):", err);
});

function parseTimestampMsSafe(val) {
  if (!val) return 0;
  if (typeof val === "number") return Number.isFinite(val) && val > 0 ? val : 0;
  const parsed = Date.parse(String(val));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

async function purgeUserAccountCompletely(userId, username, reason = "") {
  const clean = String(username || "").trim();
  const key = clean.toLowerCase();
  if (!key || OWNER_USERNAMES.has(key) || staffModerators.has(key) || goatUsers.has(key) || isReservedSystemUsername(key)) {
    return false;
  }
  await dbDeleteUser(Number(userId) || 0, clean);
  userProfiles.delete(key);
  userAchievements.delete(key);
  knownUsers.delete(key);
  userLastActiveMap.delete(key);
  userCreatedAtMap.delete(key);
  chatTimeouts.delete(key);
  shadowbannedUsers.delete(key);
  persistUserProfiles({ deletedKey: key });
  console.log(`[account-hygiene] Deleted account @${clean} (${reason})`);
  return true;
}

let accountHygieneRunning = false;
async function runAutomaticAccountHygieneAsync() {
  if (accountHygieneRunning) return;
  accountHygieneRunning = true;
  try {
    await ensureChatMetaReadyAsync();
    const csMap = await getCloudSyncUsersMapAsync().catch(() => null);
    if (!csMap || csMap.size === 0) return;

    const now = Date.now();
    let deletedInactive = 0;
    let deletedSpam = 0;
    let seededTimestamps = false;

    for (const [uk, rec] of Array.from(csMap.entries())) {
      const username = String(rec?.username || uk || "").trim();
      const key = username.toLowerCase();
      if (
        !key ||
        OWNER_USERNAMES.has(key) ||
        staffModerators.has(key) ||
        goatUsers.has(key) ||
        isReservedSystemUsername(key) ||
        isTemporaryGuestName(key)
      ) {
        continue;
      }

      // 1) Auto-remove spam-letter / keyboard-mash usernames (e.g. eeeeeee, euihgsroxidzfh)
      if (isSpamGibberishUsername(username)) {
        const removed = await purgeUserAccountCompletely(
          rec?.id || 0,
          username,
          "spammed letters / keyboard mash username"
        );
        if (removed) deletedSpam++;
        continue;
      }

      // 2) Auto-delete accounts with no activity for 1 year (365+ days)
      const prof = userProfiles.get(key);
      const known = knownUsers.get(key);
      const lastActiveMs = Math.max(
        Number(userLastActiveMap.get(key)) || 0,
        Number(known?.lastSeen) || 0,
        parseTimestampMsSafe(prof?.updatedAt),
        parseTimestampMsSafe(rec?.updatedAt),
        parseTimestampMsSafe(rec?.createdAt),
        Number(userCreatedAtMap.get(key)) || 0
      );

      if (lastActiveMs <= 0) {
        // Seed missing timestamp rather than deleting accounts with no recorded date yet
        userLastActiveMap.set(key, now);
        seededTimestamps = true;
        continue;
      }

      if (now - lastActiveMs >= INACTIVE_ACCOUNT_MAX_AGE_MS) {
        const removed = await purgeUserAccountCompletely(
          rec?.id || 0,
          username,
          `inactive for ${Math.floor((now - lastActiveMs) / (24 * 60 * 60 * 1000))} days`
        );
        if (removed) deletedInactive++;
      }
    }

    if (seededTimestamps || deletedInactive > 0 || deletedSpam > 0) {
      persistUserLastActiveMap();
    }
    if (deletedInactive > 0 || deletedSpam > 0) {
      persistUserAchievements();
      persistChatTimeouts();
      persistShadowbannedUsers();
      invalidateCloudSyncUsersCache();
      await getCloudSyncUsersMapAsync(true).catch(() => null);
      broadcastToClients({ type: "presence-event", ...getPresenceSnapshot() }, "all");
      console.log(
        `[account-hygiene] Cleanup complete: removed ${deletedSpam} spam/gibberish account(s), ${deletedInactive} inactive (1y+) account(s).`
      );
    }
  } catch (err) {
    console.warn("[account-hygiene] Cleanup pass warning:", err?.message || err);
  } finally {
    accountHygieneRunning = false;
  }
}

server.listen(PORT, "0.0.0.0", () => {
  console.log(
    `server listening on 0.0.0.0:${PORT}!! ~ caching: ${CACHING_ENABLED ? "yes" : "no"} ~ cloudsync: ${USE_SUPABASE_CLOUDSYNC ? "supabase" : "sqlite"} ~ openai-mod: ${isOpenAIModerationConfigured() ? "on" : "off"}`,
  );
  emitPosthogLog("info", "server started", {
    port: PORT,
    node_env: String(NODE_ENV || ""),
    cloudsync_backend: USE_SUPABASE_CLOUDSYNC ? "supabase" : "sqlite",
    caching_enabled: Boolean(CACHING_ENABLED),
  });
  void getCloudSyncUsersMapAsync().catch(() => {});
  void ensureChatMetaReadyAsync().catch(() => {});
  // Automatic account deletion disabled to prevent false-positive username/inactivity account drops.

  if (NODE_ENV === "development") {
    spawnServices();
  }
});
