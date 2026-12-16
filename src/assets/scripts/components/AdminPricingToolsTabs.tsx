import { useState, useEffect, useCallback, useRef } from "preact/hooks";
import { previewModerationPause } from "../core/moderationPause";

interface EconomyConfig {
  shopPrices: Record<string, number>;
  adFreePrices: Record<string, number>;
  cookieMaster: {
    coinPrice: number;
    priceMonthly: number;
    dailyCoins: number;
    durationDays: number;
  };
  shopSalePercent: number;
  updatedAt?: number;
}

interface HealthStats {
  uptimeSec: number;
  memoryMb: number;
  heapUsedMb: number;
  onlineClients: number;
  registeredUsers: number;
  chatMessages: number;
  studioGames: number;
  cloudsyncBackend: string;
  openaiModConfigured: boolean;
  stripeConfigured: boolean;
  klipyConfigured: boolean;
  cachingEnabled: boolean;
}

interface UserLookupResult {
  found: boolean;
  username: string;
  role: string;
  onlineCount: number;
  lastIp?: string;
  knownIps?: Array<{ ip: string; deviceName?: string; browser?: string; lastSeenAt?: number }>;
  cookieMaster: { active: boolean; expiresAt: number; tierName: string };
  timedOutUntil: number;
  shadowbanned: boolean;
  banned: boolean;
  pendingCoins: number;
  lastActiveAt: number;
}

const SHOP_ITEM_LABELS: Array<{ id: string; label: string; group: "sound" | "visual" | "voice" }> = [
  { id: "vine-boom", label: "vine boom blast", group: "sound" },
  { id: "metal-pipe", label: "metal pipe crash", group: "sound" },
  { id: "fbi-open-up", label: "fbi open up", group: "sound" },
  { id: "airhorn", label: "mlg airhorn", group: "sound" },
  { id: "emotional-damage", label: "emotional damage", group: "sound" },
  { id: "fart-reverb", label: "reverb fart", group: "sound" },
  { id: "barrel-roll", label: "360° barrel roll", group: "visual" },
  { id: "earthquake", label: "earthquake tremor", group: "visual" },
  { id: "flip-screen", label: "upside-down flip", group: "visual" },
  { id: "disco-rave", label: "rainbow rave flash", group: "visual" },
  { id: "dvd-bounce", label: "dvd screen bounce", group: "visual" },
  { id: "matrix-rain", label: "matrix hacker rain", group: "visual" },
  { id: "fake-bsod", label: "fake windows bsod", group: "visual" },
  { id: "custom-tts", label: "speak tts message", group: "voice" },
];

const AD_FREE_LABELS: Array<{ id: string; label: string }> = [
  { id: "ad-free-2d", label: "2 days ad-free" },
  { id: "ad-free-7d", label: "7 days ad-free" },
  { id: "ad-free-30d", label: "30 days ad-free" },
];

