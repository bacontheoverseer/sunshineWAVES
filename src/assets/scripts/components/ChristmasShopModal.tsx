import { useEffect, useRef, useState } from "preact/hooks";
import {
  CHRISTMAS_PERKS,
  CHRISTMAS_RED_THEME_ID,
  addCandyCanes,
  canClaimDailyChristmasGift,
  claimDailyChristmasGift,
  getActiveChristmasPerks,
  getCandyCanes,
  getOwnedChristmasPerks,
  isChristmasSeason,
  purchaseChristmasPerk,
  setChristmasPerkActive,
  type ChristmasPerkId,
} from "../core/christmasEvent.ts";

type ChristmasMiniGameId = "gift_catcher" | "snowball_toss" | "gingerbread_dash";

const EXCLUSIVE_CHRISTMAS_GAMES: ReadonlyArray<{
  id: ChristmasMiniGameId;
  title: string;
  subtitle: string;
  controls: string;
  icon: string;
  accent: string;
}> = [
  {
    id: "gift_catcher",
    title: "santa's gift catcher",
    subtitle: "catch falling presents & golden gifts — dodge lumps of coal!",
    controls: "move mouse or arrow keys / A & D · 35s round",
    icon: "fa-sleigh",
    accent: "#ef4444",
  },
  {
    id: "snowball_toss",
    title: "snowball target toss",
    subtitle: "click popping snowmen & golden frosties before they vanish!",
    controls: "click / tap targets · 30s round",
    icon: "fa-snowman",
    accent: "#38bdf8",
  },
  {
    id: "gingerbread_dash",
    title: "gingerbread dash",
    subtitle: "jump over icicles & grab floating candy canes as far as you can!",
    controls: "space / up arrow / click to jump",
    icon: "fa-cookie-bite",
    accent: "#f59e0b",
  },
];

