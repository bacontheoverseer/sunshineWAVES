import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  CHECKERS_BOTS,
  PERSONALITY_PRESETS,
  type CheckersBot,
  type CheckersColor,
  type CheckersMove,
  type CheckersPosition,
  chooseBotMove,
  countPieces,
  engineParamsForElo,
  evalRedCp,
  findHint,
  generateCompetitiveOpening,
  getStatus,
  hasMandatoryCapture,
  isDarkSq,
  legalMoves,
  makeMove,
  moveToPDN,
  opposite,
  pdnToSq,
  positionKey,
  sqToPdn,
  startPosition,
} from "../core/checkersEngine.ts";
import {
  CHECKERS_COURSES,
  CHECKERS_LESSONS,
  type CheckersLesson,
  pdnsToSqs,
} from "../core/checkersLessons.ts";
import { addCookieCoins, getCookieCoins, spendCookieCoins } from "../core/cookieCoins.ts";
import { getClientId } from "../core/liveClient.ts";
import {
  calculateAccurateElo,
  getRatingTier,
  normalizeProfile,
  type RatingResult,
} from "../core/ratingEngine.ts";

type Tab = "home" | "bots" | "people" | "learn" | "events" | "leaderboard" | "stats";
type BoardThemeId = "crimson" | "tournament" | "classic" | "walnut";
type ChallengePerm = "everyone" | "nobody";

interface GameCfg {
  mode: "bot" | "online";
  tab: "bots" | "people";
  myColor: CheckersColor;
  bot?: CheckersBot;
  tc?: string;
  wager?: number;
  gameId?: string;
  ballotSeed?: number;
  opp?: { name: string; rating: number; clientId: string };
  key: number;
}

interface MoveRec {
  m: CheckersMove;
  pdn: string;
  auto?: boolean; // true for the 6 randomized competitive 3-move opening plies
}

interface GameRec {
  ts: number;
  mode: "bot" | "online";
  opp: string;
  oppElo: number;
  result: "win" | "loss" | "draw";
  color: CheckersColor;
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
  beat2150: number;
  lessons: number;
  onlineGames: number;
  multiJumps: number;
  claimed: string[];
}

const BOARD_THEMES: Record<BoardThemeId, { name: string; light: string; dark: string }> = {
  crimson: { name: "Crimson Galaxy", light: "#f1e4e8", dark: "#4b1d30" },
  tournament: { name: "ACF Tournament", light: "#e9d8a6", dark: "#2d6a4f" },
  classic: { name: "Classic Red", light: "#f3e5d8", dark: "#7f1d1d" },
  walnut: { name: "Walnut", light: "#f0d9b5", dark: "#8b5a2b" },
};

const TIME_CONTROLS: { id: string; label: string; group: string; icon: string }[] = [
  { id: "1+0", label: "1 min", group: "Bullet", icon: "fa-bolt" },
  { id: "3+2", label: "3 | 2", group: "Blitz", icon: "fa-fire" },
  { id: "5+0", label: "5 min", group: "Blitz", icon: "fa-fire" },
  { id: "10+0", label: "10 min", group: "Rapid", icon: "fa-clock" },
  { id: "15+10", label: "15 | 10", group: "Rapid", icon: "fa-clock" },
];

const STATS_KEY = "cookie_checkers_stats_v1";
const PREFS_KEY = "cookie_checkers_prefs_v1";
const CUSTOM_BOTS_KEY = "cookie_checkers_custom_bots_v1";
const WEEKLY_KEY = "cookie_checkers_weekly_v1";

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
          beat2150: p.beat2150 || 0,
          lessons: p.lessons || 0,
          onlineGames: p.onlineGames || 0,
          multiJumps: p.multiJumps || 0,
          claimed: Array.isArray(p.claimed) ? p.claimed : [],
        };
      }
    }
  } catch {}
  return { weekId: wk, wins: 0, beat2150: 0, lessons: 0, onlineGames: 0, multiJumps: 0, claimed: [] };
}

function saveWeekly(w: WeeklyProgress) {
  try {
    localStorage.setItem(WEEKLY_KEY, JSON.stringify(w));
  } catch {}
}

function bumpWeekly(patch: Partial<Omit<WeeklyProgress, "weekId" | "claimed">>) {
  const w = loadWeekly();
  if (patch.wins) w.wins += patch.wins;
  if (patch.beat2150) w.beat2150 += patch.beat2150;
  if (patch.lessons) w.lessons += patch.lessons;
  if (patch.onlineGames) w.onlineGames += patch.onlineGames;
  if (patch.multiJumps) w.multiJumps += patch.multiJumps;
  saveWeekly(w);
}

function submitArenaScore(mode: "bot" | "online", result: "win" | "loss" | "draw") {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  try {
    const tok = localStorage.getItem("auth_token");
    if (tok) headers.Authorization = "Bearer " + tok;
  } catch {}
  fetch("/api/checkers/arena-score", {
    method: "POST",
    headers,
    body: JSON.stringify({ mode, result }),
  }).catch(() => null);
}

function loadCustomBots(): CheckersBot[] {
  try {
    const raw = localStorage.getItem(CUSTOM_BOTS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((b) => b && typeof b.id === "string" && typeof b.name === "string")
      .map((b) => ({
        ...b,
        category: "custom" as const,
        ...engineParamsForElo(Number(b.elo) || 1200),
      }));
  } catch {
    return [];
  }
}

function saveCustomBots(bots: CheckersBot[]) {
  try {
    localStorage.setItem(CUSTOM_BOTS_KEY, JSON.stringify(bots.slice(0, 24)));
  } catch {}
}

function pickLocalQuip(bot: CheckersBot, event: string): string {
  const q = bot.quips;
  const pick = (arr?: string[]) => (arr && arr.length ? arr[Math.floor(Math.random() * arr.length)] : "");
  if (event === "start") return pick(q?.start) || `Let's play competitive 3-move checkers! I'm ${bot.name}.`;
  if (event === "player_blunder") return pick(q?.blunder) || "Whoa, you walked right into that jump!";
  if (event === "bot_scared") return pick(q?.scared) || "Hold on... my position is crumbling!";
  if (event === "bot_win") return pick(q?.win) || "Good game! Want a fresh 3-move ballot?";
  if (event === "bot_loss") return pick(q?.loss) || "Respect! You actually beat me!";
  if (event === "draw") return "A hard-fought draw on the 32 squares!";
  return pick(q?.winning) || "Interesting move—let's see what happens next.";
}

async function fetchBotTalk(params: {
  bot: CheckersBot;
  event: string;
  lastMove?: string;
  evalBot: number;
  moveNum: number;
}): Promise<string> {
  const fallback = pickLocalQuip(params.bot, params.event);
  try {
    const r = await fetch("/api/checkers/bot-talk", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        botName: params.bot.name,
        personality: params.bot.personality,
        event: params.event,
        lastMove: params.lastMove || "",
        playerName: myName(),
        evalBot: params.evalBot,
        moveNum: params.moveNum,
        fallback,
      }),
    });
    const d = await r.json().catch(() => null);
    if (d?.line) return String(d.line);
  } catch {}
  return fallback;
}

function resizeImageToDataUrl(file: File, maxDim = 160): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("read failed"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("bad image"));
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
        const w = Math.max(32, Math.round(img.width * scale));
        const h = Math.max(32, Math.round(img.height * scale));
        const cv = document.createElement("canvas");
        cv.width = w;
        cv.height = h;
        const ctx = cv.getContext("2d");
        if (!ctx) return resolve(String(reader.result || ""));
        ctx.drawImage(img, 0, 0, w, h);
        resolve(cv.toDataURL("image/jpeg", 0.82));
      };
      img.src = String(reader.result || "");
    };
    reader.readAsDataURL(file);
  });
}

function BotAvatar({ bot, size = 44 }: { bot?: CheckersBot; size?: number }) {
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
          background: "rgba(24,12,24,.85)",
          flexShrink: 0,
          border: `1.5px solid ${bot.accent || "rgba(239,68,68,.5)"}`,
          boxShadow: "0 4px 16px rgba(0,0,0,.45)",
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
        theme: p?.theme in BOARD_THEMES ? p.theme : "crimson",
        sound: p?.sound !== false,
        evalBar: p?.evalBar !== false,
        challengePerm: p?.challengePerm === "nobody" ? "nobody" : "everyone",
      };
    }
  } catch {}
  return { theme: "crimson", sound: true, evalBar: true, challengePerm: "everyone" };
}

function savePrefs(p: { theme: BoardThemeId; sound: boolean; evalBar: boolean; challengePerm: ChallengePerm }) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {}
}

