export type ChristmasPerkId =
  | "snow_everywhere"
  | "christmas_red_theme"
  | "holiday_lights"
  | "snow_click_sparkles";

export interface ChristmasPerkDef {
  id: ChristmasPerkId;
  name: string;
  description: string;
  price: number;
  icon: string;
  badge: string;
  toggleable?: boolean;
  isTheme?: boolean;
}

export const CANDY_CANES_STORAGE_KEY = "candy_canes_balance_v1";
export const CHRISTMAS_PERKS_STORAGE_KEY = "christmas_perks_owned_v1";
export const CHRISTMAS_ACTIVE_STORAGE_KEY = "christmas_perks_active_v1";
export const CHRISTMAS_DAILY_KEY = "christmas_daily_gift_v1";
export const CHRISTMAS_RED_THEME_ID = "christmas-red";

export const CHRISTMAS_PERKS: ChristmasPerkDef[] = [
  {
    id: "snow_everywhere",
    name: "falling snow everywhere",
    description: "gentle snowflakes drift down across every page, game, and chat screen.",
    price: 80,
    icon: "fa-snowflake",
    badge: "visual perk",
    toggleable: true,
  },
  {
    id: "christmas_red_theme",
    name: "exclusive christmas red theme",
    description: "unlocks the limited-edition deep crimson & holiday gold site theme.",
    price: 120,
    icon: "fa-palette",
    badge: "exclusive theme",
    isTheme: true,
  },
  {
    id: "holiday_lights",
    name: "festive fairy lights",
    description: "twinkling red, green, and gold string lights glowing across the top edge.",
    price: 60,
    icon: "fa-lightbulb",
    badge: "decoration",
    toggleable: true,
  },
  {
    id: "snow_click_sparkles",
    name: "snowflake click sparkles",
    description: "icy snowflake bursts pop wherever you click across the site.",
    price: 50,
    icon: "fa-wand-magic-sparkles",
    badge: "click fx",
    toggleable: true,
  },
];

export function isChristmasSeason(now = new Date()): boolean {
  const m = now.getMonth(); // 0 = Jan, 11 = Dec
  const d = now.getDate();
  return m === 11 || (m === 0 && d <= 7);
}

const CHRISTMAS_GAME_RE =
  /\b(christmas|xmas|santa|claus|snow|snowball|snowman|snowy|winter|elf|elves|reindeer|rudolph|grinch|frost|frosty|holiday|gingerbread|icicle|north\s*pole|sled|sledding|sleigh|ski|skiing|penguin|candy\s*cane|present|gift|blizzard|polar|ice|icy|freeze|frozen|yule|krampus|nutcracker|mistletoe|wreath)\b/i;

export function isChristmasGameName(name: string): boolean {
  if (!name) return false;
  return CHRISTMAS_GAME_RE.test(String(name));
}

