import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  BOT_LEVELS,
  PERSONALITY_PRESETS,
  type BotLevel,
  type Color,
  type Move,
  type Position,
  chooseBotMove,
  engineParamsForElo,
  evalWhiteCp,
  findHint,
  getStatus,
  inCheck,
  kingSquare,
  legalMoves,
  makeMove,
  moveToSAN,
  opposite,
  parseFEN,
  positionKey,
  sqIndex,
  sqName,
  startPosition,
} from "../core/chessEngine.ts";
import { COURSES, LESSONS, type Lesson } from "../core/chessLessons.ts";
import { addCookieCoins, getCookieCoins, spendCookieCoins } from "../core/cookieCoins.ts";
import { getClientId } from "../core/liveClient.ts";
import {
  calculateAccurateElo,
  getRatingTier,
  normalizeProfile,
  type RatingResult,
} from "../core/ratingEngine.ts";

type Tab = "home" | "bots" | "people" | "learn" | "events" | "leaderboard" | "stats";
type BoardThemeId = "galaxy" | "classic" | "ocean" | "walnut";
type ChallengePerm = "everyone" | "nobody";

interface GameCfg {
  mode: "bot" | "online";
  tab: "bots" | "people";
  myColor: Color;
  bot?: BotLevel;
  tc?: string;
  wager?: number;
  gameId?: string;
  opp?: { name: string; rating: number; clientId: string };
  key: number;
}

interface MoveRec {
  m: Move;
  san: string;
}

interface GameRec {
  ts: number;
  mode: "bot" | "online";
  opp: string;
  oppElo: number;
  result: "win" | "loss" | "draw";
  color: Color;
  moves: number;
  reason: string;
  ratingAfter?: number;
  delta?: number;
  accuracy?: number;
  perfRating?: number;
  blunders?: number;
}

interface Stats {
  rating: number;
  peak: number;
  rd?: number;
  vol?: number;
  streak?: number;
  lastPlayedAt?: number;
  games: GameRec[];
  lessons: string[];
}

interface Challenge {
  from: { clientId: string; name: string; rating: number };
  tc: string;
  wager?: number;
  at: number;
}

interface WeeklyProgress {
  weekId: string;
  wins: number;
  beat1300: number;
  lessons: number;
  onlineGames: number;
  checkmates: number;
  claimed: string[];
}

const BOARD_THEMES: Record<BoardThemeId, { name: string; light: string; dark: string }> = {
  galaxy: { name: "Galaxy", light: "#d9ddf2", dark: "#4e568a" },
  classic: { name: "Classic", light: "#eeeed2", dark: "#769656" },
  ocean: { name: "Ocean", light: "#dce8f2", dark: "#4b7399" },
  walnut: { name: "Walnut", light: "#f0d9b5", dark: "#b58863" },
};

const GLYPH: Record<string, string> = { k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟" };
const glyph = (p: string) => GLYPH[p[1]] + "\uFE0E";
const PIECE_VAL: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

const TIME_CONTROLS: { id: string; label: string; group: string; icon: string }[] = [
  { id: "1+0", label: "1 min", group: "Bullet", icon: "fa-bolt" },
  { id: "3+2", label: "3 | 2", group: "Blitz", icon: "fa-fire" },
  { id: "5+0", label: "5 min", group: "Blitz", icon: "fa-fire" },
  { id: "10+0", label: "10 min", group: "Rapid", icon: "fa-clock" },
  { id: "15+10", label: "15 | 10", group: "Rapid", icon: "fa-clock" },
];

const STATS_KEY = "cookie_chess_stats_v1";
const PREFS_KEY = "cookie_chess_prefs_v1";
const CUSTOM_BOTS_KEY = "cookie_chess_custom_bots_v1";
const WEEKLY_KEY = "cookie_chess_weekly_v1";

function currentWeekKey(): string {
  const d = new Date();
  const tmp = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = tmp.getUTCDay() || 7;
  tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((tmp.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${tmp.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

function loadWeekly(): WeeklyProgress {
  const wk = currentWeekKey();
  try {
    const raw = localStorage.getItem(WEEKLY_KEY);
    if (raw) {
      const p = JSON.parse(raw) as WeeklyProgress;
      if (p && p.weekId === wk) {
        return {
          weekId: wk,
          wins: p.wins || 0,
          beat1300: p.beat1300 || 0,
          lessons: p.lessons || 0,
          onlineGames: p.onlineGames || 0,
          checkmates: p.checkmates || 0,
          claimed: Array.isArray(p.claimed) ? p.claimed : [],
        };
      }
    }
  } catch {}
  return { weekId: wk, wins: 0, beat1300: 0, lessons: 0, onlineGames: 0, checkmates: 0, claimed: [] };
}

function saveWeekly(w: WeeklyProgress) {
  try {
    localStorage.setItem(WEEKLY_KEY, JSON.stringify(w));
  } catch {}
}

function bumpWeekly(patch: Partial<Omit<WeeklyProgress, "weekId" | "claimed">>) {
  const w = loadWeekly();
  if (patch.wins) w.wins += patch.wins;
  if (patch.beat1300) w.beat1300 += patch.beat1300;
  if (patch.lessons) w.lessons += patch.lessons;
  if (patch.onlineGames) w.onlineGames += patch.onlineGames;
  if (patch.checkmates) w.checkmates += patch.checkmates;
  saveWeekly(w);
}

function submitArenaScore(mode: "bot" | "online", result: "win" | "loss" | "draw") {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  try {
    const tok = localStorage.getItem("auth_token");
    if (tok) headers.Authorization = "Bearer " + tok;
  } catch {}
  fetch("/api/chess/arena-score", {
    method: "POST",
    headers,
    body: JSON.stringify({ mode, result }),
  }).catch(() => null);
}

function loadCustomBots(): BotLevel[] {
  try {
    const raw = localStorage.getItem(CUSTOM_BOTS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((b) => b && typeof b.name === "string" && typeof b.elo === "number")
      .map((b) => ({
        ...b,
        category: "custom" as const,
        ...engineParamsForElo(b.elo),
      }));
  } catch {
    return [];
  }
}

function saveCustomBots(bots: BotLevel[]) {
  try {
    localStorage.setItem(CUSTOM_BOTS_KEY, JSON.stringify(bots.slice(0, 24)));
  } catch {
    toast("error", "storage full — try a smaller bot picture");
  }
}

function compressAvatarFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("read failed"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("bad image"));
      img.onload = () => {
        const size = 160;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        if (!ctx) return reject(new Error("no ctx"));
        const side = Math.min(img.width, img.height);
        const sx = (img.width - side) / 2;
        const sy = (img.height - side) / 2;
        ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
        resolve(canvas.toDataURL("image/jpeg", 0.8));
      };
      img.src = String(reader.result || "");
    };
    reader.readAsDataURL(file);
  });
}

function pickQuip(bot: BotLevel | undefined, event: string): string {
  const q = bot?.quips;
  const pick = (arr?: string[]) => (arr && arr.length ? arr[Math.floor(Math.random() * arr.length)] : "");
  if (q) {
    if (event === "start") return pick(q.start);
    if (event === "player_blunder") return pick(q.blunder);
    if (event === "bot_scared" || event === "bot_checked") return pick(q.scared);
    if (event === "bot_win") return pick(q.win);
    if (event === "bot_loss") return pick(q.loss);
    if (event === "bot_capture" || event === "bot_check" || event === "move") return pick(q.winning);
  }
  const defaults: Record<string, string> = {
    start: "Let's see what you've got!",
    player_blunder: "Oof... did you really mean to play that?",
    bot_scared: "Whoa, hold on—I'm actually getting nervous!",
    bot_checked: "Hey! Watch where you point that check!",
    bot_check: "Check! Better protect that king.",
    bot_capture: "Yoink! I'll gladly take that piece.",
    bot_win: "Checkmate! Better luck next game!",
    bot_loss: "No way... you actually beat me! GG!",
    draw: "A draw! Fair fight.",
    move: "Interesting move... let's see where this goes.",
  };
  return defaults[event] || "";
}

function BotAvatar({ bot, size = 44 }: { bot?: BotLevel; size?: number }) {
  if (bot?.avatar) {
    return (
      <img
        src={bot.avatar}
        alt={bot.name}
        loading="lazy"
        style={{
          width: size,
          height: size,
          borderRadius: Math.round(size * 0.24),
          objectFit: "cover",
          objectPosition: "center 20%",
          background: "rgba(18,22,42,.85)",
          flexShrink: 0,
          border: `1.5px solid ${bot.accent || "rgba(95,208,74,.45)"}`,
          boxShadow: `0 4px 16px rgba(0,0,0,.4)`,
          display: "block",
        }}
      />
    );
  }
  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.24),
        background: "rgba(255,255,255,.08)",
        border: `1.5px solid ${bot?.accent || "rgba(255,255,255,.14)"}`,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: Math.round(size * 0.56),
        flexShrink: 0,
      }}
    >
      {bot?.emoji || "🤖"}
    </div>
  );
}

function loadPrefs(): { theme: BoardThemeId; sound: boolean; evalBar: boolean; challengePerm: ChallengePerm } {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      return {
        theme: p?.theme in BOARD_THEMES ? p.theme : "classic",
        sound: p?.sound !== false,
        evalBar: p?.evalBar !== false,
        challengePerm: p?.challengePerm === "nobody" ? "nobody" : "everyone",
      };
    }
  } catch {}
  return { theme: "classic", sound: true, evalBar: true, challengePerm: "everyone" };
}

function savePrefs(p: { theme: BoardThemeId; sound: boolean; evalBar: boolean; challengePerm: ChallengePerm }) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {}
}

let sfxCtx: AudioContext | null = null;
function playSfx(kind: "move" | "cap" | "check" | "over" | "good" | "bad", enabled: boolean) {
  if (!enabled) return;
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    if (!sfxCtx) sfxCtx = new Ctx();
    if (sfxCtx.state === "suspended") void sfxCtx.resume();
    const now = sfxCtx.currentTime;
    const tone = (freq: number, dur: number, type: OscillatorType, gain = 0.08, delay = 0) => {
      if (!sfxCtx) return;
      const o = sfxCtx.createOscillator();
      const g = sfxCtx.createGain();
      o.type = type;
      o.frequency.setValueAtTime(freq, now + delay);
      g.gain.setValueAtTime(gain, now + delay);
      g.gain.exponentialRampToValueAtTime(0.0001, now + delay + dur);
      o.connect(g);
      g.connect(sfxCtx.destination);
      o.start(now + delay);
      o.stop(now + delay + dur);
    };
    if (kind === "move") tone(240, 0.06, "triangle", 0.08);
    else if (kind === "cap") { tone(160, 0.09, "sawtooth", 0.07); tone(95, 0.08, "triangle", 0.08, 0.02); }
    else if (kind === "check") { tone(520, 0.09, "sine", 0.09); tone(660, 0.12, "sine", 0.07, 0.07); }
    else if (kind === "good") { tone(523, 0.09, "sine", 0.08); tone(659, 0.14, "sine", 0.08, 0.08); }
    else if (kind === "bad") tone(180, 0.14, "sawtooth", 0.06);
    else if (kind === "over") { tone(440, 0.12, "triangle", 0.08); tone(554, 0.14, "triangle", 0.08, 0.1); tone(659, 0.22, "triangle", 0.08, 0.2); }
  } catch {}
}

function toast(type: "info" | "error" | "success", msg: string) {
  try {
    (window as unknown as { showToast?: (t: string, m: string) => void }).showToast?.(type, msg);
  } catch {}
}

function myName(): string {
  try {
    const raw = localStorage.getItem("auth_user");
    if (raw) {
      const u = JSON.parse(raw) as { username?: string };
      if (u?.username) return String(u.username);
    }
  } catch {}
  return "guest_" + String(getClientId()).slice(-4);
}

function loadStats(): Stats {
  try {
    const raw = localStorage.getItem(STATS_KEY);
    if (raw) {
      const s = JSON.parse(raw) as Stats;
      if (s && typeof s.rating === "number") {
        const games = Array.isArray(s.games) ? s.games : [];
        const prof = normalizeProfile(s, games.length);
        return {
          rating: prof.rating,
          peak: prof.peak,
          rd: prof.rd,
          vol: prof.vol,
          streak: prof.streak,
          lastPlayedAt: prof.lastPlayedAt,
          games,
          lessons: Array.isArray(s.lessons) ? s.lessons : [],
        };
      }
    }
  } catch {}
  return { rating: 800, peak: 800, rd: 220, vol: 0.06, streak: 0, lastPlayedAt: 0, games: [], lessons: [] };
}

function saveStats(s: Stats) {
  try {
    localStorage.setItem(STATS_KEY, JSON.stringify(s));
  } catch {}
}

function submitBoard() {
  const s = loadStats();
  const wins = s.games.filter((g) => g.result === "win").length;
  const losses = s.games.filter((g) => g.result === "loss").length;
  const draws = s.games.filter((g) => g.result === "draw").length;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  try {
    const tok = localStorage.getItem("auth_token");
    if (tok) headers.Authorization = "Bearer " + tok;
  } catch {}
  fetch("/api/chess/leaderboard", {
    method: "POST",
    headers,
    body: JSON.stringify({ rating: s.rating, peak: s.peak, wins, losses, draws }),
  }).catch(() => null);
}

function recordGame(rec: GameRec, cpLosses: number[] = []): RatingResult {
  const s = loadStats();
  const prof = normalizeProfile(s, s.games.length);
  const res = calculateAccurateElo(
    prof,
    {
      mode: rec.mode,
      result: rec.result,
      oppElo: rec.oppElo,
      playerMoves: Math.ceil(rec.moves / 2),
      reason: rec.reason,
      cpLosses,
    },
    s.games.length,
  );
  s.rating = res.newRating;
  s.peak = Math.max(s.peak, res.newRating);
  s.rd = res.newRd;
  s.vol = res.newVol;
  s.streak = res.newStreak;
  s.lastPlayedAt = Date.now();
  s.games = [
    {
      ...rec,
      ratingAfter: res.newRating,
      delta: res.delta,
      accuracy: res.accuracy,
      perfRating: res.perfRating,
      blunders: res.blunders,
    },
    ...s.games,
  ].slice(0, 200);
  saveStats(s);
  submitBoard();
  return res;
}

function post(url: string, body: Record<string, unknown>) {
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => null);
}

