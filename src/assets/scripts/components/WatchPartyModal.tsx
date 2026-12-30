import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { getActiveUsername } from "../core/liveClient.ts";

export interface WatchPartyCardData {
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

interface WatchPartyParticipant {
  username: string;
  isHost: boolean;
  avatarUrl?: string;
  avatarColor?: string;
}

interface WatchPartyState {
  id: string;
  host: string;
  mediaKind: "movie" | "tv" | "anime";
  mediaId: number;
  title: string;
  cover?: string;
  season: number;
  episode: number;
  audio: "sub" | "dub";
  state: "waiting" | "playing";
  position: number;
  livePosition: number;
  updatedAt: number;
  participants: WatchPartyParticipant[];
}

function getAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  try {
    const tok = localStorage.getItem("auth_token") || localStorage.getItem("cloudsync_token") || "";
    if (tok) headers["Authorization"] = `Bearer ${tok}`;
  } catch {}
  return headers;
}

function colorFromName(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return `hsl(${h % 360}, 62%, 52%)`;
}

function formatSec(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  if (h > 0) return `${h}:${m < 10 ? "0" : ""}${m}:${s < 10 ? "0" : ""}${s}`;
  return `${m}:${s < 10 ? "0" : ""}${s}`;
}

export default function WatchPartyModal() {
  const [open, setOpen] = useState(false);
  const [roomId, setRoomId] = useState("");
  const [fallbackCard, setFallbackCard] = useState<WatchPartyCardData | null>(null);
  const [party, setParty] = useState<WatchPartyState | null>(null);
  const [actorName, setActorName] = useState<string>(() => getActiveUsername() || "guest");
  const [localPos, setLocalPos] = useState(0);
  const [localDur, setLocalDur] = useState(0);
  const [playerReady, setPlayerReady] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const localPosRef = useRef(0);
  const lastSyncSentAtRef = useRef(0);
  const lastAppliedStateRef = useRef<string>("");
  const partyRef = useRef<WatchPartyState | null>(null);
  partyRef.current = party;

  const isHost = useMemo(() => {
    if (!party) return false;
    return party.host.toLowerCase() === actorName.toLowerCase();
  }, [party, actorName]);

  const sendTakoCommand = useCallback((name: string, data?: unknown) => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    try {
      win.postMessage(
        data !== undefined
          ? { tako: 1, kind: "command", name, data }
          : { tako: 1, kind: "command", name },
        "*",
      );
    } catch {}
  }, []);

  const joinRoom = useCallback(async (rid: string, card: WatchPartyCardData | null) => {
    setError("");
    try {
      const r = await fetch(`/api/watchparty/${encodeURIComponent(rid)}/join`, {
        method: "POST",
        headers: getAuthHeaders(),
        body: JSON.stringify({
          username: getActiveUsername() || "",
          fallbackCard: card || undefined,
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d?.ok || !d?.party) {
        setError(d?.error || "Could not join watch party");
        return;
      }
      if (d.actor) setActorName(String(d.actor));
      setParty(d.party);
    } catch {
      setError("Network error joining watch party");
    }
  }, []);

  const leaveRoom = useCallback(async (rid: string) => {
    if (!rid) return;
    try {
      await fetch(`/api/watchparty/${encodeURIComponent(rid)}/leave`, {
        method: "POST",
        headers: getAuthHeaders(),
        body: JSON.stringify({ username: getActiveUsername() || "" }),
      });
    } catch {}
  }, []);

  const sendHostControl = useCallback(
    async (
      action: "play" | "pause" | "seek" | "episode" | "audio" | "sync",
      extra: { position?: number; season?: number; episode?: number; audio?: "sub" | "dub" } = {},
    ) => {
      if (!roomId) return;
      if (action !== "sync") setBusy(true);
      try {
        const r = await fetch(`/api/watchparty/${encodeURIComponent(roomId)}/control`, {
          method: "POST",
          headers: getAuthHeaders(),
          body: JSON.stringify({ action, ...extra }),
        });
        const d = await r.json().catch(() => ({}));
        if (r.ok && d?.ok && d?.party) {
          setParty(d.party);
        }
      } catch {}
      if (action !== "sync") setBusy(false);
    },
    [roomId],
  );

  // Open event listener (from Chat Watch Party card or creating a party)
  useEffect(() => {
    const onOpen = (ev: Event) => {
      const detail = (ev as CustomEvent<{ roomId?: string; card?: WatchPartyCardData }>).detail;
      if (!detail?.roomId) return;
      setRoomId(detail.roomId);
      setFallbackCard(detail.card || null);
      setPlayerReady(false);
      setLocalPos(0);
      setLocalDur(0);
      lastAppliedStateRef.current = "";
      setOpen(true);
      void joinRoom(detail.roomId, detail.card || null);
    };
    window.addEventListener("openWatchParty", onOpen);
    document.addEventListener("openWatchParty", onOpen);
    return () => {
      window.removeEventListener("openWatchParty", onOpen);
      document.removeEventListener("openWatchParty", onOpen);
    };
  }, [joinRoom]);

  // Close handler + Escape key
  const handleClose = useCallback(() => {
    const rid = roomId;
    setOpen(false);
    setParty(null);
    setRoomId("");
    setPlayerReady(false);
    if (rid) void leaveRoom(rid);
  }, [roomId, leaveRoom]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") handleClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, handleClose]);

  // Real-time SSE updates + gentle presence heartbeat while open
  useEffect(() => {
    if (!open || !roomId) return;
    const onWpEvent = (ev: Event) => {
      const detail = (ev as CustomEvent<{ roomId?: string; party?: WatchPartyState }>).detail;
      if (detail?.roomId === roomId && detail.party) {
        setParty(detail.party);
      }
    };
    window.addEventListener("sunshine-watchparty-event", onWpEvent);

    const hb = window.setInterval(() => {
      void joinRoom(roomId, fallbackCard);
    }, 15000);

    return () => {
      window.removeEventListener("sunshine-watchparty-event", onWpEvent);
      window.clearInterval(hb);
    };
  }, [open, roomId, fallbackCard, joinRoom]);

  // Compute Tako player iframe src
  const playerSrc = useMemo(() => {
    if (!party) return "";
    const startSec = Math.max(0, Math.floor(party.livePosition || 0));
    const autoplay = party.state === "playing" ? "true" : "false";
    if (party.mediaKind === "movie") {
      return `/stream/play/movie/${party.mediaId}?autoplay=${autoplay}&start=${startSec}&resume=false`;
    }
    if (party.mediaKind === "tv") {
      return `/stream/play/tv/${party.mediaId}/${party.season || 1}/${party.episode || 1}?autoplay=${autoplay}&start=${startSec}&resume=false&next=false`;
    }
    return `/stream/play/anime/${party.mediaId}/${party.episode || 1}?audio=${party.audio || "sub"}&autoplay=${autoplay}&start=${startSec}&resume=false&next=false`;
  }, [party?.id, party?.mediaKind, party?.mediaId, party?.season, party?.episode, party?.audio]);

  // Apply synced play/pause/seek commands to Tako iframe whenever party state updates
  useEffect(() => {
    if (!open || !party || !playerReady) return;
    const sig = `${party.state}:${party.updatedAt}`;
    const drift = Math.abs(localPosRef.current - (party.livePosition || 0));

    if (party.state === "waiting") {
      sendTakoCommand("pause");
      lastAppliedStateRef.current = sig;
      return;
    }

    if (party.state === "playing") {
      if (lastAppliedStateRef.current !== sig || drift > 2.8) {
        if (drift > 2.2) {
          sendTakoCommand("seek", Math.max(0, party.livePosition || 0));
        }
        sendTakoCommand("play");
        lastAppliedStateRef.current = sig;
      }
    }
  }, [open, party, playerReady, sendTakoCommand]);

  // Listen to Tako player events (ready, progress, play, pause, episode)
  useEffect(() => {
    if (!open) return;
    const onMsg = (ev: MessageEvent) => {
      if (ev.source !== iframeRef.current?.contentWindow) return;
      const msg = ev.data as { tako?: number; kind?: string; name?: string; data?: Record<string, unknown> } | null;
      if (!msg || msg.tako !== 1 || msg.kind !== "event") return;

      const cur = partyRef.current;
      if (msg.name === "ready") {
        setPlayerReady(true);
        if (cur) {
          if (cur.state === "playing") {
            if (cur.livePosition > 1) sendTakoCommand("seek", cur.livePosition);
            sendTakoCommand("play");
          } else {
            sendTakoCommand("pause");
          }
        }
      } else if (msg.name === "progress" && msg.data) {
        const pos = Number(msg.data.position || 0);
        const dur = Number(msg.data.duration || 0);
        if (Number.isFinite(pos)) {
          localPosRef.current = pos;
          setLocalPos(pos);
        }
        if (Number.isFinite(dur) && dur > 0) setLocalDur(dur);

        // Host broadcasts position heartbeat every 2.5s while playing
        if (cur && cur.host.toLowerCase() === actorName.toLowerCase() && cur.state === "playing") {
          const now = Date.now();
          if (now - lastSyncSentAtRef.current > 2500) {
            lastSyncSentAtRef.current = now;
            void sendHostControl("sync", { position: pos });
          }
        }
      } else if (msg.name === "pause") {
        // If host manually pauses inside the player, pause & show waiting screen for everyone
        if (cur && cur.host.toLowerCase() === actorName.toLowerCase() && cur.state === "playing") {
          void sendHostControl("pause", { position: localPosRef.current });
        }
      } else if (msg.name === "play") {
        if (cur && cur.host.toLowerCase() === actorName.toLowerCase() && cur.state === "waiting") {
          void sendHostControl("play", { position: localPosRef.current });
        } else if (cur && cur.host.toLowerCase() !== actorName.toLowerCase() && cur.state === "waiting") {
          // Guests cannot play while waiting for host
          sendTakoCommand("pause");
        }
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [open, actorName, sendTakoCommand, sendHostControl]);

  if (!open) return null;

  const isWaiting = !party || party.state === "waiting";
  const mediaBadge =
    party?.mediaKind === "tv"
      ? `S${party.season} E${party.episode}`
      : party?.mediaKind === "anime"
        ? `ep ${party.episode} · ${party.audio}`
        : "movie";

  return (
    <div class="watchparty-backdrop" role="dialog" aria-label="Watch Party">
      <div class="watchparty-modal">
        {/* Top Header */}
        <div class="watchparty-topbar">
          <div class="watchparty-topbar-left">
            <span class="watchparty-live-pill">
              <i class="fa-solid fa-clapperboard"></i>
              <span>watch party</span>
            </span>
            <div class="watchparty-title-wrap">
              <span class="watchparty-title">{party?.title || fallbackCard?.title || "loading..."}</span>
              {party && <span class="watchparty-meta-pill">{mediaBadge}</span>}
              {party && <span class="watchparty-host-tag">host: @{party.host}</span>}
            </div>
          </div>
          <div class="watchparty-topbar-right">
            {party && (
              <span class="watchparty-time-pill">
                {formatSec(localPos || party.livePosition || 0)}
                {localDur > 0 ? ` / ${formatSec(localDur)}` : ""}
              </span>
            )}
            <button type="button" class="watchparty-close-btn" onClick={handleClose} title="Leave watch party">
              <i class="fa-solid fa-xmark"></i>
            </button>
          </div>
        </div>

        {error && <div class="stream-error" style={{ margin: "0 16px" }}>{error}</div>}

        {/* Main Body: Video Stage + Right Side Rail (Profile Icons + Host Controls) */}
        <div class="watchparty-body">
          <div class="watchparty-stage">
            {playerSrc && (
              <iframe
                ref={iframeRef}
                key={`${party?.id}:${party?.mediaKind}:${party?.mediaId}:${party?.season}:${party?.episode}:${party?.audio}`}
                src={playerSrc}
                title={party?.title || "Watch Party Player"}
                allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
                allowFullScreen
              />
            )}

            {/* Waiting for the host to start overlay (shown when paused/waiting for everyone) */}
            {isWaiting && (
              <div class="watchparty-waiting-overlay">
                {(party?.cover || fallbackCard?.cover) && (
                  <div
                    class="watchparty-waiting-bg"
                    style={{ backgroundImage: `url("${party?.cover || fallbackCard?.cover}")` }}
                  />
                )}
                <div class="watchparty-waiting-card">
                  <div class="watchparty-waiting-pulse">
                    <i class="fa-solid fa-film"></i>
                  </div>
                  <h3>waiting for the host to start</h3>
                  <p>
                    {isHost
                      ? "press play to start synced playback & audio for everyone in the room."
                      : `waiting for @${party?.host || fallbackCard?.host || "host"} to start playback...`}
                  </p>
                  {isHost && party && (
                    <button
                      type="button"
                      class="watchparty-start-btn"
                      disabled={busy}
                      onClick={() => {
                        sendTakoCommand("play");
                        void sendHostControl("play", { position: localPosRef.current || party.position || 0 });
                      }}
                    >
                      <i class="fa-solid fa-play"></i>
                      <span>{party.position > 1 ? "resume watch party" : "start watch party"}</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Right Side Menu: Profile Icons (just icons) + Host Playback Controls */}
          <aside class="watchparty-side-rail">
            <div class="watchparty-avatars-list" title="Watching together">
              {(party?.participants || []).map((p) => (
                <div
                  key={p.username}
                  class={`watchparty-avatar-icon${p.isHost ? " is-host" : ""}`}
                  title={p.isHost ? `@${p.username} (host)` : `@${p.username}`}
                  style={!p.avatarUrl ? { background: p.avatarColor || colorFromName(p.username) } : undefined}
                >
                  {p.avatarUrl ? (
                    <img src={p.avatarUrl} alt={p.username} />
                  ) : (
                    <span>{p.username.slice(0, 1).toUpperCase()}</span>
                  )}
                  {p.isHost && (
                    <span class="watchparty-crown-dot">
                      <i class="fa-solid fa-crown"></i>
                    </span>
                  )}
                </div>
              ))}
            </div>

            {isHost && party && (
              <div class="watchparty-host-controls">
                <button
                  type="button"
                  class={`watchparty-ctrl-btn primary${party.state === "playing" ? " is-playing" : ""}`}
                  disabled={busy}
                  title={party.state === "playing" ? "Pause (shows waiting screen)" : "Play / Start for everyone"}
                  onClick={() => {
                    if (party.state === "playing") {
                      sendTakoCommand("pause");
                      void sendHostControl("pause", { position: localPosRef.current || party.livePosition || 0 });
                    } else {
                      sendTakoCommand("play");
                      void sendHostControl("play", { position: localPosRef.current || party.position || 0 });
                    }
                  }}
                >
                  <i class={`fa-solid ${party.state === "playing" ? "fa-pause" : "fa-play"}`}></i>
                </button>

                <button
                  type="button"
                  class="watchparty-ctrl-btn"
                  disabled={busy}
                  title="Rewind 10s for everyone"
                  onClick={() => {
                    const nextPos = Math.max(0, (localPosRef.current || party.livePosition || 0) - 10);
                    sendTakoCommand("seek", nextPos);
                    void sendHostControl("seek", { position: nextPos });
                  }}
                >
                  <i class="fa-solid fa-rotate-left"></i>
                </button>

                <button
                  type="button"
                  class="watchparty-ctrl-btn"
                  disabled={busy}
                  title="Forward 10s for everyone"
                  onClick={() => {
                    const nextPos = (localPosRef.current || party.livePosition || 0) + 10;
                    sendTakoCommand("seek", nextPos);
                    void sendHostControl("seek", { position: nextPos });
                  }}
                >
                  <i class="fa-solid fa-rotate-right"></i>
                </button>

                <button
                  type="button"
                  class="watchparty-ctrl-btn"
                  disabled={busy}
                  title="Resync everyone to your timestamp"
                  onClick={() => void sendHostControl("seek", { position: localPosRef.current || party.livePosition || 0 })}
                >
                  <i class="fa-solid fa-arrows-rotate"></i>
                </button>

                {(party.mediaKind === "tv" || party.mediaKind === "anime") && (
                  <>
                    <button
                      type="button"
                      class="watchparty-ctrl-btn"
                      disabled={busy || (party.episode || 1) <= 1}
                      title="Previous episode"
                      onClick={() =>
                        void sendHostControl("episode", {
                          season: party.season,
                          episode: Math.max(1, (party.episode || 1) - 1),
                        })
                      }
                    >
                      <i class="fa-solid fa-backward-step"></i>
                    </button>
                    <button
                      type="button"
                      class="watchparty-ctrl-btn"
                      disabled={busy}
                      title="Next episode"
                      onClick={() =>
                        void sendHostControl("episode", {
                          season: party.season,
                          episode: (party.episode || 1) + 1,
                        })
                      }
                    >
                      <i class="fa-solid fa-forward-step"></i>
                    </button>
                  </>
                )}

                {party.mediaKind === "anime" && (
                  <button
                    type="button"
                    class="watchparty-ctrl-btn watchparty-ctrl-text"
                    disabled={busy}
                    title="Switch Sub / Dub for everyone"
                    onClick={() =>
                      void sendHostControl("audio", { audio: party.audio === "sub" ? "dub" : "sub" })
                    }
                  >
                    {party.audio}
                  </button>
                )}
              </div>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
}
