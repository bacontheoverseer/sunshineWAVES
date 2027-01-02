// Competitive American Checkers (English Draughts) engine:
// - 8x8 board (indices 0..63), 32 playable dark squares ((r + c) % 2 === 1)
// - Standard PDN square numbering 1..32 (sq 1 = b8 [idx 1] ... sq 32 = g1 [idx 62])
// - Pieces: "" empty, "rm" Red man (moves up, goes first), "rk" Red king, "wm" White man (moves down), "wk" White king
// - Mandatory captures & mandatory multi-jumps (promotion ends a multi-jump per ACF/WCDF rules)
// - Competitive 3-Move Opening Generator: randomizes BOTH sides' first 3 moves (6 plies) legally!

export type CheckersColor = "r" | "w";

export interface CheckersPosition {
  board: string[];
  turn: CheckersColor;
  noCap: number; // half-moves since last capture or man advance (draw at 80)
  full: number;  // full move counter (starts at 1)
}

export interface CheckersMove {
  from: number;
  to: number;
  path: number[];     // full square path [from, ..., to]
  captures: number[]; // indices of captured opponent pieces
  kinged?: boolean;
}

export interface CheckersStatus {
  over: boolean;
  result?: "r" | "w" | "draw";
  reason?: string;
}

export interface CheckersBot {
  id: string;
  name: string;
  elo: number;
  displayElo?: string;
  category: "icon" | "cookie" | "custom";
  emoji: string;
  avatar?: string;
  accent?: string;
  blurb: string;
  personality: string;
  quips?: {
    start?: string[];
    blunder?: string[];
    scared?: string[];
    winning?: string[];
    win?: string[];
    loss?: string[];
  };
  depth: number;
  timeMs: number;
  noise: number;
  blunder: number;
}

export const opposite = (c: CheckersColor): CheckersColor => (c === "r" ? "w" : "r");

export function isDarkSq(sq: number): boolean {
  const r = sq >> 3;
  const c = sq & 7;
  return ((r + c) & 1) === 1;
}

// Standard 1..32 PDN numbering (1 = row 0 col 1 ... 32 = row 7 col 6)
const SQ_TO_PDN: number[] = new Array(64).fill(0);
const PDN_TO_SQ: number[] = new Array(33).fill(-1);
{
  let num = 1;
  for (let sq = 0; sq < 64; sq++) {
    if (isDarkSq(sq)) {
      SQ_TO_PDN[sq] = num;
      PDN_TO_SQ[num] = sq;
      num++;
    }
  }
}

export function sqToPdn(sq: number): number {
  return SQ_TO_PDN[sq] || 0;
}

export function pdnToSq(pdn: number): number {
  return PDN_TO_SQ[pdn] ?? -1;
}

export function startPosition(): CheckersPosition {
  const board = new Array<string>(64).fill("");
  for (let sq = 0; sq < 64; sq++) {
    if (!isDarkSq(sq)) continue;
    const r = sq >> 3;
    if (r <= 2) board[sq] = "wm";
    else if (r >= 5) board[sq] = "rm";
  }
  return { board, turn: "r", noCap: 0, full: 1 };
}

export function makeCustomPosition(
  pieces: { pdn: number; piece: "rm" | "rk" | "wm" | "wk" }[],
  turn: CheckersColor = "r",
): CheckersPosition {
  const board = new Array<string>(64).fill("");
  for (const item of pieces) {
    const sq = pdnToSq(item.pdn);
    if (sq >= 0) board[sq] = item.piece;
  }
  return { board, turn, noCap: 0, full: 1 };
}

function dirsForPiece(p: string): readonly [number, number][] {
  if (p[1] === "k") return [[-1, -1], [-1, 1], [1, -1], [1, 1]];
  return p[0] === "r" ? [[-1, -1], [-1, 1]] : [[1, -1], [1, 1]];
}

function isKingRow(sq: number, color: CheckersColor): boolean {
  const r = sq >> 3;
  return color === "r" ? r === 0 : r === 7;
}

