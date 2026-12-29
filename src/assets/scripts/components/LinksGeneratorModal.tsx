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
  temporary24h?: boolean;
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

interface BlockerProfile {
  id: string;
  name: string;
  icon: string;
  tip: string;
  preferredProviders: string[];
  defaultCloak: string;
}

const SCHOOL_BLOCKERS: BlockerProfile[] = [
  {
    id: "goguardian",
    name: "goguardian",
    icon: "fa-shield-halved",
    tip: "ship.page, boomurl & oracle cloud have the highest success rate on goguardian",
    preferredProviders: ["ship-page", "boomurl", "oracle-svg", "here-now-svg", "jsdelivr-svg"],
    defaultCloak: "google-docs",
  },
  {
    id: "securly",
    name: "securly",
    icon: "fa-lock",
    tip: "ship.page, oracle cloud & boomurl work best against securly",
    preferredProviders: ["ship-page", "oracle-svg", "boomurl", "here-now-svg", "jsdelivr-svg"],
    defaultCloak: "google-classroom",
  },
  {
    id: "lightspeed",
    name: "lightspeed",
    icon: "fa-bolt",
    tip: "ship.page, jsdelivr + githack & boomurl usually slip past lightspeed",
    preferredProviders: ["ship-page", "jsdelivr-svg", "boomurl", "here-now-svg", "oracle-svg"],
    defaultCloak: "canvas",
  },
  {
    id: "linewize",
    name: "linewize / blocksi",
    icon: "fa-filter",
    tip: "ship.page, boomurl & here.now work great on linewize & blocksi",
    preferredProviders: ["ship-page", "boomurl", "here-now-svg", "here-now-html", "oracle-svg"],
    defaultCloak: "google-docs",
  },
  {
    id: "hapara",
    name: "hapara / bark / aristotle",
    icon: "fa-eye-slash",
    tip: "disguised html links (ship.page & boomurl) work best here",
    preferredProviders: ["ship-page", "boomurl", "here-now-html", "here-now-svg", "oracle-svg"],
    defaultCloak: "google-classroom",
  },
  {
    id: "other",
    name: "not sure / other",
    icon: "fa-circle-question",
    tip: "ship.page (lasts 7 days) & here.now(svg) are the fastest all-around options",
    preferredProviders: ["ship-page", "boomurl", "here-now-svg", "oracle-svg", "jsdelivr-svg"],
    defaultCloak: "google-docs",
  },
];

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
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [selectedBlockerId, setSelectedBlockerId] = useState<string>("other");
  const [mode, setMode] = useState<"deploy" | "offline">("deploy");
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [cloaks, setCloaks] = useState<CloakPreset[]>(DEFAULT_CLOAKS);
  const [targetUrl, setTargetUrl] = useState<string>("https://162-35-58-55.sslip.io");
  const [selectedProvider, setSelectedProvider] = useState<string>("here-now-svg");
  const [cloakPreset, setCloakPreset] = useState<string>("google-docs");
  const [customTitle, setCustomTitle] = useState<string>("");
  const [loadingProviders, setLoadingProviders] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [latest, setLatest] = useState<GeneratedLinkEntry | null>(null);
  const [history, setHistory] = useState<GeneratedLinkEntry[]>(() => loadHistory());
  const [showHistory, setShowHistory] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState<string>("");
  const [show24hWarning, setShow24hWarning] = useState(false);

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
    const openWizard = () => {
      setStep(1);
      setErrorMsg("");
      setShowHistory(false);
      setShow24hWarning(false);
      setOpen(true);
      void fetchProviders();
    };
    const onToggle = () => {
      setOpen((prev) => {
        if (!prev) {
          setStep(1);
          setErrorMsg("");
          setShowHistory(false);
          setShow24hWarning(false);
          void fetchProviders();
          return true;
        }
        return false;
      });
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (show24hWarning) setShow24hWarning(false);
        else setOpen(false);
      }
    };
    document.addEventListener("toggleLinksGenerator", onToggle);
    document.addEventListener("openLinksGenerator", openWizard);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("toggleLinksGenerator", onToggle);
      document.removeEventListener("openLinksGenerator", openWizard);
      window.removeEventListener("keydown", onKey);
    };
  }, [fetchProviders, show24hWarning]);

  const activeBlocker =
    SCHOOL_BLOCKERS.find((b) => b.id === selectedBlockerId) || SCHOOL_BLOCKERS[SCHOOL_BLOCKERS.length - 1]!;
  const activeCloak = cloaks.find((c) => c.id === cloakPreset) || cloaks[0] || DEFAULT_CLOAKS[0]!;
  const resolvedTitle = customTitle.trim() || activeCloak.title;
  const activeProviderObj = providers.find((p) => p.id === selectedProvider);
  const isHereNowSelected =
    selectedProvider === "here-now-svg" || selectedProvider === "here-now-html";

  // Sort providers so ready + best-for-blocker options always appear first
  const sortedProviders = [...providers].sort((a, b) => {
    if (a.ready !== b.ready) return a.ready ? -1 : 1;
    const ai = activeBlocker.preferredProviders.indexOf(a.id);
    const bi = activeBlocker.preferredProviders.indexOf(b.id);
    const aRank = ai === -1 ? 99 : ai;
    const bRank = bi === -1 ? 99 : bi;
    return aRank - bRank;
  });

  const bestReadyProviderId = sortedProviders.find((p) => p.ready)?.id || "here-now-svg";

  const copyText = async (text: string, label = "link") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedUrl(text);
      notifyToast("success", `copied ${label}!`);
      window.setTimeout(() => setCopiedUrl((cur) => (cur === text ? "" : cur)), 1800);
    } catch {
      notifyToast("error", "could not copy to clipboard");
    }
  };

  const runGenerate = async () => {
    setShow24hWarning(false);
    setStep(4);
    setGenerating(true);
    setErrorMsg("");
    setLatest(null);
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
        throw new Error(data?.error || `couldn't create link (${res.status})`);
      }
      const entry: GeneratedLinkEntry = {
        url: data.url,
        altUrl: data.altUrl || null,
        provider: data.provider || activeProviderObj?.name || selectedProvider,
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
      notifyToast("success", "your link is ready!");
    } catch (err) {
      const msg = (err as Error)?.message || "couldn't create link";
      setErrorMsg(msg);
      notifyToast("error", msg);
    } finally {
      setGenerating(false);
    }
  };

  const handleGenerateClick = () => {
    if (isHereNowSelected) {
      setShow24hWarning(true);
      return;
    }
    void runGenerate();
  };

  const openAboutBlank = (urlToEmbed?: string) => {
    const src = urlToEmbed || targetUrl;
    const win = window.open("about:blank", "_blank");
    if (!win) {
      notifyToast("error", "allow popups so we can open the hidden tab");
      return;
    }
    try {
      const doc = win.document;
      doc.open();
      doc.write(buildLocalHtml(src, resolvedTitle, activeCloak.favicon));
      doc.close();
      notifyToast("success", `opened hidden tab as "${resolvedTitle}"`);
    } catch {
      notifyToast("error", "couldn't open hidden tab");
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
    void copyText(dataUrl, "instant link");
  };

  const copyBookmarklet = () => {
    const code = `javascript:(function(){var w=window.open('about:blank','_blank');if(!w)return;w.document.open();w.document.write(${JSON.stringify(buildLocalHtml(targetUrl, resolvedTitle, activeCloak.favicon))});w.document.close();})();`;
    void copyText(code, "bookmark shortcut");
  };

  if (!open) return null;

  const stepLabels =
    mode === "offline"
      ? ["blocker", "option", "disguise", "open / save"]
      : ["blocker", "link type", "disguise", "your link"];

  return (
    <div
      class="links-gen-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div class="links-gen-modal" role="dialog" aria-label="Links Generator" style={{ position: "relative" }}>
        <div class="links-gen-header">
          <div class="links-gen-title-wrap">
            <div class="links-gen-icon">
              <i class="fa-solid fa-link"></i>
            </div>
            <div>
              <h2 class="links-gen-title">links generator</h2>
              <p class="links-gen-sub">
                step {step} of 4 · {stepLabels[step - 1]}
              </p>
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            {history.length > 0 && (
              <button
                type="button"
                class={`links-gen-hist-btn${showHistory ? " active" : ""}`}
                onClick={() => setShowHistory((v) => !v)}
                title="View your recent links"
              >
                <i class="fa-solid fa-clock-rotate-left"></i>
                <span>{history.length}</span>
              </button>
            )}
            <button
              type="button"
              class="links-gen-close"
              aria-label="Close links generator"
              onClick={() => setOpen(false)}
            >
              <i class="fa-solid fa-xmark"></i>
            </button>
          </div>
        </div>

        {/* Stepper Progress Bar */}
        {!showHistory && (
          <div class="links-gen-stepper">
            {stepLabels.map((label, idx) => {
              const num = (idx + 1) as 1 | 2 | 3 | 4;
              const isDone = step > num;
              const isCurrent = step === num;
              return (
                <button
                  key={label}
                  type="button"
                  disabled={num > step}
                  class={`links-gen-step-pill${isCurrent ? " current" : ""}${isDone ? " done" : ""}`}
                  onClick={() => {
                    if (num < step) {
                      setErrorMsg("");
                      setStep(num);
                    }
                  }}
                >
                  <span class="links-gen-step-num">
                    {isDone ? <i class="fa-solid fa-check"></i> : num}
                  </span>
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        )}

        <div class="links-gen-body">
          {showHistory ? (
            <div class="links-gen-step-panel">
              <div class="links-gen-label-row">
                <span class="links-gen-label">your recent links</span>
                <div style={{ display: "flex", gap: "10px" }}>
                  <button
                    type="button"
                    class="links-gen-clear"
                    onClick={() => {
                      setHistory([]);
                      saveHistory([]);
                      setShowHistory(false);
                    }}
                  >
                    clear all
                  </button>
                  <button
                    type="button"
                    class="links-gen-clear"
                    onClick={() => setShowHistory(false)}
                  >
                    done
                  </button>
                </div>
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
          ) : step === 1 ? (
            /* STEP 1: PICK YOUR SCHOOL'S BLOCKER */
            <div class="links-gen-step-panel">
              <div class="links-gen-step-heading">what blocker does your school use?</div>
              <div class="links-gen-blocker-grid">
                {SCHOOL_BLOCKERS.map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    class={`links-gen-blocker-card${selectedBlockerId === b.id ? " active" : ""}`}
                    onClick={() => {
                      setSelectedBlockerId(b.id);
                      setCloakPreset(b.defaultCloak);
                      setErrorMsg("");
                      setStep(2);
                    }}
                  >
                    <span class="links-gen-blocker-icon">
                      <i class={`fa-solid ${b.icon}`}></i>
                    </span>
                    <span class="links-gen-blocker-name">{b.name}</span>
                  </button>
                ))}
              </div>
              <div class="links-gen-muted" style={{ textAlign: "center" }}>
                we’ll recommend the link type with the highest chance of working on your network
              </div>
            </div>
          ) : step === 2 ? (
            /* STEP 2: PICK LINK TYPE (RECOMMENDED FIRST) */
            <div class="links-gen-step-panel">
              <div class="links-gen-chosen-bar">
                <span>
                  blocker: <strong>{activeBlocker.name}</strong>
                </span>
                <button
                  type="button"
                  class="links-gen-change-btn"
                  onClick={() => setStep(1)}
                >
                  change
                </button>
              </div>

              <div class="links-gen-tip-bar">
                <i class="fa-solid fa-sparkles"></i>
                <span>{activeBlocker.tip}</span>
              </div>

              <div class="links-gen-providers">
                {sortedProviders.map((p) => {
                  const isBest = p.ready && p.id === bestReadyProviderId;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      disabled={!p.ready}
                      class={`links-gen-provider-card${isBest ? " recommended" : ""}${!p.ready ? " disabled" : ""}`}
                      onClick={() => {
                        if (!p.ready) return;
                        setMode("deploy");
                        setSelectedProvider(p.id);
                        setErrorMsg("");
                        setStep(3);
                      }}
                    >
                      <div class="links-gen-provider-top">
                        <span class="links-gen-provider-name">{p.name}</span>
                        <span class={`links-gen-badge${isBest ? " best" : p.ready ? " live" : ""}`}>
                          {isBest ? "best match" : p.badge}
                        </span>
                      </div>
                      <div class="links-gen-provider-desc">{p.description}</div>
                    </button>
                  );
                })}
                {loadingProviders && providers.length === 0 && (
                  <div class="links-gen-muted">loading options...</div>
                )}
              </div>

              <button
                type="button"
                class="links-gen-offline-banner"
                onClick={() => {
                  setMode("offline");
                  setErrorMsg("");
                  setStep(3);
                }}
              >
                <div class="links-gen-offline-banner-left">
                  <i class="fa-solid fa-mask"></i>
                  <div>
                    <div class="links-gen-tool-title">hidden tab & offline files</div>
                    <div class="links-gen-tool-desc">open in a hidden tab or save a backup file to your device</div>
                  </div>
                </div>
                <i class="fa-solid fa-arrow-right" style={{ opacity: 0.7 }}></i>
              </button>
            </div>
          ) : step === 3 ? (
            /* STEP 3: PICK DISGUISE */
            <div class="links-gen-step-panel">
              <div class="links-gen-chosen-bar">
                <span>
                  chosen:{" "}
                  <strong>
                    {mode === "offline"
                      ? "hidden tab & offline files"
                      : activeProviderObj?.name || selectedProvider}
                  </strong>
                </span>
                <button
                  type="button"
                  class="links-gen-change-btn"
                  onClick={() => setStep(2)}
                >
                  change
                </button>
              </div>

              <div class="links-gen-step-heading">pick what the tab should look like</div>

              <div class="links-gen-cloak-grid">
                {cloaks.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    class={`links-gen-cloak-card${cloakPreset === c.id ? " active" : ""}`}
                    onClick={() => setCloakPreset(c.id)}
                  >
                    <span class="links-gen-cloak-name">{c.label}</span>
                    <span class="links-gen-cloak-title">{c.title}</span>
                  </button>
                ))}
              </div>

              <input
                type="text"
                class="links-gen-input"
                placeholder={`or type your own tab name (default: ${activeCloak.title})`}
                value={customTitle}
                onInput={(e) => setCustomTitle((e.target as HTMLInputElement).value)}
              />

              <div class="links-gen-step-footer">
                <button
                  type="button"
                  class="links-gen-secondary-btn"
                  onClick={() => setStep(2)}
                >
                  <i class="fa-solid fa-arrow-left"></i>
                  <span>back</span>
                </button>
                {mode === "deploy" ? (
                  <button
                    type="button"
                    class="links-gen-primary-btn"
                    onClick={handleGenerateClick}
                  >
                    <i class="fa-solid fa-wand-magic-sparkles"></i>
                    <span>make my link</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    class="links-gen-primary-btn"
                    onClick={() => setStep(4)}
                  >
                    <span>continue</span>
                    <i class="fa-solid fa-arrow-right"></i>
                  </button>
                )}
              </div>
            </div>
          ) : (
            /* STEP 4: RESULT OR OFFLINE ACTIONS */
            <div class="links-gen-step-panel">
              {mode === "offline" ? (
                <>
                  <div class="links-gen-chosen-bar">
                    <span>
                      tab name: <strong>{resolvedTitle}</strong>
                    </span>
                    <button
                      type="button"
                      class="links-gen-change-btn"
                      onClick={() => setStep(3)}
                    >
                      edit
                    </button>
                  </div>
                  <div class="links-gen-offline-grid">
                    <button type="button" class="links-gen-tool-card" onClick={() => openAboutBlank()}>
                      <i class="fa-solid fa-window-restore"></i>
                      <div>
                        <div class="links-gen-tool-title">open in hidden tab</div>
                        <div class="links-gen-tool-desc">opens operation cookie disguised in a blank tab</div>
                      </div>
                    </button>
                    <button type="button" class="links-gen-tool-card" onClick={() => downloadFile("svg")}>
                      <i class="fa-solid fa-file-code"></i>
                      <div>
                        <div class="links-gen-tool-title">download backup file (.svg)</div>
                        <div class="links-gen-tool-desc">save to your computer and double-click to open anytime</div>
                      </div>
                    </button>
                    <button type="button" class="links-gen-tool-card" onClick={() => downloadFile("html")}>
                      <i class="fa-solid fa-file-arrow-down"></i>
                      <div>
                        <div class="links-gen-tool-title">download backup file (.html)</div>
                        <div class="links-gen-tool-desc">disguised file you can open from your downloads folder</div>
                      </div>
                    </button>
                    <button type="button" class="links-gen-tool-card" onClick={copyBookmarklet}>
                      <i class="fa-solid fa-bookmark"></i>
                      <div>
                        <div class="links-gen-tool-title">copy bookmark shortcut</div>
                        <div class="links-gen-tool-desc">save as a browser bookmark to launch from any page</div>
                      </div>
                    </button>
                    <button type="button" class="links-gen-tool-card" onClick={copyDataUrl}>
                      <i class="fa-solid fa-code"></i>
                      <div>
                        <div class="links-gen-tool-title">copy instant link</div>
                        <div class="links-gen-tool-desc">paste into a new tab address bar to open</div>
                      </div>
                    </button>
                  </div>
                  <div class="links-gen-step-footer">
                    <button
                      type="button"
                      class="links-gen-secondary-btn"
                      onClick={() => setStep(1)}
                    >
                      <i class="fa-solid fa-rotate-left"></i>
                      <span>start over</span>
                    </button>
                  </div>
                </>
              ) : generating ? (
                <div class="links-gen-deploying">
                  <i class="fa-solid fa-spinner fa-spin"></i>
                  <div class="links-gen-deploying-title">making your link...</div>
                  <div class="links-gen-muted">
                    setting up {activeProviderObj?.name || selectedProvider} as "{resolvedTitle}"
                  </div>
                </div>
              ) : errorMsg ? (
                <>
                  <div class="links-gen-error">{errorMsg}</div>
                  <div class="links-gen-step-footer">
                    <button
                      type="button"
                      class="links-gen-secondary-btn"
                      onClick={() => setStep(2)}
                    >
                      <i class="fa-solid fa-arrow-left"></i>
                      <span>pick another</span>
                    </button>
                    <button
                      type="button"
                      class="links-gen-primary-btn"
                      onClick={() => void runGenerate()}
                    >
                      <i class="fa-solid fa-rotate-right"></i>
                      <span>try again</span>
                    </button>
                  </div>
                </>
              ) : latest ? (
                <>
                  <div class="links-gen-result">
                    <div class="links-gen-result-head">
                      <span><i class="fa-solid fa-circle-check"></i> your link is ready!</span>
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
                          <span>hidden tab</span>
                        </button>
                      </div>
                    </div>
                    {latest.altUrl && (
                      <div class="links-gen-alt-row">
                        <span>extra link:</span>
                        <a href={latest.altUrl} target="_blank" rel="noopener noreferrer">
                          {latest.altUrl}
                        </a>
                        <button
                          type="button"
                          class="links-gen-tiny-copy"
                          onClick={() => void copyText(latest.altUrl!, "extra link")}
                        >
                          copy
                        </button>
                      </div>
                    )}
                    {latest.note && <div class="links-gen-note">{latest.note}</div>}
                  </div>

                  <div class="links-gen-step-footer">
                    <button
                      type="button"
                      class="links-gen-secondary-btn"
                      onClick={() => setStep(1)}
                    >
                      <i class="fa-solid fa-plus"></i>
                      <span>make another</span>
                    </button>
                    <button
                      type="button"
                      class="links-gen-primary-btn"
                      onClick={() => void copyText(latest.url)}
                    >
                      <i class={`fa-solid ${copiedUrl === latest.url ? "fa-check" : "fa-copy"}`}></i>
                      <span>{copiedUrl === latest.url ? "copied!" : "copy link"}</span>
                    </button>
                  </div>
                </>
              ) : null}
            </div>
          )}
        </div>

        {/* 24-Hour Disclaimer Popup for here.now links */}
        {show24hWarning && (
          <div class="links-gen-confirm-overlay" onClick={() => setShow24hWarning(false)}>
            <div class="links-gen-confirm-card" onClick={(e) => e.stopPropagation()}>
              <div class="links-gen-confirm-icon">
                <i class="fa-solid fa-clock"></i>
              </div>
              <h3 class="links-gen-confirm-title">24-hour link notice</h3>
              <p class="links-gen-confirm-text">
                <strong>{activeProviderObj?.name || selectedProvider}</strong> links are temporary and will only stay online for <strong>24 hours</strong>. when it expires, just come back here and generate a new one!
              </p>
              <div class="links-gen-step-footer">
                <button
                  type="button"
                  class="links-gen-secondary-btn"
                  onClick={() => setShow24hWarning(false)}
                >
                  cancel
                </button>
                <button
                  type="button"
                  class="links-gen-primary-btn"
                  onClick={() => void runGenerate()}
                >
                  got it, make link
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
