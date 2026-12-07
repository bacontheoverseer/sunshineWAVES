import { isChristmasSeason } from "./christmasEvent.ts";

const MUTE_STORAGE_KEY = "sunshine_christmas_music_muted_v1";

// MIDI note number -> frequency in Hz
function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

interface PianoEvent {
  /** Notes to strike simultaneously (MIDI numbers) */
  notes: number[];
  /** Duration in beats before next event */
  beats: number;
  /** Optional relative softness (0.3 - 1.0) */
  vel?: number;
}

// Peaceful medley of classic public-domain Christmas carols arranged for soft piano
// 1) Silent Night (C major, gentle 3/4 feel)
const SILENT_NIGHT: PianoEvent[] = [
  { notes: [48, 55, 67], beats: 1.5, vel: 0.72 },
  { notes: [69], beats: 0.5, vel: 0.65 },
  { notes: [67], beats: 1.0, vel: 0.68 },
  { notes: [48, 55, 64], beats: 3.0, vel: 0.62 },
  { notes: [48, 55, 67], beats: 1.5, vel: 0.72 },
  { notes: [69], beats: 0.5, vel: 0.65 },
  { notes: [67], beats: 1.0, vel: 0.68 },
  { notes: [48, 55, 64], beats: 3.0, vel: 0.62 },
  { notes: [55, 62, 74], beats: 2.0, vel: 0.75 },
  { notes: [74], beats: 1.0, vel: 0.68 },
  { notes: [55, 59, 71], beats: 3.0, vel: 0.68 },
  { notes: [48, 55, 72], beats: 2.0, vel: 0.74 },
  { notes: [72], beats: 1.0, vel: 0.68 },
  { notes: [48, 52, 67], beats: 3.0, vel: 0.65 },
  { notes: [53, 57, 69], beats: 2.0, vel: 0.72 },
  { notes: [69], beats: 1.0, vel: 0.65 },
  { notes: [53, 60, 72], beats: 1.5, vel: 0.75 },
  { notes: [71], beats: 0.5, vel: 0.65 },
  { notes: [69], beats: 1.0, vel: 0.68 },
  { notes: [48, 55, 67], beats: 1.5, vel: 0.7 },
  { notes: [69], beats: 0.5, vel: 0.62 },
  { notes: [67], beats: 1.0, vel: 0.66 },
  { notes: [48, 55, 64], beats: 3.0, vel: 0.62 },
  { notes: [55, 62, 74], beats: 2.0, vel: 0.76 },
  { notes: [74], beats: 1.0, vel: 0.68 },
  { notes: [55, 59, 77], beats: 1.5, vel: 0.76 },
  { notes: [74], beats: 0.5, vel: 0.66 },
  { notes: [71], beats: 1.0, vel: 0.68 },
  { notes: [48, 55, 72], beats: 3.0, vel: 0.72 },
  { notes: [48, 52, 76], beats: 3.0, vel: 0.7 },
  { notes: [48, 55, 72], beats: 1.5, vel: 0.68 },
  { notes: [67], beats: 0.5, vel: 0.6 },
  { notes: [64], beats: 1.0, vel: 0.62 },
  { notes: [55, 59, 67], beats: 1.5, vel: 0.66 },
  { notes: [65], beats: 0.5, vel: 0.6 },
  { notes: [62], beats: 1.0, vel: 0.6 },
  { notes: [48, 52, 55, 60], beats: 4.5, vel: 0.58 },
];

// 2) Gentle Jingle Bells ballad (C major)
const JINGLE_BELLS_SOFT: PianoEvent[] = [
  { notes: [48, 55, 64], beats: 1.0, vel: 0.68 },
  { notes: [64], beats: 1.0, vel: 0.64 },
  { notes: [52, 64], beats: 2.0, vel: 0.7 },
  { notes: [48, 55, 64], beats: 1.0, vel: 0.68 },
  { notes: [64], beats: 1.0, vel: 0.64 },
  { notes: [52, 64], beats: 2.0, vel: 0.7 },
  { notes: [48, 55, 64], beats: 1.0, vel: 0.7 },
  { notes: [67], beats: 1.0, vel: 0.72 },
  { notes: [52, 60], beats: 1.5, vel: 0.66 },
  { notes: [62], beats: 0.5, vel: 0.64 },
  { notes: [48, 55, 64], beats: 4.0, vel: 0.68 },
  { notes: [53, 57, 65], beats: 1.0, vel: 0.7 },
  { notes: [65], beats: 1.0, vel: 0.66 },
  { notes: [53, 65], beats: 1.5, vel: 0.68 },
  { notes: [65], beats: 0.5, vel: 0.62 },
  { notes: [48, 55, 65], beats: 1.0, vel: 0.68 },
  { notes: [64], beats: 1.0, vel: 0.66 },
  { notes: [52, 64], beats: 1.5, vel: 0.66 },
  { notes: [64], beats: 0.5, vel: 0.62 },
  { notes: [55, 59, 67], beats: 1.0, vel: 0.7 },
  { notes: [67], beats: 1.0, vel: 0.68 },
  { notes: [65], beats: 1.0, vel: 0.66 },
  { notes: [62], beats: 1.0, vel: 0.64 },
  { notes: [48, 52, 55, 60], beats: 4.5, vel: 0.6 },
];

