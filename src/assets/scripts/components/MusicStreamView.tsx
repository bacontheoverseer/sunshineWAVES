import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import Hls from "hls.js";
import { setActiveListeningTrack } from "../core/liveClient.ts";

export interface MusicTrack {
  id: number;
  title: string;
  artist: string;
  artistAvatar?: string;
  artwork: string;
  duration: number;
  genre?: string;
  plays?: number;
  likes?: number;
  permalinkUrl?: string;
  isPreview?: boolean;
  isDrmOnly?: boolean;
}

interface SyncedLyricLine {
  time: number;
  text: string;
}

type EqPresetKey = "flat" | "bass" | "vocal" | "lofi" | "bright";

const EQ_BANDS = [
  { freq: 60, label: "60Hz" },
  { freq: 230, label: "230Hz" },
  { freq: 910, label: "910Hz" },
  { freq: 3600, label: "3.6k" },
  { freq: 14000, label: "14k" },
] as const;

const EQ_PRESETS: Record<EqPresetKey, { label: string; gains: number[] }> = {
  flat: { label: "flat", gains: [0, 0, 0, 0, 0] },
  bass: { label: "bass boost", gains: [7, 4, 0, -1, 1] },
  vocal: { label: "vocal", gains: [-2, 1, 5, 4, 1] },
  lofi: { label: "lo-fi", gains: [3, 2, -1, -4, -7] },
  bright: { label: "bright", gains: [1, 0, 1, 4, 6] },
};

const GENRES = [
  { id: "trending", label: "trending" },
  { id: "hip-hop", label: "hip-hop" },
  { id: "lofi", label: "lo-fi" },
  { id: "electronic", label: "electronic" },
  { id: "pop", label: "pop" },
  { id: "rnb", label: "r&b" },
  { id: "phonk", label: "phonk" },
  { id: "rock", label: "rock" },
  { id: "anime", label: "anime ost" },
] as const;

const LIKED_TRACKS_KEY = "cookie_music_liked_v1";

function loadLikedTracks(): MusicTrack[] {
  try {
    const raw = localStorage.getItem(LIKED_TRACKS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 100) : [];
  } catch {
    return [];
  }
}

function saveLikedTracks(tracks: MusicTrack[]): void {
  try {
    localStorage.setItem(LIKED_TRACKS_KEY, JSON.stringify(tracks.slice(0, 100)));
  } catch {}
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s < 10 ? "0" : ""}${s}`;
}

function formatPlays(n?: number): string {
  if (!n || n <= 0) return "";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}m`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function parseLrc(lrc: string): SyncedLyricLine[] {
  const out: SyncedLyricLine[] = [];
  for (const rawLine of lrc.split(/\r?\n/)) {
    const matches = [...rawLine.matchAll(/\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g)];
    if (!matches.length) continue;
    const text = rawLine.replace(/\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g, "").trim();
    for (const m of matches) {
      const min = parseInt(m[1], 10);
      const sec = parseInt(m[2], 10);
      const msRaw = m[3] || "0";
      const frac = parseInt(msRaw.padEnd(3, "0").slice(0, 3), 10) / 1000;
      out.push({ time: min * 60 + sec + frac, text: text || "♪" });
    }
  }
  return out.sort((a, b) => a.time - b.time);
}

