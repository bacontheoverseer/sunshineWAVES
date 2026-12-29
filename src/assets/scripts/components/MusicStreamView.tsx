import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import Hls from "hls.js";
import { setActiveListeningTrack } from "../core/liveClient.ts";

export interface MusicTrack {
  id: string;
  scId?: number | null;
  source?: "chart" | "soundcloud";
  title: string;
  artist: string;
  album?: string;
  artwork: string;
  duration: number;
  genre?: string;
  plays?: number;
  permalinkUrl?: string;
}

interface HomeShelf {
  id: string;
  title: string;
  items: MusicTrack[];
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

const SIDEBAR_GENRES = [
  { id: "trending", label: "top charts", icon: "fa-fire" },
  { id: "hip-hop", label: "hip-hop & rap", icon: "fa-microphone-lines" },
  { id: "pop", label: "pop hits", icon: "fa-star" },
  { id: "rnb", label: "r&b & soul", icon: "fa-record-vinyl" },
  { id: "electronic", label: "electronic", icon: "fa-bolt" },
  { id: "rock", label: "rock", icon: "fa-guitar" },
  { id: "alternative", label: "alternative", icon: "fa-compact-disc" },
  { id: "lofi", label: "lo-fi beats", icon: "fa-mug-hot" },
  { id: "phonk", label: "phonk", icon: "fa-wave-square" },
  { id: "anime", label: "anime ost", icon: "fa-tv" },
] as const;

const LIKED_TRACKS_KEY = "cookie_music_liked_v2";

function loadLikedTracks(): MusicTrack[] {
  try {
    const raw = localStorage.getItem(LIKED_TRACKS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 150) : [];
  } catch {
    return [];
  }
}

function saveLikedTracks(tracks: MusicTrack[]): void {
  try {
    localStorage.setItem(LIKED_TRACKS_KEY, JSON.stringify(tracks.slice(0, 150)));
  } catch {}
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s < 10 ? "0" : ""}${s}`;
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
  const [view, setView] = useState<"home" | "genre" | "liked" | "search">("home");
  const [activeGenre, setActiveGenre] = useState<string>("trending");
  const [searchInput, setSearchInput] = useState("");
  const [activeQuery, setActiveQuery] = useState("");
  const [searchScope, setSearchScope] = useState<"all" | "soundcloud">("all");

  // Catalog state
  const [shelves, setShelves] = useState<HomeShelf[]>([]);
  const [genreTracks, setGenreTracks] = useState<MusicTrack[]>([]);
  const [searchTracks, setSearchTracks] = useState<MusicTrack[]>([]);
  const [searchScTracks, setSearchScTracks] = useState<MusicTrack[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [liked, setLiked] = useState<MusicTrack[]>(() => loadLikedTracks());

  // Playback state
  const [currentTrack, setCurrentTrack] = useState<MusicTrack | null>(null);
  const [queue, setQueue] = useState<MusicTrack[]>([]);
  const [history, setHistory] = useState<MusicTrack[]>([]);
  const [playbackMode, setPlaybackMode] = useState<"audio" | "hls" | "widget" | "youtube">("audio");
  const [widgetUrl, setWidgetUrl] = useState<string>("");
  const [ytVideoId, setYtVideoId] = useState<string>("");
  const [streamLoading, setStreamLoading] = useState(false);
  const [playError, setPlayError] = useState("");
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(0.85);
  const [muted, setMuted] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState<"off" | "one">("off");

  // Drawer & FX state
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
  const ytRef = useRef<HTMLIFrameElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const filtersRef = useRef<BiquadFilterNode[]>([]);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const sourceConnectedRef = useRef(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const vizRafRef = useRef<number>(0);

  const likedIds = useMemo(() => new Set(liked.map((t) => String(t.id))), [liked]);

  const toggleLike = useCallback((track: MusicTrack, e?: Event) => {
    if (e) e.stopPropagation();
    setLiked((prev) => {
      const exists = prev.some((t) => String(t.id) === String(track.id));
      const next = exists ? prev.filter((t) => String(t.id) !== String(track.id)) : [track, ...prev];
      saveLikedTracks(next);
      return next;
    });
  }, []);

  // Load main Discover home shelves
  const loadHome = useCallback(async () => {
    if (shelves.length > 0) return;
    setLoading(true);
    setError("");
    try {
      const r = await fetch("/api/music/home");
      const d = await r.json();
      if (!r.ok || d?.ok === false) {
        setError(d?.error || "Could not load music charts");
      } else {
        setShelves(Array.isArray(d?.shelves) ? d.shelves : []);
      }
    } catch {
      setError("Network error while loading music charts");
    } finally {
      setLoading(false);
    }
  }, [shelves.length]);

  // Load genre tracklist
  const loadGenre = useCallback(async (g: string) => {
    setLoading(true);
    setError("");
    try {
      const r = await fetch(`/api/music/discover?genre=${encodeURIComponent(g)}`);
      const d = await r.json();
      if (!r.ok || d?.ok === false) {
        setError(d?.error || "Could not load genre tracks");
        setGenreTracks([]);
      } else {
        setGenreTracks(Array.isArray(d?.items) ? d.items : []);
      }
    } catch {
      setError("Network error while loading genre");
      setGenreTracks([]);
    } finally {
      setLoading(false);
    }
  }, []);

  // Load search results (studio songs + SoundCloud)
  const loadSearch = useCallback(async (q: string, scope: "all" | "soundcloud") => {
    if (!q.trim()) return;
    setLoading(true);
    setError("");
    try {
      const r = await fetch(`/api/music/search?q=${encodeURIComponent(q.trim())}&mode=${scope}`);
      const d = await r.json();
      if (!r.ok || d?.ok === false) {
        setError(d?.error || "Search failed");
        setSearchTracks([]);
        setSearchScTracks([]);
      } else {
        setSearchTracks(Array.isArray(d?.items) ? d.items : []);
        setSearchScTracks(Array.isArray(d?.scItems) ? d.scItems : []);
      }
    } catch {
      setError("Network error while searching");
      setSearchTracks([]);
      setSearchScTracks([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (view === "home") void loadHome();
    else if (view === "genre") void loadGenre(activeGenre);
    else if (view === "search" && activeQuery) void loadSearch(activeQuery, searchScope);
  }, [view, activeGenre, activeQuery, searchScope, loadHome, loadGenre, loadSearch]);

  // Web Audio API graph (5-band EQ + Analyser)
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
    } catch {}
  }, [eqGains]);

  useEffect(() => {
    filtersRef.current.forEach((f, idx) => {
      try {
        f.gain.value = eqGains[idx] ?? 0;
      } catch {}
    });
  }, [eqGains]);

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

  useEffect(() => {
    const effVol = muted ? 0 : volume;
    if (audioRef.current) audioRef.current.volume = effVol;
    if (playbackMode === "widget" && widgetRef.current?.contentWindow) {
      widgetRef.current.contentWindow.postMessage(
        JSON.stringify({ method: "setVolume", value: Math.round(effVol * 100) }),
        "https://w.soundcloud.com",
      );
    }
    if (playbackMode === "youtube" && ytRef.current?.contentWindow) {
      ytRef.current.contentWindow.postMessage(
        JSON.stringify({ event: "command", func: "setVolume", args: [Math.round(effVol * 100)] }),
        "*",
      );
    }
  }, [volume, muted, playbackMode]);

  // Live canvas visualizer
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

      const bars = 24;
      const gap = 3;
      const barW = Math.max(2, (w - gap * (bars - 1)) / bars);
      const analyser = analyserRef.current;

      if (analyser && isPlaying && playbackMode !== "widget" && playbackMode !== "youtube") {
        const data = new Uint8Array(analyser.frequencyBinCount);
        analyser.getByteFrequencyData(data);
        for (let i = 0; i < bars; i++) {
          const val = data[i + 1] || 0;
          const pct = Math.max(0.1, val / 255);
          const bh = Math.round(pct * h);
          ctx2d.fillStyle = `rgba(126, 231, 135, ${0.35 + pct * 0.65})`;
          ctx2d.beginPath();
          ctx2d.roundRect(i * (barW + gap), h - bh, barW, bh, 2);
          ctx2d.fill();
        }
      } else if (isPlaying) {
        const t = performance.now() / 220;
        for (let i = 0; i < bars; i++) {
          const pct = 0.2 + 0.45 * Math.abs(Math.sin(t + i * 0.42));
          const bh = Math.round(pct * h);
          ctx2d.fillStyle = `rgba(126, 231, 135, ${0.3 + pct * 0.5})`;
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

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      setActiveListeningTrack(null);
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      if (audioRef.current) audioRef.current.pause();
    };
  }, []);

  // Fetch synced lyrics via LRCLIB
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
        if (d?.syncedLyrics) setSyncedLyrics(parseLrc(d.syncedLyrics));
        if (d?.plainLyrics) setPlainLyrics(String(d.plainLyrics));
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLyricsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [currentTrack?.id]);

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

  // Core playTrack using unified full-length /api/music/play resolver
  const playTrack = useCallback(
    async (track: MusicTrack, addToHistory = true, customQueue?: MusicTrack[]) => {
      if (addToHistory && currentTrack && String(currentTrack.id) !== String(track.id)) {
        setHistory((prev) => [currentTrack, ...prev.slice(0, 29)]);
      }
      if (customQueue && customQueue.length > 0) {
        setQueue(customQueue.filter((q) => String(q.id) !== String(track.id)).slice(0, 25));
      }
      setCurrentTrack(track);
      setPlayError("");
      setStreamLoading(true);
      setCurrentTime(0);
      setDuration(track.duration || 0);
      setWidgetUrl("");
      setYtVideoId("");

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
        const params = new URLSearchParams({
          id: String(track.id),
          title: track.title,
          artist: track.artist,
          duration: String(track.duration || 0),
        });
        const r = await fetch(`/api/music/play?${params.toString()}`);
        const d = await r.json();
        if (!r.ok || !d?.ok) {
          setPlayError(d?.error || "Could not find a full stream for this track");
          setStreamLoading(false);
          setIsPlaying(false);
          return;
        }
        if (d.duration && d.duration > 35) setDuration(d.duration);

        if (d.mode === "youtube" && d.videoId) {
          setPlaybackMode("youtube");
          setYtVideoId(String(d.videoId));
          setIsPlaying(true);
          setStreamLoading(false);
        } else if (d.mode === "widget") {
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
                  setPlayError("Audio stream interrupted — try skipping to next");
                  setStreamLoading(false);
                  setIsPlaying(false);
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

        // Auto-fill Up Next radio queue if low
        if (!customQueue) {
          setQueue((prev) => {
            const filtered = prev.filter((q) => String(q.id) !== String(track.id));
            if (filtered.length < 3) {
              fetch(`/api/music/related/${encodeURIComponent(String(track.id))}`)
                .then((res) => res.json())
                .then((rd) => {
                  if (Array.isArray(rd?.items) && rd.items.length > 0) {
                    setQueue((cur) => {
                      const existing = new Set([String(track.id), ...cur.map((c) => String(c.id))]);
                      const additions = rd.items.filter((x: MusicTrack) => !existing.has(String(x.id)));
                      return [...cur, ...additions].slice(0, 25);
                    });
                  }
                })
                .catch(() => {});
            }
            return filtered;
          });
        }
      } catch {
        setPlayError("Failed to connect to music stream");
        setStreamLoading(false);
        setIsPlaying(false);
      }
    },
    [currentTrack, ensureAudioGraph],
  );

  const playNext = useCallback(() => {
    if (repeat === "one" && currentTrack) {
      if (playbackMode === "youtube" && ytRef.current?.contentWindow) {
        ytRef.current.contentWindow.postMessage(JSON.stringify({ event: "command", func: "seekTo", args: [0, true] }), "*");
        ytRef.current.contentWindow.postMessage(JSON.stringify({ event: "command", func: "playVideo", args: [] }), "*");
      } else if (playbackMode === "widget" && widgetRef.current?.contentWindow) {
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
    } else if (shelves[0]?.items?.length) {
      const list = shelves[0].items;
      const nextIdx = shuffle ? Math.floor(Math.random() * list.length) : 0;
      void playTrack(list[nextIdx], true);
    }
  }, [repeat, currentTrack, playbackMode, queue, shuffle, shelves, playTrack]);

  const playPrev = useCallback(() => {
    if (currentTime > 4) {
      if (playbackMode === "youtube" && ytRef.current?.contentWindow) {
        ytRef.current.contentWindow.postMessage(JSON.stringify({ event: "command", func: "seekTo", args: [0, true] }), "*");
      } else if (playbackMode === "widget" && widgetRef.current?.contentWindow) {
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
    if (playbackMode === "youtube" && ytRef.current?.contentWindow) {
      ytRef.current.contentWindow.postMessage(
        JSON.stringify({ event: "command", func: isPlaying ? "pauseVideo" : "playVideo", args: [] }),
        "*",
      );
      setIsPlaying((p) => !p);
      return;
    }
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
    if (audio.paused) void audio.play().catch(() => {});
    else audio.pause();
  }, [currentTrack, playbackMode, isPlaying]);

  const seekTo = useCallback(
    (sec: number) => {
      const clamped = Math.max(0, Math.min(duration || 0, sec));
      setCurrentTime(clamped);
      if (playbackMode === "youtube" && ytRef.current?.contentWindow) {
        ytRef.current.contentWindow.postMessage(
          JSON.stringify({ event: "command", func: "seekTo", args: [clamped, true] }),
          "*",
        );
      } else if (playbackMode === "widget" && widgetRef.current?.contentWindow) {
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

  // Hidden SoundCloud widget events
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
        for (const evName of ["play", "pause", "finish", "playProgress"]) {
          win.postMessage(JSON.stringify({ method: "addEventListener", value: evName }), "https://w.soundcloud.com");
        }
        win.postMessage(
          JSON.stringify({ method: "setVolume", value: Math.round((muted ? 0 : volume) * 100) }),
          "https://w.soundcloud.com",
        );
        win.postMessage(JSON.stringify({ method: "play" }), "https://w.soundcloud.com");
      } else if (data.method === "play") setIsPlaying(true);
      else if (data.method === "pause") setIsPlaying(false);
      else if (data.method === "playProgress" && data.value && typeof data.value === "object") {
        setCurrentTime(Number((data.value as { currentPosition?: number }).currentPosition || 0) / 1000);
      } else if (data.method === "finish") playNext();
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [playbackMode, widgetUrl, muted, volume, playNext]);

  // Hidden YouTube Music IFrame postMessage bridge (for official studio tracks)
  useEffect(() => {
    if (playbackMode !== "youtube" || !ytVideoId) return;
    const onMsg = (ev: MessageEvent) => {
      if (!ev.origin.includes("youtube")) return;
      let data: { event?: string; info?: Record<string, unknown> | number } | null = null;
      try {
        data = typeof ev.data === "string" ? JSON.parse(ev.data) : ev.data;
      } catch {
        return;
      }
      if (!data) return;
      if (data.event === "onReady" && ytRef.current?.contentWindow) {
        ytRef.current.contentWindow.postMessage(
          JSON.stringify({ event: "command", func: "setVolume", args: [Math.round((muted ? 0 : volume) * 100)] }),
          "*",
        );
        ytRef.current.contentWindow.postMessage(
          JSON.stringify({ event: "command", func: "playVideo", args: [] }),
          "*",
        );
      } else if (data.event === "infoDelivery" && data.info && typeof data.info === "object") {
        const info = data.info as { currentTime?: number; duration?: number; playerState?: number };
        if (typeof info.currentTime === "number") setCurrentTime(info.currentTime);
        if (typeof info.duration === "number" && info.duration > 0) setDuration(info.duration);
        if (info.playerState === 1) setIsPlaying(true);
        else if (info.playerState === 2) setIsPlaying(false);
        else if (info.playerState === 0) playNext();
      } else if (data.event === "onStateChange") {
        if (data.info === 1) setIsPlaying(true);
        else if (data.info === 2) setIsPlaying(false);
        else if (data.info === 0) playNext();
      }
    };
    window.addEventListener("message", onMsg);
    // Send listening handshake so YouTube pushes infoDelivery updates
    const handshake = window.setInterval(() => {
      if (ytRef.current?.contentWindow) {
        ytRef.current.contentWindow.postMessage(JSON.stringify({ event: "listening", id: 1 }), "*");
      }
    }, 600);
    return () => {
      window.removeEventListener("message", onMsg);
      window.clearInterval(handshake);
    };
  }, [playbackMode, ytVideoId, muted, volume, playNext]);

  // MediaSession keyboard controls
  useEffect(() => {
    if (!currentTrack || typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: currentTrack.title,
        artist: currentTrack.artist,
        album: currentTrack.album || "Operation Cookie Music",
        artwork: currentTrack.artwork ? [{ src: currentTrack.artwork, sizes: "500x500", type: "image/jpeg" }] : [],
      });
      navigator.mediaSession.setActionHandler("play", togglePlayPause);
      navigator.mediaSession.setActionHandler("pause", togglePlayPause);
      navigator.mediaSession.setActionHandler("nexttrack", playNext);
      navigator.mediaSession.setActionHandler("previoustrack", playPrev);
    } catch {}
  }, [currentTrack, togglePlayPause, playNext, playPrev]);

  const heroTrack = shelves[0]?.items?.[0] || null;
  const activeGenreObj = SIDEBAR_GENRES.find((g) => g.id === activeGenre);

  const renderTrackRow = (t: MusicTrack, idx: number, list: MusicTrack[]) => {
    const isCurrent = String(currentTrack?.id) === String(t.id);
    const isLiked = likedIds.has(String(t.id));
    return (
      <div
        key={`${t.id}-${idx}`}
        class={`music-row${isCurrent ? " is-active" : ""}`}
        onClick={() => {
          if (isCurrent) togglePlayPause();
          else void playTrack(t, true, list.slice(idx + 1));
        }}
      >
        <div class="music-row-idx">
          {isCurrent && isPlaying ? (
            <i class="fa-solid fa-volume-high music-row-playing-ico"></i>
          ) : (
            <>
              <span class="music-row-num">{idx + 1}</span>
              <i class={`fa-solid ${isCurrent && isPlaying ? "fa-pause" : "fa-play"} music-row-play-ico`}></i>
            </>
          )}
        </div>
        <div class="music-row-art">
          {t.artwork ? (
            <img src={t.artwork} alt={t.title} loading="lazy" />
          ) : (
            <div class="music-queue-art-fb">
              <i class="fa-solid fa-music"></i>
            </div>
          )}
        </div>
        <div class="music-row-info">
          <div class="music-row-title">{t.title}</div>
          <div class="music-row-artist">
            {t.artist}
            {t.album ? ` · ${t.album}` : t.source === "soundcloud" ? " · soundcloud" : ""}
          </div>
        </div>
        <button
          type="button"
          class={`music-icon-btn${isLiked ? " is-liked" : ""}`}
          title={isLiked ? "Remove from liked" : "Like"}
          onClick={(e) => toggleLike(t, e)}
        >
          <i class={`fa-${isLiked ? "solid" : "regular"} fa-heart`}></i>
        </button>
        <div class="music-row-dur">{formatTime(t.duration)}</div>
      </div>
    );
  };

  return (
    <div class={`music-stream-root${currentTrack ? " has-player" : ""}`}>
      {/* Audio engines */}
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
          if (playbackMode !== "widget" && playbackMode !== "youtube" && currentTrack) {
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
      {playbackMode === "youtube" && ytVideoId && (
        <iframe
          ref={ytRef}
          key={ytVideoId}
          src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(ytVideoId)}?enablejsapi=1&autoplay=1&controls=0&playsinline=1&rel=0&origin=${encodeURIComponent(window.location.origin)}`}
          title="Music Audio Engine"
          allow="autoplay; encrypted-media"
          class="music-hidden-widget"
        />
      )}

      {/* Real Music Streaming App Shell */}
      <div class={`music-app-shell${drawer !== "none" ? " has-drawer" : ""}`}>
        {/* Left Navigation Sidebar */}
        <aside class="music-sidebar">
          <div class="music-nav-group">
            <button
              type="button"
              class={`music-nav-item${view === "home" ? " active" : ""}`}
              onClick={() => setView("home")}
            >
              <i class="fa-solid fa-house"></i>
              <span>discover</span>
            </button>
            <button
              type="button"
              class={`music-nav-item${view === "liked" ? " active" : ""}`}
              onClick={() => setView("liked")}
            >
              <i class="fa-solid fa-heart"></i>
              <span>liked songs</span>
              {liked.length > 0 && <span class="music-nav-badge">{liked.length}</span>}
            </button>
          </div>

          <div class="music-nav-label">charts & genres</div>
          <div class="music-nav-group music-genre-nav">
            {SIDEBAR_GENRES.map((g) => (
              <button
                key={g.id}
                type="button"
                class={`music-nav-item${view === "genre" && activeGenre === g.id ? " active" : ""}`}
                onClick={() => {
                  setActiveGenre(g.id);
                  setView("genre");
                }}
              >
                <i class={`fa-solid ${g.icon}`}></i>
                <span>{g.label}</span>
              </button>
            ))}
          </div>
        </aside>

        {/* Main Content Pane */}
        <main class="music-main">
          {/* Sleek Dark Search Header */}
          <div class="music-search-bar-row">
            <form
              class="music-search-box"
              onSubmit={(e) => {
                e.preventDefault();
                const q = searchInput.trim();
                if (!q) {
                  setActiveQuery("");
                  setView("home");
                  return;
                }
                setActiveQuery(q);
                setView("search");
              }}
            >
              <i class="fa-solid fa-magnifying-glass"></i>
              <input
                type="text"
                value={searchInput}
                onInput={(e) => setSearchInput((e.currentTarget as HTMLInputElement).value)}
                placeholder="search songs, artists, albums, or soundcloud remixes..."
              />
              {searchInput && (
                <button
                  type="button"
                  class="music-search-clear"
                  onClick={() => {
                    setSearchInput("");
                    setActiveQuery("");
                    if (view === "search") setView("home");
                  }}
                >
                  <i class="fa-solid fa-xmark"></i>
                </button>
              )}
            </form>

            {view === "search" && (
              <div class="stream-seg">
                <button
                  type="button"
                  class={`stream-seg-btn${searchScope === "all" ? " active" : ""}`}
                  onClick={() => setSearchScope("all")}
                >
                  all songs
                </button>
                <button
                  type="button"
                  class={`stream-seg-btn${searchScope === "soundcloud" ? " active" : ""}`}
                  onClick={() => setSearchScope("soundcloud")}
                >
                  soundcloud only
                </button>
              </div>
            )}
          </div>

          {error && <div class="stream-error">{error}</div>}
          {playError && <div class="stream-error">{playError}</div>}

          {/* VIEW 1: DISCOVER HOME (REAL CHARTS & SHELVES) */}
          {view === "home" && (
            <div class="music-home">
              {heroTrack && (
                <div class="music-hero">
                  {heroTrack.artwork && (
                    <div
                      class="music-hero-bg"
                      style={{ backgroundImage: `url("${heroTrack.artwork}")` }}
                    />
                  )}
                  <div class="music-hero-inner">
                    {heroTrack.artwork && <img class="music-hero-art" src={heroTrack.artwork} alt={heroTrack.title} />}
                    <div class="music-hero-meta">
                      <div class="music-hero-kicker">#1 on top charts</div>
                      <h2 class="music-hero-title">{heroTrack.title}</h2>
                      <div class="music-hero-artist">
                        {heroTrack.artist}
                        {heroTrack.album ? ` · ${heroTrack.album}` : ""}
                      </div>
                      <div class="music-hero-actions">
                        <button
                          type="button"
                          class="music-hero-play"
                          onClick={() => void playTrack(heroTrack, true, shelves[0]?.items?.slice(1))}
                        >
                          <i class="fa-solid fa-play"></i>
                          <span>play now</span>
                        </button>
                        <button
                          type="button"
                          class="music-hero-secondary"
                          onClick={() => {
                            setActiveGenre("trending");
                            setView("genre");
                          }}
                        >
                          view top 30
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {loading && shelves.length === 0 && <div class="stream-muted">loading top charts...</div>}

              {shelves.map((shelf) => (
                <section key={shelf.id} class="music-shelf">
                  <div class="music-shelf-head">
                    <h3>{shelf.title}</h3>
                    <button
                      type="button"
                      class="music-shelf-more"
                      onClick={() => {
                        setActiveGenre(shelf.id);
                        setView("genre");
                      }}
                    >
                      see all
                    </button>
                  </div>
                  <div class="music-shelf-row">
                    {shelf.items.slice(0, 12).map((t, idx) => {
                      const isCurrent = String(currentTrack?.id) === String(t.id);
                      const isLiked = likedIds.has(String(t.id));
                      return (
                        <div
                          key={`${shelf.id}-${t.id}`}
                          class={`music-card${isCurrent ? " is-active" : ""}`}
                          onClick={() => {
                            if (isCurrent) togglePlayPause();
                            else void playTrack(t, true, shelf.items.slice(idx + 1));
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
                            <span class="music-dur-badge">{formatTime(t.duration)}</span>
                            <button
                              type="button"
                              class={`music-like-btn${isLiked ? " is-liked" : ""}`}
                              title={isLiked ? "Unlike" : "Like"}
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
                            <div class="stream-card-sub">{t.artist}</div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}

          {/* VIEW 2: GENRE CHART LIST */}
          {view === "genre" && (
            <div class="music-list-view">
              <div class="music-list-header">
                <h2>{activeGenreObj?.label || activeGenre}</h2>
                {genreTracks.length > 0 && (
                  <button
                    type="button"
                    class="music-hero-play"
                    onClick={() => void playTrack(genreTracks[0], true, genreTracks.slice(1))}
                  >
                    <i class="fa-solid fa-play"></i>
                    <span>play all</span>
                  </button>
                )}
              </div>
              {loading ? (
                <div class="stream-muted">loading tracks...</div>
              ) : (
                <div class="music-rows">{genreTracks.map((t, idx) => renderTrackRow(t, idx, genreTracks))}</div>
              )}
            </div>
          )}

          {/* VIEW 3: LIKED SONGS */}
          {view === "liked" && (
            <div class="music-list-view">
              <div class="music-list-header">
                <h2>liked songs</h2>
                {liked.length > 0 && (
                  <button
                    type="button"
                    class="music-hero-play"
                    onClick={() => void playTrack(liked[0], true, liked.slice(1))}
                  >
                    <i class="fa-solid fa-play"></i>
                    <span>play all</span>
                  </button>
                )}
              </div>
              {liked.length === 0 ? (
                <div class="music-empty">
                  <i class="fa-regular fa-heart"></i>
                  <div>no liked songs yet — tap the heart on any track to build your library.</div>
                </div>
              ) : (
                <div class="music-rows">{liked.map((t, idx) => renderTrackRow(t, idx, liked))}</div>
              )}
            </div>
          )}

          {/* VIEW 4: SEARCH RESULTS (REAL SONGS + SOUNDCLOUD) */}
          {view === "search" && (
            <div class="music-list-view">
              <div class="music-list-header">
                <h2>results for "{activeQuery}"</h2>
              </div>
              {loading ? (
                <div class="stream-muted">searching songs & soundcloud...</div>
              ) : searchTracks.length === 0 && searchScTracks.length === 0 ? (
                <div class="music-empty">
                  <i class="fa-solid fa-magnifying-glass"></i>
                  <div>no playable full tracks found for "{activeQuery}".</div>
                </div>
              ) : (
                <>
                  {searchTracks.length > 0 && (
                    <div class="music-rows">{searchTracks.map((t, idx) => renderTrackRow(t, idx, searchTracks))}</div>
                  )}
                  {searchScope === "all" && searchScTracks.length > 0 && (
                    <div class="music-sc-section">
                      <div class="music-shelf-head">
                        <h3>more on soundcloud (remixes & uploads)</h3>
                      </div>
                      <div class="music-rows">
                        {searchScTracks.slice(0, 12).map((t, idx) => renderTrackRow(t, idx, searchScTracks))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </main>

        {/* Optional Side Drawer (Synced Lyrics / EQ / Queue) */}
        {drawer !== "none" && (
          <aside class="music-drawer">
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
                  <div class="stream-muted">play a song to see synced lyrics.</div>
                ) : lyricsLoading ? (
                  <div class="stream-muted">finding lyrics...</div>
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
                  <div class="stream-muted">up next tracks auto-fill when you play a song.</div>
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
          </aside>
        )}
      </div>

      {/* Docked Bottom Player Bar */}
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
              class={`music-icon-btn${likedIds.has(String(currentTrack.id)) ? " is-liked" : ""}`}
              title="Like track"
              onClick={() => toggleLike(currentTrack)}
            >
              <i class={`fa-${likedIds.has(String(currentTrack.id)) ? "solid" : "regular"} fa-heart`}></i>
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
            <canvas ref={canvasRef} width={96} height={26} class="music-viz-canvas" title="Live audio visualizer" />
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
