import { showLoading, hideLoading } from "../state/store.ts";
import {
  decodeUrl,
  encodeHttpProxyUrl,
  encodeMochiUrl,
  getProxyUrl,
  isServiceWorkerSupportedContext,
  normalizeGameHistoryUrl,
} from "./utils";
import { teardownIframeElement } from "./chromebookMode.ts";

interface sunshineTab {
  id: number;
  iframe: HTMLIFrameElement;
  title: string;
  favicon: string | null;
  isUrlLoaded: boolean;
  isLoading: boolean;
  fixedTitle?: boolean;
  fixedFavicon?: boolean;
  gameDisplayByUrl?: Record<string, string>;
  historyManager?: {
    getCurrentUrl(): string | null;
    canGoBack(): boolean;
    canGoForward(): boolean;
    push(url: string): void;
    replace(url: string): void;
    back(): string | null;
    forward(): string | null;
  };
  [key: string]: unknown;
}

interface HistoryUIState {
  currentUrl: string | null;
  canGoBack: boolean;
  canGoForward: boolean;
}

declare global {
  interface Window {
    sunshineApp: {
      tabs?: sunshineTab[];
      isLoading?: boolean;
      [key: string]: unknown;
    };
  }
}

let loadingTimeout: ReturnType<typeof setTimeout> | null = null;

const IFRAME_LOAD_TIMEOUT_MS = 22000;
const GAME_LOAD_TIMEOUT_MS = 35000;
const SCRAMJET_UV_FALLBACK_TIMEOUT_MS = 14000;
const CLOUD_GAMING_LOAD_TIMEOUT_MS = 35000;
const CLOUD_GAMING_HOST_PATTERNS = [
  /easyfun\.gg/i,
  /now\.gg/i,
  /geforcenow\.com/i,
  /xbox\.com\/.*play/i,
];
const GAME_SOURCE_HOST_PATTERNS = [
  /\/api\/3kh0\//i,
  /selenite\.cc/i,
  /gn-math\.dev/i,
  /freebuisness/i,
  /velara\.cc/i,
  /truffled\.lol/i,
  /seraph-delta\.vercel\.app/i,
  /wasm\.rip/i,
  /glseries\.net/i,
  /gitlab\.com\/3kh0/i,
  /lumin/i,
  /dskjfoisjfsjio\.github\.io/i,
  /\/api\/ccported\//i,
  /ccported/i,
  /easyfun\.gg/i,
  /\/api\/radon\//i,
  /\/api\/kazwire\//i,
  /\/api\/doszone\//i,
  /dos\.zone/i,
  /\/api\/playables\//i,
];

function isCloudGamingUrl(rawUrl: string): boolean {
  const decoded = decodeUrl(rawUrl) || rawUrl;
  return CLOUD_GAMING_HOST_PATTERNS.some((re) => re.test(rawUrl) || re.test(decoded));
}

function isGameTabOrUrl(rawUrl: string, tab?: sunshineTab | null): boolean {
  if (tab?.fixedTitle) return true;
  const decoded = decodeUrl(rawUrl) || rawUrl;
  if (GAME_SOURCE_HOST_PATTERNS.some((re) => re.test(rawUrl) || re.test(decoded))) {
    return true;
  }
  try {
    const labelFn = (window as any).sunshineApp?.getGameDisplayLabel;
    if (typeof labelFn === "function" && labelFn(decoded)) {
      return true;
    }
  } catch {}
  return false;
}

function clearIframeLoadFailTimeout(iframe: HTMLIFrameElement): void {
  const iframeExt = iframe as HTMLIFrameElement & Record<string, unknown>;
  if (iframeExt.__loadFailTimeout) {
    window.clearTimeout(iframeExt.__loadFailTimeout as number);
    iframeExt.__loadFailTimeout = null;
  }
  if (iframeExt.__stuckScreenInterval) {
    window.clearInterval(iframeExt.__stuckScreenInterval as number);
    iframeExt.__stuckScreenInterval = null;
  }
}

function triggerCookieTimeoutFallback(
  iframe: HTMLIFrameElement,
  isGame: boolean,
  tabId: number | null,
): void {
  clearIframeLoadFailTimeout(iframe);
  iframe.dataset.timeoutFallback = "true";
  iframe.dataset.proxyUnavailable = "true";
  hideLoading(tabId ?? undefined);
  window.sunshineApp.isLoading = false;
  iframe.parentElement?.classList.add("loaded");
  iframe.srcdoc = buildCookieTimeoutFallbackHtml(isGame, tabId);
}

function sampleCanvasSignature(doc: Document): string {
  try {
    const canvas = doc.querySelector("canvas") as HTMLCanvasElement | null;
    if (!canvas || canvas.width === 0 || canvas.height === 0) return "no-canvas";
    const probe = document.createElement("canvas");
    probe.width = 16;
    probe.height = 16;
    const ctx = probe.getContext("2d", { willReadFrequently: true });
    if (!ctx) return `${canvas.width}x${canvas.height}`;
    ctx.drawImage(canvas, 0, 0, 16, 16);
    const data = ctx.getImageData(0, 0, 16, 16).data;
    let hash = 2166136261;
    let nonZero = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
      if (a > 0 && (r > 4 || g > 4 || b > 4)) nonZero++;
      hash ^= (r << 16) ^ (g << 8) ^ b ^ a;
      hash = Math.imul(hash, 16777619);
    }
    return `${canvas.width}x${canvas.height}:${nonZero}:${hash >>> 0}`;
  } catch {
    return "canvas-opaque";
  }
}

function isFrameLookingStuckOrLoading(doc: Document): { stuckCandidate: boolean; signature: string } {
  const body = doc.body;
  if (!body) return { stuckCandidate: true, signature: "no-body" };

  const text = (body.innerText || "").trim().slice(0, 300);
  const hasVisibleMedia = Boolean(
    doc.querySelector("canvas, iframe[src], embed, object, video"),
  );
  const loaderEl = doc.querySelector(
    "progress, [id*='loading' i], [class*='loading' i], [id*='loader' i], [class*='loader' i], [id*='progress' i], #unity-loading-bar, .preloader",
  ) as HTMLElement | null;
  let loaderVisible = false;
  let loaderState = "";
  if (loaderEl) {
    try {
      const cs = doc.defaultView?.getComputedStyle(loaderEl);
      loaderVisible = Boolean(
        cs && cs.display !== "none" && cs.visibility !== "hidden" && Number(cs.opacity || "1") > 0.05,
      );
      if (loaderVisible) {
        const progVal = (loaderEl as HTMLProgressElement).value ?? "";
        const w = loaderEl.getBoundingClientRect().width;
        loaderState = `${progVal}:${Math.round(w)}`;
      }
    } catch {}
  }

  const loadingTextMatch =
    text.length < 180 &&
    /\b(loading|please wait|initializing|downloading|fetching|unpacking|preparing|starting|0%)\b/i.test(text);
  // WebGL canvases without preserveDrawingBuffer always read back transparent/0 on drawImage(),
  // so any visible non-zero canvas/iframe/video/svg means the game is actively mounted and NOT stuck.
  const isBlankPage = !text && !hasVisibleMedia;

  const stuckCandidate = isBlankPage || (!hasVisibleMedia && (loaderVisible || loadingTextMatch));
  const signature = `${text}|${loaderVisible ? loaderState : "nl"}|${hasVisibleMedia ? "m" : "nm"}|${body.children.length}`;
  return { stuckCandidate, signature };
}

