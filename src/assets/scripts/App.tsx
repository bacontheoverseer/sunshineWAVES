import { lazy, Suspense } from "preact/compat";
import { useEffect, useRef, useState } from "preact/hooks";
import Sidebar from "./components/Sidebar.tsx";
import NavBar from "./components/NavBar.tsx";
import SearchBar from "./components/SearchBar.tsx";
import Bookmarks from "./components/Bookmarks.tsx";
import Footer from "./components/Footer.tsx";
import TopBar from "./components/TopBar.tsx";
import { isChromebookModeEnabled } from "./core/chromebookMode.ts";
import AiAssistantModal from "./components/AiAssistantModal.tsx";
import LinksGeneratorModal from "./components/LinksGeneratorModal.tsx";
import StreamPage from "./components/StreamPage.tsx";
import WatchPartyModal from "./components/WatchPartyModal.tsx";
import CookieCasinoModal from "./components/CookieCasinoModal.tsx";
import CookieMcModal from "./components/CookieMcModal.tsx";
import ChessModal from "./components/ChessModal.tsx";
import CheckersModal from "./components/CheckersModal.tsx";
import PanicKeyOverlay from "./components/PanicKeyOverlay.tsx";
import StatusModal from "./components/StatusModal.tsx";
import AdSlot from "./components/AdSlot.tsx";
import { getAdMode, isCookieMasterActive } from "./core/cookieCoins.ts";

const loadGamesPage = () => import("./components/GamesPage.tsx");
const loadAppsPage = () => import("./components/AppsPage.tsx");
const loadGameStudioPage = () => import("./components/GameStudioPage.tsx");
const loadShopPage = () => import("./components/ShopPage.tsx");
const loadCookieMasterPage = () => import("./components/CookieMasterPage.tsx");
const loadGameSpaceModal = () => import("./components/GameSpaceModal.tsx");
const loadNewTabModal = () => import("./components/NewTabModal.tsx");
const loadSettingsMenu = () => import("./components/SettingsMenu.tsx");
const loadChatModal = () => import("./components/ChatModal.tsx");
const loadAdminPanel = () => import("./components/AdminPanel.tsx");
const loadWelcomeTour = () => import("./components/WelcomeTour.tsx");
const loadStreamWatcherOverlay = () => import("./components/StreamWatcherOverlay.tsx");
const loadHomepageDecorations = () => import("./components/HomepageDecorations.tsx");

const GamesPage = lazy(loadGamesPage);
const AppsPage = lazy(loadAppsPage);
const GameStudioPage = lazy(loadGameStudioPage);
const ShopPage = lazy(loadShopPage);
const CookieMasterPage = lazy(loadCookieMasterPage);
const GameSpaceModal = lazy(loadGameSpaceModal);
const NewTabModal = lazy(loadNewTabModal);
const SettingsMenu = lazy(loadSettingsMenu);
const ChatModal = lazy(loadChatModal);
const AdminPanel = lazy(loadAdminPanel);
const WelcomeTour = lazy(loadWelcomeTour);
const StreamWatcherOverlay = lazy(loadStreamWatcherOverlay);
const HomepageDecorations = lazy(loadHomepageDecorations);

function safeGetStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export default function App() {
  // Core browse views mount after initial paint; heavy/opt-in bundles mount strictly on demand or idle
  const [mountStudio, setMountStudio] = useState(false);
  const [mountShop, setMountShop] = useState(false);
  const [mountMaster, setMountMaster] = useState(() => {
    try {
      return window.location.search.includes("cookie_master=");
    } catch {
      return false;
    }
  });
  const [mountChat, setMountChat] = useState(false);
  const [mountGameSpace, setMountGameSpace] = useState(() => {
    try {
      return window.location.search.includes("cloudplay=");
    } catch {
      return false;
    }
  });
  const [mountAdmin, setMountAdmin] = useState(false);
  const [mountDecor, setMountDecor] = useState(
    () => !isChromebookModeEnabled() && safeGetStorage("betaHomepageDecorations") === "true",
  );
  const [mountWelcome, setMountWelcome] = useState(
    () => !isChromebookModeEnabled() && safeGetStorage("sunshine_onboarding_tour_v1") !== "seen",
  );
  const [mountStreamWatcher, setMountStreamWatcher] = useState(() =>
    Boolean(safeGetStorage("cookie_installed_addons_v1")?.includes("streamwatcher")),
  );

  // Track mounted state synchronously via refs so bootstrap interceptors never double-fire once mounted
  const studioBootstrappedRef = useRef(false);
  const shopBootstrappedRef = useRef(false);
  const masterBootstrappedRef = useRef(mountMaster);
  const adminBootstrappedRef = useRef(false);
  const chatBootstrappedRef = useRef(false);
  const gameSpaceBootstrappedRef = useRef(mountGameSpace);

  useEffect(() => {
    const cbMode = isChromebookModeEnabled();
    const w = window as Record<string, unknown>;

    const invokeWhenReplaced = (
      globalMethodName: string,
      stubRef: unknown,
    ) => {
      let tries = 0;
      const poll = () => {
        const currentFn = w[globalMethodName];
        if (typeof currentFn === "function" && currentFn !== stubRef) {
          (currentFn as () => void)();
          return;
        }
        if (++tries < 60) {
          window.setTimeout(poll, 25);
        }
      };
      window.setTimeout(poll, 16);
    };

    const bootstrapStudioOpen = () => {
      studioBootstrappedRef.current = true;
      setMountStudio(true);
      void loadGameStudioPage().then(() => invokeWhenReplaced("showStudioMenu", studioStub));
    };
    const bootstrapShopOpen = () => {
      shopBootstrappedRef.current = true;
      setMountShop(true);
      void loadShopPage().then(() => invokeWhenReplaced("showShopMenu", shopStub));
    };
    const bootstrapMasterOpen = () => {
      masterBootstrappedRef.current = true;
      setMountMaster(true);
      void loadCookieMasterPage().then(() => invokeWhenReplaced("showMasterMenu", masterStub));
    };

    // 1. Direct click/event triggers ONLY while the target lazy component has not yet mounted
    const onDocClick = (e: MouseEvent) => {
      const el = e.target as HTMLElement | null;
      if (!el) return;
      if (!studioBootstrappedRef.current && el.closest("#studio-btn")) {
        e.preventDefault();
        bootstrapStudioOpen();
      } else if (!shopBootstrappedRef.current && el.closest("#shop-btn")) {
        e.preventDefault();
        bootstrapShopOpen();
      } else if (!masterBootstrappedRef.current && el.closest("#master-btn")) {
        e.preventDefault();
        bootstrapMasterOpen();
      }
    };

    // Admin panel shortcut (Ctrl+Shift+Alt+A) or 5 clicks on logo (only before AdminPanel mounts)
    let logoClicks = 0;
    let logoTimer: number | null = null;
    const triggerAdminMount = () => {
      if (adminBootstrappedRef.current) return;
      adminBootstrappedRef.current = true;
      setMountAdmin(true);
      void loadAdminPanel().then(() => {
        window.setTimeout(() => window.dispatchEvent(new CustomEvent("open-admin-panel")), 35);
      });
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (adminBootstrappedRef.current) return;
      if (e.ctrlKey && e.shiftKey && e.altKey && (e.key === "A" || e.key === "a")) {
        e.preventDefault();
        triggerAdminMount();
      }
    };
    const onLogoClick = (e: MouseEvent) => {
      if (adminBootstrappedRef.current) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.closest(".title") || t.closest("#branding-container"))) {
        logoClicks++;
        if (logoTimer) window.clearTimeout(logoTimer);
        logoTimer = window.setTimeout(() => { logoClicks = 0; }, 1800);
        if (logoClicks >= 5) {
          logoClicks = 0;
          triggerAdminMount();
        }
      }
    };

    const onOpenAdmin = () => {
      if (!adminBootstrappedRef.current) {
        adminBootstrappedRef.current = true;
        setMountAdmin(true);
        void loadAdminPanel().then(() => {
          window.setTimeout(() => window.dispatchEvent(new CustomEvent("open-admin-panel")), 35);
        });
      }
    };
    const onToggleChat = () => {
      if (chatBootstrappedRef.current) return;
      chatBootstrappedRef.current = true;
      setMountChat(true);
      void loadChatModal().then(() => {
        window.setTimeout(() => document.dispatchEvent(new CustomEvent("toggleChatModal")), 35);
      });
    };
    const onOpenChatDmAi = () => {
      if (chatBootstrappedRef.current) return;
      chatBootstrappedRef.current = true;
      setMountChat(true);
      void loadChatModal().then(() => {
        window.setTimeout(() => document.dispatchEvent(new CustomEvent("openChatDmAi")), 45);
      });
    };
    const onToggleGameSpace = (e: Event) => {
      if (gameSpaceBootstrappedRef.current) return;
      gameSpaceBootstrappedRef.current = true;
      const detail = (e as CustomEvent).detail;
      setMountGameSpace(true);
      void loadGameSpaceModal().then(() => {
        window.setTimeout(
          () => document.dispatchEvent(new CustomEvent("toggleGameSpaceModal", { detail })),
          35,
        );
      });
    };
    const onOpenDecor = () => {
      setMountDecor(true);
      void loadHomepageDecorations().then(() => {
        window.setTimeout(() => window.dispatchEvent(new CustomEvent("openHomepageDecorEditor")), 40);
      });
    };
    const onBetaDecor = (e: Event) => {
      if ((e as CustomEvent).detail === true || safeGetStorage("betaHomepageDecorations") === "true") {
        setMountDecor(true);
      }
    };
    const onOpenTour = () => {
      setMountWelcome(true);
      void loadWelcomeTour().then(() => {
        window.setTimeout(() => document.dispatchEvent(new CustomEvent("startSunshineTour")), 40);
      });
    };
    const onAddonsUpdated = (e?: Event) => {
      const detail = (e as CustomEvent | undefined)?.detail;
      if (
        detail?.id === "streamwatcher" ||
        safeGetStorage("cookie_installed_addons_v1")?.includes("streamwatcher")
      ) {
        setMountStreamWatcher(true);
        if (e?.type === "cookie-addon-open-ui" && detail?.id === "streamwatcher") {
          void loadStreamWatcherOverlay().then(() => {
            window.setTimeout(
              () => window.dispatchEvent(new CustomEvent("cookie-addon-open-ui", { detail })),
              40,
            );
          });
        }
      }
    };

    document.addEventListener("click", onDocClick);
    document.addEventListener("click", onLogoClick);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("open-admin-panel", onOpenAdmin);
    document.addEventListener("toggleChatModal", onToggleChat);
    document.addEventListener("openChatDmAi", onOpenChatDmAi);
    document.addEventListener("toggleGameSpaceModal", onToggleGameSpace);
    window.addEventListener("openHomepageDecorEditor", onOpenDecor);
    window.addEventListener("betaHomepageDecorationsUpdated", onBetaDecor);
    document.addEventListener("betaHomepageDecorationsUpdated", onBetaDecor);
    document.addEventListener("startSunshineTour", onOpenTour);
    window.addEventListener("open-welcome-tour", onOpenTour);
    window.addEventListener("cookie-addons-updated", onAddonsUpdated);
    window.addEventListener("cookie-addon-open-ui", onAddonsUpdated);

    // Expose window.showShopMenu / showMasterMenu / showStudioMenu stubs before mount
    const shopStub = () => bootstrapShopOpen();
    const masterStub = () => bootstrapMasterOpen();
    const studioStub = () => bootstrapStudioOpen();
    if (!w.showShopMenu) w.showShopMenu = shopStub;
    if (!w.showMasterMenu) w.showMasterMenu = masterStub;
    if (!w.showStudioMenu) w.showStudioMenu = studioStub;

    // Stagger background Chat mount after initial startup settles (faster startup on Chromebooks)
    const chatTimer = window.setTimeout(
      () => {
        chatBootstrappedRef.current = true;
        setMountChat(true);
      },
      cbMode ? 4500 : 1200,
    );
    // On desktop only, pre-mount Shop/Master/Studio during idle; on Chromebooks keep strictly on-demand!
    const desktopIdleTimer = cbMode
      ? null
      : window.setTimeout(() => {
          shopBootstrappedRef.current = true;
          masterBootstrappedRef.current = true;
          studioBootstrappedRef.current = true;
          setMountShop(true);
          setMountMaster(true);
          setMountStudio(true);
        }, 3200);

    return () => {
      document.removeEventListener("click", onDocClick);
      document.removeEventListener("click", onLogoClick);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("open-admin-panel", onOpenAdmin);
      document.removeEventListener("toggleChatModal", onToggleChat);
      document.removeEventListener("openChatDmAi", onOpenChatDmAi);
      document.removeEventListener("toggleGameSpaceModal", onToggleGameSpace);
      window.removeEventListener("openHomepageDecorEditor", onOpenDecor);
      window.removeEventListener("betaHomepageDecorationsUpdated", onBetaDecor);
      document.removeEventListener("betaHomepageDecorationsUpdated", onBetaDecor);
      document.removeEventListener("startSunshineTour", onOpenTour);
      window.removeEventListener("open-welcome-tour", onOpenTour);
      window.removeEventListener("cookie-addons-updated", onAddonsUpdated);
      window.removeEventListener("cookie-addon-open-ui", onAddonsUpdated);
      window.clearTimeout(chatTimer);
      if (desktopIdleTimer !== null) window.clearTimeout(desktopIdleTimer);
      if (logoTimer !== null) window.clearTimeout(logoTimer);
    };
  }, []);

  const [cmPromoDismissed, setCmPromoDismissed] = useState(false);
  const [hasCookieMaster, setHasCookieMaster] = useState(() => isCookieMasterActive());
  const [adMode, setAdMode] = useState(() => getAdMode());

  useEffect(() => {
    const syncAdPromo = () => {
      setHasCookieMaster(isCookieMasterActive());
      setAdMode(getAdMode());
    };
    window.addEventListener("cookie-master-changed", syncAdPromo);
    window.addEventListener("sunshine-ad-free-changed", syncAdPromo);
    window.addEventListener("storage", syncAdPromo);
    return () => {
      window.removeEventListener("cookie-master-changed", syncAdPromo);
      window.removeEventListener("sunshine-ad-free-changed", syncAdPromo);
      window.removeEventListener("storage", syncAdPromo);
    };
  }, []);

  return (
    <>
      <div class="site-bg-layer" aria-hidden="true" />
      <TopBar />
      <Sidebar />
      <div class="content-area">
        <NavBar />
        <div class="home-side-ad home-side-ad--left" aria-label="Advertisement">
          <AdSlot placement="home-left" variant="skyscraper160" />
        </div>
        <div class="home-side-ad home-side-ad--right" aria-label="Advertisement">
          <AdSlot placement="home-right" variant="skyscraper160" />
        </div>
        <div class="main-container">
          <div class="title"><img src="/sunshinelogo.png" /></div>
          <SearchBar />
        </div>
        <Bookmarks />
        {!hasCookieMaster && adMode !== "none" && !cmPromoDismissed && (
          <div class="home-cm-promo-banner" role="status">
            <i class="fa-solid fa-crown home-cm-promo-icon" aria-hidden="true"></i>
            <span class="home-cm-promo-text">
              remove ads with cookie master! go to shop -&gt; cookie master
            </span>
            <button
              type="button"
              class="home-cm-promo-close"
              aria-label="Close banner"
              title="Dismiss"
              onClick={() => setCmPromoDismissed(true)}
            >
              <i class="fa-solid fa-xmark"></i>
            </button>
          </div>
        )}
        <div id="home-partners" class="home-partners" aria-label="Partners">
          <div class="home-partners-label">partners</div>
          <div class="home-partners-list">
            <a
              href="https://discord.gg/vbPVFYXrVe"
              target="_blank"
              rel="noopener noreferrer"
              class="home-partner-card"
              title="Join Twisted Education on Discord"
            >
              <img
                src="/assets/partners/twisted-education.png"
                alt="Twisted Education"
                class="home-partner-logo"
                loading="lazy"
                decoding="async"
              />
              <span class="home-partner-name">Twisted Education</span>
            </a>
            <a
              href="https://yesm-math.org"
              target="_blank"
              rel="noopener noreferrer"
              class="home-partner-card"
              title="Visit Yesm Math"
            >
              <img
                src="/assets/partners/yesm-math.png"
                alt="Yesm Math"
                class="home-partner-logo"
                loading="lazy"
                decoding="async"
              />
              <span class="home-partner-name">Yesm Math</span>
            </a>
            <a
              href="https://icelestin.de"
              target="_blank"
              rel="noopener noreferrer"
              class="home-partner-card"
              title="Visit Nolune"
            >
              <img
                src="/assets/partners/nolune.png"
                alt="Nolune"
                class="home-partner-logo"
                loading="lazy"
                decoding="async"
              />
              <span class="home-partner-name">Nolune</span>
            </a>
          </div>
        </div>
        <Suspense fallback={null}>
          <GamesPage />
        </Suspense>
        <Suspense fallback={null}>
          <AppsPage />
        </Suspense>
        {mountStudio && (
          <Suspense fallback={null}>
            <GameStudioPage />
          </Suspense>
        )}
        {mountShop && (
          <Suspense fallback={null}>
            <ShopPage />
          </Suspense>
        )}
        {mountMaster && (
          <Suspense fallback={null}>
            <CookieMasterPage />
          </Suspense>
        )}
        <div id="iframe-container">
          <div id="iframe-resize-divider"></div>
        </div>
        <Footer />
      </div>
      <CookieCasinoModal />
      <CookieMcModal />
      <ChessModal />
      <CheckersModal />
      <PanicKeyOverlay />
      <StatusModal />
      {mountDecor && (
        <Suspense fallback={null}>
          <HomepageDecorations />
        </Suspense>
      )}
      <Suspense fallback={null}>
        <NewTabModal />
      </Suspense>
      <Suspense fallback={null}>
        <SettingsMenu />
      </Suspense>
      {mountChat && (
        <Suspense fallback={null}>
          <ChatModal />
        </Suspense>
      )}
      {mountGameSpace && (
        <Suspense fallback={null}>
          <GameSpaceModal />
        </Suspense>
      )}
      {mountAdmin && (
        <Suspense fallback={null}>
          <AdminPanel />
        </Suspense>
      )}
      {mountWelcome && (
        <Suspense fallback={null}>
          <WelcomeTour />
        </Suspense>
      )}
      <div id="overlay" class="overlay" />
      <AiAssistantModal />
      <LinksGeneratorModal />
      <StreamPage />
      <WatchPartyModal />
      {mountStreamWatcher && (
        <Suspense fallback={null}>
          <StreamWatcherOverlay />
        </Suspense>
      )}
    </>
  );
}
