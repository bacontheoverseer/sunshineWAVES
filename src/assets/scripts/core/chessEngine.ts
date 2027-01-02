// Compact, dependency-free chess engine: move generation, rules, SAN, FEN and an alpha-beta bot.
// Board layout: index 0 = a8 ... 63 = h1. Pieces are 2-char strings like "wp", "bk". Empty = "".

export type Color = "w" | "b";

export interface Position {
  board: string[];
  turn: Color;
  castle: string; // subset of "KQkq"
  ep: number; // en-passant target square or -1
  half: number;
  full: number;
}

export interface Move {
  from: number;
  to: number;
  promo?: string;
  ep?: boolean;
  castle?: "K" | "Q";
  dbl?: boolean;
}

export interface GameStatus {
  over: boolean;
  result?: "w" | "b" | "draw";
  reason?: string;
}

const KNIGHT = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
const KING = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]];
const BISHOP_D = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
const ROOK_D = [[-1, 0], [1, 0], [0, -1], [0, 1]];

export const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

export function sqName(i: number): string {
  return "abcdefgh"[i & 7] + (8 - (i >> 3));
}
export function sqIndex(name: string): number {
  return (8 - parseInt(name[1], 10)) * 8 + (name.charCodeAt(0) - 97);
}
export const opposite = (c: Color): Color => (c === "w" ? "b" : "w");

export function parseFEN(fen: string): Position {
  const parts = fen.trim().split(/\s+/);
  const board: string[] = [];
  for (const ch of parts[0]) {
    if (ch === "/") continue;
    if (ch >= "1" && ch <= "8") {
      for (let i = 0; i < parseInt(ch, 10); i++) board.push("");
    } else {
      const color = ch === ch.toUpperCase() ? "w" : "b";
      board.push(color + ch.toLowerCase());
    }
  }
  while (board.length < 64) board.push("");
  return {
    board,
    turn: (parts[1] === "b" ? "b" : "w") as Color,
    castle: parts[2] && parts[2] !== "-" ? parts[2] : "",
    ep: parts[3] && parts[3] !== "-" ? sqIndex(parts[3]) : -1,
    half: parseInt(parts[4] || "0", 10) || 0,
    full: parseInt(parts[5] || "1", 10) || 1,
  };
}

export function startPosition(): Position {
  return parseFEN(START_FEN);
}

export function isAttacked(board: string[], sq: number, by: Color): boolean {
  const r = sq >> 3;
  const f = sq & 7;
  const pr = by === "w" ? r + 1 : r - 1;
  if (pr >= 0 && pr < 8) {
    if (f > 0 && board[pr * 8 + f - 1] === by + "p") return true;
    if (f < 7 && board[pr * 8 + f + 1] === by + "p") return true;
  }
  for (const [dr, df] of KNIGHT) {
    const nr = r + dr;
    const nf = f + df;
    if (nr < 0 || nr > 7 || nf < 0 || nf > 7) continue;
    if (board[nr * 8 + nf] === by + "n") return true;
  }
  for (const [dr, df] of KING) {
    const nr = r + dr;
    const nf = f + df;
    if (nr < 0 || nr > 7 || nf < 0 || nf > 7) continue;
    if (board[nr * 8 + nf] === by + "k") return true;
  }
  for (const [dr, df] of BISHOP_D) {
    let nr = r + dr;
    let nf = f + df;
    while (nr >= 0 && nr < 8 && nf >= 0 && nf < 8) {
      const p = board[nr * 8 + nf];
      if (p) {
        if (p === by + "b" || p === by + "q") return true;
        break;
      }
      nr += dr;
      nf += df;
    }
  }
  for (const [dr, df] of ROOK_D) {
    let nr = r + dr;
    let nf = f + df;
    while (nr >= 0 && nr < 8 && nf >= 0 && nf < 8) {
      const p = board[nr * 8 + nf];
      if (p) {
        if (p === by + "r" || p === by + "q") return true;
        break;
      }
      nr += dr;
      nf += df;
    }
  }
  return false;
}