// 3) We Wish You a Merry Christmas (C major, soft lullaby pace)
const WE_WISH_YOU: PianoEvent[] = [
  { notes: [60], beats: 1.0, vel: 0.64 },
  { notes: [53, 57, 65], beats: 1.0, vel: 0.7 },
  { notes: [65], beats: 0.5, vel: 0.62 },
  { notes: [67], beats: 0.5, vel: 0.64 },
  { notes: [65], beats: 0.5, vel: 0.62 },
  { notes: [64], beats: 0.5, vel: 0.62 },
  { notes: [50, 57, 62], beats: 1.0, vel: 0.68 },
  { notes: [62], beats: 1.0, vel: 0.62 },
  { notes: [62], beats: 1.0, vel: 0.64 },
  { notes: [55, 59, 67], beats: 1.0, vel: 0.7 },
  { notes: [67], beats: 0.5, vel: 0.64 },
  { notes: [69], beats: 0.5, vel: 0.66 },
  { notes: [67], beats: 0.5, vel: 0.64 },
  { notes: [65], beats: 0.5, vel: 0.62 },
  { notes: [48, 55, 64], beats: 1.0, vel: 0.68 },
  { notes: [60], beats: 1.0, vel: 0.62 },
  { notes: [60], beats: 1.0, vel: 0.64 },
  { notes: [57, 60, 69], beats: 1.0, vel: 0.72 },
  { notes: [69], beats: 0.5, vel: 0.64 },
  { notes: [70], beats: 0.5, vel: 0.66 },
  { notes: [69], beats: 0.5, vel: 0.64 },
  { notes: [67], beats: 0.5, vel: 0.64 },
  { notes: [53, 57, 65], beats: 1.0, vel: 0.7 },
  { notes: [62], beats: 1.0, vel: 0.64 },
  { notes: [60], beats: 0.5, vel: 0.6 },
  { notes: [60], beats: 0.5, vel: 0.6 },
  { notes: [50, 62], beats: 1.0, vel: 0.66 },
  { notes: [55, 67], beats: 1.0, vel: 0.68 },
  { notes: [52, 64], beats: 1.0, vel: 0.66 },
  { notes: [53, 57, 60, 65], beats: 4.5, vel: 0.6 },
];

const MEDLEY: PianoEvent[] = [
  ...SILENT_NIGHT,
  ...JINGLE_BELLS_SOFT,
  ...WE_WISH_YOU,
];

// Gentle slow tempo (~68 BPM)
const BEAT_SECONDS = 60 / 68;

let audioCtx: AudioContext | null = null;
let masterGain: GainNode | null = null;
let delayNode: DelayNode | null = null;
let feedbackGain: GainNode | null = null;
let initialized = false;
let isPlaying = false;
let stepIndex = 0;
let timerId: number | null = null;

function dispatchState(): void {
  try {
    window.dispatchEvent(
      new CustomEvent("christmas-music-state", {
        detail: { muted: isChristmasMusicMuted(), playing: isPlaying },
      }),
    );
  } catch {
    // ignore
  }
}

