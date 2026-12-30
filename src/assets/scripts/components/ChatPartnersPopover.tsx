import { useState, useEffect, useRef, useCallback } from "preact/hooks";
import { checkContent } from "../core/contentFilter.ts";
import {
  ADDON_APPS_CATALOG,
  getInstalledAddonApps,
  installAddonApp,
  openAddonAppUi,
  uninstallAddonApp,
} from "../core/addonApps.ts";

export interface ChatPartnerMusicCard {
  type: "music";
  title: string;
  artist: string;
  album?: string;
  artworkUrl?: string;
  previewUrl?: string;
  spotifyUrl?: string;
  durationSec?: number;
}

export interface ChatPartnerEmbedCard {
  type: "embed";
  url: string;
  title: string;
  description?: string;
  siteName?: string;
  domain?: string;
  imageUrl?: string;
}

export interface ChatPartnerDrawingCard {
  type: "drawing";
  imageUrl: string;
  title?: string;
}

export interface ChatPartnerWatchPartyCard {
  type: "watchparty";
  roomId: string;
  host: string;
  mediaKind: "movie" | "tv" | "anime";
  mediaId: number;
  title: string;
  cover?: string;
  season?: number;
  episode?: number;
  audio?: "sub" | "dub";
}

export type ChatPartnerCardPayload =
  | ChatPartnerMusicCard
  | ChatPartnerEmbedCard
  | ChatPartnerDrawingCard
  | ChatPartnerWatchPartyCard;

interface MusicTrackHit {
  id: string;
  title: string;
  artist: string;
  album?: string;
  artworkUrl?: string;
  previewUrl?: string;
  spotifyUrl?: string;
  durationSec?: number;
}

// Single shared audio element so only one music snippet plays at a time across chat
let activePartnerAudio: HTMLAudioElement | null = null;
let activePartnerAudioKey: string | null = null;
const partnerAudioListeners = new Set<() => void>();

function notifyPartnerAudioListeners() {
  for (const fn of partnerAudioListeners) {
    try { fn(); } catch {}
  }
}

function formatAudioSeconds(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const whole = Math.floor(sec);
  const mins = Math.floor(whole / 60);
  const rem = whole % 60;
  return `${mins}:${rem < 10 ? "0" : ""}${rem}`;
}

function buildProxiedAudioSrc(previewUrl: string): string {
  if (!previewUrl) return "";
  if (previewUrl.startsWith("/")) return previewUrl;
  return `/api/chat/audio-proxy?url=${encodeURIComponent(previewUrl)}`;
}

function buildSafeMusicArtSrc(artworkUrl?: string): string {
  const raw = (artworkUrl || "").trim();
  if (!raw) return "";
  if (raw.startsWith("/")) return raw;
  return `/api/chat/image-proxy?url=${encodeURIComponent(raw)}`;
}

function toggleGlobalSnippetAudio(key: string, previewUrl: string) {
  if (!previewUrl) return;
  if (activePartnerAudio && activePartnerAudioKey === key) {
    if (activePartnerAudio.paused) {
      activePartnerAudio.play().catch(() => {});
    } else {
      activePartnerAudio.pause();
    }
    notifyPartnerAudioListeners();
    return;
  }
  if (activePartnerAudio) {
    try {
      activePartnerAudio.pause();
      activePartnerAudio.src = "";
    } catch {}
  }
  const proxiedSrc = buildProxiedAudioSrc(previewUrl);
  const audio = new Audio(proxiedSrc);
  audio.preload = "auto";
  audio.volume = 0.85;
  let retriedDirect = false;
  audio.addEventListener("error", () => {
    if (!retriedDirect && previewUrl.startsWith("http")) {
      retriedDirect = true;
      audio.src = previewUrl;
      audio.play().catch(() => {});
    } else {
      notifyPartnerAudioListeners();
    }
  });
  activePartnerAudio = audio;
  activePartnerAudioKey = key;
  audio.addEventListener("timeupdate", notifyPartnerAudioListeners);
  audio.addEventListener("loadedmetadata", notifyPartnerAudioListeners);
  audio.addEventListener("ended", () => {
    if (activePartnerAudio === audio) {
      activePartnerAudioKey = null;
    }
    notifyPartnerAudioListeners();
  });
  audio.addEventListener("pause", notifyPartnerAudioListeners);
  audio.addEventListener("play", notifyPartnerAudioListeners);
  audio.play().catch(() => {});
  notifyPartnerAudioListeners();
}

function seekGlobalSnippetAudio(key: string, previewUrl: string, pct: number) {
  const clamped = Math.max(0, Math.min(1, pct));
  if (activePartnerAudio && activePartnerAudioKey === key && activePartnerAudio.duration > 0) {
    activePartnerAudio.currentTime = clamped * activePartnerAudio.duration;
    if (activePartnerAudio.paused) {
      activePartnerAudio.play().catch(() => {});
    }
    notifyPartnerAudioListeners();
    return;
  }
  toggleGlobalSnippetAudio(key, previewUrl);
}

export function stopPickerSnippetAudio(stopAll = false) {
  if (!activePartnerAudio) return;
  if (stopAll || !activePartnerAudioKey || activePartnerAudioKey.startsWith("picker:")) {
    try {
      activePartnerAudio.pause();
      activePartnerAudio.currentTime = 0;
      activePartnerAudio.src = "";
    } catch {}
    activePartnerAudio = null;
    activePartnerAudioKey = null;
    notifyPartnerAudioListeners();
  }
}

