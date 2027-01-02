// Game-accurate Glicko-2 / FIDE hybrid Elo rating & CAPS move-accuracy calculator
// Shared by CookieChess and CookieCheckers for realistic, anti-farm, performance-aware rating updates.

export interface RatingProfile {
  rating: number;
  peak: number;
  rd: number;           // Rating Deviation (uncertainty: ~220 provisional -> ~45 established)
  vol: number;          // Glicko-2 volatility (~0.06 default)
  streak: number;       // Current win streak (positive) or loss streak (negative)
  lastPlayedAt: number; // Timestamp ms for subtle inactivity RD drift
}

export interface GameQualityInput {
  mode: "bot" | "online";
  result: "win" | "loss" | "draw";
  oppElo: number;
  oppRd?: number;
  playerMoves: number;     // Number of moves played by the human
  reason: string;          // e.g. "checkmate", "resignation", "time out", "all pieces captured"
  cpLosses: number[];      // Per-move centipawn loss (>= 0) measured by the engine during the game
}

export interface RatingResult {
  newRating: number;
  delta: number;
  newRd: number;
  newVol: number;
  newStreak: number;
  accuracy: number;        // 0..100 CAPS-style move accuracy
  acpl: number;            // Average centipawn loss
  perfRating: number;      // Single-game performance rating
  blunders: number;
  mistakes: number;
  greatMoves: number;
  tier: RatingTier;
  note: string;            // Short human explanation (e.g. "Upset bonus", "Provisional", "Diminished vs low bot")
}

export interface RatingTier {
  title: string;
  short: string;
  color: string;
}

export function getRatingTier(elo: number): RatingTier {
  if (elo >= 2500) return { title: "Super Grandmaster", short: "SGM", color: "#facc15" };
  if (elo >= 2300) return { title: "Grandmaster", short: "GM", color: "#f59e0b" };
  if (elo >= 2100) return { title: "International Master", short: "IM", color: "#fb923c" };
  if (elo >= 1900) return { title: "FIDE Master", short: "FM", color: "#f43f5e" };
  if (elo >= 1700) return { title: "Candidate Master", short: "CM", color: "#c084fc" };
  if (elo >= 1500) return { title: "Expert", short: "EXP", color: "#818cf8" };
  if (elo >= 1300) return { title: "Class A", short: "A", color: "#38bdf8" };
  if (elo >= 1100) return { title: "Class B", short: "B", color: "#22d3ee" };
  if (elo >= 900) return { title: "Club Player", short: "CLB", color: "#4ade80" };
  if (elo >= 650) return { title: "Casual", short: "CAS", color: "#a3e635" };
  return { title: "Novice", short: "NOV", color: "#94a3b8" };
}

export function normalizeProfile(raw: Partial<RatingProfile> | undefined, gamesCount = 0): RatingProfile {
  const rating = Number.isFinite(Number(raw?.rating)) ? Math.max(100, Math.round(Number(raw!.rating))) : 800;
  const peak = Number.isFinite(Number(raw?.peak)) ? Math.max(rating, Math.round(Number(raw!.peak))) : rating;
  const defaultRd = gamesCount < 5 ? 210 : gamesCount < 15 ? 120 : 68;
  const rd = Number.isFinite(Number(raw?.rd)) ? Math.max(42, Math.min(280, Number(raw!.rd))) : defaultRd;
  const vol = Number.isFinite(Number(raw?.vol)) ? Math.max(0.03, Math.min(0.14, Number(raw!.vol))) : 0.06;
  const streak = Number.isFinite(Number(raw?.streak)) ? Math.round(Number(raw!.streak)) : 0;
  const lastPlayedAt = Number.isFinite(Number(raw?.lastPlayedAt)) ? Number(raw!.lastPlayedAt) : 0;
  return { rating, peak, rd, vol, streak, lastPlayedAt };
}

