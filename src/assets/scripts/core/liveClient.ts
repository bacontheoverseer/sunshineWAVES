/**
 * Sunshine Live Client & Chaos Receiver
 * Connects to Sunshine SSE channel for live status and remote administration / sound effects / trolls.
 */
import { applyExtendedChaosEffect, clearExtendedChaosEffects } from "./visualTrolls";
import { addCookieCoins, activateAdFreePass, applyServerAdsConfig, getCookieMasterState, setCookieMasterState } from "./cookieCoins";
import { addShopPrankTokens } from "./gamePass";
import { addCandyCanes } from "./christmasEvent";
import { executeAiAction } from "./aiAgent.ts";
import { getCachedDeviceSigSync } from "./moderationPause.ts";
import {
  getDeviceSignature,
  getOrCreateStorageTokenSync,
  readLockedGuestIdFromIdb,
  writeLockedGuestIdToIdb,
} from "./deviceSignature.ts";

function isTouchMobileOrTablet(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/(iPad|iPhone|iPod|Android|Mobile)/i.test(ua)) return true;
  // iPadOS 13+ reports Macintosh in UA with maxTouchPoints > 1
  if (navigator.platform === "MacIntel" && (navigator.maxTouchPoints || 0) > 1) return true;
  return false;
}

const CLAIMED_COIN_GRANTS_KEY = "cookie_claimed_grant_ids_v1";
const claimedCoinGrantIds = new Set<string>();
try {
  const saved = JSON.parse(
    localStorage.getItem(CLAIMED_COIN_GRANTS_KEY) ||
      sessionStorage.getItem(CLAIMED_COIN_GRANTS_KEY) ||
      "[]"
  );
  if (Array.isArray(saved)) {
    for (const id of saved) {
      if (typeof id === "string" && id) claimedCoinGrantIds.add(id);
    }
  }
} catch {}

function recordClaimedGrantId(grantId: string): boolean {
  if (!grantId) return true;
  if (claimedCoinGrantIds.has(grantId)) return false;
  claimedCoinGrantIds.add(grantId);
  const serialized = JSON.stringify(Array.from(claimedCoinGrantIds).slice(-120));
  try {
    localStorage.setItem(CLAIMED_COIN_GRANTS_KEY, serialized);
  } catch {}
  try {
    sessionStorage.setItem(CLAIMED_COIN_GRANTS_KEY, serialized);
  } catch {}
  return true;
}

function ackClaimedCoinGrants(grantIds: string[]): void {
  if (!grantIds.length) return;
  try {
    const token = localStorage.getItem("auth_token") || "";
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    void fetch("/api/coins/claim-pending", {
      method: "POST",
      credentials: "include",
      headers,
      body: JSON.stringify({ claimedIds: grantIds, ackOnly: true }),
    }).catch(() => {});
  } catch {}
}

function claimPendingCoinGrants(): void {
  try {
    const token = localStorage.getItem("auth_token") || "";
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    void fetch("/api/coins/claim-pending", {
      method: "POST",
      credentials: "include",
      headers,
      body: JSON.stringify({ claimedIds: Array.from(claimedCoinGrantIds) }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data?.success || !Array.isArray(data.grants)) return;
        for (const g of data.grants) {
          const id = String(g?.grantId || "");
          const amount = Number(g?.amount || 0);
          if (amount > 0 && recordClaimedGrantId(id)) {
            addCookieCoins(amount, g?.reason || (g?.from ? `gift from @${g.from}` : "server gift"));
          }
        }
      })
      .catch(() => {});
  } catch {}
}

// Global AudioContext for synthesized effects
let audioCtx: AudioContext | null = null;
let audioUnlocked = false;

function getAudioContext(): AudioContext {
  if (!audioCtx) {
    const AudioContextClass = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    audioCtx = new AudioContextClass();
  }
  if (audioCtx.state === "suspended") {
    void audioCtx.resume();
  }
  return audioCtx;
}

function unlockAudio(): void {
  if (audioUnlocked) return;
  const ctx = getAudioContext();
  if (ctx.state === "suspended") {
    void ctx.resume().then(() => {
      audioUnlocked = true;
    });
  } else {
    audioUnlocked = true;
  }
}

// Unlock audio on first user gesture
if (typeof window !== "undefined") {
  window.addEventListener("click", unlockAudio, { once: true, passive: true });
  window.addEventListener("keydown", unlockAudio, { once: true, passive: true });
  window.addEventListener("touchstart", unlockAudio, { once: true, passive: true });
}

// --- Synthesized Sound Effects (Zero External Dependencies) ---

export function playVineBoom(): void {
  try {
    const ctx = getAudioContext();
    const now = ctx.currentTime;

    // Sub Bass Oscillator with steep pitch drop
    const osc = ctx.createOscillator();
    const oscGain = ctx.createGain();

    osc.type = "sine";
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(25, now + 0.85);

    // Waveshaper distortion for that deep 808 rumble
    const distortion = ctx.createWaveShaper();
    const n = 256;
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / n - 1;
      curve[i] = Math.tanh(x * 3.5);
    }
    distortion.curve = curve;

    // Punch transient noise burst
    const bufferSize = ctx.sampleRate * 0.12;
    const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const output = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      output[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.02));
    }
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuffer;
    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.8, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);

    oscGain.gain.setValueAtTime(1.0, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 1.2);

    osc.connect(distortion);
    distortion.connect(oscGain);
    oscGain.connect(ctx.destination);

    noise.connect(noiseGain);
    noiseGain.connect(ctx.destination);

    osc.start(now);
    noise.start(now);
    osc.stop(now + 1.25);
    noise.stop(now + 0.15);
  } catch (err) {
    console.warn("Failed to play vine boom:", err);
  }
}

export function playDiscordPing(): void {
  try {
    const ctx = getAudioContext();
    const now = ctx.currentTime;

    // Two rapid sine pings (660Hz and 880Hz)
    const notes = [
      { freq: 659.25, time: now, dur: 0.12 },
      { freq: 880.0, time: now + 0.08, dur: 0.22 },
    ];

    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(note.freq, note.time);

      gain.gain.setValueAtTime(0.6, note.time);
      gain.gain.exponentialRampToValueAtTime(0.001, note.time + note.dur);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(note.time);
      osc.stop(note.time + note.dur);
    }
  } catch (err) {
    console.warn("Failed to play discord ping:", err);
  }
}

export function playMetalPipe(): void {
  try {
    const ctx = getAudioContext();
    const now = ctx.currentTime;

    // Metallic inharmonic frequencies
    const freqs = [380, 720, 1260, 2180, 3100, 4200];
    for (let i = 0; i < freqs.length; i++) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = i % 2 === 0 ? "sawtooth" : "square";
      osc.frequency.setValueAtTime(freqs[i], now);
      // Slight pitch wobble for reverberant hollow pipe sound
      osc.frequency.exponentialRampToValueAtTime(freqs[i] * 0.92, now + 1.8);

      const decayTime = 0.8 + i * 0.25;
      gain.gain.setValueAtTime(0.18 / (i + 1), now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + decayTime);

      // Highpass to eliminate mud and enhance clatter
      const filter = ctx.createBiquadFilter();
      filter.type = "highpass";
      filter.frequency.setValueAtTime(400, now);

      osc.connect(gain);
      gain.connect(filter);
      filter.connect(ctx.destination);

      osc.start(now);
      osc.stop(now + decayTime);
    }

    // Impact noise burst
    const bufferSize = ctx.sampleRate * 0.3;
    const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.05));
    }
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuffer;
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.6, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
    noise.connect(nGain);
    nGain.connect(ctx.destination);
    noise.start(now);
    noise.stop(now + 0.3);
  } catch (err) {
    console.warn("Failed to play metal pipe:", err);
  }
}

export function playWindowsUsb(): void {
  try {
    const ctx = getAudioContext();
    const now = ctx.currentTime;
    // USB Disconnect sound: E5 -> C5
    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = "sine";
    osc1.frequency.setValueAtTime(659.25, now);
    gain1.gain.setValueAtTime(0.5, now);
    gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc1.connect(gain1);
    gain1.connect(ctx.destination);
    osc1.start(now);
    osc1.stop(now + 0.18);

    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    osc2.type = "sine";
    osc2.frequency.setValueAtTime(523.25, now + 0.16);
    gain2.gain.setValueAtTime(0.5, now + 0.16);
    gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.4);
    osc2.connect(gain2);
    gain2.connect(ctx.destination);
    osc2.start(now + 0.16);
    osc2.stop(now + 0.4);
  } catch (err) {
    console.warn("Failed to play usb disconnect:", err);
  }
}

export function playDoorKnock(): void {
  try {
    const ctx = getAudioContext();
    const now = ctx.currentTime;

    // 3 quick wooden knuckle knocks spaced 130ms apart
    for (let knock = 0; knock < 3; knock++) {
      const kTime = now + knock * 0.13;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const filter = ctx.createBiquadFilter();

      osc.type = "triangle";
      osc.frequency.setValueAtTime(180, kTime);
      osc.frequency.exponentialRampToValueAtTime(70, kTime + 0.08);

      filter.type = "bandpass";
      filter.frequency.setValueAtTime(320, kTime);
      filter.Q.setValueAtTime(4, kTime);

      gain.gain.setValueAtTime(0.9, kTime);
      gain.gain.exponentialRampToValueAtTime(0.001, kTime + 0.08);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);

      osc.start(kTime);
      osc.stop(kTime + 0.09);
    }
  } catch (err) {
    console.warn("Failed to play door knock:", err);
  }
}

