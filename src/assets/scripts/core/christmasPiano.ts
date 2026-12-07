import { isChristmasSeason } from "./christmasEvent.ts";

const MUTE_STORAGE_KEY = "sunshine_christmas_music_muted_v1";
const VOLUME_STORAGE_KEY = "sunshine_christmas_music_volume_v1";
const TRACK_STORAGE_KEY = "sunshine_christmas_music_track_v1";

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export interface PianoEvent {
  /** Notes to strike simultaneously (MIDI numbers) */
  notes: number[];
  /** Duration in beats before next event */
  beats: number;
  /** Optional relative softness (0.3 - 1.0) */
  vel?: number;
}

export interface ChristmasTrack {
  id: string;
  title: string;
  subtitle: string;
  bpm: number;
  events: PianoEvent[];
}

export interface ChristmasMusicState {
  trackIndex: number;
  track: ChristmasTrack;
  playing: boolean;
  muted: boolean;
  volume: number; // 0..1
  progress: number; // 0..1
}

// 1) Christmas Time Is Here (Vince Guaraldi style slow jazz waltz in F major — A-A-B-A)
const CHRISTMAS_TIME_IS_HERE_A: PianoEvent[] = [
  // Fmaj7: A5 -> G5 (bar 1-2)
  { notes: [41, 53, 57, 60, 64, 69], beats: 2.5, vel: 0.7 },
  { notes: [67], beats: 0.5, vel: 0.6 },
  { notes: [41, 53, 57, 60, 64], beats: 3.0, vel: 0.56 },
  // Eb7(#11): G5 -> F5 (bar 3-4)
  { notes: [39, 51, 55, 58, 61, 67], beats: 2.5, vel: 0.68 },
  { notes: [65], beats: 0.5, vel: 0.58 },
  { notes: [39, 51, 55, 58, 61], beats: 3.0, vel: 0.54 },
  // Fmaj7: A5 -> G5 (bar 5-6)
  { notes: [41, 53, 57, 60, 64, 69], beats: 2.5, vel: 0.7 },
  { notes: [67], beats: 0.5, vel: 0.6 },
  { notes: [41, 53, 57, 60, 64], beats: 3.0, vel: 0.55 },
  // Eb7(#11): G5 -> F5 (bar 7-8)
  { notes: [39, 51, 55, 58, 61, 67], beats: 2.5, vel: 0.68 },
  { notes: [65], beats: 0.5, vel: 0.58 },
  { notes: [39, 51, 55, 58, 61], beats: 3.0, vel: 0.54 },
  // Bm7b5 -> E7 -> Am7 -> Abm7 (bar 9-10)
  { notes: [47, 53, 57, 62, 65], beats: 1.5, vel: 0.66 },
  { notes: [64], beats: 1.5, vel: 0.62 },
  { notes: [40, 52, 56, 59, 64], beats: 3.0, vel: 0.64 },
  // Gm7 -> C7 -> Fmaj7 (bar 11-14)
  { notes: [43, 53, 58, 62, 65], beats: 1.5, vel: 0.66 },
  { notes: [64], beats: 0.5, vel: 0.58 },
  { notes: [62], beats: 1.0, vel: 0.6 },
  { notes: [48, 52, 58, 62, 64], beats: 2.0, vel: 0.65 },
  { notes: [60], beats: 1.0, vel: 0.58 },
  { notes: [41, 53, 57, 60, 64, 65], beats: 3.0, vel: 0.66 },
  { notes: [41, 53, 57, 60], beats: 3.0, vel: 0.5 },
];

