// FL-Studio-style multi-instrument Web Audio Synthesizer & Pattern Engine
// Supports overlaying multiple instruments (Lead, Keys, 808 Bass, Pluck, Pad, Drums),
// live lookahead playback, and offline WAV export — zero external audio samples required.

export type SynthInstrumentId = "lead" | "keys" | "bass" | "pluck" | "pad" | "drums";

export interface SynthInstrumentMeta {
  id: SynthInstrumentId;
  label: string;
  icon: string;
  defaultColor: string;
  desc: string;
}

export const SYNTH_INSTRUMENTS: SynthInstrumentMeta[] = [
  { id: "drums", label: "Drum Kit", icon: "fa-drum", defaultColor: "#f97316", desc: "Kick, Snare, Clap, Hi-Hats & Tom" },
  { id: "bass", label: "808 Bass", icon: "fa-wave-square", defaultColor: "#ef4444", desc: "Deep punchy sub-bass" },
  { id: "keys", label: "Soft Keys", icon: "fa-keyboard", defaultColor: "#38bdf8", desc: "Warm electric piano chords" },
  { id: "lead", label: "Synth Lead", icon: "fa-bolt", defaultColor: "#a855f7", desc: "Detuned sawtooth melody lead" },
  { id: "pluck", label: "Arp Pluck", icon: "fa-sparkles", defaultColor: "#22c55e", desc: "Crisp rhythmic synth pluck" },
  { id: "pad", label: "Lush Pad", icon: "fa-cloud", defaultColor: "#ec4899", desc: "Wide atmospheric strings/pad" },
];

export const DRUM_ROWS: Array<{ midi: number; label: string; short: string }> = [
  { midi: 36, label: "Kick 808", short: "KCK" },
  { midi: 38, label: "Snare", short: "SNR" },
  { midi: 39, label: "Clap", short: "CLP" },
  { midi: 42, label: "Closed Hat", short: "CHH" },
  { midi: 46, label: "Open Hat", short: "OHH" },
  { midi: 45, label: "Low Tom", short: "TOM" },
];

// 2-octave C4..B5 piano roll rows (top to bottom)
export const PIANO_ROLL_NOTES: Array<{ midi: number; name: string; black: boolean }> = (() => {
  const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const out: Array<{ midi: number; name: string; black: boolean }> = [];
  for (let m = 72; m >= 48; m--) {
    const n = names[m % 12]!;
    const oct = Math.floor(m / 12) - 1;
    out.push({ midi: m, name: `${n}${oct}`, black: n.includes("#") });
  }
  return out;
})();

export interface SynthChannel {
  id: string;
  name: string;
  instrument: SynthInstrumentId;
  color: string;
  volume: number; // 0..1
  muted: boolean;
  solo: boolean;
  /** Map of stepIndex (0..steps-1) -> array of MIDI note numbers */
  notes: Record<number, number[]>;
}

export interface MusicPatternData {
  version: 1;
  bpm: number;
  swing: number; // 0..0.4
  steps: number; // 16 or 32
  channels: SynthChannel[];
}

export interface PublishedMusicTrack {
  id: string;
  title: string;
  description: string;
  genre: string;
  author: string;
  studioId: string;
  studioName: string;
  studioColor: string;
  bpm: number;
  pattern: MusicPatternData;
  likes: number;
  likedBy?: string[];
  plays: number;
  createdAt: string;
}

export interface MusicStudioProfile {
  id: string;
  name: string;
  owner: string;
  description: string;
  color: string;
  members: string[];
  createdAt: string;
}

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

let noiseBufCache: WeakMap<BaseAudioContext, AudioBuffer> = new WeakMap();
function getNoiseBuffer(ctx: BaseAudioContext): AudioBuffer {
  const existing = noiseBufCache.get(ctx);
  if (existing) return existing;
  const len = Math.floor(ctx.sampleRate * 0.5);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  noiseBufCache.set(ctx, buf);
  return buf;
}

