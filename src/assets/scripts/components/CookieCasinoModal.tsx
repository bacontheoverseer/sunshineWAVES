import { useEffect, useState } from "preact/hooks";
import {
  addCookieCoins,
  formatCookieCoins,
  getCookieCoins,
  parseCoinAmountInput,
  spendCookieCoins,
} from "../core/cookieCoins.ts";

type CasinoTab = "dice" | "slots" | "luck";
type LuckRisk = "low" | "medium" | "high";

interface HistoryEntry {
  id: number;
  game: "Dice" | "Slots" | "Luck";
  bet: number;
  multiplier: number;
  payout: number;
  detail: string;
}

const SLOT_SYMBOLS = [
  { icon: "🍪", name: "Cookie", mult: 2.5, weight: 32 },
  { icon: "⭐", name: "Star", mult: 4, weight: 25 },
  { icon: "🍒", name: "Cherry", mult: 6, weight: 20 },
  { icon: "💎", name: "Diamond", mult: 12, weight: 13 },
  { icon: "👑", name: "Crown", mult: 22, weight: 7 },
  { icon: "7️⃣", name: "Seven", mult: 40, weight: 3 },
];

function pickWeightedSlotSymbol() {
  const total = SLOT_SYMBOLS.reduce((s, x) => s + x.weight, 0);
  let r = Math.random() * total;
  for (const sym of SLOT_SYMBOLS) {
    r -= sym.weight;
    if (r <= 0) return sym;
  }
  return SLOT_SYMBOLS[0]!;
}

const LUCK_TABLE: Record<LuckRisk, number[]> = {
  low: [0.5, 0.75, 1.0, 1.25, 1.6],
  medium: [0, 0.5, 1.0, 1.75, 3.0],
  high: [0, 0, 0, 2.0, 6.0],
};

function shuffleNumbers(arr: number[]): number[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = tmp;
  }
  return copy;
}