function ChristmasMiniGameCanvas({
  gameId,
  onEarnedCanes,
  onBack,
}: {
  gameId: ChristmasMiniGameId;
  onEarnedCanes: (canes: number, score: number, label: string) => void;
  onBack: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hudScore, setHudScore] = useState(0);
  const [hudCanes, setHudCanes] = useState(0);
  const [hudTime, setHudTime] = useState(gameId === "gift_catcher" ? 35 : gameId === "snowball_toss" ? 30 : 0);
  const [finished, setFinished] = useState<{ score: number; canes: number } | null>(null);
  const [runKey, setRunKey] = useState(0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const W = 560;
    const H = 310;
    canvas.width = W;
    canvas.height = H;

    let rafId = 0;
    let alive = true;
    let score = 0;
    let canes = 0;
    let ended = false;
    const startMs = performance.now();

    const finishGame = (label: string) => {
      if (ended) return;
      ended = true;
      alive = false;
      const finalCanes = Math.max(0, Math.floor(canes));
      setFinished({ score, canes: finalCanes });
      if (finalCanes > 0) {
        onEarnedCanes(finalCanes, score, label);
      }
    };

    const keys = { left: false, right: false, jump: false };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft" || e.key === "a" || e.key === "A") keys.left = true;
      if (e.key === "ArrowRight" || e.key === "d" || e.key === "D") keys.right = true;
      if (e.key === " " || e.key === "ArrowUp" || e.key === "w" || e.key === "W") {
        if (gameId === "gingerbread_dash") e.preventDefault();
        keys.jump = true;
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft" || e.key === "a" || e.key === "A") keys.left = false;
      if (e.key === "ArrowRight" || e.key === "d" || e.key === "D") keys.right = false;
      if (e.key === " " || e.key === "ArrowUp" || e.key === "w" || e.key === "W") keys.jump = false;
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);

    // Background snow particles
    const bgSnow = Array.from({ length: 34 }, () => ({
      x: Math.random() * W,
      y: Math.random() * H,
      r: 1 + Math.random() * 2,
      s: 0.4 + Math.random() * 1.1,
    }));

    const drawNightSky = () => {
      const grad = ctx.createLinearGradient(0, 0, 0, H);
      grad.addColorStop(0, "#12091c");
      grad.addColorStop(1, "#2a0e19");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = "rgba(255,255,255,0.65)";
      for (const f of bgSnow) {
        f.y += f.s;
        if (f.y > H) {
          f.y = -4;
          f.x = Math.random() * W;
        }
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    let cleanupPointer = () => {};

    if (gameId === "gift_catcher") {
      let sleighX = W / 2;
      const sleighW = 72;
      const sleighY = H - 34;
      const items: Array<{ x: number; y: number; vy: number; kind: "gift" | "gold" | "coal" }> = [];
      let spawnTimer = 0;

      const onMove = (e: PointerEvent) => {
        const rect = canvas.getBoundingClientRect();
        const relX = ((e.clientX - rect.left) / rect.width) * W;
        sleighX = Math.max(sleighW / 2, Math.min(W - sleighW / 2, relX));
      };
      canvas.addEventListener("pointermove", onMove);
      cleanupPointer = () => canvas.removeEventListener("pointermove", onMove);

      const loop = (now: number) => {
        if (!alive) return;
        const elapsedSec = (now - startMs) / 1000;
        const rem = Math.max(0, Math.ceil(35 - elapsedSec));
        setHudTime(rem);
        if (elapsedSec >= 35) {
          finishGame("santa's gift catcher");
          return;
        }

        if (keys.left) sleighX = Math.max(sleighW / 2, sleighX - 6.5);
        if (keys.right) sleighX = Math.min(W - sleighW / 2, sleighX + 6.5);

        spawnTimer++;
        if (spawnTimer % 26 === 0) {
          const roll = Math.random();
          const kind = roll < 0.16 ? "gold" : roll < 0.36 ? "coal" : "gift";
          items.push({
            x: 24 + Math.random() * (W - 48),
            y: -16,
            vy: 2.6 + Math.random() * 2.2,
            kind,
          });
        }

        drawNightSky();
        // Ground snow
        ctx.fillStyle = "#e2e8f0";
        ctx.fillRect(0, H - 14, W, 14);

        // Draw sleigh
        ctx.fillStyle = "#dc2626";
        ctx.fillRect(sleighX - sleighW / 2, sleighY - 12, sleighW, 18);
        ctx.fillStyle = "#facc15";
        ctx.fillRect(sleighX - sleighW / 2 - 4, sleighY + 6, sleighW + 8, 4);
        ctx.fillStyle = "#fef2f2";
        ctx.fillRect(sleighX - sleighW / 2, sleighY - 14, sleighW, 4);

        for (let i = items.length - 1; i >= 0; i--) {
          const it = items[i]!;
          it.y += it.vy;
          if (it.kind === "coal") {
            ctx.fillStyle = "#334155";
            ctx.beginPath();
            ctx.arc(it.x, it.y, 11, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = "#94a3b8";
            ctx.lineWidth = 1.5;
            ctx.stroke();
          } else {
            ctx.fillStyle = it.kind === "gold" ? "#facc15" : "#22c55e";
            ctx.fillRect(it.x - 11, it.y - 11, 22, 22);
            ctx.fillStyle = it.kind === "gold" ? "#dc2626" : "#ef4444";
            ctx.fillRect(it.x - 2, it.y - 11, 4, 22);
            ctx.fillRect(it.x - 11, it.y - 2, 22, 4);
          }

          if (
            it.y >= sleighY - 20 &&
            it.y <= sleighY + 14 &&
            Math.abs(it.x - sleighX) <= sleighW / 2 + 10
          ) {
            if (it.kind === "coal") {
              score = Math.max(0, score - 2);
            } else if (it.kind === "gold") {
              score += 5;
              canes += 5;
            } else {
              score += 1;
              canes += 2;
            }
            setHudScore(score);
            setHudCanes(canes);
            items.splice(i, 1);
            continue;
          }
          if (it.y > H + 20) items.splice(i, 1);
        }

        rafId = requestAnimationFrame(loop);
      };
      rafId = requestAnimationFrame(loop);
    } else if (gameId === "snowball_toss") {
      const targets: Array<{
        x: number;
        y: number;
        r: number;
        born: number;
        ttl: number;
        gold: boolean;
      }> = [];
      let lastSpawn = 0;

      const onClick = (e: PointerEvent) => {
        if (!alive) return;
        const rect = canvas.getBoundingClientRect();
        const mx = ((e.clientX - rect.left) / rect.width) * W;
        const my = ((e.clientY - rect.top) / rect.height) * H;
        for (let i = targets.length - 1; i >= 0; i--) {
          const t = targets[i]!;
          const dist = Math.hypot(mx - t.x, my - t.y);
          if (dist <= t.r + 8) {
            score += t.gold ? 5 : 1;
            canes += t.gold ? 8 : 3;
            setHudScore(score);
            setHudCanes(canes);
            targets.splice(i, 1);
            break;
          }
        }
      };
      canvas.addEventListener("pointerdown", onClick);
      cleanupPointer = () => canvas.removeEventListener("pointerdown", onClick);

      const loop = (now: number) => {
        if (!alive) return;
        const elapsedSec = (now - startMs) / 1000;
        const rem = Math.max(0, Math.ceil(30 - elapsedSec));
        setHudTime(rem);
        if (elapsedSec >= 30) {
          finishGame("snowball target toss");
          return;
        }

        if (now - lastSpawn > 650 && targets.length < 5) {
          lastSpawn = now;
          const gold = Math.random() < 0.2;
          targets.push({
            x: 45 + Math.random() * (W - 90),
            y: 45 + Math.random() * (H - 95),
            r: gold ? 20 : 24,
            born: now,
            ttl: gold ? 1400 : 2100,
            gold,
          });
        }

        drawNightSky();
        for (let i = targets.length - 1; i >= 0; i--) {
          const t = targets[i]!;
          if (now - t.born > t.ttl) {
            targets.splice(i, 1);
            continue;
          }
          // Snowman body
          ctx.fillStyle = t.gold ? "#fde047" : "#f8fafc";
          ctx.beginPath();
          ctx.arc(t.x, t.y + 8, t.r * 0.72, 0, Math.PI * 2);
          ctx.fill();
          ctx.beginPath();
          ctx.arc(t.x, t.y - 10, t.r * 0.52, 0, Math.PI * 2);
          ctx.fill();
          // Scarf
          ctx.fillStyle = "#dc2626";
          ctx.fillRect(t.x - 10, t.y - 2, 20, 4);
          // Eyes
          ctx.fillStyle = "#0f172a";
          ctx.beginPath();
          ctx.arc(t.x - 4, t.y - 12, 2, 0, Math.PI * 2);
          ctx.arc(t.x + 4, t.y - 12, 2, 0, Math.PI * 2);
          ctx.fill();
        }
        rafId = requestAnimationFrame(loop);
      };
      rafId = requestAnimationFrame(loop);
    } else {
      // Gingerbread Dash
      const groundY = H - 36;
      let py = groundY;
      let vy = 0;
      let jumpsLeft = 2;
      let speed = 4.6;
      let frame = 0;
      const obstacles: Array<{ x: number; w: number; h: number }> = [];
      const pickups: Array<{ x: number; y: number }> = [];

      const triggerJump = () => {
        if (jumpsLeft > 0) {
          vy = -10.8;
          jumpsLeft--;
        }
      };
      const onPointer = () => triggerJump();
      const onDashKey = (e: KeyboardEvent) => {
        if (e.key === " " || e.key === "ArrowUp" || e.key === "w" || e.key === "W") {
          e.preventDefault();
          triggerJump();
        }
      };
      canvas.addEventListener("pointerdown", onPointer);
      window.addEventListener("keydown", onDashKey);
      cleanupPointer = () => {
        canvas.removeEventListener("pointerdown", onPointer);
        window.removeEventListener("keydown", onDashKey);
      };

      const loop = () => {
        if (!alive) return;
        frame++;
        speed = Math.min(8.2, 4.6 + frame * 0.0014);
        vy += 0.56;
        py += vy;
        if (py >= groundY) {
          py = groundY;
          vy = 0;
          jumpsLeft = 2;
        }

        if (frame % 78 === 0) {
          obstacles.push({ x: W + 20, w: 22 + Math.random() * 14, h: 28 + Math.random() * 20 });
        }
        if (frame % 54 === 0) {
          pickups.push({ x: W + 20, y: groundY - 22 - Math.random() * 70 });
        }
        if (frame % 30 === 0) {
          score += 1;
          setHudScore(score);
        }

        drawNightSky();
        ctx.fillStyle = "#f1f5f9";
        ctx.fillRect(0, groundY + 18, W, H - groundY);

        // Gingerbread runner
        const px = 88;
        ctx.fillStyle = "#b45309";
        ctx.fillRect(px - 12, py - 12, 24, 30);
        ctx.fillStyle = "#fff1f2";
        ctx.fillRect(px - 4, py - 4, 8, 4);
        ctx.fillStyle = "#22c55e";
        ctx.beginPath();
        ctx.arc(px, py + 7, 3, 0, Math.PI * 2);
        ctx.fill();

        // Pickups (candy canes)
        for (let i = pickups.length - 1; i >= 0; i--) {
          const p = pickups[i]!;
          p.x -= speed;
          ctx.strokeStyle = "#ef4444";
          ctx.lineWidth = 4;
          ctx.beginPath();
          ctx.arc(p.x, p.y - 4, 6, Math.PI, 0);
          ctx.lineTo(p.x + 6, p.y + 10);
          ctx.stroke();
          if (Math.abs(p.x - px) < 20 && Math.abs(p.y - py) < 24) {
            canes += 3;
            score += 3;
            setHudCanes(canes);
            setHudScore(score);
            pickups.splice(i, 1);
            continue;
          }
          if (p.x < -20) pickups.splice(i, 1);
        }

        // Obstacles (icicles/chimneys)
        for (let i = obstacles.length - 1; i >= 0; i--) {
          const o = obstacles[i]!;
          o.x -= speed;
          ctx.fillStyle = "#38bdf8";
          ctx.beginPath();
          ctx.moveTo(o.x, groundY + 18);
          ctx.lineTo(o.x + o.w / 2, groundY + 18 - o.h);
          ctx.lineTo(o.x + o.w, groundY + 18);
          ctx.closePath();
          ctx.fill();

          if (
            px + 10 > o.x + 4 &&
            px - 10 < o.x + o.w - 4 &&
            py + 16 > groundY + 18 - o.h + 4
          ) {
            canes += Math.floor(score / 8);
            setHudCanes(canes);
            finishGame("gingerbread dash");
            return;
          }
          if (o.x + o.w < -20) obstacles.splice(i, 1);
        }

        rafId = requestAnimationFrame(loop);
      };
      rafId = requestAnimationFrame(loop);
    }

    return () => {
      alive = false;
      cancelAnimationFrame(rafId);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      cleanupPointer();
    };
  }, [gameId, runKey, onEarnedCanes]);

  const meta = EXCLUSIVE_CHRISTMAS_GAMES.find((g) => g.id === gameId)!;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "8px",
          flexWrap: "wrap",
        }}
      >
        <button
          type="button"
          onClick={onBack}
          style={{
            padding: "6px 12px",
            borderRadius: "999px",
            border: "1px solid rgba(255,255,255,0.16)",
            background: "rgba(255,255,255,0.06)",
            color: "#e2e8f0",
            fontSize: "12px",
            cursor: "pointer",
          }}
        >
          <i class="fa-solid fa-arrow-left" style={{ marginRight: "6px" }}></i>
          all christmas games
        </button>

        <div style={{ display: "flex", gap: "10px", fontSize: "12.5px", fontWeight: 700 }}>
          <span>score: {hudScore}</span>
          <span style={{ color: "#fca5a5" }}>
            <i class="fa-solid fa-candy-cane" style={{ marginRight: "4px", color: "#f87171" }}></i>
            +{hudCanes}
          </span>
          {gameId !== "gingerbread_dash" && (
            <span style={{ color: "#fde047" }}>{hudTime}s</span>
          )}
        </div>
      </div>

      <div style={{ position: "relative", borderRadius: "14px", overflow: "hidden", border: "1px solid rgba(248,113,113,0.35)" }}>
        <canvas
          ref={canvasRef}
          style={{ width: "100%", height: "auto", display: "block", cursor: "crosshair" }}
        />
        {finished && (
          <div
            style={{
              position: "absolute",
              inset: 0,
              background: "rgba(10, 6, 12, 0.82)",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: "10px",
              textAlign: "center",
              padding: "16px",
            }}
          >
            <div style={{ fontSize: "20px", fontWeight: 800 }}>round complete!</div>
            <div style={{ fontSize: "14px", color: "#fecaca" }}>
              score: <strong>{finished.score}</strong> · earned{" "}
              <strong>
                <i class="fa-solid fa-candy-cane" style={{ color: "#f87171" }}></i> +{finished.canes} candy canes
              </strong>
            </div>
            <div style={{ display: "flex", gap: "8px", marginTop: "4px" }}>
              <button
                type="button"
                onClick={() => {
                  setFinished(null);
                  setHudScore(0);
                  setHudCanes(0);
                  setRunKey((k) => k + 1);
                }}
                style={{
                  padding: "8px 16px",
                  borderRadius: "999px",
                  border: "none",
                  background: "linear-gradient(90deg, #dc2626, #b91c1c)",
                  color: "#fff",
                  fontWeight: 700,
                  fontSize: "12.5px",
                  cursor: "pointer",
                }}
              >
                play again
              </button>
              <button
                type="button"
                onClick={onBack}
                style={{
                  padding: "8px 14px",
                  borderRadius: "999px",
                  border: "1px solid rgba(255,255,255,0.2)",
                  background: "rgba(255,255,255,0.08)",
                  color: "#fff",
                  fontSize: "12.5px",
                  cursor: "pointer",
                }}
              >
                back to menu
              </button>
            </div>
          </div>
        )}
      </div>

      <div style={{ fontSize: "11.5px", color: "#cbd5e1", textAlign: "center" }}>
        <strong>{meta.title}</strong> — {meta.controls}
      </div>
    </div>
  );
}