export function playBruh(): void {
  try {
    const ctx = getAudioContext();
    const now = ctx.currentTime;

    // Vocal formant synthesizer for deep "bruh" inflection
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const f1 = ctx.createBiquadFilter();
    const f2 = ctx.createBiquadFilter();

    osc.type = "sawtooth";
    // Pitch inflects down from 110Hz to 65Hz
    osc.frequency.setValueAtTime(110, now);
    osc.frequency.exponentialRampToValueAtTime(65, now + 0.45);

    f1.type = "bandpass";
    f1.frequency.setValueAtTime(450, now);
    f1.Q.setValueAtTime(4, now);

    f2.type = "bandpass";
    f2.frequency.setValueAtTime(800, now);
    f2.Q.setValueAtTime(4, now);

    gain.gain.setValueAtTime(0.7, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.55);

    osc.connect(f1);
    osc.connect(f2);
    f1.connect(gain);
    f2.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + 0.55);
  } catch (err) {
    console.warn("Failed to play bruh:", err);
  }
}

export function playFart(): void {
  try {
    const ctx = getAudioContext();
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const filter = ctx.createBiquadFilter();

    // Fluttering low frequency saw
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(75, now);
    osc.frequency.linearRampToValueAtTime(40, now + 0.4);

    // Modulate pitch with rapid jitter
    const jitter = ctx.createOscillator();
    const jitterGain = ctx.createGain();
    jitter.frequency.setValueAtTime(28, now);
    jitterGain.gain.setValueAtTime(35, now);
    jitter.connect(jitterGain);
    jitterGain.connect(osc.frequency);

    filter.type = "lowpass";
    filter.frequency.setValueAtTime(380, now);
    filter.Q.setValueAtTime(5, now);

    gain.gain.setValueAtTime(0.8, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.48);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    jitter.start(now);
    osc.start(now);
    jitter.stop(now + 0.5);
    osc.stop(now + 0.5);
  } catch (err) {
    console.warn("Failed to play fart:", err);
  }
}

export function playKeyboardClatter(): void {
  try {
    const ctx = getAudioContext();
    const now = ctx.currentTime;

    // Burst of 10 mechanical keyboard switch clicks
    for (let i = 0; i < 10; i++) {
      const cTime = now + i * 0.045 + (Math.random() * 0.02);
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const filter = ctx.createBiquadFilter();

      osc.type = "square";
      osc.frequency.setValueAtTime(2800 + Math.random() * 1200, cTime);

      filter.type = "highpass";
      filter.frequency.setValueAtTime(1500, cTime);

      gain.gain.setValueAtTime(0.35, cTime);
      gain.gain.exponentialRampToValueAtTime(0.001, cTime + 0.03);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);

      osc.start(cTime);
      osc.stop(cTime + 0.035);
    }
  } catch (err) {
    console.warn("Failed to play keyboard clatter:", err);
  }
}

export function playScreamer(): void {
  try {
    const ctx = getAudioContext();
    const now = ctx.currentTime;

    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const gain = ctx.createGain();

    osc1.type = "sawtooth";
    osc2.type = "square";

    osc1.frequency.setValueAtTime(900, now);
    osc1.frequency.linearRampToValueAtTime(2600, now + 0.35);

    osc2.frequency.setValueAtTime(950, now);
    osc2.frequency.linearRampToValueAtTime(2750, now + 0.35);

    gain.gain.setValueAtTime(0.7, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.5);

    osc1.connect(gain);
    osc2.connect(gain);
    gain.connect(ctx.destination);

    osc1.start(now);
    osc2.start(now);
    osc1.stop(now + 0.5);
    osc2.stop(now + 0.5);
  } catch (err) {
    console.warn("Failed to play screamer:", err);
  }
}

export function playXpError(): void {
  try {
    const ctx = getAudioContext();
    const now = ctx.currentTime;
    // Dissonant brassy error hit: C3, D#3, F#3
    const freqs = [130.81, 155.56, 185.0, 261.63];
    for (const freq of freqs) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(freq, now);

      gain.gain.setValueAtTime(0.25, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.6);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now);
      osc.stop(now + 0.65);
    }
  } catch (err) {
    console.warn("Failed to play xp error:", err);
  }
}

export function playRickroll(): void {
  try {
    const ctx = getAudioContext();
    const now = ctx.currentTime;
    // "Never Gonna Give You Up" intro chip melody
    // Notes: F4, G4, Bb4, G4, D5, D5, C5, F4, G4, Bb4, G4, C5, C5, Bb4, A4, G4
    const melody: [number, number][] = [
      [349.23, 0.15],
      [392.0, 0.15],
      [466.16, 0.2],
      [392.0, 0.18],
      [587.33, 0.35],
      [587.33, 0.3],
      [523.25, 0.5],
    ];

    let t = now;
    for (const [freq, dur] of melody) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "square";
      osc.frequency.setValueAtTime(freq, t);

      gain.gain.setValueAtTime(0.25, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + dur);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(t);
      osc.stop(t + dur);
      t += dur + 0.05;
    }
  } catch (err) {
    console.warn("Failed to play rickroll:", err);
  }
}

const PRESET_MAP: Record<string, string> = {
  "https://www.myinstants.com/media/sounds/vine-boom.mp3": "/assets/sounds/vine-boom.mp3",
  "https://www.myinstants.com/media/sounds/movie_1.mp3": "/assets/sounds/bruh.mp3",
  "https://www.myinstants.com/media/sounds/metal-pipe-falling-sound-effect.mp3": "/assets/sounds/metal-pipe.mp3",
  "https://www.myinstants.com/media/sounds/discord-notification.mp3": "/assets/sounds/discord-ping.mp3",
  "https://www.myinstants.com/media/sounds/fart-with-reverb.mp3": "/assets/sounds/reverb-fart.mp3",
  "https://www.myinstants.com/media/sounds/taco-bell-bong-sfx.mp3": "/assets/sounds/taco-bell.mp3",
  "https://www.myinstants.com/media/sounds/fbi-open-up_mI4PDIx.mp3": "/assets/sounds/fbi-open-up.mp3",
  "https://www.myinstants.com/media/sounds/mlg-airhorn.mp3": "/assets/sounds/airhorn.mp3",
  "https://www.myinstants.com/media/sounds/emotional-damage-meme.mp3": "/assets/sounds/emotional-damage.mp3",
  "https://www.myinstants.com/media/sounds/windows-xp-error.mp3": "/assets/sounds/xp-error.mp3",
  "https://www.myinstants.com/media/sounds/roblox-death-sound_1.mp3": "/assets/sounds/roblox-oof.mp3",
  "https://www.myinstants.com/media/sounds/sad-violin.mp3": "/assets/sounds/sad-violin.mp3",
  "https://www.myinstants.com/media/sounds/what-da-dog-doin.mp3": "/assets/sounds/what-da-dog.mp3",
  "https://www.myinstants.com/media/sounds/run-vine-sound-effect.mp3": "/assets/sounds/run-meme.mp3",
  "https://www.myinstants.com/media/sounds/knocking-on-door_1.mp3": "/assets/sounds/door-knock.mp3",
  "https://www.myinstants.com/media/sounds/rick-roll.mp3": "/assets/sounds/rickroll.mp3",
  "https://www.myinstants.com/media/sounds/screamer-sound.mp3": "/assets/sounds/screamer.mp3",
  "https://www.myinstants.com/media/sounds/snore-mimimi.mp3": "/assets/sounds/snore-mimimi.mp3",
};

export function normalizeSoundUrl(url: string): string {
  if (!url) return "/assets/sounds/vine-boom.mp3";
  if (url === "/assets/sounds/fart-reverb.mp3") return "/assets/sounds/reverb-fart.mp3";
  if (url === "/assets/sounds/goofy-ahh.mp3") return "/assets/sounds/what-da-dog.mp3";
  if (PRESET_MAP[url]) return PRESET_MAP[url];
  if (url.startsWith("/api/live/audio-proxy?url=")) {
    try {
      const inner = decodeURIComponent(url.split("url=")[1] || "");
      if (PRESET_MAP[inner]) return PRESET_MAP[inner];
    } catch {}
  }
  return url;
}

function playFallbackSynthForUrl(url: string): void {
  const lower = (url || "").toLowerCase();
  if (lower.includes("pipe")) playMetalPipe();
  else if (lower.includes("fart")) playFart();
  else if (lower.includes("discord") || lower.includes("ping")) playDiscordPing();
  else if (lower.includes("knock") || lower.includes("fbi")) playDoorKnock();
  else if (lower.includes("bruh") || lower.includes("emotional") || lower.includes("dog")) playBruh();
  else if (lower.includes("xp") || lower.includes("error") || lower.includes("oof")) playXpError();
  else if (lower.includes("rick") || lower.includes("violin")) playRickroll();
  else if (lower.includes("scream") || lower.includes("airhorn") || lower.includes("run")) playScreamer();
  else playVineBoom();
}

const blobAudioCache = new Map<string, string>();

async function resolvePlayableUrl(url: string): Promise<string> {
  const norm = normalizeSoundUrl(url);
  if (
    norm.startsWith("/assets/sounds/") ||
    norm.startsWith("/custom-sounds/") ||
    norm.startsWith("data:audio") ||
    norm.startsWith("blob:")
  ) {
    return norm;
  }

  let rawExternal = norm;
  if (norm.startsWith("/api/live/audio-proxy?url=")) {
    try {
      rawExternal = decodeURIComponent(norm.split("url=")[1] || "");
    } catch {}
  }

  const cachedBlob = blobAudioCache.get(rawExternal);
  if (cachedBlob) return cachedBlob;

  // 1. Try local backend audio-proxy first
  try {
    const proxyUrl = `/api/live/audio-proxy?url=${encodeURIComponent(rawExternal)}`;
    const res = await fetch(proxyUrl);
    const ct = res.headers.get("content-type") || "";
    if (res.ok && !ct.includes("text/html")) {
      const buf = await res.arrayBuffer();
      const blobUrl = URL.createObjectURL(new Blob([buf], { type: "audio/mpeg" }));
      blobAudioCache.set(rawExternal, blobUrl);
      return blobUrl;
    }
  } catch {}

  // 2. Fallback to CORS proxy blob if server hasn't restarted yet
  try {
    const fallbackRes = await fetch(`https://api.allorigins.win/raw?url=${encodeURIComponent(rawExternal)}`);
    if (fallbackRes.ok) {
      const buf = await fallbackRes.arrayBuffer();
      const blobUrl = URL.createObjectURL(new Blob([buf], { type: "audio/mpeg" }));
      blobAudioCache.set(rawExternal, blobUrl);
      return blobUrl;
    }
  } catch {}

  return norm;
}