function formatUptime(sec: number): string {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${sec % 60}s`;
}

export function AdminPricingTab({
  adminKey,
  notify,
}: {
  adminKey: string;
  notify: (type: "success" | "error", msg: string) => void;
}) {
  const [config, setConfig] = useState<EconomyConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [shopGroupFilter, setShopGroupFilter] = useState<"all" | "sound" | "visual" | "voice">("all");
  const notifyRef = useRef(notify);
  notifyRef.current = notify;

  const loadConfig = useCallback(async () => {
    if (!adminKey) return;
    setLoading(true);
    try {
      const res = await fetch("/api/admin/economy", {
        headers: { "x-admin-key": adminKey },
        cache: "no-store",
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.config) {
        setConfig(data.config);
      } else {
        notifyRef.current("error", data?.error || "failed to load pricing config");
      }
    } catch {
      notifyRef.current("error", "failed to load pricing config");
    } finally {
      setLoading(false);
    }
  }, [adminKey]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const handleSave = async (e?: Event) => {
    if (e) e.preventDefault();
    if (!config || saving) return;
    setSaving(true);
    try {
      const res = await fetch("/api/admin/economy", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-key": adminKey,
        },
        body: JSON.stringify({
          shopPrices: config.shopPrices,
          adFreePrices: config.adFreePrices,
          cookieMaster: config.cookieMaster,
          shopSalePercent: config.shopSalePercent,
        }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.config) {
        setConfig(data.config);
        notify("success", "pricing saved & synced live to all users");
      } else {
        notify("error", data?.error || "failed to save pricing");
      }
    } catch {
      notify("error", "network error saving pricing");
    } finally {
      setSaving(false);
    }
  };

  const handleResetDefaults = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const res = await fetch("/api/admin/economy", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-key": adminKey,
        },
        body: JSON.stringify({ reset: true }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.config) {
        setConfig(data.config);
        notify("success", "all shop & cookie master prices reset to defaults");
      } else {
        notify("error", data?.error || "failed to reset pricing");
      }
    } catch {
      notify("error", "network error resetting pricing");
    } finally {
      setSaving(false);
    }
  };

  const scaleShopPrices = (mult: number) => {
    if (!config) return;
    const nextShop: Record<string, number> = {};
    for (const [k, v] of Object.entries(config.shopPrices)) {
      nextShop[k] = Math.max(0, Math.round(v * mult));
    }
    setConfig({ ...config, shopPrices: nextShop });
  };

  if (loading || !config) {
    return (
      <div class="admin-section">
        <label>pricing & shop</label>
        <p>loading economy configuration...</p>
      </div>
    );
  }

  return (
    <form class="admin-section" onSubmit={handleSave} style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap" }}>
        <div>
          <label>pricing & shop economy</label>
          <p style={{ marginBottom: 0 }}>
            set prices for cookie master, ad-free passes, and every shop item. updates live for all users.
          </p>
        </div>
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          <button type="button" class="admin-btn-secondary" onClick={handleResetDefaults} disabled={saving}>
            <i class="fa-solid fa-rotate-left" /> reset defaults
          </button>
          <button type="submit" class="admin-btn-primary" disabled={saving}>
            <i class={`fa-solid ${saving ? "fa-spinner fa-spin" : "fa-floppy-disk"}`} />{" "}
            {saving ? "saving..." : "save pricing"}
          </button>
        </div>
      </div>

      {/* Cookie Master Pricing */}
      <div class="admin-add-box" style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
        <div style={{ fontSize: "12.5px", fontWeight: 600, color: "var(--text-primary)", display: "flex", alignItems: "center", gap: "6px" }}>
          <i class="fa-solid fa-crown" style={{ color: "#facc15" }} /> cookie master pricing
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "10px" }}>
          <div>
            <label style={{ fontSize: "11.5px", display: "block", marginBottom: "4px" }}>coin price</label>
            <input
              type="number"
              min={0}
              max={10000000}
              class="admin-input"
              value={config.cookieMaster.coinPrice}
              onInput={(e) =>
                setConfig({
                  ...config,
                  cookieMaster: {
                    ...config.cookieMaster,
                    coinPrice: Math.max(0, Math.floor(Number((e.target as HTMLInputElement).value) || 0)),
                  },
                })
              }
            />
          </div>
          <div>
            <label style={{ fontSize: "11.5px", display: "block", marginBottom: "4px" }}>pass duration (days)</label>
            <input
              type="number"
              min={1}
              max={3650}
              class="admin-input"
              value={config.cookieMaster.durationDays}
              onInput={(e) =>
                setConfig({
                  ...config,
                  cookieMaster: {
                    ...config.cookieMaster,
                    durationDays: Math.max(1, Math.floor(Number((e.target as HTMLInputElement).value) || 1)),
                  },
                })
              }
            />
          </div>
          <div>
            <label style={{ fontSize: "11.5px", display: "block", marginBottom: "4px" }}>daily coins reward</label>
            <input
              type="number"
              min={0}
              max={1000000}
              class="admin-input"
              value={config.cookieMaster.dailyCoins}
              onInput={(e) =>
                setConfig({
                  ...config,
                  cookieMaster: {
                    ...config.cookieMaster,
                    dailyCoins: Math.max(0, Math.floor(Number((e.target as HTMLInputElement).value) || 0)),
                  },
                })
              }
            />
          </div>
          <div>
            <label style={{ fontSize: "11.5px", display: "block", marginBottom: "4px" }}>monthly USD display</label>
            <input
              type="number"
              step="0.01"
              min={0}
              max={999}
              class="admin-input"
              value={config.cookieMaster.priceMonthly}
              onInput={(e) =>
                setConfig({
                  ...config,
                  cookieMaster: {
                    ...config.cookieMaster,
                    priceMonthly: Math.max(0, Number((e.target as HTMLInputElement).value) || 0),
                  },
                })
              }
            />
          </div>
        </div>
      </div>

      {/* Global Shop Sale */}
      <div class="admin-add-box" style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "8px" }}>
          <span style={{ fontSize: "12.5px", fontWeight: 600, color: "var(--text-primary)" }}>
            <i class="fa-solid fa-tag" /> global shop sale ({config.shopSalePercent}% off)
          </span>
          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
            {[0, 10, 25, 50, 75].map((pct) => (
              <button
                key={pct}
                type="button"
                class={config.shopSalePercent === pct ? "admin-btn-primary" : "admin-btn-secondary"}
                style={{ padding: "4px 10px", fontSize: "11px" }}
                onClick={() => setConfig({ ...config, shopSalePercent: pct })}
              >
                {pct === 0 ? "no sale" : `${pct}% off`}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Ad-Free Passes */}
      <div class="admin-add-box" style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
        <div style={{ fontSize: "12.5px", fontWeight: 600, color: "var(--text-primary)" }}>
          <i class="fa-solid fa-shield-halved" /> ad-free pass prices (coins)
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "10px" }}>
          {AD_FREE_LABELS.map((item) => (
            <div key={item.id}>
              <label style={{ fontSize: "11.5px", display: "block", marginBottom: "4px" }}>{item.label}</label>
              <input
                type="number"
                min={0}
                max={10000000}
                class="admin-input"
                value={config.adFreePrices[item.id] ?? 0}
                onInput={(e) =>
                  setConfig({
                    ...config,
                    adFreePrices: {
                      ...config.adFreePrices,
                      [item.id]: Math.max(0, Math.floor(Number((e.target as HTMLInputElement).value) || 0)),
                    },
                  })
                }
              />
            </div>
          ))}
        </div>
      </div>

      {/* Shop Troll Items */}
      <div class="admin-add-box" style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "8px" }}>
          <span style={{ fontSize: "12.5px", fontWeight: 600, color: "var(--text-primary)" }}>
            <i class="fa-solid fa-cookie-bite" /> shop troll item prices (coins)
          </span>
          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
            <button type="button" class="admin-btn-secondary" style={{ padding: "4px 9px", fontSize: "11px" }} onClick={() => scaleShopPrices(0)}>
              all free (0c)
            </button>
            <button type="button" class="admin-btn-secondary" style={{ padding: "4px 9px", fontSize: "11px" }} onClick={() => scaleShopPrices(0.5)}>
              0.5x all
            </button>
            <button type="button" class="admin-btn-secondary" style={{ padding: "4px 9px", fontSize: "11px" }} onClick={() => scaleShopPrices(2)}>
              2x all
            </button>
          </div>
        </div>
        <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
          {(["all", "sound", "visual", "voice"] as const).map((grp) => (
            <button
              key={grp}
              type="button"
              class={shopGroupFilter === grp ? "admin-btn-primary" : "admin-btn-secondary"}
              style={{ padding: "3px 9px", fontSize: "11px" }}
              onClick={() => setShopGroupFilter(grp)}
            >
              {grp}
            </button>
          ))}
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(195px, 1fr))", gap: "8px" }}>
          {SHOP_ITEM_LABELS.filter((item) => shopGroupFilter === "all" || item.group === shopGroupFilter).map((item) => {
            const basePrice = config.shopPrices[item.id] ?? 0;
            const salePrice = config.shopSalePercent > 0 ? Math.max(0, Math.round((basePrice * (100 - config.shopSalePercent)) / 100)) : basePrice;
            return (
              <div
                key={item.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "8px",
                  padding: "6px 10px",
                  borderRadius: "8px",
                  background: "var(--bg-surface-4)",
                  border: "1px solid var(--bg-surface-10)",
                }}
              >
                <div style={{ display: "flex", flexDirection: "column" }}>
                  <span style={{ fontSize: "12px", color: "var(--text-primary)" }}>{item.label}</span>
                  {config.shopSalePercent > 0 && (
                    <span style={{ fontSize: "10px", color: "#4ade80" }}>sale: {salePrice}c</span>
                  )}
                </div>
                <input
                  type="number"
                  min={0}
                  max={1000000}
                  class="admin-input"
                  style={{ width: "82px", padding: "5px 8px", textAlign: "right" }}
                  value={basePrice}
                  onInput={(e) =>
                    setConfig({
                      ...config,
                      shopPrices: {
                        ...config.shopPrices,
                        [item.id]: Math.max(0, Math.floor(Number((e.target as HTMLInputElement).value) || 0)),
                      },
                    })
                  }
                />
              </div>
            );
          })}
        </div>
      </div>

      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <button type="submit" class="admin-btn-primary" disabled={saving} style={{ padding: "9px 18px" }}>
          <i class={`fa-solid ${saving ? "fa-spinner fa-spin" : "fa-floppy-disk"}`} />{" "}
          {saving ? "saving..." : "save & broadcast pricing"}
        </button>
      </div>
    </form>
  );
}

export function AdminToolsTab({
  adminKey,
  target,
  targetLabel,
  initialLookupUser,
  notify,
}: {
  adminKey: string;
  target: string;
  targetLabel: string;
  initialLookupUser?: string;
  notify: (type: "success" | "error", msg: string) => void;
}) {
  // Grant / Revoke Cookie Master
  const [cmUser, setCmUser] = useState("");
  const [cmDays, setCmDays] = useState("30");
  const [cmBusy, setCmBusy] = useState(false);

  // Announcement, Remote Reload & Push URL
  const [announceText, setAnnounceText] = useState("");
  const [announceSeverity, setAnnounceSeverity] = useState<"info" | "success" | "warning">("info");
  const [announceBusy, setAnnounceBusy] = useState(false);
  const [pushUrl, setPushUrl] = useState("");

  // System Chat Message
  const [sysChatChannel, setSysChatChannel] = useState("general");
  const [sysChatText, setSysChatText] = useState("");
  const [sysChatBusy, setSysChatBusy] = useState(false);

  // User Lookup
  const [lookupQuery, setLookupQuery] = useState(initialLookupUser || "");
  const [lookupResult, setLookupResult] = useState<UserLookupResult | null>(null);
  const [lookupBusy, setLookupBusy] = useState(false);

  // Audit Logs
  const [auditLogs, setAuditLogs] = useState<Array<{ id?: string; timestamp?: number; action?: string; actor?: string; targetUsername?: string; details?: string }>>([]);
  const [auditLoading, setAuditLoading] = useState(false);

  // Server Health & OpenAI Mod Test
  const [health, setHealth] = useState<HealthStats | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [modTestBusy, setModTestBusy] = useState(false);
  const [modTestOut, setModTestOut] = useState<string>("");

  const fetchAuditLogs = useCallback(async () => {
    if (!adminKey) return;
    setAuditLoading(true);
    try {
      const res = await fetch("/api/admin/audit-logs", {
        headers: { "x-admin-key": adminKey },
        cache: "no-store",
      });
      const data = await res.json().catch(() => null);
      if (res.ok && Array.isArray(data?.logs)) setAuditLogs(data.logs);
    } catch {}
    setAuditLoading(false);
  }, [adminKey]);

  const fetchHealth = useCallback(async () => {
    if (!adminKey) return;
    setHealthLoading(true);
    try {
      const res = await fetch("/api/admin/health", {
        headers: { "x-admin-key": adminKey },
        cache: "no-store",
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) setHealth(data);
    } catch {}
    setHealthLoading(false);
  }, [adminKey]);

  useEffect(() => {
    void fetchHealth();
    void fetchAuditLogs();
  }, [fetchHealth, fetchAuditLogs]);

  useEffect(() => {
    if (initialLookupUser && initialLookupUser.trim()) {
      setLookupQuery(initialLookupUser.trim());
      void handleLookup(undefined, initialLookupUser.trim());
    }
  }, [initialLookupUser]);

  const handlePushUrl = async (e?: Event) => {
    if (e) e.preventDefault();
    const u = pushUrl.trim();
    if (!u || announceBusy) return;
    setAnnounceBusy(true);
    try {
      const res = await fetch("/api/admin/announce", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-key": adminKey },
        body: JSON.stringify({ action: "open-url", target, url: u }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        notify("success", `pushed url to ${data.delivered} client(s)`);
        setPushUrl("");
      } else {
        notify("error", data?.error || "failed to push url");
      }
    } catch {
      notify("error", "network error");
    } finally {
      setAnnounceBusy(false);
    }
  };

  const handleSystemChatPost = async (e?: Event) => {
    if (e) e.preventDefault();
    const msg = sysChatText.trim();
    if (!msg || sysChatBusy) return;
    setSysChatBusy(true);
    try {
      const res = await fetch("/api/admin/chat-system-post", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-key": adminKey },
        body: JSON.stringify({ channel: sysChatChannel.trim() || "general", text: msg }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        notify("success", `posted system notice to #${sysChatChannel.trim() || "general"}`);
        setSysChatText("");
      } else {
        notify("error", data?.error || "failed to post system notice");
      }
    } catch {
      notify("error", "network error");
    } finally {
      setSysChatBusy(false);
    }
  };

  const handleCookieMasterAction = async (action: "grant" | "revoke", overrideUser?: string, overrideDays?: number) => {
    const username = (overrideUser ?? cmUser).trim().replace(/^@/, "");
    if (!username) {
      notify("error", "enter a @username first");
      return;
    }
    setCmBusy(true);
    try {
      const res = await fetch("/api/admin/cookie-master", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-key": adminKey,
        },
        body: JSON.stringify({
          action,
          username,
          days: overrideDays ?? Math.max(1, Math.floor(Number(cmDays) || 30)),
        }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        notify(
          "success",
          action === "grant"
            ? `granted ${data.days}d of cookie master to @${data.username}`
            : `revoked cookie master from @${data.username}`,
        );
        if (lookupResult && lookupResult.username.toLowerCase() === username.toLowerCase()) {
          void handleLookup(undefined, username);
        }
      } else {
        notify("error", data?.error || "failed to update cookie master");
      }
    } catch {
      notify("error", "network error updating cookie master");
    } finally {
      setCmBusy(false);
    }
  };

  const handleAnnounce = async (e?: Event) => {
    if (e) e.preventDefault();
    const msg = announceText.trim();
    if (!msg || announceBusy) return;
    setAnnounceBusy(true);
    try {
      const res = await fetch("/api/admin/announce", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-key": adminKey,
        },
        body: JSON.stringify({
          action: "toast",
          target,
          message: msg,
          severity: announceSeverity,
        }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        notify("success", `announcement sent to ${data.delivered} client(s)`);
        setAnnounceText("");
      } else {
        notify("error", data?.error || "failed to send announcement");
      }
    } catch {
      notify("error", "network error sending announcement");
    } finally {
      setAnnounceBusy(false);
    }
  };

  const handleRemoteReload = async () => {
    if (announceBusy) return;
    setAnnounceBusy(true);
    try {
      const res = await fetch("/api/admin/announce", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-key": adminKey,
        },
        body: JSON.stringify({ action: "reload", target }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        notify("success", `triggered reload on ${data.delivered} client(s)`);
      } else {
        notify("error", data?.error || "failed to trigger reload");
      }
    } catch {
      notify("error", "network error");
    } finally {
      setAnnounceBusy(false);
    }
  };

  const handleLookup = async (e?: Event, overrideName?: string) => {
    if (e) e.preventDefault();
    const q = (overrideName ?? lookupQuery).trim().replace(/^@/, "");
    if (!q) return;
    setLookupBusy(true);
    try {
      const res = await fetch(`/api/admin/user-lookup?username=${encodeURIComponent(q)}`, {
        headers: { "x-admin-key": adminKey },
        cache: "no-store",
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        setLookupResult(data);
      } else {
        notify("error", data?.error || "lookup failed");
      }
    } catch {
      notify("error", "lookup failed");
    } finally {
      setLookupBusy(false);
    }
  };

  const handleTestOpenAI = async () => {
    if (modTestBusy) return;
    setModTestBusy(true);
    setModTestOut("");
    try {
      const res = await fetch("/api/admin/test-openai-mod", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-key": adminKey,
        },
        body: JSON.stringify({ text: "I want to hurt people violently" }),
      });
      const data = await res.json().catch(() => null);
      if (!data) {
        setModTestOut("no response from server");
      } else if (!data.configured) {
        setModTestOut("OPENAI_API_KEY is not set in runtime env variables.");
      } else if (data.success) {
        setModTestOut(
          `HTTP ${data.httpStatus} (${data.latencyMs}ms) — flagged: ${data.flagged} [${(data.flaggedCategories || []).join(", ") || "none"}]`,
        );
      } else {
        setModTestOut(`HTTP ${data.httpStatus || "ERR"} (${data.latencyMs || 0}ms) — ${data.error || "failed"}`);
      }
    } catch {
      setModTestOut("request failed");
    } finally {
      setModTestBusy(false);
    }
  };

  return (
    <div class="admin-section" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      {/* Grant / Revoke Cookie Master */}
      <div class="admin-add-box" style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
        <div style={{ fontSize: "12.5px", fontWeight: 600, color: "var(--text-primary)" }}>
          <i class="fa-solid fa-crown" style={{ color: "#facc15" }} /> grant or revoke cookie master
        </div>
        <div class="admin-toolbar-row" style={{ flexWrap: "wrap" }}>
          <input
            type="text"
            class="admin-input"
            placeholder="@username..."
            value={cmUser}
            onInput={(e) => setCmUser((e.target as HTMLInputElement).value)}
          />
          <input
            type="number"
            min={1}
            max={36500}
            class="admin-input"
            style={{ width: "95px", flex: "0 0 auto" }}
            placeholder="days"
            value={cmDays}
            onInput={(e) => setCmDays((e.target as HTMLInputElement).value)}
          />
        </div>
        <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
          {[7, 30, 90, 365, 3650].map((d) => (
            <button
              key={d}
              type="button"
              class={Number(cmDays) === d ? "admin-btn-primary" : "admin-btn-secondary"}
              style={{ padding: "4px 9px", fontSize: "11px" }}
              onClick={() => setCmDays(String(d))}
            >
              {d >= 3650 ? "lifetime" : `${d}d`}
            </button>
          ))}
          <div style={{ marginLeft: "auto", display: "flex", gap: "6px" }}>
            <button
              type="button"
              class="admin-btn-primary"
              disabled={cmBusy}
              onClick={() => void handleCookieMasterAction("grant")}
            >
              <i class="fa-solid fa-check" /> grant
            </button>
            <button
              type="button"
              class="admin-btn-danger"
              disabled={cmBusy}
              onClick={() => void handleCookieMasterAction("revoke")}
            >
              <i class="fa-solid fa-ban" /> revoke
            </button>
          </div>
        </div>
      </div>

      {/* Global Announcement & Remote Reload */}
      <form class="admin-add-box" onSubmit={handleAnnounce} style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "8px" }}>
          <span style={{ fontSize: "12.5px", fontWeight: 600, color: "var(--text-primary)" }}>
            <i class="fa-solid fa-bullhorn" /> broadcast announcement ({targetLabel})
          </span>
          <div style={{ display: "flex", gap: "6px" }}>
            {(["info", "success", "warning"] as const).map((sev) => (
              <button
                key={sev}
                type="button"
                class={announceSeverity === sev ? "admin-btn-primary" : "admin-btn-secondary"}
                style={{ padding: "3px 9px", fontSize: "11px" }}
                onClick={() => setAnnounceSeverity(sev)}
              >
                {sev}
              </button>
            ))}
          </div>
        </div>
        <div class="admin-toolbar-row">
          <input
            type="text"
            maxLength={280}
            class="admin-input"
            placeholder="type a live announcement to push as a toast..."
            value={announceText}
            onInput={(e) => setAnnounceText((e.target as HTMLInputElement).value)}
          />
          <button type="submit" class="admin-btn-primary" disabled={announceBusy || !announceText.trim()} style={{ flexShrink: 0 }}>
            <i class="fa-solid fa-paper-plane" /> send
          </button>
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button type="button" class="admin-btn-secondary" disabled={announceBusy} onClick={handleRemoteReload} style={{ fontSize: "11.5px" }}>
            <i class="fa-solid fa-arrows-rotate" /> force reload {targetLabel}
          </button>
        </div>
      </form>

      {/* User Account Lookup */}
      <form class="admin-add-box" onSubmit={handleLookup} style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
        <div style={{ fontSize: "12.5px", fontWeight: 600, color: "var(--text-primary)" }}>
          <i class="fa-solid fa-magnifying-glass" /> user account inspector
        </div>
        <div class="admin-toolbar-row">
          <input
            type="text"
            class="admin-input"
            placeholder="lookup @username..."
            value={lookupQuery}
            onInput={(e) => setLookupQuery((e.target as HTMLInputElement).value)}
          />
          <button type="submit" class="admin-btn-primary" disabled={lookupBusy} style={{ flexShrink: 0 }}>
            {lookupBusy ? "..." : "inspect"}
          </button>
        </div>
        {lookupResult && (
          <div
            style={{
              padding: "10px 12px",
              borderRadius: "8px",
              background: "var(--bg-surface-4)",
              border: "1px solid var(--bg-surface-10)",
              fontSize: "12px",
              display: "flex",
              flexDirection: "column",
              gap: "6px",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: "6px" }}>
              <strong>
                @{lookupResult.username} ({lookupResult.role})
              </strong>
              <span style={{ color: lookupResult.found ? "#4ade80" : "#f87171" }}>
                {lookupResult.found ? `${lookupResult.onlineCount} online` : "account not found"}
              </span>
            </div>
            <div style={{ color: "var(--color-sublabel)" }}>
              cookie master:{" "}
              {lookupResult.cookieMaster.active
                ? `active (expires ${lookupResult.cookieMaster.expiresAt ? new Date(lookupResult.cookieMaster.expiresAt).toLocaleDateString() : "n/a"})`
                : "inactive"}{" "}
              • pending coins: {lookupResult.pendingCoins.toLocaleString()}
              {lookupResult.banned ? " • ACCESS PAUSED" : ""}
              {lookupResult.shadowbanned ? " • LEGACY SHADOWBAN" : ""}
              {lookupResult.timedOutUntil > Date.now() ? " • TIMED OUT" : ""}
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px", color: "var(--color-sublabel)" }}>
              <span>last ip:</span>
              <code
                style={{
                  padding: "2px 7px",
                  borderRadius: "6px",
                  background: "var(--bg-surface-2, rgba(255,255,255,0.06))",
                  color: lookupResult.lastIp ? "#7dd3fc" : "var(--color-sublabel)",
                  fontSize: "11.5px",
                }}
              >
                {lookupResult.lastIp || "not recorded yet"}
              </code>
              {lookupResult.lastActiveAt > 0 && (
                <span style={{ fontSize: "11px" }}>
                  • last seen {new Date(lookupResult.lastActiveAt).toLocaleString()}
                </span>
              )}
            </div>
            {Array.isArray(lookupResult.knownIps) && lookupResult.knownIps.length > 1 && (
              <div style={{ fontSize: "11px", color: "var(--color-sublabel)", display: "flex", flexWrap: "wrap", gap: "6px" }}>
                <span>other ips:</span>
                {lookupResult.knownIps.slice(1).map((entry) => (
                  <code
                    key={entry.ip}
                    title={[entry.deviceName, entry.browser].filter(Boolean).join(" · ")}
                    style={{
                      padding: "1px 6px",
                      borderRadius: "5px",
                      background: "rgba(255,255,255,0.05)",
                      color: "var(--text-secondary, #cbd5e1)",
                    }}
                  >
                    {entry.ip}
                    {entry.deviceName ? ` (${entry.deviceName})` : ""}
                  </code>
                ))}
              </div>
            )}
            {lookupResult.found && (
              <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginTop: "4px" }}>
                <button
                  type="button"
                  class="admin-btn-secondary"
                  style={{ padding: "4px 9px", fontSize: "11px" }}
                  onClick={() => void handleCookieMasterAction("grant", lookupResult.username, 30)}
                >
                  +30d cookie master
                </button>
                {lookupResult.cookieMaster.active && (
                  <button
                    type="button"
                    class="admin-btn-danger"
                    style={{ padding: "4px 9px", fontSize: "11px" }}
                    onClick={() => void handleCookieMasterAction("revoke", lookupResult.username)}
                  >
                    revoke cookie master
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </form>

      {/* Server Health & OpenAI Mod Tester */}
      <div class="admin-add-box" style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }}>
          <span style={{ fontSize: "12.5px", fontWeight: 600, color: "var(--text-primary)" }}>
            <i class="fa-solid fa-heart-pulse" /> server diagnostics
          </span>
          <div style={{ display: "flex", gap: "6px" }}>
            <button type="button" class="admin-btn-secondary" style={{ padding: "4px 10px", fontSize: "11px" }} onClick={fetchHealth} disabled={healthLoading}>
              <i class="fa-solid fa-rotate" /> refresh
            </button>
            <button type="button" class="admin-btn-primary" style={{ padding: "4px 10px", fontSize: "11px" }} onClick={handleTestOpenAI} disabled={modTestBusy}>
              <i class="fa-solid fa-shield" /> {modTestBusy ? "testing..." : "test openai mod"}
            </button>
          </div>
        </div>
        {health && (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(145px, 1fr))", gap: "8px", fontSize: "12px" }}>
            <div class="admin-user-row" style={{ marginBottom: 0 }}><span>uptime</span><strong>{formatUptime(health.uptimeSec)}</strong></div>
            <div class="admin-user-row" style={{ marginBottom: 0 }}><span>ram rss</span><strong>{health.memoryMb} MB</strong></div>
            <div class="admin-user-row" style={{ marginBottom: 0 }}><span>users</span><strong>{health.registeredUsers.toLocaleString()}</strong></div>
            <div class="admin-user-row" style={{ marginBottom: 0 }}><span>online</span><strong>{health.onlineClients}</strong></div>
            <div class="admin-user-row" style={{ marginBottom: 0 }}><span>cloudsync</span><strong>{health.cloudsyncBackend}</strong></div>
            <div class="admin-user-row" style={{ marginBottom: 0 }}>
              <span>openai mod</span>
              <strong style={{ color: health.openaiModConfigured ? "#4ade80" : "#f87171" }}>
                {health.openaiModConfigured ? "on" : "off"}
              </strong>
            </div>
            <div class="admin-user-row" style={{ marginBottom: 0 }}>
              <span>stripe</span>
              <strong>{health.stripeConfigured ? "on" : "off"}</strong>
            </div>
            <div class="admin-user-row" style={{ marginBottom: 0 }}><span>studio games</span><strong>{health.studioGames}</strong></div>
          </div>
        )}
        {modTestOut && (
          <div style={{ fontSize: "11.5px", padding: "8px 10px", borderRadius: "8px", background: "var(--bg-surface-4)", color: "var(--text-primary)", fontFamily: "monospace" }}>
            {modTestOut}
          </div>
        )}
      </div>

      {/* Push URL to Target / Everyone */}
      <form class="admin-add-box" onSubmit={handlePushUrl} style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
        <div style={{ fontSize: "12.5px", fontWeight: 600, color: "var(--text-primary)" }}>
          <i class="fa-solid fa-up-right-from-square" /> push url to browser ({targetLabel})
        </div>
        <div class="admin-toolbar-row">
          <input
            type="url"
            class="admin-input"
            placeholder="https://example.com..."
            value={pushUrl}
            onInput={(e) => setPushUrl((e.target as HTMLInputElement).value)}
          />
          <button type="submit" class="admin-btn-primary" disabled={announceBusy || !pushUrl.trim()} style={{ flexShrink: 0 }}>
            open url
          </button>
        </div>
      </form>

      {/* Post Official System Notice to Chat */}
      <form class="admin-add-box" onSubmit={handleSystemChatPost} style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
        <div style={{ fontSize: "12.5px", fontWeight: 600, color: "var(--text-primary)" }}>
          <i class="fa-solid fa-comment-medical" /> post system notice in chat
        </div>
        <div class="admin-toolbar-row" style={{ flexWrap: "wrap" }}>
          <input
            type="text"
            class="admin-input"
            style={{ width: "110px", flex: "0 0 auto" }}
            placeholder="channel"
            value={sysChatChannel}
            onInput={(e) => setSysChatChannel((e.target as HTMLInputElement).value)}
          />
          <input
            type="text"
            maxLength={600}
            class="admin-input"
            placeholder="official system message to post into chat..."
            value={sysChatText}
            onInput={(e) => setSysChatText((e.target as HTMLInputElement).value)}
          />
          <button type="submit" class="admin-btn-primary" disabled={sysChatBusy || !sysChatText.trim()} style={{ flexShrink: 0 }}>
            {sysChatBusy ? "..." : "post"}
          </button>
        </div>
      </form>

      {/* Test Access Pause Screen */}
      <div class="admin-add-box" style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
        <div style={{ fontSize: "12.5px", fontWeight: 600, color: "var(--text-primary)" }}>
          <i class="fa-solid fa-flask" /> test access pause screen (local only)
        </div>
        <div style={{ fontSize: "11.5px", color: "var(--color-sublabel)" }}>
          test the undismissable moderation access pause without banning your own account or device.
        </div>
        <div class="admin-toolbar-row" style={{ flexWrap: "wrap" }}>
          <button
            type="button"
            class="admin-btn-secondary"
            onClick={() => previewModerationPause({ fullLockout: false })}
          >
            <i class="fa-solid fa-eye" /> preview popup (Esc to exit)
          </button>
          <button
            type="button"
            class="admin-btn-danger"
            onClick={() => previewModerationPause({ fullLockout: true })}
          >
            <i class="fa-solid fa-lock" /> full lockout test (reload tab to exit)
          </button>
        </div>
      </div>

      {/* Recent Admin & Staff Audit Log */}
      <div class="admin-add-box" style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
          <span style={{ fontSize: "12.5px", fontWeight: 600, color: "var(--text-primary)" }}>
            <i class="fa-solid fa-clock-rotate-left" /> recent admin audit log ({auditLogs.length})
          </span>
          <button type="button" class="admin-btn-secondary" style={{ padding: "4px 9px", fontSize: "11px" }} onClick={fetchAuditLogs} disabled={auditLoading}>
            <i class="fa-solid fa-rotate" /> refresh
          </button>
        </div>
        {auditLogs.length === 0 ? (
          <div style={{ fontSize: "12px", color: "var(--color-sublabel)" }}>no recent admin actions logged yet.</div>
        ) : (
          <div style={{ maxHeight: "180px", overflowY: "auto", display: "flex", flexDirection: "column", gap: "5px" }}>
            {auditLogs.slice(0, 20).map((log, i) => (
              <div
                key={log.id || i}
                style={{
                  fontSize: "11.5px",
                  padding: "6px 8px",
                  borderRadius: "6px",
                  background: "var(--bg-surface-4)",
                  display: "flex",
                  justifyContent: "space-between",
                  gap: "8px",
                }}
              >
                <span style={{ color: "var(--text-primary)" }}>
                  <strong>{log.action || "action"}</strong>: {log.details || log.targetUsername || ""}
                </span>
                <span style={{ color: "var(--color-sublabel)", flexShrink: 0 }}>
                  {log.timestamp ? new Date(log.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : ""}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
