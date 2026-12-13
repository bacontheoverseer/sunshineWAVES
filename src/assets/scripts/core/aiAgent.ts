import { applySiteThemeById } from "./customThemes.ts";

export interface AiAgentAction {
  type: string;
  arg: string;
}

export interface AiActionExecutionResult {
  action: AiAgentAction;
  label: string;
  ok: boolean;
}

export function describeAiAction(action: AiAgentAction): string {
  const t = String(action.type || "").toLowerCase();
  const a = String(action.arg || "").trim();
  switch (t) {
    case "open_url":
      return `open ${a || "website"} in proxy`;
    case "open_games":
      return a ? `open games (${a})` : "open games library";
    case "open_apps":
      return "open apps library";
    case "open_shop":
      return "open cookie shop";
    case "open_studio":
      return "open creative studio";
    case "open_chat":
      return "open chatroom";
    case "open_settings":
      return a ? `open settings (${a})` : "open settings";
    case "set_theme":
      return `switch theme to ${a || "default"}`;
    case "toggle_dark_mode":
      return a === "off" || a === "false" ? "turn off dark mode" : "turn on dark mode";
    case "open_christmas_shop":
      return "open seasonal candy shop";
    default:
      return t.replace(/_/g, " ");
  }
}

export function executeAiAction(action: AiAgentAction): AiActionExecutionResult {
  const t = String(action.type || "").toLowerCase();
  const a = String(action.arg || "").trim();
  const label = describeAiAction(action);
  const w = window as unknown as Record<string, unknown>;

  try {
    switch (t) {
      case "open_url": {
        const query = a || "https://example.com";
        const app = w.sunshineApp as { handleSearch?: (q: string) => void } | undefined;
        if (typeof app?.handleSearch === "function") {
          app.handleSearch(query);
          return { action, label, ok: true };
        }
        return { action, label, ok: false };
      }
      case "open_games": {
        const gamesBtn = document.getElementById("choi");
        if (typeof w.showGamesMenu === "function") {
          (w.showGamesMenu as () => void)();
        } else if (gamesBtn) {
          gamesBtn.click();
        }
        if (a) {
          window.setTimeout(() => {
            const input = document.querySelector<HTMLInputElement>(
              ".games-search-input, #games-search-input, input[placeholder*='search games' i]",
            );
            if (input) {
              input.value = a;
              input.dispatchEvent(new Event("input", { bubbles: true }));
            }
          }, 260);
        }
        return { action, label, ok: true };
      }
      case "open_apps": {
        if (typeof w.toggleAppsMenu === "function") {
          (w.toggleAppsMenu as () => void)();
        } else {
          window.dispatchEvent(new CustomEvent("sunshine:toggle-apps"));
        }
        return { action, label, ok: true };
      }
      case "open_shop": {
        if (typeof w.showShopMenu === "function") {
          (w.showShopMenu as () => void)();
        } else {
          document.getElementById("shop-btn")?.click();
        }
        return { action, label, ok: true };
      }
      case "open_studio": {
        document.getElementById("studio-btn")?.click();
        return { action, label, ok: true };
      }
      case "open_chat": {
        document.dispatchEvent(new CustomEvent("toggleChatModal"));
        return { action, label, ok: true };
      }
      case "open_settings": {
        const lower = a.toLowerCase();
        if (lower.includes("theme")) {
          document.dispatchEvent(new CustomEvent("openSettingsThemes"));
        } else if (lower.includes("cursor")) {
          document.dispatchEvent(new CustomEvent("openSettingsCursors"));
        } else if (typeof w.toggleSettingsMenu === "function") {
          (w.toggleSettingsMenu as () => void)();
        } else {
          document.dispatchEvent(new CustomEvent("openSettingsThemes"));
        }
        return { action, label, ok: true };
      }
      case "set_theme": {
        const themeId = a.toLowerCase() || "default";
        applySiteThemeById(themeId);
        return { action, label, ok: true };
      }
      case "toggle_dark_mode": {
        const enable = !(a.toLowerCase() === "off" || a.toLowerCase() === "false");
        try {
          localStorage.setItem("darkMode", String(enable));
        } catch {}
        document.documentElement.classList.toggle("dark-mode", enable);
        return { action, label, ok: true };
      }
      case "open_christmas_shop": {
        document.dispatchEvent(new CustomEvent("openChristmasShop"));
        return { action, label, ok: true };
      }
      default:
        return { action, label, ok: false };
    }
  } catch {
    return { action, label, ok: false };
  }
}

export function executeAiActions(actions: AiAgentAction[]): AiActionExecutionResult[] {
  if (!Array.isArray(actions) || actions.length === 0) return [];
  return actions.map((act) => executeAiAction(act));
}