const activeAudioElements = new Set<HTMLAudioElement>();

export function playAudioUrl(url: string, volume = 1.0): void {
  unlockAudio();
  void resolvePlayableUrl(url)
    .then((playableUrl) => {
      const audio = new Audio(playableUrl);
      activeAudioElements.add(audio);
      audio.volume = Math.max(0, Math.min(1, volume));
      audio.onended = () => {
        activeAudioElements.delete(audio);
      };
      audio.onerror = () => {
        activeAudioElements.delete(audio);
        playFallbackSynthForUrl(url);
      };
      const playPromise = audio.play();
      if (playPromise !== undefined) {
        playPromise.catch((err) => {
          activeAudioElements.delete(audio);
          console.warn("Audio element play error, falling back to synth:", err);
          playFallbackSynthForUrl(url);
        });
      }
    })
    .catch((err) => {
      console.warn("Failed to resolve audio for url, falling back to synth:", url, err);
      playFallbackSynthForUrl(url);
    });
}

export function playSfxByName(nameOrUrl: string, volume = 1.0): void {
  unlockAudio();
  if (
    nameOrUrl.startsWith("http://") ||
    nameOrUrl.startsWith("https://") ||
    nameOrUrl.startsWith("/assets/sounds/") ||
    nameOrUrl.startsWith("/custom-sounds/") ||
    nameOrUrl.startsWith("/api/live/audio-proxy") ||
    nameOrUrl.startsWith("data:audio")
  ) {
    playAudioUrl(nameOrUrl, volume);
    return;
  }
  switch (nameOrUrl) {
    case "vine-boom":
      playVineBoom();
      break;
    case "discord-ping":
      playDiscordPing();
      break;
    case "metal-pipe":
      playMetalPipe();
      break;
    case "windows-usb":
      playWindowsUsb();
      break;
    case "door-knock":
      playDoorKnock();
      break;
    case "bruh":
      playBruh();
      break;
    case "fart":
      playFart();
      break;
    case "keyboard-clatter":
      playKeyboardClatter();
      break;
    case "screamer":
      playScreamer();
      break;
    case "xp-error":
      playXpError();
      break;
    case "rickroll":
      playRickroll();
      break;
    default:
      playVineBoom();
      break;
  }
}

// --- Text-To-Speech (Voice of God) ---

export function speakTts(text: string, pitch = 1.0, rate = 1.0, volume = 1.0): void {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.pitch = Math.max(0.1, Math.min(2.0, pitch));
    utterance.rate = Math.max(0.1, Math.min(2.0, rate));
    utterance.volume = Math.max(0.1, Math.min(1.0, volume));
    window.speechSynthesis.speak(utterance);
  } catch (err) {
    console.warn("TTS speak failed:", err);
  }
}

// --- Visual Pranks & Chaos Controller ---

let originalTitle: string | null = null;
let titleFlashTimer: number | null = null;
let ghostCursorTimer: number | null = null;
let matrixAnimFrame: number | null = null;
let dvdAnimFrame: number | null = null;

function ensureChaosStyles(): void {
  if (typeof document === "undefined") return;
  if (document.getElementById("cookie-chaos-runtime-styles")) return;
  const style = document.createElement("style");
  style.id = "cookie-chaos-runtime-styles";
  style.textContent = `
    @keyframes cookieChaosQuake {
      0%, 100% { transform: translate(0, 0) rotate(0deg); }
      15% { transform: translate(-12px, -8px) rotate(-1.5deg); }
      30% { transform: translate(12px, 8px) rotate(1.5deg); }
      45% { transform: translate(-10px, 10px) rotate(-1deg); }
      60% { transform: translate(10px, -10px) rotate(1deg); }
      75% { transform: translate(-8px, 6px) rotate(-1.2deg); }
      90% { transform: translate(8px, -6px) rotate(1.2deg); }
    }
    @keyframes cookieChaosBarrelRoll {
      0% { transform: rotate(0deg); }
      100% { transform: rotate(360deg); }
    }
    @keyframes cookieChaosDisco {
      0% { background: rgba(239, 68, 68, 0.32); backdrop-filter: hue-rotate(0deg); }
      20% { background: rgba(234, 179, 8, 0.32); backdrop-filter: hue-rotate(72deg); }
      40% { background: rgba(34, 197, 94, 0.32); backdrop-filter: hue-rotate(144deg); }
      60% { background: rgba(59, 130, 246, 0.32); backdrop-filter: hue-rotate(216deg); }
      80% { background: rgba(168, 85, 247, 0.32); backdrop-filter: hue-rotate(288deg); }
      100% { background: rgba(236, 72, 153, 0.32); backdrop-filter: hue-rotate(360deg); }
    }
    body.cookie-chaos-earthquake {
      animation: cookieChaosQuake 0.14s infinite !important;
    }
    html.cookie-chaos-barrel-roll {
      animation: cookieChaosBarrelRoll 1.6s cubic-bezier(0.4, 0, 0.2, 1) 1 !important;
    }
    html.cookie-chaos-flipped {
      transform: rotate(180deg) !important;
      transition: transform 0.45s ease !important;
    }
    html.cookie-chaos-invert {
      filter: invert(1) hue-rotate(180deg) !important;
    }
    html.cookie-chaos-blur {
      filter: blur(4px) !important;
    }
  `;
  document.head.appendChild(style);
}

const classicTimeouts = new Map<string, number>();
const classicCleanups = new Map<string, () => void>();

function setClassicTimeout(key: string, fn: () => void, ms: number): void {
  const prev = classicTimeouts.get(key);
  if (prev !== undefined) window.clearTimeout(prev);
  const id = window.setTimeout(() => {
    classicTimeouts.delete(key);
    fn();
  }, ms);
  classicTimeouts.set(key, id);
}

function registerClassicCleanup(key: string, fn: () => void): void {
  const prev = classicCleanups.get(key);
  if (prev) {
    try {
      prev();
    } catch {}
  }
  classicCleanups.set(key, fn);
}

function attachEscapeListenerWithIframes(onEsc: () => void): () => void {
  const handler = (e: KeyboardEvent) => {
    if (e.key === "Escape") onEsc();
  };
  window.addEventListener("keydown", handler);
  const iframeWindows: Window[] = [];
  document.querySelectorAll<HTMLIFrameElement>("iframe").forEach((ifr) => {
    try {
      if (ifr.contentWindow) {
        ifr.contentWindow.addEventListener("keydown", handler);
        iframeWindows.push(ifr.contentWindow);
      }
    } catch {}
  });
  return () => {
    window.removeEventListener("keydown", handler);
    for (const w of iframeWindows) {
      try {
        w.removeEventListener("keydown", handler);
      } catch {}
    }
  };
}