function startStuckGameScreenWatcher(
  iframe: HTMLIFrameElement,
  tabId: number | null,
  navSeq: string,
): void {
  const iframeExt = iframe as HTMLIFrameElement & Record<string, unknown>;
  clearIframeLoadFailTimeout(iframe);

  const tab = window.sunshineApp.tabs?.find((t) => t.iframe === iframe) || null;
  const targetUrl = iframe.dataset.retryTargetUrl || iframe.src || "";
  if (!isGameTabOrUrl(targetUrl, tab)) return;
  // Cloud gaming SPAs show queue/VM-boot progress screens that must not trigger stuck-canvas timeouts
  if (isCloudGamingUrl(targetUrl)) return;
  if (iframe.dataset.timeoutFallback === "true") return;

  let userInteracted = false;
  const markInteracted = () => {
    userInteracted = true;
    clearIframeLoadFailTimeout(iframe);
  };
  try {
    const win = iframe.contentWindow;
    if (win) {
      win.addEventListener("pointerdown", markInteracted, { once: true, passive: true });
      win.addEventListener("keydown", markInteracted, { once: true, passive: true });
      win.addEventListener("touchstart", markInteracted, { once: true, passive: true });
    }
  } catch {}

  let lastSig = "";
  let unchangedSince = Date.now();
  const startedAt = Date.now();
  const POLL_MS = 2500;
  const MAX_WATCH_MS = 45000;

  iframeExt.__stuckScreenInterval = window.setInterval(() => {
    if (userInteracted || iframe.dataset.navSeq !== navSeq || iframe.dataset.timeoutFallback === "true") {
      clearIframeLoadFailTimeout(iframe);
      return;
    }
    if (Date.now() - startedAt > MAX_WATCH_MS) {
      clearIframeLoadFailTimeout(iframe);
      return;
    }
    try {
      const doc = iframe.contentDocument;
      if (!doc) return;
      const { stuckCandidate, signature } = isFrameLookingStuckOrLoading(doc);
      if (!stuckCandidate) {
        // Game finished loading and is displaying real content — stop watching!
        clearIframeLoadFailTimeout(iframe);
        return;
      }
      if (signature !== lastSig) {
        lastSig = signature;
        unchangedSince = Date.now();
        return;
      }
      if (Date.now() - unchangedSince >= IFRAME_LOAD_TIMEOUT_MS) {
        triggerCookieTimeoutFallback(iframe, true, tabId);
      }
    } catch {
      // Cross-origin frame — cannot inspect DOM, stop watcher
      clearIframeLoadFailTimeout(iframe);
    }
  }, POLL_MS);
}