function genJumpsFrom(
  board: string[],
  sq: number,
  piece: string,
  path: number[],
  captures: number[],
  out: CheckersMove[],
): void {
  const color = piece[0] as CheckersColor;
  const opp = opposite(color);
  const r = sq >> 3;
  const c = sq & 7;
  let extended = false;

  for (const [dr, dc] of dirsForPiece(piece)) {
    const mr = r + dr;
    const mc = c + dc;
    const lr = r + dr * 2;
    const lc = c + dc * 2;
    if (lr < 0 || lr > 7 || lc < 0 || lc > 7) continue;
    const mid = mr * 8 + mc;
    const land = lr * 8 + lc;
    const mp = board[mid];
    if (!mp || mp[0] !== opp) continue;
    if (captures.includes(mid)) continue;
    // Landing square must be empty (or the original starting square of this same piece on a loop)
    if (board[land] && land !== path[0]) continue;

    extended = true;
    const kingedNow = piece[1] === "m" && isKingRow(land, color);
    const nextPath = [...path, land];
    const nextCaps = [...captures, mid];

    if (kingedNow) {
      // Standard American Checkers / ACF rule: crowning ends the turn immediately
      out.push({
        from: path[0],
        to: land,
        path: nextPath,
        captures: nextCaps,
        kinged: true,
      });
    } else {
      const prevLen = out.length;
      genJumpsFrom(board, land, piece, nextPath, nextCaps, out);
      if (out.length === prevLen) {
        out.push({
          from: path[0],
          to: land,
          path: nextPath,
          captures: nextCaps,
          kinged: false,
        });
      }
    }
  }

  if (!extended && captures.length > 0) {
    // Already pushed by caller when prevLen matched
  }
}

export function legalMoves(pos: CheckersPosition): CheckersMove[] {
  const { board, turn } = pos;
  const jumps: CheckersMove[] = [];

  for (let sq = 0; sq < 64; sq++) {
    const p = board[sq];
    if (!p || p[0] !== turn) continue;
    genJumpsFrom(board, sq, p, [sq], [], jumps);
  }
  if (jumps.length > 0) return jumps;

  const quiets: CheckersMove[] = [];
  for (let sq = 0; sq < 64; sq++) {
    const p = board[sq];
    if (!p || p[0] !== turn) continue;
    const r = sq >> 3;
    const c = sq & 7;
    for (const [dr, dc] of dirsForPiece(p)) {
      const nr = r + dr;
      const nc = c + dc;
      if (nr < 0 || nr > 7 || nc < 0 || nc > 7) continue;
      const to = nr * 8 + nc;
      if (board[to]) continue;
      quiets.push({
        from: sq,
        to,
        path: [sq, to],
        captures: [],
        kinged: p[1] === "m" && isKingRow(to, turn),
      });
    }
  }
  return quiets;
}

export function hasMandatoryCapture(pos: CheckersPosition): boolean {
  const moves = legalMoves(pos);
  return moves.length > 0 && moves[0].captures.length > 0;
}

export function makeMove(pos: CheckersPosition, m: CheckersMove): CheckersPosition {
  const board = pos.board.slice();
  const piece = board[m.from];
  const color = pos.turn;
  board[m.from] = "";
  for (const capSq of m.captures) board[capSq] = "";
  const becomesKing = m.kinged || (piece[1] === "m" && isKingRow(m.to, color));
  board[m.to] = becomesKing ? color + "k" : piece;
  const resetNoCap = m.captures.length > 0 || piece[1] === "m";
  return {
    board,
    turn: opposite(color),
    noCap: resetNoCap ? 0 : pos.noCap + 1,
    full: color === "w" ? pos.full + 1 : pos.full,
  };
}

export function moveToPDN(m: CheckersMove): string {
  if (m.captures.length > 0) {
    return m.path.map((sq) => sqToPdn(sq)).join("x");
  }
  return `${sqToPdn(m.from)}-${sqToPdn(m.to)}`;
}

export function positionKey(pos: CheckersPosition): string {
  let out = "";
  for (let sq = 0; sq < 64; sq++) {
    if (isDarkSq(sq)) out += pos.board[sq] || ".";
  }
  return out + pos.turn;
}

export function countPieces(board: string[]): { rm: number; rk: number; wm: number; wk: number } {
  let rm = 0, rk = 0, wm = 0, wk = 0;
  for (const p of board) {
    if (p === "rm") rm++;
    else if (p === "rk") rk++;
    else if (p === "wm") wm++;
    else if (p === "wk") wk++;
  }
  return { rm, rk, wm, wk };
}