const CSS = `
.cx-root{position:fixed;inset:0;z-index:10060;display:flex;flex-direction:column;color:#eef0ff;font-family:"Lexend",system-ui,sans-serif;background:radial-gradient(ellipse at 18% 24%,rgba(124,72,210,.46),transparent 55%),radial-gradient(ellipse at 84% 72%,rgba(40,96,214,.42),transparent 55%),radial-gradient(ellipse at 50% 105%,rgba(210,60,160,.26),transparent 60%),#05060f;--cxb:min(calc(100vh - 235px),calc(100vw - 440px),720px);--cxl:#eeeed2;--cxd:#769656}
.cx-stars{position:absolute;inset:0;z-index:0}
.cx-topbar{position:relative;z-index:2;display:flex;align-items:center;justify-content:space-between;padding:12px 22px 6px;max-width:1160px;width:100%;margin:0 auto;box-sizing:border-box}
.cx-brand-sm{font-size:21px;font-weight:300;letter-spacing:-.02em;cursor:pointer;color:#e9ecff;background:none;border:none;font-family:inherit;padding:0;display:flex;align-items:center;gap:8px}
.cx-brand-sm b{font-weight:600;color:#5fd04a;text-shadow:0 0 18px rgba(95,208,74,.45)}
.cx-topmeta{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.cx-chip{display:inline-flex;align-items:center;gap:6px;padding:6px 12px;border-radius:999px;background:rgba(16,18,36,.68);border:1px solid rgba(255,255,255,.1);font-size:12.5px;color:#cbd5f5;backdrop-filter:blur(10px)}
.cx-chip b{color:#fff}
.cx-chip i{color:#5fd04a}
.cx-main{position:relative;z-index:1;flex:1;min-height:0;overflow:auto;padding:10px 22px 96px}
.cx-wrap{max-width:1120px;margin:0 auto}
.cx-pagehead{margin-bottom:20px}
.cx-h1{font-size:32px;font-weight:300;letter-spacing:-.02em;margin:0 0 6px;color:#f3f5ff}
.cx-h1 b{font-weight:600;color:#5fd04a;text-shadow:0 0 22px rgba(95,208,74,.38)}
.cx-sub{color:#9ca3c0;font-size:14px;margin:0}
.cx-sec{font-size:12px;text-transform:uppercase;letter-spacing:.12em;color:#8e96b8;font-weight:700;margin:22px 0 10px;display:flex;align-items:center;gap:10px}
.cx-sec::after{content:"";flex:1;height:1px;background:linear-gradient(90deg,rgba(255,255,255,.12),transparent)}
.cx-glass{background:rgba(13,15,34,.62);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border:1px solid rgba(255,255,255,.09);border-radius:16px}
.cx-btn{background:linear-gradient(180deg,#6be054,#4db53a);color:#061405;border:none;border-radius:999px;padding:12px 24px;font-size:15px;font-weight:700;cursor:pointer;font-family:inherit;display:inline-flex;align-items:center;gap:8px;box-shadow:0 6px 24px rgba(95,208,74,.3);transition:transform .12s,filter .12s}
.cx-btn:hover{filter:brightness(1.08);transform:translateY(-1px)}
.cx-btn:active{transform:translateY(1px)}
.cx-btn.sec{background:rgba(255,255,255,.07);color:#e9ecff;border:1px solid rgba(255,255,255,.13);box-shadow:none}
.cx-btn.sec:hover{background:rgba(255,255,255,.12);border-color:rgba(255,255,255,.22)}
.cx-btn.red{background:rgba(239,68,68,.2);color:#fca5a5;border:1px solid rgba(239,68,68,.38);box-shadow:none}
.cx-btn.sm{padding:7px 14px;font-size:13px}
.cx-btn:disabled{opacity:.42;cursor:not-allowed;transform:none}
.cx-home{min-height:calc(100vh - 130px);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:24px;text-align:center}
.cx-word{font-size:clamp(54px,10.5vw,108px);font-weight:300;letter-spacing:-.035em;line-height:1;margin:0;color:#eef1ff;text-shadow:0 0 42px rgba(140,110,255,.55)}
.cx-word b{font-weight:500;color:#5fd04a;text-shadow:0 0 36px rgba(95,208,74,.58)}
.cx-tag{color:#a1a8c7;font-size:15px;margin:-10px 0 2px;font-weight:400}
.cx-pills{display:flex;gap:12px;flex-wrap:wrap;justify-content:center}
.cx-pillbtn{display:flex;align-items:center;gap:9px;padding:11px 22px;border-radius:999px;background:rgba(16,20,34,.62);border:1px solid rgba(255,255,255,.13);color:#eef1ff;font-size:15px;font-weight:500;cursor:pointer;font-family:inherit;backdrop-filter:blur(10px);transition:all .16s}
.cx-pillbtn:hover{background:rgba(95,208,74,.18);border-color:rgba(95,208,74,.55);transform:translateY(-2px);box-shadow:0 8px 24px rgba(95,208,74,.18)}
.cx-pillbtn i{color:#5fd04a;font-size:14px}
.cx-home-mini{display:flex;gap:10px;flex-wrap:wrap;justify-content:center;margin-top:8px}
.cx-dock{position:absolute;left:50%;bottom:16px;transform:translateX(-50%);z-index:10;display:flex;gap:4px;padding:6px;border-radius:16px;background:rgba(12,14,26,.78);border:1px solid rgba(255,255,255,.12);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);box-shadow:0 12px 36px rgba(0,0,0,.5)}
.cx-dbtn{width:44px;height:38px;border:none;border-radius:10px;background:transparent;color:#9aa2c2;font-size:16px;cursor:pointer;position:relative;transition:all .14s}
.cx-dbtn:hover{background:rgba(255,255,255,.08);color:#fff}
.cx-dbtn.on{background:rgba(95,208,74,.18);color:#5fd04a;box-shadow:inset 0 0 0 1px rgba(95,208,74,.38)}
.cx-badge{position:absolute;top:4px;right:4px;min-width:15px;height:15px;padding:0 4px;border-radius:999px;background:#5fd04a;color:#051405;font-size:10px;font-weight:800;display:flex;align-items:center;justify-content:center}
.cx-banner{padding:12px 16px;border-radius:14px;background:rgba(16,22,40,.75);border:1px solid rgba(95,208,74,.4);display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px;backdrop-filter:blur(10px)}
.cx-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(235px,1fr));gap:12px}
.cx-card{background:rgba(13,15,34,.62);border:1px solid rgba(255,255,255,.09);border-radius:16px;padding:16px;cursor:pointer;text-align:left;color:#fff;font-family:inherit;backdrop-filter:blur(12px);transition:all .16s;display:flex;flex-direction:column;gap:6px}
.cx-card:hover{background:rgba(22,26,54,.75);border-color:rgba(255,255,255,.2);transform:translateY(-2px)}
.cx-card.on{border-color:#5fd04a;background:rgba(20,38,32,.68);box-shadow:0 0 26px rgba(95,208,74,.18)}
.cx-card-top{display:flex;align-items:center;justify-content:space-between;gap:8px}
.cx-card .big{font-size:32px;line-height:1}
.cx-card b{font-size:16px;font-weight:600}
.cx-card p{margin:0;color:#9ca3c0;font-size:12.5px;line-height:1.45}
.cx-pill{display:inline-flex;align-items:center;gap:4px;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.1);border-radius:999px;padding:2px 9px;font-size:11.5px;font-weight:700;color:#cbd5f5}
.cx-pill.g{background:rgba(95,208,74,.18);border-color:rgba(95,208,74,.4);color:#9bf288}
.cx-pill.p{background:rgba(168,85,247,.18);border-color:rgba(168,85,247,.38);color:#d8b4fe}
.cx-row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
.cx-tc{background:rgba(16,19,40,.65);border:1px solid rgba(255,255,255,.11);color:#eef1ff;border-radius:14px;padding:12px 18px;font-weight:700;font-size:15px;cursor:pointer;font-family:inherit;backdrop-filter:blur(10px);transition:all .14s;display:inline-flex;flex-direction:column;align-items:flex-start;gap:2px}
.cx-tc:hover{border-color:rgba(255,255,255,.25)}
.cx-tc small{color:#9ca3c0;font-size:11px;font-weight:500}
.cx-tc.on{border-color:#5fd04a;background:rgba(95,208,74,.16);box-shadow:0 0 18px rgba(95,208,74,.16)}
.cx-input{background:rgba(8,10,22,.72);border:1px solid rgba(255,255,255,.14);color:#fff;border-radius:999px;padding:10px 16px;font-size:14px;font-family:inherit;min-width:210px;outline:none}
.cx-input:focus{border-color:#5fd04a}
.cx-spin{width:22px;height:22px;border:3px solid rgba(255,255,255,.15);border-top-color:#5fd04a;border-radius:50%;animation:cxspin .85s linear infinite}
@keyframes cxspin{to{transform:rotate(360deg)}}
.cx-game{display:flex;gap:16px;justify-content:center;align-items:flex-start;flex-wrap:wrap}
.cx-boardrow{display:flex;gap:10px;align-items:stretch}
.cx-eval{width:24px;height:var(--cxb);border-radius:6px;overflow:hidden;background:#1a1c28;border:1px solid rgba(255,255,255,.12);position:relative;display:flex;flex-direction:column;justify-content:flex-end;flex-shrink:0}
.cx-eval-fill{width:100%;background:linear-gradient(180deg,#f6f8ff,#d8e0f5);transition:height .35s ease}
.cx-eval-lbl{position:absolute;left:0;right:0;text-align:center;font-size:9px;font-weight:800;pointer-events:none;padding:2px 0}
.cx-boardcol{display:flex;flex-direction:column;gap:8px;width:var(--cxb)}
.cx-board{width:var(--cxb);height:var(--cxb);container-type:size;position:relative;display:grid;grid-template-columns:repeat(8,1fr);grid-template-rows:repeat(8,1fr);border-radius:10px;overflow:hidden;user-select:none;-webkit-user-select:none;touch-action:none;box-shadow:0 16px 48px rgba(0,0,0,.6),0 0 0 1px rgba(255,255,255,.12)}
.cx-sq{position:relative;display:flex;align-items:center;justify-content:center}
.cx-l{background:var(--cxl)}.cx-d{background:var(--cxd)}
.cx-ov{position:absolute;inset:0;pointer-events:none}
.cx-last{background:rgba(255,235,60,.42)}
.cx-sel{background:rgba(95,208,74,.48)}
.cx-chk{background:radial-gradient(circle,rgba(255,30,30,.92) 0%,rgba(231,0,0,.55) 42%,rgba(169,0,0,0) 76%)}
.cx-hintsq{background:rgba(56,189,248,.55)}
.cx-mark{background:rgba(95,208,74,.55);box-shadow:inset 0 0 0 3px #b9f59d;animation:cxpulse 1.3s ease-in-out infinite}
.cx-picked{background:rgba(168,85,247,.55);box-shadow:inset 0 0 0 3px #e9d5ff}
.cx-pick-ok{background:rgba(95,208,74,.62);box-shadow:inset 0 0 0 3px #bbf7d0}
.cx-pick-bad{background:rgba(239,68,68,.58);box-shadow:inset 0 0 0 3px #fecaca}
@keyframes cxpulse{50%{opacity:.5}}
.cx-dot::after{content:"";position:absolute;left:50%;top:50%;width:30%;height:30%;transform:translate(-50%,-50%);border-radius:50%;background:rgba(0,0,0,.22)}
.cx-ring::after{content:"";position:absolute;inset:0;border-radius:50%;box-shadow:inset 0 0 0 .95cqw rgba(0,0,0,.24)}
.cx-piece{position:relative;font-size:10.4cqw;line-height:1;z-index:2;cursor:default;font-family:"Segoe UI Symbol","Noto Sans Symbols 2","DejaVu Sans","Arial Unicode MS",sans-serif}
.cx-piece.w{color:#fff;text-shadow:0 0 1px #000,0 0 2px #000,0 2px 4px rgba(0,0,0,.6)}
.cx-piece.b{color:#15161f;text-shadow:0 0 1px rgba(255,255,255,.55),0 1px 2px rgba(0,0,0,.35)}
.cx-piece.mine{cursor:grab}
.cx-coord{position:absolute;font-size:1.85cqw;font-weight:800;pointer-events:none;z-index:3}
.cx-coord.r{left:3%;top:2%}.cx-coord.f{right:4%;bottom:1%}
.cx-l .cx-coord{color:var(--cxd)}.cx-d .cx-coord{color:var(--cxl)}
.cx-ghost{position:fixed;pointer-events:none;z-index:10100;transform:translate(-50%,-55%);line-height:1}
.cx-promo{position:absolute;inset:0;background:rgba(5,6,15,.65);display:flex;align-items:center;justify-content:center;z-index:20;backdrop-filter:blur(4px)}
.cx-promo-card{background:rgba(16,18,38,.95);border:1px solid rgba(255,255,255,.18);border-radius:14px;padding:10px;display:flex;gap:8px}
.cx-promo-btn{width:13cqw;height:13cqw;border:none;border-radius:10px;background:#eef1ff;cursor:pointer;font-size:10cqw;line-height:1;color:#15161f}
.cx-promo-btn:hover{background:#8ef07a}
.cx-pbar{display:flex;align-items:center;gap:10px;padding:6px 10px;border-radius:12px;background:rgba(13,15,34,.58);border:1px solid rgba(255,255,255,.08);backdrop-filter:blur(10px)}
.cx-av{width:34px;height:34px;border-radius:9px;background:rgba(255,255,255,.08);display:flex;align-items:center;justify-content:center;font-size:18px;flex-shrink:0}
.cx-pname{font-weight:700;font-size:14px;line-height:1.15}
.cx-prat{color:#9ca3c0;font-weight:500;font-size:12.5px}
.cx-cap{font-size:14px;color:#cbd5f5;letter-spacing:-2px;min-height:16px}
.cx-clock{margin-left:auto;background:rgba(255,255,255,.07);padding:5px 12px;border-radius:8px;font-weight:800;font-variant-numeric:tabular-nums;font-size:18px;min-width:74px;text-align:center}
.cx-clock.on{background:#eef1ff;color:#0b0e1a}.cx-clock.low{color:#f87171}
.cx-panel{width:350px;max-width:100%;background:rgba(13,15,34,.66);border:1px solid rgba(255,255,255,.1);border-radius:16px;display:flex;flex-direction:column;overflow:hidden;height:calc(var(--cxb) + 106px);backdrop-filter:blur(12px)}
.cx-phead{padding:12px 14px;font-weight:700;border-bottom:1px solid rgba(255,255,255,.08);display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.cx-scrubber{display:flex;gap:4px;padding:6px 10px;border-bottom:1px solid rgba(255,255,255,.07);background:rgba(0,0,0,.18)}
.cx-scrubber button{flex:1;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.08);color:#d7dcf5;border-radius:7px;padding:5px;cursor:pointer;font-size:12px;font-family:inherit}
.cx-scrubber button:hover:not(:disabled){background:rgba(95,208,74,.18);border-color:rgba(95,208,74,.4)}
.cx-scrubber button:disabled{opacity:.35;cursor:default}
.cx-moves{flex:1;overflow-y:auto;padding:8px 10px;font-size:14px;font-weight:600}
.cx-mrow{display:grid;grid-template-columns:34px 1fr 1fr;padding:3px 4px;border-radius:6px}
.cx-mrow:nth-child(odd){background:rgba(255,255,255,.03)}
.cx-mn{color:#7c83a6}
.cx-mv{cursor:pointer;padding:1px 6px;border-radius:5px;background:none;border:none;color:#eef1ff;text-align:left;font:inherit}
.cx-mv:hover{background:rgba(255,255,255,.08)}
.cx-mv.cur{background:rgba(95,208,74,.25);color:#b9f59d}
.cx-pfoot{padding:10px;border-top:1px solid rgba(255,255,255,.08);display:flex;gap:6px;flex-wrap:wrap}
.cx-status{padding:8px 14px;font-size:13px;color:#cbd5f5;border-top:1px solid rgba(255,255,255,.08);display:flex;align-items:center;justify-content:space-between;gap:8px}
.cx-over{padding:16px;text-align:center;background:rgba(95,208,74,.08);border-top:1px solid rgba(95,208,74,.28)}
.cx-over h3{margin:0 0 4px;font-size:21px}
.cx-stats-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-bottom:16px}
.cx-stat{background:rgba(13,15,34,.62);border:1px solid rgba(255,255,255,.09);border-radius:14px;padding:15px;backdrop-filter:blur(12px)}
.cx-stat .n{font-size:28px;font-weight:700;color:#fff}.cx-stat .l{color:#9ca3c0;font-size:12.5px;font-weight:500;margin-top:2px}
.cx-bar{height:10px;border-radius:999px;overflow:hidden;display:flex;background:rgba(255,255,255,.08);margin-top:10px}
.cx-table-wrap{background:rgba(13,15,34,.62);border:1px solid rgba(255,255,255,.09);border-radius:16px;overflow:hidden;backdrop-filter:blur(12px)}
.cx-table{width:100%;border-collapse:collapse;font-size:13.5px}
.cx-table td,.cx-table th{padding:10px 14px;text-align:left;border-bottom:1px solid rgba(255,255,255,.07)}
.cx-table th{color:#9ca3c0;font-size:11px;text-transform:uppercase;letter-spacing:.08em;background:rgba(255,255,255,.03)}
.cx-table tr:last-child td{border-bottom:none}
.cx-win{color:#5fd04a;font-weight:700}.cx-loss{color:#f87171;font-weight:700}.cx-draw{color:#cbd5f5;font-weight:700}
.cx-lb-me{background:rgba(95,208,74,.14)}
.cx-podium{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-bottom:16px}
.cx-pod{background:rgba(13,15,34,.68);border:1px solid rgba(255,255,255,.1);border-radius:16px;padding:16px;text-align:center;backdrop-filter:blur(12px)}
.cx-pod.first{border-color:rgba(250,204,21,.55);box-shadow:0 0 28px rgba(250,204,21,.16)}
.cx-lesson{display:flex;gap:18px;justify-content:center;align-items:flex-start;flex-wrap:wrap}
.cx-lbox{width:380px;max-width:100%;background:rgba(13,15,34,.68);border:1px solid rgba(255,255,255,.1);border-radius:16px;padding:20px;display:flex;flex-direction:column;gap:14px;backdrop-filter:blur(12px)}
.cx-lbox .t{font-size:15px;line-height:1.6;color:#e5e8fa}
.cx-prog{height:8px;background:rgba(255,255,255,.1);border-radius:999px;overflow:hidden}
.cx-prog>div{height:100%;background:linear-gradient(90deg,#5fd04a,#9ef08a);transition:width .3s}
.cx-quiz-opt{width:100%;text-align:left;padding:11px 14px;border-radius:12px;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.12);color:#eef1ff;font-size:14px;font-family:inherit;cursor:pointer;transition:all .14s}
.cx-quiz-opt:hover:not(:disabled){background:rgba(255,255,255,.1);border-color:rgba(255,255,255,.24)}
.cx-quiz-opt.ok{background:rgba(95,208,74,.2);border-color:#5fd04a;color:#bbf7d0}
.cx-quiz-opt.bad{background:rgba(239,68,68,.2);border-color:#f87171;color:#fecaca}
.cx-good{color:#9bf288;font-weight:700;font-size:14px}.cx-bad{color:#fca5a5;font-weight:700;font-size:14px}
.cx-talk{padding:10px 12px;border-bottom:1px solid rgba(255,255,255,.08);background:linear-gradient(135deg,rgba(95,208,74,.09),rgba(124,72,210,.12));display:flex;gap:10px;align-items:flex-start}
.cx-talk-bubble{flex:1;min-width:0;font-size:13px;line-height:1.45;color:#eef1ff}
.cx-talk-name{font-size:11px;font-weight:700;color:#8ef07a;text-transform:uppercase;letter-spacing:.06em;margin-bottom:2px;display:flex;align-items:center;justify-content:space-between}
.cx-creator{padding:20px;margin-bottom:18px;display:grid;grid-template-columns:150px 1fr;gap:18px;align-items:start}
.cx-textarea{background:rgba(8,10,22,.72);border:1px solid rgba(255,255,255,.14);color:#fff;border-radius:14px;padding:10px 14px;font-size:13.5px;font-family:inherit;width:100%;box-sizing:border-box;resize:vertical;min-height:68px;outline:none}
.cx-textarea:focus{border-color:#5fd04a}
@media (max-width:700px){.cx-creator{grid-template-columns:1fr}}
@media (max-width:900px){
.cx-root{--cxb:min(calc(100vw - 50px),calc(100vh - 420px))}
.cx-main{padding:10px 10px 90px}
.cx-panel{height:310px;width:calc(var(--cxb) + 34px)}
.cx-lbox{width:var(--cxb)}
}
`;

