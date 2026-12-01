import { useState, useEffect, useRef, useCallback, useMemo } from "preact/hooks";
import { memo } from "preact/compat";
import { fetchGameData, resetGameCache, getGameDisplayLabel, type GameEntry } from "../features/games.ts";
import { getCachedLuminImageUrl, resolveLuminImageUrl } from "../features/luminSdk.ts";
import { showHomeView } from "../state/store.ts";
import { attachSearchLight } from "../core/searchLight.ts";
import { useChromebookMode } from "../core/chromebookMode.ts";
import { addCookieCoins } from "../core/cookieCoins.ts";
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
  "#f59e0b",
  "#3b82f6",
  "#10b981",
  "#ec4899",
  "#8b5cf6",
  "#06b6d4",
  "#ef4444",
  "#84cc16",
];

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
  const [resolvedCover, setResolvedCover] = useState<string>(() =>
    isLuminCover ? (getCachedLuminImageUrl(luminToken) ?? "") : game.coverUrl,
  );
  const [loaded, setLoaded] = useState(false);
  const [errored, setErrored] = useState(false);

  useEffect(() => {
    setLoaded(false);
    setErrored(false);
    if (!isLuminCover) {
      setResolvedCover(game.coverUrl);
      return;
    }
    const cached = getCachedLuminImageUrl(luminToken);
    if (cached) {
      setResolvedCover(cached);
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
  }, [game.coverUrl, isLuminCover, luminToken]);

  return (
    <article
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
        {resolvedCover && !errored && (
          <img
            loading="lazy"
            decoding="async"
            src={resolvedCover}
            onLoad={() => setLoaded(true)}
            onError={() => { setLoaded(true); setErrored(true); }}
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

  const searchBarRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const scrollTargetRef = useRef<HTMLElement | Window | null>(null);
  const savedScrollRef = useRef(0);
  const fadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadGames = useCallback(() => {
    setError(null);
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
      if (game.isExternal) {
        window.open(game.gameUrl, "_blank");
      } else if ((window as any).sunshineApp?.handleSearch) {
        hide();
        (window as any).sunshineApp.handleSearch(game.gameUrl, game.name, getPlayIconUrl(game.coverUrl));
      }
    },
    [hide],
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

  const filteredGames = useMemo(() => {
    const baseList = favoritesOnly
      ? favoriteGameEntries
      : pcGamesOnly
      ? allGames.filter((g) => g.sourceKey === "wasm.rip")
      : cloudGamesOnly
        ? allGames.filter((g) => g.sourceKey === "easyfun")
        : allGames;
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
    // Pin favorited games right at the top of the list in user's favorite order!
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
        {loaded && favoriteGameEntries.length > 0 && !query && !pcGamesOnly && !cloudGamesOnly && !favoritesOnly && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "0 4px 8px",
              fontSize: "12px",
              color: "var(--color-sublabel)",
            }}
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontWeight: 600, color: "#fde047" }}>
              <i class="fa-solid fa-star"></i>
              <span>your favorites ({favoriteGameEntries.length}) pinned at the top</span>
            </span>
            <span>click ★ in the top bar while playing any game to pin/unpin</span>
          </div>
        )}
        <div
          class="game-grid"
          style={filteredGames.length ? "display:grid" : "display:none"}
        >
          {!loaded
            ? SKELETON_KEYS.map((key) => <SkeletonCard key={key} />)
            : visibleGames.map((game) => {
                const normKey = normalizeGameKey(game.name);
                return (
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

            <div style={{ position: "relative", width: "260px", height: "260px", display: "flex", alignItems: "center", justifyContent: "center" }}>
              {/* Top Pointer */}
              <div
                style={{
                  position: "absolute",
                  top: "-8px",
                  left: "50%",
                  transform: "translateX(-50%)",
                  zIndex: 4,
                  width: 0,
                  height: 0,
                  borderLeft: "11px solid transparent",
                  borderRight: "11px solid transparent",
                  borderTop: "18px solid #facc15",
                  filter: "drop-shadow(0 2px 4px rgba(0,0,0,0.7))",
                }}
              />
              <div
                style={{
                  width: "248px",
                  height: "248px",
                  borderRadius: "50%",
                  border: "4px solid rgba(255,255,255,0.22)",
                  position: "relative",
                  overflow: "hidden",
                  transform: `rotate(${wheelRotation}deg)`,
                  transition: wheelSpinning
                    ? `transform ${chromebookMode ? "1.05s" : "3.1s"} cubic-bezier(0.16, 1, 0.3, 1)`
                    : "none",
                  background: `conic-gradient(${wheelGames
                    .map((_, idx) => {
                      const deg = 360 / Math.max(1, wheelGames.length);
                      const c = WHEEL_COLORS[idx % WHEEL_COLORS.length];
                      return `${c} ${idx * deg}deg ${(idx + 1) * deg}deg`;
                    })
                    .join(", ")})`,
                }}
              >
                {wheelGames.map((g, idx) => {
                  const sliceDeg = 360 / Math.max(1, wheelGames.length);
                  const midAngle = idx * sliceDeg + sliceDeg / 2;
                  return (
                    <div
                      key={`${g.gameUrl}-${idx}`}
                      style={{
                        position: "absolute",
                        top: "50%",
                        left: "50%",
                        width: "110px",
                        transformOrigin: "0% 50%",
                        transform: `rotate(${midAngle - 90}deg) translateX(18px)`,
                        fontSize: "10px",
                        fontWeight: 700,
                        color: "#fff",
                        textShadow: "0 1px 3px rgba(0,0,0,0.85)",
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        pointerEvents: "none",
                      }}
                    >
                      {g.name}
                    </div>
                  );
                })}
              </div>
              <div
                style={{
                  position: "absolute",
                  width: "42px",
                  height: "42px",
                  borderRadius: "50%",
                  backgroundColor: "#0f172a",
                  border: "3px solid #facc15",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  zIndex: 3,
                  color: "#facc15",
                }}
              >
                <i class="fa-solid fa-cookie-bite"></i>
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
