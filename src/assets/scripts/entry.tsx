import { render } from "preact";
import App from "./App.tsx";
import "./core/posthog.ts";
import { store } from "./state/store.ts";
import { initUiSignals } from "./core/uiSignals";
import { initClickParticles } from "./core/particles.ts";
import { syncAdFreeDomClass } from "./core/cookieCoins.ts";
import { startAchievementWatcher } from "./core/achievements.ts";
import { initCustomCursor } from "./features/customCursors.ts";
import { initCustomSiteThemes, syncSiteThemeFromStorage } from "./core/customThemes.ts";
import { initChristmasEvent, syncChristmasEffects } from "./core/christmasEvent.ts";
import { initFrutigerAeroEffects, syncFrutigerAeroEffects } from "./core/frutigerAeroEffects.ts";
import { initModerationPauseGuard } from "./core/moderationPause.ts";
import { initClusterOffload } from "./core/clusterOffload.ts";
import "../css/themes.css";
import "../css/index.css";
import "../css/tabs.css";
import "../css/chat.css";
import "../css/apps.css";

window.__sunshineStuffData = fetch("/api/stuff", { cache: "no-store" })
  .then((res) => (res.ok ? res.json() : null))
  .catch(() => null);

let cloudSyncLoadPromise: Promise<void> | null = null;
let cloudSyncReady = false;

function ensureCloudSyncLoaded() {
  if (cloudSyncReady) return Promise.resolve();
  if (cloudSyncLoadPromise) return cloudSyncLoadPromise;

  cloudSyncLoadPromise = Promise.all([
    import("../css/cloudsync.css"),
    import("./features/cloudsync.ts"),
  ])
    .then(() => {
      cloudSyncReady = true;
    })
    .catch((error) => {
      cloudSyncLoadPromise = null;
      throw error;
    });

  return cloudSyncLoadPromise;
}

function shouldPreloadCloudSync() {
  try {
    if (localStorage.getItem("auth_token")) return true;
    const raw = localStorage.getItem("auth_user");
    if (!raw) return false;
    const user = JSON.parse(raw);
    return typeof user?.username === "string" && user.username.length > 0;
  } catch {
    return false;
  }
}

function scheduleIdleLoad(callback: () => void) {
  if (typeof window.requestIdleCallback === "function") {
    const idleId = window.requestIdleCallback(callback, { timeout: 1500 });
    return () => window.cancelIdleCallback(idleId);
  }
  const timeoutId = window.setTimeout(callback, 250);
  return () => window.clearTimeout(timeoutId);
}

document.addEventListener("DOMContentLoaded", () => {
  initModerationPauseGuard();
  initClusterOffload();
  initCustomCursor();
  initCustomSiteThemes();
  initChristmasEvent();
  initFrutigerAeroEffects();
  try {
    const nav = navigator as Navigator & { deviceMemory?: number };
    const isReducedMotion =
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
    const ua = navigator.userAgent || "";
    const isIosWebKit =
      /(iPad|iPhone|iPod)/i.test(ua) ||
      (navigator.platform === "MacIntel" && (navigator.maxTouchPoints || 0) > 1);
    const isLowPower =
      isReducedMotion ||
      isIosWebKit ||
      (navigator.hardwareConcurrency || 8) <= 4 ||
      (nav.deviceMemory || 8) <= 4;
    if (isLowPower) {
      document.documentElement.classList.add("low-power-device");
    }
  } catch {}

  initUiSignals();
  initClickParticles();
  syncAdFreeDomClass();
  startAchievementWatcher();
  document.addEventListener("cloudsync-restored", syncAdFreeDomClass);
  document.addEventListener("cloudsync-restored", syncChristmasEffects);
  document.addEventListener("cloudsync-restored", syncSiteThemeFromStorage);
  document.addEventListener("cloudsync-restored", syncFrutigerAeroEffects);
  document.addEventListener("cloudsync-restored", () => {
    void initCustomCursor();
  });
  store.setupWindowsunshineApp();

  // Begin proxy/service-worker bootstrap immediately and expose ensureProxyReady +
  // waitForTransport before any user interaction so early app/URL clicks wait instead of hitting 404.
  let realWaitForTransport: ((timeoutMs?: number) => Promise<void>) | null = null;
  const proxyBootstrapPromise = Promise.all([
    import("./core/register.ts").then(() => {
      const fn = (window.sunshineApp as Record<string, unknown>).waitForTransport;
      if (typeof fn === "function" && fn !== stubWaitForTransport) {
        realWaitForTransport = fn as (timeoutMs?: number) => Promise<void>;
      }
    }),
    import("./core/load.ts").then((module) => {
      module.initializeLoad();
    }),
  ]);
  async function stubWaitForTransport(timeoutMs = 10000): Promise<void> {
    await proxyBootstrapPromise;
    const fn =
      realWaitForTransport ||
      ((window.sunshineApp as Record<string, unknown>).waitForTransport as
        | ((ms?: number) => Promise<void>)
        | undefined);
    if (fn && fn !== stubWaitForTransport) {
      return fn(timeoutMs);
    }
  }
  (window.sunshineApp as Record<string, unknown>).ensureProxyReady = () =>
    proxyBootstrapPromise;
  if (typeof (window.sunshineApp as Record<string, unknown>).waitForTransport !== "function") {
    (window.sunshineApp as Record<string, unknown>).waitForTransport =
      stubWaitForTransport;
  }

  document.addEventListener(
    "toggleAuthModal",
    (event: Event) => {
      if (cloudSyncReady) return;

      event.stopImmediatePropagation();
      void ensureCloudSyncLoaded()
        .then(() => {
          document.dispatchEvent(new CustomEvent("toggleAuthModal"));
        })
        .catch((error) => {
          console.error("failed to load cloud sync module", error);
        });
    },
    true,
  );

  const meow = document.querySelector<HTMLElement>(".meow");
  if (meow) {
    render(<App />, meow);
  }

  requestAnimationFrame(() => {
    window.dispatchEvent(new Event("styles-ready"));

    void import("../css/settings.css");
    void import("../css/games.css");
    void import("../css/bookmarks.css");
    void import("../css/newtab.css");
    void import("../css/toast.css");
    void import("./features/settings.ts");
    void import("./features/toast.ts");
    void import("./core/liveClient.ts").then((module) => {
      module.initLiveClient();
    });
  });

  if (shouldPreloadCloudSync()) {
    void ensureCloudSyncLoaded();
  } else {
    // Load promptly on next frame so IndexedDB/cookie session restore works immediately on reopen
    requestAnimationFrame(() => {
      void ensureCloudSyncLoaded();
    });
  }

  const onSwMessage = (e: MessageEvent) => store.handleServiceWorkerMessage(e);
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", onSwMessage);
  }
  window.addEventListener("message", onSwMessage);

  store.initSplitResize();

  document.addEventListener("gameSourceUpdated", () => {
    store.allGames.length = 0;
  });

  store.addTab(null, "fetching data...");
  store.updateIframeView();
});
