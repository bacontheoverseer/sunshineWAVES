import { useState, useEffect, useRef, useCallback, useMemo } from "preact/hooks";
import { memo } from "preact/compat";
import { fetchGameData, resetGameCache, getGameDisplayLabel, type GameEntry } from "../features/games.ts";
import { getCachedLuminImageUrl, resolveLuminImageUrl } from "../features/luminSdk.ts";
import { showHomeView } from "../state/store.ts";
import { attachSearchLight } from "../core/searchLight.ts";
import { useChromebookMode } from "../core/chromebookMode.ts";
import { addCookieCoins } from "../core/cookieCoins.ts";
import posthog from "../core/posthog.ts";
import AdSlot from "./AdSlot.tsx";
import {
  getFavoriteGames,
  normalizeGameKey,
  toggleFavoriteGame,
  type GameReviewSummary,
} from "../core/gameFavoritesAndCloudSave.ts";

const FADE_DURATION = 100;
const SKELETON_KEYS = Array.from({ length: 12 }, (_, i) => `skeleton-${i}`);
const RENDER_BATCH = 48;

const LUMIN_IMG_PREFIX = "luminsdk-img://";

const WHEEL_COLORS = [
  "#18181b",
  "#232329",
  "#1c2433",
  "#232329",
  "#18181b",
  "#27202b",
  "#1c2433",
  "#232329",
];

