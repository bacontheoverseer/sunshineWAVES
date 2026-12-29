import { useCallback, useEffect, useRef, useState } from "preact/hooks";

export type StreamSection = "movies" | "anime" | "manga";

interface MediaCardItem {
  id: number;
  type?: "movie" | "tv";
  title: string;
  cover: string;
  banner?: string;
  score?: number | null;
  episodes?: number | null;
  year?: string | number | null;
  status?: string;
  genres?: string[];
  description?: string;
}

interface TvSeason {
  season: number;
  name: string;
  episodes: Array<{ episode: number; title: string }>;
}

interface MangaTitle {
  id: number;
  title: string;
  native_title?: string | null;
  cover?: string | null;
  status?: string;
  origin?: string;
  year?: number | null;
  genres?: string[];
  longstrip?: boolean;
  rating?: number | null;
  chapters?: number | null;
  latest_chapter?: number | null;
  play?: string;
  play_latest?: string | null;
  description?: string;
  authors?: string[];
  languages?: string[];
}

interface MangaChapter {
  id: number;
  number: number;
  title?: string | null;
  volume?: number | null;
  pages?: number;
}

interface ContinueReadingItem {
  id: number;
  title: string;
  cover?: string | null;
  chapter: number;
}

const CONTINUE_MANGA_KEY = "cookie_tako_manga_continue_v1";

function loadContinueManga(): ContinueReadingItem[] {
  try {
    const raw = localStorage.getItem(CONTINUE_MANGA_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 12) : [];
  } catch {
    return [];
  }
}

function saveContinueManga(items: ContinueReadingItem[]): void {
  try {
    localStorage.setItem(CONTINUE_MANGA_KEY, JSON.stringify(items.slice(0, 12)));
  } catch {}
}