const CHRISTMAS_TIME_IS_HERE_B: PianoEvent[] = [
  // Dbmaj7 (bar 1-2): Ab -> Bb -> C -> Db
  { notes: [49, 56, 60, 65, 68], beats: 2.0, vel: 0.72 },
  { notes: [70], beats: 1.0, vel: 0.66 },
  { notes: [49, 56, 60, 65, 72], beats: 2.0, vel: 0.74 },
  { notes: [73], beats: 1.0, vel: 0.68 },
  // Gm7 -> C7 (bar 3-4)
  { notes: [43, 53, 58, 62, 70], beats: 2.0, vel: 0.7 },
  { notes: [69], beats: 1.0, vel: 0.64 },
  { notes: [48, 52, 58, 64, 67], beats: 3.0, vel: 0.66 },
  // Dbmaj7 -> Gb7 (bar 5-6)
  { notes: [49, 56, 60, 65, 68], beats: 2.0, vel: 0.72 },
  { notes: [70], beats: 1.0, vel: 0.66 },
  { notes: [42, 54, 58, 61, 68], beats: 3.0, vel: 0.68 },
  // Am7 -> D7 -> Gm7 -> C7 (turnaround)
  { notes: [45, 55, 60, 64, 69], beats: 1.5, vel: 0.68 },
  { notes: [67], beats: 1.5, vel: 0.62 },
  { notes: [50, 54, 60, 66], beats: 3.0, vel: 0.64 },
  { notes: [43, 53, 58, 62, 65], beats: 1.5, vel: 0.66 },
  { notes: [64], beats: 1.5, vel: 0.6 },
  { notes: [48, 52, 58, 62, 64], beats: 3.0, vel: 0.62 },
];

const CHRISTMAS_TIME_IS_HERE: PianoEvent[] = [
  ...CHRISTMAS_TIME_IS_HERE_A,
  ...CHRISTMAS_TIME_IS_HERE_B,
  ...CHRISTMAS_TIME_IS_HERE_A,
  // Warm jazz outro chord (Fmaj9)
  { notes: [41, 48, 53, 57, 60, 64, 67], beats: 6.0, vel: 0.56 },
];

// 2) Silent Night — Full verse 1 + soft octave-up verse 2
const SILENT_NIGHT_VERSE = (octShift = 0): PianoEvent[] => [
  { notes: [48, 55, 67 + octShift], beats: 1.5, vel: 0.7 },
  { notes: [69 + octShift], beats: 0.5, vel: 0.62 },
  { notes: [67 + octShift], beats: 1.0, vel: 0.66 },
  { notes: [48, 55, 64 + octShift], beats: 3.0, vel: 0.6 },
  { notes: [48, 55, 67 + octShift], beats: 1.5, vel: 0.7 },
  { notes: [69 + octShift], beats: 0.5, vel: 0.62 },
  { notes: [67 + octShift], beats: 1.0, vel: 0.66 },
  { notes: [48, 55, 64 + octShift], beats: 3.0, vel: 0.6 },
  { notes: [55, 62, 74 + octShift], beats: 2.0, vel: 0.74 },
  { notes: [74 + octShift], beats: 1.0, vel: 0.66 },
  { notes: [55, 59, 71 + octShift], beats: 3.0, vel: 0.66 },
  { notes: [48, 55, 72 + octShift], beats: 2.0, vel: 0.72 },
  { notes: [72 + octShift], beats: 1.0, vel: 0.66 },
  { notes: [48, 52, 67 + octShift], beats: 3.0, vel: 0.64 },
  { notes: [53, 57, 69 + octShift], beats: 2.0, vel: 0.72 },
  { notes: [69 + octShift], beats: 1.0, vel: 0.64 },
  { notes: [53, 60, 72 + octShift], beats: 1.5, vel: 0.74 },
  { notes: [71 + octShift], beats: 0.5, vel: 0.64 },
  { notes: [69 + octShift], beats: 1.0, vel: 0.66 },
  { notes: [48, 55, 67 + octShift], beats: 1.5, vel: 0.68 },
  { notes: [69 + octShift], beats: 0.5, vel: 0.6 },
  { notes: [67 + octShift], beats: 1.0, vel: 0.64 },
  { notes: [48, 55, 64 + octShift], beats: 3.0, vel: 0.6 },
  { notes: [53, 57, 69 + octShift], beats: 2.0, vel: 0.72 },
  { notes: [69 + octShift], beats: 1.0, vel: 0.64 },
  { notes: [53, 60, 72 + octShift], beats: 1.5, vel: 0.74 },
  { notes: [71 + octShift], beats: 0.5, vel: 0.64 },
  { notes: [69 + octShift], beats: 1.0, vel: 0.66 },
  { notes: [48, 55, 67 + octShift], beats: 1.5, vel: 0.68 },
  { notes: [69 + octShift], beats: 0.5, vel: 0.6 },
  { notes: [67 + octShift], beats: 1.0, vel: 0.64 },
  { notes: [48, 55, 64 + octShift], beats: 3.0, vel: 0.6 },
  { notes: [55, 62, 74 + octShift], beats: 2.0, vel: 0.75 },
  { notes: [74 + octShift], beats: 1.0, vel: 0.66 },
  { notes: [55, 59, 77 + octShift], beats: 1.5, vel: 0.76 },
  { notes: [74 + octShift], beats: 0.5, vel: 0.66 },
  { notes: [71 + octShift], beats: 1.0, vel: 0.68 },
  { notes: [48, 55, 72 + octShift], beats: 3.0, vel: 0.72 },
  { notes: [48, 52, 76 + octShift], beats: 3.0, vel: 0.7 },
  { notes: [48, 55, 72 + octShift], beats: 1.5, vel: 0.68 },
  { notes: [67 + octShift], beats: 0.5, vel: 0.6 },
  { notes: [64 + octShift], beats: 1.0, vel: 0.62 },
  { notes: [55, 59, 67 + octShift], beats: 1.5, vel: 0.66 },
  { notes: [65 + octShift], beats: 0.5, vel: 0.58 },
  { notes: [62 + octShift], beats: 1.0, vel: 0.6 },
  { notes: [48, 52, 55, 60 + octShift], beats: 4.5, vel: 0.56 },
];

