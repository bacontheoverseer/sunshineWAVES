import { useEffect, useRef, useState } from "preact/hooks";

type ClientBuild = {
  id: string;
  label: string;
  badge: string;
  desc: string;
  path: string;
};

const CLIENT_BUILDS: ClientBuild[] = [
  {
    id: "1.12.2-wasm",
    label: "1.12.2 (Fast WASM)",
    badge: "recommended",
    desc: "Best FPS & newest blocks (Chrome / Edge / modern browsers)",
    path: "/mc-client/1.12.2-wasm.html",
  },
  {
    id: "1.12.2-js",
    label: "1.12.2 (Compat JS)",
    badge: "chromebook",
    desc: "Universal JS build if WASM doesn't load on older Chromebooks",
    path: "/mc-client/1.12.2.html",
  },
  {
    id: "1.8.8-wasm",
    label: "1.8.8 (Fast WASM)",
    badge: "classic pvp",
    desc: "Classic 1.8.8 PvP & ultra-lightweight performance",
    path: "/mc-client/1.8-wasm.html",
  },
  {
    id: "1.8.8-js",
    label: "1.8.8 (Compat JS)",
    badge: "legacy",
    desc: "Universal 1.8.8 JS build for any device",
    path: "/mc-client/1.8.html",
  },
];