// CAPS-style accuracy percentage from per-move centipawn losses
export function computeAccuracy(cpLosses: number[]): {
  accuracy: number;
  acpl: number;
  blunders: number;
  mistakes: number;
  greatMoves: number;
} {
  if (!cpLosses || cpLosses.length === 0) {
    return { accuracy: 75, acpl: 55, blunders: 0, mistakes: 0, greatMoves: 0 };
  }
  let sum = 0;
  let blunders = 0;
  let mistakes = 0;
  let greatMoves = 0;
  for (const raw of cpLosses) {
    // Cap single catastrophic loss at 400cp so one blunder doesn't zero out an entire 40-move game
    const loss = Math.max(0, Math.min(400, Number(raw) || 0));
    sum += loss;
    if (loss >= 220) blunders++;
    else if (loss >= 100) mistakes++;
    else if (loss <= 12) greatMoves++;
  }
  const acpl = Math.round(sum / cpLosses.length);
  // Real exponential win-probability accuracy curve (similar to Lichess / Chess.com CAPS)
  const rawAcc = 103.1668 * Math.exp(-0.0085 * acpl) - 3.1669;
  const accuracy = Math.max(5, Math.min(99.8, Math.round(rawAcc * 10) / 10));
  return { accuracy, acpl, blunders, mistakes, greatMoves };
}

