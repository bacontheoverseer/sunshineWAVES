import { useEffect, useRef, useState } from "preact/hooks";
import { getAdMode, type AdMode } from "../core/cookieCoins";

const ADSTERRA_NATIVE_ID = "a182d8290283cad067b3206226b75266";
const ADSTERRA_NATIVE_SRC = `https://bauval.org/21/${ADSTERRA_NATIVE_ID}`;

const ADSTERRA_BANNER_728_KEY = "7546ce6c25f0b9a8174d504fa287a48f";
const ADSTERRA_BANNER_728_SRC = `https://bauval.org/22/${ADSTERRA_BANNER_728_KEY}`;

const ADSTERRA_SKYSCRAPER_160_KEY = "cfed1655280c6e81415751d4030b5fd4";
const ADSTERRA_SKYSCRAPER_160_SRC = `https://bauval.org/22/${ADSTERRA_SKYSCRAPER_160_KEY}`;

// Client-side cache so each ad creative URL is only moderated once per session
const clientModCache = new Map<string, boolean>();

function normalizeImageUrl(raw: string): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (s.startsWith("//")) return "https:" + s;
  if (/^https?:\/\//i.test(s)) return s;
  if (/^data:image\/(jpeg|jpg|png|webp|gif);base64,/i.test(s) && s.length <= 450000) return s;
  return "";
}

function trySnapshotImgToDataUrl(img: HTMLImageElement): string {
  try {
    if (!img.complete || img.naturalWidth < 24 || img.naturalHeight < 24) return "";
    const c = document.createElement("canvas");
    const scale = Math.min(1, 160 / Math.max(img.naturalWidth, img.naturalHeight));
    c.width = Math.max(1, Math.round(img.naturalWidth * scale));
    c.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = c.getContext("2d");
    if (!ctx) return "";
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.65);
  } catch {
    return "";
  }
}

function collectUrlsFromRoot(root: Document | ShadowRoot, win: Window | null, urls: Set<string>): void {
  try {
    const imgs = root.querySelectorAll("img");
    for (let i = 0; i < imgs.length; i++) {
      const img = imgs[i] as HTMLImageElement;
      const candidates = [
        img.currentSrc,
        img.getAttribute("src"),
        img.getAttribute("data-src"),
        img.src,
      ];
      let added = false;
      for (const c of candidates) {
        const src = normalizeImageUrl(c || "");
        if (src && !/pixel|beacon|track|1x1|\.svg(\?|$)/i.test(src)) {
          urls.add(src);
          added = true;
        }
      }
      if (!added && /^blob:/i.test(img.currentSrc || img.src || "")) {
        const snap = trySnapshotImgToDataUrl(img);
        if (snap) urls.add(snap);
      }
    }
    const sources = root.querySelectorAll("source[srcset]");
    for (let s = 0; s < sources.length; s++) {
      const rawSet = sources[s].getAttribute("srcset") || "";
      const firstUrl = rawSet.split(",")[0]?.trim().split(/\s+/)[0] || "";
      const src = normalizeImageUrl(firstUrl);
      if (src && !/pixel|beacon|track|1x1|\.svg(\?|$)/i.test(src)) {
        urls.add(src);
      }
    }
    const all = root.querySelectorAll("div, a, span, figure, section, article, li, td");
    for (let j = 0; j < all.length; j++) {
      const el = all[j] as HTMLElement;
      const inlineBg = el.style?.backgroundImage || "";
      const compBg = win ? win.getComputedStyle(el).backgroundImage || "" : "";
      const bg = inlineBg || compBg;
      if (bg && bg !== "none") {
        const matches = bg.matchAll(/url\(["']?([^"')]+)["']?\)/gi);
        for (const m of matches) {
          const u = normalizeImageUrl(m[1] || "");
          if (u && !/pixel|beacon|track|1x1|\.svg(\?|$)/i.test(u)) {
            urls.add(u);
          }
        }
      }
      if (el.shadowRoot) {
        collectUrlsFromRoot(el.shadowRoot, win, urls);
      }
    }
    const subFrames = root.querySelectorAll("iframe");
    for (let f = 0; f < subFrames.length; f++) {
      try {
        const subDoc = (subFrames[f] as HTMLIFrameElement).contentDocument;
        if (subDoc) collectUrlsFromRoot(subDoc, subDoc.defaultView, urls);
      } catch {
        // Cross-origin nested iframe
      }
    }
  } catch {
    // Cross-origin or detached node — skip passively
  }
}

function extractImageUrlsFromDoc(doc: Document): string[] {
  const urls = new Set<string>();
  collectUrlsFromRoot(doc, doc.defaultView, urls);
  return Array.from(urls).slice(0, 8);
}