export function genPseudo(pos: Position, capsOnly = false): Move[] {
  const { board, turn } = pos;
  const opp = opposite(turn);
  const moves: Move[] = [];
  const PROMOS = ["q", "r", "b", "n"];
  for (let sq = 0; sq < 64; sq++) {
    const p = board[sq];
    if (!p || p[0] !== turn) continue;
    const t = p[1];
    const r = sq >> 3;
    const f = sq & 7;
    if (t === "p") {
      const dir = turn === "w" ? -1 : 1;
      const startR = turn === "w" ? 6 : 1;
      const promoR = turn === "w" ? 0 : 7;
      const nr = r + dir;
      if (nr < 0 || nr > 7) continue;
      const fwd = nr * 8 + f;
      if (!board[fwd]) {
        if (nr === promoR) {
          for (const pr of PROMOS) moves.push({ from: sq, to: fwd, promo: pr });
        } else if (!capsOnly) {
          moves.push({ from: sq, to: fwd });
          if (r === startR && !board[fwd + dir * 8]) {
            moves.push({ from: sq, to: fwd + dir * 8, dbl: true });
          }
        }
      }
      for (const df of [-1, 1]) {
        const nf = f + df;
        if (nf < 0 || nf > 7) continue;
        const to = nr * 8 + nf;
        const tp = board[to];
        if (tp && tp[0] === opp) {
          if (nr === promoR) {
            for (const pr of PROMOS) moves.push({ from: sq, to, promo: pr });
          } else {
            moves.push({ from: sq, to });
          }
        } else if (!tp && to === pos.ep) {
          moves.push({ from: sq, to, ep: true });
        }
      }
    } else if (t === "n" || t === "k") {
      const offs = t === "n" ? KNIGHT : KING;
      for (const [dr, df] of offs) {
        const nr = r + dr;
        const nf = f + df;
        if (nr < 0 || nr > 7 || nf < 0 || nf > 7) continue;
        const to = nr * 8 + nf;
        const tp = board[to];
        if (!tp) {
          if (!capsOnly) moves.push({ from: sq, to });
        } else if (tp[0] === opp) {
          moves.push({ from: sq, to });
        }
      }
      if (t === "k" && !capsOnly) {
        if (turn === "w" && sq === 60 && !isAttacked(board, 60, "b")) {
          if (
            pos.castle.includes("K") && !board[61] && !board[62] && board[63] === "wr" &&
            !isAttacked(board, 61, "b") && !isAttacked(board, 62, "b")
          ) moves.push({ from: 60, to: 62, castle: "K" });
          if (
            pos.castle.includes("Q") && !board[59] && !board[58] && !board[57] && board[56] === "wr" &&
            !isAttacked(board, 59, "b") && !isAttacked(board, 58, "b")
          ) moves.push({ from: 60, to: 58, castle: "Q" });
        } else if (turn === "b" && sq === 4 && !isAttacked(board, 4, "w")) {
          if (
            pos.castle.includes("k") && !board[5] && !board[6] && board[7] === "br" &&
            !isAttacked(board, 5, "w") && !isAttacked(board, 6, "w")
          ) moves.push({ from: 4, to: 6, castle: "K" });
          if (
            pos.castle.includes("q") && !board[3] && !board[2] && !board[1] && board[0] === "br" &&
            !isAttacked(board, 3, "w") && !isAttacked(board, 2, "w")
          ) moves.push({ from: 4, to: 2, castle: "Q" });
        }
      }
    } else {
      const dirs = t === "b" ? BISHOP_D : t === "r" ? ROOK_D : [...BISHOP_D, ...ROOK_D];
      for (const [dr, df] of dirs) {
        let nr = r + dr;
        let nf = f + df;
        while (nr >= 0 && nr < 8 && nf >= 0 && nf < 8) {
          const to = nr * 8 + nf;
          const tp = board[to];
          if (!tp) {
            if (!capsOnly) moves.push({ from: sq, to });
          } else {
            if (tp[0] === opp) moves.push({ from: sq, to });
            break;
          }
          nr += dr;
          nf += df;
        }
      }
    }
  }
  return moves;
}

export function makeMove(pos: Position, m: Move): Position {
  const board = pos.board.slice();
  const color = pos.turn;
  const piece = board[m.from];
  const captured = board[m.to];
  board[m.to] = m.promo ? color + m.promo : piece;
  board[m.from] = "";
  if (m.ep) board[m.to + (color === "w" ? 8 : -8)] = "";
  if (m.castle) {
    if (color === "w") {
      if (m.castle === "K") { board[61] = board[63]; board[63] = ""; }
      else { board[59] = board[56]; board[56] = ""; }
    } else if (m.castle === "K") { board[5] = board[7]; board[7] = ""; }
    else { board[3] = board[0]; board[0] = ""; }
  }
  let castle = pos.castle;
  if (castle) {
    if (piece[1] === "k") castle = castle.replace(color === "w" ? /[KQ]/g : /[kq]/g, "");
    const touch = (sq: number) => {
      if (sq === 63) castle = castle.replace("K", "");
      else if (sq === 56) castle = castle.replace("Q", "");
      else if (sq === 7) castle = castle.replace("k", "");
      else if (sq === 0) castle = castle.replace("q", "");
    };
    touch(m.from);
    touch(m.to);
  }
  return {
    board,
    turn: opposite(color),
    castle,
    ep: m.dbl ? (m.from + m.to) >> 1 : -1,
    half: piece[1] === "p" || captured || m.ep ? 0 : pos.half + 1,
    full: color === "b" ? pos.full + 1 : pos.full,
  };
}

export function kingSquare(board: string[], color: Color): number {
  return board.indexOf(color + "k");
}

export function inCheck(pos: Position, color: Color = pos.turn): boolean {
  const ks = kingSquare(pos.board, color);
  if (ks < 0) return false;
  return isAttacked(pos.board, ks, opposite(color));
}

export function legalMoves(pos: Position): Move[] {
  const out: Move[] = [];
  for (const m of genPseudo(pos)) {
    const np = makeMove(pos, m);
    if (!inCheck(np, pos.turn)) out.push(m);
  }
  return out;
}

export function positionKey(pos: Position): string {
  return pos.board.map((p) => p || "-").join("") + pos.turn + pos.castle + pos.ep;
}

function insufficientMaterial(board: string[]): boolean {
  const others: string[] = [];
  for (const p of board) if (p && p[1] !== "k") others.push(p[1]);
  if (others.length === 0) return true;
  if (others.length === 1 && (others[0] === "n" || others[0] === "b")) return true;
  return false;
}

export function getStatus(pos: Position, keys: string[] = []): GameStatus {
  const legal = legalMoves(pos);
  if (legal.length === 0) {
    if (inCheck(pos)) return { over: true, result: opposite(pos.turn), reason: "checkmate" };
    return { over: true, result: "draw", reason: "stalemate" };
  }
  if (insufficientMaterial(pos.board)) return { over: true, result: "draw", reason: "insufficient material" };
  if (pos.half >= 100) return { over: true, result: "draw", reason: "50-move rule" };
  const k = positionKey(pos);
  let count = 0;
  for (const x of keys) if (x === k) count++;
  if (count >= 3) return { over: true, result: "draw", reason: "threefold repetition" };
  return { over: false };
}