export default function MusicStreamView() {
  const [tab, setTab] = useState<"discover" | "liked">("discover");
  const [genre, setGenre] = useState<string>("trending");
  const [searchInput, setSearchInput] = useState("");
  const [activeQuery, setActiveQuery] = useState("");
  const [tracks, setTracks] = useState<MusicTrack[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [liked, setLiked] = useState<MusicTrack[]>(() => loadLikedTracks());

  // Playback state
  const [currentTrack, setCurrentTrack] = useState<MusicTrack | null>(null);
  const [queue, setQueue] = useState<MusicTrack[]>([]);
  const [history, setHistory] = useState<MusicTrack[]>([]);
  const [playbackMode, setPlaybackMode] = useState<"audio" | "hls" | "widget">("audio");
  const [widgetUrl, setWidgetUrl] = useState<string>("");
  const [streamLoading, setStreamLoading] = useState(false);
  const [playError, setPlayError] = useState("");
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(0.85);
  const [muted, setMuted] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState<"off" | "one">("off");

  // BetterSoundCloud-inspired panels & audio FX
  const [drawer, setDrawer] = useState<"none" | "lyrics" | "eq" | "queue">("none");
  const [eqPreset, setEqPreset] = useState<EqPresetKey>("flat");
  const [eqGains, setEqGains] = useState<number[]>([0, 0, 0, 0, 0]);
  const [playbackRate, setPlaybackRate] = useState(1.0);
  const [preservePitch, setPreservePitch] = useState(true);

  // Lyrics state
  const [lyricsLoading, setLyricsLoading] = useState(false);
  const [syncedLyrics, setSyncedLyrics] = useState<SyncedLyricLine[]>([]);
  const [plainLyrics, setPlainLyrics] = useState<string>("");
  const activeLyricRef = useRef<HTMLButtonElement | null>(null);

  // Audio & WebAudio refs
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const widgetRef = useRef<HTMLIFrameElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const filtersRef = useRef<BiquadFilterNode[]>([]);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const sourceConnectedRef = useRef(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const vizRafRef = useRef<number>(0);

  const likedIds = useMemo(() => new Set(liked.map((t) => t.id)), [liked]);

  const toggleLike = useCallback((track: MusicTrack, e?: Event) => {
    if (e) e.stopPropagation();
    setLiked((prev) => {
      const exists = prev.some((t) => t.id === track.id);
      const next = exists ? prev.filter((t) => t.id !== track.id) : [track, ...prev];
      saveLikedTracks(next);
      return next;
    });
  }, []);

  // Load discover or search results
  const loadCatalog = useCallback(async (q: string, g: string) => {
    setLoading(true);
    setError("");
    try {
      const url = q.trim()
        ? `/api/music/search?q=${encodeURIComponent(q.trim())}`
        : `/api/music/discover?genre=${encodeURIComponent(g)}`;
      const r = await fetch(url);
      const d = await r.json();
      if (!r.ok || d?.ok === false) {
        setError(d?.error || "Could not load tracks from SoundCloud");
        setTracks([]);
      } else {
        setTracks(Array.isArray(d?.items) ? d.items : []);
      }
    } catch {
      setError("Network error while loading SoundCloud tracks");
      setTracks([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab === "discover") {
      void loadCatalog(activeQuery, genre);
    }
  }, [tab, activeQuery, genre, loadCatalog]);

  // Setup Web Audio API graph (EQ + Analyser for visualizer)
  const ensureAudioGraph = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || sourceConnectedRef.current) return;
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const source = ctx.createMediaElementSource(audio);
      const filters = EQ_BANDS.map((b, i) => {
        const f = ctx.createBiquadFilter();
        f.type = i === 0 ? "lowshelf" : i === EQ_BANDS.length - 1 ? "highshelf" : "peaking";
        f.frequency.value = b.freq;
        f.Q.value = 1.1;
        f.gain.value = eqGains[i] || 0;
        return f;
      });
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 128;
      analyser.smoothingTimeConstant = 0.82;

      let node: AudioNode = source;
      for (const f of filters) {
        node.connect(f);
        node = f;
      }
      node.connect(analyser);
      analyser.connect(ctx.destination);

      audioCtxRef.current = ctx;
      filtersRef.current = filters;
      analyserRef.current = analyser;
      sourceConnectedRef.current = true;
    } catch {
      // Fallback gracefully if AudioContext unavailable
    }
  }, [eqGains]);

  // Apply EQ gains live
  useEffect(() => {
    filtersRef.current.forEach((f, idx) => {
      try {
        f.gain.value = eqGains[idx] ?? 0;
      } catch {}
    });
  }, [eqGains]);

  // Apply playback rate & pitch preservation
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    try {
      audio.playbackRate = playbackRate;
      const anyAudio = audio as HTMLAudioElement & {
        preservesPitch?: boolean;
        webkitPreservesPitch?: boolean;
        mozPreservesPitch?: boolean;
      };
      anyAudio.preservesPitch = preservePitch;
      anyAudio.webkitPreservesPitch = preservePitch;
      anyAudio.mozPreservesPitch = preservePitch;
    } catch {}
  }, [playbackRate, preservePitch, currentTrack]);

  // Apply volume & mute
  useEffect(() => {
    const effVol = muted ? 0 : volume;
    if (audioRef.current) {
      audioRef.current.volume = effVol;
    }
    if (playbackMode === "widget" && widgetRef.current?.contentWindow) {
      widgetRef.current.contentWindow.postMessage(
        JSON.stringify({ method: "setVolume", value: Math.round(effVol * 100) }),
        "https://w.soundcloud.com",
      );
    }
  }, [volume, muted, playbackMode]);

  // Live visualizer animation loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx2d = canvas.getContext("2d");
    if (!ctx2d) return;

    const draw = () => {
      vizRafRef.current = requestAnimationFrame(draw);
      const w = canvas.width;
      const h = canvas.height;
      ctx2d.clearRect(0, 0, w, h);

      const bars = 28;
      const gap = 3;
      const barW = Math.max(2, (w - gap * (bars - 1)) / bars);
      const analyser = analyserRef.current;

      if (analyser && isPlaying && playbackMode !== "widget") {
        const data = new Uint8Array(analyser.frequencyBinCount);
        analyser.getByteFrequencyData(data);
        for (let i = 0; i < bars; i++) {
          const val = data[i + 1] || 0;
          const pct = Math.max(0.08, val / 255);
          const bh = Math.round(pct * h);
          ctx2d.fillStyle = `rgba(255, 255, 255, ${0.25 + pct * 0.65})`;
          ctx2d.beginPath();
          ctx2d.roundRect(i * (barW + gap), h - bh, barW, bh, 2);
          ctx2d.fill();
        }
      } else if (isPlaying) {
        // Gentle reactive wave for widget DRM mode
        const t = performance.now() / 220;
        for (let i = 0; i < bars; i++) {
          const pct = 0.18 + 0.45 * Math.abs(Math.sin(t + i * 0.42));
          const bh = Math.round(pct * h);
          ctx2d.fillStyle = `rgba(255, 255, 255, ${0.22 + pct * 0.5})`;
          ctx2d.beginPath();
          ctx2d.roundRect(i * (barW + gap), h - bh, barW, bh, 2);
          ctx2d.fill();
        }
      } else {
        for (let i = 0; i < bars; i++) {
          ctx2d.fillStyle = "rgba(255, 255, 255, 0.14)";
          ctx2d.beginPath();
          ctx2d.roundRect(i * (barW + gap), h - 3, barW, 3, 2);
          ctx2d.fill();
        }
      }
    };
    vizRafRef.current = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(vizRafRef.current);
  }, [isPlaying, playbackMode]);

  // Broadcast live listening status to chatroom nameplates & profile
  useEffect(() => {
    if (isPlaying && currentTrack) {
      setActiveListeningTrack({
        title: currentTrack.title,
        artist: currentTrack.artist,
        artwork: currentTrack.artwork,
      });
    } else {
      setActiveListeningTrack(null);
    }
  }, [isPlaying, currentTrack?.id, currentTrack?.title, currentTrack?.artist, currentTrack?.artwork]);

  // Cleanup HLS & listening presence on unmount
  useEffect(() => {
    return () => {
      setActiveListeningTrack(null);
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      if (audioRef.current) {
        audioRef.current.pause();
      }
    };
  }, []);

  // Fetch synced lyrics from LRCLIB when track changes
  useEffect(() => {
    if (!currentTrack) {
      setSyncedLyrics([]);
      setPlainLyrics("");
      return;
    }
    let cancelled = false;
    setLyricsLoading(true);
    setSyncedLyrics([]);
    setPlainLyrics("");

    const params = new URLSearchParams({
      title: currentTrack.title,
      artist: currentTrack.artist,
      duration: String(currentTrack.duration || 0),
    });
    fetch(`/api/music/lyrics?${params.toString()}`)
      .then((r) => r.json())
      .then((d) => {
        if (cancelled) return;
        if (d?.syncedLyrics) {
          setSyncedLyrics(parseLrc(d.syncedLyrics));
        }
        if (d?.plainLyrics) {
          setPlainLyrics(String(d.plainLyrics));
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLyricsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [currentTrack?.id]);

  // Active synced lyric index + smooth auto-scroll
  const activeLyricIdx = useMemo(() => {
    if (!syncedLyrics.length) return -1;
    let idx = -1;
    for (let i = 0; i < syncedLyrics.length; i++) {
      if (syncedLyrics[i].time <= currentTime + 0.15) idx = i;
      else break;
    }
    return idx;
  }, [syncedLyrics, currentTime]);

  useEffect(() => {
    if (drawer === "lyrics" && activeLyricRef.current) {
      activeLyricRef.current.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [activeLyricIdx, drawer]);

  // Core playTrack function
  const playTrack = useCallback(
    async (track: MusicTrack, addToHistory = true) => {
      if (addToHistory && currentTrack && currentTrack.id !== track.id) {
        setHistory((prev) => [currentTrack, ...prev.slice(0, 29)]);
      }
      setCurrentTrack(track);
      setPlayError("");
      setStreamLoading(true);
      setCurrentTime(0);
      setDuration(track.duration || 0);
      setWidgetUrl("");

      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.removeAttribute("src");
        audioRef.current.load();
      }

      try {
        const r = await fetch(`/api/music/stream/${track.id}`);
        const d = await r.json();
        if (!r.ok || !d?.ok) {
          setPlayError(d?.error || "Could not start playback");
          setStreamLoading(false);
          setIsPlaying(false);
          return;
        }

        if (d.mode === "widget") {
          setPlaybackMode("widget");
          const targetUrl = encodeURIComponent(d.permalinkUrl || `https://api.soundcloud.com/tracks/${track.id}`);
          setWidgetUrl(
            `https://w.soundcloud.com/player/?url=${targetUrl}&auto_play=true&hide_related=true&show_comments=false&show_user=false&show_reposts=false&show_teaser=false&visual=false`,
          );
          setIsPlaying(true);
          setStreamLoading(false);
        } else {
          const audio = audioRef.current;
          if (!audio) {
            setStreamLoading(false);
            return;
          }
          ensureAudioGraph();
          if (audioCtxRef.current?.state === "suspended") {
            void audioCtxRef.current.resume().catch(() => {});
          }

          if (d.mode === "hls") {
            setPlaybackMode("hls");
            if (Hls.isSupported()) {
              const hls = new Hls({ enableWorker: true, lowLatencyMode: false });
              hlsRef.current = hls;
              hls.loadSource(d.url);
              hls.attachMedia(audio);
              hls.on(Hls.Events.MANIFEST_PARSED, () => {
                setStreamLoading(false);
                void audio.play().catch(() => {});
              });
              hls.on(Hls.Events.ERROR, (_ev, data) => {
                if (data.fatal) {
                  hls.destroy();
                  hlsRef.current = null;
                  // Fallback seamlessly to hidden SoundCloud widget
                  setPlaybackMode("widget");
                  const targetUrl = encodeURIComponent(track.permalinkUrl || `https://api.soundcloud.com/tracks/${track.id}`);
                  setWidgetUrl(
                    `https://w.soundcloud.com/player/?url=${targetUrl}&auto_play=true&hide_related=true&show_comments=false&show_user=false&show_reposts=false&show_teaser=false&visual=false`,
                  );
                  setStreamLoading(false);
                }
              });
            } else if (audio.canPlayType("application/vnd.apple.mpegurl")) {
              audio.src = d.url;
              setStreamLoading(false);
              void audio.play().catch(() => {});
            }
          } else {
            setPlaybackMode("audio");
            audio.src = d.url;
            setStreamLoading(false);
            void audio.play().catch(() => {});
          }
        }

        // Populate related tracks radio queue if queue is running low
        setQueue((prev) => {
          const filtered = prev.filter((q) => q.id !== track.id);
          if (filtered.length < 3) {
            fetch(`/api/music/related/${track.id}`)
              .then((res) => res.json())
              .then((rd) => {
                if (Array.isArray(rd?.items) && rd.items.length > 0) {
                  setQueue((cur) => {
                    const existing = new Set([track.id, ...cur.map((c) => c.id)]);
                    const additions = rd.items.filter((x: MusicTrack) => !existing.has(x.id));
                    return [...cur, ...additions].slice(0, 25);
                  });
                }
              })
              .catch(() => {});
          }
          return filtered;
        });
      } catch {
        setPlayError("Failed to connect to SoundCloud stream");
        setStreamLoading(false);
        setIsPlaying(false);
      }
    },
    [currentTrack, ensureAudioGraph],
  );

  // Next / Prev track
  const playNext = useCallback(() => {
    if (repeat === "one" && currentTrack) {
      if (playbackMode === "widget" && widgetRef.current?.contentWindow) {
        widgetRef.current.contentWindow.postMessage(JSON.stringify({ method: "seekTo", value: 0 }), "https://w.soundcloud.com");
        widgetRef.current.contentWindow.postMessage(JSON.stringify({ method: "play" }), "https://w.soundcloud.com");
      } else if (audioRef.current) {
        audioRef.current.currentTime = 0;
        void audioRef.current.play().catch(() => {});
      }
      return;
    }
    if (queue.length > 0) {
      const idx = shuffle ? Math.floor(Math.random() * queue.length) : 0;
      const nextTrack = queue[idx];
      setQueue((prev) => prev.filter((_, i) => i !== idx));
      void playTrack(nextTrack, true);
    } else if (tracks.length > 0) {
      const curIdx = tracks.findIndex((t) => t.id === currentTrack?.id);
      const nextIdx = shuffle ? Math.floor(Math.random() * tracks.length) : (curIdx + 1) % tracks.length;
      void playTrack(tracks[nextIdx], true);
    }
  }, [repeat, currentTrack, playbackMode, queue, shuffle, tracks, playTrack]);

  const playPrev = useCallback(() => {
    if (currentTime > 4) {
      if (playbackMode === "widget" && widgetRef.current?.contentWindow) {
        widgetRef.current.contentWindow.postMessage(JSON.stringify({ method: "seekTo", value: 0 }), "https://w.soundcloud.com");
      } else if (audioRef.current) {
        audioRef.current.currentTime = 0;
      }
      setCurrentTime(0);
      return;
    }
    if (history.length > 0) {
      const [prevTrack, ...rest] = history;
      setHistory(rest);
      if (currentTrack) setQueue((q) => [currentTrack, ...q]);
      void playTrack(prevTrack, false);
    }
  }, [currentTime, playbackMode, history, currentTrack, playTrack]);

  const togglePlayPause = useCallback(() => {
    if (!currentTrack) return;
    if (playbackMode === "widget" && widgetRef.current?.contentWindow) {
      widgetRef.current.contentWindow.postMessage(
        JSON.stringify({ method: isPlaying ? "pause" : "play" }),
        "https://w.soundcloud.com",
      );
      setIsPlaying((p) => !p);
      return;
    }
    const audio = audioRef.current;
    if (!audio) return;
    if (audioCtxRef.current?.state === "suspended") {
      void audioCtxRef.current.resume().catch(() => {});
    }
    if (audio.paused) {
      void audio.play().catch(() => {});
    } else {
      audio.pause();
    }
  }, [currentTrack, playbackMode, isPlaying]);

  const seekTo = useCallback(
    (sec: number) => {
      const clamped = Math.max(0, Math.min(duration || 0, sec));
      setCurrentTime(clamped);
      if (playbackMode === "widget" && widgetRef.current?.contentWindow) {
        widgetRef.current.contentWindow.postMessage(
          JSON.stringify({ method: "seekTo", value: Math.round(clamped * 1000) }),
          "https://w.soundcloud.com",
        );
      } else if (audioRef.current) {
        audioRef.current.currentTime = clamped;
      }
    },
    [duration, playbackMode],
  );

  // Listen to hidden SoundCloud Widget postMessage events (for DRM-only tracks)
  useEffect(() => {
    if (playbackMode !== "widget" || !widgetUrl) return;
    const onMsg = (ev: MessageEvent) => {
      if (ev.origin !== "https://w.soundcloud.com") return;
      let data: { method?: string; value?: Record<string, unknown> | number } | null = null;
      try {
        data = typeof ev.data === "string" ? JSON.parse(ev.data) : ev.data;
      } catch {
        return;
      }
      if (!data || !data.method) return;
      const win = widgetRef.current?.contentWindow;
      if (data.method === "ready" && win) {
        // Subscribe to widget playback events
        for (const evName of ["play", "pause", "finish", "playProgress"]) {
          win.postMessage(JSON.stringify({ method: "addEventListener", value: evName }), "https://w.soundcloud.com");
        }
        win.postMessage(
          JSON.stringify({ method: "setVolume", value: Math.round((muted ? 0 : volume) * 100) }),
          "https://w.soundcloud.com",
        );
        win.postMessage(JSON.stringify({ method: "play" }), "https://w.soundcloud.com");
      } else if (data.method === "play") {
        setIsPlaying(true);
      } else if (data.method === "pause") {
        setIsPlaying(false);
      } else if (data.method === "playProgress" && data.value && typeof data.value === "object") {
        const pos = Number((data.value as { currentPosition?: number }).currentPosition || 0) / 1000;
        setCurrentTime(pos);
      } else if (data.method === "finish") {
        playNext();
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [playbackMode, widgetUrl, muted, volume, playNext]);

  // MediaSession API (keyboard media keys + OS now-playing)
  useEffect(() => {
    if (!currentTrack || typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: currentTrack.title,
        artist: currentTrack.artist,
        album: "Operation Cookie Music",
        artwork: currentTrack.artwork ? [{ src: currentTrack.artwork, sizes: "500x500", type: "image/jpeg" }] : [],
      });
      navigator.mediaSession.setActionHandler("play", togglePlayPause);
      navigator.mediaSession.setActionHandler("pause", togglePlayPause);
      navigator.mediaSession.setActionHandler("nexttrack", playNext);
      navigator.mediaSession.setActionHandler("previoustrack", playPrev);
    } catch {}
  }, [currentTrack, togglePlayPause, playNext, playPrev]);

  const displayedTracks = tab === "liked" ? liked : tracks;

  return (
    <div class={`music-stream-root${currentTrack ? " has-player" : ""}`}>
      {/* Hidden native audio element & optional DRM widget fallback */}
      <audio
        ref={audioRef}
        crossOrigin="anonymous"
        preload="auto"
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onTimeUpdate={(e) => setCurrentTime((e.currentTarget as HTMLAudioElement).currentTime || 0)}
        onLoadedMetadata={(e) => {
          const d = (e.currentTarget as HTMLAudioElement).duration;
          if (Number.isFinite(d) && d > 0) setDuration(d);
        }}
        onEnded={() => playNext()}
        onError={() => {
          if (playbackMode !== "widget" && currentTrack) {
            setPlayError("Stream hiccup — try another track");
            setIsPlaying(false);
          }
        }}
      />
      {playbackMode === "widget" && widgetUrl && (
        <iframe
          ref={widgetRef}
          key={widgetUrl}
          src={widgetUrl}
          title="SoundCloud Audio Engine"
          allow="autoplay; encrypted-media"
          class="music-hidden-widget"
        />
      )}

      {/* Clean Single-Row Toolbar */}
      <div class="stream-toolbar">
        <div class="stream-seg">
          <button
            type="button"
            class={`stream-seg-btn${tab === "discover" ? " active" : ""}`}
            onClick={() => setTab("discover")}
          >
            discover
          </button>
          <button
            type="button"
            class={`stream-seg-btn${tab === "liked" ? " active" : ""}`}
            onClick={() => setTab("liked")}
          >
            liked ({liked.length})
          </button>
        </div>

        {tab === "discover" && (
          <>
            <select
              class="stream-select"
              value={genre}
              onChange={(e) => {
                setGenre((e.currentTarget as HTMLSelectElement).value);
                setActiveQuery("");
                setSearchInput("");
              }}
            >
              {GENRES.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.label}
                </option>
              ))}
            </select>

            <form
              class="stream-search"
              onSubmit={(e) => {
                e.preventDefault();
                setActiveQuery(searchInput.trim());
              }}
            >
              <i class="fa-solid fa-magnifying-glass"></i>
              <input
                type="text"
                value={searchInput}
                onInput={(e) => setSearchInput((e.currentTarget as HTMLInputElement).value)}
                placeholder="search soundcloud tracks, artists, remixes..."
              />
              {searchInput && (
                <button
                  type="button"
                  class="stream-clear-btn"
                  onClick={() => {
                    setSearchInput("");
                    setActiveQuery("");
                  }}
                >
                  <i class="fa-solid fa-xmark"></i>
                </button>
              )}
            </form>
          </>
        )}
      </div>

      {error && <div class="stream-error">{error}</div>}
      {playError && <div class="stream-error">{playError}</div>}

      {/* Main Content + Optional Side Drawer (Lyrics / EQ / Queue) */}
      <div class={`music-workspace${drawer !== "none" ? " has-drawer" : ""}`}>
        <div class="music-catalog-pane">
          {tab === "liked" && liked.length === 0 ? (
            <div class="music-empty">
              <i class="fa-regular fa-heart"></i>
              <div>no liked tracks yet — tap the heart on any song to save it here.</div>
            </div>
          ) : (
            <div class="music-grid">
              {displayedTracks.map((t) => {
                const isCurrent = currentTrack?.id === t.id;
                const isLiked = likedIds.has(t.id);
                return (
                  <div
                    key={t.id}
                    class={`music-card${isCurrent ? " is-active" : ""}`}
                    onClick={() => {
                      if (isCurrent) togglePlayPause();
                      else void playTrack(t, true);
                    }}
                  >
                    <div class="music-art">
                      {t.artwork ? (
                        <img src={t.artwork} alt={t.title} loading="lazy" />
                      ) : (
                        <div class="stream-poster-fallback">
                          <i class="fa-solid fa-music"></i>
                        </div>
                      )}
                      {t.duration > 0 && <span class="music-dur-badge">{formatTime(t.duration)}</span>}
                      {t.isPreview && <span class="music-preview-badge">preview</span>}
                      <button
                        type="button"
                        class={`music-like-btn${isLiked ? " is-liked" : ""}`}
                        title={isLiked ? "Remove from Liked" : "Save to Liked"}
                        onClick={(e) => toggleLike(t, e)}
                      >
                        <i class={`fa-${isLiked ? "solid" : "regular"} fa-heart`}></i>
                      </button>
                      <div class="stream-poster-hover">
                        <i class={`fa-solid ${isCurrent && isPlaying ? "fa-pause" : "fa-play"}`}></i>
                      </div>
                    </div>
                    <div class="stream-card-meta">
                      <div class="stream-card-title" title={t.title}>
                        {t.title}
                      </div>
                      <div class="stream-card-sub">
                        {t.artist}
                        {t.plays ? ` · ${formatPlays(t.plays)}` : ""}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {loading && <div class="stream-muted">loading soundcloud tracks...</div>}
        </div>

        {/* BetterSoundCloud-Inspired Drawer (Synced Lyrics / Equalizer / Queue) */}
        {drawer !== "none" && (
          <div class="music-drawer">
            <div class="music-drawer-head">
              <div class="music-drawer-tabs">
                <button
                  type="button"
                  class={`stream-mini-pill${drawer === "lyrics" ? " active" : ""}`}
                  onClick={() => setDrawer("lyrics")}
                >
                  lyrics
                </button>
                <button
                  type="button"
                  class={`stream-mini-pill${drawer === "eq" ? " active" : ""}`}
                  onClick={() => setDrawer("eq")}
                >
                  eq & speed
                </button>
                <button
                  type="button"
                  class={`stream-mini-pill${drawer === "queue" ? " active" : ""}`}
                  onClick={() => setDrawer("queue")}
                >
                  queue ({queue.length})
                </button>
              </div>
              <button type="button" class="music-icon-btn" onClick={() => setDrawer("none")} title="Close panel">
                <i class="fa-solid fa-xmark"></i>
              </button>
            </div>

            {drawer === "lyrics" && (
              <div class="music-lyrics-body">
                {!currentTrack ? (
                  <div class="stream-muted">play a track to see synced lyrics.</div>
                ) : lyricsLoading ? (
                  <div class="stream-muted">finding lyrics via lrclib...</div>
                ) : syncedLyrics.length > 0 ? (
                  <div class="music-lyrics-list">
                    {syncedLyrics.map((line, idx) => (
                      <button
                        key={`${idx}-${line.time}`}
                        ref={idx === activeLyricIdx ? activeLyricRef : undefined}
                        type="button"
                        class={`music-lyric-line${idx === activeLyricIdx ? " is-current" : idx < activeLyricIdx ? " is-past" : ""}`}
                        onClick={() => seekTo(line.time)}
                      >
                        {line.text}
                      </button>
                    ))}
                  </div>
                ) : plainLyrics ? (
                  <pre class="music-plain-lyrics">{plainLyrics}</pre>
                ) : (
                  <div class="stream-muted">no lyrics found for this track.</div>
                )}
              </div>
            )}

            {drawer === "eq" && (
              <div class="music-eq-body">
                {playbackMode === "widget" && (
                  <div class="music-eq-note">
                    this protected track uses soundcloud's drm engine — eq & speed apply to standard tracks.
                  </div>
                )}
                <div class="music-eq-presets">
                  {(Object.keys(EQ_PRESETS) as EqPresetKey[]).map((key) => (
                    <button
                      key={key}
                      type="button"
                      class={`stream-mini-pill${eqPreset === key ? " active" : ""}`}
                      onClick={() => {
                        setEqPreset(key);
                        setEqGains([...EQ_PRESETS[key].gains]);
                      }}
                    >
                      {EQ_PRESETS[key].label}
                    </button>
                  ))}
                </div>
                <div class="music-eq-sliders">
                  {EQ_BANDS.map((b, idx) => (
                    <label key={b.freq} class="music-eq-band">
                      <span class="music-eq-val">
                        {eqGains[idx] > 0 ? `+${eqGains[idx]}` : eqGains[idx]}dB
                      </span>
                      <input
                        type="range"
                        min={-12}
                        max={12}
                        step={1}
                        value={eqGains[idx]}
                        onInput={(e) => {
                          const v = Number((e.currentTarget as HTMLInputElement).value);
                          setEqGains((prev) => prev.map((g, i) => (i === idx ? v : g)));
                        }}
                      />
                      <span class="music-eq-label">{b.label}</span>
                    </label>
                  ))}
                </div>
                <div class="music-speed-row">
                  <div class="music-speed-head">
                    <span>speed / pitch</span>
                    <span>{playbackRate.toFixed(2)}x</span>
                  </div>
                  <input
                    type="range"
                    min={0.75}
                    max={1.35}
                    step={0.05}
                    value={playbackRate}
                    onInput={(e) => setPlaybackRate(Number((e.currentTarget as HTMLInputElement).value))}
                  />
                  <div class="music-speed-actions">
                    <button type="button" class="stream-mini-pill" onClick={() => { setPlaybackRate(0.85); setPreservePitch(false); }}>
                      slowed
                    </button>
                    <button type="button" class="stream-mini-pill" onClick={() => { setPlaybackRate(1.0); setPreservePitch(true); }}>
                      normal
                    </button>
                    <button type="button" class="stream-mini-pill" onClick={() => { setPlaybackRate(1.2); setPreservePitch(false); }}>
                      nightcore
                    </button>
                  </div>
                </div>
              </div>
            )}

            {drawer === "queue" && (
              <div class="music-queue-body">
                {queue.length === 0 ? (
                  <div class="stream-muted">up next tracks auto-fill from soundcloud radio when you play a song.</div>
                ) : (
                  queue.map((qt, idx) => (
                    <div
                      key={`${qt.id}-${idx}`}
                      class="music-queue-item"
                      onClick={() => {
                        setQueue((prev) => prev.filter((_, i) => i !== idx));
                        void playTrack(qt, true);
                      }}
                    >
                      {qt.artwork ? (
                        <img src={qt.artwork} alt={qt.title} />
                      ) : (
                        <div class="music-queue-art-fb">
                          <i class="fa-solid fa-music"></i>
                        </div>
                      )}
                      <div class="music-queue-meta">
                        <div class="music-queue-title">{qt.title}</div>
                        <div class="music-queue-artist">{qt.artist}</div>
                      </div>
                      <span class="music-queue-dur">{formatTime(qt.duration)}</span>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Docked Operation Cookie Themed Music Player Bar */}
      {currentTrack && (
        <div class="music-player-bar">
          <div class="music-player-left">
            {currentTrack.artwork ? (
              <img class="music-player-art" src={currentTrack.artwork} alt={currentTrack.title} />
            ) : (
              <div class="music-player-art music-queue-art-fb">
                <i class="fa-solid fa-music"></i>
              </div>
            )}
            <div class="music-player-info">
              <div class="music-player-title" title={currentTrack.title}>
                {currentTrack.title}
              </div>
              <div class="music-player-artist">
                {currentTrack.artist}
                {streamLoading ? " · loading..." : ""}
              </div>
            </div>
            <button
              type="button"
              class={`music-icon-btn${likedIds.has(currentTrack.id) ? " is-liked" : ""}`}
              title="Like track"
              onClick={() => toggleLike(currentTrack)}
            >
              <i class={`fa-${likedIds.has(currentTrack.id) ? "solid" : "regular"} fa-heart`}></i>
            </button>
          </div>

          <div class="music-player-center">
            <div class="music-controls">
              <button
                type="button"
                class={`music-icon-btn${shuffle ? " active" : ""}`}
                title="Shuffle"
                onClick={() => setShuffle((s) => !s)}
              >
                <i class="fa-solid fa-shuffle"></i>
              </button>
              <button type="button" class="music-icon-btn" title="Previous" onClick={playPrev}>
                <i class="fa-solid fa-backward-step"></i>
              </button>
              <button type="button" class="music-play-btn" title={isPlaying ? "Pause" : "Play"} onClick={togglePlayPause}>
                <i class={`fa-solid ${streamLoading ? "fa-spinner fa-spin" : isPlaying ? "fa-pause" : "fa-play"}`}></i>
              </button>
              <button type="button" class="music-icon-btn" title="Next" onClick={playNext}>
                <i class="fa-solid fa-forward-step"></i>
              </button>
              <button
                type="button"
                class={`music-icon-btn${repeat === "one" ? " active" : ""}`}
                title={repeat === "one" ? "Repeat One (On)" : "Repeat"}
                onClick={() => setRepeat((r) => (r === "one" ? "off" : "one"))}
              >
                <i class="fa-solid fa-repeat"></i>
              </button>
            </div>
            <div class="music-scrub-row">
              <span class="music-time">{formatTime(currentTime)}</span>
              <input
                type="range"
                class="music-scrub"
                min={0}
                max={Math.max(1, duration)}
                step={0.5}
                value={Math.min(currentTime, duration || 1)}
                onInput={(e) => seekTo(Number((e.currentTarget as HTMLInputElement).value))}
              />
              <span class="music-time">{formatTime(duration)}</span>
            </div>
          </div>

          <div class="music-player-right">
            <canvas ref={canvasRef} width={112} height={28} class="music-viz-canvas" title="Live audio visualizer" />
            <button
              type="button"
              class={`music-icon-btn${drawer === "lyrics" ? " active" : ""}`}
              title="Synced Lyrics"
              onClick={() => setDrawer((d) => (d === "lyrics" ? "none" : "lyrics"))}
            >
              <i class="fa-solid fa-align-left"></i>
            </button>
            <button
              type="button"
              class={`music-icon-btn${drawer === "eq" ? " active" : ""}`}
              title="Equalizer & Speed"
              onClick={() => setDrawer((d) => (d === "eq" ? "none" : "eq"))}
            >
              <i class="fa-solid fa-sliders"></i>
            </button>
            <button
              type="button"
              class={`music-icon-btn${drawer === "queue" ? " active" : ""}`}
              title="Up Next Queue"
              onClick={() => setDrawer((d) => (d === "queue" ? "none" : "queue"))}
            >
              <i class="fa-solid fa-list-ul"></i>
            </button>
            <button
              type="button"
              class="music-icon-btn"
              title={muted ? "Unmute" : "Mute"}
              onClick={() => setMuted((m) => !m)}
            >
              <i class={`fa-solid ${muted || volume === 0 ? "fa-volume-xmark" : volume < 0.5 ? "fa-volume-low" : "fa-volume-high"}`}></i>
            </button>
            <input
              type="range"
              class="music-vol"
              min={0}
              max={1}
              step={0.02}
              value={muted ? 0 : volume}
              onInput={(e) => {
                setMuted(false);
                setVolume(Number((e.currentTarget as HTMLInputElement).value));
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