export function applyChaosEffect(effect: string, data?: Record<string, unknown>): void {
  ensureChaosStyles();
  const duration = typeof data?.duration === "number" ? data.duration : 0;
  try {
    if (document.fullscreenElement && document.fullscreenElement.tagName === "IFRAME") {
      void document.exitFullscreen?.().catch(() => {});
    }
  } catch {}

  switch (effect) {
    case "barrel-roll": {
      document.documentElement.classList.remove("cookie-chaos-barrel-roll");
      void document.documentElement.offsetWidth;
      document.documentElement.classList.add("cookie-chaos-barrel-roll");
      setClassicTimeout(
        "barrel-roll",
        () => {
          document.documentElement.classList.remove("cookie-chaos-barrel-roll");
        },
        duration > 0 ? duration : 1700
      );
      break;
    }

    case "earthquake": {
      document.body.classList.add("cookie-chaos-earthquake");
      const dur = duration || 6000;
      setClassicTimeout(
        "earthquake",
        () => {
          document.body.classList.remove("cookie-chaos-earthquake");
        },
        dur
      );
      break;
    }

    case "flip":
    case "screen-flip": {
      const dur = duration || 10000;
      document.documentElement.classList.add("cookie-chaos-flipped");
      setClassicTimeout(
        "screen-flip",
        () => {
          document.documentElement.classList.remove("cookie-chaos-flipped");
        },
        dur
      );
      break;
    }

    case "disco": {
      let overlay = document.getElementById("cookie-disco-overlay");
      if (!overlay) {
        overlay = document.createElement("div");
        overlay.id = "cookie-disco-overlay";
        overlay.style.cssText =
          "position:fixed;inset:0;z-index:2147483640;pointer-events:none;animation:cookieChaosDisco 0.45s linear infinite;";
        document.body.appendChild(overlay);
      }
      const dur = duration || 7000;
      setClassicTimeout(
        "disco",
        () => {
          document.getElementById("cookie-disco-overlay")?.remove();
        },
        dur
      );
      break;
    }

    case "dvd-bounce": {
      let dvd = document.getElementById("cookie-dvd-bouncer");
      if (!dvd) {
        dvd = document.createElement("div");
        dvd.id = "cookie-dvd-bouncer";
        dvd.style.cssText =
          "position:fixed;top:0;left:0;width:150px;height:74px;z-index:2147483641;pointer-events:none;border-radius:16px;display:flex;align-items:center;justify-content:center;font-family:system-ui,sans-serif;font-weight:900;font-size:28px;letter-spacing:2px;color:#fff;box-shadow:0 12px 32px rgba(0,0,0,0.55);border:2px solid rgba(255,255,255,0.5);";
        dvd.textContent = "COOKIE DVD";
        document.body.appendChild(dvd);
      }
      const colors = ["#ef4444", "#eab308", "#22c55e", "#3b82f6", "#a855f7", "#ec4899"];
      let colorIdx = 0;
      dvd.style.backgroundColor = colors[colorIdx];
      let x = Math.random() * Math.max(100, window.innerWidth - 180);
      let y = Math.random() * Math.max(100, window.innerHeight - 100);
      let vx = 5.2;
      let vy = 4.4;

      if (dvdAnimFrame) cancelAnimationFrame(dvdAnimFrame);
      const stepDvd = () => {
        const el = document.getElementById("cookie-dvd-bouncer");
        if (!el) return;
        x += vx;
        y += vy;
        let bounced = false;
        if (x <= 0 || x + 150 >= window.innerWidth) {
          vx *= -1;
          bounced = true;
        }
        if (y <= 0 || y + 74 >= window.innerHeight) {
          vy *= -1;
          bounced = true;
        }
        if (bounced) {
          colorIdx = (colorIdx + 1) % colors.length;
          el.style.backgroundColor = colors[colorIdx];
          document.body.style.transform = `translate(${vx * 1.4}px, ${vy * 1.4}px)`;
          setClassicTimeout(
            "dvd-bump",
            () => {
              document.body.style.transform = "";
            },
            90
          );
        }
        el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        dvdAnimFrame = requestAnimationFrame(stepDvd);
      };
      dvdAnimFrame = requestAnimationFrame(stepDvd);

      const dur = duration || 10000;
      setClassicTimeout(
        "dvd-bounce",
        () => {
          if (dvdAnimFrame) {
            cancelAnimationFrame(dvdAnimFrame);
            dvdAnimFrame = null;
          }
          document.body.style.transform = "";
          document.getElementById("cookie-dvd-bouncer")?.remove();
        },
        dur
      );
      break;
    }

    case "bsod": {
      document.getElementById("cookie-fake-bsod")?.remove();
      const bsod = document.createElement("div");
      bsod.id = "cookie-fake-bsod";
      bsod.style.cssText =
        "position:fixed;inset:0;z-index:2147483646;background:#0078d7;color:#ffffff;font-family:'Segoe UI',system-ui,sans-serif;padding:10vh 12vw;display:flex;flex-direction:column;justify-content:center;cursor:none;user-select:none;";
      bsod.innerHTML = `
        <div style="font-size:96px;line-height:1;margin-bottom:24px;">:(</div>
        <div style="font-size:26px;font-weight:300;max-width:760px;line-height:1.45;margin-bottom:28px;">
          Your PC ran into a problem and needs to restart. We're just collecting some error info, and then we'll restart for you.
        </div>
        <div style="font-size:24px;font-weight:300;margin-bottom:36px;">
          <span id="cookie-bsod-pct">15</span>% complete
        </div>
        <div style="font-size:14px;opacity:0.85;line-height:1.6;">
          Stop code: COOKIE_TROLL_KERNEL_EXCEPTION<br/>
          Press ESC or click anywhere to dismiss
        </div>
      `;
      let pct = 15;
      const pctInterval = window.setInterval(() => {
        pct = Math.min(99, pct + Math.floor(4 + Math.random() * 14));
        const pctEl = document.getElementById("cookie-bsod-pct");
        if (pctEl) pctEl.textContent = String(pct);
      }, 650);
      const closeBsod = () => {
        window.clearInterval(pctInterval);
        document.getElementById("cookie-fake-bsod")?.remove();
        const cleanup = classicCleanups.get("bsod");
        if (cleanup) {
          classicCleanups.delete("bsod");
          cleanup();
        }
      };
      const removeEsc = attachEscapeListenerWithIframes(closeBsod);
      registerClassicCleanup("bsod", () => {
        window.clearInterval(pctInterval);
        removeEsc();
      });
      bsod.addEventListener("click", closeBsod);
      document.body.appendChild(bsod);
      playXpError();
      const dur = duration || 6000;
      setClassicTimeout("bsod", closeBsod, dur);
      break;
    }

    case "dead-pixel": {
      let pixel = document.getElementById("cookie-dead-pixel");
      if (!pixel) {
        pixel = document.createElement("div");
        pixel.id = "cookie-dead-pixel";
        document.body.appendChild(pixel);
      }
      const x = Math.floor(20 + Math.random() * 60);
      const y = Math.floor(20 + Math.random() * 60);
      pixel.style.top = `${y}vh`;
      pixel.style.left = `${x}vw`;
      setClassicTimeout(
        "dead-pixel",
        () => {
          document.getElementById("cookie-dead-pixel")?.remove();
        },
        duration || 20000
      );
      break;
    }

    case "eyelash": {
      let eyelash = document.getElementById("cookie-eyelash");
      if (!eyelash) {
        eyelash = document.createElement("div");
        eyelash.id = "cookie-eyelash";
        eyelash.innerHTML = `
          <svg width="45" height="45" viewBox="0 0 45 45" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M 4 2 Q 18 16 28 32 Q 33 40 37 44" stroke="#1c1c1c" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
            <path d="M 4 2 Q 17 15 27 30 Q 32 38 36 43" stroke="#2b2b2b" stroke-width="0.8" stroke-linecap="round" />
          </svg>
        `;
        document.body.appendChild(eyelash);
      }
      const top = Math.floor(15 + Math.random() * 70);
      const left = Math.floor(15 + Math.random() * 70);
      const rot = Math.floor(Math.random() * 360);
      eyelash.style.top = `${top}vh`;
      eyelash.style.left = `${left}vw`;
      eyelash.style.transform = `rotate(${rot}deg)`;
      setClassicTimeout(
        "eyelash",
        () => {
          document.getElementById("cookie-eyelash")?.remove();
        },
        duration || 20000
      );
      break;
    }

    case "fake-battery": {
      let banner = document.getElementById("cookie-fake-battery");
      if (!banner) {
        banner = document.createElement("div");
        banner.id = "cookie-fake-battery";
        banner.innerHTML = `
          <div class="battery-icon">🪫</div>
          <div class="battery-info">
            <div class="battery-title">Battery critically low (3%)</div>
            <div class="battery-desc">Plug in your PC immediately or it will automatically shut down.</div>
          </div>
          <button class="battery-close" onclick="this.closest('#cookie-fake-battery').remove()">✕</button>
        `;
        document.body.appendChild(banner);
      }
      setClassicTimeout(
        "fake-battery",
        () => {
          document.getElementById("cookie-fake-battery")?.remove();
        },
        duration || 15000
      );
      break;
    }

    case "admin-monitor": {
      let banner = document.getElementById("cookie-admin-banner");
      if (!banner) {
        banner = document.createElement("div");
        banner.id = "cookie-admin-banner";
        const adminName = String((data?.from as string) || "bacon")
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;");
        banner.innerHTML = `
          <span class="pulse-dot"></span>
          <span>⚠️ <strong>SECURITY ALERT:</strong> Session is being monitored in real-time by Administrator (${adminName}). All activities are logged.</span>
        `;
        document.body.appendChild(banner);
      }
      setClassicTimeout(
        "admin-monitor",
        () => {
          document.getElementById("cookie-admin-banner")?.remove();
        },
        duration || 15000
      );
      break;
    }

    case "panic-doc": {
      document.getElementById("cookie-panic-doc")?.remove();
      const doc = document.createElement("div");
      doc.id = "cookie-panic-doc";
      doc.innerHTML = `
        <div class="panic-toolbar">
          <div class="panic-title">AP History Research Essay - Google Docs</div>
          <div class="panic-menu">File &nbsp; Edit &nbsp; View &nbsp; Insert &nbsp; Format &nbsp; Tools &nbsp; Extensions &nbsp; Help</div>
        </div>
        <div class="panic-doc-page">
          <h2>The Economic Ramifications of the Second Industrial Revolution</h2>
          <p><strong>Abstract:</strong> The transition from steam-powered manufacturing to electrical and chemical-based production systems radically transformed modern labor distribution, urban centralization, and global capital flow.</p>
          <p>During the late nineteenth century, the emergence of standardized interchangeable components and high-throughput rail transportation networks created an unprecedented reduction in marginal logistics costs...</p>
          <p>Furthermore, the consolidation of financial monopolies necessitated modern legislative interventions including antitrust regulations and labor protections.</p>
        </div>
        <div class="panic-hint">Press <strong>ESC</strong> or Click to dismiss disguise</div>
      `;
      const closePanicDoc = () => {
        document.getElementById("cookie-panic-doc")?.remove();
        const cleanup = classicCleanups.get("panic-doc");
        if (cleanup) {
          classicCleanups.delete("panic-doc");
          cleanup();
        }
      };
      const removeEsc = attachEscapeListenerWithIframes(closePanicDoc);
      registerClassicCleanup("panic-doc", removeEsc);
      doc.addEventListener("click", closePanicDoc);
      document.body.appendChild(doc);
      setClassicTimeout("panic-doc", closePanicDoc, duration || 20000);
      break;
    }

    case "ghost-cursor": {
      let cursor = document.getElementById("cookie-ghost-cursor");
      if (!cursor) {
        cursor = document.createElement("div");
        cursor.id = "cookie-ghost-cursor";
        cursor.innerHTML = `
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M4 2L20 12L12 14L8 22L4 2Z" fill="white" stroke="black" stroke-width="1.8"/>
          </svg>
        `;
        document.body.appendChild(cursor);
      }

      if (ghostCursorTimer) window.clearInterval(ghostCursorTimer);
      let curX = window.innerWidth / 2;
      let curY = window.innerHeight / 2;
      ghostCursorTimer = window.setInterval(() => {
        curX += (Math.random() - 0.5) * 180;
        curY += (Math.random() - 0.5) * 180;
        curX = Math.max(10, Math.min(window.innerWidth - 30, curX));
        curY = Math.max(10, Math.min(window.innerHeight - 30, curY));
        if (cursor) {
          cursor.style.transform = `translate3d(${curX}px, ${curY}px, 0)`;
        }
      }, 120);
      setClassicTimeout(
        "ghost-cursor",
        () => {
          if (ghostCursorTimer) {
            window.clearInterval(ghostCursorTimer);
            ghostCursorTimer = null;
          }
          document.getElementById("cookie-ghost-cursor")?.remove();
        },
        duration || 14000
      );
      break;
    }

    case "flash-title": {
      if (!originalTitle) originalTitle = document.title;
      if (titleFlashTimer) window.clearInterval(titleFlashTimer);
      let state = false;
      titleFlashTimer = window.setInterval(() => {
        state = !state;
        document.title = state ? "⚠️ (1) ADMIN VIOLATION DETECTED" : "🚨 FBI OPEN UP";
      }, 800);
      setClassicTimeout(
        "flash-title",
        () => {
          if (titleFlashTimer) {
            window.clearInterval(titleFlashTimer);
            titleFlashTimer = null;
          }
          if (originalTitle) {
            document.title = originalTitle;
            originalTitle = null;
          }
        },
        duration || 12000
      );
      break;
    }

    case "invert-colors": {
      const dur = duration || 10000;
      document.documentElement.classList.add("cookie-chaos-invert");
      setClassicTimeout(
        "invert-colors",
        () => {
          document.documentElement.classList.remove("cookie-chaos-invert");
        },
        dur
      );
      break;
    }

    case "blur": {
      const dur = duration || 10000;
      document.documentElement.classList.add("cookie-chaos-blur");
      setClassicTimeout(
        "blur",
        () => {
          document.documentElement.classList.remove("cookie-chaos-blur");
        },
        dur
      );
      break;
    }

    case "matrix-rain": {
      let canvas = document.getElementById("cookie-matrix-canvas") as HTMLCanvasElement | null;
      if (!canvas) {
        canvas = document.createElement("canvas");
        canvas.id = "cookie-matrix-canvas";
        canvas.style.cssText = "position:fixed;inset:0;z-index:2147483639;pointer-events:none;opacity:0.78;";
        document.body.appendChild(canvas);
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) break;

      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;

      const katakana = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZアイウエオカキクケコサシスセソタチツテト";
      const fontSize = 16;
      const columns = Math.floor(canvas.width / fontSize);
      const drops: number[] = [];
      for (let i = 0; i < columns; i++) {
        drops[i] = Math.random() * -50;
      }

      const drawMatrix = () => {
        ctx.fillStyle = "rgba(0, 0, 0, 0.08)";
        ctx.fillRect(0, 0, canvas!.width, canvas!.height);
        ctx.fillStyle = "#00ff66";
        ctx.font = `${fontSize}px monospace`;

        for (let i = 0; i < drops.length; i++) {
          const text = katakana.charAt(Math.floor(Math.random() * katakana.length));
          ctx.fillText(text, i * fontSize, drops[i] * fontSize);
          if (drops[i] * fontSize > canvas!.height && Math.random() > 0.975) {
            drops[i] = 0;
          }
          drops[i]++;
        }
        matrixAnimFrame = requestAnimationFrame(drawMatrix);
      };
      if (matrixAnimFrame) cancelAnimationFrame(matrixAnimFrame);
      matrixAnimFrame = requestAnimationFrame(drawMatrix);
      setClassicTimeout(
        "matrix-rain",
        () => {
          if (matrixAnimFrame) {
            cancelAnimationFrame(matrixAnimFrame);
            matrixAnimFrame = null;
          }
          document.getElementById("cookie-matrix-canvas")?.remove();
        },
        duration || 12000
      );
      break;
    }

    default:
      applyExtendedChaosEffect(effect, data, playXpError);
      break;
  }
}