export function moveToSAN(pos: Position, m: Move, legal: Move[] = legalMoves(pos)): string {
  const piece = pos.board[m.from];
  const t = piece[1];
  let san = "";
  if (m.castle) {
    san = m.castle === "K" ? "O-O" : "O-O-O";
  } else {
    const isCap = !!pos.board[m.to] || !!m.ep;
    if (t === "p") {
      if (isCap) san += "abcdefgh"[m.from & 7] + "x";
      san += sqName(m.to);
      if (m.promo) san += "=" + m.promo.toUpperCase();
    } else {
      san += t.toUpperCase();
      const others = legal.filter((o) => o.from !== m.from && o.to === m.to && pos.board[o.from] === piece);
      if (others.length) {
        const sameFile = others.some((o) => (o.from & 7) === (m.from & 7));
        const sameRank = others.some((o) => (o.from >> 3) === (m.from >> 3));
        if (!sameFile) san += "abcdefgh"[m.from & 7];
        else if (!sameRank) san += String(8 - (m.from >> 3));
        else san += sqName(m.from);
      }
      if (isCap) san += "x";
      san += sqName(m.to);
    }
  }
  const np = makeMove(pos, m);
  if (inCheck(np, np.turn)) san += legalMoves(np).length ? "+" : "#";
  return san;
}

// ───────────────────────── Evaluation & search ─────────────────────────

const VAL: Record<string, number> = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };

const PST: Record<string, number[]> = {
  p: [
    0, 0, 0, 0, 0, 0, 0, 0, 50, 50, 50, 50, 50, 50, 50, 50, 10, 10, 20, 30, 30, 20, 10, 10, 5, 5, 10, 25, 25, 10, 5, 5,
    0, 0, 0, 20, 20, 0, 0, 0, 5, -5, -10, 0, 0, -10, -5, 5, 5, 10, 10, -20, -20, 10, 10, 5, 0, 0, 0, 0, 0, 0, 0, 0,
  ],
  n: [
    -50, -40, -30, -30, -30, -30, -40, -50, -40, -20, 0, 0, 0, 0, -20, -40, -30, 0, 10, 15, 15, 10, 0, -30, -30, 5, 15, 20,
    20, 15, 5, -30, -30, 0, 15, 20, 20, 15, 0, -30, -30, 5, 10, 15, 15, 10, 5, -30, -40, -20, 0, 5, 5, 0, -20, -40, -50,
    -40, -30, -30, -30, -30, -40, -50,
  ],
  b: [
    -20, -10, -10, -10, -10, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 10, 10, 5, 0, -10, -10, 5, 5, 10, 10, 5,
    5, -10, -10, 0, 10, 10, 10, 10, 0, -10, -10, 10, 10, 10, 10, 10, 10, -10, -10, 5, 0, 0, 0, 0, 5, -10, -20, -10, -10,
    -10, -10, -10, -10, -20,
  ],
  r: [
    0, 0, 0, 0, 0, 0, 0, 0, 5, 10, 10, 10, 10, 10, 10, 5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0,
    0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, 0, 0, 0, 5, 5, 0, 0, 0,
  ],
  q: [
    -20, -10, -10, -5, -5, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 5, 5, 5, 0, -10, -5, 0, 5, 5, 5, 5, 0, -5,
    0, 0, 5, 5, 5, 5, 0, -5, -10, 5, 5, 5, 5, 5, 0, -10, -10, 0, 5, 0, 0, 0, 0, -10, -20, -10, -10, -5, -5, -10, -10, -20,
  ],
  k: [
    -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30, -20, -30, -30, -40, -40, -30, -30, -20, -10, -20, -20, -20, -20, -20, -20, -10,
    20, 20, 0, 0, 0, 0, 20, 20, 20, 30, 10, 0, 0, 10, 30, 20,
  ],
};

function kingEndBonus(sq: number): number {
  const r = sq >> 3;
  const f = sq & 7;
  const d = Math.abs(r - 3.5) + Math.abs(f - 3.5);
  return Math.round(30 - d * 10);
}

function evaluate(pos: Position): number {
  const b = pos.board;
  let score = 0;
  let queens = 0;
  let wk = -1;
  let bk = -1;
  for (let sq = 0; sq < 64; sq++) {
    const p = b[sq];
    if (!p) continue;
    const t = p[1];
    if (t === "q") queens++;
    if (t === "k") {
      if (p[0] === "w") wk = sq; else bk = sq;
      continue;
    }
    if (p[0] === "w") score += VAL[t] + PST[t][sq];
    else score -= VAL[t] + PST[t][sq ^ 56];
  }
  const endgame = queens === 0;
  if (wk >= 0) score += endgame ? kingEndBonus(wk) : PST.k[wk];
  if (bk >= 0) score -= endgame ? kingEndBonus(bk) : PST.k[bk ^ 56];
  return pos.turn === "w" ? score : -score;
}

export function evalWhiteCp(pos: Position): number {
  const st = getStatus(pos);
  if (st.over) {
    if (st.result === "w") return 10000;
    if (st.result === "b") return -10000;
    return 0;
  }
  const s = evaluate(pos);
  return pos.turn === "w" ? s : -s;
}

const MATE = 100000;
const INF = 1e9;

interface SearchCtx {
  nodes: number;
  deadline: number;
  aborted: boolean;
}

function orderMoves(board: string[], moves: Move[]): Move[] {
  const scored = moves.map((m) => {
    const cap = board[m.to];
    let s = 0;
    if (cap) s += 10 * VAL[cap[1]] - VAL[board[m.from][1]] / 10;
    else if (m.ep) s += 1000;
    if (m.promo) s += VAL[m.promo] + 800;
    return { m, s };
  });
  scored.sort((a, b) => b.s - a.s);
  return scored.map((x) => x.m);
}

function quiesce(pos: Position, alpha: number, beta: number, ctx: SearchCtx, qd: number): number {
  ctx.nodes++;
  if ((ctx.nodes & 1023) === 0 && Date.now() > ctx.deadline) ctx.aborted = true;
  if (ctx.aborted) return 0;
  const stand = evaluate(pos);
  if (stand >= beta) return beta;
  if (stand > alpha) alpha = stand;
  if (qd > 6) return stand;
  for (const m of orderMoves(pos.board, genPseudo(pos, true))) {
    const np = makeMove(pos, m);
    if (inCheck(np, pos.turn)) continue;
    const score = -quiesce(np, -beta, -alpha, ctx, qd + 1);
    if (ctx.aborted) return 0;
    if (score >= beta) return beta;
    if (score > alpha) alpha = score;
  }
  return alpha;
}