export function triggerSynthNote(
  ctx: BaseAudioContext,
  dest: AudioNode,
  instrument: SynthInstrumentId,
  midi: number,
  time: number,
  stepSec: number,
  volume: number,
): void {
  const gain = Math.max(0.001, Math.min(1, volume));

  if (instrument === "drums") {
    if (midi === 36) {
      // Kick 808
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(145, time);
      osc.frequency.exponentialRampToValueAtTime(42, time + 0.14);
      env.gain.setValueAtTime(gain * 0.9, time);
      env.gain.exponentialRampToValueAtTime(0.001, time + 0.28);
      osc.connect(env).connect(dest);
      osc.start(time);
      osc.stop(time + 0.3);
    } else if (midi === 38) {
      // Snare
      const src = ctx.createBufferSource();
      src.buffer = getNoiseBuffer(ctx);
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 1100;
      const nEnv = ctx.createGain();
      nEnv.gain.setValueAtTime(gain * 0.45, time);
      nEnv.gain.exponentialRampToValueAtTime(0.001, time + 0.16);
      src.connect(hp).connect(nEnv).connect(dest);
      src.start(time);
      src.stop(time + 0.18);

      const osc = ctx.createOscillator();
      const oEnv = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(210, time);
      osc.frequency.exponentialRampToValueAtTime(110, time + 0.08);
      oEnv.gain.setValueAtTime(gain * 0.4, time);
      oEnv.gain.exponentialRampToValueAtTime(0.001, time + 0.1);
      osc.connect(oEnv).connect(dest);
      osc.start(time);
      osc.stop(time + 0.12);
    } else if (midi === 39) {
      // Clap
      const src = ctx.createBufferSource();
      src.buffer = getNoiseBuffer(ctx);
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = 1600;
      bp.Q.value = 1.4;
      const env = ctx.createGain();
      env.gain.setValueAtTime(gain * 0.48, time);
      env.gain.exponentialRampToValueAtTime(0.001, time + 0.15);
      src.connect(bp).connect(env).connect(dest);
      src.start(time);
      src.stop(time + 0.18);
    } else if (midi === 42 || midi === 46) {
      // Closed / Open Hi-Hat
      const dur = midi === 46 ? 0.24 : 0.055;
      const src = ctx.createBufferSource();
      src.buffer = getNoiseBuffer(ctx);
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 6500;
      const env = ctx.createGain();
      env.gain.setValueAtTime(gain * 0.28, time);
      env.gain.exponentialRampToValueAtTime(0.001, time + dur);
      src.connect(hp).connect(env).connect(dest);
      src.start(time);
      src.stop(time + dur + 0.02);
    } else {
      // Tom
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(160, time);
      osc.frequency.exponentialRampToValueAtTime(75, time + 0.18);
      env.gain.setValueAtTime(gain * 0.6, time);
      env.gain.exponentialRampToValueAtTime(0.001, time + 0.22);
      osc.connect(env).connect(dest);
      osc.start(time);
      osc.stop(time + 0.25);
    }
    return;
  }

  const freq = midiToFreq(instrument === "bass" ? midi - 12 : midi);
  const dur = Math.max(0.08, stepSec * (instrument === "pad" ? 3.2 : instrument === "keys" ? 1.8 : 1.15));

  if (instrument === "bass") {
    const osc = ctx.createOscillator();
    const lp = ctx.createBiquadFilter();
    const env = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(freq, time);
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(420, time);
    env.gain.setValueAtTime(0.001, time);
    env.gain.linearRampToValueAtTime(gain * 0.55, time + 0.012);
    env.gain.exponentialRampToValueAtTime(0.001, time + dur * 1.4);
    osc.connect(lp).connect(env).connect(dest);
    osc.start(time);
    osc.stop(time + dur * 1.45);
    return;
  }

  if (instrument === "keys") {
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const lp = ctx.createBiquadFilter();
    const env = ctx.createGain();
    osc1.type = "triangle";
    osc2.type = "sine";
    osc1.frequency.setValueAtTime(freq, time);
    osc2.frequency.setValueAtTime(freq * 2, time);
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(2400, time);
    lp.frequency.exponentialRampToValueAtTime(650, time + dur);
    env.gain.setValueAtTime(0.001, time);
    env.gain.linearRampToValueAtTime(gain * 0.34, time + 0.015);
    env.gain.exponentialRampToValueAtTime(0.001, time + dur);
    const g2 = ctx.createGain();
    g2.gain.value = 0.25;
    osc1.connect(lp);
    osc2.connect(g2).connect(lp);
    lp.connect(env).connect(dest);
    osc1.start(time);
    osc2.start(time);
    osc1.stop(time + dur + 0.03);
    osc2.stop(time + dur + 0.03);
    return;
  }

  if (instrument === "lead") {
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const lp = ctx.createBiquadFilter();
    const env = ctx.createGain();
    osc1.type = "sawtooth";
    osc2.type = "sawtooth";
    osc1.frequency.setValueAtTime(freq, time);
    osc2.frequency.setValueAtTime(freq * 1.005, time);
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(3200, time);
    lp.frequency.exponentialRampToValueAtTime(900, time + dur);
    env.gain.setValueAtTime(0.001, time);
    env.gain.linearRampToValueAtTime(gain * 0.22, time + 0.01);
    env.gain.exponentialRampToValueAtTime(0.001, time + dur);
    osc1.connect(lp);
    osc2.connect(lp);
    lp.connect(env).connect(dest);
    osc1.start(time);
    osc2.start(time);
    osc1.stop(time + dur + 0.03);
    osc2.stop(time + dur + 0.03);
    return;
  }

  if (instrument === "pluck") {
    const osc = ctx.createOscillator();
    const lp = ctx.createBiquadFilter();
    const env = ctx.createGain();
    osc.type = "square";
    osc.frequency.setValueAtTime(freq, time);
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(4000, time);
    lp.frequency.exponentialRampToValueAtTime(320, time + 0.16);
    env.gain.setValueAtTime(0.001, time);
    env.gain.linearRampToValueAtTime(gain * 0.24, time + 0.005);
    env.gain.exponentialRampToValueAtTime(0.001, time + 0.22);
    osc.connect(lp).connect(env).connect(dest);
    osc.start(time);
    osc.stop(time + 0.25);
    return;
  }

  // pad
  const osc1 = ctx.createOscillator();
  const osc2 = ctx.createOscillator();
  const lp = ctx.createBiquadFilter();
  const env = ctx.createGain();
  osc1.type = "sawtooth";
  osc2.type = "triangle";
  osc1.frequency.setValueAtTime(freq, time);
  osc2.frequency.setValueAtTime(freq * 0.996, time);
  lp.type = "lowpass";
  lp.frequency.setValueAtTime(1250, time);
  env.gain.setValueAtTime(0.001, time);
  env.gain.linearRampToValueAtTime(gain * 0.18, time + Math.min(0.18, dur * 0.35));
  env.gain.exponentialRampToValueAtTime(0.001, time + dur);
  osc1.connect(lp);
  osc2.connect(lp);
  lp.connect(env).connect(dest);
  osc1.start(time);
  osc2.start(time);
  osc1.stop(time + dur + 0.05);
  osc2.stop(time + dur + 0.05);
}

