export interface CustomSiteTheme {
  id: string;
  name: string;
  bg: string;
  surface: string;
  accent: string;
  text: string;
  createdAt: number;
}

export interface BuiltinThemeMeta {
  id: string;
  label: string;
  bg: string;
  surface: string;
  accent: string;
  text: string;
  seasonal?: boolean;
}

export const CUSTOM_THEMES_STORAGE_KEY = "sunshine_custom_site_themes_v1";
export const CUSTOM_THEME_COST = 500;
export const MAX_CUSTOM_THEMES = 20;

const STYLE_TAG_ID = "sunshine-custom-site-themes-style";

export const BUILTIN_SITE_THEMES: BuiltinThemeMeta[] = [
  { id: "default", label: "default", bg: "#050505", surface: "#171717", accent: "#c4c4c4", text: "#ebebeb" },
  { id: "catppuccin", label: "catppuccin", bg: "#1e1e2e", surface: "#313244", accent: "#cba6f7", text: "#cdd6f4" },
  { id: "nord", label: "nord", bg: "#2e3440", surface: "#3b4252", accent: "#88c0d0", text: "#eceff4" },
  { id: "rose pine", label: "rose pine", bg: "#191724", surface: "#26233a", accent: "#ebbcba", text: "#e0def4" },
  { id: "gruvbox", label: "gruvbox", bg: "#1d2021", surface: "#282828", accent: "#fabd2f", text: "#ebdbb2" },
  { id: "dracula", label: "dracula", bg: "#282a36", surface: "#343746", accent: "#bd93f9", text: "#f8f8f2" },
  { id: "synthwave", label: "synthwave", bg: "#13111c", surface: "#1f1b2e", accent: "#ff7edb", text: "#f4eefc" },
  { id: "tokyo night", label: "tokyo night", bg: "#1a1b26", surface: "#24283b", accent: "#7aa2f7", text: "#c0caf5" },
  { id: "everforest", label: "everforest", bg: "#272e33", surface: "#323c41", accent: "#a7c080", text: "#d3c6aa" },
  { id: "kanagawa", label: "kanagawa", bg: "#1f1f28", surface: "#2a2a37", accent: "#7e9cd8", text: "#dcd7ba" },
  { id: "solarized", label: "solarized", bg: "#002b36", surface: "#073642", accent: "#2aa198", text: "#eee8d5" },
  { id: "sakura", label: "sakura", bg: "#120a10", surface: "#21121d", accent: "#f472b6", text: "#fce7f3" },
  { id: "christmas-red", label: "christmas-red", bg: "#160508", surface: "#2a0a10", accent: "#ef4444", text: "#fef2f2", seasonal: true },
];

export const CUSTOM_THEME_PRESETS: Array<{
  name: string;
  bg: string;
  surface: string;
  accent: string;
  text: string;
}> = [
  { name: "cyber neon", bg: "#070913", surface: "#11162b", accent: "#00f5d4", text: "#eef4ff" },
  { name: "midnight gold", bg: "#0c0a06", surface: "#1a150b", accent: "#f59e0b", text: "#fef3c7" },
  { name: "sunset vapor", bg: "#160b1c", surface: "#261331", accent: "#ff6b6b", text: "#fff1f2" },
  { name: "matcha dark", bg: "#0d140f", surface: "#16241b", accent: "#84cc16", text: "#ecfccb" },
  { name: "ocean abyss", bg: "#04121f", surface: "#0b2239", accent: "#38bdf8", text: "#e0f2fe" },
  { name: "berry soda", bg: "#180814", surface: "#2b1024", accent: "#e879f9", text: "#fae8ff" },
];

export function normalizeHex(input: string, fallback: string): string {
  const raw = String(input || "").trim();
  const clean = raw.startsWith("#") ? raw.slice(1) : raw;
  if (/^[0-9a-fA-F]{6}$/.test(clean)) return `#${clean.toLowerCase()}`;
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    const [r, g, b] = clean.split("");
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return fallback;
}