const SILENT_NIGHT_FULL: PianoEvent[] = [
  ...SILENT_NIGHT_VERSE(0),
  ...SILENT_NIGHT_VERSE(12),
];

// 3) Jingle Bells — Full Verse ("Dashing through the snow") + Full Chorus
const JINGLE_BELLS_VERSE: PianoEvent[] = [
  // Dashing through the snow, in a one-horse open sleigh
  { notes: [55], beats: 1.0, vel: 0.6 },
  { notes: [48, 55, 64], beats: 1.0, vel: 0.68 },
  { notes: [62], beats: 1.0, vel: 0.64 },
  { notes: [60], beats: 1.0, vel: 0.64 },
  { notes: [48, 55, 55], beats: 3.0, vel: 0.6 },
  { notes: [55], beats: 0.5, vel: 0.58 },
  { notes: [55], beats: 0.5, vel: 0.58 },
  { notes: [48, 55, 64], beats: 1.0, vel: 0.68 },
  { notes: [62], beats: 1.0, vel: 0.64 },
  { notes: [60], beats: 1.0, vel: 0.64 },
  { notes: [53, 57, 57], beats: 3.0, vel: 0.62 },
  // O'er the fields we go, laughing all the way
  { notes: [57], beats: 1.0, vel: 0.62 },
  { notes: [53, 57, 65], beats: 1.0, vel: 0.7 },
  { notes: [64], beats: 1.0, vel: 0.66 },
  { notes: [62], beats: 1.0, vel: 0.64 },
  { notes: [55, 59, 59], beats: 3.0, vel: 0.62 },
  { notes: [55], beats: 1.0, vel: 0.6 },
  { notes: [55, 59, 67], beats: 1.0, vel: 0.7 },
  { notes: [67], beats: 1.0, vel: 0.66 },
  { notes: [65], beats: 1.0, vel: 0.66 },
  { notes: [62], beats: 1.0, vel: 0.64 },
  { notes: [48, 55, 64], beats: 3.0, vel: 0.66 },
  // Bells on bobtails ring, making spirits bright
  { notes: [55], beats: 1.0, vel: 0.6 },
  { notes: [48, 55, 64], beats: 1.0, vel: 0.68 },
  { notes: [62], beats: 1.0, vel: 0.64 },
  { notes: [60], beats: 1.0, vel: 0.64 },
  { notes: [48, 55, 55], beats: 3.0, vel: 0.6 },
  { notes: [55], beats: 1.0, vel: 0.58 },
  { notes: [48, 55, 64], beats: 1.0, vel: 0.68 },
  { notes: [62], beats: 1.0, vel: 0.64 },
  { notes: [60], beats: 1.0, vel: 0.64 },
  { notes: [53, 57, 57], beats: 3.0, vel: 0.62 },
  // What fun it is to ride and sing a sleighing song tonight!
  { notes: [57], beats: 1.0, vel: 0.62 },
  { notes: [53, 57, 65], beats: 1.0, vel: 0.7 },
  { notes: [64], beats: 1.0, vel: 0.66 },
  { notes: [62], beats: 1.0, vel: 0.64 },
  { notes: [55, 59, 67], beats: 1.0, vel: 0.72 },
  { notes: [67], beats: 1.0, vel: 0.68 },
  { notes: [67], beats: 1.0, vel: 0.68 },
  { notes: [67], beats: 1.0, vel: 0.68 },
  { notes: [55, 62, 69], beats: 1.0, vel: 0.74 },
  { notes: [67], beats: 1.0, vel: 0.7 },
  { notes: [65], beats: 1.0, vel: 0.66 },
  { notes: [62], beats: 1.0, vel: 0.64 },
  { notes: [48, 52, 55, 60], beats: 3.0, vel: 0.68 },
  { notes: [55, 59, 67], beats: 1.0, vel: 0.66 },
];

