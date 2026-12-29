import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import MusicStreamView from "./MusicStreamView.tsx";

export type StreamSection = "movies" | "anime" | "manga" | "music";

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

interface GroupedMediaItem {
  key: string;
  displayTitle: string;
  primary: MediaCardItem;
  variants: Array<{ item: MediaCardItem; label: string }>;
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

interface GroupedMangaItem {
  key: string;
  displayTitle: string;
  primary: MangaTitle;
  editions: Array<{ item: MangaTitle; label: string }>;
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
    return Array.isArray(parsed) ? parsed.slice(0, 10) : [];
  } catch {
    return [];
  }
}

function saveContinueManga(items: ContinueReadingItem[]): void {
  try {
    localStorage.setItem(CONTINUE_MANGA_KEY, JSON.stringify(items.slice(0, 10)));
  } catch {}
}

// Normalize anime / TV season titles into a single franchise name
function extractSeriesBaseAndLabel(rawTitle: string): { baseTitle: string; key: string; variantLabel: string } {
  const original = String(rawTitle || "").trim();
  let base = original;
  let variantLabel = "Season 1";

  const seasonMatch = base.match(
    /(?:[:\-–—]?\s*(?:final\s+season|season\s+\d+(?:\s+part\s+\d+)?|\d+(?:st|nd|rd|th)\s+season|part\s+\d+|cour\s+\d+|s\d+|(?:ii|iii|iv|v)\b(?:\s+part\s+\d+)?))\s*$/i,
  );
  if (seasonMatch) {
    variantLabel = seasonMatch[0].replace(/^[:\-–—\s]+/, "").trim();
    base = base.slice(0, seasonMatch.index).trim();
  }
  base = base
    .replace(/\s*\((?:tv|uncensored|sub|dub|complete|re-?air)\)\s*$/i, "")
    .replace(/[:\-–—\s]+$/, "")
    .trim();

  if (!base) base = original;
  const key = base.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() || original.toLowerCase();
  return { baseTitle: base, key, variantLabel };
}

function groupMediaBySeries(items: MediaCardItem[], shouldGroup: boolean): GroupedMediaItem[] {
  if (!shouldGroup) {
    return items.map((item) => ({
      key: String(item.id),
      displayTitle: item.title,
      primary: item,
      variants: [{ item, label: "Main" }],
    }));
  }
  const map = new Map<string, GroupedMediaItem>();
  for (const item of items) {
    const { baseTitle, key, variantLabel } = extractSeriesBaseAndLabel(item.title);
    const existing = map.get(key);
    if (!existing) {
      map.set(key, {
        key,
        displayTitle: baseTitle,
        primary: item,
        variants: [{ item, label: variantLabel }],
      });
    } else {
      if (!existing.variants.some((v) => v.item.id === item.id)) {
        existing.variants.push({ item, label: variantLabel });
        // Prefer the base/earliest season as the cover card
        const curYear = Number(existing.primary.year) || 9999;
        const nextYear = Number(item.year) || 9999;
        if (nextYear < curYear || item.title.length < existing.primary.title.length) {
          existing.primary = item;
        }
      }
    }
  }
  return Array.from(map.values());
}

