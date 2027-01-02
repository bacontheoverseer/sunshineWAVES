import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { formatCookieCoins, getCookieCoins, isCookieMasterActive } from "../core/cookieCoins.ts";
import { getCandyCanes, isChristmasSeason } from "../core/christmasEvent.ts";
import {
  type ChristmasMusicState,
  getChristmasMusicState,
  getChristmasTracks,
  nextChristmasTrack,
  prevChristmasTrack,
  selectChristmasTrack,
  setChristmasMusicVolume,
  toggleChristmasMusic,
} from "../core/christmasPiano.ts";
import { isChromebookModeEnabled } from "../core/chromebookMode.ts";
import {
  type ProfileCustomization,
  getSafeMediaProxySrc,
  loadLocalProfileCustomization,
  sanitizeCustomization,
  saveLocalProfileCustomization,
} from "../core/profileCustomization.ts";
import {
  NameplateMediaLayer,
  UserAvatar,
  getNameClasses,
} from "./ProfileBadgeVisuals.tsx";

function readAuthUsername(): string {
  try {
    const raw = localStorage.getItem("auth_user");
    if (!raw) return "";
    const user = JSON.parse(raw) as { username?: unknown };
    return typeof user?.username === "string" ? user.username.trim() : "";
  } catch {
    return "";
  }
}