export default function StreamPage() {
  const [open, setOpen] = useState(false);
  const [section, setSection] = useState<StreamSection>("movies");
  const [takoConfigured, setTakoConfigured] = useState<boolean>(true);
  const [tmdbConfigured, setTmdbConfigured] = useState<boolean>(false);

  // Movies & TV state
  const [videoKind, setVideoKind] = useState<"movie" | "tv">("movie");
  const [movieSort, setMovieSort] = useState<"trending" | "popular" | "top">("trending");
  const [movieQuery, setMovieQuery] = useState("");
  const [moviePage, setMoviePage] = useState(1);
  const [movieItems, setMovieItems] = useState<MediaCardItem[]>([]);
  const [movieHasMore, setMovieHasMore] = useState(false);
  const [movieLoading, setMovieLoading] = useState(false);
  const [movieError, setMovieError] = useState("");

  // Anime state
  const [animeSort, setAnimeSort] = useState<"trending" | "popular" | "top" | "airing">("trending");
  const [animeQuery, setAnimeQuery] = useState("");
  const [animeGenre, setAnimeGenre] = useState("");
  const [animeAudio, setAnimeAudio] = useState<"sub" | "dub">("sub");
  const [animePage, setAnimePage] = useState(1);
  const [animeItems, setAnimeItems] = useState<MediaCardItem[]>([]);
  const [animeHasMore, setAnimeHasMore] = useState(false);
  const [animeLoading, setAnimeLoading] = useState(false);
  const [animeError, setAnimeError] = useState("");

  // Manga state
  const [mangaSort, setMangaSort] = useState<"updated" | "tracked" | "rating" | "added">("updated");
  const [mangaOrigin, setMangaOrigin] = useState<"" | "JP" | "KR" | "CN">("");
  const [mangaGenre, setMangaGenre] = useState("");
  const [mangaGenres, setMangaGenres] = useState<string[]>([]);
  const [mangaQuery, setMangaQuery] = useState("");
  const [mangaPage, setMangaPage] = useState(1);
  const [mangaItems, setMangaItems] = useState<MangaTitle[]>([]);
  const [mangaChapterHits, setMangaChapterHits] = useState<Array<{ title: MangaTitle; chapter: MangaChapter; play: string }>>([]);
  const [mangaHasMore, setMangaHasMore] = useState(false);
  const [mangaLoading, setMangaLoading] = useState(false);
  const [mangaError, setMangaError] = useState("");
  const [continueManga, setContinueManga] = useState<ContinueReadingItem[]>(() => loadContinueManga());

  // Detail / Player state
  const [activePlayer, setActivePlayer] = useState<{
    kind: "movie" | "tv" | "anime" | "manga";
    id: number;
    title: string;
    cover?: string | null;
    src: string;
    season?: number;
    episode?: number;
    episodesTotal?: number | null;
    tvSeasons?: TvSeason[];
    audio?: "sub" | "dub";
    chapter?: number;
  } | null>(null);

  const [mangaDetail, setMangaDetail] = useState<{
    title: MangaTitle;
    chapters: MangaChapter[];
    language: string;
    related: MangaTitle[];
  } | null>(null);
  const [mangaDetailLoading, setMangaDetailLoading] = useState(false);
  const [tvSeasonsLoading, setTvSeasonsLoading] = useState(false);
  const playerFrameRef = useRef<HTMLIFrameElement | null>(null);

  const checkStatus = useCallback(async () => {
    try {
      const r = await fetch("/api/stream/status");
      if (!r.ok) return;
      const d = await r.json();
      setTakoConfigured(Boolean(d?.takoConfigured));
      setTmdbConfigured(Boolean(d?.tmdbConfigured));
    } catch {}
  }, []);

  useEffect(() => {
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<{ section?: StreamSection }>).detail;
      if (detail?.section) setSection(detail.section);
      setActivePlayer(null);
      setMangaDetail(null);
      setOpen(true);
      void checkStatus();
    };
    const onClose = () => setOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && open) {
        if (activePlayer) setActivePlayer(null);
        else if (mangaDetail) setMangaDetail(null);
        else setOpen(false);
      }
    };
    document.addEventListener("openStreamView", onOpen);
    document.addEventListener("closeStreamView", onClose);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("openStreamView", onOpen);
      document.removeEventListener("closeStreamView", onClose);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, activePlayer, mangaDetail, checkStatus]);

  // Listen to Tako postMessage events (episode changes & manga continue reading)
  useEffect(() => {
    if (!open || !activePlayer) return;
    const onMsg = (ev: MessageEvent) => {
      if (ev.source !== playerFrameRef.current?.contentWindow) return;
      const msg = ev.data as { tako?: number; kind?: string; name?: string; data?: Record<string, unknown> } | null;
      if (!msg || msg.tako !== 1 || msg.kind !== "event") return;
      if (msg.name === "episode" && msg.data) {
        const nextSeason = typeof msg.data.season === "number" ? msg.data.season : activePlayer.season;
        const nextEp = typeof msg.data.episode === "number" ? msg.data.episode : activePlayer.episode;
        setActivePlayer((cur) => (cur ? { ...cur, season: nextSeason, episode: nextEp } : cur));
      }
      if (
        activePlayer.kind === "manga" &&
        (msg.name === "ready" || msg.name === "chapter") &&
        typeof msg.data?.chapter === "number"
      ) {
        const ch = msg.data.chapter;
        setContinueManga((prev) => {
          const next: ContinueReadingItem[] = [
            { id: activePlayer.id, title: activePlayer.title, cover: activePlayer.cover, chapter: ch },
            ...prev.filter((p) => p.id !== activePlayer.id),
          ].slice(0, 12);
          saveContinueManga(next);
          return next;
        });
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [open, activePlayer]);

  // Load Movies & TV
  const loadMovies = useCallback(
    async (pageNum: number, append = false) => {
      setMovieLoading(true);
      setMovieError("");
      try {
        const qs = new URLSearchParams({
          type: videoKind,
          sort: movieSort,
          page: String(pageNum),
          ...(movieQuery.trim() ? { q: movieQuery.trim() } : {}),
        });
        const r = await fetch(`/api/stream/movies?${qs.toString()}`);
        const d = await r.json();
        if (!r.ok || !d?.ok) throw new Error(d?.error || "failed to load titles");
        setMovieItems((prev) => (append ? [...prev, ...(d.items || [])] : d.items || []));
        setMovieHasMore(Boolean(d.hasNextPage));
        setMoviePage(pageNum);
      } catch (e) {
        setMovieError((e as Error)?.message || "couldn't load movies & tv right now");
      } finally {
        setMovieLoading(false);
      }
    },
    [videoKind, movieSort, movieQuery],
  );

  // Load Anime
  const loadAnime = useCallback(
    async (pageNum: number, append = false) => {
      setAnimeLoading(true);
      setAnimeError("");
      try {
        const qs = new URLSearchParams({
          sort: animeSort,
          page: String(pageNum),
          ...(animeQuery.trim() ? { q: animeQuery.trim() } : {}),
          ...(animeGenre ? { genre: animeGenre } : {}),
        });
        const r = await fetch(`/api/stream/anime?${qs.toString()}`);
        const d = await r.json();
        if (!r.ok || !d?.ok) throw new Error(d?.error || "failed to load anime");
        setAnimeItems((prev) => (append ? [...prev, ...(d.items || [])] : d.items || []));
        setAnimeHasMore(Boolean(d.hasNextPage));
        setAnimePage(pageNum);
      } catch (e) {
        setAnimeError((e as Error)?.message || "couldn't load anime right now");
      } finally {
        setAnimeLoading(false);
      }
    },
    [animeSort, animeQuery, animeGenre],
  );

  // Load Manga (directly via Tako /stream/manga/* relay)
  const loadManga = useCallback(
    async (pageNum: number, append = false) => {
      setMangaLoading(true);
      setMangaError("");
      try {
        const q = mangaQuery.trim();
        const qs = new URLSearchParams({ page: String(pageNum) });
        if (q) {
          qs.set("q", q);
        } else {
          qs.set("sort", mangaSort);
        }
        if (mangaOrigin && (q || mangaSort !== "added")) qs.set("origin", mangaOrigin);
        if (mangaGenre && (q || mangaSort !== "added")) qs.set("genre", mangaGenre);

        const titlesReq = fetch(`/stream/manga/titles?${qs.toString()}`);
        const chapterReq =
          q && !append && / \S*\d$/.test(q)
            ? fetch(`/stream/manga/chapters?${new URLSearchParams({ q }).toString()}`).catch(() => null)
            : Promise.resolve(null);

        const [tRes, cRes] = await Promise.all([titlesReq, chapterReq]);
        const tData = await tRes.json().catch(() => ({}));
        if (!tRes.ok) {
          throw new Error(tData?.error?.message || `manga list unavailable (${tRes.status})`);
        }
        const list = Array.isArray(tData?.titles) ? (tData.titles as MangaTitle[]) : [];
        setMangaItems((prev) => (append ? [...prev, ...list] : list));
        setMangaHasMore(Boolean(tData?.more));
        setMangaPage(pageNum);

        if (cRes && cRes.ok) {
          const cData = await cRes.json().catch(() => ({}));
          setMangaChapterHits(Array.isArray(cData?.results) ? cData.results : []);
        } else if (!append) {
          setMangaChapterHits([]);
        }
      } catch (e) {
        setMangaError((e as Error)?.message || "couldn't load manga right now");
      } finally {
        setMangaLoading(false);
      }
    },
    [mangaSort, mangaOrigin, mangaGenre, mangaQuery],
  );

  useEffect(() => {
    if (!open || section !== "movies") return;
    const t = window.setTimeout(() => void loadMovies(1, false), movieQuery ? 280 : 0);
    return () => window.clearTimeout(t);
  }, [open, section, loadMovies, movieQuery]);

  useEffect(() => {
    if (!open || section !== "anime") return;
    const t = window.setTimeout(() => void loadAnime(1, false), animeQuery ? 280 : 0);
    return () => window.clearTimeout(t);
  }, [open, section, loadAnime, animeQuery]);

  useEffect(() => {
    if (!open || section !== "manga") return;
    const t = window.setTimeout(() => void loadManga(1, false), mangaQuery ? 280 : 0);
    return () => window.clearTimeout(t);
  }, [open, section, loadManga, mangaQuery]);

  useEffect(() => {
    if (!open || section !== "manga" || mangaGenres.length > 0) return;
    fetch("/stream/manga/genres")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (Array.isArray(d?.genres)) setMangaGenres(d.genres);
      })
      .catch(() => {});
  }, [open, section, mangaGenres.length]);

  const openMovieOrTv = async (item: MediaCardItem) => {
    if (videoKind === "movie") {
      setActivePlayer({
        kind: "movie",
        id: item.id,
        title: item.title,
        cover: item.cover,
        src: `/stream/play/movie/${item.id}?autoplay=true`,
      });
      return;
    }
    setActivePlayer({
      kind: "tv",
      id: item.id,
      title: item.title,
      cover: item.cover,
      season: 1,
      episode: 1,
      tvSeasons: [],
      src: `/stream/play/tv/${item.id}/1/1?autoplay=true`,
    });
    setTvSeasonsLoading(true);
    try {
      const r = await fetch(`/api/stream/tv/${item.id}`);
      if (r.ok) {
        const d = await r.json();
        if (Array.isArray(d?.seasons)) {
          setActivePlayer((cur) =>
            cur && cur.kind === "tv" && cur.id === item.id ? { ...cur, tvSeasons: d.seasons } : cur,
          );
        }
      }
    } catch {}
    finally {
      setTvSeasonsLoading(false);
    }
  };

  const openAnime = (item: MediaCardItem) => {
    setActivePlayer({
      kind: "anime",
      id: item.id,
      title: item.title,
      cover: item.cover,
      episode: 1,
      episodesTotal: item.episodes || 12,
      audio: animeAudio,
      src: `/stream/play/anime/${item.id}/1?audio=${animeAudio}&autoplay=true`,
    });
  };

  const openMangaDetail = async (m: MangaTitle) => {
    setMangaDetailLoading(true);
    setMangaDetail({ title: m, chapters: [], language: "en", related: [] });
    try {
      const [tRes, cRes, rRes] = await Promise.all([
        fetch(`/stream/manga/titles/${m.id}`).catch(() => null),
        fetch(`/stream/manga/titles/${m.id}/chapters`).catch(() => null),
        fetch(`/stream/manga/titles/${m.id}/related`).catch(() => null),
      ]);
      const tData = tRes && tRes.ok ? await tRes.json().catch(() => null) : null;
      const cData = cRes && cRes.ok ? await cRes.json().catch(() => null) : null;
      const rData = rRes && rRes.ok ? await rRes.json().catch(() => null) : null;
      setMangaDetail({
        title: tData?.title || m,
        chapters: Array.isArray(cData?.chapters) ? [...cData.chapters].reverse() : [],
        language: cData?.language || "en",
        related: Array.isArray(rData?.titles) ? rData.titles : [],
      });
    } catch {}
    finally {
      setMangaDetailLoading(false);
    }
  };

  const openMangaReader = (title: { id: number; title: string; cover?: string | null }, playPath: string, chapter?: number) => {
    setActivePlayer({
      kind: "manga",
      id: title.id,
      title: title.title,
      cover: title.cover,
      chapter,
      src: playPath,
    });
  };

  if (!open) return null;

  return (
    <div class="stream-overlay" role="dialog" aria-label="Stream">
      <div class="stream-shell">
        {/* Top Header */}
        <div class="stream-topbar">
          <div class="stream-topbar-left">
            <button
              type="button"
              class="stream-pill-btn"
              onClick={() => {
                if (activePlayer) setActivePlayer(null);
                else if (mangaDetail) setMangaDetail(null);
                else setOpen(false);
              }}
            >
              <i class="fa-solid fa-arrow-left"></i>
              <span>{activePlayer ? "back to browse" : mangaDetail ? "back to manga" : "home"}</span>
            </button>
            <div class="stream-brand">
              <i class="fa-solid fa-clapperboard"></i>
              <span>stream</span>
            </div>
          </div>

          <div class="stream-section-tabs">
            <button
              type="button"
              class={`stream-tab-btn${section === "movies" ? " active" : ""}`}
              onClick={() => {
                setSection("movies");
                setActivePlayer(null);
                setMangaDetail(null);
              }}
            >
              <i class="fa-solid fa-film"></i>
              <span>movies & tv</span>
            </button>
            <button
              type="button"
              class={`stream-tab-btn${section === "anime" ? " active" : ""}`}
              onClick={() => {
                setSection("anime");
                setActivePlayer(null);
                setMangaDetail(null);
              }}
            >
              <i class="fa-solid fa-tv"></i>
              <span>anime</span>
            </button>
            <button
              type="button"
              class={`stream-tab-btn${section === "manga" ? " active" : ""}`}
              onClick={() => {
                setSection("manga");
                setActivePlayer(null);
                setMangaDetail(null);
              }}
            >
              <i class="fa-solid fa-book-open"></i>
              <span>manga</span>
            </button>
          </div>

          <button
            type="button"
            class="stream-close-btn"
            aria-label="Close Stream"
            onClick={() => setOpen(false)}
          >
            <i class="fa-solid fa-xmark"></i>
          </button>
        </div>

        {!takoConfigured && (
          <div class="stream-setup-banner">
            <i class="fa-solid fa-key"></i>
            <span>
              <strong>tako key needed to play:</strong> add your <code>TAKO_KEY</code> in{" "}
              <strong>admin panel → stream</strong> (or <code>.env</code>) to activate video playback & manga.
            </span>
          </div>
        )}

        {/* Main Content Area */}
        <div class="stream-body">
          {activePlayer ? (
            /* ACTIVE TAKO PLAYER / MANGA READER */
            <div class="stream-player-view">
              <div class="stream-player-header">
                <div class="stream-player-title">
                  {activePlayer.title}
                  {activePlayer.kind === "tv" && activePlayer.season && activePlayer.episode
                    ? ` · S${activePlayer.season} E${activePlayer.episode}`
                    : activePlayer.kind === "anime" && activePlayer.episode
                      ? ` · ep ${activePlayer.episode} (${activePlayer.audio || "sub"})`
                      : activePlayer.kind === "manga" && activePlayer.chapter !== undefined
                        ? ` · ch. ${activePlayer.chapter}`
                        : ""}
                </div>
                {activePlayer.kind === "anime" && (
                  <div class="stream-subdub-toggle">
                    {(["sub", "dub"] as const).map((a) => (
                      <button
                        key={a}
                        type="button"
                        class={`stream-mini-pill${activePlayer.audio === a ? " active" : ""}`}
                        onClick={() => {
                          setAnimeAudio(a);
                          setActivePlayer((cur) =>
                            cur
                              ? {
                                  ...cur,
                                  audio: a,
                                  src: `/stream/play/anime/${cur.id}/${cur.episode || 1}?audio=${a}&autoplay=true`,
                                }
                              : cur,
                          );
                        }}
                      >
                        {a}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div class={`stream-frame-wrap${activePlayer.kind === "manga" ? " is-manga" : ""}`}>
                <iframe
                  ref={playerFrameRef}
                  key={activePlayer.src}
                  src={activePlayer.src}
                  title={activePlayer.title}
                  allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
                  allowFullScreen
                />
              </div>

              {/* TV Season & Episode Picker */}
              {activePlayer.kind === "tv" && (
                <div class="stream-ep-panel">
                  <div class="stream-ep-head">
                    <span>seasons & episodes</span>
                    {tvSeasonsLoading && <span class="stream-muted">loading seasons...</span>}
                  </div>
                  {activePlayer.tvSeasons && activePlayer.tvSeasons.length > 0 ? (
                    <>
                      <div class="stream-season-row">
                        {activePlayer.tvSeasons.map((s) => (
                          <button
                            key={s.season}
                            type="button"
                            class={`stream-mini-pill${activePlayer.season === s.season ? " active" : ""}`}
                            onClick={() =>
                              setActivePlayer((cur) =>
                                cur
                                  ? {
                                      ...cur,
                                      season: s.season,
                                      episode: 1,
                                      src: `/stream/play/tv/${cur.id}/${s.season}/1?autoplay=true`,
                                    }
                                  : cur,
                              )
                            }
                          >
                            {s.name}
                          </button>
                        ))}
                      </div>
                      <div class="stream-ep-grid">
                        {(
                          activePlayer.tvSeasons.find((s) => s.season === activePlayer.season)?.episodes || []
                        ).map((ep) => (
                          <button
                            key={ep.episode}
                            type="button"
                            class={`stream-ep-btn${activePlayer.episode === ep.episode ? " active" : ""}`}
                            onClick={() =>
                              setActivePlayer((cur) =>
                                cur
                                  ? {
                                      ...cur,
                                      episode: ep.episode,
                                      src: `/stream/play/tv/${cur.id}/${cur.season || 1}/${ep.episode}?autoplay=true`,
                                    }
                                  : cur,
                              )
                            }
                          >
                            <strong>E{ep.episode}</strong>
                            <span>{ep.title}</span>
                          </button>
                        ))}
                      </div>
                    </>
                  ) : !tvSeasonsLoading ? (
                    <div class="stream-manual-ep">
                      <span>episode switcher:</span>
                      <button
                        type="button"
                        class="stream-mini-pill"
                        onClick={() =>
                          setActivePlayer((cur) => {
                            if (!cur) return cur;
                            const nextEp = Math.max(1, (cur.episode || 1) - 1);
                            return { ...cur, episode: nextEp, src: `/stream/play/tv/${cur.id}/${cur.season || 1}/${nextEp}?autoplay=true` };
                          })
                        }
                      >
                        prev ep
                      </button>
                      <button
                        type="button"
                        class="stream-mini-pill"
                        onClick={() =>
                          setActivePlayer((cur) => {
                            if (!cur) return cur;
                            const nextEp = (cur.episode || 1) + 1;
                            return { ...cur, episode: nextEp, src: `/stream/play/tv/${cur.id}/${cur.season || 1}/${nextEp}?autoplay=true` };
                          })
                        }
                      >
                        next ep
                      </button>
                    </div>
                  ) : null}
                </div>
              )}

              {/* Anime Episode Picker */}
              {activePlayer.kind === "anime" && (
                <div class="stream-ep-panel">
                  <div class="stream-ep-head">
                    <span>episodes</span>
                  </div>
                  <div class="stream-ep-nums">
                    {Array.from(
                      { length: Math.min(100, Math.max(12, activePlayer.episodesTotal || 12)) },
                      (_, i) => i + 1,
                    ).map((epNum) => (
                      <button
                        key={epNum}
                        type="button"
                        class={`stream-ep-num${activePlayer.episode === epNum ? " active" : ""}`}
                        onClick={() =>
                          setActivePlayer((cur) =>
                            cur
                              ? {
                                  ...cur,
                                  episode: epNum,
                                  src: `/stream/play/anime/${cur.id}/${epNum}?audio=${cur.audio || "sub"}&autoplay=true`,
                                }
                              : cur,
                          )
                        }
                      >
                        {epNum}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : section === "movies" ? (
            /* MOVIES & TV CATALOG */
            <div class="stream-catalog">
              <div class="stream-controls">
                <div class="stream-pill-group">
                  <button
                    type="button"
                    class={`stream-mini-pill${videoKind === "movie" ? " active" : ""}`}
                    onClick={() => setVideoKind("movie")}
                  >
                    movies
                  </button>
                  <button
                    type="button"
                    class={`stream-mini-pill${videoKind === "tv" ? " active" : ""}`}
                    onClick={() => setVideoKind("tv")}
                  >
                    tv shows
                  </button>
                </div>

                {tmdbConfigured && !movieQuery.trim() && (
                  <div class="stream-pill-group">
                    {(["trending", "popular", "top"] as const).map((s) => (
                      <button
                        key={s}
                        type="button"
                        class={`stream-mini-pill${movieSort === s ? " active" : ""}`}
                        onClick={() => setMovieSort(s)}
                      >
                        {s === "top" ? "top rated" : s}
                      </button>
                    ))}
                  </div>
                )}

                <div class="stream-search-box">
                  <i class="fa-solid fa-magnifying-glass"></i>
                  <input
                    type="search"
                    placeholder={videoKind === "movie" ? "search movies..." : "search tv shows..."}
                    value={movieQuery}
                    onInput={(e) => setMovieQuery((e.target as HTMLInputElement).value)}
                  />
                </div>
              </div>

              {movieError && <div class="stream-error">{movieError}</div>}

              <div class="stream-grid">
                {movieItems.map((item) => (
                  <button
                    key={`${videoKind}-${item.id}`}
                    type="button"
                    class="stream-card"
                    onClick={() => void openMovieOrTv(item)}
                  >
                    <div class="stream-poster">
                      {item.cover ? (
                        <img src={item.cover} alt={item.title} loading="lazy" decoding="async" />
                      ) : (
                        <div class="stream-poster-fallback">
                          <i class="fa-solid fa-film"></i>
                        </div>
                      )}
                      {item.score ? <span class="stream-score">★ {item.score}</span> : null}
                    </div>
                    <div class="stream-card-meta">
                      <div class="stream-card-title">{item.title}</div>
                      <div class="stream-card-sub">
                        {videoKind === "movie" ? "movie" : "tv"}
                        {item.year ? ` · ${item.year}` : ""}
                      </div>
                    </div>
                  </button>
                ))}
              </div>

              {movieLoading && <div class="stream-muted">loading {videoKind === "movie" ? "movies" : "tv shows"}...</div>}
              {!movieLoading && movieHasMore && (
                <button
                  type="button"
                  class="stream-load-more"
                  onClick={() => void loadMovies(moviePage + 1, true)}
                >
                  load more
                </button>
              )}
            </div>
          ) : section === "anime" ? (
            /* ANIME CATALOG (OFFICIAL ANILIST GRAPHQL) */
            <div class="stream-catalog">
              <div class="stream-controls">
                <div class="stream-pill-group">
                  {(["trending", "popular", "top", "airing"] as const).map((s) => (
                    <button
                      key={s}
                      type="button"
                      class={`stream-mini-pill${animeSort === s ? " active" : ""}`}
                      onClick={() => setAnimeSort(s)}
                    >
                      {s === "top" ? "top rated" : s}
                    </button>
                  ))}
                </div>

                <div class="stream-pill-group">
                  {(["sub", "dub"] as const).map((a) => (
                    <button
                      key={a}
                      type="button"
                      class={`stream-mini-pill${animeAudio === a ? " active" : ""}`}
                      onClick={() => setAnimeAudio(a)}
                    >
                      {a}
                    </button>
                  ))}
                </div>

                <select
                  class="stream-select"
                  value={animeGenre}
                  onChange={(e) => setAnimeGenre((e.target as HTMLSelectElement).value)}
                >
                  <option value="">all genres</option>
                  {["Action", "Adventure", "Comedy", "Drama", "Fantasy", "Horror", "Mystery", "Romance", "Sci-Fi", "Slice of Life", "Sports", "Supernatural"].map((g) => (
                    <option key={g} value={g}>{g.toLowerCase()}</option>
                  ))}
                </select>

                <div class="stream-search-box">
                  <i class="fa-solid fa-magnifying-glass"></i>
                  <input
                    type="search"
                    placeholder="search anime..."
                    value={animeQuery}
                    onInput={(e) => setAnimeQuery((e.target as HTMLInputElement).value)}
                  />
                </div>
              </div>

              {animeError && <div class="stream-error">{animeError}</div>}

              <div class="stream-grid">
                {animeItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    class="stream-card"
                    onClick={() => openAnime(item)}
                  >
                    <div class="stream-poster">
                      {item.cover ? (
                        <img src={item.cover} alt={item.title} loading="lazy" decoding="async" />
                      ) : (
                        <div class="stream-poster-fallback">
                          <i class="fa-solid fa-tv"></i>
                        </div>
                      )}
                      {item.score ? <span class="stream-score">★ {item.score}</span> : null}
                    </div>
                    <div class="stream-card-meta">
                      <div class="stream-card-title">{item.title}</div>
                      <div class="stream-card-sub">
                        {item.episodes ? `${item.episodes} eps` : "anime"}
                        {item.year ? ` · ${item.year}` : ""}
                      </div>
                    </div>
                  </button>
                ))}
              </div>

              {animeLoading && <div class="stream-muted">loading anime...</div>}
              {!animeLoading && animeHasMore && (
                <button
                  type="button"
                  class="stream-load-more"
                  onClick={() => void loadAnime(animePage + 1, true)}
                >
                  load more
                </button>
              )}
            </div>
          ) : mangaDetail ? (
            /* MANGA DETAIL + CHAPTER LIST */
            <div class="stream-manga-detail">
              <div class="stream-manga-hero">
                {mangaDetail.title.cover && (
                  <img
                    src={mangaDetail.title.cover}
                    alt={mangaDetail.title.title}
                    class="stream-manga-hero-cover"
                  />
                )}
                <div class="stream-manga-hero-info">
                  <h2>{mangaDetail.title.title}</h2>
                  <div class="stream-card-sub">
                    {mangaDetail.title.origin || "JP"}
                    {mangaDetail.title.year ? ` · ${mangaDetail.title.year}` : ""}
                    {mangaDetail.title.status ? ` · ${mangaDetail.title.status}` : ""}
                    {mangaDetail.title.rating ? ` · ★ ${mangaDetail.title.rating}` : ""}
                  </div>
                  {mangaDetail.title.description && (
                    <p class="stream-manga-desc">{mangaDetail.title.description}</p>
                  )}
                  <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginTop: "8px" }}>
                    <button
                      type="button"
                      class="stream-pill-btn is-accent"
                      onClick={() =>
                        openMangaReader(
                          mangaDetail.title,
                          mangaDetail.title.play || `/stream/play/manga/${mangaDetail.title.id}`,
                        )
                      }
                    >
                      <i class="fa-solid fa-book-open"></i>
                      <span>start / continue reading</span>
                    </button>
                  </div>
                </div>
              </div>

              <div class="stream-ep-panel">
                <div class="stream-ep-head">
                  <span>chapters ({mangaDetail.chapters.length})</span>
                  {mangaDetailLoading && <span class="stream-muted">loading chapters...</span>}
                </div>
                <div class="stream-ep-grid">
                  {mangaDetail.chapters.map((ch) => (
                    <button
                      key={ch.id}
                      type="button"
                      class="stream-ep-btn"
                      onClick={() =>
                        openMangaReader(
                          mangaDetail.title,
                          `${mangaDetail.title.play || `/stream/play/manga/${mangaDetail.title.id}`}/${ch.number}?lang=${mangaDetail.language}`,
                          ch.number,
                        )
                      }
                    >
                      <strong>Ch. {ch.number}</strong>
                      <span>{ch.title || `${ch.pages || "?"} pages`}</span>
                    </button>
                  ))}
                </div>
              </div>

              {mangaDetail.related.length > 0 && (
                <div class="stream-ep-panel">
                  <div class="stream-ep-head">
                    <span>you may also like</span>
                  </div>
                  <div class="stream-grid">
                    {mangaDetail.related.slice(0, 8).map((rel) => (
                      <button
                        key={rel.id}
                        type="button"
                        class="stream-card"
                        onClick={() => void openMangaDetail(rel)}
                      >
                        <div class="stream-poster">
                          {rel.cover ? (
                            <img src={rel.cover} alt={rel.title} loading="lazy" decoding="async" />
                          ) : (
                            <div class="stream-poster-fallback">
                              <i class="fa-solid fa-book-open"></i>
                            </div>
                          )}
                        </div>
                        <div class="stream-card-meta">
                          <div class="stream-card-title">{rel.title}</div>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* MANGA CATALOG (OFFICIAL TAKO /stream/manga/* API) */
            <div class="stream-catalog">
              <div class="stream-controls">
                <div class="stream-pill-group">
                  {(["updated", "tracked", "rating", "added"] as const).map((s) => (
                    <button
                      key={s}
                      type="button"
                      class={`stream-mini-pill${mangaSort === s ? " active" : ""}`}
                      onClick={() => setMangaSort(s)}
                    >
                      {s === "updated" ? "latest" : s === "tracked" ? "popular" : s === "rating" ? "top rated" : "newest"}
                    </button>
                  ))}
                </div>

                <div class="stream-pill-group">
                  {([
                    ["", "all"],
                    ["JP", "manga"],
                    ["KR", "manhwa"],
                    ["CN", "manhua"],
                  ] as const).map(([code, label]) => (
                    <button
                      key={label}
                      type="button"
                      class={`stream-mini-pill${mangaOrigin === code ? " active" : ""}`}
                      onClick={() => setMangaOrigin(code)}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {mangaGenres.length > 0 && (
                  <select
                    class="stream-select"
                    value={mangaGenre}
                    onChange={(e) => setMangaGenre((e.target as HTMLSelectElement).value)}
                  >
                    <option value="">all genres</option>
                    {mangaGenres.map((g) => (
                      <option key={g} value={g}>{g.toLowerCase()}</option>
                    ))}
                  </select>
                )}

                <div class="stream-search-box">
                  <i class="fa-solid fa-magnifying-glass"></i>
                  <input
                    type="search"
                    placeholder="search manga or 'one piece 1100'..."
                    value={mangaQuery}
                    onInput={(e) => setMangaQuery((e.target as HTMLInputElement).value)}
                  />
                </div>
              </div>

              {continueManga.length > 0 && !mangaQuery.trim() && (
                <div class="stream-continue-section">
                  <div class="stream-ep-head">
                    <span>continue reading</span>
                  </div>
                  <div class="stream-continue-row">
                    {continueManga.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        class="stream-continue-card"
                        onClick={() => openMangaReader(c, `/stream/play/manga/${c.id}`, c.chapter)}
                      >
                        {c.cover && <img src={c.cover} alt={c.title} />}
                        <div>
                          <div class="stream-card-title">{c.title}</div>
                          <div class="stream-card-sub">ch. {c.chapter}</div>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {mangaChapterHits.length > 0 && (
                <div class="stream-continue-section">
                  <div class="stream-ep-head">
                    <span>direct chapter matches</span>
                  </div>
                  <div class="stream-continue-row">
                    {mangaChapterHits.map((hit) => (
                      <button
                        key={`${hit.title.id}-${hit.chapter.id}`}
                        type="button"
                        class="stream-continue-card"
                        onClick={() => openMangaReader(hit.title, hit.play, hit.chapter.number)}
                      >
                        {hit.title.cover && <img src={hit.title.cover} alt={hit.title.title} />}
                        <div>
                          <div class="stream-card-title">{hit.title.title}</div>
                          <div class="stream-card-sub">chapter {hit.chapter.number}</div>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {mangaError && <div class="stream-error">{mangaError}</div>}

              <div class="stream-grid">
                {mangaItems.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    class="stream-card"
                    onClick={() => void openMangaDetail(m)}
                  >
                    <div class="stream-poster">
                      {m.cover ? (
                        <img src={m.cover} alt={m.title} loading="lazy" decoding="async" />
                      ) : (
                        <div class="stream-poster-fallback">
                          <i class="fa-solid fa-book-open"></i>
                        </div>
                      )}
                      {m.rating ? <span class="stream-score">★ {m.rating}</span> : null}
                    </div>
                    <div class="stream-card-meta">
                      <div class="stream-card-title">{m.title}</div>
                      <div class="stream-card-sub">
                        {m.latest_chapter != null ? `ch. ${m.latest_chapter}` : m.origin || "manga"}
                        {m.year ? ` · ${m.year}` : ""}
                      </div>
                    </div>
                  </button>
                ))}
              </div>

              {mangaLoading && <div class="stream-muted">loading manga...</div>}
              {!mangaLoading && mangaHasMore && (
                <button
                  type="button"
                  class="stream-load-more"
                  onClick={() => void loadManga(mangaPage + 1, true)}
                >
                  load more
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