// ───────────────────────── Board ─────────────────────────

interface BoardProps {
  pos: Position;
  orientation: Color;
  playAs: Color | null;
  lastMove?: { from: number; to: number } | null;
  hint?: { from: number; to: number } | null;
  marks?: number[];
  pickMode?: boolean;
  picked?: number[];
  pickFeedback?: { ok: number[]; bad: number[] } | null;
  onPickToggle?: (sq: number) => void;
  autoQueen?: boolean;
  disabled?: boolean;
  onMove: (m: Move) => void;
}

function Board(p: BoardProps) {
  const legal = useMemo(() => legalMoves(p.pos), [p.pos]);
  const [sel, setSel] = useState<number | null>(null);
  const [promo, setPromo] = useState<{ from: number; to: number; color: Color } | null>(null);
  const [drag, setDrag] = useState<{ sq: number; x: number; y: number; sx: number; sy: number; moved: boolean; wasSel: boolean } | null>(null);
  const ref = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef(drag);
  dragRef.current = drag;

  useEffect(() => {
    setSel(null);
    setPromo(null);
    setDrag(null);
  }, [p.pos]);

  const canMove = !p.pickMode && !p.disabled && p.playAs !== null && p.playAs === p.pos.turn;
  const targets = useMemo(() => (sel == null ? [] : legal.filter((m) => m.from === sel)), [sel, legal]);
  const checkSq = inCheck(p.pos) ? kingSquare(p.pos.board, p.pos.turn) : -1;

  const tryMove = (from: number, to: number): boolean => {
    const c = legal.filter((m) => m.from === from && m.to === to);
    if (!c.length) return false;
    if (c[0].promo) {
      if (p.autoQueen) p.onMove(c.find((x) => x.promo === "q") || c[0]);
      else setPromo({ from, to, color: p.pos.turn });
      return true;
    }
    p.onMove(c[0]);
    return true;
  };

  const sqFromPoint = (x: number, y: number): number => {
    const el = ref.current;
    if (!el) return -1;
    const r = el.getBoundingClientRect();
    const col = Math.floor((x - r.left) / (r.width / 8));
    const row = Math.floor((y - r.top) / (r.height / 8));
    if (col < 0 || col > 7 || row < 0 || row > 7) return -1;
    return p.orientation === "w" ? row * 8 + col : 63 - (row * 8 + col);
  };

  const dragging = drag !== null;
  useEffect(() => {
    if (!dragging) return;
    const move = (e: PointerEvent) => {
      setDrag((d) =>
        d ? { ...d, x: e.clientX, y: e.clientY, moved: d.moved || Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 6 } : d,
      );
    };
    const up = (e: PointerEvent) => {
      const d = dragRef.current;
      setDrag(null);
      if (!d) return;
      if (d.moved) {
        const to = sqFromPoint(e.clientX, e.clientY);
        if (to >= 0 && to !== d.sq) {
          if (!tryMove(d.sq, to)) setSel(null);
        }
      } else if (d.wasSel) {
        setSel(null);
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, [dragging, legal, p.orientation, p.autoQueen, p.onMove]);

  const onDown = (e: PointerEvent, sq: number) => {
    if (p.pickMode && p.onPickToggle && !p.disabled) {
      p.onPickToggle(sq);
      return;
    }
    if (!canMove) return;
    if (promo) {
      setPromo(null);
      return;
    }
    const piece = p.pos.board[sq];
    if (sel != null && sel !== sq && targets.some((m) => m.to === sq)) {
      tryMove(sel, sq);
      return;
    }
    if (piece && piece[0] === p.pos.turn) {
      setSel(sq);
      setDrag({ sq, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, moved: false, wasSel: sel === sq });
    } else {
      setSel(null);
    }
  };

  const boardPx = ref.current ? ref.current.getBoundingClientRect().width : 600;
  const cells = [];
  for (let i = 0; i < 64; i++) {
    const sq = p.orientation === "w" ? i : 63 - i;
    const row = i >> 3;
    const col = i & 7;
    const r = sq >> 3;
    const f = sq & 7;
    const light = (r + f) % 2 === 0;
    const piece = p.pos.board[sq];
    const isTarget = targets.find((m) => m.to === sq);
    const last = p.lastMove && (p.lastMove.from === sq || p.lastMove.to === sq);
    const isHint = p.hint && (p.hint.from === sq || p.hint.to === sq);
    const dragHidden = drag && drag.moved && drag.sq === sq;
    const isPicked = p.picked && p.picked.includes(sq);
    const pickOk = p.pickFeedback && p.pickFeedback.ok.includes(sq);
    const pickBad = p.pickFeedback && p.pickFeedback.bad.includes(sq);
    cells.push(
      <div
        key={sq}
        class={`cx-sq ${light ? "cx-l" : "cx-d"}`}
        style={p.pickMode && !p.disabled ? { cursor: "pointer" } : undefined}
        onPointerDown={(e) => onDown(e as unknown as PointerEvent, sq)}
      >
        {last && <div class="cx-ov cx-last" />}
        {isHint && <div class="cx-ov cx-hintsq" />}
        {sel === sq && <div class="cx-ov cx-sel" />}
        {checkSq === sq && <div class="cx-ov cx-chk" />}
        {p.marks && p.marks.includes(sq) && <div class="cx-ov cx-mark" />}
        {isPicked && !pickOk && !pickBad && <div class="cx-ov cx-picked" />}
        {pickOk && <div class="cx-ov cx-pick-ok" />}
        {pickBad && <div class="cx-ov cx-pick-bad" />}
        {isTarget && <div class={`cx-ov ${piece || isTarget.ep ? "cx-ring" : "cx-dot"}`} />}
        {col === 0 && <span class="cx-coord r">{8 - r}</span>}
        {row === 7 && <span class="cx-coord f">{"abcdefgh"[f]}</span>}
        {piece && (
          <div
            class={`cx-piece ${piece[0]}${canMove && piece[0] === p.pos.turn ? " mine" : ""}`}
            style={dragHidden ? { opacity: 0.25 } : undefined}
          >
            {glyph(piece)}
          </div>
        )}
      </div>,
    );
  }

  return (
    <div class="cx-board" ref={ref}>
      {cells}
      {promo && (
        <div class="cx-promo" onClick={() => setPromo(null)}>
          <div class="cx-promo-card" onClick={(e) => e.stopPropagation()}>
            {["q", "r", "b", "n"].map((t) => (
              <button
                key={t}
                type="button"
                class="cx-promo-btn"
                onClick={() => {
                  const m = legal.find((x) => x.from === promo.from && x.to === promo.to && x.promo === t);
                  setPromo(null);
                  if (m) p.onMove(m);
                }}
              >
                {glyph(promo.color + t)}
              </button>
            ))}
          </div>
        </div>
      )}
      {drag && drag.moved && p.pos.board[drag.sq] && (
        <div
          class={`cx-ghost cx-piece ${p.pos.board[drag.sq][0]}`}
          style={{ left: drag.x + "px", top: drag.y + "px", fontSize: boardPx * 0.104 + "px" }}
        >
          {glyph(p.pos.board[drag.sq])}
        </div>
      )}
    </div>
  );
}

// ───────────────────────── Game (bot + online) ─────────────────────────

function materialInfo(board: string[]) {
  const start: Record<string, number> = { p: 8, n: 2, b: 2, r: 2, q: 1 };
  const cnt = {
    w: { p: 0, n: 0, b: 0, r: 0, q: 0 } as Record<string, number>,
    b: { p: 0, n: 0, b: 0, r: 0, q: 0 } as Record<string, number>,
  };
  let wv = 0;
  let bv = 0;
  for (const pc of board) {
    if (!pc || pc[1] === "k") continue;
    cnt[pc[0] as Color][pc[1]]++;
    if (pc[0] === "w") wv += PIECE_VAL[pc[1]];
    else bv += PIECE_VAL[pc[1]];
  }
  const capturedBy = (c: Color): string => {
    const enemy = opposite(c);
    let s = "";
    for (const t of ["q", "r", "b", "n", "p"]) {
      const missing = Math.max(0, start[t] - cnt[enemy][t]);
      for (let i = 0; i < missing; i++) s += glyph(enemy + t);
    }
    return s;
  };
  return { diff: wv - bv, capturedBy };
}

function fmtClock(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  if (s < 10) return s.toFixed(1);
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${String(sec).padStart(2, "0")}`;
}

function replayUpTo(moves: MoveRec[], count: number) {
  let pos = startPosition();
  const keys = [positionKey(pos)];
  const n = Math.max(0, Math.min(moves.length, count));
  for (let i = 0; i < n; i++) {
    pos = makeMove(pos, moves[i].m);
    keys.push(positionKey(pos));
  }
  const lastRec = n > 0 ? moves[n - 1] : null;
  return { pos, keys, last: lastRec ? { from: lastRec.m.from, to: lastRec.m.to } : null };
}

function toPGN(moves: MoveRec[], white: string, black: string, result: string): string {
  const hdr = `[Event "CookieChess"]\n[White "${white}"]\n[Black "${black}"]\n[Result "${result}"]\n\n`;
  const parts: string[] = [];
  for (let i = 0; i < moves.length; i += 2) {
    const n = i / 2 + 1;
    parts.push(moves[i + 1] ? `${n}. ${moves[i].san} ${moves[i + 1].san}` : `${n}. ${moves[i].san}`);
  }
  return hdr + parts.join(" ") + " " + result;
}

interface GameState {
  pos: Position;
  moves: MoveRec[];
  keys: string[];
  result: { winner: Color | "draw"; reason: string } | null;
  last: { from: number; to: number } | null;
}

function GameView({
  cfg,
  soundOn,
  evalBarOn,
  onToggleSound,
  onToggleEval,
  boardTheme,
  onChangeTheme,
  onExit,
}: {
  cfg: GameCfg;
  soundOn: boolean;
  evalBarOn: boolean;
  onToggleSound: () => void;
  onToggleEval: () => void;
  boardTheme: BoardThemeId;
  onChangeTheme: (t: BoardThemeId) => void;
  onExit: () => void;
}) {
  const online = cfg.mode === "online";
  const [baseMin, incSec] = (cfg.tc || "5+0").split("+").map((x) => parseInt(x, 10) || 0);
  const baseMs = baseMin * 60000;
  const incMs = incSec * 1000;

  const [g, setG] = useState<GameState>(() => {
    const pos = startPosition();
    return { pos, moves: [], keys: [positionKey(pos)], result: null, last: null };
  });
  const gRef = useRef(g);
  gRef.current = g;
  const [viewPly, setViewPly] = useState<number | null>(null);
  const [flipped, setFlipped] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [hint, setHint] = useState<{ from: number; to: number } | null>(null);
  const [delta, setDelta] = useState<number | null>(null);
  const [ratingSummary, setRatingSummary] = useState<RatingResult | null>(null);
  const cpLossesRef = useRef<number[]>([]);
  const [coinsWon, setCoinsWon] = useState<number>(0);
  const [clocks, setClocks] = useState({ w: baseMs, b: baseMs });
  const clocksRef = useRef(clocks);
  const [drawIncoming, setDrawIncoming] = useState(false);
  const [drawSent, setDrawSent] = useState(false);
  const [talkOn, setTalkOn] = useState(true);
  const [botLine, setBotLine] = useState<string>("");
  const [botTyping, setBotTyping] = useState(false);
  const lastTalkAtRef = useRef(0);
  const prevEvalBotRef = useRef(0);
  const recordedRef = useRef(false);
  const movesRef = useRef<HTMLDivElement | null>(null);
  const myColor = cfg.myColor;
  const orientation: Color = flipped ? opposite(myColor) : myColor;
  const oppName = online ? cfg.opp?.name || "Opponent" : cfg.bot?.name || "Bot";
  const oppRating = online ? cfg.opp?.rating || 800 : cfg.bot?.elo || 800;
  const oppRatingLabel = online ? String(oppRating) : cfg.bot?.displayElo || String(oppRating);
  const myRating = useMemo(() => loadStats().rating, []);

  const triggerBotTalk = useCallback(
    (event: string, lastMoveSan: string, evalBot: number, moveNum: number, force = false) => {
      if (cfg.mode !== "bot" || !cfg.bot || !talkOn) return;
      const now = Date.now();
      if (!force && now - lastTalkAtRef.current < 3200) return;
      lastTalkAtRef.current = now;
      const fallback = pickQuip(cfg.bot, event);
      if (fallback) setBotLine(fallback);
      setBotTyping(true);
      void post("/api/chess/bot-talk", {
        botName: cfg.bot.name,
        personality: cfg.bot.personality,
        event,
        lastMove: lastMoveSan,
        evalBot,
        moveNum,
        playerName: myName(),
        fallback,
      })
        .then((r) => (r && r.ok ? r.json().catch(() => null) : null))
        .then((d) => {
          if (d?.line) setBotLine(String(d.line));
        })
        .finally(() => setBotTyping(false));
    },
    [cfg.mode, cfg.bot, talkOn],
  );

  // Opening trash-talk when starting a bot match
  useEffect(() => {
    if (cfg.mode === "bot" && cfg.bot) {
      triggerBotTalk("start", "", 0, 0, true);
    }
  }, [cfg.key]);

  const sendSignal = useCallback(
    (kind: string, data?: Record<string, unknown>) => {
      if (!online || !cfg.opp) return;
      void post("/api/chess/signal", {
        kind,
        gameId: cfg.gameId,
        toClientId: cfg.opp.clientId,
        data: data || {},
      });
    },
    [online, cfg.opp, cfg.gameId],
  );

  const finish = useCallback(
    (winner: Color | "draw", reason: string) => {
      const cur = gRef.current;
      if (!cur.result) {
        const next = { ...cur, result: { winner, reason } };
        gRef.current = next;
        setG(next);
      }
      if (recordedRef.current) return;
      recordedRef.current = true;
      setThinking(false);
      playSfx("over", soundOn);
      const result: GameRec["result"] = winner === "draw" ? "draw" : winner === myColor ? "win" : "loss";
      if (gRef.current.moves.length >= 2 || result !== "draw") {
        const rr = recordGame(
          {
            ts: Date.now(),
            mode: cfg.mode,
            opp: oppName,
            oppElo: oppRating,
            result,
            color: myColor,
            moves: gRef.current.moves.length,
            reason,
          },
          cpLossesRef.current,
        );
        setDelta(rr.delta);
        setRatingSummary(rr);
        submitArenaScore(cfg.mode, result);
        bumpWeekly({
          wins: result === "win" ? 1 : 0,
          beat1300: result === "win" && cfg.mode === "bot" && oppRating >= 1300 ? 1 : 0,
          onlineGames: cfg.mode === "online" ? 1 : 0,
          checkmates: result === "win" && reason === "checkmate" ? 1 : 0,
        });

        // Cross-site Cookie Coins rewards + virtual wager payout
        const wager = cfg.mode === "online" ? Math.max(0, cfg.wager || 0) : 0;
        let reward = 0;
        if (result === "win") {
          reward = cfg.mode === "online" ? 45 + wager * 2 : Math.min(60, Math.max(15, Math.round(oppRating / 40)));
        } else if (result === "draw") {
          reward = 10 + wager;
        }
        if (reward > 0) {
          addCookieCoins(reward, `CookieChess ${result} vs ${oppName}`);
          setCoinsWon(reward);
        }
      }
    },
    [cfg.mode, cfg.wager, myColor, oppName, oppRating, soundOn],
  );

  const applyMove = useCallback(
    (m: Move) => {
      const cur = gRef.current;
      if (cur.result) return;
      const mover = cur.pos.turn;
      const beforeCpW = mover === myColor ? evalWhiteCp(cur.pos) : 0;
      const isCap = Boolean(cur.pos.board[m.to] || m.ep);
      const san = moveToSAN(cur.pos, m);
      const np = makeMove(cur.pos, m);
      if (mover === myColor) {
        const afterCpW = evalWhiteCp(np);
        const beforeMe = myColor === "w" ? beforeCpW : -beforeCpW;
        const afterMe = myColor === "w" ? afterCpW : -afterCpW;
        cpLossesRef.current.push(Math.max(0, beforeMe - afterMe));
      }
      const keys = [...cur.keys, positionKey(np)];
      const st = getStatus(np, keys);
      const next: GameState = {
        pos: np,
        moves: [...cur.moves, { m, san }],
        keys,
        result: null,
        last: { from: m.from, to: m.to },
      };
      gRef.current = next;
      setG(next);
      setViewPly(null);
      setHint(null);
      if (st.over) {
        finish(st.result as Color | "draw", st.reason || "");
        if (cfg.mode === "bot") {
          const ev = st.result === "draw" ? "draw" : st.result === myColor ? "bot_loss" : "bot_win";
          triggerBotTalk(ev, san, 0, next.moves.length, true);
        }
      } else {
        const chk = inCheck(np);
        if (chk) playSfx("check", soundOn);
        else playSfx(isCap ? "cap" : "move", soundOn);

        // One-way Cookie AI bot reaction based on what just happened!
        if (cfg.mode === "bot" && cfg.bot) {
          const cpW = evalWhiteCp(np);
          const evalBot = myColor === "w" ? -cpW : cpW;
          const swingForBot = evalBot - prevEvalBotRef.current;
          prevEvalBotRef.current = evalBot;
          const playerMoved = mover === myColor;
          if (playerMoved) {
            if (swingForBot >= 190) {
              triggerBotTalk("player_blunder", san, evalBot, next.moves.length, true);
            } else if (chk) {
              triggerBotTalk("bot_checked", san, evalBot, next.moves.length);
            } else if (evalBot <= -260 && (swingForBot <= -110 || next.moves.length % 4 === 0)) {
              triggerBotTalk("bot_scared", san, evalBot, next.moves.length);
            }
          } else {
            if (chk) {
              triggerBotTalk("bot_check", san, evalBot, next.moves.length);
            } else if (isCap && evalBot >= 100) {
              triggerBotTalk("bot_capture", san, evalBot, next.moves.length);
            } else if (next.moves.length % 6 === 0) {
              triggerBotTalk(evalBot <= -220 ? "bot_scared" : "move", san, evalBot, next.moves.length);
            }
          }
        }
      }
      if (online && cur.moves.length >= 2) {
        const c = { ...clocksRef.current, [mover]: clocksRef.current[mover] + incMs };
        clocksRef.current = c;
        setClocks(c);
      }
    },
    [online, incMs, finish, soundOn],
  );

  const onPlayerMove = useCallback(
    (m: Move) => {
      const cur = gRef.current;
      if (cur.result || cur.pos.turn !== myColor || viewPly !== null) return;
      applyMove(m);
      if (online) {
        sendSignal("move", { from: m.from, to: m.to, promo: m.promo, clocks: clocksRef.current });
      }
    },
    [applyMove, online, myColor, sendSignal, viewPly],
  );

  // Bot replies
  useEffect(() => {
    if (cfg.mode !== "bot" || g.result || g.pos.turn === myColor || !cfg.bot) return;
    setThinking(true);
    const id = window.setTimeout(() => {
      const cur = gRef.current;
      if (cur.result || cur.pos.turn === myColor) {
        setThinking(false);
        return;
      }
      const m = chooseBotMove(cur.pos, cfg.bot as BotLevel);
      setThinking(false);
      if (m) applyMove(m);
    }, 320 + Math.random() * 420);
    return () => {
      window.clearTimeout(id);
      setThinking(false);
    };
  }, [g.pos, g.result]);

  // Online events
  useEffect(() => {
    if (!online) return;
    const handler = (e: Event) => {
      const msg = (e as CustomEvent).detail;
      if (!msg || msg.type !== "chess-event" || msg.toClientId !== getClientId()) return;
      const d = msg.data || {};
      if (d.gameId !== cfg.gameId) return;
      const ev = msg.event as string;
      const cur = gRef.current;
      if (ev === "move") {
        if (cur.result || cur.pos.turn === myColor) return;
        const m = legalMoves(cur.pos).find((x) => x.from === d.from && x.to === d.to && (x.promo || undefined) === (d.promo || undefined));
        if (!m) return;
        const oc = opposite(myColor);
        if (d.clocks && typeof d.clocks[oc] === "number") {
          const c = { ...clocksRef.current, [oc]: Math.max(0, d.clocks[oc]) };
          clocksRef.current = c;
          setClocks(c);
        }
        applyMove(m);
      } else if (ev === "resign") {
        finish(myColor, "resignation");
      } else if (ev === "flag") {
        finish(myColor, "timeout");
      } else if (ev === "draw-offer") {
        setDrawIncoming(true);
      } else if (ev === "draw-accept") {
        finish("draw", "agreement");
      } else if (ev === "draw-decline") {
        setDrawSent(false);
        toast("info", "draw offer declined");
      }
    };
    window.addEventListener("sunshine-chess-event", handler);
    return () => window.removeEventListener("sunshine-chess-event", handler);
  }, [online, cfg.gameId, myColor, applyMove, finish]);

  // Clocks
  useEffect(() => {
    if (!online || g.result) return;
    let last = Date.now();
    const id = window.setInterval(() => {
      const now = Date.now();
      const dt = now - last;
      last = now;
      const cur = gRef.current;
      if (cur.result || cur.moves.length < 2) return;
      const t = cur.pos.turn;
      const c = { ...clocksRef.current, [t]: Math.max(0, clocksRef.current[t] - dt) };
      clocksRef.current = c;
      setClocks(c);
      if (c[t] <= 0) {
        if (t === myColor) {
          sendSignal("flag");
          finish(opposite(t), "timeout");
        } else {
          window.setTimeout(() => {
            if (!gRef.current.result && clocksRef.current[t] <= 0) finish(myColor, "timeout");
          }, 2500);
        }
      }
    }, 200);
    return () => window.clearInterval(id);
  }, [online, g.result]);

  useEffect(() => {
    const el = movesRef.current;
    if (el && viewPly === null) el.scrollTop = el.scrollHeight;
  }, [g.moves.length, viewPly]);

  const activeView = useMemo(() => {
    if (viewPly === null || viewPly >= g.moves.length) {
      return { pos: g.pos, last: g.last, ply: g.moves.length, live: true };
    }
    const r = replayUpTo(g.moves, viewPly);
    return { pos: r.pos, last: r.last, ply: viewPly, live: false };
  }, [g.pos, g.last, g.moves, viewPly]);

  const showEvalBar = (!online || Boolean(g.result)) && evalBarOn;
  const evalCp = useMemo(() => (showEvalBar ? evalWhiteCp(activeView.pos) : 0), [showEvalBar, activeView.pos]);
  const whitePct = useMemo(() => {
    if (Math.abs(evalCp) >= 9000) return evalCp > 0 ? 100 : 0;
    const pct = 50 + 50 * (2 / (1 + Math.exp(-0.004 * evalCp)) - 1);
    return Math.max(4, Math.min(96, Math.round(pct)));
  }, [evalCp]);
  const evalText = Math.abs(evalCp) >= 9000 ? "M" : (evalCp >= 0 ? "+" : "") + (evalCp / 100).toFixed(1);

  const resign = () => {
    if (g.result) return;
    if (!window.confirm("Resign this game?")) return;
    if (online) sendSignal("resign");
    finish(opposite(myColor), "resignation");
  };

  const offerDraw = () => {
    if (g.result || drawSent) return;
    setDrawSent(true);
    sendSignal("draw-offer");
    toast("info", "draw offer sent");
  };

  const takeback = () => {
    const cur = gRef.current;
    if (cfg.mode !== "bot" || cur.result || cur.moves.length === 0) return;
    const drop = cur.pos.turn === myColor ? 2 : 1;
    const moves = cur.moves.slice(0, Math.max(0, cur.moves.length - drop));
    const r = replayUpTo(moves, moves.length);
    const next: GameState = { pos: r.pos, moves, keys: r.keys, result: null, last: r.last };
    gRef.current = next;
    setG(next);
    setViewPly(null);
    setHint(null);
  };

  const showHint = () => {
    const cur = gRef.current;
    if (cur.result || cur.pos.turn !== myColor || !activeView.live) return;
    window.setTimeout(() => {
      const m = findHint(cur.pos);
      if (m) setHint({ from: m.from, to: m.to });
    }, 30);
  };

  const copyPgn = () => {
    const w = myColor === "w" ? myName() : oppName;
    const b = myColor === "b" ? myName() : oppName;
    const res = !g.result ? "*" : g.result.winner === "draw" ? "1/2-1/2" : g.result.winner === "w" ? "1-0" : "0-1";
    navigator.clipboard?.writeText(toPGN(g.moves, w, b, res)).then(() => toast("success", "PGN copied!")).catch(() => {});
  };

  const leave = () => {
    if (!g.result && g.moves.length > 0) {
      if (!window.confirm(online ? "Leaving now counts as a resignation. Leave?" : "Abandon this game?")) return;
      if (online) {
        sendSignal("resign");
        finish(opposite(myColor), "resignation");
      }
    }
    onExit();
  };

  const mat = useMemo(() => materialInfo(activeView.pos.board), [activeView.pos]);
  const topColor = opposite(orientation);
  const botColor = orientation;
  const playerBar = (c: Color) => {
    const isMe = c === myColor;
    const name = isMe ? myName() : oppName;
    const ratingLbl = isMe ? String(myRating) : oppRatingLabel;
    const lead = c === "w" ? mat.diff : -mat.diff;
    const active = !g.result && g.pos.turn === c && (!online || g.moves.length >= 2);
    return (
      <div class="cx-pbar">
        {isMe ? (
          <div class="cx-av">🙂</div>
        ) : online ? (
          <div class="cx-av">👤</div>
        ) : (
          <BotAvatar bot={cfg.bot} size={36} />
        )}
        <div>
          <div class="cx-pname">
            {name} <span class="cx-prat">({ratingLbl})</span>
          </div>
          <div class="cx-cap">
            {mat.capturedBy(c)}
            {lead > 0 ? ` +${lead}` : ""}
          </div>
        </div>
        {online && (
          <div class={`cx-clock${active ? " on" : ""}${clocks[c] < 20000 ? " low" : ""}`}>{fmtClock(clocks[c])}</div>
        )}
      </div>
    );
  };

  const pairs: { n: number; w: string; b?: string; wi: number; bi?: number }[] = [];
  for (let i = 0; i < g.moves.length; i += 2) {
    pairs.push({ n: i / 2 + 1, w: g.moves[i].san, b: g.moves[i + 1]?.san, wi: i + 1, bi: g.moves[i + 1] ? i + 2 : undefined });
  }

  let status = "";
  if (!activeView.live) status = `Reviewing move ${activeView.ply}/${g.moves.length}`;
  else if (g.result) status = "Game over";
  else if (cfg.mode === "bot" && thinking) status = `${oppName} is thinking…`;
  else if (g.pos.turn === myColor) status = inCheck(g.pos) ? "Your move — you're in check!" : "Your move";
  else status = online ? `Waiting for ${oppName}…` : `${oppName} to move`;

  const winText = !g.result
    ? ""
    : g.result.winner === "draw"
      ? "Draw"
      : g.result.winner === myColor
        ? "You won! 🎉"
        : `${oppName} won`;

  const evalHeightPct = orientation === "w" ? whitePct : 100 - whitePct;

  return (
    <div class="cx-game">
      <div class="cx-boardrow">
        {showEvalBar && (
          <div class="cx-eval" title={`Position evaluation: ${evalText}`}>
            <div
              class="cx-eval-fill"
              style={{
                height: `${evalHeightPct}%`,
                background: orientation === "w" ? "linear-gradient(180deg,#f6f8ff,#d8e0f5)" : "#1a1c28",
              }}
            />
            <span
              class="cx-eval-lbl"
              style={evalCp >= 0 ? { bottom: 3, color: orientation === "w" ? "#101222" : "#eef1ff" } : { top: 3, color: "#eef1ff" }}
            >
              {evalText}
            </span>
          </div>
        )}
        <div class="cx-boardcol">
          {playerBar(topColor)}
          <Board
            pos={activeView.pos}
            orientation={orientation}
            playAs={g.result || !activeView.live ? null : myColor}
            lastMove={activeView.last}
            hint={activeView.live ? hint : null}
            onMove={onPlayerMove}
          />
          {playerBar(botColor)}
        </div>
      </div>

      <div class="cx-panel">
        <div class="cx-phead">
          <span>{cfg.mode === "bot" ? `${cfg.bot?.name}` : `⚔️ vs ${oppName}`}</span>
          {online && <span class="cx-pill g">{cfg.tc?.replace("+", " | ")}</span>}
          {cfg.mode === "bot" && <span class="cx-pill g">{oppRatingLabel} Elo</span>}
          <div style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
            {cfg.mode === "bot" && (
              <button
                type="button"
                class="cx-btn sec sm"
                title={talkOn ? "Mute bot chatter" : "Unmute bot chatter"}
                onClick={() => setTalkOn((v) => !v)}
              >
                <i class={`fa-solid ${talkOn ? "fa-comment-dots" : "fa-comment-slash"}`} style={talkOn ? { color: "#5fd04a" } : undefined} />
              </button>
            )}
            <button type="button" class="cx-btn sec sm" title="Toggle sounds" onClick={onToggleSound}>
              <i class={`fa-solid ${soundOn ? "fa-volume-high" : "fa-volume-xmark"}`} />
            </button>
            {(!online || g.result) && (
              <button type="button" class="cx-btn sec sm" title="Toggle eval bar" onClick={onToggleEval}>
                <i class="fa-solid fa-sliders" style={evalBarOn ? { color: "#5fd04a" } : undefined} />
              </button>
            )}
            <button type="button" class="cx-btn sec sm" onClick={leave}>
              ← back
            </button>
          </div>
        </div>

        {cfg.mode === "bot" && cfg.bot && talkOn && (
          <div class="cx-talk">
            <BotAvatar bot={cfg.bot} size={38} />
            <div class="cx-talk-bubble">
              <div class="cx-talk-name">
                <span>{cfg.bot.name}</span>
                {botTyping && <span style={{ color: "#9ca3c0", fontWeight: 500 }}>typing…</span>}
              </div>
              <div>{botLine || "Your move."}</div>
            </div>
          </div>
        )}

        <div class="cx-scrubber">
          <button type="button" disabled={activeView.ply === 0} title="Start" onClick={() => setViewPly(0)}>|◀</button>
          <button type="button" disabled={activeView.ply === 0} title="Previous move" onClick={() => setViewPly(Math.max(0, activeView.ply - 1))}>◀</button>
          <button type="button" disabled={activeView.live} title="Next move" onClick={() => setViewPly(activeView.ply + 1 >= g.moves.length ? null : activeView.ply + 1)}>▶</button>
          <button type="button" disabled={activeView.live} title="Live position" onClick={() => setViewPly(null)}>▶|</button>
          <button type="button" disabled={g.moves.length === 0} title="Copy PGN" onClick={copyPgn}>PGN</button>
        </div>

        <div class="cx-moves" ref={movesRef}>
          {pairs.length === 0 && <div style={{ color: "#9ca3c0", padding: "12px 6px", fontWeight: 400 }}>Make the first move to begin!</div>}
          {pairs.map((pr) => (
            <div class="cx-mrow" key={pr.n}>
              <span class="cx-mn">{pr.n}.</span>
              <button
                type="button"
                class={`cx-mv${activeView.ply === pr.wi ? " cur" : ""}`}
                onClick={() => setViewPly(pr.wi === g.moves.length ? null : pr.wi)}
              >
                {pr.w}
              </button>
              {pr.b && pr.bi ? (
                <button
                  type="button"
                  class={`cx-mv${activeView.ply === pr.bi ? " cur" : ""}`}
                  onClick={() => setViewPly(pr.bi === g.moves.length ? null : pr.bi!)}
                >
                  {pr.b}
                </button>
              ) : (
                <span />
              )}
            </div>
          ))}
        </div>

        {drawIncoming && !g.result && (
          <div class="cx-banner" style={{ margin: 8 }}>
            <span style={{ fontSize: 13 }}>{oppName} offers a draw</span>
            <button
              type="button"
              class="cx-btn sm"
              onClick={() => {
                setDrawIncoming(false);
                sendSignal("draw-accept");
                finish("draw", "agreement");
              }}
            >
              accept
            </button>
            <button
              type="button"
              class="cx-btn sec sm"
              onClick={() => {
                setDrawIncoming(false);
                sendSignal("draw-decline");
              }}
            >
              decline
            </button>
          </div>
        )}

        {g.result ? (
          <div class="cx-over">
            <h3>{winText}</h3>
            <div style={{ color: "#9ca3c0", fontSize: 13, marginBottom: ratingSummary ? 6 : 12 }}>
              {g.result.winner === "draw" ? "Draw" : `${g.result.winner === "w" ? "White" : "Black"} wins`} by {g.result.reason}
              {delta !== null && (
                <span class={delta >= 0 ? "cx-good" : "cx-bad"}> · {delta >= 0 ? "+" : ""}{delta} elo</span>
              )}
              {coinsWon > 0 && (
                <span class="cx-good"> · +{coinsWon} 🪙</span>
              )}
            </div>
            {ratingSummary && (
              <div style={{ color: "#cbd5f5", fontSize: 12, marginBottom: 12, display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap" }}>
                <span class="cx-pill g">{ratingSummary.accuracy.toFixed(1)}% accuracy</span>
                <span class="cx-pill">Perf {ratingSummary.perfRating}</span>
                <span class="cx-pill" style={{ color: ratingSummary.tier.color }}>{ratingSummary.tier.title}</span>
                {ratingSummary.note && <span class="cx-pill p">{ratingSummary.note}</span>}
              </div>
            )}
            <div class="cx-row" style={{ justifyContent: "center" }}>
              <button type="button" class="cx-btn sm" onClick={onExit}>
                {online ? "new match" : "new bot"}
              </button>
              {cfg.mode === "bot" && (
                <button
                  type="button"
                  class="cx-btn sec sm"
                  onClick={() => {
                    onExit();
                    window.setTimeout(
                      () =>
                        window.dispatchEvent(
                          new CustomEvent("sunshine:chess-rematch", { detail: { bot: cfg.bot, color: opposite(myColor) } }),
                        ),
                      30,
                    );
                  }}
                >
                  rematch (swap)
                </button>
              )}
            </div>
          </div>
        ) : (
          <>
            <div class="cx-status">
              <span>{status}</span>
              {!activeView.live && (
                <button type="button" class="cx-btn sm" style={{ padding: "4px 10px", fontSize: 11.5 }} onClick={() => setViewPly(null)}>
                  live
                </button>
              )}
            </div>
            <div class="cx-pfoot">
              <button type="button" class="cx-btn sec sm" title="Flip board" onClick={() => setFlipped((f) => !f)}>
                <i class="fa-solid fa-repeat" /> flip
              </button>
              {cfg.mode === "bot" && (
                <>
                  <button type="button" class="cx-btn sec sm" onClick={showHint} disabled={!activeView.live}>
                    <i class="fa-solid fa-lightbulb" /> hint
                  </button>
                  <button type="button" class="cx-btn sec sm" onClick={takeback} disabled={g.moves.length === 0}>
                    <i class="fa-solid fa-rotate-left" /> undo
                  </button>
                </>
              )}
              {online && (
                <button type="button" class="cx-btn sec sm" onClick={offerDraw} disabled={drawSent || g.moves.length < 2}>
                  ½ draw
                </button>
              )}
              <button type="button" class="cx-btn red sm" onClick={resign}>
                <i class="fa-solid fa-flag" /> resign
              </button>
              <select
                value={boardTheme}
                aria-label="Board theme"
                onChange={(e) => onChangeTheme((e.currentTarget as HTMLSelectElement).value as BoardThemeId)}
                style={{
                  marginLeft: "auto",
                  background: "rgba(255,255,255,.07)",
                  color: "#eef1ff",
                  border: "1px solid rgba(255,255,255,.12)",
                  borderRadius: "999px",
                  padding: "5px 10px",
                  fontSize: "12px",
                  fontFamily: "inherit",
                  cursor: "pointer",
                }}
              >
                {(Object.keys(BOARD_THEMES) as BoardThemeId[]).map((id) => (
                  <option key={id} value={id} style={{ background: "#0d0f22" }}>
                    {BOARD_THEMES[id].name}
                  </option>
                ))}
              </select>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ───────────────────────── Play Bots ─────────────────────────

function BotsView({ onStart }: { onStart: (bot: BotLevel, color: Color) => void }) {
  const [customBots, setCustomBots] = useState<BotLevel[]>(() => loadCustomBots());
  const allBots = useMemo(() => [...BOT_LEVELS, ...customBots], [customBots]);
  const [sel, setSel] = useState<BotLevel>(() => BOT_LEVELS.find((b) => b.id === "gotham") || BOT_LEVELS[0]);
  const [color, setColor] = useState<"w" | "b" | "r">("w");
  const [filter, setFilter] = useState<"all" | "icon" | "persona" | "cookie" | "custom">("all");
  const [creating, setCreating] = useState(false);

  // Custom bot builder state
  const [cName, setCName] = useState("");
  const [cElo, setCElo] = useState(1200);
  const [cEmoji, setCEmoji] = useState("🤖");
  const [cAvatar, setCAvatar] = useState<string>("");
  const [cPreset, setCPreset] = useState(PERSONALITY_PRESETS[0].id);
  const [cPersonality, setCPersonality] = useState(PERSONALITY_PRESETS[0].prompt);
  const [cBlurb, setCBlurb] = useState("");

  const stats = useMemo(() => loadStats(), []);

  useEffect(() => {
    const h = (e: Event) => {
      const d = (e as CustomEvent).detail as { bot: BotLevel; color: Color };
      if (d?.bot) onStart(d.bot, d.color);
    };
    window.addEventListener("sunshine:chess-rematch", h);
    return () => window.removeEventListener("sunshine:chess-rematch", h);
  }, [onStart]);

  const botRec = (name: string) => {
    let w = 0;
    let l = 0;
    for (const g of stats.games) {
      if (g.mode === "bot" && g.opp === name) {
        if (g.result === "win") w++;
        else if (g.result === "loss") l++;
      }
    }
    return { w, l };
  };

  const eloTierName = (e: number) =>
    e < 600 ? "Beginner" : e < 1000 ? "Casual" : e < 1400 ? "Club" : e < 1800 ? "Expert" : e < 2200 ? "Master" : "Grandmaster";

  const onPickImage = async (ev: Event) => {
    const input = ev.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await compressAvatarFile(file);
      setCAvatar(dataUrl);
    } catch {
      toast("error", "couldn't load that image");
    }
  };

  const saveNewBot = () => {
    const cleanName = cName.trim().slice(0, 28);
    if (!cleanName) {
      toast("error", "give your bot a name first!");
      return;
    }
    const presetObj = PERSONALITY_PRESETS.find((p) => p.id === cPreset);
    const newBot: BotLevel = {
      id: "custom_" + Date.now().toString(36),
      name: cleanName,
      elo: cElo,
      category: "custom",
      emoji: cEmoji || "🤖",
      avatar: cAvatar || undefined,
      accent: "#5fd04a",
      blurb: cBlurb.trim().slice(0, 90) || `${presetObj?.label || "Custom"} · ${cElo} Elo`,
      personality: cPersonality.trim().slice(0, 320) || presetObj?.prompt || "Witty chess opponent",
      ...engineParamsForElo(cElo),
    };
    const next = [newBot, ...customBots];
    saveCustomBots(next);
    setCustomBots(next);
    setSel(newBot);
    setCreating(false);
    setFilter("all");
    setCName("");
    setCBlurb("");
    setCAvatar("");
    toast("success", `created custom bot: ${newBot.name}`);
  };

  const deleteCustomBot = (id: string, ev: Event) => {
    ev.stopPropagation();
    const next = customBots.filter((b) => b.id !== id);
    saveCustomBots(next);
    setCustomBots(next);
    if (sel.id === id) setSel(BOT_LEVELS[0]);
  };

  const sections: { key: "icon" | "persona" | "cookie" | "custom"; label: string; bots: BotLevel[] }[] = [
    { key: "icon", label: "Chess Legends & Icons", bots: BOT_LEVELS.filter((b) => b.category === "icon") },
    { key: "persona", label: "Personas", bots: BOT_LEVELS.filter((b) => b.category === "persona") },
    { key: "custom", label: "Your Custom Bots", bots: customBots },
    { key: "cookie", label: "Cookie Originals", bots: BOT_LEVELS.filter((b) => b.category === "cookie") },
  ].filter((sec) => (filter === "all" ? sec.bots.length > 0 : sec.key === filter));

  const beatenCount = allBots.filter((b) => botRec(b.name).w > 0).length;

  return (
    <div class="cx-wrap">
      <div class="cx-pagehead" style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h1 class="cx-h1">play <b>bots</b></h1>
          <p class="cx-sub">
            Battle chess legends, cookie bots, or create your own AI personality · <b>{beatenCount}/{allBots.length}</b> beaten.
          </p>
        </div>
        <button type="button" class="cx-btn sm" onClick={() => setCreating((v) => !v)}>
          <i class={`fa-solid ${creating ? "fa-xmark" : "fa-plus"}`} /> {creating ? "Close Builder" : "Create Custom Bot"}
        </button>
      </div>

      {creating && (
        <div class="cx-glass cx-creator">
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
            <BotAvatar
              bot={{
                id: "preview",
                name: cName || "Preview",
                elo: cElo,
                emoji: cEmoji,
                avatar: cAvatar || undefined,
                blurb: "",
                personality: "",
                depth: 1,
                timeMs: 0,
                noise: 0,
                blunder: 0,
              }}
              size={112}
            />
            <label class="cx-btn sec sm" style={{ cursor: "pointer" }}>
              <i class="fa-solid fa-upload" /> Upload Photo
              <input type="file" accept="image/*" style={{ display: "none" }} onChange={onPickImage} />
            </label>
            {cAvatar && (
              <button type="button" class="cx-btn sec sm" onClick={() => setCAvatar("")}>
                remove photo
              </button>
            )}
            <div style={{ display: "flex", gap: 4, flexWrap: "wrap", justifyContent: "center" }}>
              {["🤖", "😈", "🧙", "🐱", "👾", "🔥", "👑", "💀"].map((em) => (
                <button
                  key={em}
                  type="button"
                  onClick={() => { setCEmoji(em); setCAvatar(""); }}
                  style={{
                    background: cEmoji === em && !cAvatar ? "rgba(95,208,74,.25)" : "rgba(255,255,255,.06)",
                    border: "1px solid rgba(255,255,255,.12)",
                    borderRadius: 8,
                    padding: "4px 6px",
                    cursor: "pointer",
                    fontSize: 16,
                  }}
                >
                  {em}
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <b style={{ fontSize: 18 }}>Build a Custom Bot</b>
            <div class="cx-row">
              <input
                class="cx-input"
                style={{ flex: 1 }}
                placeholder="Bot name (e.g. Evil Steve)"
                value={cName}
                onInput={(e) => setCName((e.currentTarget as HTMLInputElement).value)}
              />
              <input
                class="cx-input"
                style={{ flex: 1 }}
                placeholder="Short bio (optional)"
                value={cBlurb}
                onInput={(e) => setCBlurb((e.currentTarget as HTMLInputElement).value)}
              />
            </div>

            <div>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, marginBottom: 4 }}>
                <span>Strength (Elo)</span>
                <b style={{ color: "#5fd04a" }}>{cElo} Elo · {eloTierName(cElo)}</b>
              </div>
              <input
                type="range"
                min="200"
                max="2500"
                step="50"
                value={cElo}
                style={{ width: "100%", accentColor: "#5fd04a" }}
                onInput={(e) => setCElo(parseInt((e.currentTarget as HTMLInputElement).value, 10))}
              />
            </div>

            <div>
              <div style={{ fontSize: 13, marginBottom: 6, color: "#cbd5f5" }}>Personality Preset (Cookie AI trash-talk style):</div>
              <div class="cx-row" style={{ gap: 6, marginBottom: 8 }}>
                {PERSONALITY_PRESETS.map((pr) => (
                  <button
                    key={pr.id}
                    type="button"
                    class={`cx-btn sm ${cPreset === pr.id ? "" : "sec"}`}
                    onClick={() => {
                      setCPreset(pr.id);
                      setCPersonality(pr.prompt);
                    }}
                  >
                    {pr.label}
                  </button>
                ))}
              </div>
              <textarea
                class="cx-textarea"
                placeholder="Describe how your bot talks, roasts, or panics during the game…"
                value={cPersonality}
                onInput={(e) => setCPersonality((e.currentTarget as HTMLTextAreaElement).value)}
              />
            </div>

            <div class="cx-row">
              <button type="button" class="cx-btn sm" onClick={saveNewBot}>
                <i class="fa-solid fa-check" /> Save Bot
              </button>
              <button type="button" class="cx-btn sec sm" onClick={() => setCreating(false)}>
                cancel
              </button>
            </div>
          </div>
        </div>
      )}

      <div class="cx-banner" style={{ justifyContent: "space-between" }}>
        <div class="cx-row" style={{ gap: 14 }}>
          <BotAvatar bot={sel} size={52} />
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <b style={{ fontSize: 18 }}>{sel.name}</b>
              <span class="cx-pill g">{sel.displayElo || sel.elo} Elo</span>
              <span class="cx-pill p"><i class="fa-solid fa-comment-dots" /> Cookie AI voice</span>
            </div>
            <div style={{ color: "#9ca3c0", fontSize: 13, marginTop: 2 }}>{sel.blurb}</div>
          </div>
        </div>
        <div class="cx-row">
          {(
            [
              ["w", "♔ White"],
              ["r", "🎲 Random"],
              ["b", "♚ Black"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              class={`cx-btn sm ${color === id ? "" : "sec"}`}
              onClick={() => setColor(id)}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            class="cx-btn"
            onClick={() => onStart(sel, color === "r" ? (Math.random() < 0.5 ? "w" : "b") : color)}
          >
            <i class="fa-solid fa-play" /> Start Match
          </button>
        </div>
      </div>

      <div class="cx-row" style={{ marginBottom: 6 }}>
        {(
          [
            ["all", "All Bots"],
            ["icon", "Legends & Icons"],
            ["persona", "Personas"],
            ["custom", `Custom (${customBots.length})`],
            ["cookie", "Cookie Originals"],
          ] as const
        ).map(([id, label]) => (
          <button key={id} type="button" class={`cx-btn sm ${filter === id ? "" : "sec"}`} onClick={() => setFilter(id)}>
            {label}
          </button>
        ))}
      </div>

      {filter === "custom" && customBots.length === 0 ? (
        <div class="cx-glass" style={{ padding: 24, textAlign: "center", color: "#9ca3c0", marginTop: 12 }}>
          No custom bots yet — click <b>Create Custom Bot</b> above to upload a picture, pick an Elo, and design their personality!
        </div>
      ) : (
        sections.map((sec) => (
          <div key={sec.key}>
            <div class="cx-sec">{sec.label}</div>
            <div class="cx-grid">
              {sec.bots.map((b) => {
                const rec = botRec(b.name);
                return (
                  <button
                    key={b.id}
                    type="button"
                    class={`cx-card${sel.id === b.id ? " on" : ""}`}
                    onClick={() => setSel(b)}
                  >
                    <div class="cx-card-top">
                      <BotAvatar bot={b} size={48} />
                      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                        {rec.w > 0 && <span class="cx-pill g">✓</span>}
                        <span class="cx-pill" style={b.id === "mittens" ? { borderColor: "rgba(239,68,68,.5)", color: "#fca5a5" } : undefined}>
                          {b.displayElo || b.elo}
                        </span>
                        {b.category === "custom" && (
                          <span
                            role="button"
                            title="Delete custom bot"
                            onClick={(ev) => deleteCustomBot(b.id, ev)}
                            style={{ color: "#f87171", padding: "2px 6px", fontSize: 13 }}
                          >
                            <i class="fa-solid fa-trash" />
                          </span>
                        )}
                      </div>
                    </div>
                    <b>{b.name}</b>
                    <p>{b.blurb}</p>
                    {(rec.w > 0 || rec.l > 0) && (
                      <div style={{ fontSize: 11.5, color: "#9ca3c0", marginTop: 2 }}>
                        Record: <span class="cx-win">{rec.w}W</span> – <span class="cx-loss">{rec.l}L</span>
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ))
      )}
    </div>
  );
}

// ───────────────────────── Play People ─────────────────────────

function PeopleView({
  searching,
  setSearching,
  tcSel,
  setTcSel,
  challengePerm,
  onChangePerm,
}: {
  searching: string | null;
  setSearching: (tc: string | null) => void;
  tcSel: string;
  setTcSel: (tc: string) => void;
  challengePerm: ChallengePerm;
  onChangePerm: (p: ChallengePerm) => void;
}) {
  const [target, setTarget] = useState("");
  const [wager, setWager] = useState(0);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [lobby, setLobby] = useState<{
    queueCount: number;
    playingNow: { name: string; opp: string; mode: string; rating: number }[];
    liveMatches: { gameId: string; white: { name: string; rating: number }; black: { name: string; rating: number }; tc: string; wager: number }[];
    onlineUsers: { name: string; game: string }[];
  } | null>(null);
  const rating = useMemo(() => loadStats().rating, []);
  const [secs, setSecs] = useState(0);

  useEffect(() => {
    const fetchLobby = () => {
      fetch("/api/chess/lobby")
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d?.ok) setLobby(d);
        })
        .catch(() => {});
    };
    fetchLobby();
    const id = window.setInterval(fetchLobby, 10000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!searching) {
      setSecs(0);
      return;
    }
    const id = window.setInterval(() => setSecs((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [searching]);

  const challengeUser = async (rawName: string) => {
    const t = rawName.trim().replace(/^@+/, "");
    if (!t) return;
    if (wager > 0 && getCookieCoins() < wager) {
      toast("error", `you need at least ${wager} cookie coins to wager that!`);
      return;
    }
    const r = await post("/api/chess/challenge", {
      clientId: getClientId(),
      name: myName(),
      rating,
      toUsername: t,
      tc: tcSel,
      wager,
    });
    const d = r && r.ok ? await r.json().catch(() => null) : null;
    if (d?.ok) {
      setSentTo(t);
      toast("success", `challenge sent to @${t}${wager > 0 ? ` (${wager} coins wager)` : ""}`);
      window.setTimeout(() => setSentTo(null), 60000);
    } else {
      toast("error", d?.error || "couldn't send challenge");
    }
  };

  const meLower = myName().toLowerCase();

  return (
    <div class="cx-wrap">
      <div class="cx-pagehead" style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h1 class="cx-h1">play <b>people</b></h1>
          <p class="cx-sub">
            Live timed matches, Playing Now feed, friend challenges (with permission), and optional virtual Cookie Coin wagers.
          </p>
        </div>
        <div class="cx-row">
          <span style={{ fontSize: 12.5, color: "#9ca3c0" }}>Incoming challenges:</span>
          <button
            type="button"
            class={`cx-btn sm ${challengePerm === "everyone" ? "" : "sec"}`}
            onClick={() => onChangePerm("everyone")}
          >
            Allow (ask me)
          </button>
          <button
            type="button"
            class={`cx-btn sm ${challengePerm === "nobody" ? "red" : "sec"}`}
            onClick={() => onChangePerm("nobody")}
          >
            Block All
          </button>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(310px,1fr))", gap: 16 }}>
        <div class="cx-glass" style={{ padding: 20, display: "flex", flexDirection: "column", gap: 16 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div>
              <b style={{ fontSize: 18 }}>Quick Matchmaking</b>
              <p class="cx-sub" style={{ marginTop: 4 }}>Pick a time control and get paired automatically.</p>
            </div>
            {lobby && <span class="cx-pill g">{lobby.queueCount} in queue</span>}
          </div>
          <div class="cx-row">
            {TIME_CONTROLS.map((t) => (
              <button
                key={t.id}
                type="button"
                class={`cx-tc${tcSel === t.id ? " on" : ""}`}
                disabled={!!searching}
                onClick={() => setTcSel(t.id)}
              >
                <span><i class={`fa-solid ${t.icon}`} style={{ color: "#5fd04a", marginRight: 6 }} />{t.label}</span>
                <small>{t.group}</small>
              </button>
            ))}
          </div>
          {searching ? (
            <div class="cx-banner" style={{ marginBottom: 0 }}>
              <div class="cx-spin" />
              <div>
                <b>Searching for opponent…</b>
                <div style={{ color: "#9ca3c0", fontSize: 12.5 }}>
                  {searching.replace("+", " | ")} · {secs}s elapsed
                </div>
              </div>
              <button
                type="button"
                class="cx-btn sec sm"
                style={{ marginLeft: "auto" }}
                onClick={() => {
                  void post("/api/chess/cancel", { clientId: getClientId() });
                  setSearching(null);
                }}
              >
                cancel
              </button>
            </div>
          ) : (
            <div>
              <button type="button" class="cx-btn" onClick={() => setSearching(tcSel)}>
                <i class="fa-solid fa-swords" /> Find a Match ({tcSel.replace("+", " | ")})
              </button>
            </div>
          )}
        </div>

        <div class="cx-glass" style={{ padding: 20, display: "flex", flexDirection: "column", gap: 14 }}>
          <div>
            <b style={{ fontSize: 18 }}>Queue Against a Friend (Permission Required)</b>
            <p class="cx-sub" style={{ marginTop: 4 }}>
              Invite any online friend — they get an Accept/Decline popup before the match starts.
            </p>
          </div>
          <div class="cx-row">
            <input
              class="cx-input"
              style={{ flex: 1 }}
              placeholder="friend's username"
              value={target}
              onInput={(e) => setTarget((e.currentTarget as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void challengeUser(target);
              }}
            />
            <button type="button" class="cx-btn sm" onClick={() => void challengeUser(target)} disabled={!target.trim()}>
              <i class="fa-solid fa-paper-plane" /> Invite
            </button>
          </div>
          <div>
            <div style={{ fontSize: 12.5, color: "#9ca3c0", marginBottom: 6 }}>
              Optional Virtual Cookie Coin Wager (winner takes 2× pot):
            </div>
            <div class="cx-row" style={{ gap: 6 }}>
              {[0, 25, 50, 100, 250].map((w) => (
                <button
                  key={w}
                  type="button"
                  class={`cx-btn sm ${wager === w ? "" : "sec"}`}
                  onClick={() => setWager(w)}
                >
                  {w === 0 ? "Friendly (0)" : `🪙 ${w}`}
                </button>
              ))}
            </div>
          </div>
          {sentTo && (
            <div class="cx-banner" style={{ marginBottom: 0 }}>
              <div class="cx-spin" />
              <span>Waiting for <b>@{sentTo}</b> to accept permission…</span>
            </div>
          )}
        </div>
      </div>

      {/* Live Playing Now + Online Players Lobby */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(310px,1fr))", gap: 16, marginTop: 18 }}>
        <div class="cx-glass" style={{ padding: 18 }}>
          <div class="cx-sec" style={{ marginTop: 0 }}>Playing Chess Now</div>
          {!lobby || (lobby.playingNow.length === 0 && lobby.liveMatches.length === 0) ? (
            <div class="cx-sub">No active chess games right now — start one to appear here!</div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {lobby.liveMatches.map((m) => (
                <div key={m.gameId} class="cx-row" style={{ justifyContent: "space-between", padding: "8px 10px", borderRadius: 10, background: "rgba(255,255,255,.04)" }}>
                  <span style={{ fontSize: 13.5 }}>
                    <b>{m.white.name}</b> vs <b>{m.black.name}</b>
                  </span>
                  <div class="cx-row" style={{ gap: 6 }}>
                    <span class="cx-pill g">{m.tc.replace("+", "|")}</span>
                    {m.wager > 0 && <span class="cx-pill">🪙 {m.wager * 2}</span>}
                  </div>
                </div>
              ))}
              {lobby.playingNow
                .filter((p) => p.mode === "bot")
                .map((p, i) => (
                  <div key={`${p.name}-${i}`} class="cx-row" style={{ justifyContent: "space-between", padding: "8px 10px", borderRadius: 10, background: "rgba(255,255,255,.04)" }}>
                    <span style={{ fontSize: 13.5 }}>
                      <b>{p.name}</b> <span style={{ color: "#9ca3c0" }}>playing vs {p.opp || "Bot"}</span>
                    </span>
                    <span class="cx-pill">{p.rating} Elo</span>
                  </div>
                ))}
            </div>
          )}
        </div>

        <div class="cx-glass" style={{ padding: 18 }}>
          <div class="cx-sec" style={{ marginTop: 0 }}>Online Players (Click to Invite)</div>
          {!lobby || lobby.onlineUsers.filter((u) => u.name.toLowerCase() !== meLower).length === 0 ? (
            <div class="cx-sub">No other signed-in players online right now.</div>
          ) : (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              {lobby.onlineUsers
                .filter((u) => u.name.toLowerCase() !== meLower)
                .slice(0, 20)
                .map((u) => (
                  <button
                    key={u.name}
                    type="button"
                    class="cx-pillbtn"
                    style={{ padding: "7px 14px", fontSize: 13 }}
                    onClick={() => void challengeUser(u.name)}
                    title={`Challenge @${u.name} (${tcSel.replace("+", "|")})`}
                  >
                    <i class="fa-solid fa-swords" /> @{u.name}
                  </button>
                ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ───────────────────────── Interactive Learn Academy ─────────────────────────

function LessonView({
  lesson,
  soundOn,
  onBack,
  onNextLesson,
}: {
  lesson: Lesson;
  soundOn: boolean;
  onBack: () => void;
  onNextLesson?: () => void;
}) {
  const [idx, setIdx] = useState(0);
  const step = lesson.steps[idx];
  const kind = step.kind || "info";
  const [pos, setPos] = useState<Position>(() => parseFEN(step.fen));
  const [solved, setSolved] = useState(kind === "info");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [last, setLast] = useState<{ from: number; to: number } | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const [pickFeedback, setPickFeedback] = useState<{ ok: number[]; bad: number[] } | null>(null);
  const [quizChoice, setQuizChoice] = useState<number | null>(null);

  useEffect(() => {
    setIdx(0);
  }, [lesson.id]);

  useEffect(() => {
    const s = lesson.steps[idx];
    const k = s.kind || "info";
    setPos(parseFEN(s.fen));
    setSolved(k === "info");
    setMsg(null);
    setLast(null);
    setPicked([]);
    setPickFeedback(null);
    setQuizChoice(null);
  }, [idx, lesson]);

  const onMove = (m: Move) => {
    if (solved) return;
    if (kind === "mate") {
      const np = makeMove(pos, m);
      const st = getStatus(np);
      if (st.over && st.reason === "checkmate") {
        setPos(np);
        setLast({ from: m.from, to: m.to });
        setSolved(true);
        setMsg({ ok: true, text: step.success || "Checkmate!" });
        playSfx("good", soundOn);
      } else {
        playSfx("bad", soundOn);
        setMsg({
          ok: false,
          text: st.over && st.reason === "stalemate"
            ? "Careful — that's stalemate (a draw)! Try a move that gives checkmate."
            : inCheck(np)
              ? "That gives check, but the king still has an escape! Find checkmate in one."
              : step.wrong || "Not checkmate — try again!",
        });
      }
      return;
    }
    if (kind === "move" && step.goals) {
      const ok = step.goals.some((g) => m.from === sqIndex(g.from) && m.to === sqIndex(g.to));
      if (ok) {
        setPos(makeMove(pos, m));
        setLast({ from: m.from, to: m.to });
        setSolved(true);
        setMsg({ ok: true, text: step.success || "Nice move!" });
        playSfx("good", soundOn);
      } else {
        playSfx("bad", soundOn);
        setMsg({ ok: false, text: step.wrong || "That's a legal move, but not the goal move for this step. Try again!" });
      }
    }
  };

  const togglePick = (sq: number) => {
    if (solved) return;
    setPickFeedback(null);
    setPicked((prev) => (prev.includes(sq) ? prev.filter((x) => x !== sq) : [...prev, sq]));
  };

  const checkPick = () => {
    if (!step.pickFrom) return;
    const fromSq = sqIndex(step.pickFrom);
    const expected = [...new Set(legalMoves(pos).filter((m) => m.from === fromSq).map((m) => m.to))];
    const ok = picked.filter((x) => expected.includes(x));
    const bad = picked.filter((x) => !expected.includes(x));
    const missing = expected.filter((x) => !picked.includes(x));
    setPickFeedback({ ok, bad });
    if (bad.length === 0 && missing.length === 0) {
      setSolved(true);
      setMsg({ ok: true, text: step.success || `Spot on! You found all ${expected.length} legal square${expected.length === 1 ? "" : "s"}.` });
      playSfx("good", soundOn);
    } else {
      playSfx("bad", soundOn);
      const parts: string[] = [];
      if (bad.length > 0) parts.push(`${bad.length} wrong square${bad.length === 1 ? "" : "s"} (marked red)`);
      if (missing.length > 0) parts.push(`${missing.length} still missing`);
      setMsg({ ok: false, text: `Not quite: ${parts.join(", ")}. Adjust your selection and check again!` });
    }
  };

  const answerQuiz = (optIdx: number) => {
    if (!step.quiz || solved) return;
    setQuizChoice(optIdx);
    if (optIdx === step.quiz.answer) {
      setSolved(true);
      setMsg({ ok: true, text: step.quiz.explain });
      playSfx("good", soundOn);
    } else {
      playSfx("bad", soundOn);
      setMsg({ ok: false, text: "Not quite — think about it and try another answer." });
    }
  };

  const finish = (goNext: boolean) => {
    const s = loadStats();
    if (!s.lessons.includes(lesson.id)) {
      s.lessons.push(lesson.id);
      saveStats(s);
      bumpWeekly({ lessons: 1 });
      addCookieCoins(25, `Completed CookieChess lesson: ${lesson.title}`);
      toast("success", `lesson complete: ${lesson.title} (+25 Cookie Coins!)`);
    }
    if (goNext && onNextLesson) onNextLesson();
    else onBack();
  };

  const isLast = idx === lesson.steps.length - 1;
  const marks = useMemo(() => {
    const arr = (step.highlight || []).map(sqIndex);
    if (kind === "pick" && step.pickFrom) arr.push(sqIndex(step.pickFrom));
    return arr;
  }, [step.highlight, kind, step.pickFrom]);

  const kindLabel =
    kind === "pick" ? "Interactive Drill" : kind === "mate" ? "Checkmate Puzzle" : kind === "move" ? "Practice Move" : kind === "quiz" ? "Quick Quiz" : "Lesson";

  return (
    <div class="cx-wrap">
      <div class="cx-row" style={{ marginBottom: 14 }}>
        <button type="button" class="cx-btn sec sm" onClick={onBack}>
          ← all lessons
        </button>
        <span class="cx-pill p">{lesson.course}</span>
        <span class="cx-pill g">{kindLabel}</span>
      </div>
      <div class="cx-lesson">
        <div class="cx-boardcol">
          <Board
            pos={pos}
            orientation={step.orientation || "w"}
            playAs={(kind === "move" || kind === "mate") && !solved ? pos.turn : null}
            lastMove={last}
            marks={marks}
            pickMode={kind === "pick"}
            picked={picked}
            pickFeedback={pickFeedback}
            onPickToggle={togglePick}
            disabled={solved}
            autoQueen
            onMove={onMove}
          />
        </div>
        <div class="cx-lbox">
          <div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <b style={{ fontSize: 19 }}>{lesson.icon} {lesson.title}</b>
              <span class="cx-pill">{idx + 1}/{lesson.steps.length}</span>
            </div>
            {step.title && <div style={{ color: "#5fd04a", fontWeight: 700, fontSize: 14, marginTop: 6 }}>{step.title}</div>}
            <div class="cx-prog" style={{ marginTop: 10 }}>
              <div style={{ width: `${((idx + (solved ? 1 : 0)) / lesson.steps.length) * 100}%` }} />
            </div>
          </div>

          <div class="t">{step.text}</div>

          {kind === "pick" && !solved && (
            <div class="cx-row">
              <button type="button" class="cx-btn sm" onClick={checkPick}>
                <i class="fa-solid fa-check" /> Check ({picked.length} selected)
              </button>
              <button type="button" class="cx-btn sec sm" onClick={() => { setPicked([]); setPickFeedback(null); }}>
                clear
              </button>
            </div>
          )}

          {kind === "quiz" && step.quiz && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ fontWeight: 700, fontSize: 14.5 }}>{step.quiz.q}</div>
              {step.quiz.options.map((opt, i) => {
                const cls =
                  quizChoice === i
                    ? i === step.quiz!.answer
                      ? "cx-quiz-opt ok"
                      : "cx-quiz-opt bad"
                    : solved && i === step.quiz!.answer
                      ? "cx-quiz-opt ok"
                      : "cx-quiz-opt";
                return (
                  <button key={i} type="button" class={cls} disabled={solved} onClick={() => answerQuiz(i)}>
                    {opt}
                  </button>
                );
              })}
            </div>
          )}

          {msg && <div class={msg.ok ? "cx-good" : "cx-bad"}>{msg.text}</div>}

          <div class="cx-row" style={{ marginTop: 4 }}>
            <button type="button" class="cx-btn sec sm" disabled={idx === 0} onClick={() => setIdx(idx - 1)}>
              ← back
            </button>
            {!isLast ? (
              <button type="button" class="cx-btn sm" disabled={!solved} onClick={() => setIdx(idx + 1)}>
                next step →
              </button>
            ) : (
              <>
                <button type="button" class="cx-btn sm" disabled={!solved} onClick={() => finish(Boolean(onNextLesson))}>
                  {onNextLesson ? "next lesson →" : "✓ finish lesson"}
                </button>
              </>
            )}
            {!solved && (step.hint || step.goals?.[0] || kind === "mate") && (
              <button
                type="button"
                class="cx-btn sec sm"
                onClick={() => {
                  if (step.hint) {
                    setMsg({ ok: true, text: `Hint: ${step.hint}` });
                  } else if (step.goals?.[0]) {
                    setMsg({ ok: true, text: `Hint: try moving from ${step.goals[0].from} to ${step.goals[0].to}.` });
                  } else if (kind === "mate") {
                    const m = legalMoves(pos).find((x) => getStatus(makeMove(pos, x)).reason === "checkmate");
                    if (m) setMsg({ ok: true, text: `Hint: move from ${sqName(m.from)} to ${sqName(m.to)}.` });
                  }
                }}
              >
                <i class="fa-solid fa-lightbulb" /> hint
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function LearnView({ soundOn }: { soundOn: boolean }) {
  const [lessonIdx, setLessonIdx] = useState<number | null>(null);
  const [courseFilter, setCourseFilter] = useState<string>("All");
  const [stats, setStats] = useState(() => loadStats());
  useEffect(() => {
    if (lessonIdx === null) setStats(loadStats());
  }, [lessonIdx]);

  if (lessonIdx !== null && LESSONS[lessonIdx]) {
    const nextIdx = lessonIdx + 1 < LESSONS.length ? lessonIdx + 1 : null;
    return (
      <LessonView
        lesson={LESSONS[lessonIdx]}
        soundOn={soundOn}
        onBack={() => setLessonIdx(null)}
        onNextLesson={nextIdx !== null ? () => setLessonIdx(nextIdx) : undefined}
      />
    );
  }

  const done = stats.lessons.length;
  const visibleCourses = courseFilter === "All" ? COURSES : [courseFilter];

  return (
    <div class="cx-wrap">
      <div class="cx-pagehead">
        <h1 class="cx-h1">chess <b>academy</b></h1>
        <p class="cx-sub">
          Step-by-step interactive curriculum — move drills, square pickers, checkmate puzzles, and quizzes.
        </p>
      </div>

      <div class="cx-banner" style={{ justifyContent: "space-between" }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13.5, marginBottom: 6 }}>
            <b>Course Progress</b>
            <span class="cx-good">{done} / {LESSONS.length} lessons completed</span>
          </div>
          <div class="cx-prog">
            <div style={{ width: `${(done / LESSONS.length) * 100}%` }} />
          </div>
        </div>
        <button
          type="button"
          class="cx-btn sm"
          onClick={() => {
            const firstTodo = LESSONS.findIndex((l) => !stats.lessons.includes(l.id));
            setLessonIdx(firstTodo >= 0 ? firstTodo : 0);
          }}
        >
          <i class="fa-solid fa-play" /> {done === 0 ? "Start Lesson 1" : done < LESSONS.length ? "Continue Learning" : "Review"}
        </button>
      </div>

      <div class="cx-row" style={{ marginBottom: 6 }}>
        {["All", ...COURSES].map((c) => (
          <button
            key={c}
            type="button"
            class={`cx-btn sm ${courseFilter === c ? "" : "sec"}`}
            onClick={() => setCourseFilter(c)}
          >
            {c}
          </button>
        ))}
      </div>

      {visibleCourses.map((course) => {
        const items = LESSONS.map((l, globalIdx) => ({ l, globalIdx })).filter(({ l }) => l.course === course);
        const cDone = items.filter(({ l }) => stats.lessons.includes(l.id)).length;
        return (
          <div key={course}>
            <div class="cx-sec">
              <span>{course}</span>
              <span class="cx-pill g">{cDone}/{items.length}</span>
            </div>
            <div class="cx-grid">
              {items.map(({ l, globalIdx }) => {
                const ok = stats.lessons.includes(l.id);
                return (
                  <button
                    key={l.id}
                    type="button"
                    class={`cx-card${ok ? " on" : ""}`}
                    onClick={() => setLessonIdx(globalIdx)}
                  >
                    <div class="cx-card-top">
                      <span class="big">{l.icon}</span>
                      <div style={{ display: "flex", gap: 6 }}>
                        <span class="cx-pill">{l.steps.length} steps · {l.minutes}m</span>
                        {ok && <span class="cx-pill g">✓</span>}
                      </div>
                    </div>
                    <b>{globalIdx + 1}. {l.title}</b>
                    <p>{l.blurb}</p>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ───────────────────────── Tournaments & Weekly Events ─────────────────────────

function EventsView({ onGoPlay }: { onGoPlay: (tab: Tab) => void }) {
  const [arena, setArena] = useState<{
    weekId: string;
    resetInMs: number;
    rows: { name: string; points: number; wins: number; games: number; streak: number }[];
  } | null>(null);
  const [weekly, setWeekly] = useState<WeeklyProgress>(() => loadWeekly());
  const me = myName().toLowerCase();

  useEffect(() => {
    fetch("/api/chess/events")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.ok) setArena(d);
      })
      .catch(() => {});
  }, []);

  const quests = [
    { id: "q_wins3", title: "Win 3 Chess Games", cur: weekly.wins, goal: 3, coins: 75, icon: "fa-chess-queen" },
    { id: "q_bot1300", title: "Beat a 1300+ Elo Bot (Nelson, Gotham, Magnus…)", cur: weekly.beat1300, goal: 1, coins: 60, icon: "fa-robot" },
    { id: "q_lessons2", title: "Complete 2 Academy Lessons", cur: weekly.lessons, goal: 2, coins: 50, icon: "fa-graduation-cap" },
    { id: "q_online1", title: "Play an Online Match vs a Person", cur: weekly.onlineGames, goal: 1, coins: 80, icon: "fa-user-group" },
    { id: "q_mate1", title: "Win a Game by Checkmate", cur: weekly.checkmates, goal: 1, coins: 50, icon: "fa-crown" },
  ];

  const claimQuest = (q: (typeof quests)[number]) => {
    if (q.cur < q.goal || weekly.claimed.includes(q.id)) return;
    const next: WeeklyProgress = { ...weekly, claimed: [...weekly.claimed, q.id] };
    saveWeekly(next);
    setWeekly(next);
    addCookieCoins(q.coins, `Weekly Chess Quest: ${q.title}`);
    toast("success", `claimed +${q.coins} Cookie Coins!`);
  };

  const fmtReset = (ms: number) => {
    const h = Math.floor(ms / 3600000);
    const d = Math.floor(h / 24);
    const remH = h % 24;
    return `${d}d ${remH}h left`;
  };

  return (
    <div class="cx-wrap">
      <div class="cx-pagehead">
        <h1 class="cx-h1">tournaments &amp; <b>weekly events</b></h1>
        <p class="cx-sub">
          Compete in the Weekly CookieChess Arena and complete weekly quests to earn Cookie Coins across the site.
        </p>
      </div>

      <div class="cx-banner" style={{ justifyContent: "space-between" }}>
        <div class="cx-row" style={{ gap: 14 }}>
          <span style={{ fontSize: 34 }}>🏆</span>
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <b style={{ fontSize: 18 }}>Weekly CookieChess Arena</b>
              {arena && <span class="cx-pill g">{arena.weekId} · {fmtReset(arena.resetInMs)}</span>}
            </div>
            <div style={{ color: "#9ca3c0", fontSize: 13, marginTop: 2 }}>
              Online Win = <b>+4 pts</b> · Bot Win = <b>+2 pts</b> · 3+ Win Streak = <b>+1 bonus</b> · Draw = <b>+1 pt</b>. Top 3 earn weekly glory!
            </div>
          </div>
        </div>
        <div class="cx-row">
          <button type="button" class="cx-btn sm" onClick={() => onGoPlay("people")}>Play Online (+4 pts)</button>
          <button type="button" class="cx-btn sec sm" onClick={() => onGoPlay("bots")}>Play Bots (+2 pts)</button>
        </div>
      </div>

      <div class="cx-sec">Weekly Cookie Coin Quests</div>
      <div class="cx-grid" style={{ marginBottom: 20 }}>
        {quests.map((q) => {
          const done = q.cur >= q.goal;
          const claimed = weekly.claimed.includes(q.id);
          return (
            <div key={q.id} class={`cx-card${done && !claimed ? " on" : ""}`} style={{ cursor: "default" }}>
              <div class="cx-card-top">
                <i class={`fa-solid ${q.icon}`} style={{ fontSize: 22, color: "#5fd04a" }} />
                <span class="cx-pill g">🪙 +{q.coins}</span>
              </div>
              <b>{q.title}</b>
              <div class="cx-prog" style={{ marginTop: 4 }}>
                <div style={{ width: `${Math.min(100, (q.cur / q.goal) * 100)}%` }} />
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 6 }}>
                <span style={{ fontSize: 12, color: "#9ca3c0" }}>
                  {Math.min(q.cur, q.goal)} / {q.goal}
                </span>
                {claimed ? (
                  <span class="cx-pill g">✓ Claimed</span>
                ) : done ? (
                  <button type="button" class="cx-btn sm" onClick={() => claimQuest(q)}>
                    Claim +{q.coins}
                  </button>
                ) : (
                  <span class="cx-pill">In progress</span>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div class="cx-sec">Weekly Arena Standings</div>
      {!arena ? (
        <div style={{ padding: 20, display: "flex", justifyContent: "center" }}><div class="cx-spin" /></div>
      ) : arena.rows.length === 0 ? (
        <div class="cx-glass" style={{ padding: 22, textAlign: "center", color: "#9ca3c0" }}>
          No points scored in {arena.weekId} yet — finish a game while signed in to take #1!
        </div>
      ) : (
        <div class="cx-table-wrap">
          <table class="cx-table">
            <thead>
              <tr><th>#</th><th>Player</th><th>Arena Pts</th><th>Wins</th><th>Games</th><th>Streak</th></tr>
            </thead>
            <tbody>
              {arena.rows.map((r, i) => (
                <tr key={r.name} class={r.name.toLowerCase() === me ? "cx-lb-me" : ""}>
                  <td>{i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : i + 1}</td>
                  <td><b>{r.name}</b></td>
                  <td><b style={{ color: "#5fd04a" }}>{r.points}</b></td>
                  <td class="cx-win">{r.wins}</td>
                  <td>{r.games}</td>
                  <td>{r.streak >= 3 ? `🔥 ${r.streak}` : r.streak}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ───────────────────────── Leaderboard ─────────────────────────

function LeaderboardView() {
  const [sort, setSort] = useState<"rating" | "wins">("rating");
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<{ name: string; rating: number; peak: number; wins: number; losses: number; draws: number }[] | null>(null);
  const me = myName().toLowerCase();

  useEffect(() => {
    setRows(null);
    fetch("/api/chess/leaderboard?sort=" + sort)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setRows(d?.rows || []))
      .catch(() => setRows([]));
  }, [sort]);

  const filtered = useMemo(() => {
    if (!rows) return null;
    const t = q.trim().toLowerCase();
    return t ? rows.filter((r) => r.name.toLowerCase().includes(t)) : rows;
  }, [rows, q]);

  const top3 = rows && rows.length > 0 ? rows.slice(0, 3) : [];
  const myRank = rows ? rows.findIndex((r) => r.name.toLowerCase() === me) : -1;
  const medal = (i: number) => (i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : String(i + 1));

  return (
    <div class="cx-wrap">
      <div class="cx-pagehead">
        <h1 class="cx-h1">global <b>leaderboard</b></h1>
        <p class="cx-sub">
          Top CookieChess players across Operation Cookie. Sign in and finish a game to get ranked.
        </p>
      </div>

      <div class="cx-row" style={{ marginBottom: 16, justifyContent: "space-between" }}>
        <div class="cx-row">
          <button type="button" class={`cx-btn sm ${sort === "rating" ? "" : "sec"}`} onClick={() => setSort("rating")}>
            <i class="fa-solid fa-crown" /> Top Rated
          </button>
          <button type="button" class={`cx-btn sm ${sort === "wins" ? "" : "sec"}`} onClick={() => setSort("wins")}>
            <i class="fa-solid fa-trophy" /> Most Wins
          </button>
        </div>
        <input
          class="cx-input"
          placeholder="search player…"
          value={q}
          onInput={(e) => setQ((e.currentTarget as HTMLInputElement).value)}
        />
      </div>

      {myRank >= 0 && rows && (
        <div class="cx-banner">
          <i class="fa-solid fa-star" style={{ color: "#5fd04a" }} />
          <span>
            You are ranked <b>#{myRank + 1}</b> · <b>{rows[myRank].rating}</b> Elo ({rows[myRank].wins}W / {rows[myRank].losses}L / {rows[myRank].draws}D)
          </span>
        </div>
      )}

      {!q && top3.length > 0 && (
        <div class="cx-podium">
          {top3.map((r, i) => (
            <div key={r.name} class={`cx-pod${i === 0 ? " first" : ""}`}>
              <div style={{ fontSize: 32, marginBottom: 4 }}>{medal(i)}</div>
              <div style={{ fontWeight: 700, fontSize: 17 }}>{r.name}</div>
              <div style={{ fontSize: 24, fontWeight: 800, color: "#5fd04a", margin: "4px 0" }}>
                {sort === "wins" ? `${r.wins} wins` : `${r.rating} Elo`}
              </div>
              <div style={{ fontSize: 12, color: "#9ca3c0" }}>
                Peak {r.peak} · {r.wins}W / {r.losses}L / {r.draws}D
              </div>
            </div>
          ))}
        </div>
      )}

      {filtered === null ? (
        <div style={{ padding: 24, display: "flex", justifyContent: "center" }}><div class="cx-spin" /></div>
      ) : filtered.length === 0 ? (
        <div class="cx-glass" style={{ padding: 24, textAlign: "center", color: "#9ca3c0" }}>
          {rows && rows.length > 0 ? "No players match that search." : "No ranked players yet — play a game to claim #1!"}
        </div>
      ) : (
        <div class="cx-table-wrap">
          <table class="cx-table">
            <thead>
              <tr><th>#</th><th>Player</th><th>Rating</th><th>Peak</th><th>W</th><th>L</th><th>D</th><th>Win %</th></tr>
            </thead>
            <tbody>
              {filtered.map((r) => {
                const rank = rows ? rows.indexOf(r) : 0;
                const tot = r.wins + r.losses + r.draws;
                const pct = tot ? Math.round((r.wins / tot) * 100) + "%" : "–";
                return (
                  <tr key={r.name} class={r.name.toLowerCase() === me ? "cx-lb-me" : ""}>
                    <td>{medal(rank)}</td>
                    <td><b>{r.name}</b></td>
                    <td><b>{r.rating}</b></td>
                    <td>{r.peak}</td>
                    <td class="cx-win">{r.wins}</td>
                    <td class="cx-loss">{r.losses}</td>
                    <td class="cx-draw">{r.draws}</td>
                    <td>{pct}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ───────────────────────── Stats ─────────────────────────

function StatsView() {
  const [s, setS] = useState(() => loadStats());
  const wins = s.games.filter((g) => g.result === "win").length;
  const losses = s.games.filter((g) => g.result === "loss").length;
  const draws = s.games.filter((g) => g.result === "draw").length;
  const total = s.games.length;
  const bot = s.games.filter((g) => g.mode === "bot");
  const online = s.games.filter((g) => g.mode === "online");
  const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) + "%" : "–");
  let streak = 0;
  for (const g of s.games) {
    if (g.result === "win") streak++;
    else break;
  }
  const bestWin = s.games.filter((g) => g.result === "win").sort((a, b) => b.oppElo - a.oppElo)[0];
  const tier = getRatingTier(s.rating);
  const accGames = s.games.filter((g) => typeof g.accuracy === "number");
  const avgAcc = accGames.length
    ? (accGames.reduce((acc, g) => acc + (g.accuracy || 0), 0) / accGames.length).toFixed(1) + "%"
    : "–";

  const ratingPoints = useMemo(() => {
    const pts = s.games
      .slice(0, 30)
      .reverse()
      .map((g) => g.ratingAfter)
      .filter((x): x is number => typeof x === "number");
    if (pts.length === 0) return [800, s.rating];
    if (pts.length === 1) return [800, pts[0]];
    return pts;
  }, [s.games, s.rating]);

  const sparkPath = useMemo(() => {
    const min = Math.min(...ratingPoints) - 25;
    const max = Math.max(...ratingPoints) + 25;
    const span = Math.max(1, max - min);
    return ratingPoints
      .map((v, i) => {
        const x = (i / Math.max(1, ratingPoints.length - 1)) * 400;
        const y = 76 - ((v - min) / span) * 66;
        return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  }, [ratingPoints]);

  return (
    <div class="cx-wrap">
      <div class="cx-pagehead">
        <h1 class="cx-h1">your <b>stats</b></h1>
        <p class="cx-sub">Performance overview, rating progression, and recent match history for <b>{myName()}</b>.</p>
      </div>

      <div class="cx-stats-grid">
        <div class="cx-stat">
          <div class="n" style={{ color: "#5fd04a" }}>{s.rating} <span style={{ fontSize: 13, color: "#9ca3c0" }}>±{Math.round(s.rd || 120)}</span></div>
          <div class="l"><span style={{ color: tier.color, fontWeight: 700 }}>{tier.title}</span> · Glicko-2</div>
        </div>
        <div class="cx-stat"><div class="n">{s.peak}</div><div class="l">Peak Rating</div></div>
        <div class="cx-stat"><div class="n">{avgAcc}</div><div class="l">Avg Accuracy</div></div>
        <div class="cx-stat"><div class="n">{total}</div><div class="l">Games Played</div></div>
        <div class="cx-stat"><div class="n">{pct(wins, total)}</div><div class="l">Win Rate</div></div>
        <div class="cx-stat"><div class="n">{streak}</div><div class="l">Win Streak</div></div>
        <div class="cx-stat"><div class="n">{s.lessons.length}/{LESSONS.length}</div><div class="l">Academy Lessons</div></div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(290px,1fr))", gap: 14, marginBottom: 20 }}>
        <div class="cx-glass" style={{ padding: 16 }}>
          <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 8 }}>Rating Trend</div>
          <svg viewBox="0 0 400 84" style={{ width: "100%", height: 84, display: "block" }}>
            <path d={sparkPath} fill="none" stroke="#5fd04a" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </div>
        <div class="cx-glass" style={{ padding: 16, display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
          <div>
            <div style={{ fontWeight: 700, fontSize: 14 }}>Win / Draw / Loss Split</div>
            <div style={{ fontSize: 13, color: "#9ca3c0", marginTop: 6 }}>
              <span class="cx-win">{wins} wins</span> · <span class="cx-draw">{draws} draws</span> · <span class="cx-loss">{losses} losses</span>
            </div>
            <div class="cx-bar">
              {total > 0 && (
                <>
                  <div style={{ width: `${(wins / total) * 100}%`, background: "#5fd04a" }} />
                  <div style={{ width: `${(draws / total) * 100}%`, background: "#94a3b8" }} />
                  <div style={{ width: `${(losses / total) * 100}%`, background: "#ef4444" }} />
                </>
              )}
            </div>
          </div>
          <div style={{ display: "flex", gap: 14, fontSize: 12.5, color: "#9ca3c0", marginTop: 12, flexWrap: "wrap" }}>
            <span>vs Bots: <b>{pct(bot.filter((g) => g.result === "win").length, bot.length)}</b> ({bot.length})</span>
            <span>vs People: <b>{pct(online.filter((g) => g.result === "win").length, online.length)}</b> ({online.length})</span>
            <span>Best Win: <b>{bestWin ? `${bestWin.opp} (${bestWin.oppElo})` : "–"}</b></span>
          </div>
        </div>
      </div>

      <div class="cx-sec">Recent Games</div>
      {total === 0 ? (
        <div class="cx-glass" style={{ padding: 20, color: "#9ca3c0" }}>
          No games yet — challenge a bot or another player to start building your history!
        </div>
      ) : (
        <div class="cx-table-wrap">
          <table class="cx-table">
            <thead>
              <tr><th>Result</th><th>Opponent</th><th>Accuracy</th><th>Elo</th><th>Moves</th><th>Ended By</th></tr>
            </thead>
            <tbody>
              {s.games.slice(0, 30).map((g, i) => (
                <tr key={i}>
                  <td class={g.result === "win" ? "cx-win" : g.result === "loss" ? "cx-loss" : "cx-draw"}>{g.result}</td>
                  <td>{g.opp} <span style={{ color: "#9ca3c0" }}>({g.oppElo})</span></td>
                  <td>{typeof g.accuracy === "number" ? `${g.accuracy.toFixed(1)}%` : "–"}</td>
                  <td>
                    {typeof g.delta === "number" ? (
                      <span class={g.delta >= 0 ? "cx-win" : "cx-loss"}>{g.delta >= 0 ? "+" : ""}{g.delta}</span>
                    ) : "–"}
                  </td>
                  <td>{Math.ceil(g.moves / 2)}</td>
                  <td>{g.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <button
        type="button"
        class="cx-btn sec sm"
        style={{ marginTop: 18 }}
        onClick={() => {
          if (window.confirm("Reset all CookieChess stats and rating on this device?")) {
            const fresh: Stats = { rating: 800, peak: 800, games: [], lessons: [] };
            saveStats(fresh);
            setS(fresh);
          }
        }}
      >
        reset local stats
      </button>
    </div>
  );
}

// ───────────────────────── Modal shell ─────────────────────────

export default function ChessModal() {
  const [open, setOpen] = useState(false);
  const [everOpened, setEverOpened] = useState(false);
  const [tab, setTab] = useState<Tab>("home");
  const [game, setGame] = useState<GameCfg | null>(null);
  const [searching, setSearching] = useState<string | null>(null);
  const [tcSel, setTcSel] = useState("5+0");
  const [challenges, setChallenges] = useState<Challenge[]>([]);
  const [prefs, setPrefs] = useState(() => loadPrefs());
  const [coins, setCoins] = useState<number>(() => getCookieCoins());
  const [syncTick, setSyncTick] = useState(0);
  const gameIdRef = useRef<string | null>(null);
  gameIdRef.current = game?.gameId || null;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;

  const updatePrefs = (patch: Partial<{ theme: BoardThemeId; sound: boolean; evalBar: boolean; challengePerm: ChallengePerm }>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      savePrefs(next);
      return next;
    });
  };

  // Live Cookie Coins + CloudSync restore listener (keeps rating, bots & quests synced across all 500+ domains!)
  useEffect(() => {
    const onCoins = () => setCoins(getCookieCoins());
    const onRestored = () => {
      setPrefs(loadPrefs());
      setCoins(getCookieCoins());
      setSyncTick((n) => n + 1);
    };
    window.addEventListener("cookie-coins-updated", onCoins);
    document.addEventListener("cloudsync-restored", onRestored);
    return () => {
      window.removeEventListener("cookie-coins-updated", onCoins);
      document.removeEventListener("cloudsync-restored", onRestored);
    };
  }, []);

  // Playing Now live presence (both in Chat/Online cards and in CookieChess Lobby!)
  useEffect(() => {
    const w = window as unknown as { __cookieChessActivity?: string };
    if (!open) {
      w.__cookieChessActivity = "";
      void post("/api/chess/presence", { clientId: getClientId(), active: false });
      return;
    }
    const mode = game ? game.mode : "lobby";
    const opp = game ? (game.mode === "online" ? game.opp?.name || "player" : game.bot?.name || "bot") : "";
    w.__cookieChessActivity = game ? `cookiechess vs ${opp.toLowerCase()}` : "cookiechess";
    const ping = () =>
      void post("/api/chess/presence", {
        clientId: getClientId(),
        active: true,
        name: myName(),
        mode,
        opp,
        rating: loadStats().rating,
        allowChallenges: prefsRef.current.challengePerm,
      });
    ping();
    const id = window.setInterval(ping, 25000);
    return () => {
      window.clearInterval(id);
      w.__cookieChessActivity = "";
    };
  }, [open, game]);

  useEffect(() => {
    // Support stealth ?mode=study launch (used by about:blank Cloaked Tab)
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get("mode") === "study") {
        setEverOpened(true);
        setOpen(true);
      }
    } catch {}
    const onOpen = () => {
      setEverOpened(true);
      setOpen(true);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.shiftKey) setOpen(false);
    };
    window.addEventListener("sunshine:open-chess", onOpen);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("sunshine:open-chess", onOpen);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const openCloakedChess = () => {
    try {
      const helper = (window as unknown as { __openCloakedTab?: (u?: string) => boolean }).__openCloakedTab;
      if (typeof helper === "function" && helper("/?mode=study")) {
        toast("success", "Opened CookieChess in a cloaked about:blank tab!");
        return;
      }
      const win = window.open("about:blank", "_blank");
      if (!win) {
        toast("error", "Allow popups to open a cloaked about:blank tab");
        return;
      }
      win.document.open();
      win.document.write(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer"><title>Home - Classroom</title><link rel="icon" href="https://www.gstatic.com/classroom/logo_square_rounded.svg"><style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;overflow:hidden;background:#05060f}</style></head><body><iframe src="${window.location.origin}/?mode=study" allow="fullscreen; autoplay; clipboard-read; clipboard-write" allowfullscreen></iframe></body></html>`,
      );
      win.document.close();
      toast("success", "Opened CookieChess in a cloaked about:blank tab!");
    } catch {}
  };

  const triggerPanicNow = () => {
    try {
      window.dispatchEvent(new CustomEvent("sunshine:panic-now"));
    } catch {}
  };

  useEffect(() => {
    if (!document.getElementById("cx-style")) {
      const st = document.createElement("style");
      st.id = "cx-style";
      st.textContent = CSS;
      document.head.appendChild(st);
    }
  }, []);

  // Galaxy particles (particles.js)
  useEffect(() => {
    if (!everOpened) return;
    const init = () => {
      const w = window as unknown as { particlesJS?: (id: string, cfg: unknown) => void };
      if (!w.particlesJS || !document.getElementById("cx-particles")) return;
      w.particlesJS("cx-particles", {
        particles: {
          number: { value: 120, density: { enable: true, value_area: 900 } },
          color: { value: ["#ffffff", "#b9a7ff", "#8fc1ff", "#ffb3e6"] },
          shape: { type: "circle" },
          opacity: { value: 0.72, random: true, anim: { enable: true, speed: 0.6, opacity_min: 0.15, sync: false } },
          size: { value: 2.2, random: true },
          line_linked: { enable: true, distance: 130, color: "#8f7bff", opacity: 0.13, width: 1 },
          move: { enable: true, speed: 0.55, direction: "none", random: true, out_mode: "out" },
        },
        interactivity: {
          detect_on: "window",
          events: { onhover: { enable: true, mode: "grab" }, resize: true },
          modes: { grab: { distance: 160, line_linked: { opacity: 0.35 } } },
        },
        retina_detect: true,
      });
    };
    if ((window as unknown as { particlesJS?: unknown }).particlesJS) {
      init();
      return;
    }
    let sc = document.getElementById("cx-pjs") as HTMLScriptElement | null;
    if (!sc) {
      sc = document.createElement("script");
      sc.id = "cx-pjs";
      sc.src = "https://cdn.jsdelivr.net/npm/particles.js@2.0.0/particles.min.js";
      sc.async = true;
      document.head.appendChild(sc);
    }
    sc.addEventListener("load", init, { once: true });
  }, [everOpened]);

  // Global chess events
  useEffect(() => {
    const handler = (e: Event) => {
      const msg = (e as CustomEvent).detail;
      if (!msg || msg.type !== "chess-event") return;
      const me = getClientId();
      const ev = msg.event as string;
      const d = msg.data || {};
      if (ev === "challenge") {
        if (String(msg.toUsername || "").toLowerCase() !== myName().toLowerCase()) return;
        if (!d.from || d.from.clientId === me) return;
        if (prefsRef.current.challengePerm === "nobody") {
          void post("/api/chess/respond", {
            clientId: me,
            name: myName(),
            rating: loadStats().rating,
            accept: false,
            tc: d.tc,
            challenger: d.from,
          });
          return;
        }
        setChallenges((c) => [
          ...c.filter((x) => x.from.clientId !== d.from.clientId),
          { from: d.from, tc: d.tc, wager: Number(d.wager) || 0, at: Date.now() },
        ]);
        toast(
          "info",
          `♟ ${d.from.name} challenged you to CookieChess${d.wager ? ` (${d.wager} coins wager)` : ""} — open Play → chess`,
        );
        return;
      }
      if (msg.toClientId !== me) return;
      if (ev === "match") {
        if (gameIdRef.current === d.gameId) return;
        const wagerAmt = Math.max(0, Number(d.wager) || 0);
        if (wagerAmt > 0) {
          spendCookieCoins(wagerAmt, `CookieChess wager vs ${d.opponent?.name || "opponent"}`);
        }
        setSearching(null);
        setChallenges([]);
        setGame({
          mode: "online",
          tab: "people",
          myColor: d.color,
          tc: d.tc,
          wager: wagerAmt,
          gameId: d.gameId,
          opp: d.opponent,
          key: Date.now(),
        });
        setTab("people");
        setEverOpened(true);
        setOpen(true);
      } else if (ev === "challenge-declined") {
        toast("info", `${d.name || "they"} declined your challenge`);
      }
    };
    window.addEventListener("sunshine-chess-event", handler);
    return () => window.removeEventListener("sunshine-chess-event", handler);
  }, []);

  // Matchmaking poll
  useEffect(() => {
    if (!searching) return;
    const send = () =>
      void post("/api/chess/queue", {
        clientId: getClientId(),
        name: myName(),
        rating: loadStats().rating,
        tc: searching,
      });
    send();
    const id = window.setInterval(send, 10000);
    return () => {
      window.clearInterval(id);
      void post("/api/chess/cancel", { clientId: getClientId() });
    };
  }, [searching]);

  useEffect(() => {
    if (!challenges.length) return;
    const id = window.setInterval(() => setChallenges((c) => c.filter((x) => Date.now() - x.at < 60000)), 5000);
    return () => window.clearInterval(id);
  }, [challenges.length]);

  const startBot = useCallback((bot: BotLevel, color: Color) => {
    setGame({ mode: "bot", tab: "bots", myColor: color, bot, key: Date.now() });
    setTab("bots");
  }, []);

  const respond = (c: Challenge, accept: boolean) => {
    if (accept && c.wager && c.wager > 0 && getCookieCoins() < c.wager) {
      toast("error", `you need ${c.wager} Cookie Coins to accept this wager!`);
      return;
    }
    setChallenges((list) => list.filter((x) => x !== c));
    void post("/api/chess/respond", {
      clientId: getClientId(),
      name: myName(),
      rating: loadStats().rating,
      accept,
      tc: c.tc,
      wager: c.wager || 0,
      challenger: c.from,
    });
  };

  if (!everOpened) return null;

  const th = BOARD_THEMES[prefs.theme] || BOARD_THEMES.classic;
  const quickStats = loadStats();

  const dockBtn = (id: Tab, icon: string, title: string, badge = 0) => (
    <button type="button" class={`cx-dbtn${tab === id ? " on" : ""}`} title={title} onClick={() => setTab(id)}>
      <i class={`fa-solid ${icon}`}></i>
      {badge > 0 && <span class="cx-badge">{badge}</span>}
    </button>
  );

  const showGame = game && game.tab === tab;

  return (
    <div
      class="cx-root"
      style={{
        display: open ? "flex" : "none",
        ["--cxl" as string]: th.light,
        ["--cxd" as string]: th.dark,
      }}
    >
      <div id="cx-particles" class="cx-stars" />

      {tab !== "home" && (
        <div class="cx-topbar">
          <button type="button" class="cx-brand-sm" onClick={() => setTab("home")}>
            cookie<b>chess</b>
          </button>
          <div class="cx-topmeta">
            <span class="cx-chip"><i class="fa-solid fa-coins" /> <b>{coins}</b></span>
            <span class="cx-chip"><i class="fa-solid fa-chess-king" /> <b>{quickStats.rating}</b> Elo</span>
            <span class="cx-chip"><i class="fa-solid fa-graduation-cap" /> {quickStats.lessons.length}/{LESSONS.length}</span>
          </div>
        </div>
      )}

      <div class="cx-main">
        {challenges.length > 0 && (
          <div class="cx-wrap">
            {challenges.map((c) => (
              <div class="cx-banner" key={c.from.clientId}>
                <span>
                  ⚔️ <b>{c.from.name}</b> ({c.from.rating}) challenges you to {c.tc.replace("+", " | ")}
                  {c.wager ? ` · 🪙 ${c.wager} Cookie Coins wager` : ""}
                </span>
                <button type="button" class="cx-btn sm" onClick={() => respond(c, true)}>accept</button>
                <button type="button" class="cx-btn sec sm" onClick={() => respond(c, false)}>decline</button>
              </div>
            ))}
          </div>
        )}

        {tab === "home" && (
          <div class="cx-home">
            <h1 class="cx-word">cookie<b>chess</b></h1>
            <p class="cx-tag">learn it. play it. climb the board.</p>
            <div class="cx-pills">
              <button type="button" class="cx-pillbtn" onClick={() => setTab("bots")}><i class="fa-solid fa-robot" />play bots</button>
              <button type="button" class="cx-pillbtn" onClick={() => setTab("people")}><i class="fa-solid fa-user-group" />play people</button>
              <button type="button" class="cx-pillbtn" onClick={() => setTab("learn")}><i class="fa-solid fa-graduation-cap" />learn</button>
              <button type="button" class="cx-pillbtn" onClick={() => setTab("events")}><i class="fa-solid fa-calendar-days" />events</button>
              <button type="button" class="cx-pillbtn" onClick={() => setTab("leaderboard")}><i class="fa-solid fa-trophy" />leaderboard</button>
              <button type="button" class="cx-pillbtn" onClick={() => setTab("stats")}><i class="fa-solid fa-chart-simple" />stats</button>
            </div>
            <div class="cx-home-mini">
              <span class="cx-chip"><i class="fa-solid fa-coins" /> Coins <b>{coins}</b></span>
              <span class="cx-chip"><i class="fa-solid fa-chess-king" /> Rating <b>{quickStats.rating}</b></span>
              <span class="cx-chip"><i class="fa-solid fa-graduation-cap" /> Academy <b>{quickStats.lessons.length}/{LESSONS.length}</b></span>
              <span class="cx-chip"><i class="fa-solid fa-gamepad" /> Games <b>{quickStats.games.length}</b></span>
            </div>
          </div>
        )}

        {game && (
          <div style={{ display: showGame ? "block" : "none" }}>
            <GameView
              key={game.key}
              cfg={game}
              soundOn={prefs.sound}
              evalBarOn={prefs.evalBar}
              onToggleSound={() => updatePrefs({ sound: !prefs.sound })}
              onToggleEval={() => updatePrefs({ evalBar: !prefs.evalBar })}
              boardTheme={prefs.theme}
              onChangeTheme={(theme) => updatePrefs({ theme })}
              onExit={() => setGame(null)}
            />
          </div>
        )}

        {!showGame && tab === "bots" && <BotsView key={`b-${syncTick}`} onStart={startBot} />}
        {!showGame && tab === "people" && (
          <PeopleView
            searching={searching}
            setSearching={setSearching}
            tcSel={tcSel}
            setTcSel={setTcSel}
            challengePerm={prefs.challengePerm}
            onChangePerm={(challengePerm) => updatePrefs({ challengePerm })}
          />
        )}
        {tab === "learn" && <LearnView key={`l-${syncTick}`} soundOn={prefs.sound} />}
        {tab === "events" && <EventsView key={`e-${syncTick}`} onGoPlay={(t) => setTab(t)} />}
        {tab === "leaderboard" && <LeaderboardView />}
        {tab === "stats" && <StatsView key={`s-${syncTick}`} />}
      </div>

      <div class="cx-dock">
        {dockBtn("home", "fa-house", "Home")}
        {dockBtn("bots", "fa-robot", "Play Bots")}
        {dockBtn("people", "fa-user-group", "Play People", challenges.length)}
        {dockBtn("learn", "fa-graduation-cap", "Learn Academy")}
        {dockBtn("events", "fa-calendar-days", "Weekly Events & Arena")}
        {dockBtn("leaderboard", "fa-trophy", "Leaderboard")}
        {dockBtn("stats", "fa-chart-simple", "Stats")}
        <button type="button" class="cx-dbtn" title="Cloak in about:blank tab" onClick={openCloakedChess}>
          <i class="fa-solid fa-ghost"></i>
        </button>
        <button type="button" class="cx-dbtn" title="Panic Screen (MathPath)" onClick={triggerPanicNow}>
          <i class="fa-solid fa-eye-slash"></i>
        </button>
        <button type="button" class="cx-dbtn" title="Close" onClick={() => setOpen(false)}>
          <i class="fa-solid fa-xmark"></i>
        </button>
      </div>
    </div>
  );
}
