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

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    { urls: "stun:stun2.l.google.com:19302" },
  ],
};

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

export default function WatchPartyModal() {
  const [open, setOpen] = useState(false);
  const [roomId, setRoomId] = useState("");
  const [fallbackCard, setFallbackCard] = useState<WatchPartyCardData | null>(null);
  const [party, setParty] = useState<WatchPartyState | null>(null);
  const [actorName, setActorName] = useState<string>(() => getActiveUsername() || "guest");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // Host capture & Guest remote stream state
  const [isCapturing, setIsCapturing] = useState(false);
  const [guestConnected, setGuestConnected] = useState(false);
  const [guestMuted, setGuestMuted] = useState(false);
  const [guestVolume, setGuestVolume] = useState(0.95);
  const [needsAudioTap, setNeedsAudioTap] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const hostStreamRef = useRef<MediaStream | null>(null);
  const hostPeersRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const guestPeerRef = useRef<RTCPeerConnection | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const partyRef = useRef<WatchPartyState | null>(null);
  partyRef.current = party;
  const roomIdRef = useRef("");
  roomIdRef.current = roomId;
  const actorNameRef = useRef(actorName);
  actorNameRef.current = actorName;

  const isHost = useMemo(() => {
    if (!party) return false;
    return party.host.toLowerCase() === actorName.toLowerCase();
  }, [party, actorName]);
  const isHostRef = useRef(isHost);
  isHostRef.current = isHost;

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

  const sendSignal = useCallback(async (to: string, signalType: string, payload: unknown) => {
    const rid = roomIdRef.current;
    if (!rid || !to) return;
    try {
      await fetch(`/api/watchparty/${encodeURIComponent(rid)}/signal`, {
        method: "POST",
        headers: getAuthHeaders(),
        body: JSON.stringify({ to, signalType, payload }),
      });
    } catch {}
  }, []);

  const sendHostControl = useCallback(
    async (
      action: "play" | "pause" | "episode" | "audio",
      extra: { season?: number; episode?: number; audio?: "sub" | "dub" } = {},
    ) => {
      const rid = roomIdRef.current;
      if (!rid) return;
      setBusy(true);
      try {
        const r = await fetch(`/api/watchparty/${encodeURIComponent(rid)}/control`, {
          method: "POST",
          headers: getAuthHeaders(),
          body: JSON.stringify({ action, ...extra }),
        });
        const d = await r.json().catch(() => ({}));
        if (r.ok && d?.ok && d?.party) {
          setParty(d.party);
        }
      } catch {}
      setBusy(false);
    },
    [],
  );

  // Stop & clean up all WebRTC connections + capture stream
  const teardownWebRtc = useCallback(() => {
    for (const pc of hostPeersRef.current.values()) {
      try { pc.close(); } catch {}
    }
    hostPeersRef.current.clear();
    if (guestPeerRef.current) {
      try { guestPeerRef.current.close(); } catch {}
      guestPeerRef.current = null;
    }
    if (hostStreamRef.current) {
      for (const t of hostStreamRef.current.getTracks()) {
        try { t.stop(); } catch {}
      }
      hostStreamRef.current = null;
    }
    remoteStreamRef.current = null;
    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = null;
    }
    setIsCapturing(false);
    setGuestConnected(false);
    setNeedsAudioTap(false);
  }, []);

  // Host: create an RTCPeerConnection and send an SDP offer to a specific guest
  const hostConnectToGuest = useCallback(
    async (guestUsername: string) => {
      const stream = hostStreamRef.current;
      if (!stream || !guestUsername) return;
      const gKey = guestUsername.toLowerCase();
      if (gKey === actorNameRef.current.toLowerCase()) return;

      const existing = hostPeersRef.current.get(gKey);
      if (existing) {
        try { existing.close(); } catch {}
        hostPeersRef.current.delete(gKey);
      }

      const pc = new RTCPeerConnection(RTC_CONFIG);
      hostPeersRef.current.set(gKey, pc);

      for (const track of stream.getTracks()) {
        pc.addTrack(track, stream);
      }

      pc.onicecandidate = (ev) => {
        if (ev.candidate) {
          void sendSignal(guestUsername, "ice", ev.candidate.toJSON());
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "failed" || pc.connectionState === "closed") {
          if (hostPeersRef.current.get(gKey) === pc) {
            hostPeersRef.current.delete(gKey);
          }
        }
      };

      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await sendSignal(guestUsername, "offer", pc.localDescription);
      } catch {}
    },
    [sendSignal],
  );

  // Host: capture the Watch Party frame (preferring current tab + audio, cropping to stage if supported)
  const ensureHostScreenCapture = useCallback(async (): Promise<boolean> => {
    if (hostStreamRef.current && hostStreamRef.current.getVideoTracks().some((t) => t.readyState === "live")) {
      for (const t of hostStreamRef.current.getTracks()) t.enabled = true;
      setIsCapturing(true);
      return true;
    }
    setError("");
    try {
      const constraints: Record<string, unknown> = {
        video: { frameRate: { ideal: 30, max: 60 } },
        audio: true,
        preferCurrentTab: true,
        selfBrowserSurface: "include",
        systemAudio: "include",
      };
      const stream = await navigator.mediaDevices.getDisplayMedia(constraints as DisplayMediaStreamOptions);

      // If browser supports Region Capture (Chrome/Edge), auto-crop to ONLY the video player frame!
      try {
        const CropTargetCtor = (window as unknown as { CropTarget?: { fromElement: (el: Element) => Promise<unknown> } }).CropTarget;
        const vTrack = stream.getVideoTracks()[0] as MediaStreamTrack & { cropTo?: (t: unknown) => Promise<void> };
        if (CropTargetCtor && stageRef.current && typeof vTrack?.cropTo === "function") {
          const target = await CropTargetCtor.fromElement(stageRef.current);
          await vTrack.cropTo(target);
        }
      } catch {}

      hostStreamRef.current = stream;
      setIsCapturing(true);

      const vTrack = stream.getVideoTracks()[0];
      if (vTrack) {
        vTrack.onended = () => {
          hostStreamRef.current = null;
          setIsCapturing(false);
          for (const pc of hostPeersRef.current.values()) {
            try { pc.close(); } catch {}
          }
          hostPeersRef.current.clear();
          void sendHostControl("pause");
        };
      }
      return true;
    } catch {
      setError("Please share this tab (with audio) when prompted so guests receive your synced video & audio.");
      return false;
    }
  }, [sendHostControl]);

  // Host: Start / Resume watch party (captures screen & streams to all guests)
  const handleHostPlay = useCallback(async () => {
    const ok = await ensureHostScreenCapture();
    if (!ok) return;
    sendTakoCommand("play");
    await sendHostControl("play");

    // Push stream to every guest currently in the room
    const cur = partyRef.current;
    if (cur) {
      for (const p of cur.participants) {
        if (p.username.toLowerCase() !== actorNameRef.current.toLowerCase()) {
          void hostConnectToGuest(p.username);
        }
      }
    }
  }, [ensureHostScreenCapture, sendTakoCommand, sendHostControl, hostConnectToGuest]);

  // Host: Pause watch party (pauses video & returns guests to "waiting for host to start" screen)
  const handleHostPause = useCallback(async () => {
    sendTakoCommand("pause");
    if (hostStreamRef.current) {
      for (const t of hostStreamRef.current.getTracks()) t.enabled = false;
    }
    await sendHostControl("pause");
  }, [sendTakoCommand, sendHostControl]);

  // Join / Leave room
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

  // Open event listener
  useEffect(() => {
    const onOpen = (ev: Event) => {
      const detail = (ev as CustomEvent<{ roomId?: string; card?: WatchPartyCardData }>).detail;
      if (!detail?.roomId) return;
      teardownWebRtc();
      setRoomId(detail.roomId);
      setFallbackCard(detail.card || null);
      setOpen(true);
      void joinRoom(detail.roomId, detail.card || null);
    };
    window.addEventListener("openWatchParty", onOpen);
    document.addEventListener("openWatchParty", onOpen);
    return () => {
      window.removeEventListener("openWatchParty", onOpen);
      document.removeEventListener("openWatchParty", onOpen);
    };
  }, [joinRoom, teardownWebRtc]);

  const handleClose = useCallback(() => {
    const rid = roomIdRef.current;
    if (isHostRef.current && partyRef.current?.state === "playing") {
      void sendHostControl("pause");
    }
    teardownWebRtc();
    setOpen(false);
    setParty(null);
    setRoomId("");
    if (rid) void leaveRoom(rid);
  }, [teardownWebRtc, leaveRoom, sendHostControl]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") handleClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, handleClose]);

  // Real-time room updates + WebRTC signaling listener
  useEffect(() => {
    if (!open || !roomId) return;

    const onWpEvent = (ev: Event) => {
      const detail = (ev as CustomEvent<{ roomId?: string; party?: WatchPartyState }>).detail;
      if (detail?.roomId !== roomId || !detail.party) return;
      setParty(detail.party);

      // If host is actively streaming and a new guest appears, automatically connect to them
      if (isHostRef.current && detail.party.state === "playing" && hostStreamRef.current) {
        for (const p of detail.party.participants) {
          const gKey = p.username.toLowerCase();
          if (gKey !== actorNameRef.current.toLowerCase() && !hostPeersRef.current.has(gKey)) {
            void hostConnectToGuest(p.username);
          }
        }
      }
    };

    const onSignal = async (ev: Event) => {
      const msg = (ev as CustomEvent<{ roomId?: string; from?: string; signalType?: string; payload?: unknown }>).detail;
      if (!msg || msg.roomId !== roomId || !msg.from) return;
      const from = msg.from;
      const fromKey = from.toLowerCase();

      if (isHostRef.current) {
        if (msg.signalType === "request-offer") {
          if (hostStreamRef.current && partyRef.current?.state === "playing") {
            void hostConnectToGuest(from);
          }
        } else if (msg.signalType === "answer" && msg.payload) {
          const pc = hostPeersRef.current.get(fromKey);
          if (pc) {
            try {
              await pc.setRemoteDescription(new RTCSessionDescription(msg.payload as RTCSessionDescriptionInit));
            } catch {}
          }
        } else if (msg.signalType === "ice" && msg.payload) {
          const pc = hostPeersRef.current.get(fromKey);
          if (pc) {
            try {
              await pc.addIceCandidate(new RTCIceCandidate(msg.payload as RTCIceCandidateInit));
            } catch {}
          }
        }
      } else {
        // Guest side: receive host's offer and play the live synced stream
        if (msg.signalType === "offer" && msg.payload) {
          if (guestPeerRef.current) {
            try { guestPeerRef.current.close(); } catch {}
          }
          const pc = new RTCPeerConnection(RTC_CONFIG);
          guestPeerRef.current = pc;

          pc.onicecandidate = (iceEv) => {
            if (iceEv.candidate) {
              void sendSignal(from, "ice", iceEv.candidate.toJSON());
            }
          };

          pc.ontrack = (trackEv) => {
            const stream = trackEv.streams?.[0] || new MediaStream([trackEv.track]);
            remoteStreamRef.current = stream;
            setGuestConnected(true);
            const vEl = remoteVideoRef.current;
            if (vEl) {
              vEl.srcObject = stream;
              vEl.volume = guestVolume;
              vEl.muted = guestMuted;
              vEl.play().catch(() => {
                // Autoplay policy blocked unmuted audio -> play muted and show 1-click unmute button
                vEl.muted = true;
                setGuestMuted(true);
                setNeedsAudioTap(true);
                void vEl.play().catch(() => {});
              });
            }
          };

          pc.onconnectionstatechange = () => {
            if (pc.connectionState === "disconnected" || pc.connectionState === "failed") {
              setGuestConnected(false);
            }
          };

          try {
            await pc.setRemoteDescription(new RTCSessionDescription(msg.payload as RTCSessionDescriptionInit));
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            await sendSignal(from, "answer", pc.localDescription);
          } catch {}
        } else if (msg.signalType === "ice" && msg.payload && guestPeerRef.current) {
          try {
            await guestPeerRef.current.addIceCandidate(new RTCIceCandidate(msg.payload as RTCIceCandidateInit));
          } catch {}
        }
      }
    };

    window.addEventListener("sunshine-watchparty-event", onWpEvent);
    window.addEventListener("sunshine-watchparty-signal", onSignal);

    const hb = window.setInterval(() => {
      void joinRoom(roomId, fallbackCard);
    }, 15000);

    return () => {
      window.removeEventListener("sunshine-watchparty-event", onWpEvent);
      window.removeEventListener("sunshine-watchparty-signal", onSignal);
      window.clearInterval(hb);
    };
  }, [open, roomId, fallbackCard, joinRoom, hostConnectToGuest, sendSignal, guestVolume, guestMuted]);

  // Guest: whenever party enters "playing" state and we don't have a stream yet, request an offer from the host
  useEffect(() => {
    if (!open || !party || isHost) return;
    if (party.state === "playing" && !guestConnected) {
      void sendSignal(party.host, "request-offer", {});
    }
  }, [open, party?.state, party?.host, isHost, guestConnected, sendSignal]);

  // Re-attach remote stream if <video> mounts after ontrack fired
  useEffect(() => {
    const vEl = remoteVideoRef.current;
    if (!isHost && party?.state === "playing" && vEl && remoteStreamRef.current && vEl.srcObject !== remoteStreamRef.current) {
      vEl.srcObject = remoteStreamRef.current;
      vEl.volume = guestVolume;
      vEl.muted = guestMuted;
      void vEl.play().catch(() => {
        vEl.muted = true;
        setGuestMuted(true);
        setNeedsAudioTap(true);
        void vEl.play().catch(() => {});
      });
    }
  }, [isHost, party?.state, guestConnected, guestVolume, guestMuted]);

  // Update guest volume/mute live
  useEffect(() => {
    if (remoteVideoRef.current) {
      remoteVideoRef.current.volume = guestVolume;
      remoteVideoRef.current.muted = guestMuted;
    }
  }, [guestVolume, guestMuted]);

  // Host's Tako player iframe src (ONLY rendered for the host — guests receive the host's live screenshare!)
  const hostPlayerSrc = useMemo(() => {
    if (!party || !isHost) return "";
    if (party.mediaKind === "movie") {
      return `/stream/play/movie/${party.mediaId}?autoplay=false`;
    }
    if (party.mediaKind === "tv") {
      return `/stream/play/tv/${party.mediaId}/${party.season || 1}/${party.episode || 1}?autoplay=false&next=false`;
    }
    return `/stream/play/anime/${party.mediaId}/${party.episode || 1}?audio=${party.audio || "sub"}&autoplay=false&next=false`;
  }, [isHost, party?.id, party?.mediaKind, party?.mediaId, party?.season, party?.episode, party?.audio]);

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
              <span>{party?.state === "playing" ? "live watch party" : "watch party"}</span>
            </span>
            <div class="watchparty-title-wrap">
              <span class="watchparty-title">{party?.title || fallbackCard?.title || "loading..."}</span>
              {party && <span class="watchparty-meta-pill">{mediaBadge}</span>}
              {party && <span class="watchparty-host-tag">host: @{party.host}</span>}
            </div>
          </div>
          <div class="watchparty-topbar-right">
            {isHost && isCapturing && party?.state === "playing" && (
              <span class="watchparty-sharing-pill">
                <i class="fa-solid fa-tower-broadcast"></i> sharing live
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
          <div class="watchparty-stage" ref={stageRef}>
            {/* HOST VIEW: Tako player frame (shared live via WebRTC when host presses Play) */}
            {isHost && hostPlayerSrc && (
              <iframe
                ref={iframeRef}
                key={`${party?.id}:${party?.mediaKind}:${party?.mediaId}:${party?.season}:${party?.episode}:${party?.audio}`}
                src={hostPlayerSrc}
                title={party?.title || "Watch Party Host Player"}
                allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
                allowFullScreen
              />
            )}

            {/* GUEST VIEW: Live synced WebRTC video + audio straight from the host */}
            {!isHost && (
              <div class="watchparty-guest-stage">
                <video
                  ref={remoteVideoRef}
                  class="watchparty-guest-video"
                  autoPlay
                  playsInline
                />
                {!isWaiting && !guestConnected && (
                  <div class="watchparty-connecting-pill">
                    <i class="fa-solid fa-spinner fa-spin"></i>
                    <span>connecting to @{party?.host}'s live stream...</span>
                  </div>
                )}
                {!isWaiting && needsAudioTap && (
                  <button
                    type="button"
                    class="watchparty-unmute-banner"
                    onClick={() => {
                      setGuestMuted(false);
                      setNeedsAudioTap(false);
                      if (remoteVideoRef.current) {
                        remoteVideoRef.current.muted = false;
                        void remoteVideoRef.current.play().catch(() => {});
                      }
                    }}
                  >
                    <i class="fa-solid fa-volume-high"></i>
                    <span>click to enable audio</span>
                  </button>
                )}
                {!isWaiting && guestConnected && (
                  <div class="watchparty-guest-bar">
                    <button
                      type="button"
                      class="watchparty-ctrl-btn"
                      title={guestMuted ? "Unmute" : "Mute"}
                      onClick={() => {
                        setGuestMuted((m) => !m);
                        setNeedsAudioTap(false);
                      }}
                    >
                      <i class={`fa-solid ${guestMuted || guestVolume === 0 ? "fa-volume-xmark" : "fa-volume-high"}`}></i>
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={guestMuted ? 0 : guestVolume}
                      class="music-vol"
                      onInput={(e) => {
                        setGuestMuted(false);
                        setNeedsAudioTap(false);
                        setGuestVolume(Number((e.currentTarget as HTMLInputElement).value));
                      }}
                    />
                    <button
                      type="button"
                      class="watchparty-ctrl-btn"
                      title="Fullscreen"
                      onClick={() => {
                        try {
                          remoteVideoRef.current?.requestFullscreen?.();
                        } catch {}
                      }}
                    >
                      <i class="fa-solid fa-expand"></i>
                    </button>
                  </div>
                )}
              </div>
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
                      ? "click play to share your player frame & audio live in sync with everyone."
                      : `waiting for @${party?.host || fallbackCard?.host || "host"} to start the stream...`}
                  </p>
                  {isHost && party && (
                    <button
                      type="button"
                      class="watchparty-start-btn"
                      disabled={busy}
                      onClick={() => void handleHostPlay()}
                    >
                      <i class="fa-solid fa-play"></i>
                      <span>{isCapturing ? "resume watch party" : "start watch party"}</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Right Side Menu: Profile Icons ONLY + Host Playback Controls */}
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
                  title={party.state === "playing" ? "Pause (shows waiting screen)" : "Play / Start live stream"}
                  onClick={() => {
                    if (party.state === "playing") void handleHostPause();
                    else void handleHostPlay();
                  }}
                >
                  <i class={`fa-solid ${party.state === "playing" ? "fa-pause" : "fa-play"}`}></i>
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
                    title="Switch Sub / Dub"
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