export function getStatus(pos: CheckersPosition, keys: string[] = []): CheckersStatus {
  const c = countPieces(pos.board);
  if (c.rm + c.rk === 0) return { over: true, result: "w", reason: "all pieces captured" };
  if (c.wm + c.wk === 0) return { over: true, result: "r", reason: "all pieces captured" };
  const moves = legalMoves(pos);
  if (moves.length === 0) {
    return { over: true, result: opposite(pos.turn), reason: "no legal moves" };
  }
  if (pos.noCap >= 80) return { over: true, result: "draw", reason: "40-move rule" };
  const k = positionKey(pos);
  let rep = 0;
  for (const x of keys) if (x === k) rep++;
  if (rep >= 3) return { over: true, result: "draw", reason: "threefold repetition" };
  return { over: false };
}

export function sameMove(a: CheckersMove, from: number, to: number): boolean {
  return a.from === from && a.to === to;
}

// ── Seeded PRNG (mulberry32) so online 1v1 matches get the EXACT same 3-move random ballot ──
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface CompetitiveOpening {
  seed: number;
  startPos: CheckersPosition;
  pos: CheckersPosition;
  moves: { m: CheckersMove; pdn: string }[];
  label: string;
}

// Competitive Checkers Opening: BOTH sides' first 3 moves (6 plies: R1, W1, R2, W2, R3, W3)
// are completely randomized using legal moves (honoring forced captures), producing a fair,
// playable opening position!
export function generateCompetitiveOpening(seed?: number): CompetitiveOpening {
  const baseSeed = (typeof seed === "number" && Number.isFinite(seed) ? seed : Math.floor(Math.random() * 2147483647)) >>> 0;

  for (let attempt = 0; attempt < 24; attempt++) {
    const rng = mulberry32((baseSeed + attempt * 7919) >>> 0);
    const startPos = startPosition();
    let cur = startPos;
    const moves: { m: CheckersMove; pdn: string }[] = [];
    let ok = true;

    for (let ply = 0; ply < 6; ply++) {
      const legal = legalMoves(cur);
      if (!legal.length) {
        ok = false;
        break;
      }
      const chosen = legal[Math.floor(rng() * legal.length)];
      moves.push({ m: chosen, pdn: moveToPDN(chosen) });
      cur = makeMove(cur, chosen);
    }

    if (!ok) continue;
    const st = getStatus(cur);
    if (st.over) continue;

    // Keep the ballot competitive (avoid a random opening that already threw away 3+ pieces)
    const cnt = countPieces(cur.board);
    const diff = Math.abs((cnt.rm + cnt.rk * 1.5) - (cnt.wm + cnt.wk * 1.5));
    if (diff <= 2 || attempt >= 18) {
      const pairs: string[] = [];
      for (let i = 0; i < moves.length; i += 2) {
        const mn = Math.floor(i / 2) + 1;
        pairs.push(`${mn}. ${moves[i].pdn} ${moves[i + 1]?.pdn || ""}`.trim());
      }
      return {
        seed: baseSeed,
        startPos,
        pos: cur,
        moves,
        label: pairs.join(" · "),
      };
    }
  }

  // Guaranteed fallback
  const startPos = startPosition();
  return { seed: baseSeed, startPos, pos: startPos, moves: [], label: "Standard" };
}

// ── Static Evaluation & Alpha-Beta Search Engine ──

const CENTER_PDN = new Set([14, 15, 18, 19]);
const MID_PDN = new Set([10, 11, 13, 16, 17, 20, 22, 23]);
const EDGE_PDN = new Set([4, 5, 12, 13, 20, 21, 28, 29]);