function polarToCartesian(cx: number, cy: number, r: number, angleDegFromTop: number) {
  const rad = ((angleDegFromTop - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeWheelSlicePath(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const start = polarToCartesian(cx, cy, r, endDeg);
  const end = polarToCartesian(cx, cy, r, startDeg);
  const largeArcFlag = endDeg - startDeg <= 180 ? "0" : "1";
  return `M ${cx} ${cy} L ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArcFlag} 0 ${end.x.toFixed(2)} ${end.y.toFixed(2)} Z`;
}

const GameCard = memo(function GameCard({
  game,
  isFavorite,
  reviewSummary,
  onPlay,
  onCloudPlay,
  onOpenReviews,
  onUnfavorite,
}: {
  game: GameEntry;
  isFavorite?: boolean;
  reviewSummary?: GameReviewSummary;
  onPlay: (game: GameEntry) => void;
  onCloudPlay: (game: GameEntry, e: MouseEvent) => void;
  onOpenReviews: (game: GameEntry, e: MouseEvent) => void;
  onUnfavorite?: (game: GameEntry, e: MouseEvent) => void;
}) {
  const isLuminCover = game.coverUrl.startsWith(LUMIN_IMG_PREFIX);
  const luminToken = isLuminCover ? game.coverUrl.slice(LUMIN_IMG_PREFIX.length) : "";
  const cardRef = useRef<HTMLElement>(null);
  const [inView, setInView] = useState<boolean>(!isLuminCover);
  const hasNoCover = !isLuminCover && !game.coverUrl;
  const [resolvedCover, setResolvedCover] = useState<string>(() =>
    isLuminCover ? (getCachedLuminImageUrl(luminToken) ?? "") : game.coverUrl,
  );
  const [loaded, setLoaded] = useState(hasNoCover);
  const [errored, setErrored] = useState(hasNoCover);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    if (!isLuminCover) {
      setInView(true);
      return;
    }
    if (getCachedLuminImageUrl(luminToken)) {
      setInView(true);
      return;
    }
    const el = cardRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin: "300px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [isLuminCover, luminToken]);

  useEffect(() => {
    setRetryCount(0);
    if (!isLuminCover) {
      const missing = !game.coverUrl;
      setLoaded(missing);
      setErrored(missing);
      setResolvedCover(game.coverUrl);
      return;
    }
    setLoaded(false);
    setErrored(false);
    const cached = getCachedLuminImageUrl(luminToken);
    if (cached) {
      setResolvedCover(cached);
      return;
    }
    if (!inView) {
      setResolvedCover("");
      return;
    }
    setResolvedCover("");
    let cancelled = false;
    resolveLuminImageUrl(luminToken)
      .then((blobUrl) => {
        if (!cancelled) setResolvedCover(blobUrl);
      })
      .catch(() => {
        if (!cancelled) {
          setLoaded(true);
          setErrored(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [game.coverUrl, isLuminCover, luminToken, inView]);

  const imgSrc = useMemo(() => {
    if (!resolvedCover) return "";
    if (retryCount === 0 || isLuminCover || resolvedCover.startsWith("blob:") || resolvedCover.startsWith("data:")) {
      return resolvedCover;
    }
    const sep = resolvedCover.includes("?") ? "&" : "?";
    return `${resolvedCover}${sep}_r=${retryCount}`;
  }, [resolvedCover, retryCount, isLuminCover]);

  return (
    <article
      ref={cardRef}
      class="game-card"
      style={
        isFavorite
          ? { borderColor: "rgba(250, 204, 21, 0.55)" }
          : undefined
      }
      onClick={() => onPlay(game)}
    >
      <div
        class={`game-cover${!loaded && !errored ? " skeleton" : ""}${errored ? " no-cover" : ""}${loaded && !errored ? " loaded" : ""}`}
      >
        {imgSrc && !errored && (
          <img
            loading="lazy"
            decoding="async"
            src={imgSrc}
            onLoad={() => setLoaded(true)}
            onError={() => {
              if (!isLuminCover && retryCount < 1 && resolvedCover) {
                window.setTimeout(() => setRetryCount((c) => c + 1), 1200);
              } else {
                setLoaded(true);
                setErrored(true);
              }
            }}
          />
        )}
      </div>
      {isFavorite && (
        <button
          type="button"
          title="Favorited (click to unfavorite)"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onUnfavorite?.(game, e);
          }}
          style={{
            position: "absolute",
            top: "7px",
            left: "7px",
            zIndex: 3,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            width: "24px",
            height: "24px",
            borderRadius: "8px",
            border: "1px solid rgba(250, 204, 21, 0.5)",
            backgroundColor: "rgba(10, 10, 14, 0.85)",
            color: "#facc15",
            fontSize: "11px",
            cursor: "pointer",
          }}
        >
          <i class="fa-solid fa-star"></i>
        </button>
      )}
      {reviewSummary && reviewSummary.total > 0 && (
        <button
          type="button"
          title={`${reviewSummary.pct}% positive (${reviewSummary.total} reviews) — click to read or write a review`}
          onClick={(e) => onOpenReviews(game, e)}
          style={{
            position: "absolute",
            top: isFavorite ? "35px" : "7px",
            left: "7px",
            zIndex: 3,
            display: "inline-flex",
            alignItems: "center",
            gap: "3px",
            padding: "2px 6px",
            borderRadius: "7px",
            border: "1px solid rgba(255,255,255,0.16)",
            backgroundColor: "rgba(10, 10, 14, 0.84)",
            color:
              reviewSummary.pct >= 75
                ? "#4ade80"
                : reviewSummary.pct >= 50
                ? "#facc15"
                : "#f87171",
            fontSize: "9.5px",
            fontWeight: 700,
            cursor: "pointer",
          }}
        >
          <i class={`fa-solid ${reviewSummary.pct >= 50 ? "fa-thumbs-up" : "fa-thumbs-down"}`}></i>
          <span>{reviewSummary.pct}%</span>
        </button>
      )}
      <button
        type="button"
        class="game-card-2p-btn"
        title="Launch with CloudPlay (2-Player Party)"
        onClick={(e) => onCloudPlay(game, e)}
      >
        <i class="fa-solid fa-tower-broadcast" style={{ color: "#4ade80", fontSize: "9.5px" }}></i>
        <span>2p</span>
      </button>
      <div class="game-info">
        <h1>{game.name}</h1>
      </div>
    </article>
  );
});

const SkeletonCard = memo(function SkeletonCard() {
  return (
    <article class="game-card skeleton-card">
      <div class="game-cover skeleton" />
      <div class="game-info">
        <div />
        <div />
      </div>
    </article>
  );
});

export default function GamesPage() {
  const [allGames, setAllGames] = useState<GameEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [visible, setVisible] = useState(false);
  const [active, setActive] = useState(false);
  const chromebookMode = useChromebookMode();
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [pcGamesOnly, setPcGamesOnly] = useState(false);
  const [cloudGamesOnly, setCloudGamesOnly] = useState(false);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [favoriteKeys, setFavoriteKeys] = useState<string[]>(() => getFavoriteGames());
  const [reviewSummaries, setReviewSummaries] = useState<Record<string, GameReviewSummary>>({});
  const [wheelOpen, setWheelOpen] = useState(false);
  const [wheelGames, setWheelGames] = useState<GameEntry[]>([]);
  const [wheelRotation, setWheelRotation] = useState(0);
  const [wheelSpinning, setWheelSpinning] = useState(false);
  const [wheelWinner, setWheelWinner] = useState<GameEntry | null>(null);

  useEffect(() => {
    const syncFavs = () => setFavoriteKeys(getFavoriteGames());
    window.addEventListener("cookie-favorites-updated", syncFavs);
    document.addEventListener("cloudsync-restored", syncFavs);
    window.addEventListener("storage", syncFavs);
    return () => {
      window.removeEventListener("cookie-favorites-updated", syncFavs);
      document.removeEventListener("cloudsync-restored", syncFavs);
      window.removeEventListener("storage", syncFavs);
    };
  }, []);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    fetch("/api/games/reviews/summaries")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data?.summaries && typeof data.summaries === "object") {
          setReviewSummaries(data.summaries);
        }
      })
      .catch(() => {});
    const onRevUpdated = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail?.game && detail?.summary) {
        setReviewSummaries((prev) => ({
          ...prev,
          [String(detail.game).toLowerCase()]: detail.summary,
        }));
      }
    };
    window.addEventListener("cookie-game-reviews-updated", onRevUpdated);
    return () => {
      cancelled = true;
      window.removeEventListener("cookie-game-reviews-updated", onRevUpdated);
    };
  }, [visible]);

  useEffect(() => {
    if (!chromebookMode) {
      setDebouncedQuery(query);
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedQuery(query);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [query, chromebookMode]);
  const [error, setError] = useState<string | null>(null);
  const [brokenUrls, setBrokenUrls] = useState<Set<string>>(() => new Set());

  const searchBarRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const scrollTargetRef = useRef<HTMLElement | Window | null>(null);
  const savedScrollRef = useRef(0);
  const fadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadGames = useCallback(() => {
    setError(null);
    fetch("/api/games/broken")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.ok && Array.isArray(d.brokenUrls) && d.brokenUrls.length > 0) {
          setBrokenUrls(new Set(d.brokenUrls));
        }
      })
      .catch(() => {});
    fetchGameData((partial) => {
      if (partial.length > 0) {
        setAllGames(partial);
        setLoaded(true);
      }
    })
      .then((games) => {
        setAllGames(games);
        setLoaded(true);
      })
      .catch(() => {
        setError(
          "failed to fetch games :( (this is an issue with the source)",
        );
        setLoaded(true);
      });
  }, []);

  const hide = useCallback(() => {
    if (!document.body.classList.contains("games-view")) return;

    const target = scrollTargetRef.current;
    if (target) {
      savedScrollRef.current =
        target === window
          ? window.scrollY || document.documentElement.scrollTop
          : (target as HTMLElement).scrollTop;
    }

    setActive(false);

    if (fadeTimerRef.current) clearTimeout(fadeTimerRef.current);
    fadeTimerRef.current = setTimeout(() => {
      setVisible(false);
      document.body.classList.remove("games-view");
      fadeTimerRef.current = null;
    }, FADE_DURATION);

    const iconEl = document.querySelector("#choi i");
    if (iconEl) iconEl.className = "fa-solid fa-gamepad";
  }, []);

  useEffect(() => {
    if (searchBarRef.current) attachSearchLight(searchBarRef.current);
  }, [visible]);

  useEffect(() => {
    scrollTargetRef.current = document.querySelector<HTMLElement>(".meow") || window;
  }, []);

  useEffect(() => {
    if (!visible) return;
    const target = scrollTargetRef.current;
    const bar = searchBarRef.current;
    if (!target || !bar) return;
    const readTop = () => (target === window ? window.scrollY : (target as HTMLElement).scrollTop);
    bar.classList.toggle("is-sticky", readTop() > 10);

    let scrollRaf: number | null = null;
    const onScroll = () => {
      if (scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = null;
        bar.classList.toggle("is-sticky", readTop() > 10);
      });
    };
    target.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      target.removeEventListener("scroll", onScroll);
      if (scrollRaf) cancelAnimationFrame(scrollRaf);
    };
  }, [visible]);

  useEffect(() => {
    const handler = () => {
      resetGameCache();
      setAllGames([]);
      setLoaded(false);
      setError(null);
      setQuery("");
      if (visible) loadGames();
    };
    document.addEventListener("gameSourceUpdated", handler);
    return () => document.removeEventListener("gameSourceUpdated", handler);
  }, [visible, loadGames]);

  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") hide();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [visible, hide]);

  const show = useCallback(() => {
    if (fadeTimerRef.current) {
      clearTimeout(fadeTimerRef.current);
      fadeTimerRef.current = null;
    }

    if (
      (window as any).toggleSettingsMenu &&
      document.getElementById("settings-menu")?.classList.contains("open")
    ) {
      (window as any).toggleSettingsMenu();
    }
    if (
      document.body.classList.contains("watch-view") &&
      window.hideWatchMenu
    ) {
      window.hideWatchMenu();
    }
    if (
      document.body.classList.contains("apps-view") &&
      (window as any).hideAppsMenu
    ) {
      (window as any).hideAppsMenu();
    }
    if (
      document.body.classList.contains("studio-view") &&
      (window as any).hideStudioMenu
    ) {
      (window as any).hideStudioMenu();
    }
    if (
      document.body.classList.contains("shop-view") &&
      (window as any).hideShopMenu
    ) {
      (window as any).hideShopMenu();
    }
    if (
      document.body.classList.contains("master-view") &&
      (window as any).hideMasterMenu
    ) {
      (window as any).hideMasterMenu();
    }

    showHomeView();
    document.body.classList.add("games-view");
    setVisible(true);
    localStorage.setItem("sunshineUserOpenedGameMenu", "true");

    requestAnimationFrame(() => {
      setActive(true);
      const target = scrollTargetRef.current;
      if (target) {
        if (target === window) window.scrollTo(0, savedScrollRef.current);
        else (target as HTMLElement).scrollTop = savedScrollRef.current;
      }
    });

    if (!loaded || allGames.length === 0) {
      loadGames();
    }

    const iconEl = document.querySelector("#choi i");
    if (iconEl) iconEl.className = "fa-solid fa-magnifying-glass";
  }, [loaded, allGames.length, loadGames]);

  const toggle = useCallback(() => {
    if (document.body.classList.contains("games-view")) hide();
    else show();
  }, [show, hide]);

  useEffect(() => {
    (window as any).showGameMenu = show;
    (window as any).hideGameMenu = hide;
    (window as any).toggleGameMenu = toggle;

    ((window as any).sunshineApp ??= {}).getGameDisplayLabel = getGameDisplayLabel;

    const gameIcon = document.getElementById("choi");
    const brand =
      document.getElementById("branding-container") ||
      document.getElementById("brand");
    const onGameIconClick = (e: MouseEvent) => {
      e.preventDefault();
      toggle();
    };
    const onBrandClick = (e: MouseEvent) => {
      e.preventDefault();
      if (document.body.classList.contains("games-view")) hide();
    };

    if (gameIcon) gameIcon.addEventListener("click", onGameIconClick);
    if (brand) brand.addEventListener("click", onBrandClick);

    return () => {
      if (gameIcon) gameIcon.removeEventListener("click", onGameIconClick);
      if (brand) brand.removeEventListener("click", onBrandClick);
    };
  }, [show, hide, toggle]);

  const getPlayIconUrl = (coverUrl: string): string => {
    if (!coverUrl) return "";
    if (coverUrl.startsWith(LUMIN_IMG_PREFIX)) {
      return getCachedLuminImageUrl(coverUrl.slice(LUMIN_IMG_PREFIX.length)) ?? "";
    }
    return coverUrl;
  };

  const handlePlay = useCallback(
    async (game: GameEntry) => {
      posthog.capture("game_played", {
        game_name: game.name,
        is_external: Boolean(game.isExternal),
      });

      let targetGame = game;
      // Server-side health check: auto-switch to a working mirror or hide broken games
      if (game.gameUrl && !game.gameUrl.startsWith("javascript:")) {
        try {
          const chkRes = await fetch("/api/games/check-health", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url: game.gameUrl, name: game.name }),
          });
          const chk = chkRes.ok ? await chkRes.json().catch(() => null) : null;
          if (chk && chk.broken === true) {
            setBrokenUrls((prev) => {
              const next = new Set(prev);
              next.add(game.gameUrl);
              return next;
            });
            const norm = normalizeGameKey(game.name);
            const alt = allGames.find(
              (g) =>
                g.gameUrl !== game.gameUrl &&
                !brokenUrls.has(g.gameUrl) &&
                normalizeGameKey(g.name) === norm,
            );
            const toast = (window as unknown as { showToast?: (t: string, m: string) => void }).showToast;
            if (alt) {
              targetGame = alt;
              toast?.("info", `switched ${game.name} to a working mirror!`);
            } else {
              toast?.("error", `${game.name} is offline right now — hid it from your list.`);
              return;
            }
          }
        } catch {}
      }

      if (targetGame.isExternal) {
        window.open(targetGame.gameUrl, "_blank");
      } else if ((window as any).sunshineApp?.handleSearch) {
        hide();
        (window as any).sunshineApp.handleSearch(
          targetGame.gameUrl,
          targetGame.name,
          getPlayIconUrl(targetGame.coverUrl),
        );
      }
    },
    [hide, allGames, brokenUrls],
  );

  const handleCloudPlayGame = useCallback(
    async (game: GameEntry, e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (!game.isExternal && (window as any).sunshineApp?.handleSearch) {
        hide();
        await (window as any).sunshineApp.handleSearch(game.gameUrl, game.name, getPlayIconUrl(game.coverUrl));
        setTimeout(() => {
          document.dispatchEvent(
            new CustomEvent("toggleGameSpaceModal", {
              detail: { tab: "cloudplay", gameName: game.name },
            }),
          );
        }, 120);
      } else {
        document.dispatchEvent(
          new CustomEvent("toggleGameSpaceModal", {
            detail: { tab: "cloudplay", gameName: game.name },
          }),
        );
      }
    },
    [hide],
  );

  const handleOpenGameReviews = useCallback((game: GameEntry, e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    document.dispatchEvent(
      new CustomEvent("toggleGameSpaceModal", {
        detail: { tab: "reviews", gameName: game.name },
      }),
    );
  }, []);

  const handleUnfavoriteCard = useCallback((game: GameEntry) => {
    const res = toggleFavoriteGame(game.name);
    setFavoriteKeys(res.favorites);
  }, []);

  const openSpinWheelModal = useCallback(() => {
    const playable = allGames.filter((g) => !g.isExternal);
    const pool = playable.length >= 8 ? playable : allGames;
    if (pool.length === 0) return;
    const shuffled = [...pool].sort(() => Math.random() - 0.5).slice(0, 8);
    setWheelGames(shuffled);
    setWheelWinner(null);
    setWheelRotation(0);
    setWheelSpinning(false);
    setWheelOpen(true);
  }, [allGames]);

  const handleSpinWheel = useCallback(() => {
    if (wheelSpinning || wheelGames.length === 0) return;
    const winIdx = Math.floor(Math.random() * wheelGames.length);
    const sliceDeg = 360 / wheelGames.length;
    // Land pointer (top = 0deg) cleanly inside winIdx slice
    const targetSliceCenter = winIdx * sliceDeg + sliceDeg / 2;
    const extraSpins = 5 + Math.floor(Math.random() * 3);
    const nextRot =
      wheelRotation + extraSpins * 360 + ((360 - targetSliceCenter - (wheelRotation % 360) + 360) % 360);

    setWheelWinner(null);
    setWheelSpinning(true);
    setWheelRotation(nextRot);

    const spinMs = chromebookMode ? 1100 : 3200;
    window.setTimeout(() => {
      setWheelSpinning(false);
      const picked = wheelGames[winIdx] || wheelGames[0]!;
      setWheelWinner(picked);
      // Daily +5 coin bonus once per calendar day for spinning a mystery game
      try {
        const today = new Date().toISOString().slice(0, 10);
        if (localStorage.getItem("cookie_wheel_daily_bonus_v1") !== today) {
          localStorage.setItem("cookie_wheel_daily_bonus_v1", today);
          addCookieCoins(5, "daily spin-the-wheel bonus!");
        }
      } catch {}
    }, spinMs);
  }, [wheelSpinning, wheelGames, wheelRotation, chromebookMode]);

  const favoriteSet = useMemo(() => new Set(favoriteKeys), [favoriteKeys]);

  const pcGamesCount = useMemo(
    () => allGames.reduce((acc, g) => acc + (g.sourceKey === "wasm.rip" ? 1 : 0), 0),
    [allGames],
  );

  const cloudGamesCount = useMemo(
    () => allGames.reduce((acc, g) => acc + (g.sourceKey === "easyfun" ? 1 : 0), 0),
    [allGames],
  );

  const favoriteGameEntries = useMemo(() => {
    if (favoriteKeys.length === 0 || allGames.length === 0) return [];
    const byNorm = new Map<string, GameEntry>();
    for (const g of allGames) {
      const k = normalizeGameKey(g.name);
      if (k && !byNorm.has(k)) byNorm.set(k, g);
    }
    const ordered: GameEntry[] = [];
    for (const fk of favoriteKeys) {
      const found = byNorm.get(fk);
      if (found) ordered.push(found);
    }
    return ordered;
  }, [allGames, favoriteKeys]);

  const showFavoritesShelf = Boolean(
    loaded &&
      favoriteGameEntries.length > 0 &&
      !query &&
      !debouncedQuery &&
      !pcGamesOnly &&
      !cloudGamesOnly &&
      !favoritesOnly,
  );

  const filteredGames = useMemo(() => {
    const healthyGames =
      brokenUrls.size > 0
        ? allGames.filter((g) => !brokenUrls.has(g.gameUrl))
        : allGames;
    const baseList = favoritesOnly
      ? favoriteGameEntries.filter((g) => !brokenUrls.has(g.gameUrl))
      : pcGamesOnly
        ? healthyGames.filter((g) => g.sourceKey === "wasm.rip")
        : cloudGamesOnly
          ? healthyGames.filter((g) => g.sourceKey === "easyfun")
          : healthyGames;
    const activeQuery = chromebookMode ? debouncedQuery : query;
    const searched = (() => {
      if (!activeQuery) return baseList;
      const q = activeQuery.toLowerCase().trim();
      if (!q) return baseList;
      return baseList.filter(
        (g) => (g._nameLc || "").includes(q) || (g._authorLc || "").includes(q),
      );
    })();
    if (favoriteSet.size === 0 || favoritesOnly) return searched;
    if (!activeQuery && !pcGamesOnly && !cloudGamesOnly) {
      // Dedicated Favorites shelf renders above, so avoid duplicating favorited cards in All Games
      return searched.filter((g) => !favoriteSet.has(normalizeGameKey(g.name)));
    }
    const favOrderMap = new Map<string, number>();
    favoriteKeys.forEach((k, idx) => favOrderMap.set(k, idx));
    const favMatches: GameEntry[] = [];
    const restMatches: GameEntry[] = [];
    for (const g of searched) {
      const nk = normalizeGameKey(g.name);
      if (favoriteSet.has(nk)) favMatches.push(g);
      else restMatches.push(g);
    }
    favMatches.sort(
      (a, b) =>
        (favOrderMap.get(normalizeGameKey(a.name)) ?? 999) -
        (favOrderMap.get(normalizeGameKey(b.name)) ?? 999),
    );
    return [...favMatches, ...restMatches];
  }, [
    allGames,
    brokenUrls,
    favoritesOnly,
    favoriteGameEntries,
    favoriteKeys,
    favoriteSet,
    pcGamesOnly,
    cloudGamesOnly,
    query,
    debouncedQuery,
    chromebookMode,
  ]);

  const batchSize = chromebookMode ? 24 : RENDER_BATCH;
  const [renderCount, setRenderCount] = useState(batchSize);
  const loadMoreRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setRenderCount(batchSize);
  }, [filteredGames, batchSize]);

  useEffect(() => {
    if (!visible || !loaded || renderCount >= filteredGames.length) return;
    const el = loadMoreRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      const id = setTimeout(() => {
        setRenderCount((c) => Math.min(c + batchSize, filteredGames.length));
      }, 60);
      return () => clearTimeout(id);
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setRenderCount((c) => Math.min(c + batchSize, filteredGames.length));
        }
      },
      { rootMargin: chromebookMode ? "180px 0px" : "420px 0px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [visible, loaded, renderCount, filteredGames.length, batchSize, chromebookMode]);

  const visibleGames = useMemo(
    () => filteredGames.slice(0, renderCount),
    [filteredGames, renderCount],
  );

  const placeholder = loaded
    ? pcGamesOnly
      ? `search through ${pcGamesCount} pc games... :D`
      : cloudGamesOnly
        ? `search through ${cloudGamesCount} cloud games... :D`
        : `search through ${allGames.length} games... :D`
    : "fetching games...";

  if (!visible) return null;

  return (
    <section
      id="games-page"
      class={`games-page${visible ? " is-visible" : ""}${active ? " is-active" : ""}`}
      aria-hidden={!visible}
    >
      <div class="games-topbar">
        <button
          type="button"
          id="favorites-filter-btn"
          class={`games-filter-pill${favoritesOnly ? " active" : ""}`}
          aria-pressed={favoritesOnly}
          title={
            favoritesOnly
              ? "Showing favorites only (click to show all games)"
              : "Show your favorited games (star any game in the top bar while playing!)"
          }
          onClick={() => {
            setFavoritesOnly((prev) => {
              const next = !prev;
              if (next) {
                setPcGamesOnly(false);
                setCloudGamesOnly(false);
              }
              return next;
            });
          }}
        >
          <i class="fa-solid fa-star" style={{ color: favoritesOnly ? "inherit" : "#facc15" }}></i>
          <span>favorites</span>
          {favoriteGameEntries.length > 0 && (
            <span class="games-filter-count">{favoriteGameEntries.length}</span>
          )}
        </button>
        {(cloudGamesCount > 0 || cloudGamesOnly) && (
          <button
            type="button"
            class={`games-filter-pill${cloudGamesOnly ? " active" : ""}`}
            aria-pressed={cloudGamesOnly}
            title={
              cloudGamesOnly
                ? "Showing cloud games only (click to show all games)"
                : "Filter to EasyFun.gg cloud games"
            }
            onClick={() => {
              setCloudGamesOnly((prev) => {
                const next = !prev;
                if (next) {
                  setPcGamesOnly(false);
                  setFavoritesOnly(false);
                }
                return next;
              });
            }}
          >
            <i class="fa-solid fa-cloud"></i>
            <span>cloud</span>
            {cloudGamesCount > 0 && (
              <span class="games-filter-count">{cloudGamesCount}</span>
            )}
          </button>
        )}
        <div class="search-bar games-search-bar" ref={searchBarRef}>
          <div class="light"></div>
          <div class="light-border"></div>
          <div class="light-inset-bg"></div>
          <i class="fa-solid fa-magnifying-glass games-search-icon"></i>
          <input
            type="text"
            id="gameSearchInput"
            ref={searchInputRef}
            placeholder={placeholder}
            autocomplete="off"
            value={query}
            onInput={(e) => setQuery(e.currentTarget.value)}
            style={{ paddingRight: "112px" }}
          />
          <button
            type="button"
            title="CloudPlay — Join or Host a 2-Player Co-op Party (WASD + Arrow Keys)"
            onClick={() => {
              document.dispatchEvent(
                new CustomEvent("toggleGameSpaceModal", {
                  detail: { tab: "cloudplay" },
                }),
              );
            }}
            style={{
              position: "absolute",
              right: "10px",
              top: "50%",
              transform: "translateY(-50%)",
              zIndex: 5,
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              padding: "6px 11px",
              borderRadius: "16px",
              backgroundColor: "var(--bg-surface-5)",
              border: "1px solid var(--bg-surface-10)",
              color: "var(--text-primary)",
              fontSize: "11.5px",
              fontWeight: 500,
              cursor: "pointer",
              textTransform: "lowercase",
            }}
          >
            <i class="fa-solid fa-tower-broadcast" style={{ color: "#4ade80", fontSize: "11px" }}></i>
            <span>cloudplay</span>
          </button>
        </div>
        {(pcGamesCount > 0 || pcGamesOnly) && (
          <button
            type="button"
            class={`games-filter-pill${pcGamesOnly ? " active" : ""}`}
            aria-pressed={pcGamesOnly}
            title={
              pcGamesOnly
                ? "Showing PC games only (click to show all games)"
                : "Filter to PC games (wasm.rip)"
            }
            onClick={() => {
              setPcGamesOnly((prev) => {
                const next = !prev;
                if (next) {
                  setCloudGamesOnly(false);
                  setFavoritesOnly(false);
                }
                return next;
              });
            }}
          >
            <i class="fa-solid fa-desktop"></i>
            <span>pc games</span>
            {loaded && <span class="games-filter-count">{pcGamesCount}</span>}
          </button>
        )}
        {loaded && allGames.length > 0 && (
          <button
            type="button"
            id="spin-wheel-btn"
            class="games-filter-pill"
            title="Spin the Wheel — Launch a random banger & claim +5 daily coins!"
            onClick={openSpinWheelModal}
          >
            <i class="fa-solid fa-dice" style={{ color: "#38bdf8" }}></i>
            <span>spin wheel</span>
          </button>
        )}
      </div>
      <div class="game-grid-container">
        <AdSlot placement="games-top" variant="banner728" />
        {showFavoritesShelf && (
          <div style={{ marginBottom: "20px" }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "0 4px 10px",
                fontSize: "12px",
                color: "var(--color-sublabel)",
                flexWrap: "wrap",
                gap: "6px",
              }}
            >
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                  fontWeight: 700,
                  fontSize: "13px",
                  color: "#fde047",
                }}
              >
                <i class="fa-solid fa-star"></i>
                <span>Favorites ({favoriteGameEntries.length})</span>
              </span>
              <span style={{ fontSize: "11.5px" }}>
                Click the star in the top bar while playing any game to pin or unpin
              </span>
            </div>
            <div class="game-grid" style="display:grid">
              {favoriteGameEntries.map((game) => {
                const normKey = normalizeGameKey(game.name);
                return (
                  <GameCard
                    key={`fav-${game.sourceKey}-${game.gameUrl}`}
                    game={game}
                    isFavorite={true}
                    reviewSummary={reviewSummaries[normKey]}
                    onPlay={handlePlay}
                    onCloudPlay={handleCloudPlayGame}
                    onOpenReviews={handleOpenGameReviews}
                    onUnfavorite={handleUnfavoriteCard}
                  />
                );
              })}
            </div>
            <div
              style={{
                marginTop: "18px",
                padding: "10px 4px 2px",
                borderTop: "1px solid var(--bg-surface-10)",
                fontSize: "12px",
                fontWeight: 600,
                color: "var(--color-sublabel)",
              }}
            >
              All Games ({filteredGames.length})
            </div>
          </div>
        )}
        <div
          class="game-grid"
          style={filteredGames.length ? "display:grid" : "display:none"}
        >
          {!loaded
            ? SKELETON_KEYS.map((key) => <SkeletonCard key={key} />)
            : visibleGames.map((game, idx) => {
                const normKey = normalizeGameKey(game.name);
                return (
                  <>
                    {idx > 0 && idx % 18 === 0 && (
                      <AdSlot
                        key={`games-infeed-${idx}`}
                        placement="games-infeed"
                        variant={idx % 36 === 0 ? "banner728" : "native"}
                      />
                    )}
                    <GameCard
                      key={`${game.sourceKey}-${game.gameUrl}`}
                      game={game}
                      isFavorite={favoriteSet.has(normKey)}
                      reviewSummary={reviewSummaries[normKey]}
                      onPlay={handlePlay}
                      onCloudPlay={handleCloudPlayGame}
                      onOpenReviews={handleOpenGameReviews}
                      onUnfavorite={handleUnfavoriteCard}
                    />
                  </>
                );
              })}
        </div>
        {loaded && renderCount < filteredGames.length && (
          <div
            ref={loadMoreRef}
            style={{
              display: "flex",
              justifyContent: "center",
              padding: "22px 0 12px",
            }}
          >
            <button
              type="button"
              class="studio-tab-btn"
              onClick={() =>
                setRenderCount((c) => Math.min(c + RENDER_BATCH, filteredGames.length))
              }
            >
              load more games ({filteredGames.length - renderCount} left)
            </button>
          </div>
        )}
        {loaded && filteredGames.length === 0 && (
          <p class="no-results">
            {favoritesOnly
              ? "no favorite games yet — open any game and click the ★ star in the top bar!"
              : error || "zero games match were found :("}
          </p>
        )}
        <AdSlot placement="games-bottom" variant="native" />
      </div>

      {wheelOpen && (
        <div
          id="spin-wheel-modal"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 100500,
            backgroundColor: "rgba(5, 8, 16, 0.86)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "16px",
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget && !wheelSpinning) setWheelOpen(false);
          }}
        >
          <div
            style={{
              width: "100%",
              maxWidth: "460px",
              borderRadius: "20px",
              backgroundColor: "rgba(15, 19, 32, 0.98)",
              border: "1px solid rgba(255,255,255,0.14)",
              padding: "22px",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: "16px",
              color: "#f8fafc",
              boxShadow: "0 20px 50px rgba(0,0,0,0.65)",
            }}
          >
            <div style={{ width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "16px", fontWeight: 700 }}>
                <i class="fa-solid fa-dice" style={{ color: "#38bdf8" }}></i>
                <span>spin the wheel</span>
              </div>
              <button
                type="button"
                disabled={wheelSpinning}
                onClick={() => setWheelOpen(false)}
                style={{
                  background: "rgba(255,255,255,0.08)",
                  border: "none",
                  color: "#cbd5e1",
                  width: "30px",
                  height: "30px",
                  borderRadius: "999px",
                  cursor: "pointer",
                }}
              >
                <i class="fa-solid fa-xmark"></i>
              </button>
            </div>

            <div style={{ position: "relative", width: "272px", height: "272px", display: "flex", alignItems: "center", justifyContent: "center" }}>
              {/* Top Pointer */}
              <div
                style={{
                  position: "absolute",
                  top: "-4px",
                  left: "50%",
                  transform: "translateX(-50%)",
                  zIndex: 4,
                  width: 0,
                  height: 0,
                  borderLeft: "10px solid transparent",
                  borderRight: "10px solid transparent",
                  borderTop: "16px solid #facc15",
                  filter: "drop-shadow(0 2px 4px rgba(0,0,0,0.75))",
                }}
              />
              <div
                style={{
                  width: "260px",
                  height: "260px",
                  borderRadius: "50%",
                  transform: `rotate(${wheelRotation}deg)`,
                  transition: wheelSpinning
                    ? `transform ${chromebookMode ? "1.05s" : "3.1s"} cubic-bezier(0.16, 1, 0.3, 1)`
                    : "none",
                  willChange: "transform",
                }}
              >
                <svg viewBox="0 0 280 280" width="260" height="260" style={{ display: "block" }}>
                  <circle
                    cx="140"
                    cy="140"
                    r="136"
                    fill="#141418"
                    stroke="rgba(255,255,255,0.18)"
                    stroke-width="3"
                  />
                  {wheelGames.map((g, idx) => {
                    const count = Math.max(1, wheelGames.length);
                    const sliceDeg = 360 / count;
                    const startDeg = idx * sliceDeg;
                    const endDeg = (idx + 1) * sliceDeg;
                    const midDeg = startDeg + sliceDeg / 2;
                    const fill = WHEEL_COLORS[idx % WHEEL_COLORS.length]!;
                    const labelText = g.name.length > 15 ? `${g.name.slice(0, 14).trim()}…` : g.name;
                    return (
                      <g key={`${g.gameUrl}-${idx}`}>
                        <path
                          d={describeWheelSlicePath(140, 140, 134, startDeg, endDeg)}
                          fill={fill}
                          stroke="rgba(255,255,255,0.1)"
                          stroke-width="1.2"
                        />
                        <text
                          x="140"
                          y="140"
                          fill="#f1f5f9"
                          font-size="9.8"
                          font-weight="600"
                          dominant-baseline="middle"
                          text-anchor="end"
                          transform={`rotate(${midDeg - 90} 140 140) translate(124 0)`}
                        >
                          {labelText}
                        </text>
                      </g>
                    );
                  })}
                  <circle
                    cx="140"
                    cy="140"
                    r="23"
                    fill="#0f172a"
                    stroke="#facc15"
                    stroke-width="2.5"
                  />
                </svg>
              </div>
              <div
                style={{
                  position: "absolute",
                  width: "38px",
                  height: "38px",
                  borderRadius: "50%",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  zIndex: 3,
                  color: "#facc15",
                  fontSize: "14px",
                  pointerEvents: "none",
                }}
              >
                <i class="fa-solid fa-dice-d20"></i>
              </div>
            </div>

            {wheelWinner ? (
              <div
                style={{
                  width: "100%",
                  padding: "12px 14px",
                  borderRadius: "14px",
                  backgroundColor: "rgba(56, 189, 248, 0.12)",
                  border: "1px solid rgba(56, 189, 248, 0.4)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "10px",
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: "11px", color: "#7dd3fc", fontWeight: 700 }}>
                    you rolled:
                  </div>
                  <div style={{ fontSize: "14.5px", fontWeight: 700, color: "#fff", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {wheelWinner.name}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const target = wheelWinner;
                    setWheelOpen(false);
                    void handlePlay(target);
                  }}
                  style={{
                    padding: "8px 16px",
                    borderRadius: "10px",
                    border: "none",
                    backgroundColor: "#38bdf8",
                    color: "#082f49",
                    fontWeight: 700,
                    fontSize: "12.5px",
                    cursor: "pointer",
                    flexShrink: 0,
                  }}
                >
                  play now!
                </button>
              </div>
            ) : (
              <div style={{ fontSize: "12px", color: "#94a3b8", textAlign: "center" }}>
                can't decide what to play? spin 8 random bangers (+5 daily coins on first spin)!
              </div>
            )}

            <div style={{ display: "flex", gap: "10px", width: "100%" }}>
              <button
                type="button"
                disabled={wheelSpinning}
                onClick={openSpinWheelModal}
                style={{
                  flex: 1,
                  padding: "10px",
                  borderRadius: "11px",
                  border: "1px solid rgba(255,255,255,0.14)",
                  backgroundColor: "rgba(255,255,255,0.06)",
                  color: "#e2e8f0",
                  fontSize: "12.5px",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                <i class="fa-solid fa-shuffle" style={{ marginRight: "6px" }}></i>
                reshuffle 8
              </button>
              <button
                type="button"
                id="spin-wheel-go-btn"
                disabled={wheelSpinning}
                onClick={handleSpinWheel}
                style={{
                  flex: 1.4,
                  padding: "10px",
                  borderRadius: "11px",
                  border: "none",
                  background: "linear-gradient(135deg, #f59e0b, #ea580c)",
                  color: "#fff",
                  fontSize: "13px",
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                <i class="fa-solid fa-bolt" style={{ marginRight: "6px" }}></i>
                {wheelSpinning ? "spinning..." : "spin!"}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