export interface AdSlotProps {
  placement:
    | "games-top"
    | "games-infeed"
    | "games-bottom"
    | "chat-top"
    | "chat-sidebar"
    | "chat-infeed"
    | "chat-bottom"
    | "home-left"
    | "home-right";
  /** Which Adsterra unit to render: 728x90 leaderboard, 160x600 skyscraper, or responsive native banner */
  variant?: "banner728" | "skyscraper160" | "native";
  /** Minimum tier required to render this slot (defaults to "full" — non-Cookie Master users) */
  minTier?: "full" | "reduced";
  className?: string;
  /** Backwards-compatible format hint (maps to variant if variant is omitted) */
  format?: "auto" | "horizontal" | "rectangle" | "fluid";
}

function shouldRenderForMode(mode: AdMode, minTier: "full" | "reduced"): boolean {
  if (mode === "none") return false;
  if (minTier === "reduced") return mode === "reduced" || mode === "full";
  return mode === "full";
}

function buildBanner728SrcDoc(): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent;display:flex;align-items:center;justify-content:center;}</style></head><body><script>atOptions={'key':'${ADSTERRA_BANNER_728_KEY}','format':'iframe','height':90,'width':728,'params':{}};</script><script data-cfasync="false" src="${ADSTERRA_BANNER_728_SRC}"></script></body></html>`;
}

function buildNativeBannerSrcDoc(): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;width:100%;overflow:hidden;background:transparent;color:#e2e8f0;font-family:system-ui,-apple-system,sans-serif;}#container-${ADSTERRA_NATIVE_ID}{width:100%;}</style></head><body><script async fetchpriority="high" data-cfasync="false" src="${ADSTERRA_NATIVE_SRC}"></script><div id="container-${ADSTERRA_NATIVE_ID}"></div></body></html>`;
}

