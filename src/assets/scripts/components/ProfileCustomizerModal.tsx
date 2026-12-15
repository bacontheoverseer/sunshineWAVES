import { useState, useEffect, useRef } from "preact/hooks";
import { readImageFileAsDataUrl } from "../core/imageUpload.ts";
import {
  AVATAR_EMOJIS,
  BANNER_STYLES,
  BIO_STYLES,
  CARD_BG_SWATCHES,
  CARD_THEMES,
  COLOR_SWATCHES,
  CUSTOM_TAG_PRESETS,
  ChatRole,
  LastfmProfileState,
  MSG_PILL_STYLES,
  NAME_FONTS,
  NAME_STYLES,
  ProfileCustomization,
  getBannerInlineStyle,
  getDefaultCustomization,
  getSafeMediaProxySrc,
  sanitizeLastfmUsername,
} from "../core/profileCustomization.ts";
import LastfmListeningCard from "./LastfmListeningCard.tsx";
import { isChromebookModeEnabled } from "../core/chromebookMode.ts";
import {
  GoatBadge,
  NameplateMediaLayer,
  ProfileEffectLayer,
  ProfileFrameLayer,
  RoleBadge,
  UserAvatar,
  getNameClasses,
} from "./ProfileVisuals.tsx";
import CollectiblePickerPanel from "./CollectiblePickerPanel.tsx";
import ImageCropModal from "./ImageCropModal.tsx";

interface ProfileCustomizerModalProps {
  username: string;
  role: ChatRole;
  isGoat?: boolean | undefined;
  createdAt?: string | null | undefined;
  initialCustom: ProfileCustomization;
  initialBio: string;
  initialStatusText: string;
  saving: boolean;
  onAutoSave?: (payload: {
    bio: string;
    statusText: string;
    customization: ProfileCustomization;
  }) => Promise<boolean>;
  onSave: (payload: {
    bio: string;
    statusText: string;
    customization: ProfileCustomization;
  }) => Promise<void>;
  onClose: () => void;
}

interface KlipySearchHit {
  id: string;
  title: string;
  previewUrl: string;
  url: string;
}