export class SynthSequencer {
  private ctx: AudioContext | null = null;
  private master: DynamicsCompressorNode | null = null;
  private timer: number | null = null;
  private playing = false;
  private currentStep = 0;
  private nextStepTime = 0;
  private getPattern: () => MusicPatternData;
  private onStep: (step: number) => void;

  constructor(getPattern: () => MusicPatternData, onStep: (step: number) => void) {
    this.getPattern = getPattern;
    this.onStep = onStep;
  }

  private ensureContext(): { ctx: AudioContext; master: DynamicsCompressorNode } {
    if (!this.ctx) {
      const AC = window.AudioContext || (window as any).webkitAudioContext;
      this.ctx = new AC();
      this.master = this.ctx.createDynamicsCompressor();
      this.master.threshold.value = -10;
      this.master.knee.value = 12;
      this.master.ratio.value = 8;
      this.master.attack.value = 0.003;
      this.master.release.value = 0.15;
      this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume();
    }
    return { ctx: this.ctx, master: this.master! };
  }

  public previewNote(instrument: SynthInstrumentId, midi: number, volume = 0.8): void {
    const { ctx, master } = this.ensureContext();
    triggerSynthNote(ctx, master, instrument, midi, ctx.currentTime + 0.005, 0.22, volume);
  }

  public start(): void {
    if (this.playing) return;
    const { ctx } = this.ensureContext();
    this.playing = true;
    this.currentStep = 0;
    this.nextStepTime = ctx.currentTime + 0.04;
    this.timer = window.setInterval(() => this.schedule(), 25);
  }

  public stop(): void {
    this.playing = false;
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    this.onStep(-1);
  }

  public isPlaying(): boolean {
    return this.playing;
  }

