import { useEffect, useRef, useState } from "preact/hooks";
import { getAdMode, type AdMode } from "../core/cookieCoins";

const ADSENSE_CLIENT = "ca-pub-9025660879339084";

export interface AdSlotProps {
  /** Placement identifier for styling / key uniqueness */
  placement:
    | "games-top"
    | "games-infeed"
    | "games-bottom"
    | "chat-top"
    | "chat-sidebar"
    | "chat-infeed"
    | "chat-bottom";
  /** Minimum tier required to render this slot (defaults to "full" — non-Cookie Master users) */
  minTier?: "full" | "reduced";
  /** Optional extra CSS class */
  className?: string;
  /** Optional format hint for AdSense */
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
  const insRef = useRef<HTMLModElement | null>(null);
  const pushedRef = useRef(false);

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

  useEffect(() => {
    if (!visible) {
      pushedRef.current = false;
      return;
    }
    let cancelled = false;
    const tryPush = () => {
      if (cancelled || pushedRef.current) return;
      const el = insRef.current;
      if (!el) return;
      if (el.getAttribute("data-adsbygoogle-status")) {
        pushedRef.current = true;
        return;
      }
      try {
        const w = window as unknown as {
          adsbygoogle?: unknown[];
          __ensureSunshineAdsLoaded?: () => void;
        };
        w.__ensureSunshineAdsLoaded?.();
        w.adsbygoogle = w.adsbygoogle || [];
        w.adsbygoogle.push({});
        pushedRef.current = true;
      } catch {
        // AdSense script may still be initializing; retry once shortly
      }
    };
    const t1 = window.setTimeout(tryPush, 120);
    const t2 = window.setTimeout(tryPush, 1200);
    return () => {
      cancelled = true;
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [visible, placement]);

  if (!visible) return null;

  return (
    <div
      class={`sunshine-ad-slot sunshine-ad-slot--${placement} sunshine-ad-node ${className}`.trim()}
      data-ad-placement={placement}
      aria-label="Advertisement"
    >
      <span class="sunshine-ad-slot-label">ad</span>
      <ins
        ref={insRef}
        class="adsbygoogle sunshine-ad-ins"
        style={{ display: "block" }}
        data-ad-client={ADSENSE_CLIENT}
        data-ad-format={format}
        data-full-width-responsive="true"
      />
    </div>
  );
}
