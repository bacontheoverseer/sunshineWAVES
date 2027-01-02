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

export interface BotLevel {
  id: string;
  name: string;
  elo: number;
  emoji: string;
  blurb: string;
  depth: number;
  timeMs: number;
  noise: number;
  blunder: number;
}

export const BOT_LEVELS: BotLevel[] = [
  { id: "crumb", name: "Crumb", elo: 400, emoji: "🍪", blurb: "Just learned how the pieces move.", depth: 1, timeMs: 0, noise: 260, blunder: 0.3 },
  { id: "chip", name: "Chip", elo: 600, emoji: "🍫", blurb: "Loves grabbing free pieces, misses most threats.", depth: 1, timeMs: 0, noise: 150, blunder: 0.15 },
  { id: "dough", name: "Dough", elo: 800, emoji: "🥣", blurb: "Sees one move ahead and sometimes two.", depth: 2, timeMs: 0, noise: 110, blunder: 0.08 },
  { id: "biscuit", name: "Biscuit", elo: 1000, emoji: "🧁", blurb: "Solid basics, still makes mistakes.", depth: 2, timeMs: 0, noise: 60, blunder: 0.03 },
  { id: "baker", name: "Baker", elo: 1200, emoji: "🥐", blurb: "Plans a few moves ahead.", depth: 3, timeMs: 0, noise: 35, blunder: 0.01 },
  { id: "pastry", name: "Pastry Chef", elo: 1400, emoji: "🎂", blurb: "Tactically alert and hard to trick.", depth: 3, timeMs: 0, noise: 16, blunder: 0 },
  { id: "master", name: "Master Baker", elo: 1700, emoji: "👨‍🍳", blurb: "Calculates deeply. Bring your A-game.", depth: 4, timeMs: 1100, noise: 0, blunder: 0 },
  { id: "monster", name: "Cookie Monster", elo: 2000, emoji: "👹", blurb: "Relentless. Almost never blunders.", depth: 6, timeMs: 2200, noise: 0, blunder: 0 },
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