// Full Glicko-2 step + game-accuracy, mode-weight, anti-farm, and length damping
export function calculateAccurateElo(
  profile: RatingProfile,
  input: GameQualityInput,
  totalGamesPlayed = 0,
): RatingResult {
  const GLICKO_SCALE = 173.7178;
  const TAU = 0.5;
  const now = Date.now();

  // 1. Inactivity RD drift (up to +35 RD if idle for weeks)
  let rd = profile.rd;
  if (profile.lastPlayedAt > 0) {
    const daysIdle = Math.max(0, (now - profile.lastPlayedAt) / (24 * 60 * 60 * 1000));
    if (daysIdle >= 2) {
      const periods = Math.min(30, daysIdle / 3);
      rd = Math.min(260, Math.sqrt(rd * rd + periods * (profile.vol * GLICKO_SCALE) * (profile.vol * GLICKO_SCALE)));
    }
  }

  // 2. Compute move accuracy & per-move metrics
  const { accuracy, acpl, blunders, mistakes, greatMoves } = computeAccuracy(input.cpLosses);

  // 3. Glicko-2 core math
  const mu = (profile.rating - 1500) / GLICKO_SCALE;
  const phi = rd / GLICKO_SCALE;
  const oppRd = input.oppRd ?? (input.mode === "bot" ? 55 : 85);
  const muJ = (input.oppElo - 1500) / GLICKO_SCALE;
  const phiJ = oppRd / GLICKO_SCALE;

  const gPhiJ = 1 / Math.sqrt(1 + (3 * phiJ * phiJ) / (Math.PI * Math.PI));
  const expected = 1 / (1 + Math.exp(-gPhiJ * (mu - muJ)));
  const score = input.result === "win" ? 1 : input.result === "draw" ? 0.5 : 0;

  // Estimated variance v and improvement delta
  const v = 1 / (gPhiJ * gPhiJ * expected * (1 - expected) + 1e-9);
  const deltaGlicko = v * gPhiJ * (score - expected);

  // Update volatility (simplified bounded Illinois convergence for 1-game period)
  const sigma = profile.vol;
  const phiSq = phi * phi;
  const nextVol = Math.max(
    0.035,
    Math.min(
      0.13,
      sigma * (Math.abs(deltaGlicko) > Math.sqrt(phiSq + v) ? 1 + 0.12 * TAU : 0.97),
    ),
  );

  // Pre-rating period RD & new RD
  const phiStar = Math.sqrt(phiSq + nextVol * nextVol);
  const newPhi = 1 / Math.sqrt(1 / (phiStar * phiStar) + 1 / v);
  const rawMuDelta = newPhi * newPhi * gPhiJ * (score - expected);
  let rawDelta = rawMuDelta * GLICKO_SCALE;

  // 4. Real-match calibration modifiers (accuracy, game length, bot anti-farm, streak)
  let mult = 1.0;
  const notes: string[] = [];

  if (totalGamesPlayed < 8 || rd >= 145) {
    notes.push("Provisional");
  }

  // Online games carry full competitive weight; bot games carry 0.85x + anti-farm protection
  if (input.mode === "bot") {
    mult *= 0.85;
    const eloGap = profile.rating - input.oppElo;
    if (input.result === "win" && eloGap > 350) {
      // Diminishing returns when farming much weaker bots (FIDE 400-pt rule)
      const decay = Math.max(0.12, 1 - (eloGap - 350) / 500);
      mult *= decay;
      if (eloGap >= 450) notes.push("Low-rated bot cap");
    } else if (input.result === "win" && input.oppElo - profile.rating >= 250) {
      notes.push("Giant killer!");
    }
  } else if (input.result === "win" && input.oppElo - profile.rating >= 200) {
    notes.push("Online upset!");
  }

  // Short-game damping: aborting/resigning in under 5 moves reduces swing
  if (input.playerMoves < 5 && input.reason !== "checkmate" && input.reason !== "all pieces captured") {
    mult *= Math.max(0.25, input.playerMoves / 5);
    notes.push("Short game");
  }

  // Move-accuracy performance modifier (rewards clean play, softens losses when playing brilliantly)
  if (input.cpLosses.length >= 4) {
    if (input.result === "win") {
      if (accuracy >= 88) {
        mult *= 1.14;
        notes.push(`${accuracy.toFixed(0)}% precision`);
      } else if (accuracy < 55) {
        mult *= 0.88;
      }
    } else if (input.result === "loss") {
      if (accuracy >= 85) {
        mult *= 0.82; // Played a super strong game even in defeat
        notes.push("Strong effort");
      } else if (accuracy < 45 && blunders >= 3) {
        mult *= 1.1;
      }
    }
  }

  // Streak momentum (3+ wins in a row vs competitive opponents climbs slightly faster)
  const nextStreak =
    input.result === "win"
      ? profile.streak > 0
        ? profile.streak + 1
        : 1
      : input.result === "loss"
        ? profile.streak < 0
          ? profile.streak - 1
          : -1
        : 0;

  if (nextStreak >= 3 && input.result === "win" && input.oppElo >= profile.rating - 180) {
    mult *= 1 + Math.min(0.2, (nextStreak - 2) * 0.06);
    notes.push(`${nextStreak}🔥 streak`);
  }

  // Decisive finish bonus (checkmate / full capture slightly cleaner than flag/resign)
  if (
    input.result === "win" &&
    (input.reason === "checkmate" || input.reason === "all pieces captured" || input.reason === "no legal moves")
  ) {
    mult *= 1.05;
  }

  let delta = Math.round(rawDelta * mult);

  // Guarantee fair minimum +/-1 on normal decisive matches unless strictly capped on huge Elo gap
  if (input.result === "win" && delta <= 0 && profile.rating - input.oppElo < 550) delta = 1;
  if (input.result === "loss" && delta >= 0 && input.oppElo - profile.rating < 550) delta = -1;

  // Hard sanity clamps per single game (wider while provisional, tighter once established)
  const maxSwing = totalGamesPlayed < 8 ? 75 : 42;
  delta = Math.max(-maxSwing, Math.min(maxSwing, delta));

  const newRating = Math.max(100, Math.min(3100, profile.rating + delta));
  const newRd = Math.max(42, Math.min(260, Math.round(newPhi * GLICKO_SCALE)));

  // Single-game Performance Rating (FIDE linear/logistic approximation)
  const perfOffset =
    input.result === "win"
      ? Math.round(280 + (accuracy - 70) * 3.5)
      : input.result === "loss"
        ? Math.round(-280 + (accuracy - 70) * 3.5)
        : Math.round((accuracy - 70) * 2.5);
  const perfRating = Math.max(100, Math.min(3200, Math.round(input.oppElo + perfOffset)));

  return {
    newRating,
    delta: newRating - profile.rating,
    newRd,
    newVol: Math.round(nextVol * 10000) / 10000,
    newStreak,
    accuracy,
    acpl,
    perfRating,
    blunders,
    mistakes,
    greatMoves,
    tier: getRatingTier(newRating),
    note: notes.slice(0, 2).join(" · "),
  };
}