const JINGLE_BELLS_CHORUS: PianoEvent[] = [
  { notes: [48, 55, 64], beats: 1.0, vel: 0.7 },
  { notes: [64], beats: 1.0, vel: 0.66 },
  { notes: [52, 64], beats: 2.0, vel: 0.72 },
  { notes: [48, 55, 64], beats: 1.0, vel: 0.7 },
  { notes: [64], beats: 1.0, vel: 0.66 },
  { notes: [52, 64], beats: 2.0, vel: 0.72 },
  { notes: [48, 55, 64], beats: 1.0, vel: 0.72 },
  { notes: [67], beats: 1.0, vel: 0.74 },
  { notes: [52, 60], beats: 1.5, vel: 0.68 },
  { notes: [62], beats: 0.5, vel: 0.64 },
  { notes: [48, 55, 64], beats: 4.0, vel: 0.7 },
  { notes: [53, 57, 65], beats: 1.0, vel: 0.72 },
  { notes: [65], beats: 1.0, vel: 0.68 },
  { notes: [53, 65], beats: 1.5, vel: 0.7 },
  { notes: [65], beats: 0.5, vel: 0.64 },
  { notes: [48, 55, 65], beats: 1.0, vel: 0.7 },
  { notes: [64], beats: 1.0, vel: 0.68 },
  { notes: [52, 64], beats: 1.5, vel: 0.68 },
  { notes: [64], beats: 0.5, vel: 0.64 },
  { notes: [50, 57, 64], beats: 1.0, vel: 0.7 },
  { notes: [62], beats: 1.0, vel: 0.66 },
  { notes: [62], beats: 1.0, vel: 0.66 },
  { notes: [64], beats: 1.0, vel: 0.68 },
  { notes: [55, 59, 62], beats: 2.0, vel: 0.68 },
  { notes: [67], beats: 2.0, vel: 0.7 },
  // Second half of chorus
  { notes: [48, 55, 64], beats: 1.0, vel: 0.7 },
  { notes: [64], beats: 1.0, vel: 0.66 },
  { notes: [52, 64], beats: 2.0, vel: 0.72 },
  { notes: [48, 55, 64], beats: 1.0, vel: 0.7 },
  { notes: [64], beats: 1.0, vel: 0.66 },
  { notes: [52, 64], beats: 2.0, vel: 0.72 },
  { notes: [48, 55, 64], beats: 1.0, vel: 0.72 },
  { notes: [67], beats: 1.0, vel: 0.74 },
  { notes: [52, 60], beats: 1.5, vel: 0.68 },
  { notes: [62], beats: 0.5, vel: 0.64 },
  { notes: [48, 55, 64], beats: 4.0, vel: 0.7 },
  { notes: [53, 57, 65], beats: 1.0, vel: 0.72 },
  { notes: [65], beats: 1.0, vel: 0.68 },
  { notes: [53, 65], beats: 1.5, vel: 0.7 },
  { notes: [65], beats: 0.5, vel: 0.64 },
  { notes: [48, 55, 65], beats: 1.0, vel: 0.7 },
  { notes: [64], beats: 1.0, vel: 0.68 },
  { notes: [52, 64], beats: 1.5, vel: 0.68 },
  { notes: [64], beats: 0.5, vel: 0.64 },
  { notes: [55, 59, 67], beats: 1.0, vel: 0.72 },
  { notes: [67], beats: 1.0, vel: 0.68 },
  { notes: [65], beats: 1.0, vel: 0.66 },
  { notes: [62], beats: 1.0, vel: 0.64 },
  { notes: [48, 52, 55, 60], beats: 4.5, vel: 0.62 },
];

