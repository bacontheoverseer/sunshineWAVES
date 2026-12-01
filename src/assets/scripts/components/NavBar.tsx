import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { store, useStore } from "../state/store.ts";
import { navigateIframeTo, stopIframeLoading } from "../core/iframe.ts";
import { useSearchInputBindings } from "../search/search.ts";
import {
  isGameFavorited,
  restoreActiveGameProgressFromCloud,
  saveActiveGameProgressToCloud,
  toggleFavoriteGame,
} from "../core/gameFavoritesAndCloudSave.ts";

declare global {
  interface Window {
    eruda?: {
      init(): void;
      show(): void;
      destroy(): void;
    };
  }
}

let loadingTimeoutId: ReturnType<typeof setTimeout> | undefined;

function injectEruda(iframe: HTMLIFrameElement) {
  if (!iframe?.contentDocument || !iframe?.contentWindow) return;

  const doc = iframe.contentDocument;
  const win = iframe.contentWindow;

  if (doc.getElementById("eruda")) {
    try {
      win.eruda?.init();
      win.eruda?.show();
    } catch (e) {}
    return;
  }

  function doInject() {
    try {
      if (doc.getElementById("eruda")) {
        try {
          win.eruda?.init();
          win.eruda?.show();
        } catch (e) {}
        return;
      }

      if (loadingTimeoutId) clearTimeout(loadingTimeoutId);
      loadingTimeoutId = setTimeout(() => {
        try {
          const s = doc.getElementById("eruda");
          if (s) s.remove();
        } catch (e) {}
      }, 15000);

      const script = doc.createElement("script");
      script.id = "eruda";
      script.src = "/!!/https://cdn.jsdelivr.net/npm/eruda";
      script.async = true;
      script.onload = () => {
        clearTimeout(loadingTimeoutId);
        setTimeout(() => {
          try {
            win.eruda?.init();
            win.eruda?.show();
          } catch (e) {}
        }, 0);
      };
      script.onerror = () => {
        clearTimeout(loadingTimeoutId);
        try {
          script.remove();
        } catch (e) {}
      };

      let target = doc.head;
      if (!target) {
        target = doc.documentElement || doc.body;
      }
      if (!target) {
        console.warn("eruda: no injection target found in iframe document");
        return;
      }
      target.appendChild(script);
    } catch (err) {
      console.error("eruda injection failed:", err);
    }
  }

  if (doc.readyState === "loading") {
    doc.addEventListener("DOMContentLoaded", doInject, { once: true });
  } else {
    doInject();
  }
}

function toggleEruda() {
  const activeTab = store.getActiveTab();
  if (!activeTab?.iframe) return;
  const iframe = activeTab.iframe;
  const win = iframe.contentWindow;
  if (!win) return;
  try {
    const isActive = iframe.dataset.erudaActive === "true";
    if (isActive && win.eruda) {
      if (typeof win.eruda.destroy === "function")
        win.eruda.destroy();
      iframe.dataset.erudaActive = "false";
    } else {
      iframe.dataset.erudaActive = "true";
      injectEruda(iframe);
    }
  } catch (err) {
    console.error("error toggling eruda:", err);
  }
}

