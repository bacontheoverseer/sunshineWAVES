import { applySiteThemeById } from "./customThemes.ts";
import { showHomeView, store } from "../state/store.ts";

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
    case "web_search":
      return `search "${a || "web"}" in proxy`;
    case "open_home":
      return "go to home screen";
    case "open_games":
      return a ? `open games (${a})` : "open games library";
    case "launch_game":
      return a ? `launch game "${a}"` : "launch a game";
    case "random_game":
      return "launch a random game";
    case "open_apps":
      return "open apps library";
    case "open_shop":
      return "open cookie shop";
    case "open_christmas_shop":
      return "open seasonal candy shop";
    case "open_cookie_master":
      return "open cookie master";
    case "open_studio":
      return a ? `open creative studio (${a})` : "open creative studio";
    case "open_2d_studio":
      return "open 2D studio";
    case "open_3d_studio":
      return "open 3D studio";
    case "open_music_studio":
      return "open music studio DAW";
    case "write_2d_lua":
      return "load Lua script into 2D studio";
    case "write_3d_lua":
      return "load Lua script into 3D studio";
    case "build_2d_game":
      return a ? `build 2D game "${a.split("::")[0]}"` : "build a 2D game in studio";
    case "build_3d_game":
      return a ? `build 3D game "${a.split("::")[0]}"` : "build a 3D game in studio";
    case "open_chat":
      return "open chatroom";
    case "open_dm":
      return a ? `open DM with @${a.replace(/^@/, "")}` : "open direct messages";
    case "open_profile":
      return a ? `open profile settings (${a})` : "open profile settings";
    case "open_clans":
      return "open clans";
    case "open_settings":
      return a ? `open settings (${a})` : "open settings";
    case "set_theme":
      return `switch theme to ${a || "default"}`;
    case "toggle_dark_mode":
      return a === "off" || a === "false" ? "turn off dark mode" : "turn on dark mode";
    case "toggle_snow":
      return a === "off" || a === "false" ? "turn off snowfall" : "toggle snowfall";
    case "music_control":
      return `music: ${a || "toggle"}`;
    case "close_tabs":
      return "close all open browser tabs";
    case "new_tab":
      return "open a new proxy tab";
    case "toggle_fullscreen":
      return "toggle fullscreen";
    case "reload_page":
      return "reload page";
    default:
      return t.replace(/_/g, " ");
  }
}

function openStudioAndSwitch(subTab: string, extra?: Record<string, unknown>) {
  document.getElementById("studio-btn")?.click();
  window.setTimeout(() => {
    window.dispatchEvent(new CustomEvent("sunshine:studio-navigate", { detail: { subTab, ...extra } }));
  }, 120);
}