export function clearChaosEffects(): void {
  clearExtendedChaosEffects();

  for (const id of classicTimeouts.values()) {
    window.clearTimeout(id);
  }
  classicTimeouts.clear();

  for (const fn of classicCleanups.values()) {
    try {
      fn();
    } catch {}
  }
  classicCleanups.clear();

  // Stop all active HTMLAudioElement instances
  for (const audio of activeAudioElements) {
    try {
      audio.pause();
      audio.currentTime = 0;
      audio.removeAttribute("src");
    } catch {}
  }
  activeAudioElements.clear();

  // Stop all active WebAudio synthesized nodes by resetting AudioContext
  if (audioCtx) {
    try {
      void audioCtx.close().catch(() => {});
    } catch {}
    audioCtx = null;
  }

  // Remove CSS classes
  document.body.classList.remove("cookie-chaos-earthquake");
  document.body.style.transform = "";
  document.documentElement.classList.remove(
    "cookie-chaos-barrel-roll",
    "cookie-chaos-flipped",
    "cookie-chaos-invert",
    "cookie-chaos-blur"
  );

  // Remove DOM elements
  const ids = [
    "cookie-dead-pixel",
    "cookie-eyelash",
    "cookie-fake-battery",
    "cookie-admin-banner",
    "cookie-panic-doc",
    "cookie-ghost-cursor",
    "cookie-matrix-canvas",
    "cookie-disco-overlay",
    "cookie-dvd-bouncer",
    "cookie-fake-bsod",
  ];
  for (const id of ids) {
    const el = document.getElementById(id);
    if (el) el.remove();
  }

  // Clear timers
  if (titleFlashTimer) {
    window.clearInterval(titleFlashTimer);
    titleFlashTimer = null;
  }
  if (originalTitle) {
    document.title = originalTitle;
    originalTitle = null;
  }
  if (ghostCursorTimer) {
    window.clearInterval(ghostCursorTimer);
    ghostCursorTimer = null;
  }
  if (matrixAnimFrame) {
    cancelAnimationFrame(matrixAnimFrame);
    matrixAnimFrame = null;
  }
  if (dvdAnimFrame) {
    cancelAnimationFrame(dvdAnimFrame);
    dvdAnimFrame = null;
  }

  // Cancel any TTS speech
  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    window.speechSynthesis.cancel();
  }
}

const executedTrollEventIds = new Set<string>();

export function executeTrollAction(
  action: string,
  data?: Record<string, unknown>,
  trollEventId?: string
): void {
  if (trollEventId) {
    if (executedTrollEventIds.has(trollEventId)) return;
    executedTrollEventIds.add(trollEventId);
    if (executedTrollEventIds.size > 200) {
      const first = executedTrollEventIds.values().next().value;
      if (first) executedTrollEventIds.delete(first);
    }
  }

  if (action === "sfx") {
    const url = data?.url as string | undefined;
    const vol = typeof data?.volume === "number" ? data.volume : 1.0;
    if (url) {
      playAudioUrl(url, vol);
    } else {
      playSfxByName((data?.sound as string) || "vine-boom", vol);
    }
  } else if (action === "tts") {
    speakTts(
      (data?.text as string) || "Hello from Cookie Shop!",
      typeof data?.pitch === "number" ? data.pitch : 1.0,
      typeof data?.rate === "number" ? data.rate : 1.0,
      typeof data?.volume === "number" ? data.volume : 1.0
    );
  } else if (action === "effect") {
    applyChaosEffect((data?.effect as string) || "earthquake", data);
  } else if (action === "clear") {
    clearChaosEffects();
  }
}

// --- Live Client Registration & SSE Connection ---

const PAGE_INSTANCE_ID: string =
  Math.random().toString(36).substring(2, 10) + Date.now().toString(36).slice(-5);
let currentClientId: string | null = null;
let currentUsername: string = "Guest";
let eventSource: EventSource | null = null;
let heartbeatInterval: number | null = null;
let globalLiveBindingsInitialized = false;
let hasOpenedStreamOnce = false;
let activeGameTitleTracked: string = "";
let activeGameStartedAtMs: number = 0;

function getDeviceFallbackSeed(): string {
  try {
    let seed = localStorage.getItem("sunshine_live_id");
    if (!seed) {
      seed = Math.random().toString(36).substring(2, 11);
      localStorage.setItem("sunshine_live_id", seed);
    }
    return seed;
  } catch {
    return Math.random().toString(36).substring(2, 11);
  }
}

export function getClientId(): string {
  if (currentClientId) return currentClientId;
  try {
    let tabId = sessionStorage.getItem("sunshine_live_tab_id");
    if (!tabId) {
      const rand =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID().replace(/-/g, "").slice(0, 12)
          : Math.random().toString(36).substring(2, 11) + Date.now().toString(36).slice(-4);
      tabId = rand;
      sessionStorage.setItem("sunshine_live_tab_id", tabId);
    }
    currentClientId = tabId;
    return tabId;
  } catch {
    currentClientId = getDeviceFallbackSeed();
    return currentClientId;
  }
}

export function isLiveStreamConnected(): boolean {
  return Boolean(eventSource && eventSource.readyState === EventSource.OPEN);
}

let lockedGuestUsernameCache: string = "";

function deriveDeterministicGuestFromSeed(seed: string): string {
  const raw = String(seed || "sunshine-device");
  let h = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const num = ((h >>> 0) % 9000) + 1000;
  return `guest_${num}`;
}

export function setLockedGuestUsername(nextName: string): void {
  const clean = String(nextName || "").trim().toLowerCase();
  if (!/^guest_\d{4,5}$/.test(clean)) return;
  const prev = lockedGuestUsernameCache || (() => {
    try {
      return localStorage.getItem("cookie_guest_name") || "";
    } catch {
      return "";
    }
  })();
  lockedGuestUsernameCache = clean;
  try {
    localStorage.setItem("cookie_guest_name", clean);
  } catch {}
  void writeLockedGuestIdToIdb(clean);
  if (prev !== clean) {
    currentUsername = getActiveUsername();
    try {
      window.dispatchEvent(new CustomEvent("sunshine-guest-identity-changed", { detail: { username: clean } }));
    } catch {}
  }
}

export function getActiveUsername(): string {
  try {
    const raw = localStorage.getItem("auth_user");
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.username) return parsed.username;
    }
    if (lockedGuestUsernameCache && /^guest_\d{4,5}$/.test(lockedGuestUsernameCache)) {
      return lockedGuestUsernameCache;
    }
    const g = localStorage.getItem("cookie_guest_name");
    if (g && /^guest_\d{4,5}$/.test(g)) {
      lockedGuestUsernameCache = g.toLowerCase();
      return lockedGuestUsernameCache;
    }
  } catch {
    // fallback
  }
  const seed = getOrCreateStorageTokenSync();
  const fallback = deriveDeterministicGuestFromSeed(seed);
  lockedGuestUsernameCache = fallback;
  try {
    localStorage.setItem("cookie_guest_name", fallback);
  } catch {}
  void writeLockedGuestIdToIdb(fallback);
  return fallback;
}