export default function ProfileCustomizerModal({
  username,
  role,
  isGoat,
  createdAt,
  initialCustom,
  initialBio,
  initialStatusText,
  saving,
  onAutoSave,
  onSave,
  onClose,
}: ProfileCustomizerModalProps) {
  const [tab, setTab] = useState<
    "profile" | "decoration" | "effect" | "nameplate" | "frame" | "standing" | "devices"
  >("profile");
  const [standingData, setStandingData] = useState<{
    score: number;
    tier: string;
    label: string;
    color: string;
    events: Array<{
      id: string;
      type: string;
      delta: number;
      reason: string;
      by: string;
      createdAt: number;
    }>;
  } | null>(null);
  const [standingLoading, setStandingLoading] = useState(false);
  const [devicesList, setDevicesList] = useState<
    Array<{
      sessionId: string;
      deviceName: string;
      browser: string;
      ip: string;
      createdAt: number;
      lastSeenAt: number;
      isCurrent: boolean;
    }>
  >([]);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [signingOutId, setSigningOutId] = useState<string | null>(null);
  const [accountNotice, setAccountNotice] = useState<string>("");

  const getAccountAuthHeaders = (): Record<string, string> => {
    const h: Record<string, string> = { "Content-Type": "application/json" };
    try {
      const t = localStorage.getItem("auth_token") || localStorage.getItem("cloudsync_token") || "";
      if (t) {
        h.Authorization = `Bearer ${t}`;
        h["x-cloudsync-token"] = t;
      }
    } catch {}
    return h;
  };

  const loadAccountStanding = async () => {
    setStandingLoading(true);
    try {
      const res = await fetch("/api/account/standing", {
        cache: "no-store",
        credentials: "same-origin",
        headers: getAccountAuthHeaders(),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success && data.standing) {
        setStandingData(data.standing);
      }
    } catch {}
    setStandingLoading(false);
  };

  const loadAccountDevices = async () => {
    setDevicesLoading(true);
    try {
      const res = await fetch("/api/account/devices", {
        cache: "no-store",
        credentials: "same-origin",
        headers: getAccountAuthHeaders(),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success && Array.isArray(data.devices)) {
        setDevicesList(data.devices);
      }
    } catch {}
    setDevicesLoading(false);
  };

  const handleSignOutDevice = async (sessionId?: string, allOther = false) => {
    setSigningOutId(allOther ? "__all_other__" : sessionId || "");
    setAccountNotice("");
    try {
      const res = await fetch("/api/account/devices/signout", {
        method: "POST",
        credentials: "same-origin",
        headers: getAccountAuthHeaders(),
        body: JSON.stringify(allOther ? { allOther: true } : { sessionId }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        if (data.signedOutCurrent) {
          try {
            localStorage.removeItem("auth_token");
            localStorage.removeItem("auth_user");
            indexedDB?.deleteDatabase?.("sunshine_auth_session_db");
          } catch {}
          window.dispatchEvent(new CustomEvent("cloudsync-auth-changed", { detail: null }));
          onClose();
          return;
        }
        setAccountNotice(
          allOther
            ? `signed out ${data.revokedCount || 0} other device(s)`
            : "device signed out",
        );
        await loadAccountDevices();
      } else {
        setAccountNotice(data?.error || "could not sign out device");
      }
    } catch {
      setAccountNotice("connection error signing out device");
    } finally {
      setSigningOutId(null);
    }
  };

  useEffect(() => {
    if (tab === "standing") void loadAccountStanding();
    if (tab === "devices") void loadAccountDevices();
  }, [tab]);
  const [profileSub, setProfileSub] = useState<
    "identity" | "avatar" | "banner" | "theme"
  >("identity");
  const [custom, setCustom] = useState<ProfileCustomization>(initialCustom);
  const [bio, setBio] = useState(initialBio);
  const [statusText, setStatusText] = useState(initialStatusText);
  const [uploadError, setUploadError] = useState("");
  const [gifPickerFor, setGifPickerFor] = useState<"avatar" | "banner" | null>(null);
  const [gifQuery, setGifQuery] = useState("");
  const [gifHits, setGifHits] = useState<KlipySearchHit[]>([]);
  const [gifLoading, setGifLoading] = useState(false);
  const [cropDraft, setCropDraft] = useState<{ kind: "avatar" | "banner"; src: string } | null>(
    null
  );
  const [lastfmPreview, setLastfmPreview] = useState<LastfmProfileState | null>(null);
  const [lastfmPreviewLoading, setLastfmPreviewLoading] = useState(false);

  const avatarFileRef = useRef<HTMLInputElement>(null);
  const bannerFileRef = useRef<HTMLInputElement>(null);
  const hasEditedRef = useRef(false);
  const [autoSaveState, setAutoSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const autoSaveTimerRef = useRef<number | null>(null);
  const lastSavedHashRef = useRef<string>(
    JSON.stringify({ bio: initialBio, statusText: initialStatusText, custom: initialCustom })
  );

  // Hydrate draft if parent finishes loading the saved server profile after mount
  useEffect(() => {
    if (hasEditedRef.current) return;
    setCustom(initialCustom);
    setBio(initialBio);
    setStatusText(initialStatusText);
    lastSavedHashRef.current = JSON.stringify({
      bio: initialBio,
      statusText: initialStatusText,
      custom: initialCustom,
    });
  }, [initialCustom, initialBio, initialStatusText]);

  // Debounced autosave whenever the user edits any profile field, decoration, effect, nameplate, or frame
  useEffect(() => {
    if (!onAutoSave || !hasEditedRef.current) return;
    const nextHash = JSON.stringify({ bio, statusText, custom });
    if (nextHash === lastSavedHashRef.current) return;

    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
    }
    setAutoSaveState("saving");
    autoSaveTimerRef.current = window.setTimeout(() => {
      autoSaveTimerRef.current = null;
      const snapshotHash = nextHash;
      void onAutoSave({ bio, statusText, customization: custom }).then((ok) => {
        if (ok) {
          lastSavedHashRef.current = snapshotHash;
          setAutoSaveState("saved");
        } else {
          setAutoSaveState("error");
        }
      });
    }, 600);

    return () => {
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
    };
  }, [bio, statusText, custom, onAutoSave]);

  const handleCloseWithFlush = () => {
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    if (onAutoSave && hasEditedRef.current) {
      const nextHash = JSON.stringify({ bio, statusText, custom });
      if (nextHash !== lastSavedHashRef.current) {
        lastSavedHashRef.current = nextHash;
        void onAutoSave({ bio, statusText, customization: custom });
      }
    }
    onClose();
  };

  // Live-fetch Last.fm track preview whenever custom.lastfmUsername changes
  useEffect(() => {
    const handle = sanitizeLastfmUsername(custom.lastfmUsername);
    if (!handle) {
      setLastfmPreview(null);
      setLastfmPreviewLoading(false);
      return;
    }
    let cancelled = false;
    setLastfmPreviewLoading(true);
    const t = window.setTimeout(() => {
      fetch(`/api/chat/lastfm?lastfmUser=${encodeURIComponent(handle)}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!cancelled && data?.lastfm) setLastfmPreview(data.lastfm);
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setLastfmPreviewLoading(false);
        });
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [custom.lastfmUsername]);

  const refreshLastfmPreview = async () => {
    const handle = sanitizeLastfmUsername(custom.lastfmUsername);
    if (!handle) return;
    setLastfmPreviewLoading(true);
    try {
      const res = await fetch(
        `/api/chat/lastfm?lastfmUser=${encodeURIComponent(handle)}&force=1`,
        { cache: "no-store" },
      );
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data?.lastfm) setLastfmPreview(data.lastfm);
      }
    } catch {}
    finally {
      setLastfmPreviewLoading(false);
    }
  };

  useEffect(() => {
    if (!gifPickerFor) return;
    let cancelled = false;
    setGifLoading(true);
    const t = window.setTimeout(() => {
      const params = new URLSearchParams({
        page: "1",
        perPage: "12",
        customerId: username,
      });
      if (gifQuery.trim()) params.set("q", gifQuery.trim());
      fetch(`/api/chat/gifs?${params.toString()}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!cancelled && Array.isArray(data?.items)) {
            setGifHits(data.items);
          }
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setGifLoading(false);
        });
    }, gifQuery ? 260 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [gifPickerFor, gifQuery, username]);

  const updateField = <K extends keyof ProfileCustomization>(
    key: K,
    value: ProfileCustomization[K]
  ) => {
    hasEditedRef.current = true;
    setCustom((prev) => ({ ...prev, [key]: value }));
  };

  const patchCustom = (patch: Partial<ProfileCustomization>) => {
    hasEditedRef.current = true;
    setCustom((prev) => ({ ...prev, ...patch }));
  };

  const handleFileUpload = async (
    kind: "avatar" | "banner",
    file?: File | null,
    inputEl?: HTMLInputElement | null
  ) => {
    if (inputEl) inputEl.value = "";
    if (!file) return;
    setUploadError("");
    try {
      const isGif = file.type === "image/gif" || file.name.toLowerCase().endsWith(".gif");
      if (isGif) {
        const dataUrl = await readImageFileAsDataUrl(file, 256, 256, 320 * 1024);
        updateField(kind === "avatar" ? "avatarUrl" : "bannerUrl", dataUrl);
        return;
      }
      if (
        !file.type.startsWith("image/") &&
        !/\.(png|jpe?g|webp|bmp|avif|gif|jfif)$/i.test(file.name)
      ) {
        throw new Error("Please select an image file");
      }
      const rawDataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("Could not read image file"));
        reader.readAsDataURL(file);
      });
      setCropDraft({ kind, src: rawDataUrl });
    } catch (err) {
      setUploadError((err as Error).message || "Could not process image");
    }
  };

  const displayLabel = custom.displayName.trim() || username;
  const bannerStyle = getBannerInlineStyle(custom);
  const bannerClass =
    !custom.bannerUrl && custom.bannerStyle !== "solid"
      ? `banner-${custom.bannerStyle}`
      : "";
  const nameplateClass = [
    custom.nameplate !== "none" ? `has-nameplate nameplate-${custom.nameplate}` : "",
    custom.nameplateUrl ? "has-nameplate has-media-nameplate" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const bioClass = `bio-${custom.bioStyle}`;

  return (
    <div
      class="chat-profile-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleCloseWithFlush();
      }}
    >
      <div class="chat-customizer-card" onClick={(e) => e.stopPropagation()}>
        <div class="chat-customizer-head">
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <i class="fa-solid fa-sliders" style={{ color: "var(--text-primary)" }} />
            <span style={{ fontWeight: 700, fontSize: "14px", textTransform: "lowercase" }}>
              customize account profile
            </span>
            {autoSaveState !== "idle" && (
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "5px",
                  padding: "2px 9px",
                  borderRadius: "999px",
                  fontSize: "11px",
                  fontWeight: 600,
                  textTransform: "lowercase",
                  background:
                    autoSaveState === "error"
                      ? "rgba(239, 68, 68, 0.16)"
                      : autoSaveState === "saved"
                        ? "rgba(74, 222, 128, 0.14)"
                        : "var(--bg-surface-8)",
                  color:
                    autoSaveState === "error"
                      ? "#f87171"
                      : autoSaveState === "saved"
                        ? "#4ade80"
                        : "var(--text-muted)",
                  border:
                    autoSaveState === "error"
                      ? "1px solid rgba(239, 68, 68, 0.3)"
                      : autoSaveState === "saved"
                        ? "1px solid rgba(74, 222, 128, 0.3)"
                        : "1px solid var(--bg-surface-15)",
                }}
              >
                <i
                  class={
                    autoSaveState === "saving"
                      ? "fa-solid fa-spinner fa-spin"
                      : autoSaveState === "saved"
                        ? "fa-solid fa-check"
                        : "fa-solid fa-triangle-exclamation"
                  }
                />
                <span>
                  {autoSaveState === "saving"
                    ? "saving..."
                    : autoSaveState === "saved"
                      ? "saved"
                      : "save failed"}
                </span>
              </span>
            )}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <button
              type="button"
              class="chat-gif-more-btn"
              onClick={() => {
                hasEditedRef.current = true;
                setCustom(getDefaultCustomization(username));
                setBio("");
                setStatusText("");
                setLastfmPreview(null);
              }}
            >
              reset defaults
            </button>
            <button
              type="button"
              class="chat-header-btn"
              onClick={handleCloseWithFlush}
              title="Close customizer"
            >
              <i class="fa-solid fa-xmark" />
            </button>
          </div>
        </div>

        <div class="chat-customizer-body">
          {/* LEFT: CONTROLS */}
          <div class="chat-customizer-controls">
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "6px",
                padding: "7px",
                borderRadius: "12px",
                background: "rgba(255, 255, 255, 0.03)",
                border: "1px solid rgba(255, 255, 255, 0.08)",
                marginBottom: "4px",
              }}
            >
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(5, minmax(0, 1fr))",
                  gap: "5px",
                }}
              >
                {(
                  [
                    ["profile", "profile", "fa-user-pen"],
                    ["decoration", "decor", "fa-wand-magic-sparkles"],
                    ["effect", "effect", "fa-bolt"],
                    ["nameplate", "plate", "fa-id-badge"],
                    ["frame", "frame", "fa-border-all"],
                  ] as const
                ).map(([id, label, icon]) => (
                  <button
                    key={id}
                    type="button"
                    class={`chat-customizer-tab ${tab === id ? "active" : ""}`}
                    title={id}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: "5px",
                      padding: "6px 6px",
                      borderRadius: "8px",
                      fontSize: "11.5px",
                      fontWeight: 600,
                      whiteSpace: "nowrap",
                      minWidth: 0,
                    }}
                    onClick={() => {
                      setTab(id);
                      setGifPickerFor(null);
                    }}
                  >
                    <i class={`fa-solid ${icon}`} style={{ fontSize: "10.5px" }} />
                    <span>{label}</span>
                  </button>
                ))}
              </div>

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
                  gap: "5px",
                  borderTop: "1px solid rgba(255, 255, 255, 0.07)",
                  paddingTop: "6px",
                }}
              >
                {(
                  [
                    ["standing", "account standing", "fa-shield-halved"],
                    ["devices", "logged-in devices", "fa-laptop"],
                  ] as const
                ).map(([id, label, icon]) => (
                  <button
                    key={id}
                    type="button"
                    class={`chat-customizer-tab ${tab === id ? "active" : ""}`}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: "6px",
                      padding: "5px 8px",
                      borderRadius: "8px",
                      fontSize: "11.5px",
                      fontWeight: 600,
                      whiteSpace: "nowrap",
                    }}
                    onClick={() => {
                      setTab(id);
                      setGifPickerFor(null);
                    }}
                  >
                    <i class={`fa-solid ${icon}`} style={{ fontSize: "10.5px" }} />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </div>

            {tab === "profile" && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "4px",
                  borderBottom: "1px solid rgba(255, 255, 255, 0.09)",
                  paddingBottom: "2px",
                  marginBottom: "2px",
                  overflowX: "auto",
                }}
              >
                {(
                  [
                    ["identity", "identity & bio"],
                    ["avatar", "avatar"],
                    ["banner", "banner"],
                    ["theme", "name & theme"],
                  ] as const
                ).map(([sid, slabel]) => {
                  const active = profileSub === sid;
                  return (
                    <button
                      key={sid}
                      type="button"
                      onClick={() => {
                        setProfileSub(sid);
                        setGifPickerFor(null);
                      }}
                      style={{
                        background: "transparent",
                        border: "none",
                        borderBottom: active
                          ? "2px solid var(--btn-primary-bg, #ef4444)"
                          : "2px solid transparent",
                        color: active ? "var(--text-primary, #fff)" : "var(--color-sublabel, #94a3b8)",
                        padding: "6px 10px",
                        fontSize: "12px",
                        fontWeight: active ? 700 : 500,
                        cursor: "pointer",
                        whiteSpace: "nowrap",
                        transition: "color 0.15s ease, border-color 0.15s ease",
                      }}
                    >
                      {slabel}
                    </button>
                  );
                })}
              </div>
            )}

            {tab === "standing" && (
              <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                {standingLoading && !standingData ? (
                  <div style={{ fontSize: "12.5px", color: "var(--color-sublabel)", padding: "12px 0" }}>
                    loading account standing...
                  </div>
                ) : (
                  (() => {
                    const st = standingData || {
                      score: 100,
                      tier: "very_good",
                      label: "very good",
                      color: "#4ade80",
                      events: [],
                    };
                    const tiers = [
                      { id: "very_bad", label: "very bad", color: "#f87171" },
                      { id: "bad", label: "bad", color: "#fb923c" },
                      { id: "decent", label: "decent", color: "#facc15" },
                      { id: "good", label: "good", color: "#22d3ee" },
                      { id: "very_good", label: "very good", color: "#4ade80" },
                    ];
                    return (
                      <>
                        <div
                          style={{
                            padding: "14px 16px",
                            borderRadius: "12px",
                            background: "rgba(255, 255, 255, 0.04)",
                            border: `1px solid ${st.color}55`,
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px" }}>
                            <div>
                              <div style={{ fontSize: "11px", color: "var(--color-sublabel)" }}>
                                current account standing
                              </div>
                              <div
                                style={{
                                  fontSize: "20px",
                                  fontWeight: 800,
                                  color: st.color,
                                  textTransform: "lowercase",
                                  marginTop: "2px",
                                }}
                              >
                                {st.label}
                              </div>
                            </div>
                            <div
                              style={{
                                fontSize: "16px",
                                fontWeight: 800,
                                color: st.color,
                                padding: "6px 12px",
                                borderRadius: "999px",
                                background: `${st.color}1a`,
                                border: `1px solid ${st.color}55`,
                              }}
                            >
                              {st.score} / 100
                            </div>
                          </div>

                          <div
                            style={{
                              height: "8px",
                              borderRadius: "999px",
                              background: "rgba(255,255,255,0.08)",
                              overflow: "hidden",
                              marginTop: "12px",
                            }}
                          >
                            <div
                              style={{
                                width: `${st.score}%`,
                                height: "100%",
                                background: st.color,
                                transition: "width 0.3s ease",
                              }}
                            />
                          </div>

                          <div
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              gap: "4px",
                              marginTop: "8px",
                              fontSize: "10px",
                            }}
                          >
                            {tiers.map((t) => (
                              <span
                                key={t.id}
                                style={{
                                  color: t.id === st.tier ? t.color : "var(--color-sublabel)",
                                  fontWeight: t.id === st.tier ? 800 : 500,
                                }}
                              >
                                {t.label}
                              </span>
                            ))}
                          </div>
                        </div>

                        <div style={{ fontSize: "11.5px", color: "var(--color-sublabel)", lineHeight: 1.45 }}>
                          mod warnings deduct <strong>-15 pts</strong> and chat mutes deduct{" "}
                          <strong>-25 pts</strong> (-35 pts for long/permanent mutes). keep your account in{" "}
                          <strong style={{ color: "#4ade80" }}>very good</strong> standing!
                        </div>

                        <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                          <div style={{ fontSize: "11px", fontWeight: 700, color: "var(--text-primary)" }}>
                            recent standing history
                          </div>
                          {st.events.length === 0 ? (
                            <div
                              style={{
                                padding: "12px",
                                borderRadius: "10px",
                                background: "rgba(74, 222, 128, 0.08)",
                                border: "1px solid rgba(74, 222, 128, 0.25)",
                                color: "#bbf7d0",
                                fontSize: "12px",
                              }}
                            >
                              <i class="fa-solid fa-circle-check" style={{ marginRight: "6px" }} />
                              clean record — no warnings or mutes!
                            </div>
                          ) : (
                            st.events.map((ev) => (
                              <div
                                key={ev.id}
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: "8px",
                                  padding: "9px 11px",
                                  borderRadius: "10px",
                                  background: "rgba(255,255,255,0.04)",
                                  border: "1px solid rgba(255,255,255,0.08)",
                                  fontSize: "12px",
                                }}
                              >
                                <div>
                                  <strong style={{ color: "#fca5a5" }}>
                                    {ev.type} ({ev.delta} pts)
                                  </strong>
                                  <div style={{ fontSize: "11px", color: "var(--color-sublabel)" }}>
                                    {ev.reason || "moderation action"} · by @{ev.by} ·{" "}
                                    {new Date(ev.createdAt).toLocaleDateString()}
                                  </div>
                                </div>
                              </div>
                            ))
                          )}
                        </div>
                      </>
                    );
                  })()
                )}
              </div>
            )}

            {tab === "devices" && (
              <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }}>
                  <div style={{ fontSize: "12px", color: "var(--color-sublabel)" }}>
                    devices currently signed into <strong>@{username}</strong>
                  </div>
                  {devicesList.some((d) => !d.isCurrent) && (
                    <button
                      type="button"
                      disabled={signingOutId !== null}
                      onClick={() => void handleSignOutDevice(undefined, true)}
                      style={{
                        padding: "5px 10px",
                        borderRadius: "8px",
                        border: "1px solid rgba(248, 113, 113, 0.45)",
                        background: "rgba(239, 68, 68, 0.16)",
                        color: "#fecaca",
                        fontSize: "11px",
                        fontWeight: 600,
                        cursor: "pointer",
                      }}
                    >
                      sign out all other devices
                    </button>
                  )}
                </div>

                {accountNotice && (
                  <div
                    style={{
                      padding: "8px 10px",
                      borderRadius: "8px",
                      background: "rgba(56, 189, 248, 0.14)",
                      border: "1px solid rgba(56, 189, 248, 0.35)",
                      color: "#bae6fd",
                      fontSize: "11.5px",
                    }}
                  >
                    {accountNotice}
                  </div>
                )}

                {devicesLoading && devicesList.length === 0 ? (
                  <div style={{ fontSize: "12.5px", color: "var(--color-sublabel)", padding: "12px 0" }}>
                    loading logged-in devices...
                  </div>
                ) : devicesList.length === 0 ? (
                  <div style={{ fontSize: "12px", color: "var(--color-sublabel)" }}>
                    no active device sessions recorded yet.
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                    {devicesList.map((dev) => {
                      const lower = dev.deviceName.toLowerCase();
                      const devIcon = lower.includes("ipad")
                        ? "fa-tablet-screen-button"
                        : lower.includes("iphone") || lower.includes("android") || lower.includes("samsung") || lower.includes("pixel")
                          ? "fa-mobile-screen-button"
                          : lower.includes("chromebook") || lower.includes("mac") || lower.includes("lenovo")
                            ? "fa-laptop"
                            : "fa-desktop";
                      return (
                        <div
                          key={dev.sessionId}
                          style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: "10px",
                            padding: "10px 12px",
                            borderRadius: "10px",
                            background: dev.isCurrent
                              ? "rgba(56, 189, 248, 0.1)"
                              : "rgba(255, 255, 255, 0.04)",
                            border: dev.isCurrent
                              ? "1px solid rgba(56, 189, 248, 0.4)"
                              : "1px solid rgba(255, 255, 255, 0.09)",
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: "10px", minWidth: 0 }}>
                            <div
                              style={{
                                width: "34px",
                                height: "34px",
                                borderRadius: "9px",
                                background: "rgba(255,255,255,0.06)",
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "center",
                                color: dev.isCurrent ? "#38bdf8" : "#cbd5e1",
                                flexShrink: 0,
                              }}
                            >
                              <i class={`fa-solid ${devIcon}`} />
                            </div>
                            <div style={{ minWidth: 0 }}>
                              <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                                <strong style={{ fontSize: "13px", color: "var(--text-primary)" }}>
                                  {dev.deviceName}
                                </strong>
                                <span style={{ fontSize: "11px", color: "var(--color-sublabel)" }}>
                                  · {dev.browser}
                                </span>
                                {dev.isCurrent && (
                                  <span
                                    style={{
                                      fontSize: "9.5px",
                                      padding: "1px 6px",
                                      borderRadius: "999px",
                                      background: "rgba(74, 222, 128, 0.18)",
                                      color: "#86efac",
                                      fontWeight: 700,
                                    }}
                                  >
                                    this device
                                  </span>
                                )}
                              </div>
                              <div style={{ fontSize: "11px", color: "var(--color-sublabel)", marginTop: "2px" }}>
                                ip: <code style={{ color: "#e2e8f0" }}>{dev.ip}</code> · active{" "}
                                {new Date(dev.lastSeenAt).toLocaleString()}
                              </div>
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={signingOutId !== null}
                            onClick={() => void handleSignOutDevice(dev.sessionId, false)}
                            style={{
                              padding: "6px 10px",
                              borderRadius: "8px",
                              border: "1px solid rgba(248, 113, 113, 0.4)",
                              background: "rgba(239, 68, 68, 0.14)",
                              color: "#fecaca",
                              fontSize: "11.5px",
                              fontWeight: 600,
                              cursor: "pointer",
                              flexShrink: 0,
                            }}
                          >
                            {signingOutId === dev.sessionId ? "signing out..." : "sign out"}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {tab !== "profile" && tab !== "standing" && tab !== "devices" && (
              <CollectiblePickerPanel
                kind={tab}
                custom={custom}
                onPatch={patchCustom}
              />
            )}

            {uploadError && (
              <div
                style={{
                  fontSize: "11px",
                  color: "#fca5a5",
                  background: "rgba(239, 68, 68, 0.14)",
                  border: "1px solid rgba(239, 68, 68, 0.35)",
                  padding: "6px 10px",
                  borderRadius: "8px",
                }}
              >
                {uploadError}
              </div>
            )}

            {tab === "profile" && profileSub === "identity" && (
              <div style={{ display: "flex", flexDirection: "column", gap: "9px" }}>
                <div>
                  <div class="chat-profile-section-title" style={{ marginBottom: "4px" }}>
                    display name
                  </div>
                  <input
                    type="text"
                    class="chat-mod-input"
                    placeholder={username}
                    maxLength={32}
                    value={custom.displayName}
                    onInput={(e) =>
                      updateField("displayName", (e.target as HTMLInputElement).value)
                    }
                  />
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                  <div>
                    <div class="chat-profile-section-title" style={{ marginBottom: "4px" }}>
                      pronouns
                    </div>
                    <input
                      type="text"
                      class="chat-mod-input"
                      placeholder="they/them, he/him..."
                      maxLength={24}
                      value={custom.pronouns}
                      onInput={(e) =>
                        updateField("pronouns", (e.target as HTMLInputElement).value)
                      }
                    />
                  </div>
                  <div>
                    <div class="chat-profile-section-title" style={{ marginBottom: "4px" }}>
                      custom profile tag
                    </div>
                    <input
                      type="text"
                      class="chat-mod-input"
                      placeholder="gamer, vip, night owl..."
                      maxLength={18}
                      value={custom.customTag}
                      onInput={(e) =>
                        updateField("customTag", (e.target as HTMLInputElement).value)
                      }
                    />
                  </div>
                </div>

                <div class="chat-emoji-grid">
                  {CUSTOM_TAG_PRESETS.map((preset) => (
                    <button
                      key={preset || "none"}
                      type="button"
                      class={`chat-style-chip ${custom.customTag === preset ? "active" : ""}`}
                      style={{ padding: "4px 8px" }}
                      onClick={() => updateField("customTag", preset)}
                    >
                      {preset || "no tag"}
                    </button>
                  ))}
                </div>

                <div>
                  <div class="chat-profile-section-title" style={{ marginBottom: "4px" }}>
                    custom status & presence dot
                  </div>
                  <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                    <input
                      type="text"
                      class="chat-mod-input"
                      placeholder="chilling on sunshinewaves..."
                      maxLength={60}
                      value={statusText}
                      onInput={(e) => {
                        hasEditedRef.current = true;
                        setStatusText((e.target as HTMLInputElement).value);
                      }}
                    />
                    {(["online", "idle", "dnd"] as const).map((st) => (
                      <button
                        key={st}
                        type="button"
                        class={`chat-style-chip ${custom.presenceStatus === st ? "active" : ""}`}
                        onClick={() => updateField("presenceStatus", st)}
                      >
                        {st}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div class="chat-profile-section-title" style={{ marginBottom: "4px" }}>
                    last.fm listening (live music on profile)
                  </div>
                  <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                    <input
                      type="text"
                      class="chat-mod-input"
                      placeholder="last.fm username or profile url..."
                      maxLength={80}
                      value={custom.lastfmUsername}
                      onInput={(e) => {
                        const raw = (e.target as HTMLInputElement).value;
                        updateField("lastfmUsername", sanitizeLastfmUsername(raw));
                      }}
                    />
                    <button
                      type="button"
                      class="chat-style-chip"
                      disabled={!sanitizeLastfmUsername(custom.lastfmUsername) || lastfmPreviewLoading}
                      onClick={() => void refreshLastfmPreview()}
                      title="Fetch latest Last.fm track"
                    >
                      {lastfmPreviewLoading ? "..." : "test"}
                    </button>
                    {custom.lastfmUsername && (
                      <button
                        type="button"
                        class="chat-style-chip"
                        onClick={() => updateField("lastfmUsername", "")}
                        title="Unlink Last.fm"
                      >
                        unlink
                      </button>
                    )}
                  </div>
                </div>

                <div>
                  <div class="chat-profile-section-title" style={{ marginBottom: "4px" }}>
                    about me bio
                  </div>
                  <textarea
                    class="chat-mod-input chat-profile-bio-textarea"
                    placeholder="write a bio for your profile card..."
                    maxLength={220}
                    rows={3}
                    value={bio}
                    onInput={(e) => {
                      hasEditedRef.current = true;
                      setBio((e.target as HTMLTextAreaElement).value);
                    }}
                  />
                </div>
              </div>
            )}

            {tab === "profile" && profileSub === "avatar" && (
              <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                <div>
                  <div class="chat-profile-section-title" style={{ marginBottom: "5px" }}>
                    custom avatar picture or animated gif
                  </div>
                  <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginBottom: "6px" }}>
                    <input
                      ref={avatarFileRef}
                      type="file"
                      accept="image/*"
                      style={{ display: "none" }}
                      onChange={(e) => {
                        const inputEl = e.target as HTMLInputElement;
                        void handleFileUpload("avatar", inputEl.files?.[0], inputEl);
                      }}
                    />
                    <button
                      type="button"
                      class="chat-gif-more-btn"
                      onClick={() => avatarFileRef.current?.click()}
                    >
                      <i class="fa-solid fa-upload" /> upload image / gif
                    </button>
                    <button
                      type="button"
                      class="chat-gif-more-btn"
                      onClick={() =>
                        setGifPickerFor((p) => (p === "avatar" ? null : "avatar"))
                      }
                    >
                      <i class="fa-solid fa-film" /> pick klipy gif
                    </button>
                    {custom.avatarUrl.startsWith("data:image/") &&
                      !custom.avatarUrl.startsWith("data:image/gif") && (
                        <button
                          type="button"
                          class="chat-gif-more-btn"
                          onClick={() =>
                            setCropDraft({ kind: "avatar", src: custom.avatarUrl })
                          }
                        >
                          <i class="fa-solid fa-crop-simple" /> adjust placement
                        </button>
                      )}
                    {custom.avatarUrl && (
                      <button
                        type="button"
                        class="chat-gif-more-btn"
                        onClick={() => updateField("avatarUrl", "")}
                      >
                        clear picture
                      </button>
                    )}
                  </div>
                  <input
                    type="url"
                    class="chat-mod-input"
                    placeholder="or paste https:// image / gif url..."
                    value={custom.avatarUrl.startsWith("data:") ? "" : custom.avatarUrl}
                    onInput={(e) =>
                      updateField("avatarUrl", (e.target as HTMLInputElement).value.trim())
                    }
                  />
                </div>

                {gifPickerFor === "avatar" && (
                  <div
                    style={{
                      background: "var(--bg-surface-3)",
                      border: "1px solid var(--bg-surface-10)",
                      borderRadius: "10px",
                      padding: "8px",
                    }}
                  >
                    <input
                      type="text"
                      class="chat-mod-input"
                      placeholder="search klipy gifs for your avatar..."
                      value={gifQuery}
                      onInput={(e) => setGifQuery((e.target as HTMLInputElement).value)}
                      style={{ marginBottom: "6px" }}
                    />
                    {gifLoading ? (
                      <div style={{ fontSize: "11px", color: "var(--color-sublabel)" }}>
                        loading klipy gifs...
                      </div>
                    ) : (
                      <div class="chat-gif-grid" style={{ maxHeight: "150px", overflowY: "auto" }}>
                        {gifHits.map((g) => (
                          <button
                            key={g.id}
                            type="button"
                            class="chat-gif-item"
                            style={{ height: "64px" }}
                            onClick={() => {
                              updateField("avatarUrl", g.url);
                              setGifPickerFor(null);
                            }}
                          >
                            <img
                              src={getSafeMediaProxySrc(g.previewUrl)}
                              alt={g.title}
                              loading={isChromebookModeEnabled() ? "lazy" : undefined}
                              decoding="async"
                            />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <div>
                  <div class="chat-profile-section-title" style={{ marginBottom: "5px" }}>
                    fallback gradient colors & emoji
                  </div>
                  <div class="chat-swatch-row" style={{ marginBottom: "6px" }}>
                    {COLOR_SWATCHES.map((col) => (
                      <button
                        key={col}
                        type="button"
                        class={`chat-swatch-dot ${custom.avatarColor === col ? "active" : ""}`}
                        style={{ backgroundColor: col }}
                        onClick={() => updateField("avatarColor", col)}
                      />
                    ))}
                    <input
                      type="color"
                      value={custom.avatarColor}
                      onInput={(e) =>
                        updateField("avatarColor", (e.target as HTMLInputElement).value)
                      }
                      title="Custom accent color"
                      style={{
                        width: "26px",
                        height: "24px",
                        border: "none",
                        background: "transparent",
                        cursor: "pointer",
                      }}
                    />
                  </div>
                  <div class="chat-emoji-grid">
                    {AVATAR_EMOJIS.map((em) => (
                      <button
                        key={em || "letter"}
                        type="button"
                        class={`chat-emoji-btn ${custom.avatarEmoji === em ? "active" : ""}`}
                        onClick={() => updateField("avatarEmoji", em)}
                      >
                        {em || username.slice(0, 1).toLowerCase()}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {tab === "profile" && profileSub === "banner" && (
              <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                <div>
                  <div class="chat-profile-section-title" style={{ marginBottom: "5px" }}>
                    custom banner image or animated gif
                  </div>
                  <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginBottom: "6px" }}>
                    <input
                      ref={bannerFileRef}
                      type="file"
                      accept="image/*"
                      style={{ display: "none" }}
                      onChange={(e) => {
                        const inputEl = e.target as HTMLInputElement;
                        void handleFileUpload("banner", inputEl.files?.[0], inputEl);
                      }}
                    />
                    <button
                      type="button"
                      class="chat-gif-more-btn"
                      onClick={() => bannerFileRef.current?.click()}
                    >
                      <i class="fa-solid fa-upload" /> upload banner / gif
                    </button>
                    <button
                      type="button"
                      class="chat-gif-more-btn"
                      onClick={() =>
                        setGifPickerFor((p) => (p === "banner" ? null : "banner"))
                      }
                    >
                      <i class="fa-solid fa-film" /> pick klipy banner gif
                    </button>
                    {custom.bannerUrl.startsWith("data:image/") &&
                      !custom.bannerUrl.startsWith("data:image/gif") && (
                        <button
                          type="button"
                          class="chat-gif-more-btn"
                          onClick={() =>
                            setCropDraft({ kind: "banner", src: custom.bannerUrl })
                          }
                        >
                          <i class="fa-solid fa-crop-simple" /> adjust placement
                        </button>
                      )}
                    {custom.bannerUrl && (
                      <button
                        type="button"
                        class="chat-gif-more-btn"
                        onClick={() => updateField("bannerUrl", "")}
                      >
                        use animated preset instead
                      </button>
                    )}
                  </div>
                  <input
                    type="url"
                    class="chat-mod-input"
                    placeholder="or paste https:// banner image / gif url..."
                    value={custom.bannerUrl.startsWith("data:") ? "" : custom.bannerUrl}
                    onInput={(e) =>
                      updateField("bannerUrl", (e.target as HTMLInputElement).value.trim())
                    }
                  />
                </div>

                {gifPickerFor === "banner" && (
                  <div
                    style={{
                      background: "var(--bg-surface-3)",
                      border: "1px solid var(--bg-surface-10)",
                      borderRadius: "10px",
                      padding: "8px",
                    }}
                  >
                    <input
                      type="text"
                      class="chat-mod-input"
                      placeholder="search klipy gifs for your banner..."
                      value={gifQuery}
                      onInput={(e) => setGifQuery((e.target as HTMLInputElement).value)}
                      style={{ marginBottom: "6px" }}
                    />
                    {gifLoading ? (
                      <div style={{ fontSize: "11px", color: "var(--color-sublabel)" }}>
                        loading klipy gifs...
                      </div>
                    ) : (
                      <div class="chat-gif-grid" style={{ maxHeight: "150px", overflowY: "auto" }}>
                        {gifHits.map((g) => (
                          <button
                            key={g.id}
                            type="button"
                            class="chat-gif-item"
                            style={{ height: "64px" }}
                            onClick={() => {
                              updateField("bannerUrl", g.url);
                              setGifPickerFor(null);
                            }}
                          >
                            <img
                              src={getSafeMediaProxySrc(g.previewUrl)}
                              alt={g.title}
                              loading={isChromebookModeEnabled() ? "lazy" : undefined}
                              decoding="async"
                            />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <div>
                  <div class="chat-profile-section-title" style={{ marginBottom: "5px" }}>
                    animated banner presets
                  </div>
                  <div class="chat-customizer-grid">
                    {BANNER_STYLES.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        class={`chat-style-chip ${
                          !custom.bannerUrl && custom.bannerStyle === opt.id ? "active" : ""
                        }`}
                        onClick={() => {
                          updateField("bannerUrl", "");
                          updateField("bannerStyle", opt.id);
                        }}
                      >
                        <span>{opt.label}</span>
                        {opt.animated && <i class="fa-solid fa-sparkles" style={{ fontSize: "9px" }} />}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {tab === "profile" && profileSub === "theme" && (
              <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                <div>
                  <div class="chat-profile-section-title" style={{ marginBottom: "5px" }}>
                    animated username effect
                  </div>
                  <div class="chat-customizer-grid">
                    {NAME_STYLES.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        class={`chat-style-chip ${custom.nameStyle === opt.id ? "active" : ""}`}
                        onClick={() => updateField("nameStyle", opt.id)}
                      >
                        <span class={opt.id !== "default" ? `name-${opt.id}` : ""}>
                          {opt.label}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div class="chat-profile-section-title" style={{ marginBottom: "5px" }}>
                    username font & bio card style
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginBottom: "6px" }}>
                    {NAME_FONTS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        class={`chat-style-chip ${custom.nameFont === opt.id ? "active" : ""}`}
                        onClick={() => updateField("nameFont", opt.id)}
                      >
                        <span class={opt.id !== "default" ? `name-font-${opt.id}` : ""}>
                          {opt.label}
                        </span>
                      </button>
                    ))}
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                    {BIO_STYLES.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        class={`chat-style-chip ${custom.bioStyle === opt.id ? "active" : ""}`}
                        onClick={() => updateField("bioStyle", opt.id)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div class="chat-profile-section-title" style={{ marginBottom: "5px" }}>
                    profile card theme & tint
                  </div>
                  <div class="chat-customizer-grid" style={{ marginBottom: "6px" }}>
                    {CARD_THEMES.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        class={`chat-style-chip ${custom.cardTheme === opt.id ? "active" : ""}`}
                        onClick={() => {
                          updateField("cardTheme", opt.id);
                          updateField("cardBgColor", "");
                        }}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <div class="chat-swatch-row">
                    {CARD_BG_SWATCHES.map((col) => (
                      <button
                        key={col || "auto"}
                        type="button"
                        class={`chat-swatch-dot ${custom.cardBgColor === col ? "active" : ""}`}
                        style={{
                          backgroundColor: col || "#27272a",
                          borderStyle: col ? "solid" : "dashed",
                        }}
                        title={col || "Theme default"}
                        onClick={() => updateField("cardBgColor", col)}
                      />
                    ))}
                  </div>
                </div>

                <div>
                  <div class="chat-profile-section-title" style={{ marginBottom: "5px" }}>
                    <i class="fa-solid fa-comment-dots" style={{ marginRight: "5px" }} />
                    chat message pill theme
                  </div>
                  <div class="chat-customizer-grid">
                    {MSG_PILL_STYLES.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        class={`chat-style-chip ${custom.msgPillStyle === opt.id ? "active" : ""}`}
                        onClick={() => updateField("msgPillStyle", opt.id)}
                        style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
                      >
                        <span
                          style={{
                            width: "9px",
                            height: "9px",
                            borderRadius: "999px",
                            background: opt.id === "tinted" ? (custom.avatarColor || "#52525b") : (opt.previewColor || "#181822"),
                            border: "1px solid rgba(255,255,255,0.28)",
                            flexShrink: 0,
                          }}
                        />
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            <button
              type="button"
              class="chat-auth-login-btn"
              disabled={saving}
              style={{ marginTop: "auto", padding: "9px 14px", width: "100%" }}
              onClick={() => void onSave({ bio, statusText, customization: custom })}
            >
              {saving ? "saving profile..." : "save profile & effects"}
            </button>
          </div>

          {/* RIGHT: LIVE PREVIEW */}
          <div
            class="chat-customizer-preview-panel"
            style={{ display: "flex", flexDirection: "column", gap: "10px" }}
          >
            <div class="chat-profile-section-title">live preview</div>

            {/* Preview Profile Card */}
            <div
              class={`chat-profile-card preview-only theme-${custom.cardTheme} ${
                custom.profileEffect === "lightning-border" ? "effect-lightning-border" : ""
              }`}
              style={{
                maxWidth: "100%",
                maxHeight: "none",
                ...(custom.cardBgColor ? { background: custom.cardBgColor } : {}),
              }}
            >
              <ProfileEffectLayer
                effect={custom.profileEffect}
                effectUrl={custom.profileEffectUrl}
                preview
              />
              <ProfileFrameLayer
                frameId={custom.cardFrameId}
                frameUrl={custom.cardFrameUrl}
              />
              <div class="chat-profile-scroll">
                <div class={`chat-profile-banner ${bannerClass}`} style={bannerStyle} />
                <div class="chat-profile-body">
                  <div class="chat-profile-top-row">
                    <UserAvatar
                      username={username}
                      custom={custom}
                      className="chat-profile-avatar-lg"
                    >
                      <span class={`chat-profile-status-dot ${custom.presenceStatus}`} />
                    </UserAvatar>
                    <div class="chat-profile-badges">
                      {custom.customTag && (
                        <span class="chat-role-badge custom-tag">{custom.customTag}</span>
                      )}
                      <span class="chat-profile-badge verified">
                        <i class="fa-solid fa-cloud" /> cloudsync
                      </span>
                    </div>
                  </div>

                  <div class="chat-profile-identity">
                    <div class="chat-profile-name-row">
                      <h3 class={`chat-profile-username ${getNameClasses(custom)}`}>
                        {displayLabel}
                      </h3>
                      <RoleBadge role={role} />
                      <GoatBadge isGoat={isGoat} />
                    </div>
                    <div class="chat-profile-handle-row">
                      <span>@{username}</span>
                      {custom.pronouns && <span>· {custom.pronouns}</span>}
                    </div>
                    {statusText && (
                      <div class="chat-profile-custom-status">{statusText}</div>
                    )}
                  </div>

                  <LastfmListeningCard
                    lastfmUsername={custom.lastfmUsername}
                    lastfm={lastfmPreview}
                    loading={lastfmPreviewLoading}
                    refreshing={lastfmPreviewLoading}
                    onRefresh={() => void refreshLastfmPreview()}
                    compact
                  />

                  <div class={`chat-profile-section chat-profile-bio-card ${bioClass}`}>
                    <div class="chat-profile-bio-text">
                      {bio || "looking amazing! edit your bio, banner gif, or avatar frame."}
                    </div>
                    <div class="chat-profile-joined">
                      <i class="fa-solid fa-calendar-days" /> joined{" "}
                      {createdAt ? new Date(createdAt).toLocaleDateString() : "recently"}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Mini Chat + Member Preview */}
            <div
              style={{
                background: "var(--bg-surface-3)",
                border: "1px solid var(--bg-surface-10)",
                borderRadius: "12px",
                padding: "8px 10px",
                display: "flex",
                flexDirection: "column",
                gap: "8px",
              }}
            >
              <div class={`chat-user-item ${nameplateClass}`} style={{ padding: "5px 8px" }}>
                <NameplateMediaLayer url={custom.nameplateUrl} />
                <div class="chat-user-avatar-wrap">
                  <UserAvatar
                    username={username}
                    custom={custom}
                    className="chat-user-avatar"
                  />
                  <div class={`chat-user-dot ${custom.presenceStatus}`} />
                </div>
                <div class="chat-user-meta">
                  <div class="chat-user-name-row">
                    <span class={`chat-user-name ${getNameClasses(custom)}`}>
                      {displayLabel}
                    </span>
                    <RoleBadge role={role} />
                    <GoatBadge isGoat={isGoat} />
                  </div>
                  <div class="chat-user-status-sub">
                    {statusText || "member nameplate preview"}
                  </div>
                </div>
              </div>

              <div class="chat-entry" style={{ padding: "2px 4px" }}>
                <UserAvatar
                  username={username}
                  custom={custom}
                  className="chat-entry-avatar"
                />
                <div
                  class={`chat-entry-content chat-entry-pill msg-pill-${custom.msgPillStyle || "default"}`}
                  style={{ "--pill-accent": custom.avatarColor || "#52525b" } as any}
                >
                  <div class="chat-entry-header">
                    <span class={`chat-entry-author ${getNameClasses(custom)}`}>
                      {displayLabel}
                    </span>
                    <RoleBadge role={role} />
                    <GoatBadge isGoat={isGoat} />
                    <span class="chat-entry-time">just now</span>
                  </div>
                  <div class="chat-entry-text">new animated profile look in #general</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      {cropDraft && (
        <ImageCropModal
          kind={cropDraft.kind}
          imageSrc={cropDraft.src}
          onApply={(croppedUrl) => {
            updateField(
              cropDraft.kind === "avatar" ? "avatarUrl" : "bannerUrl",
              croppedUrl
            );
            setCropDraft(null);
          }}
          onCancel={() => setCropDraft(null)}
        />
      )}
    </div>
  );
}