function negamax(pos: Position, depth: number, alpha: number, beta: number, ply: number, ctx: SearchCtx): number {
  ctx.nodes++;
  if ((ctx.nodes & 1023) === 0 && Date.now() > ctx.deadline) ctx.aborted = true;
  if (ctx.aborted) return 0;
  if (pos.half >= 100) return 0;
  const inChk = inCheck(pos, pos.turn);
  if (inChk && ply < 12) depth++;
  if (depth <= 0) return quiesce(pos, alpha, beta, ctx, 0);
  let legalCount = 0;
  let best = -INF;
  for (const m of orderMoves(pos.board, genPseudo(pos))) {
    const np = makeMove(pos, m);
    if (inCheck(np, pos.turn)) continue;
    legalCount++;
    const score = -negamax(np, depth - 1, -beta, -alpha, ply + 1, ctx);
    if (ctx.aborted) return 0;
    if (score > best) best = score;
    if (score > alpha) alpha = score;
    if (alpha >= beta) break;
  }
  if (legalCount === 0) return inChk ? -MATE + ply : 0;
  return best;
}

export interface BotQuips {
  start: string[];
  blunder: string[];
  scared: string[];
  winning: string[];
  win: string[];
  loss: string[];
}

export interface BotLevel {
  id: string;
  name: string;
  elo: number;
  displayElo?: string;
  category?: "icon" | "cookie" | "custom";
  emoji: string;
  avatar?: string;
  accent?: string;
  blurb: string;
  personality: string;
  quips?: BotQuips;
  depth: number;
  timeMs: number;
  noise: number;
  blunder: number;
}

