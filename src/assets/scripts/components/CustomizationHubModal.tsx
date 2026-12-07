import { useEffect, useState } from "preact/hooks";
import {
  BUILTIN_SITE_THEMES,
  CUSTOM_THEME_COST,
  CUSTOM_THEME_PRESETS,
  CustomSiteTheme,
  MAX_CUSTOM_THEMES,
  applySiteThemeById,
  createCustomSiteThemeId,
  loadCustomSiteThemes,
  normalizeHex,
  saveCustomSiteThemes,
} from "../core/customThemes.ts";
import {
  formatCookieCoins,
  getCookieCoins,
  spendCookieCoins,
} from "../core/cookieCoins.ts";
import {
  CHRISTMAS_RED_THEME_ID,
  hasChristmasPerk,
  isChristmasSeason,
} from "../core/christmasEvent.ts";

export interface CustomizationHubModalProps {
  isOpen: boolean;
  onClose: () => void;
  cloudUser: string | null;
  onOpenChatProfile: () => void;
  onOpenCursors: () => void;
  onOpenSettingsAppearance?: () => void;
}

type HubTab = "themes" | "creator" | "profile";

export default function CustomizationHubModal({
  isOpen,
  onClose,
  cloudUser,
  onOpenChatProfile,
  onOpenCursors,
  onOpenSettingsAppearance,
}: CustomizationHubModalProps) {
  const [activeTab, setActiveTab] = useState<HubTab>("themes");
  const [currentTheme, setCurrentTheme] = useState<string>(
    () => localStorage.getItem("theme") || "default",
  );
  const [darkMode, setDarkMode] = useState<boolean>(
    () => localStorage.getItem("darkMode") === "true",
  );
  const [customThemes, setCustomThemes] = useState<CustomSiteTheme[]>(() =>
    loadCustomSiteThemes(),
  );
  const [coins, setCoins] = useState<number>(() => getCookieCoins());

  // Custom theme creator form state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState<string>("my custom theme");
  const [draftBg, setDraftBg] = useState<string>("#0b0d17");
  const [draftSurface, setDraftSurface] = useState<string>("#15192b");
  const [draftAccent, setDraftAccent] = useState<string>("#38bdf8");
  const [draftText, setDraftText] = useState<string>("#f1f5f9");
  const [creatorError, setCreatorError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setCurrentTheme(localStorage.getItem("theme") || "default");
    setDarkMode(localStorage.getItem("darkMode") === "true");
    setCustomThemes(loadCustomSiteThemes());
    setCoins(getCookieCoins());
    setCreatorError(null);

    const onCoinsUpdate = () => setCoins(getCookieCoins());
    const onThemeChanged = () =>
      setCurrentTheme(localStorage.getItem("theme") || "default");
    const onCustomThemesUpdated = () => setCustomThemes(loadCustomSiteThemes());
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };

    const onCloudRestored = () => {
      setCurrentTheme(localStorage.getItem("theme") || "default");
      setDarkMode(localStorage.getItem("darkMode") === "true");
      setCustomThemes(loadCustomSiteThemes());
      setCoins(getCookieCoins());
    };

    window.addEventListener("cookie-coins-updated", onCoinsUpdate);
    window.addEventListener("sunshine-theme-changed", onThemeChanged);
    window.addEventListener("sunshine-custom-themes-updated", onCustomThemesUpdated);
    window.addEventListener("cloudsync-restored", onCloudRestored);
    document.addEventListener("cloudsync-restored", onCloudRestored);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("cookie-coins-updated", onCoinsUpdate);
      window.removeEventListener("sunshine-theme-changed", onThemeChanged);
      window.removeEventListener("sunshine-custom-themes-updated", onCustomThemesUpdated);
      window.removeEventListener("cloudsync-restored", onCloudRestored);
      document.removeEventListener("cloudsync-restored", onCloudRestored);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const canAfford = coins >= CUSTOM_THEME_COST;
  const christmasActive = isChristmasSeason();
  const hasChristmasRed = hasChristmasPerk("christmas_red_theme");

  const handleSelectBuiltin = (themeId: string) => {
    if (themeId === CHRISTMAS_RED_THEME_ID && !hasChristmasRed) {
      window.showToast?.(
        "info",
        "unlock christmas-red in the holiday seasonal shop with candy canes!",
        "candy-cane",
      );
      onClose();
      window.setTimeout(() => {
        document.dispatchEvent(new CustomEvent("openChristmasShop"));
      }, 120);
      return;
    }
    applySiteThemeById(themeId);
    setCurrentTheme(themeId);
    window.showToast?.("success", `applied "${themeId}" theme`, "palette");
  };

  const handleSelectCustom = (theme: CustomSiteTheme) => {
    applySiteThemeById(theme.id);
    setCurrentTheme(theme.id);
    window.showToast?.("success", `applied "${theme.name}"`, "wand-magic-sparkles");
  };

  const handleDeleteCustom = (theme: CustomSiteTheme) => {
    const next = customThemes.filter((t) => t.id !== theme.id);
    saveCustomSiteThemes(next);
    setCustomThemes(next);
    if (currentTheme === theme.id) {
      applySiteThemeById("default");
      setCurrentTheme("default");
    }
    if (editingId === theme.id) {
      setEditingId(null);
    }
    window.showToast?.("info", `deleted "${theme.name}"`, "trash");
  };

  const handleStartEditCustom = (theme: CustomSiteTheme) => {
    setEditingId(theme.id);
    setDraftName(theme.name);
    setDraftBg(theme.bg);
    setDraftSurface(theme.surface);
    setDraftAccent(theme.accent);
    setDraftText(theme.text);
    setCreatorError(null);
    setActiveTab("creator");
  };

  const handleStartNewCustom = () => {
    setEditingId(null);
    setDraftName("my custom theme");
    setDraftBg("#0b0d17");
    setDraftSurface("#15192b");
    setDraftAccent("#38bdf8");
    setDraftText("#f1f5f9");
    setCreatorError(null);
    setActiveTab("creator");
  };

  const handleSaveCustomTheme = () => {
    setCreatorError(null);
    const cleanName = draftName.trim().slice(0, 28);
    if (!cleanName) {
      setCreatorError("enter a name for your custom theme.");
      return;
    }

    const bg = normalizeHex(draftBg, "#0b0d17");
    const surface = normalizeHex(draftSurface, "#15192b");
    const accent = normalizeHex(draftAccent, "#38bdf8");
    const text = normalizeHex(draftText, "#f1f5f9");

    // Editing an already-purchased custom theme is free
    if (editingId) {
      const next = customThemes.map((t) =>
        t.id === editingId ? { ...t, name: cleanName, bg, surface, accent, text } : t,
      );
      saveCustomSiteThemes(next);
      setCustomThemes(next);
      applySiteThemeById(editingId);
      setCurrentTheme(editingId);
      setEditingId(null);
      window.showToast?.("success", `updated "${cleanName}"`, "wand-magic-sparkles");
      setActiveTab("themes");
      return;
    }

    if (customThemes.length >= MAX_CUSTOM_THEMES) {
      setCreatorError(`you can have up to ${MAX_CUSTOM_THEMES} custom themes. delete one first.`);
      return;
    }

    const latestCoins = getCookieCoins();
    setCoins(latestCoins);
    if (latestCoins < CUSTOM_THEME_COST) {
      setCreatorError(
        `you need ${formatCookieCoins(CUSTOM_THEME_COST)} cookie coins (you have ${formatCookieCoins(latestCoins)}).`,
      );
      return;
    }

    const paid = spendCookieCoins(CUSTOM_THEME_COST);
    if (!paid) {
      setCreatorError("not enough cookie coins.");
      return;
    }

    const newTheme: CustomSiteTheme = {
      id: createCustomSiteThemeId(cleanName),
      name: cleanName,
      bg,
      surface,
      accent,
      text,
      createdAt: Date.now(),
    };
    const next = [newTheme, ...customThemes];
    saveCustomSiteThemes(next);
    setCustomThemes(next);
    setCoins(getCookieCoins());
    applySiteThemeById(newTheme.id);
    setCurrentTheme(newTheme.id);
    window.showToast?.(
      "success",
      `created & applied "${cleanName}" (-${CUSTOM_THEME_COST} coins)`,
      "wand-magic-sparkles",
    );
    setActiveTab("themes");
  };

  const handleToggleDarkMode = () => {
    const next = !darkMode;
    setDarkMode(next);
    try {
      localStorage.setItem("darkMode", String(next));
    } catch {}
    document.documentElement.classList.toggle("dark-mode", next);
    window.showToast?.("info", next ? "dark mode enabled" : "dark mode disabled", "moon");
  };

  const visibleBuiltins = BUILTIN_SITE_THEMES.filter(
    (t) => !t.seasonal || christmasActive || hasChristmasRed,
  );

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 10025,
        background: "rgba(5, 6, 10, 0.78)",
        backdropFilter: "blur(10px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px",
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        style={{
          width: "min(760px, 96vw)",
          maxHeight: "88vh",
          display: "flex",
          flexDirection: "column",
          borderRadius: "18px",
          background: "var(--bg-surface-2, #11131a)",
          border: "1px solid var(--border-faint, rgba(255,255,255,0.12))",
          boxShadow: "0 24px 64px rgba(0,0,0,0.65)",
          overflow: "hidden",
          color: "var(--text-primary, #f1f5f9)",
        }}
      >
        {/* Header */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "12px",
            padding: "16px 20px",
            borderBottom: "1px solid var(--border-subtle, rgba(255,255,255,0.08))",
            background: "var(--bg-surface-1, #0d0f15)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "11px" }}>
            <div
              style={{
                width: "36px",
                height: "36px",
                borderRadius: "11px",
                background: "linear-gradient(135deg, rgba(168,85,247,0.22), rgba(56,189,248,0.22))",
                border: "1px solid rgba(168,85,247,0.35)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: "#c084fc",
                fontSize: "15px",
              }}
            >
              <i class="fa-solid fa-wand-magic-sparkles"></i>
            </div>
            <div>
              <div style={{ fontSize: "15px", fontWeight: 700, letterSpacing: "-0.01em" }}>
                customization hub
              </div>
              <div style={{ fontSize: "11.5px", color: "var(--text-muted, #94a3b8)" }}>
                site themes, custom theme creator, chat profile & cursors
              </div>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <div
              title="Your Cookie Coins balance"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "6px",
                padding: "5px 11px",
                borderRadius: "999px",
                background: "rgba(245, 158, 11, 0.14)",
                border: "1px solid rgba(245, 158, 11, 0.32)",
                color: "#fbbf24",
                fontSize: "12px",
                fontWeight: 700,
              }}
            >
              <i class="fa-solid fa-cookie-bite"></i>
              <span>{formatCookieCoins(coins)}</span>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close customization hub"
              style={{
                width: "32px",
                height: "32px",
                borderRadius: "9px",
                border: "1px solid var(--border-subtle, rgba(255,255,255,0.1))",
                background: "var(--bg-surface-5, rgba(255,255,255,0.05))",
                color: "var(--text-secondary, #cbd5e1)",
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <i class="fa-solid fa-xmark"></i>
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "6px",
            padding: "10px 20px",
            borderBottom: "1px solid var(--border-subtle, rgba(255,255,255,0.08))",
            background: "var(--bg-surface-1, #0d0f15)",
            flexWrap: "wrap",
          }}
        >
          {(
            [
              { id: "themes" as HubTab, icon: "fa-palette", label: "site themes" },
              {
                id: "creator" as HubTab,
                icon: "fa-wand-magic-sparkles",
                label: editingId ? "edit custom theme" : "create custom theme",
                badge: editingId ? "free" : `${CUSTOM_THEME_COST}c`,
              },
              { id: "profile" as HubTab, icon: "fa-id-card", label: "chat profile & more" },
            ] as Array<{ id: HubTab; icon: string; label: string; badge?: string }>
          ).map((t) => {
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  if (t.id === "creator" && activeTab !== "creator") {
                    setCreatorError(null);
                  }
                  setActiveTab(t.id);
                }}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "7px",
                  padding: "7px 13px",
                  borderRadius: "10px",
                  border: active
                    ? "1px solid rgba(168, 85, 247, 0.5)"
                    : "1px solid var(--border-subtle, rgba(255,255,255,0.08))",
                  background: active
                    ? "rgba(168, 85, 247, 0.18)"
                    : "var(--bg-surface-4, rgba(255,255,255,0.03))",
                  color: active ? "#f5f3ff" : "var(--text-secondary, #cbd5e1)",
                  fontSize: "12.5px",
                  fontWeight: active ? 700 : 600,
                  cursor: "pointer",
                  transition: "all 0.15s ease",
                }}
              >
                <i class={`fa-solid ${t.icon}`}></i>
                <span>{t.label}</span>
                {t.badge && (
                  <span
                    style={{
                      fontSize: "10px",
                      padding: "1px 6px",
                      borderRadius: "999px",
                      background: editingId
                        ? "rgba(34, 197, 94, 0.2)"
                        : "rgba(245, 158, 11, 0.2)",
                      color: editingId ? "#86efac" : "#fcd34d",
                      fontWeight: 700,
                    }}
                  >
                    {t.badge}
                  </span>
                )}
              </button>
            );
          })}

          <div style={{ flex: 1 }} />

          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenChatProfile();
            }}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              padding: "7px 12px",
              borderRadius: "10px",
              border: "1px solid rgba(56, 189, 248, 0.35)",
              background: "rgba(56, 189, 248, 0.12)",
              color: "#7dd3fc",
              fontSize: "12px",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            <i class="fa-solid fa-user-pen"></i>
            <span>{cloudUser ? "chat profile" : "sign in for profile"}</span>
          </button>
        </div>

        {/* Body */}
        <div
          style={{
            padding: "18px 20px",
            overflowY: "auto",
            display: "flex",
            flexDirection: "column",
            gap: "18px",
          }}
        >
          {/* TAB 1: SITE THEMES */}
          {activeTab === "themes" && (
            <>
              {/* My Custom Themes Section */}
              <div>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "10px",
                    marginBottom: "10px",
                  }}
                >
                  <div>
                    <div style={{ fontSize: "13px", fontWeight: 700 }}>
                      <i class="fa-solid fa-star" style={{ color: "#fbbf24", marginRight: "6px" }}></i>
                      your custom themes ({customThemes.length}/{MAX_CUSTOM_THEMES})
                    </div>
                    <div style={{ fontSize: "11.5px", color: "var(--text-muted, #94a3b8)" }}>
                      design your own color palette for {formatCookieCoins(CUSTOM_THEME_COST)} cookie coins
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleStartNewCustom}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "6px",
                      padding: "7px 12px",
                      borderRadius: "10px",
                      border: "1px solid rgba(245, 158, 11, 0.45)",
                      background: "linear-gradient(135deg, rgba(245,158,11,0.22), rgba(234,88,12,0.18))",
                      color: "#fde68a",
                      fontSize: "12px",
                      fontWeight: 700,
                      cursor: "pointer",
                    }}
                  >
                    <i class="fa-solid fa-plus"></i>
                    <span>create theme ({CUSTOM_THEME_COST} coins)</span>
                  </button>
                </div>

                {customThemes.length === 0 ? (
                  <div
                    style={{
                      padding: "16px",
                      borderRadius: "12px",
                      border: "1px dashed var(--border-dashed, rgba(255,255,255,0.18))",
                      background: "var(--bg-surface-3, rgba(255,255,255,0.02))",
                      textAlign: "center",
                      fontSize: "12px",
                      color: "var(--text-muted, #94a3b8)",
                    }}
                  >
                    you haven&apos;t created a custom theme yet — click <strong>create theme</strong> to design one with cookie coins!
                  </div>
                ) : (
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))",
                      gap: "10px",
                    }}
                  >
                    {customThemes.map((t) => {
                      const active = currentTheme === t.id;
                      return (
                        <div
                          key={t.id}
                          style={{
                            borderRadius: "12px",
                            padding: "11px",
                            background: t.bg,
                            border: active
                              ? `2px solid ${t.accent}`
                              : "1px solid rgba(255,255,255,0.14)",
                            display: "flex",
                            flexDirection: "column",
                            gap: "8px",
                            position: "relative",
                            cursor: "pointer",
                          }}
                          onClick={() => handleSelectCustom(t)}
                        >
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" }}>
                            <span
                              style={{
                                fontSize: "12.5px",
                                fontWeight: 700,
                                color: t.text,
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {t.name}
                            </span>
                            {active && (
                              <span
                                style={{
                                  fontSize: "10px",
                                  padding: "2px 6px",
                                  borderRadius: "999px",
                                  background: t.accent,
                                  color: "#09090b",
                                  fontWeight: 800,
                                }}
                              >
                                active
                              </span>
                            )}
                          </div>

                          <div style={{ display: "flex", gap: "5px", alignItems: "center" }}>
                            {[t.bg, t.surface, t.accent, t.text].map((col, idx) => (
                              <span
                                key={idx}
                                style={{
                                  width: "18px",
                                  height: "18px",
                                  borderRadius: "6px",
                                  background: col,
                                  border: "1px solid rgba(255,255,255,0.22)",
                                }}
                              />
                            ))}
                            <div style={{ flex: 1 }} />
                            <button
                              type="button"
                              title="Edit custom theme (free)"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleStartEditCustom(t);
                              }}
                              style={{
                                width: "24px",
                                height: "24px",
                                borderRadius: "7px",
                                border: "1px solid rgba(255,255,255,0.18)",
                                background: "rgba(0,0,0,0.35)",
                                color: t.text,
                                cursor: "pointer",
                                fontSize: "11px",
                              }}
                            >
                              <i class="fa-solid fa-pen"></i>
                            </button>
                            <button
                              type="button"
                              title="Delete custom theme"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDeleteCustom(t);
                              }}
                              style={{
                                width: "24px",
                                height: "24px",
                                borderRadius: "7px",
                                border: "1px solid rgba(239,68,68,0.4)",
                                background: "rgba(239,68,68,0.18)",
                                color: "#fca5a5",
                                cursor: "pointer",
                                fontSize: "11px",
                              }}
                            >
                              <i class="fa-solid fa-trash"></i>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Built-in Site Themes */}
              <div>
                <div style={{ fontSize: "13px", fontWeight: 700, marginBottom: "10px" }}>
                  <i class="fa-solid fa-palette" style={{ color: "#f472b6", marginRight: "6px" }}></i>
                  built-in site themes
                </div>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))",
                    gap: "10px",
                  }}
                >
                  {visibleBuiltins.map((t) => {
                    const active = currentTheme === t.id;
                    const locked = t.id === CHRISTMAS_RED_THEME_ID && !hasChristmasRed;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => handleSelectBuiltin(t.id)}
                        style={{
                          textAlign: "left",
                          borderRadius: "12px",
                          padding: "10px 11px",
                          background: t.bg,
                          border: active
                            ? `2px solid ${t.accent}`
                            : "1px solid rgba(255,255,255,0.12)",
                          cursor: "pointer",
                          display: "flex",
                          flexDirection: "column",
                          gap: "8px",
                          opacity: locked ? 0.85 : 1,
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" }}>
                          <span style={{ fontSize: "12px", fontWeight: 700, color: t.text }}>
                            {t.label}
                          </span>
                          {active && (
                            <i class="fa-solid fa-circle-check" style={{ color: t.accent, fontSize: "12px" }}></i>
                          )}
                          {locked && (
                            <i class="fa-solid fa-candy-cane" style={{ color: "#f87171", fontSize: "11px" }}></i>
                          )}
                        </div>
                        <div style={{ display: "flex", gap: "4px" }}>
                          {[t.bg, t.surface, t.accent, t.text].map((col, idx) => (
                            <span
                              key={idx}
                              style={{
                                flex: 1,
                                height: "8px",
                                borderRadius: "4px",
                                background: col,
                                border: "1px solid rgba(255,255,255,0.15)",
                              }}
                            />
                          ))}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          {/* TAB 2: CUSTOM THEME CREATOR */}
          {activeTab === "creator" && (
            <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
              {/* Starter Presets */}
              <div>
                <div style={{ fontSize: "12px", fontWeight: 700, marginBottom: "8px", color: "var(--text-secondary, #cbd5e1)" }}>
                  quick starter palettes
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "7px" }}>
                  {CUSTOM_THEME_PRESETS.map((p) => (
                    <button
                      key={p.name}
                      type="button"
                      onClick={() => {
                        if (!editingId) setDraftName(p.name);
                        setDraftBg(p.bg);
                        setDraftSurface(p.surface);
                        setDraftAccent(p.accent);
                        setDraftText(p.text);
                      }}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "6px",
                        padding: "5px 10px",
                        borderRadius: "999px",
                        border: "1px solid rgba(255,255,255,0.14)",
                        background: p.bg,
                        color: p.text,
                        fontSize: "11.5px",
                        fontWeight: 600,
                        cursor: "pointer",
                      }}
                    >
                      <span
                        style={{
                          width: "10px",
                          height: "10px",
                          borderRadius: "50%",
                          background: p.accent,
                        }}
                      />
                      <span>{p.name}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Editor + Live Preview Grid */}
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
                  gap: "16px",
                }}
              >
                {/* Controls */}
                <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                  <div>
                    <label style={{ display: "block", fontSize: "11.5px", fontWeight: 600, marginBottom: "5px", color: "var(--text-secondary, #cbd5e1)" }}>
                      theme name
                    </label>
                    <input
                      type="text"
                      maxLength={28}
                      value={draftName}
                      onInput={(e) => setDraftName((e.target as HTMLInputElement).value)}
                      placeholder="e.g. midnight neon"
                      style={{
                        width: "100%",
                        padding: "9px 12px",
                        borderRadius: "10px",
                        border: "1px solid var(--border-faint, rgba(255,255,255,0.14))",
                        background: "var(--input-bg, #18181f)",
                        color: "var(--text-primary, #f1f5f9)",
                        fontSize: "13px",
                        boxSizing: "border-box",
                      }}
                    />
                  </div>

                  {(
                    [
                      { label: "background", val: draftBg, set: setDraftBg },
                      { label: "surfaces & panels", val: draftSurface, set: setDraftSurface },
                      { label: "accent & buttons", val: draftAccent, set: setDraftAccent },
                      { label: "text color", val: draftText, set: setDraftText },
                    ] as Array<{ label: string; val: string; set: (v: string) => void }>
                  ).map((row) => (
                    <div
                      key={row.label}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "10px",
                        padding: "8px 10px",
                        borderRadius: "10px",
                        background: "var(--bg-surface-4, rgba(255,255,255,0.03))",
                        border: "1px solid var(--border-subtle, rgba(255,255,255,0.08))",
                      }}
                    >
                      <span style={{ fontSize: "12px", fontWeight: 600 }}>{row.label}</span>
                      <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                        <input
                          type="color"
                          value={normalizeHex(row.val, "#000000")}
                          onInput={(e) => row.set((e.target as HTMLInputElement).value)}
                          style={{
                            width: "30px",
                            height: "26px",
                            border: "none",
                            background: "transparent",
                            cursor: "pointer",
                            padding: 0,
                          }}
                        />
                        <input
                          type="text"
                          value={row.val}
                          onInput={(e) => row.set((e.target as HTMLInputElement).value)}
                          maxLength={7}
                          style={{
                            width: "76px",
                            padding: "4px 7px",
                            borderRadius: "7px",
                            border: "1px solid var(--border-subtle, rgba(255,255,255,0.12))",
                            background: "var(--input-bg, #18181f)",
                            color: "var(--text-primary, #f1f5f9)",
                            fontSize: "11.5px",
                            fontFamily: "monospace",
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>

                {/* Live Preview Card */}
                <div
                  style={{
                    borderRadius: "14px",
                    padding: "14px",
                    background: normalizeHex(draftBg, "#0b0d17"),
                    border: `1px solid ${normalizeHex(draftAccent, "#38bdf8")}55`,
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
                        marginBottom: "10px",
                      }}
                    >
                      <span
                        style={{
                          fontSize: "12px",
                          fontWeight: 700,
                          color: normalizeHex(draftText, "#f1f5f9"),
                        }}
                      >
                        live preview · {draftName.trim() || "custom theme"}
                      </span>
                      <span
                        style={{
                          fontSize: "10px",
                          padding: "2px 8px",
                          borderRadius: "999px",
                          background: `${normalizeHex(draftAccent, "#38bdf8")}26`,
                          color: normalizeHex(draftAccent, "#38bdf8"),
                          fontWeight: 700,
                        }}
                      >
                        custom
                      </span>
                    </div>

                    <div
                      style={{
                        borderRadius: "10px",
                        padding: "10px",
                        background: normalizeHex(draftSurface, "#15192b"),
                        border: `1px solid ${normalizeHex(draftAccent, "#38bdf8")}30`,
                        display: "flex",
                        flexDirection: "column",
                        gap: "8px",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                        <div
                          style={{
                            width: "26px",
                            height: "26px",
                            borderRadius: "50%",
                            background: normalizeHex(draftAccent, "#38bdf8"),
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            color: "#09090b",
                            fontSize: "11px",
                            fontWeight: 800,
                          }}
                        >
                          <i class="fa-solid fa-cookie-bite"></i>
                        </div>
                        <div>
                          <div style={{ fontSize: "12px", fontWeight: 700, color: normalizeHex(draftText, "#f1f5f9") }}>
                            operation cookie
                          </div>
                          <div style={{ fontSize: "10.5px", color: normalizeHex(draftText, "#f1f5f9"), opacity: 0.65 }}>
                            your custom colors apply across the whole site!
                          </div>
                        </div>
                      </div>
                      <div
                        style={{
                          padding: "7px 9px",
                          borderRadius: "8px",
                          background: normalizeHex(draftBg, "#0b0d17"),
                          color: normalizeHex(draftText, "#f1f5f9"),
                          fontSize: "11px",
                          opacity: 0.9,
                        }}
                      >
                        hey everyone! check out my brand new theme ✨
                      </div>
                    </div>
                  </div>

                  <div style={{ display: "flex", gap: "8px" }}>
                    <div
                      style={{
                        flex: 1,
                        textAlign: "center",
                        padding: "7px 10px",
                        borderRadius: "8px",
                        background: normalizeHex(draftAccent, "#38bdf8"),
                        color: "#09090b",
                        fontSize: "11.5px",
                        fontWeight: 800,
                      }}
                    >
                      primary button
                    </div>
                    <div
                      style={{
                        flex: 1,
                        textAlign: "center",
                        padding: "7px 10px",
                        borderRadius: "8px",
                        background: normalizeHex(draftSurface, "#15192b"),
                        color: normalizeHex(draftText, "#f1f5f9"),
                        border: `1px solid ${normalizeHex(draftAccent, "#38bdf8")}40`,
                        fontSize: "11.5px",
                        fontWeight: 600,
                      }}
                    >
                      secondary
                    </div>
                  </div>
                </div>
              </div>

              {creatorError && (
                <div
                  style={{
                    padding: "9px 12px",
                    borderRadius: "10px",
                    background: "rgba(239, 68, 68, 0.14)",
                    border: "1px solid rgba(239, 68, 68, 0.35)",
                    color: "#fca5a5",
                    fontSize: "12px",
                  }}
                >
                  <i class="fa-solid fa-circle-exclamation" style={{ marginRight: "6px" }}></i>
                  {creatorError}
                </div>
              )}

              {/* Action Footer */}
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "12px",
                  flexWrap: "wrap",
                  paddingTop: "4px",
                }}
              >
                <div style={{ fontSize: "12px", color: "var(--text-muted, #94a3b8)" }}>
                  {editingId ? (
                    <span>editing an existing custom theme is free.</span>
                  ) : (
                    <span>
                      cost:{" "}
                      <strong style={{ color: canAfford ? "#fbbf24" : "#f87171" }}>
                        {formatCookieCoins(CUSTOM_THEME_COST)} cookie coins
                      </strong>{" "}
                      (balance: {formatCookieCoins(coins)})
                    </span>
                  )}
                </div>

                <div style={{ display: "flex", gap: "8px" }}>
                  {editingId && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(null);
                        setActiveTab("themes");
                      }}
                      style={{
                        padding: "9px 14px",
                        borderRadius: "10px",
                        border: "1px solid var(--border-subtle, rgba(255,255,255,0.12))",
                        background: "transparent",
                        color: "var(--text-secondary, #cbd5e1)",
                        fontSize: "12.5px",
                        fontWeight: 600,
                        cursor: "pointer",
                      }}
                    >
                      cancel
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={!editingId && !canAfford}
                    onClick={handleSaveCustomTheme}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "7px",
                      padding: "9px 16px",
                      borderRadius: "10px",
                      border: "none",
                      background:
                        editingId || canAfford
                          ? "linear-gradient(135deg, #a855f7, #38bdf8)"
                          : "rgba(255,255,255,0.1)",
                      color: editingId || canAfford ? "#ffffff" : "var(--text-muted, #94a3b8)",
                      fontSize: "12.5px",
                      fontWeight: 700,
                      cursor: editingId || canAfford ? "pointer" : "not-allowed",
                    }}
                  >
                    <i class={`fa-solid ${editingId ? "fa-floppy-disk" : "fa-cookie-bite"}`}></i>
                    <span>
                      {editingId
                        ? "save changes"
                        : `create & apply (${formatCookieCoins(CUSTOM_THEME_COST)} coins)`}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: CHAT PROFILE & MORE */}
          {activeTab === "profile" && (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))",
                gap: "12px",
              }}
            >
              {/* Chat Profile Card */}
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenChatProfile();
                }}
                style={{
                  textAlign: "left",
                  padding: "16px",
                  borderRadius: "14px",
                  background: "var(--bg-surface-4, rgba(255,255,255,0.03))",
                  border: "1px solid rgba(56, 189, 248, 0.3)",
                  color: "var(--text-primary, #f1f5f9)",
                  cursor: "pointer",
                  display: "flex",
                  flexDirection: "column",
                  gap: "8px",
                }}
              >
                <i class="fa-solid fa-id-card" style={{ fontSize: "20px", color: "#38bdf8" }}></i>
                <div style={{ fontSize: "13.5px", fontWeight: 700 }}>chat profile & look</div>
                <div style={{ fontSize: "11.5px", color: "var(--text-muted, #94a3b8)", lineHeight: 1.4 }}>
                  customize your avatar, GIF banner, frames, effects, nameplates, fonts, standing & devices.
                </div>
              </button>

              {/* Custom Cursors Card */}
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenCursors();
                }}
                style={{
                  textAlign: "left",
                  padding: "16px",
                  borderRadius: "14px",
                  background: "var(--bg-surface-4, rgba(255,255,255,0.03))",
                  border: "1px solid rgba(168, 85, 247, 0.3)",
                  color: "var(--text-primary, #f1f5f9)",
                  cursor: "pointer",
                  display: "flex",
                  flexDirection: "column",
                  gap: "8px",
                }}
              >
                <i class="fa-solid fa-arrow-pointer" style={{ fontSize: "20px", color: "#c084fc" }}></i>
                <div style={{ fontSize: "13.5px", fontWeight: 700 }}>custom cursors</div>
                <div style={{ fontSize: "11.5px", color: "var(--text-muted, #94a3b8)", lineHeight: 1.4 }}>
                  pick from 30+ custom pointer styles across Operation Cookie.
                </div>
              </button>

              {/* Dark Mode Quick Toggle Card */}
              <button
                type="button"
                onClick={handleToggleDarkMode}
                style={{
                  textAlign: "left",
                  padding: "16px",
                  borderRadius: "14px",
                  background: "var(--bg-surface-4, rgba(255,255,255,0.03))",
                  border: darkMode
                    ? "1px solid rgba(34, 197, 94, 0.45)"
                    : "1px solid var(--border-subtle, rgba(255,255,255,0.1))",
                  color: "var(--text-primary, #f1f5f9)",
                  cursor: "pointer",
                  display: "flex",
                  flexDirection: "column",
                  gap: "8px",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%" }}>
                  <i class="fa-solid fa-moon" style={{ fontSize: "20px", color: "#fbbf24" }}></i>
                  <span
                    style={{
                      fontSize: "10.5px",
                      fontWeight: 700,
                      padding: "2px 8px",
                      borderRadius: "999px",
                      background: darkMode ? "rgba(34,197,94,0.2)" : "rgba(255,255,255,0.08)",
                      color: darkMode ? "#86efac" : "var(--text-muted, #94a3b8)",
                    }}
                  >
                    {darkMode ? "on" : "off"}
                  </span>
                </div>
                <div style={{ fontSize: "13.5px", fontWeight: 700 }}>dark mode</div>
                <div style={{ fontSize: "11.5px", color: "var(--text-muted, #94a3b8)", lineHeight: 1.4 }}>
                  darken wallpaper and surfaces cleanly for low-light browsing.
                </div>
              </button>

              {/* Seasonal Shop Card (Christmas) */}
              {christmasActive && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    window.setTimeout(() => {
                      document.dispatchEvent(new CustomEvent("openChristmasShop"));
                    }, 120);
                  }}
                  style={{
                    textAlign: "left",
                    padding: "16px",
                    borderRadius: "14px",
                    background: "rgba(220, 38, 38, 0.1)",
                    border: "1px solid rgba(248, 113, 113, 0.35)",
                    color: "var(--text-primary, #f1f5f9)",
                    cursor: "pointer",
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                  }}
                >
                  <i class="fa-solid fa-candy-cane" style={{ fontSize: "20px", color: "#f87171" }}></i>
                  <div style={{ fontSize: "13.5px", fontWeight: 700 }}>seasonal candy shop</div>
                  <div style={{ fontSize: "11.5px", color: "var(--text-muted, #94a3b8)", lineHeight: 1.4 }}>
                    unlock falling snow, fairy lights & the exclusive christmas-red theme.
                  </div>
                </button>
              )}

              {/* Full Appearance Settings Card */}
              {onOpenSettingsAppearance && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenSettingsAppearance();
                  }}
                  style={{
                    textAlign: "left",
                    padding: "16px",
                    borderRadius: "14px",
                    background: "var(--bg-surface-4, rgba(255,255,255,0.03))",
                    border: "1px solid var(--border-subtle, rgba(255,255,255,0.1))",
                    color: "var(--text-primary, #f1f5f9)",
                    cursor: "pointer",
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                  }}
                >
                  <i class="fa-solid fa-sliders" style={{ fontSize: "20px", color: "#94a3b8" }}></i>
                  <div style={{ fontSize: "13.5px", fontWeight: 700 }}>all appearance settings</div>
                  <div style={{ fontSize: "11.5px", color: "var(--text-muted, #94a3b8)", lineHeight: 1.4 }}>
                    open the full settings menu for wallpaper, particles & more.
                  </div>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