export function getCandyCanes(): number {
  try {
    const raw = localStorage.getItem(CANDY_CANES_STORAGE_KEY);
    if (raw === null || raw.trim() === "") return 0;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

export function setCandyCanes(next: number): number {
  const clean = Math.max(0, Math.floor(Number(next) || 0));
  try {
    localStorage.setItem(CANDY_CANES_STORAGE_KEY, String(clean));
  } catch {}
  window.dispatchEvent(new CustomEvent("candy-canes-updated", { detail: { balance: clean } }));
  return clean;
}

export function addCandyCanes(amount: number, reason?: string): number {
  if (!isChristmasSeason()) return getCandyCanes();
  const delta = Math.max(0, Math.floor(Number(amount) || 0));
  if (delta <= 0) return getCandyCanes();
  const next = setCandyCanes(getCandyCanes() + delta);
  if (reason && typeof window !== "undefined") {
    const w = window as unknown as { showToast?: (t: string, m: string, i?: string) => void };
    if (typeof w.showToast === "function") {
      w.showToast("success", `+${delta} candy canes (${reason})`, "candy-cane");
    }
  }
  return next;
}

export function spendCandyCanes(amount: number): boolean {
  const cost = Math.max(0, Math.floor(Number(amount) || 0));
  const cur = getCandyCanes();
  if (cur < cost) return false;
  setCandyCanes(cur - cost);
  return true;
}

export function getOwnedChristmasPerks(): ChristmasPerkId[] {
  try {
    const raw = localStorage.getItem(CHRISTMAS_PERKS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ChristmasPerkId[]) : [];
  } catch {
    return [];
  }
}

export function hasChristmasPerk(id: ChristmasPerkId): boolean {
  return getOwnedChristmasPerks().includes(id);
}

export function getActiveChristmasPerks(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(CHRISTMAS_ACTIVE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

export function setChristmasPerkActive(id: ChristmasPerkId, active: boolean): void {
  const map = getActiveChristmasPerks();
  map[id] = active;
  try {
    localStorage.setItem(CHRISTMAS_ACTIVE_STORAGE_KEY, JSON.stringify(map));
  } catch {}
  window.dispatchEvent(new CustomEvent("christmas-perks-updated"));
  syncChristmasEffects();
}

export function purchaseChristmasPerk(id: ChristmasPerkId): { ok: boolean; error?: string } {
  if (!isChristmasSeason()) {
    return { ok: false, error: "the christmas seasonal shop is currently closed" };
  }
  const perk = CHRISTMAS_PERKS.find((p) => p.id === id);
  if (!perk) return { ok: false, error: "unknown perk" };
  const owned = getOwnedChristmasPerks();
  if (owned.includes(id)) {
    return { ok: true };
  }
  if (!spendCandyCanes(perk.price)) {
    return { ok: false, error: `need ${perk.price} candy canes (you have ${getCandyCanes()})` };
  }
  const nextOwned = [...owned, id];
  try {
    localStorage.setItem(CHRISTMAS_PERKS_STORAGE_KEY, JSON.stringify(nextOwned));
  } catch {}
  if (perk.toggleable) {
    setChristmasPerkActive(id, true);
  } else if (perk.isTheme) {
    try {
      localStorage.setItem("theme", CHRISTMAS_RED_THEME_ID);
      document.documentElement.setAttribute("data-theme", CHRISTMAS_RED_THEME_ID);
    } catch {}
    window.dispatchEvent(new CustomEvent("christmas-perks-updated"));
  }
  return { ok: true };
}

export function canClaimDailyChristmasGift(): boolean {
  if (!isChristmasSeason()) return false;
  try {
    const today = new Date().toISOString().slice(0, 10);
    return localStorage.getItem(CHRISTMAS_DAILY_KEY) !== today;
  } catch {
    return false;
  }
}

export function claimDailyChristmasGift(): { ok: boolean; amount: number } {
  if (!canClaimDailyChristmasGift()) return { ok: false, amount: 0 };
  try {
    localStorage.setItem(CHRISTMAS_DAILY_KEY, new Date().toISOString().slice(0, 10));
  } catch {}
  addCandyCanes(35, "daily christmas gift");
  return { ok: true, amount: 35 };
}

const recentLaunchAwards = new Map<string, number>();

export function awardChristmasGameLaunch(gameName: string): boolean {
  if (!isChristmasSeason() || !isChristmasGameName(gameName)) return false;
  const key = gameName.trim().toLowerCase();
  const now = Date.now();
  const last = recentLaunchAwards.get(key) || 0;
  if (now - last < 3 * 60 * 1000) return false;
  recentLaunchAwards.set(key, now);
  addCandyCanes(25, `playing ${gameName}`);
  return true;
}

// --- Global Screen Effects: Falling Snow, Fairy Lights, Snowflake Clicks ---
let snowRafId: number | null = null;
let snowResizeHandler: (() => void) | null = null;
let sparkleClickHandler: ((e: MouseEvent) => void) | null = null;
let playWatcherStarted = false;

function stopSnowfall(): void {
  if (snowRafId !== null) {
    cancelAnimationFrame(snowRafId);
    snowRafId = null;
  }
  if (snowResizeHandler) {
    window.removeEventListener("resize", snowResizeHandler);
    snowResizeHandler = null;
  }
  document.getElementById("christmas-snowfall-canvas")?.remove();
}

function startSnowfall(): void {
  if (typeof document === "undefined") return;
  if (document.getElementById("christmas-snowfall-canvas")) return;

  const canvas = document.createElement("canvas");
  canvas.id = "christmas-snowfall-canvas";
  Object.assign(canvas.style, {
    position: "fixed",
    inset: "0",
    width: "100vw",
    height: "100vh",
    pointerEvents: "none",
    zIndex: "99990",
  });
  document.body.appendChild(canvas);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const resize = () => {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  };
  resize();
  snowResizeHandler = resize;
  window.addEventListener("resize", resize);

  const count = Math.min(95, Math.max(40, Math.floor(window.innerWidth / 16)));
  const flakes = Array.from({ length: count }, () => ({
    x: Math.random() * window.innerWidth,
    y: Math.random() * window.innerHeight,
    r: 1.4 + Math.random() * 2.8,
    vy: 0.55 + Math.random() * 1.35,
    vx: (Math.random() - 0.5) * 0.6,
    phase: Math.random() * Math.PI * 2,
    alpha: 0.45 + Math.random() * 0.5,
  }));

  const tick = () => {
    if (!document.getElementById("christmas-snowfall-canvas")) {
      stopSnowfall();
      return;
    }
    if (!document.hidden) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (const f of flakes) {
        f.phase += 0.015;
        f.x += f.vx + Math.sin(f.phase) * 0.45;
        f.y += f.vy;
        if (f.y > canvas.height + 6) {
          f.y = -6;
          f.x = Math.random() * canvas.width;
        }
        if (f.x > canvas.width + 6) f.x = -6;
        if (f.x < -6) f.x = canvas.width + 6;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(240, 249, 255, ${f.alpha.toFixed(2)})`;
        ctx.fill();
      }
    }
    snowRafId = requestAnimationFrame(tick);
  };
  snowRafId = requestAnimationFrame(tick);
}

function syncHolidayLights(enabled: boolean): void {
  const existing = document.getElementById("christmas-lights-bar");
  if (!enabled) {
    existing?.remove();
    return;
  }
  if (existing) return;

  if (!document.getElementById("christmas-lights-css")) {
    const style = document.createElement("style");
    style.id = "christmas-lights-css";
    style.textContent = `
@keyframes xmasTwinkle {
  0%, 100% { opacity: 0.55; transform: scale(0.92); }
  50% { opacity: 1; transform: scale(1.12); }
}
#christmas-lights-bar {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 16px;
  display: flex;
  justify-content: space-around;
  align-items: flex-start;
  pointer-events: none;
  z-index: 99991;
  overflow: hidden;
}
#christmas-lights-bar .xmas-bulb {
  width: 8px;
  height: 11px;
  border-radius: 50% 50% 55% 55%;
  margin-top: 2px;
  animation: xmasTwinkle 2.1s ease-in-out infinite;
}
`;
    document.head.appendChild(style);
  }

  const bar = document.createElement("div");
  bar.id = "christmas-lights-bar";
  const colors = ["#ef4444", "#22c55e", "#facc15", "#38bdf8", "#f43f5e"];
  const bulbs = Math.max(18, Math.min(40, Math.floor(window.innerWidth / 44)));
  for (let i = 0; i < bulbs; i++) {
    const b = document.createElement("span");
    b.className = "xmas-bulb";
    const c = colors[i % colors.length]!;
    b.style.background = c;
    b.style.boxShadow = `0 0 10px ${c}, 0 2px 6px ${c}`;
    b.style.animationDelay = `${((i % 5) * 0.35).toFixed(2)}s`;
    bar.appendChild(b);
  }
  document.body.appendChild(bar);
}

function syncSnowClickSparkles(enabled: boolean): void {
  if (!enabled) {
    if (sparkleClickHandler) {
      document.removeEventListener("click", sparkleClickHandler, true);
      sparkleClickHandler = null;
    }
    return;
  }
  if (sparkleClickHandler) return;
  sparkleClickHandler = (e: MouseEvent) => {
    for (let i = 0; i < 6; i++) {
      const el = document.createElement("i");
      el.className = "fa-solid fa-snowflake";
      const angle = (Math.PI * 2 * i) / 6 + Math.random() * 0.4;
      const dist = 20 + Math.random() * 24;
      Object.assign(el.style, {
        position: "fixed",
        left: `${e.clientX}px`,
        top: `${e.clientY}px`,
        fontSize: `${9 + Math.random() * 6}px`,
        color: i % 2 === 0 ? "#e0f2fe" : "#fda4af",
        pointerEvents: "none",
        zIndex: "99995",
        transition: "transform 0.55s ease-out, opacity 0.55s ease-out",
        transform: "translate(-50%, -50%) scale(1)",
        opacity: "0.95",
      });
      document.body.appendChild(el);
      requestAnimationFrame(() => {
        el.style.transform = `translate(calc(-50% + ${(Math.cos(angle) * dist).toFixed(1)}px), calc(-50% + ${(Math.sin(angle) * dist).toFixed(1)}px)) scale(0.3) rotate(90deg)`;
        el.style.opacity = "0";
      });
      window.setTimeout(() => el.remove(), 580);
    }
  };
  document.addEventListener("click", sparkleClickHandler, true);
}

export function syncChristmasEffects(): void {
  if (typeof document === "undefined" || !document.body) return;
  if (!isChristmasSeason()) {
    stopSnowfall();
    syncHolidayLights(false);
    syncSnowClickSparkles(false);
    return;
  }
  const owned = new Set(getOwnedChristmasPerks());
  const active = getActiveChristmasPerks();
  if (owned.has("snow_everywhere") && active.snow_everywhere !== false) {
    startSnowfall();
  } else {
    stopSnowfall();
  }
  syncHolidayLights(owned.has("holiday_lights") && active.holiday_lights !== false);
  syncSnowClickSparkles(owned.has("snow_click_sparkles") && active.snow_click_sparkles !== false);
}

export function initChristmasEvent(): void {
  if (!isChristmasSeason()) return;
  syncChristmasEffects();
  if (!playWatcherStarted) {
    playWatcherStarted = true;
    window.setInterval(() => {
      if (!isChristmasSeason() || document.hidden) return;
      if (!document.body.classList.contains("browser-view")) return;
      try {
        const app = (window as unknown as {
          sunshineApp?: { getActiveTab?: () => { title?: string; isGame?: boolean } | null };
        }).sunshineApp;
        const tab = app?.getActiveTab?.();
        const title = (tab?.title || "").trim();
        if (title && isChristmasGameName(title)) {
          addCandyCanes(15, `playing ${title}`);
        }
      } catch {}
    }, 60 * 1000);
  }
}