  private schedule(): void {
    if (!this.playing || !this.ctx || !this.master) return;
    const pat = this.getPattern();
    const stepSec = 60 / Math.max(40, Math.min(240, pat.bpm)) / 4;
    const hasSolo = pat.channels.some((c) => c.solo);

    while (this.nextStepTime < this.ctx.currentTime + 0.12) {
      const step = this.currentStep % pat.steps;
      const swingOffset = step % 2 === 1 ? stepSec * (pat.swing || 0) : 0;
      const playAt = this.nextStepTime + swingOffset;

      for (const ch of pat.channels) {
        if (ch.muted) continue;
        if (hasSolo && !ch.solo) continue;
        const notes = ch.notes[step];
        if (!notes || notes.length === 0) continue;
        for (const midi of notes) {
          triggerSynthNote(this.ctx, this.master, ch.instrument, midi, playAt, stepSec, ch.volume);
        }
      }

      const uiStep = step;
      const delayMs = Math.max(0, (playAt - this.ctx.currentTime) * 1000);
      window.setTimeout(() => {
        if (this.playing) this.onStep(uiStep);
      }, delayMs);

      this.nextStepTime += stepSec;
      this.currentStep = (this.currentStep + 1) % pat.steps;
    }
  }

  public dispose(): void {
    this.stop();
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
      this.master = null;
    }
  }
}

/** Render the pattern offline into a downloadable 16-bit PCM WAV Blob (2 loops). */
export async function exportPatternToWav(pattern: MusicPatternData, loops = 2): Promise<Blob> {
  const sampleRate = 44100;
  const stepSec = 60 / Math.max(40, Math.min(240, pattern.bpm)) / 4;
  const totalSec = pattern.steps * stepSec * loops + 0.8;
  const offline = new OfflineAudioContext(2, Math.ceil(totalSec * sampleRate), sampleRate);

  const comp = offline.createDynamicsCompressor();
  comp.threshold.value = -10;
  comp.ratio.value = 8;
  comp.connect(offline.destination);

  const hasSolo = pattern.channels.some((c) => c.solo);
  for (let loop = 0; loop < loops; loop++) {
    for (let step = 0; step < pattern.steps; step++) {
      const swingOffset = step % 2 === 1 ? stepSec * (pattern.swing || 0) : 0;
      const t = (loop * pattern.steps + step) * stepSec + swingOffset + 0.02;
      for (const ch of pattern.channels) {
        if (ch.muted) continue;
        if (hasSolo && !ch.solo) continue;
        const notes = ch.notes[step];
        if (!notes) continue;
        for (const midi of notes) {
          triggerSynthNote(offline, comp, ch.instrument, midi, t, stepSec, ch.volume);
        }
      }
    }
  }

  const rendered = await offline.startRendering();
  return audioBufferToWav(rendered);
}