// Normalize manga variant editions (Full Color, Official Colored, Digital Colored, Chapter X) into 1 title card
function extractMangaBaseAndEdition(rawTitle: string): {
  baseTitle: string;
  key: string;
  editionLabel: string;
  isVariant: boolean;
} {
  const original = String(rawTitle || "").trim();
  let base = original;
  let editionLabel = "Standard";
  let isVariant = false;

  const editionRe =
    /(?:\s*[\(\[\-–—]?\s*(?:digital\s+colored(?:\s+comics)?|official\s+colored?|full\s+colou?r(?:ed)?(?:\s+edition)?|fan\s+colou?r(?:ed)?|colou?r(?:ed)?\s+edition|colou?red|webtoon\s+ver\.?|official|uncensored|colored\s+comics|ch(?:apter|\.)?\s*\d+(?:\.\d+)?)\s*[\)\]]?)+$/i;

  const m = base.match(editionRe);
  if (m) {
    const cleaned = m[0].replace(/^[\s\(\[\-–—]+|[\s\)\]]+$/g, "").trim();
    if (cleaned) {
      editionLabel = cleaned.toLowerCase().includes("col") ? "Full Color" : cleaned;
      isVariant = true;
    }
    base = base.slice(0, m.index).replace(/[:\-–—\s]+$/, "").trim();
  }

  // Also strip mid-string "(Colored)" / "[Full Color]" tags
  const inlineColorRe = /\s*[\(\[](?:full\s+colou?r(?:ed)?|official\s+colou?r(?:ed)?|digital\s+colou?r(?:ed)?(?:\s+comics)?|fan\s+colou?r(?:ed)?|colou?red)[\)\]]/gi;
  if (inlineColorRe.test(base)) {
    base = base.replace(inlineColorRe, "").replace(/\s{2,}/g, " ").trim();
    editionLabel = "Full Color";
    isVariant = true;
  }

  if (!base) base = original;
  const key = base.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() || original.toLowerCase();
  return { baseTitle: base, key, editionLabel, isVariant };
}

function groupMangaTitles(items: MangaTitle[]): GroupedMangaItem[] {
  const map = new Map<string, GroupedMangaItem>();
  for (const item of items) {
    const { baseTitle, key, editionLabel, isVariant } = extractMangaBaseAndEdition(item.title);
    const existing = map.get(key);
    if (!existing) {
      map.set(key, {
        key,
        displayTitle: baseTitle,
        primary: item,
        editions: [{ item, label: editionLabel }],
      });
    } else if (!existing.editions.some((e) => e.item.id === item.id)) {
      const label = existing.editions.some((e) => e.label === editionLabel)
        ? `${editionLabel} (${item.chapters || "?"} ch)`
        : editionLabel;
      existing.editions.push({ item, label });
      // Prefer the standard (non-colored) edition or the one with the most chapters as primary
      const curIsVariant = extractMangaBaseAndEdition(existing.primary.title).isVariant;
      const curCh = Number(existing.primary.chapters || existing.primary.latest_chapter || 0);
      const nextCh = Number(item.chapters || item.latest_chapter || 0);
      if ((curIsVariant && !isVariant) || (curIsVariant === isVariant && nextCh > curCh)) {
        existing.primary = item;
      }
    }
  }
  return Array.from(map.values());
}

