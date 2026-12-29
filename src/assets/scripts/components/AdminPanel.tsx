import { useState, useEffect, useCallback, useRef } from "preact/hooks";
import { AdminAiPuppetTab } from "./AdminAiPuppetTab.tsx";
import "../../css/admin.css";
import { playAudioUrl, clearChaosEffects, normalizeSoundUrl } from "../core/liveClient";
import { formatCookieCoins, parseCoinAmountInput } from "../core/cookieCoins";
import { ADMIN_VISUAL_TROLLS, type TrollCategory } from "../core/visualTrolls";
import { StaffManagerContent } from "./StaffManagerModal";
import OxiumAdminTab from "./OxiumAdminTab";
import BlockabilityAdminTab from "./BlockabilityAdminTab";
import AdminLinksTab from "./AdminLinksTab";
import AdminStreamTab from "./AdminStreamTab";
import { AdminPricingTab, AdminToolsTab } from "./AdminPricingToolsTabs";

interface ClientRecord {
  id: string;
  username: string;
  ip: string;
  page: string;
  game: string;
  connectedAt: number;
  lastSeen: number;
}

export interface SoundItem {
  id: string;
  name: string;
  url: string;
  source: "preset" | "myinstants" | "upload" | "custom";
}

const DEFAULT_PRESET_SOUNDS: SoundItem[] = [
  { id: "vine-boom", name: "vine boom", url: "/assets/sounds/vine-boom.mp3", source: "preset" },
  { id: "bruh", name: "bruh", url: "/assets/sounds/bruh.mp3", source: "preset" },
  { id: "metal-pipe", name: "metal pipe", url: "/assets/sounds/metal-pipe.mp3", source: "preset" },
  { id: "discord-ping", name: "discord ping", url: "/assets/sounds/discord-ping.mp3", source: "preset" },
  { id: "reverb-fart", name: "reverb fart", url: "/assets/sounds/reverb-fart.mp3", source: "preset" },
  { id: "taco-bell", name: "taco bell bong", url: "/assets/sounds/taco-bell.mp3", source: "preset" },
  { id: "fbi-open-up", name: "fbi open up", url: "/assets/sounds/fbi-open-up.mp3", source: "preset" },
  { id: "airhorn", name: "mlg airhorn", url: "/assets/sounds/airhorn.mp3", source: "preset" },
  { id: "emotional-damage", name: "emotional damage", url: "/assets/sounds/emotional-damage.mp3", source: "preset" },
  { id: "xp-error", name: "windows xp error", url: "/assets/sounds/xp-error.mp3", source: "preset" },
  { id: "roblox-oof", name: "roblox oof", url: "/assets/sounds/roblox-oof.mp3", source: "preset" },
  { id: "sad-violin", name: "sad violin", url: "/assets/sounds/sad-violin.mp3", source: "preset" },
  { id: "what-da-dog", name: "what da dog doin", url: "/assets/sounds/what-da-dog.mp3", source: "preset" },
  { id: "run-meme", name: "run meme", url: "/assets/sounds/run-meme.mp3", source: "preset" },
  { id: "door-knock", name: "3d door knock", url: "/assets/sounds/door-knock.mp3", source: "preset" },
  { id: "rickroll", name: "rickroll", url: "/assets/sounds/rickroll.mp3", source: "preset" },
  { id: "screamer", name: "loud screamer", url: "/assets/sounds/screamer.mp3", source: "preset" },
  { id: "snore-mimimi", name: "snore mimimi", url: "/assets/sounds/snore-mimimi.mp3", source: "preset" },
];

const TTS_PRESETS = [
  "attention: administrator has assumed remote control.",
  "i see you playing games during class.",
  "security protocol activated. please look behind you.",
  "warning: homework evasion detected.",
  "your microphone is currently broadcasting.",
  "bro, stop clicking so fast.",
];

function toast(type: "success" | "error", msg: string) {
  const w = window as unknown as { showToast?: (t: string, m: string) => void };
  if (typeof w.showToast === "function") {
    w.showToast(type, msg);
  }
}