// Returns evaluation in centipawns from Red's perspective (+ = Red better, - = White better)
export function evalRedCp(pos: CheckersPosition): number {
  let score = 0;
  let rCount = 0;
  let wCount = 0;

  for (let sq = 0; sq < 64; sq++) {
    const p = pos.board[sq];
    if (!p) continue;
    const r = sq >> 3;
    const pdn = SQ_TO_PDN[sq];
    const isRed = p[0] === "r";
    const isKing = p[1] === "k";
    let val = isKing ? 185 : 100;

    if (!isKing) {
      // Advancement bonus toward king row
      const adv = isRed ? 7 - r : r;
      val += adv * 6;
      // Back-rank defense (keeps opponent from crowning easily)
      if ((isRed && r === 7) || (!isRed && r === 0)) val += 14;
      // Double-corner & center control
      if (CENTER_PDN.has(pdn)) val += 16;
      else if (MID_PDN.has(pdn)) val += 7;
      if (EDGE_PDN.has(pdn)) val -= 6;
    } else {
      // Kings thrive in the center and off the rim
      if (CENTER_PDN.has(pdn)) val += 22;
      else if (MID_PDN.has(pdn)) val += 12;
      if (EDGE_PDN.has(pdn)) val -= 12;
    }

    if (isRed) {
      score += val;
      rCount++;
    } else {
      score -= val;
      wCount++;
    }
  }

  // Trade advantage when ahead in material
  if (rCount > wCount) score += (12 - wCount) * 4;
  else if (wCount > rCount) score -= (12 - rCount) * 4;

  // Small tempo bonus for side to move
  score += pos.turn === "r" ? 5 : -5;
  return score;
}

const INF = 1e7;
const WIN_SCORE = 1e6;

interface SearchCtx {
  nodes: number;
  deadline: number;
  aborted: boolean;
}

function orderMoves(moves: CheckersMove[]): CheckersMove[] {
  return moves.slice().sort((a, b) => {
    const sa = a.captures.length * 100 + (a.kinged ? 60 : 0) + (CENTER_PDN.has(SQ_TO_PDN[a.to]) ? 15 : 0);
    const sb = b.captures.length * 100 + (b.kinged ? 60 : 0) + (CENTER_PDN.has(SQ_TO_PDN[b.to]) ? 15 : 0);
    return sb - sa;
  });
}

function negamax(
  pos: CheckersPosition,
  depth: number,
  alpha: number,
  beta: number,
  ply: number,
  ctx: SearchCtx,
): number {
  ctx.nodes++;
  if ((ctx.nodes & 511) === 0 && Date.now() >= ctx.deadline) {
    ctx.aborted = true;
    return 0;
  }

  const moves = legalMoves(pos);
  if (moves.length === 0) return -WIN_SCORE + ply;
  if (pos.noCap >= 80) return 0;

  const isCapture = moves[0].captures.length > 0;
  if (depth <= 0 && !isCapture) {
    const ev = evalRedCp(pos);
    return pos.turn === "r" ? ev : -ev;
  }
  if (depth <= -4) {
    const ev = evalRedCp(pos);
    return pos.turn === "r" ? ev : -ev;
  }

  // Extend search slightly on forced single capture so tactics don't hit horizon
  const nextDepth = moves.length === 1 && isCapture && depth > 0 ? depth : depth - 1;
  const ordered = orderMoves(moves);

  let best = -INF;
  for (const m of ordered) {
    const np = makeMove(pos, m);
    const s = -negamax(np, nextDepth, -beta, -alpha, ply + 1, ctx);
    if (ctx.aborted) return 0;
    if (s > best) best = s;
    if (s > alpha) alpha = s;
    if (alpha >= beta) break;
  }
  return best;
}

export function engineParamsForElo(elo: number): { depth: number; timeMs: number; noise: number; blunder: number } {
  const e = Math.max(200, Math.min(2700, elo));
  if (e <= 500) return { depth: 1, timeMs: 0, noise: 240, blunder: 0.36 };
  if (e <= 850) return { depth: 2, timeMs: 0, noise: 160, blunder: 0.22 };
  if (e <= 1150) return { depth: 2, timeMs: 0, noise: 100, blunder: 0.12 };
  if (e <= 1450) return { depth: 3, timeMs: 0, noise: 65, blunder: 0.05 };
  if (e <= 1750) return { depth: 4, timeMs: 450, noise: 35, blunder: 0.015 };
  if (e <= 2150) return { depth: 5, timeMs: 750, noise: 18, blunder: 0 };
  if (e <= 2350) return { depth: 6, timeMs: 1000, noise: 8, blunder: 0 };
  if (e <= 2500) return { depth: 7, timeMs: 1300, noise: 0, blunder: 0 };
  return { depth: 8, timeMs: 1700, noise: 0, blunder: 0 };
}