export default function TopBar() {
  const [coins, setCoins] = useState<number>(() => getCookieCoins());
  const [candyCanes, setCandyCanes] = useState<number>(() => getCandyCanes());
  const [musicState, setMusicState] = useState<ChristmasMusicState>(() => getChristmasMusicState());
  const [musicPlayerOpen, setMusicPlayerOpen] = useState<boolean>(false);
  const [openCategory, setOpenCategory] = useState<"play" | "stream" | "social" | "shop" | null>(null);
  const topLeftRef = useRef<HTMLDivElement | null>(null);
  const musicPlayerWrapRef = useRef<HTMLDivElement | null>(null);
  const showChristmasShop = isChristmasSeason();
  const [masterActive, setMasterActive] = useState<boolean>(() =>
    isCookieMasterActive()
  );
  const [username, setUsername] = useState<string>(() => readAuthUsername());
  const [custom, setCustom] = useState<ProfileCustomization | null>(() => {
    const uname = readAuthUsername();
    return uname ? loadLocalProfileCustomization(uname) : null;
  });

  const syncProfile = useCallback(async (targetUser: string, fetchRemote: boolean) => {
    if (!targetUser) {
      setCustom(null);
      return;
    }
    const cached = loadLocalProfileCustomization(targetUser);
    if (cached) setCustom(cached);
    if (!fetchRemote) return;
    try {
      const res = await fetch(
        `/api/chat/user-profile?username=${encodeURIComponent(targetUser)}`,
      );
      if (!res.ok) return;
      const data = await res.json();
      if (data?.profile?.customization) {
        const clean = sanitizeCustomization(data.profile.customization, targetUser);
        saveLocalProfileCustomization(targetUser, clean);
        setCustom(clean);
      }
    } catch {}
  }, []);

  useEffect(() => {
    const initialUser = readAuthUsername();
    if (initialUser) {
      void syncProfile(initialUser, true);
    }
    const onCandyUpdate = () => setCandyCanes(getCandyCanes());
    const onMusicState = () => setMusicState(getChristmasMusicState());
    window.addEventListener("candy-canes-updated", onCandyUpdate);
    window.addEventListener("christmas-music-state", onMusicState);
    document.addEventListener("cloudsync-restored", onCandyUpdate);

    const onCoins = (e?: Event) => {
      const detailBal = (e as CustomEvent<{ balance?: number }> | undefined)?.detail?.balance;
      if (typeof detailBal === "number" && Number.isFinite(detailBal)) {
        setCoins(Math.max(0, Math.floor(detailBal)));
      } else {
        setCoins(getCookieCoins());
      }
    };
    const onMasterChanged = () => setMasterActive(isCookieMasterActive());
    const onAuthChanged = (e: Event) => {
      const detail = (e as CustomEvent<{ username?: unknown } | null>).detail;
      const nextUser =
        detail === null
          ? ""
          : typeof detail?.username === "string"
            ? detail.username.trim()
            : readAuthUsername();
      setUsername(nextUser);
      setCoins(getCookieCoins());
      void syncProfile(nextUser, true);
    };
    const onCloudRestored = () => {
      setCoins(getCookieCoins());
      setMasterActive(isCookieMasterActive());
      const nextUser = readAuthUsername();
      setUsername(nextUser);
      void syncProfile(nextUser, true);
    };
    const onProfileUpdated = (e: Event) => {
      const detail = (
        e as CustomEvent<{ username?: string; customization?: ProfileCustomization }>
      ).detail;
      const active = readAuthUsername();
      if (!active || !detail?.username) return;
      if (detail.username.toLowerCase() !== active.toLowerCase()) return;
      if (detail.customization) {
        const clean = sanitizeCustomization(detail.customization, active);
        saveLocalProfileCustomization(active, clean);
        setCustom(clean);
      }
    };
    const onSseChat = (e: Event) => {
      const detail = (
        e as CustomEvent<{
          event?: string;
          type?: string;
          username?: string;
          customization?: ProfileCustomization;
        }>
      ).detail;
      if (!detail || (detail.event || detail.type) !== "PROFILE_UPDATED") return;
      const active = readAuthUsername();
      if (!active || !detail.username) return;
      if (detail.username.toLowerCase() !== active.toLowerCase()) return;
      if (detail.customization) {
        const clean = sanitizeCustomization(detail.customization, active);
        saveLocalProfileCustomization(active, clean);
        setCustom(clean);
      }
    };
    const onStorage = (e: StorageEvent) => {
      setCoins(getCookieCoins());
      if (
        !e.key ||
        e.key === "auth_user" ||
        e.key.startsWith("cookie_profile_custom_v1:")
      ) {
        const nextUser = readAuthUsername();
        setUsername(nextUser);
        void syncProfile(nextUser, false);
      }
    };

    window.addEventListener("cookie-coins-updated", onCoins);
    window.addEventListener("storage", onStorage);
    window.addEventListener("cookie-master-changed", onMasterChanged);
    document.addEventListener("cloudsync-restored", onCloudRestored);
    window.addEventListener("cloudsync-auth-changed", onAuthChanged);
    window.addEventListener("sunshine-profile-customization-updated", onProfileUpdated);
    window.addEventListener("sunshine-chat-event", onSseChat);
    return () => {
      window.removeEventListener("candy-canes-updated", onCandyUpdate);
      window.removeEventListener("christmas-music-state", onMusicState);
      document.removeEventListener("cloudsync-restored", onCandyUpdate);
      window.removeEventListener("cookie-coins-updated", onCoins);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("cookie-master-changed", onMasterChanged);
      document.removeEventListener("cloudsync-restored", onCloudRestored);
      window.removeEventListener("cloudsync-auth-changed", onAuthChanged);
      window.removeEventListener("sunshine-profile-customization-updated", onProfileUpdated);
      window.removeEventListener("sunshine-chat-event", onSseChat);
    };
  }, [syncProfile]);

  useEffect(() => {
    if (!openCategory) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (topLeftRef.current && target && !topLeftRef.current.contains(target)) {
        setOpenCategory(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenCategory(null);
    };
    document.addEventListener("mousedown", onDocDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [openCategory]);

  useEffect(() => {
    if (!musicPlayerOpen) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (musicPlayerWrapRef.current && target && !musicPlayerWrapRef.current.contains(target)) {
        setMusicPlayerOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMusicPlayerOpen(false);
    };
    document.addEventListener("mousedown", onDocDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [musicPlayerOpen]);

  const displayName = username ? custom?.displayName?.trim() || username : "cloud sync";
  const nameplateClass =
    custom?.nameplate && custom.nameplate !== "none"
      ? `nameplate-${custom.nameplate}`
      : "";
  const hasNameplateUrl = Boolean(custom?.nameplateUrl);
  const bannerImgSrc =
    !hasNameplateUrl && custom?.bannerUrl
      ? getSafeMediaProxySrc(custom.bannerUrl)
      : "";
  const fallbackBgStyle =
    !hasNameplateUrl && !nameplateClass && !bannerImgSrc && custom
      ? {
          background: `linear-gradient(115deg, ${custom.avatarColor || "#4338ca"}, ${custom.avatarSecondary || "#18181b"})`,
        }
      : undefined;

  return (
    <>
      <div id="top-left-stuff" ref={topLeftRef}>
        <div id="branding-container" class="icon-btn">
          <img
            src="/sunshinelogo.png"
            style={{ width: "20px", height: "20px", marginRight: "8px" }}
          />
          <span id="brand">Operation Cookie</span>
        </div>

        {/* Play Category Dropdown */}
        <div class={`top-cat-wrap${openCategory === "play" ? " is-open" : ""}`}>
          <button
            type="button"
            class="text-icon-btn top-cat-trigger"
            aria-expanded={openCategory === "play"}
            onClick={() => setOpenCategory((cur) => (cur === "play" ? null : "play"))}
          >
            <i class="fa-solid fa-gamepad"></i>
            <span>play</span>
            <i class="fa-solid fa-chevron-down top-cat-chevron"></i>
          </button>
          <div class="top-cat-menu" role="menu">
            <a
              href="#"
              id="choi"
              class="top-cat-item"
              title="Games"
              onClick={() => setOpenCategory(null)}
            >
              <span class="top-cat-item-icon"><i class="fa-solid fa-gamepad"></i></span>
              <span class="top-cat-item-label">games</span>
            </a>
            <a
              href="#"
              id="apps-btn"
              class="top-cat-item"
              title="Apps (Proxy)"
              onClick={(e) => {
                e.preventDefault();
                setOpenCategory(null);
                const w = window as unknown as {
                  toggleAppsMenu?: () => void;
                  __pendingTopNav?: string;
                };
                if (typeof w.toggleAppsMenu === "function") {
                  w.toggleAppsMenu();
                } else {
                  w.__pendingTopNav = w.__pendingTopNav === "apps" ? undefined : "apps";
                  window.dispatchEvent(new CustomEvent("sunshine:toggle-apps"));
                }
              }}
            >
              <span class="top-cat-item-icon"><i class="fa-solid fa-table-cells-large"></i></span>
              <span class="top-cat-item-label">apps</span>
            </a>
            <a
              href="#"
              id="studio-btn"
              class="top-cat-item"
              title="Creative Studio"
              onClick={() => setOpenCategory(null)}
            >
              <span class="top-cat-item-icon"><i class="fa-solid fa-cubes"></i></span>
              <span class="top-cat-item-label">creative studio</span>
            </a>
            <a
              href="#"
              id="casino-btn"
              class="top-cat-item top-cat-item--stacked"
              title="Cookie Coins Casino (virtual currency only — not real money)"
              onClick={(e) => {
                e.preventDefault();
                setOpenCategory(null);
                window.dispatchEvent(new CustomEvent("sunshine:open-casino"));
              }}
            >
              <span class="top-cat-item-icon"><i class="fa-solid fa-dice"></i></span>
              <span class="top-cat-item-text-col">
                <span class="top-cat-item-label">casino</span>
                <span class="top-cat-item-sublabel">not real money</span>
              </span>
            </a>
            <a
              href="#"
              id="chess-btn"
              class="top-cat-item top-cat-item--stacked"
              title="Chess — lessons, bots & players"
              onClick={(e) => {
                e.preventDefault();
                setOpenCategory(null);
                window.dispatchEvent(new CustomEvent("sunshine:open-chess"));
              }}
            >
              <span class="top-cat-item-icon"><i class="fa-solid fa-chess-knight"></i></span>
              <span class="top-cat-item-text-col">
                <span class="top-cat-item-label">chess</span>
                <span class="top-cat-item-sublabel">learn, bots & players</span>
              </span>
            </a>
            <a
              href="#"
              id="checkers-btn"
              class="top-cat-item top-cat-item--stacked"
              title="Checkers — competitive 3-move, lessons, bots & players"
              onClick={(e) => {
                e.preventDefault();
                setOpenCategory(null);
                window.dispatchEvent(new CustomEvent("sunshine:open-checkers"));
              }}
            >
              <span class="top-cat-item-icon"><i class="fa-solid fa-circle-dot"></i></span>
              <span class="top-cat-item-text-col">
                <span class="top-cat-item-label">checkers</span>
                <span class="top-cat-item-sublabel">3-move, bots & players</span>
              </span>
            </a>
            <a
              href="#"
              id="cookiemc-btn"
              class="top-cat-item top-cat-item--stacked"
              title="CookieMC — Operation Cookie Minecraft Server"
              onClick={(e) => {
                e.preventDefault();
                setOpenCategory(null);
                window.dispatchEvent(new CustomEvent("sunshine:open-cookiemc"));
              }}
            >
              <span class="top-cat-item-icon"><i class="fa-solid fa-cube"></i></span>
              <span class="top-cat-item-text-col">
                <span class="top-cat-item-label">CookieMC</span>
                <span class="top-cat-item-sublabel">mc server</span>
              </span>
            </a>
          </div>
        </div>

        {/* Stream Category Dropdown */}
        <div class={`top-cat-wrap${openCategory === "stream" ? " is-open" : ""}`}>
          <button
            type="button"
            class="text-icon-btn top-cat-trigger"
            aria-expanded={openCategory === "stream"}
            onClick={() => setOpenCategory((cur) => (cur === "stream" ? null : "stream"))}
          >
            <i class="fa-solid fa-clapperboard"></i>
            <span>stream</span>
            <i class="fa-solid fa-chevron-down top-cat-chevron"></i>
          </button>
          <div class="top-cat-menu" role="menu">
            <a
              href="#"
              id="stream-movies-btn"
              class="top-cat-item"
              title="Movies & TV Shows"
              onClick={(e) => {
                e.preventDefault();
                setOpenCategory(null);
                document.dispatchEvent(new CustomEvent("openStreamView", { detail: { section: "movies" } }));
              }}
            >
              <span class="top-cat-item-icon"><i class="fa-solid fa-film"></i></span>
              <span class="top-cat-item-label">movies & tv</span>
            </a>
            <a
              href="#"
              id="stream-anime-btn"
              class="top-cat-item"
              title="Anime (Sub & Dub)"
              onClick={(e) => {
                e.preventDefault();
                setOpenCategory(null);
                document.dispatchEvent(new CustomEvent("openStreamView", { detail: { section: "anime" } }));
              }}
            >
              <span class="top-cat-item-icon"><i class="fa-solid fa-tv"></i></span>
              <span class="top-cat-item-label">anime</span>
            </a>
            <a
              href="#"
              id="stream-manga-btn"
              class="top-cat-item"
              title="Manga, Manhwa & Webtoons"
              onClick={(e) => {
                e.preventDefault();
                setOpenCategory(null);
                document.dispatchEvent(new CustomEvent("openStreamView", { detail: { section: "manga" } }));
              }}
            >
              <span class="top-cat-item-icon"><i class="fa-solid fa-book-open"></i></span>
              <span class="top-cat-item-label">manga</span>
            </a>
            <a
              href="#"
              id="stream-music-btn"
              class="top-cat-item"
              title="Music (SoundCloud, Ad-Free)"
              onClick={(e) => {
                e.preventDefault();
                setOpenCategory(null);
                document.dispatchEvent(new CustomEvent("openStreamView", { detail: { section: "music" } }));
              }}
            >
              <span class="top-cat-item-icon"><i class="fa-solid fa-music"></i></span>
              <span class="top-cat-item-label">music</span>
            </a>
          </div>
        </div>

        {/* Social Category Dropdown */}
        <div class={`top-cat-wrap${openCategory === "social" ? " is-open" : ""}`}>
          <button
            type="button"
            class="text-icon-btn top-cat-trigger"
            aria-expanded={openCategory === "social"}
            onClick={() => setOpenCategory((cur) => (cur === "social" ? null : "social"))}
          >
            <i class="fa-solid fa-comments"></i>
            <span>social</span>
            <i class="fa-solid fa-chevron-down top-cat-chevron"></i>
          </button>
          <div class="top-cat-menu" role="menu">
            <a
              href="#"
              id="chat-btn"
              class="top-cat-item"
              title="Chatroom"
              onClick={(e) => {
                e.preventDefault();
                setOpenCategory(null);
                document.dispatchEvent(new CustomEvent("toggleChatModal"));
              }}
            >
              <span class="top-cat-item-icon"><i class="fa-solid fa-comments"></i></span>
              <span class="top-cat-item-label">chatroom</span>
            </a>
            <a
              href="#"
              id="ai-assistant-btn"
              class="top-cat-item"
              title="Cookie AI"
              onClick={(e) => {
                e.preventDefault();
                setOpenCategory(null);
                document.dispatchEvent(new CustomEvent("toggleAiAssistant"));
              }}
            >
              <span class="top-cat-item-icon"><i class="fa-solid fa-robot"></i></span>
              <span class="top-cat-item-label">cookie ai</span>
            </a>
          </div>
        </div>

        {/* Shop Category Dropdown */}
        <div class={`top-cat-wrap${openCategory === "shop" ? " is-open" : ""}`}>
          <button
            type="button"
            class="text-icon-btn top-cat-trigger"
            aria-expanded={openCategory === "shop"}
            onClick={() => setOpenCategory((cur) => (cur === "shop" ? null : "shop"))}
          >
            <i class="fa-solid fa-cookie-bite"></i>
            <span>shop</span>
            <i class="fa-solid fa-chevron-down top-cat-chevron"></i>
          </button>
          <div class="top-cat-menu" role="menu">
            <a
              href="#"
              id="shop-btn"
              class="top-cat-item"
              title={`Cookie Shop — ${coins.toLocaleString()} Cookie Coins`}
              onClick={() => setOpenCategory(null)}
            >
              <span class="top-cat-item-icon"><i class="fa-solid fa-cookie-bite"></i></span>
              <span class="top-cat-item-label">cookie shop</span>
              <span class="top-cat-item-pill">{formatCookieCoins(coins)}</span>
            </a>
            <a
              href="#"
              id="master-btn"
              class="top-cat-item"
              title="Cookie Master — $2/mo Ad-Free & Daily Cookie Coins"
              onClick={() => setOpenCategory(null)}
            >
              <span class="top-cat-item-icon">
                <i
                  class="fa-solid fa-crown"
                  style={{ color: masterActive ? "#fbbf24" : undefined }}
                ></i>
              </span>
              <span class="top-cat-item-label">cookie master</span>
              {masterActive && <span class="top-cat-item-pill is-gold">active</span>}
            </a>
            {showChristmasShop && (
              <a
                href="#"
                id="seasonal-shop-btn"
                class="top-cat-item is-seasonal"
                title={`Christmas Seasonal Shop — ${candyCanes.toLocaleString()} Candy Canes`}
                onClick={(e) => {
                  e.preventDefault();
                  setOpenCategory(null);
                  document.dispatchEvent(new CustomEvent("openChristmasShop"));
                }}
              >
                <span class="top-cat-item-icon">
                  <i class="fa-solid fa-candy-cane" style={{ color: "#f87171" }}></i>
                </span>
                <span class="top-cat-item-label">candy canes</span>
                <span class="top-cat-item-pill is-seasonal">{candyCanes.toLocaleString()}</span>
              </a>
            )}
          </div>
        </div>

        {/* Links Generator Button */}
        <a
          href="#"
          id="links-generator-btn"
          class="text-icon-btn"
          title="Links Generator — Deploy Fresh SVG, here.now & Cloaked Links"
          style={{ fontSize: "13px", padding: "10px 14px" }}
          onClick={(e) => {
            e.preventDefault();
            setOpenCategory(null);
            document.dispatchEvent(new CustomEvent("toggleLinksGenerator"));
          }}
        >
          <i class="fa-solid fa-link"></i>
          <span>links</span>
        </a>
        {showChristmasShop && (
          <div
            ref={musicPlayerWrapRef}
            style={{ position: "relative", display: "inline-flex", alignItems: "center" }}
          >
            <a
              href="#"
              id="christmas-music-toggle-btn"
              class="text-icon-btn"
              title={`Christmas Piano Player — ${musicState.track.title}`}
              style={{
                fontSize: "13px",
                padding: "10px 12px",
                borderColor: musicState.muted
                  ? "rgba(255,255,255,0.12)"
                  : "rgba(251, 191, 36, 0.45)",
                background: musicPlayerOpen
                  ? "rgba(251, 191, 36, 0.24)"
                  : musicState.muted
                    ? "rgba(255,255,255,0.04)"
                    : "rgba(251, 191, 36, 0.14)",
                color: musicState.muted ? "var(--text-muted, #94a3b8)" : "#fde68a",
              }}
              onClick={(e) => {
                e.preventDefault();
                setMusicPlayerOpen((v) => !v);
              }}
            >
              <i class={`fa-solid ${musicState.muted ? "fa-volume-xmark" : "fa-music"}`}></i>
            </a>

            {musicPlayerOpen && (
              <div
                style={{
                  position: "fixed",
                  top: "64px",
                  left: "18px",
                  width: "min(310px, calc(100vw - 32px))",
                  zIndex: 10040,
                  borderRadius: "16px",
                  padding: "14px",
                  background: "var(--bg-surface-2, #121016)",
                  border: "1px solid rgba(251, 191, 36, 0.3)",
                  boxShadow: "0 18px 48px rgba(0, 0, 0, 0.65)",
                  color: "var(--text-primary, #f8fafc)",
                  display: "flex",
                  flexDirection: "column",
                  gap: "12px",
                }}
              >
                {/* Header / Now Playing */}
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "9px", minWidth: 0 }}>
                    <div
                      style={{
                        width: "34px",
                        height: "34px",
                        borderRadius: "10px",
                        background: "linear-gradient(135deg, rgba(220,38,38,0.28), rgba(251,191,36,0.26))",
                        border: "1px solid rgba(251,191,36,0.35)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        color: "#fde68a",
                        flexShrink: 0,
                      }}
                    >
                      <i class="fa-solid fa-music"></i>
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: "13px",
                          fontWeight: 700,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {musicState.track.title}
                      </div>
                      <div style={{ fontSize: "11px", color: "var(--text-muted, #94a3b8)" }}>
                        {musicState.track.subtitle}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label="Close music player"
                    onClick={() => setMusicPlayerOpen(false)}
                    style={{
                      width: "26px",
                      height: "26px",
                      borderRadius: "8px",
                      border: "1px solid var(--border-subtle, rgba(255,255,255,0.1))",
                      background: "transparent",
                      color: "var(--text-muted, #94a3b8)",
                      cursor: "pointer",
                      flexShrink: 0,
                    }}
                  >
                    <i class="fa-solid fa-xmark"></i>
                  </button>
                </div>

                {/* Progress Bar */}
                <div
                  style={{
                    height: "4px",
                    borderRadius: "999px",
                    background: "rgba(255,255,255,0.1)",
                    overflow: "hidden",
                  }}
                >
                  <div
                    style={{
                      width: `${Math.round(musicState.progress * 100)}%`,
                      height: "100%",
                      background: "linear-gradient(90deg, #f87171, #fbbf24)",
                      transition: "width 0.35s linear",
                    }}
                  />
                </div>

                {/* Transport Controls: Last Song / Play-Pause / Next Song */}
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: "12px",
                  }}
                >
                  <button
                    type="button"
                    title="Last song"
                    onClick={() => {
                      prevChristmasTrack();
                      setMusicState(getChristmasMusicState());
                    }}
                    style={{
                      width: "36px",
                      height: "36px",
                      borderRadius: "50%",
                      border: "1px solid var(--border-subtle, rgba(255,255,255,0.12))",
                      background: "var(--bg-surface-5, rgba(255,255,255,0.06))",
                      color: "var(--text-primary, #f8fafc)",
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <i class="fa-solid fa-backward-step"></i>
                  </button>

                  <button
                    type="button"
                    title={musicState.playing ? "Pause" : "Play"}
                    onClick={() => {
                      toggleChristmasMusic();
                      setMusicState(getChristmasMusicState());
                    }}
                    style={{
                      width: "44px",
                      height: "44px",
                      borderRadius: "50%",
                      border: "none",
                      background: "linear-gradient(135deg, #ef4444, #f59e0b)",
                      color: "#ffffff",
                      fontSize: "15px",
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      boxShadow: "0 6px 18px rgba(239, 68, 68, 0.35)",
                    }}
                  >
                    <i class={`fa-solid ${musicState.playing ? "fa-pause" : "fa-play"}`}></i>
                  </button>

                  <button
                    type="button"
                    title="Next song"
                    onClick={() => {
                      nextChristmasTrack();
                      setMusicState(getChristmasMusicState());
                    }}
                    style={{
                      width: "36px",
                      height: "36px",
                      borderRadius: "50%",
                      border: "1px solid var(--border-subtle, rgba(255,255,255,0.12))",
                      background: "var(--bg-surface-5, rgba(255,255,255,0.06))",
                      color: "var(--text-primary, #f8fafc)",
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <i class="fa-solid fa-forward-step"></i>
                  </button>
                </div>

                {/* Soft Volume Slider */}
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <i
                    class={`fa-solid ${musicState.volume <= 0.01 || musicState.muted ? "fa-volume-xmark" : "fa-volume-low"}`}
                    style={{ fontSize: "12px", color: "var(--text-muted, #94a3b8)", width: "16px" }}
                  ></i>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={Math.round(musicState.volume * 100)}
                    onInput={(e) => {
                      const pct = Number((e.target as HTMLInputElement).value);
                      setChristmasMusicVolume(pct / 100);
                      setMusicState(getChristmasMusicState());
                    }}
                    style={{ flex: 1, accentColor: "#fbbf24", cursor: "pointer" }}
                  />
                  <span style={{ fontSize: "11px", color: "var(--text-muted, #94a3b8)", width: "30px", textAlign: "right" }}>
                    {Math.round(musicState.volume * 100)}%
                  </span>
                </div>

                {/* Tracklist */}
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: "4px",
                    borderTop: "1px solid var(--border-subtle, rgba(255,255,255,0.08))",
                    paddingTop: "8px",
                  }}
                >
                  {getChristmasTracks().map((t, idx) => {
                    const isActive = idx === musicState.trackIndex;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => {
                          selectChristmasTrack(idx, true);
                          setMusicState(getChristmasMusicState());
                        }}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: "8px",
                          padding: "6px 8px",
                          borderRadius: "8px",
                          border: isActive
                            ? "1px solid rgba(251, 191, 36, 0.35)"
                            : "1px solid transparent",
                          background: isActive ? "rgba(251, 191, 36, 0.12)" : "transparent",
                          color: isActive ? "#fde68a" : "var(--text-secondary, #cbd5e1)",
                          fontSize: "12px",
                          fontWeight: isActive ? 700 : 500,
                          cursor: "pointer",
                          textAlign: "left",
                        }}
                      >
                        <span
                          style={{
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {idx + 1}. {t.title}
                        </span>
                        {isActive && musicState.playing && (
                          <i class="fa-solid fa-volume-high" style={{ fontSize: "10px", color: "#fbbf24" }}></i>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
      <div id="top-right-stuff">
        <div
          id="auth-container"
          class={`text-icon-btn${username ? " is-profile-pill" : ""}`}
          title={username ? `${displayName} (@${username})` : "Cloud Sync Login"}
          onClick={() =>
            document.dispatchEvent(new CustomEvent("toggleAuthModal"))
          }
        >
          {username ? (
            <>
              <div
                class={`top-auth-pill-bg${nameplateClass ? ` ${nameplateClass}` : ""}${hasNameplateUrl ? " has-media-nameplate" : ""}`}
                style={fallbackBgStyle}
                aria-hidden="true"
              >
                <NameplateMediaLayer url={custom?.nameplateUrl} />
                {bannerImgSrc ? (
                  <img
                    src={bannerImgSrc}
                    alt=""
                    class="top-auth-banner-img"
                    loading={isChromebookModeEnabled() ? "lazy" : undefined}
                    decoding="async"
                  />
                ) : null}
                <span class="top-auth-pill-scrim" />
              </div>
              <div class="top-auth-avatar-wrap">
                <UserAvatar
                  username={username}
                  custom={custom}
                  className="top-auth-avatar"
                />
              </div>
              <span
                id="auth-status"
                class={`top-auth-name ${getNameClasses(custom)}`}
              >
                {displayName}
              </span>
            </>
          ) : (
            <>
              <i class="fa-solid fa-cloud"></i>
              <span id="auth-status">cloud sync</span>
            </>
          )}
        </div>
        <a href="#" id="settings" class="icon-btn">
          <i class="settings fa-solid fa-gear"></i>
        </a>
      </div>
    </>
  );
}