const JINGLE_BELLS_FULL: PianoEvent[] = [
  ...JINGLE_BELLS_VERSE,
  ...JINGLE_BELLS_CHORUS,
];

// 4) We Wish You a Merry Christmas — Full Refrain + "Good Tidings" Bridge + Finale
const WE_WISH_YOU_REFRAIN: PianoEvent[] = [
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
  { notes: [53, 57, 60, 65], beats: 3.0, vel: 0.64 },
];

const WE_WISH_YOU_BRIDGE: PianoEvent[] = [
  // Good tidings we bring to you and your kin
  { notes: [60], beats: 1.0, vel: 0.62 },
  { notes: [53, 57, 65], beats: 1.0, vel: 0.68 },
  { notes: [65], beats: 1.0, vel: 0.64 },
  { notes: [65], beats: 1.0, vel: 0.66 },
  { notes: [48, 55, 64], beats: 2.0, vel: 0.68 },
  { notes: [64], beats: 1.0, vel: 0.62 },
  { notes: [53, 57, 65], beats: 1.0, vel: 0.68 },
  { notes: [64], beats: 1.0, vel: 0.64 },
  { notes: [62], beats: 1.0, vel: 0.64 },
  { notes: [48, 55, 60], beats: 2.0, vel: 0.66 },
  // Good tidings for Christmas and a Happy New Year!
  { notes: [67], beats: 1.0, vel: 0.68 },
  { notes: [57, 60, 69], beats: 1.0, vel: 0.72 },
  { notes: [67], beats: 1.0, vel: 0.68 },
  { notes: [65], beats: 1.0, vel: 0.66 },
  { notes: [53, 60, 72], beats: 1.0, vel: 0.74 },
  { notes: [60], beats: 1.0, vel: 0.62 },
  { notes: [60], beats: 0.5, vel: 0.6 },
  { notes: [60], beats: 0.5, vel: 0.6 },
  { notes: [50, 62], beats: 1.0, vel: 0.66 },
  { notes: [55, 67], beats: 1.0, vel: 0.68 },
  { notes: [52, 64], beats: 1.0, vel: 0.66 },
  { notes: [53, 57, 60, 65], beats: 3.5, vel: 0.64 },
];

const WE_WISH_YOU_FULL: PianoEvent[] = [
  ...WE_WISH_YOU_REFRAIN,
  ...WE_WISH_YOU_BRIDGE,
  ...WE_WISH_YOU_REFRAIN,
  { notes: [41, 48, 53, 57, 60, 65], beats: 4.5, vel: 0.58 },
];