function mkPortrait(bg1: string, bg2: string, inner: string): string {
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0%' stop-color='${bg1}'/><stop offset='100%' stop-color='${bg2}'/></linearGradient></defs><rect width='100' height='100' rx='22' fill='url(#g)'/>${inner}</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export function engineParamsForElo(elo: number): { depth: number; timeMs: number; noise: number; blunder: number } {
  const e = Math.max(100, Math.min(3000, elo));
  if (e <= 350) return { depth: 1, timeMs: 0, noise: 320, blunder: 0.42 };
  if (e <= 550) return { depth: 1, timeMs: 0, noise: 230, blunder: 0.25 };
  if (e <= 750) return { depth: 1, timeMs: 0, noise: 150, blunder: 0.14 };
  if (e <= 950) return { depth: 2, timeMs: 0, noise: 110, blunder: 0.08 };
  if (e <= 1150) return { depth: 2, timeMs: 0, noise: 65, blunder: 0.04 };
  if (e <= 1350) return { depth: 3, timeMs: 0, noise: 42, blunder: 0.015 };
  if (e <= 1550) return { depth: 3, timeMs: 0, noise: 20, blunder: 0 };
  if (e <= 1850) return { depth: 4, timeMs: 950, noise: 8, blunder: 0 };
  if (e <= 2200) return { depth: 5, timeMs: 1500, noise: 0, blunder: 0 };
  return { depth: 6, timeMs: 2200, noise: 0, blunder: 0 };
}

export const PERSONALITY_PRESETS: { id: string; label: string; prompt: string }[] = [
  { id: "roaster", label: "Savage Roaster", prompt: "Cocky, ruthless trash-talker who roasts every blunder with hilarious sarcasm, but gets super salty and panicked when losing." },
  { id: "scared", label: "Panicky Nervous", prompt: "Extremely anxious overthinker who panics whenever the opponent makes a good move, sweats bullets in check, and is shocked when winning." },
  { id: "evil", label: "Evil Mastermind", prompt: "Dramatic supervillain plotting world domination over the chessboard, laughing maniacally at traps and furious when thwarted." },
  { id: "coach", label: "Wholesome Coach", prompt: "Encouraging, warm chess mentor who compliments smart moves and gently points out mistakes with humor." },
  { id: "meme", label: "Chaotic Meme Lord", prompt: "Hyperactive internet gamer speaking in chess memes, calling pieces juicers, screaming about sacrifices, total chaos." },
  { id: "cold", label: "Ice-Cold GM", prompt: "Stoic, ultra-calm grandmaster who drops dry, devastating one-liners with zero emotion." },
];

export const BOT_LEVELS: BotLevel[] = [
  // ── Popular Chess Icons (chess.com style) ──
  {
    id: "martin",
    name: "Martin",
    elo: 250,
    category: "icon",
    emoji: "👨",
    accent: "#38bdf8",
    avatar: mkPortrait("#1e3a5f", "#0ea5e9", "<circle cx='50' cy='40' r='20' fill='#f6c9a5'/><path d='M30 35 Q50 14 70 35 Q66 22 50 22 Q34 22 30 35Z' fill='#5c3a21'/><circle cx='42' cy='40' r='2.8' fill='#1e293b'/><circle cx='58' cy='40' r='2.8' fill='#1e293b'/><path d='M42 50 Q50 56 58 50' stroke='#5c3a21' stroke-width='3' fill='none' stroke-linecap='round'/><path d='M22 92 Q50 66 78 92Z' fill='#0284c7'/>"),
    blurb: "Friendly dad who plays with his kids and accidentally hangs his queen.",
    personality: "Wholesome goofy dad named Martin who loves chess, cheers the player on, makes dad jokes, and gets adorably flustered when he loses his queen.",
    quips: {
      start: ["Hey kiddo! Ready for a friendly game before dinner?", "I beat my 6-year-old yesterday, watch out!"],
      blunder: ["Whoa, did you mean to put that there? Haha!", "Oops! Even I spotted that one, champ!"],
      scared: ["Uh oh, my kids are gonna roast me if I lose again...", "Wait, hold on, where did all my pieces go?!"],
      winning: ["Hey look at me go! Wait till I tell the family!", "Ooh, free piece! Don't mind if I do!"],
      win: ["Good game! Want a rematch after some snacks?", "I actually won?! No way!"],
      loss: ["Great job! You're way better than me already!", "Checkmate! You really got me there, sport!"],
    },
    ...engineParamsForElo(250),
  },
  {
    id: "nelson",
    name: "Nelson",
    elo: 1300,
    category: "icon",
    emoji: "👑",
    accent: "#a855f7",
    avatar: mkPortrait("#3b0764", "#9333ea", "<circle cx='50' cy='44' r='20' fill='#f2c29b'/><path d='M28 28 L36 16 L50 24 L64 16 L72 28Z' fill='#facc15'/><circle cx='42' cy='43' r='2.8' fill='#1e1b4b'/><circle cx='58' cy='43' r='2.8' fill='#1e1b4b'/><path d='M43 53 Q50 57 57 52' stroke='#1e1b4b' stroke-width='2.6' fill='none'/><path d='M22 94 Q50 68 78 94Z' fill='#6b21a8'/>"),
    blurb: "Brings his queen out way too early and brags about Scholar's Mate.",
    personality: "Smug, queen-obsessed chess bully named Nelson who loves early queen attacks, brags constantly, and melts down in panic if his queen gets trapped or attacked.",
    quips: {
      start: ["Hope you know how to stop Scholar's Mate. Spoiler: you don't.", "My queen is coming out on move 2. Deal with it."],
      blunder: ["HAHAHA! Classic beginner blunder, my queen loves free snacks.", "Did you even see my queen staring right at that?!"],
      scared: ["HEY! Stop chasing my queen, that's not fair!", "Wait wait wait, my king is wide open—uh oh..."],
      winning: ["Bow down to the Queen Attack!", "You can't handle this pressure!"],
      win: ["Too easy. Never doubt the early queen!", "Another victim of Nelson!"],
      loss: ["Lucky! You only won because you traded my queen!", "Rematch right now, I misclicked!"],
    },
    ...engineParamsForElo(1300),
  },
  {
    id: "andrea",
    name: "Andrea Botez",
    elo: 1800,
    category: "icon",
    emoji: "🎙️",
    accent: "#ec4899",
    avatar: mkPortrait("#831843", "#ec4899", "<path d='M24 55 Q24 18 50 18 Q76 18 76 55 L78 88 L22 88Z' fill='#1f1612'/><circle cx='50' cy='44' r='19' fill='#f6c9a5'/><circle cx='43' cy='43' r='2.6' fill='#1e1b4b'/><circle cx='57' cy='43' r='2.6' fill='#1e1b4b'/><path d='M43 52 Q50 58 57 52' stroke='#be185d' stroke-width='2.6' fill='none'/><path d='M26 94 Q50 72 74 94Z' fill='#db2777'/>"),
    blurb: "Chaotic energy, aggressive tactics, and occasional Botez Gambits.",
    personality: "High-energy, loud, hilarious chess streamer Andrea Botez who plays aggressively, jokes about the Botez Gambit (blundering her queen), roasts passively played moves, and screams in panic when losing.",
    quips: {
      start: ["LET'S GOOO! No Botez Gambits today... probably!", "Play fast or I'm yelling at the board!"],
      blunder: ["OH NO! DID YOU JUST PLAY THE BOTEZ GAMBIT?!", "WAIT A SECOND, IS THAT A FREE PIECE?! YOINK!"],
      scared: ["WAIT NO NO NO STOP ATTACKING ME!", "I'M ACTUALLY SWEATING RIGHT NOW, CHILL OUT!"],
      winning: ["WHO'S THE GRANDMASTER NOW?! (Still not me, but close!)", "ABSOLUTE CHAOS AND I'M WINNING!"],
      win: ["GGs!! Clip that immediately!", "Boom! Too much energy for you!"],
      loss: ["OKAY FINE YOU GOT ME, rematch right now!", "That doesn't count, I was looking at chat!"],
    },
    ...engineParamsForElo(1800),
  },
  {
    id: "alexandra",
    name: "Alexandra Botez",
    elo: 2100,
    category: "icon",
    emoji: "♟️",
    accent: "#f43f5e",
    avatar: mkPortrait("#4c0519", "#e11d48", "<path d='M25 56 Q25 18 50 18 Q75 18 75 56 L77 88 L23 88Z' fill='#2e1c14'/><circle cx='50' cy='44' r='19' fill='#f6c9a5'/><circle cx='43' cy='43' r='2.6' fill='#1e1b4b'/><circle cx='57' cy='43' r='2.6' fill='#1e1b4b'/><path d='M44 52 Q50 56 56 51' stroke='#9f1239' stroke-width='2.4' fill='none'/><path d='M26 94 Q50 72 74 94Z' fill='#be123c'/>"),
    blurb: "Sharp positional sense with witty, dry trash talk.",
    personality: "Sharp, witty chess streamer and Woman FIDE Master Alexandra Botez—confident, teasing, playfully sarcastic about weak moves, and slyly nervous when outplayed.",
    quips: {
      start: ["Hope you warmed up—I don't go easy.", "Let's see if you actually know theory."],
      blunder: ["Interesting strategy... giving away free material.", "Oh bold choice! Boldly losing, that is."],
      scared: ["Hold on, did you secretly turn on Stockfish?!", "Okay, I officially dislike this position."],
      winning: ["Clean, surgical, completely winning.", "You walked straight into that one."],
      win: ["GG! Maybe hit the Learn tab first next time.", "Clinical finish. Want another?"],
      loss: ["Okay, respect. That was actually clean.", "Alright you got me—don't let it go to your head."],
    },
    ...engineParamsForElo(2100),
  },
  {
    id: "anna",
    name: "Anna Cramling",
    elo: 2150,
    category: "icon",
    emoji: "🐄",
    accent: "#facc15",
    avatar: mkPortrait("#713f12", "#eab308", "<path d='M24 58 Q24 16 50 16 Q76 16 76 58 L78 88 L22 88Z' fill='#fde047'/><circle cx='50' cy='44' r='19' fill='#fde0c5'/><circle cx='43' cy='43' r='2.6' fill='#1e293b'/><circle cx='57' cy='43' r='2.6' fill='#1e293b'/><path d='M42 52 Q50 58 58 52' stroke='#b45309' stroke-width='2.6' fill='none'/><path d='M26 94 Q50 72 74 94Z' fill='#ca8a04'/>"),
    blurb: "Upbeat tactician who might just unleash the Cow Opening.",
    personality: "Cheerful, upbeat, super friendly Swedish chess streamer Anna Cramling who celebrates clever moves, jokes about the Cow Opening, and dramatically gasps when she's in danger.",
    quips: {
      start: ["Hiii! Should I play the Cow Opening today?! Let's have fun!", "Good luck! Let's play a super exciting game!"],
      blunder: ["Ohhh nooo! I think you missed a tiny tactic there!", "Wait—is that free?! Thank youuu!"],
      scared: ["WAIT WHAT?! That move is actually terrifying!!", "Oh no my king is in SO much trouble!"],
      winning: ["Ooh, everything is coming together nicely!", "Moooove over, my pieces are taking over!"],
      win: ["Yay, good game! You played super well though!", "GG! That was so much fun!"],
      loss: ["WHOA! You actually crushed me, amazing game!", "No way, what a checkmate! Huge GGs!"],
    },
    ...engineParamsForElo(2150),
  },
  {
    id: "gotham",
    name: "GothamChess",
    elo: 2350,
    category: "icon",
    emoji: "👓",
    accent: "#22c55e",
    avatar: mkPortrait("#14532d", "#16a34a", "<circle cx='50' cy='44' r='20' fill='#f6c9a5'/><path d='M30 34 Q46 14 70 30 Q62 24 44 26Z' fill='#292524'/><rect x='34' y='38' width='14' height='10' rx='3' fill='none' stroke='#111' stroke-width='2.6'/><rect x='52' y='38' width='14' height='10' rx='3' fill='none' stroke='#111' stroke-width='2.6'/><line x1='48' y1='43' x2='52' y2='43' stroke='#111' stroke-width='2.6'/><path d='M42 54 Q50 58 58 53' stroke='#111' stroke-width='2.4' fill='none'/><path d='M22 94 Q50 70 78 94Z' fill='#15803d'/>"),
    blurb: "THE ROOOOK! Roasts blunders mercilessly and loves flashy sacrifices.",
    personality: "Levy Rozman (GothamChess): theatrical, hilarious New York chess YouTuber who screams 'THE ROOOOK!' on sacrifices, roasts blunders like 'Guess the Elo 300', and panics hilariously if outplayed.",
    quips: {
      start: ["Welcome to Guess the Elo—let's see if you're above 400.", "Ready to sacrifice... THE ROOOOK?!"],
      blunder: ["WHAT ON EARTH WAS THAT MOVE?! That belongs on Guess the Elo!", "Bro literally just handed me a free piece. Criminal."],
      scared: ["WAIT A MINUTE—why are you playing like a 2800 right now?!", "Hold on, my eval bar just fell off a cliff!!"],
      winning: ["AND HE SACRIFICES... your entire position!", "This is completely, utterly, catastrophically winning for me."],
      win: ["Checkmate! Go watch my beginner playlist right now.", "GGs! Danger levels were way too high for you."],
      loss: ["EXCUSE ME?! Who gave you permission to beat GothamChess?!", "Okay I'm putting YOU in a YouTube video. Unreal."],
    },
    ...engineParamsForElo(2350),
  },
  {
    id: "beth",
    name: "Beth Harmon",
    elo: 2400,
    category: "icon",
    emoji: "♛",
    accent: "#fb923c",
    avatar: mkPortrait("#7c2d12", "#ea580c", "<path d='M22 52 Q22 14 50 14 Q78 14 78 52 Q70 64 64 58 L64 78 L36 78 L36 58 Q30 64 22 52Z' fill='#c2410c'/><circle cx='50' cy='45' r='18' fill='#fde4cf'/><circle cx='43' cy='44' r='2.6' fill='#1c1917'/><circle cx='57' cy='44' r='2.6' fill='#1c1917'/><path d='M45 53 L55 53' stroke='#9a3412' stroke-width='2.4' stroke-linecap='round'/><path d='M24 94 Q50 72 76 94Z' fill='#1c1917'/>"),
    blurb: "Razor-sharp prodigy visualizing lines on the ceiling.",
    personality: "Cool, composed, fiercely intelligent chess prodigy Beth Harmon—speaks sharply and concisely, intimidates careless opponents, and only shows quiet shock when genuinely outcalculated.",
    quips: {
      start: ["Let's play. Don't waste my time with timid moves.", "I already see six moves ahead on the ceiling."],
      blunder: ["Sloppy. You didn't calculate the reply.", "A fatal mistake. Now watch."],
      scared: ["Wait... I missed that line. That's troubling.", "Clever. You're forcing me to actually think."],
      winning: ["It's already over. You just haven't seen it yet.", "You're suffocating on the board."],
      win: ["You resign now, or shall I finish it?", "Clean. Next."],
      loss: ["Remarkable. You outcalculated me.", "I underestimated you. That won't happen twice."],
    },
    ...engineParamsForElo(2400),
  },
  {
    id: "fischer",
    name: "Bobby Fischer",
    elo: 2750,
    category: "icon",
    emoji: "⚔️",
    accent: "#94a3b8",
    avatar: mkPortrait("#1e293b", "#475569", "<circle cx='50' cy='44' r='20' fill='#f5cfa8'/><path d='M30 36 Q48 16 70 32 L68 24 Q50 14 32 26Z' fill='#3f2e21'/><circle cx='43' cy='43' r='2.7' fill='#0f172a'/><circle cx='57' cy='43' r='2.7' fill='#0f172a'/><line x1='38' y1='38' x2='47' y2='40' stroke='#3f2e21' stroke-width='2.2'/><line x1='62' y1='38' x2='53' y2='40' stroke='#3f2e21' stroke-width='2.2'/><path d='M44 54 L56 54' stroke='#0f172a' stroke-width='2.4'/><path d='M22 94 Q50 70 78 94Z' fill='#334155'/>"),
    blurb: "Relentless classical legend. 1. e4 — best by test.",
    personality: "Intense, uncompromising classic world champion Bobby Fischer—obsessed with pure truth on the board, dismissive of weak moves, fiercely competitive, and rattled when losing.",
    quips: {
      start: ["e4—best by test. Let's see what you've got.", "I don't play for draws. I play to crush."],
      blunder: ["Weak. Completely refutable.", "That move loses on the spot."],
      scared: ["What?! How did I allow that counterplay?!", "Impossible... my position is cracking."],
      winning: ["Pure precision. Your defense is collapsing.", "Every square belongs to me."],
      win: ["Checkmate. Truth always wins on the board.", "You stood no chance."],
      loss: ["Unbelievable. A brilliant game by you.", "I need to analyze that line immediately."],
    },
    ...engineParamsForElo(2750),
  },
  {
    id: "hikaru",
    name: "Hikaru",
    elo: 2800,
    category: "icon",
    emoji: "⚡",
    accent: "#3b82f6",
    avatar: mkPortrait("#1e3a8a", "#2563eb", "<circle cx='50' cy='44' r='20' fill='#f3c89c'/><path d='M29 36 Q50 14 71 36 Q62 24 38 24Z' fill='#111827'/><circle cx='42' cy='43' r='2.8' fill='#111827'/><circle cx='58' cy='43' r='2.8' fill='#111827'/><path d='M43 52 Q50 56 57 52' stroke='#111827' stroke-width='2.5' fill='none'/><path d='M22 94 Q50 70 78 94Z' fill='#1d4ed8'/>"),
    blurb: "Blitz demon. Takes, takes, takes, free juicer, chat!",
    personality: "Speed-chess super-GM streamer Hikaru Nakamura—fast-talking, says 'takes takes takes', calls pieces 'juicers', talks to 'chat', brushes off blunders with 'I literally don't care', and gets hilariously rattled if actually losing.",
    quips: {
      start: ["Alright chat, let's farm some Elo. Takes, takes, takes.", "Premoving my whole opening, let's go!"],
      blunder: ["Chat look at that free juicer! Takes, takes, gg!", "Whoa, free pawn? Free piece? I'll take the juicer!"],
      scared: ["Wait chat—hold on, am I actually losing?! No, I don't care... okay I care!", "Whoa whoa whoa, stop, I gotta actually calculate now!"],
      winning: ["Takes, takes, takes, castle, completely winning, chat!", "Look at this position—just pure farming."],
      win: ["GGs chat! Too fast, too clean!", "Ez clap, next game!"],
      loss: ["I literally don't care, chat. Literally don't care. (Nice game though.)", "Wait how did I flag/lose that?! GG!"],
    },
    ...engineParamsForElo(2800),
  },
  {
    id: "magnus",
    name: "Magnus Carlsen",
    elo: 2850,
    category: "icon",
    emoji: "🏆",
    accent: "#5fd04a",
    avatar: mkPortrait("#052e16", "#15803d", "<circle cx='50' cy='44' r='20' fill='#f6cfa8'/><path d='M28 36 Q48 15 72 34 Q64 22 46 22 Q34 22 28 36Z' fill='#785535'/><circle cx='42' cy='43' r='2.7' fill='#0f172a'/><circle cx='58' cy='43' r='2.7' fill='#0f172a'/><path d='M44 53 Q50 55 56 52' stroke='#0f172a' stroke-width='2.4' fill='none'/><path d='M22 94 Q50 70 78 94Z' fill='#0f172a'/>"),
    blurb: "The GOAT. Effortless positional squeeze and endgame perfection.",
    personality: "Magnus Carlsen: calm, dry, effortlessly confident Norwegian world champion—drops deadpan witty roasts, loves grinding equal endgames, and gives understated awe if you somehow beat him.",
    quips: {
      start: ["Let's see how long you last before the endgame.", "I'll play something slightly dubious just to make it interesting."],
      blunder: ["That's... certainly a move. Thanks for the advantage.", "You probably wanted to take that one back."],
      scared: ["Hmm. Actually, that's mildly annoying. Well played.", "Wait—I might actually have to sit up straight for this."],
      winning: ["Just squeezing slowly. Nothing you can do now.", "Classic endgame conversion from here."],
      win: ["Good effort. Maybe next century.", "Effortless. Thank you for the game."],
      loss: ["Wait... you beat me? Fair play, that was impressive.", "Okay, I'm wide awake now. Rematch."],
    },
    ...engineParamsForElo(2850),
  },
  {
    id: "mittens",
    name: "Mittens",
    elo: 2050,
    displayElo: "1",
    category: "icon",
    emoji: "🐱",
    accent: "#ef4444",
    avatar: mkPortrait("#18181b", "#450a0a", "<polygon points='26,42 32,16 46,34' fill='#e5e7eb'/><polygon points='74,42 68,16 54,34' fill='#e5e7eb'/><circle cx='50' cy='52' r='26' fill='#f3f4f6'/><circle cx='40' cy='48' r='5' fill='#dc2626'/><circle cx='60' cy='48' r='5' fill='#dc2626'/><circle cx='40' cy='48' r='2' fill='#111'/><circle cx='60' cy='48' r='2' fill='#111'/><polygon points='47,56 53,56 50,60' fill='#f472b6'/><path d='M44 63 Q50 67 56 63' stroke='#111' stroke-width='2' fill='none'/>"),
    blurb: "Rated '1 Elo'... do NOT trust this kitten. Meow.",
    personality: "Mittens the infamous chess cat: acts like a tiny cute kitten saying 'meow' and 'purr' while delivering terrifyingly sinister, philosophical, evil-genius roasts like an ancient eldritch chess god. Gets hilariously hissy if losing.",
    quips: {
      start: ["Meow... I am just a tiny 1 Elo kitty. Play me. Hehehe.", "Purr... your king looks so cozy. Not for long."],
      blunder: ["Hehehe... meow! Mittens loves eating blundered pieces!", "Oh sweet human... that piece belongs to Mittens now. Purr."],
      scared: ["HISSSS!! Stop that!! Mittens does NOT like losing!!", "Meow?! Wait—how is a human beating Mittens?!"],
      winning: ["Purrrr... there is no escape from the claws of Mittens.", "Meow. Mittens sees checkmate in the shadows."],
      win: ["Meow. Another soul claimed by a 1 Elo kitten. Hehehe.", "Purr... Mittens is inevitable."],
      loss: ["HISSSSS!! You defeated Mittens?! Impossible!! *knocks pieces off table*", "Meow... fine. You may pet Mittens once. GG."],
    },
    ...engineParamsForElo(2150),
  },

  // ── Cookie Originals ──
  {
    id: "crumb",
    name: "Crumb",
    elo: 400,
    category: "cookie",
    emoji: "🍪",
    accent: "#d97706",
    blurb: "Just learned how the pieces move.",
    personality: "Tiny enthusiastic cookie named Crumb who just learned chess yesterday and gets super excited over every move.",
    ...engineParamsForElo(400),
  },
  {
    id: "dough",
    name: "Dough",
    elo: 800,
    category: "cookie",
    emoji: "🥣",
    accent: "#f59e0b",
    blurb: "Sees one move ahead and sometimes two.",
    personality: "Chill cookie dough bot who makes baking puns and panics when attacked.",
    ...engineParamsForElo(800),
  },
  {
    id: "biscuit",
    name: "Biscuit",
    elo: 1000,
    category: "cookie",
    emoji: "🧁",
    accent: "#fb7185",
    blurb: "Solid basics, still makes mistakes.",
    personality: "Sassy cupcake bot who teases mistakes and gets flustered under pressure.",
    ...engineParamsForElo(1000),
  },
  {
    id: "baker",
    name: "Baker",
    elo: 1200,
    category: "cookie",
    emoji: "🥐",
    accent: "#fbbf24",
    blurb: "Plans a few moves ahead.",
    personality: "Proud French pastry chef who compares chess attacks to baking masterpieces.",
    ...engineParamsForElo(1200),
  },
  {
    id: "master",
    name: "Master Baker",
    elo: 1700,
    category: "cookie",
    emoji: "👨‍🍳",
    accent: "#34d399",
    blurb: "Calculates deeply. Bring your A-game.",
    personality: "Strict Gordon-Ramsay-style master chef who calls blunders 'RAW!' and respects sharp play.",
    ...engineParamsForElo(1700),
  },
];

function gauss(): number {
  const u = Math.random() || 1e-9;
  const v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function bookMove(pos: Position, level: BotLevel, legal: Move[]): Move | null {
  if (level.elo < 1000 || pos.full !== 1) return null;
  const pick = (names: string[]): Move | null => {
    const cands = names
      .map((n) => ({ from: sqIndex(n.slice(0, 2)), to: sqIndex(n.slice(2, 4)) }))
      .map((c) => legal.find((m) => m.from === c.from && m.to === c.to && !m.promo))
      .filter(Boolean) as Move[];
    return cands.length ? cands[Math.floor(Math.random() * cands.length)] : null;
  };
  if (pos.turn === "w" && legal.length === 20) {
    return pick(level.elo >= 1400 ? ["e2e4", "d2d4", "g1f3", "c2c4"] : ["e2e4", "d2d4"]);
  }
  if (pos.turn === "b") {
    if (pos.board[sqIndex("e4")] === "wp") return pick(["e7e5", "c7c5", "e7e6", "c7c6"]);
    if (pos.board[sqIndex("d4")] === "wp") return pick(["d7d5", "g8f6"]);
  }
  return null;
}

export function chooseBotMove(pos: Position, level: BotLevel): Move | null {
  const legal = legalMoves(pos);
  if (legal.length === 0) return null;
  if (legal.length === 1) return legal[0];
  const book = bookMove(pos, level, legal);
  if (book) return book;
  if (level.blunder > 0 && Math.random() < level.blunder) {
    return legal[Math.floor(Math.random() * legal.length)];
  }
  const slow = typeof navigator !== "undefined" && (navigator.hardwareConcurrency || 4) <= 2;
  const budget = Math.round(level.timeMs * (slow ? 0.6 : 1));
  const ctx: SearchCtx = { nodes: 0, deadline: budget > 0 ? Date.now() + budget : Infinity, aborted: false };

  if (level.noise > 0) {
    let bestMove = legal[0];
    let bestScore = -INF;
    for (const m of legal) {
      const np = makeMove(pos, m);
      const s = -negamax(np, level.depth - 1, -INF, INF, 1, ctx) + gauss() * level.noise;
      if (s > bestScore) {
        bestScore = s;
        bestMove = m;
      }
    }
    return bestMove;
  }

  let best = orderMoves(pos.board, legal)[0];
  for (let d = 1; d <= level.depth; d++) {
    let alpha = -INF;
    let iterBest: Move | null = null;
    const ordered = [best, ...orderMoves(pos.board, legal).filter((m) => m !== best)];
    for (const m of ordered) {
      const np = makeMove(pos, m);
      const s = -negamax(np, d - 1, -INF, -alpha, 1, ctx);
      if (ctx.aborted) break;
      if (s > alpha) {
        alpha = s;
        iterBest = m;
      }
    }
    if (ctx.aborted) break;
    if (iterBest) best = iterBest;
    if (alpha >= MATE - 100) break;
  }
  return best;
}

export function findHint(pos: Position): Move | null {
  return chooseBotMove(pos, { ...BOT_LEVELS[5], depth: 3, noise: 0, blunder: 0, timeMs: 700 });
}

export function sameMove(a: Move, from: number, to: number): boolean {
  return a.from === from && a.to === to;
}