function buildCookieTimeoutFallbackHtml(isGame: boolean, tabId: number | null): string {
  const kind = isGame ? "game" : "website";
  const sourceLabel = isGame ? "game source servers" : "website source servers";
  const safeTabId = tabId ?? -1;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex, nofollow" />
  <title>Page Unavailable</title>
  <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.2/css/all.min.css" />
  <style>
    @font-face {
      font-family: "Lexend";
      src: url("/assets/fonts/Lexend-Regular.woff2") format("woff2");
      font-weight: 400;
      font-style: normal;
      font-display: swap;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      font-family: "Lexend", system-ui, -apple-system, sans-serif;
      background-color: #0b0b0f;
      background-image:
        radial-gradient(circle at 22% 20%, rgba(250, 204, 21, 0.08), transparent 44%),
        radial-gradient(circle at 80% 82%, rgba(217, 119, 6, 0.09), transparent 46%);
      color: #f4f4f5;
      display: flex;
      align-items: center;
      justify-content: center;
      text-transform: lowercase;
      overflow: hidden;
    }
    .card {
      width: min(460px, 90vw);
      padding: 32px 28px 26px;
      border-radius: 26px;
      background: rgba(20, 20, 26, 0.86);
      border: 1px solid rgba(255, 255, 255, 0.1);
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.58);
      backdrop-filter: blur(14px);
      -webkit-backdrop-filter: blur(14px);
      text-align: center;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 13px;
    }
    .brand-pill {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      padding: 5px 12px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.05);
      border: 1px solid rgba(255, 255, 255, 0.09);
      font-size: 11.5px;
      font-weight: 600;
      color: #a1a1aa;
    }
    .brand-pill i { color: #facc15; }
    .icon-ring {
      width: 68px;
      height: 68px;
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      background: rgba(250, 204, 21, 0.12);
      border: 1px solid rgba(250, 204, 21, 0.32);
      color: #facc15;
      font-size: 30px;
      position: relative;
      margin-top: 2px;
    }
    .icon-ring .sub-badge {
      position: absolute;
      right: -2px;
      bottom: -2px;
      width: 24px;
      height: 24px;
      border-radius: 50%;
      background: #18181f;
      border: 1px solid rgba(248, 113, 113, 0.45);
      color: #f87171;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 11px;
    }
    h1 {
      margin: 2px 0 0;
      font-size: 19px;
      font-weight: 700;
      color: #f4f4f5;
      letter-spacing: -0.01em;
    }
    p {
      margin: 0;
      font-size: 13px;
      line-height: 1.55;
      color: #a1a1aa;
      max-width: 360px;
    }
    .source-note {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      padding: 6px 12px;
      border-radius: 12px;
      background: rgba(255, 255, 255, 0.04);
      border: 1px solid rgba(255, 255, 255, 0.08);
      font-size: 11.5px;
      color: #d4d4d8;
    }
    .source-note i { color: #fbbf24; font-size: 12px; }
    .actions {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      margin-top: 4px;
    }
    .pill-btn {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      padding: 10px 18px;
      border-radius: 999px;
      border: none;
      background: #f4f4f5;
      color: #0b0b0f;
      font-family: inherit;
      font-size: 12.5px;
      font-weight: 600;
      cursor: pointer;
      transition: transform 0.12s ease, opacity 0.15s ease;
    }
    .pill-btn:hover { transform: translateY(-1px); opacity: 0.92; }
  </style>
</head>
<body>
  <main class="card">
    <div class="brand-pill">
      <i class="fa-solid fa-cookie-bite"></i>
      <span>operation cookie</span>
    </div>
    <div class="icon-ring">
      <i class="fa-solid fa-cookie-bite"></i>
      <span class="sub-badge"><i class="fa-solid fa-triangle-exclamation"></i></span>
    </div>
    <h1>this ${kind} couldn't be loaded!</h1>
    <p>this is a fault of the ${sourceLabel}, not operation cookie.</p>
    <div class="source-note">
      <i class="fa-solid fa-server"></i>
      <span>upstream server timed out after 15 seconds</span>
    </div>
    <div class="actions">
      <button type="button" class="pill-btn" onclick="window.parent.postMessage({ type: 'sunshine-retry-tab', tabId: ${safeTabId} }, '*')">
        <i class="fa-solid fa-rotate-right"></i>
        <span>try again</span>
      </button>
    </div>
  </main>
</body>
</html>`;
}

if (typeof window !== "undefined" && !(window as any).__sunshineRetryMsgBound) {
  (window as any).__sunshineRetryMsgBound = true;
  window.addEventListener("message", (event: MessageEvent) => {
    const data = event.data as { type?: string; tabId?: number } | null;
    if (!data || data.type !== "sunshine-retry-tab") return;
    const tabs = window.sunshineApp?.tabs || [];
    const targetTab =
      tabs.find((t) => t.id === data.tabId) ||
      tabs.find((t) => t.id === window.sunshineApp?.activeTabId);
    const retryUrl = targetTab?.iframe?.dataset?.retryTargetUrl;
    if (targetTab?.iframe && retryUrl) {
      navigateIframeTo(targetTab.iframe, retryUrl, { isRecoveryRetry: true });
    }
  });
}

function getTabIdFromIframe(iframe: HTMLIFrameElement): number | null {
  if (!iframe) return null;
  const val = iframe.dataset?.tabId;
  if (!val) return null;
  const num = parseInt(val, 10);
  return Number.isNaN(num) ? null : num;
}

function detachContentWindowListeners(iframe: HTMLIFrameElement): void {
  try {
    const iframeWindow = iframe.contentWindow as
      | (Window & Record<string, unknown>)
      | null;
    if (!iframeWindow) return;
    if (iframeWindow.__beforeUnloadHandler) {
      iframeWindow.removeEventListener(
        "beforeunload",
        iframeWindow.__beforeUnloadHandler as EventListener,
      );
      iframeWindow.__beforeUnloadHandler = null;
    }
    if (iframeWindow.__domContentLoadedHandler) {
      iframeWindow.removeEventListener(
        "DOMContentLoaded",
        iframeWindow.__domContentLoadedHandler as EventListener,
      );
      iframeWindow.__domContentLoadedHandler = null;
    }
    if (iframeWindow.__sunshineFocusHandler) {
      iframeWindow.removeEventListener(
        "mousedown",
        iframeWindow.__sunshineFocusHandler as EventListener,
        true,
      );
      iframeWindow.__sunshineFocusHandler = null;
    }
  } catch (e) {
    console.warn("unable to detach iframe window listeners:", e);
  }
}

export function stopIframeLoading(iframe: HTMLIFrameElement): void {
  if (!iframe) return;
  const tabId = getTabIdFromIframe(iframe);
  const iframeExt = iframe as HTMLIFrameElement & Record<string, unknown>;

  clearIframeLoadFailTimeout(iframe);
  if (loadingTimeout) clearTimeout(loadingTimeout);
  if (iframeExt.__usableTimeout) {
    clearTimeout(iframeExt.__usableTimeout as ReturnType<typeof setTimeout>);
    iframeExt.__usableTimeout = null;
  }

  try {
    if (iframe.contentWindow) iframe.contentWindow.stop();
  } catch (e) {
    console.warn("could not stop iframe loading:", e);
  }

  updateTabDetails(iframe);

  hideLoading(tabId ?? undefined);
  window.sunshineApp.isLoading = false;
  iframe.parentElement?.classList.add("loaded");

  const tab = window.sunshineApp?.tabs?.find((tab) => tab.iframe === iframe);
  let currentUrl: string | null | undefined = iframe.dataset.manualUrl;
  if (!currentUrl) {
    try {
      currentUrl = iframe.contentWindow?.location?.href;
    } catch (e) {
      currentUrl = null;
    }
  }
  if (!currentUrl) currentUrl = iframe.src;

  if (tab && currentUrl && currentUrl !== "about:blank") {
    if (tab.historyManager) {
      const hasExistingEntry = !!tab.historyManager.getCurrentUrl();
      if (hasExistingEntry) {
        tab.historyManager.replace(currentUrl);
      } else {
        tab.historyManager.push(currentUrl);
      }
    }
    updateHistoryUI(tab, {
      currentUrl: tab.historyManager?.getCurrentUrl?.() ?? currentUrl,
      canGoBack: tab.historyManager?.canGoBack?.() ?? false,
      canGoForward: tab.historyManager?.canGoForward?.() ?? false,
    });
  }
}

const RETRY_IFRAME_BACKOFF_MS = [250, 500, 900, 1400, 2000, 2500];

function encodeUvFallbackUrl(scramjetUrl: string): string | null {
  try {
    const parsed = new URL(scramjetUrl, window.location.origin);
    if (parsed.origin !== window.location.origin || !parsed.pathname.startsWith("/b/s/")) {
      return null;
    }
    const decoded = decodeUrl(scramjetUrl);
    if (!decoded || !/^https?:\/\//i.test(decoded)) return null;
    const uvConfig = (
      window as unknown as Record<
        string,
        { prefix?: string; encodeUrl?: (u: string) => string } | undefined
      >
    )["__uv$config"];
    if (uvConfig && typeof uvConfig.encodeUrl === "function") {
      return `${uvConfig.prefix || "/b/u/r/"}${uvConfig.encodeUrl(decoded)}`;
    }
    // Exact match to /b/u/concon.js XOR + base64url codec when __uv$config hasn't loaded yet
    return `/b/u/r/${encodeMochiUrl(decoded)}`;
  } catch {
    return null;
  }
}

function trySwitchMochiGameToProxyFallback(
  iframe: HTMLIFrameElement,
  mochiUrl: string,
  reason: string,
): boolean {
  if (iframe.dataset.mochiProxyFallbackAttempted === "true") return false;
  if (!isServiceWorkerSupportedContext()) return false;
  try {
    const parsed = new URL(mochiUrl, window.location.origin);
    if (parsed.origin !== window.location.origin || !parsed.pathname.startsWith("/!!/")) {
      return false;
    }
    const decoded = decodeUrl(mochiUrl);
    if (!decoded || !/^https?:\/\//i.test(decoded)) return false;
    console.warn(`[game] /!!/ failed (${reason}); falling back to Scramjet proxy:`, decoded);
    iframe.dataset.mochiProxyFallbackAttempted = "true";
    delete iframe.dataset.reloadCount;
    delete iframe.dataset.lastReloadAt;
    navigateIframeTo(iframe, `/b/s/r/${decoded}`, { isRecoveryRetry: true });
    return true;
  } catch {
    return false;
  }
}

function trySwitchScramjetToUvFallback(
  iframe: HTMLIFrameElement,
  scramjetUrl: string,
  reason: string,
): boolean {
  if (iframe.dataset.uvFallbackAttempted === "true") return false;
  const uvUrl = encodeUvFallbackUrl(scramjetUrl);
  if (!uvUrl) return false;
  console.warn(`[proxy] Scramjet failed (${reason}); falling back to Ultraviolet:`, uvUrl);
  iframe.dataset.uvFallbackAttempted = "true";
  delete iframe.dataset.reloadCount;
  delete iframe.dataset.lastReloadAt;
  navigateIframeTo(iframe, uvUrl, { isRecoveryRetry: true });
  return true;
}

function getProxyScopeFromUrl(rawUrl: string): string | null {
  if (!rawUrl || rawUrl === "about:blank") return null;
  try {
    const parsed = new URL(rawUrl, window.location.origin);
    if (parsed.origin !== window.location.origin) return null;
    if (parsed.pathname.startsWith("/b/s/")) return "/b/s/r/";
    if (parsed.pathname.startsWith("/b/u/")) return "/b/u/r/";
  } catch {}
  return null;
}

async function getRegistrationForExactScope(
  scope: string,
): Promise<ServiceWorkerRegistration | undefined> {
  if (!("serviceWorker" in navigator)) return undefined;
  const expectedScope = new URL(scope, window.location.origin).href;
  try {
    const reg = await navigator.serviceWorker.getRegistration(scope);
    if (reg && reg.scope === expectedScope) return reg;
  } catch {}
  try {
    const regs = await navigator.serviceWorker.getRegistrations();
    return regs.find((r) => r.scope === expectedScope);
  } catch {
    return undefined;
  }
}

async function isActiveServiceWorkerForScope(scope: string): Promise<boolean> {
  if (!window.isSecureContext || !("serviceWorker" in navigator)) return false;
  const reg = await getRegistrationForExactScope(scope);
  if (!reg) return false;
  if (reg.active?.state === "activated") return true;
  if (reg.active?.state === "activating" || reg.waiting) {
    const worker = reg.active || reg.waiting;
    if (!worker) return false;
    return await new Promise<boolean>((resolve) => {
      let done = false;
      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        worker.removeEventListener("statechange", onState);
        resolve(ok);
      };
      const onState = () => {
        if (reg.active?.state === "activated") finish(true);
        else if (worker.state === "redundant") finish(false);
      };
      const timer = setTimeout(() => finish(reg.active?.state === "activated"), 2500);
      worker.addEventListener("statechange", onState);
      onState();
    });
  }
  return false;
}

function escapeHtmlAttr(val: string): string {
  return val
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function renderProxyUnavailableFrame(
  iframe: HTMLIFrameElement,
  targetUrl: string,
  reason?: string,
): void {
  iframe.dataset.proxyUnavailable = "true";
  iframe.dataset.pendingProxyUrl = targetUrl;
  const safeUrl = escapeHtmlAttr(targetUrl);
  const safeReason = reason ? escapeHtmlAttr(reason) : "";
  iframe.srcdoc = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Connection Error</title>
<style>
  body{margin:0;height:100vh;background:#050505;color:#e7e7e7;font-family:system-ui,-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;text-align:center}
  .card{max-width:440px;padding:24px}
  h2{margin:0 0 10px;font-size:20px;font-weight:700}
  p{margin:0 0 14px;font-size:13px;color:#b8b8b8;line-height:1.5}
  .reason{font-size:11px;color:#7a7a7a;word-break:break-word;margin-bottom:18px}
  button{background:#fff;color:#050505;border:none;border-radius:8px;padding:10px 18px;font-size:13px;font-weight:600;cursor:pointer}
  button:hover{opacity:.9}
</style>
</head>
<body>
  <div class="card">
    <h2>proxy still connecting</h2>
    <p>the service worker or transport wasn't ready in time. Click retry to reconnect and load this page.</p>
    ${safeReason ? `<p class="reason">${safeReason}</p>` : ""}
    <button id="retryBtn" type="button" data-url="${safeUrl}">Retry connection</button>
  </div>
  <script>
    document.getElementById("retryBtn").addEventListener("click", function () {
      this.disabled = true;
      this.textContent = "Reconnecting...";
      window.parent.postMessage({ type: "sunshine-retry-proxy", url: this.getAttribute("data-url") }, "*");
    });
  </script>
</body>
</html>`;
}

if (typeof window !== "undefined") {
  window.addEventListener("message", (event: MessageEvent) => {
    const data = event.data as { type?: string; url?: string } | null;
    if (data?.type !== "sunshine-retry-proxy" || typeof data.url !== "string") return;
    const tabs = window.sunshineApp?.tabs || [];
    const matchingTab = tabs.find((t) => t.iframe?.contentWindow === event.source);
    if (matchingTab?.iframe) {
      navigateIframeTo(matchingTab.iframe, data.url, { forceSwRetry: true });
    }
  });
}

async function prepareProxyNavigation(
  targetScope: string,
  forceSwRetry: boolean,
): Promise<{ ready: boolean; reason?: string }> {
  if (!window.isSecureContext) {
    return {
      ready: false,
      reason: "Service workers require HTTPS or localhost (insecure HTTP context).",
    };
  }
  if (!("serviceWorker" in navigator)) {
    return {
      ready: false,
      reason: "Service workers are unavailable or blocked in this browser/profile.",
    };
  }

  const app = window.sunshineApp as unknown as Record<string, unknown>;
  const w = window as unknown as Record<string, unknown>;
  let failureReason = "";

  const runScramjetInit = async () => {
    if (targetScope !== "/b/s/r/") return;
    const ensureFn = w["ensureScramjetReady"];
    const p =
      typeof ensureFn === "function"
        ? (ensureFn as () => Promise<void>)()
        : w["scramjetReady"] &&
            typeof (w["scramjetReady"] as Promise<unknown>).then === "function"
          ? (w["scramjetReady"] as Promise<unknown>)
          : null;
    if (p) {
      await Promise.race([p, new Promise<void>((r) => setTimeout(r, 4500))]).catch(
        () => {},
      );
    }
  };

  const ensureSwFn = app?.["ensureServiceWorkerReady"] as
    | ((opts?: { scope?: string; forceReRegister?: boolean; timeoutMs?: number }) => Promise<unknown>)
    | undefined;
  const ensureProxyFn = app?.["ensureProxyReady"] as (() => Promise<unknown>) | undefined;
  const waitTransportFn = app?.["waitForTransport"] as
    | ((timeoutMs: number) => Promise<void>)
    | undefined;

  try {
    if (typeof ensureProxyFn === "function") {
      await Promise.race([
        ensureProxyFn(),
        new Promise<void>((r) => setTimeout(r, 4000)),
      ]).catch(() => {});
    }
    const resolvedEnsureSw =
      (app?.["ensureServiceWorkerReady"] as typeof ensureSwFn) || ensureSwFn;
    await Promise.all([
      runScramjetInit(),
      typeof resolvedEnsureSw === "function"
        ? resolvedEnsureSw({ scope: targetScope, forceReRegister: forceSwRetry, timeoutMs: 8000 })
        : Promise.resolve(),
    ]);
    const resolvedWaitTransport =
      (app?.["waitForTransport"] as typeof waitTransportFn) || waitTransportFn;
    let transportReady = true;
    if (typeof resolvedWaitTransport === "function") {
      transportReady = await resolvedWaitTransport(4500)
        .then(() => true)
        .catch((err: unknown) => {
          if (err instanceof Error && err.message) failureReason = err.message;
          return false;
        });
    }
    if (transportReady && (await isActiveServiceWorkerForScope(targetScope))) {
      return { ready: true };
    }
  } catch (e: unknown) {
    failureReason = (e as Error)?.message || String(e);
    console.warn(
      "navigateIframeTo: transport/service worker not ready, attempting recovery...",
      failureReason,
    );
  }

  const conn = w["sunshineConnection"] as
    | {
        recoverOnWake?: (opts?: { forceReapply?: boolean }) => Promise<void>;
        ensureServiceWorkerReady?: (opts?: {
          scope?: string;
          forceReRegister?: boolean;
          timeoutMs?: number;
        }) => Promise<unknown>;
      }
    | undefined;
  try {
    await runScramjetInit();
    if (conn?.ensureServiceWorkerReady) {
      await conn.ensureServiceWorkerReady({
        scope: targetScope,
        forceReRegister: true,
        timeoutMs: 8000,
      });
    } else if (typeof ensureSwFn === "function") {
      await ensureSwFn({ scope: targetScope, forceReRegister: true, timeoutMs: 8000 });
    } else {
      await navigator.serviceWorker.register(["", "b", "sw.js"].join("/"), {
        scope: targetScope,
      });
    }
    if (conn?.recoverOnWake) {
      await Promise.race([
        conn.recoverOnWake({ forceReapply: true }),
        new Promise<void>((r) => setTimeout(r, 4000)),
      ]).catch(() => {});
    }
    if (typeof waitTransportFn === "function") {
      await waitTransportFn(4000).catch(() => {});
    }
  } catch (recoveryErr: unknown) {
    failureReason = (recoveryErr as Error)?.message || failureReason;
    console.warn("navigateIframeTo: recovery failed", failureReason);
  }

  const active = await isActiveServiceWorkerForScope(targetScope);
  return active
    ? { ready: true }
    : {
        ready: false,
        reason: failureReason || "Service worker did not reach activated state.",
      };
}

export function navigateIframeTo(
  iframe: HTMLIFrameElement,
  url: string,
  options?: { isRecoveryRetry?: boolean; forceSwRetry?: boolean },
): void {
  if (!url || !iframe) return;
  const iframeExt = iframe as HTMLIFrameElement & Record<string, unknown>;
  const tab = window.sunshineApp.tabs!.find((t) => t.iframe === iframe);
  showLoading((tab?.id || getTabIdFromIframe(iframe)) ?? undefined);
  window.sunshineApp.isLoading = true;
  delete iframe.dataset.reloadAttempted;
  if (!options?.isRecoveryRetry) {
    delete iframe.dataset.reloadCount;
    delete iframe.dataset.lastReloadAt;
    delete iframe.dataset.uvFallbackAttempted;
    delete iframe.dataset.mochiProxyFallbackAttempted;
  }
  iframe.parentElement?.classList.remove("loaded");

  if (tab) {
    if (!tab.fixedTitle) {
      tab.title = "fetching data...";
    }
    if (!tab.fixedFavicon) {
      tab.favicon = null;
    }
    if (window.sunshineApp.renderTabs)
      (window.sunshineApp.renderTabs as () => void)();
  }

  iframe.dataset.navigationStarted = "true";
  iframe.dataset.retryTargetUrl = url;
  delete iframe.dataset.timeoutFallback;
  iframe.removeAttribute("srcdoc");
  delete iframe.dataset.proxyUnavailable;
  delete iframe.dataset.manualUrl;
  delete iframe.dataset.pendingProxyUrl;

  clearIframeLoadFailTimeout(iframe);
  if (iframeExt.__usableTimeout) {
    clearTimeout(iframeExt.__usableTimeout as ReturnType<typeof setTimeout>);
    iframeExt.__usableTimeout = null;
  }

  const navSeq = String(Number(iframe.dataset.navSeq || "0") + 1);
  iframe.dataset.navSeq = navSeq;
  const resolvedTabId = (tab?.id || getTabIdFromIframe(iframe)) ?? null;
  const isGameTarget = isGameTabOrUrl(url, tab);
  const proxyScope = getProxyScopeFromUrl(url);
  const isScramjetUrl = proxyScope === "/b/s/r/";
  const armLoadFailTimeout = () => {
    clearIframeLoadFailTimeout(iframe);
    const loadTimeoutMs = isCloudGamingUrl(url)
      ? CLOUD_GAMING_LOAD_TIMEOUT_MS
      : isScramjetUrl && iframe.dataset.uvFallbackAttempted !== "true"
        ? SCRAMJET_UV_FALLBACK_TIMEOUT_MS
        : isGameTarget
          ? GAME_LOAD_TIMEOUT_MS
          : IFRAME_LOAD_TIMEOUT_MS;
    iframeExt.__loadFailTimeout = window.setTimeout(() => {
      if (iframe.dataset.navSeq !== navSeq) return;
      if (iframe.parentElement?.classList.contains("loaded")) return;
      if (isScramjetUrl && trySwitchScramjetToUvFallback(iframe, url, "scramjet timeout")) {
        return;
      }
      if (trySwitchMochiGameToProxyFallback(iframe, url, "mochi game timeout")) {
        return;
      }
      triggerCookieTimeoutFallback(iframe, isGameTarget, resolvedTabId);
    }, loadTimeoutMs);
  };
  if (iframe.dataset.retryTimer) {
    window.clearTimeout(Number(iframe.dataset.retryTimer));
    delete iframe.dataset.retryTimer;
  }

  if (proxyScope && !isServiceWorkerSupportedContext()) {
    // Plain HTTP (non-localhost) cannot register Service Workers; transparently
    // route through the server-side rewriting HTTP proxy (`/p/`).
    const decodedTarget = decodeUrl(url);
    const fallbackUrl =
      decodedTarget && /^https?:\/\//i.test(decodedTarget)
        ? encodeHttpProxyUrl(decodedTarget)
        : url;
    delete iframe.dataset.pendingProxyUrl;
    iframe.removeAttribute("srcdoc");
    armLoadFailTimeout();
    iframe.src = fallbackUrl;
    return;
  }
  if (proxyScope) {
    iframe.dataset.pendingProxyUrl = url;
    (async () => {
      const { ready, reason } = await prepareProxyNavigation(
        proxyScope,
        Boolean(options?.forceSwRetry),
      );
      if (iframe.dataset.navSeq !== navSeq) return;
      if (ready) {
        delete iframe.dataset.pendingProxyUrl;
        iframe.removeAttribute("srcdoc");
        // Arm the page load timeout AFTER SW + transport are ready, not before
        armLoadFailTimeout();
        iframe.src = url;
      } else {
        if (
          isScramjetUrl &&
          trySwitchScramjetToUvFallback(iframe, url, reason || "scramjet sw/transport not ready")
        ) {
          return;
        }
        hideLoading((tab?.id || getTabIdFromIframe(iframe)) ?? undefined);
        window.sunshineApp.isLoading = false;
        iframe.parentElement?.classList.add("loaded");
        if (tab && !tab.fixedTitle) {
          tab.title = "Connection Error";
        }
        if (window.sunshineApp.renderTabs) {
          (window.sunshineApp.renderTabs as () => void)();
        }
        renderProxyUnavailableFrame(iframe, url, reason);
      }
    })();
  } else {
    armLoadFailTimeout();
    iframe.src = url;
  }
}

export function cleanupIframe(iframe: HTMLIFrameElement): void {
  if (!iframe) return;
  const iframeExt = iframe as HTMLIFrameElement & Record<string, unknown>;
  const handlers = iframeExt.__sunshineInternalHandlers as
    | { onError: EventListener; onLoad: EventListener }
    | null
    | undefined;
  if (handlers) {
    iframe.removeEventListener("error", handlers.onError);
    iframe.removeEventListener("load", handlers.onLoad);
    iframeExt.__sunshineInternalHandlers = null;
  }
  iframeExt[SUSPEND_KEY] = undefined;
  detachContentWindowListeners(iframe);
  iframe.removeAttribute("srcdoc");
  iframe.removeAttribute("data-navigation-started");
  iframe.removeAttribute("data-reload-attempted");
  iframe.removeAttribute("data-manual-url");
  delete iframe.dataset.reloadCount;
  teardownIframeElement(iframe);
  const wrapper = iframe.parentElement;
  if (wrapper) {
    wrapper.style.boxShadow = "";
    wrapper.classList.remove(
      "loaded",
      "active",
      "active-split-left",
      "active-split-right",
      "active-focus",
    );
  }
}

interface sunshineSuspendState {
  hiddenPatched?: boolean;
  rafSuspended?: boolean;
}

const SUSPEND_KEY = "__sunshineSuspend";

function trySuspendAnimations(win: Window & typeof globalThis): void {
  try {
    if ((win as any).__sunshineSuspendedRAF) return;
    const origRAF = win.requestAnimationFrame;
    const origCAF = win.cancelAnimationFrame;
    (win as any).__sunshineSuspendedRAF = origRAF;
    (win as any).__sunshineSuspendedCAF = origCAF;
    const queued = new Map<number, FrameRequestCallback>();
    let seq = 900000;
    (win as any).__sunshineQueuedRAF = queued;
    (win as any).requestAnimationFrame = (cb: FrameRequestCallback) => {
      const id = ++seq;
      if (typeof cb === "function") {
        // Keep bounded to the latest 32 callbacks so runaway loops don't leak memory while suspended
        if (queued.size >= 32) {
          const oldest = queued.keys().next().value;
          if (oldest !== undefined) queued.delete(oldest);
        }
        queued.set(id, cb);
      }
      return id;
    };
    (win as any).cancelAnimationFrame = (id: number) => {
      queued.delete(id);
      try {
        origCAF.call(win, id);
      } catch {}
    };
  } catch (e) {}
  try {
    const doc = win.document;
    if (doc) {
      const pausedMedia: HTMLMediaElement[] = [];
      doc.querySelectorAll("audio, video").forEach((el) => {
        const m = el as HTMLMediaElement;
        if (!m.paused) {
          try {
            m.pause();
            pausedMedia.push(m);
          } catch {}
        }
      });
      (win as any).__sunshinePausedMedia = pausedMedia;
    }
  } catch (e) {}
}

function tryRestoreAnimations(win: Window & typeof globalThis): void {
  try {
    const origRAF = (win as any).__sunshineSuspendedRAF as typeof window.requestAnimationFrame | undefined;
    const origCAF = (win as any).__sunshineSuspendedCAF as typeof window.cancelAnimationFrame | undefined;
    const queued = (win as any).__sunshineQueuedRAF as Map<number, FrameRequestCallback> | undefined;
    if (origRAF) {
      win.requestAnimationFrame = origRAF;
      if (origCAF) win.cancelAnimationFrame = origCAF;
      (win as any).__sunshineSuspendedRAF = undefined;
      (win as any).__sunshineSuspendedCAF = undefined;
      (win as any).__sunshineQueuedRAF = undefined;
      if (queued && queued.size > 0) {
        const callbacks = Array.from(queued.values());
        queued.clear();
        for (const cb of callbacks) {
          try {
            origRAF.call(win, cb);
          } catch {}
        }
      }
    }
  } catch (e) {}
  try {
    const pausedMedia = (win as any).__sunshinePausedMedia as HTMLMediaElement[] | undefined;
    (win as any).__sunshinePausedMedia = undefined;
    if (Array.isArray(pausedMedia)) {
      for (const m of pausedMedia) {
        try {
          void m.play()?.catch?.(() => {});
        } catch {}
      }
    }
  } catch (e) {}
}

export function reduceIframeMemory(iframe: HTMLIFrameElement): void {
  if (!iframe) return;
  const iframeExt = iframe as HTMLIFrameElement &
    Record<string, sunshineSuspendState | undefined>;
  if (iframeExt[SUSPEND_KEY]) return;

  const state: sunshineSuspendState = {};

  try {
    const win = iframe.contentWindow as
      | (Window & typeof globalThis)
      | null;
    if (!win) return;

    try {
      win.performance?.clearResourceTimings?.();
    } catch (e) {}

    try {
      iframe.blur();
      win.blur?.();
    } catch (e) {}

    iframe.setAttribute("loading", "lazy");

    let doc: Document | null = null;
    try {
      doc = win.document;
    } catch (e) {
      doc = null;
    }
    if (!doc) {
      iframeExt[SUSPEND_KEY] = state;
      return;
    }

    try {
      Object.defineProperty(doc, "hidden", {
        configurable: true,
        get: () => true,
      });
      Object.defineProperty(doc, "visibilityState", {
        configurable: true,
        get: () => "hidden",
      });
      state.hiddenPatched = true;
      try {
        doc.dispatchEvent(new Event("visibilitychange"));
      } catch (e) {}
    } catch (e) {}

    try {
      trySuspendAnimations(win);
      state.rafSuspended = true;
    } catch (e) {}
  } catch (e) {}

  iframeExt[SUSPEND_KEY] = state;
}

export function restoreIframeMemory(iframe: HTMLIFrameElement): void {
  if (!iframe) return;
  const iframeExt = iframe as HTMLIFrameElement &
    Record<string, sunshineSuspendState | undefined>;
  const state = iframeExt[SUSPEND_KEY];
  if (!state) return;
  iframeExt[SUSPEND_KEY] = undefined;

  iframe.removeAttribute("loading");

  let doc: Document | null = null;
  let win: Window | null = null;
  try {
    win = iframe.contentWindow;
    doc = iframe.contentWindow?.document ?? null;
  } catch (e) {
    doc = null;
  }

  if (win && state.rafSuspended) {
    tryRestoreAnimations(win as Window & typeof globalThis);
  }

  if (doc && state.hiddenPatched) {
    try {
      delete (doc as unknown as Record<string, unknown>).hidden;
      delete (doc as unknown as Record<string, unknown>).visibilityState;
    } catch (e) {}
    try {
      doc.dispatchEvent(new Event("visibilitychange"));
    } catch (e) {}
  }
}

function updateTabDetails(iframe: HTMLIFrameElement): void {
  const tabToUpdate = window.sunshineApp.tabs!.find(
    (tab) => tab.iframe === iframe,
  );
  if (!tabToUpdate || iframe.dataset.proxyUnavailable === "true") return;
  const prevTitle = tabToUpdate.title;
  const prevFavicon = tabToUpdate.favicon;
  let isReloading = false;
  try {
    const iframeWindow = iframe.contentWindow!;
    const doc = iframeWindow.document;
    const currentProxiedUrl =
      iframe.dataset.manualUrl || iframeWindow.location.href;
    const realUrl = decodeUrl(currentProxiedUrl);

    const newTitle = (doc.title || "").trim();
    const bodyText = (doc.body?.innerText || "").trim();
    const isExpress404Fallthrough =
      newTitle === "404" &&
      (!!doc.getElementById("msgBox") ||
        bodyText.includes("Your content will be available very soon"));
    const isScramjetErrorPage =
      (newTitle === "Error" || bodyText.includes("Scramjet v") || !!doc.getElementById("errorTitle")) &&
      (bodyText.includes("There was an error loading") ||
        bodyText.includes("Uh oh!") ||
        bodyText.includes("attempted to fetch from same origin"));
    const isProxyTransientError =
      (newTitle === "Scramjet" && bodyText.includes("Initializing proxy")) ||
      ((newTitle === "Error" || newTitle === "504") &&
        bodyText.includes("gateway timeout")) ||
      isScramjetErrorPage;
    const currentUrl = iframe.dataset.manualUrl || iframe.src;
    const isProxyTarget = !!getProxyScopeFromUrl(currentUrl);
    const shouldRecoverProxy =
      isProxyTarget && (isExpress404Fallthrough || isProxyTransientError);

    if (!tabToUpdate.fixedTitle) {
      if (newTitle && !shouldRecoverProxy) {
        tabToUpdate.title = newTitle;
      } else if (tabToUpdate.title === "fetching data..." || shouldRecoverProxy) {
        try {
          tabToUpdate.title =
            prevTitle &&
            prevTitle !== "404" &&
            prevTitle !== "Scramjet" &&
            prevTitle !== "Error"
              ? prevTitle
              : new URL(realUrl).hostname || "fetching data...";
        } catch (e) {
          tabToUpdate.title = "fetching data...";
        }
      }
    }

    if (shouldRecoverProxy) {
      const isCurrentScramjet = getProxyScopeFromUrl(currentUrl) === "/b/s/r/";
      // If Scramjet rendered a hard error page ("Uh oh! There was an error loading..."),
      // immediately switch to Ultraviolet instead of retrying the same failing Scramjet load.
      if (isCurrentScramjet && isScramjetErrorPage) {
        if (trySwitchScramjetToUvFallback(iframe, currentUrl, "scramjet error page")) {
          return;
        }
      }
      const MAX_RELOADS = isCurrentScramjet ? 2 : RETRY_IFRAME_BACKOFF_MS.length;
      const reloadCount = parseInt(iframe.dataset.reloadCount || "0", 10);
      if (isCurrentScramjet && reloadCount >= MAX_RELOADS) {
        if (trySwitchScramjetToUvFallback(iframe, currentUrl, "scramjet load error")) {
          return;
        }
      }
      const lastReloadAt = parseInt(iframe.dataset.lastReloadAt || "0", 10);
      const minIntervalMs =
        RETRY_IFRAME_BACKOFF_MS[
          Math.min(reloadCount, RETRY_IFRAME_BACKOFF_MS.length - 1)
        ] ?? 600;
      const now = Date.now();
      const elapsed = lastReloadAt ? now - lastReloadAt : minIntervalMs;
      const isActiveTab = document.body.classList.contains("split-view")
        ? tabToUpdate.id === (window.sunshineApp as any)?.splitPair?.left ||
          tabToUpdate.id === (window.sunshineApp as any)?.splitPair?.right ||
          tabToUpdate.id === (window.sunshineApp as any)?.getActiveTab?.()?.id
        : tabToUpdate.id === (window.sunshineApp as any)?.getActiveTab?.()?.id;
      if (reloadCount < MAX_RELOADS) {
        iframe.dataset.reloadCount = (reloadCount + 1).toString();
        isReloading = true;
        if (!tabToUpdate.fixedTitle) {
          tabToUpdate.title =
            prevTitle &&
            prevTitle !== "404" &&
            prevTitle !== "Scramjet" &&
            prevTitle !== "Error"
              ? prevTitle
              : "fetching data...";
        }
        iframe.parentElement?.classList.remove("loaded");

        const delayMs = elapsed >= minIntervalMs ? 0 : minIntervalMs - elapsed;
        if (iframe.dataset.retryTimer) {
          window.clearTimeout(Number(iframe.dataset.retryTimer));
        }
        const timerId = window.setTimeout(() => {
          delete iframe.dataset.retryTimer;
          iframe.dataset.lastReloadAt = Date.now().toString();
          navigateIframeTo(iframe, currentUrl, {
            isRecoveryRetry: true,
            forceSwRetry: isExpress404Fallthrough && reloadCount >= 1,
          });
        }, delayMs);
        iframe.dataset.retryTimer = String(timerId);
        return;
      }

      hideLoading(tabToUpdate.id);
      window.sunshineApp.isLoading = false;
      iframe.parentElement?.classList.add("loaded");
      if (!tabToUpdate.fixedTitle) {
        tabToUpdate.title = "Connection Error";
      }
      renderProxyUnavailableFrame(
        iframe,
        currentUrl,
        "Proxy transport/upstream failed to load this page after retries.",
      );
      if (window.sunshineApp.renderTabs) {
        (window.sunshineApp.renderTabs as () => void)();
      }
      return;
    } else if (newTitle) {
      delete iframe.dataset.reloadCount;
      delete iframe.dataset.lastReloadAt;
    }
    const iconLink = doc.querySelector("link[rel*='icon']");
    if (!tabToUpdate.fixedFavicon) {
      if (iconLink) {
        const decodedFavicon = decodeUrl((iconLink as HTMLLinkElement).href);
        tabToUpdate.favicon = decodedFavicon ? getProxyUrl(decodedFavicon) : null;
      } else {
        try {
          tabToUpdate.favicon = getProxyUrl(
            new URL("favicon.ico", realUrl).href,
          );
        } catch (e) {
          tabToUpdate.favicon = null;
        }
      }
    }
  } catch (e) {
    tabToUpdate.title = prevTitle || "new tab";
    if (!tabToUpdate.fixedFavicon) {
      tabToUpdate.favicon = prevFavicon || null;
    }
  } finally {
    if (!isReloading && window.sunshineApp.renderTabs)
      (window.sunshineApp.renderTabs as () => void)();
  }
}

function setupIframeContentListeners(
  iframe: HTMLIFrameElement,
  historyManager: NonNullable<sunshineTab["historyManager"]>,
  tabId: number | null,
): void {
  try {
    const iframeWindow = iframe.contentWindow;
    const hasManualUrl = !!iframe.dataset.manualUrl;
    const isBlank = iframeWindow?.location?.href === "about:blank";
    if (!iframeWindow || iframeWindow === window || (isBlank && !hasManualUrl))
      return;

    const handleNav = (isReplace = false): void => {
      const newUrlInIframe = iframeWindow.location.href;
      const baseManualUrl = iframe.dataset.manualUrl;
      let finalUrlToPush = newUrlInIframe;
      if (baseManualUrl && newUrlInIframe.startsWith("about:blank")) {
        try {
          const newUrlObj = new URL(newUrlInIframe, window.location.origin);
          const baseManualUrlObj = new URL(baseManualUrl);
          baseManualUrlObj.hash = newUrlObj.hash;
          baseManualUrlObj.search = newUrlObj.search;
          finalUrlToPush = baseManualUrlObj.toString();
        } catch (e) {
          finalUrlToPush = newUrlInIframe;
        }
      }
      if (finalUrlToPush !== "about:blank") {
        const currentHistoryUrl = historyManager.getCurrentUrl?.();
        if (isReplace) {
          historyManager.replace(finalUrlToPush);
        } else if (!currentHistoryUrl || currentHistoryUrl !== finalUrlToPush) {
          historyManager.push(finalUrlToPush);
        } else {
          historyManager.replace(finalUrlToPush);
        }
      }
    };

    const historyProto =
      (iframeWindow as Window & { History?: { prototype?: History } }).History
        ?.prototype || Object.getPrototypeOf(iframeWindow.history);
    if (historyProto && !(historyProto.pushState as any)?.__isPatched) {
      const originalPushState = historyProto.pushState;
      historyProto.pushState = function (
        ...args: Parameters<typeof History.prototype.pushState>
      ) {
        const res = originalPushState.apply(this, args);
        handleNav();
        return res;
      };
      (historyProto.pushState as any).__isPatched = true;
    }
    if (historyProto && !(historyProto.replaceState as any)?.__isPatched) {
      const originalReplaceState = historyProto.replaceState;
      historyProto.replaceState = function (
        ...args: Parameters<typeof History.prototype.replaceState>
      ) {
        const res = originalReplaceState.apply(this, args);
        handleNav(true);
        return res;
      };
      (historyProto.replaceState as any).__isPatched = true;
    }

    const beforeUnloadHandler = () => {
      showLoading(tabId ?? undefined);
      window.sunshineApp.isLoading = true;
      iframe.parentElement?.classList.remove("loaded");
      const tab = window.sunshineApp.tabs!.find((t) => t.id === tabId);
      if (tab) {
        if (!tab.fixedTitle) {
          tab.title = "fetching data...";
        }
        if (!tab.fixedFavicon) {
          tab.favicon = null;
        }
        if (window.sunshineApp.renderTabs)
          (window.sunshineApp.renderTabs as () => void)();
      }
    };
    (iframeWindow as Window & Record<string, unknown>).__beforeUnloadHandler =
      beforeUnloadHandler;
    iframeWindow.addEventListener("beforeunload", beforeUnloadHandler);

    const domLoadedHandler = () => {
      clearIframeLoadFailTimeout(iframe);
      clearIframeLoadFailTimeout(iframe);
  if (loadingTimeout) clearTimeout(loadingTimeout);

      try {
        const currentUrl = iframeWindow.location.href;
        if (currentUrl && currentUrl !== "about:blank")
          historyManager.replace(currentUrl);
      } catch (e) {}

      updateTabDetails(iframe);
    };
    (iframeWindow as Window & Record<string, unknown>).__domContentLoadedHandler =
      domLoadedHandler;
    iframeWindow.addEventListener("DOMContentLoaded", domLoadedHandler);

    const mouseDownHandler = () => {
      const focusEvent = new CustomEvent("iframe-focus", {
        detail: { tabId },
        bubbles: false,
      });
      iframe.dispatchEvent(focusEvent);
    };
    (iframeWindow as Window & Record<string, unknown>).__sunshineFocusHandler =
      mouseDownHandler;
    iframeWindow.addEventListener("mousedown", mouseDownHandler, true);
  } catch (e) {
    console.warn("could not attach listeners to iframe content.");
  }
}

let _searchInputNav: HTMLInputElement | null = null;
let _backIcon: HTMLElement | null = null;
let _forwardIcon: HTMLElement | null = null;
let _lockIcon: HTMLElement | null = null;
let _navElCheckCount = 0;

function getNavEls() {
  _navElCheckCount++;
  const needsRefresh = _navElCheckCount % 100 === 0;
  if (!_searchInputNav || needsRefresh) _searchInputNav = document.getElementById("searchInputt") as HTMLInputElement | null;
  if (!_backIcon || needsRefresh) _backIcon = document.getElementById("backIcon");
  if (!_forwardIcon || needsRefresh) _forwardIcon = document.getElementById("forwardIcon");
  if (!_lockIcon || needsRefresh) _lockIcon = document.getElementById("lockIcon");
}

export function updateHistoryUI(
  activeTab: sunshineTab,
  { currentUrl, canGoBack, canGoForward }: HistoryUIState,
): void {
  getNavEls();
  const stillExists =
    activeTab && window.sunshineApp?.tabs?.some((tab) => tab.id === activeTab.id);

  if (!activeTab || !activeTab.iframe || !stillExists) {
    if (_searchInputNav) _searchInputNav.value = "";
    if (_backIcon) _backIcon.classList.add("disabled");
    if (_forwardIcon) _forwardIcon.classList.add("disabled");
    if (_lockIcon) _lockIcon.className = "fa-solid fa-magnifying-glass";
    return;
  }

  const { iframe } = activeTab;

  if (_backIcon && _forwardIcon) {
    _backIcon.classList.toggle("disabled", !canGoBack);
    _forwardIcon.classList.toggle("disabled", !canGoForward);
  }

  if (_searchInputNav) {
    let displayUrl: string | null | undefined = currentUrl;
    if (displayUrl === undefined || displayUrl === null) {
      displayUrl = iframe.dataset.manualUrl || iframe.src;
    }

    const decoded = decodeUrl(displayUrl);
    let displayText: string = decoded;

    try {
      const formatter = window.sunshineApp && window.sunshineApp.getGameDisplayLabel;
      if (typeof formatter === "function") {
        const custom = formatter(decoded);
        if (custom) displayText = custom as string;
      }
    } catch (e) {}

    if (
      displayText === decoded &&
      activeTab.gameDisplayByUrl &&
      typeof activeTab.gameDisplayByUrl === "object"
    ) {
      const normalized = normalizeGameHistoryUrl(decoded);
      const remembered = normalized
        ? (activeTab.gameDisplayByUrl as Record<string, string>)[normalized]
        : null;
      if (remembered) displayText = remembered;
    }

    if (displayText === decoded && activeTab.fixedTitle) {
      const rawTitle = (activeTab.title || "").trim();
      const safeTitle = rawTitle.toLowerCase();
      if (
        safeTitle &&
        safeTitle !== "fetching data..." &&
        safeTitle !== "new tab"
      ) {
        const source = (
          localStorage.getItem("gameSource") || "selenite"
        ).toLowerCase();
        displayText = `game: ${safeTitle} / source: ${source}`;
      }
    }

    if (document.activeElement !== _searchInputNav) {
      _searchInputNav.value =
        displayText === "about:blank" || !displayText ? "" : displayText;
    }

    if (_lockIcon) {
      const real = (decoded || "").trim().toLowerCase();
      const hasProtocol = /^[a-z]+:\/\//i.test(real);

      let newClass = "";
      if (!real || real === "about:blank" || !hasProtocol) {
        newClass = "fa-solid fa-magnifying-glass";
      } else if (real.startsWith("https://")) {
        newClass = "fa-solid fa-lock";
      } else {
        newClass = "fa-solid fa-unlock";
      }

      if (_lockIcon.className !== newClass) {
        _lockIcon.className = newClass;
      }
    }
  }
}

export function initializeIframe(
  iframe: HTMLIFrameElement,
  historyManager: NonNullable<sunshineTab["historyManager"]>,
  tabId: number | null,
): void {
  const iframeExt = iframe as HTMLIFrameElement & Record<string, unknown>;

  const onError = (): void => {
    clearIframeLoadFailTimeout(iframe);
    clearIframeLoadFailTimeout(iframe);
  if (loadingTimeout) clearTimeout(loadingTimeout);
    if (iframeExt.__usableTimeout) {
      clearTimeout(iframeExt.__usableTimeout as ReturnType<typeof setTimeout>);
      iframeExt.__usableTimeout = null;
    }
    hideLoading(tabId ?? undefined);
    window.sunshineApp.isLoading = false;
  };

  const onLoad = (): void => {
    clearIframeLoadFailTimeout(iframe);
    clearIframeLoadFailTimeout(iframe);
  if (loadingTimeout) clearTimeout(loadingTimeout);
    if (iframeExt.__usableTimeout) {
      clearTimeout(iframeExt.__usableTimeout as ReturnType<typeof setTimeout>);
      iframeExt.__usableTimeout = null;
    }

    let newUrl: string | undefined;
    try {
      newUrl =
        iframe.dataset.manualUrl ??
        iframe.contentWindow?.location.href ??
        iframe.src;
    } catch (e) {
      newUrl = iframe.dataset.manualUrl ?? iframe.src;
    }

    if (
      newUrl &&
      newUrl !== "about:blank" &&
      newUrl !== "about:srcdoc" &&
      iframe.dataset.proxyUnavailable !== "true"
    ) {
      historyManager.push(newUrl);
    }

    updateTabDetails(iframe);

    hideLoading(tabId ?? undefined);
    window.sunshineApp.isLoading = false;
    iframe.parentElement?.classList.add("loaded");

    setupIframeContentListeners(iframe, historyManager, tabId);

    if (iframe.dataset.timeoutFallback !== "true" && iframe.dataset.navSeq) {
      startStuckGameScreenWatcher(iframe, tabId, iframe.dataset.navSeq);
    }
  };

  iframe.addEventListener("error", onError);
  iframe.addEventListener("load", onLoad);
  iframeExt.__sunshineInternalHandlers = { onError, onLoad };
}
