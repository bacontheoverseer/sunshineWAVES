import { useEffect, useState } from "preact/hooks";

interface ServerStatusItem {
  nodeId: string;
  location: string;
  role: string;
  status: "operational" | "degraded" | "offline";
  loadAvg1m: number;
  memUsedPct: number;
  activeClients: number;
  uptimeSec: number;
  lastSeen: number;
  isCurrent: boolean;
}

interface StatusPayload {
  activeNode?: {
    nodeId: string;
    location: string;
    role: string;
  };
  servers: ServerStatusItem[];
  timestamp: number;
}

function formatUptime(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  if (s < 60) return `${s}s`;
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export default function StatusModal() {
  const [isOpen, setIsOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [pingMs, setPingMs] = useState<number | null>(null);
  const [data, setData] = useState<StatusPayload | null>(null);

  const fetchStatus = async () => {
    setLoading(true);
    const started = performance.now();
    try {
      const res = await fetch("/api/status", { cache: "no-store" });
      const elapsed = Math.round(performance.now() - started);
      if (res.ok) {
        const json = await res.json();
        setPingMs(elapsed);
        setData({
          activeNode: json?.activeNode,
          servers: Array.isArray(json?.servers) ? json.servers : [],
          timestamp: Number(json?.timestamp || Date.now()),
        });
      }
    } catch {
      // Keep previous snapshot on transient error
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const onOpen = () => {
      setIsOpen(true);
      void fetchStatus();
    };
    const onHash = () => {
      if (window.location.hash === "#status") {
        setIsOpen(true);
        void fetchStatus();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsOpen(false);
    };
    window.addEventListener("sunshine:open-status", onOpen);
    window.addEventListener("hashchange", onHash);
    window.addEventListener("keydown", onKey);
    if (window.location.hash === "#status") onOpen();
    return () => {
      window.removeEventListener("sunshine:open-status", onOpen);
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const id = window.setInterval(() => void fetchStatus(), 15000);
    return () => window.clearInterval(id);
  }, [isOpen]);

  if (!isOpen) return null;

  const servers = data?.servers || [];
  const allOperational = servers.length > 0 && servers.every((s) => s.status === "operational");
  const anyOperational = servers.some((s) => s.status === "operational");
  const overallTone = allOperational ? "operational" : anyOperational ? "degraded" : "offline";
  const overallLabel = allOperational
    ? "all servers operational"
    : anyOperational
    ? "partial degradation"
    : "service disruption";

  const closeModal = () => {
    setIsOpen(false);
    if (window.location.hash === "#status") {
      try {
        history.replaceState(null, "", window.location.pathname + window.location.search);
      } catch {}
    }
  };

  return (
    <div
      class="status-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Server Status"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeModal();
      }}
    >
      <div class="status-page-card">
        <div class="status-header">
          <div>
            <h2 class="status-title">status</h2>
            <div class="status-subtitle">live network health · auto-detects all active nodes</div>
          </div>
          <div class="status-header-actions">
            <button
              type="button"
              class="status-icon-btn"
              title="Refresh status"
              disabled={loading}
              onClick={() => void fetchStatus()}
            >
              <i class={`fa-solid fa-rotate-right${loading ? " fa-spin" : ""}`}></i>
            </button>
            <button
              type="button"
              class="status-icon-btn"
              aria-label="Close status"
              onClick={closeModal}
            >
              <i class="fa-solid fa-xmark"></i>
            </button>
          </div>
        </div>

        {/* Overall summary + Active connection */}
        <div class="status-summary-row">
          <div class={`status-overall-pill is-${overallTone}`}>
            <span class={`status-dot is-${overallTone}`} />
            <span>{overallLabel}</span>
          </div>
          {data?.activeNode && (
            <div class="status-connected-pill">
              <i class="fa-solid fa-plug-circle-check"></i>
              <span>
                connected to <strong>{data.activeNode.location}</strong>
                {pingMs !== null ? ` · ${pingMs}ms` : ""}
              </span>
            </div>
          )}
        </div>

        {/* Server Rows */}
        <div class="status-server-list">
          {servers.length === 0 ? (
            <div class="status-loading">checking server health...</div>
          ) : (
            servers.map((srv) => (
              <div
                key={`${srv.nodeId}-${srv.location}`}
                class={`status-server-row${srv.isCurrent ? " is-active-server" : ""}`}
              >
                <div class="status-server-left">
                  <div class="status-server-name-line">
                    <span class="status-server-name">{srv.location}</span>
                    {srv.isCurrent && (
                      <span class="status-active-tag">connected</span>
                    )}
                  </div>
                  <div class="status-server-meta">
                    {srv.status === "offline" ? (
                      <span>unreachable / waiting for heartbeat</span>
                    ) : (
                      <span>
                        uptime {formatUptime(srv.uptimeSec)} · load {srv.loadAvg1m.toFixed(2)} · ram {srv.memUsedPct}%
                      </span>
                    )}
                  </div>
                </div>

                <div class="status-server-right">
                  <span class={`status-state-label is-${srv.status}`}>
                    {srv.status}
                  </span>
                  <span
                    class={`status-dot is-${srv.status}`}
                    title={srv.status}
                    aria-label={srv.status}
                  />
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