export function detectCurrentGameSession(): {
  game: string;
  isPlayingGame: boolean;
  gameStartedAt: number;
  elapsedSeconds: number;
} {
  if (typeof document === "undefined" || isClientAutoIdle()) {
    return { game: "browsing", isPlayingGame: false, gameStartedAt: 0, elapsedSeconds: 0 };
  }

  let detectedGame = "";
  const chessActivity = String(
    (window as unknown as { __cookieChessActivity?: string }).__cookieChessActivity ||
      (window as unknown as { __cookieCheckersActivity?: string }).__cookieCheckersActivity ||
      "",
  ).trim();
  const inBrowser = document.body.classList.contains("browser-view");
  const inStudio = document.body.classList.contains("studio-view");

  if (chessActivity) {
    detectedGame = chessActivity;
  } else if (inBrowser) {
    const app = (window as unknown as {
      sunshineApp?: { getActiveTab?: () => { title?: string; isUrlLoaded?: boolean; isGame?: boolean } | null };
    }).sunshineApp;
    const activeTab = app?.getActiveTab?.();
    const rawTitle = (activeTab?.title || "").trim();
    if (
      activeTab?.isGame &&
      rawTitle &&
      rawTitle.toLowerCase() !== "new tab" &&
      rawTitle.toLowerCase() !== "fetching data..." &&
      rawTitle.toLowerCase() !== "operation cookie"
    ) {
      detectedGame = rawTitle.replace(/^game:\s*/i, "").split("/")[0].trim().toLowerCase();
    }
  } else if (inStudio) {
    detectedGame = "game studio";
  }

  if (detectedGame) {
    if (detectedGame !== activeGameTitleTracked) {
      activeGameTitleTracked = detectedGame;
      activeGameStartedAtMs = Date.now();
    }
    const elapsed = Math.max(1, Math.floor((Date.now() - activeGameStartedAtMs) / 1000));
    return {
      game: detectedGame,
      isPlayingGame: true,
      gameStartedAt: activeGameStartedAtMs,
      elapsedSeconds: elapsed,
    };
  }

  activeGameTitleTracked = "";
  activeGameStartedAtMs = 0;
  return {
    game: "browsing",
    isPlayingGame: false,
    gameStartedAt: 0,
    elapsedSeconds: 0,
  };
}

const AUTO_IDLE_MS = 60 * 1000;
const HIDDEN_IDLE_MS = 45 * 1000;
const HIDDEN_PAUSE_MS = 90 * 1000;
const IDLE_DISCONNECT_MS = 2 * 60 * 1000;
const HIDDEN_DISCONNECT_MS = 2 * 60 * 1000;
const MAX_SSE_RETRIES = 4;
let lastActivityAtMs = Date.now();
let hiddenSinceMs = typeof document !== "undefined" && document.hidden ? Date.now() : 0;
let currentAutoIdle = false;
let idleDisconnected = false;
let hiddenPaused = false;
let sseRetryCount = 0;
let sseRetryTimer: number | null = null;
let idleListenersBound = false;

export function isClientAutoIdle(): boolean {
  const now = Date.now();
  if (hiddenSinceMs > 0 && now - hiddenSinceMs >= HIDDEN_IDLE_MS) {
    return true;
  }
  if (typeof document !== "undefined" && !document.hidden && document.activeElement?.tagName === "IFRAME") {
    return false;
  }
  return now - lastActivityAtMs >= AUTO_IDLE_MS;
}

export function isClientIdleDisconnected(): boolean {
  return idleDisconnected;
}

function shouldIdleDisconnect(): boolean {
  const now = Date.now();
  if (hiddenSinceMs > 0 && now - hiddenSinceMs >= HIDDEN_DISCONNECT_MS) {
    return true;
  }
  // Don't close the tab while the user is actively focused inside a game/proxy iframe in the foreground
  if (typeof document !== "undefined" && !document.hidden && document.activeElement?.tagName === "IFRAME") {
    return false;
  }
  return now - lastActivityAtMs >= IDLE_DISCONNECT_MS;
}

function closeOrUnloadIdleTab(bypassLeaveConfirm = false): void {
  if (bypassLeaveConfirm) {
    try {
      (window as unknown as Record<string, unknown>).bypassPreventClosing = true;
    } catch {}
  }
  try {
    window.open("", "_self");
    window.close();
  } catch {}
  // Normal browser tabs block window.close(); replace with about:blank so the page & all sockets unload cleanly
  window.setTimeout(() => {
    if (bypassLeaveConfirm) {
      try {
        (window as unknown as Record<string, unknown>).bypassPreventClosing = true;
      } catch {}
    }
    try {
      window.location.replace("about:blank");
    } catch {}
  }, 150);
}

function handleAccountBannedKick(reason = "Moderation has paused your access to Operation Cookie."): void {
  idleDisconnected = true;
  currentAutoIdle = true;
  try {
    eventSource?.close();
  } catch {}
  eventSource = null;
  try {
    localStorage.removeItem("auth_token");
    localStorage.removeItem("auth_user");
    indexedDB?.deleteDatabase?.("sunshine_auth_session_db");
  } catch {}
  try {
    window.dispatchEvent(new CustomEvent("sunshine-account-banned", { detail: { reason } }));
  } catch {}
}

function enterIdleDisconnect(reason = "paused due to inactivity", closeTab = false): void {
  if (idleDisconnected) return;
  idleDisconnected = true;
  currentAutoIdle = true;
  try {
    eventSource?.close();
  } catch {}
  eventSource = null;

  try {
    const clientId = getClientId();
    const payload = JSON.stringify({
      clientId,
      instanceId: PAGE_INSTANCE_ID,
      username: getActiveUsername(),
    });
    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      navigator.sendBeacon("/api/live/offline", new Blob([payload], { type: "application/json" }));
    }
  } catch {}

  try {
    window.dispatchEvent(
      new CustomEvent("sunshine-idle-disconnect", { detail: { disconnected: true, reason } })
    );
  } catch {}

  if (closeTab) {
    // Only bypass the leave confirmation when closing due to inactivity
    closeOrUnloadIdleTab(true);
    return;
  }

  try {
    const w = window as unknown as { showToast?: (m: string, t?: string) => void };
    if (typeof w.showToast === "function" && typeof document !== "undefined" && !document.hidden) {
      w.showToast("paused live connection due to inactivity — move or click to reconnect", "info");
    }
  } catch {}
}

function resumeFromIdleDisconnect(): void {
  if (!idleDisconnected) return;
  idleDisconnected = false;
  currentAutoIdle = false;
  lastActivityAtMs = Date.now();
  hiddenSinceMs = typeof document !== "undefined" && document.hidden ? Date.now() : 0;
  try {
    window.dispatchEvent(
      new CustomEvent("sunshine-idle-disconnect", { detail: { disconnected: false } })
    );
  } catch {}
  connectLiveEventSource();
  sendHeartbeat();
}

function pauseForHiddenTab(): void {
  if (hiddenPaused || idleDisconnected) return;
  hiddenPaused = true;
  if (sseRetryTimer) {
    window.clearTimeout(sseRetryTimer);
    sseRetryTimer = null;
  }
  try {
    eventSource?.close();
  } catch {}
  eventSource = null;
}

function resumeFromHiddenTab(): void {
  if (!hiddenPaused || idleDisconnected) return;
  hiddenPaused = false;
  sseRetryCount = 0;
  connectLiveEventSource();
  sendHeartbeat();
}

function updateAutoIdleState(triggerHeartbeatOnChange = true): void {
  if (idleDisconnected) return;
  const next = isClientAutoIdle();
  if (next !== currentAutoIdle) {
    currentAutoIdle = next;
    try {
      window.dispatchEvent(new CustomEvent("sunshine-idle-change", { detail: { idle: next } }));
    } catch {}
    if (triggerHeartbeatOnChange) {
      sendHeartbeat();
    }
  }
}

export interface ListeningTrackPresence {
  title: string;
  artist: string;
  artwork?: string;
}

let activeListeningTrack: ListeningTrackPresence | null = null;
let listeningHeartbeatTimer: number | null = null;

export function getActiveListeningTrack(): ListeningTrackPresence | null {
  return activeListeningTrack;
}

export function setActiveListeningTrack(track: ListeningTrackPresence | null): void {
  const clean =
    track && track.title
      ? {
          title: String(track.title).trim().slice(0, 120),
          artist: String(track.artist || "unknown artist").trim().slice(0, 80),
          artwork: track.artwork ? String(track.artwork).slice(0, 300) : "",
        }
      : null;
  const prevSig = activeListeningTrack ? `${activeListeningTrack.title}|${activeListeningTrack.artist}` : "";
  const nextSig = clean ? `${clean.title}|${clean.artist}` : "";
  if (prevSig === nextSig) return;
  activeListeningTrack = clean;
  try {
    window.dispatchEvent(new CustomEvent("sunshine-listening-change", { detail: activeListeningTrack }));
  } catch {}
  if (listeningHeartbeatTimer) window.clearTimeout(listeningHeartbeatTimer);
  listeningHeartbeatTimer = window.setTimeout(() => {
    listeningHeartbeatTimer = null;
    sendHeartbeat();
  }, 250);
}