let sfxCtx: AudioContext | null = null;
function playSfx(kind: "move" | "cap" | "king" | "over" | "good" | "bad", enabled: boolean) {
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
    if (kind === "move") tone(210, 0.06, "triangle", 0.08);
    else if (kind === "cap") { tone(150, 0.08, "sawtooth", 0.07); tone(90, 0.09, "triangle", 0.09, 0.03); }
    else if (kind === "king") { tone(523, 0.09, "sine", 0.09); tone(659, 0.1, "sine", 0.08, 0.07); tone(784, 0.14, "sine", 0.08, 0.14); }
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
  fetch("/api/checkers/leaderboard", {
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
      playerMoves: Math.max(1, rec.moves - 3), // exclude the 3 randomized ballot moves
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

// 1:1 CookieChess UI cloned with Dark Black + Deep Red + Purple galaxy gradient & Red accents!
const CSS = `
.ck-root{position:fixed;inset:0;z-index:10060;display:flex;flex-direction:column;color:#fdf2f4;font-family:"Lexend",system-ui,sans-serif;background:radial-gradient(ellipse at 18% 24%,rgba(185,28,28,.48),transparent 55%),radial-gradient(ellipse at 84% 72%,rgba(124,58,237,.44),transparent 55%),radial-gradient(ellipse at 50% 105%,rgba(220,38,38,.28),transparent 60%),#050308;--ckb:min(calc(100vh - 235px),calc(100vw - 440px),720px);--ckl:#f1e4e8;--ckd:#4b1d30}
.ck-stars{position:absolute;inset:0;z-index:0}
.ck-topbar{position:relative;z-index:2;display:flex;align-items:center;justify-content:space-between;padding:12px 22px 6px;max-width:1160px;width:100%;margin:0 auto;box-sizing:border-box}
.ck-brand-sm{font-size:21px;font-weight:300;letter-spacing:-.02em;cursor:pointer;color:#f8ecef;background:none;border:none;font-family:inherit;padding:0;display:flex;align-items:center;gap:8px}
.ck-brand-sm b{font-weight:600;color:#ef4444;text-shadow:0 0 18px rgba(239,68,68,.55)}
.ck-topmeta{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.ck-chip{display:inline-flex;align-items:center;gap:6px;padding:6px 12px;border-radius:999px;background:rgba(24,10,22,.68);border:1px solid rgba(255,255,255,.1);font-size:12.5px;color:#e7cfd8;backdrop-filter:blur(10px)}
.ck-chip b{color:#fff}
.ck-chip i{color:#ef4444}
.ck-main{position:relative;z-index:1;flex:1;min-height:0;overflow:auto;padding:10px 22px 96px}
.ck-wrap{max-width:1120px;margin:0 auto}
.ck-pagehead{margin-bottom:20px}
.ck-h1{font-size:32px;font-weight:300;letter-spacing:-.02em;margin:0 0 6px;color:#fff4f6}
.ck-h1 b{font-weight:600;color:#ef4444;text-shadow:0 0 22px rgba(239,68,68,.46)}
.ck-sub{color:#b59aa6;font-size:14px;margin:0}
.ck-sec{font-size:12px;text-transform:uppercase;letter-spacing:.12em;color:#a88a98;font-weight:700;margin:22px 0 10px;display:flex;align-items:center;gap:10px}
.ck-sec::after{content:"";flex:1;height:1px;background:linear-gradient(90deg,rgba(255,255,255,.13),transparent)}
.ck-glass{background:rgba(20,9,20,.64);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border:1px solid rgba(255,255,255,.09);border-radius:16px}
.ck-btn{background:linear-gradient(180deg,#f87171,#dc2626);color:#fff;border:none;border-radius:999px;padding:12px 24px;font-size:15px;font-weight:700;cursor:pointer;font-family:inherit;display:inline-flex;align-items:center;gap:8px;box-shadow:0 6px 24px rgba(239,68,68,.35);transition:transform .12s,filter .12s}
.ck-btn:hover{filter:brightness(1.08);transform:translateY(-1px)}
.ck-btn:active{transform:translateY(1px)}
.ck-btn.sec{background:rgba(255,255,255,.07);color:#f9ebee;border:1px solid rgba(255,255,255,.13);box-shadow:none}
.ck-btn.sec:hover{background:rgba(255,255,255,.12);border-color:rgba(255,255,255,.22)}
.ck-btn.red{background:rgba(239,68,68,.2);color:#fca5a5;border:1px solid rgba(239,68,68,.42);box-shadow:none}
.ck-btn.sm{padding:7px 14px;font-size:13px}
.ck-btn:disabled{opacity:.42;cursor:not-allowed;transform:none}
.ck-home{min-height:calc(100vh - 130px);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:24px;text-align:center}
.ck-word{font-size:clamp(50px,9.8vw,104px);font-weight:300;letter-spacing:-.035em;line-height:1;margin:0;color:#fff2f4;text-shadow:0 0 42px rgba(185,28,28,.55)}
.ck-word b{font-weight:500;color:#ef4444;text-shadow:0 0 38px rgba(239,68,68,.65)}
.ck-tag{color:#bfa5b0;font-size:15px;margin:-10px 0 2px;font-weight:400}
.ck-pills{display:flex;gap:12px;flex-wrap:wrap;justify-content:center}
.ck-pillbtn{display:flex;align-items:center;gap:9px;padding:11px 22px;border-radius:999px;background:rgba(22,10,20,.64);border:1px solid rgba(255,255,255,.13);color:#fff2f4;font-size:15px;font-weight:500;cursor:pointer;font-family:inherit;backdrop-filter:blur(10px);transition:all .16s}
.ck-pillbtn:hover{background:rgba(239,68,68,.2);border-color:rgba(239,68,68,.58);transform:translateY(-2px);box-shadow:0 8px 24px rgba(239,68,68,.22)}
.ck-pillbtn i{color:#ef4444;font-size:14px}
.ck-home-mini{display:flex;gap:10px;flex-wrap:wrap;justify-content:center;margin-top:8px}
.ck-dock{position:absolute;left:50%;bottom:16px;transform:translateX(-50%);z-index:10;display:flex;gap:4px;padding:6px;border-radius:16px;background:rgba(16,7,16,.82);border:1px solid rgba(255,255,255,.12);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);box-shadow:0 12px 36px rgba(0,0,0,.55)}
.ck-dbtn{width:44px;height:38px;border:none;border-radius:10px;background:transparent;color:#b899a6;font-size:16px;cursor:pointer;position:relative;transition:all .14s}
.ck-dbtn:hover{background:rgba(255,255,255,.08);color:#fff}
.ck-dbtn.on{background:rgba(239,68,68,.22);color:#f87171;box-shadow:inset 0 0 0 1px rgba(239,68,68,.45)}
.ck-badge{position:absolute;top:4px;right:4px;min-width:15px;height:15px;padding:0 4px;border-radius:999px;background:#ef4444;color:#fff;font-size:10px;font-weight:800;display:flex;align-items:center;justify-content:center}
.ck-banner{padding:12px 16px;border-radius:14px;background:rgba(28,10,22,.78);border:1px solid rgba(239,68,68,.45);display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px;backdrop-filter:blur(10px)}
.ck-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(235px,1fr));gap:12px}
.ck-card{background:rgba(20,9,20,.64);border:1px solid rgba(255,255,255,.09);border-radius:16px;padding:16px;cursor:pointer;text-align:left;color:#fff;font-family:inherit;backdrop-filter:blur(12px);transition:all .16s;display:flex;flex-direction:column;gap:6px}
.ck-card:hover{background:rgba(36,14,30,.76);border-color:rgba(255,255,255,.2);transform:translateY(-2px)}
.ck-card.on{border-color:#ef4444;background:rgba(52,14,24,.72);box-shadow:0 0 26px rgba(239,68,68,.22)}
.ck-card-top{display:flex;align-items:center;justify-content:space-between;gap:8px}
.ck-card .big{font-size:32px;line-height:1}
.ck-card b{font-size:16px;font-weight:600}
.ck-card p{margin:0;color:#b59aa6;font-size:12.5px;line-height:1.45}
.ck-pill{display:inline-flex;align-items:center;gap:4px;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.1);border-radius:999px;padding:2px 9px;font-size:11.5px;font-weight:700;color:#e7cfd8}
.ck-pill.g{background:rgba(239,68,68,.2);border-color:rgba(239,68,68,.45);color:#fca5a5}
.ck-pill.p{background:rgba(168,85,247,.18);border-color:rgba(168,85,247,.4);color:#e9d5ff}
.ck-row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
.ck-tc{background:rgba(24,10,22,.66);border:1px solid rgba(255,255,255,.11);color:#fff2f4;border-radius:14px;padding:12px 18px;font-weight:700;font-size:15px;cursor:pointer;font-family:inherit;backdrop-filter:blur(10px);transition:all .14s;display:inline-flex;flex-direction:column;align-items:flex-start;gap:2px}
.ck-tc:hover{border-color:rgba(255,255,255,.25)}
.ck-tc small{color:#b59aa6;font-size:11px;font-weight:500}
.ck-tc.on{border-color:#ef4444;background:rgba(239,68,68,.18);box-shadow:0 0 18px rgba(239,68,68,.2)}
.ck-input{background:rgba(14,6,14,.74);border:1px solid rgba(255,255,255,.14);color:#fff;border-radius:999px;padding:10px 16px;font-size:14px;font-family:inherit;min-width:210px;outline:none}
.ck-input:focus{border-color:#ef4444}
.ck-spin{width:22px;height:22px;border:3px solid rgba(255,255,255,.15);border-top-color:#ef4444;border-radius:50%;animation:ckspin .85s linear infinite}
@keyframes ckspin{to{transform:rotate(360deg)}}
.ck-game{display:flex;gap:16px;justify-content:center;align-items:flex-start;flex-wrap:wrap}
.ck-boardrow{display:flex;gap:10px;align-items:stretch}
.ck-eval{width:24px;height:var(--ckb);border-radius:6px;overflow:hidden;background:#1c1420;border:1px solid rgba(255,255,255,.12);position:relative;display:flex;flex-direction:column;justify-content:flex-end;flex-shrink:0}
.ck-eval-fill{width:100%;background:linear-gradient(180deg,#f87171,#dc2626);transition:height .35s ease}
.ck-eval-lbl{position:absolute;left:0;right:0;text-align:center;font-size:9px;font-weight:800;pointer-events:none;padding:2px 0}
.ck-boardcol{display:flex;flex-direction:column;gap:8px;width:var(--ckb)}
.ck-board{width:var(--ckb);height:var(--ckb);container-type:size;position:relative;display:grid;grid-template-columns:repeat(8,1fr);grid-template-rows:repeat(8,1fr);border-radius:10px;overflow:hidden;user-select:none;-webkit-user-select:none;touch-action:none;box-shadow:0 16px 48px rgba(0,0,0,.65),0 0 0 1px rgba(255,255,255,.13)}
.ck-sq{position:relative;display:flex;align-items:center;justify-content:center}
.ck-l{background:var(--ckl)}.ck-d{background:var(--ckd)}
.ck-ov{position:absolute;inset:0;pointer-events:none}
.ck-last{background:rgba(250,204,21,.34)}
.ck-sel{background:rgba(239,68,68,.52)}
.ck-must{box-shadow:inset 0 0 0 3px rgba(250,204,21,.88)}
.ck-hintsq{background:rgba(56,189,248,.52)}
.ck-mark{background:rgba(239,68,68,.48);box-shadow:inset 0 0 0 3px #fca5a5;animation:ckpulse 1.3s ease-in-out infinite}
.ck-picked{background:rgba(168,85,247,.55);box-shadow:inset 0 0 0 3px #e9d5ff}
.ck-pick-ok{background:rgba(34,197,94,.62);box-shadow:inset 0 0 0 3px #bbf7d0}
.ck-pick-bad{background:rgba(239,68,68,.58);box-shadow:inset 0 0 0 3px #fecaca}
@keyframes ckpulse{50%{opacity:.52}}
.ck-dot::after{content:"";position:absolute;left:50%;top:50%;width:30%;height:30%;transform:translate(-50%,-50%);border-radius:50%;background:rgba(255,255,255,.36);box-shadow:0 0 10px rgba(0,0,0,.4)}
.ck-hop::after{content:"";position:absolute;left:50%;top:50%;width:22%;height:22%;transform:translate(-50%,-50%);border-radius:50%;background:rgba(250,204,21,.75)}
.ck-disc{position:relative;width:78%;height:78%;border-radius:50%;z-index:2;display:flex;align-items:center;justify-content:center;transition:transform .12s;box-sizing:border-box}
.ck-disc.mine{cursor:grab}
.ck-disc.mine:hover{transform:scale(1.06)}
.ck-disc.r{background:radial-gradient(circle at 32% 28%,#ff6b6b 0%,#dc2626 52%,#7f1d1d 100%);border:2px solid #fca5a5;box-shadow:0 4px 10px rgba(0,0,0,.62),inset 0 0 0 4px rgba(127,29,29,.55),inset 0 2px 4px rgba(255,255,255,.35)}
.ck-disc.w{background:radial-gradient(circle at 32% 28%,#ffffff 0%,#e7dfd5 58%,#b8a898 100%);border:2px solid #fff;box-shadow:0 4px 10px rgba(0,0,0,.58),inset 0 0 0 4px rgba(140,120,105,.35),inset 0 2px 4px rgba(255,255,255,.85)}
.ck-crown{font-size:4.6cqw;line-height:1;filter:drop-shadow(0 1px 2px rgba(0,0,0,.65))}
.ck-disc.r .ck-crown{color:#fde047}
.ck-disc.w .ck-crown{color:#b45309}
.ck-pdn{position:absolute;left:4%;top:2%;font-size:1.75cqw;font-weight:700;color:rgba(255,255,255,.45);pointer-events:none;z-index:1}
.ck-ghost{position:fixed;pointer-events:none;z-index:10100;transform:translate(-50%,-55%)}
.ck-pbar{display:flex;align-items:center;gap:10px;padding:6px 10px;border-radius:12px;background:rgba(20,9,20,.62);border:1px solid rgba(255,255,255,.08);backdrop-filter:blur(10px)}
.ck-av{width:34px;height:34px;border-radius:9px;background:rgba(255,255,255,.08);display:flex;align-items:center;justify-content:center;font-size:18px;flex-shrink:0}
.ck-pname{font-weight:700;font-size:14px;line-height:1.15}
.ck-prat{color:#b59aa6;font-weight:500;font-size:12.5px}
.ck-cap{font-size:12px;color:#e7cfd8;min-height:16px}
.ck-clock{margin-left:auto;background:rgba(255,255,255,.07);padding:5px 12px;border-radius:8px;font-weight:800;font-variant-numeric:tabular-nums;font-size:18px;min-width:74px;text-align:center}
.ck-clock.on{background:#fff2f4;color:#12060c}.ck-clock.low{color:#f87171}
.ck-panel{width:350px;max-width:100%;background:rgba(20,9,20,.68);border:1px solid rgba(255,255,255,.1);border-radius:16px;display:flex;flex-direction:column;overflow:hidden;height:calc(var(--ckb) + 106px);backdrop-filter:blur(12px)}
.ck-phead{padding:12px 14px;font-weight:700;border-bottom:1px solid rgba(255,255,255,.08);display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.ck-ballot{padding:7px 12px;font-size:11.5px;color:#fecdd3;background:linear-gradient(90deg,rgba(239,68,68,.16),rgba(124,58,237,.16));border-bottom:1px solid rgba(255,255,255,.08);display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.ck-scrubber{display:flex;gap:4px;padding:6px 10px;border-bottom:1px solid rgba(255,255,255,.07);background:rgba(0,0,0,.22)}
.ck-scrubber button{flex:1;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.08);color:#f3dce2;border-radius:7px;padding:5px;cursor:pointer;font-size:12px;font-family:inherit}
.ck-scrubber button:hover:not(:disabled){background:rgba(239,68,68,.2);border-color:rgba(239,68,68,.45)}
.ck-scrubber button:disabled{opacity:.35;cursor:default}
.ck-moves{flex:1;overflow-y:auto;padding:8px 10px;font-size:13.5px;font-weight:600}
.ck-mrow{display:grid;grid-template-columns:36px 1fr 1fr;padding:3px 4px;border-radius:6px}
.ck-mrow:nth-child(odd){background:rgba(255,255,255,.03)}
.ck-mn{color:#967a87}
.ck-mv{cursor:pointer;padding:1px 6px;border-radius:5px;background:none;border:none;color:#fff2f4;text-align:left;font:inherit}
.ck-mv:hover{background:rgba(255,255,255,.08)}
.ck-mv.cur{background:rgba(239,68,68,.28);color:#fecaca}
.ck-mv.auto{color:#d8b4fe}
.ck-pfoot{padding:10px;border-top:1px solid rgba(255,255,255,.08);display:flex;gap:6px;flex-wrap:wrap}
.ck-status{padding:8px 14px;font-size:13px;color:#e7cfd8;border-top:1px solid rgba(255,255,255,.08);display:flex;align-items:center;justify-content:space-between;gap:8px}
.ck-over{padding:16px;text-align:center;background:rgba(239,68,68,.1);border-top:1px solid rgba(239,68,68,.32)}
.ck-over h3{margin:0 0 4px;font-size:21px}
.ck-stats-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-bottom:16px}
.ck-stat{background:rgba(20,9,20,.64);border:1px solid rgba(255,255,255,.09);border-radius:14px;padding:15px;backdrop-filter:blur(12px)}
.ck-stat .n{font-size:28px;font-weight:700;color:#fff}.ck-stat .l{color:#b59aa6;font-size:12.5px;font-weight:500;margin-top:2px}
.ck-bar{height:10px;border-radius:999px;overflow:hidden;display:flex;background:rgba(255,255,255,.08);margin-top:10px}
.ck-table-wrap{background:rgba(20,9,20,.64);border:1px solid rgba(255,255,255,.09);border-radius:16px;overflow:hidden;backdrop-filter:blur(12px)}
.ck-table{width:100%;border-collapse:collapse;font-size:13.5px}
.ck-table td,.ck-table th{padding:10px 14px;text-align:left;border-bottom:1px solid rgba(255,255,255,.07)}
.ck-table th{color:#b59aa6;font-size:11px;text-transform:uppercase;letter-spacing:.08em;background:rgba(255,255,255,.03)}
.ck-table tr:last-child td{border-bottom:none}
.ck-win{color:#4ade80;font-weight:700}.ck-loss{color:#f87171;font-weight:700}.ck-draw{color:#e7cfd8;font-weight:700}
.ck-lb-me{background:rgba(239,68,68,.16)}
.ck-podium{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin-bottom:16px}
.ck-pod{background:rgba(22,9,22,.7);border:1px solid rgba(255,255,255,.1);border-radius:16px;padding:16px;text-align:center;backdrop-filter:blur(12px)}
.ck-pod.first{border-color:rgba(250,204,21,.55);box-shadow:0 0 28px rgba(250,204,21,.16)}
.ck-lesson{display:flex;gap:18px;justify-content:center;align-items:flex-start;flex-wrap:wrap}
.ck-lbox{width:380px;max-width:100%;background:rgba(22,9,22,.7);border:1px solid rgba(255,255,255,.1);border-radius:16px;padding:20px;display:flex;flex-direction:column;gap:14px;backdrop-filter:blur(12px)}
.ck-lbox .t{font-size:15px;line-height:1.6;color:#f8e9ed}
.ck-prog{height:8px;background:rgba(255,255,255,.1);border-radius:999px;overflow:hidden}
.ck-prog>div{height:100%;background:linear-gradient(90deg,#dc2626,#f87171);transition:width .3s}
.ck-quiz-opt{width:100%;text-align:left;padding:11px 14px;border-radius:12px;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.12);color:#fff2f4;font-size:14px;font-family:inherit;cursor:pointer;transition:all .14s}
.ck-quiz-opt:hover:not(:disabled){background:rgba(255,255,255,.1);border-color:rgba(255,255,255,.24)}
.ck-quiz-opt.ok{background:rgba(34,197,94,.2);border-color:#4ade80;color:#bbf7d0}
.ck-quiz-opt.bad{background:rgba(239,68,68,.24);border-color:#f87171;color:#fecaca}
.ck-good{color:#86efac;font-weight:700;font-size:14px}.ck-bad{color:#fca5a5;font-weight:700;font-size:14px}
.ck-talk{padding:10px 12px;border-bottom:1px solid rgba(255,255,255,.08);background:linear-gradient(135deg,rgba(239,68,68,.12),rgba(124,58,237,.14));display:flex;gap:10px;align-items:flex-start}
.ck-talk-bubble{flex:1;min-width:0;font-size:13px;line-height:1.45;color:#fff2f4}
.ck-talk-name{font-size:11px;font-weight:700;color:#fca5a5;text-transform:uppercase;letter-spacing:.06em;margin-bottom:2px;display:flex;align-items:center;justify-content:space-between}
.ck-creator{padding:20px;margin-bottom:18px;display:grid;grid-template-columns:150px 1fr;gap:18px;align-items:start}
.ck-textarea{background:rgba(14,6,14,.74);border:1px solid rgba(255,255,255,.14);color:#fff;border-radius:14px;padding:10px 14px;font-size:13.5px;font-family:inherit;width:100%;box-sizing:border-box;resize:vertical;min-height:68px;outline:none}
.ck-textarea:focus{border-color:#ef4444}
@media (max-width:700px){.ck-creator{grid-template-columns:1fr}}
@media (max-width:900px){
.ck-root{--ckb:min(calc(100vw - 50px),calc(100vh - 420px))}
.ck-main{padding:10px 10px 90px}
.ck-panel{height:310px;width:calc(var(--ckb) + 34px)}
.ck-lbox{width:var(--ckb)}
}
`;

// ───────────────────────── Checkers Board ─────────────────────────

interface BoardProps {
  pos: CheckersPosition;
  orientation: CheckersColor;
  playAs: CheckersColor | null;
  lastMove?: CheckersMove | null;
  hint?: CheckersMove | null;
  marks?: number[];
  pickMode?: boolean;
  picked?: number[];
  pickFeedback?: { ok: number[]; bad: number[] } | null;
  onPickToggle?: (sq: number) => void;
  disabled?: boolean;
  onMove: (m: CheckersMove) => void;
}

function CheckersBoard(p: BoardProps) {
  const legal = useMemo(() => legalMoves(p.pos), [p.pos]);
  const mustJump = legal.length > 0 && legal[0].captures.length > 0;
  const mustFromSet = useMemo(
    () => (mustJump ? new Set(legal.map((m) => m.from)) : new Set<number>()),
    [legal, mustJump],
  );
  const [sel, setSel] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ sq: number; x: number; y: number; sx: number; sy: number; moved: boolean; wasSel: boolean } | null>(null);
  const ref = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef(drag);
  dragRef.current = drag;

  useEffect(() => {
    setSel(null);
    setDrag(null);
  }, [p.pos]);

  const canMove = !p.pickMode && !p.disabled && p.playAs !== null && p.playAs === p.pos.turn;
  const targets = useMemo(() => (sel == null ? [] : legal.filter((m) => m.from === sel)), [sel, legal]);
  const intermediateHops = useMemo(() => {
    const s = new Set<number>();
    for (const m of targets) {
      for (let i = 1; i < m.path.length - 1; i++) s.add(m.path[i]);
    }
    return s;
  }, [targets]);

  const tryMove = (from: number, to: number): boolean => {
    const c = legal.filter((m) => m.from === from && m.to === to);
    if (!c.length) return false;
    // If multiple jump paths share the same start/end, pick the one capturing most pieces
    c.sort((a, b) => b.captures.length - a.captures.length);
    p.onMove(c[0]);
    setSel(null);
    return true;
  };

  const sqFromPt = (x: number, y: number): number | null => {
    const el = ref.current;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const col = Math.floor(((x - r.left) / r.width) * 8);
    const row = Math.floor(((y - r.top) / r.height) * 8);
    if (col < 0 || col > 7 || row < 0 || row > 7) return null;
    return p.orientation === "r" ? row * 8 + col : (7 - row) * 8 + (7 - col);
  };

  useEffect(() => {
    if (!drag) return;
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const moved = d.moved || Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 5;
      setDrag({ ...d, x: e.clientX, y: e.clientY, moved });
    };
    const onUp = (e: PointerEvent) => {
      const d = dragRef.current;
      setDrag(null);
      if (!d) return;
      const to = sqFromPt(e.clientX, e.clientY);
      if (d.moved && to !== null && to !== d.sq) {
        tryMove(d.sq, to);
      } else if (!d.moved && d.wasSel) {
        setSel(null);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [Boolean(drag), legal]);

  const onSqDown = (sq: number, e: PointerEvent) => {
    if (e.button !== 0) return;
    if (p.pickMode) {
      p.onPickToggle?.(sq);
      return;
    }
    if (!canMove) return;
    if (sel !== null && tryMove(sel, sq)) return;
    const piece = p.pos.board[sq];
    if (piece && piece[0] === p.playAs && legal.some((m) => m.from === sq)) {
      const wasSel = sel === sq;
      setSel(sq);
      setDrag({ sq, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, moved: false, wasSel });
    } else {
      setSel(null);
    }
  };

  const targetSet = new Set(targets.map((m) => m.to));
  const markSet = new Set(p.marks || []);
  const pickedSet = new Set(p.picked || []);
  const okSet = new Set(p.pickFeedback?.ok || []);
  const badSet = new Set(p.pickFeedback?.bad || []);
  const cells: number[] = [];
  for (let dr = 0; dr < 8; dr++) {
    for (let dc = 0; dc < 8; dc++) {
      cells.push(p.orientation === "r" ? dr * 8 + dc : (7 - dr) * 8 + (7 - dc));
    }
  }
  const boardPx = ref.current?.getBoundingClientRect().width || 480;

  return (
    <div ref={ref} class="ck-board">
      {cells.map((sq) => {
        const dark = isDarkSq(sq);
        const piece = p.pos.board[sq];
        const pdn = dark ? sqToPdn(sq) : 0;
        const isLast = p.lastMove && (p.lastMove.from === sq || p.lastMove.to === sq);
        const isHint = p.hint && (p.hint.from === sq || p.hint.to === sq);
        const isTarget = targetSet.has(sq);
        const isHop = !isTarget && intermediateHops.has(sq);
        const draggingThis = drag && drag.moved && drag.sq === sq;
        const mine = canMove && piece && piece[0] === p.playAs && legal.some((m) => m.from === sq);
        const mustHere = canMove && mustJump && mustFromSet.has(sq);

        return (
          <div
            key={sq}
            class={`ck-sq ${dark ? "ck-d" : "ck-l"}${isTarget ? " ck-dot" : ""}${isHop ? " ck-hop" : ""}`}
            style={p.pickMode && dark ? { cursor: "pointer" } : undefined}
            onPointerDown={(e) => onSqDown(sq, e)}
          >
            {pdn > 0 && <span class="ck-pdn">{pdn}</span>}
            {isLast && <div class="ck-ov ck-last" />}
            {sel === sq && <div class="ck-ov ck-sel" />}
            {mustHere && sel !== sq && <div class="ck-ov ck-must" />}
            {isHint && <div class="ck-ov ck-hintsq" />}
            {markSet.has(sq) && <div class="ck-ov ck-mark" />}
            {pickedSet.has(sq) && !okSet.has(sq) && !badSet.has(sq) && <div class="ck-ov ck-picked" />}
            {okSet.has(sq) && <div class="ck-ov ck-pick-ok" />}
            {badSet.has(sq) && <div class="ck-ov ck-pick-bad" />}
            {piece && !draggingThis && (
              <div class={`ck-disc ${piece[0]}${mine ? " mine" : ""}`}>
                {piece[1] === "k" && <i class="fa-solid fa-crown ck-crown" />}
              </div>
            )}
          </div>
        );
      })}
      {drag && drag.moved && p.pos.board[drag.sq] && (
        <div
          class="ck-ghost"
          style={{
            left: drag.x,
            top: drag.y,
            width: Math.round(boardPx * 0.1),
            height: Math.round(boardPx * 0.1),
          }}
        >
          <div
            class={`ck-disc ${p.pos.board[drag.sq][0]}`}
            style={{ width: "100%", height: "100%" }}
          >
            {p.pos.board[drag.sq][1] === "k" && <i class="fa-solid fa-crown ck-crown" />}
          </div>
        </div>
      )}
    </div>
  );
}

// ───────────────────────── Game View ─────────────────────────

function fmtClock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function parseTC(tc: string): { base: number; inc: number } {
  const [m, i] = tc.split("+").map((x) => parseInt(x, 10) || 0);
  return { base: Math.max(1, m) * 60000, inc: i * 1000 };
}

function GameView(props: {
  cfg: GameCfg;
  soundOn: boolean;
  evalBarOn: boolean;
  onToggleSound: () => void;
  onToggleEval: () => void;
  boardTheme: BoardThemeId;
  onChangeTheme: (t: BoardThemeId) => void;
  onExit: () => void;
}) {
  const { cfg } = props;
  const tc = cfg.tc ? parseTC(cfg.tc) : null;

  // Generate Competitive 3-Move Opening (both sides' first 3 moves randomized!)
  const opening = useMemo(() => generateCompetitiveOpening(cfg.ballotSeed), [cfg.key, cfg.ballotSeed]);

  const initialHistory = useMemo(() => {
    const poses: CheckersPosition[] = [opening.startPos];
    let c = opening.startPos;
    for (const om of opening.moves) {
      c = makeMove(c, om.m);
      poses.push(c);
    }
    return poses;
  }, [opening]);

  const [history, setHistory] = useState<CheckersPosition[]>(() => initialHistory);
  const [moves, setMoves] = useState<MoveRec[]>(() =>
    opening.moves.map((om) => ({ m: om.m, pdn: om.pdn, auto: true })),
  );
  const [viewPly, setViewPly] = useState<number | null>(null);
  const [flipped, setFlipped] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [hint, setHint] = useState<CheckersMove | null>(null);
  const [clocks, setClocks] = useState<{ r: number; w: number }>(() => ({ r: tc?.base || 0, w: tc?.base || 0 }));
  const [drawOffer, setDrawOffer] = useState(false);
  const [over, setOver] = useState<{ result: "r" | "w" | "draw"; reason: string; delta?: number; coins?: number; summary?: RatingResult } | null>(null);
  const cpLossesRef = useRef<number[]>([]);
  const [botLine, setBotLine] = useState<string>("");
  const [botTyping, setBotTyping] = useState(false);
  const botLastTalkRef = useRef<number>(0);

  const pos = history[history.length - 1];
  const shownPos = viewPly === null ? pos : history[Math.max(0, Math.min(history.length - 1, viewPly))];
  const lastMoveShown =
    viewPly === null
      ? moves[moves.length - 1]?.m || null
      : viewPly > 0
        ? moves[viewPly - 1]?.m || null
        : null;

  const posRef = useRef(pos);
  posRef.current = pos;
  const clocksRef = useRef(clocks);
  clocksRef.current = clocks;
  const overRef = useRef(over);
  overRef.current = over;
  const movesRef = useRef(moves);
  movesRef.current = moves;
  const soundRef = useRef(props.soundOn);
  soundRef.current = props.soundOn;
  const recordedRef = useRef(false);

  const sayAsBot = useCallback(
    (event: string, lastMoveStr: string, pNow: CheckersPosition, moveNum: number, force = false) => {
      if (cfg.mode !== "bot" || !cfg.bot) return;
      const now = Date.now();
      if (!force && now - botLastTalkRef.current < 4200) return;
      botLastTalkRef.current = now;
      const botColor = opposite(cfg.myColor);
      const cp = evalRedCp(pNow);
      const evalBot = botColor === "r" ? cp : -cp;
      setBotTyping(true);
      void fetchBotTalk({ bot: cfg.bot, event, lastMove: lastMoveStr, evalBot, moveNum }).then((line) => {
        setBotTyping(false);
        if (line) setBotLine(line);
      });
    },
    [cfg.mode, cfg.bot, cfg.myColor],
  );

  useEffect(() => {
    if (cfg.mode === "bot" && cfg.bot) {
      sayAsBot("start", opening.label, opening.pos, 3, true);
    }
  }, [cfg.key]);

  const finish = useCallback(
    (result: "r" | "w" | "draw", reason: string) => {
      if (recordedRef.current) return;
      recordedRef.current = true;
      playSfx("over", soundRef.current);
      const myRes: "win" | "loss" | "draw" = result === "draw" ? "draw" : result === cfg.myColor ? "win" : "loss";
      const oppName = cfg.mode === "bot" ? cfg.bot?.name || "Bot" : cfg.opp?.name || "Opponent";
      const oppElo = cfg.mode === "bot" ? cfg.bot?.elo || 1200 : cfg.opp?.rating || 800;
      const rr = recordGame(
        {
          ts: Date.now(),
          mode: cfg.mode,
          opp: oppName,
          oppElo,
          result: myRes,
          color: cfg.myColor,
          moves: Math.ceil(movesRef.current.length / 2),
          reason,
        },
        cpLossesRef.current,
      );
      const delta = rr.delta;

      let reward = 0;
      if (cfg.mode === "online" && cfg.wager && cfg.wager > 0) {
        if (myRes === "win") reward = cfg.wager * 2;
        else if (myRes === "draw") reward = cfg.wager;
      } else {
        if (myRes === "win") reward = cfg.mode === "online" ? 60 : oppElo >= 2150 ? 45 : oppElo >= 1200 ? 25 : 15;
        else if (myRes === "draw") reward = cfg.mode === "online" ? 20 : 8;
        else reward = 3;
      }
      if (reward > 0) {
        try {
          addCookieCoins(reward, `CookieCheckers ${myRes} vs ${oppName}`);
        } catch {}
      }

      bumpWeekly({
        wins: myRes === "win" ? 1 : 0,
        beat2150: myRes === "win" && oppElo >= 2150 ? 1 : 0,
        onlineGames: cfg.mode === "online" ? 1 : 0,
      });
      submitArenaScore(cfg.mode, myRes);

      if (cfg.mode === "bot") {
        const ev = myRes === "draw" ? "draw" : myRes === "win" ? "bot_loss" : "bot_win";
        sayAsBot(ev, movesRef.current[movesRef.current.length - 1]?.pdn || "", posRef.current, Math.ceil(movesRef.current.length / 2), true);
      }

      setOver({ result, reason, delta, coins: reward, summary: rr });
      setThinking(false);
    },
    [cfg, sayAsBot],
  );

  const applyMove = useCallback(
    (m: CheckersMove, fromRemote = false) => {
      const cur = posRef.current;
      const beforeCp = evalRedCp(cur);
      const pdn = moveToPDN(m);
      const next = makeMove(cur, m);
      const afterCp = evalRedCp(next);
      const nextHistory = [...history, next];
      const keys = nextHistory.map(positionKey);
      const isPlayerMove = cur.turn === cfg.myColor;

      if (isPlayerMove) {
        const beforeMe = cfg.myColor === "r" ? beforeCp : -beforeCp;
        const afterMe = cfg.myColor === "r" ? afterCp : -afterCp;
        cpLossesRef.current.push(Math.max(0, beforeMe - afterMe));
      }

      if (m.kinged) playSfx("king", soundRef.current);
      else if (m.captures.length > 0) playSfx("cap", soundRef.current);
      else playSfx("move", soundRef.current);

      if (isPlayerMove && m.captures.length >= 2) {
        bumpWeekly({ multiJumps: 1 });
      }

      setHistory(nextHistory);
      setMoves((prev) => [...prev, { m, pdn }]);
      setViewPly(null);
      setHint(null);
      setDrawOffer(false);

      let nextClocks = clocksRef.current;
      if (tc) {
        nextClocks = { ...clocksRef.current, [cur.turn]: clocksRef.current[cur.turn] + tc.inc };
        setClocks(nextClocks);
      }

      if (cfg.mode === "online" && !fromRemote && cfg.opp && cfg.gameId) {
        void post("/api/checkers/signal", {
          toClientId: cfg.opp.clientId,
          gameId: cfg.gameId,
          kind: "move",
          data: { from: m.from, to: m.to, path: m.path, clocks: nextClocks },
        });
      }

      const st = getStatus(next, keys);
      if (st.over && st.result) {
        finish(st.result, st.reason || "game over");
        return;
      }

      // Cookie AI one-way trash-talk
      if (cfg.mode === "bot" && cfg.bot) {
        const botColor = opposite(cfg.myColor);
        const beforeBot = botColor === "r" ? beforeCp : -beforeCp;
        const afterBot = botColor === "r" ? afterCp : -afterCp;
        const swing = afterBot - beforeBot;
        const moveNum = Math.ceil((movesRef.current.length + 1) / 2);

        if (isPlayerMove) {
          if (swing >= 140) sayAsBot("player_blunder", pdn, next, moveNum, true);
          else if (afterBot <= -200 && (swing <= -110 || Math.random() < 0.45)) sayAsBot("bot_scared", pdn, next, moveNum);
          else if (m.captures.length >= 2) sayAsBot("bot_scared", pdn, next, moveNum, true);
        } else {
          if (m.captures.length >= 2) sayAsBot("bot_multijump", pdn, next, moveNum, true);
          else if (m.kinged) sayAsBot("bot_king", pdn, next, moveNum, true);
          else if (m.captures.length === 1 && Math.random() < 0.38) sayAsBot("bot_capture", pdn, next, moveNum);
          else if (afterBot >= 220 && Math.random() < 0.25) sayAsBot("move", pdn, next, moveNum);
        }
      }
    },
    [cfg, finish, history, sayAsBot, tc],
  );

  // Bot turn
  useEffect(() => {
    if (cfg.mode !== "bot" || !cfg.bot || over || pos.turn === cfg.myColor) return;
    setThinking(true);
    const id = window.setTimeout(() => {
      const m = chooseBotMove(posRef.current, cfg.bot!);
      setThinking(false);
      if (m && !overRef.current) applyMove(m);
    }, 320);
    return () => window.clearTimeout(id);
  }, [pos, over, cfg, applyMove]);

  // Online clock tick
  useEffect(() => {
    if (!tc || over || moves.length <= opening.moves.length) return;
    const id = window.setInterval(() => {
      setClocks((prev) => {
        const turn = posRef.current.turn;
        const left = Math.max(0, prev[turn] - 250);
        if (left === 0 && !overRef.current) finish(opposite(turn), "time out");
        return { ...prev, [turn]: left };
      });
    }, 250);
    return () => window.clearInterval(id);
  }, [Boolean(tc), over, moves.length, opening.moves.length, finish]);

  // Online signal listener
  useEffect(() => {
    if (cfg.mode !== "online" || !cfg.gameId) return;
    const handler = (e: Event) => {
      const msg = (e as CustomEvent).detail;
      if (!msg || msg.type !== "checkers-event" || msg.toClientId !== getClientId()) return;
      const d = msg.data || {};
      if (d.gameId && d.gameId !== cfg.gameId) return;
      if (msg.event === "move" && typeof d.from === "number" && typeof d.to === "number") {
        const match = legalMoves(posRef.current).find((m) => m.from === d.from && m.to === d.to);
        if (match) {
          if (d.clocks) setClocks(d.clocks);
          applyMove(match, true);
        }
      } else if (msg.event === "resign") {
        finish(cfg.myColor, "opponent resigned");
      } else if (msg.event === "draw-offer") {
        setDrawOffer(true);
      } else if (msg.event === "draw-accept") {
        finish("draw", "agreement");
      }
    };
    window.addEventListener("sunshine-checkers-event", handler);
    return () => window.removeEventListener("sunshine-checkers-event", handler);
  }, [cfg, applyMove, finish]);

  const resign = () => {
    if (over) return;
    if (cfg.mode === "online" && cfg.opp && cfg.gameId) {
      void post("/api/checkers/signal", { toClientId: cfg.opp.clientId, gameId: cfg.gameId, kind: "resign" });
    }
    finish(opposite(cfg.myColor), "resignation");
  };

  const offerDraw = () => {
    if (over || cfg.mode !== "online" || !cfg.opp || !cfg.gameId) return;
    void post("/api/checkers/signal", { toClientId: cfg.opp.clientId, gameId: cfg.gameId, kind: "draw-offer" });
    toast("info", "Draw offer sent.");
  };

  const acceptDraw = () => {
    if (over || !cfg.opp || !cfg.gameId) return;
    void post("/api/checkers/signal", { toClientId: cfg.opp.clientId, gameId: cfg.gameId, kind: "draw-accept" });
    finish("draw", "agreement");
  };

  const undo = () => {
    if (cfg.mode !== "bot" || over || thinking) return;
    const minLen = initialHistory.length;
    if (history.length <= minLen) return;
    const back = pos.turn === cfg.myColor && history.length >= minLen + 2 ? 2 : 1;
    setHistory((h) => h.slice(0, Math.max(minLen, h.length - back)));
    setMoves((m) => m.slice(0, Math.max(opening.moves.length, m.length - back)));
    setViewPly(null);
    setHint(null);
  };

  const copyPdn = async () => {
    const hdr = `[Event "CookieCheckers 3-Move"]\n[Red "${cfg.myColor === "r" ? myName() : cfg.bot?.name || cfg.opp?.name || "Opponent"}"]\n[White "${cfg.myColor === "w" ? myName() : cfg.bot?.name || cfg.opp?.name || "Opponent"}"]\n\n`;
    const body = moves
      .map((mv, i) => (i % 2 === 0 ? `${Math.floor(i / 2) + 1}. ${mv.pdn}` : mv.pdn))
      .join(" ");
    try {
      await navigator.clipboard.writeText(hdr + body);
      toast("success", "PDN copied to clipboard!");
    } catch {
      toast("error", "Could not copy PDN");
    }
  };

  const orientation: CheckersColor = flipped ? opposite(cfg.myColor) : cfg.myColor;
  const topColor = opposite(orientation);
  const botColor = orientation;
  const counts = useMemo(() => countPieces(shownPos.board), [shownPos]);
  const evalCp = useMemo(() => evalRedCp(shownPos), [shownPos]);
  const redPct = Math.max(4, Math.min(96, 50 + (Math.tanh(evalCp / 380) * 46)));
  const evalLbl = `${evalCp >= 0 ? "+" : ""}${(evalCp / 100).toFixed(1)}`;
  const activePly = viewPly === null ? moves.length : viewPly;
  const mandatoryNow = !over && viewPly === null && pos.turn === cfg.myColor && hasMandatoryCapture(pos);

  const playerInfo = (c: CheckersColor) => {
    const isMe = c === cfg.myColor;
    const stats = loadStats();
    const myMen = c === "r" ? counts.rm : counts.wm;
    const myKings = c === "r" ? counts.rk : counts.wk;
    const oppCaptured = 12 - (c === "r" ? counts.wm + counts.wk : counts.rm + counts.rk);
    return {
      name: isMe ? myName() : cfg.mode === "bot" ? cfg.bot?.name || "Bot" : cfg.opp?.name || "Opponent",
      elo: isMe ? stats.rating : cfg.mode === "bot" ? cfg.bot?.displayElo || cfg.bot?.elo || 1200 : cfg.opp?.rating || 800,
      emoji: isMe ? (c === "r" ? "🔴" : "⚪") : cfg.mode === "bot" ? cfg.bot?.emoji || "🤖" : "👤",
      bot: !isMe && cfg.mode === "bot" ? cfg.bot : undefined,
      sub: `${myMen} men · ${myKings} kings · ${oppCaptured} captured`,
    };
  };
  const topP = playerInfo(topColor);
  const botP = playerInfo(botColor);

  const moveRows: { n: number; r?: { pdn: string; ply: number; auto?: boolean }; w?: { pdn: string; ply: number; auto?: boolean } }[] = [];
  for (let i = 0; i < moves.length; i += 2) {
    moveRows.push({
      n: i / 2 + 1,
      r: { pdn: moves[i].pdn, ply: i + 1, auto: moves[i].auto },
      w: moves[i + 1] ? { pdn: moves[i + 1].pdn, ply: i + 2, auto: moves[i + 1].auto } : undefined,
    });
  }

  return (
    <div class="ck-game">
      <div class="ck-boardrow">
        {props.evalBarOn && (
          <div class="ck-eval" title={`Evaluation: ${evalLbl}`}>
            <div class="ck-eval-fill" style={{ height: `${orientation === "r" ? redPct : 100 - redPct}%` }} />
            <span
              class="ck-eval-lbl"
              style={{
                top: evalCp >= 0 ? undefined : 3,
                bottom: evalCp >= 0 ? 3 : undefined,
                color: evalCp >= 0 ? "#fff" : "#f3dce2",
              }}
            >
              {evalLbl}
            </span>
          </div>
        )}
        <div class="ck-boardcol">
          <div class="ck-pbar">
            {topP.bot ? <BotAvatar bot={topP.bot} size={36} /> : <div class="ck-av">{topP.emoji}</div>}
            <div>
              <div class="ck-pname">
                {topP.name} <span class="ck-prat">({topP.elo})</span>
              </div>
              <div class="ck-cap">{topP.sub}</div>
            </div>
            {tc && (
              <div class={`ck-clock${pos.turn === topColor && !over ? " on" : ""}${clocks[topColor] < 30000 ? " low" : ""}`}>
                {fmtClock(clocks[topColor])}
              </div>
            )}
          </div>
          <CheckersBoard
            pos={shownPos}
            orientation={orientation}
            playAs={viewPly === null ? cfg.myColor : null}
            lastMove={lastMoveShown}
            hint={viewPly === null ? hint : null}
            disabled={Boolean(over) || thinking || viewPly !== null}
            onMove={(m) => applyMove(m)}
          />
          <div class="ck-pbar">
            {botP.bot ? <BotAvatar bot={botP.bot} size={36} /> : <div class="ck-av">{botP.emoji}</div>}
            <div>
              <div class="ck-pname">
                {botP.name} <span class="ck-prat">({botP.elo})</span>
              </div>
              <div class="ck-cap">{botP.sub}</div>
            </div>
            {tc && (
              <div class={`ck-clock${pos.turn === botColor && !over ? " on" : ""}${clocks[botColor] < 30000 ? " low" : ""}`}>
                {fmtClock(clocks[botColor])}
              </div>
            )}
          </div>
        </div>
      </div>

      <div class="ck-panel">
        <div class="ck-phead">
          <span>
            {cfg.mode === "bot" ? `vs ${cfg.bot?.name}` : `Online · ${cfg.tc}`}
            {cfg.wager ? ` · 🪙 ${cfg.wager * 2}` : ""}
          </span>
          <div style={{ marginLeft: "auto", display: "flex", gap: 4 }}>
            <button
              type="button"
              class="ck-btn sec sm"
              style={{ padding: "5px 8px" }}
              title="Toggle sound"
              onClick={props.onToggleSound}
            >
              <i class={`fa-solid ${props.soundOn ? "fa-volume-high" : "fa-volume-xmark"}`} />
            </button>
            <button
              type="button"
              class="ck-btn sec sm"
              style={{ padding: "5px 8px" }}
              title="Toggle eval bar"
              onClick={props.onToggleEval}
            >
              <i class="fa-solid fa-sliders" />
            </button>
            <select
              class="ck-input"
              style={{ minWidth: 0, padding: "4px 8px", fontSize: 11.5 }}
              value={props.boardTheme}
              onChange={(e) => props.onChangeTheme((e.target as HTMLSelectElement).value as BoardThemeId)}
              title="Board theme"
            >
              {(Object.keys(BOARD_THEMES) as BoardThemeId[]).map((k) => (
                <option key={k} value={k} style={{ background: "#140814" }}>
                  {BOARD_THEMES[k].name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div class="ck-ballot" title="Competitive 3-Move Checkers: both sides' first 3 moves are legally randomized">
          <i class="fa-solid fa-shuffle" style={{ color: "#f87171" }} />
          <b>3-Move Ballot:</b>
          <span>{opening.label}</span>
        </div>

        {cfg.mode === "bot" && cfg.bot && (botLine || botTyping) && (
          <div class="ck-talk">
            <BotAvatar bot={cfg.bot} size={40} />
            <div class="ck-talk-bubble">
              <div class="ck-talk-name">
                <span>{cfg.bot.name}</span>
                <span style={{ opacity: 0.65, fontSize: 10 }}>cookie ai</span>
              </div>
              <div>{botTyping && !botLine ? "thinking..." : botLine}</div>
            </div>
          </div>
        )}

        <div class="ck-scrubber">
          <button type="button" disabled={activePly === 0} onClick={() => setViewPly(0)} title="Start">
            <i class="fa-solid fa-backward-fast" />
          </button>
          <button type="button" disabled={activePly === 0} onClick={() => setViewPly(Math.max(0, activePly - 1))} title="Back">
            <i class="fa-solid fa-backward-step" />
          </button>
          <button
            type="button"
            disabled={viewPly === null}
            onClick={() => setViewPly(activePly + 1 >= moves.length ? null : activePly + 1)}
            title="Forward"
          >
            <i class="fa-solid fa-forward-step" />
          </button>
          <button type="button" disabled={viewPly === null} onClick={() => setViewPly(null)} title="Live">
            <i class="fa-solid fa-forward-fast" />
          </button>
          <button type="button" onClick={copyPdn} title="Copy PDN">
            <i class="fa-solid fa-copy" />
          </button>
        </div>

        <div class="ck-moves">
          {moveRows.map((r) => (
            <div class="ck-mrow" key={r.n}>
              <span class="ck-mn">{r.n}.</span>
              <button
                type="button"
                class={`ck-mv${activePly === r.r?.ply ? " cur" : ""}${r.r?.auto ? " auto" : ""}`}
                title={r.r?.auto ? "Randomized 3-move opening ballot" : undefined}
                onClick={() => r.r && setViewPly(r.r.ply === moves.length ? null : r.r.ply)}
              >
                {r.r?.pdn}
              </button>
              <button
                type="button"
                class={`ck-mv${activePly === r.w?.ply ? " cur" : ""}${r.w?.auto ? " auto" : ""}`}
                title={r.w?.auto ? "Randomized 3-move opening ballot" : undefined}
                onClick={() => r.w && setViewPly(r.w.ply === moves.length ? null : r.w.ply)}
              >
                {r.w?.pdn || ""}
              </button>
            </div>
          ))}
        </div>

        {drawOffer && !over && (
          <div class="ck-over">
            <div style={{ marginBottom: 8, fontWeight: 700 }}>Opponent offers a draw</div>
            <div class="ck-row" style={{ justifyContent: "center" }}>
              <button type="button" class="ck-btn sm" onClick={acceptDraw}>accept</button>
              <button type="button" class="ck-btn sec sm" onClick={() => setDrawOffer(false)}>decline</button>
            </div>
          </div>
        )}

        {over ? (
          <div class="ck-over">
            <h3>{over.result === "draw" ? "Draw" : over.result === cfg.myColor ? "Victory!" : "Defeat"}</h3>
            <div style={{ color: "#e7cfd8", fontSize: 13, marginBottom: over.summary ? 6 : 10 }}>
              {over.reason}
              {over.delta !== undefined && ` · Elo ${over.delta >= 0 ? "+" : ""}${over.delta}`}
              {over.coins ? ` · +${over.coins} 🪙` : ""}
            </div>
            {over.summary && (
              <div style={{ fontSize: 12, marginBottom: 10, display: "flex", gap: 6, justifyContent: "center", flexWrap: "wrap" }}>
                <span class="ck-pill g">{over.summary.accuracy.toFixed(1)}% accuracy</span>
                <span class="ck-pill">Perf {over.summary.perfRating}</span>
                <span class="ck-pill" style={{ color: over.summary.tier.color }}>{over.summary.tier.title}</span>
                {over.summary.note && <span class="ck-pill p">{over.summary.note}</span>}
              </div>
            )}
            <button type="button" class="ck-btn sm" onClick={props.onExit}>
              new game
            </button>
          </div>
        ) : (
          <div class="ck-status">
            <span>
              {viewPly !== null
                ? `Reviewing ply ${viewPly}/${moves.length}`
                : thinking
                  ? `${cfg.bot?.name} is calculating...`
                  : mandatoryNow
                    ? "⚡ Mandatory jump! Capture required"
                    : pos.turn === cfg.myColor
                      ? "Your move"
                      : "Opponent's move"}
            </span>
            {viewPly !== null && (
              <button type="button" class="ck-btn sm" style={{ padding: "4px 10px", fontSize: 11.5 }} onClick={() => setViewPly(null)}>
                live
              </button>
            )}
          </div>
        )}

        <div class="ck-pfoot">
          <button type="button" class="ck-btn sec sm" onClick={() => setFlipped((f) => !f)}>
            <i class="fa-solid fa-repeat" /> flip
          </button>
          {cfg.mode === "bot" && !over && (
            <>
              <button type="button" class="ck-btn sec sm" onClick={undo} disabled={history.length <= initialHistory.length || thinking}>
                <i class="fa-solid fa-rotate-left" /> undo
              </button>
              <button
                type="button"
                class="ck-btn sec sm"
                onClick={() => setHint(findHint(posRef.current))}
                disabled={thinking || pos.turn !== cfg.myColor || viewPly !== null}
              >
                <i class="fa-solid fa-lightbulb" /> hint
              </button>
            </>
          )}
          {cfg.mode === "online" && !over && (
            <button type="button" class="ck-btn sec sm" onClick={offerDraw}>½ draw</button>
          )}
          {!over && (
            <button type="button" class="ck-btn red sm" onClick={resign}>
              <i class="fa-solid fa-flag" /> resign
            </button>
          )}
          <button type="button" class="ck-btn sec sm" onClick={props.onExit} style={{ marginLeft: "auto" }}>
            leave
          </button>
        </div>
      </div>
    </div>
  );
}

// ───────────────────────── Play Bots ─────────────────────────

function BotsView(props: { onStart: (b: CheckersBot, color: "r" | "w" | "rand") => void }) {
  const [customBots, setCustomBots] = useState<CheckersBot[]>(() => loadCustomBots());
  const allBots = useMemo(() => [...CHECKERS_BOTS, ...customBots], [customBots]);
  const [selId, setSelId] = useState<string>("asalong");
  const [side, setSide] = useState<"r" | "w" | "rand">("r");
  const [showCreator, setShowCreator] = useState(false);

  const [cName, setCName] = useState("");
  const [cElo, setCElo] = useState(1400);
  const [cPreset, setCPreset] = useState(PERSONALITY_PRESETS[0].id);
  const [cPrompt, setCPrompt] = useState(PERSONALITY_PRESETS[0].prompt);
  const [cAvatar, setCAvatar] = useState<string>("");

  const sel = allBots.find((b) => b.id === selId) || CHECKERS_BOTS[0];
  const stats = loadStats();
  const beaten = new Set(stats.games.filter((g) => g.mode === "bot" && g.result === "win").map((g) => g.opp));
  const iconBots = CHECKERS_BOTS.filter((b) => b.category === "icon");
  const cookieBots = CHECKERS_BOTS.filter((b) => b.category === "cookie");

  const onFilePick = async (e: Event) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f) return;
    try {
      const url = await resizeImageToDataUrl(f, 160);
      setCAvatar(url);
    } catch {
      toast("error", "Could not read that image");
    }
  };

  const createBot = () => {
    const name = cName.trim().slice(0, 26);
    if (!name) {
      toast("error", "Give your custom bot a name!");
      return;
    }
    const elo = Math.max(250, Math.min(2650, Math.round(Number(cElo) || 1400)));
    const personality = cPrompt.trim().slice(0, 300) || PERSONALITY_PRESETS[0].prompt;
    const nb: CheckersBot = {
      id: "custom_" + Date.now().toString(36),
      name,
      elo,
      category: "custom",
      emoji: "🤖",
      avatar: cAvatar || undefined,
      accent: "#ef4444",
      blurb: personality.slice(0, 96) + (personality.length > 96 ? "…" : ""),
      personality,
      ...engineParamsForElo(elo),
    };
    const next = [nb, ...customBots];
    setCustomBots(next);
    saveCustomBots(next);
    setSelId(nb.id);
    setShowCreator(false);
    setCName("");
    setCAvatar("");
    toast("success", `Created custom checkers bot "${nb.name}" (${elo} Elo)!`);
  };

  const deleteCustom = (id: string, e: Event) => {
    e.stopPropagation();
    const next = customBots.filter((b) => b.id !== id);
    setCustomBots(next);
    saveCustomBots(next);
    if (selId === id) setSelId("asalong");
  };

  const renderCard = (b: CheckersBot) => (
    <button key={b.id} type="button" class={`ck-card${sel.id === b.id ? " on" : ""}`} onClick={() => setSelId(b.id)}>
      <div class="ck-card-top">
        <BotAvatar bot={b} size={50} />
        <div style={{ display: "flex", gap: 5, alignItems: "center" }}>
          {beaten.has(b.name) && <span class="ck-pill g"><i class="fa-solid fa-check" /></span>}
          <span class="ck-pill">{b.displayElo || b.elo}</span>
          {b.category === "custom" && (
            <span
              class="ck-pill"
              title="Delete custom bot"
              style={{ cursor: "pointer", color: "#fca5a5" }}
              onClick={(e) => deleteCustom(b.id, e)}
            >
              <i class="fa-solid fa-trash" />
            </span>
          )}
        </div>
      </div>
      <b>{b.name}</b>
      <p>{b.blurb}</p>
    </button>
  );

  return (
    <div class="ck-wrap">
      <div class="ck-pagehead" style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h1 class="ck-h1">play <b>bots</b></h1>
          <p class="ck-sub">Challenge real World Checkers Champions with randomized 3-move openings — bots roast you live via Cookie AI!</p>
        </div>
        <button type="button" class="ck-btn sec sm" onClick={() => setShowCreator((v) => !v)}>
          <i class={`fa-solid ${showCreator ? "fa-xmark" : "fa-wand-magic-sparkles"}`} />
          {showCreator ? "close creator" : "create custom bot"}
        </button>
      </div>

      {showCreator && (
        <div class="ck-glass ck-creator">
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
            <div
              style={{
                width: 112,
                height: 112,
                borderRadius: 24,
                background: "rgba(255,255,255,.06)",
                border: "2px dashed rgba(239,68,68,.5)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                overflow: "hidden",
              }}
            >
              {cAvatar ? (
                <img src={cAvatar} alt="preview" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
              ) : (
                <i class="fa-solid fa-camera" style={{ fontSize: 30, color: "#b59aa6" }} />
              )}
            </div>
            <label class="ck-btn sec sm" style={{ cursor: "pointer" }}>
              <i class="fa-solid fa-upload" /> upload pic
              <input type="file" accept="image/*" style={{ display: "none" }} onChange={onFilePick} />
            </label>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div class="ck-row">
              <input
                class="ck-input"
                style={{ flex: 1, minWidth: 180 }}
                placeholder="Bot name (e.g. Evil Coach, King Slayer...)"
                value={cName}
                maxLength={26}
                onInput={(e) => setCName((e.target as HTMLInputElement).value)}
              />
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 12.5, color: "#b59aa6" }}>Elo:</span>
                <b style={{ color: "#f87171", minWidth: 42 }}>{cElo}</b>
                <input
                  type="range"
                  min={250}
                  max={2650}
                  step={50}
                  value={cElo}
                  onInput={(e) => setCElo(Number((e.target as HTMLInputElement).value))}
                  style={{ width: 140, accentColor: "#ef4444" }}
                />
              </div>
            </div>
            <div class="ck-row" style={{ gap: 6 }}>
              {PERSONALITY_PRESETS.map((pr) => (
                <button
                  key={pr.id}
                  type="button"
                  class={`ck-btn sm ${cPreset === pr.id ? "" : "sec"}`}
                  style={{ padding: "5px 12px", fontSize: 12 }}
                  onClick={() => {
                    setCPreset(pr.id);
                    setCPrompt(pr.prompt);
                  }}
                >
                  {pr.label}
                </button>
              ))}
            </div>
            <textarea
              class="ck-textarea"
              value={cPrompt}
              maxLength={300}
              placeholder="Describe how your bot talks, roasts, or panics during the game…"
              onInput={(e) => setCPrompt((e.target as HTMLTextAreaElement).value)}
            />
            <div class="ck-row">
              <button type="button" class="ck-btn sm" onClick={createBot}>
                <i class="fa-solid fa-plus" /> save custom bot
              </button>
            </div>
          </div>
        </div>
      )}

      <div class="ck-glass" style={{ padding: 18, marginBottom: 18, display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
        <BotAvatar bot={sel} size={60} />
        <div style={{ flex: 1, minWidth: 200 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <b style={{ fontSize: 20 }}>{sel.name}</b>
            <span class="ck-pill g">{sel.displayElo || sel.elo} Elo</span>
            <span class="ck-pill p"><i class="fa-solid fa-shuffle" /> 3-Move Competitive</span>
            <span class="ck-pill"><i class="fa-solid fa-comment-dots" /> AI Trash Talk</span>
          </div>
          <div style={{ color: "#e7cfd8", fontSize: 13.5, marginTop: 4 }}>{sel.blurb}</div>
        </div>
        <div class="ck-row">
          {(["r", "rand", "w"] as const).map((s) => (
            <button key={s} type="button" class={`ck-btn sm ${side === s ? "" : "sec"}`} onClick={() => setSide(s)}>
              {s === "r" ? "🔴 red" : s === "w" ? "⚪ white" : "🎲 random"}
            </button>
          ))}
          <button type="button" class="ck-btn" onClick={() => props.onStart(sel, side)}>
            <i class="fa-solid fa-play" /> play {sel.name}
          </button>
        </div>
      </div>

      {customBots.length > 0 && (
        <>
          <div class="ck-sec">Your Custom Bots ({customBots.length})</div>
          <div class="ck-grid" style={{ marginBottom: 18 }}>{customBots.map(renderCard)}</div>
        </>
      )}

      <div class="ck-sec">World Checkers Champions &amp; Legends</div>
      <div class="ck-grid" style={{ marginBottom: 18 }}>{iconBots.map(renderCard)}</div>

      <div class="ck-sec">Cookie Originals</div>
      <div class="ck-grid">{cookieBots.map(renderCard)}</div>
    </div>
  );
}

// ───────────────────────── Play People ─────────────────────────

interface LobbyData {
  queueCount: number;
  playingNow: { clientId: string; name: string; opp: string; mode: string; rating: number; allowChallenges: string }[];
  liveMatches: { gameId: string; red: { name: string; rating: number }; white: { name: string; rating: number }; tc: string; wager?: number }[];
  onlineUsers: { name: string; game: string }[];
}

function PeopleView(props: {
  searching: string | null;
  setSearching: (v: string | null) => void;
  tcSel: string;
  setTcSel: (v: string) => void;
  challengePerm: ChallengePerm;
  onChangePerm: (v: ChallengePerm) => void;
}) {
  const [friend, setFriend] = useState("");
  const [wager, setWager] = useState(0);
  const [lobby, setLobby] = useState<LobbyData | null>(null);
  const myCoins = getCookieCoins();
  const meLower = myName().toLowerCase();

  useEffect(() => {
    let alive = true;
    const load = () => {
      fetch("/api/checkers/lobby")
        .then((r) => r.json())
        .then((d) => {
          if (alive && d?.ok) setLobby(d);
        })
        .catch(() => null);
    };
    load();
    const id = window.setInterval(load, 10000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);

  const join = async () => {
    props.setSearching(props.tcSel);
    await post("/api/checkers/queue", {
      clientId: getClientId(),
      name: myName(),
      rating: loadStats().rating,
      tc: props.tcSel,
    });
  };
  const cancel = async () => {
    props.setSearching(null);
    await post("/api/checkers/cancel", { clientId: getClientId() });
  };
  const challengeUser = async (targetName: string) => {
    const clean = targetName.trim();
    if (!clean) return;
    if (wager > 0 && myCoins < wager) {
      toast("error", `You need ${wager} Cookie Coins for that wager!`);
      return;
    }
    const r = await post("/api/checkers/challenge", {
      clientId: getClientId(),
      name: myName(),
      rating: loadStats().rating,
      toUsername: clean,
      tc: props.tcSel,
      wager,
    });
    const d = await r?.json().catch(() => null);
    if (d?.ok) {
      toast("success", `Checkers challenge sent to ${clean}${wager ? ` (${wager} coins wager)` : ""}!`);
      setFriend("");
    } else {
      toast("error", d?.error || "Could not send challenge");
    }
  };

  return (
    <div class="ck-wrap">
      <div class="ck-pagehead" style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h1 class="ck-h1">play <b>people</b></h1>
          <p class="ck-sub">Online 1v1 Competitive 3-Move Checkers! Both players get the exact same randomized 3-move opening.</p>
        </div>
        <div class="ck-row" style={{ gap: 6 }}>
          <span style={{ fontSize: 12, color: "#b59aa6" }}>Friend challenges:</span>
          <button
            type="button"
            class={`ck-btn sm ${props.challengePerm === "everyone" ? "" : "sec"}`}
            onClick={() => props.onChangePerm("everyone")}
          >
            <i class="fa-solid fa-user-check" /> allow
          </button>
          <button
            type="button"
            class={`ck-btn sm ${props.challengePerm === "nobody" ? "" : "sec"}`}
            onClick={() => props.onChangePerm("nobody")}
          >
            <i class="fa-solid fa-ban" /> block
          </button>
        </div>
      </div>

      <div class="ck-sec">Time Control &amp; Quick Match</div>
      <div class="ck-glass" style={{ padding: 20, marginBottom: 18 }}>
        <div class="ck-row" style={{ marginBottom: 16 }}>
          {TIME_CONTROLS.map((t) => (
            <button
              key={t.id}
              type="button"
              class={`ck-tc${props.tcSel === t.id ? " on" : ""}`}
              onClick={() => props.setTcSel(t.id)}
              disabled={Boolean(props.searching)}
            >
              <span><i class={`fa-solid ${t.icon}`} style={{ color: "#ef4444", marginRight: 6 }} />{t.label}</span>
              <small>{t.group}</small>
            </button>
          ))}
        </div>
        {props.searching ? (
          <div class="ck-row">
            <div class="ck-spin" />
            <span>Searching for a <b>{props.searching.replace("+", " | ")}</b> opponent…</span>
            <button type="button" class="ck-btn red sm" onClick={cancel}>cancel</button>
          </div>
        ) : (
          <div class="ck-row">
            <button type="button" class="ck-btn" onClick={join}>
              <i class="fa-solid fa-bolt" /> find opponent ({props.tcSel.replace("+", " | ")})
            </button>
            <span class="ck-pill"><i class="fa-solid fa-users" /> {lobby?.queueCount || 0} in queue</span>
            <span class="ck-pill p"><i class="fa-solid fa-shuffle" /> 3-Move Synchronized</span>
            <span class="ck-pill g"><i class="fa-solid fa-coins" /> +60 coins per online win</span>
          </div>
        )}
      </div>

      <div class="ck-sec">Challenge a Friend (with Optional Virtual Coin Wager)</div>
      <div class="ck-glass" style={{ padding: 20, marginBottom: 18 }}>
        <div class="ck-row" style={{ marginBottom: 10 }}>
          <input
            class="ck-input"
            placeholder="Friend's username..."
            value={friend}
            onInput={(e) => setFriend((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => e.key === "Enter" && challengeUser(friend)}
          />
          <button type="button" class="ck-btn sm" onClick={() => challengeUser(friend)}>
            <i class="fa-solid fa-paper-plane" /> send challenge
          </button>
        </div>
        <div class="ck-row" style={{ gap: 6 }}>
          <span style={{ fontSize: 12.5, color: "#b59aa6" }}>Virtual Coin Wager (not real money):</span>
          {[0, 25, 50, 100, 250].map((amt) => (
            <button
              key={amt}
              type="button"
              class={`ck-btn sm ${wager === amt ? "" : "sec"}`}
              style={{ padding: "5px 11px", fontSize: 12 }}
              onClick={() => setWager(amt)}
            >
              {amt === 0 ? "Free" : `🪙 ${amt}`}
            </button>
          ))}
        </div>
      </div>

      <div class="ck-sec">Playing Checkers Now ({lobby?.playingNow?.length || 0})</div>
      <div class="ck-glass" style={{ padding: 16, marginBottom: 18 }}>
        {!lobby?.playingNow?.length && !lobby?.liveMatches?.length ? (
          <div style={{ color: "#b59aa6", fontSize: 13.5 }}>No active CookieCheckers games right now — start one to appear here!</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {(lobby?.liveMatches || []).map((m) => (
              <div key={m.gameId} class="ck-row" style={{ justifyContent: "space-between", padding: "8px 10px", borderRadius: 10, background: "rgba(255,255,255,.04)" }}>
                <span>
                  <span class="ck-pill g" style={{ marginRight: 8 }}>LIVE 1v1</span>
                  <b>{m.red.name}</b> ({m.red.rating}) vs <b>{m.white.name}</b> ({m.white.rating})
                </span>
                <span class="ck-pill">{m.tc.replace("+", " | ")}{m.wager ? ` · 🪙 ${m.wager * 2}` : ""}</span>
              </div>
            ))}
            {(lobby?.playingNow || []).map((p) => (
              <div key={p.clientId} class="ck-row" style={{ justifyContent: "space-between", padding: "8px 10px", borderRadius: 10, background: "rgba(255,255,255,.03)" }}>
                <span>
                  <span class="ck-pill p" style={{ marginRight: 8 }}>{p.mode === "online" ? "ONLINE" : "VS BOT"}</span>
                  <b>{p.name}</b> ({p.rating}) {p.opp ? `playing vs ${p.opp}` : "in CookieCheckers"}
                </span>
                {p.name.toLowerCase() !== meLower && p.allowChallenges !== "nobody" && (
                  <button type="button" class="ck-btn sec sm" onClick={() => challengeUser(p.name)}>
                    <i class="fa-solid fa-swords" /> challenge
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div class="ck-sec">Online Players on Operation Cookie ({lobby?.onlineUsers?.length || 0})</div>
      <div class="ck-glass" style={{ padding: 14 }}>
        {!lobby?.onlineUsers?.length ? (
          <div style={{ color: "#b59aa6", fontSize: 13.5 }}>Sign in and invite a friend to see online players here!</div>
        ) : (
          <div class="ck-row" style={{ gap: 8 }}>
            {lobby.onlineUsers
              .filter((u) => u.name.toLowerCase() !== meLower)
              .slice(0, 24)
              .map((u) => (
                <button
                  key={u.name}
                  type="button"
                  class="ck-btn sec sm"
                  title={`Currently: ${u.game}`}
                  onClick={() => challengeUser(u.name)}
                >
                  <span style={{ width: 7, height: 7, borderRadius: "50%", background: "#ef4444", display: "inline-block" }} />
                  {u.name}
                </button>
              ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ───────────────────────── Learn Academy ─────────────────────────

function LearnView(props: { soundOn: boolean }) {
  const [active, setActive] = useState<CheckersLesson | null>(null);
  const [stepIdx, setStepIdx] = useState(0);
  const [pos, setPos] = useState<CheckersPosition>(() => startPosition());
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [doneStep, setDoneStep] = useState(false);
  const [picked, setPicked] = useState<number[]>([]);
  const [pickFeedback, setPickFeedback] = useState<{ ok: number[]; bad: number[] } | null>(null);
  const [quizSel, setQuizSel] = useState<number | null>(null);
  const [completed, setCompleted] = useState<string[]>(() => loadStats().lessons);

  const openLesson = (l: CheckersLesson) => {
    setActive(l);
    setStepIdx(0);
    setPos(l.steps[0].pos || startPosition());
    setMsg(null);
    setDoneStep(l.steps[0].kind === "info");
    setPicked([]);
    setPickFeedback(null);
    setQuizSel(null);
  };

  const goStep = (idx: number) => {
    if (!active) return;
    if (idx >= active.steps.length) {
      const s = loadStats();
      if (!s.lessons.includes(active.id)) {
        s.lessons = [...s.lessons, active.id];
        saveStats(s);
        setCompleted(s.lessons);
        bumpWeekly({ lessons: 1 });
        try {
          addCookieCoins(25, `Completed CookieCheckers lesson: ${active.title}`);
        } catch {}
        toast("success", `Lesson complete: ${active.title}! (+25 Cookie Coins)`);
      }
      setActive(null);
      return;
    }
    const st = active.steps[idx];
    setStepIdx(idx);
    setPos(st.pos || startPosition());
    setMsg(null);
    setDoneStep(st.kind === "info");
    setPicked([]);
    setPickFeedback(null);
    setQuizSel(null);
  };

  if (active) {
    const st = active.steps[stepIdx];
    const pct = Math.round(((stepIdx + (doneStep ? 1 : 0)) / active.steps.length) * 100);

    const onMove = (m: CheckersMove) => {
      if (st.kind !== "move" || doneStep) return;
      const fromPdn = sqToPdn(m.from);
      const toPdn = sqToPdn(m.to);
      const ok = Boolean(st.solution?.some((sol) => sol.fromPdn === fromPdn && sol.toPdn === toPdn));
      if (ok) {
        setPos(makeMove(pos, m));
        playSfx("good", props.soundOn);
        setMsg({ ok: true, text: `Spot on! (${moveToPDN(m)})` });
        setDoneStep(true);
      } else {
        playSfx("bad", props.soundOn);
        setMsg({ ok: false, text: "Not quite — check the highlighted square or tip and try again!" });
      }
    };

    const onPickToggle = (sq: number) => {
      if (st.kind !== "pick" || doneStep || !isDarkSq(sq)) return;
      setPickFeedback(null);
      setPicked((prev) => (prev.includes(sq) ? prev.filter((x) => x !== sq) : [...prev, sq]));
    };

    const checkPick = () => {
      if (!st.targets) return;
      const want = new Set(pdnsToSqs(st.targets));
      const ok = picked.filter((x) => want.has(x));
      const bad = picked.filter((x) => !want.has(x));
      setPickFeedback({ ok, bad });
      if (ok.length === want.size && bad.length === 0) {
        playSfx("good", props.soundOn);
        setMsg({ ok: true, text: "Perfect! You found every target square." });
        setDoneStep(true);
      } else {
        playSfx("bad", props.soundOn);
        setMsg({ ok: false, text: `You got ${ok.length}/${want.size} right${bad.length ? ` (${bad.length} wrong)` : ""}. Adjust and check again!` });
      }
    };

    const answerQuiz = (i: number) => {
      if (doneStep) return;
      setQuizSel(i);
      if (i === st.correct) {
        playSfx("good", props.soundOn);
        setMsg({ ok: true, text: st.explain || "Correct!" });
        setDoneStep(true);
      } else {
        playSfx("bad", props.soundOn);
        setMsg({ ok: false, text: "Not that one — try another answer!" });
      }
    };

    return (
      <div class="ck-wrap">
        <div class="ck-lesson">
          <div style={{ width: "var(--ckb)" }}>
            <CheckersBoard
              pos={pos}
              orientation="r"
              playAs={st.kind === "move" && !doneStep ? pos.turn : null}
              marks={doneStep ? [] : pdnsToSqs(st.marks)}
              pickMode={st.kind === "pick" && !doneStep}
              picked={picked}
              pickFeedback={pickFeedback}
              onPickToggle={onPickToggle}
              onMove={onMove}
            />
          </div>
          <div class="ck-lbox">
            <div class="ck-row" style={{ justifyContent: "space-between" }}>
              <span class="ck-pill g">{active.difficulty}</span>
              <span style={{ color: "#b59aa6", fontSize: 12.5 }}>Step {stepIdx + 1} / {active.steps.length}</span>
            </div>
            <h2 style={{ margin: 0, fontSize: 22 }}>{active.title}</h2>
            <div class="ck-prog"><div style={{ width: `${pct}%` }} /></div>
            <div class="t">{st.text}</div>
            {st.tip && (
              <div style={{ fontSize: 13, color: "#fca5a5", background: "rgba(239,68,68,.1)", border: "1px solid rgba(239,68,68,.26)", borderRadius: 10, padding: "8px 12px" }}>
                <i class="fa-solid fa-lightbulb" style={{ marginRight: 6 }} />{st.tip}
              </div>
            )}

            {st.kind === "pick" && !doneStep && (
              <div class="ck-row">
                <button type="button" class="ck-btn sm" onClick={checkPick} disabled={!picked.length}>
                  check squares ({picked.length})
                </button>
                <button type="button" class="ck-btn sec sm" onClick={() => { setPicked([]); setPickFeedback(null); }}>
                  clear
                </button>
              </div>
            )}

            {st.kind === "quiz" && st.options && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ fontWeight: 700, fontSize: 14.5 }}>{st.question}</div>
                {st.options.map((opt, i) => (
                  <button
                    key={i}
                    type="button"
                    class={`ck-quiz-opt${quizSel === i ? (i === st.correct ? " ok" : " bad") : ""}`}
                    disabled={doneStep}
                    onClick={() => answerQuiz(i)}
                  >
                    {opt}
                  </button>
                ))}
              </div>
            )}

            {msg && <div class={msg.ok ? "ck-good" : "ck-bad"}>{msg.text}</div>}

            <div class="ck-row" style={{ marginTop: "auto" }}>
              {stepIdx > 0 && (
                <button type="button" class="ck-btn sec sm" onClick={() => goStep(stepIdx - 1)}>
                  <i class="fa-solid fa-arrow-left" /> back
                </button>
              )}
              {doneStep && (
                <button type="button" class="ck-btn sm" onClick={() => goStep(stepIdx + 1)}>
                  {stepIdx + 1 >= active.steps.length ? "finish lesson (+25 🪙)" : "next step"}
                  <i class="fa-solid fa-arrow-right" />
                </button>
              )}
              <button type="button" class="ck-btn sec sm" style={{ marginLeft: "auto" }} onClick={() => setActive(null)}>
                all lessons
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const totalDone = completed.length;
  return (
    <div class="ck-wrap">
      <div class="ck-pagehead">
        <h1 class="ck-h1">checkers <b>academy</b></h1>
        <p class="ck-sub">
          Step-by-step interactive competitive checkers lessons — earn +25 Cookie Coins per lesson ({totalDone}/{CHECKERS_LESSONS.length} completed).
        </p>
      </div>
      {CHECKERS_COURSES.map((c) => {
        const list = CHECKERS_LESSONS.filter((l) => l.courseId === c.id);
        return (
          <div key={c.id}>
            <div class="ck-sec">
              <i class={`fa-solid ${c.icon}`} style={{ color: "#ef4444" }} />
              {c.title}
            </div>
            <p style={{ color: "#b59aa6", fontSize: 13, margin: "-4px 0 12px" }}>{c.subtitle}</p>
            <div class="ck-grid">
              {list.map((l) => {
                const done = completed.includes(l.id);
                return (
                  <button key={l.id} type="button" class={`ck-card${done ? " on" : ""}`} onClick={() => openLesson(l)}>
                    <div class="ck-card-top">
                      <span class="ck-pill">{l.difficulty}</span>
                      {done ? <span class="ck-pill g"><i class="fa-solid fa-check" /> Done</span> : <span class="ck-pill">~{l.minutes}m</span>}
                    </div>
                    <b>{l.title}</b>
                    <p>{l.subtitle}</p>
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

// ───────────────────────── Weekly Events & Arena ─────────────────────────

interface ArenaRow {
  name: string;
  points: number;
  wins: number;
  games: number;
  streak: number;
}

const WEEKLY_QUESTS: { id: string; title: string; target: number; reward: number; field: keyof Omit<WeeklyProgress, "weekId" | "claimed">; icon: string }[] = [
  { id: "q_wins3", title: "Win 3 games of CookieCheckers", target: 3, reward: 120, field: "wins", icon: "fa-trophy" },
  { id: "q_champ", title: "Defeat a World Champion bot (2150+ Elo)", target: 1, reward: 180, field: "beat2150", icon: "fa-crown" },
  { id: "q_multi", title: "Pull off 3 Multi-Jumps (2+ pieces in one turn)", target: 3, reward: 110, field: "multiJumps", icon: "fa-bolt" },
  { id: "q_lesson", title: "Complete 2 Checkers Academy lessons", target: 2, reward: 90, field: "lessons", icon: "fa-graduation-cap" },
  { id: "q_online", title: "Play 2 online matches against real players", target: 2, reward: 160, field: "onlineGames", icon: "fa-user-group" },
];

function EventsView(props: { onGoPlay: (tab: Tab) => void }) {
  const [arena, setArena] = useState<{ weekId: string; resetInMs: number; rows: ArenaRow[] } | null>(null);
  const [weekly, setWeekly] = useState<WeeklyProgress>(() => loadWeekly());
  const me = myName().toLowerCase();

  useEffect(() => {
    let alive = true;
    fetch("/api/checkers/events")
      .then((r) => r.json())
      .then((d) => {
        if (alive && d?.ok) setArena(d);
      })
      .catch(() => null);
    return () => {
      alive = false;
    };
  }, []);

  const claimQuest = (q: (typeof WEEKLY_QUESTS)[number]) => {
    const cur = loadWeekly();
    if (cur.claimed.includes(q.id)) return;
    if ((cur[q.field] || 0) < q.target) return;
    cur.claimed = [...cur.claimed, q.id];
    saveWeekly(cur);
    setWeekly(cur);
    try {
      addCookieCoins(q.reward, `CookieCheckers weekly quest: ${q.title}`);
    } catch {}
    toast("success", `Claimed +${q.reward} Cookie Coins!`);
  };

  const hrsLeft = arena ? Math.max(1, Math.floor(arena.resetInMs / 3600000)) : 0;
  const daysLeft = Math.floor(hrsLeft / 24);

  return (
    <div class="ck-wrap">
      <div class="ck-pagehead">
        <h1 class="ck-h1">weekly <b>events</b></h1>
        <p class="ck-sub">
          Compete in the Weekly CookieCheckers 3-Move Arena and complete quests to earn Cookie Coins across the entire site.
        </p>
      </div>

      <div class="ck-glass" style={{ padding: 20, marginBottom: 18, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 14, flexWrap: "wrap" }}>
        <div>
          <div class="ck-row" style={{ gap: 8, marginBottom: 6 }}>
            <span class="ck-pill g"><i class="fa-solid fa-fire" /> LIVE TOURNAMENT</span>
            <span class="ck-pill p">{arena?.weekId || currentWeekKey()}</span>
            {arena && <span class="ck-pill">Resets in {daysLeft > 0 ? `${daysLeft}d ${hrsLeft % 24}h` : `${hrsLeft}h`}</span>}
          </div>
          <b style={{ fontSize: 18 }}>Weekly CookieCheckers 3-Move Arena</b>
          <div style={{ color: "#e7cfd8", fontSize: 13, marginTop: 4 }}>
            Online Win: <b>+4 pts</b> · Bot Win: <b>+2 pts</b> · Draw: <b>+1 pt</b> · 3+ Win Streak Bonus: <b>+1 pt</b>
          </div>
        </div>
        <div class="ck-row">
          <button type="button" class="ck-btn sm" onClick={() => props.onGoPlay("people")}>
            <i class="fa-solid fa-bolt" /> play online (+4 pts)
          </button>
          <button type="button" class="ck-btn sec sm" onClick={() => props.onGoPlay("bots")}>
            <i class="fa-solid fa-robot" /> play bots (+2 pts)
          </button>
        </div>
      </div>

      <div class="ck-sec">Weekly Quests (Cookie Coins Rewards)</div>
      <div class="ck-grid" style={{ marginBottom: 20 }}>
        {WEEKLY_QUESTS.map((q) => {
          const val = Math.min(q.target, weekly[q.field] || 0);
          const done = val >= q.target;
          const claimed = weekly.claimed.includes(q.id);
          return (
            <div key={q.id} class={`ck-card${claimed ? " on" : ""}`} style={{ cursor: "default" }}>
              <div class="ck-card-top">
                <span class="ck-pill p"><i class={`fa-solid ${q.icon}`} /> {val}/{q.target}</span>
                <span class="ck-pill g">+{q.reward} 🪙</span>
              </div>
              <b>{q.title}</b>
              <div class="ck-prog" style={{ marginTop: 4 }}>
                <div style={{ width: `${Math.round((val / q.target) * 100)}%` }} />
              </div>
              <div style={{ marginTop: 8 }}>
                {claimed ? (
                  <span class="ck-pill g"><i class="fa-solid fa-check" /> Claimed</span>
                ) : done ? (
                  <button type="button" class="ck-btn sm" onClick={() => claimQuest(q)}>
                    claim +{q.reward} 🪙
                  </button>
                ) : (
                  <span style={{ fontSize: 12, color: "#b59aa6" }}>In progress</span>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div class="ck-sec">Weekly Arena Standings</div>
      <div class="ck-table-wrap">
        <table class="ck-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Player</th>
              <th>Points</th>
              <th>Wins</th>
              <th>Games</th>
              <th>Streak</th>
            </tr>
          </thead>
          <tbody>
            {!arena?.rows?.length ? (
              <tr>
                <td colSpan={6} style={{ color: "#b59aa6", textAlign: "center", padding: 24 }}>
                  No arena points yet this week — finish a game while signed in to take #1!
                </td>
              </tr>
            ) : (
              arena.rows.map((r, i) => (
                <tr key={r.name} class={r.name.toLowerCase() === me ? "ck-lb-me" : ""}>
                  <td><b>{i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : `#${i + 1}`}</b></td>
                  <td><b>{r.name}</b></td>
                  <td><b style={{ color: "#f87171" }}>{r.points}</b></td>
                  <td>{r.wins}</td>
                  <td>{r.games}</td>
                  <td>{r.streak > 0 ? `🔥 ${r.streak}` : "—"}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ───────────────────────── Leaderboard ─────────────────────────

interface LbRow {
  name: string;
  rating: number;
  peak: number;
  wins: number;
  losses: number;
  draws: number;
}

function LeaderboardView() {
  const [rows, setRows] = useState<LbRow[]>([]);
  const [sort, setSort] = useState<"rating" | "wins">("rating");
  const [loading, setLoading] = useState(true);
  const me = myName().toLowerCase();

  useEffect(() => {
    setLoading(true);
    fetch(`/api/checkers/leaderboard?sort=${sort}`)
      .then((r) => r.json())
      .then((d) => setRows(Array.isArray(d?.rows) ? d.rows : []))
      .catch(() => setRows([]))
      .finally(() => setLoading(false));
  }, [sort]);

  return (
    <div class="ck-wrap">
      <div class="ck-pagehead" style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h1 class="ck-h1">global <b>leaderboard</b></h1>
          <p class="ck-sub">Top CookieCheckers players across Operation Cookie. Sign in and finish a game to get ranked.</p>
        </div>
        <div class="ck-row">
          <button type="button" class={`ck-btn sm ${sort === "rating" ? "" : "sec"}`} onClick={() => setSort("rating")}>top elo</button>
          <button type="button" class={`ck-btn sm ${sort === "wins" ? "" : "sec"}`} onClick={() => setSort("wins")}>most wins</button>
        </div>
      </div>

      {rows.length >= 3 && (
        <div class="ck-podium">
          {[rows[0], rows[1], rows[2]].map((r, i) => (
            <div key={r.name} class={`ck-pod${i === 0 ? " first" : ""}`}>
              <div style={{ fontSize: 30 }}>{i === 0 ? "🥇" : i === 1 ? "🥈" : "🥉"}</div>
              <div style={{ fontWeight: 700, fontSize: 17, marginTop: 4 }}>{r.name}</div>
              <div style={{ color: "#f87171", fontWeight: 800, fontSize: 22, marginTop: 2 }}>{r.rating} Elo</div>
              <div style={{ color: "#b59aa6", fontSize: 12 }}>{r.wins}W · {r.losses}L · {r.draws}D</div>
            </div>
          ))}
        </div>
      )}

      <div class="ck-table-wrap">
        <table class="ck-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Player</th>
              <th>Rating</th>
              <th>Peak</th>
              <th>W / L / D</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={5} style={{ textAlign: "center", padding: 26, color: "#b59aa6" }}>Loading leaderboard...</td></tr>
            ) : !rows.length ? (
              <tr><td colSpan={5} style={{ textAlign: "center", padding: 26, color: "#b59aa6" }}>No ranked players yet — play a game to claim #1!</td></tr>
            ) : (
              rows.map((r, i) => (
                <tr key={r.name} class={r.name.toLowerCase() === me ? "ck-lb-me" : ""}>
                  <td><b>#{i + 1}</b></td>
                  <td><b>{r.name}</b></td>
                  <td><b style={{ color: "#f87171" }}>{r.rating}</b></td>
                  <td>{r.peak}</td>
                  <td>{r.wins} / {r.losses} / {r.draws}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ───────────────────────── Stats ─────────────────────────

function StatsView() {
  const [stats, setStats] = useState<Stats>(() => loadStats());
  const wins = stats.games.filter((g) => g.result === "win").length;
  const losses = stats.games.filter((g) => g.result === "loss").length;
  const draws = stats.games.filter((g) => g.result === "draw").length;
  const total = stats.games.length;
  const winPct = total ? Math.round((wins / total) * 100) : 0;
  const tier = getRatingTier(stats.rating);
  const accGames = stats.games.filter((g) => typeof g.accuracy === "number");
  const avgAcc = accGames.length
    ? (accGames.reduce((acc, g) => acc + (g.accuracy || 0), 0) / accGames.length).toFixed(1) + "%"
    : "–";

  const resetAll = () => {
    if (!window.confirm("Reset all CookieCheckers stats and rating on this device?")) return;
    const fresh: Stats = { rating: 800, peak: 800, games: [], lessons: [] };
    saveStats(fresh);
    setStats(fresh);
  };

  return (
    <div class="ck-wrap">
      <div class="ck-pagehead" style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h1 class="ck-h1">your <b>stats</b></h1>
          <p class="ck-sub">Rating history, match log, and Checkers Academy progress (synced automatically with CloudSync).</p>
        </div>
        <button type="button" class="ck-btn red sm" onClick={resetAll}>reset stats</button>
      </div>

      <div class="ck-stats-grid">
        <div class="ck-stat">
          <div class="n" style={{ color: "#f87171" }}>{stats.rating} <span style={{ fontSize: 13, color: "#b59aa6" }}>±{Math.round(stats.rd || 120)}</span></div>
          <div class="l"><span style={{ color: tier.color, fontWeight: 700 }}>{tier.title}</span> · Glicko-2</div>
        </div>
        <div class="ck-stat"><div class="n">{stats.peak}</div><div class="l">Peak Elo</div></div>
        <div class="ck-stat"><div class="n">{avgAcc}</div><div class="l">Avg Accuracy</div></div>
        <div class="ck-stat"><div class="n">{total}</div><div class="l">Games Played</div></div>
        <div class="ck-stat"><div class="n">{winPct}%</div><div class="l">Win Rate ({wins}W-{losses}L-{draws}D)</div></div>
        <div class="ck-stat"><div class="n">{stats.lessons.length}/{CHECKERS_LESSONS.length}</div><div class="l">Academy Lessons</div></div>
      </div>

      {total > 0 && (
        <div class="ck-glass" style={{ padding: 16, marginBottom: 18 }}>
          <div style={{ fontSize: 13, color: "#e7cfd8" }}>Win / Draw / Loss Breakdown</div>
          <div class="ck-bar">
            <div style={{ width: `${(wins / total) * 100}%`, background: "#4ade80" }} />
            <div style={{ width: `${(draws / total) * 100}%`, background: "#94a3b8" }} />
            <div style={{ width: `${(losses / total) * 100}%`, background: "#ef4444" }} />
          </div>
        </div>
      )}

      <div class="ck-sec">Recent Games</div>
      <div class="ck-table-wrap">
        <table class="ck-table">
          <thead>
            <tr>
              <th>Opponent</th>
              <th>Result</th>
              <th>Accuracy</th>
              <th>Elo</th>
              <th>Moves</th>
              <th>Reason</th>
            </tr>
          </thead>
          <tbody>
            {!stats.games.length ? (
              <tr><td colSpan={6} style={{ textAlign: "center", padding: 24, color: "#b59aa6" }}>No games played yet!</td></tr>
            ) : (
              stats.games.slice(0, 30).map((g, i) => (
                <tr key={i}>
                  <td><b>{g.opp}</b> <span style={{ color: "#b59aa6", fontSize: 12 }}>({g.oppElo})</span></td>
                  <td class={g.result === "win" ? "ck-win" : g.result === "loss" ? "ck-loss" : "ck-draw"}>{g.result.toUpperCase()}</td>
                  <td>{typeof g.accuracy === "number" ? `${g.accuracy.toFixed(1)}%` : "–"}</td>
                  <td>
                    {typeof g.delta === "number" ? (
                      <span class={g.delta >= 0 ? "ck-win" : "ck-loss"}>{g.delta >= 0 ? "+" : ""}{g.delta}</span>
                    ) : "–"}
                  </td>
                  <td>{g.moves}</td>
                  <td>{g.reason}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ───────────────────────── Main CookieCheckers Modal ─────────────────────────

export default function CheckersModal() {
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

  // Live Cookie Coins + CloudSync restore listener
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

  // Playing Now live presence
  useEffect(() => {
    const w = window as unknown as { __cookieCheckersActivity?: string };
    if (!open) {
      w.__cookieCheckersActivity = "";
      void post("/api/checkers/presence", { clientId: getClientId(), active: false });
      return;
    }
    const mode = game ? game.mode : "lobby";
    const opp = game ? (game.mode === "online" ? game.opp?.name || "player" : game.bot?.name || "bot") : "";
    w.__cookieCheckersActivity = game ? `cookiecheckers vs ${opp.toLowerCase()}` : "cookiecheckers";
    const ping = () =>
      void post("/api/checkers/presence", {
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
      w.__cookieCheckersActivity = "";
    };
  }, [open, game]);

  // Open listener + stealth ?mode=practice support for cloaked about:blank tab
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get("mode") === "practice") {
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
    window.addEventListener("sunshine:open-checkers", onOpen);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("sunshine:open-checkers", onOpen);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const openCloakedCheckers = () => {
    try {
      const helper = (window as unknown as { __openCloakedTab?: (u?: string) => boolean }).__openCloakedTab;
      if (typeof helper === "function" && helper("/?mode=practice")) {
        toast("success", "Opened CookieCheckers in a cloaked about:blank tab!");
        return;
      }
      const win = window.open("about:blank", "_blank");
      if (!win) {
        toast("error", "Allow popups to open a cloaked about:blank tab");
        return;
      }
      win.document.open();
      win.document.write(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer"><title>Home - Classroom</title><link rel="icon" href="https://www.gstatic.com/classroom/logo_square_rounded.svg"><style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;overflow:hidden;background:#050308}</style></head><body><iframe src="${window.location.origin}/?mode=practice" allow="fullscreen; autoplay; clipboard-read; clipboard-write" allowfullscreen></iframe></body></html>`,
      );
      win.document.close();
      toast("success", "Opened CookieCheckers in a cloaked about:blank tab!");
    } catch {}
  };

  const triggerPanicNow = () => {
    try {
      window.dispatchEvent(new CustomEvent("sunshine:panic-now"));
    } catch {}
  };

  useEffect(() => {
    if (!document.getElementById("ck-style")) {
      const st = document.createElement("style");
      st.id = "ck-style";
      st.textContent = CSS;
      document.head.appendChild(st);
    }
  }, []);

  // Galaxy particles (identical particles.js setup to CookieChess!)
  useEffect(() => {
    if (!everOpened) return;
    const init = () => {
      const w = window as unknown as { particlesJS?: (id: string, cfg: unknown) => void };
      if (!w.particlesJS || !document.getElementById("ck-particles")) return;
      w.particlesJS("ck-particles", {
        particles: {
          number: { value: 120, density: { enable: true, value_area: 900 } },
          color: { value: ["#ffffff", "#fca5a5", "#c084fc", "#fda4af"] },
          shape: { type: "circle" },
          opacity: { value: 0.72, random: true, anim: { enable: true, speed: 0.6, opacity_min: 0.15, sync: false } },
          size: { value: 2.2, random: true },
          line_linked: { enable: true, distance: 130, color: "#ef4444", opacity: 0.13, width: 1 },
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

  // Global checkers events (matchmaking & friend challenges)
  useEffect(() => {
    const handler = (e: Event) => {
      const msg = (e as CustomEvent).detail;
      if (!msg || msg.type !== "checkers-event") return;
      const myCid = getClientId();
      const myU = myName().toLowerCase();

      if (msg.event === "challenge" && msg.toUsername && msg.toUsername === myU) {
        if (prefsRef.current.challengePerm === "nobody") {
          const from = msg.data?.from;
          if (from?.clientId) {
            void post("/api/checkers/respond", {
              clientId: myCid,
              name: myName(),
              rating: loadStats().rating,
              challenger: from,
              tc: msg.data?.tc || "5+0",
              accept: false,
            });
          }
          return;
        }
        const d = msg.data as Challenge;
        setChallenges((prev) => [d, ...prev.filter((x) => x.from.clientId !== d.from.clientId)]);
        toast(
          "info",
          `🔴 ${d.from.name} challenged you to CookieCheckers${d.wager ? ` (${d.wager} coins wager)` : ""} — open Play → Checkers!`,
        );
      } else if (msg.event === "match" && msg.toClientId === myCid) {
        const d = msg.data;
        if (!d || d.gameId === gameIdRef.current) return;
        const wagerAmt = Math.max(0, Number(d.wager) || 0);
        if (wagerAmt > 0) {
          spendCookieCoins(wagerAmt, `CookieCheckers wager vs ${d.opponent?.name || "opponent"}`);
        }
        setSearching(null);
        setEverOpened(true);
        setOpen(true);
        setTab("people");
        setGame({
          mode: "online",
          tab: "people",
          myColor: d.color === "w" ? "w" : "r",
          tc: d.tc || "5+0",
          wager: wagerAmt,
          gameId: d.gameId,
          ballotSeed: typeof d.ballotSeed === "number" ? d.ballotSeed : undefined,
          opp: d.opponent,
          key: Date.now(),
        });
      } else if (msg.event === "challenge-declined" && msg.toClientId === myCid) {
        toast("info", `${msg.data?.name || "Player"} declined your checkers challenge.`);
      }
    };
    window.addEventListener("sunshine-checkers-event", handler);
    return () => window.removeEventListener("sunshine-checkers-event", handler);
  }, []);

  const respond = async (c: Challenge, accept: boolean) => {
    if (accept && c.wager && c.wager > 0 && getCookieCoins() < c.wager) {
      toast("error", `You need ${c.wager} Cookie Coins to accept that wager!`);
      return;
    }
    setChallenges((prev) => prev.filter((x) => x.from.clientId !== c.from.clientId));
    await post("/api/checkers/respond", {
      clientId: getClientId(),
      name: myName(),
      rating: loadStats().rating,
      challenger: c.from,
      tc: c.tc,
      wager: c.wager || 0,
      accept,
    });
  };

  const startBot = (bot: CheckersBot, color: "r" | "w" | "rand") => {
    const myColor: CheckersColor = color === "rand" ? (Math.random() < 0.5 ? "r" : "w") : color;
    setGame({
      mode: "bot",
      tab: "bots",
      myColor,
      bot,
      ballotSeed: Math.floor(Math.random() * 2147483647),
      key: Date.now(),
    });
  };

  if (!everOpened) return null;

  const showGame = Boolean(game && game.tab === tab);
  const quickStats = loadStats();
  const th = BOARD_THEMES[prefs.theme] || BOARD_THEMES.crimson;

  const dockBtn = (id: Tab, icon: string, title: string, badge = 0) => (
    <button type="button" class={`ck-dbtn${tab === id ? " on" : ""}`} title={title} onClick={() => setTab(id)}>
      <i class={`fa-solid ${icon}`}></i>
      {badge > 0 && <span class="ck-badge">{badge}</span>}
    </button>
  );

  return (
    <div
      class="ck-root"
      style={{
        display: open ? "flex" : "none",
        ["--ckl" as string]: th.light,
        ["--ckd" as string]: th.dark,
      }}
    >
      <div id="ck-particles" class="ck-stars" />

      {tab !== "home" && (
        <div class="ck-topbar">
          <button type="button" class="ck-brand-sm" onClick={() => setTab("home")}>
            cookie<b>checkers</b>
          </button>
          <div class="ck-topmeta">
            <span class="ck-chip"><i class="fa-solid fa-coins" /> <b>{coins}</b></span>
            <span class="ck-chip"><i class="fa-solid fa-circle-dot" /> <b>{quickStats.rating}</b> Elo</span>
            <span class="ck-chip"><i class="fa-solid fa-graduation-cap" /> {quickStats.lessons.length}/{CHECKERS_LESSONS.length}</span>
          </div>
        </div>
      )}

      <div class="ck-main">
        {challenges.length > 0 && (
          <div class="ck-wrap">
            {challenges.map((c) => (
              <div class="ck-banner" key={c.from.clientId}>
                <span>
                  🔴 <b>{c.from.name}</b> ({c.from.rating}) challenges you to 3-Move Checkers {c.tc.replace("+", " | ")}
                  {c.wager ? ` · 🪙 ${c.wager} Cookie Coins wager` : ""}
                </span>
                <button type="button" class="ck-btn sm" onClick={() => respond(c, true)}>accept</button>
                <button type="button" class="ck-btn sec sm" onClick={() => respond(c, false)}>decline</button>
              </div>
            ))}
          </div>
        )}

        {tab === "home" && (
          <div class="ck-home">
            <h1 class="ck-word">cookie<b>checkers</b></h1>
            <p class="ck-tag">competitive 3-move checkers. jump it. crown it. climb the board.</p>
            <div class="ck-pills">
              <button type="button" class="ck-pillbtn" onClick={() => setTab("bots")}><i class="fa-solid fa-robot" />play bots</button>
              <button type="button" class="ck-pillbtn" onClick={() => setTab("people")}><i class="fa-solid fa-user-group" />play people</button>
              <button type="button" class="ck-pillbtn" onClick={() => setTab("learn")}><i class="fa-solid fa-graduation-cap" />learn</button>
              <button type="button" class="ck-pillbtn" onClick={() => setTab("events")}><i class="fa-solid fa-calendar-days" />events</button>
              <button type="button" class="ck-pillbtn" onClick={() => setTab("leaderboard")}><i class="fa-solid fa-trophy" />leaderboard</button>
              <button type="button" class="ck-pillbtn" onClick={() => setTab("stats")}><i class="fa-solid fa-chart-simple" />stats</button>
            </div>
            <div class="ck-home-mini">
              <span class="ck-chip"><i class="fa-solid fa-coins" /> Coins <b>{coins}</b></span>
              <span class="ck-chip"><i class="fa-solid fa-circle-dot" /> Rating <b>{quickStats.rating}</b></span>
              <span class="ck-chip"><i class="fa-solid fa-graduation-cap" /> Academy <b>{quickStats.lessons.length}/{CHECKERS_LESSONS.length}</b></span>
              <span class="ck-chip"><i class="fa-solid fa-gamepad" /> Games <b>{quickStats.games.length}</b></span>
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

      <div class="ck-dock">
        {dockBtn("home", "fa-house", "Home")}
        {dockBtn("bots", "fa-robot", "Play Bots")}
        {dockBtn("people", "fa-user-group", "Play People", challenges.length)}
        {dockBtn("learn", "fa-graduation-cap", "Learn Academy")}
        {dockBtn("events", "fa-calendar-days", "Weekly Events & Arena")}
        {dockBtn("leaderboard", "fa-trophy", "Leaderboard")}
        {dockBtn("stats", "fa-chart-simple", "Stats")}
        <button type="button" class="ck-dbtn" title="Cloak in about:blank tab" onClick={openCloakedCheckers}>
          <i class="fa-solid fa-ghost"></i>
        </button>
        <button type="button" class="ck-dbtn" title="Panic Screen (MathPath)" onClick={triggerPanicNow}>
          <i class="fa-solid fa-eye-slash"></i>
        </button>
        <button type="button" class="ck-dbtn" title="Close" onClick={() => setOpen(false)}>
          <i class="fa-solid fa-xmark"></i>
        </button>
      </div>
    </div>
  );
}
