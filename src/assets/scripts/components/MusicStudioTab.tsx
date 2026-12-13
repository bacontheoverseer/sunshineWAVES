import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  DRUM_ROWS,
  MUSIC_PRESETS,
  PIANO_ROLL_NOTES,
  SYNTH_INSTRUMENTS,
  SynthSequencer,
  clonePattern,
  exportPatternToWav,
  type MusicPatternData,
  type MusicStudioProfile,
  type PublishedMusicTrack,
  type SynthChannel,
  type SynthInstrumentId,
} from "../core/synthEngine.ts";

export interface MusicStudioTabProps {
  username: string;
}

const LS_MUSIC_DRAFT = "opcookie_music_daw_draft_v1";

function loadInitialPattern(): MusicPatternData {
  try {
    const raw = localStorage.getItem(LS_MUSIC_DRAFT);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.channels) && parsed.channels.length > 0) {
        return parsed;
      }
    }
  } catch {
    // ignore
  }
  return clonePattern(MUSIC_PRESETS[0]!.pattern);
}

export function MusicStudioTab({ username }: MusicStudioTabProps) {
  const [subTab, setSubTab] = useState<"daw" | "library" | "label">("daw");
  const [pattern, setPattern] = useState<MusicPatternData>(() => loadInitialPattern());
  const [selectedChannelId, setSelectedChannelId] = useState<string>(() => pattern.channels[0]?.id || "");
  const [playing, setPlaying] = useState(false);
  const [activeStep, setActiveStep] = useState(-1);
  const [showGhosts, setShowGhosts] = useState(true);
  const [toast, setToast] = useState<string | null>(null);

  // Separate Music Studios & Published Tracks
  const [musicStudios, setMusicStudios] = useState<MusicStudioProfile[]>([]);
  const [tracks, setTracks] = useState<PublishedMusicTrack[]>([]);
  const [loadingLibrary, setLoadingLibrary] = useState(false);
  const [playingTrackId, setPlayingTrackId] = useState<string | null>(null);
  const [genreFilter, setGenreFilter] = useState("all");

  // My Music Studio (Record Label) form
  const [labelName, setLabelName] = useState("");
  const [labelDesc, setLabelDesc] = useState("");
  const [labelColor, setLabelColor] = useState("#a855f7");
  const [savingLabel, setSavingLabel] = useState(false);

  // Publish Track modal
  const [publishOpen, setPublishOpen] = useState(false);
  const [trackTitle, setTrackTitle] = useState("");
  const [trackDesc, setTrackDesc] = useState("");
  const [trackGenre, setTrackGenre] = useState("Synthwave");
  const [publishing, setPublishing] = useState(false);
  const [exportingWav, setExportingWav] = useState(false);

  const patternRef = useRef(pattern);
  patternRef.current = pattern;
  const libPatternRef = useRef<MusicPatternData | null>(null);
  const seqRef = useRef<SynthSequencer | null>(null);
  const libSeqRef = useRef<SynthSequencer | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((c) => (c === msg ? null : c)), 2500);
  }, []);

  // Init DAW sequencer
  useEffect(() => {
    const seq = new SynthSequencer(
      () => patternRef.current,
      (step) => setActiveStep(step),
    );
    seqRef.current = seq;
    const libSeq = new SynthSequencer(
      () => libPatternRef.current || patternRef.current,
      () => {},
    );
    libSeqRef.current = libSeq;
    return () => {
      seq.dispose();
      libSeq.dispose();
    };
  }, []);

  // Autosave draft
  useEffect(() => {
    const id = window.setTimeout(() => {
      try {
        localStorage.setItem(LS_MUSIC_DRAFT, JSON.stringify(pattern));
      } catch {
        // ignore
      }
    }, 400);
    return () => window.clearTimeout(id);
  }, [pattern]);

  const fetchMusicData = useCallback(async () => {
    setLoadingLibrary(true);
    try {
      const [trRes, stRes] = await Promise.all([
        fetch("/api/music/tracks"),
        fetch("/api/music/studios"),
      ]);
      const trData = await trRes.json().catch(() => ({}));
      const stData = await stRes.json().catch(() => ({}));
      if (Array.isArray(trData.tracks)) setTracks(trData.tracks);
      if (Array.isArray(stData.studios)) {
        setMusicStudios(stData.studios);
        const mine = stData.studios.find(
          (s: MusicStudioProfile) => String(s.owner || "").toLowerCase() === username.toLowerCase(),
        );
        if (mine) {
          setLabelName(mine.name);
          setLabelDesc(mine.description || "");
          setLabelColor(mine.color || "#a855f7");
        }
      }
    } catch {
      // ignore
    } finally {
      setLoadingLibrary(false);
    }
  }, [username]);

  useEffect(() => {
    void fetchMusicData();
  }, [fetchMusicData]);

  const myMusicStudio = useMemo(
    () => musicStudios.find((s) => String(s.owner || "").toLowerCase() === username.toLowerCase()) || null,
    [musicStudios, username],
  );

  const selectedChannel = useMemo(
    () => pattern.channels.find((c) => c.id === selectedChannelId) || pattern.channels[0] || null,
    [pattern.channels, selectedChannelId],
  );

  const togglePlay = () => {
    if (!seqRef.current) return;
    if (playing) {
      seqRef.current.stop();
      setPlaying(false);
    } else {
      libSeqRef.current?.stop();
      setPlayingTrackId(null);
      seqRef.current.start();
      setPlaying(true);
    }
  };

  const toggleNote = (channelId: string, step: number, midi: number, instrument: SynthInstrumentId) => {
    setPattern((prev) => ({
      ...prev,
      channels: prev.channels.map((ch) => {
        if (ch.id !== channelId) return ch;
        const cur = ch.notes[step] || [];
        const exists = cur.includes(midi);
        const nextList = exists ? cur.filter((n) => n !== midi) : [...cur, midi];
        if (!exists) seqRef.current?.previewNote(instrument, midi, ch.volume);
        const nextNotes = { ...ch.notes };
        if (nextList.length === 0) delete nextNotes[step];
        else nextNotes[step] = nextList;
        return { ...ch, notes: nextNotes };
      }),
    }));
  };

  const addChannel = (inst: SynthInstrumentId) => {
    const meta = SYNTH_INSTRUMENTS.find((x) => x.id === inst)!;
    const ch: SynthChannel = {
      id: `ch_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      name: `${meta.label} ${pattern.channels.filter((c) => c.instrument === inst).length + 1}`,
      instrument: inst,
      color: meta.defaultColor,
      volume: 0.75,
      muted: false,
      solo: false,
      notes: {},
    };
    setPattern((prev) => ({ ...prev, channels: [...prev.channels, ch] }));
    setSelectedChannelId(ch.id);
    notify(`Added ${meta.label} track`);
  };

  const removeChannel = (id: string) => {
    if (pattern.channels.length <= 1) return;
    setPattern((prev) => {
      const next = prev.channels.filter((c) => c.id !== id);
      if (selectedChannelId === id && next[0]) setSelectedChannelId(next[0].id);
      return { ...prev, channels: next };
    });
  };

  const updateChannel = (id: string, patch: Partial<SynthChannel>) => {
    setPattern((prev) => ({
      ...prev,
      channels: prev.channels.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    }));
  };

  const clearChannelNotes = (id: string) => {
    updateChannel(id, { notes: {} });
  };

  const handleExportWav = async () => {
    setExportingWav(true);
    try {
      const blob = await exportPatternToWav(pattern, 2);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${(trackTitle || "opcookie-beat").replace(/[^a-z0-9_-]+/gi, "-")}.wav`;
      a.click();
      URL.revokeObjectURL(url);
      notify("Exported 2-loop .WAV file!");
    } catch {
      notify("Failed to export WAV");
    } finally {
      setExportingWav(false);
    }
  };

  const handleSaveLabel = async () => {
    if (!labelName.trim()) return;
    setSavingLabel(true);
    try {
      const res = await fetch("/api/music/studios", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: myMusicStudio?.id,
          name: labelName.trim(),
          description: labelDesc.trim(),
          color: labelColor,
          owner: username,
        }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || "Failed");
      if (Array.isArray(data.studios)) setMusicStudios(data.studios);
      notify("Saved your Music Studio!");
    } catch (e) {
      notify(e instanceof Error ? e.message : "Failed to save studio");
    } finally {
      setSavingLabel(false);
    }
  };

  const handlePublishTrack = async () => {
    if (!trackTitle.trim()) return;
    setPublishing(true);
    try {
      const res = await fetch("/api/music/tracks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          track: {
            title: trackTitle.trim(),
            description: trackDesc.trim(),
            genre: trackGenre,
            author: username,
            studioId: myMusicStudio?.id || "solo_music",
            studioName: myMusicStudio?.name || `${username} Records`,
            studioColor: myMusicStudio?.color || "#a855f7",
            pattern,
          },
        }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || "Failed to publish");
      if (Array.isArray(data.tracks)) setTracks(data.tracks);
      setPublishOpen(false);
      setSubTab("library");
      notify("Published track to Music Studio Library!");
    } catch (e) {
      notify(e instanceof Error ? e.message : "Publish failed");
    } finally {
      setPublishing(false);
    }
  };

  const togglePlayCommunityTrack = (tr: PublishedMusicTrack) => {
    if (!libSeqRef.current) return;
    if (playingTrackId === tr.id) {
      libSeqRef.current.stop();
      setPlayingTrackId(null);
      return;
    }
    seqRef.current?.stop();
    setPlaying(false);
    libSeqRef.current.stop();
    libPatternRef.current = tr.pattern;
    libSeqRef.current.start();
    setPlayingTrackId(tr.id);
    void fetch(`/api/music/tracks/${encodeURIComponent(tr.id)}/stat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ field: "play" }),
    }).then(() => {
      setTracks((prev) => prev.map((x) => (x.id === tr.id ? { ...x, plays: (x.plays || 0) + 1 } : x)));
    });
  };

  const handleLikeTrack = async (tr: PublishedMusicTrack) => {
    try {
      const res = await fetch(`/api/music/tracks/${encodeURIComponent(tr.id)}/stat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ field: "like", username }),
      });
      const data = await res.json();
      if (data.success && data.track) {
        setTracks((prev) => prev.map((x) => (x.id === tr.id ? data.track : x)));
      }
    } catch {
      // ignore
    }
  };

  const handleRemixTrack = (tr: PublishedMusicTrack) => {
    libSeqRef.current?.stop();
    setPlayingTrackId(null);
    const cloned = clonePattern(tr.pattern);
    setPattern(cloned);
    setSelectedChannelId(cloned.channels[0]?.id || "");
    setTrackTitle(`${tr.title} (Remix)`);
    setTrackGenre(tr.genre || "Electronic");
    setSubTab("daw");
    notify(`Loaded "${tr.title}" into DAW for remixing!`);
  };

  // Ghost notes from other melodic channels
  const ghostMap = useMemo(() => {
    const map = new Map<string, string>();
    if (!showGhosts || !selectedChannel || selectedChannel.instrument === "drums") return map;
    for (const ch of pattern.channels) {
      if (ch.id === selectedChannel.id || ch.instrument === "drums" || ch.muted) continue;
      for (const [stepStr, list] of Object.entries(ch.notes)) {
        for (const m of list) {
          map.set(`${stepStr}:${m}`, ch.color);
        }
      }
    }
    return map;
  }, [pattern.channels, selectedChannel, showGhosts]);

  const filteredTracks = useMemo(() => {
    if (genreFilter === "all") return tracks;
    return tracks.filter((t) => (t.genre || "").toLowerCase() === genreFilter.toLowerCase());
  }, [tracks, genreFilter]);

  return (
    <div
      style={{
        background: "#0b1120",
        border: "1px solid rgba(168,85,247,0.28)",
        borderRadius: 14,
        overflow: "hidden",
        color: "#e2e8f0",
        position: "relative",
      }}
    >
      {/* Top Music Studio Navigation */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 8,
          padding: "10px 14px",
          background: "linear-gradient(135deg, rgba(88,28,135,0.45), rgba(15,23,42,0.95))",
          borderBottom: "1px solid rgba(168,85,247,0.25)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginRight: 8 }}>
          <i className="fa-solid fa-sliders" style={{ color: "#c084fc", fontSize: 16 }} />
          <span style={{ fontWeight: 800, fontSize: 15 }}>Music Studio DAW</span>
          <span
            style={{
              fontSize: 10,
              padding: "2px 7px",
              borderRadius: 999,
              background: "rgba(168,85,247,0.25)",
              color: "#e9d5ff",
              fontWeight: 700,
            }}
          >
            FL-Style Synth
          </span>
        </div>

        {(
          [
            ["daw", "fa-music", "Synth DAW"],
            ["library", "fa-compact-disc", `Music Library (${tracks.length})`],
            ["label", "fa-record-vinyl", myMusicStudio ? myMusicStudio.name : "My Music Studio"],
          ] as Array<["daw" | "library" | "label", string, string]>
        ).map(([id, icon, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setSubTab(id)}
            style={{
              padding: "6px 12px",
              borderRadius: 8,
              border: "none",
              cursor: "pointer",
              fontSize: 12,
              fontWeight: 700,
              display: "flex",
              alignItems: "center",
              gap: 6,
              background: subTab === id ? "linear-gradient(135deg,#a855f7,#ec4899)" : "rgba(15,23,42,0.7)",
              color: subTab === id ? "#fff" : "#cbd5e1",
            }}
          >
            <i className={`fa-solid ${icon}`} />
            <span>{label}</span>
          </button>
        ))}

        {toast && (
          <div
            style={{
              marginLeft: "auto",
              fontSize: 12,
              fontWeight: 700,
              color: "#e9d5ff",
              background: "rgba(168,85,247,0.25)",
              border: "1px solid rgba(192,132,252,0.45)",
              padding: "4px 12px",
              borderRadius: 999,
            }}
          >
            {toast}
          </div>
        )}
      </div>

      {/* ==================== TAB 1: FL-STYLE SYNTH DAW ==================== */}
      {subTab === "daw" && (
        <div style={{ padding: 12, display: "flex", flexDirection: "column", gap: 12 }}>
          {/* Transport & Presets Bar */}
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              gap: 8,
              padding: "8px 10px",
              borderRadius: 10,
              background: "#0f172a",
              border: "1px solid rgba(148,163,184,0.18)",
            }}
          >
            <button
              type="button"
              onClick={togglePlay}
              style={{
                padding: "7px 16px",
                borderRadius: 8,
                border: "none",
                cursor: "pointer",
                fontWeight: 800,
                fontSize: 12,
                display: "flex",
                alignItems: "center",
                gap: 6,
                background: playing
                  ? "linear-gradient(135deg,#ef4444,#b91c1c)"
                  : "linear-gradient(135deg,#22c55e,#16a34a)",
                color: "#fff",
              }}
            >
              <i className={`fa-solid ${playing ? "fa-stop" : "fa-play"}`} />
              <span>{playing ? "Stop" : "Play Loop"}</span>
            </button>

            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
              <span style={{ color: "#94a3b8", fontWeight: 700 }}>BPM</span>
              <input
                type="number"
                min={50}
                max={220}
                value={pattern.bpm}
                onChange={(e) =>
                  setPattern((p) => ({ ...p, bpm: Math.max(50, Math.min(220, Number(e.target.value) || 120)) }))
                }
                style={{
                  width: 56,
                  padding: "4px 6px",
                  borderRadius: 6,
                  border: "1px solid rgba(148,163,184,0.25)",
                  background: "#020617",
                  color: "#fff",
                  fontWeight: 700,
                }}
              />
            </label>

            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
              <span style={{ color: "#94a3b8", fontWeight: 700 }}>Swing</span>
              <input
                type="range"
                min={0}
                max={0.35}
                step={0.02}
                value={pattern.swing}
                onChange={(e) => setPattern((p) => ({ ...p, swing: Number(e.target.value) }))}
                style={{ width: 64 }}
              />
            </label>

            <div style={{ display: "flex", gap: 3 }}>
              {[16, 32].map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setPattern((p) => ({ ...p, steps: st }))}
                  style={{
                    padding: "4px 8px",
                    borderRadius: 6,
                    border: "1px solid rgba(148,163,184,0.25)",
                    background: pattern.steps === st ? "#7c3aed" : "#020617",
                    color: "#fff",
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: "pointer",
                  }}
                >
                  {st} steps
                </button>
              ))}
            </div>

            <select
              value=""
              onChange={(e) => {
                const found = MUSIC_PRESETS.find((x) => x.id === e.target.value);
                if (found) {
                  const cloned = clonePattern(found.pattern);
                  setPattern(cloned);
                  setSelectedChannelId(cloned.channels[0]?.id || "");
                  setTrackGenre(found.genre);
                  notify(`Loaded "${found.label}" beat preset!`);
                }
              }}
              style={{
                background: "#020617",
                color: "#e2e8f0",
                border: "1px solid rgba(148,163,184,0.25)",
                borderRadius: 7,
                padding: "5px 8px",
                fontSize: 12,
              }}
            >
              <option value="">Load Beat Preset...</option>
              {MUSIC_PRESETS.map((pr) => (
                <option key={pr.id} value={pr.id}>
                  {pr.label} ({pr.pattern.bpm} BPM)
                </option>
              ))}
            </select>

            <div style={{ flex: 1 }} />

            <button
              type="button"
              disabled={exportingWav}
              onClick={handleExportWav}
              style={{
                padding: "6px 11px",
                borderRadius: 8,
                border: "1px solid rgba(148,163,184,0.28)",
                background: "rgba(30,41,59,0.7)",
                color: "#e2e8f0",
                fontSize: 12,
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              <i className="fa-solid fa-download" /> {exportingWav ? "Rendering..." : "Export .WAV"}
            </button>

            <button
              type="button"
              onClick={() => setPublishOpen(true)}
              style={{
                padding: "6px 14px",
                borderRadius: 8,
                border: "none",
                background: "linear-gradient(135deg,#a855f7,#ec4899)",
                color: "#fff",
                fontSize: 12,
                fontWeight: 800,
                cursor: "pointer",
              }}
            >
              <i className="fa-solid fa-cloud-arrow-up" /> Publish Track
            </button>
          </div>

          {/* Channel Rack (Overlay Multiple Synth Instruments) */}
          <div
            style={{
              background: "#0f172a",
              border: "1px solid rgba(148,163,184,0.18)",
              borderRadius: 10,
              padding: 10,
            }}
          >
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 6,
                marginBottom: 8,
              }}
            >
              <span style={{ fontSize: 12, fontWeight: 800, color: "#c084fc" }}>
                <i className="fa-solid fa-layer-group" /> Channel Rack (Overlay Instruments)
              </span>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                {SYNTH_INSTRUMENTS.map((inst) => (
                  <button
                    key={inst.id}
                    type="button"
                    title={inst.desc}
                    onClick={() => addChannel(inst.id)}
                    style={{
                      padding: "3px 8px",
                      borderRadius: 6,
                      border: `1px solid ${inst.defaultColor}55`,
                      background: `${inst.defaultColor}18`,
                      color: "#f8fafc",
                      fontSize: 11,
                      fontWeight: 700,
                      cursor: "pointer",
                    }}
                  >
                    + {inst.label}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
              {pattern.channels.map((ch) => {
                const active = selectedChannel?.id === ch.id;
                const instMeta = SYNTH_INSTRUMENTS.find((x) => x.id === ch.instrument);
                return (
                  <div
                    key={ch.id}
                    onClick={() => setSelectedChannelId(ch.id)}
                    style={{
                      display: "grid",
                      gridTemplateColumns: "180px 58px 80px 1fr 28px",
                      alignItems: "center",
                      gap: 8,
                      padding: "6px 8px",
                      borderRadius: 8,
                      cursor: "pointer",
                      background: active ? "rgba(168,85,247,0.18)" : "rgba(2,6,23,0.55)",
                      border: active ? `1px solid ${ch.color}` : "1px solid rgba(148,163,184,0.12)",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                      <span
                        style={{
                          width: 10,
                          height: 22,
                          borderRadius: 3,
                          background: ch.color,
                          flexShrink: 0,
                        }}
                      />
                      <i className={`fa-solid ${instMeta?.icon || "fa-music"}`} style={{ color: ch.color, fontSize: 12 }} />
                      <span style={{ fontSize: 12, fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {ch.name}
                      </span>
                    </div>

                    <div style={{ display: "flex", gap: 3 }} onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        title="Mute"
                        onClick={() => updateChannel(ch.id, { muted: !ch.muted })}
                        style={{
                          width: 24,
                          height: 22,
                          borderRadius: 4,
                          border: "none",
                          cursor: "pointer",
                          fontSize: 10,
                          fontWeight: 800,
                          background: ch.muted ? "#ef4444" : "#1e293b",
                          color: "#fff",
                        }}
                      >
                        M
                      </button>
                      <button
                        type="button"
                        title="Solo"
                        onClick={() => updateChannel(ch.id, { solo: !ch.solo })}
                        style={{
                          width: 24,
                          height: 22,
                          borderRadius: 4,
                          border: "none",
                          cursor: "pointer",
                          fontSize: 10,
                          fontWeight: 800,
                          background: ch.solo ? "#facc15" : "#1e293b",
                          color: ch.solo ? "#000" : "#fff",
                        }}
                      >
                        S
                      </button>
                    </div>

                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={ch.volume}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => updateChannel(ch.id, { volume: Number(e.target.value) })}
                      title={`Volume: ${Math.round(ch.volume * 100)}%`}
                      style={{ width: "100%" }}
                    />

                    {/* Mini overlay step activity bar */}
                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: `repeat(${pattern.steps}, 1fr)`,
                        gap: 2,
                        height: 18,
                      }}
                    >
                      {Array.from({ length: pattern.steps }, (_, st) => {
                        const has = (ch.notes[st]?.length || 0) > 0;
                        const isHead = activeStep === st;
                        return (
                          <div
                            key={st}
                            style={{
                              borderRadius: 3,
                              background: has
                                ? ch.color
                                : st % 4 === 0
                                  ? "rgba(148,163,184,0.18)"
                                  : "rgba(148,163,184,0.08)",
                              opacity: ch.muted ? 0.3 : has ? 0.95 : 1,
                              outline: isHead ? "1.5px solid #fff" : "none",
                            }}
                          />
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      title="Remove track"
                      disabled={pattern.channels.length <= 1}
                      onClick={(e) => {
                        e.stopPropagation();
                        removeChannel(ch.id);
                      }}
                      style={{
                        border: 0,
                        background: "transparent",
                        color: pattern.channels.length <= 1 ? "#334155" : "#94a3b8",
                        cursor: pattern.channels.length <= 1 ? "not-allowed" : "pointer",
                      }}
                    >
                      <i className="fa-solid fa-xmark" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Piano Roll / Drum Grid for Selected Channel */}
          {selectedChannel && (
            <div
              style={{
                background: "#0f172a",
                border: "1px solid rgba(148,163,184,0.18)",
                borderRadius: 10,
                padding: 10,
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  marginBottom: 8,
                  flexWrap: "wrap",
                  gap: 6,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ width: 10, height: 10, borderRadius: 99, background: selectedChannel.color }} />
                  <span style={{ fontWeight: 800, fontSize: 13 }}>
                    {selectedChannel.instrument === "drums" ? "Drum Step Sequencer" : "Piano Roll"} —{" "}
                    {selectedChannel.name}
                  </span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  {selectedChannel.instrument !== "drums" && (
                    <label style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 11, color: "#94a3b8", cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        checked={showGhosts}
                        onChange={(e) => setShowGhosts(e.target.checked)}
                      />
                      <span>Ghost Notes (Overlay)</span>
                    </label>
                  )}
                  <button
                    type="button"
                    onClick={() => clearChannelNotes(selectedChannel.id)}
                    style={{
                      padding: "3px 9px",
                      borderRadius: 6,
                      border: "1px solid rgba(239,68,68,0.35)",
                      background: "rgba(127,29,29,0.25)",
                      color: "#fca5a5",
                      fontSize: 11,
                      cursor: "pointer",
                    }}
                  >
                    Clear Track
                  </button>
                </div>
              </div>

              <div style={{ maxHeight: 330, overflowY: "auto", overflowX: "auto" }}>
                {selectedChannel.instrument === "drums" ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: pattern.steps * 28 + 90 }}>
                    {DRUM_ROWS.map((row) => (
                      <div
                        key={row.midi}
                        style={{
                          display: "grid",
                          gridTemplateColumns: `90px repeat(${pattern.steps}, 1fr)`,
                          gap: 3,
                          alignItems: "center",
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => seqRef.current?.previewNote("drums", row.midi, selectedChannel.volume)}
                          style={{
                            textAlign: "left",
                            padding: "6px 8px",
                            borderRadius: 6,
                            border: "1px solid rgba(148,163,184,0.2)",
                            background: "#020617",
                            color: "#f8fafc",
                            fontSize: 11,
                            fontWeight: 700,
                            cursor: "pointer",
                          }}
                        >
                          {row.label}
                        </button>
                        {Array.from({ length: pattern.steps }, (_, st) => {
                          const on = (selectedChannel.notes[st] || []).includes(row.midi);
                          const isHead = activeStep === st;
                          return (
                            <button
                              key={st}
                              type="button"
                              onClick={() => toggleNote(selectedChannel.id, st, row.midi, "drums")}
                              style={{
                                height: 28,
                                borderRadius: 5,
                                border: isHead
                                  ? "1.5px solid #fff"
                                  : st % 4 === 0
                                    ? "1px solid rgba(148,163,184,0.26)"
                                    : "1px solid rgba(148,163,184,0.1)",
                                background: on
                                  ? selectedChannel.color
                                  : Math.floor(st / 4) % 2 === 0
                                    ? "rgba(30,41,59,0.7)"
                                    : "rgba(15,23,42,0.85)",
                                cursor: "pointer",
                              }}
                            />
                          );
                        })}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: pattern.steps * 26 + 56 }}>
                    {PIANO_ROLL_NOTES.map((row) => (
                      <div
                        key={row.midi}
                        style={{
                          display: "grid",
                          gridTemplateColumns: `54px repeat(${pattern.steps}, 1fr)`,
                          gap: 2,
                          alignItems: "center",
                        }}
                      >
                        <button
                          type="button"
                          onClick={() =>
                            seqRef.current?.previewNote(selectedChannel.instrument, row.midi, selectedChannel.volume)
                          }
                          style={{
                            height: 20,
                            padding: "0 5px",
                            borderRadius: 4,
                            border: "1px solid rgba(148,163,184,0.2)",
                            background: row.black ? "#020617" : "#1e293b",
                            color: row.black ? "#94a3b8" : "#f8fafc",
                            fontSize: 10,
                            fontWeight: 700,
                            textAlign: "right",
                            cursor: "pointer",
                          }}
                        >
                          {row.name}
                        </button>
                        {Array.from({ length: pattern.steps }, (_, st) => {
                          const on = (selectedChannel.notes[st] || []).includes(row.midi);
                          const ghostColor = ghostMap.get(`${st}:${row.midi}`);
                          const isHead = activeStep === st;
                          return (
                            <button
                              key={st}
                              type="button"
                              onClick={() => toggleNote(selectedChannel.id, st, row.midi, selectedChannel.instrument)}
                              style={{
                                height: 20,
                                borderRadius: 3,
                                border: isHead
                                  ? "1px solid #fff"
                                  : st % 4 === 0
                                    ? "1px solid rgba(148,163,184,0.22)"
                                    : "1px solid rgba(148,163,184,0.07)",
                                background: on
                                  ? selectedChannel.color
                                  : ghostColor
                                    ? `${ghostColor}38`
                                    : row.black
                                      ? "rgba(2,6,23,0.75)"
                                      : "rgba(30,41,59,0.5)",
                                cursor: "pointer",
                              }}
                            />
                          );
                        })}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ==================== TAB 2: COMMUNITY MUSIC LIBRARY ==================== */}
      {subTab === "library" && (
        <div style={{ padding: 14 }}>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginBottom: 12 }}>
            <span style={{ fontWeight: 800, fontSize: 14 }}>Community Music Releases</span>
            {["all", "Synthwave", "Lo-Fi", "Hip-Hop / Trap", "Chiptune", "Electronic"].map((g) => (
              <button
                key={g}
                type="button"
                onClick={() => setGenreFilter(g)}
                style={{
                  padding: "4px 10px",
                  borderRadius: 999,
                  border: "none",
                  cursor: "pointer",
                  fontSize: 11,
                  fontWeight: 700,
                  background: genreFilter === g ? "#a855f7" : "rgba(30,41,59,0.8)",
                  color: "#fff",
                }}
              >
                {g}
              </button>
            ))}
            <button
              type="button"
              onClick={() => void fetchMusicData()}
              style={{
                marginLeft: "auto",
                padding: "4px 10px",
                borderRadius: 8,
                border: "1px solid rgba(148,163,184,0.25)",
                background: "#0f172a",
                color: "#cbd5e1",
                fontSize: 11,
                cursor: "pointer",
              }}
            >
              <i className="fa-solid fa-rotate" /> Refresh
            </button>
          </div>

          {loadingLibrary ? (
            <div style={{ padding: 30, textAlign: "center", color: "#94a3b8" }}>Loading music library...</div>
          ) : filteredTracks.length === 0 ? (
            <div style={{ padding: 36, textAlign: "center", color: "#94a3b8" }}>
              No tracks published in this genre yet. Make a beat in the Synth DAW and hit <b>Publish Track</b>!
            </div>
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(270px, 1fr))", gap: 10 }}>
              {filteredTracks.map((tr) => {
                const isPlayingThis = playingTrackId === tr.id;
                const liked = Array.isArray(tr.likedBy) && tr.likedBy.includes(username.toLowerCase());
                return (
                  <div
                    key={tr.id}
                    style={{
                      background: "#0f172a",
                      border: isPlayingThis ? "1px solid #c084fc" : "1px solid rgba(148,163,184,0.18)",
                      borderRadius: 12,
                      padding: 12,
                      display: "flex",
                      flexDirection: "column",
                      gap: 8,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <button
                        type="button"
                        onClick={() => togglePlayCommunityTrack(tr)}
                        style={{
                          width: 38,
                          height: 38,
                          borderRadius: 999,
                          border: "none",
                          cursor: "pointer",
                          background: isPlayingThis
                            ? "linear-gradient(135deg,#ef4444,#b91c1c)"
                            : `linear-gradient(135deg,${tr.studioColor || "#a855f7"},#6366f1)`,
                          color: "#fff",
                          fontSize: 14,
                          flexShrink: 0,
                        }}
                      >
                        <i className={`fa-solid ${isPlayingThis ? "fa-stop" : "fa-play"}`} />
                      </button>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontWeight: 800, fontSize: 14, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {tr.title}
                        </div>
                        <div style={{ fontSize: 11, color: "#94a3b8" }}>
                          <span style={{ color: tr.studioColor || "#c084fc", fontWeight: 700 }}>{tr.studioName}</span> · @{tr.author}
                        </div>
                      </div>
                    </div>

                    {tr.description && (
                      <div style={{ fontSize: 11, color: "#cbd5e1", lineHeight: 1.4 }}>{tr.description}</div>
                    )}

                    <div style={{ display: "flex", flexWrap: "wrap", gap: 5, fontSize: 10 }}>
                      <span style={{ padding: "2px 7px", borderRadius: 99, background: "rgba(168,85,247,0.2)", color: "#e9d5ff" }}>
                        {tr.genre}
                      </span>
                      <span style={{ padding: "2px 7px", borderRadius: 99, background: "rgba(30,41,59,0.9)", color: "#cbd5e1" }}>
                        {tr.bpm} BPM
                      </span>
                      <span style={{ padding: "2px 7px", borderRadius: 99, background: "rgba(30,41,59,0.9)", color: "#cbd5e1" }}>
                        {tr.pattern?.channels?.length || 1} layers
                      </span>
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: "auto", paddingTop: 4 }}>
                      <button
                        type="button"
                        onClick={() => void handleLikeTrack(tr)}
                        style={{
                          padding: "4px 9px",
                          borderRadius: 7,
                          border: "1px solid rgba(148,163,184,0.2)",
                          background: liked ? "rgba(236,72,153,0.25)" : "transparent",
                          color: liked ? "#f472b6" : "#cbd5e1",
                          fontSize: 11,
                          cursor: "pointer",
                        }}
                      >
                        <i className="fa-solid fa-heart" /> {tr.likes || 0}
                      </button>
                      <span style={{ fontSize: 11, color: "#64748b" }}>
                        <i className="fa-solid fa-headphones" /> {tr.plays || 0}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleRemixTrack(tr)}
                        style={{
                          marginLeft: "auto",
                          padding: "4px 10px",
                          borderRadius: 7,
                          border: "1px solid rgba(168,85,247,0.4)",
                          background: "rgba(168,85,247,0.16)",
                          color: "#e9d5ff",
                          fontSize: 11,
                          fontWeight: 700,
                          cursor: "pointer",
                        }}
                      >
                        <i className="fa-solid fa-wand-magic-sparkles" /> Remix
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ==================== TAB 3: SEPARATE MUSIC STUDIOS / RECORD LABELS ==================== */}
      {subTab === "label" && (
        <div style={{ padding: 14, display: "grid", gridTemplateColumns: "minmax(260px, 360px) 1fr", gap: 14 }}>
          <div
            style={{
              background: "#0f172a",
              border: "1px solid rgba(168,85,247,0.3)",
              borderRadius: 12,
              padding: 14,
              display: "flex",
              flexDirection: "column",
              gap: 10,
            }}
          >
            <div style={{ fontWeight: 800, fontSize: 15 }}>
              <i className="fa-solid fa-record-vinyl" style={{ color: "#c084fc" }} />{" "}
              {myMusicStudio ? "Edit Your Music Studio" : "Create Your Music Studio"}
            </div>
            <div style={{ fontSize: 11, color: "#94a3b8" }}>
              Music Studios (Record Labels) are completely separate from Game Studios. All synth tracks you publish will be released under your Music Studio!
            </div>
            <input
              type="text"
              placeholder="Music Studio / Label Name (e.g. Midnight Records)"
              value={labelName}
              onChange={(e) => setLabelName(e.target.value)}
              style={{
                padding: "8px 10px",
                borderRadius: 8,
                border: "1px solid rgba(148,163,184,0.28)",
                background: "#020617",
                color: "#fff",
                fontSize: 12,
              }}
            />
            <textarea
              placeholder="Bio / sound style..."
              rows={3}
              value={labelDesc}
              onChange={(e) => setLabelDesc(e.target.value)}
              style={{
                padding: "8px 10px",
                borderRadius: 8,
                border: "1px solid rgba(148,163,184,0.28)",
                background: "#020617",
                color: "#fff",
                fontSize: 12,
                resize: "none",
              }}
            />
            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
              <span style={{ color: "#94a3b8" }}>Studio Accent Color</span>
              <input
                type="color"
                value={labelColor}
                onChange={(e) => setLabelColor(e.target.value)}
                style={{ width: 34, height: 24, border: 0, background: "transparent" }}
              />
            </label>
            <button
              type="button"
              disabled={savingLabel || !labelName.trim()}
              onClick={() => void handleSaveLabel()}
              style={{
                padding: "8px 14px",
                borderRadius: 8,
                border: "none",
                background: "linear-gradient(135deg,#a855f7,#ec4899)",
                color: "#fff",
                fontWeight: 800,
                cursor: "pointer",
                fontSize: 12,
              }}
            >
              {savingLabel ? "Saving..." : myMusicStudio ? "Update Music Studio" : "Create Music Studio"}
            </button>
          </div>

          <div
            style={{
              background: "#0f172a",
              border: "1px solid rgba(148,163,184,0.18)",
              borderRadius: 12,
              padding: 14,
            }}
          >
            <div style={{ fontWeight: 800, fontSize: 14, marginBottom: 10 }}>
              All Music Studios ({musicStudios.length})
            </div>
            {musicStudios.length === 0 ? (
              <div style={{ color: "#94a3b8", fontSize: 12 }}>No Music Studios created yet — be the first!</div>
            ) : (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 8 }}>
                {musicStudios.map((st) => {
                  const count = tracks.filter((t) => t.studioId === st.id).length;
                  return (
                    <div
                      key={st.id}
                      style={{
                        padding: 10,
                        borderRadius: 10,
                        background: "rgba(2,6,23,0.65)",
                        border: `1px solid ${st.color || "#a855f7"}55`,
                      }}
                    >
                      <div style={{ fontWeight: 800, fontSize: 13, color: st.color || "#c084fc" }}>{st.name}</div>
                      <div style={{ fontSize: 11, color: "#94a3b8", marginBottom: 4 }}>
                        by @{st.owner} · {count} track{count === 1 ? "" : "s"}
                      </div>
                      {st.description && <div style={{ fontSize: 11, color: "#cbd5e1" }}>{st.description}</div>}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Publish Track Modal */}
      {publishOpen && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            zIndex: 30,
            background: "rgba(2,6,23,0.8)",
            backdropFilter: "blur(6px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <div
            style={{
              width: 390,
              background: "#0f172a",
              border: "1px solid rgba(168,85,247,0.45)",
              borderRadius: 14,
              padding: 18,
              display: "flex",
              flexDirection: "column",
              gap: 10,
            }}
          >
            <div style={{ fontSize: 16, fontWeight: 800, color: "#fff" }}>
              <i className="fa-solid fa-compact-disc" style={{ color: "#c084fc" }} /> Publish Music Track
            </div>
            <div style={{ fontSize: 12, color: "#94a3b8" }}>
              Music Studio:{" "}
              <b style={{ color: myMusicStudio?.color || "#c084fc" }}>
                {myMusicStudio?.name || `${username} Records`}
              </b>
            </div>
            <input
              type="text"
              placeholder="Track Title"
              value={trackTitle}
              onChange={(e) => setTrackTitle(e.target.value)}
              style={{
                padding: "8px 10px",
                borderRadius: 8,
                border: "1px solid rgba(148,163,184,0.3)",
                background: "#020617",
                color: "#fff",
                fontSize: 13,
              }}
            />
            <select
              value={trackGenre}
              onChange={(e) => setTrackGenre(e.target.value)}
              style={{
                padding: "8px 10px",
                borderRadius: 8,
                border: "1px solid rgba(148,163,184,0.3)",
                background: "#020617",
                color: "#fff",
                fontSize: 12,
              }}
            >
              <option value="Synthwave">Synthwave</option>
              <option value="Lo-Fi">Lo-Fi</option>
              <option value="Hip-Hop / Trap">Hip-Hop / Trap</option>
              <option value="Chiptune">Chiptune</option>
              <option value="Electronic">Electronic</option>
            </select>
            <textarea
              placeholder="Description..."
              rows={2}
              value={trackDesc}
              onChange={(e) => setTrackDesc(e.target.value)}
              style={{
                padding: "8px 10px",
                borderRadius: 8,
                border: "1px solid rgba(148,163,184,0.3)",
                background: "#020617",
                color: "#fff",
                fontSize: 12,
                resize: "none",
              }}
            />
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button
                type="button"
                onClick={() => setPublishOpen(false)}
                style={{
                  padding: "7px 14px",
                  borderRadius: 8,
                  border: "1px solid rgba(148,163,184,0.3)",
                  background: "transparent",
                  color: "#cbd5e1",
                  cursor: "pointer",
                  fontSize: 12,
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={publishing || !trackTitle.trim()}
                onClick={() => void handlePublishTrack()}
                style={{
                  padding: "7px 16px",
                  borderRadius: 8,
                  border: "none",
                  background: "linear-gradient(135deg,#a855f7,#ec4899)",
                  color: "#fff",
                  fontWeight: 800,
                  cursor: publishing ? "wait" : "pointer",
                  fontSize: 12,
                }}
              >
                {publishing ? "Publishing..." : "Publish Track"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default MusicStudioTab;