const DRAW_COLORS = [
  "#ffffff",
  "#f43f5e",
  "#f97316",
  "#facc15",
  "#4ade80",
  "#38bdf8",
  "#a855f7",
  "#111116",
];

const BRUSH_SIZES = [
  { label: "S", size: 3 },
  { label: "M", size: 7 },
  { label: "L", size: 14 },
];

export function ChatPartnerCard({
  card,
  onOpenImageLightbox,
  onCloseChat,
}: {
  card: ChatPartnerCardPayload;
  onOpenImageLightbox: (url: string, name?: string) => void;
  onCloseChat?: () => void;
}) {
  const [, setTick] = useState(0);

  const musicAudioKey =
    card.type === "music" ? `card:${card.previewUrl || card.title}:${card.artist}` : "";

  useEffect(() => {
    if (card.type !== "music") return;
    const listener = () => setTick((n) => n + 1);
    partnerAudioListeners.add(listener);
    return () => {
      partnerAudioListeners.delete(listener);
      // Stop playback immediately when this message is deleted or the chat window closes
      if (activePartnerAudio && activePartnerAudioKey === musicAudioKey) {
        try {
          activePartnerAudio.pause();
          activePartnerAudio.currentTime = 0;
          activePartnerAudio.src = "";
        } catch {}
        activePartnerAudio = null;
        activePartnerAudioKey = null;
        notifyPartnerAudioListeners();
      }
    };
  }, [card.type, musicAudioKey]);

  const [artErrored, setArtErrored] = useState(false);

  if (card.type === "music") {
    const audioKey = `card:${card.previewUrl || card.title}:${card.artist}`;
    const isThisActive = activePartnerAudioKey === audioKey && activePartnerAudio !== null;
    const isPlaying = isThisActive && !activePartnerAudio!.paused;
    const durationSec =
      isThisActive && activePartnerAudio && activePartnerAudio.duration > 0
        ? activePartnerAudio.duration
        : card.durationSec || 30;
    const currentSec =
      isThisActive && activePartnerAudio ? activePartnerAudio.currentTime : 0;
    const progressPct =
      durationSec > 0 ? Math.min(100, (currentSec / durationSec) * 100) : 0;
    const subtitle = card.album && card.album.toLowerCase() !== card.title.toLowerCase()
      ? `${card.artist} · ${card.album}`
      : card.artist;
    const artSrc = !artErrored ? buildSafeMusicArtSrc(card.artworkUrl) : "";

    const handleScrub = (e: MouseEvent) => {
      if (!card.previewUrl) return;
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = (e.clientX - rect.left) / rect.width;
      seekGlobalSnippetAudio(audioKey, card.previewUrl, ratio);
    };

    return (
      <div class={`chat-partner-card chat-partner-music-card${isPlaying ? " is-playing" : ""}`}>
        <button
          type="button"
          class="chat-partner-music-art"
          disabled={!card.previewUrl}
          title={card.previewUrl ? (isPlaying ? "Pause preview" : "Play preview") : card.title}
          onClick={() => {
            if (card.previewUrl) toggleGlobalSnippetAudio(audioKey, card.previewUrl);
          }}
        >
          {artSrc ? (
            <img
              src={artSrc}
              alt={card.title}
              loading="lazy"
              decoding="async"
              onError={() => setArtErrored(true)}
            />
          ) : (
            <i class="fa-solid fa-compact-disc"></i>
          )}
          {card.previewUrl && (
            <span class="chat-partner-music-art-overlay">
              <i class={`fa-solid ${isPlaying ? "fa-pause" : "fa-play"}`}></i>
            </span>
          )}
        </button>

        <div class="chat-partner-music-body">
          <div class="chat-partner-music-top">
            <div class="chat-partner-music-meta">
              <div class="chat-partner-music-title" title={card.title}>
                {card.title}
              </div>
              <div class="chat-partner-music-artist" title={subtitle}>
                {subtitle}
              </div>
            </div>
            <div class="chat-partner-music-controls">
              {card.spotifyUrl && (
                <a
                  href={card.spotifyUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  class="chat-partner-spotify-link"
                  title="Open on Spotify"
                >
                  <i class="fa-brands fa-spotify"></i>
                </a>
              )}
              {card.previewUrl && (
                <button
                  type="button"
                  class={`chat-partner-play-btn${isPlaying ? " playing" : ""}`}
                  title={isPlaying ? "Pause" : "Play preview"}
                  onClick={() => toggleGlobalSnippetAudio(audioKey, card.previewUrl!)}
                >
                  <i class={`fa-solid ${isPlaying ? "fa-pause" : "fa-play"}`}></i>
                </button>
              )}
            </div>
          </div>

          {card.previewUrl ? (
            <div class="chat-partner-music-timeline">
              <div
                class="chat-partner-music-bar"
                role="slider"
                aria-label="Seek preview"
                aria-valuenow={Math.round(currentSec)}
                aria-valuemin={0}
                aria-valuemax={Math.round(durationSec)}
                onClick={handleScrub}
              >
                <div class="chat-partner-music-bar-fill" style={{ width: `${progressPct}%` }} />
              </div>
              <span class="chat-partner-music-time">
                {isThisActive || currentSec > 0
                  ? `${formatAudioSeconds(currentSec)} / ${formatAudioSeconds(durationSec)}`
                  : formatAudioSeconds(durationSec)}
              </span>
            </div>
          ) : (
            card.spotifyUrl && (
              <a
                href={card.spotifyUrl}
                target="_blank"
                rel="noopener noreferrer"
                class="chat-partner-music-open-row"
              >
                <span>Listen on Spotify</span>
                <i class="fa-solid fa-arrow-up-right-from-square"></i>
              </a>
            )
          )}
        </div>
      </div>
    );
  }

  if (card.type === "embed") {
    const safeCheck = checkContent(`${card.url} ${card.title} ${card.description || ""}`);
    if (safeCheck.blocked) {
      return (
        <div class="chat-partner-card chat-partner-embed-blocked">
          <i class="fa-solid fa-shield-halved"></i>
          <span>embed hidden by content safety filter</span>
        </div>
      );
    }

    const handleOpenEmbed = (e: Event) => {
      e.preventDefault();
      if ((window as any).sunshineApp?.handleSearch) {
        onCloseChat?.();
        void (window as any).sunshineApp.handleSearch(card.url, card.title);
      } else {
        window.open(card.url, "_blank", "noopener,noreferrer");
      }
    };

    return (
      <a
        href={card.url}
        class="chat-partner-card chat-partner-embed-card"
        onClick={handleOpenEmbed}
        title={`Open ${card.url}`}
      >
        <div class="chat-partner-embed-body">
          <div class="chat-partner-embed-site">
            <i class="fa-solid fa-globe"></i>
            <span>{card.siteName || card.domain || "link"}</span>
          </div>
          <div class="chat-partner-embed-title">{card.title}</div>
          {card.description && (
            <div class="chat-partner-embed-desc">{card.description}</div>
          )}
          <div class="chat-partner-embed-url">{card.domain || card.url}</div>
        </div>
        {card.imageUrl && (
          <div class="chat-partner-embed-thumb">
            <img
              src={`/api/chat/image-proxy?url=${encodeURIComponent(card.imageUrl)}`}
              alt={card.title}
              loading="lazy"
              decoding="async"
              onError={(e) => {
                (e.currentTarget as HTMLImageElement).style.display = "none";
              }}
            />
          </div>
        )}
      </a>
    );
  }

  if (card.type === "drawing") {
    return (
      <div class="chat-partner-card chat-partner-drawing-card">
        <div class="chat-partner-drawing-head">
          <i class="fa-solid fa-paintbrush"></i>
          <span>{card.title || "sketch"}</span>
        </div>
        <img
          src={card.imageUrl}
          alt={card.title || "Drawing"}
          class="chat-partner-drawing-img"
          loading="lazy"
          decoding="async"
          title="Click to view full size"
          onClick={() => onOpenImageLightbox(card.imageUrl, card.title || "sketch")}
        />
      </div>
    );
  }

  if (card.type === "watchparty") {
    const subLabel =
      card.mediaKind === "tv"
        ? `tv · S${card.season || 1} E${card.episode || 1}`
        : card.mediaKind === "anime"
          ? `anime · ep ${card.episode || 1} (${card.audio || "sub"})`
          : "movie";
    return (
      <div class="chat-partner-card chat-partner-watchparty-card">
        <div class="chat-wp-thumb">
          {card.cover ? (
            <img src={card.cover} alt={card.title} loading="lazy" decoding="async" />
          ) : (
            <div class="chat-wp-thumb-fb">
              <i class="fa-solid fa-clapperboard"></i>
            </div>
          )}
        </div>
        <div class="chat-wp-info">
          <div class="chat-wp-badge-row">
            <span class="chat-wp-badge">
              <i class="fa-solid fa-clapperboard"></i> watch party
            </span>
            <span class="chat-wp-sub">{subLabel}</span>
          </div>
          <div class="chat-wp-title" title={card.title}>
            {card.title}
          </div>
          <div class="chat-wp-host">hosted by @{card.host}</div>
          <button
            type="button"
            class="chat-wp-join-btn"
            onClick={(e) => {
              e.stopPropagation();
              window.dispatchEvent(
                new CustomEvent("openWatchParty", {
                  detail: { roomId: card.roomId, card },
                }),
              );
            }}
          >
            <i class="fa-solid fa-play"></i>
            <span>join watch party</span>
          </button>
        </div>
      </div>
    );
  }

  return null;
}

export default function ChatPartnersPopover({
  popoverRef,
  disabled,
  onSendPartnerCard,
  onOpenCamera,
  onClose,
  notifyToast,
}: {
  popoverRef: any;
  disabled?: boolean;
  onSendPartnerCard: (card: ChatPartnerCardPayload) => Promise<void>;
  onOpenCamera: () => void;
  onClose: () => void;
  notifyToast: (msg: string, type?: "success" | "error" | "info") => void;
}) {
  const [tab, setTab] = useState<"music" | "watchparty" | "embed" | "draw" | "apps">("music");
  const [sendingCard, setSendingCard] = useState(false);

  // Watch Party picker state
  const [wpKind, setWpKind] = useState<"movie" | "tv" | "anime">("movie");
  const [wpQuery, setWpQuery] = useState("");
  const [wpItems, setWpItems] = useState<Array<{ id: number; title: string; cover: string; year?: string | number | null }>>([]);
  const [wpLoading, setWpLoading] = useState(false);
  const [wpSelected, setWpSelected] = useState<{ id: number; title: string; cover: string } | null>(null);
  const [wpSeason, setWpSeason] = useState(1);
  const [wpEpisode, setWpEpisode] = useState(1);
  const [wpAudio, setWpAudio] = useState<"sub" | "dub">("sub");

  useEffect(() => {
    if (tab !== "watchparty") return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setWpLoading(true);
      try {
        const q = wpQuery.trim();
        const url =
          wpKind === "anime"
            ? `/api/stream/anime?sort=trending&page=1${q ? `&q=${encodeURIComponent(q)}` : ""}`
            : `/api/stream/movies?type=${wpKind}&sort=trending&page=1${q ? `&q=${encodeURIComponent(q)}` : ""}`;
        const r = await fetch(url);
        const d = await r.json().catch(() => ({}));
        if (!cancelled) {
          setWpItems(Array.isArray(d?.items) ? d.items.slice(0, 18) : []);
        }
      } catch {
        if (!cancelled) setWpItems([]);
      } finally {
        if (!cancelled) setWpLoading(false);
      }
    }, wpQuery.trim() ? 320 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [tab, wpKind, wpQuery]);

  const handleStartWatchParty = async () => {
    if (!wpSelected || sendingCard) return;
    setSendingCard(true);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      try {
        const tok = localStorage.getItem("auth_token") || localStorage.getItem("cloudsync_token") || "";
        if (tok) headers["Authorization"] = `Bearer ${tok}`;
      } catch {}
      const r = await fetch("/api/watchparty/create", {
        method: "POST",
        headers,
        body: JSON.stringify({
          mediaKind: wpKind,
          mediaId: wpSelected.id,
          title: wpSelected.title,
          cover: wpSelected.cover,
          season: wpSeason,
          episode: wpEpisode,
          audio: wpAudio,
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d?.ok || !d?.party) {
        throw new Error(d?.error || "failed to create watch party");
      }
      const card: ChatPartnerWatchPartyCard = {
        type: "watchparty",
        roomId: d.party.id,
        host: d.party.host,
        mediaKind: wpKind,
        mediaId: wpSelected.id,
        title: wpSelected.title,
        cover: wpSelected.cover,
        season: wpSeason,
        episode: wpEpisode,
        audio: wpAudio,
      };
      await onSendPartnerCard(card);
      onClose();
      window.dispatchEvent(new CustomEvent("openWatchParty", { detail: { roomId: card.roomId, card } }));
    } catch (e) {
      notifyToast((e as Error)?.message || "could not start watch party", "error");
    } finally {
      setSendingCard(false);
    }
  };
  const [installedApps, setInstalledApps] = useState<string[]>(() => getInstalledAddonApps());
  const [, setAppsTick] = useState(0);

  // Music state
  const [musicQuery, setMusicQuery] = useState("");
  const [musicHits, setMusicHits] = useState<MusicTrackHit[]>([]);
  const [musicLoading, setMusicLoading] = useState(false);
  const [, setAudioTick] = useState(0);

  // Embed state
  const [embedUrl, setEmbedUrl] = useState("");
  const [embedTitle, setEmbedTitle] = useState("");
  const [embedDesc, setEmbedDesc] = useState("");
  const [embedPreview, setEmbedPreview] = useState<ChatPartnerEmbedCard | null>(null);
  const [embedLoading, setEmbedLoading] = useState(false);
  const [embedError, setEmbedError] = useState("");

  // Draw state
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [drawColor, setDrawColor] = useState("#ffffff");
  const [brushSize, setBrushSize] = useState(7);
  const [isEraser, setIsEraser] = useState(false);
  const [drawTitle, setDrawTitle] = useState("");
  const isDrawingRef = useRef(false);
  const lastPtRef = useRef<{ x: number; y: number } | null>(null);
  const undoStackRef = useRef<ImageData[]>([]);
  const hasDrawnRef = useRef(false);

  useEffect(() => {
    const listener = () => setAudioTick((n) => n + 1);
    const onAddons = () => {
      setInstalledApps(getInstalledAddonApps());
      setAppsTick((n) => n + 1);
    };
    partnerAudioListeners.add(listener);
    window.addEventListener("cookie-addons-updated", onAddons);
    return () => {
      partnerAudioListeners.delete(listener);
      window.removeEventListener("cookie-addons-updated", onAddons);
      stopPickerSnippetAudio(false);
    };
  }, []);

  useEffect(() => {
    if (tab !== "music") {
      stopPickerSnippetAudio(false);
    }
  }, [tab]);

  // Initialize drawing canvas dark background when switching to Draw tab
  useEffect(() => {
    if (tab !== "draw") return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    if (!hasDrawnRef.current) {
      ctx.fillStyle = "#14141b";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
  }, [tab]);

  const searchMusic = useCallback(async (q: string) => {
    const trimmed = q.trim();
    if (!trimmed) {
      setMusicHits([]);
      return;
    }
    setMusicLoading(true);
    try {
      const res = await fetch(`/api/chat/partners/music?q=${encodeURIComponent(trimmed)}`);
      const data = await res.json().catch(() => null);
      setMusicHits(Array.isArray(data?.tracks) ? data.tracks : []);
    } catch {
      setMusicHits([]);
    } finally {
      setMusicLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab !== "music") return;
    const trimmed = musicQuery.trim();
    if (!trimmed) {
      setMusicHits([]);
      return;
    }
    const timer = window.setTimeout(() => {
      void searchMusic(trimmed);
    }, 320);
    return () => window.clearTimeout(timer);
  }, [musicQuery, tab, searchMusic]);

  const handleFetchEmbedPreview = async () => {
    setEmbedError("");
    const raw = embedUrl.trim();
    if (!raw) {
      setEmbedError("enter a website url first");
      return;
    }
    const localCheck = checkContent(`${raw} ${embedTitle} ${embedDesc}`);
    if (localCheck.blocked) {
      setEmbedError(localCheck.reason || "blocked by safety filter");
      return;
    }
    setEmbedLoading(true);
    try {
      const res = await fetch("/api/chat/partners/embed-preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: raw }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success || !data?.embed) {
        setEmbedError(String(data?.error || "could not load embed preview").toLowerCase());
        setEmbedPreview(null);
        return;
      }
      const fetched: ChatPartnerEmbedCard = {
        type: "embed",
        url: data.embed.url,
        title: embedTitle.trim() || data.embed.title || data.embed.domain,
        description: embedDesc.trim() || data.embed.description || "",
        siteName: data.embed.siteName || data.embed.domain,
        domain: data.embed.domain,
        imageUrl: data.embed.imageUrl || "",
      };
      setEmbedPreview(fetched);
      if (!embedTitle.trim()) setEmbedTitle(fetched.title);
      if (!embedDesc.trim() && fetched.description) setEmbedDesc(fetched.description);
    } catch {
      setEmbedError("failed to preview url");
    } finally {
      setEmbedLoading(false);
    }
  };

  const handleSendEmbed = async () => {
    setEmbedError("");
    const raw = embedUrl.trim();
    if (!raw) {
      setEmbedError("enter a website url first");
      return;
    }
    const localCheck = checkContent(`${raw} ${embedTitle} ${embedDesc}`);
    if (localCheck.blocked) {
      setEmbedError(localCheck.reason || "blocked by safety filter");
      return;
    }
    setSendingCard(true);
    try {
      let finalCard = embedPreview;
      if (!finalCard || finalCard.url !== (raw.startsWith("http") ? raw : `https://${raw}`)) {
        const res = await fetch("/api/chat/partners/embed-preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: raw }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.success || !data?.embed) {
          setEmbedError(String(data?.error || "embed blocked or invalid").toLowerCase());
          return;
        }
        finalCard = {
          type: "embed",
          url: data.embed.url,
          title: embedTitle.trim() || data.embed.title || data.embed.domain,
          description: embedDesc.trim() || data.embed.description || "",
          siteName: data.embed.siteName || data.embed.domain,
          domain: data.embed.domain,
          imageUrl: data.embed.imageUrl || "",
        };
      } else {
        finalCard = {
          ...finalCard,
          title: embedTitle.trim() || finalCard.title,
          description: embedDesc.trim() || finalCard.description,
        };
      }
      await onSendPartnerCard(finalCard);
      setEmbedUrl("");
      setEmbedTitle("");
      setEmbedDesc("");
      setEmbedPreview(null);
      onClose();
    } finally {
      setSendingCard(false);
    }
  };

  // Canvas drawing helpers
  const getCanvasPoint = (e: PointerEvent) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const handlePointerDown = (e: PointerEvent) => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    canvas.setPointerCapture(e.pointerId);
    undoStackRef.current.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
    if (undoStackRef.current.length > 20) undoStackRef.current.shift();
    isDrawingRef.current = true;
    hasDrawnRef.current = true;
    const pt = getCanvasPoint(e);
    lastPtRef.current = pt;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, (isEraser ? brushSize * 1.6 : brushSize) / 2, 0, Math.PI * 2);
    ctx.fillStyle = isEraser ? "#14141b" : drawColor;
    ctx.fill();
  };

  const handlePointerMove = (e: PointerEvent) => {
    if (!isDrawingRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx || !lastPtRef.current) return;
    const pt = getCanvasPoint(e);
    ctx.beginPath();
    ctx.moveTo(lastPtRef.current.x, lastPtRef.current.y);
    ctx.lineTo(pt.x, pt.y);
    ctx.strokeStyle = isEraser ? "#14141b" : drawColor;
    ctx.lineWidth = isEraser ? brushSize * 1.6 : brushSize;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke();
    lastPtRef.current = pt;
  };

  const handlePointerUp = () => {
    isDrawingRef.current = false;
    lastPtRef.current = null;
  };

  const handleUndoDraw = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx || undoStackRef.current.length === 0) return;
    const prev = undoStackRef.current.pop()!;
    ctx.putImageData(prev, 0, 0);
  };

  const handleClearDraw = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    undoStackRef.current.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
    ctx.fillStyle = "#14141b";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    hasDrawnRef.current = false;
  };

  const handleSendDrawing = async () => {
    const canvas = canvasRef.current;
    if (!canvas || !hasDrawnRef.current) {
      notifyToast("draw something on the canvas first!", "error");
      return;
    }
    setSendingCard(true);
    try {
      const dataUrl = canvas.toDataURL("image/webp", 0.86);
      let token = "";
      try { token = localStorage.getItem("auth_token") || ""; } catch {}
      const upRes = await fetch("/api/chat/upload-image", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}`, "x-cloudsync-token": token } : {}),
        },
        body: JSON.stringify({
          dataUrl,
          name: `${drawTitle.trim() || "sketch"}.webp`,
        }),
      });
      const upData = await upRes.json().catch(() => null);
      if (!upRes.ok || !upData?.success || !upData?.url) {
        notifyToast(upData?.error || "failed to upload drawing", "error");
        return;
      }
      await onSendPartnerCard({
        type: "drawing",
        imageUrl: String(upData.url),
        title: drawTitle.trim().slice(0, 80) || "sketch",
      });
      handleClearDraw();
      setDrawTitle("");
      onClose();
    } catch {
      notifyToast("failed to send drawing", "error");
    } finally {
      setSendingCard(false);
    }
  };

  return (
    <div class="chat-partners-popover" ref={popoverRef}>
      <div class="chat-partners-header">
        <div class="chat-partners-title">
          <i class="fa-solid fa-link"></i>
          <span>add-ons</span>
        </div>
        <div class="chat-partners-tabs">
          <button
            type="button"
            class={`chat-partners-tab${tab === "music" ? " active" : ""}`}
            onClick={() => setTab("music")}
          >
            <i class="fa-solid fa-music"></i>
            <span>music</span>
          </button>
          <button
            type="button"
            class={`chat-partners-tab${tab === "watchparty" ? " active" : ""}`}
            onClick={() => setTab("watchparty")}
          >
            <i class="fa-solid fa-clapperboard"></i>
            <span>watch party</span>
          </button>
          <button
            type="button"
            class={`chat-partners-tab${tab === "embed" ? " active" : ""}`}
            onClick={() => setTab("embed")}
          >
            <i class="fa-solid fa-globe"></i>
            <span>embed</span>
          </button>
          <button
            type="button"
            class={`chat-partners-tab${tab === "draw" ? " active" : ""}`}
            onClick={() => setTab("draw")}
          >
            <i class="fa-solid fa-paintbrush"></i>
            <span>draw</span>
          </button>
          <button
            type="button"
            class={`chat-partners-tab${tab === "apps" ? " active" : ""}`}
            onClick={() => setTab("apps")}
          >
            <i class="fa-solid fa-cubes"></i>
            <span>apps</span>
          </button>
          <button
            type="button"
            class="chat-partners-tab"
            title="Open in-site camera"
            onClick={() => {
              onClose();
              onOpenCamera();
            }}
          >
            <i class="fa-solid fa-camera"></i>
          </button>
        </div>
      </div>

      {tab === "music" && (
        <div class="chat-partners-pane">
          <div class="chat-partners-search-row">
            <i class="fa-brands fa-spotify" style={{ color: "#1ed760", fontSize: "15px" }}></i>
            <input
              type="text"
              class="chat-partners-input"
              placeholder="Search tracks, artists, or paste a Spotify URL..."
              value={musicQuery}
              autoFocus
              onInput={(e) => setMusicQuery((e.target as HTMLInputElement).value)}
            />
          </div>
          <div class="chat-partners-music-list">
            {musicLoading ? (
              <div class="chat-partners-empty">
                <i class="fa-solid fa-spinner fa-spin"></i> Searching tracks...
              </div>
            ) : musicHits.length === 0 ? (
              <div class="chat-partners-empty">
                <i class="fa-solid fa-compact-disc" style={{ marginRight: "6px" }}></i>
                {musicQuery.trim()
                  ? "No matching tracks found."
                  : "Search a song or paste an open.spotify.com/track link."}
              </div>
            ) : (
              musicHits.map((track) => {
                const pKey = `picker:${track.id}`;
                const playing =
                  activePartnerAudioKey === pKey &&
                  activePartnerAudio !== null &&
                  !activePartnerAudio.paused;
                const artSrc = buildSafeMusicArtSrc(track.artworkUrl);
                const subLine =
                  track.album && track.album.toLowerCase() !== track.title.toLowerCase()
                    ? `${track.artist} · ${track.album}`
                    : track.artist;
                return (
                  <div key={track.id} class={`chat-partners-track-row${playing ? " is-playing" : ""}`}>
                    <div
                      class="chat-partners-track-art"
                      onClick={() => {
                        if (track.previewUrl) toggleGlobalSnippetAudio(pKey, track.previewUrl);
                      }}
                      style={{ cursor: track.previewUrl ? "pointer" : "default" }}
                    >
                      {artSrc ? (
                        <img
                          src={artSrc}
                          alt={track.title}
                          loading="lazy"
                          onError={(e) => {
                            (e.currentTarget as HTMLImageElement).style.display = "none";
                          }}
                        />
                      ) : (
                        <i class="fa-solid fa-compact-disc"></i>
                      )}
                    </div>
                    <div class="chat-partners-track-info">
                      <div class="chat-partners-track-title" title={track.title}>
                        {track.title}
                      </div>
                      <div class="chat-partners-track-artist" title={subLine}>
                        {subLine}
                      </div>
                    </div>
                    <div class="chat-partners-track-actions">
                      {track.previewUrl && (
                        <button
                          type="button"
                          class={`chat-partners-mini-btn${playing ? " active" : ""}`}
                          title={playing ? "Pause preview" : "Play preview"}
                          onClick={() => toggleGlobalSnippetAudio(pKey, track.previewUrl!)}
                        >
                          <i class={`fa-solid ${playing ? "fa-pause" : "fa-play"}`}></i>
                        </button>
                      )}
                      <button
                        type="button"
                        class="chat-partners-send-pill"
                        disabled={disabled || sendingCard}
                        onClick={async () => {
                          setSendingCard(true);
                          try {
                            await onSendPartnerCard({
                              type: "music",
                              title: track.title,
                              artist: track.artist,
                              album: track.album,
                              artworkUrl: track.artworkUrl,
                              previewUrl: track.previewUrl,
                              spotifyUrl: track.spotifyUrl,
                              durationSec: 30,
                            });
                            onClose();
                          } finally {
                            setSendingCard(false);
                          }
                        }}
                      >
                        <span>Share</span>
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {tab === "embed" && (
        <div class="chat-partners-pane">
          <div class="chat-partners-embed-form">
            <div class="chat-partners-url-row">
              <input
                type="url"
                class="chat-partners-input"
                placeholder="https://example.com..."
                value={embedUrl}
                onInput={(e) => {
                  setEmbedUrl((e.target as HTMLInputElement).value);
                  setEmbedError("");
                }}
              />
              <button
                type="button"
                class="chat-partners-mini-btn"
                disabled={embedLoading || !embedUrl.trim()}
                title="Fetch link preview"
                onClick={() => void handleFetchEmbedPreview()}
              >
                <i class={`fa-solid ${embedLoading ? "fa-spinner fa-spin" : "fa-eye"}`}></i>
              </button>
            </div>
            <input
              type="text"
              class="chat-partners-input"
              maxLength={120}
              placeholder="optional custom title..."
              value={embedTitle}
              onInput={(e) => setEmbedTitle((e.target as HTMLInputElement).value)}
            />
            <input
              type="text"
              class="chat-partners-input"
              maxLength={220}
              placeholder="optional description..."
              value={embedDesc}
              onInput={(e) => setEmbedDesc((e.target as HTMLInputElement).value)}
            />
            {embedError && (
              <div class="chat-partners-error">
                <i class="fa-solid fa-shield-halved"></i> {embedError}
              </div>
            )}
            {embedPreview && (
              <div class="chat-partners-embed-preview-box">
                <div class="chat-partner-embed-site">
                  <i class="fa-solid fa-globe"></i> {embedPreview.siteName || embedPreview.domain}
                </div>
                <div class="chat-partner-embed-title">{embedTitle.trim() || embedPreview.title}</div>
                {(embedDesc.trim() || embedPreview.description) && (
                  <div class="chat-partner-embed-desc">
                    {embedDesc.trim() || embedPreview.description}
                  </div>
                )}
              </div>
            )}
            <button
              type="button"
              class="chat-partners-primary-btn"
              disabled={disabled || sendingCard || embedLoading || !embedUrl.trim()}
              onClick={() => void handleSendEmbed()}
            >
              <i class={`fa-solid ${sendingCard ? "fa-spinner fa-spin" : "fa-paper-plane"}`}></i>
              <span>{sendingCard ? "sending embed..." : "send embed card"}</span>
            </button>
          </div>
        </div>
      )}

      {tab === "draw" && (
        <div class="chat-partners-pane">
          <div class="chat-partners-draw-tools">
            <div class="chat-partners-swatches">
              {DRAW_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  class={`chat-partners-swatch${!isEraser && drawColor === c ? " active" : ""}`}
                  style={{ backgroundColor: c }}
                  title={c}
                  onClick={() => {
                    setIsEraser(false);
                    setDrawColor(c);
                  }}
                />
              ))}
            </div>
            <div class="chat-partners-brush-group">
              {BRUSH_SIZES.map((b) => (
                <button
                  key={b.label}
                  type="button"
                  class={`chat-partners-mini-btn${!isEraser && brushSize === b.size ? " active" : ""}`}
                  onClick={() => {
                    setIsEraser(false);
                    setBrushSize(b.size);
                  }}
                >
                  {b.label}
                </button>
              ))}
              <button
                type="button"
                class={`chat-partners-mini-btn${isEraser ? " active" : ""}`}
                title="Eraser"
                onClick={() => setIsEraser((v) => !v)}
              >
                <i class="fa-solid fa-eraser"></i>
              </button>
              <button
                type="button"
                class="chat-partners-mini-btn"
                title="Undo"
                onClick={handleUndoDraw}
              >
                <i class="fa-solid fa-rotate-left"></i>
              </button>
              <button
                type="button"
                class="chat-partners-mini-btn"
                title="Clear canvas"
                onClick={handleClearDraw}
              >
                <i class="fa-solid fa-trash"></i>
              </button>
            </div>
          </div>

          <canvas
            ref={canvasRef}
            width={420}
            height={220}
            class="chat-partners-canvas"
            onPointerDown={handlePointerDown as any}
            onPointerMove={handlePointerMove as any}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
          />

          <div class="chat-partners-draw-footer">
            <input
              type="text"
              class="chat-partners-input"
              maxLength={60}
              placeholder="optional sketch title..."
              value={drawTitle}
              onInput={(e) => setDrawTitle((e.target as HTMLInputElement).value)}
            />
            <button
              type="button"
              class="chat-partners-send-pill"
              disabled={disabled || sendingCard}
              onClick={() => void handleSendDrawing()}
            >
              <i class={`fa-solid ${sendingCard ? "fa-spinner fa-spin" : "fa-paper-plane"}`}></i>
              <span>{sendingCard ? "sending..." : "send"}</span>
            </button>
          </div>
        </div>
      )}

      {tab === "apps" && (
        <div class="chat-partners-pane">
          <div class="chat-partners-apps-sub">
            Lightweight built-in extensions that persist across tabs
          </div>
          <div class="chat-partners-apps-list">
            {ADDON_APPS_CATALOG.map((app) => {
              const isInstalled = installedApps.includes(app.id);
              const isComingSoon = app.status === "coming-soon";
              return (
                <div
                  key={app.id}
                  class={`chat-partners-app-card${isInstalled ? " is-installed" : ""}${
                    isComingSoon ? " is-coming-soon" : ""
                  }`}
                >
                  <div
                    class="chat-partners-app-icon"
                    style={{
                      color: app.accent,
                      background: `${app.accent}1c`,
                      borderColor: `${app.accent}44`,
                    }}
                  >
                    <i class={`fa-solid ${app.icon}`} />
                  </div>
                  <div class="chat-partners-app-meta">
                    <div class="chat-partners-app-title-row">
                      <span class="chat-partners-app-name">{app.name}</span>
                      {isInstalled && <span class="chat-partners-app-badge">installed</span>}
                    </div>
                    <div class="chat-partners-app-desc">{app.tagline}</div>
                  </div>
                  <div class="chat-partners-app-actions">
                    {isComingSoon ? (
                      <span class="chat-partners-app-soon">soon</span>
                    ) : isInstalled ? (
                      <>
                        <button
                          type="button"
                          class="chat-partners-send-pill"
                          onClick={() => {
                            openAddonAppUi(app.id);
                            onClose();
                          }}
                        >
                          <i class="fa-solid fa-up-right-from-square" />
                          <span>open</span>
                        </button>
                        <button
                          type="button"
                          class="chat-partners-mini-btn"
                          title={`Uninstall ${app.name}`}
                          onClick={() => {
                            uninstallAddonApp(app.id);
                            notifyToast(`uninstalled ${app.name}`, "info");
                          }}
                        >
                          <i class="fa-solid fa-trash-can" />
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        class="chat-partners-send-pill"
                        onClick={() => {
                          installAddonApp(app.id);
                          notifyToast(`installed ${app.name}!`, "success");
                          onClose();
                        }}
                      >
                        <i class="fa-solid fa-download" />
                        <span>install</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {tab === "watchparty" && (
        <div class="chat-partners-pane">
          <div class="chat-wp-picker-kinds">
            {(["movie", "tv", "anime"] as const).map((k) => (
              <button
                key={k}
                type="button"
                class={`chat-wp-kind-btn${wpKind === k ? " active" : ""}`}
                onClick={() => {
                  setWpKind(k);
                  setWpSelected(null);
                  setWpSeason(1);
                  setWpEpisode(1);
                }}
              >
                {k === "movie" ? "movies" : k === "tv" ? "tv shows" : "anime"}
              </button>
            ))}
          </div>

          <div class="chat-partners-search-row">
            <i class="fa-solid fa-magnifying-glass" style={{ opacity: 0.55, fontSize: "13px" }}></i>
            <input
              type="text"
              class="chat-partners-input"
              placeholder={`search ${wpKind === "movie" ? "movies" : wpKind === "tv" ? "tv shows" : "anime"} to watch together...`}
              value={wpQuery}
              onInput={(e) => setWpQuery((e.target as HTMLInputElement).value)}
            />
          </div>

          {wpSelected && (
            <div class="chat-wp-selected-bar">
              <div class="chat-wp-selected-meta">
                <strong>{wpSelected.title}</strong>
                {wpKind === "tv" && (
                  <div class="chat-wp-ep-inputs">
                    <label>
                      S
                      <input
                        type="number"
                        min={1}
                        max={50}
                        value={wpSeason}
                        onInput={(e) => setWpSeason(Math.max(1, Number((e.target as HTMLInputElement).value) || 1))}
                      />
                    </label>
                    <label>
                      E
                      <input
                        type="number"
                        min={1}
                        max={200}
                        value={wpEpisode}
                        onInput={(e) => setWpEpisode(Math.max(1, Number((e.target as HTMLInputElement).value) || 1))}
                      />
                    </label>
                  </div>
                )}
                {wpKind === "anime" && (
                  <div class="chat-wp-ep-inputs">
                    <label>
                      ep
                      <input
                        type="number"
                        min={1}
                        max={2000}
                        value={wpEpisode}
                        onInput={(e) => setWpEpisode(Math.max(1, Number((e.target as HTMLInputElement).value) || 1))}
                      />
                    </label>
                    <button
                      type="button"
                      class="chat-wp-kind-btn active"
                      onClick={() => setWpAudio((a) => (a === "sub" ? "dub" : "sub"))}
                    >
                      {wpAudio}
                    </button>
                  </div>
                )}
              </div>
              <button
                type="button"
                class="chat-partners-primary-btn"
                disabled={disabled || sendingCard}
                onClick={() => void handleStartWatchParty()}
              >
                <i class={`fa-solid ${sendingCard ? "fa-spinner fa-spin" : "fa-play"}`}></i>
                <span>{sendingCard ? "starting..." : "post & start watch party"}</span>
              </button>
            </div>
          )}

          <div class="chat-partners-music-list">
            {wpLoading ? (
              <div class="chat-partners-empty">
                <i class="fa-solid fa-spinner fa-spin"></i> loading {wpKind}...
              </div>
            ) : wpItems.length === 0 ? (
              <div class="chat-partners-empty">no titles found.</div>
            ) : (
              wpItems.map((item) => {
                const isSel = wpSelected?.id === item.id;
                return (
                  <div
                    key={item.id}
                    class={`chat-partners-track-row${isSel ? " is-playing" : ""}`}
                    style={{ cursor: "pointer" }}
                    onClick={() => setWpSelected({ id: item.id, title: item.title, cover: item.cover || "" })}
                  >
                    <div class="chat-partners-track-art">
                      {item.cover ? (
                        <img src={item.cover} alt={item.title} loading="lazy" />
                      ) : (
                        <i class="fa-solid fa-film"></i>
                      )}
                    </div>
                    <div class="chat-partners-track-info">
                      <div class="chat-partners-track-title">{item.title}</div>
                      <div class="chat-partners-track-artist">
                        {wpKind === "movie" ? "movie" : wpKind === "tv" ? "tv show" : "anime"}
                        {item.year ? ` · ${item.year}` : ""}
                      </div>
                    </div>
                    <button
                      type="button"
                      class="chat-partners-send-pill"
                      onClick={(e) => {
                        e.stopPropagation();
                        setWpSelected({ id: item.id, title: item.title, cover: item.cover || "" });
                      }}
                    >
                      {isSel ? "selected" : "select"}
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
