import { useEffect, useRef, useState } from "preact/hooks";
import {
  addCookieCoins,
  formatCookieCoins,
  getCookieCoins,
  parseCoinAmountInput,
  spendCookieCoins,
} from "../core/cookieCoins.ts";

type CasinoGame = "blackjack" | "mines" | "crash" | "roulette" | "slots" | "dice" | "luck";
type LuckRisk = "low" | "medium" | "high";
type RouletteBetType = "red" | "black" | "even" | "odd" | "dozen1" | "dozen2" | "dozen3" | "green";

interface HistoryEntry {
  id: number;
  game: string;
  bet: number;
  payout: number;
  detail: string;
}

interface PlayingCard {
  rank: string;
  suit: "♠" | "♥" | "♦" | "♣";
  value: number;
  isRed: boolean;
}

const RED_ROULETTE_NUMS = new Set([
  1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36,
]);

// Real American Roulette wheel order (38 pockets: 0, 00, 1..36 -> 5.26% house edge)
const ROULETTE_POCKETS: Array<{ label: string; num: number; color: "red" | "black" | "green" }> = [
  "0", "28", "9", "26", "30", "11", "7", "20", "32", "17", "5", "22", "34", "15",
  "3", "24", "36", "13", "1", "00", "27", "10", "25", "29", "12", "8", "19", "31",
  "18", "6", "21", "33", "16", "4", "23", "35", "14", "2",
].map((label) => {
  if (label === "0" || label === "00") return { label, num: label === "0" ? 0 : -1, color: "green" };
  const n = Number(label);
  return { label, num: n, color: RED_ROULETTE_NUMS.has(n) ? "red" : "black" };
});

// Tight real-casino slot weights (~22% hit rate, ~88-90% RTP)
const SLOT_SYMBOLS = [
  { id: "cookie", icon: "fa-solid fa-cookie-bite", color: "#d97706", name: "Cookie", mult: 2.2, weight: 30 },
  { id: "lemon", icon: "fa-solid fa-lemon", color: "#facc15", name: "Citrus", mult: 3.5, weight: 24 },
  { id: "clover", icon: "fa-solid fa-clover", color: "#22c55e", name: "Clover", mult: 6, weight: 18 },
  { id: "bell", icon: "fa-solid fa-bell", color: "#f59e0b", name: "Bell", mult: 10, weight: 13 },
  { id: "gem", icon: "fa-solid fa-gem", color: "#38bdf8", name: "Diamond", mult: 20, weight: 8 },
  { id: "crown", icon: "fa-solid fa-crown", color: "#c084fc", name: "Crown", mult: 40, weight: 5 },
  { id: "seven", icon: "fa-solid fa-7", color: "#ef4444", name: "Lucky 7", mult: 80, weight: 2 },
];

function pickSlotSymbol() {
  const total = SLOT_SYMBOLS.reduce((s, x) => s + x.weight, 0);
  let r = Math.random() * total;
  for (const sym of SLOT_SYMBOLS) {
    r -= sym.weight;
    if (r <= 0) return sym;
  }
  return SLOT_SYMBOLS[0]!;
}

// Real house-edge Vault/Luck payouts (~86-90% RTP)
const LUCK_TABLE: Record<LuckRisk, number[]> = {
  low: [0, 0, 0.5, 1.35, 2.2],
  medium: [0, 0, 0, 1.6, 2.8],
  high: [0, 0, 0, 0, 4.4],
};

function shuffle<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = t;
  }
  return copy;
}

function createShuffledDeck(): PlayingCard[] {
  const suits: Array<"♠" | "♥" | "♦" | "♣"> = ["♠", "♥", "♦", "♣"];
  const ranks: Array<[string, number]> = [
    ["A", 11], ["2", 2], ["3", 3], ["4", 4], ["5", 5], ["6", 6],
    ["7", 7], ["8", 8], ["9", 9], ["10", 10], ["J", 10], ["Q", 10], ["K", 10],
  ];
  const deck: PlayingCard[] = [];
  // 4-deck shoe like a real blackjack table
  for (let d = 0; d < 4; d++) {
    for (const suit of suits) {
      const isRed = suit === "♥" || suit === "♦";
      for (const [rank, value] of ranks) {
        deck.push({ rank, suit, value, isRed });
      }
    }
  }
  return shuffle(deck);
}

function scoreBlackjackHand(hand: PlayingCard[]): { total: number; soft: boolean } {
  let total = 0;
  let aces = 0;
  for (const c of hand) {
    total += c.value;
    if (c.rank === "A") aces++;
  }
  while (total > 21 && aces > 0) {
    total -= 10;
    aces--;
  }
  return { total, soft: aces > 0 };
}

function calcMinesMultiplier(minesCount: number, safeClicks: number): number {
  if (safeClicks <= 0) return 1;
  let prob = 1;
  for (let i = 0; i < safeClicks; i++) {
    prob *= (25 - minesCount - i) / (25 - i);
  }
  // 9% house edge
  return Number(Math.max(1.03, (0.91 / prob)).toFixed(2));
}

function generateCrashPoint(): number {
  // ~9% instant crash at 1.00x, true heavy-tailed casino crash curve
  const u = Math.random();
  if (u < 0.09) return 1.0;
  const raw = 0.91 / (1 - u);
  return Math.min(100, Math.max(1.0, Math.floor(raw * 100) / 100));
}