function audioBufferToWav(buffer: AudioBuffer): Blob {
  const numCh = buffer.numberOfChannels;
  const length = buffer.length * numCh * 2 + 44;
  const ab = new ArrayBuffer(length);
  const view = new DataView(ab);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, length - 8, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numCh, true);
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * numCh * 2, true);
  view.setUint16(32, numCh * 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, length - 44, true);

  let offset = 44;
  const channels = Array.from({ length: numCh }, (_, i) => buffer.getChannelData(i));
  for (let i = 0; i < buffer.length; i++) {
    for (let c = 0; c < numCh; c++) {
      const sample = Math.max(-1, Math.min(1, channels[c]![i]!));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([ab], { type: "audio/wav" });
}

export const MUSIC_PRESETS: Array<{ id: string; label: string; genre: string; pattern: MusicPatternData }> = [
  {
    id: "synthwave",
    label: "Synthwave 80s",
    genre: "Synthwave",
    pattern: {
      version: 1,
      bpm: 112,
      swing: 0.04,
      steps: 16,
      channels: [
        {
          id: "ch_drums",
          name: "80s Drums",
          instrument: "drums",
          color: "#f97316",
          volume: 0.85,
          muted: false,
          solo: false,
          notes: {
            0: [36, 42],
            2: [42],
            4: [38, 42],
            6: [42],
            8: [36, 42],
            10: [36, 42],
            12: [38, 39, 42],
            14: [46],
          },
        },
        {
          id: "ch_bass",
          name: "Retro Bass",
          instrument: "bass",
          color: "#ef4444",
          volume: 0.8,
          muted: false,
          solo: false,
          notes: {
            0: [48], 2: [48], 4: [48], 6: [48],
            8: [53], 10: [53], 12: [55], 14: [55],
          },
        },
        {
          id: "ch_keys",
          name: "Neon Chords",
          instrument: "keys",
          color: "#38bdf8",
          volume: 0.65,
          muted: false,
          solo: false,
          notes: {
            0: [60, 64, 67],
            8: [60, 65, 69],
            12: [62, 67, 71],
          },
        },
        {
          id: "ch_lead",
          name: "Laser Lead",
          instrument: "lead",
          color: "#a855f7",
          volume: 0.6,
          muted: false,
          solo: false,
          notes: {
            0: [72], 3: [67], 6: [64], 8: [69], 11: [67], 14: [71],
          },
        },
      ],
    },
  },
  {
    id: "lofi",
    label: "Lo-Fi Chill",
    genre: "Lo-Fi",
    pattern: {
      version: 1,
      bpm: 84,
      swing: 0.16,
      steps: 16,
      channels: [
        {
          id: "ch_drums",
          name: "Dusty Kit",
          instrument: "drums",
          color: "#f97316",
          volume: 0.72,
          muted: false,
          solo: false,
          notes: {
            0: [36, 42],
            3: [42],
            4: [38, 42],
            7: [36],
            8: [42],
            10: [36, 42],
            12: [38, 42],
            15: [42],
          },
        },
        {
          id: "ch_keys",
          name: "Rhodes Keys",
          instrument: "keys",
          color: "#38bdf8",
          volume: 0.75,
          muted: false,
          solo: false,
          notes: {
            0: [57, 60, 64, 67],
            8: [53, 57, 60, 64],
          },
        },
        {
          id: "ch_pad",
          name: "Warm Pad",
          instrument: "pad",
          color: "#ec4899",
          volume: 0.5,
          muted: false,
          solo: false,
          notes: {
            0: [60, 64],
            8: [57, 62],
          },
        },
      ],
    },
  },
  {
    id: "trap808",
    label: "Trap 808",
    genre: "Hip-Hop / Trap",
    pattern: {
      version: 1,
      bpm: 136,
      swing: 0.05,
      steps: 16,
      channels: [
        {
          id: "ch_drums",
          name: "Trap Drums",
          instrument: "drums",
          color: "#f97316",
          volume: 0.9,
          muted: false,
          solo: false,
          notes: {
            0: [36, 42], 1: [42], 2: [42], 3: [42],
            4: [39, 42], 6: [42], 7: [36, 42],
            8: [42], 9: [42], 10: [36, 42],
            12: [38, 39, 42], 14: [42], 15: [46],
          },
        },
        {
          id: "ch_bass",
          name: "Heavy 808",
          instrument: "bass",
          color: "#ef4444",
          volume: 0.92,
          muted: false,
          solo: false,
          notes: {
            0: [48], 7: [48], 10: [51], 14: [46],
          },
        },
        {
          id: "ch_pluck",
          name: "Dark Bell Pluck",
          instrument: "pluck",
          color: "#22c55e",
          volume: 0.65,
          muted: false,
          solo: false,
          notes: {
            0: [60], 2: [63], 4: [67], 6: [63],
            8: [60], 10: [63], 12: [68], 14: [67],
          },
        },
      ],
    },
  },
  {
    id: "chiptune",
    label: "Chiptune Boss",
    genre: "Chiptune",
    pattern: {
      version: 1,
      bpm: 148,
      swing: 0,
      steps: 16,
      channels: [
        {
          id: "ch_drums",
          name: "8-Bit Perc",
          instrument: "drums",
          color: "#f97316",
          volume: 0.8,
          muted: false,
          solo: false,
          notes: {
            0: [36], 2: [42], 4: [38], 6: [42],
            8: [36], 10: [36, 42], 12: [38], 14: [46],
          },
        },
        {
          id: "ch_pluck",
          name: "Square Arp",
          instrument: "pluck",
          color: "#22c55e",
          volume: 0.72,
          muted: false,
          solo: false,
          notes: {
            0: [64], 1: [67], 2: [71], 3: [67],
            4: [64], 5: [67], 6: [71], 7: [67],
            8: [60], 9: [64], 10: [67], 11: [64],
            12: [62], 13: [66], 14: [69], 15: [66],
          },
        },
        {
          id: "ch_lead",
          name: "Boss Melody",
          instrument: "lead",
          color: "#a855f7",
          volume: 0.62,
          muted: false,
          solo: false,
          notes: {
            0: [71], 4: [72], 8: [67], 12: [69],
          },
        },
      ],
    },
  },
];

export function clonePattern(p: MusicPatternData): MusicPatternData {
  return {
    version: 1,
    bpm: p.bpm,
    swing: p.swing,
    steps: p.steps,
    channels: p.channels.map((c) => ({
      ...c,
      notes: Object.fromEntries(Object.entries(c.notes).map(([k, v]) => [Number(k), [...v]])),
    })),
  };
}
