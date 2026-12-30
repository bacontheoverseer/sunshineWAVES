import { useEffect, useState } from "preact/hooks";
import { getAdMode, type AdMode } from "../core/cookieCoins";

const ADSTERRA_NATIVE_ID = "a182d8290283cad067b3206226b75266";
const ADSTERRA_NATIVE_SRC = `https://bauval.org/21/${ADSTERRA_NATIVE_ID}`;

const ADSTERRA_BANNER_728_KEY = "7546ce6c25f0b9a8174d504fa287a48f";
const ADSTERRA_BANNER_728_SRC = `https://bauval.org/22/${ADSTERRA_BANNER_728_KEY}`;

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
  /** Which Adsterra unit to render: 728x90 leaderboard banner or responsive native banner */
  variant?: "banner728" | "native";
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

const BANNER_728_SRCDOC = buildBanner728SrcDoc();
const NATIVE_BANNER_SRCDOC = buildNativeBannerSrcDoc();

export default function AdSlot({
  placement,
  variant,
  minTier = "full",
  className = "",
  format = "horizontal",
}: AdSlotProps) {
  const [adMode, setAdMode] = useState<AdMode>(() => getAdMode());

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

  if (!shouldRenderForMode(adMode, minTier)) return null;

  const resolvedVariant: "banner728" | "native" =
    variant || (format === "rectangle" || format === "fluid" ? "native" : "banner728");

  const isNative = resolvedVariant === "native";
  const isHomeSide = placement === "home-left" || placement === "home-right";
  const iframeHeight = isHomeSide
    ? 500
    : isNative
    ? placement.startsWith("chat-")
      ? 150
      : 210
    : 90;

  return (
    <div
      class={`sunshine-ad-slot sunshine-ad-slot--${placement} sunshine-ad-slot--${resolvedVariant} sunshine-ad-node ${className}`.trim()}
      data-ad-placement={placement}
      aria-label="Advertisement"
    >
      <span class="sunshine-ad-slot-label">ad</span>
      <iframe
        title="Advertisement"
        srcDoc={isNative ? NATIVE_BANNER_SRCDOC : BANNER_728_SRCDOC}
        width={isNative ? "100%" : 728}
        height={iframeHeight}
        scrolling="no"
        frameBorder="0"
        referrerPolicy="no-referrer-when-downgrade"
        class={isNative ? "sunshine-ad-frame sunshine-ad-frame--native" : "sunshine-ad-frame sunshine-ad-frame--728"}
      />
    </div>
  );
}
