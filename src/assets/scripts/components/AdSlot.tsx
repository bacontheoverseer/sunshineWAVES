import { useEffect, useState } from "preact/hooks";
import { getAdMode, type AdMode } from "../core/cookieCoins";

/**
 * Optional Adsterra Display Banner keys (from Adsterra dashboard -> Add Unit -> Banner).
 * Leave empty to avoid rendering blank placeholder boxes; Adsterra Social Bar + Popunder
 * and Monetag MultiTag still run automatically on Homepage, Games, and Chatroom.
 */
const ADSTERRA_BANNER_CONFIG: Record<
  string,
  { key: string; width: number; height: number } | undefined
> = {
  // e.g. leaderboard: { key: "YOUR_ADSTERRA_728x90_KEY", width: 728, height: 90 },
  // e.g. rectangle: { key: "YOUR_ADSTERRA_300x250_KEY", width: 300, height: 250 },
};

export interface AdSlotProps {
  placement:
    | "games-top"
    | "games-infeed"
    | "games-bottom"
    | "chat-top"
    | "chat-sidebar"
    | "chat-infeed"
    | "chat-bottom";
  minTier?: "full" | "reduced";
  className?: string;
  format?: "auto" | "horizontal" | "rectangle" | "fluid";
}

function shouldRenderForMode(mode: AdMode, minTier: "full" | "reduced"): boolean {
  if (mode === "none") return false;
  if (minTier === "reduced") return mode === "reduced" || mode === "full";
  return mode === "full";
}

export default function AdSlot({
  placement,
  minTier = "full",
  className = "",
  format = "auto",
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

  const visible = shouldRenderForMode(adMode, minTier);
  const bannerCfg =
    format === "rectangle"
      ? ADSTERRA_BANNER_CONFIG.rectangle
      : ADSTERRA_BANNER_CONFIG.leaderboard;

  // Never render empty dark boxes when no Adsterra Display Banner key is configured
  if (!visible || !bannerCfg?.key) return null;

  const srcDoc = `<!doctype html><html><body style="margin:0;padding:0;overflow:hidden;display:flex;justify-content:center;align-items:center;background:transparent;"><script>atOptions={'key':'${bannerCfg.key}','format':'iframe','height':${bannerCfg.height},'width':${bannerCfg.width},'params':{}};</script><script src="https://www.highperformanceformat.com/${bannerCfg.key}/invoke.js"></script></body></html>`;

  return (
    <div
      class={`sunshine-ad-slot sunshine-ad-slot--${placement} sunshine-ad-node ${className}`.trim()}
      data-ad-placement={placement}
      aria-label="Advertisement"
    >
      <span class="sunshine-ad-slot-label">ad</span>
      <iframe
        title="Advertisement"
        srcDoc={srcDoc}
        width={bannerCfg.width}
        height={bannerCfg.height}
        scrolling="no"
        frameBorder="0"
        style={{ border: 0, overflow: "hidden", maxWidth: "100%", display: "block" }}
      />
    </div>
  );
}