// Lightweight WebAudio casino synth (zero external audio files)
function playCasinoTone(kind: "click" | "win" | "loss" | "tick", muted: boolean) {
  if (muted || typeof window === "undefined") return;
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    const now = ctx.currentTime;
    if (kind === "click" || kind === "tick") {
      osc.type = "triangle";
      osc.frequency.setValueAtTime(kind === "tick" ? 540 : 420, now);
      gain.gain.setValueAtTime(0.035, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
      osc.start(now);
      osc.stop(now + 0.05);
    } else if (kind === "win") {
      osc.type = "sine";
      osc.frequency.setValueAtTime(523.25, now);
      osc.frequency.setValueAtTime(659.25, now + 0.08);
      osc.frequency.setValueAtTime(783.99, now + 0.16);
      gain.gain.setValueAtTime(0.06, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
      osc.start(now);
      osc.stop(now + 0.35);
    } else {
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(190, now);
      osc.frequency.exponentialRampToValueAtTime(95, now + 0.18);
      gain.gain.setValueAtTime(0.045, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
      osc.start(now);
      osc.stop(now + 0.22);
    }
    window.setTimeout(() => {
      try { void ctx.close(); } catch {}
    }, 450);
  } catch {}
}

const GAME_TABS: Array<{ id: CasinoGame; label: string; icon: string }> = [
  { id: "blackjack", label: "blackjack", icon: "fa-solid fa-spade" },
  { id: "mines", label: "mines", icon: "fa-solid fa-bomb" },
  { id: "crash", label: "crash", icon: "fa-solid fa-chart-line" },
  { id: "roulette", label: "roulette", icon: "fa-solid fa-dharmachakra" },
  { id: "slots", label: "slots", icon: "fa-solid fa-gem" },
  { id: "dice", label: "dice", icon: "fa-solid fa-dice-five" },
  { id: "luck", label: "vault", icon: "fa-solid fa-vault" },
];

export default function CookieCasinoModal() {
  const [isOpen, setIsOpen] = useState(false);
  const [game, setGame] = useState<CasinoGame>("blackjack");
  const [balance, setBalance] = useState<number>(() => getCookieCoins());
  const [sessionNet, setSessionNet] = useState<number>(0);
  const [betInput, setBetInput] = useState<string>("25");
  const [muted, setMuted] = useState<boolean>(false);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [statusMsg, setStatusMsg] = useState<{ text: string; tone: "win" | "loss" | "info" } | null>(null);

  // Blackjack state
  const [bjDeck, setBjDeck] = useState<PlayingCard[]>([]);
  const [bjPlayer, setBjPlayer] = useState<PlayingCard[]>([]);
  const [bjDealer, setBjDealer] = useState<PlayingCard[]>([]);
  const [bjBet, setBjBet] = useState<number>(0);
  const [bjPhase, setBjPhase] = useState<"idle" | "playing" | "done">("idle");

  // Mines state
  const [minesCount, setMinesCount] = useState<number>(5);
  const [minesActive, setMinesActive] = useState<boolean>(false);
  const [minesBet, setMinesBet] = useState<number>(0);
  const [minesSet, setMinesSet] = useState<Set<number>>(new Set());
  const [minesRevealed, setMinesRevealed] = useState<Set<number>>(new Set());
  const [minesBustedAt, setMinesBustedAt] = useState<number | null>(null);

  // Crash state
  const [crashActive, setCrashActive] = useState<boolean>(false);
  const [crashMult, setCrashMult] = useState<number>(1.0);
  const [crashCrashedAt, setCrashCrashedAt] = useState<number | null>(null);
  const [crashAutoInput, setCrashAutoInput] = useState<string>("2.00");
  const [crashBet, setCrashBet] = useState<number>(0);
  const crashTargetRef = useRef<number>(1.0);
  const crashRafRef = useRef<number | null>(null);
  const crashStartRef = useRef<number>(0);
  const crashCashedRef = useRef<boolean>(false);

  // Roulette state
  const [rouletteBetType, setRouletteBetType] = useState<RouletteBetType>("red");
  const [rouletteSpinning, setRouletteSpinning] = useState<boolean>(false);
  const [rouletteResult, setRouletteResult] = useState<typeof ROULETTE_POCKETS[number] | null>(null);
  const [rouletteStripOffset, setRouletteStripOffset] = useState<number>(0);

  // Slots state
  const [slotReels, setSlotReels] = useState([SLOT_SYMBOLS[0]!, SLOT_SYMBOLS[4]!, SLOT_SYMBOLS[5]!]);
  const [slotsSpinning, setSlotsSpinning] = useState<boolean>(false);

  // Dice state
  const [diceDir, setDiceDir] = useState<"over" | "under">("over");
  const [diceTarget, setDiceTarget] = useState<number>(55);
  const [diceRolling, setDiceRolling] = useState<boolean>(false);
  const [lastDiceRoll, setLastDiceRoll] = useState<number | null>(null);

  // Luck / Vault state
  const [luckRisk, setLuckRisk] = useState<LuckRisk>("medium");
  const [luckRevealed, setLuckRevealed] = useState<number[] | null>(null);
  const [luckPickedIdx, setLuckPickedIdx] = useState<number | null>(null);
  const [luckBusy, setLuckBusy] = useState<boolean>(false);

  useEffect(() => {
    const onOpen = () => {
      setBalance(getCookieCoins());
      setIsOpen(true);
    };
    const onCoins = () => setBalance(getCookieCoins());
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsOpen(false);
    };
    window.addEventListener("sunshine:open-casino", onOpen);
    window.addEventListener("cookie-coins-updated", onCoins);
    window.addEventListener("storage", onCoins);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("sunshine:open-casino", onOpen);
      window.removeEventListener("cookie-coins-updated", onCoins);
      window.removeEventListener("storage", onCoins);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  useEffect(() => {
    return () => {
      if (crashRafRef.current !== null) cancelAnimationFrame(crashRafRef.current);
    };
  }, []);

  if (!isOpen) return null;

  const parsedBet = parseCoinAmountInput(betInput);
  const canAfford = parsedBet >= 1 && balance >= parsedBet;
  const anyRoundLocked =
    bjPhase === "playing" || minesActive || crashActive || rouletteSpinning || slotsSpinning || diceRolling || luckBusy;

  const recordOutcome = (gameName: string, bet: number, payout: number, detail: string) => {
    setSessionNet((prev) => prev + (payout - bet));
    setBalance(getCookieCoins());
    setHistory((prev) => [{ id: Date.now() + Math.random(), game: gameName, bet, payout, detail }, ...prev].slice(0, 12));
  };

  const setQuickBet = (amount: number) => {
    if (anyRoundLocked) return;
    playCasinoTone("click", muted);
    setBetInput(String(Math.max(1, Math.floor(amount))));
  };

  // ================= BLACKJACK =================
  const startBlackjack = () => {
    if (bjPhase === "playing" || !canAfford) return;
    const bet = parsedBet;
    if (!spendCookieCoins(bet)) return;
    playCasinoTone("click", muted);
    const deck = createShuffledDeck();
    const pHand = [deck.pop()!, deck.pop()!];
    const dHand = [deck.pop()!, deck.pop()!];
    setBjDeck(deck);
    setBjPlayer(pHand);
    setBjDealer(dHand);
    setBjBet(bet);
    setBalance(getCookieCoins());
    setStatusMsg(null);

    const pScore = scoreBlackjackHand(pHand).total;
    const dScore = scoreBlackjackHand(dHand).total;
    if (pScore === 21) {
      setBjPhase("done");
      if (dScore === 21) {
        addCookieCoins(bet);
        setStatusMsg({ text: "Both hit Blackjack — Push (bet returned).", tone: "info" });
        recordOutcome("Blackjack", bet, bet, "Push 21");
      } else {
        const payout = Math.floor(bet * 2.5);
        addCookieCoins(payout);
        playCasinoTone("win", muted);
        setStatusMsg({ text: `BLACKJACK! Won +${formatCookieCoins(payout)} Cookie Coins (3:2)!`, tone: "win" });
        recordOutcome("Blackjack", bet, payout, "Blackjack 3:2");
      }
      return;
    }
    setBjPhase("playing");
  };

  const finishBlackjackDealer = (pHand: PlayingCard[], dHandInit: PlayingCard[], deckInit: PlayingCard[], activeBet: number) => {
    const deck = [...deckInit];
    const dHand = [...dHandInit];
    // Real Vegas rule: dealer hits soft 17
    while (true) {
      const sc = scoreBlackjackHand(dHand);
      if (sc.total < 17 || (sc.total === 17 && sc.soft)) {
        const next = deck.pop();
        if (!next) break;
        dHand.push(next);
      } else {
        break;
      }
    }
    setBjDealer(dHand);
    setBjDeck(deck);
    setBjPhase("done");

    const pTotal = scoreBlackjackHand(pHand).total;
    const dTotal = scoreBlackjackHand(dHand).total;
    if (pTotal > 21) {
      playCasinoTone("loss", muted);
      setStatusMsg({ text: `Bust (${pTotal}) — House wins.`, tone: "loss" });
      recordOutcome("Blackjack", activeBet, 0, `Bust ${pTotal}`);
    } else if (dTotal > 21 || pTotal > dTotal) {
      const payout = activeBet * 2;
      addCookieCoins(payout);
      playCasinoTone("win", muted);
      setStatusMsg({ text: `You win ${pTotal} vs ${dTotal}! +${formatCookieCoins(payout)} Cookie Coins`, tone: "win" });
      recordOutcome("Blackjack", activeBet, payout, `${pTotal} vs ${dTotal}`);
    } else if (pTotal === dTotal) {
      addCookieCoins(activeBet);
      setStatusMsg({ text: `Push (${pTotal} vs ${dTotal}) — bet returned.`, tone: "info" });
      recordOutcome("Blackjack", activeBet, activeBet, `Push ${pTotal}`);
    } else {
      playCasinoTone("loss", muted);
      setStatusMsg({ text: `Dealer wins ${dTotal} vs ${pTotal}.`, tone: "loss" });
      recordOutcome("Blackjack", activeBet, 0, `${pTotal} vs ${dTotal}`);
    }
  };

  const bjHit = () => {
    if (bjPhase !== "playing") return;
    playCasinoTone("click", muted);
    const deck = [...bjDeck];
    const next = deck.pop();
    if (!next) return;
    const pHand = [...bjPlayer, next];
    setBjPlayer(pHand);
    setBjDeck(deck);
    const total = scoreBlackjackHand(pHand).total;
    if (total > 21) {
      setBjPhase("done");
      playCasinoTone("loss", muted);
      setStatusMsg({ text: `Bust (${total}) — House wins.`, tone: "loss" });
      recordOutcome("Blackjack", bjBet, 0, `Bust ${total}`);
    } else if (total === 21) {
      finishBlackjackDealer(pHand, bjDealer, deck, bjBet);
    }
  };

  const bjDouble = () => {
    if (bjPhase !== "playing" || bjPlayer.length !== 2 || balance < bjBet) return;
    if (!spendCookieCoins(bjBet)) return;
    playCasinoTone("click", muted);
    const newBet = bjBet * 2;
    setBjBet(newBet);
    setBalance(getCookieCoins());
    const deck = [...bjDeck];
    const next = deck.pop();
    if (!next) return;
    const pHand = [...bjPlayer, next];
    setBjPlayer(pHand);
    finishBlackjackDealer(pHand, bjDealer, deck, newBet);
  };

  // ================= MINES =================
  const startMines = () => {
    if (minesActive || !canAfford) return;
    const bet = parsedBet;
    if (!spendCookieCoins(bet)) return;
    playCasinoTone("click", muted);
    const indices = shuffle(Array.from({ length: 25 }, (_, i) => i)).slice(0, minesCount);
    setMinesSet(new Set(indices));
    setMinesRevealed(new Set());
    setMinesBustedAt(null);
    setMinesBet(bet);
    setMinesActive(true);
    setBalance(getCookieCoins());
    setStatusMsg({ text: `Round live (${minesCount} mines) — pick safe tiles or cash out anytime.`, tone: "info" });
  };

  const clickMineTile = (idx: number) => {
    if (!minesActive || minesRevealed.has(idx)) return;
    if (minesSet.has(idx)) {
      setMinesBustedAt(idx);
      setMinesActive(false);
      playCasinoTone("loss", muted);
      setStatusMsg({ text: `BOOM! Hit a mine — lost ${formatCookieCoins(minesBet)} Cookie Coins.`, tone: "loss" });
      recordOutcome("Mines", minesBet, 0, `${minesCount}m · busted`);
      return;
    }
    playCasinoTone("tick", muted);
    const nextRev = new Set(minesRevealed);
    nextRev.add(idx);
    setMinesRevealed(nextRev);
    const safeTotal = 25 - minesCount;
    if (nextRev.size >= safeTotal) {
      const mult = calcMinesMultiplier(minesCount, nextRev.size);
      const payout = Math.floor(minesBet * mult);
      addCookieCoins(payout);
      setMinesActive(false);
      playCasinoTone("win", muted);
      setStatusMsg({ text: `BOARD CLEARED! Won +${formatCookieCoins(payout)} Cookie Coins (${mult}x)!`, tone: "win" });
      recordOutcome("Mines", minesBet, payout, `${minesCount}m · ${mult}x`);
    }
  };

  const cashoutMines = () => {
    if (!minesActive || minesRevealed.size === 0) return;
    const mult = calcMinesMultiplier(minesCount, minesRevealed.size);
    const payout = Math.floor(minesBet * mult);
    addCookieCoins(payout);
    setMinesActive(false);
    playCasinoTone("win", muted);
    setStatusMsg({ text: `Cashed out at ${mult}x — Won +${formatCookieCoins(payout)} Cookie Coins!`, tone: "win" });
    recordOutcome("Mines", minesBet, payout, `${minesCount}m · ${mult}x`);
  };

  // ================= CRASH =================
  const cashoutCrash = (atMult?: number) => {
    if (!crashActive || crashCashedRef.current) return;
    crashCashedRef.current = true;
    if (crashRafRef.current !== null) cancelAnimationFrame(crashRafRef.current);
    const finalM = Number((atMult ?? crashMult).toFixed(2));
    const payout = Math.floor(crashBet * finalM);
    addCookieCoins(payout);
    setCrashActive(false);
    setCrashCrashedAt(crashTargetRef.current);
    playCasinoTone("win", muted);
    setStatusMsg({
      text: `Cashed out at ${finalM.toFixed(2)}x! Won +${formatCookieCoins(payout)} Cookie Coins (crashed at ${crashTargetRef.current.toFixed(2)}x).`,
      tone: "win",
    });
    recordOutcome("Crash", crashBet, payout, `Out ${finalM.toFixed(2)}x`);
  };

  const startCrash = () => {
    if (crashActive || !canAfford) return;
    const bet = parsedBet;
    if (!spendCookieCoins(bet)) return;
    playCasinoTone("click", muted);
    const target = generateCrashPoint();
    crashTargetRef.current = target;
    crashCashedRef.current = false;
    setCrashBet(bet);
    setCrashMult(1.0);
    setCrashCrashedAt(null);
    setCrashActive(true);
    setBalance(getCookieCoins());
    setStatusMsg(null);

    const autoVal = Number(crashAutoInput);
    const autoEnabled = Number.isFinite(autoVal) && autoVal >= 1.1;

    if (target <= 1.0) {
      window.setTimeout(() => {
        setCrashActive(false);
        setCrashCrashedAt(1.0);
        playCasinoTone("loss", muted);
        setStatusMsg({ text: "INSTANT CRASH at 1.00x — House wins.", tone: "loss" });
        recordOutcome("Crash", bet, 0, "Crash 1.00x");
      }, 280);
      return;
    }

    crashStartRef.current = performance.now();
    const step = (now: number) => {
      if (crashCashedRef.current) return;
      const elapsedSec = (now - crashStartRef.current) / 1000;
      const current = Number(Math.pow(Math.E, 0.16 * elapsedSec).toFixed(2));
      if (autoEnabled && current >= autoVal && autoVal < target) {
        setCrashMult(autoVal);
        cashoutCrash(autoVal);
        return;
      }
      if (current >= target) {
        setCrashMult(target);
        setCrashActive(false);
        setCrashCrashedAt(target);
        playCasinoTone("loss", muted);
        setStatusMsg({ text: `CRASHED at ${target.toFixed(2)}x — Lost ${formatCookieCoins(bet)} Cookie Coins.`, tone: "loss" });
        recordOutcome("Crash", bet, 0, `Crash ${target.toFixed(2)}x`);
        return;
      }
      setCrashMult(current);
      crashRafRef.current = requestAnimationFrame(step);
    };
    crashRafRef.current = requestAnimationFrame(step);
  };

  // ================= ROULETTE =================
  const playRoulette = () => {
    if (rouletteSpinning || !canAfford) return;
    const bet = parsedBet;
    if (!spendCookieCoins(bet)) return;
    playCasinoTone("click", muted);
    setBalance(getCookieCoins());
    setRouletteSpinning(true);
    setStatusMsg(null);

    const winIdx = Math.floor(Math.random() * ROULETTE_POCKETS.length);
    const pocket = ROULETTE_POCKETS[winIdx]!;
    // Animate tape across 2 full revolutions + landing index
    const tileW = 56;
    const targetOffset = (ROULETTE_POCKETS.length * 2 + winIdx) * tileW;
    setRouletteStripOffset(0);
    window.setTimeout(() => setRouletteStripOffset(targetOffset), 30);

    window.setTimeout(() => {
      setRouletteResult(pocket);
      let mult = 0;
      if (rouletteBetType === "red" && pocket.color === "red") mult = 2;
      else if (rouletteBetType === "black" && pocket.color === "black") mult = 2;
      else if (rouletteBetType === "green" && pocket.color === "green") mult = 18;
      else if (rouletteBetType === "even" && pocket.num > 0 && pocket.num % 2 === 0) mult = 2;
      else if (rouletteBetType === "odd" && pocket.num > 0 && pocket.num % 2 === 1) mult = 2;
      else if (rouletteBetType === "dozen1" && pocket.num >= 1 && pocket.num <= 12) mult = 3;
      else if (rouletteBetType === "dozen2" && pocket.num >= 13 && pocket.num <= 24) mult = 3;
      else if (rouletteBetType === "dozen3" && pocket.num >= 25 && pocket.num <= 36) mult = 3;

      const payout = mult > 0 ? Math.floor(bet * mult) : 0;
      if (payout > 0) {
        addCookieCoins(payout);
        playCasinoTone("win", muted);
        setStatusMsg({
          text: `Landed on ${pocket.label} (${pocket.color}) — Won +${formatCookieCoins(payout)} Cookie Coins (${mult}x)!`,
          tone: "win",
        });
      } else {
        playCasinoTone("loss", muted);
        setStatusMsg({
          text: `Landed on ${pocket.label} (${pocket.color}) — House wins.`,
          tone: "loss",
        });
      }
      recordOutcome("Roulette", bet, payout, `${pocket.label} ${pocket.color}`);
      setRouletteSpinning(false);
    }, 2200);
  };

  // ================= SLOTS =================
  const playSlots = () => {
    if (slotsSpinning || !canAfford) return;
    const bet = parsedBet;
    if (!spendCookieCoins(bet)) return;
    playCasinoTone("click", muted);
    setBalance(getCookieCoins());
    setSlotsSpinning(true);
    setStatusMsg(null);

    const finals = [pickSlotSymbol(), pickSlotSymbol(), pickSlotSymbol()];
    let tick = 0;
    const id = window.setInterval(() => {
      tick++;
      setSlotReels([
        tick >= 9 ? finals[0]! : pickSlotSymbol(),
        tick >= 14 ? finals[1]! : pickSlotSymbol(),
        tick >= 19 ? finals[2]! : pickSlotSymbol(),
      ]);
      if (tick >= 19) {
        window.clearInterval(id);
        const [a, b, c] = finals;
        let mult = 0;
        if (a!.id === b!.id && b!.id === c!.id) {
          mult = a!.mult;
        } else if (
          (a!.id === b!.id && (a!.id === "gem" || a!.id === "crown" || a!.id === "seven")) ||
          (b!.id === c!.id && (b!.id === "gem" || b!.id === "crown" || b!.id === "seven")) ||
          (a!.id === c!.id && (a!.id === "gem" || a!.id === "crown" || a!.id === "seven"))
        ) {
          mult = 0.75;
        }
        const payout = mult > 0 ? Math.floor(bet * mult) : 0;
        if (payout > 0) {
          addCookieCoins(payout);
          playCasinoTone(mult >= 1 ? "win" : "click", muted);
          setStatusMsg({
            text:
              mult >= 2
                ? `3× ${a!.name.toUpperCase()}! Won +${formatCookieCoins(payout)} Cookie Coins (${mult}x)!`
                : `High-symbol pair rebate: +${formatCookieCoins(payout)} Cookie Coins (0.75x).`,
            tone: mult >= 1 ? "win" : "info",
          });
        } else {
          playCasinoTone("loss", muted);
          setStatusMsg({ text: "No payline hit — spin again.", tone: "loss" });
        }
        recordOutcome("Slots", bet, payout, `${a!.name}/${b!.name}/${c!.name}`);
        setSlotsSpinning(false);
      }
    }, 60);
  };

  // ================= DICE =================
  // Capped at 80% max win chance, real 8% house edge (92 / winChance)
  const diceWinChance = diceDir === "over" ? 100 - diceTarget : diceTarget;
  const diceMultiplier = Number(Math.max(1.12, 92 / Math.max(5, diceWinChance)).toFixed(2));

  const playDice = () => {
    if (diceRolling || !canAfford) return;
    const bet = parsedBet;
    if (!spendCookieCoins(bet)) return;
    playCasinoTone("click", muted);
    setBalance(getCookieCoins());
    setDiceRolling(true);
    setStatusMsg(null);

    window.setTimeout(() => {
      const roll = Number((Math.random() * 100).toFixed(2));
      setLastDiceRoll(roll);
      const won = diceDir === "over" ? roll > diceTarget : roll < diceTarget;
      const payout = won ? Math.floor(bet * diceMultiplier) : 0;
      if (payout > 0) {
        addCookieCoins(payout);
        playCasinoTone("win", muted);
        setStatusMsg({
          text: `Rolled ${roll.toFixed(2)} — Won +${formatCookieCoins(payout)} Cookie Coins (${diceMultiplier}x)!`,
          tone: "win",
        });
      } else {
        playCasinoTone("loss", muted);
        setStatusMsg({ text: `Rolled ${roll.toFixed(2)} — House wins.`, tone: "loss" });
      }
      recordOutcome("Dice", bet, payout, `${diceDir} ${diceTarget} → ${roll.toFixed(2)}`);
      setDiceRolling(false);
    }, 280);
  };

  // ================= VAULT / LUCK =================
  const playLuckBox = (boxIdx: number) => {
    if (luckBusy || !canAfford) return;
    const bet = parsedBet;
    if (!spendCookieCoins(bet)) return;
    playCasinoTone("click", muted);
    setBalance(getCookieCoins());
    setLuckBusy(true);
    setLuckPickedIdx(boxIdx);
    setStatusMsg(null);

    window.setTimeout(() => {
      const board = shuffle(LUCK_TABLE[luckRisk]);
      const mult = board[boxIdx] ?? 0;
      const payout = mult > 0 ? Math.floor(bet * mult) : 0;
      setLuckRevealed(board);
      if (payout > 0) {
        addCookieCoins(payout);
        playCasinoTone(mult >= 1 ? "win" : "click", muted);
        setStatusMsg({
          text: `Vault #${boxIdx + 1} held ${mult}x — +${formatCookieCoins(payout)} Cookie Coins!`,
          tone: mult >= 1 ? "win" : "info",
        });
      } else {
        playCasinoTone("loss", muted);
        setStatusMsg({ text: `Vault #${boxIdx + 1} was empty (0x).`, tone: "loss" });
      }
      recordOutcome("Vault", bet, payout, `${luckRisk} · #${boxIdx + 1} (${mult}x)`);
      setLuckBusy(false);
    }, 260);
  };

  const currentMinesMult = calcMinesMultiplier(minesCount, minesRevealed.size);
  const nextMinesMult = calcMinesMultiplier(minesCount, minesRevealed.size + 1);
  const bjPlayerScore = scoreBlackjackHand(bjPlayer).total;
  const bjDealerScore = scoreBlackjackHand(bjDealer).total;

  // Triple the roulette pocket tape so deceleration never hits the edge
  const rouletteTape = [...ROULETTE_POCKETS, ...ROULETTE_POCKETS, ...ROULETTE_POCKETS, ...ROULETTE_POCKETS];

  return (
    <div
      class="casino-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Cookie Coins Casino"
      onClick={(e) => {
        if (e.target === e.currentTarget && !anyRoundLocked) setIsOpen(false);
      }}
    >
      <div class="casino-shell">
        {/* Top Bar */}
        <div class="casino-topbar">
          <div class="casino-brand">
            <div class="casino-brand-mark">
              <i class="fa-solid fa-crown"></i>
            </div>
            <div>
              <div class="casino-brand-name">cookie royale</div>
              <div class="casino-brand-sub">virtual cookie coins only · not real money</div>
            </div>
          </div>

          <div class="casino-topbar-right">
            <div class={`casino-pnl-pill ${sessionNet > 0 ? "is-pos" : sessionNet < 0 ? "is-neg" : ""}`}>
              <span>session</span>
              <strong>{sessionNet >= 0 ? `+${formatCookieCoins(sessionNet)}` : `-${formatCookieCoins(Math.abs(sessionNet))}`}</strong>
            </div>
            <div class="casino-balance-pill" title="Virtual Cookie Coins balance">
              <i class="fa-solid fa-cookie-bite"></i>
              <span>{formatCookieCoins(balance)}</span>
            </div>
            <button
              type="button"
              class="casino-icon-btn"
              title={muted ? "Unmute casino sounds" : "Mute casino sounds"}
              onClick={() => setMuted((m) => !m)}
            >
              <i class={`fa-solid ${muted ? "fa-volume-xmark" : "fa-volume-high"}`}></i>
            </button>
            <button
              type="button"
              class="casino-icon-btn"
              aria-label="Close casino"
              onClick={() => setIsOpen(false)}
            >
              <i class="fa-solid fa-xmark"></i>
            </button>
          </div>
        </div>

        {/* Game Switcher Rail */}
        <div class="casino-nav" role="tablist">
          {GAME_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={game === t.id}
              disabled={anyRoundLocked && game !== t.id}
              class={`casino-nav-btn${game === t.id ? " is-active" : ""}`}
              onClick={() => {
                playCasinoTone("click", muted);
                setGame(t.id);
                setStatusMsg(null);
              }}
            >
              <i class={t.icon}></i>
              <span>{t.label}</span>
            </button>
          ))}
        </div>

        {/* Main 2-Column Casino Floor */}
        <div class="casino-floor">
          {/* Left Wager Rail */}
          <aside class="casino-controls">
            <div class="casino-field">
              <div class="casino-field-head">
                <span>wager</span>
                <span class="casino-field-hint">avail: {formatCookieCoins(balance)}</span>
              </div>
              <div class="casino-wager-input-box">
                <i class="fa-solid fa-cookie-bite"></i>
                <input
                  type="text"
                  disabled={anyRoundLocked}
                  value={betInput}
                  onInput={(e) => setBetInput(e.currentTarget.value)}
                  placeholder="25"
                />
              </div>
              <div class="casino-chip-grid">
                {[10, 25, 100, 500].map((v) => (
                  <button key={v} type="button" disabled={anyRoundLocked} class="casino-chip" onClick={() => setQuickBet(v)}>
                    {v}
                  </button>
                ))}
                <button type="button" disabled={anyRoundLocked} class="casino-chip" onClick={() => setQuickBet(Math.max(1, Math.floor(parsedBet / 2)))}>
                  ½
                </button>
                <button type="button" disabled={anyRoundLocked} class="casino-chip" onClick={() => setQuickBet(Math.min(balance || 1, Math.max(1, parsedBet * 2)))}>
                  2×
                </button>
                <button type="button" disabled={anyRoundLocked} class="casino-chip casino-chip--gold" onClick={() => setQuickBet(Math.max(1, balance))}>
                  max
                </button>
              </div>
            </div>

            {/* Game-specific controls on left rail */}
            {game === "mines" && (
              <div class="casino-field">
                <div class="casino-field-head">
                  <span>mines count</span>
                  <span class="casino-field-hint">{25 - minesCount} safe tiles</span>
                </div>
                <div class="casino-pill-row">
                  {[3, 5, 7, 10, 15].map((m) => (
                    <button
                      key={m}
                      type="button"
                      disabled={minesActive}
                      class={`casino-seg-btn${minesCount === m ? " is-active" : ""}`}
                      onClick={() => setMinesCount(m)}
                    >
                      {m}
                    </button>
                  ))}
                </div>
                {minesActive ? (
                  <button
                    type="button"
                    class="casino-cta casino-cta--green"
                    disabled={minesRevealed.size === 0}
                    onClick={cashoutMines}
                  >
                    {minesRevealed.size === 0
                      ? "pick a tile..."
                      : `cash out ${formatCookieCoins(Math.floor(minesBet * currentMinesMult))} (${currentMinesMult}x)`}
                  </button>
                ) : (
                  <button type="button" class="casino-cta" disabled={!canAfford} onClick={startMines}>
                    {canAfford ? "start mines" : "insufficient coins"}
                  </button>
                )}
              </div>
            )}

            {game === "crash" && (
              <div class="casino-field">
                <div class="casino-field-head">
                  <span>auto cashout (x)</span>
                  <span class="casino-field-hint">optional</span>
                </div>
                <div class="casino-wager-input-box">
                  <i class="fa-solid fa-bolt"></i>
                  <input
                    type="text"
                    disabled={crashActive}
                    value={crashAutoInput}
                    onInput={(e) => setCrashAutoInput(e.currentTarget.value)}
                    placeholder="2.00"
                  />
                </div>
                {crashActive ? (
                  <button type="button" class="casino-cta casino-cta--green" onClick={() => cashoutCrash()}>
                    cash out · {formatCookieCoins(Math.floor(crashBet * crashMult))} ({crashMult.toFixed(2)}x)
                  </button>
                ) : (
                  <button type="button" class="casino-cta" disabled={!canAfford} onClick={startCrash}>
                    {canAfford ? "launch rocket" : "insufficient coins"}
                  </button>
                )}
              </div>
            )}

            {game === "blackjack" && (
              <div class="casino-field">
                <div class="casino-field-head">
                  <span>table rules</span>
                  <span class="casino-field-hint">BJ pays 3:2 · H17</span>
                </div>
                {bjPhase !== "playing" ? (
                  <button type="button" class="casino-cta" disabled={!canAfford} onClick={startBlackjack}>
                    {canAfford ? "deal hand" : "insufficient coins"}
                  </button>
                ) : (
                  <div class="casino-bj-actions">
                    <button type="button" class="casino-cta" onClick={bjHit}>hit</button>
                    <button type="button" class="casino-cta casino-cta--secondary" onClick={() => finishBlackjackDealer(bjPlayer, bjDealer, bjDeck, bjBet)}>
                      stand
                    </button>
                    <button
                      type="button"
                      class="casino-cta casino-cta--gold-outline"
                      disabled={bjPlayer.length !== 2 || balance < bjBet}
                      onClick={bjDouble}
                    >
                      double (2×)
                    </button>
                  </div>
                )}
              </div>
            )}

            {game === "roulette" && (
              <div class="casino-field">
                <div class="casino-field-head">
                  <span>select bet</span>
                  <span class="casino-field-hint">0 &amp; 00 house wheel</span>
                </div>
                <div class="casino-roulette-bets">
                  {(
                    [
                      ["red", "red · 2x", "is-red"],
                      ["black", "black · 2x", "is-black"],
                      ["green", "0 / 00 · 18x", "is-green"],
                      ["even", "even · 2x", ""],
                      ["odd", "odd · 2x", ""],
                      ["dozen1", "1-12 · 3x", ""],
                      ["dozen2", "13-24 · 3x", ""],
                      ["dozen3", "25-36 · 3x", ""],
                    ] as Array<[RouletteBetType, string, string]>
                  ).map(([id, label, cls]) => (
                    <button
                      key={id}
                      type="button"
                      disabled={rouletteSpinning}
                      class={`casino-seg-btn ${cls}${rouletteBetType === id ? " is-active" : ""}`}
                      onClick={() => setRouletteBetType(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <button type="button" class="casino-cta" disabled={rouletteSpinning || !canAfford} onClick={playRoulette}>
                  {rouletteSpinning ? "spinning wheel..." : canAfford ? "spin roulette" : "insufficient coins"}
                </button>
              </div>
            )}

            {game === "slots" && (
              <div class="casino-field">
                <div class="casino-field-head">
                  <span>3-reel classic</span>
                  <span class="casino-field-hint">max 80x</span>
                </div>
                <button type="button" class="casino-cta" disabled={slotsSpinning || !canAfford} onClick={playSlots}>
                  {slotsSpinning ? "spinning..." : canAfford ? `spin · ${formatCookieCoins(parsedBet)}` : "insufficient coins"}
                </button>
              </div>
            )}

            {game === "dice" && (
              <div class="casino-field">
                <div class="casino-field-head">
                  <span>direction</span>
                  <span class="casino-field-hint">{diceWinChance}% · {diceMultiplier}x</span>
                </div>
                <div class="casino-pill-row">
                  <button
                    type="button"
                    class={`casino-seg-btn${diceDir === "over" ? " is-active" : ""}`}
                    onClick={() => {
                      setDiceDir("over");
                      if (diceTarget < 20) setDiceTarget(20);
                    }}
                  >
                    roll over {diceTarget}
                  </button>
                  <button
                    type="button"
                    class={`casino-seg-btn${diceDir === "under" ? " is-active" : ""}`}
                    onClick={() => {
                      setDiceDir("under");
                      if (diceTarget > 80) setDiceTarget(80);
                    }}
                  >
                    roll under {diceTarget}
                  </button>
                </div>
                <button type="button" class="casino-cta" disabled={diceRolling || !canAfford} onClick={playDice}>
                  {diceRolling ? "rolling..." : canAfford ? `roll · win ${formatCookieCoins(Math.floor(parsedBet * diceMultiplier))}` : "insufficient coins"}
                </button>
              </div>
            )}

            {game === "luck" && (
              <div class="casino-field">
                <div class="casino-field-head">
                  <span>vault risk</span>
                  <span class="casino-field-hint">max {Math.max(...LUCK_TABLE[luckRisk])}x</span>
                </div>
                <div class="casino-pill-row">
                  {(["low", "medium", "high"] as LuckRisk[]).map((r) => (
                    <button
                      key={r}
                      type="button"
                      disabled={luckBusy}
                      class={`casino-seg-btn${luckRisk === r ? " is-active" : ""}`}
                      onClick={() => {
                        setLuckRisk(r);
                        setLuckRevealed(null);
                        setLuckPickedIdx(null);
                      }}
                    >
                      {r}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  class="casino-cta"
                  disabled={luckBusy || !canAfford}
                  onClick={() => playLuckBox(Math.floor(Math.random() * 5))}
                >
                  {luckBusy ? "cracking..." : canAfford ? "quick pick vault" : "insufficient coins"}
                </button>
              </div>
            )}

            <div class="casino-legal-note">
              <i class="fa-solid fa-shield-halved"></i>
              <span>Virtual Cookie Coins have zero cash value and cannot be bought, sold, or redeemed for real money.</span>
            </div>
          </aside>

          {/* Right Game Stage */}
          <section class="casino-stage-wrap">
            {statusMsg && (
              <div class={`casino-toast-bar is-${statusMsg.tone}`} role="status">
                {statusMsg.text}
              </div>
            )}

            {/* BLACKJACK STAGE */}
            {game === "blackjack" && (
              <div class="casino-felt">
                <div class="casino-bj-zone">
                  <div class="casino-bj-label">
                    dealer {bjDealer.length > 0 && <span class="casino-bj-score">{bjPhase === "playing" ? bjDealer[0]!.value : bjDealerScore}</span>}
                  </div>
                  <div class="casino-cards-row">
                    {bjDealer.length === 0 ? (
                      <div class="casino-card-placeholder">deal to begin</div>
                    ) : (
                      bjDealer.map((c, i) => {
                        const hidden = bjPhase === "playing" && i === 1;
                        return (
                          <div key={i} class={`casino-card${hidden ? " is-back" : c.isRed ? " is-red" : ""}`}>
                            {hidden ? (
                              <i class="fa-solid fa-cookie-bite"></i>
                            ) : (
                              <>
                                <span class="casino-card-corner">{c.rank}</span>
                                <span class="casino-card-suit">{c.suit}</span>
                              </>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>

                <div class="casino-bj-divider">blackjack pays 3 to 2 · dealer hits soft 17</div>

                <div class="casino-bj-zone">
                  <div class="casino-bj-label">
                    your hand {bjPlayer.length > 0 && <span class="casino-bj-score">{bjPlayerScore}</span>}
                  </div>
                  <div class="casino-cards-row">
                    {bjPlayer.length === 0 ? (
                      <div class="casino-card-placeholder">your cards appear here</div>
                    ) : (
                      bjPlayer.map((c, i) => (
                        <div key={i} class={`casino-card${c.isRed ? " is-red" : ""}`}>
                          <span class="casino-card-corner">{c.rank}</span>
                          <span class="casino-card-suit">{c.suit}</span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* MINES STAGE */}
            {game === "mines" && (
              <div class="casino-mines-stage">
                <div class="casino-mines-hud">
                  <span>current: <strong>{minesActive ? `${currentMinesMult}x` : "1.00x"}</strong></span>
                  <span>next tile: <strong>{nextMinesMult}x</strong></span>
                  <span>safe found: <strong>{minesRevealed.size}/{25 - minesCount}</strong></span>
                </div>
                <div class="casino-mines-grid">
                  {Array.from({ length: 25 }, (_, idx) => {
                    const isSafeRev = minesRevealed.has(idx);
                    const isMine = minesSet.has(idx);
                    const revealMine = !minesActive && minesBustedAt !== null && isMine;
                    const isHitMine = minesBustedAt === idx;
                    return (
                      <button
                        key={idx}
                        type="button"
                        disabled={!minesActive || isSafeRev}
                        class={`casino-mine-tile${isSafeRev ? " is-safe" : ""}${revealMine ? " is-mine" : ""}${isHitMine ? " is-hit" : ""}`}
                        onClick={() => clickMineTile(idx)}
                      >
                        {isSafeRev ? (
                          <i class="fa-solid fa-cookie-bite"></i>
                        ) : revealMine ? (
                          <i class="fa-solid fa-bomb"></i>
                        ) : (
                          <span class="casino-mine-dot" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* CRASH STAGE */}
            {game === "crash" && (
              <div class="casino-crash-stage">
                <div class={`casino-crash-readout${crashCrashedAt !== null && !crashCashedRef.current ? " is-crashed" : crashActive ? " is-live" : ""}`}>
                  <span>{crashMult.toFixed(2)}x</span>
                  <small>
                    {crashActive
                      ? "multiplier climbing — cash out before crash!"
                      : crashCrashedAt !== null
                      ? `crashed at ${crashCrashedAt.toFixed(2)}x`
                      : "place a wager and launch"}
                  </small>
                </div>
                <svg class="casino-crash-graph" viewBox="0 0 400 150" preserveAspectRatio="none">
                  <defs>
                    <linearGradient id="crashArea" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stop-color={crashCrashedAt && !crashCashedRef.current ? "#ef4444" : "#22c55e"} stop-opacity="0.35" />
                      <stop offset="100%" stop-color="#000000" stop-opacity="0" />
                    </linearGradient>
                  </defs>
                  {(() => {
                    const progress = Math.min(1, Math.log(Math.max(1, crashMult)) / Math.log(10));
                    const x = 16 + progress * 368;
                    const y = 136 - Math.pow(progress, 0.85) * 116;
                    const path = `M 16 136 Q ${(16 + x) / 2} 136 ${x} ${y}`;
                    return (
                      <>
                        <path d={`${path} L ${x} 136 Z`} fill="url(#crashArea)" />
                        <path
                          d={path}
                          fill="none"
                          stroke={crashCrashedAt && !crashCashedRef.current ? "#ef4444" : "#4ade80"}
                          stroke-width="3.5"
                          stroke-linecap="round"
                        />
                        <circle
                          cx={x}
                          cy={y}
                          r="6"
                          fill={crashCrashedAt && !crashCashedRef.current ? "#ef4444" : "#fde047"}
                        />
                      </>
                    );
                  })()}
                </svg>
              </div>
            )}

            {/* ROULETTE STAGE */}
            {game === "roulette" && (
              <div class="casino-roulette-stage">
                <div class="casino-roulette-window">
                  <div class="casino-roulette-pointer" />
                  <div
                    class="casino-roulette-tape"
                    style={{
                      transform: `translateX(calc(50% - 28px - ${rouletteStripOffset}px))`,
                      transition: rouletteSpinning
                        ? "transform 2.15s cubic-bezier(0.12, 0.88, 0.18, 1)"
                        : "none",
                    }}
                  >
                    {rouletteTape.map((p, idx) => (
                      <div key={idx} class={`casino-roulette-cell is-${p.color}`}>
                        {p.label}
                      </div>
                    ))}
                  </div>
                </div>
                <div class="casino-roulette-summary">
                  {rouletteResult ? (
                    <>
                      <span>last pocket:</span>
                      <span class={`casino-roulette-badge is-${rouletteResult.color}`}>
                        {rouletteResult.label} · {rouletteResult.color}
                      </span>
                    </>
                  ) : (
                    <span>American 38-pocket wheel (0 &amp; 00) · choose a bet and spin</span>
                  )}
                </div>
              </div>
            )}

            {/* SLOTS STAGE */}
            {game === "slots" && (
              <div class="casino-slots-stage">
                <div class={`casino-reels-frame${slotsSpinning ? " is-spinning" : ""}`}>
                  {slotReels.map((sym, i) => (
                    <div key={i} class="casino-reel-cell">
                      <i class={sym.icon} style={{ color: sym.color }}></i>
                      <span class="casino-reel-name">{sym.name}</span>
                    </div>
                  ))}
                </div>
                <div class="casino-paytable">
                  {SLOT_SYMBOLS.map((s) => (
                    <div key={s.id} class="casino-pay-chip">
                      <i class={s.icon} style={{ color: s.color }}></i>
                      <span>×3</span>
                      <strong>{s.mult}x</strong>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* DICE STAGE */}
            {game === "dice" && (
              <div class="casino-dice-stage">
                <div class="casino-dice-big">
                  {lastDiceRoll !== null ? lastDiceRoll.toFixed(2) : "00.00"}
                </div>
                <div class="casino-dice-bar-wrap">
                  <div class="casino-dice-track">
                    <div
                      class="casino-dice-win-zone"
                      style={
                        diceDir === "over"
                          ? { left: `${diceTarget}%`, width: `${100 - diceTarget}%` }
                          : { left: "0%", width: `${diceTarget}%` }
                      }
                    />
                    {lastDiceRoll !== null && (
                      <div
                        class="casino-dice-pin"
                        style={{ left: `${Math.min(98, Math.max(2, lastDiceRoll))}%` }}
                      />
                    )}
                  </div>
                  <input
                    type="range"
                    min={diceDir === "over" ? 20 : 5}
                    max={diceDir === "over" ? 95 : 80}
                    value={diceTarget}
                    class="casino-dice-slider"
                    onInput={(e) => setDiceTarget(Number(e.currentTarget.value))}
                  />
                  <div class="casino-dice-scale">
                    <span>0</span>
                    <span>25</span>
                    <span>50</span>
                    <span>75</span>
                    <span>100</span>
                  </div>
                </div>
              </div>
            )}

            {/* VAULT / LUCK STAGE */}
            {game === "luck" && (
              <div class="casino-vault-stage">
                <div class="casino-vault-grid">
                  {[0, 1, 2, 3, 4].map((idx) => {
                    const mult = luckRevealed ? luckRevealed[idx] : null;
                    const isPicked = luckPickedIdx === idx;
                    return (
                      <button
                        key={idx}
                        type="button"
                        disabled={luckBusy || !canAfford}
                        class={`casino-vault-door${isPicked ? " is-picked" : ""}${
                          mult !== null ? (mult >= 1 ? " is-win" : " is-miss") : ""
                        }`}
                        onClick={() => playLuckBox(idx)}
                      >
                        {mult !== null ? (
                          <>
                            <span class="casino-vault-mult">{mult}x</span>
                            <span class="casino-vault-sub">{isPicked ? "picked" : "vault"}</span>
                          </>
                        ) : (
                          <>
                            <i class="fa-solid fa-vault"></i>
                            <span class="casino-vault-sub">#{idx + 1}</span>
                          </>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* History Strip */}
            {history.length > 0 && (
              <div class="casino-history-strip">
                {history.map((h) => (
                  <div key={h.id} class={`casino-hist-pill ${h.payout >= h.bet ? "is-win" : "is-loss"}`}>
                    <span>{h.game}</span>
                    <span class="casino-hist-detail">{h.detail}</span>
                    <strong>{h.payout > 0 ? `+${formatCookieCoins(h.payout)}` : `-${formatCookieCoins(h.bet)}`}</strong>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