export const CHRISTMAS_TRACKS: ChristmasTrack[] = [
  {
    id: "christmas-time-is-here",
    title: "Christmas Time Is Here",
    subtitle: "soft jazz waltz piano",
    bpm: 72,
    events: CHRISTMAS_TIME_IS_HERE,
  },
  {
    id: "silent-night",
    title: "Silent Night",
    subtitle: "full solo piano",
    bpm: 64,
    events: SILENT_NIGHT_FULL,
  },
  {
    id: "jingle-bells",
    title: "Jingle Bells",
    subtitle: "full verse & chorus",
    bpm: 94,
    events: JINGLE_BELLS_FULL,
  },
  {
    id: "we-wish-you",
    title: "We Wish You a Merry Christmas",
    subtitle: "full carol arrangement",
    bpm: 88,
    events: WE_WISH_YOU_FULL,
  },
];

let audioCtx: AudioContext | null = null;
let masterGain: GainNode | null = null;
let delayNode: DelayNode | null = null;
let feedbackGain: GainNode | null = null;
let initialized = false;
let isPlaying = false;
let trackIndex = (() => {
  try {
    const saved = Number(localStorage.getItem(TRACK_STORAGE_KEY));
    if (Number.isInteger(saved) && saved >= 0 && saved < CHRISTMAS_TRACKS.length) {
      return saved;
    }
  } catch {
    // ignore
  }
  return 0;
})();
let stepIndex = 0;
let timerId: number | null = null;

function readSavedVolume(): number {
  try {
    const raw = localStorage.getItem(VOLUME_STORAGE_KEY);
    if (raw !== null) {
      const n = Number(raw);
      if (Number.isFinite(n)) return Math.max(0, Math.min(1, n));
    }
  } catch {
    // ignore
  }
  return 0.45;
}

let userVolume = readSavedVolume();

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

export function getChristmasTracks(): ChristmasTrack[] {
  return CHRISTMAS_TRACKS;
}

export function getChristmasMusicState(): ChristmasMusicState {
  const track = CHRISTMAS_TRACKS[trackIndex] || CHRISTMAS_TRACKS[0];
  const total = Math.max(1, track.events.length);
  return {
    trackIndex,
    track,
    playing: isPlaying && !isChristmasMusicMuted(),
    muted: isChristmasMusicMuted(),
    volume: userVolume,
    progress: Math.min(1, stepIndex / total),
  };
}

function dispatchState(): void {
  try {
    window.dispatchEvent(
      new CustomEvent("christmas-music-state", {
        detail: getChristmasMusicState(),
      }),
    );
  } catch {
    // ignore
  }
}