function hexToRgb(hex: string): [number, number, number] {
  const n = normalizeHex(hex, "#000000").slice(1);
  return [
    parseInt(n.slice(0, 2), 16),
    parseInt(n.slice(2, 4), 16),
    parseInt(n.slice(4, 6), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    "#" +
    [clamp(r), clamp(g), clamp(b)]
      .map((v) => v.toString(16).padStart(2, "0"))
      .join("")
  );
}

export function mixHex(hexA: string, hexB: string, weightB: number): string {
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  const w = Math.max(0, Math.min(1, weightB));
  return rgbToHex(r1 + (r2 - r1) * w, g1 + (g2 - g1) * w, b1 + (b2 - b1) * w);
}

function withAlpha(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
}

function isLightHex(hex: string): boolean {
  const [r, g, b] = hexToRgb(hex);
  // Relative luminance approximation
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.58;
}

export function buildCustomThemeCssVars(theme: Pick<CustomSiteTheme, "bg" | "surface" | "accent" | "text">): Record<string, string> {
  const bg = normalizeHex(theme.bg, "#0a0a0f");
  const surface = normalizeHex(theme.surface, "#171722");
  const accent = normalizeHex(theme.accent, "#60a5fa");
  const text = normalizeHex(theme.text, "#f1f5f9");

  const lightBg = isLightHex(bg);
  const lightAccent = isLightHex(accent);
  const contrastTarget = lightBg ? "#000000" : "#ffffff";

  const textSecondary = mixHex(text, bg, 0.18);
  const textMuted = mixHex(text, bg, 0.42);
  const textDimmed = mixHex(text, bg, 0.32);
  const textFaint = mixHex(text, bg, 0.55);

  const s0 = mixHex(bg, surface, 0.15);
  const s1 = mixHex(bg, surface, 0.32);
  const s2 = mixHex(bg, surface, 0.46);
  const s3 = mixHex(bg, surface, 0.6);
  const s4 = mixHex(bg, surface, 0.72);
  const s5 = mixHex(bg, surface, 0.85);
  const s6 = surface;
  const s7 = mixHex(surface, contrastTarget, 0.05);
  const s8 = mixHex(surface, contrastTarget, 0.09);
  const s9 = mixHex(surface, contrastTarget, 0.13);
  const s10 = mixHex(surface, contrastTarget, 0.17);
  const sHover = mixHex(surface, accent, 0.18);
  const sActive = mixHex(surface, accent, 0.28);

  const accentHover = mixHex(accent, contrastTarget, 0.18);
  const primaryBtnText = lightAccent ? "#09090b" : "#ffffff";

  return {
    "--bg-body": bg,
    "--bg-body-translucent": withAlpha(bg, 0.82),
    "--bg-body-grid": mixHex(bg, accent, 0.14),
    "--text-primary": text,
    "--text-secondary": textSecondary,
    "--text-muted": textMuted,
    "--text-dimmed": textDimmed,
    "--text-faint": textFaint,
    "--text-white": lightBg ? text : "#fafafa",
    "--text-black": "#000000",

    "--bg-surface-0": s0,
    "--bg-surface-1": s1,
    "--bg-surface-2": s2,
    "--bg-surface-3": s3,
    "--bg-surface-4": s4,
    "--bg-surface-5": s5,
    "--bg-surface-6": s6,
    "--bg-surface-7": s7,
    "--bg-surface-8": s8,
    "--bg-surface-9": s9,
    "--bg-surface-10": s10,
    "--bg-surface-hover": sHover,
    "--bg-surface-active": sActive,

    "--border-transparent": "rgba(255, 255, 255, 0)",
    "--border-subtle": withAlpha(accent, 0.14),
    "--border-faint": withAlpha(accent, 0.24),
    "--border-light": withAlpha(accent, 0.3),
    "--border-medium": mixHex(surface, accent, 0.25),
    "--border-notification": withAlpha(accent, 0.2),
    "--border-notification-unread": withAlpha(accent, 0.5),
    "--border-dashed": withAlpha(accent, 0.32),
    "--border-dashed-hover": withAlpha(accent, 0.55),
    "--border-focus": accent,

    "--hover-bg": withAlpha(accent, 0.13),
    "--hover-bg-light": withAlpha(accent, 0.09),
    "--hover-bg-faint": withAlpha(accent, 0.06),
    "--hover-bg-toast": withAlpha(accent, 0.16),
    "--active-bg": withAlpha(accent, 0.22),
    "--active-bg-subtle": withAlpha(accent, 0.06),

    "--color-icon": mixHex(text, accent, 0.22),
    "--color-icon-muted": textMuted,
    "--color-icon-dim": textFaint,
    "--color-disabled": mixHex(surface, text, 0.25),
    "--color-tab": textSecondary,
    "--color-tab-active": accent,
    "--color-link": accent,
    "--color-link-hover": accentHover,
    "--color-label": textSecondary,
    "--color-sublabel": textMuted,
    "--color-info": textMuted,
    "--color-footer": textMuted,
    "--color-version": textFaint,
    "--color-result": textSecondary,
    "--color-result-icon": accent,
    "--color-close-btn": textSecondary,
    "--color-chevron": textMuted,
    "--color-summary": textMuted,
    "--color-changes": textMuted,
    "--color-changes-bullet": accent,
    "--color-loading-text": text,

    "--btn-primary-bg": accent,
    "--btn-primary-bg-hover": accentHover,
    "--btn-primary-text": primaryBtnText,
    "--btn-secondary-bg": s6,
    "--btn-secondary-bg-hover": sHover,
    "--btn-secondary-text": text,
    "--btn-save-bg": accent,
    "--btn-save-bg-hover": accentHover,
    "--btn-save-text": primaryBtnText,

    "--input-bg": s5,
    "--input-text": text,
    "--input-text-light": text,
    "--input-placeholder": textFaint,
    "--input-placeholder-light": textMuted,
    "--input-placeholder-search": withAlpha(text, 0.38),
    "--input-focus-search": withAlpha(accent, 0.72),
    "--input-border": withAlpha(accent, 0.22),

    "--checkbox-bg": s8,
    "--checkbox-bg-checked": accent,
    "--checkbox-knob": text,
    "--checkbox-knob-hover": "#ffffff",

    "--scrollbar-track": bg,
    "--scrollbar-thumb": mixHex(surface, accent, 0.35),
    "--scrollbar-thumb-hover": accent,

    "--selection-bg": accent,
    "--selection-text": primaryBtnText,

    "--overlay-bg": withAlpha(bg, 0.86),

    "--skeleton-from": s2,
    "--skeleton-via": s7,
    "--skeleton-to": s2,
    "--skeleton-alt-from": s3,
    "--skeleton-alt-via": s6,
    "--skeleton-alt-to": s3,

    "--search-glow-border": withAlpha(accent, 0.75),
    "--search-glow-bg": withAlpha(accent, 0.16),
    "--search-inset-bg": s2,
    "--search-inset-bg-focus": s4,

    "--split-divider-bg": s1,
    "--split-border": withAlpha(accent, 0.28),
    "--split-focus-border": accent,
    "--split-indicator": withAlpha(accent, 0.9),
  };
}

export function loadCustomSiteThemes(): CustomSiteTheme[] {
  try {
    const raw = localStorage.getItem(CUSTOM_THEMES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((t) => t && typeof t === "object" && typeof t.id === "string" && typeof t.name === "string")
      .slice(0, MAX_CUSTOM_THEMES)
      .map((t) => ({
        id: String(t.id),
        name: String(t.name).trim().slice(0, 28) || "custom theme",
        bg: normalizeHex(t.bg, "#0a0a0f"),
        surface: normalizeHex(t.surface, "#171722"),
        accent: normalizeHex(t.accent, "#60a5fa"),
        text: normalizeHex(t.text, "#f1f5f9"),
        createdAt: Number(t.createdAt) || Date.now(),
      }));
  } catch {
    return [];
  }
}

export function saveCustomSiteThemes(themes: CustomSiteTheme[]): void {
  const clean = themes.slice(0, MAX_CUSTOM_THEMES);
  try {
    localStorage.setItem(CUSTOM_THEMES_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // ignore storage errors
  }
  injectCustomSiteThemeStyles(clean);
  try {
    window.dispatchEvent(new CustomEvent("sunshine-custom-themes-updated", { detail: { themes: clean } }));
  } catch {
    // ignore
  }
}

export function injectCustomSiteThemeStyles(themes?: CustomSiteTheme[]): void {
  if (typeof document === "undefined") return;
  const list = themes ?? loadCustomSiteThemes();
  let el = document.getElementById(STYLE_TAG_ID) as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement("style");
    el.id = STYLE_TAG_ID;
    document.head.appendChild(el);
  }
  const rules = list.map((theme) => {
    const safeId = theme.id.replace(/[^a-zA-Z0-9:_-]/g, "");
    const vars = buildCustomThemeCssVars(theme);
    const body = Object.entries(vars)
      .map(([k, v]) => `  ${k}: ${v};`)
      .join("\n");
    return `:root[data-theme="${safeId}"],\n[data-theme="${safeId}"] {\n${body}\n}`;
  });
  el.textContent = rules.join("\n\n");
}

export function applySiteThemeById(themeId: string): void {
  const clean = String(themeId || "default").trim() || "default";
  try {
    localStorage.setItem("theme", clean);
  } catch {
    // ignore
  }
  if (clean.startsWith("custom:")) {
    injectCustomSiteThemeStyles();
  }
  if (typeof document !== "undefined") {
    document.documentElement.classList.add("theme-transitioning");
    if (clean === "default") {
      document.documentElement.removeAttribute("data-theme");
    } else {
      document.documentElement.setAttribute("data-theme", clean);
    }
    window.setTimeout(() => {
      document.documentElement.classList.remove("theme-transitioning");
    }, 380);
  }
  try {
    window.dispatchEvent(new CustomEvent("sunshine-theme-changed", { detail: { theme: clean } }));
  } catch {
    // ignore
  }
}

export function createCustomSiteThemeId(name: string): string {
  const slug =
    String(name || "theme")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 18) || "theme";
  const rand = Math.random().toString(36).slice(2, 6);
  return `custom:${slug}-${rand}`;
}

export function getCustomThemeDisplayName(themeId: string, themes?: CustomSiteTheme[]): string | null {
  if (!themeId.startsWith("custom:")) return null;
  const list = themes ?? loadCustomSiteThemes();
  const found = list.find((t) => t.id === themeId);
  return found ? `★ ${found.name}` : themeId;
}

export function syncSiteThemeFromStorage(): void {
  const themes = loadCustomSiteThemes();
  injectCustomSiteThemeStyles(themes);
  try {
    const current = (localStorage.getItem("theme") || "default").trim() || "default";
    if (typeof document !== "undefined") {
      if (current === "default") {
        document.documentElement.removeAttribute("data-theme");
      } else if (current.startsWith("custom:")) {
        if (themes.some((t) => t.id === current)) {
          document.documentElement.setAttribute("data-theme", current);
        }
      } else {
        document.documentElement.setAttribute("data-theme", current);
      }
      const isDark = localStorage.getItem("darkMode") === "true";
      document.documentElement.classList.toggle("dark-mode", isDark);
    }
    window.dispatchEvent(new CustomEvent("sunshine-custom-themes-updated", { detail: { themes } }));
    window.dispatchEvent(new CustomEvent("sunshine-theme-changed", { detail: { theme: current } }));
  } catch {
    // ignore
  }
}

export function initCustomSiteThemes(): void {
  syncSiteThemeFromStorage();
}