export default function ChristmasShopModal() {
  const [isOpen, setIsOpen] = useState(false);
  const [tab, setTab] = useState<"games" | "shop">("shop");
  const [activeMiniGame, setActiveMiniGame] = useState<ChristmasMiniGameId | null>(null);
  const [candyCanes, setCandyCanes] = useState<number>(() => getCandyCanes());
  const [owned, setOwned] = useState<ChristmasPerkId[]>(() => getOwnedChristmasPerks());
  const [activeMap, setActiveMap] = useState<Record<string, boolean>>(() =>
    getActiveChristmasPerks(),
  );
  const [canClaimDaily, setCanClaimDaily] = useState<boolean>(() => canClaimDailyChristmasGift());
  const [currentTheme, setCurrentTheme] = useState<string>(
    () => localStorage.getItem("theme") || "default",
  );
  const [statusMsg, setStatusMsg] = useState<{ text: string; type: "ok" | "err" } | null>(null);

  const refresh = () => {
    setCandyCanes(getCandyCanes());
    setOwned(getOwnedChristmasPerks());
    setActiveMap(getActiveChristmasPerks());
    setCanClaimDaily(canClaimDailyChristmasGift());
    setCurrentTheme(localStorage.getItem("theme") || "default");
  };

  useEffect(() => {
    const onOpen = () => {
      if (!isChristmasSeason()) return;
      refresh();
      setStatusMsg(null);
      setActiveMiniGame(null);
      setIsOpen(true);
    };
    const onClose = () => {
      setIsOpen(false);
      setActiveMiniGame(null);
    };
    const onUpdate = () => refresh();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !activeMiniGame) setIsOpen(false);
    };
    document.addEventListener("openChristmasShop", onOpen);
    document.addEventListener("closeChristmasShop", onClose);
    window.addEventListener("candy-canes-updated", onUpdate);
    window.addEventListener("christmas-perks-updated", onUpdate);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("openChristmasShop", onOpen);
      document.removeEventListener("closeChristmasShop", onClose);
      window.removeEventListener("candy-canes-updated", onUpdate);
      window.removeEventListener("christmas-perks-updated", onUpdate);
      document.removeEventListener("keydown", onKey);
    };
  }, [activeMiniGame]);

  if (!isOpen || !isChristmasSeason()) return null;

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 100000,
        background: "rgba(6, 4, 8, 0.75)",
        backdropFilter: "blur(8px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px",
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          setActiveMiniGame(null);
          setIsOpen(false);
        }
      }}
    >
      <div
        style={{
          width: "min(660px, 96vw)",
          maxHeight: "90vh",
          overflowY: "auto",
          borderRadius: "20px",
          background:
            "linear-gradient(160deg, rgba(45, 10, 16, 0.97) 0%, rgba(18, 12, 18, 0.98) 65%)",
          border: "1px solid rgba(248, 113, 113, 0.35)",
          boxShadow: "0 28px 80px rgba(0, 0, 0, 0.65)",
          padding: "22px",
          color: "#f8fafc",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "12px",
            marginBottom: "14px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <div
              style={{
                width: "40px",
                height: "40px",
                borderRadius: "12px",
                background: "rgba(239, 68, 68, 0.18)",
                border: "1px solid rgba(248, 113, 113, 0.45)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: "#f87171",
                fontSize: "19px",
              }}
            >
              <i class="fa-solid fa-candy-cane"></i>
            </div>
            <div>
              <h2 style={{ margin: 0, fontSize: "18px", fontWeight: 700, textTransform: "lowercase" }}>
                candy canes holiday menu
              </h2>
              <div style={{ fontSize: "11.5px", color: "#fca5a5" }}>
                play exclusive christmas games here to earn candy canes &amp; unlock perks!
              </div>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "6px",
                padding: "6px 12px",
                borderRadius: "999px",
                background: "rgba(239, 68, 68, 0.2)",
                border: "1px solid rgba(252, 165, 165, 0.4)",
                color: "#fecaca",
                fontSize: "13px",
                fontWeight: 700,
              }}
            >
              <i class="fa-solid fa-candy-cane" style={{ color: "#f87171" }}></i>
              <span>{candyCanes.toLocaleString()}</span>
            </span>
            <button
              type="button"
              onClick={() => {
                setActiveMiniGame(null);
                setIsOpen(false);
              }}
              aria-label="Close seasonal shop"
              style={{
                width: "32px",
                height: "32px",
                borderRadius: "999px",
                border: "1px solid rgba(255,255,255,0.14)",
                background: "rgba(255,255,255,0.06)",
                color: "#e2e8f0",
                cursor: "pointer",
              }}
            >
              <i class="fa-solid fa-xmark"></i>
            </button>
          </div>
        </div>

        {/* Mode Tabs + Daily Gift */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "8px",
            flexWrap: "wrap",
            marginBottom: "14px",
          }}
        >
          <div style={{ display: "flex", gap: "8px" }}>
            <button
              type="button"
              onClick={() => {
                setTab("shop");
                setActiveMiniGame(null);
              }}
              style={{
                padding: "7px 14px",
                borderRadius: "999px",
                border:
                  tab === "shop"
                    ? "1px solid rgba(248, 113, 113, 0.65)"
                    : "1px solid rgba(255,255,255,0.12)",
                background:
                  tab === "shop" ? "rgba(220, 38, 38, 0.28)" : "rgba(255,255,255,0.05)",
                color: "#fff",
                fontSize: "12.5px",
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              <i class="fa-solid fa-store" style={{ marginRight: "6px" }}></i>
              seasonal shop
            </button>
            <button
              type="button"
              onClick={() => setTab("games")}
              style={{
                padding: "7px 14px",
                borderRadius: "999px",
                border:
                  tab === "games"
                    ? "1px solid rgba(74, 222, 128, 0.65)"
                    : "1px solid rgba(255,255,255,0.12)",
                background:
                  tab === "games" ? "rgba(34, 197, 94, 0.24)" : "rgba(255,255,255,0.05)",
                color: "#fff",
                fontSize: "12.5px",
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              <i class="fa-solid fa-gamepad" style={{ marginRight: "6px" }}></i>
              christmas games (3)
            </button>
          </div>

          {canClaimDaily && (
            <button
              type="button"
              onClick={() => {
                const res = claimDailyChristmasGift();
                if (res.ok) {
                  refresh();
                  setStatusMsg({ text: `claimed +${res.amount} daily candy canes!`, type: "ok" });
                }
              }}
              style={{
                padding: "7px 12px",
                borderRadius: "999px",
                border: "1px solid rgba(74, 222, 128, 0.5)",
                background: "rgba(34, 197, 94, 0.2)",
                color: "#bbf7d0",
                fontSize: "12px",
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              <i class="fa-solid fa-gift" style={{ marginRight: "5px" }}></i>
              claim daily +35
            </button>
          )}
        </div>

        {statusMsg && (
          <div
            style={{
              marginBottom: "12px",
              padding: "9px 12px",
              borderRadius: "10px",
              fontSize: "12px",
              background:
                statusMsg.type === "ok"
                  ? "rgba(34, 197, 94, 0.16)"
                  : "rgba(239, 68, 68, 0.18)",
              border:
                statusMsg.type === "ok"
                  ? "1px solid rgba(74, 222, 128, 0.4)"
                  : "1px solid rgba(248, 113, 113, 0.45)",
              color: statusMsg.type === "ok" ? "#bbf7d0" : "#fecaca",
            }}
          >
            {statusMsg.text}
          </div>
        )}

        {tab === "games" ? (
          activeMiniGame ? (
            <ChristmasMiniGameCanvas
              gameId={activeMiniGame}
              onBack={() => setActiveMiniGame(null)}
              onEarnedCanes={(earned, _score, label) => {
                addCandyCanes(earned, label);
                refresh();
              }}
            />
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: "12px" }}>
              {EXCLUSIVE_CHRISTMAS_GAMES.map((g) => (
                <div
                  key={g.id}
                  style={{
                    padding: "16px",
                    borderRadius: "14px",
                    background: "rgba(255,255,255,0.04)",
                    border: "1px solid rgba(255,255,255,0.1)",
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: "space-between",
                    gap: "12px",
                  }}
                >
                  <div>
                    <div
                      style={{
                        width: "38px",
                        height: "38px",
                        borderRadius: "10px",
                        background: `${g.accent}26`,
                        border: `1px solid ${g.accent}66`,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        color: g.accent,
                        fontSize: "17px",
                        marginBottom: "10px",
                      }}
                    >
                      <i class={`fa-solid ${g.icon}`}></i>
                    </div>
                    <h3 style={{ margin: "0 0 4px", fontSize: "14px", fontWeight: 700 }}>{g.title}</h3>
                    <p style={{ margin: 0, fontSize: "11.5px", color: "#cbd5e1", lineHeight: 1.45 }}>
                      {g.subtitle}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveMiniGame(g.id)}
                    style={{
                      width: "100%",
                      padding: "8px 12px",
                      borderRadius: "10px",
                      border: "none",
                      background: "linear-gradient(90deg, #dc2626, #b91c1c)",
                      color: "#fff",
                      fontSize: "12.5px",
                      fontWeight: 700,
                      cursor: "pointer",
                    }}
                  >
                    <i class="fa-solid fa-play" style={{ marginRight: "6px" }}></i>
                    play &amp; earn canes
                  </button>
                </div>
              ))}
            </div>
          )
        ) : (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
              gap: "12px",
            }}
          >
            {CHRISTMAS_PERKS.map((perk) => {
              const isConsumable = Boolean(perk.consumableCoins && perk.consumableCoins > 0);
              const isOwned = !isConsumable && owned.includes(perk.id);
              const isActive = isConsumable
                ? false
                : perk.isTheme
                  ? currentTheme === CHRISTMAS_RED_THEME_ID
                  : isOwned && activeMap[perk.id] !== false;
              return (
                <div
                  key={perk.id}
                  style={{
                    padding: "14px",
                    borderRadius: "14px",
                    background: isActive
                      ? "rgba(239, 68, 68, 0.14)"
                      : "rgba(255, 255, 255, 0.04)",
                    border: isActive
                      ? "1px solid rgba(248, 113, 113, 0.55)"
                      : "1px solid rgba(255, 255, 255, 0.09)",
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: "space-between",
                    gap: "12px",
                  }}
                >
                  <div>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "8px",
                        marginBottom: "6px",
                      }}
                    >
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "7px",
                          fontSize: "13.5px",
                          fontWeight: 700,
                        }}
                      >
                        <i
                          class={`fa-solid ${perk.icon}`}
                          style={{ color: perk.isTheme ? "#f87171" : "#93c5fd" }}
                        ></i>
                        <span>{perk.name}</span>
                      </span>
                      <span
                        style={{
                          fontSize: "9.5px",
                          textTransform: "uppercase",
                          letterSpacing: "0.05em",
                          padding: "2px 6px",
                          borderRadius: "999px",
                          background: "rgba(255,255,255,0.08)",
                          color: "#cbd5e1",
                        }}
                      >
                        {perk.badge}
                      </span>
                    </div>
                    <p style={{ margin: 0, fontSize: "12px", color: "#cbd5e1", lineHeight: 1.45 }}>
                      {perk.description}
                    </p>
                  </div>

                  <div>
                    {!isOwned ? (
                      <button
                        type="button"
                        onClick={() => {
                          const res = purchaseChristmasPerk(perk.id);
                          if (res.ok) {
                            refresh();
                            setStatusMsg({
                              text: isConsumable
                                ? `claimed +${perk.consumableCoins?.toLocaleString()} cookie coins!`
                                : `unlocked ${perk.name}!`,
                              type: "ok",
                            });
                          } else {
                            setStatusMsg({
                              text: res.error || "not enough candy canes",
                              type: "err",
                            });
                          }
                        }}
                        style={{
                          width: "100%",
                          padding: "8px 12px",
                          borderRadius: "10px",
                          border: "1px solid rgba(248, 113, 113, 0.5)",
                          background:
                            candyCanes >= perk.price
                              ? "linear-gradient(90deg, #dc2626, #b91c1c)"
                              : "rgba(255,255,255,0.06)",
                          color: candyCanes >= perk.price ? "#fff" : "#94a3b8",
                          fontSize: "12.5px",
                          fontWeight: 700,
                          cursor: "pointer",
                        }}
                      >
                        <i class="fa-solid fa-candy-cane" style={{ marginRight: "6px" }}></i>
                        buy for {perk.price} candy canes
                      </button>
                    ) : perk.isTheme ? (
                      <button
                        type="button"
                        onClick={() => {
                          const nextTheme = isActive ? "default" : CHRISTMAS_RED_THEME_ID;
                          try {
                            localStorage.setItem("theme", nextTheme);
                            if (nextTheme === "default") {
                              document.documentElement.removeAttribute("data-theme");
                            } else {
                              document.documentElement.setAttribute("data-theme", nextTheme);
                            }
                          } catch {}
                          setCurrentTheme(nextTheme);
                          setStatusMsg({
                            text:
                              nextTheme === CHRISTMAS_RED_THEME_ID
                                ? "equipped exclusive christmas red theme!"
                                : "switched back to default theme",
                            type: "ok",
                          });
                        }}
                        style={{
                          width: "100%",
                          padding: "8px 12px",
                          borderRadius: "10px",
                          border: "1px solid rgba(74, 222, 128, 0.45)",
                          background: isActive
                            ? "rgba(34, 197, 94, 0.2)"
                            : "rgba(239, 68, 68, 0.2)",
                          color: "#fff",
                          fontSize: "12.5px",
                          fontWeight: 700,
                          cursor: "pointer",
                        }}
                      >
                        {isActive ? "equipped (click to reset)" : "equip christmas red theme"}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setChristmasPerkActive(perk.id, !isActive);
                          refresh();
                        }}
                        style={{
                          width: "100%",
                          padding: "8px 12px",
                          borderRadius: "10px",
                          border: isActive
                            ? "1px solid rgba(74, 222, 128, 0.45)"
                            : "1px solid rgba(255,255,255,0.16)",
                          background: isActive
                            ? "rgba(34, 197, 94, 0.2)"
                            : "rgba(255,255,255,0.07)",
                          color: isActive ? "#bbf7d0" : "#e2e8f0",
                          fontSize: "12.5px",
                          fontWeight: 700,
                          cursor: "pointer",
                        }}
                      >
                        {isActive ? "active (turn off)" : "owned (turn on)"}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
