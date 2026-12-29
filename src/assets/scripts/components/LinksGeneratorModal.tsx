import { useCallback, useEffect, useState } from "preact/hooks";

interface CloakPreset {
  id: string;
  label: string;
  title: string;
  favicon: string;
}

interface ProviderInfo {
  id: string;
  name: string;
  badge: string;
  description: string;
  ready: boolean;
  instant?: boolean;
  poolCount?: number;
}

interface GeneratedLinkEntry {
  url: string;
  altUrl?: string | null;
  provider: string;
  note?: string;
  expiresAt?: string | null;
  createdAt: number;
}

const DEFAULT_CLOAKS: CloakPreset[] = [
  { id: "google-docs", label: "google docs", title: "Untitled document - Google Docs", favicon: "https://ssl.gstatic.com/docs/documents/images/kix-favicon7.ico" },
  { id: "google-classroom", label: "google classroom", title: "Home - Classroom", favicon: "https://ssl.gstatic.com/classroom/favicon.png" },
  { id: "canvas", label: "canvas", title: "Dashboard", favicon: "https://du11hjcvx0uqb.cloudfront.net/dist/images/favicon-e10d657a73.ico" },
  { id: "khan-academy", label: "khan academy", title: "Khan Academy", favicon: "https://cdn.kastatic.org/images/favicon.ico" },
  { id: "clever", label: "clever", title: "Clever | Portal", favicon: "https://assets.clever.com/launchpad/favicon.ico" },
  { id: "wikipedia", label: "wikipedia", title: "Wikipedia, the free encyclopedia", favicon: "https://en.wikipedia.org/static/favicon/wikipedia.ico" },
];

const HISTORY_KEY = "cookie_generated_links_v1";

function loadHistory(): GeneratedLinkEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 12) : [];
  } catch {
    return [];
  }
}

function saveHistory(list: GeneratedLinkEntry[]): void {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 12)));
  } catch {}
}

function notifyToast(type: "success" | "error" | "info", msg: string) {
  const w = window as unknown as { showToast?: (t: string, m: string) => void };
  if (typeof w.showToast === "function") {
    w.showToast(type, msg);
  }
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function buildLocalHtml(targetUrl: string, title: string, favicon: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeAttr(title)}</title>
<link rel="icon" href="${escapeAttr(favicon)}">
<style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;overflow:hidden;background:#050505}</style>
</head>
<body>
<iframe src="${escapeAttr(targetUrl)}" allow="autoplay; fullscreen; gamepad; pointer-lock; clipboard-read; clipboard-write" allowfullscreen></iframe>
</body>
</html>`;
}

function buildLocalSvg(targetUrl: string, title: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%">
  <title>${escapeAttr(title)}</title>
  <foreignObject width="100%" height="100%">
    <body xmlns="http://www.w3.org/1999/xhtml" style="margin:0;padding:0;width:100vw;height:100vh;overflow:hidden;background:#050505;">
      <iframe src="${escapeAttr(targetUrl)}" style="border:0;width:100vw;height:100vh;display:block;" allow="autoplay; fullscreen; gamepad; pointer-lock" allowfullscreen="true"></iframe>
    </body>
  </foreignObject>
</svg>`;
}