export default function StreamPage() {
  const [open, setOpen] = useState(false);
  const [section, setSection] = useState<StreamSection>("movies");
  const [musicMounted, setMusicMounted] = useState(false);
  const [takoConfigured, setTakoConfigured] = useState<boolean>(true);
  const [disclaimerDismissed, setDisclaimerDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem("cookie_stream_disclaimer_dismissed_v1") === "1";
    } catch {
      return false;
    }
  });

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

  // Active Player / Reader state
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
    animeSeasons?: Array<{ item: MediaCardItem; label: string }>;
    audio?: "sub" | "dub";
    chapter?: number;
  } | null>(null);

  // Manga Detail state (with edition switcher!)
  const [mangaDetail, setMangaDetail] = useState<{
    displayTitle: string;
    title: MangaTitle;
    editions: Array<{ item: MangaTitle; label: string }>;
    chapters: MangaChapter[];
    language: string;
    related: MangaTitle[];
  } | null>(null);
  const [mangaDetailLoading, setMangaDetailLoading] = useState(false);
  const [tvSeasonsLoading, setTvSeasonsLoading] = useState(false);
  const playerFrameRef = useRef<HTMLIFrameElement | null>(null);

  const groupedMovies = useMemo(
    () => groupMediaBySeries(movieItems, videoKind === "tv"),
    [movieItems, videoKind],
  );
  const groupedAnime = useMemo(() => groupMediaBySeries(animeItems, true), [animeItems]);
  const groupedManga = useMemo(() => groupMangaTitles(mangaItems), [mangaItems]);

  const checkStatus = useCallback(async () => {
    try {
      const r = await fetch("/api/stream/status");
      if (!r.ok) return;
      const d = await r.json();
      setTakoConfigured(Boolean(d?.takoConfigured));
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
          ].slice(0, 10);
          saveContinueManga(next);
          return next;
        });
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [open, activePlayer]);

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

  const loadManga = useCallback(
    async (pageNum: number, append = false) => {
      setMangaLoading(true);
      setMangaError("");
      try {
        const q = mangaQuery.trim();
        const qs = new URLSearchParams({ page: String(pageNum) });
        if (q) qs.set("q", q);
        else qs.set("sort", mangaSort);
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

  const openMovieOrTv = async (group: GroupedMediaItem) => {
    const item = group.primary;
    if (videoKind === "movie") {
      setActivePlayer({
        kind: "movie",
        id: item.id,
        title: group.displayTitle,
        cover: item.cover,
        src: `/stream/play/movie/${item.id}?autoplay=true`,
      });
      return;
    }
    setActivePlayer({
      kind: "tv",
      id: item.id,
      title: group.displayTitle,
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

  const openAnime = (group: GroupedMediaItem) => {
    const item = group.primary;
    setActivePlayer({
      kind: "anime",
      id: item.id,
      title: group.displayTitle,
      cover: item.cover,
      episode: 1,
      episodesTotal: item.episodes || 12,
      animeSeasons: group.variants,
      audio: animeAudio,
      src: `/stream/play/anime/${item.id}/1?audio=${animeAudio}&autoplay=true`,
    });
  };

  const loadMangaEditionDetail = async (
    m: MangaTitle,
    displayTitle: string,
    editions: Array<{ item: MangaTitle; label: string }>,
  ) => {
    setMangaDetailLoading(true);
    setMangaDetail({ displayTitle, title: m, editions, chapters: [], language: "en", related: [] });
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
        displayTitle,
        title: tData?.title || m,
        editions,
        chapters: Array.isArray(cData?.chapters) ? [...cData.chapters].reverse() : [],
        language: cData?.language || "en",
        related: Array.isArray(rData?.titles) ? rData.titles : [],
      });
    } catch {}
    finally {
      setMangaDetailLoading(false);
    }
  };

  const openMangaGroup = (group: GroupedMangaItem) => {
    void loadMangaEditionDetail(group.primary, group.displayTitle, group.editions);
  };

  const openMangaReader = (
    title: { id: number; title: string; cover?: string | null },
    playPath: string,
    chapter?: number,
  ) => {
    setActivePlayer({
      kind: "manga",
      id: title.id,
      title: title.title,
      cover: title.cover,
      chapter,
      src: playPath,
    });
  };

  useEffect(() => {
    if (open && section === "music" && !musicMounted) {
      setMusicMounted(true);
    }
  }, [open, section, musicMounted]);

  if (!open && !musicMounted) return null;

  return (
    <div
      class="stream-overlay"
      role="dialog"
      aria-label="Stream"
      style={!open ? { display: "none" } : undefined}
    >
      <div class="stream-shell">
        {/* Clean Minimal Top Bar */}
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
              <span>{activePlayer ? "back" : mangaDetail ? "manga" : "home"}</span>
            </button>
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
            <button
              type="button"
              class={`stream-tab-btn${section === "music" ? " active" : ""}`}
              onClick={() => {
                setSection("music");
                setActivePlayer(null);
                setMangaDetail(null);
              }}
            >
              <i class="fa-solid fa-music"></i>
              <span>music</span>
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

        {!disclaimerDismissed && (
          <div class="stream-disclaimer-banner" role="note">
            <i class="fa-solid fa-circle-info"></i>
            <span>
              Operation Cookie does not host any streaming media. By accessing this media, you assume full responsibility.
            </span>
            <button
              type="button"
              class="stream-disclaimer-close"
              aria-label="Understand and dismiss disclaimer"
              title="Understand and dismiss"
              onClick={() => {
                setDisclaimerDismissed(true);
                try {
                  localStorage.setItem("cookie_stream_disclaimer_dismissed_v1", "1");
                } catch {}
              }}
            >
              <i class="fa-solid fa-xmark"></i>
            </button>
          </div>
        )}

        {!takoConfigured && section !== "music" && (
          <div class="stream-setup-banner">
            <i class="fa-solid fa-key"></i>
            <span>
              <strong>tako key needed to play:</strong> paste your <code>TAKO_KEY</code> in{" "}
              <strong>admin panel → stream (tako)</strong>.
            </span>
          </div>
        )}

        <div class="stream-body">
          {musicMounted && (
            <div style={{ display: section === "music" ? "block" : "none" }}>
              <MusicStreamView />
            </div>
          )}
          {section === "music" ? null : activePlayer ? (
            /* CINEMA PLAYER / MANGA READER */
            <div class="stream-player-view">
              <div class="stream-player-header">
                <div class="stream-player-title">
                  {activePlayer.title}
                  {activePlayer.kind === "tv" && activePlayer.season && activePlayer.episode
                    ? ` · S${activePlayer.season} E${activePlayer.episode}`
                    : activePlayer.kind === "anime" && activePlayer.episode
                      ? ` · ep ${activePlayer.episode}`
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

              {/* TV Seasons & Episodes */}
              {activePlayer.kind === "tv" && (
                <div class="stream-ep-panel">
                  <div class="stream-ep-head">
                    <span>episodes</span>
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
                        ← prev episode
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
                        next episode →
                      </button>
                    </div>
                  ) : null}
                </div>
              )}

              {/* Anime Season + Episode Picker */}
              {activePlayer.kind === "anime" && (
                <div class="stream-ep-panel">
                  {activePlayer.animeSeasons && activePlayer.animeSeasons.length > 1 && (
                    <div class="stream-season-row">
                      {activePlayer.animeSeasons.map((s) => (
                        <button
                          key={s.item.id}
                          type="button"
                          class={`stream-mini-pill${activePlayer.id === s.item.id ? " active" : ""}`}
                          onClick={() =>
                            setActivePlayer((cur) =>
                              cur
                                ? {
                                    ...cur,
                                    id: s.item.id,
                                    episode: 1,
                                    episodesTotal: s.item.episodes || 12,
                                    src: `/stream/play/anime/${s.item.id}/1?audio=${cur.audio || "sub"}&autoplay=true`,
                                  }
                                : cur,
                            )
                          }
                        >
                          {s.label}
                        </button>
                      ))}
                    </div>
                  )}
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
              <div class="stream-toolbar">
                <div class="stream-toolbar-left">
                  <div class="stream-seg">
                    <button
                      type="button"
                      class={`stream-seg-btn${videoKind === "movie" ? " active" : ""}`}
                      onClick={() => setVideoKind("movie")}
                    >
                      movies
                    </button>
                    <button
                      type="button"
                      class={`stream-seg-btn${videoKind === "tv" ? " active" : ""}`}
                      onClick={() => setVideoKind("tv")}
                    >
                      tv shows
                    </button>
                  </div>

                  {!movieQuery.trim() && (
                    <select
                      class="stream-select"
                      value={movieSort}
                      onChange={(e) => setMovieSort((e.target as HTMLSelectElement).value as "trending" | "popular" | "top")}
                    >
                      <option value="trending">trending</option>
                      <option value="popular">popular</option>
                      <option value="top">top rated</option>
                    </select>
                  )}
                </div>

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
                {groupedMovies.map((g) => (
                  <button
                    key={`${videoKind}-${g.key}`}
                    type="button"
                    class="stream-card"
                    onClick={() => void openMovieOrTv(g)}
                  >
                    <div class="stream-poster">
                      {g.primary.cover ? (
                        <img src={g.primary.cover} alt={g.displayTitle} loading="lazy" decoding="async" />
                      ) : (
                        <div class="stream-poster-fallback">
                          <i class="fa-solid fa-film"></i>
                        </div>
                      )}
                      {g.primary.score ? <span class="stream-score">★ {g.primary.score}</span> : null}
                      <div class="stream-poster-hover">
                        <i class="fa-solid fa-play"></i>
                      </div>
                    </div>
                    <div class="stream-card-meta">
                      <div class="stream-card-title">{g.displayTitle}</div>
                      <div class="stream-card-sub">
                        {g.primary.year || (videoKind === "movie" ? "movie" : "series")}
                        {g.variants.length > 1 ? ` · ${g.variants.length} seasons` : ""}
                      </div>
                    </div>
                  </button>
                ))}
              </div>

              {movieLoading && <div class="stream-muted">loading...</div>}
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
            /* ANIME CATALOG */
            <div class="stream-catalog">
              <div class="stream-toolbar">
                <div class="stream-toolbar-left">
                  <div class="stream-seg">
                    {(["sub", "dub"] as const).map((a) => (
                      <button
                        key={a}
                        type="button"
                        class={`stream-seg-btn${animeAudio === a ? " active" : ""}`}
                        onClick={() => setAnimeAudio(a)}
                      >
                        {a}
                      </button>
                    ))}
                  </div>

                  {!animeQuery.trim() && (
                    <select
                      class="stream-select"
                      value={animeSort}
                      onChange={(e) => setAnimeSort((e.target as HTMLSelectElement).value as "trending" | "popular" | "top" | "airing")}
                    >
                      <option value="trending">trending</option>
                      <option value="popular">popular</option>
                      <option value="top">top rated</option>
                      <option value="airing">airing now</option>
                    </select>
                  )}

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
                </div>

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
                {groupedAnime.map((g) => (
                  <button
                    key={g.key}
                    type="button"
                    class="stream-card"
                    onClick={() => openAnime(g)}
                  >
                    <div class="stream-poster">
                      {g.primary.cover ? (
                        <img src={g.primary.cover} alt={g.displayTitle} loading="lazy" decoding="async" />
                      ) : (
                        <div class="stream-poster-fallback">
                          <i class="fa-solid fa-tv"></i>
                        </div>
                      )}
                      {g.primary.score ? <span class="stream-score">★ {g.primary.score}</span> : null}
                      <div class="stream-poster-hover">
                        <i class="fa-solid fa-play"></i>
                      </div>
                    </div>
                    <div class="stream-card-meta">
                      <div class="stream-card-title">{g.displayTitle}</div>
                      <div class="stream-card-sub">
                        {g.variants.length > 1
                          ? `${g.variants.length} seasons`
                          : g.primary.episodes
                            ? `${g.primary.episodes} eps`
                            : "anime"}
                        {g.primary.year ? ` · ${g.primary.year}` : ""}
                      </div>
                    </div>
                  </button>
                ))}
              </div>

              {animeLoading && <div class="stream-muted">loading...</div>}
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
            /* MANGA DETAIL + EDITION SWITCHER + CHAPTERS */
            <div class="stream-manga-detail">
              <div class="stream-manga-hero">
                {mangaDetail.title.cover && (
                  <img
                    src={mangaDetail.title.cover}
                    alt={mangaDetail.displayTitle}
                    class="stream-manga-hero-cover"
                  />
                )}
                <div class="stream-manga-hero-info">
                  <h2>{mangaDetail.displayTitle}</h2>
                  <div class="stream-card-sub">
                    {mangaDetail.title.origin || "JP"}
                    {mangaDetail.title.year ? ` · ${mangaDetail.title.year}` : ""}
                    {mangaDetail.title.status ? ` · ${mangaDetail.title.status}` : ""}
                    {mangaDetail.title.rating ? ` · ★ ${mangaDetail.title.rating}` : ""}
                  </div>

                  {mangaDetail.editions.length > 1 && (
                    <div class="stream-season-row" style={{ marginTop: "10px" }}>
                      {mangaDetail.editions.map((ed) => (
                        <button
                          key={ed.item.id}
                          type="button"
                          class={`stream-mini-pill${mangaDetail.title.id === ed.item.id ? " active" : ""}`}
                          onClick={() =>
                            void loadMangaEditionDetail(ed.item, mangaDetail.displayTitle, mangaDetail.editions)
                          }
                        >
                          {ed.label.toLowerCase()}
                        </button>
                      ))}
                    </div>
                  )}

                  {mangaDetail.title.description && (
                    <p class="stream-manga-desc">{mangaDetail.title.description}</p>
                  )}

                  <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginTop: "12px" }}>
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
                    {groupMangaTitles(mangaDetail.related).slice(0, 6).map((rel) => (
                      <button
                        key={rel.key}
                        type="button"
                        class="stream-card"
                        onClick={() => openMangaGroup(rel)}
                      >
                        <div class="stream-poster">
                          {rel.primary.cover ? (
                            <img src={rel.primary.cover} alt={rel.displayTitle} loading="lazy" decoding="async" />
                          ) : (
                            <div class="stream-poster-fallback">
                              <i class="fa-solid fa-book-open"></i>
                            </div>
                          )}
                        </div>
                        <div class="stream-card-meta">
                          <div class="stream-card-title">{rel.displayTitle}</div>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* MANGA CATALOG (GROUPED EDITIONS) */
            <div class="stream-catalog">
              <div class="stream-toolbar">
                <div class="stream-toolbar-left">
                  <select
                    class="stream-select"
                    value={mangaSort}
                    onChange={(e) => setMangaSort((e.target as HTMLSelectElement).value as "updated" | "tracked" | "rating" | "added")}
                  >
                    <option value="updated">latest updates</option>
                    <option value="tracked">most popular</option>
                    <option value="rating">top rated</option>
                    <option value="added">newest</option>
                  </select>

                  <select
                    class="stream-select"
                    value={mangaOrigin}
                    onChange={(e) => setMangaOrigin((e.target as HTMLSelectElement).value as "" | "JP" | "KR" | "CN")}
                  >
                    <option value="">all types</option>
                    <option value="JP">manga (jp)</option>
                    <option value="KR">manhwa (kr)</option>
                    <option value="CN">manhua (cn)</option>
                  </select>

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
                </div>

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
                    <span>jump to chapter</span>
                  </div>
                  <div class="stream-continue-row">
                    {mangaChapterHits.slice(0, 5).map((hit) => (
                      <button
                        key={`${hit.title.id}-${hit.chapter.id}`}
                        type="button"
                        class="stream-continue-card"
                        onClick={() => openMangaReader(hit.title, hit.play, hit.chapter.number)}
                      >
                        {hit.title.cover && <img src={hit.title.cover} alt={hit.title.title} />}
                        <div>
                          <div class="stream-card-title">{extractMangaBaseAndEdition(hit.title.title).baseTitle}</div>
                          <div class="stream-card-sub">chapter {hit.chapter.number}</div>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {mangaError && <div class="stream-error">{mangaError}</div>}

              <div class="stream-grid">
                {groupedManga.map((g) => (
                  <button
                    key={g.key}
                    type="button"
                    class="stream-card"
                    onClick={() => openMangaGroup(g)}
                  >
                    <div class="stream-poster">
                      {g.primary.cover ? (
                        <img src={g.primary.cover} alt={g.displayTitle} loading="lazy" decoding="async" />
                      ) : (
                        <div class="stream-poster-fallback">
                          <i class="fa-solid fa-book-open"></i>
                        </div>
                      )}
                      {g.primary.rating ? <span class="stream-score">★ {g.primary.rating}</span> : null}
                      <div class="stream-poster-hover">
                        <i class="fa-solid fa-book-open"></i>
                      </div>
                    </div>
                    <div class="stream-card-meta">
                      <div class="stream-card-title">{g.displayTitle}</div>
                      <div class="stream-card-sub">
                        {g.primary.latest_chapter != null ? `ch. ${g.primary.latest_chapter}` : g.primary.origin || "manga"}
                        {g.editions.length > 1 ? ` · ${g.editions.length} editions` : g.primary.year ? ` · ${g.primary.year}` : ""}
                      </div>
                    </div>
                  </button>
                ))}
              </div>

              {mangaLoading && <div class="stream-muted">loading...</div>}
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