function sendHeartbeat(page?: string, overrideGame?: string): void {
  if (idleDisconnected) return;
  const clientId = getClientId();
  const username = getActiveUsername();
  const activePage = page || window.location.pathname;
  currentAutoIdle = isClientAutoIdle();
  const session = detectCurrentGameSession();
  const isPlayingGame = !currentAutoIdle && session.isPlayingGame;
  const activeGame = currentAutoIdle ? "browsing" : (overrideGame || session.game || "browsing");
  const gameStartedAt = isPlayingGame ? session.gameStartedAt : 0;
  let authToken = "";
  try {
    authToken = localStorage.getItem("auth_token") || "";
  } catch {}

  const devSig = getCachedDeviceSigSync();
  void fetch("/api/live/heartbeat", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      "Content-Type": "application/json",
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
    },
    body: JSON.stringify({
      clientId,
      instanceId: PAGE_INSTANCE_ID,
      username,
      page: activePage,
      game: activeGame,
      isPlayingGame,
      gameStartedAt,
      listeningTrack: activeListeningTrack,
      idle: currentAutoIdle,
      fingerprint_id: devSig.fingerprint_id,
      storage_token: devSig.storage_token,
    }),
  })
    .then(async (res) => {
      const data = await res.json().catch(() => null);
      if (res.status === 403 && data?.banned) {
        handleAccountBannedKick(String(data.error || "Your account has been banned."));
        return;
      }
      if (typeof data?.guestUsername === "string" && /^guest_\d{4,5}$/i.test(data.guestUsername.trim())) {
        setLockedGuestUsername(data.guestUsername.trim());
      }
      if (Array.isArray(data?.actions) && data.actions.length > 0) {
        for (const act of data.actions) {
          handleIncomingLiveMessage(act);
        }
      }
    })
    .catch(() => {
      // ignore failed heartbeats
    });
}

function connectLiveEventSource(): void {
  if (typeof window === "undefined") return;
  if (idleDisconnected || hiddenPaused) return;
  if (typeof document !== "undefined" && document.hidden && hiddenSinceMs > 0 && Date.now() - hiddenSinceMs >= HIDDEN_PAUSE_MS) {
    return;
  }
  if (sseRetryTimer) {
    window.clearTimeout(sseRetryTimer);
    sseRetryTimer = null;
  }
  try {
    eventSource?.close();
  } catch {}

  const clientId = getClientId();
  currentUsername = getActiveUsername();
  const page = encodeURIComponent(window.location.pathname);
  const user = encodeURIComponent(currentUsername);
  const idleFlag = isClientAutoIdle() ? "1" : "0";
  let authToken = "";
  try {
    authToken = localStorage.getItem("auth_token") || "";
  } catch {}

  const devSig = getCachedDeviceSigSync();
  const streamUrl = `/api/live/stream?id=${encodeURIComponent(clientId)}&instance=${encodeURIComponent(PAGE_INSTANCE_ID)}&user=${user}&page=${page}&idle=${idleFlag}${
    authToken ? `&token=${encodeURIComponent(authToken)}` : ""
  }${devSig.storage_token ? `&st=${encodeURIComponent(devSig.storage_token)}` : ""}${
    devSig.fingerprint_id ? `&fp=${encodeURIComponent(devSig.fingerprint_id)}` : ""
  }`;
  const es = new EventSource(streamUrl);
  eventSource = es;

  es.onopen = () => {
    sseRetryCount = 0;
    if (sseRetryTimer) {
      window.clearTimeout(sseRetryTimer);
      sseRetryTimer = null;
    }
    const isReconnect = hasOpenedStreamOnce;
    hasOpenedStreamOnce = true;
    sendHeartbeat();
    claimPendingCoinGrants();
    try {
      window.dispatchEvent(new CustomEvent("sunshine-sse-open", { detail: { isReconnect } }));
    } catch {}
  };

  es.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      if (!msg) return;
      handleIncomingLiveMessage(msg);
    } catch (err) {
      console.warn("Failed to parse SSE live message:", err);
    }
  };

  es.onerror = () => {
    try {
      es.close();
    } catch {}
    if (eventSource === es) eventSource = null;
    if (idleDisconnected) return;
    const delayMs = Math.min(30000, 2000 * Math.pow(2, Math.min(sseRetryCount++, 4)));
    if (sseRetryTimer) window.clearTimeout(sseRetryTimer);
    sseRetryTimer = window.setTimeout(() => {
      sseRetryTimer = null;
      connectLiveEventSource();
    }, delayMs);
  };
}

// Shared dispatcher for both SSE stream messages and HTTP-heartbeat queued admin actions
function handleIncomingLiveMessage(msg: any): void {
  try {
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "connected" && msg.isGuest && typeof msg.username === "string") {
      setLockedGuestUsername(msg.username);
    } else if (msg.type === "admin-chaos") {
        executeTrollAction(msg.action, msg.data, msg.data?.trollEventId || msg.trollEventId);
      } else if (msg.type === "ai-puppet-action" && msg.action) {
        const targetLower = String(msg.targetUsername || "").trim().toLowerCase();
        const meLower = String(currentUsername || getActiveUsername() || "").trim().toLowerCase();
        if (!targetLower || targetLower === meLower) {
          executeAiAction(msg.action);
        }
      } else if (msg.type === "cookie-coins:grant") {
        const grantId = String(msg.grantId || "");
        const amount = Math.floor(Number(msg.amount || 0));
        if (amount > 0 && recordClaimedGrantId(grantId)) {
          addCookieCoins(amount, msg.reason || (msg.from ? `gift from @${msg.from}` : "server gift"));
          if (grantId) ackClaimedCoinGrants([grantId]);
        }
      } else if (msg.type === "cookie-master:grant") {
        const prev = getCookieMasterState();
        setCookieMasterState({
          active: true,
          licenseKey: String(msg.subscriptionId || prev?.licenseKey || "gifted"),
          subscriptionId: String(msg.subscriptionId || prev?.subscriptionId || ""),
          status: "active",
          verifiedAt: Date.now(),
          expiresAt: Number(msg.expiresAt) || Date.now() + 30 * 24 * 60 * 60 * 1000,
          cancelledAt: null,
          lastDailyClaimAt: prev?.lastDailyClaimAt || 0,
        });
        const w = window as unknown as { showToast?: (m: string, t?: string) => void };
        if (typeof w.showToast === "function") {
          const durText = msg.days ? `${msg.days} day${Number(msg.days) === 1 ? "" : "s"}` : "1 month";
          w.showToast(
            `@${msg.from || "admin"} granted you ${durText} of cookie master!`,
            "success",
          );
        }
      } else if (msg.type === "cookie-master:revoke") {
        setCookieMasterState(null);
        const w = window as unknown as { showToast?: (m: string, t?: string) => void };
        if (typeof w.showToast === "function") {
          w.showToast("your cookie master membership was updated by an admin", "info");
        }
      } else if (msg.type === "economy-config:updated" && msg.config) {
        window.dispatchEvent(new CustomEvent("sunshine-economy-updated", { detail: msg.config }));
      } else if (msg.type === "admin:announce" && msg.message) {
        const w = window as unknown as { showToast?: (m: string, t?: string) => void };
        if (typeof w.showToast === "function") {
          const sev = msg.severity === "error" || msg.severity === "warning" ? "error" : msg.severity === "success" ? "success" : "info";
          w.showToast(`[admin] ${String(msg.message)}`, sev);
        }
      } else if (msg.type === "admin:reload") {
        const w = window as unknown as { showToast?: (m: string, t?: string) => void };
        if (typeof w.showToast === "function") {
          w.showToast("reloading to apply latest update...", "info");
        }
        window.setTimeout(() => {
          try { window.location.reload(); } catch {}
        }, 900);
      } else if (msg.type === "admin:open-url" && typeof msg.url === "string") {
        const safeUrl = msg.url.trim();
        if (/^https?:\/\/.+/i.test(safeUrl)) {
          try {
            const app = (window as unknown as { sunshineApp?: { handleSearch?: (u: string) => void } }).sunshineApp;
            if (app?.handleSearch) app.handleSearch(safeUrl);
          } catch {}
        }
      } else if (msg.type === "admin:grant-adfree") {
        const days = Math.max(1, Math.floor(Number(msg.days) || 1));
        activateAdFreePass(days * 24 * 60 * 60 * 1000);
        const w = window as unknown as { showToast?: (m: string, t?: string) => void };
        if (typeof w.showToast === "function") {
          w.showToast(`@${msg.from || "admin"} granted you ${days} day${days === 1 ? "" : "s"} of ad-free browsing!`, "success");
        }
      } else if (msg.type === "admin:grant-tokens") {
        const count = Math.max(1, Math.floor(Number(msg.count) || 1));
        addShopPrankTokens(count);
        const w = window as unknown as { showToast?: (m: string, t?: string) => void };
        if (typeof w.showToast === "function") {
          w.showToast(`@${msg.from || "admin"} granted you +${count} free shop prank token${count === 1 ? "" : "s"}!`, "success");
        }
      } else if (msg.type === "admin:grant-candy-canes") {
        const amount = Math.max(1, Math.floor(Number(msg.amount) || 0));
        if (amount > 0) {
          addCandyCanes(amount, String(msg.reason || `gift from @${msg.from || "admin"}`));
        }
      } else if (msg.type === "chat-event") {
        window.dispatchEvent(new CustomEvent("sunshine-chat-event", { detail: msg }));
      } else if (msg.type === "chess-event") {
        window.dispatchEvent(new CustomEvent("sunshine-chess-event", { detail: msg }));
      } else if (msg.type === "checkers-event") {
        window.dispatchEvent(new CustomEvent("sunshine-checkers-event", { detail: msg }));
      } else if (msg.type === "voice-event") {
        window.dispatchEvent(new CustomEvent("sunshine-voice-event", { detail: msg }));
      } else if (msg.type === "studio-event") {
        window.dispatchEvent(new CustomEvent("sunshine-studio-event", { detail: msg }));
      } else if (msg.type === "presence-event") {
        window.dispatchEvent(new CustomEvent("sunshine-presence-event", { detail: msg }));
      } else if (msg.type === "cloudplay-event") {
        window.dispatchEvent(new CustomEvent("sunshine-cloudplay-event", { detail: msg }));
      } else if (msg.type === "watchparty-event") {
        window.dispatchEvent(new CustomEvent("sunshine-watchparty-event", { detail: msg }));
      } else if (msg.type === "watchparty-signal") {
        window.dispatchEvent(new CustomEvent("sunshine-watchparty-signal", { detail: msg }));
      } else if (msg.type === "account:banned") {
        handleAccountBannedKick(String(msg.reason || "Your account has been banned."));
      } else if (msg.type === "session:revoked" && Array.isArray(msg.revokedHashes)) {
        void (async () => {
          try {
            const rawToken = localStorage.getItem("auth_token") || "";
            if (!rawToken || !crypto?.subtle) return;
            const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rawToken));
            const hex = Array.from(new Uint8Array(digest))
              .map((b) => b.toString(16).padStart(2, "0"))
              .join("")
              .slice(0, 24);
            if ((msg.revokedHashes as string[]).includes(hex)) {
              localStorage.removeItem("auth_token");
              localStorage.removeItem("auth_user");
              try {
                indexedDB?.deleteDatabase?.("sunshine_auth_session_db");
              } catch {}
              window.dispatchEvent(new CustomEvent("cloudsync-auth-changed", { detail: null }));
              const w = window as unknown as { showToast?: (t: string, m: string) => void };
              w.showToast?.("info", "this device was signed out from your account settings");
            }
          } catch {}
        })();
    } else if (msg.type === "ads-config:updated") {
      const u = encodeURIComponent(currentUsername || getActiveUsername() || "");
      const tok = localStorage.getItem("auth_token") || "";
      void fetch(`/api/ads/config?user=${u}`, {
        headers: tok ? { Authorization: `Bearer ${tok}` } : undefined,
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d?.ok) applyServerAdsConfig(d, currentUsername || getActiveUsername());
        })
        .catch(() => {
          if (msg.config) applyServerAdsConfig(msg.config, currentUsername || getActiveUsername());
        });
    } else if (msg.type === "oxium:promo" && msg.promo) {
      showOxiumPromoToast(msg.promo);
    }
  } catch (err) {
    console.warn("Failed to handle live message:", err);
  }
}