export default function CookieCasinoModal() {
  const [isOpen, setIsOpen] = useState(false);
  const [tab, setTab] = useState<CasinoTab>("dice");
  const [balance, setBalance] = useState<number>(() => getCookieCoins());
  const [betInput, setBetInput] = useState<string>("25");
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [bannerMsg, setBannerMsg] = useState<{ text: string; tone: "win" | "loss" | "info" } | null>(null);

  // Dice state
  const [diceDir, setDiceDir] = useState<"over" | "under">("over");
  const [diceTarget, setDiceTarget] = useState<number>(50);
  const [diceRolling, setDiceRolling] = useState(false);
  const [lastDiceRoll, setLastDiceRoll] = useState<number | null>(null);

  // Slots state
  const [reels, setReels] = useState<string[]>(["🍪", "⭐", "💎"]);
  const [slotsSpinning, setSlotsSpinning] = useState(false);

  // Luck state
  const [luckRisk, setLuckRisk] = useState<LuckRisk>("medium");
  const [luckRevealed, setLuckRevealed] = useState<number[] | null>(null);
  const [luckPickedIdx, setLuckPickedIdx] = useState<number | null>(null);
  const [luckBusy, setLuckBusy] = useState(false);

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

  if (!isOpen) return null;

  const parsedBet = parseCoinAmountInput(betInput);
  const canAfford = parsedBet >= 1 && balance >= parsedBet;

  const pushHistory = (entry: Omit<HistoryEntry, "id">) => {
    setHistory((prev) => [{ ...entry, id: Date.now() + Math.random() }, ...prev].slice(0, 10));
  };

  const setQuickBet = (amount: number) => {
    const clamped = Math.max(1, Math.floor(amount));
    setBetInput(String(clamped));
  };

  // --- DICE ---
  const diceWinChance = diceDir === "over" ? 100 - diceTarget : diceTarget;
  const diceMultiplier = Number(Math.max(1.02, (96 / Math.max(2, diceWinChance))).toFixed(2));

  const playDice = () => {
    if (diceRolling || !canAfford) return;
    const bet = parsedBet;
    if (!spendCookieCoins(bet)) {
      setBannerMsg({ text: "Not enough Cookie Coins for that bet.", tone: "loss" });
      return;
    }
    setBalance(getCookieCoins());
    setDiceRolling(true);
    setBannerMsg(null);

    window.setTimeout(() => {
      const roll = Number((Math.random() * 100).toFixed(2));
      setLastDiceRoll(roll);
      const won = diceDir === "over" ? roll > diceTarget : roll < diceTarget;
      const payout = won ? Math.floor(bet * diceMultiplier) : 0;
      if (payout > 0) {
        addCookieCoins(payout);
        setBannerMsg({
          text: `Rolled ${roll.toFixed(2)} — Won +${formatCookieCoins(payout)} Cookie Coins (${diceMultiplier}x)!`,
          tone: "win",
        });
      } else {
        setBannerMsg({
          text: `Rolled ${roll.toFixed(2)} — Better luck next roll!`,
          tone: "loss",
        });
      }
      setBalance(getCookieCoins());
      pushHistory({
        game: "Dice",
        bet,
        multiplier: won ? diceMultiplier : 0,
        payout,
        detail: `${diceDir} ${diceTarget} → ${roll.toFixed(2)}`,
      });
      setDiceRolling(false);
    }, 320);
  };

  // --- SLOTS ---
  const playSlots = () => {
    if (slotsSpinning || !canAfford) return;
    const bet = parsedBet;
    if (!spendCookieCoins(bet)) {
      setBannerMsg({ text: "Not enough Cookie Coins for that spin.", tone: "loss" });
      return;
    }
    setBalance(getCookieCoins());
    setSlotsSpinning(true);
    setBannerMsg(null);

    const finalReels = [
      pickWeightedSlotSymbol(),
      pickWeightedSlotSymbol(),
      pickWeightedSlotSymbol(),
    ];

    let tick = 0;
    const spinId = window.setInterval(() => {
      tick++;
      setReels([
        tick >= 7 ? finalReels[0]!.icon : pickWeightedSlotSymbol().icon,
        tick >= 11 ? finalReels[1]!.icon : pickWeightedSlotSymbol().icon,
        tick >= 15 ? finalReels[2]!.icon : pickWeightedSlotSymbol().icon,
      ]);
      if (tick >= 15) {
        window.clearInterval(spinId);
        const [a, b, c] = finalReels;
        let mult = 0;
        if (a!.icon === b!.icon && b!.icon === c!.icon) {
          mult = a!.mult;
        } else if (a!.icon === b!.icon || b!.icon === c!.icon || a!.icon === c!.icon) {
          mult = 1.25;
        }
        const payout = mult > 0 ? Math.floor(bet * mult) : 0;
        if (payout > 0) {
          addCookieCoins(payout);
          setBannerMsg({
            text:
              mult >= 2
                ? `JACKPOT! 3× ${a!.name} — Won +${formatCookieCoins(payout)} Cookie Coins (${mult}x)!`
                : `2-of-a-kind! Won +${formatCookieCoins(payout)} Cookie Coins (${mult}x)!`,
            tone: "win",
          });
        } else {
          setBannerMsg({ text: "No match this spin — try again!", tone: "loss" });
        }
        setBalance(getCookieCoins());
        pushHistory({
          game: "Slots",
          bet,
          multiplier: mult,
          payout,
          detail: `${a!.icon}${b!.icon}${c!.icon}`,
        });
        setSlotsSpinning(false);
      }
    }, 65);
  };

  // --- LUCK ---
  const playLuckBox = (boxIdx: number) => {
    if (luckBusy || !canAfford) return;
    const bet = parsedBet;
    if (!spendCookieCoins(bet)) {
      setBannerMsg({ text: "Not enough Cookie Coins for that pick.", tone: "loss" });
      return;
    }
    setBalance(getCookieCoins());
    setLuckBusy(true);
    setLuckPickedIdx(boxIdx);
    setBannerMsg(null);

    window.setTimeout(() => {
      const board = shuffleNumbers(LUCK_TABLE[luckRisk]);
      const mult = board[boxIdx] ?? 0;
      const payout = mult > 0 ? Math.floor(bet * mult) : 0;
      setLuckRevealed(board);
      if (payout > 0) {
        addCookieCoins(payout);
        setBannerMsg({
          text: `Chest #${boxIdx + 1} held ${mult}x — Won +${formatCookieCoins(payout)} Cookie Coins!`,
          tone: mult >= 1 ? "win" : "info",
        });
      } else {
        setBannerMsg({
          text: `Chest #${boxIdx + 1} was empty (0x) — pick another chest!`,
          tone: "loss",
        });
      }
      setBalance(getCookieCoins());
      pushHistory({
        game: "Luck",
        bet,
        multiplier: mult,
        payout,
        detail: `${luckRisk} · box #${boxIdx + 1} (${mult}x)`,
      });
      setLuckBusy(false);
    }, 260);
  };

  return (
    <div
      class="casino-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Cookie Coins Casino"
      onClick={(e) => {
        if (e.target === e.currentTarget) setIsOpen(false);
      }}
    >
      <div class="casino-modal">
        <div class="casino-header">
          <div class="casino-title-wrap">
            <div class="casino-title-icon">
              <i class="fa-solid fa-dice"></i>
            </div>
            <div>
              <h2 class="casino-title">cookie casino</h2>
              <div class="casino-subtitle">not real money · virtual cookie coins only</div>
            </div>
          </div>
          <div class="casino-header-right">
            <div class="casino-balance-pill" title="Your virtual Cookie Coins balance">
              <i class="fa-solid fa-cookie-bite"></i>
              <span>{formatCookieCoins(balance)}</span>
            </div>
            <button
              type="button"
              class="casino-close-btn"
              aria-label="Close casino"
              onClick={() => setIsOpen(false)}
            >
              <i class="fa-solid fa-xmark"></i>
            </button>
          </div>
        </div>

        <div class="casino-legal-banner">
          <i class="fa-solid fa-scale-balanced"></i>
          <span>
            For entertainment only. Uses virtual Cookie Coins with <strong>zero real-world monetary value</strong> — no real money, deposits, or cash-outs.
          </span>
        </div>

        <div class="casino-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "dice"}
            class={`casino-tab-btn${tab === "dice" ? " is-active" : ""}`}
            onClick={() => {
              setTab("dice");
              setBannerMsg(null);
            }}
          >
            <i class="fa-solid fa-dice-five"></i>
            <span>dice</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "slots"}
            class={`casino-tab-btn${tab === "slots" ? " is-active" : ""}`}
            onClick={() => {
              setTab("slots");
              setBannerMsg(null);
            }}
          >
            <i class="fa-solid fa-gem"></i>
            <span>slots</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "luck"}
            class={`casino-tab-btn${tab === "luck" ? " is-active" : ""}`}
            onClick={() => {
              setTab("luck");
              setLuckRevealed(null);
              setLuckPickedIdx(null);
              setBannerMsg(null);
            }}
          >
            <i class="fa-solid fa-clover"></i>
            <span>luck</span>
          </button>
        </div>

        {/* Shared Bet Controls */}
        <div class="casino-bet-bar">
          <label class="casino-bet-input-wrap">
            <span class="casino-bet-label">bet (cookie coins)</span>
            <input
              type="text"
              class="casino-bet-input"
              value={betInput}
              onInput={(e) => setBetInput(e.currentTarget.value)}
              placeholder="25"
            />
          </label>
          <div class="casino-quick-bets">
            {[10, 25, 100, 500].map((amt) => (
              <button
                key={amt}
                type="button"
                class="casino-chip-btn"
                onClick={() => setQuickBet(amt)}
              >
                {amt}
              </button>
            ))}
            <button
              type="button"
              class="casino-chip-btn"
              onClick={() => setQuickBet(Math.max(1, Math.floor(balance / 2)))}
            >
              ½
            </button>
            <button
              type="button"
              class="casino-chip-btn"
              onClick={() => setQuickBet(Math.max(1, balance))}
            >
              max
            </button>
          </div>
        </div>

        {bannerMsg && (
          <div class={`casino-result-banner is-${bannerMsg.tone}`} role="status">
            {bannerMsg.text}
          </div>
        )}

        {/* DICE GAME */}
        {tab === "dice" && (
          <div class="casino-stage">
            <div class="casino-dice-meter">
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
                    class="casino-dice-marker"
                    style={{ left: `${Math.min(98, Math.max(2, lastDiceRoll))}%` }}
                  >
                    {lastDiceRoll.toFixed(1)}
                  </div>
                )}
              </div>
              <input
                type="range"
                min={5}
                max={95}
                value={diceTarget}
                class="casino-dice-slider"
                onInput={(e) => setDiceTarget(Number(e.currentTarget.value))}
              />
            </div>

            <div class="casino-dice-stats">
              <div class="casino-stat-card">
                <span class="casino-stat-label">mode</span>
                <div style={{ display: "flex", gap: "6px" }}>
                  <button
                    type="button"
                    class={`casino-mini-toggle${diceDir === "over" ? " is-active" : ""}`}
                    onClick={() => setDiceDir("over")}
                  >
                    over {diceTarget}
                  </button>
                  <button
                    type="button"
                    class={`casino-mini-toggle${diceDir === "under" ? " is-active" : ""}`}
                    onClick={() => setDiceDir("under")}
                  >
                    under {diceTarget}
                  </button>
                </div>
              </div>
              <div class="casino-stat-card">
                <span class="casino-stat-label">win chance</span>
                <span class="casino-stat-val">{diceWinChance}%</span>
              </div>
              <div class="casino-stat-card">
                <span class="casino-stat-label">multiplier</span>
                <span class="casino-stat-val">{diceMultiplier}x</span>
              </div>
            </div>

            <button
              type="button"
              class="casino-play-btn"
              disabled={diceRolling || !canAfford}
              onClick={playDice}
            >
              {diceRolling
                ? "rolling..."
                : !canAfford
                ? "insufficient cookie coins"
                : `roll dice · win ${formatCookieCoins(Math.floor(parsedBet * diceMultiplier))}`}
            </button>
          </div>
        )}

        {/* SLOTS GAME */}
        {tab === "slots" && (
          <div class="casino-stage">
            <div class={`casino-slots-machine${slotsSpinning ? " is-spinning" : ""}`}>
              {reels.map((sym, i) => (
                <div key={i} class="casino-slot-reel">
                  <span>{sym}</span>
                </div>
              ))}
            </div>

            <div class="casino-slots-paytable">
              {SLOT_SYMBOLS.map((s) => (
                <span key={s.name} class="casino-pay-pill">
                  {s.icon}×3 = <strong>{s.mult}x</strong>
                </span>
              ))}
              <span class="casino-pay-pill">
                any ×2 = <strong>1.25x</strong>
              </span>
            </div>

            <button
              type="button"
              class="casino-play-btn"
              disabled={slotsSpinning || !canAfford}
              onClick={playSlots}
            >
              {slotsSpinning
                ? "spinning..."
                : !canAfford
                ? "insufficient cookie coins"
                : `spin slots (${formatCookieCoins(parsedBet)} coins)`}
            </button>
          </div>
        )}

        {/* LUCK GAME */}
        {tab === "luck" && (
          <div class="casino-stage">
            <div class="casino-luck-risks">
              {(["low", "medium", "high"] as LuckRisk[]).map((r) => (
                <button
                  key={r}
                  type="button"
                  class={`casino-mini-toggle${luckRisk === r ? " is-active" : ""}`}
                  onClick={() => {
                    setLuckRisk(r);
                    setLuckRevealed(null);
                    setLuckPickedIdx(null);
                  }}
                >
                  {r} risk (max {Math.max(...LUCK_TABLE[r])}x)
                </button>
              ))}
            </div>

            <div class="casino-luck-grid">
              {[0, 1, 2, 3, 4].map((idx) => {
                const mult = luckRevealed ? luckRevealed[idx] : null;
                const isPicked = luckPickedIdx === idx;
                return (
                  <button
                    key={idx}
                    type="button"
                    disabled={luckBusy || !canAfford}
                    class={`casino-luck-box${isPicked ? " is-picked" : ""}${
                      mult !== null ? (mult >= 1 ? " is-win" : " is-miss") : ""
                    }`}
                    onClick={() => playLuckBox(idx)}
                  >
                    {mult !== null ? (
                      <>
                        <span class="casino-luck-mult">{mult}x</span>
                        <span class="casino-luck-sub">{isPicked ? "your pick" : "revealed"}</span>
                      </>
                    ) : (
                      <>
                        <i class="fa-solid fa-box-open"></i>
                        <span class="casino-luck-sub">chest #{idx + 1}</span>
                      </>
                    )}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              class="casino-play-btn"
              disabled={luckBusy || !canAfford}
              onClick={() => playLuckBox(Math.floor(Math.random() * 5))}
            >
              {luckBusy
                ? "opening..."
                : !canAfford
                ? "insufficient cookie coins"
                : "quick pick a lucky chest"}
            </button>
          </div>
        )}

        {/* Recent History */}
        {history.length > 0 && (
          <div class="casino-history">
            <div class="casino-history-title">recent plays</div>
            <div class="casino-history-list">
              {history.map((h) => (
                <div key={h.id} class={`casino-history-pill ${h.payout >= h.bet ? "is-win" : "is-loss"}`}>
                  <span>{h.game}</span>
                  <span class="casino-history-detail">{h.detail}</span>
                  <strong>
                    {h.payout > 0 ? `+${formatCookieCoins(h.payout)}` : `-${formatCookieCoins(h.bet)}`}
                  </strong>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