export default function LinksGeneratorModal() {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"deploy" | "offline">("deploy");
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [cloaks, setCloaks] = useState<CloakPreset[]>(DEFAULT_CLOAKS);
  const [targetUrl, setTargetUrl] = useState<string>(() =>
    typeof window !== "undefined" ? window.location.origin : "https://analytics.bakeryos.net",
  );
  const [selectedProvider, setSelectedProvider] = useState<string>("here-now-svg");
  const [cloakPreset, setCloakPreset] = useState<string>("google-docs");
  const [customTitle, setCustomTitle] = useState<string>("");
  const [loadingProviders, setLoadingProviders] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [latest, setLatest] = useState<GeneratedLinkEntry | null>(null);
  const [history, setHistory] = useState<GeneratedLinkEntry[]>(() => loadHistory());
  const [copiedUrl, setCopiedUrl] = useState<string>("");

  const fetchProviders = useCallback(async () => {
    setLoadingProviders(true);
    try {
      const res = await fetch("/api/links/providers");
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data?.providers)) {
        setProviders(data.providers);
      }
      if (Array.isArray(data?.cloakPresets) && data.cloakPresets.length > 0) {
        setCloaks(data.cloakPresets);
      }
      if (typeof data?.targetUrl === "string" && data.targetUrl) {
        setTargetUrl(data.targetUrl);
      }
    } catch {}
    finally {
      setLoadingProviders(false);
    }
  }, []);

  useEffect(() => {
    const onToggle = () => {
      setOpen((prev) => {
        const next = !prev;
        if (next) void fetchProviders();
        return next;
      });
    };
    const onOpen = () => {
      setOpen(true);
      void fetchProviders();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("toggleLinksGenerator", onToggle);
    document.addEventListener("openLinksGenerator", onOpen);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("toggleLinksGenerator", onToggle);
      document.removeEventListener("openLinksGenerator", onOpen);
      window.removeEventListener("keydown", onKey);
    };
  }, [fetchProviders]);

  const activeCloak = cloaks.find((c) => c.id === cloakPreset) || cloaks[0] || DEFAULT_CLOAKS[0]!;
  const resolvedTitle = customTitle.trim() || activeCloak.title;

  const copyText = async (text: string, label = "link") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedUrl(text);
      notifyToast("success", `copied ${label} to clipboard!`);
      window.setTimeout(() => setCopiedUrl((cur) => (cur === text ? "" : cur)), 1800);
    } catch {
      notifyToast("error", "could not copy to clipboard");
    }
  };

  const handleGenerate = async () => {
    setGenerating(true);
    setErrorMsg("");
    try {
      const res = await fetch("/api/links/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: selectedProvider,
          cloakPreset,
          customTitle: customTitle.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok || !data?.url) {
        throw new Error(data?.error || `generation failed (${res.status})`);
      }
      const entry: GeneratedLinkEntry = {
        url: data.url,
        altUrl: data.altUrl || null,
        provider: data.provider || selectedProvider,
        note: data.note || "",
        expiresAt: data.expiresAt || null,
        createdAt: Date.now(),
      };
      setLatest(entry);
      setHistory((prev) => {
        const next = [entry, ...prev.filter((p) => p.url !== entry.url)].slice(0, 12);
        saveHistory(next);
        return next;
      });
      notifyToast("success", "fresh link deployed!");
    } catch (err) {
      const msg = (err as Error)?.message || "failed to generate link";
      setErrorMsg(msg);
      notifyToast("error", msg);
    } finally {
      setGenerating(false);
    }
  };

  const openAboutBlank = (urlToEmbed?: string) => {
    const src = urlToEmbed || targetUrl;
    const win = window.open("about:blank", "_blank");
    if (!win) {
      notifyToast("error", "popup blocked — allow popups for about:blank cloak");
      return;
    }
    try {
      const doc = win.document;
      doc.open();
      doc.write(buildLocalHtml(src, resolvedTitle, activeCloak.favicon));
      doc.close();
      notifyToast("success", `launched in about:blank as "${resolvedTitle}"`);
    } catch {
      notifyToast("error", "failed to write about:blank tab");
    }
  };

  const downloadFile = (ext: "svg" | "html") => {
    const rand = Math.random().toString(36).slice(2, 6);
    const filename = ext === "svg" ? `notes-${rand}.svg` : `google-docs-${rand}.html`;
    const content =
      ext === "svg"
        ? buildLocalSvg(targetUrl, resolvedTitle)
        : buildLocalHtml(targetUrl, resolvedTitle, activeCloak.favicon);
    const mime = ext === "svg" ? "image/svg+xml" : "text/html";
    const blob = new Blob([content], { type: mime });
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 2500);
    notifyToast("success", `downloaded ${filename}`);
  };

  const copyDataUrl = () => {
    const html = buildLocalHtml(targetUrl, resolvedTitle, activeCloak.favicon);
    const dataUrl = `data:text/html;charset=utf-8;base64,${btoa(unescape(encodeURIComponent(html)))}`;
    void copyText(dataUrl, "data: url");
  };

  const copyBookmarklet = () => {
    const code = `javascript:(function(){var w=window.open('about:blank','_blank');if(!w)return;w.document.open();w.document.write(${JSON.stringify(buildLocalHtml(targetUrl, resolvedTitle, activeCloak.favicon))});w.document.close();})();`;
    void copyText(code, "bookmarklet");
  };

  if (!open) return null;

  return (
    <div
      class="links-gen-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div class="links-gen-modal" role="dialog" aria-label="Links Generator">
        <div class="links-gen-header">
          <div class="links-gen-title-wrap">
            <div class="links-gen-icon">
              <i class="fa-solid fa-link"></i>
            </div>
            <div>
              <h2 class="links-gen-title">links generator</h2>
              <p class="links-gen-sub">deploy fresh svg, here.now, & cloaked backup links</p>
            </div>
          </div>
          <button
            type="button"
            class="links-gen-close"
            aria-label="Close links generator"
            onClick={() => setOpen(false)}
          >
            <i class="fa-solid fa-xmark"></i>
          </button>
        </div>

        <div class="links-gen-tabs">
          <button
            type="button"
            class={`links-gen-tab${tab === "deploy" ? " active" : ""}`}
            onClick={() => setTab("deploy")}
          >
            <i class="fa-solid fa-rocket"></i>
            <span>live deploy</span>
          </button>
          <button
            type="button"
            class={`links-gen-tab${tab === "offline" ? " active" : ""}`}
            onClick={() => setTab("offline")}
          >
            <i class="fa-solid fa-mask"></i>
            <span>offline & cloak</span>
          </button>
        </div>

        <div class="links-gen-body">
          {/* Cloak selector shared by both tabs */}
          <div class="links-gen-section">
            <div class="links-gen-label">tab disguise</div>
            <div class="links-gen-cloak-row">
              {cloaks.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  class={`links-gen-chip${cloakPreset === c.id ? " active" : ""}`}
                  onClick={() => setCloakPreset(c.id)}
                >
                  {c.label}
                </button>
              ))}
            </div>
            <input
              type="text"
              class="links-gen-input"
              placeholder={`custom tab title (default: ${activeCloak.title})`}
              value={customTitle}
              onInput={(e) => setCustomTitle((e.target as HTMLInputElement).value)}
            />
          </div>

          {tab === "deploy" ? (
            <>
              <div class="links-gen-section">
                <div class="links-gen-label">host provider</div>
                <div class="links-gen-providers">
                  {providers.map((p) => {
                    const isSelected = selectedProvider === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        disabled={!p.ready}
                        class={`links-gen-provider-card${isSelected ? " active" : ""}${!p.ready ? " disabled" : ""}`}
                        onClick={() => p.ready && setSelectedProvider(p.id)}
                      >
                        <div class="links-gen-provider-top">
                          <span class="links-gen-provider-name">{p.name}</span>
                          <span class={`links-gen-badge${p.ready ? " live" : ""}`}>{p.badge}</span>
                        </div>
                        <div class="links-gen-provider-desc">{p.description}</div>
                      </button>
                    );
                  })}
                  {loadingProviders && providers.length === 0 && (
                    <div class="links-gen-muted">loading providers...</div>
                  )}
                </div>
              </div>

              <button
                type="button"
                class="links-gen-primary-btn"
                disabled={generating}
                onClick={handleGenerate}
              >
                {generating ? (
                  <>
                    <i class="fa-solid fa-spinner fa-spin"></i>
                    <span>deploying fresh link...</span>
                  </>
                ) : (
                  <>
                    <i class="fa-solid fa-wand-magic-sparkles"></i>
                    <span>generate fresh link</span>
                  </>
                )}
              </button>

              {errorMsg && <div class="links-gen-error">{errorMsg}</div>}

              {latest && (
                <div class="links-gen-result">
                  <div class="links-gen-result-head">
                    <span>ready to use</span>
                    <span class="links-gen-result-meta">{latest.provider}</span>
                  </div>
                  <div class="links-gen-url-box">
                    <a href={latest.url} target="_blank" rel="noopener noreferrer" class="links-gen-url-text">
                      {latest.url}
                    </a>
                    <div class="links-gen-url-actions">
                      <button
                        type="button"
                        class="links-gen-mini-btn"
                        onClick={() => void copyText(latest.url)}
                      >
                        <i class={`fa-solid ${copiedUrl === latest.url ? "fa-check" : "fa-copy"}`}></i>
                        <span>{copiedUrl === latest.url ? "copied" : "copy"}</span>
                      </button>
                      <a
                        href={latest.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        class="links-gen-mini-btn"
                      >
                        <i class="fa-solid fa-arrow-up-right-from-square"></i>
                        <span>open</span>
                      </a>
                      <button
                        type="button"
                        class="links-gen-mini-btn"
                        onClick={() => openAboutBlank(latest.url)}
                      >
                        <i class="fa-solid fa-mask"></i>
                        <span>cloak</span>
                      </button>
                    </div>
                  </div>
                  {latest.altUrl && (
                    <div class="links-gen-alt-row">
                      <span>backup url:</span>
                      <a href={latest.altUrl} target="_blank" rel="noopener noreferrer">
                        {latest.altUrl}
                      </a>
                      <button
                        type="button"
                        class="links-gen-tiny-copy"
                        onClick={() => void copyText(latest.altUrl!, "backup link")}
                      >
                        copy
                      </button>
                    </div>
                  )}
                  {latest.note && <div class="links-gen-note">{latest.note}</div>}
                </div>
              )}

              {history.length > 0 && (
                <div class="links-gen-section">
                  <div class="links-gen-label-row">
                    <span class="links-gen-label">your recent links</span>
                    <button
                      type="button"
                      class="links-gen-clear"
                      onClick={() => {
                        setHistory([]);
                        saveHistory([]);
                      }}
                    >
                      clear
                    </button>
                  </div>
                  <div class="links-gen-history">
                    {history.map((item) => (
                      <div key={item.url} class="links-gen-history-row">
                        <span class="links-gen-history-prov">{item.provider}</span>
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          class="links-gen-history-url"
                        >
                          {item.url}
                        </a>
                        <button
                          type="button"
                          class="links-gen-tiny-copy"
                          onClick={() => void copyText(item.url)}
                        >
                          {copiedUrl === item.url ? "✓" : "copy"}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          ) : (
            <div class="links-gen-offline-grid">
              <button
                type="button"
                class="links-gen-tool-card"
                onClick={() => openAboutBlank()}
              >
                <i class="fa-solid fa-window-restore"></i>
                <div>
                  <div class="links-gen-tool-title">launch in about:blank</div>
                  <div class="links-gen-tool-desc">opens operation cookie hidden in an about:blank tab</div>
                </div>
              </button>
              <button
                type="button"
                class="links-gen-tool-card"
                onClick={() => downloadFile("svg")}
              >
                <i class="fa-solid fa-file-code"></i>
                <div>
                  <div class="links-gen-tool-title">download .svg launcher</div>
                  <div class="links-gen-tool-desc">local inline svg file — double-click to open anytime</div>
                </div>
              </button>
              <button
                type="button"
                class="links-gen-tool-card"
                onClick={() => downloadFile("html")}
              >
                <i class="fa-solid fa-file-arrow-down"></i>
                <div>
                  <div class="links-gen-tool-title">download .html cloak file</div>
                  <div class="links-gen-tool-desc">cloaked html file with your chosen title & favicon</div>
                </div>
              </button>
              <button
                type="button"
                class="links-gen-tool-card"
                onClick={copyBookmarklet}
              >
                <i class="fa-solid fa-bookmark"></i>
                <div>
                  <div class="links-gen-tool-title">copy cloak bookmarklet</div>
                  <div class="links-gen-tool-desc">paste as a bookmark url to open from any page</div>
                </div>
              </button>
              <button
                type="button"
                class="links-gen-tool-card"
                onClick={copyDataUrl}
              >
                <i class="fa-solid fa-code"></i>
                <div>
                  <div class="links-gen-tool-title">copy data: url</div>
                  <div class="links-gen-tool-desc">base64 data:text/html link ready to paste</div>
                </div>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