export function isChristmasMusicMuted(): boolean {
  try {
    return localStorage.getItem(MUTE_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function isChristmasMusicPlaying(): boolean {
  return isPlaying && !isChristmasMusicMuted();
}

function ensureAudioGraph(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (audioCtx) return audioCtx;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!Ctor) return null;

  try {
    audioCtx = new Ctor();
    masterGain = audioCtx.createGain();
    masterGain.gain.value = 0.11; // Soft background volume

    // Subtle warm room echo tail
    delayNode = audioCtx.createDelay(1.0);
    delayNode.delayTime.value = 0.28;

    feedbackGain = audioCtx.createGain();
    feedbackGain.gain.value = 0.24;

    const wetFilter = audioCtx.createBiquadFilter();
    wetFilter.type = "lowpass";
    wetFilter.frequency.value = 1100;

    const wetGain = audioCtx.createGain();
    wetGain.gain.value = 0.3;

    masterGain.connect(audioCtx.destination);
    masterGain.connect(delayNode);
    delayNode.connect(wetFilter);
    wetFilter.connect(feedbackGain);
    feedbackGain.connect(delayNode);
    wetFilter.connect(wetGain);
    wetGain.connect(audioCtx.destination);

    return audioCtx;
  } catch {
    return null;
  }
}

function playFeltPianoNote(
  ctx: AudioContext,
  dest: AudioNode,
  midi: number,
  startTime: number,
  durationSec: number,
  velocity: number,
): void {
  const freq = midiToFreq(midi);
  const peak = Math.max(0.02, Math.min(0.45, velocity * 0.28));

  // Warm fundamental (triangle) + gentle 2nd harmonic (sine)
  const osc1 = ctx.createOscillator();
  osc1.type = "triangle";
  osc1.frequency.setValueAtTime(freq, startTime);

  const osc2 = ctx.createOscillator();
  osc2.type = "sine";
  osc2.frequency.setValueAtTime(freq * 2, startTime);

  const osc2Gain = ctx.createGain();
  osc2Gain.gain.setValueAtTime(0.16, startTime);
  osc2Gain.gain.exponentialRampToValueAtTime(0.01, startTime + Math.min(durationSec, 1.4));

  // Felt-piano lowpass filter that softens as the note decays
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  const startCutoff = midi < 56 ? 900 : 1650;
  filter.frequency.setValueAtTime(startCutoff, startTime);
  filter.frequency.exponentialRampToValueAtTime(
    360,
    startTime + Math.max(0.4, durationSec * 1.15),
  );

  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, startTime);
  env.gain.linearRampToValueAtTime(peak, startTime + 0.028);
  env.gain.exponentialRampToValueAtTime(
    peak * 0.42,
    startTime + Math.min(0.45, durationSec * 0.5),
  );
  env.gain.exponentialRampToValueAtTime(
    0.0001,
    startTime + Math.max(0.65, durationSec * 1.45),
  );

  osc1.connect(filter);
  osc2.connect(osc2Gain);
  osc2Gain.connect(filter);
  filter.connect(env);
  env.connect(dest);

  const stopAt = startTime + Math.max(0.7, durationSec * 1.5) + 0.08;
  osc1.start(startTime);
  osc2.start(startTime);
  osc1.stop(stopAt);
  osc2.stop(stopAt);
}

function scheduleNextStep(): void {
  if (!isPlaying || isChristmasMusicMuted() || !isChristmasSeason()) return;
  if (typeof document !== "undefined" && document.hidden) return;

  const ctx = ensureAudioGraph();
  if (!ctx || !masterGain) return;
  if (ctx.state === "suspended") {
    void ctx.resume().catch(() => {});
  }

  const evt = MEDLEY[stepIndex % MEDLEY.length];
  stepIndex = (stepIndex + 1) % MEDLEY.length;

  const durSec = Math.max(0.25, evt.beats * BEAT_SECONDS);
  const now = ctx.currentTime + 0.03;
  const baseVel = evt.vel ?? 0.65;

  // Gently roll chord notes slightly (arpeggiated piano feel)
  evt.notes.forEach((midi, idx) => {
    const isBass = midi < 58;
    const vel = isBass ? baseVel * 0.72 : baseVel;
    playFeltPianoNote(
      ctx,
      masterGain!,
      midi,
      now + idx * 0.022,
      durSec + (isBass ? 0.6 : 0.2),
      vel,
    );
  });

  timerId = window.setTimeout(scheduleNextStep, Math.round(durSec * 1000));
}

export function startChristmasMusic(): void {
  if (!isChristmasSeason() || isChristmasMusicMuted()) return;
  const ctx = ensureAudioGraph();
  if (!ctx) return;
  if (ctx.state === "suspended") {
    void ctx.resume().catch(() => {});
  }
  if (isPlaying) return;
  isPlaying = true;
  dispatchState();
  scheduleNextStep();
}

export function stopChristmasMusic(): void {
  isPlaying = false;
  if (timerId !== null) {
    window.clearTimeout(timerId);
    timerId = null;
  }
  dispatchState();
}

export function setChristmasMusicMuted(muted: boolean): void {
  try {
    localStorage.setItem(MUTE_STORAGE_KEY, String(muted));
  } catch {
    // ignore
  }
  if (muted) {
    stopChristmasMusic();
  } else {
    startChristmasMusic();
  }
  dispatchState();
}

export function toggleChristmasMusic(): boolean {
  const nextMuted = !isChristmasMusicMuted();
  setChristmasMusicMuted(nextMuted);
  return !nextMuted;
}

export function initChristmasPiano(): void {
  if (initialized || typeof window === "undefined") return;
  initialized = true;
  if (!isChristmasSeason()) return;

  const unlockAndStart = () => {
    if (!isChristmasMusicMuted() && !isPlaying && isChristmasSeason()) {
      startChristmasMusic();
    }
    window.removeEventListener("pointerdown", unlockAndStart);
    window.removeEventListener("keydown", unlockAndStart);
    window.removeEventListener("touchstart", unlockAndStart);
  };

  window.addEventListener("pointerdown", unlockAndStart, { passive: true });
  window.addEventListener("keydown", unlockAndStart, { passive: true });
  window.addEventListener("touchstart", unlockAndStart, { passive: true });

  document.addEventListener("visibilitychange", () => {
    if (!isChristmasSeason() || isChristmasMusicMuted()) return;
    if (document.hidden) {
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
    } else if (isPlaying && timerId === null) {
      scheduleNextStep();
    }
  });
}
