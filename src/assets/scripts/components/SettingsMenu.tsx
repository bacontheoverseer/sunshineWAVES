import { useState, useEffect, useRef, useCallback } from "preact/hooks";
import {
  COPYRIGHT_TAKEDOWN_FORM_URL,
  LEGAL_LAST_UPDATED,
  PRIVACY_SECTIONS,
  TERMS_SECTIONS,
} from "../core/legalDocs.js";
import {
  CHROMEBOOK_MODE_STORAGE_KEY,
  setChromebookModeEnabled,
} from "../core/chromebookMode.ts";
import OxiumSettingsCard from "./OxiumSettingsCard";
import {
  CUSTOM_CURSORS,
  CUSTOM_CURSOR_STORAGE_KEY,
  applyCustomCursor,
  getSavedCustomCursor,
} from "../features/customCursors.ts";
import {
  CustomSiteTheme,
  injectCustomSiteThemeStyles,
  loadCustomSiteThemes,
} from "../core/customThemes.ts";

interface SelectorProps {
  label: string;
  value: string;
  options: string[];
  onChange: (v: string) => void;
  isOpen: string | null;
  onOpen: (label: string) => void;
  onClose: () => void;
}

function Selector({ label, value, options, onChange, isOpen, onOpen, onClose }: SelectorProps) {
  const open = isOpen === label;
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => {
      ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    window.addEventListener("click", handler);
    return () => window.removeEventListener("click", handler);
  }, [open, onClose]);

  return (
    <div class={`${label}-selector`} ref={ref}>
      <div
        class={`${label}-selected${open ? ` ${label}-arrow-active` : ""}`}
        onClick={(e: MouseEvent) => {
          e.stopPropagation();
          if (open) {
            onClose();
          } else {
            onOpen(label);
          }
        }}
      >
        {value}
      </div>
      {open && (
        <div class={`${label}-options ${label}-show`}>
          {options
            .filter((o) => o !== value)
            .map((opt) => (
              <div
                key={opt}
                onClick={(e: MouseEvent) => {
                  e.stopPropagation();
                  onChange(opt);
                  onClose();
                }}
              >
                {opt}
              </div>
            ))}
        </div>
      )}
    </div>
  );
}

interface ToggleProps {
  id: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}

function Toggle({ id, checked, onChange }: ToggleProps) {
  const onToggle = (e: Event) => {
    const el = e.currentTarget as HTMLInputElement;
    const isChecked = el.checked;
    el.classList.remove("animate-on", "animate-off");
    requestAnimationFrame(() => {
      el.classList.add(isChecked ? "animate-on" : "animate-off");
    });
    onChange(isChecked);
  };

  return (
    <input type="checkbox" id={id} checked={checked} onChange={onToggle} />
  );
}

