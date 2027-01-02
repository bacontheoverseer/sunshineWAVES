import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  BOT_LEVELS,
  type BotLevel,
  type Color,
  type Move,
  type Position,
  chooseBotMove,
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
  startPosition,
} from "../core/chessEngine.ts";
import { LESSONS, type Lesson } from "../core/chessLessons.ts";
import { getClientId } from "../core/liveClient.ts";

type Tab = "home" | "bots" | "people" | "learn" | "leaderboard" | "stats";

interface GameCfg {
  mode: "bot" | "online";
  tab: "bots" | "people";
  myColor: Color;
  bot?: BotLevel;
  tc?: string;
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
}

interface Stats {
  rating: number;
  peak: number;
  games: GameRec[];
  lessons: string[];
}

interface Challenge {
  from: { clientId: string; name: string; rating: number };
  tc: string;
  at: number;
}

const GLYPH: Record<string, string> = { k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟" };
const glyph = (p: string) => GLYPH[p[1]] + "\uFE0E";
const PIECE_VAL: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

const TIME_CONTROLS: { id: string; label: string; group: string }[] = [
  { id: "1+0", label: "1 min", group: "Bullet" },
  { id: "3+2", label: "3 | 2", group: "Blitz" },
  { id: "5+0", label: "5 min", group: "Blitz" },
  { id: "10+0", label: "10 min", group: "Rapid" },
  { id: "15+10", label: "15 | 10", group: "Rapid" },
];

const STATS_KEY = "cookie_chess_stats_v1";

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
        return { rating: s.rating, peak: s.peak || s.rating, games: s.games || [], lessons: s.lessons || [] };
      }
    }
  } catch {}
  return { rating: 800, peak: 800, games: [], lessons: [] };
}

function saveStats(s: Stats) {
  try {
    localStorage.setItem(STATS_KEY, JSON.stringify(s));
  } catch {}
}

function recordGame(rec: GameRec): number {
  const s = loadStats();
  const score = rec.result === "win" ? 1 : rec.result === "draw" ? 0.5 : 0;
  const expected = 1 / (1 + Math.pow(10, (rec.oppElo - s.rating) / 400));
  const k = s.games.length < 10 ? 40 : 24;
  const delta = Math.round(k * (score - expected));
  s.rating = Math.max(100, s.rating + delta);
  s.peak = Math.max(s.peak, s.rating);
  s.games = [rec, ...s.games].slice(0, 200);
  saveStats(s);
  return delta;
}

function post(url: string, body: Record<string, unknown>) {
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => null);
}

