export interface ClusterNodeStatus {
  origin: string;
  nodeId: string;
  ok: boolean;
  latencyMs: number;
  loadAvg1m: number;
  memUsedPct: number;
  activeClients: number;
  score: number;
  checkedAt: number;
}

const PROBE_TIMEOUT_MS = 3500;
const REFRESH_INTERVAL_MS = 90_000;

let configuredNodes: string[] = [];
let nodeStatuses: ClusterNodeStatus[] = [];
let bestOrigin = "";
let initialized = false;
let probePromise: Promise<ClusterNodeStatus[]> | null = null;

function normalizeOrigin(raw: string): string {
  const s = String(raw || "").trim().replace(/\/+$/, "");
  if (!s) return "";
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" && u.protocol !== "http:") return "";
    return u.origin;
  } catch {
    return "";
  }
}

async function probeNode(origin: string): Promise<ClusterNodeStatus> {
  const started = performance.now();
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(`${origin}/api/health`, {
      cache: "no-store",
      mode: "cors",
      signal: ctrl.signal,
    });
    const latencyMs = Math.round(performance.now() - started);
    if (!res.ok) {
      return {
        origin,
        nodeId: "",
        ok: false,
        latencyMs: 9999,
        loadAvg1m: 99,
        memUsedPct: 100,
        activeClients: 0,
        score: 999999,
        checkedAt: Date.now(),
      };
    }
    const data = await res.json().catch(() => ({}));
    const loadAvg1m = Number(data?.loadAvg1m || 0);
    const memUsedPct = Number(data?.memUsedPct || 0);
    const activeClients = Number(data?.activeClients || 0);
    // Lower score = faster & less loaded (latency in ms + load/memory penalty)
    const loadPenalty = Math.max(0, loadAvg1m * 35) + Math.max(0, (memUsedPct - 65) * 4);
    const score = Math.round(latencyMs + loadPenalty);
    return {
      origin,
      nodeId: String(data?.nodeId || ""),
      ok: Boolean(data?.ok !== false),
      latencyMs,
      loadAvg1m,
      memUsedPct,
      activeClients,
      score,
      checkedAt: Date.now(),
    };
  } catch {
    return {
      origin,
      nodeId: "",
      ok: false,
      latencyMs: 9999,
      loadAvg1m: 99,
      memUsedPct: 100,
      activeClients: 0,
      score: 999999,
      checkedAt: Date.now(),
    };
  } finally {
    window.clearTimeout(timer);
  }
}

export async function refreshClusterNodes(): Promise<ClusterNodeStatus[]> {
  if (probePromise) return probePromise;
  const currentOrigin = typeof window !== "undefined" ? window.location.origin : "";
  const list = Array.from(
    new Set(
      [currentOrigin, ...configuredNodes]
        .map(normalizeOrigin)
        .filter(Boolean),
    ),
  );
  if (list.length <= 1) {
    bestOrigin = currentOrigin;
    return nodeStatuses;
  }

  probePromise = Promise.all(list.map((o) => probeNode(o)))
    .then((results) => {
      results.sort((a, b) => {
        if (a.ok !== b.ok) return a.ok ? -1 : 1;
        return a.score - b.score;
      });
      nodeStatuses = results;
      const fastestHealthy = results.find((r) => r.ok);
      bestOrigin = fastestHealthy ? fastestHealthy.origin : currentOrigin;
      exposeDebugHandle();
      window.dispatchEvent(
        new CustomEvent("sunshine-cluster-updated", {
          detail: { bestOrigin, nodes: results },
        }),
      );
      return results;
    })
    .finally(() => {
      probePromise = null;
    });

  return probePromise;
}

function originToWispUrl(origin: string): string {
  try {
    const u = new URL(origin);
    const proto = u.protocol === "https:" ? "wss" : "ws";
    return `${proto}://${u.host}/w/`;
  } catch {
    const proto = window.location.protocol === "https:" ? "wss" : "ws";
    return `${proto}://${window.location.host}/w/`;
  }
}

export function getFastestOrigin(): string {
  if (bestOrigin) return bestOrigin;
  return typeof window !== "undefined" ? window.location.origin : "";
}

export function getFastestWispUrl(): string {
  return originToWispUrl(getFastestOrigin());
}

export function getFallbackWispUrl(failedWispUrl: string): string | null {
  const currentOrigin = typeof window !== "undefined" ? window.location.origin : "";
  const healthy = nodeStatuses.filter((n) => n.ok).map((n) => originToWispUrl(n.origin));
  const candidates = Array.from(
    new Set([
      ...healthy,
      ...configuredNodes.map(normalizeOrigin).filter(Boolean).map(originToWispUrl),
      originToWispUrl(currentOrigin),
    ]),
  );
  const alt = candidates.find((u) => u && u !== failedWispUrl);
  return alt || null;
}

export function getClusterNodesStatus(): ClusterNodeStatus[] {
  return [...nodeStatuses];
}

function exposeDebugHandle(): void {
  try {
    (window as unknown as Record<string, unknown>).__sunshineCluster = {
      bestOrigin,
      bestWispUrl: getFastestWispUrl(),
      nodes: nodeStatuses,
      refresh: refreshClusterNodes,
    };
  } catch {}
}

export function initClusterOffload(): void {
  if (initialized || typeof window === "undefined") return;
  initialized = true;
  bestOrigin = window.location.origin;
  exposeDebugHandle();

  void fetch("/api/config/public", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((cfg) => {
      const nodes = Array.isArray(cfg?.clusterNodes)
        ? cfg.clusterNodes.map((n: unknown) => normalizeOrigin(String(n || ""))).filter(Boolean)
        : [];
      if (nodes.length > 0) {
        configuredNodes = nodes;
        void refreshClusterNodes();
        window.setInterval(() => {
          if (document.visibilityState === "visible") {
            void refreshClusterNodes();
          }
        }, REFRESH_INTERVAL_MS);
      }
    })
    .catch(() => {});
}