export function initLiveClient(): void {
  // Sync server-controlled global & per-user ads toggle on startup
  try {
    const u = encodeURIComponent(getActiveUsername() || "");
    const tok = localStorage.getItem("auth_token") || "";
    void fetch(`/api/ads/config?user=${u}`, {
      headers: tok ? { Authorization: `Bearer ${tok}` } : undefined,
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.ok) applyServerAdsConfig(d, getActiveUsername());
      })
      .catch(() => {});
  } catch {}
  if (typeof window === "undefined") return;

  if (!idleListenersBound) {
    idleListenersBound = true;
    const markActive = () => {
      const now = Date.now();
      sseRetryCount = 0;
      if (idleDisconnected) {
        resumeFromIdleDisconnect();
        return;
      }
      if (hiddenPaused && !(typeof document !== "undefined" && document.hidden)) {
        resumeFromHiddenTab();
        return;
      }
      if (now - lastActivityAtMs < 500 && !currentAutoIdle) return;
      lastActivityAtMs = now;
      hiddenSinceMs = document.hidden ? hiddenSinceMs || now : 0;
      updateAutoIdleState(true);
    };
    for (const evt of ["mousemove", "mousedown", "keydown", "touchstart", "scroll", "focus"] as const) {
      window.addEventListener(evt, markActive, { passive: true });
    }
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        hiddenSinceMs = Date.now();
      } else {
        hiddenSinceMs = 0;
        lastActivityAtMs = Date.now();
        sseRetryCount = 0;
        if (idleDisconnected) {
          resumeFromIdleDisconnect();
          return;
        }
        if (hiddenPaused) {
          resumeFromHiddenTab();
          return;
        }
      }
      updateAutoIdleState(true);
    });
    window.setInterval(() => updateAutoIdleState(true), 15000);
  }

  // Wait briefly for device fingerprint + IndexedDB guest lock before opening initial SSE
  // so the server immediately binds this computer to its single locked guest_XXXX on first connect.
  void Promise.race([
    Promise.all([
      getDeviceSignature().catch(() => null),
      readLockedGuestIdFromIdb()
        .then((idbGuest) => {
          if (idbGuest && /^guest_\d{4,5}$/i.test(idbGuest)) {
            setLockedGuestUsername(idbGuest);
          }
        })
        .catch(() => null),
    ]),
    new Promise<void>((resolve) => window.setTimeout(resolve, 650)),
  ]).finally(() => {
    connectLiveEventSource();
    sendHeartbeat();
  });

  // Setup periodic heartbeat every 20 seconds so online status & game playtime stay live without mobile battery/timer churn
  if (heartbeatInterval) window.clearInterval(heartbeatInterval);
  heartbeatInterval = window.setInterval(() => {
    if (!idleDisconnected && !hiddenPaused) {
      sendHeartbeat();
    }
  }, 20000);

  if (!globalLiveBindingsInitialized) {
    globalLiveBindingsInitialized = true;

    document.addEventListener("visibilitychange", () => {
      if (idleDisconnected || hiddenPaused) return;
      if (!document.hidden && (!eventSource || eventSource.readyState === EventSource.CLOSED)) {
        connectLiveEventSource();
      }
      if (!document.hidden) {
        sendHeartbeat();
      }
    });

    // Listen for storage changes in case user signs in/out in another tab
    window.addEventListener("storage", (e) => {
      if (idleDisconnected || hiddenPaused) return;
      if (e.key === "auth_user" || e.key === "auth_token") {
        connectLiveEventSource();
        sendHeartbeat();
      }
    });

    window.addEventListener("cloudsync-auth-changed", () => {
      if (idleDisconnected || hiddenPaused) return;
      connectLiveEventSource();
      sendHeartbeat();
    });

    window.addEventListener("online", () => {
      sseRetryCount = 0;
      if (idleDisconnected || hiddenPaused || (typeof document !== "undefined" && document.hidden)) return;
      connectLiveEventSource();
      sendHeartbeat();
    });

    window.addEventListener("pagehide", (ev: PageTransitionEvent) => {
      if (ev.persisted || isTouchMobileOrTablet()) return;
      try {
        const blob = new Blob(
          [JSON.stringify({ clientId: getClientId(), instanceId: PAGE_INSTANCE_ID })],
          { type: "application/json" },
        );
        navigator.sendBeacon?.("/api/live/offline", blob);
      } catch {}
    });

    // Listen for custom game change events
    window.addEventListener("game-switched", ((e: CustomEvent) => {
      if (e.detail?.gameTitle) {
        activeGameTitleTracked = String(e.detail.gameTitle).toLowerCase();
        activeGameStartedAtMs = Date.now();
      }
      sendHeartbeat(undefined, e.detail?.gameTitle);
    }) as EventListener);

    // Listen for targeted shop trolls over BroadcastChannel as a fast multi-tab fallback
    try {
      const trollBc = new BroadcastChannel("cookie_live_troll_channel");
      trollBc.onmessage = (ev) => {
        const msg = ev.data;
        if (!msg || msg.type !== "SHOP_TROLL") return;
        const myId = getClientId();
        const myUser = getActiveUsername().toLowerCase();
        const normTarget = (msg.targetUsername || "").trim().toLowerCase();
        const matchId = msg.targetClientId && msg.targetClientId === myId;
        const matchUser = normTarget && normTarget === myUser;
        if (!matchId && !matchUser) return;

        executeTrollAction(msg.action, msg.data, msg.trollEventId || msg.data?.trollEventId);
      };
    } catch {}

    // Check active Oxium Network promo once on session init
    window.setTimeout(() => {
      fetch("/api/oxium/announcements?site=operation-cookie")
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data && Array.isArray(data.promos) && data.promos.length > 0) {
            showOxiumPromoToast(data.promos[0]);
          }
        })
        .catch(() => {});
    }, 2200);
  }

  // Initial heartbeat is triggered once device signature/guest identity resolves above
}

function showOxiumPromoToast(promo: {
  id?: string;
  title?: string;
  message?: string;
  linksUrl?: string;
}) {
  if (!promo || !promo.message) return;
  const promoId = String(promo.id || promo.message);
  try {
    if (localStorage.getItem("oxium_dismissed_promo") === promoId) return;
  } catch {}
  if (document.getElementById("oxium-live-promo-toast")) return;

  const box = document.createElement("div");
  box.id = "oxium-live-promo-toast";
  box.style.cssText = [
    "position:fixed",
    "bottom:18px",
    "right:18px",
    "z-index:999990",
    "width:310px",
    "max-width:calc(100vw - 24px)",
    "background:rgba(15,18,30,0.96)",
    "color:#f8fafc",
    "border:1px solid rgba(129,140,248,0.45)",
    "border-radius:14px",
    "padding:12px 14px",
    "box-shadow:0 16px 40px rgba(0,0,0,0.5)",
    "backdrop-filter:blur(10px)",
    "font-family:inherit",
  ].join(";");

  const titleEl = document.createElement("div");
  titleEl.textContent = promo.title || "Oxium Network";
  titleEl.style.cssText = "font-size:12.5px;font-weight:700;margin-bottom:4px;color:#e0e7ff;";

  const msgEl = document.createElement("div");
  msgEl.textContent = promo.message;
  msgEl.style.cssText = "font-size:11.5px;line-height:1.4;color:#cbd5e1;margin-bottom:9px;";

  const row = document.createElement("div");
  row.style.cssText = "display:flex;gap:8px;align-items:center;";

  const link = document.createElement("a");
  link.href = promo.linksUrl || "/oxium/links";
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = "click here for links";
  link.style.cssText =
    "flex:1;text-align:center;text-decoration:none;background:#f4f4f5;color:#09090b;padding:6px 10px;border-radius:8px;font-size:11px;font-weight:600;";

  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "dismiss";
  close.style.cssText =
    "background:rgba(255,255,255,0.08);color:#cbd5e1;border:none;border-radius:8px;padding:6px 9px;font-size:11px;cursor:pointer;";
  close.onclick = () => {
    try {
      localStorage.setItem("oxium_dismissed_promo", promoId);
    } catch {}
    box.remove();
  };

  row.appendChild(link);
  row.appendChild(close);
  box.appendChild(titleEl);
  box.appendChild(msgEl);
  box.appendChild(row);
  document.body.appendChild(box);
}