function applyMasterVolume(): void {
  if (!masterGain || !audioCtx) return;
  // Scale 0..1 into a gentle background piano range (0..0.24)
  const target = isChristmasMusicMuted() ? 0.0001 : Math.max(0.0001, userVolume * 0.24);
  try {
    masterGain.gain.setTargetAtTime(target, audioCtx.currentTime, 0.04);
  } catch {
    masterGain.gain.value = target;
  }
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
    masterGain.gain.value = isChristmasMusicMuted() ? 0.0001 : userVolume * 0.22;

    // Gentle master low-pass + soft dynamics compressor to prevent ANY clipping/static
    const masterFilter = audioCtx.createBiquadFilter();
    masterFilter.type = "lowpass";
    masterFilter.frequency.value = 2600;
    masterFilter.Q.value = 0.5;

    const limiter = audioCtx.createDynamicsCompressor();
    limiter.threshold.value = -14;
    limiter.knee.value = 18;
    limiter.ratio.value = 6;
    limiter.attack.value = 0.008;
    limiter.release.value = 0.18;

    delayNode = audioCtx.createDelay(1.0);
    delayNode.delayTime.value = 0.28;

    feedbackGain = audioCtx.createGain();
    feedbackGain.gain.value = 0.18;

    const wetFilter = audioCtx.createBiquadFilter();
    wetFilter.type = "lowpass";
    wetFilter.frequency.value = 950;

    const wetGain = audioCtx.createGain();
    wetGain.gain.value = 0.22;

    masterGain.connect(masterFilter);
    masterFilter.connect(limiter);
    limiter.connect(audioCtx.destination);

    masterGain.connect(delayNode);
    delayNode.connect(wetFilter);
    wetFilter.connect(feedbackGain);
    feedbackGain.connect(delayNode);
    wetFilter.connect(wetGain);
    wetGain.connect(limiter);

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
  chordSize = 1,
): void {
  const freq = midiToFreq(midi);
  // Scale down per-voice gain by chord size so rich chords never clip or crackle
  const polyScale = 1 / Math.sqrt(Math.max(1, chordSize));
  const peak = Math.max(0.015, Math.min(0.24, velocity * 0.2 * polyScale));

  // Pure warm sine + soft triangle layer (smoother harmonics, zero harsh fizz)
  const osc1 = ctx.createOscillator();
  osc1.type = "sine";
  osc1.frequency.setValueAtTime(freq, startTime);

  const osc2 = ctx.createOscillator();
  osc2.type = "triangle";
  osc2.frequency.setValueAtTime(freq, startTime);

  const osc2Gain = ctx.createGain();
  osc2Gain.gain.setValueAtTime(0.28, startTime);
  osc2Gain.gain.exponentialRampToValueAtTime(
    0.02,
    startTime + Math.min(durationSec, 1.3),
  );

  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.Q.value = 0.5;
  const startCutoff = midi < 56 ? 780 : 1450;
  filter.frequency.setValueAtTime(startCutoff, startTime);
  filter.frequency.exponentialRampToValueAtTime(
    320,
    startTime + Math.max(0.45, durationSec * 1.15),
  );

  const releaseEnd = startTime + Math.max(0.7, durationSec * 1.35);
  const stopAt = releaseEnd + 0.06;

  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0, startTime);
  env.gain.linearRampToValueAtTime(peak, startTime + 0.035);
  env.gain.exponentialRampToValueAtTime(
    Math.max(0.002, peak * 0.42),
    startTime + Math.min(0.48, durationSec * 0.5),
  );
  env.gain.exponentialRampToValueAtTime(0.0005, releaseEnd - 0.03);
  // Clean linear ramp to exact 0 before stop() prevents end-of-note clicks
  env.gain.linearRampToValueAtTime(0.0, releaseEnd);

  osc1.connect(filter);
  osc2.connect(osc2Gain);
  osc2Gain.connect(filter);
  filter.connect(env);
  env.connect(dest);

  osc1.onended = () => {
    try {
      osc1.disconnect();
      osc2.disconnect();
      osc2Gain.disconnect();
      filter.disconnect();
      env.disconnect();
    } catch {
      // ignore
    }
  };

  osc1.start(startTime);
  osc2.start(startTime);
  osc1.stop(stopAt);
  osc2.stop(stopAt);
}

function clearScheduler(): void {
  if (timerId !== null) {
    window.clearTimeout(timerId);
    timerId = null;
  }
}