function buildSkyscraper160SrcDoc(): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent;display:flex;align-items:center;justify-content:center;}</style></head><body><script>atOptions={'key':'${ADSTERRA_SKYSCRAPER_160_KEY}','format':'iframe','height':600,'width':160,'params':{}};</script><script data-cfasync="false" src="${ADSTERRA_SKYSCRAPER_160_SRC}"></script></body></html>`;
}

const BANNER_728_SRCDOC = buildBanner728SrcDoc();
const SKYSCRAPER_160_SRCDOC = buildSkyscraper160SrcDoc();
const NATIVE_BANNER_SRCDOC = buildNativeBannerSrcDoc();

export default function AdSlot({
  placement,
  variant,
  minTier = "full",
  className = "",
  format = "horizontal",
}: AdSlotProps) {
  const [adMode, setAdMode] = useState<AdMode>(() => getAdMode());
  const resolvedVariant: "banner728" | "skyscraper160" | "native" =
    variant || (format === "rectangle" || format === "fluid" ? "native" : "banner728");
  const isNative = resolvedVariant === "native";
  // Native banners start softly blurred ("pending") until OpenAI confirms all thumbnails are safe
  const [scanState, setScanState] = useState<"pending" | "safe" | "flagged">(() =>
    isNative ? "pending" : "safe"
  );
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const checkedUrlsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const sync = () => setAdMode(getAdMode());
    window.addEventListener("sunshine-ad-free-changed", sync);
    window.addEventListener("cookie-master-changed", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("sunshine-ad-free-changed", sync);
      window.removeEventListener("cookie-master-changed", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const visible = shouldRenderForMode(adMode, minTier);

  // Passive read-only image moderation: inspects rendered <img> URLs inside our srcDoc
  // without altering or intercepting any ad script, request, or inner DOM.
  useEffect(() => {
    if (!visible) {
      setScanState(isNative ? "pending" : "safe");
      checkedUrlsRef.current.clear();
      return;
    }
    setScanState(isNative ? "pending" : "safe");
    checkedUrlsRef.current.clear();
    let cancelled = false;
    let observer: MutationObserver | null = null;
    let scanTimer: number | null = null;

    const runPassiveScan = async () => {
      if (cancelled) return;
      const iframe = iframeRef.current;
      if (!iframe) return;
      let doc: Document | null = null;
      try {
        doc = iframe.contentDocument;
      } catch {
        return;
      }
      if (!doc || !doc.body) return;

      const urls = extractImageUrlsFromDoc(doc);
      if (urls.length === 0) return;

      // Check local cache first
      for (const u of urls) {
        if (clientModCache.get(u) === true) {
          if (!cancelled) setScanState("flagged");
          return;
        }
      }

      const toCheck = urls.filter(
        (u) => !clientModCache.has(u) && !checkedUrlsRef.current.has(u)
      );
      if (toCheck.length === 0) {
        const allSafe = urls.every((u) => clientModCache.get(u) === false);
        if (allSafe && !cancelled) {
          setScanState((prev) => (prev === "flagged" ? "flagged" : "safe"));
        }
        return;
      }
      for (const u of toCheck) checkedUrlsRef.current.add(u);

      const adText = String(doc.body.innerText || "").slice(0, 600);
      try {
        const res = await fetch("/api/ads/moderate-images", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ urls: toCheck, text: adText }),
        });
        if (!res.ok || cancelled) return;
        const data = await res.json().catch(() => null);
        const flaggedSet = new Set<string>(
          Array.isArray(data?.flaggedUrls) ? data.flaggedUrls : []
        );
        for (const u of toCheck) {
          clientModCache.set(u, flaggedSet.has(u));
        }
        if (data?.flagged && !cancelled) {
          setScanState("flagged");
        } else if (!cancelled && data?.checked > 0) {
          const allSafeNow = urls.every((u) => clientModCache.get(u) === false);
          if (allSafeNow) {
            setScanState((prev) => (prev === "flagged" ? "flagged" : "safe"));
          }
        }
      } catch {
        // Keep pending/safe state unchanged on network blip
      }
    };

    const scheduleScan = () => {
      if (scanTimer !== null) window.clearTimeout(scanTimer);
      scanTimer = window.setTimeout(() => {
        void runPassiveScan();
      }, 300);
    };

    const attachObserver = () => {
      const iframe = iframeRef.current;
      if (!iframe) return;
      try {
        const doc = iframe.contentDocument;
        if (doc && doc.body) {
          observer?.disconnect();
          observer = new MutationObserver(() => scheduleScan());
          observer.observe(doc.body, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ["src", "style"],
          });
          scheduleScan();
        }
      } catch {
        // Cross-origin frame
      }
    };

    const iframe = iframeRef.current;
    const onLoad = () => attachObserver();
    iframe?.addEventListener("load", onLoad);
    const t0 = window.setTimeout(attachObserver, 300);
    const t1 = window.setTimeout(() => { attachObserver(); void runPassiveScan(); }, 1000);
    const intervalId = window.setInterval(() => {
      attachObserver();
      void runPassiveScan();
    }, 3000);

    return () => {
      cancelled = true;
      iframe?.removeEventListener("load", onLoad);
      observer?.disconnect();
      if (scanTimer !== null) window.clearTimeout(scanTimer);
      window.clearTimeout(t0);
      window.clearTimeout(t1);
      window.clearInterval(intervalId);
    };
  }, [visible, placement, variant, isNative]);

  if (!visible) return null;

  const flagged = scanState === "flagged";
  const pending = scanState === "pending";
  const isSkyscraper = resolvedVariant === "skyscraper160";
  const iframeWidth = isNative ? "100%" : isSkyscraper ? 160 : 728;
  const iframeHeight = isSkyscraper
    ? 600
    : isNative
    ? placement.startsWith("chat-")
      ? 150
      : 210
    : 90;
  const frameSrcDoc = isSkyscraper
    ? SKYSCRAPER_160_SRCDOC
    : isNative
    ? NATIVE_BANNER_SRCDOC
    : BANNER_728_SRCDOC;
  const frameClass = isSkyscraper
    ? "sunshine-ad-frame sunshine-ad-frame--160"
    : isNative
    ? "sunshine-ad-frame sunshine-ad-frame--native"
    : "sunshine-ad-frame sunshine-ad-frame--728";

  return (
    <div
      class={`sunshine-ad-slot sunshine-ad-slot--${placement} sunshine-ad-slot--${resolvedVariant} sunshine-ad-node${flagged ? " is-ad-flagged" : ""}${pending ? " is-ad-pending" : ""} ${className}`.trim()}
      data-ad-placement={placement}
      aria-label="Advertisement"
    >
      <span class="sunshine-ad-slot-label">ad</span>
      <iframe
        ref={iframeRef}
        title="Advertisement"
        srcDoc={frameSrcDoc}
        width={iframeWidth}
        height={iframeHeight}
        scrolling="no"
        frameBorder="0"
        referrerPolicy="no-referrer-when-downgrade"
        class={frameClass}
      />
      {flagged && (
        <div class="sunshine-ad-flagged-overlay" role="status">
          <i class="fa-solid fa-eye-slash" aria-hidden="true"></i>
          <span>this ad has been flagged as inappropriate</span>
        </div>
      )}
    </div>
  );
}
