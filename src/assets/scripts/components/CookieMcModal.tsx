import { useEffect, useRef, useState } from "preact/hooks";

type VersionMode = "1.12.2" | "1.8.8" | "1.20-beta";

function supportsWasmGC(): boolean {
  try {
    if (typeof WebAssembly !== "object" || typeof WebAssembly.validate !== "function") {
      return false;
    }
    return WebAssembly.validate(
      new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 95, 1, 120, 0]),
    );
  } catch {
    return false;
  }
}

function detectWebGLSupport(): boolean {
  try {
    const canvas = document.createElement("canvas");
    const gl =
      canvas.getContext("webgl2") ||
      canvas.getContext("webgl") ||
      canvas.getContext("experimental-webgl");
    return Boolean(gl);
  } catch {
    return false;
  }
}

export default function CookieMcModal() {
  const [open, setOpen] = useState(false);
  const [version, setVersion] = useState<VersionMode>("1.12.2");
  const [compatMode, setCompatMode] = useState<boolean>(() => !supportsWasmGC());
  const [hasWebGL, setHasWebGL] = useState<boolean>(() => detectWebGLSupport());
  const [forceLaunch, setForceLaunch] = useState(false);
  const [copied, setCopied] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const wsUrl =
    typeof window !== "undefined"
      ? `${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}/mc`
      : "wss://operationcookie.xyz/mc";

  const clientPath =
    version === "1.20-beta"
      ? compatMode
        ? "/mc-client/beta.html"
        : "/mc-client/beta-wasm.html"
      : version === "1.12.2"
        ? compatMode
          ? "/mc-client/1.12.2.html"
          : "/mc-client/1.12.2-wasm.html"
        : compatMode
          ? "/mc-client/1.8.html"
          : "/mc-client/1.8-wasm.html";

  useEffect(() => {
    const onOpen = () => {
      setHasWebGL(detectWebGLSupport());
      setOpen(true);
    };
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    window.addEventListener("sunshine:open-cookiemc", onOpen);
    document.addEventListener("fullscreenchange", onFsChange);
    return () => {
      window.removeEventListener("sunshine:open-cookiemc", onOpen);
      document.removeEventListener("fullscreenchange", onFsChange);
    };
  }, []);

  if (!open) return null;

  const fullClientUrl = `${window.location.origin}${clientPath}?server=${encodeURIComponent(wsUrl)}`;

  const openCloakedBlank = () => {
    try {
      const helper = (window as unknown as { __openCloakedTab?: (u?: string) => boolean }).__openCloakedTab;
      if (typeof helper === "function" && helper(fullClientUrl)) return;
      const win = window.open("about:blank", "_blank");
      if (!win) return;
      win.document.open();
      win.document.write(
        `<!doctype html><html><head><meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer"><title>Home - Classroom</title><link rel="icon" href="https://www.gstatic.com/classroom/logo_square_rounded.svg"><style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;overflow:hidden;background:#000}</style></head><body><iframe src="${fullClientUrl}" allow="fullscreen; pointer-lock; autoplay; clipboard-read; clipboard-write" allowfullscreen></iframe></body></html>`,
      );
      win.document.close();
    } catch {}
  };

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
    setOpen(false);
  };

  const pillStyle = (active: boolean, isBeta = false) => ({
    background: active
      ? isBeta
        ? "rgba(168, 85, 247, 0.28)"
        : "rgba(34, 197, 94, 0.24)"
      : "rgba(255, 255, 255, 0.06)",
    border: active
      ? isBeta
        ? "1px solid rgba(192, 132, 252, 0.55)"
        : "1px solid rgba(74, 222, 128, 0.45)"
      : "1px solid rgba(255, 255, 255, 0.1)",
    color: active ? (isBeta ? "#e9d5ff" : "#bbf7d0") : "#cbd5e1",
    borderRadius: "8px",
    padding: "5px 10px",
    fontSize: "12px",
    fontWeight: active ? 700 : 500,
    cursor: "pointer",
  });

  const canRenderClient = hasWebGL || forceLaunch;

  return (
    <div
      class="cookiemc-backdrop"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 10050,
        background: "rgba(7, 9, 14, 0.88)",
        backdropFilter: "blur(14px)",
        WebkitBackdropFilter: "blur(14px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "10px",
      }}
    >
      <div
        ref={stageRef}
        style={{
          width: "min(1440px, 98vw)",
          height: "min(880px, 95vh)",
          background: "#0b0e14",
          border: "1px solid rgba(255, 255, 255, 0.12)",
          borderRadius: "16px",
          boxShadow: "0 24px 80px rgba(0, 0, 0, 0.65)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          color: "#f4f6fb",
          fontFamily: "inherit",
        }}
      >
        {/* Clean, simple top bar */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "10px",
            padding: "8px 14px",
            borderBottom: "1px solid rgba(255, 255, 255, 0.08)",
            background: "rgba(255, 255, 255, 0.03)",
            flexShrink: 0,
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "9px" }}>
            <span
              style={{
                width: "28px",
                height: "28px",
                borderRadius: "8px",
                background: "linear-gradient(135deg, #22c55e, #15803d)",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: "13px",
                color: "#fff",
              }}
            >
              <i class="fa-solid fa-cube"></i>
            </span>
            <span style={{ fontWeight: 700, fontSize: "14px" }}>CookieMC</span>
            <span style={{ fontSize: "11.5px", color: "rgba(255,255,255,0.55)" }}>
              Click Multiplayer → CookieMC to join
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
            <button
              type="button"
              onClick={() => setVersion("1.12.2")}
              style={pillStyle(version === "1.12.2")}
            >
              1.12.2
            </button>
            <button
              type="button"
              onClick={() => setVersion("1.8.8")}
              style={pillStyle(version === "1.8.8")}
            >
              1.8.8
            </button>
            <button
              type="button"
              onClick={() => setVersion("1.20-beta")}
              title="Experimental 1.20 client (beta)"
              style={pillStyle(version === "1.20-beta", true)}
            >
              1.20 beta
            </button>
            <button
              type="button"
              onClick={openCloakedBlank}
              title="Open in a cloaked about:blank tab (bypasses some school extensions)"
              style={{
                background: "rgba(59, 130, 246, 0.16)",
                border: "1px solid rgba(96, 165, 250, 0.35)",
                color: "#bfdbfe",
                borderRadius: "8px",
                padding: "5px 10px",
                fontSize: "12px",
                cursor: "pointer",
              }}
            >
              cloak tab
            </button>
            <button
              type="button"
              onClick={() => setCompatMode((c) => !c)}
              title="Turn on if the game won't load on a Chromebook"
              style={{
                background: compatMode
                  ? "rgba(234, 179, 8, 0.18)"
                  : "rgba(255, 255, 255, 0.06)",
                border: compatMode
                  ? "1px solid rgba(234, 179, 8, 0.35)"
                  : "1px solid rgba(255, 255, 255, 0.1)",
                color: compatMode ? "#fde047" : "#cbd5e1",
                borderRadius: "8px",
                padding: "5px 10px",
                fontSize: "12px",
                cursor: "pointer",
              }}
            >
              {compatMode ? "compat: on" : "won't load?"}
            </button>
            <button
              type="button"
              onClick={copyAddress}
              title="Copy server IP"
              style={{
                background: "rgba(255, 255, 255, 0.06)",
                border: "1px solid rgba(255, 255, 255, 0.1)",
                color: "#e2e8f0",
                borderRadius: "8px",
                padding: "5px 10px",
                fontSize: "12px",
                cursor: "pointer",
              }}
            >
              {copied ? "copied!" : "copy ip"}
            </button>
            <button
              type="button"
              onClick={toggleFullscreen}
              title={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
              style={{
                background: "rgba(255, 255, 255, 0.06)",
                border: "1px solid rgba(255, 255, 255, 0.1)",
                color: "#e2e8f0",
                borderRadius: "8px",
                padding: "5px 9px",
                fontSize: "12px",
                cursor: "pointer",
              }}
            >
              <i class={`fa-solid ${isFullscreen ? "fa-compress" : "fa-expand"}`}></i>
            </button>
            <button
              type="button"
              onClick={closeModal}
              title="Close CookieMC"
              style={{
                background: "rgba(239, 68, 68, 0.16)",
                border: "1px solid rgba(239, 68, 68, 0.3)",
                color: "#fca5a5",
                borderRadius: "8px",
                width: "28px",
                height: "28px",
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
        {canRenderClient ? (
          <div
            style={{ flex: 1, position: "relative", background: "#000", minHeight: 0 }}
            onClick={() => iframeRef.current?.focus()}
          >
            <iframe
              ref={iframeRef}
              key={`${version}-${compatMode}`}
              src={`${clientPath}?server=${encodeURIComponent(wsUrl)}`}
              title={`Sandbox ${version}`}
              allow="fullscreen; pointer-lock; autoplay; clipboard-read; clipboard-write"
              allowFullScreen
              onLoad={() => iframeRef.current?.focus()}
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
          <div
            style={{
              flex: 1,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "24px",
              textAlign: "center",
            }}
          >
            <div
              style={{
                maxWidth: "480px",
                padding: "26px",
                borderRadius: "16px",
                background: "rgba(255, 255, 255, 0.04)",
                border: "1px solid rgba(255, 255, 255, 0.12)",
                display: "flex",
                flexDirection: "column",
                gap: "12px",
                alignItems: "center",
              }}
            >
              <div style={{ fontSize: "28px", color: "#facc15" }}>
                <i class="fa-solid fa-triangle-exclamation"></i>
              </div>
              <div style={{ fontWeight: 700, fontSize: "17px" }}>
                WebGL is disabled on this device
              </div>
              <div style={{ fontSize: "13px", color: "rgba(255,255,255,0.68)", lineHeight: 1.5 }}>
                This Chromebook has 3D graphics (WebGL) turned off by a school policy or extension.
                You can try launching in a cloaked tab, or play 2D games that don&apos;t need WebGL.
              </div>
              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", justifyContent: "center", marginTop: "4px" }}>
                <button
                  type="button"
                  onClick={openCloakedBlank}
                  style={{
                    background: "rgba(59, 130, 246, 0.25)",
                    border: "1px solid rgba(96, 165, 250, 0.5)",
                    color: "#dbeafe",
                    borderRadius: "9px",
                    padding: "8px 14px",
                    fontSize: "13px",
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  try cloaked tab
                </button>
                <button
                  type="button"
                  onClick={() => {
                    closeModal();
                    (window as any).showGameMenu?.();
                  }}
                  style={{
                    background: "rgba(34, 197, 94, 0.22)",
                    border: "1px solid rgba(74, 222, 128, 0.45)",
                    color: "#bbf7d0",
                    borderRadius: "9px",
                    padding: "8px 14px",
                    fontSize: "13px",
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  play 2d games
                </button>
                <button
                  type="button"
                  onClick={() => setForceLaunch(true)}
                  style={{
                    background: "rgba(255, 255, 255, 0.07)",
                    border: "1px solid rgba(255, 255, 255, 0.14)",
                    color: "#cbd5e1",
                    borderRadius: "9px",
                    padding: "8px 14px",
                    fontSize: "13px",
                    cursor: "pointer",
                  }}
                >
                  try anyway
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