export default function CookieMcModal() {
  const [open, setOpen] = useState(false);
  const [activeBuild, setActiveBuild] = useState<ClientBuild | null>(null);
  const [copied, setCopied] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [serverOnline, setServerOnline] = useState<boolean | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const wsUrl =
    typeof window !== "undefined"
      ? `${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}/mc`
      : "wss://operationcookie.xyz/mc";

  useEffect(() => {
    const onOpen = () => setOpen(true);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && open && !activeBuild) {
        setOpen(false);
      }
    };
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    window.addEventListener("sunshine:open-cookiemc", onOpen);
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("fullscreenchange", onFsChange);
    return () => {
      window.removeEventListener("sunshine:open-cookiemc", onOpen);
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("fullscreenchange", onFsChange);
    };
  }, [open, activeBuild]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setServerOnline(null);
    fetch("/mc-client/health.json", { cache: "no-store" })
      .then((r) => {
        if (!cancelled) setServerOnline(r.ok);
      })
      .catch(() => {
        if (!cancelled) setServerOnline(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  if (!open) return null;

  const copyAddress = async () => {
    try {
      await navigator.clipboard.writeText(wsUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {}
  };

  const toggleFullscreen = () => {
    const el = stageRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      el.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  };

  const closeModal = () => {
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    }
    setActiveBuild(null);
    setOpen(false);
  };

  return (
    <div
      class="cookiemc-backdrop"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 10050,
        background: "rgba(7, 9, 14, 0.86)",
        backdropFilter: "blur(14px)",
        WebkitBackdropFilter: "blur(14px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: activeBuild ? "12px" : "20px",
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !activeBuild) closeModal();
      }}
    >
      <div
        ref={stageRef}
        style={{
          width: activeBuild ? "min(1380px, 98vw)" : "min(680px, 95vw)",
          height: activeBuild ? "min(860px, 94vh)" : "auto",
          maxHeight: "95vh",
          background: "linear-gradient(160deg, rgba(20, 24, 34, 0.98), rgba(12, 15, 22, 0.99))",
          border: "1px solid rgba(255, 255, 255, 0.12)",
          borderRadius: "18px",
          boxShadow: "0 24px 80px rgba(0, 0, 0, 0.65)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          color: "#f4f6fb",
          fontFamily: "inherit",
        }}
      >
        {/* Top bar */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "12px",
            padding: "12px 16px",
            borderBottom: "1px solid rgba(255, 255, 255, 0.08)",
            background: "rgba(255, 255, 255, 0.025)",
            flexShrink: 0,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "10px", minWidth: 0 }}>
            <span
              style={{
                width: "34px",
                height: "34px",
                borderRadius: "10px",
                background: "linear-gradient(135deg, #22c55e, #15803d)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: "16px",
                color: "#fff",
                boxShadow: "0 4px 16px rgba(34, 197, 94, 0.35)",
                flexShrink: 0,
              }}
            >
              <i class="fa-solid fa-cube"></i>
            </span>
            <div style={{ minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <span style={{ fontWeight: 700, fontSize: "15px", letterSpacing: "-0.01em" }}>
                  CookieMC
                </span>
                <span
                  style={{
                    fontSize: "11px",
                    padding: "2px 8px",
                    borderRadius: "999px",
                    background:
                      serverOnline === true
                        ? "rgba(34, 197, 94, 0.18)"
                        : serverOnline === false
                          ? "rgba(239, 68, 68, 0.18)"
                          : "rgba(255, 255, 255, 0.08)",
                    color:
                      serverOnline === true
                        ? "#4ade80"
                        : serverOnline === false
                          ? "#f87171"
                          : "#cbd5e1",
                    fontWeight: 600,
                  }}
                >
                  {serverOnline === true
                    ? "online"
                    : serverOnline === false
                      ? "starting / offline"
                      : "checking..."}
                </span>
              </div>
              <div style={{ fontSize: "11.5px", color: "rgba(255, 255, 255, 0.6)" }}>
                Official Operation Cookie Eaglercraft SMP (1.8.8 &amp; 1.12.2)
              </div>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexShrink: 0 }}>
            <button
              type="button"
              onClick={copyAddress}
              title="Copy server WebSocket address"
              style={{
                background: "rgba(255, 255, 255, 0.07)",
                border: "1px solid rgba(255, 255, 255, 0.12)",
                color: "#e2e8f0",
                borderRadius: "9px",
                padding: "6px 10px",
                fontSize: "12px",
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: "6px",
              }}
            >
              <i class={`fa-solid ${copied ? "fa-check" : "fa-copy"}`}></i>
              <span>{copied ? "copied ip!" : "copy server ip"}</span>
            </button>
            {activeBuild && (
              <>
                <button
                  type="button"
                  onClick={() => setActiveBuild(null)}
                  title="Switch Minecraft version"
                  style={{
                    background: "rgba(255, 255, 255, 0.07)",
                    border: "1px solid rgba(255, 255, 255, 0.12)",
                    color: "#e2e8f0",
                    borderRadius: "9px",
                    padding: "6px 10px",
                    fontSize: "12px",
                    cursor: "pointer",
                  }}
                >
                  versions
                </button>
                <button
                  type="button"
                  onClick={toggleFullscreen}
                  title={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
                  style={{
                    background: "rgba(255, 255, 255, 0.07)",
                    border: "1px solid rgba(255, 255, 255, 0.12)",
                    color: "#e2e8f0",
                    borderRadius: "9px",
                    padding: "6px 10px",
                    fontSize: "12px",
                    cursor: "pointer",
                  }}
                >
                  <i class={`fa-solid ${isFullscreen ? "fa-compress" : "fa-expand"}`}></i>
                </button>
              </>
            )}
            <button
              type="button"
              onClick={closeModal}
              title="Close CookieMC"
              style={{
                background: "rgba(239, 68, 68, 0.14)",
                border: "1px solid rgba(239, 68, 68, 0.28)",
                color: "#fca5a5",
                borderRadius: "9px",
                width: "32px",
                height: "32px",
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <i class="fa-solid fa-xmark"></i>
            </button>
          </div>
        </div>

        {/* Body */}
        {activeBuild ? (
          <div style={{ flex: 1, position: "relative", background: "#000", minHeight: 0 }}>
            <iframe
              key={activeBuild.id}
              src={`${activeBuild.path}?server=${encodeURIComponent(wsUrl)}`}
              title={`CookieMC — ${activeBuild.label}`}
              allow="fullscreen; pointer-lock; autoplay; clipboard-read; clipboard-write"
              allowFullScreen
              style={{
                width: "100%",
                height: "100%",
                border: "none",
                display: "block",
                background: "#000",
              }}
            />
          </div>
        ) : (
          <div style={{ padding: "18px 20px 20px", overflowY: "auto" }}>
            <div
              style={{
                padding: "12px 14px",
                borderRadius: "12px",
                background: "rgba(34, 197, 94, 0.08)",
                border: "1px solid rgba(34, 197, 94, 0.22)",
                marginBottom: "16px",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "12px",
                flexWrap: "wrap",
              }}
            >
              <div>
                <div style={{ fontSize: "11px", textTransform: "uppercase", letterSpacing: "0.06em", color: "#86efac", fontWeight: 700 }}>
                  Server Address (pre-loaded in Multiplayer!)
                </div>
                <code style={{ fontSize: "13px", color: "#f8fafc", wordBreak: "break-all" }}>
                  {wsUrl}
                </code>
              </div>
              <button
                type="button"
                onClick={copyAddress}
                style={{
                  background: "rgba(34, 197, 94, 0.2)",
                  border: "1px solid rgba(34, 197, 94, 0.35)",
                  color: "#bbf7d0",
                  borderRadius: "8px",
                  padding: "6px 12px",
                  fontSize: "12px",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                {copied ? "Copied!" : "Copy"}
              </button>
            </div>

            <div style={{ fontSize: "12.5px", color: "rgba(255, 255, 255, 0.72)", marginBottom: "12px" }}>
              Pick a Minecraft client version to launch right inside Operation Cookie:
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
                gap: "10px",
              }}
            >
              {CLIENT_BUILDS.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => setActiveBuild(b)}
                  style={{
                    textAlign: "left",
                    padding: "14px",
                    borderRadius: "13px",
                    background: "rgba(255, 255, 255, 0.04)",
                    border: "1px solid rgba(255, 255, 255, 0.1)",
                    color: "#f8fafc",
                    cursor: "pointer",
                    display: "flex",
                    flexDirection: "column",
                    gap: "6px",
                    transition: "transform 0.14s ease, border-color 0.14s ease, background 0.14s ease",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                    <span style={{ fontWeight: 700, fontSize: "14px" }}>{b.label}</span>
                    <span
                      style={{
                        fontSize: "10.5px",
                        padding: "2px 7px",
                        borderRadius: "999px",
                        background:
                          b.badge === "recommended"
                            ? "rgba(34, 197, 94, 0.22)"
                            : "rgba(255, 255, 255, 0.09)",
                        color: b.badge === "recommended" ? "#86efac" : "#cbd5e1",
                        fontWeight: 600,
                      }}
                    >
                      {b.badge}
                    </span>
                  </div>
                  <div style={{ fontSize: "12px", color: "rgba(255, 255, 255, 0.62)", lineHeight: 1.4 }}>
                    {b.desc}
                  </div>
                </button>
              ))}
            </div>

            <div
              style={{
                marginTop: "14px",
                fontSize: "11.5px",
                color: "rgba(255, 255, 255, 0.55)",
                lineHeight: 1.5,
              }}
            >
              Tip: First time joining? Type <code>/register password password</code> in chat to protect your username, then <code>/login password</code> next time.
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