function scheduleNextStep(): void {
  if (!isPlaying || isChristmasMusicMuted() || !isChristmasSeason()) return;
  if (typeof document !== "undefined" && document.hidden) return;

  const ctx = ensureAudioGraph();
  if (!ctx || !masterGain) return;
  if (ctx.state === "suspended") {
    void ctx.resume().catch(() => {});
  }

  const track = CHRISTMAS_TRACKS[trackIndex] || CHRISTMAS_TRACKS[0];
  if (stepIndex >= track.events.length) {
    // Advance automatically to the next full song
    trackIndex = (trackIndex + 1) % CHRISTMAS_TRACKS.length;
    stepIndex = 0;
    try {
      localStorage.setItem(TRACK_STORAGE_KEY, String(trackIndex));
    } catch {
      // ignore
    }
    dispatchState();
    timerId = window.setTimeout(scheduleNextStep, 900);
    return;
  }

  const evt = track.events[stepIndex];
  stepIndex += 1;
  dispatchState();

  const beatSec = 60 / track.bpm;
  const durSec = Math.max(0.22, evt.beats * beatSec);
  const now = ctx.currentTime + 0.065;
  const baseVel = evt.vel ?? 0.65;
  const chordSize = evt.notes.length;

  evt.notes.forEach((midi, idx) => {
    const isBass = midi < 58;
    const vel = isBass ? baseVel * 0.7 : baseVel;
    playFeltPianoNote(
      ctx,
      masterGain!,
      midi,
      now + idx * 0.024,
      durSec + (isBass ? 0.55 : 0.2),
      vel,
      chordSize,
    );
  });

  timerId = window.setTimeout(scheduleNextStep, Math.round(durSec * 1000));
}

export function startChristmasMusic(): void {
  if (!isChristmasSeason()) return;
  try {
    localStorage.setItem(MUTE_STORAGE_KEY, "false");
  } catch {
    // ignore
  }
  const ctx = ensureAudioGraph();
  if (!ctx) return;
  applyMasterVolume();
  if (ctx.state === "suspended") {
    void ctx.resume().catch(() => {});
  }
  if (isPlaying) {
    dispatchState();
    return;
  }
  isPlaying = true;
  dispatchState();
  clearScheduler();
  scheduleNextStep();
}

export function stopChristmasMusic(): void {
  isPlaying = false;
  clearScheduler();
  dispatchState();
}

export function setChristmasMusicMuted(muted: boolean): void {
  try {
    localStorage.setItem(MUTE_STORAGE_KEY, String(muted));
  } catch {
    // ignore
  }
  applyMasterVolume();
  if (muted) {
    stopChristmasMusic();
  } else {
    startChristmasMusic();
  }
  dispatchState();
}

export function toggleChristmasMusic(): boolean {
  const shouldPlay = !isChristmasMusicPlaying();
  setChristmasMusicMuted(!shouldPlay);
  return shouldPlay;
}

export function selectChristmasTrack(index: number, autoPlay = true): void {
  const safe = ((index % CHRISTMAS_TRACKS.length) + CHRISTMAS_TRACKS.length) % CHRISTMAS_TRACKS.length;
  trackIndex = safe;
  stepIndex = 0;
  try {
    localStorage.setItem(TRACK_STORAGE_KEY, String(trackIndex));
  } catch {
    // ignore
  }
  clearScheduler();
  if (autoPlay) {
    isPlaying = false;
    startChristmasMusic();
  } else {
    dispatchState();
  }
}

export function nextChristmasTrack(): void {
  selectChristmasTrack(trackIndex + 1, true);
}

export function prevChristmasTrack(): void {
  selectChristmasTrack(trackIndex - 1, true);
}

export function setChristmasMusicVolume(vol: number): void {
  userVolume = Math.max(0, Math.min(1, Number(vol) || 0));
  try {
    localStorage.setItem(VOLUME_STORAGE_KEY, String(userVolume));
  } catch {
    // ignore
  }
  applyMasterVolume();
  dispatchState();
}

export function syncChristmasPianoFromStorage(): void {
  userVolume = readSavedVolume();
  try {
    const savedTrack = Number(localStorage.getItem(TRACK_STORAGE_KEY));
    if (Number.isInteger(savedTrack) && savedTrack >= 0 && savedTrack < CHRISTMAS_TRACKS.length) {
      trackIndex = savedTrack;
    }
  } catch {
    // ignore
  }
  applyMasterVolume();
  if (isChristmasMusicMuted()) {
    stopChristmasMusic();
  } else {
    dispatchState();
  }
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
      clearScheduler();
    } else if (isPlaying && timerId === null) {
      scheduleNextStep();
    }
  });
}