export default function SettingsMenu() {
  const [isOpen, setIsOpen] = useState(false);
  const [isClosing, setIsClosing] = useState(false);
  const [activeTab, setActiveTab] = useState("preferences");
  const [legalDoc, setLegalDoc] = useState<"terms" | "privacy">("terms");
  const [legalFullscreen, setLegalFullscreen] = useState(false);

  // Admin / Owner Ads Control state (only shown if server verifies owner/admin)
  const [canManageAds, setCanManageAds] = useState(false);
  const [adsGlobalEnabled, setAdsGlobalEnabled] = useState(true);
  const [adsGuestsEnabled, setAdsGuestsEnabled] = useState(true);
  const [adsDisabledUsers, setAdsDisabledUsers] = useState<string[]>([]);
  const [adsForcedUsers, setAdsForcedUsers] = useState<string[]>([]);
  const [adsDisabledIps, setAdsDisabledIps] = useState<string[]>([]);
  const [adsForcedIps, setAdsForcedIps] = useState<string[]>([]);
  const [adsOnlineGuests, setAdsOnlineGuests] = useState<Array<{ username: string; ip: string }>>([]);
  const [adsTargetUser, setAdsTargetUser] = useState("");
  const [adsSaving, setAdsSaving] = useState(false);
  const [adsMsg, setAdsMsg] = useState("");

  const isIpLike = (val: string) =>
    /^(?:\d{1,3}\.){3}\d{1,3}$/.test(val) || (val.includes(":") && /^[0-9a-f:]+$/i.test(val));

  const getAdsAdminHeaders = () => {
    const h: Record<string, string> = { "Content-Type": "application/json" };
    try {
      const tok = localStorage.getItem("auth_token") || "";
      if (tok) h["Authorization"] = `Bearer ${tok}`;
      const akey = localStorage.getItem("sunshine_admin_key") || localStorage.getItem("admin_secret") || "";
      if (akey) h["x-admin-key"] = akey;
    } catch {}
    return h;
  };

  useEffect(() => {
    if (!isOpen) return;
    fetch("/api/admin/ads/config", { headers: getAdsAdminHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.ok) {
          setCanManageAds(true);
          setAdsGlobalEnabled(d.globalEnabled !== false);
          setAdsGuestsEnabled(d.guestsEnabled !== false);
          setAdsDisabledUsers(Array.isArray(d.disabledUsers) ? d.disabledUsers : []);
          setAdsForcedUsers(Array.isArray(d.forcedUsers) ? d.forcedUsers : []);
          setAdsDisabledIps(Array.isArray(d.disabledIps) ? d.disabledIps : []);
          setAdsForcedIps(Array.isArray(d.forcedIps) ? d.forcedIps : []);
          setAdsOnlineGuests(Array.isArray(d.onlineGuests) ? d.onlineGuests : []);
        } else {
          setCanManageAds(false);
        }
      })
      .catch(() => setCanManageAds(false));
  }, [isOpen]);

  const saveAdsConfig = async (
    next: {
      globalEnabled?: boolean;
      guestsEnabled?: boolean;
      disabledUsers?: string[];
      forcedUsers?: string[];
      disabledIps?: string[];
      forcedIps?: string[];
    },
    okLabel: string,
  ) => {
    setAdsSaving(true);
    setAdsMsg("");
    const payload = {
      globalEnabled: next.globalEnabled ?? adsGlobalEnabled,
      guestsEnabled: next.guestsEnabled ?? adsGuestsEnabled,
      disabledUsers: next.disabledUsers ?? adsDisabledUsers,
      forcedUsers: next.forcedUsers ?? adsForcedUsers,
      disabledIps: next.disabledIps ?? adsDisabledIps,
      forcedIps: next.forcedIps ?? adsForcedIps,
    };
    try {
      const r = await fetch("/api/admin/ads/config", {
        method: "POST",
        headers: getAdsAdminHeaders(),
        body: JSON.stringify(payload),
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok && d?.ok) {
        setAdsGlobalEnabled(d.globalEnabled !== false);
        setAdsGuestsEnabled(d.guestsEnabled !== false);
        setAdsDisabledUsers(Array.isArray(d.disabledUsers) ? d.disabledUsers : []);
        setAdsForcedUsers(Array.isArray(d.forcedUsers) ? d.forcedUsers : []);
        setAdsDisabledIps(Array.isArray(d.disabledIps) ? d.disabledIps : []);
        setAdsForcedIps(Array.isArray(d.forcedIps) ? d.forcedIps : []);
        if (Array.isArray(d.onlineGuests)) setAdsOnlineGuests(d.onlineGuests);
        setAdsMsg(okLabel);
      } else {
        setAdsMsg(d?.error || "failed to save");
      }
    } catch {
      setAdsMsg("network error");
    } finally {
      setAdsSaving(false);
    }
  };
  const [openSelector, setOpenSelector] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const [backend, setBackend] = useState(
    () => localStorage.getItem("backend") || "scramjet",
  );
  const [transport, setTransport] = useState(
    () => localStorage.getItem("transport") || "libcurl",
  );
  const [searchEngine, setSearchEngine] = useState(
    () => localStorage.getItem("searchEngine") || "duckduckgo",
  );
  const [combineGameSources, setCombineGameSources] = useState(
    () => localStorage.getItem("combineGameSources") !== "false",
  );
  const [gameSource, setGameSource] = useState(() => {
    const saved = localStorage.getItem("gameSource") || "selenite";
    return saved === "edurocks" ? "selenite" : saved;
  });
  const [theme, setTheme] = useState(
    () => localStorage.getItem("theme") || "default",
  );
  const [customThemes, setCustomThemes] = useState<CustomSiteTheme[]>(() =>
    loadCustomSiteThemes(),
  );
  const [siteCloaking, setSiteCloaking] = useState(() => {
    const v = localStorage.getItem("siteCloaking") || "google classroom";
    return v === "default" ? "google classroom" : v;
  });
  const [linkCloaking, setLinkCloaking] = useState(
    () => localStorage.getItem("linkCloaking") || "none",
  );
  const [preventClosing, setPreventClosing] = useState(
    () => localStorage.getItem("preventClosing") !== "false",
  );
  const [focusCloaking, setFocusCloaking] = useState(
    () => localStorage.getItem("focusCloaking") === "true",
  );
  const [panicKey, setPanicKey] = useState(
    () => localStorage.getItem("cookie_panic_key_v1") || "backtick",
  );
  const [chatLocalTimezone, setChatLocalTimezone] = useState(
    () => localStorage.getItem("chatLocalTimezone") !== "false",
  );
  const [betaHomepageDecorations, setBetaHomepageDecorations] = useState(
    () => localStorage.getItem("betaHomepageDecorations") === "true",
  );
  const [darkMode, setDarkMode] = useState(
    () => localStorage.getItem("darkMode") === "true",
  );
  const [customCursor, setCustomCursor] = useState<string>(() => getSavedCustomCursor());
  const [cursorCategory, setCursorCategory] = useState<"all" | "minimal" | "games" | "popular">("all");
  const [chromebookMode, setChromebookMode] = useState(
    () => localStorage.getItem(CHROMEBOOK_MODE_STORAGE_KEY) === "true",
  );
  const [versionInfo, setVersionInfo] = useState("");

  useEffect(() => {
    const w = window as Record<string, any>;
    if (!w.__sunshineStuffData) {
      w.__sunshineStuffData = fetch("/api/stuff", { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : null))
        .catch(() => null);
    }
    w.__sunshineStuffData.then((data: any) => {
      if (data && typeof data.version === "string") {
        const build = typeof data.build === "string" ? `~${data.build}` : "";
        setVersionInfo(`v${data.version}${build}`);
      }
    });
  }, []);

  const toggleMenu = useCallback(() => {
    if (isClosing) return;

    if (isOpen) {
      setLegalFullscreen(false);
      setIsClosing(true);
      const icon = document.querySelector("#settings i.settings");
      if (icon) icon.classList.remove("active-icon");
      const overlay = document.getElementById("overlay");
      if (overlay) overlay.classList.remove("show");
    } else {
      setIsOpen(true);
      const icon = document.querySelector("#settings i.settings");
      if (icon) icon.classList.add("active-icon");
      const overlay = document.getElementById("overlay");
      if (overlay) overlay.classList.add("show");
    }
  }, [isOpen, isClosing]);

  const onAnimEnd = useCallback(
    (e: AnimationEvent) => {
      if (isClosing && e.animationName === "fadeOut") {
        setIsOpen(false);
        setIsClosing(false);
      }
    },
    [isClosing],
  );

  useEffect(() => {
    window.toggleSettingsMenu = toggleMenu;
    window.initializeSettingsMenu = () => {};
    return () => {
      delete window.toggleSettingsMenu;
      delete window.initializeSettingsMenu;
    };
  }, [toggleMenu]);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if ((e.target as Element).closest("#settings")) {
        e.preventDefault();
        toggleMenu();
      }
    };
    document.addEventListener("click", handler);
    return () => document.removeEventListener("click", handler);
  }, [toggleMenu]);

  useEffect(() => {
    const overlay = document.getElementById("overlay");
    if (!overlay) return;
    const handler = (e: MouseEvent) => {
      if (e.target === overlay && isOpen && !isClosing) toggleMenu();
    };
    overlay.addEventListener("click", handler);
    return () => overlay.removeEventListener("click", handler);
  }, [isOpen, isClosing, toggleMenu]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (legalFullscreen) {
          setLegalFullscreen(false);
          return;
        }
        if (isOpen && !isClosing) toggleMenu();
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [isOpen, isClosing, legalFullscreen, toggleMenu]);

  useEffect(() => {
    const onOpenLegal = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      const requested = typeof detail === "string" ? detail : detail?.doc;
      const useFullscreen = typeof detail === "object" && detail?.fullscreen === true;
      setLegalDoc(requested === "privacy" ? "privacy" : "terms");
      if (useFullscreen) {
        setLegalFullscreen(true);
        return;
      }
      setActiveTab("legal");
      if (!isOpen && !isClosing) {
        setIsOpen(true);
        const icon = document.querySelector("#settings i.settings");
        if (icon) icon.classList.add("active-icon");
        const overlay = document.getElementById("overlay");
        if (overlay) overlay.classList.add("show");
      }
    };
    document.addEventListener("openSettingsLegal", onOpenLegal);
    const onOpenCursors = () => {
      setActiveTab("appearance");
      if (!isOpen && !isClosing) {
        setIsOpen(true);
        const icon = document.querySelector("#settings i.settings");
        if (icon) icon.classList.add("active-icon");
        const overlay = document.getElementById("overlay");
        if (overlay) overlay.classList.add("show");
      }
      window.setTimeout(() => {
        document.getElementById("custom-cursor-settings-item")?.scrollIntoView({
          behavior: "smooth",
          block: "center",
        });
      }, 120);
    };
    document.addEventListener("openSettingsCursors", onOpenCursors);
    const onOpenThemes = () => {
      setActiveTab("appearance");
      if (!isOpen && !isClosing) {
        setIsOpen(true);
        const icon = document.querySelector("#settings i.settings");
        if (icon) icon.classList.add("active-icon");
        const overlay = document.getElementById("overlay");
        if (overlay) overlay.classList.add("show");
      }
      window.setTimeout(() => {
        document.getElementById("site-theme-settings-item")?.scrollIntoView({
          behavior: "smooth",
          block: "center",
        });
      }, 120);
    };
    document.addEventListener("openSettingsThemes", onOpenThemes);
    const onThemeSync = () => setTheme(localStorage.getItem("theme") || "default");
    const onCustomThemesSync = () => setCustomThemes(loadCustomSiteThemes());
    window.addEventListener("sunshine-theme-changed", onThemeSync);
    window.addEventListener("sunshine-custom-themes-updated", onCustomThemesSync);
    return () => {
      document.removeEventListener("openSettingsLegal", onOpenLegal);
      document.removeEventListener("openSettingsCursors", onOpenCursors);
      document.removeEventListener("openSettingsThemes", onOpenThemes);
      window.removeEventListener("sunshine-theme-changed", onThemeSync);
      window.removeEventListener("sunshine-custom-themes-updated", onCustomThemesSync);
    };
  }, [isOpen, isClosing]);

  useEffect(() => {
    const syncFromStorage = () => {
      const enabled = localStorage.getItem(CHROMEBOOK_MODE_STORAGE_KEY) === "true";
      setChromebookMode(enabled);
      setChromebookModeEnabled(enabled);
      setTheme(localStorage.getItem("theme") || "default");
      setCustomThemes(loadCustomSiteThemes());
      setDarkMode(localStorage.getItem("darkMode") === "true");
      setCustomCursor(getSavedCustomCursor());
      setBetaHomepageDecorations(localStorage.getItem("betaHomepageDecorations") === "true");
    };
    window.addEventListener("cloudsync-restored", syncFromStorage);
    document.addEventListener("cloudsync-restored", syncFromStorage);
    return () => {
      window.removeEventListener("cloudsync-restored", syncFromStorage);
      document.removeEventListener("cloudsync-restored", syncFromStorage);
    };
  }, []);

  const save = (key: string, value: string) => {
    localStorage.setItem(key, value);
    window.showToast?.("success", "settings saved");
  };

  const runThemeTransition = (apply: () => void) => {
    if (!document.startViewTransition) {
      apply();
      return;
    }
    document.documentElement.classList.add("theme-transitioning");
    const transition = document.startViewTransition(() => {
      apply();
    });
    transition.finished.then(() => {
      document.documentElement.classList.remove("theme-transitioning");
    });
  };

  const handleSetting = (key: string, value: string, setter: (v: string) => void) => {
    setter(value);
    save(key, value);

    if (key === "theme") {
      runThemeTransition(() => {
        if (value === "default")
          document.documentElement.removeAttribute("data-theme");
        else document.documentElement.setAttribute("data-theme", value);
      });
    } else if (key === "gameSource") {
      document.dispatchEvent(
        new CustomEvent("gameSourceUpdated", { detail: value }),
      );
    } else if (key === "backend") {
      document.dispatchEvent(
        new CustomEvent("backendUpdated", { detail: value }),
      );
      window.bypassPreventClosing = true;
      window.location.reload();
    } else if (key === "transport") {
      document.dispatchEvent(
        new CustomEvent("newTransport", { detail: value }),
      );
    } else if (key === "siteCloaking") {
      document.dispatchEvent(
        new CustomEvent("siteCloakingUpdated", { detail: value }),
      );
    } else if (key === "linkCloaking") {
      window.bypassPreventClosing = true;
      const siteCloakName = localStorage.getItem("siteCloaking") || "google classroom";
      document.dispatchEvent(
        new CustomEvent("linkCloakingUpdated", {
          detail: { linkCloaking: value, siteCloaking: siteCloakName },
        }),
      );
    }
  };

  const handleToggle = (key: string, value: boolean, setter: (v: boolean) => void) => {
    setter(value);
    save(key, String(value));

    if (key === "focusCloaking") {
      document.dispatchEvent(
        new CustomEvent("focusCloakingUpdated", { detail: value }),
      );
    } else if (key === "combineGameSources") {
      document.dispatchEvent(
        new CustomEvent("gameSourceUpdated", { detail: value ? "all" : gameSource }),
      );
    } else if (key === "betaHomepageDecorations") {
      window.dispatchEvent(
        new CustomEvent("betaHomepageDecorationsUpdated", { detail: value }),
      );
      document.dispatchEvent(
        new CustomEvent("betaHomepageDecorationsUpdated", { detail: value }),
      );
    } else if (key === "darkMode") {
      runThemeTransition(() => {
        document.documentElement.classList.toggle("dark-mode", value);
      });
    } else if (key === CHROMEBOOK_MODE_STORAGE_KEY) {
      setChromebookModeEnabled(value);
    }
  };

  const handleExport = async () => {
    if (typeof window.sunshineExportAllData === "function") {
      try {
        const data = await window.sunshineExportAllData();
        const now = new Date();
        const ts = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}_${String(now.getHours()).padStart(2, "0")}-${String(now.getMinutes()).padStart(2, "0")}-${String(now.getSeconds()).padStart(2, "0")}`;
        const blob = new Blob([JSON.stringify(data, null, 2)], {
          type: "application/json",
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `sunshine-data-${ts}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } catch (err) {
        console.error("export error:", err);
      }
    }
  };

  const handleImport = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.onchange = (e: Event) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async (ev: ProgressEvent<FileReader>) => {
        try {
          const data = JSON.parse(ev.target?.result as string);
          if (typeof (window as any).sunshineImportDataFromObject === "function") {
            await (window as any).sunshineImportDataFromObject(data);
            window.showToast?.("success", "data imported");
          }
        } catch (err) {
          console.error("import error:", err);
        }
      };
      reader.readAsText(file);
    };
    input.click();
  };

  const tabs = [
    { id: "preferences", icon: "fa-sliders", label: "preferences" },
    { id: "appearance", icon: "fa-palette", label: "appearance" },
    { id: "chat", icon: "fa-comments", label: "chat" },
    { id: "cloaking", icon: "fa-ghost", label: "cloaking" },
    { id: "advanced", icon: "fa-server", label: "advanced" },
    { id: "legal", icon: "fa-scale-balanced", label: "legal" },
    { id: "about", icon: "fa-heart", label: "credits" },
  ];

  const allBackends = ["ultraviolet", "scramjet"];
  const allTransports = ["epoxy", "libcurl"];
  const allSearchEngines = [
    "duckduckgo",
    "brave",
    "startpage",
    "mojeek",
    "swisscows",
    "google",
    "bing",
  ];
  const allSiteCloaking = [
    "google classroom",
    "khan academy",
    "desmos",
    "mathpath",
    "coursera",
    "google docs",
    "google drive",
    "schoology",
    "wikipedia",
    "canva",
    "google",
    "youtube",
    "none",
  ];
  const allLinkCloaking = ["none", "about:blank", "blob:"];
  const allPanicKeys = ["backtick", "shift+escape", "ctrl+shift+x", "f9", "off"];
  const allGameSources = [
    "selenite",
    "gn-math",
    "velara",
    "truffled",
    "seraph",
    "wasm.rip",
    "tglsc",
    "3kh0",
    "luminsdk",
    "alexr",
    "ccported",
    "easyfun",
    "radon",
    "kazwire",
    "doszone",
    "playables",
    "ultimate game stash",
  ];
  const allThemes = [
    "default",
    "catppuccin",
    "nord",
    "rose pine",
    "gruvbox",
    "dracula",
    "synthwave",
    "tokyo night",
    "everforest",
    "kanagawa",
    "solarized",
    "sakura",
    "frutiger aero",
    ...customThemes.map((t) => t.id),
  ];

  const activeLegalSections = legalDoc === "privacy" ? PRIVACY_SECTIONS : TERMS_SECTIONS;
  const activeLegalTitle = legalDoc === "privacy" ? "privacy policy" : "terms of service";
  const activeLegalPath = legalDoc === "privacy" ? "/privacy" : "/terms";

  if (!isOpen && !legalFullscreen) return <div id="settings-menu" class="settings-menu" />;

  const menuClass = `settings-menu${isOpen ? " open" : ""}${isClosing ? " close" : ""}`;

  return (
    <>
      {isOpen && (
      <div
        id="settings-menu"
        class={menuClass}
        ref={menuRef}
        onAnimationEnd={onAnimEnd}
      >
      <h2>settings</h2>
      <div class="settings-container">
        <div class="settings-tabs">
          {tabs.map((t) => (
            <button
              key={t.id}
              class={`tab-button${activeTab === t.id ? " active" : ""}`}
              onClick={() => setActiveTab(t.id)}
            >
              <i
                class={`fa-solid ${t.icon}`}
              />{" "}
              {t.label}
            </button>
          ))}
          <div class="settings-bottom">{versionInfo || "Operation Cookie"}</div>
        </div>
        <div class="settings-content-wrapper">
          <div
            class={`tab-content${activeTab === "preferences" ? " active" : ""}`}
          >
            <div class="settings-item">
              <label>search engine</label>
              <p>the engine that is used for your search queries.</p>
              <Selector
                label="search-engine"
                value={searchEngine}
                options={allSearchEngines}
                isOpen={openSelector}
                onOpen={setOpenSelector}
                onClose={() => setOpenSelector(null)}
                onChange={(v) =>
                  handleSetting("searchEngine", v, setSearchEngine)
                }
              />
            </div>
            <div class="settings-item">
              <label>combine game sources</label>
              <p>show games from all sources together in one library. turn off to pick a single source.</p>
              <Toggle
                id="combine-game-sources-toggle"
                checked={combineGameSources}
                onChange={(v) =>
                  handleToggle("combineGameSources", v, setCombineGameSources)
                }
              />
            </div>
            {!combineGameSources && (
              <div class="settings-item">
                <label>game source</label>
                <p>where all the games are fetched from (scroll list to see all {allGameSources.length} sources).</p>
                <Selector
                  label="game-source"
                  value={gameSource}
                  options={allGameSources}
                  isOpen={openSelector}
                  onOpen={setOpenSelector}
                  onClose={() => setOpenSelector(null)}
                  onChange={(v) => handleSetting("gameSource", v, setGameSource)}
                />
              </div>
            )}
            <div class="settings-item">
              <label>prevent closing</label>
              <p>prevent the tab from being closed.</p>
              <Toggle
                id="prevent-closing-toggle"
                checked={preventClosing}
                onChange={(v) =>
                  handleToggle("preventClosing", v, setPreventClosing)
                }
              />
            </div>
            <div class="settings-item">
              <label>chromebook mode</label>
              <p>pause background animations while playing, remove blur/heavy shadows, and optimize chat &amp; grids for low-end laptops.</p>
              <Toggle
                id="chromebook-mode-toggle"
                checked={chromebookMode}
                onChange={(v) =>
                  handleToggle(CHROMEBOOK_MODE_STORAGE_KEY, v, setChromebookMode)
                }
              />
            </div>
            {canManageAds && (
              <div
                class="settings-item"
                style={{
                  border: "1px solid rgba(255,255,255,0.14)",
                  borderRadius: "12px",
                  padding: "14px",
                  background: "rgba(255,255,255,0.03)",
                  display: "flex",
                  flexDirection: "column",
                  gap: "10px",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px" }}>
                  <div>
                    <label style={{ display: "block", marginBottom: "2px" }}>
                      <i class="fa-solid fa-rectangle-ad" style={{ marginRight: "6px" }}></i>
                      ads for everyone (admin)
                    </label>
                    <p style={{ margin: 0 }}>
                      flip off to disable ads for all users immediately, or target guests, usernames, or IPs below.
                    </p>
                  </div>
                  <Toggle
                    id="admin-global-ads-toggle"
                    checked={adsGlobalEnabled}
                    onChange={(v) =>
                      void saveAdsConfig(
                        { globalEnabled: v },
                        v ? "ads enabled for everyone" : "ads disabled for everyone",
                      )
                    }
                  />
                </div>

                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px" }}>
                  <div>
                    <label style={{ display: "block", marginBottom: "2px", fontSize: "12.5px" }}>
                      <i class="fa-solid fa-user-secret" style={{ marginRight: "6px" }}></i>
                      ads for all guests (admin)
                    </label>
                    <p style={{ margin: 0 }}>
                      flip off to turn ads off for every signed-out guest immediately.
                    </p>
                  </div>
                  <Toggle
                    id="admin-guests-ads-toggle"
                    checked={adsGuestsEnabled}
                    onChange={(v) =>
                      void saveAdsConfig(
                        { guestsEnabled: v },
                        v ? "ads enabled for guests" : "ads disabled for all guests",
                      )
                    }
                  />
                </div>

                <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
                  <input
                    type="text"
                    placeholder="username, guest name, or IP (e.g. 1.2.3.4)"
                    value={adsTargetUser}
                    onInput={(e) => setAdsTargetUser((e.currentTarget as HTMLInputElement).value)}
                    style={{
                      flex: 1,
                      minWidth: "180px",
                      padding: "7px 10px",
                      borderRadius: "8px",
                      border: "1px solid rgba(255,255,255,0.16)",
                      background: "rgba(0,0,0,0.35)",
                      color: "#fff",
                      fontSize: "12px",
                    }}
                  />
                  <button
                    type="button"
                    disabled={adsSaving || !adsTargetUser.trim()}
                    class="legal-pill-btn"
                    onClick={() => {
                      const raw = adsTargetUser.trim().toLowerCase().replace(/^@+/, "");
                      if (!raw) return;
                      setAdsTargetUser("");
                      if (isIpLike(raw)) {
                        void saveAdsConfig(
                          {
                            disabledIps: [...new Set([...adsDisabledIps, raw])],
                            forcedIps: adsForcedIps.filter((x) => x !== raw),
                          },
                          `disabled ads for IP ${raw}`,
                        );
                      } else {
                        void saveAdsConfig(
                          {
                            disabledUsers: [...new Set([...adsDisabledUsers, raw])],
                            forcedUsers: adsForcedUsers.filter((x) => x !== raw),
                          },
                          `disabled ads for @${raw}`,
                        );
                      }
                    }}
                  >
                    no ads
                  </button>
                  <button
                    type="button"
                    disabled={adsSaving || !adsTargetUser.trim()}
                    class="legal-pill-btn"
                    onClick={() => {
                      const raw = adsTargetUser.trim().toLowerCase().replace(/^@+/, "");
                      if (!raw) return;
                      setAdsTargetUser("");
                      if (isIpLike(raw)) {
                        void saveAdsConfig(
                          {
                            forcedIps: [...new Set([...adsForcedIps, raw])],
                            disabledIps: adsDisabledIps.filter((x) => x !== raw),
                          },
                          `forced ads on for IP ${raw}`,
                        );
                      } else {
                        void saveAdsConfig(
                          {
                            forcedUsers: [...new Set([...adsForcedUsers, raw])],
                            disabledUsers: adsDisabledUsers.filter((x) => x !== raw),
                          },
                          `forced ads on for @${raw}`,
                        );
                      }
                    }}
                  >
                    force ads on
                  </button>
                </div>

                {adsOnlineGuests.length > 0 && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center" }}>
                    <span style={{ fontSize: "11px", opacity: 0.65 }}>online guests:</span>
                    {adsOnlineGuests.map((g) => {
                      const ipOff = Boolean(g.ip && adsDisabledIps.includes(g.ip));
                      return (
                        <button
                          key={`og-${g.username}-${g.ip}`}
                          type="button"
                          class="legal-pill-btn"
                          style={{
                            padding: "3px 8px",
                            fontSize: "11px",
                            borderColor: ipOff ? "rgba(74,222,128,0.5)" : "rgba(255,255,255,0.18)",
                            color: ipOff ? "#86efac" : undefined,
                          }}
                          title={ipOff ? `Click to re-enable ads for IP ${g.ip}` : `Click to turn ads off for ${g.username} (${g.ip})`}
                          onClick={() => {
                            if (!g.ip) return;
                            if (ipOff) {
                              void saveAdsConfig(
                                { disabledIps: adsDisabledIps.filter((x) => x !== g.ip) },
                                `re-enabled ads for ${g.username} (${g.ip})`,
                              );
                            } else {
                              void saveAdsConfig(
                                {
                                  disabledIps: [...new Set([...adsDisabledIps, g.ip])],
                                  forcedIps: adsForcedIps.filter((x) => x !== g.ip),
                                },
                                `disabled ads for ${g.username} (${g.ip})`,
                              );
                            }
                          }}
                        >
                          {g.username} ({g.ip}) {ipOff ? "• ads off ✓" : "• turn off"}
                        </button>
                      );
                    })}
                  </div>
                )}

                {adsDisabledUsers.length > 0 && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center" }}>
                    <span style={{ fontSize: "11px", opacity: 0.65 }}>ads off (users):</span>
                    {adsDisabledUsers.map((u) => (
                      <button
                        key={`off-${u}`}
                        type="button"
                        class="legal-pill-btn"
                        style={{ padding: "3px 8px", fontSize: "11px" }}
                        title="Click to remove"
                        onClick={() =>
                          void saveAdsConfig(
                            { disabledUsers: adsDisabledUsers.filter((x) => x !== u) },
                            `removed @${u} from no-ads list`,
                          )
                        }
                      >
                        @{u} ×
                      </button>
                    ))}
                  </div>
                )}

                {adsDisabledIps.length > 0 && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center" }}>
                    <span style={{ fontSize: "11px", opacity: 0.65 }}>ads off (IPs):</span>
                    {adsDisabledIps.map((ip) => (
                      <button
                        key={`off-ip-${ip}`}
                        type="button"
                        class="legal-pill-btn"
                        style={{ padding: "3px 8px", fontSize: "11px", borderColor: "rgba(74,222,128,0.4)" }}
                        title="Click to remove IP"
                        onClick={() =>
                          void saveAdsConfig(
                            { disabledIps: adsDisabledIps.filter((x) => x !== ip) },
                            `removed IP ${ip} from no-ads list`,
                          )
                        }
                      >
                        {ip} ×
                      </button>
                    ))}
                  </div>
                )}

                {(adsForcedUsers.length > 0 || adsForcedIps.length > 0) && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center" }}>
                    <span style={{ fontSize: "11px", opacity: 0.65 }}>ads forced on:</span>
                    {adsForcedUsers.map((u) => (
                      <button
                        key={`on-${u}`}
                        type="button"
                        class="legal-pill-btn"
                        style={{ padding: "3px 8px", fontSize: "11px", borderColor: "rgba(248,113,113,0.4)" }}
                        title="Click to remove"
                        onClick={() =>
                          void saveAdsConfig(
                            { forcedUsers: adsForcedUsers.filter((x) => x !== u) },
                            `removed @${u} from forced-ads list`,
                          )
                        }
                      >
                        @{u} ×
                      </button>
                    ))}
                    {adsForcedIps.map((ip) => (
                      <button
                        key={`on-ip-${ip}`}
                        type="button"
                        class="legal-pill-btn"
                        style={{ padding: "3px 8px", fontSize: "11px", borderColor: "rgba(248,113,113,0.4)" }}
                        title="Click to remove IP"
                        onClick={() =>
                          void saveAdsConfig(
                            { forcedIps: adsForcedIps.filter((x) => x !== ip) },
                            `removed IP ${ip} from forced-ads list`,
                          )
                        }
                      >
                        {ip} ×
                      </button>
                    ))}
                  </div>
                )}

                {adsMsg && <div style={{ fontSize: "11px", color: "#86efac" }}>{adsMsg}</div>}
              </div>
            )}
            <div class="settings-item">
              <label>welcome tour</label>
              <p>take a quick guided walkthrough of operation cookie features.</p>
              <button
                type="button"
                class="legal-pill-btn"
                onClick={() => {
                  toggleMenu();
                  window.setTimeout(() => {
                    document.dispatchEvent(new CustomEvent("startSunshineTour"));
                  }, 180);
                }}
              >
                <i class="fa-solid fa-compass" /> replay tour
              </button>
            </div>
          </div>

          <div
            class={`tab-content${activeTab === "appearance" ? " active" : ""}`}
          >
            <div class="settings-item" id="site-theme-settings-item">
              <label>theme</label>
              <p>change the look and feel of Operation Cookie.</p>
              <Selector
                label="theme"
                value={theme}
                options={allThemes}
                isOpen={openSelector}
                onOpen={setOpenSelector}
                onClose={() => setOpenSelector(null)}
                onChange={(v) => {
                  if (v.startsWith("custom:")) {
                    injectCustomSiteThemeStyles();
                  }
                  handleSetting("theme", v, setTheme);
                }}
              />
            </div>
            <div class="settings-item">
              <label>dark mode</label>
              <p>darken the homepage wallpaper and surfaces cleanly for low-light browsing.</p>
              <Toggle
                id="dark-mode-toggle"
                checked={darkMode}
                onChange={(v) => handleToggle("darkMode", v, setDarkMode)}
              />
            </div>
            <div class="settings-item" id="custom-cursor-settings-item">
              <label style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                <span>custom cursor</span>
                {customCursor !== "default" && (
                  <button
                    type="button"
                    onClick={() => {
                      setCustomCursor("default");
                      try { localStorage.setItem(CUSTOM_CURSOR_STORAGE_KEY, "default"); } catch {}
                      void applyCustomCursor("default");
                    }}
                    style={{
                      fontSize: "11px",
                      padding: "3px 8px",
                      borderRadius: "6px",
                      border: "1px solid var(--bg-surface-12, rgba(255,255,255,0.14))",
                      background: "var(--bg-surface-5, rgba(255,255,255,0.06))",
                      color: "var(--color-sublabel)",
                      cursor: "pointer",
                    }}
                  >
                    reset to default
                  </button>
                )}
              </label>
              <p>pick a custom pointer style across Operation Cookie (hover &amp; click states included).</p>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginBottom: "10px" }}>
                {(["all", "minimal", "games", "popular"] as const).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCursorCategory(cat)}
                    style={{
                      padding: "4px 10px",
                      borderRadius: "999px",
                      fontSize: "11px",
                      fontWeight: 600,
                      textTransform: "lowercase",
                      border:
                        cursorCategory === cat
                          ? "1px solid var(--accent-color, #38bdf8)"
                          : "1px solid var(--bg-surface-10, rgba(255,255,255,0.1))",
                      background:
                        cursorCategory === cat
                          ? "rgba(56, 189, 248, 0.16)"
                          : "var(--bg-surface-4, rgba(255,255,255,0.04))",
                      color: cursorCategory === cat ? "var(--text-primary)" : "var(--color-sublabel)",
                      cursor: "pointer",
                    }}
                  >
                    {cat}
                  </button>
                ))}
              </div>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fill, minmax(96px, 1fr))",
                  gap: "8px",
                  maxHeight: "230px",
                  overflowY: "auto",
                  paddingRight: "4px",
                }}
              >
                <button
                  type="button"
                  class="cursor-picker-card"
                  onClick={() => {
                    setCustomCursor("default");
                    try { localStorage.setItem(CUSTOM_CURSOR_STORAGE_KEY, "default"); } catch {}
                    void applyCustomCursor("default");
                  }}
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: "6px",
                    padding: "10px 6px",
                    borderRadius: "10px",
                    border:
                      customCursor === "default"
                        ? "1.5px solid var(--accent-color, #38bdf8)"
                        : "1px solid var(--bg-surface-10, rgba(255,255,255,0.1))",
                    background:
                      customCursor === "default"
                        ? "rgba(56, 189, 248, 0.14)"
                        : "var(--bg-surface-4, rgba(255,255,255,0.04))",
                    color: "var(--text-primary)",
                    cursor: "pointer",
                  }}
                >
                  <i class="fa-solid fa-arrow-pointer" style={{ fontSize: "20px", height: "28px", lineHeight: "28px" }} />
                  <span style={{ fontSize: "11px", textAlign: "center", lineHeight: 1.2 }}>default</span>
                </button>
                {CUSTOM_CURSORS.filter((c) => cursorCategory === "all" || c.category === cursorCategory).map((c) => {
                  const selected = customCursor === c.id;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      class="cursor-picker-card"
                      title={c.name}
                      onClick={() => {
                        setCustomCursor(c.id);
                        try { localStorage.setItem(CUSTOM_CURSOR_STORAGE_KEY, c.id); } catch {}
                        void applyCustomCursor(c.id);
                      }}
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: "6px",
                        padding: "10px 6px",
                        borderRadius: "10px",
                        border: selected
                          ? "1.5px solid var(--accent-color, #38bdf8)"
                          : "1px solid var(--bg-surface-10, rgba(255,255,255,0.1))",
                        background: selected
                          ? "rgba(56, 189, 248, 0.14)"
                          : "var(--bg-surface-4, rgba(255,255,255,0.04))",
                        color: "var(--text-primary)",
                        cursor: "pointer",
                      }}
                    >
                      <img
                        src={c.cursorUrl}
                        alt={c.name}
                        loading="lazy"
                        decoding="async"
                        style={{ width: "28px", height: "28px", objectFit: "contain", pointerEvents: "none" }}
                      />
                      <span
                        style={{
                          fontSize: "11px",
                          textAlign: "center",
                          lineHeight: 1.2,
                          maxWidth: "100%",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {c.name.toLowerCase()}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
            <div class="settings-item">
              <label>chat profile &amp; animations</label>
              <p>customize your pfp, gif banner, animated frames, name effects, card overlays &amp; badges.</p>
              <button
                type="button"
                class="legal-pill-btn"
                onClick={() => {
                  toggleMenu();
                  window.setTimeout(() => {
                    window.dispatchEvent(new CustomEvent("openProfileCustomizer"));
                  }, 140);
                }}
              >
                <i class="fa-solid fa-sliders" /> customize profile
              </button>
            </div>
            <div class="settings-item">
              <label style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <span>homepage decorations</span>
                <span
                  style={{
                    fontSize: "10px",
                    textTransform: "uppercase",
                    letterSpacing: "0.05em",
                    padding: "2px 7px",
                    borderRadius: "999px",
                    background: "var(--bg-surface-5)",
                    border: "1px solid var(--bg-surface-10)",
                    color: "var(--color-sublabel)",
                    fontWeight: 600,
                  }}
                >
                  beta
                </span>
              </label>
              <p>
                enable draggable, customizable animated profile decorations &amp; auras directly on the homepage.
              </p>
              <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
                <Toggle
                  id="beta-homepage-decorations-toggle"
                  checked={betaHomepageDecorations}
                  onChange={(v) =>
                    handleToggle("betaHomepageDecorations", v, setBetaHomepageDecorations)
                  }
                />
                {betaHomepageDecorations && (
                  <button
                    type="button"
                    class="legal-pill-btn"
                    onClick={() => {
                      toggleMenu();
                      window.setTimeout(() => {
                        window.dispatchEvent(new CustomEvent("openHomepageDecorEditor"));
                      }, 140);
                    }}
                  >
                    <i class="fa-solid fa-sliders" /> customize homepage
                  </button>
                )}
              </div>
            </div>
          </div>

          <div
            class={`tab-content${activeTab === "chat" ? " active" : ""}`}
          >
            <div class="settings-item">
              <label>local timezone timestamps</label>
              <p>display all chat message times in your local timezone instead of the sender's timezone.</p>
              <Toggle
                id="chat-local-timezone-toggle"
                checked={chatLocalTimezone}
                onChange={(v) => {
                  setChatLocalTimezone(v);
                  try {
                    localStorage.setItem("chatLocalTimezone", String(v));
                  } catch {}
                  window.dispatchEvent(
                    new CustomEvent("sunshine-chat-settings-changed", {
                      detail: { chatLocalTimezone: v },
                    })
                  );
                }}
              />
            </div>
          </div>

          <div
            class={`tab-content${activeTab === "cloaking" ? " active" : ""}`}
          >
            <div class="settings-item">
              <label>site cloaking</label>
              <p>cloak the site title and favicon as a different site.</p>
              <Selector
                label="site-cloaking"
                value={siteCloaking}
                options={allSiteCloaking}
                isOpen={openSelector}
                onOpen={setOpenSelector}
                onClose={() => setOpenSelector(null)}
                onChange={(v) =>
                  handleSetting("siteCloaking", v, setSiteCloaking)
                }
              />
            </div>
            <div class="settings-item">
              <label>link cloaking</label>
              <p>cloak the site link in the url bar.</p>
              <Selector
                label="link-cloaking"
                value={linkCloaking}
                options={allLinkCloaking}
                isOpen={openSelector}
                onOpen={setOpenSelector}
                onClose={() => setOpenSelector(null)}
                onChange={(v) =>
                  handleSetting("linkCloaking", v, setLinkCloaking)
                }
              />
            </div>
            <div class="settings-item">
              <label>focus cloaking</label>
              <p>cloak the title and favicon when clicking off the tab.</p>
              <Toggle
                id="focus-cloaking-toggle"
                checked={focusCloaking}
                onChange={(v) =>
                  handleToggle("focusCloaking", v, setFocusCloaking)
                }
              />
            </div>
            <div class="settings-item">
              <label>panic key (boss key)</label>
              <p>instantly hides the entire screen behind MathPath and mutes audio anywhere on the site (Shift+Esc also always works).</p>
              <Selector
                label="panic-key"
                value={panicKey}
                options={allPanicKeys}
                isOpen={openSelector}
                onOpen={setOpenSelector}
                onClose={() => setOpenSelector(null)}
                onChange={(v) => {
                  setPanicKey(v);
                  try {
                    localStorage.setItem("cookie_panic_key_v1", v);
                  } catch {}
                }}
              />
            </div>
          </div>

          <div
            class={`tab-content${activeTab === "advanced" ? " active" : ""}`}
          >
            <div class="settings-item">
              <label>backend</label>
              <p>the engine responsible for loading all your sites.</p>
              <Selector
                label="backend"
                value={backend}
                options={allBackends}
                isOpen={openSelector}
                onOpen={setOpenSelector}
                onClose={() => setOpenSelector(null)}
                onChange={(v) => handleSetting("backend", v, setBackend)}
              />
            </div>
            <div class="settings-item">
              <label>transport</label>
              <p>how all the information will be sent.</p>
              <Selector
                label="transport"
                value={transport}
                options={allTransports}
                isOpen={openSelector}
                onOpen={setOpenSelector}
                onClose={() => setOpenSelector(null)}
                onChange={(v) => handleSetting("transport", v, setTransport)}
              />
            </div>
            <OxiumSettingsCard active={activeTab === "advanced" && isOpen} />
          </div>

          <div class={`tab-content${activeTab === "legal" ? " active" : ""}`}>
            <div class="settings-item">
              <div class="legal-controls">
                <div class="legal-subtabs">
                  <button
                    type="button"
                    class={`legal-pill-btn${legalDoc === "terms" ? " active" : ""}`}
                    onClick={() => setLegalDoc("terms")}
                  >
                    <i class="fa-solid fa-file-contract" />
                    <span>terms of service</span>
                  </button>
                  <button
                    type="button"
                    class={`legal-pill-btn${legalDoc === "privacy" ? " active" : ""}`}
                    onClick={() => setLegalDoc("privacy")}
                  >
                    <i class="fa-solid fa-user-shield" />
                    <span>privacy policy</span>
                  </button>
                </div>

                <div class="legal-subtabs">
                  <button
                    type="button"
                    class="legal-pill-btn"
                    onClick={() => setLegalFullscreen(true)}
                  >
                    <i class="fa-solid fa-expand" />
                    <span>expand</span>
                  </button>
                  <a
                    href={activeLegalPath}
                    target="_blank"
                    rel="noopener noreferrer"
                    class="legal-pill-btn"
                  >
                    <i class="fa-solid fa-arrow-up-right-from-square" />
                    <span>page</span>
                  </a>
                </div>
              </div>

              <div class="legal-meta">
                {activeLegalTitle} · last updated {LEGAL_LAST_UPDATED}
              </div>

              <div class="legal-card" style={{ marginBottom: "12px" }}>
                <h4>copyright &amp; dmca takedown requests</h4>
                <p>
                  we respect copyright and intellectual property. if you believe any work, asset, or game on our website is copyrighted by you and want it taken down, please fill out our google form below and we will review and remove it promptly.
                </p>
                <div style={{ marginTop: "10px" }}>
                  <a
                    href={COPYRIGHT_TAKEDOWN_FORM_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    class="legal-pill-btn active"
                    style={{ display: "inline-flex", alignItems: "center", gap: "7px", textDecoration: "none" }}
                  >
                    <i class="fa-solid fa-copyright" />
                    <span>submit copyright takedown form</span>
                    <i class="fa-solid fa-arrow-up-right-from-square" style={{ fontSize: "10px" }} />
                  </a>
                </div>
              </div>

              <div class="legal-sections-list">
                {activeLegalSections.map((sec) => (
                  <div key={sec.title} class="legal-card">
                    <h4>{sec.title}</h4>
                    {sec.body.map((p, idx) => (
                      <p key={idx}>{p}</p>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div class={`tab-content${activeTab === "about" ? " active" : ""}`}>
            <div class="settings-item">
              <label>credits</label>
              <p>
                <a
                  href="https://github.com/selenesia/lyra"
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{ color: "inherit", textDecoration: "underline" }}
                >
                  selenesia / lyra (github)
                </a>{" "}
                - original code
              </p>
              <p>selenite - game source</p>
              <p>gn-math - game source</p>
              <p>velara - game source</p>
              <p>truffled - game source</p>
              <p>seraph - game source</p>
              <p>wasm.rip - pc web ports game source</p>
              <p>tglsc - game source</p>
              <p>3kh0 - game source</p>
              <p>luminsdk - game source</p>
              <p>alexr games - game source</p>
              <p>ccported - game source</p>
              <p>radon games - game source</p>
              <p>kazwire - game source</p>
              <p>dos.zone - classic dos games source</p>
              <p>playables - game source</p>
              <p>ultimate game stash - game source</p>
              <p>easyfun.gg - cloud games source</p>
              <p>discord - profile decorations, effects, frames &amp; nameplates</p>
              <p>klipy - chat gif search &amp; picker</p>
              <p>last.fm - now playing music status</p>
              <p>myinstants - soundboard audio clips</p>
              <p>titanium network - ultraviolet</p>
              <p>mercury workshop - scramjet, epoxy, libcurl &amp; wisp</p>
            </div>
            <div class="settings-item">
              <label>you have reached the end!</label>
              <p>thank you so much for using Operation Cookie!</p>
            </div>
          </div>
        </div>
      </div>
      <button id="close-settings-menu" onClick={toggleMenu}>
        <i class="fa-solid fa-xmark" />
      </button>
    </div>
      )}

    {legalFullscreen && (
      <div
        class="legal-full-backdrop"
        onClick={(e: MouseEvent) => {
          if (e.target === e.currentTarget) setLegalFullscreen(false);
        }}
      >
        <div class="legal-full-modal">
          <div class="legal-full-header">
            <div>
              <strong style={{ fontSize: "16px", textTransform: "lowercase" }}>
                operation cookie — {activeLegalTitle}
              </strong>
              <div class="legal-meta" style={{ margin: "3px 0 0" }}>
                last updated {LEGAL_LAST_UPDATED}
              </div>
            </div>

            <div class="legal-subtabs">
              <button
                type="button"
                class={`legal-pill-btn${legalDoc === "terms" ? " active" : ""}`}
                onClick={() => setLegalDoc("terms")}
              >
                terms of service
              </button>
              <button
                type="button"
                class={`legal-pill-btn${legalDoc === "privacy" ? " active" : ""}`}
                onClick={() => setLegalDoc("privacy")}
              >
                privacy policy
              </button>
              <a
                href={activeLegalPath}
                target="_blank"
                rel="noopener noreferrer"
                class="legal-pill-btn"
              >
                open url
              </a>
              <button
                type="button"
                class="legal-pill-btn"
                onClick={() => setLegalFullscreen(false)}
              >
                <i class="fa-solid fa-xmark" />
                <span>close</span>
              </button>
            </div>
          </div>

          <div class="legal-full-body">
            {activeLegalSections.map((sec) => (
              <div key={sec.title} class="legal-card">
                <h4>{sec.title}</h4>
                {sec.body.map((p, idx) => (
                  <p key={idx}>{p}</p>
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
    )}
    </>
  );
}