export function executeAiAction(action: AiAgentAction): AiActionExecutionResult {
  const t = String(action.type || "").toLowerCase();
  const a = String(action.arg || "").trim();
  const label = describeAiAction(action);
  const w = window as unknown as Record<string, unknown>;

  try {
    switch (t) {
      case "open_url":
      case "web_search": {
        const query = a || "https://example.com";
        const app = w.sunshineApp as { handleSearch?: (q: string) => void } | undefined;
        if (typeof app?.handleSearch === "function") {
          app.handleSearch(query);
          return { action, label, ok: true };
        }
        return { action, label, ok: false };
      }

      case "open_home": {
        showHomeView();
        return { action, label, ok: true };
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
          }, 240);
        }
        return { action, label, ok: true };
      }

      case "launch_game": {
        if (typeof w.showGamesMenu === "function") {
          (w.showGamesMenu as () => void)();
        } else {
          document.getElementById("choi")?.click();
        }
        window.setTimeout(() => {
          const needle = a.toLowerCase();
          const input = document.querySelector<HTMLInputElement>(
            ".games-search-input, #games-search-input, input[placeholder*='search games' i]",
          );
          if (input && needle) {
            input.value = a;
            input.dispatchEvent(new Event("input", { bubbles: true }));
          }
          window.setTimeout(() => {
            const cards = Array.from(document.querySelectorAll<HTMLElement>(".game-card, .games-card"));
            const match = needle
              ? cards.find((c) => (c.textContent || "").toLowerCase().includes(needle)) || cards[0]
              : cards[0];
            match?.click();
          }, 260);
        }, 200);
        return { action, label, ok: true };
      }

      case "random_game": {
        if (typeof w.showGamesMenu === "function") {
          (w.showGamesMenu as () => void)();
        } else {
          document.getElementById("choi")?.click();
        }
        window.setTimeout(() => {
          const cards = Array.from(document.querySelectorAll<HTMLElement>(".game-card, .games-card"));
          if (cards.length > 0) {
            const pick = cards[Math.floor(Math.random() * cards.length)];
            pick?.click();
          }
        }, 320);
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

      case "open_christmas_shop": {
        document.dispatchEvent(new CustomEvent("openChristmasShop"));
        return { action, label, ok: true };
      }

      case "open_cookie_master": {
        document.getElementById("cookie-master-btn")?.click();
        window.dispatchEvent(new CustomEvent("sunshine:open-cookie-master"));
        return { action, label, ok: true };
      }

      case "open_studio": {
        const lower = a.toLowerCase();
        const tab =
          lower.includes("3d")
            ? "studio3d"
            : lower.includes("music") || lower.includes("daw") || lower.includes("synth")
              ? "music"
              : lower.includes("2d")
                ? "editor"
                : lower.includes("my") || lower.includes("studio")
                  ? "mystudio"
                  : lower.includes("html") || lower.includes("upload")
                    ? "htmlupload"
                    : "community";
        openStudioAndSwitch(tab);
        return { action, label, ok: true };
      }

      case "open_2d_studio": {
        openStudioAndSwitch("editor");
        return { action, label, ok: true };
      }

      case "open_3d_studio": {
        openStudioAndSwitch("studio3d");
        return { action, label, ok: true };
      }

      case "open_music_studio": {
        openStudioAndSwitch("music");
        return { action, label, ok: true };
      }

      case "write_2d_lua": {
        openStudioAndSwitch("editor", { luaScript2d: a, inspectorTab: "scripts" });
        return { action, label, ok: true };
      }

      case "write_3d_lua": {
        openStudioAndSwitch("studio3d", { luaScript3d: a });
        return { action, label, ok: true };
      }

      case "build_2d_game": {
        openStudioAndSwitch("editor", { build2dSpec: a || "Cookie AI Adventure::platformer::neon" });
        return { action, label, ok: true };
      }

      case "build_3d_game": {
        openStudioAndSwitch("studio3d", { build3dSpec: a || "Cookie AI Obby::obby::neon" });
        return { action, label, ok: true };
      }

      case "open_chat": {
        document.dispatchEvent(new CustomEvent("toggleChatModal"));
        return { action, label, ok: true };
      }

      case "open_dm": {
        const target = a.replace(/^@/, "").trim();
        document.dispatchEvent(new CustomEvent("openChatDm", { detail: { username: target } }));
        if (!document.querySelector(".chat-modal-overlay.is-open")) {
          document.dispatchEvent(new CustomEvent("toggleChatModal"));
          if (target) {
            window.setTimeout(() => {
              document.dispatchEvent(new CustomEvent("openChatDm", { detail: { username: target } }));
            }, 220);
          }
        }
        return { action, label, ok: true };
      }

      case "open_profile": {
        document.dispatchEvent(
          new CustomEvent("openProfileSettings", { detail: { tab: a.toLowerCase() || "profile" } }),
        );
        return { action, label, ok: true };
      }

      case "open_clans": {
        document.dispatchEvent(new CustomEvent("toggleChatModal"));
        window.setTimeout(() => {
          document.dispatchEvent(new CustomEvent("openClansPanel"));
        }, 200);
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

      case "toggle_snow": {
        const mode = a.toLowerCase();
        const cur = localStorage.getItem("opcookie_xmas_snow_enabled") === "1";
        const next = mode === "on" || mode === "true" ? true : mode === "off" || mode === "false" ? false : !cur;
        try {
          localStorage.setItem("opcookie_xmas_snow_enabled", next ? "1" : "0");
        } catch {}
        window.dispatchEvent(new CustomEvent("opcookie:christmas-perks-updated"));
        return { action, label, ok: true };
      }

      case "music_control": {
        const cmd = a.toLowerCase() || "toggle";
        window.dispatchEvent(new CustomEvent("opcookie:music-control", { detail: { cmd } }));
        if (cmd === "toggle" || cmd === "play" || cmd === "pause") {
          const btn = document.querySelector<HTMLButtonElement>("[data-music-toggle], #xmas-music-btn");
          btn?.click();
        }
        return { action, label, ok: true };
      }

      case "new_tab": {
        store.addTab(null, "new tab", true);
        return { action, label, ok: true };
      }

      case "close_tabs": {
        const tabs = [...store.tabs];
        for (const tab of tabs) {
          try {
            store.closeTab(tab.id);
          } catch {}
        }
        showHomeView();
        return { action, label, ok: true };
      }

      case "toggle_fullscreen": {
        if (document.fullscreenElement) {
          void document.exitFullscreen().catch(() => {});
        } else {
          void document.documentElement.requestFullscreen().catch(() => {});
        }
        return { action, label, ok: true };
      }

      case "reload_page": {
        window.location.reload();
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