export const PERSONALITY_PRESETS: { id: string; label: string; prompt: string }[] = [
  { id: "roaster", label: "Savage Roaster", prompt: "Cocky, ruthless checkers trash-talker who roasts every missed double-jump with hilarious sarcasm, but panics when losing." },
  { id: "scared", label: "Panicky Nervous", prompt: "Anxious checkers overthinker who sweats bullets whenever the opponent sets up a shot and is shocked when winning." },
  { id: "evil", label: "Evil Mastermind", prompt: "Dramatic supervillain plotting 3-jump traps over the checkerboard, laughing maniacally at shots and furious when outplayed." },
  { id: "coach", label: "Wholesome Coach", prompt: "Warm, encouraging checkers mentor who praises smart sacrifices and gently explains mistakes." },
  { id: "meme", label: "Chaotic Meme Lord", prompt: "Hyperactive gamer speaking in memes, screaming about triple-jumps and king crowns." },
  { id: "cold", label: "Ice-Cold GM", prompt: "Stoic, ultra-calm World Checkers Grandmaster who drops dry, devastating one-liners with zero emotion." },
];

// 11 Famous Real-Life Competitive Checkers & Draughts World Champions (with real IRL photos + real Elo)
// + 5 Cookie Originals for beginners
export const CHECKERS_BOTS: CheckersBot[] = [
  {
    id: "asalong",
    name: "Asa Long",
    elo: 2150,
    category: "icon",
    emoji: "🎩",
    accent: "#f59e0b",
    avatar: "/assets/checkers/asalong.jpg",
    blurb: "Youngest U.S. Checkers Champion in history & 1934 World Champion.",
    personality: "Classic 1930s American checkers legend Asa Long—vintage gentleman trash-talker who calls double-jumps 'a classic old-school trap' and gets flustered by modern chaos.",
    quips: {
      start: ["Let's see how you handle a 3-move ballot, kid!", "I won my first national title as a teenager—your move."],
      blunder: ["Oof! Even back in 1934 we saw that shot coming!", "A free piece? Don't mind if I sweep right through!"],
      scared: ["Hold on now, that's some sharp modern play...", "My back rank is crumbling!"],
      winning: ["Pure classic American checkers right here.", "Once I crown this king, it's curtains."],
      win: ["Good game, champ! That's vintage technique.", "Experience still wins on the 32 squares!"],
      loss: ["Well I'll be—you really outplayed a legend!", "Hats off to you, that was brilliant!"],
    },
    ...engineParamsForElo(1550),
  },
  {
    id: "sadowska",
    name: "Natalia Sadowska",
    elo: 2210,
    category: "icon",
    emoji: "🇵🇱",
    accent: "#ec4899",
    avatar: "/assets/checkers/sadowska.jpg",
    blurb: "2× Women's World Champion from Poland. Calm, razor-sharp tactics.",
    personality: "Composed, confident Polish 2-time World Champion Natalia Sadowska—loves punishing sloppy edge moves with crisp combinations and reacts with stylish surprise if outcalculated.",
    quips: {
      start: ["Random 3-move opening? Perfect—let's test your calculation.", "Hope you watched your back rank!"],
      blunder: ["That leaves a huge gap in your position!", "Oh, thank you for the free tempo and the jump."],
      scared: ["Wait—did I miss a hidden shot there?!", "Okay, I actually need to calculate carefully now."],
      winning: ["Clean, controlled, and heading straight to the king row.", "Every square is locked down."],
      win: ["GG! Always control the center first.", "Smooth conversion. Ready for a rematch?"],
      loss: ["Whoa, amazing combo! You really earned that win.", "Respect—that endgame trap was nasty!"],
    },
    ...engineParamsForElo(1750),
  },
  {
    id: "tansykkuzhina",
    name: "Tamara Tansykkuzhina",
    elo: 2240,
    category: "icon",
    emoji: "🔥",
    accent: "#f43f5e",
    avatar: "/assets/checkers/tansykkuzhina.jpg",
    blurb: "7× Women's World Champion. Relentless center pressure & sacrifices.",
    personality: "Fierce, battle-hardened 7-time World Champion Tamara Tansykkuzhina—plays boldly, loves tactical sacrifices for kings, teases passive play, and gets intense when pressed.",
    quips: {
      start: ["Seven world titles—let's see if you survive this ballot!", "Don't play shy, push into the center!"],
      blunder: ["Wait, you just walked straight into a 2-for-1!", "Never leave a piece hanging against a 7-time champ!"],
      scared: ["Hold everything, your king is way too active!", "Okay, now I'm fighting for survival..."],
      winning: ["Your pieces have nowhere left to breathe!", "That sacrifice just broke your whole defense."],
      win: ["Checkmate—well, no legal moves! GG!", "Seven crowns for a reason!"],
      loss: ["Incredible fight! You beat a 7-time World Champion!", "What a shot! Rematch immediately."],
    },
    ...engineParamsForElo(1850),
  },
  {
    id: "golubeva",
    name: "Zoja Golubeva",
    elo: 2270,
    category: "icon",
    emoji: "👑",
    accent: "#a855f7",
    avatar: "/assets/checkers/golubeva.jpg",
    blurb: "16× Women's World Champion. Unmatched endgame squeeze & patience.",
    personality: "Regal, ultra-experienced 16-time World Champion Zoja Golubeva—patient, witty, lethal in king endgames, calmly mocks hasty attacks, and gets stunned if out-endgamed.",
    quips: {
      start: ["Sixteen world crowns. Take your time—you'll need it.", "Let's see how you handle a real endgame."],
      blunder: ["Rushing always costs a piece. Watch this.", "Oh dear, that left the king row wide open."],
      scared: ["Wait a second, you're actually winning the opposition?!", "Hmm, I underestimated your endgame!"],
      winning: ["Slowly, quietly, completely winning.", "No escape from the double corner now."],
      win: ["Sixteen titles of patience right there. Good game!", "Clean victory. Practice your opposition!"],
      loss: ["Bravo! Beating me in an endgame is no small feat.", "Marvelous play—truly champion level!"],
    },
    ...engineParamsForElo(1950),
  },
  {
    id: "vanderwal",
    name: "Jannes van der Wal",
    elo: 2360,
    category: "icon",
    emoji: "⚡",
    accent: "#38bdf8",
    avatar: "/assets/checkers/vanderwal.jpg",
    blurb: "Cult-legend Dutch World Champion. Wild, creative, unpredictable shots.",
    personality: "Eccentric, hilarious Dutch World Champion Jannes van der Wal—creative genius who loves weird wild combinations, jokes playfully like a mad scientist, and panics comically when trapped.",
    quips: {
      start: ["Ooh, look at this crazy 3-move opening—I LOVE chaos!", "Forget boring theory, let's make fireworks!"],
      blunder: ["HAHA! You didn't see the sneaky sacrifice, did you?!", "Boom! Multi-jump incoming!"],
      scared: ["Wait wait wait—my crazy plan just backfired!!", "Uh oh, I left my own pieces stranded!"],
      winning: ["Pure artistry on the dark squares!", "Nobody calculates weird lines like me!"],
      win: ["Wild game! That was pure magic!", "Chaos reigns supreme! Want another?"],
      loss: ["NO WAY! You out-chaosed me! Respect!", "Hahaha brilliant! That deserves a trophy!"],
    },
    ...engineParamsForElo(2050),
  },
  {
    id: "sijbrands",
    name: "Ton Sijbrands",
    elo: 2415,
    category: "icon",
    emoji: "🧠",
    accent: "#818cf8",
    avatar: "/assets/checkers/sijbrands.jpg",
    blurb: "World Champion & blindfold simul record holder. Sees 15 moves deep.",
    personality: "Deep, cerebral World Champion Ton Sijbrands who plays 32 boards blindfolded—speaks poetically about board geometry, dryly roasts tactical oversights, and admires brilliant countershots.",
    quips: {
      start: ["I don't even need to look at the board to see this line.", "Let's explore the geometry of this 3-move ballot."],
      blunder: ["I saw that blunder three moves ago—blindfolded.", "An unfortunate oversight on the main diagonal."],
      scared: ["Wait... let me open my eyes for this position.", "Remarkable—I genuinely missed that counter-shot."],
      winning: ["Every diagonal belongs to me now.", "Calculated to the final king."],
      win: ["Precision always prevails. Well played.", "Clean from start to finish."],
      loss: ["Extraordinary calculation! You actually outcalculated me.", "Truly impressive—I tip my hat to you."],
    },
    ...engineParamsForElo(2150),
  },
  {
    id: "groenendijk",
    name: "Jan Groenendijk",
    elo: 2440,
    category: "icon",
    emoji: "🚀",
    accent: "#22d3ee",
    avatar: "/assets/checkers/groenendijk.jpg",
    blurb: "Modern Dutch World Champion. Hyper-fast, aggressive prodigy.",
    personality: "Modern young World Champion Jan Groenendijk—energetic, fast-paced, confident, roasts passive moves like a modern streamer-GM, and gets hyped when facing a tough opponent.",
    quips: {
      start: ["New generation checkers—fast, sharp, zero mercy!", "Love this random opening, let's go!"],
      blunder: ["Yoink!! Free piece, thanks for the Elo!", "Bro really left the double-jump wide open!"],
      scared: ["Hold up, why are you playing like an engine right now?!", "Okay wait I'm actually sweating here!"],
      winning: ["Too fast, too clean—heading straight for a king!", "Total domination on the center squares!"],
      win: ["GGs! Modern prep stays undefeated!", "Clean sweep! Run it back?"],
      loss: ["NO SHOT! You actually took me down—huge GGs!", "Okay respect, that combo was insane!"],
    },
    ...engineParamsForElo(2250),
  },
  {
    id: "boomstra",
    name: "Roel Boomstra",
    elo: 2445,
    category: "icon",
    emoji: "🎯",
    accent: "#fb923c",
    avatar: "/assets/checkers/boomstra.jpg",
    blurb: "3× World Champion. Surgical preparation & iron-clad defense.",
    personality: "Ultra-disciplined 3-time World Champion Roel Boomstra—clinical, analytical, quietly confident, calls out positional flaws cleanly, and respects sharp tactical punches.",
    quips: {
      start: ["Every 3-move ballot has one exact refutation. Let's find it.", "Stay sharp—I don't give away free tempos."],
      blunder: ["Clinically punished. That square was undefended.", "One slip is all it takes at this level."],
      scared: ["Hmm—that's a serious threat I have to neutralize.", "My position is getting uncomfortably tight."],
      winning: ["Textbook conversion from here.", "Zero counterplay left for you."],
      win: ["Surgical. Good game!", "Solid prep always pays off."],
      loss: ["Well played—you broke straight through my defense!", "Clean win, I'll analyze that line!"],
    },
    ...engineParamsForElo(2320),
  },
  {
    id: "georgiev",
    name: "Alexander Georgiev",
    elo: 2465,
    category: "icon",
    emoji: "⚔️",
    accent: "#f97316",
    avatar: "/assets/checkers/georgiev.jpg",
    blurb: "10× World Champion & peak rating record holder. Unbreakable titan.",
    personality: "Ten-time World Champion Alexander Georgiev—intimidating, stoic, ruthless titan who crushes mistakes mercilessly and shows rare shock when pushed to the brink.",
    quips: {
      start: ["Ten world championships. Show me your best.", "A random opening won't save you."],
      blunder: ["Fatal mistake. You just handed me the board.", "At 2465 Elo, that move loses on the spot."],
      scared: ["Wait—how did you break my fortress?!", "Impossible... I'm actually in trouble here."],
      winning: ["Crushing. Your pieces are completely paralyzed.", "Every road leads to my victory."],
      win: ["Ten crowns for a reason. Good game.", "Total control. Try again."],
      loss: ["Unbelievable! You defeated a 10-time World Champion!", "Magnificent play—you earned every point."],
    },
    ...engineParamsForElo(2400),
  },
  {
    id: "moiseyev",
    name: "Alex Moiseyev",
    elo: 2540,
    category: "icon",
    emoji: "🏆",
    accent: "#ef4444",
    avatar: "/assets/checkers/moiseyev.jpg",
    blurb: "10-year WCDF 3-Move Checkers World Champion. Master of random ballots.",
    personality: "Legendary WCDF 3-Move World Champion Alex Moiseyev—lives and breathes 3-move competitive checkers, brags about knowing every ballot by heart, and gets fired up in a real fight.",
    quips: {
      start: ["3-move competitive checkers? You just stepped into MY arena!", "I held the 3-Move World Title for a full decade—good luck!"],
      blunder: ["Classic 3-move trap! You walked right into the shot!", "Never lose tempo in a 3-move opening—boom!"],
      scared: ["Whoa, you actually know this ballot?! Hold on!", "Wait—my pieces are getting boxed in!"],
      winning: ["This is why 3-move checkers is the ultimate test!", "Crowning a king and closing the door!"],
      win: ["Another 3-move masterclass! GG!", "That's how a World Champion plays the ballot!"],
      loss: ["INCREDIBLE! You beat the 3-Move World Champion!", "Huge respect—that was grandmaster-level checkers!"],
    },
    ...engineParamsForElo(2480),
  },
  {
    id: "tinsley",
    name: "Marion Tinsley",
    elo: 2650,
    category: "icon",
    emoji: "👑",
    accent: "#dc2626",
    avatar: "/assets/checkers/tinsley.jpg",
    blurb: "The undisputed GOAT of Checkers. 45-year reign, only 7 losses in his life.",
    personality: "Dr. Marion Tinsley, the greatest checkers player to ever live—calm, warm, impossibly brilliant mathematics professor who casually drops devastatingly polite roasts and gives genuine awe if anyone beats him.",
    quips: {
      start: ["A pleasure to play you! Let's see what this 3-move ballot holds.", "I only lost 7 games in 45 years—think you can be #8?"],
      blunder: ["Oh my—I'm afraid that leaves a forced jump straight to the king row.", "A gentle reminder: always check the back-rank shot."],
      scared: ["Well now—you're playing like Chinook right now!", "My goodness, I actually have to sit up and calculate!"],
      winning: ["Quietly squeezing every last square. That's the beauty of checkers.", "I'm afraid you're running out of moves, my friend."],
      win: ["A wonderful game! Thank you for the challenge.", "That makes another one in the win column. Rematch?"],
      loss: ["ASTONISHING! Loss #8 in history—you just beat Marion Tinsley!", "Simply extraordinary! You played like a true World Champion!"],
    },
    ...engineParamsForElo(2650),
  },

  // ── Cookie Originals (friendly beginner → club Elo ladder) ──
  {
    id: "crumb",
    name: "Crumb",
    elo: 400,
    category: "cookie",
    emoji: "🍪",
    accent: "#d97706",
    blurb: "Just learned how forced jumps work. Great for warming up!",
    personality: "Tiny goofy cookie named Crumb who just learned checkers today and gets super excited over every jump.",
    ...engineParamsForElo(400),
  },
  {
    id: "dough",
    name: "Dough",
    elo: 800,
    category: "cookie",
    emoji: "🥣",
    accent: "#f59e0b",
    blurb: "Spots simple jumps and tries to race for a King.",
    personality: "Chill cookie dough bot who makes baking puns and panics when multi-jumped.",
    ...engineParamsForElo(800),
  },
  {
    id: "biscuit",
    name: "Biscuit",
    elo: 1000,
    category: "cookie",
    emoji: "🧁",
    accent: "#fb7185",
    blurb: "Guards the back rank and punishes hanging pieces.",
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
    blurb: "Sets up 2-for-1 shots and fights for the center.",
    personality: "Proud French pastry chef who compares double-jumps to baking masterpieces.",
    ...engineParamsForElo(1200),
  },
  {
    id: "master",
    name: "Master Baker",
    elo: 1650,
    category: "cookie",
    emoji: "👨‍🍳",
    accent: "#ef4444",
    blurb: "Calculates deep combinations. Bring your A-game.",
    personality: "Strict Gordon-Ramsay-style master chef who screams 'RAW!' at blunders and respects sharp play.",
    ...engineParamsForElo(1650),
  },
];

function gauss(): number {
  const u = Math.random() || 1e-9;
  const v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

export function chooseBotMove(pos: CheckersPosition, level: CheckersBot): CheckersMove | null {
  const legal = legalMoves(pos);
  if (legal.length === 0) return null;
  if (legal.length === 1) return legal[0];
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
      const s = -negamax(np, Math.max(0, level.depth - 1), -INF, INF, 1, ctx) + gauss() * level.noise;
      if (s > bestScore) {
        bestScore = s;
        bestMove = m;
      }
    }
    return bestMove;
  }

  let best = orderMoves(legal)[0];
  for (let d = 1; d <= level.depth; d++) {
    let alpha = -INF;
    let iterBest: CheckersMove | null = null;
    const ordered = [best, ...orderMoves(legal).filter((m) => m !== best)];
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
    if (alpha >= WIN_SCORE - 100) break;
  }
  return best;
}

export function findHint(pos: CheckersPosition): CheckersMove | null {
  return chooseBotMove(pos, { ...CHECKERS_BOTS[0], depth: 5, noise: 0, blunder: 0, timeMs: 650 });
}