export default function NavBar() {
  const tabs = useStore((s) => s.tabs);
  const activeTabId = useStore((s) => s.activeTabId);
  const splitPair = useStore((s) => s.splitPair);
  const isPickingSplitTab = useStore((s) => s.isPickingSplitTab);

  const handleBack = useCallback(() => {
    const activeTab = store.getActiveTab();
    if (!activeTab) return;
    const urlToGo = activeTab.historyManager.back();
    if (urlToGo) {
      activeTab._historyNavigating = true;
      activeTab._historyTarget = urlToGo;
      navigateIframeTo(activeTab.iframe, urlToGo);
    }
  }, []);

  const handleForward = useCallback(() => {
    const activeTab = store.getActiveTab();
    if (!activeTab) return;
    const urlToGo = activeTab.historyManager.forward();
    if (urlToGo) {
      activeTab._historyNavigating = true;
      activeTab._historyTarget = urlToGo;
      navigateIframeTo(activeTab.iframe, urlToGo);
    }
  }, []);

  const handleRefresh = useCallback(async () => {
    const activeTab = store.getActiveTab();
    if (!activeTab) return;
    if (activeTab.isLoading) {
      stopIframeLoading(activeTab.iframe);
    } else {
      const manualUrl = activeTab.iframe.dataset.manualUrl;
      const pendingProxyUrl = activeTab.iframe.dataset.pendingProxyUrl;
      if (
        activeTab.iframe.dataset.proxyUnavailable === "true" ||
        activeTab.iframe.hasAttribute("srcdoc")
      ) {
        const retryTarget =
          pendingProxyUrl ||
          manualUrl ||
          (activeTab.iframe.src && activeTab.iframe.src !== "about:blank"
            ? activeTab.iframe.src
            : "");
        if (retryTarget) {
          navigateIframeTo(activeTab.iframe, retryTarget, {
            forceSwRetry: true,
          });
        }
      } else if (manualUrl) {
        if ((window as any).sunshineApp?.handleSearch)
          await (window as any).sunshineApp.handleSearch(
            manualUrl,
            activeTab.isGame ? activeTab.title : undefined
          );
      } else if (
        activeTab.iframe.contentWindow &&
        activeTab.iframe.src &&
        activeTab.iframe.src !== "about:blank"
      ) {
        store.showLoading(activeTab.id);
        activeTab.iframe.parentElement?.classList.remove("loaded");
        if (!activeTab.fixedTitle) activeTab.title = "fetching data...";
        if (!activeTab.fixedFavicon) activeTab.favicon = null;
        store.notify();
        try {
          activeTab.iframe.contentWindow.location.reload();
        } catch (e) {
          navigateIframeTo(activeTab.iframe, activeTab.iframe.src);
        }
      }
    }
  }, []);

  const handleFullscreen = useCallback(() => {
    const activeTab = store.getActiveTab();
    if (!activeTab) return;
    const iframe = activeTab.iframe;
    const el = iframe as HTMLIFrameElement & { mozRequestFullScreen?(): void; webkitRequestFullscreen?(): void };
    if (el.requestFullscreen) el.requestFullscreen();
    else if (el.mozRequestFullScreen) el.mozRequestFullScreen();
    else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
  }, []);

  const handleHome = useCallback((e: MouseEvent) => {
    e.preventDefault();
    store.resetSession();
  }, []);

  const handleSplitView = useCallback((e: MouseEvent) => {
    e.preventDefault();
    const wasPicking = store.isPickingSplitTab;
    store.toggleSplitView();
    if (store.isPickingSplitTab) {
      document.getElementById("new-tab-modal")?.classList.add("is-visible");
    } else if (wasPicking) {
      document.getElementById("new-tab-modal")?.classList.remove("is-visible");
    }
  }, []);

  const handleSidebarToggle = useCallback((e: MouseEvent) => {
    e.preventDefault();
    document.body.classList.toggle("sidebar-hidden");
    localStorage.setItem(
      "sidebarHidden",
      String(document.body.classList.contains("sidebar-hidden")),
    );
  }, []);

  const activeTab = tabs.find((t) => t.id === activeTabId) || null;
  const activeGameTitle = activeTab?.isGame ? activeTab.title || "" : "";
  const [favorited, setFavorited] = useState<boolean>(() => isGameFavorited(activeGameTitle));
  const [vaultOpen, setVaultOpen] = useState(false);
  const [vaultBusy, setVaultBusy] = useState<"save" | "restore" | null>(null);
  const vaultMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setFavorited(isGameFavorited(activeGameTitle));
    setVaultOpen(false);
  }, [activeGameTitle, activeTabId]);

  useEffect(() => {
    const syncFav = () => setFavorited(isGameFavorited(activeGameTitle));
    window.addEventListener("cookie-favorites-updated", syncFav);
    document.addEventListener("cloudsync-restored", syncFav);
    return () => {
      window.removeEventListener("cookie-favorites-updated", syncFav);
      document.removeEventListener("cloudsync-restored", syncFav);
    };
  }, [activeGameTitle]);

  useEffect(() => {
    if (!vaultOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (vaultMenuRef.current && !vaultMenuRef.current.contains(e.target as Node)) {
        setVaultOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocDown);
    return () => document.removeEventListener("mousedown", onDocDown);
  }, [vaultOpen]);

  const notifyBarToast = (msg: string, type: "success" | "error" | "info" = "info") => {
    const w = window as unknown as { showToast?: (a: string, b?: string) => void };
    if (typeof w.showToast === "function") {
      w.showToast(msg, type);
    }
  };

  const handleToggleFavorite = useCallback(
    (e: MouseEvent) => {
      e.preventDefault();
      if (!activeGameTitle) return;
      const res = toggleFavoriteGame(activeGameTitle);
      setFavorited(res.favorited);
      notifyBarToast(
        res.favorited
          ? `pinned "${activeGameTitle}" to favorites at the top of games!`
          : `removed "${activeGameTitle}" from favorites`,
        res.favorited ? "success" : "info",
      );
    },
    [activeGameTitle],
  );

  const handleSaveGameVault = useCallback(async () => {
    const cur = store.getActiveTab();
    if (!cur?.isGame || !cur.title) return;
    setVaultBusy("save");
    const res = await saveActiveGameProgressToCloud(cur.title, cur.iframe);
    setVaultBusy(null);
    if (res.success) {
      setVaultOpen(false);
      notifyBarToast(
        `saved "${cur.title}" progress to cloudsync (${res.keyCount} keys, ${res.dbCount} dbs)!`,
        "success",
      );
    } else {
      notifyBarToast(res.error || "failed to save progress", "error");
    }
  }, []);

  const handleRestoreGameVault = useCallback(async () => {
    const cur = store.getActiveTab();
    if (!cur?.isGame || !cur.title) return;
    setVaultBusy("restore");
    const res = await restoreActiveGameProgressFromCloud(cur.title, cur.iframe);
    setVaultBusy(null);
    if (res.success) {
      setVaultOpen(false);
      notifyBarToast(`restored "${cur.title}" cloud save — reloading game!`, "success");
    } else {
      notifyBarToast(res.error || "no cloud save found", "error");
    }
  }, []);

  useSearchInputBindings({
    inputId: "searchInputt",
    suggestionsId: "suggestions-container-nav",
    syncHistory: true,
  });

  const isSplitPairDefined =
    splitPair.left !== null && splitPair.right !== null;
  const splitBtnDisabled =
    tabs.length <= 1 && !isSplitPairDefined && !isPickingSplitTab;
  const splitBtnActive = isSplitPairDefined || isPickingSplitTab;

  return (
    <div class="main-nav">
      <div class="nav-controls">
        <a id="toggle-sidebar-btn" href="#" onClick={handleSidebarToggle}>
          <i class="fa-solid fa-bars"></i>
        </a>
        <a
          id="backIcon"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            handleBack();
          }}
        >
          <i class="fa-solid fa-arrow-left"></i>
        </a>
        <a
          id="forwardIcon"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            handleForward();
          }}
        >
          <i class="fa-solid fa-arrow-right"></i>
        </a>
        <a
          id="refreshIcon"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            handleRefresh();
          }}
        >
          <i
            class={`fa-solid ${activeTab?.isLoading ? "fa-xmark" : "fa-rotate-right"}`}
          ></i>
        </a>
      </div>
      <div class="omnibox">
        <i id="lockIcon" class="fa-solid fa-unlock"></i>
        <input
          type="text"
          id="searchInputt"
          placeholder="search or enter url"
          autocomplete="off"
        />
        <div id="suggestions-container-nav" class="suggestions-box"></div>
      </div>
      <div class="window-controls">
        {Boolean(activeTab?.isGame) && (
          <>
            <a
              id="gameFavoriteBtn"
              href="#"
              title={
                favorited
                  ? "Favorited! Pinned to top of Games (click to unfavorite)"
                  : "Favorite this game (pins to the top of Games)"
              }
              onClick={handleToggleFavorite}
              style={{ color: favorited ? "#facc15" : undefined }}
            >
              <i class={favorited ? "fa-solid fa-star" : "fa-regular fa-star"}></i>
            </a>
            <div ref={vaultMenuRef} style={{ position: "relative", display: "inline-flex" }}>
              <a
                id="gameCloudVaultBtn"
                href="#"
                title="CloudSync Game Save Vault — Save or Restore Progress Across Chromebooks"
                onClick={(e) => {
                  e.preventDefault();
                  setVaultOpen((v) => !v);
                }}
                style={{ color: vaultOpen ? "#38bdf8" : undefined }}
              >
                <i class={`fa-solid ${vaultBusy ? "fa-spinner fa-spin" : "fa-cloud-arrow-up"}`}></i>
              </a>
              {vaultOpen && (
                <div
                  style={{
                    position: "absolute",
                    top: "calc(100% + 8px)",
                    right: 0,
                    width: "245px",
                    padding: "12px",
                    borderRadius: "14px",
                    backgroundColor: "rgba(12, 15, 24, 0.98)",
                    border: "1px solid rgba(255,255,255,0.14)",
                    boxShadow: "0 14px 36px rgba(0,0,0,0.65)",
                    zIndex: 99999,
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                    color: "#f8fafc",
                  }}
                >
                  <div style={{ fontSize: "12px", fontWeight: 700, display: "flex", alignItems: "center", gap: "6px" }}>
                    <i class="fa-solid fa-cloud-bolt" style={{ color: "#38bdf8" }}></i>
                    <span>cloud save vault</span>
                  </div>
                  <div style={{ fontSize: "11px", color: "#94a3b8", lineHeight: 1.35 }}>
                    sync <strong style={{ color: "#e2e8f0" }}>{activeGameTitle}</strong> saves (localStorage + IndexedDB) across school chromebooks.
                  </div>
                  <button
                    type="button"
                    disabled={vaultBusy !== null}
                    onClick={() => void handleSaveGameVault()}
                    style={{
                      padding: "7px 10px",
                      borderRadius: "9px",
                      border: "1px solid rgba(56,189,248,0.4)",
                      background: "rgba(56,189,248,0.16)",
                      color: "#e0f2fe",
                      fontSize: "11.5px",
                      fontWeight: 600,
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: "6px",
                    }}
                  >
                    <i class="fa-solid fa-cloud-arrow-up"></i>
                    <span>{vaultBusy === "save" ? "saving to cloud..." : "backup save to cloud"}</span>
                  </button>
                  <button
                    type="button"
                    disabled={vaultBusy !== null}
                    onClick={() => void handleRestoreGameVault()}
                    style={{
                      padding: "7px 10px",
                      borderRadius: "9px",
                      border: "1px solid rgba(74,222,128,0.35)",
                      background: "rgba(74,222,128,0.13)",
                      color: "#dcfce7",
                      fontSize: "11.5px",
                      fontWeight: 600,
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: "6px",
                    }}
                  >
                    <i class="fa-solid fa-cloud-arrow-down"></i>
                    <span>{vaultBusy === "restore" ? "restoring save..." : "restore cloud save"}</span>
                  </button>
                </div>
              )}
            </div>
            <a
              id="gameReviewsBtn"
              href="#"
              title="Game Reviews & Ratings"
              onClick={(e) => {
                e.preventDefault();
                document.dispatchEvent(
                  new CustomEvent("toggleGameSpaceModal", {
                    detail: { tab: "reviews", gameName: activeTab?.title },
                  }),
                );
              }}
            >
              <i class="fa-solid fa-thumbs-up"></i>
            </a>
            <a
              id="gameLeaderboardBtn"
              href="#"
              title="Game Leaderboard (Most Played)"
              onClick={(e) => {
                e.preventDefault();
                document.dispatchEvent(
                  new CustomEvent("toggleGameSpaceModal", {
                    detail: { tab: "leaderboard", gameName: activeTab?.title },
                  }),
                );
              }}
            >
              <i class="fa-solid fa-trophy"></i>
            </a>
            <a
              id="gameSpaceBtn"
              href="#"
              title="Game Space (Private Group Chat & Voice Chat for this Game)"
              onClick={(e) => {
                e.preventDefault();
                document.dispatchEvent(
                  new CustomEvent("toggleGameSpaceModal", {
                    detail: { tab: "space", gameName: activeTab?.title },
                  }),
                );
              }}
            >
              <i class="fa-solid fa-users-rectangle"></i>
            </a>
            <a
              id="gameCloudPlayBtn"
              href="#"
              title="CloudPlay 2-Player Party (Play Local WASD + Arrow Key Games Across 2 Computers)"
              onClick={(e) => {
                e.preventDefault();
                document.dispatchEvent(
                  new CustomEvent("toggleGameSpaceModal", {
                    detail: { tab: "cloudplay", gameName: activeTab?.title },
                  }),
                );
              }}
            >
              <i class="fa-solid fa-tower-broadcast"></i>
            </a>
          </>
        )}
        <a id="home-btn" href="/" onClick={handleHome}>
          <i class="fa-solid fa-house"></i>
        </a>
        <a
          id="fullscreenBtn"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            handleFullscreen();
          }}
        >
          <i class="fa-solid fa-expand"></i>
        </a>
        <a
          id="splitViewBtn"
          href="#"
          onClick={handleSplitView}
          class={`${splitBtnActive ? "active" : ""} ${splitBtnDisabled ? "disabled" : ""}`}
          aria-disabled={splitBtnDisabled}
        >
          <i class="fa-solid fa-table-columns"></i>
        </a>
        <a
          id="erudaBtn"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            toggleEruda();
          }}
        >
          <i class="fa-solid fa-terminal"></i>
        </a>
      </div>
    </div>
  );
}