export default function AdminPanel() {
  const [isOpen, setIsOpen] = useState(false);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [adminKey, setAdminKey] = useState("");
  const [adminUsername, setAdminUsername] = useState("bacon");
  const [keyInput, setKeyInput] = useState("");
  const [authError, setAuthError] = useState("");
  const [activeTab, setActiveTab] = useState<"soundboard" | "tts" | "pranks" | "ai-puppet" | "coins" | "pricing" | "tools" | "users" | "staff" | "oxium" | "blockability" | "links" | "stream">("soundboard");
  const [target, setTarget] = useState<string>("all");
  const [targetDropdownOpen, setTargetDropdownOpen] = useState(false);
  const [clients, setClients] = useState<ClientRecord[]>([]);

  // Admin Treasury (Unlimited Cookie Coins) State
  const [coinAmount, setCoinAmount] = useState("1000");
  const [coinUsernameOverride, setCoinUsernameOverride] = useState("");
  const [coinReason, setCoinReason] = useState("admin treasury gift");
  const [grantingCoins, setGrantingCoins] = useState(false);

  // Soundboard State (v3 uses local /assets/sounds/*.mp3 paths)
  const [sounds, setSounds] = useState<SoundItem[]>(() => {
    try {
      const stored = localStorage.getItem("cookie_admin_soundboard_v3");
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.map((s: SoundItem) => ({
            ...s,
            url: normalizeSoundUrl(s.url),
          }));
        }
      }
    } catch {}
    return DEFAULT_PRESET_SOUNDS;
  });

  const [soundFilter, setSoundFilter] = useState("");
  const [isAddOpen, setIsAddOpen] = useState(true);
  const [addMode, setAddMode] = useState<"myinstants" | "upload" | "url">("myinstants");
  const [sfxVolume, setSfxVolume] = useState(1.0);

  // MyInstants Search State
  const [miQuery, setMiQuery] = useState("");
  const [miLoading, setMiLoading] = useState(false);
  const [miSearchedOnce, setMiSearchedOnce] = useState(false);
  const [miAddingUrl, setMiAddingUrl] = useState<string | null>(null);
  const [miResults, setMiResults] = useState<{ name: string; url: string; rawUrl?: string }[]>([]);
  const [miCustomName, setMiCustomName] = useState("");

  // Upload MP3 State
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadName, setUploadName] = useState("");
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Custom URL State
  const [customUrl, setCustomUrl] = useState("");
  const [customUrlName, setCustomUrlName] = useState("");
  const [resolvingUrl, setResolvingUrl] = useState(false);

  // TTS & Visual Troll Filter State
  const [ttsText, setTtsText] = useState(TTS_PRESETS[0]);
  const [ttsPitch, setTtsPitch] = useState(1.0);
  const [ttsRate, setTtsRate] = useState(1.0);
  const [ttsRepeat, setTtsRepeat] = useState(1);
  const [trollCategory, setTrollCategory] = useState<"all" | "exclusives" | TrollCategory>("all");
  const [trollQuery, setTrollQuery] = useState("");
  const [trollDurationMult, setTrollDurationMult] = useState(1);
  const [userFilterQuery, setUserFilterQuery] = useState("");
  const [inspectUsername, setInspectUsername] = useState("");
  const [grantingPerk, setGrantingPerk] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem("cookie_admin_soundboard_v3", JSON.stringify(sounds));
    } catch {}
  }, [sounds]);

  useEffect(() => {
    const loadSavedAdmin = () => {
      try {
        let savedKey = localStorage.getItem("sunshine_admin_key") || "";
        if (!savedKey) {
          const legacyKey = sessionStorage.getItem("sunshine_admin_key") || "";
          if (legacyKey) {
            savedKey = legacyKey;
            localStorage.setItem("sunshine_admin_key", legacyKey);
          }
        }
        const savedUser = localStorage.getItem("sunshine_admin_username") || "";
        if (savedKey) {
          setAdminKey(savedKey);
          if (savedUser) setAdminUsername(savedUser);
          setIsAuthenticated(true);
        } else {
          setAdminKey("");
          setIsAuthenticated(false);
        }
      } catch {}
    };
    loadSavedAdmin();
    const onStorage = (e: StorageEvent) => {
      if (!e.key || e.key === "sunshine_admin_key" || e.key === "sunshine_admin_username") {
        loadSavedAdmin();
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.altKey && (e.key === "A" || e.key === "a")) {
        e.preventDefault();
        setIsOpen((prev) => !prev);
      } else if (e.key === "Escape" && isOpen) {
        setIsOpen(false);
      }
    };

    const handleCustomOpen = () => setIsOpen(true);

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("open-admin-panel", handleCustomOpen);

    let logoClicks = 0;
    let logoClickTimer: number | null = null;
    const handleLogoClick = (e: MouseEvent) => {
      const targetEl = e.target as HTMLElement;
      if (targetEl && (targetEl.closest(".title") || targetEl.closest("#branding-container"))) {
        logoClicks++;
        if (logoClickTimer) window.clearTimeout(logoClickTimer);
        logoClickTimer = window.setTimeout(() => {
          logoClicks = 0;
        }, 1800);

        if (logoClicks >= 5) {
          logoClicks = 0;
          setIsOpen(true);
        }
      }
    };

    document.addEventListener("click", handleLogoClick);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("open-admin-panel", handleCustomOpen);
      document.removeEventListener("click", handleLogoClick);
    };
  }, [isOpen]);

  const targetUsernameRef = useRef<string>("");

  useEffect(() => {
    if (target === "all") {
      targetUsernameRef.current = "";
      return;
    }
    const found = clients.find((c) => c.id === target);
    if (found?.username && found.username.toLowerCase() !== "anonymous") {
      targetUsernameRef.current = found.username.toLowerCase();
    }
  }, [target, clients]);

  const fetchClients = useCallback(async () => {
    if (!adminKey) return;
    try {
      const res = await fetch("/api/admin/clients", {
        headers: { "x-admin-key": adminKey },
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.clients)) {
          const list: ClientRecord[] = data.clients;
          setClients(list);
          setTarget((prevTarget) => {
            if (prevTarget === "all") return "all";
            const exact = list.find((c) => c.id === prevTarget);
            if (exact) {
              if (exact.username && exact.username.toLowerCase() !== "anonymous") {
                targetUsernameRef.current = exact.username.toLowerCase();
              }
              return prevTarget;
            }
            if (targetUsernameRef.current) {
              const byUser = list.find(
                (c) => (c.username || "").toLowerCase() === targetUsernameRef.current
              );
              if (byUser) return byUser.id;
            }
            return "all";
          });
        }
      } else if (res.status === 401) {
        setIsAuthenticated(false);
        setAdminKey("");
        try {
          localStorage.removeItem("sunshine_admin_key");
          localStorage.removeItem("sunshine_admin_username");
          sessionStorage.removeItem("sunshine_admin_key");
        } catch {}
      }
    } catch {}
  }, [adminKey]);

  useEffect(() => {
    if (isOpen && isAuthenticated) {
      void fetchClients();
      const interval = window.setInterval(() => {
        void fetchClients();
      }, 4000);
      return () => window.clearInterval(interval);
    }
  }, [isOpen, isAuthenticated, fetchClients]);

  const keyInputRef = useRef<HTMLInputElement>(null);
  const unlockingRef = useRef(false);
  const [unlocking, setUnlocking] = useState(false);

  const handleLogin = async (e?: Event) => {
    if (e) e.preventDefault();
    if (unlockingRef.current) return;
    setAuthError("");
    const rawVal = keyInputRef.current?.value ?? keyInput;
    const key = String(rawVal || "").trim();
    if (!key) {
      setAuthError("enter your secret key");
      return;
    }

    unlockingRef.current = true;
    setUnlocking(true);
    try {
      const res = await fetch("/api/admin/verify", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "x-admin-key": key,
        },
        body: JSON.stringify({ adminSecret: key }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        const nextUser = data.username || "bacon";
        try {
          localStorage.setItem("sunshine_admin_key", key);
          localStorage.setItem("sunshine_admin_username", nextUser);
          sessionStorage.setItem("sunshine_admin_key", key);
        } catch {}
        setAdminKey(key);
        setAdminUsername(nextUser);
        setIsAuthenticated(true);
        setKeyInput("");
        toast("success", "admin unlocked");
      } else {
        setAuthError(
          (typeof data?.error === "string" && data.error.toLowerCase()) ||
            (res.status === 429 ? "too many attempts — wait a moment" : "invalid secret key")
        );
      }
    } catch {
      setAuthError("failed to reach server");
    } finally {
      unlockingRef.current = false;
      setUnlocking(false);
    }
  };

  const triggerRemote = async (
    action: string,
    data: Record<string, unknown>,
    overrideTarget?: string
  ) => {
    if (!adminKey) return;
    const effectiveTarget = overrideTarget ?? target;
    try {
      const res = await fetch("/api/admin/trigger", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-key": adminKey,
        },
        body: JSON.stringify({
          target: effectiveTarget,
          action,
          data,
          adminClientId: sessionStorage.getItem("sunshine_client_id") || null,
        }),
      });
      const resData = await res.json();
      if (resData.success) {
        toast("success", `sent ${action} to ${resData.count} user(s)`);
      } else {
        toast("error", resData.error || "failed to trigger");
      }
    } catch {
      toast("error", "network error");
    }
  };

  const handleKillswitch = async () => {
    clearChaosEffects();
    await triggerRemote("clear", {}, "all");
  };

  const handlePlayLocal = (sound: SoundItem) => {
    playAudioUrl(sound.url, sfxVolume);
  };

  const handleFireRemote = (sound: SoundItem) => {
    void triggerRemote("sfx", { url: sound.url, sound: sound.id, volume: sfxVolume });
  };

  const handleDeleteSound = (id: string) => {
    setSounds((prev) => prev.filter((s) => s.id !== id));
    toast("success", "sound removed");
  };

  const handleResetPresets = () => {
    setSounds(DEFAULT_PRESET_SOUNDS);
    toast("success", "default sounds restored");
  };

  const runMyinstantsSearch = useCallback(
    async (rawQuery: string) => {
      const query = rawQuery.trim();
      setMiLoading(true);
      setMiSearchedOnce(true);
      try {
        const res = await fetch(
          `/api/admin/myinstants-search?query=${encodeURIComponent(query)}`,
          {
            headers: adminKey ? { "x-admin-key": adminKey } : {},
          }
        );
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data?.results)) {
            setMiResults(data.results);
            return;
          }
        }
        toast("error", "failed to search myinstants");
      } catch {
        toast("error", "failed to search myinstants");
      } finally {
        setMiLoading(false);
      }
    },
    [adminKey]
  );

  // Auto-load popular MyInstants sounds when the MyInstants add box is opened
  useEffect(() => {
    if (isOpen && isAuthenticated && isAddOpen && addMode === "myinstants" && !miSearchedOnce) {
      void runMyinstantsSearch("");
    }
  }, [isOpen, isAuthenticated, isAddOpen, addMode, miSearchedOnce, runMyinstantsSearch]);

  const handleSearchMyinstants = async (e?: Event) => {
    if (e) e.preventDefault();
    await runMyinstantsSearch(miQuery);
  };

  const handleAddFromMyinstants = async (item: { name: string; url: string; rawUrl?: string }) => {
    const customTitle = (miCustomName.trim() || item.name).toLowerCase();
    let finalUrl = item.url;
    const itemKey = item.rawUrl || item.url;
    setMiAddingUrl(itemKey);

    // Cache locally via resolve-sound if available
    if (item.rawUrl) {
      try {
        const res = await fetch("/api/admin/resolve-sound", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(adminKey ? { "x-admin-key": adminKey } : {}),
          },
          body: JSON.stringify({ url: item.rawUrl }),
        });
        const ct = res.headers.get("content-type") || "";
        if (ct.includes("application/json")) {
          const data = await res.json();
          if (data.url) finalUrl = data.url;
        }
      } catch {}
    }

    const newSound: SoundItem = {
      id: "mi_" + Date.now() + "_" + Math.random().toString(36).substring(2, 6),
      name: customTitle,
      url: finalUrl,
      source: "myinstants",
    };
    setSounds((prev) => [newSound, ...prev]);
    setMiCustomName("");
    setMiAddingUrl(null);
    toast("success", `added "${newSound.name}" to soundboard`);
  };

  const handleFileChange = (e: Event) => {
    const input = e.target as HTMLInputElement;
    if (input.files && input.files[0]) {
      const file = input.files[0];
      setUploadFile(file);
      const cleanName = file.name.replace(/\.[^/.]+$/, "").replace(/[_-]/g, " ").toLowerCase();
      if (!uploadName) {
        setUploadName(cleanName);
      }
    }
  };

  const handleUploadSubmit = (e: Event) => {
    e.preventDefault();
    if (!uploadFile || !adminKey) return;
    setUploading(true);

    const reader = new FileReader();
    reader.onload = async () => {
      const base64Data = reader.result as string;
      const customTitle = (uploadName.trim() || uploadFile.name.replace(/\.[^/.]+$/, "")).toLowerCase();

      try {
        const res = await fetch("/api/admin/upload-sound", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-admin-key": adminKey,
          },
          body: JSON.stringify({
            name: customTitle,
            filename: uploadFile.name,
            data: base64Data,
          }),
        });

        const ct = res.headers.get("content-type") || "";
        if (res.ok && ct.includes("application/json")) {
          const data = await res.json();
          if (data.success && data.url) {
            const newSound: SoundItem = {
              id: "up_" + Date.now(),
              name: customTitle,
              url: data.url,
              source: "upload",
            };
            setSounds((prev) => [newSound, ...prev]);
            toast("success", `uploaded "${newSound.name}"`);
            setUploadFile(null);
            setUploadName("");
            if (fileInputRef.current) fileInputRef.current.value = "";
            setIsAddOpen(false);
            setUploading(false);
            return;
          }
        }
      } catch {}

      // Automatic client-side DataURL fallback only for compact sounds (<500KB) so localStorage doesn't overflow
      if (base64Data.length > 500_000) {
        toast("error", "server upload failed and file is too large (>350kb) for local cache");
        setUploading(false);
        return;
      }
      const fallbackSound: SoundItem = {
        id: "up_" + Date.now(),
        name: customTitle,
        url: base64Data,
        source: "upload",
      };
      setSounds((prev) => [fallbackSound, ...prev]);
      toast("success", `added "${fallbackSound.name}"`);
      setUploadFile(null);
      setUploadName("");
      if (fileInputRef.current) fileInputRef.current.value = "";
      setIsAddOpen(false);
      setUploading(false);
    };
    reader.readAsDataURL(uploadFile);
  };

  const handleUrlSubmit = async (e: Event) => {
    e.preventDefault();
    const raw = customUrl.trim();
    if (!raw || !adminKey) return;
    setResolvingUrl(true);

    const displayName = (customUrlName.trim() || "custom sound").toLowerCase();
    let finalUrl = normalizeSoundUrl(raw);

    try {
      const res = await fetch("/api/admin/resolve-sound", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-key": adminKey,
        },
        body: JSON.stringify({ url: raw }),
      });
      const ct = res.headers.get("content-type") || "";
      if (res.ok && ct.includes("application/json")) {
        const data = await res.json();
        if (data.url) finalUrl = data.url;
      }
    } catch {}

    const newSound: SoundItem = {
      id: "url_" + Date.now(),
      name: displayName,
      url: finalUrl,
      source: raw.includes("myinstants.com") ? "myinstants" : "custom",
    };

    setSounds((prev) => [newSound, ...prev]);
    toast("success", `added "${newSound.name}"`);
    setCustomUrl("");
    setCustomUrlName("");
    setIsAddOpen(false);
    setResolvingUrl(false);
  };

  const handleGiveCoins = async (e?: Event) => {
    if (e) e.preventDefault();
    if (!adminKey || grantingCoins) return;
    const parsedAmount = parseCoinAmountInput(coinAmount);
    if (parsedAmount < 1) {
      toast("error", "enter a valid coin amount (e.g. 50000, 10m, 1t)");
      return;
    }
    setGrantingCoins(true);
    try {
      const res = await fetch("/api/admin/give-coins", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-key": adminKey,
        },
        body: JSON.stringify({
          target,
          username: coinUsernameOverride.trim().replace(/^@/, ""),
          amount: parsedAmount,
          reason: coinReason.trim() || "admin treasury gift",
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        toast("error", data?.error || "failed to grant cookie coins");
        return;
      }
      const deliveryNote = data.queued
        ? "queued for next login"
        : `delivered to ${data.delivered} session(s)`;
      toast(
        "success",
        `granted +${formatCookieCoins(parsedAmount)} coins to ${data.targetLabel} (${deliveryNote})`,
      );
      setCoinUsernameOverride("");
    } catch {
      toast("error", "network error granting coins");
    } finally {
      setGrantingCoins(false);
    }
  };

  if (!isOpen) return null;

  const filteredSounds = sounds.filter((s) =>
    s.name.toLowerCase().includes(soundFilter.toLowerCase()),
  );

  const selectedTargetLabel =
    target === "all"
      ? `everyone (${clients.length} online)`
      : target === "all+blockability"
      ? `everyone (${clients.length} online) + blockability sites`
      : target === "blockability"
      ? "blockability sites only"
      : (() => {
          const found = clients.find((c) => c.id === target);
          return found ? `${found.username} (${found.game || found.page})` : target;
        })();

  const tabs = [
    { id: "soundboard" as const, icon: "fa-volume-high", label: "soundboard" },
    { id: "tts" as const, icon: "fa-microphone-lines", label: "voice of god" },
    { id: "pranks" as const, icon: "fa-masks-theater", label: "visual trolls" },
    { id: "ai-puppet" as const, icon: "fa-robot", label: "ai puppet" },
    { id: "blockability" as const, icon: "fa-bolt", label: "blockability" },
    { id: "coins" as const, icon: "fa-coins", label: "cookie coins" },
    { id: "pricing" as const, icon: "fa-tags", label: "pricing & shop" },
    { id: "tools" as const, icon: "fa-sliders", label: "server & tools" },
    { id: "users" as const, icon: "fa-users", label: `users (${clients.length})` },
    { id: "staff" as const, icon: "fa-shield-halved", label: "staff & mods" },
    { id: "oxium" as const, icon: "fa-cubes", label: "oxium network" },
    { id: "links" as const, icon: "fa-link", label: "link generator" },
    { id: "stream" as const, icon: "fa-clapperboard", label: "stream (tako)" },
  ];

  return (
    <>
      <div class="admin-backdrop" onClick={() => setIsOpen(false)} />

      {!isAuthenticated ? (
        <div class="admin-auth-popup" onClick={(e) => e.stopPropagation()}>
          <h2>admin authentication</h2>
          <p>enter your master secret key to unlock the admin panel.</p>
          <form onSubmit={handleLogin} class="input-container">
            <input
              ref={keyInputRef}
              type="password"
              class="admin-input"
              placeholder="secret key"
              value={keyInput}
              onInput={(e) => setKeyInput((e.target as HTMLInputElement).value)}
              onChange={(e) => setKeyInput((e.target as HTMLInputElement).value)}
              style={{ marginBottom: "10px" }}
              autoFocus
            />
            {authError && (
              <p style={{ color: "var(--toast-danger-text)", marginBottom: "10px" }}>
                {authError}
              </p>
            )}
            <button
              type="submit"
              class="auth-action-btn"
              disabled={unlocking}
              onClick={(e) => void handleLogin(e)}
            >
              {unlocking ? "unlocking..." : "unlock"}
            </button>
          </form>
          <button class="admin-close-btn" onClick={() => setIsOpen(false)}>
            <i class="fa-solid fa-xmark" />
          </button>
        </div>
      ) : (
        <div class="admin-menu" onClick={(e) => e.stopPropagation()}>
          <h2>admin</h2>

          <div class="admin-container">
            {/* Left Sidebar Tabs (Identical to SettingsMenu) */}
            <div class="admin-tabs">
              {tabs.map((t) => (
                <button
                  key={t.id}
                  class={`tab-button${activeTab === t.id ? " active" : ""}`}
                  onClick={() => setActiveTab(t.id)}
                >
                  <i class={`fa-solid ${t.icon}`} />{" "}
                  {t.label}
                </button>
              ))}

              <div style={{ marginTop: "auto", display: "flex", flexDirection: "column", gap: "8px" }}>
                <button class="admin-btn-danger" onClick={handleKillswitch} style={{ width: "100%" }}>
                  <i class="fa-solid fa-rotate-left" /> reset effects
                </button>
                <button
                  type="button"
                  class="admin-btn-secondary"
                  style={{ width: "100%" }}
                  onClick={() => {
                    try {
                      localStorage.removeItem("sunshine_admin_key");
                      localStorage.removeItem("sunshine_admin_username");
                      sessionStorage.removeItem("sunshine_admin_key");
                    } catch {}
                    setAdminKey("");
                    setIsAuthenticated(false);
                    toast("success", "admin locked");
                  }}
                >
                  <i class="fa-solid fa-lock" /> lock admin
                </button>
                <div class="settings-bottom">
                  {adminUsername} • {clients.length} online
                </div>
              </div>
            </div>

            {/* Right Content Area */}
            <div class="admin-content-wrapper">
              {/* Target Selector Item */}
              <div class="admin-section" style={{ paddingBottom: "6px" }}>
                <label>target user</label>
                <p>choose who receives your sound effects and visual trolls.</p>
                <div class="admin-selector">
                  <div
                    class="admin-selected"
                    onClick={() => setTargetDropdownOpen((prev) => !prev)}
                  >
                    <span>{selectedTargetLabel}</span>
                    <i class="fa-solid fa-chevron-down" style={{ fontSize: "11px", color: "var(--color-icon-muted)" }} />
                  </div>
                  {targetDropdownOpen && (
                    <div class="admin-options">
                      <div
                        onClick={() => {
                          setTarget("all");
                          setTargetDropdownOpen(false);
                        }}
                      >
                        everyone ({clients.length} online)
                      </div>
                      <div
                        onClick={() => {
                          setTarget("all+blockability");
                          setTargetDropdownOpen(false);
                        }}
                      >
                        everyone + blockability sites
                      </div>
                      <div
                        onClick={() => {
                          setTarget("blockability");
                          setTargetDropdownOpen(false);
                        }}
                      >
                        blockability sites only
                      </div>
                      {clients.map((c) => (
                        <div
                          key={c.id}
                          onClick={() => {
                            setTarget(c.id);
                            setTargetDropdownOpen(false);
                          }}
                        >
                          {c.username} ({c.ip}) — {c.game || c.page}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* TAB 1: SOUNDBOARD */}
              {activeTab === "soundboard" && (
                <div class="admin-section">
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "6px" }}>
                    <div>
                      <label>soundboard</label>
                      <p style={{ marginBottom: "6px" }}>play custom sounds or myinstants clips through target speakers.</p>
                    </div>
                    <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                      <button
                        type="button"
                        class="admin-btn-secondary"
                        title="Play a random sound from your soundboard on target"
                        onClick={() => {
                          if (sounds.length === 0) return;
                          const pick = sounds[Math.floor(Math.random() * sounds.length)];
                          if (pick) handleFireRemote(pick);
                        }}
                      >
                        <i class="fa-solid fa-shuffle" /> random
                      </button>
                      <button
                        type="button"
                        class="admin-btn-secondary"
                        title="Stop all effects and speech on target"
                        onClick={handleKillswitch}
                      >
                        <i class="fa-solid fa-volume-xmark" /> stop
                      </button>
                      <button
                        class={isAddOpen ? "admin-btn-primary" : "admin-btn-secondary"}
                        onClick={() => setIsAddOpen((prev) => !prev)}
                      >
                        <i class={`fa-solid ${isAddOpen ? "fa-xmark" : "fa-plus"}`} />{" "}
                        {isAddOpen ? "close" : "add sound"}
                      </button>
                    </div>
                  </div>

                  {/* Add Custom Sound Box */}
                  {isAddOpen && (
                    <div class="admin-add-box">
                      <div class="admin-subtabs">
                        <button
                          type="button"
                          class={`admin-subtab${addMode === "myinstants" ? " active" : ""}`}
                          onClick={() => setAddMode("myinstants")}
                        >
                          <i class="fa-solid fa-magnifying-glass" /> myinstants
                        </button>
                        <button
                          type="button"
                          class={`admin-subtab${addMode === "upload" ? " active" : ""}`}
                          onClick={() => setAddMode("upload")}
                        >
                          <i class="fa-solid fa-upload" /> upload mp3
                        </button>
                        <button
                          type="button"
                          class={`admin-subtab${addMode === "url" ? " active" : ""}`}
                          onClick={() => setAddMode("url")}
                        >
                          <i class="fa-solid fa-link" /> sound url
                        </button>
                      </div>

                      {addMode === "myinstants" && (
                        <div>
                          <form class="admin-toolbar-row" onSubmit={handleSearchMyinstants} style={{ marginBottom: "8px" }}>
                            <input
                              type="text"
                              class="admin-input"
                              placeholder="search myinstants (e.g. vine boom, fart, airhorn, goofy)..."
                              value={miQuery}
                              onInput={(e) => setMiQuery((e.target as HTMLInputElement).value)}
                            />
                            <button type="submit" class="admin-btn-primary" disabled={miLoading} style={{ flexShrink: 0 }}>
                              <i class="fa-solid fa-magnifying-glass" /> {miLoading ? "searching..." : "search"}
                            </button>
                          </form>
                          <input
                            type="text"
                            class="admin-input"
                            placeholder="optional custom name before clicking add..."
                            value={miCustomName}
                            onInput={(e) => setMiCustomName((e.target as HTMLInputElement).value)}
                          />
                          {miLoading ? (
                            <div style={{ fontSize: "12px", color: "var(--color-sublabel)", marginTop: "10px", textAlign: "center" }}>
                              searching myinstants...
                            </div>
                          ) : miResults.length > 0 ? (
                            <div class="admin-search-results">
                              {miResults.map((item, idx) => {
                                const isAddingThis = miAddingUrl === (item.rawUrl || item.url);
                                return (
                                  <div key={idx} class="admin-search-row">
                                    <span class="admin-search-name" title={item.name}>{item.name.toLowerCase()}</span>
                                    <div style={{ display: "flex", gap: "6px", flexShrink: 0 }}>
                                      <button
                                        type="button"
                                        class="admin-btn-secondary"
                                        style={{ padding: "5px 9px", fontSize: "11.5px" }}
                                        onClick={() => playAudioUrl(item.url, sfxVolume)}
                                      >
                                        test
                                      </button>
                                      <button
                                        type="button"
                                        class="admin-btn-secondary"
                                        style={{ padding: "5px 9px", fontSize: "11.5px" }}
                                        onClick={() =>
                                          void triggerRemote("sfx", {
                                            url: item.url,
                                            sound: item.name,
                                            volume: sfxVolume,
                                          })
                                        }
                                      >
                                        play
                                      </button>
                                      <button
                                        type="button"
                                        class="admin-btn-primary"
                                        style={{ padding: "5px 10px", fontSize: "11.5px" }}
                                        disabled={isAddingThis}
                                        onClick={() => handleAddFromMyinstants(item)}
                                      >
                                        {isAddingThis ? "..." : "add"}
                                      </button>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          ) : (
                            miSearchedOnce && (
                              <div style={{ fontSize: "12px", color: "var(--color-sublabel)", marginTop: "10px", textAlign: "center" }}>
                                no myinstants sounds found for "{miQuery}"
                              </div>
                            )
                          )}
                        </div>
                      )}

                      {addMode === "upload" && (
                        <form onSubmit={handleUploadSubmit} style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                          <input
                            type="file"
                            ref={fileInputRef}
                            accept="audio/*,.mp3,.wav,.ogg,.m4a"
                            onChange={handleFileChange}
                            class="admin-input"
                          />
                          <input
                            type="text"
                            class="admin-input"
                            placeholder="custom sound name..."
                            value={uploadName}
                            onInput={(e) => setUploadName((e.target as HTMLInputElement).value)}
                            required
                          />
                          <button type="submit" class="admin-btn-primary" disabled={!uploadFile || uploading}>
                            <i class="fa-solid fa-upload" /> {uploading ? "uploading..." : "save to soundboard"}
                          </button>
                        </form>
                      )}

                      {addMode === "url" && (
                        <form onSubmit={handleUrlSubmit} style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                          <input
                            type="url"
                            class="admin-input"
                            placeholder="paste mp3 link or myinstants page url..."
                            value={customUrl}
                            onInput={(e) => setCustomUrl((e.target as HTMLInputElement).value)}
                            required
                          />
                          <input
                            type="text"
                            class="admin-input"
                            placeholder="custom sound name..."
                            value={customUrlName}
                            onInput={(e) => setCustomUrlName((e.target as HTMLInputElement).value)}
                            required
                          />
                          <button type="submit" class="admin-btn-primary" disabled={!customUrl.trim() || resolvingUrl}>
                            <i class="fa-solid fa-plus" /> {resolvingUrl ? "adding..." : "add to soundboard"}
                          </button>
                        </form>
                      )}
                    </div>
                  )}

                  {/* Search & Volume Toolbar */}
                  <div class="admin-toolbar-row">
                    <input
                      type="text"
                      class="admin-input"
                      placeholder="filter sounds..."
                      value={soundFilter}
                      onInput={(e) => setSoundFilter((e.target as HTMLInputElement).value)}
                    />
                    <div style={{ display: "flex", alignItems: "center", gap: "6px", minWidth: "120px" }}>
                      <i class="fa-solid fa-volume-low" style={{ color: "var(--color-icon-dim)", fontSize: "12px" }} />
                      <input
                        type="range"
                        class="admin-range"
                        min="0.1"
                        max="1.0"
                        step="0.05"
                        value={sfxVolume}
                        onInput={(e) => setSfxVolume(parseFloat((e.target as HTMLInputElement).value))}
                      />
                    </div>
                    <button
                      type="button"
                      class="admin-btn-secondary"
                      title="restore default sounds"
                      onClick={handleResetPresets}
                      style={{ flexShrink: 0, padding: "8px 10px" }}
                    >
                      <i class="fa-solid fa-rotate" />
                    </button>
                  </div>

                  {/* Soundboard Grid */}
                  <div class="admin-list-grid">
                    {filteredSounds.map((sound) => (
                      <div key={sound.id} class="admin-item-card">
                        <div class="admin-item-top">
                          <div style={{ overflow: "hidden" }}>
                            <div class="admin-item-title" title={sound.name}>
                              {sound.name}
                            </div>
                            <div class="admin-item-sub">{sound.source}</div>
                          </div>
                          <button
                            class="admin-icon-btn"
                            title="remove sound"
                            onClick={() => handleDeleteSound(sound.id)}
                          >
                            <i class="fa-solid fa-trash-can" />
                          </button>
                        </div>
                        <div class="admin-item-actions">
                          <button
                            type="button"
                            class="admin-btn-secondary"
                            onClick={() => handlePlayLocal(sound)}
                          >
                            <i class="fa-solid fa-headphones" /> test
                          </button>
                          <button
                            type="button"
                            class="admin-btn-primary"
                            onClick={() => handleFireRemote(sound)}
                          >
                            <i class="fa-solid fa-play" /> play
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* TAB 2: VOICE OF GOD (TTS) */}
              {activeTab === "tts" && (
                <div class="admin-section">
                  <label>voice of god (tts)</label>
                  <p>speak a custom message aloud through the target user's speakers.</p>

                  <textarea
                    class="admin-textarea"
                    value={ttsText}
                    onInput={(e) => setTtsText((e.target as HTMLTextAreaElement).value)}
                    placeholder="type message to speak..."
                    style={{ marginBottom: "10px" }}
                  />

                  <div class="admin-chips">
                    {TTS_PRESETS.map((preset, idx) => (
                      <button
                        key={idx}
                        type="button"
                        class="admin-chip"
                        onClick={() => setTtsText(preset)}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>

                  <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginBottom: "10px", alignItems: "center" }}>
                    <span style={{ fontSize: "11px", color: "var(--color-sublabel)" }}>voice style:</span>
                    {[
                      { label: "normal", pitch: 1.0, rate: 1.0 },
                      { label: "deep demon", pitch: 0.4, rate: 0.75 },
                      { label: "chipmunk", pitch: 1.8, rate: 1.35 },
                      { label: "robot", pitch: 0.8, rate: 0.9 },
                      { label: "hyped", pitch: 1.3, rate: 1.45 },
                    ].map((v) => (
                      <button
                        key={v.label}
                        type="button"
                        class={ttsPitch === v.pitch && ttsRate === v.rate ? "admin-btn-primary" : "admin-btn-secondary"}
                        style={{ padding: "4px 9px", fontSize: "11px" }}
                        onClick={() => {
                          setTtsPitch(v.pitch);
                          setTtsRate(v.rate);
                        }}
                      >
                        {v.label}
                      </button>
                    ))}
                    <span style={{ fontSize: "11px", color: "var(--color-sublabel)", marginLeft: "auto" }}>repeat:</span>
                    {[1, 2, 3].map((r) => (
                      <button
                        key={r}
                        type="button"
                        class={ttsRepeat === r ? "admin-btn-primary" : "admin-btn-secondary"}
                        style={{ padding: "4px 8px", fontSize: "11px" }}
                        onClick={() => setTtsRepeat(r)}
                      >
                        {r}x
                      </button>
                    ))}
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "14px", marginBottom: "14px" }}>
                    <div>
                      <p style={{ marginBottom: "4px" }}>pitch ({ttsPitch.toFixed(1)}x)</p>
                      <input
                        type="range"
                        class="admin-range"
                        min="0.4"
                        max="1.8"
                        step="0.1"
                        value={ttsPitch}
                        onInput={(e) => setTtsPitch(parseFloat((e.target as HTMLInputElement).value))}
                      />
                    </div>
                    <div>
                      <p style={{ marginBottom: "4px" }}>speed ({ttsRate.toFixed(1)}x)</p>
                      <input
                        type="range"
                        class="admin-range"
                        min="0.5"
                        max="1.6"
                        step="0.1"
                        value={ttsRate}
                        onInput={(e) => setTtsRate(parseFloat((e.target as HTMLInputElement).value))}
                      />
                    </div>
                  </div>

                  <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                    <button
                      type="button"
                      class="admin-btn-secondary"
                      style={{ flex: 1 }}
                      onClick={() => {
                        if ("speechSynthesis" in window) {
                          window.speechSynthesis.cancel();
                          const utt = new SpeechSynthesisUtterance(ttsText);
                          utt.pitch = ttsPitch;
                          utt.rate = ttsRate;
                          window.speechSynthesis.speak(utt);
                        }
                      }}
                    >
                      <i class="fa-solid fa-headphones" /> test local
                    </button>
                    <button
                      type="button"
                      class="admin-btn-secondary"
                      onClick={() => {
                        if ("speechSynthesis" in window) window.speechSynthesis.cancel();
                        handleKillswitch();
                      }}
                    >
                      <i class="fa-solid fa-stop" /> stop
                    </button>
                    <button
                      type="button"
                      class="admin-btn-primary"
                      style={{ flex: 1.5 }}
                      onClick={() => {
                        const repeated = Array.from({ length: ttsRepeat }, () => ttsText.trim()).filter(Boolean).join(". ");
                        if (!repeated) return;
                        void triggerRemote("tts", { text: repeated, pitch: ttsPitch, rate: ttsRate });
                      }}
                    >
                      <i class="fa-solid fa-microphone-lines" /> speak on target ({ttsRepeat}x)
                    </button>
                  </div>
                </div>
              )}

              {/* TAB 3: VISUAL TROLLS */}
              {activeTab === "pranks" && (() => {
                const q = trollQuery.trim().toLowerCase();
                const filteredTrolls = ADMIN_VISUAL_TROLLS.filter((p) => {
                  if (trollCategory === "exclusives" && !p.exclusive) return false;
                  if (trollCategory !== "all" && trollCategory !== "exclusives" && p.category !== trollCategory) {
                    return false;
                  }
                  if (q && !p.title.toLowerCase().includes(q) && !p.desc.toLowerCase().includes(q)) {
                    return false;
                  }
                  return true;
                });
                const fireRandomTroll = () => {
                  const pool = filteredTrolls.length > 0 ? filteredTrolls : ADMIN_VISUAL_TROLLS;
                  const pick = pool[Math.floor(Math.random() * pool.length)];
                  if (pick) triggerRemote("effect", { effect: pick.id, duration: Math.round(7000 * trollDurationMult), from: adminUsername });
                };
                const fireMegaCombo = () => {
                  const pool = [...(filteredTrolls.length >= 3 ? filteredTrolls : ADMIN_VISUAL_TROLLS)];
                  for (let i = 0; i < 3 && pool.length > 0; i++) {
                    const idx = Math.floor(Math.random() * pool.length);
                    const [pick] = pool.splice(idx, 1);
                    if (pick) {
                      window.setTimeout(() => {
                        void triggerRemote("effect", { effect: pick.id, duration: Math.round(7000 * trollDurationMult), from: adminUsername });
                      }, i * 350);
                    }
                  }
                };
                return (
                  <div class="admin-section">
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap", marginBottom: "6px" }}>
                      <div>
                        <label>visual trolls ({filteredTrolls.length})</label>
                        <p style={{ marginBottom: "4px" }}>trigger visual effects and admin-exclusive pranks on the target user.</p>
                      </div>
                      <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                        <button
                          type="button"
                          class="admin-btn-secondary"
                          onClick={fireRandomTroll}
                          title="Trigger a random visual troll from the current list"
                        >
                          <i class="fa-solid fa-dice" /> roulette
                        </button>
                        <button
                          type="button"
                          class="admin-btn-primary"
                          onClick={fireMegaCombo}
                          title="Trigger 3 random visual trolls at once"
                        >
                          <i class="fa-solid fa-burst" /> 3x combo
                        </button>
                        <button
                          type="button"
                          class="admin-btn-danger"
                          onClick={handleKillswitch}
                          title="Clear all active visual trolls"
                        >
                          <i class="fa-solid fa-broom" /> clear
                        </button>
                      </div>
                    </div>

                    <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap", marginBottom: "8px" }}>
                      <span style={{ fontSize: "11px", color: "var(--color-sublabel)" }}>duration scale:</span>
                      {[0.5, 1, 2, 3].map((m) => (
                        <button
                          key={m}
                          type="button"
                          class={trollDurationMult === m ? "admin-btn-primary" : "admin-btn-secondary"}
                          style={{ padding: "3px 9px", fontSize: "11px" }}
                          onClick={() => setTrollDurationMult(m)}
                        >
                          {m}x
                        </button>
                      ))}
                    </div>

                    <div class="admin-subtabs" style={{ marginBottom: "8px" }}>
                      {(
                        [
                          { id: "all", label: `all (${ADMIN_VISUAL_TROLLS.length})` },
                          { id: "exclusives", label: `exclusives (${ADMIN_VISUAL_TROLLS.filter((t) => t.exclusive).length})` },
                          { id: "screen", label: "screen & filters" },
                          { id: "alerts", label: "fake os & alerts" },
                          { id: "physics", label: "physics & chaos" },
                          { id: "classic", label: "classic" },
                        ] as const
                      ).map((cat) => (
                        <button
                          key={cat.id}
                          type="button"
                          class={`admin-subtab${trollCategory === cat.id ? " active" : ""}`}
                          onClick={() => setTrollCategory(cat.id)}
                        >
                          {cat.label}
                        </button>
                      ))}
                    </div>

                    <input
                      type="text"
                      class="admin-input"
                      style={{ marginBottom: "10px" }}
                      placeholder="search visual trolls (cracked, bsod, bugs, update, captcha...)"
                      value={trollQuery}
                      onInput={(e) => setTrollQuery((e.target as HTMLInputElement).value)}
                    />

                    <div class="admin-list-grid">
                      {filteredTrolls.map((prank) => (
                        <div key={prank.id} class="admin-item-card">
                          <div>
                            <div class="admin-item-title" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" }}>
                              <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                                <i class={`fa-solid ${prank.icon}`} style={{ marginRight: "6px", color: "var(--color-icon-muted)" }} />
                                {prank.title}
                              </span>
                              {prank.exclusive && (
                                <span
                                  style={{
                                    fontSize: "9.5px",
                                    textTransform: "uppercase",
                                    letterSpacing: "0.04em",
                                    padding: "1px 6px",
                                    borderRadius: "999px",
                                    background: "rgba(251, 191, 36, 0.16)",
                                    border: "1px solid rgba(251, 191, 36, 0.42)",
                                    color: "#fde68a",
                                    flexShrink: 0,
                                  }}
                                >
                                  admin
                                </span>
                              )}
                            </div>
                            <div class="admin-item-sub" style={{ marginTop: "3px" }}>
                              {prank.desc}
                            </div>
                          </div>
                          <button
                            type="button"
                            class="admin-btn-primary"
                            onClick={() => triggerRemote("effect", { effect: prank.id, duration: Math.round(7000 * trollDurationMult), from: adminUsername })}
                          >
                            <i class="fa-solid fa-bolt" /> trigger
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })()}

              {/* TAB 4: LIVE USERS */}
              {activeTab === "users" && (() => {
                const uq = userFilterQuery.trim().toLowerCase();
                const visibleClients = uq
                  ? clients.filter(
                      (c) =>
                        (c.username || "").toLowerCase().includes(uq) ||
                        (c.ip || "").toLowerCase().includes(uq) ||
                        (c.game || c.page || "").toLowerCase().includes(uq),
                    )
                  : clients;
                return (
                  <div class="admin-section">
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap", marginBottom: "6px" }}>
                      <div>
                        <label>online users ({clients.length})</label>
                        <p style={{ marginBottom: 0 }}>active sessions currently connected to the live stream.</p>
                      </div>
                      <button type="button" class="admin-btn-secondary" onClick={() => void fetchClients()}>
                        <i class="fa-solid fa-rotate" /> refresh
                      </button>
                    </div>

                    <input
                      type="text"
                      class="admin-input"
                      style={{ marginBottom: "10px" }}
                      placeholder="filter by username, game, or ip..."
                      value={userFilterQuery}
                      onInput={(e) => setUserFilterQuery((e.target as HTMLInputElement).value)}
                    />

                    {visibleClients.length === 0 ? (
                      <p>no matching users connected.</p>
                    ) : (
                      visibleClients.map((c) => (
                        <div key={c.id} class="admin-user-row" style={{ flexWrap: "wrap", gap: "8px" }}>
                          <div class="admin-user-info">
                            <div class="admin-user-name">
                              <span class="admin-online-dot" />
                              <span>{c.username}</span>
                            </div>
                            <div class="admin-user-meta">
                              {c.ip} • {c.game || c.page}
                            </div>
                          </div>
                          <div style={{ display: "flex", gap: "5px", flexWrap: "wrap" }}>
                            <button
                              type="button"
                              class={target === c.id ? "admin-btn-primary" : "admin-btn-secondary"}
                              style={{ padding: "5px 9px", fontSize: "11px" }}
                              onClick={() => {
                                setTarget(c.id);
                                toast("success", `targeted ${c.username}`);
                              }}
                            >
                              {target === c.id ? "selected" : "target"}
                            </button>
                            <button
                              type="button"
                              class="admin-btn-secondary"
                              style={{ padding: "5px 9px", fontSize: "11px" }}
                              title="Play vine boom on this user"
                              onClick={() => {
                                fetch("/api/admin/trigger", {
                                  method: "POST",
                                  headers: { "Content-Type": "application/json", "x-admin-key": adminKey },
                                  body: JSON.stringify({
                                    target: c.id,
                                    action: "sfx",
                                    data: { url: "/assets/sounds/vine-boom.mp3", sound: "vine-boom", volume: 1.0 },
                                  }),
                                })
                                  .then(() => toast("success", `pinged ${c.username}`))
                                  .catch(() => {});
                              }}
                            >
                              <i class="fa-solid fa-bell" />
                            </button>
                            {c.username && c.username.toLowerCase() !== "anonymous" && (
                              <button
                                type="button"
                                class="admin-btn-secondary"
                                style={{ padding: "5px 9px", fontSize: "11px" }}
                                title="Inspect user account in server & tools"
                                onClick={() => {
                                  setInspectUsername(c.username);
                                  setActiveTab("tools");
                                }}
                              >
                                <i class="fa-solid fa-magnifying-glass" /> inspect
                              </button>
                            )}
                            <button
                              type="button"
                              class="admin-btn-secondary"
                              style={{ padding: "5px 9px", fontSize: "11px" }}
                              title="Force reload this user's tab"
                              onClick={() => {
                                fetch("/api/admin/announce", {
                                  method: "POST",
                                  headers: { "Content-Type": "application/json", "x-admin-key": adminKey },
                                  body: JSON.stringify({ action: "reload", target: c.id }),
                                })
                                  .then(() => toast("success", `reloaded ${c.username}`))
                                  .catch(() => {});
                              }}
                            >
                              <i class="fa-solid fa-arrows-rotate" />
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                );
              })()}

              {/* TAB 4: COOKIE COINS TREASURY */}
              {activeTab === "coins" && (
                <div class="admin-section">
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap", marginBottom: "8px" }}>
                    <div>
                      <label>server cookie coins</label>
                      <p style={{ marginBottom: "0" }}>
                        grant cookie coins directly from the server treasury (unlimited balance).
                      </p>
                    </div>
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "6px",
                        padding: "5px 12px",
                        borderRadius: "999px",
                        background: "rgba(250, 204, 21, 0.14)",
                        border: "1px solid rgba(250, 204, 21, 0.35)",
                        color: "#facc15",
                        fontSize: "11.5px",
                        fontWeight: 600,
                      }}
                    >
                      <i class="fa-solid fa-infinity" /> unlimited server balance
                    </span>
                  </div>

                  <form onSubmit={handleGiveCoins} style={{ display: "flex", flexDirection: "column", gap: "12px", marginTop: "10px" }}>
                    <div>
                      <label style={{ fontSize: "12px", display: "block", marginBottom: "5px" }}>
                        specific @username (optional — leave blank to use target dropdown above)
                      </label>
                      <input
                        type="text"
                        class="admin-input"
                        placeholder={`using: ${selectedTargetLabel} (or type any @username, works offline too)`}
                        value={coinUsernameOverride}
                        onInput={(e) => setCoinUsernameOverride((e.target as HTMLInputElement).value)}
                      />
                    </div>

                    <div>
                      <label style={{ fontSize: "12px", display: "block", marginBottom: "5px" }}>
                        coin amount
                      </label>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginBottom: "8px" }}>
                        {["500", "5k", "50k", "1m", "1t"].map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            class={parseCoinAmountInput(coinAmount) === parseCoinAmountInput(preset) ? "admin-btn-primary" : "admin-btn-secondary"}
                            style={{ padding: "5px 11px", fontSize: "11.5px", borderRadius: "999px" }}
                            onClick={() => setCoinAmount(preset)}
                          >
                            +{preset}
                          </button>
                        ))}
                      </div>
                      <input
                        type="text"
                        class="admin-input"
                        placeholder="custom coin amount (e.g. 50000, 10m, 1t)..."
                        value={coinAmount}
                        onInput={(e) => setCoinAmount((e.target as HTMLInputElement).value)}
                      />
                    </div>

                    <div>
                      <label style={{ fontSize: "12px", display: "block", marginBottom: "5px" }}>
                        note / reason (shown in recipient toast)
                      </label>
                      <input
                        type="text"
                        class="admin-input"
                        maxLength={120}
                        placeholder="admin treasury gift"
                        value={coinReason}
                        onInput={(e) => setCoinReason((e.target as HTMLInputElement).value)}
                      />
                    </div>

                    <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                      <button
                        type="submit"
                        class="admin-btn-primary"
                        disabled={grantingCoins}
                        style={{ padding: "9px 18px", borderRadius: "999px" }}
                      >
                        <i class={`fa-solid ${grantingCoins ? "fa-spinner fa-spin" : "fa-coins"}`} />{" "}
                        {grantingCoins
                          ? "granting..."
                          : `give ${formatCookieCoins(parseCoinAmountInput(coinAmount))} coins to ${
                              coinUsernameOverride.trim()
                                ? `@${coinUsernameOverride.trim().replace(/^@/, "")}`
                                : selectedTargetLabel
                            }`}
                      </button>
                      <button
                        type="button"
                        class="admin-btn-secondary"
                        disabled={grantingCoins}
                        style={{ padding: "9px 14px", borderRadius: "999px" }}
                        onClick={async () => {
                          const amt = Math.max(1, parseCoinAmountInput(coinAmount) || 500);
                          setGrantingCoins(true);
                          try {
                            const res = await fetch("/api/admin/give-coins", {
                              method: "POST",
                              headers: { "Content-Type": "application/json", "x-admin-key": adminKey },
                              body: JSON.stringify({ target: "all", amount: amt, reason: coinReason.trim() || "coin rain!" }),
                            });
                            const data = await res.json().catch(() => null);
                            if (res.ok && data?.success) {
                              toast("success", `rained +${formatCookieCoins(amt)} coins on everyone online!`);
                            } else {
                              toast("error", data?.error || "failed to rain coins");
                            }
                          } catch {
                            toast("error", "network error");
                          } finally {
                            setGrantingCoins(false);
                          }
                        }}
                      >
                        <i class="fa-solid fa-cloud-showers-heavy" /> rain on everyone
                      </button>
                    </div>
                  </form>

                  {/* Quick Perk Grants (Candy Canes, Prank Tokens & Ad-Free Passes) */}
                  <div class="admin-add-box" style={{ marginTop: "14px", display: "flex", flexDirection: "column", gap: "10px" }}>
                    <div style={{ fontSize: "12.5px", fontWeight: 600, color: "var(--text-primary)" }}>
                      <i class="fa-solid fa-gift" /> quick perk grants (to {coinUsernameOverride.trim() ? `@${coinUsernameOverride.trim().replace(/^@/, "")}` : selectedTargetLabel})
                    </div>
                    <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
                      <span style={{ fontSize: "11.5px", color: "#fca5a5" }}>
                        <i class="fa-solid fa-candy-cane" style={{ marginRight: "4px", color: "#f87171" }} />
                        candy canes:
                      </span>
                      {[50, 100, 250, 500, 1000].map((amt) => (
                        <button
                          key={`canes_${amt}`}
                          type="button"
                          class="admin-btn-secondary"
                          disabled={grantingPerk}
                          style={{
                            padding: "4px 10px",
                            fontSize: "11px",
                            borderColor: "rgba(248, 113, 113, 0.45)",
                            color: "#fecaca",
                          }}
                          onClick={async () => {
                            setGrantingPerk(true);
                            try {
                              const res = await fetch("/api/admin/give-candy-canes", {
                                method: "POST",
                                headers: { "Content-Type": "application/json", "x-admin-key": adminKey },
                                body: JSON.stringify({
                                  target: target === "all+blockability" ? "all" : target,
                                  username: coinUsernameOverride.trim().replace(/^@/, ""),
                                  amount: amt,
                                  reason: coinReason.trim() || "holiday admin gift",
                                }),
                              });
                              const data = await res.json().catch(() => null);
                              if (res.ok && data?.success) {
                                toast("success", `granted +${amt} candy canes to ${data.targetLabel}!`);
                              } else {
                                toast("error", data?.error || "failed to grant candy canes");
                              }
                            } catch {
                              toast("error", "network error");
                            } finally {
                              setGrantingPerk(false);
                            }
                          }}
                        >
                          +{amt}
                        </button>
                      ))}
                      <button
                        type="button"
                        class="admin-btn-secondary"
                        disabled={grantingPerk}
                        style={{
                          padding: "4px 10px",
                          fontSize: "11px",
                          borderColor: "rgba(248, 113, 113, 0.5)",
                          background: "rgba(220, 38, 38, 0.2)",
                          color: "#fff1f2",
                        }}
                        onClick={async () => {
                          const amt = Math.max(1, parseCoinAmountInput(coinAmount) || 100);
                          setGrantingPerk(true);
                          try {
                            const res = await fetch("/api/admin/give-candy-canes", {
                              method: "POST",
                              headers: { "Content-Type": "application/json", "x-admin-key": adminKey },
                              body: JSON.stringify({
                                target: "all",
                                amount: amt,
                                reason: coinReason.trim() || "candy cane rain!",
                              }),
                            });
                            const data = await res.json().catch(() => null);
                            if (res.ok && data?.success) {
                              toast("success", `rained +${amt} candy canes on everyone online!`);
                            } else {
                              toast("error", data?.error || "failed to rain candy canes");
                            }
                          } catch {
                            toast("error", "network error");
                          } finally {
                            setGrantingPerk(false);
                          }
                        }}
                      >
                        <i class="fa-solid fa-candy-cane" /> rain on everyone
                      </button>
                    </div>
                    <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
                      <span style={{ fontSize: "11.5px", color: "var(--color-sublabel)" }}>prank tokens:</span>
                      {[1, 3, 5, 10].map((cnt) => (
                        <button
                          key={cnt}
                          type="button"
                          class="admin-btn-secondary"
                          disabled={grantingPerk}
                          style={{ padding: "4px 10px", fontSize: "11px" }}
                          onClick={async () => {
                            setGrantingPerk(true);
                            try {
                              const res = await fetch("/api/admin/grant-perk", {
                                method: "POST",
                                headers: { "Content-Type": "application/json", "x-admin-key": adminKey },
                                body: JSON.stringify({
                                  perk: "prank-tokens",
                                  amount: cnt,
                                  target,
                                  username: coinUsernameOverride.trim().replace(/^@/, ""),
                                }),
                              });
                              const data = await res.json().catch(() => null);
                              if (res.ok && data?.success) toast("success", `granted +${cnt} prank token(s) to ${data.targetLabel}`);
                              else toast("error", data?.error || "failed");
                            } catch {
                              toast("error", "network error");
                            } finally {
                              setGrantingPerk(false);
                            }
                          }}
                        >
                          +{cnt} token{cnt === 1 ? "" : "s"}
                        </button>
                      ))}
                    </div>
                    <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
                      <span style={{ fontSize: "11.5px", color: "var(--color-sublabel)" }}>ad-free pass:</span>
                      {[2, 7, 30].map((days) => (
                        <button
                          key={days}
                          type="button"
                          class="admin-btn-secondary"
                          disabled={grantingPerk}
                          style={{ padding: "4px 10px", fontSize: "11px" }}
                          onClick={async () => {
                            setGrantingPerk(true);
                            try {
                              const res = await fetch("/api/admin/grant-perk", {
                                method: "POST",
                                headers: { "Content-Type": "application/json", "x-admin-key": adminKey },
                                body: JSON.stringify({
                                  perk: "ad-free",
                                  amount: days,
                                  target,
                                  username: coinUsernameOverride.trim().replace(/^@/, ""),
                                }),
                              });
                              const data = await res.json().catch(() => null);
                              if (res.ok && data?.success) toast("success", `granted ${days}d ad-free pass to ${data.targetLabel}`);
                              else toast("error", data?.error || "failed");
                            } catch {
                              toast("error", "network error");
                            } finally {
                              setGrantingPerk(false);
                            }
                          }}
                        >
                          +{days}d ad-free
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* TAB: PRICING & SHOP */}
              {activeTab === "pricing" && (
                <AdminPricingTab
                  adminKey={adminKey}
                  notify={toast}
                />
              )}

              {/* TAB: SERVER & TOOLS */}
              {activeTab === "tools" && (
                <AdminToolsTab
                  adminKey={adminKey}
                  target={target}
                  targetLabel={selectedTargetLabel}
                  initialLookupUser={inspectUsername}
                  notify={toast}
                />
              )}

              {/* TAB 5: STAFF & MODERATORS */}
              {activeTab === "staff" && (
                <div class="admin-section">
                  <StaffManagerContent
                    adminKey={adminKey}
                    notify={(type, msg) => toast(type === "error" ? "error" : "success", msg)}
                  />
                </div>
              )}

              {/* TAB 6: OXIUM NETWORK */}
              {activeTab === "oxium" && (
                <div class="admin-section">
                  <OxiumAdminTab
                    adminKey={adminKey}
                    notify={(type, msg) => toast(type === "error" ? "error" : "success", msg)}
                  />
                </div>
              )}

              {/* TAB: AI PUPPET (REVERSE CHAT AS COOKIE AI + EXECUTE ACTIONS) */}
              {activeTab === "ai-puppet" && (
                <div class="admin-section">
                  <AdminAiPuppetTab
                    adminKey={adminKey}
                    onlineUsernames={Array.from(
                      new Set(clients.map((c) => c.username).filter((u) => u && u.toLowerCase() !== "cookieai")),
                    )}
                    onNotify={(msg, type) => toast(type === "error" ? "error" : "success", msg)}
                  />
                </div>
              )}

              {/* TAB 7: BLOCKABILITY */}
              {activeTab === "blockability" && (
                <div class="admin-section">
                  <BlockabilityAdminTab
                    adminKey={adminKey}
                    sounds={sounds}
                    sfxVolume={sfxVolume}
                    notify={(type, msg) => toast(type === "error" ? "error" : "success", msg)}
                  />
                </div>
              )}

              {/* TAB: LINK GENERATOR */}
              {activeTab === "links" && (
                <div class="admin-section">
                  <AdminLinksTab adminKey={adminKey} />
                </div>
              )}

              {/* TAB: STREAM (TAKO) */}
              {activeTab === "stream" && (
                <div class="admin-section">
                  <AdminStreamTab adminKey={adminKey} />
                </div>
              )}
            </div>
          </div>

          <button class="admin-close-btn" onClick={() => setIsOpen(false)}>
            <i class="fa-solid fa-xmark" />
          </button>
        </div>
      )}
    </>
  );
}