const CSS = `
.cx-root{position:fixed;inset:0;z-index:10060;display:flex;background:#262522;color:#fff;font-family:inherit;--cxb:min(calc(100vh - 150px),calc(100vw - 690px),760px)}
.cx-side{width:210px;flex-shrink:0;background:#211f1c;display:flex;flex-direction:column;padding:10px 8px;gap:4px;overflow-y:auto}
.cx-logo{display:flex;align-items:center;gap:10px;font-weight:800;font-size:22px;padding:10px 10px 16px}
.cx-logo i{color:#5fd04a;font-size:26px}
.cx-nav{display:flex;align-items:center;gap:12px;padding:13px 14px;border-radius:8px;background:transparent;border:none;color:#c3c2c1;font-size:16px;font-weight:700;cursor:pointer;text-align:left;font-family:inherit}
.cx-nav i{width:24px;text-align:center;font-size:19px}
.cx-nav:hover{background:#2b2926;color:#fff}
.cx-nav.on{background:#302e2b;color:#fff;box-shadow:inset 3px 0 0 #5fd04a}
.cx-spacer{flex:1}
.cx-main{flex:1;min-width:0;overflow:auto;padding:18px;position:relative}
.cx-h1{font-size:26px;font-weight:800;margin:0 0 4px}
.cx-sub{color:#989795;font-size:14px;margin:0 0 16px}
.cx-btn{background:#5fd04a;color:#fff;border:none;border-bottom:4px solid #45753c;border-radius:10px;padding:14px 20px;font-size:19px;font-weight:800;cursor:pointer;font-family:inherit}
.cx-btn:hover{filter:brightness(1.08)}
.cx-btn:active{transform:translateY(2px);border-bottom-width:2px}
.cx-btn.sec{background:#45423e;border-bottom-color:#33312e}
.cx-btn.red{background:#c0392b;border-bottom-color:#8b2a20}
.cx-btn.sm{padding:8px 12px;font-size:14px;border-bottom-width:3px;border-radius:8px}
.cx-btn:disabled{opacity:.5;cursor:not-allowed}
.cx-game{display:flex;gap:18px;justify-content:center;align-items:flex-start;flex-wrap:wrap}
.cx-boardcol{display:flex;flex-direction:column;gap:6px;width:var(--cxb)}
.cx-board{width:var(--cxb);height:var(--cxb);container-type:size;position:relative;display:grid;grid-template-columns:repeat(8,1fr);grid-template-rows:repeat(8,1fr);border-radius:4px;overflow:hidden;user-select:none;-webkit-user-select:none;touch-action:none;box-shadow:0 6px 24px rgba(0,0,0,.45)}
.cx-sq{position:relative;display:flex;align-items:center;justify-content:center}
.cx-l{background:#eeeed2}.cx-d{background:#769656}
.cx-ov{position:absolute;inset:0;pointer-events:none}
.cx-last{background:rgba(255,235,60,.45)}
.cx-sel{background:rgba(255,255,0,.5)}
.cx-chk{background:radial-gradient(circle,rgba(255,0,0,.9) 0%,rgba(231,0,0,.55) 40%,rgba(169,0,0,0) 75%)}
.cx-hintsq{background:rgba(60,160,255,.55)}
.cx-mark{background:rgba(129,182,76,.6);box-shadow:inset 0 0 0 3px #b9e27a;animation:cxpulse 1.3s ease-in-out infinite}
@keyframes cxpulse{50%{opacity:.55}}
.cx-dot::after{content:"";position:absolute;left:50%;top:50%;width:32%;height:32%;transform:translate(-50%,-50%);border-radius:50%;background:rgba(0,0,0,.2)}
.cx-ring::after{content:"";position:absolute;inset:0;border-radius:50%;box-shadow:inset 0 0 0 .9cqw rgba(0,0,0,.22)}
.cx-piece{position:relative;font-size:10.4cqw;line-height:1;z-index:2;cursor:default;font-family:"Segoe UI Symbol","Noto Sans Symbols 2","DejaVu Sans","Arial Unicode MS",sans-serif}
.cx-piece.w{color:#fff;text-shadow:0 0 1px #000,0 0 1px #000,0 0 2px #000,0 1px 3px rgba(0,0,0,.6)}
.cx-piece.b{color:#1d1d1d;text-shadow:0 0 1px rgba(255,255,255,.55),0 1px 2px rgba(0,0,0,.35)}
.cx-piece.mine{cursor:grab}
.cx-coord{position:absolute;font-size:1.9cqw;font-weight:800;pointer-events:none;z-index:3}
.cx-coord.r{left:3%;top:2%}.cx-coord.f{right:4%;bottom:1%}
.cx-l .cx-coord{color:#769656}.cx-d .cx-coord{color:#eeeed2}
.cx-ghost{position:fixed;pointer-events:none;z-index:10100;transform:translate(-50%,-55%);line-height:1}
.cx-promo{position:absolute;inset:0;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;z-index:20}
.cx-promo-card{background:#fff;border-radius:10px;padding:10px;display:flex;gap:6px}
.cx-promo-btn{width:13cqw;height:13cqw;border:none;border-radius:8px;background:#eeeed2;cursor:pointer;font-size:10cqw;line-height:1;color:#1d1d1d}
.cx-promo-btn:hover{background:#b9d88a}
.cx-pbar{display:flex;align-items:center;gap:10px;height:42px}
.cx-av{width:36px;height:36px;border-radius:6px;background:#3d3a37;display:flex;align-items:center;justify-content:center;font-size:20px;flex-shrink:0}
.cx-pname{font-weight:800;font-size:15px;line-height:1.1}
.cx-prat{color:#989795;font-weight:600;font-size:13px}
.cx-cap{font-size:15px;color:#c3c2c1;letter-spacing:-2px;min-height:18px}
.cx-clock{margin-left:auto;background:#3d3a37;padding:6px 12px;border-radius:5px;font-weight:800;font-variant-numeric:tabular-nums;font-size:19px;min-width:78px;text-align:center}
.cx-clock.on{background:#fff;color:#262522}.cx-clock.low{color:#e74c3c}
.cx-panel{width:340px;max-width:100%;background:#21201d;border-radius:10px;display:flex;flex-direction:column;overflow:hidden;height:calc(var(--cxb) + 90px)}
.cx-phead{padding:12px 14px;font-weight:800;border-bottom:1px solid #33312e;display:flex;align-items:center;gap:10px}
.cx-moves{flex:1;overflow-y:auto;padding:6px 8px;font-size:15px;font-weight:700}
.cx-mrow{display:grid;grid-template-columns:34px 1fr 1fr;padding:3px 4px;border-radius:4px}
.cx-mrow:nth-child(odd){background:rgba(255,255,255,.03)}
.cx-mn{color:#767574}.cx-mv.cur{background:#4b4845;border-radius:4px;padding:0 4px}
.cx-pfoot{padding:10px;border-top:1px solid #33312e;display:flex;gap:8px;flex-wrap:wrap}
.cx-status{padding:8px 14px;font-size:14px;color:#c3c2c1;border-top:1px solid #33312e;min-height:18px}
.cx-over{padding:16px;text-align:center;background:#2b2926;border-top:1px solid #33312e}
.cx-over h3{margin:0 0 4px;font-size:22px}
.cx-banner{background:#3a3733;border-left:4px solid #5fd04a;padding:10px 14px;border-radius:8px;margin:0 0 12px;display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.cx-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:12px}
.cx-card{background:#2b2926;border-radius:10px;padding:16px;cursor:pointer;border:2px solid transparent;text-align:left;color:#fff;font-family:inherit}
.cx-card:hover{background:#33312e}
.cx-card.on{border-color:#5fd04a}
.cx-card .big{font-size:34px}
.cx-card b{font-size:17px}
.cx-card p{margin:6px 0 0;color:#989795;font-size:13px}
.cx-pill{display:inline-block;background:#3d3a37;border-radius:999px;padding:2px 9px;font-size:12px;font-weight:800;color:#c3c2c1;margin-left:6px}
.cx-pill.g{background:#3f5f2a;color:#cdeaa8}
.cx-row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
.cx-tc{background:#3d3a37;border:2px solid transparent;color:#fff;border-radius:10px;padding:12px 18px;font-weight:800;font-size:17px;cursor:pointer;font-family:inherit}
.cx-tc small{display:block;color:#989795;font-size:11px;font-weight:700}
.cx-tc.on{border-color:#5fd04a;background:#33402a}
.cx-input{background:#1c1b19;border:1px solid #45423e;color:#fff;border-radius:8px;padding:10px 12px;font-size:15px;font-family:inherit;min-width:200px}
.cx-spin{width:22px;height:22px;border:3px solid #45423e;border-top-color:#5fd04a;border-radius:50%;animation:cxspin 0.9s linear infinite}
@keyframes cxspin{to{transform:rotate(360deg)}}
.cx-stats-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-bottom:18px}
.cx-stat{background:#2b2926;border-radius:10px;padding:14px}
.cx-stat .n{font-size:30px;font-weight:800}.cx-stat .l{color:#989795;font-size:13px;font-weight:700}
.cx-table{width:100%;border-collapse:collapse;font-size:14px}
.cx-table td,.cx-table th{padding:8px 10px;text-align:left;border-bottom:1px solid #33312e}
.cx-table th{color:#989795;font-size:12px;text-transform:uppercase}
.cx-win{color:#5fd04a;font-weight:800}.cx-loss{color:#e74c3c;font-weight:800}.cx-draw{color:#c3c2c1;font-weight:800}
.cx-lesson{display:flex;gap:18px;justify-content:center;align-items:flex-start;flex-wrap:wrap}
.cx-lbox{width:340px;max-width:100%;background:#2b2926;border-radius:10px;padding:16px;display:flex;flex-direction:column;gap:12px}
.cx-lbox .t{font-size:16px;line-height:1.5}
.cx-prog{height:8px;background:#3d3a37;border-radius:6px;overflow:hidden}
.cx-prog>div{height:100%;background:#5fd04a;transition:width .3s}
.cx-good{color:#a5d86b;font-weight:800}.cx-bad{color:#ff8b7a;font-weight:800}
.cx-root{flex-direction:column;background:radial-gradient(ellipse at 18% 28%,rgba(124,72,210,.5),transparent 55%),radial-gradient(ellipse at 82% 72%,rgba(40,96,214,.45),transparent 55%),radial-gradient(ellipse at 50% 105%,rgba(210,60,160,.28),transparent 60%),#05060f;--cxb:min(calc(100vh - 230px),calc(100vw - 420px),760px);font-family:"Lexend",system-ui,sans-serif}
.cx-stars{position:absolute;inset:0;z-index:0}
.cx-main{position:relative;z-index:1;padding:18px 18px 96px;flex:1}
.cx-panel,.cx-lbox,.cx-card,.cx-stat,.cx-banner{background:rgba(12,14,34,.62)!important;backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);border:1px solid rgba(255,255,255,.08)}
.cx-tc,.cx-input,.cx-av,.cx-clock{background:rgba(255,255,255,.07)}
.cx-over{background:rgba(255,255,255,.04)}
.cx-dock{position:absolute;left:50%;bottom:16px;transform:translateX(-50%);z-index:5;display:flex;gap:4px;padding:6px;border-radius:14px;background:rgba(14,16,28,.72);border:1px solid rgba(255,255,255,.1);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px)}
.cx-dbtn{width:42px;height:38px;border:none;border-radius:9px;background:transparent;color:#9aa0b8;font-size:16px;cursor:pointer}
.cx-dbtn:hover{background:rgba(255,255,255,.08);color:#fff}
.cx-dbtn.on{background:rgba(95,208,74,.16);color:#5fd04a}
.cx-home{min-height:calc(100vh - 140px);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:26px;text-align:center}
.cx-word{font-size:clamp(52px,10vw,104px);font-weight:300;letter-spacing:-.03em;line-height:1;margin:0;color:#e9ecff;text-shadow:0 0 40px rgba(140,110,255,.5)}
.cx-word b{font-weight:500;color:#5fd04a;text-shadow:0 0 34px rgba(95,208,74,.55)}
.cx-tag{color:#9aa0b8;font-size:15px;margin:-10px 0 0}
.cx-pills{display:flex;gap:12px;flex-wrap:wrap;justify-content:center}
.cx-pillbtn{display:flex;align-items:center;gap:8px;padding:10px 20px;border-radius:999px;background:rgba(20,24,30,.55);border:1px solid rgba(255,255,255,.12);color:#e9ecff;font-size:15px;font-weight:500;cursor:pointer;font-family:inherit;backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px)}
.cx-pillbtn:hover{background:rgba(95,208,74,.18);border-color:rgba(95,208,74,.5)}
.cx-pillbtn i{color:#5fd04a;font-size:13px}
.cx-lb-me{background:rgba(95,208,74,.14)}
@media (max-width:900px){
.cx-root{--cxb:min(calc(100vw - 20px),calc(100vh - 420px))}
.cx-side{width:100%;flex-direction:row;overflow-x:auto;padding:6px;gap:2px}
.cx-logo{display:none}.cx-spacer{display:none}
.cx-nav{padding:9px 12px;font-size:13px;white-space:nowrap}.cx-nav i{font-size:15px;width:auto}
.cx-main{padding:10px}.cx-panel{height:260px;width:var(--cxb)}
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

  const canMove = !p.disabled && p.playAs !== null && p.playAs === p.pos.turn;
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
    cells.push(
      <div
        key={sq}
        class={`cx-sq ${light ? "cx-l" : "cx-d"}`}
        onPointerDown={(e) => onDown(e as unknown as PointerEvent, sq)}
      >
        {last && <div class="cx-ov cx-last" />}
        {isHint && <div class="cx-ov cx-hintsq" />}
        {sel === sq && <div class="cx-ov cx-sel" />}
        {checkSq === sq && <div class="cx-ov cx-chk" />}
        {p.marks && p.marks.includes(sq) && <div class="cx-ov cx-mark" />}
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
  const cnt = { w: { p: 0, n: 0, b: 0, r: 0, q: 0 } as Record<string, number>, b: { p: 0, n: 0, b: 0, r: 0, q: 0 } as Record<string, number> };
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

function replay(moves: MoveRec[]) {
  let pos = startPosition();
  const keys = [positionKey(pos)];
  for (const r of moves) {
    pos = makeMove(pos, r.m);
    keys.push(positionKey(pos));
  }
  const lastRec = moves[moves.length - 1];
  return { pos, keys, last: lastRec ? { from: lastRec.m.from, to: lastRec.m.to } : null };
}

interface GameState {
  pos: Position;
  moves: MoveRec[];
  keys: string[];
  result: { winner: Color | "draw"; reason: string } | null;
  last: { from: number; to: number } | null;
}

function GameView({ cfg, onExit }: { cfg: GameCfg; onExit: () => void }) {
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
  const [flipped, setFlipped] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [hint, setHint] = useState<{ from: number; to: number } | null>(null);
  const [delta, setDelta] = useState<number | null>(null);
  const [clocks, setClocks] = useState({ w: baseMs, b: baseMs });
  const clocksRef = useRef(clocks);
  const [drawIncoming, setDrawIncoming] = useState(false);
  const [drawSent, setDrawSent] = useState(false);
  const recordedRef = useRef(false);
  const movesRef = useRef<HTMLDivElement | null>(null);
  const myColor = cfg.myColor;
  const orientation: Color = flipped ? opposite(myColor) : myColor;
  const oppName = online ? cfg.opp?.name || "Opponent" : cfg.bot?.name || "Bot";
  const oppRating = online ? cfg.opp?.rating || 800 : cfg.bot?.elo || 800;
  const myRating = useMemo(() => loadStats().rating, []);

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
      const result: GameRec["result"] = winner === "draw" ? "draw" : winner === myColor ? "win" : "loss";
      if (gRef.current.moves.length >= 2 || result !== "draw") {
        const d = recordGame({
          ts: Date.now(),
          mode: cfg.mode,
          opp: oppName,
          oppElo: oppRating,
          result,
          color: myColor,
          moves: gRef.current.moves.length,
          reason,
        });
        setDelta(d);
        submitBoard();
      }
    },
    [cfg.mode, myColor, oppName, oppRating],
  );

  const applyMove = useCallback(
    (m: Move) => {
      const cur = gRef.current;
      if (cur.result) return;
      const mover = cur.pos.turn;
      const san = moveToSAN(cur.pos, m);
      const np = makeMove(cur.pos, m);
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
      setHint(null);
      if (online && cur.moves.length >= 2) {
        const c = { ...clocksRef.current, [mover]: clocksRef.current[mover] + incMs };
        clocksRef.current = c;
        setClocks(c);
      }
      if (st.over) finish(st.result as Color | "draw", st.reason || "");
    },
    [online, incMs, finish],
  );

  const onPlayerMove = useCallback(
    (m: Move) => {
      const cur = gRef.current;
      if (cur.result || cur.pos.turn !== myColor) return;
      applyMove(m);
      if (online) {
        sendSignal("move", { from: m.from, to: m.to, promo: m.promo, clocks: clocksRef.current });
      }
    },
    [applyMove, online, myColor, sendSignal],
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
    }, 350 + Math.random() * 450);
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
    if (el) el.scrollTop = el.scrollHeight;
  }, [g.moves.length]);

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
    const r = replay(moves);
    const next: GameState = { pos: r.pos, moves, keys: r.keys, result: null, last: r.last };
    gRef.current = next;
    setG(next);
    setHint(null);
  };

  const showHint = () => {
    const cur = gRef.current;
    if (cur.result || cur.pos.turn !== myColor) return;
    window.setTimeout(() => {
      const m = findHint(cur.pos);
      if (m) setHint({ from: m.from, to: m.to });
    }, 30);
  };

  const leave = () => {
    if (!g.result && g.moves.length > 0) {
      if (!window.confirm(online ? "Leaving now counts as a resignation. Leave?" : "Abandon this game?")) return;
      if (online) sendSignal("resign");
      if (online) finish(opposite(myColor), "resignation");
    }
    onExit();
  };

  const mat = useMemo(() => materialInfo(g.pos.board), [g.pos]);
  const topColor = opposite(orientation);
  const botColor = orientation;
  const playerBar = (c: Color) => {
    const isMe = c === myColor;
    const name = isMe ? myName() : oppName;
    const rating = isMe ? myRating : oppRating;
    const lead = c === "w" ? mat.diff : -mat.diff;
    const avatar = isMe ? "🙂" : online ? "👤" : cfg.bot?.emoji || "🤖";
    const active = !g.result && g.pos.turn === c && (!online || g.moves.length >= 2);
    return (
      <div class="cx-pbar">
        <div class="cx-av">{avatar}</div>
        <div>
          <div class="cx-pname">
            {name} <span class="cx-prat">({rating})</span>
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

  const pairs: [string, string | undefined][] = [];
  for (let i = 0; i < g.moves.length; i += 2) pairs.push([g.moves[i].san, g.moves[i + 1]?.san]);

  let status = "";
  if (g.result) status = "Game over";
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

  return (
    <div class="cx-game">
      <div class="cx-boardcol">
        {playerBar(topColor)}
        <Board
          pos={g.pos}
          orientation={orientation}
          playAs={g.result ? null : myColor}
          lastMove={g.last}
          hint={hint}
          onMove={onPlayerMove}
        />
        {playerBar(botColor)}
      </div>
      <div class="cx-panel">
        <div class="cx-phead">
          <span>{cfg.mode === "bot" ? `${cfg.bot?.emoji} Play ${cfg.bot?.name}` : `⚔️ vs ${oppName}`}</span>
          {online && <span class="cx-pill">{cfg.tc?.replace("+", " | ")}</span>}
          <button type="button" class="cx-btn sec sm" style={{ marginLeft: "auto" }} onClick={leave}>
            ← back
          </button>
        </div>
        <div class="cx-moves" ref={movesRef}>
          {pairs.length === 0 && <div style={{ color: "#989795", padding: "10px 6px" }}>Make the first move to begin!</div>}
          {pairs.map((pr, i) => (
            <div class="cx-mrow" key={i}>
              <span class="cx-mn">{i + 1}.</span>
              <span class={`cx-mv${i * 2 === g.moves.length - 1 ? " cur" : ""}`}>{pr[0]}</span>
              <span class={`cx-mv${i * 2 + 1 === g.moves.length - 1 ? " cur" : ""}`}>{pr[1] || ""}</span>
            </div>
          ))}
        </div>
        {drawIncoming && !g.result && (
          <div class="cx-banner" style={{ margin: 8 }}>
            <span>{oppName} offers a draw</span>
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
            <div style={{ color: "#989795", marginBottom: 10 }}>
              {g.result.winner === "draw" ? "Draw" : `${g.result.winner === "w" ? "White" : "Black"} wins`} by {g.result.reason}
              {delta !== null && (
                <span class={delta >= 0 ? "cx-good" : "cx-bad"}> · rating {delta >= 0 ? "+" : ""}{delta}</span>
              )}
            </div>
            <div class="cx-row" style={{ justifyContent: "center" }}>
              <button type="button" class="cx-btn sm" onClick={onExit}>
                {online ? "find new opponent" : "new game"}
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
                  rematch (swap colors)
                </button>
              )}
            </div>
          </div>
        ) : (
          <>
            <div class="cx-status">{status}</div>
            <div class="cx-pfoot">
              <button type="button" class="cx-btn sec sm" title="Flip board" onClick={() => setFlipped((f) => !f)}>
                ⇅ flip
              </button>
              {cfg.mode === "bot" && (
                <>
                  <button type="button" class="cx-btn sec sm" onClick={showHint}>
                    💡 hint
                  </button>
                  <button type="button" class="cx-btn sec sm" onClick={takeback} disabled={g.moves.length === 0}>
                    ↶ takeback
                  </button>
                </>
              )}
              {online && (
                <button type="button" class="cx-btn sec sm" onClick={offerDraw} disabled={drawSent || g.moves.length < 2}>
                  ½ draw
                </button>
              )}
              <button type="button" class="cx-btn red sm" onClick={resign}>
                ⚑ resign
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ───────────────────────── Play Bots ─────────────────────────

function BotsView({ onStart }: { onStart: (bot: BotLevel, color: Color) => void }) {
  const [sel, setSel] = useState<BotLevel>(BOT_LEVELS[2]);
  const [color, setColor] = useState<"w" | "b" | "r">("w");

  useEffect(() => {
    const h = (e: Event) => {
      const d = (e as CustomEvent).detail as { bot: BotLevel; color: Color };
      if (d?.bot) onStart(d.bot, d.color);
    };
    window.addEventListener("sunshine:chess-rematch", h);
    return () => window.removeEventListener("sunshine:chess-rematch", h);
  }, [onStart]);

  return (
    <div>
      <h1 class="cx-h1">Play Bots</h1>
      <p class="cx-sub">Pick an opponent. Ratings are estimates — bots get sharper as you go up.</p>
      <div class="cx-grid" style={{ marginBottom: 16 }}>
        {BOT_LEVELS.map((b) => (
          <button key={b.id} type="button" class={`cx-card${sel.id === b.id ? " on" : ""}`} onClick={() => setSel(b)}>
            <div class="big">{b.emoji}</div>
            <div style={{ marginTop: 6 }}>
              <b>{b.name}</b>
              <span class="cx-pill g">{b.elo}</span>
            </div>
            <p>{b.blurb}</p>
          </button>
        ))}
      </div>
      <div class="cx-banner" style={{ borderLeftColor: "#5fd04a" }}>
        <span style={{ fontSize: 30 }}>{sel.emoji}</span>
        <div>
          <b>
            {sel.name} ({sel.elo})
          </b>
          <div style={{ color: "#989795", fontSize: 13 }}>{sel.blurb}</div>
        </div>
      </div>
      <div class="cx-row" style={{ marginBottom: 14 }}>
        <span style={{ fontWeight: 700 }}>Play as:</span>
        {(
          [
            ["w", "♔ White"],
            ["r", "🎲 Random"],
            ["b", "♚ Black"],
          ] as const
        ).map(([id, label]) => (
          <button key={id} type="button" class={`cx-tc${color === id ? " on" : ""}`} onClick={() => setColor(id)}>
            {label}
          </button>
        ))}
      </div>
      <button
        type="button"
        class="cx-btn"
        onClick={() => onStart(sel, color === "r" ? (Math.random() < 0.5 ? "w" : "b") : color)}
      >
        ▶ Play
      </button>
    </div>
  );
}

// ───────────────────────── Play People ─────────────────────────

function PeopleView({
  searching,
  setSearching,
  tcSel,
  setTcSel,
}: {
  searching: string | null;
  setSearching: (tc: string | null) => void;
  tcSel: string;
  setTcSel: (tc: string) => void;
}) {
  const [target, setTarget] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const rating = useMemo(() => loadStats().rating, []);
  const [secs, setSecs] = useState(0);

  useEffect(() => {
    if (!searching) {
      setSecs(0);
      return;
    }
    const id = window.setInterval(() => setSecs((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [searching]);

  const challenge = async () => {
    const t = target.trim().replace(/^@+/, "");
    if (!t) return;
    const r = await post("/api/chess/challenge", {
      clientId: getClientId(),
      name: myName(),
      rating,
      toUsername: t,
      tc: tcSel,
    });
    const d = r && r.ok ? await r.json().catch(() => null) : null;
    if (d?.ok) {
      setSentTo(t);
      toast("success", `challenge sent to @${t}`);
      window.setTimeout(() => setSentTo(null), 60000);
    } else {
      toast("error", "couldn't send challenge");
    }
  };

  return (
    <div>
      <h1 class="cx-h1">Play People</h1>
      <p class="cx-sub">
        Battle other Operation Cookie players in real time. You're playing as <b>{myName()}</b> · rating {rating}.
      </p>
      <div class="cx-row" style={{ marginBottom: 16 }}>
        {TIME_CONTROLS.map((t) => (
          <button
            key={t.id}
            type="button"
            class={`cx-tc${tcSel === t.id ? " on" : ""}`}
            disabled={!!searching}
            onClick={() => setTcSel(t.id)}
          >
            {t.label}
            <small>{t.group}</small>
          </button>
        ))}
      </div>
      {searching ? (
        <div class="cx-banner">
          <div class="cx-spin" />
          <div>
            <b>Searching for an opponent…</b>
            <div style={{ color: "#989795", fontSize: 13 }}>
              {searching.replace("+", " | ")} · {secs}s — stay on this page, we'll drop you in as soon as someone joins.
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
        <button type="button" class="cx-btn" onClick={() => setSearching(tcSel)}>
          ⚔ Find a match
        </button>
      )}
      <h2 style={{ fontSize: 18, margin: "26px 0 8px" }}>Challenge a friend</h2>
      <p class="cx-sub" style={{ marginBottom: 10 }}>
        Enter their exact username — they'll get a popup if they're online and can accept.
      </p>
      <div class="cx-row">
        <input
          class="cx-input"
          placeholder="username"
          value={target}
          onInput={(e) => setTarget((e.currentTarget as HTMLInputElement).value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void challenge();
          }}
        />
        <button type="button" class="cx-btn sm" onClick={() => void challenge()} disabled={!target.trim()}>
          send challenge ({tcSel.replace("+", " | ")})
        </button>
      </div>
      {sentTo && <p class="cx-sub" style={{ marginTop: 10 }}>Waiting for @{sentTo} to accept…</p>}
    </div>
  );
}

// ───────────────────────── Learn ─────────────────────────

function LessonView({ lesson, onBack }: { lesson: Lesson; onBack: () => void }) {
  const [idx, setIdx] = useState(0);
  const step = lesson.steps[idx];
  const [pos, setPos] = useState<Position>(() => parseFEN(step.fen));
  const [solved, setSolved] = useState(!step.goal);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [last, setLast] = useState<{ from: number; to: number } | null>(null);

  useEffect(() => {
    const s = lesson.steps[idx];
    setPos(parseFEN(s.fen));
    setSolved(!s.goal);
    setMsg(null);
    setLast(null);
  }, [idx, lesson]);

  const onMove = (m: Move) => {
    const goal = step.goal;
    if (!goal) return;
    if (m.from === sqIndex(goal.from) && m.to === sqIndex(goal.to)) {
      setPos(makeMove(pos, m));
      setLast({ from: m.from, to: m.to });
      setSolved(true);
      setMsg({ ok: true, text: step.success || "Correct!" });
    } else {
      setMsg({ ok: false, text: "Not quite — that's a legal move, but not the one we're looking for. Try again!" });
    }
  };

  const finish = () => {
    const s = loadStats();
    if (!s.lessons.includes(lesson.id)) {
      s.lessons.push(lesson.id);
      saveStats(s);
      toast("success", `lesson complete: ${lesson.title}`);
    }
    onBack();
  };

  const isLast = idx === lesson.steps.length - 1;
  return (
    <div>
      <button type="button" class="cx-btn sec sm" onClick={onBack} style={{ marginBottom: 12 }}>
        ← all lessons
      </button>
      <div class="cx-lesson">
        <div class="cx-boardcol">
          <Board
            pos={pos}
            orientation="w"
            playAs={step.goal && !solved ? pos.turn : null}
            lastMove={last}
            marks={(step.highlight || []).map(sqIndex)}
            autoQueen
            onMove={onMove}
          />
        </div>
        <div class="cx-lbox">
          <div>
            <b style={{ fontSize: 19 }}>
              {lesson.icon} {lesson.title}
            </b>
            <div style={{ color: "#989795", fontSize: 13, margin: "4px 0 8px" }}>
              Step {idx + 1} of {lesson.steps.length}
            </div>
            <div class="cx-prog">
              <div style={{ width: `${((idx + (solved ? 1 : 0)) / lesson.steps.length) * 100}%` }} />
            </div>
          </div>
          <div class="t">{step.text}</div>
          {msg && <div class={msg.ok ? "cx-good" : "cx-bad"}>{msg.text}</div>}
          <div class="cx-row">
            <button type="button" class="cx-btn sec sm" disabled={idx === 0} onClick={() => setIdx(idx - 1)}>
              ← back
            </button>
            {!isLast ? (
              <button type="button" class="cx-btn sm" disabled={!solved} onClick={() => setIdx(idx + 1)}>
                next →
              </button>
            ) : (
              <button type="button" class="cx-btn sm" disabled={!solved} onClick={finish}>
                ✓ finish lesson
              </button>
            )}
            {step.goal && !solved && (
              <button
                type="button"
                class="cx-btn sec sm"
                onClick={() => setMsg({ ok: true, text: `Hint: move the piece on ${step.goal!.from} to ${step.goal!.to}.` })}
              >
                💡 hint
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function LearnView() {
  const [lesson, setLesson] = useState<Lesson | null>(null);
  const [stats, setStats] = useState(() => loadStats());
  useEffect(() => {
    if (!lesson) setStats(loadStats());
  }, [lesson]);
  if (lesson) return <LessonView lesson={lesson} onBack={() => setLesson(null)} />;
  const done = stats.lessons.length;
  return (
    <div>
      <h1 class="cx-h1">Learn Chess</h1>
      <p class="cx-sub">
        {done}/{LESSONS.length} lessons complete. Start from the top — each lesson is interactive.
      </p>
      <div class="cx-prog" style={{ marginBottom: 16, maxWidth: 420 }}>
        <div style={{ width: `${(done / LESSONS.length) * 100}%` }} />
      </div>
      <div class="cx-grid">
        {LESSONS.map((l, i) => {
          const ok = stats.lessons.includes(l.id);
          return (
            <button key={l.id} type="button" class="cx-card" onClick={() => setLesson(l)}>
              <div class="big">{l.icon}</div>
              <div style={{ marginTop: 6 }}>
                <b>
                  {i + 1}. {l.title}
                </b>
                {ok && <span class="cx-pill g">✓ done</span>}
              </div>
              <p>{l.blurb}</p>
            </button>
          );
        })}
      </div>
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
  return (
    <div>
      <h1 class="cx-h1">Stats</h1>
      <p class="cx-sub">Your rating is estimated from games played here and saved on this device.</p>
      <div class="cx-stats-grid">
        <div class="cx-stat"><div class="n">{s.rating}</div><div class="l">Rating</div></div>
        <div class="cx-stat"><div class="n">{s.peak}</div><div class="l">Peak rating</div></div>
        <div class="cx-stat"><div class="n">{total}</div><div class="l">Games played</div></div>
        <div class="cx-stat"><div class="n">{pct(wins, total)}</div><div class="l">Win rate</div></div>
        <div class="cx-stat"><div class="n">{streak}</div><div class="l">Current win streak</div></div>
        <div class="cx-stat"><div class="n">{s.lessons.length}/{LESSONS.length}</div><div class="l">Lessons done</div></div>
      </div>
      <div class="cx-stats-grid">
        <div class="cx-stat"><div class="n"><span class="cx-win">{wins}</span> / <span class="cx-draw">{draws}</span> / <span class="cx-loss">{losses}</span></div><div class="l">Wins / draws / losses</div></div>
        <div class="cx-stat"><div class="n">{pct(bot.filter((g) => g.result === "win").length, bot.length)}</div><div class="l">vs bots ({bot.length} games)</div></div>
        <div class="cx-stat"><div class="n">{pct(online.filter((g) => g.result === "win").length, online.length)}</div><div class="l">vs people ({online.length} games)</div></div>
        <div class="cx-stat"><div class="n">{bestWin ? bestWin.oppElo : "–"}</div><div class="l">Best win{bestWin ? ` (${bestWin.opp})` : ""}</div></div>
      </div>
      <h2 style={{ fontSize: 18, margin: "8px 0" }}>Recent games</h2>
      {total === 0 ? (
        <p class="cx-sub">No games yet — play a bot or a person to get started!</p>
      ) : (
        <table class="cx-table">
          <thead>
            <tr><th>Result</th><th>Opponent</th><th>Color</th><th>Moves</th><th>How</th><th>When</th></tr>
          </thead>
          <tbody>
            {s.games.slice(0, 25).map((g, i) => (
              <tr key={i}>
                <td class={g.result === "win" ? "cx-win" : g.result === "loss" ? "cx-loss" : "cx-draw"}>{g.result}</td>
                <td>{g.opp} ({g.oppElo})</td>
                <td>{g.color === "w" ? "White" : "Black"}</td>
                <td>{Math.ceil(g.moves / 2)}</td>
                <td>{g.reason}</td>
                <td>{new Date(g.ts).toLocaleDateString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <button
        type="button"
        class="cx-btn sec sm"
        style={{ marginTop: 18 }}
        onClick={() => {
          if (window.confirm("Reset all chess stats and rating on this device?")) {
            const fresh: Stats = { rating: 800, peak: 800, games: [], lessons: [] };
            saveStats(fresh);
            setS(fresh);
          }
        }}
      >
        reset stats
      </button>
    </div>
  );
}

// ───────────────────────── Modal shell ─────────────────────────

function LeaderboardView() {
  const [sort, setSort] = useState<"rating" | "wins">("rating");
  const [rows, setRows] = useState<{ name: string; rating: number; peak: number; wins: number; losses: number; draws: number }[] | null>(null);
  const me = myName().toLowerCase();
  useEffect(() => {
    setRows(null);
    fetch("/api/chess/leaderboard?sort=" + sort)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setRows(d?.rows || []))
      .catch(() => setRows([]));
  }, [sort]);
  const medal = (i: number) => (i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : String(i + 1));
  return (
    <div>
      <h1 class="cx-h1">Leaderboard</h1>
      <p class="cx-sub">Top CookieChess players. Sign in to CloudSync and finish a game to appear here.</p>
      <div class="cx-row" style={{ marginBottom: 14 }}>
        <button type="button" class={`cx-tc${sort === "rating" ? " on" : ""}`} onClick={() => setSort("rating")}>Top rated</button>
        <button type="button" class={`cx-tc${sort === "wins" ? " on" : ""}`} onClick={() => setSort("wins")}>Most wins</button>
      </div>
      {rows === null ? (
        <div class="cx-spin" />
      ) : rows.length === 0 ? (
        <p class="cx-sub">No ranked players yet - be the first!</p>
      ) : (
        <table class="cx-table">
          <thead><tr><th>#</th><th>Player</th><th>Rating</th><th>Peak</th><th>W</th><th>L</th><th>D</th></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.name} class={r.name.toLowerCase() === me ? "cx-lb-me" : ""}>
                <td>{medal(i)}</td>
                <td><b>{r.name}</b></td>
                <td>{r.rating}</td>
                <td>{r.peak}</td>
                <td class="cx-win">{r.wins}</td>
                <td class="cx-loss">{r.losses}</td>
                <td class="cx-draw">{r.draws}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export default function ChessModal() {
  const [open, setOpen] = useState(false);
  const [everOpened, setEverOpened] = useState(false);
  const [tab, setTab] = useState<Tab>("home");
  const [game, setGame] = useState<GameCfg | null>(null);
  const [searching, setSearching] = useState<string | null>(null);
  const [tcSel, setTcSel] = useState("5+0");
  const [challenges, setChallenges] = useState<Challenge[]>([]);
  const gameIdRef = useRef<string | null>(null);
  gameIdRef.current = game?.gameId || null;

  useEffect(() => {
    const onOpen = () => {
      setEverOpened(true);
      setOpen(true);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("sunshine:open-chess", onOpen);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("sunshine:open-chess", onOpen);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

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
          opacity: { value: 0.7, random: true, anim: { enable: true, speed: 0.6, opacity_min: 0.15, sync: false } },
          size: { value: 2.2, random: true },
          line_linked: { enable: true, distance: 130, color: "#8f7bff", opacity: 0.12, width: 1 },
          move: { enable: true, speed: 0.6, direction: "none", random: true, out_mode: "out" },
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

  // Global chess events (match found, challenges)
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
        setChallenges((c) => [...c.filter((x) => x.from.clientId !== d.from.clientId), { from: d.from, tc: d.tc, at: Date.now() }]);
        toast("info", `♟ ${d.from.name} challenged you to chess — open Play → chess`);
        return;
      }
      if (msg.toClientId !== me) return;
      if (ev === "match") {
        if (gameIdRef.current === d.gameId) return;
        setSearching(null);
        setChallenges([]);
        setGame({
          mode: "online",
          tab: "people",
          myColor: d.color,
          tc: d.tc,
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

  // Expire stale challenges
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
    setChallenges((list) => list.filter((x) => x !== c));
    void post("/api/chess/respond", {
      clientId: getClientId(),
      name: myName(),
      rating: loadStats().rating,
      accept,
      tc: c.tc,
      challenger: c.from,
    });
  };

  if (!everOpened) return null;

  const dockBtn = (id: Tab, icon: string, title: string) => (
    <button type="button" class={`cx-dbtn${tab === id ? " on" : ""}`} title={title} onClick={() => setTab(id)}>
      <i class={`fa-solid ${icon}`}></i>
    </button>
  );

  const showGame = game && game.tab === tab;

  return (
    <div class="cx-root" style={{ display: open ? "flex" : "none" }}>
      <div id="cx-particles" class="cx-stars" />
      <div class="cx-main">
        {challenges.map((c) => (
          <div class="cx-banner" key={c.from.clientId}>
            <span>
              ⚔️ <b>{c.from.name}</b> ({c.from.rating}) challenges you to {c.tc.replace("+", " | ")}
            </span>
            <button type="button" class="cx-btn sm" onClick={() => respond(c, true)}>accept</button>
            <button type="button" class="cx-btn sec sm" onClick={() => respond(c, false)}>decline</button>
          </div>
        ))}
        {tab === "home" && (
          <div class="cx-home">
            <h1 class="cx-word">cookie<b>chess</b></h1>
            <p class="cx-tag">learn it. play it. climb the board.</p>
            <div class="cx-pills">
              <button type="button" class="cx-pillbtn" onClick={() => setTab("bots")}><i class="fa-solid fa-robot"></i>play bots</button>
              <button type="button" class="cx-pillbtn" onClick={() => setTab("people")}><i class="fa-solid fa-user-group"></i>play people</button>
              <button type="button" class="cx-pillbtn" onClick={() => setTab("learn")}><i class="fa-solid fa-graduation-cap"></i>learn</button>
              <button type="button" class="cx-pillbtn" onClick={() => setTab("leaderboard")}><i class="fa-solid fa-trophy"></i>leaderboard</button>
              <button type="button" class="cx-pillbtn" onClick={() => setTab("stats")}><i class="fa-solid fa-chart-simple"></i>stats</button>
            </div>
          </div>
        )}
        {game && (
          <div style={{ display: showGame ? "block" : "none" }}>
            <GameView key={game.key} cfg={game} onExit={() => setGame(null)} />
          </div>
        )}
        {!showGame && tab === "bots" && <BotsView onStart={startBot} />}
        {!showGame && tab === "people" && (
          <PeopleView searching={searching} setSearching={setSearching} tcSel={tcSel} setTcSel={setTcSel} />
        )}
        {tab === "learn" && <LearnView />}
        {tab === "leaderboard" && <LeaderboardView />}
        {tab === "stats" && <StatsView />}
      </div>
      <div class="cx-dock">
        {dockBtn("home", "fa-house", "home")}
        {dockBtn("bots", "fa-robot", "play bots")}
        {dockBtn("people", "fa-user-group", "play people")}
        {dockBtn("learn", "fa-graduation-cap", "learn")}
        {dockBtn("leaderboard", "fa-trophy", "leaderboard")}
        {dockBtn("stats", "fa-chart-simple", "stats")}
        <button type="button" class="cx-dbtn" title="close" onClick={() => setOpen(false)}>
          <i class="fa-solid fa-xmark"></i>
        </button>
      </div>
    </div>
  );
}
