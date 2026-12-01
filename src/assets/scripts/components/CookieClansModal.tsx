import { useState, useEffect, useCallback } from "preact/hooks";
import { getCookieCoins, spendCookieCoins } from "../core/cookieCoins.ts";

export interface ClanBadgeInfo {
  id: string;
  tag: string;
  name: string;
  color: string;
  icon?: string;
  rank?: number;
  level?: number;
}

export interface CookieClanSummary {
  id: string;
  name: string;
  tag: string;
  description: string;
  color: string;
  icon: string;
  owner: string;
  officers: string[];
  members: string[];
  memberCount?: number;
  maxMembers?: number;
  isOpen: boolean;
  xp: number;
  level: number;
  rank: number;
  bankCoins: number;
  createdAt: number;
}

const CLAN_COLORS = [
  "#f59e0b",
  "#ef4444",
  "#3b82f6",
  "#10b981",
  "#8b5cf6",
  "#ec4899",
  "#06b6d4",
  "#eab308",
];

const CLAN_ICONS = [
  "fa-shield-halved",
  "fa-crown",
  "fa-dragon",
  "fa-bolt",
  "fa-fire",
  "fa-skull",
  "fa-cookie-bite",
  "fa-rocket",
];

function getAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  try {
    const token = localStorage.getItem("auth_token") || "";
    if (token) {
      headers.Authorization = `Bearer ${token}`;
      headers["x-cloudsync-token"] = token;
    }
  } catch {}
  return headers;
}

export function ClanTagPill({
  clan,
  onClick,
}: {
  clan?: ClanBadgeInfo | null;
  onClick?: (e: MouseEvent) => void;
}) {
  if (!clan || !clan.tag) return null;
  const isTop3 = typeof clan.rank === "number" && clan.rank >= 1 && clan.rank <= 3;
  const c = clan.color || "#f59e0b";
  return (
    <span
      title={`${clan.name} [${clan.tag}]${clan.rank ? ` · #${clan.rank} Clan` : ""}${clan.level ? ` · Lv ${clan.level}` : ""}`}
      onClick={onClick}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "3px",
        fontSize: "10px",
        fontWeight: 800,
        letterSpacing: "0.4px",
        padding: "1px 6px",
        borderRadius: "6px",
        backgroundColor: `${c}24`,
        border: `1px solid ${isTop3 ? "#facc15" : `${c}75`}`,
        color: isTop3 ? "#fde047" : c,
        cursor: onClick ? "pointer" : "default",
        lineHeight: 1.35,
        flexShrink: 0,
      }}
    >
      {isTop3 && <i class="fa-solid fa-crown" style={{ fontSize: "8.5px", color: "#facc15" }}></i>}
      <span>[{clan.tag}]</span>
    </span>
  );
}

export function CookieClansModal({
  cloudUser,
  onClose,
  onOpenClanChat,
  onOpenUserProfile,
  onClanStateChanged,
}: {
  cloudUser: string | null;
  onClose: () => void;
  onOpenClanChat: (clan: CookieClanSummary) => void;
  onOpenUserProfile: (username: string) => void;
  onClanStateChanged?: (myClan: CookieClanSummary | null, allClans: CookieClanSummary[]) => void;
}) {
  const [tab, setTab] = useState<"leaderboard" | "myclan" | "create">("leaderboard");
  const [clans, setClans] = useState<CookieClanSummary[]>([]);
  const [myClan, setMyClan] = useState<CookieClanSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [successMsg, setSuccessMsg] = useState("");

  // Create form
  const [newName, setNewName] = useState("");
  const [newTag, setNewTag] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newColor, setNewColor] = useState("#f59e0b");
  const [newIcon, setNewIcon] = useState("fa-shield-halved");
  const [newIsOpen, setNewIsOpen] = useState(true);

  // Donate state
  const [donateAmount, setDonateAmount] = useState(50);
  const [myCoins, setMyCoins] = useState(() => getCookieCoins());

  const refreshClans = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/clans", {
        cache: "no-store",
        headers: getAuthHeaders(),
      });
      const data = await res.json().catch(() => null);
      if (data?.success) {
        const list: CookieClanSummary[] = Array.isArray(data.clans) ? data.clans : [];
        const mine: CookieClanSummary | null = data.myClan || null;
        setClans(list);
        setMyClan(mine);
        onClanStateChanged?.(mine, list);
      }
    } catch {}
    setLoading(false);
  }, [onClanStateChanged]);

  useEffect(() => {
    void refreshClans();
    const syncCoins = () => setMyCoins(getCookieCoins());
    window.addEventListener("cookie-coins-updated", syncCoins);
    return () => window.removeEventListener("cookie-coins-updated", syncCoins);
  }, [refreshClans]);

  const handleCreateClan = async (e: Event) => {
    e.preventDefault();
    if (busy) return;
    setErrorMsg("");
    setSuccessMsg("");
    if (!cloudUser) {
      setErrorMsg("sign in to cloudsync first to create a clan!");
      return;
    }
    const CREATE_COST = 100;
    if (getCookieCoins() < CREATE_COST) {
      setErrorMsg(`creating a cookie clan costs ${CREATE_COST} cookie coins (you have ${getCookieCoins()})`);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/clans/create", {
        method: "POST",
        headers: getAuthHeaders(),
        body: JSON.stringify({
          name: newName.trim(),
          tag: newTag.trim().toUpperCase(),
          description: newDesc.trim(),
          color: newColor,
          icon: newIcon,
          isOpen: newIsOpen,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        setErrorMsg(data?.error || "failed to create clan");
        setBusy(false);
        return;
      }
      spendCookieCoins(CREATE_COST);
      setMyCoins(getCookieCoins());
      setMyClan(data.clan || null);
      if (Array.isArray(data.clans)) setClans(data.clans);
      onClanStateChanged?.(data.clan || null, data.clans || clans);
      setSuccessMsg(`created [${data.clan?.tag}] ${data.clan?.name}!`);
      setTab("myclan");
    } catch {
      setErrorMsg("network error creating clan");
    }
    setBusy(false);
  };

  const handleJoinClan = async (clanId: string) => {
    if (busy) return;
    setErrorMsg("");
    setSuccessMsg("");
    setBusy(true);
    try {
      const res = await fetch("/api/clans/join", {
        method: "POST",
        headers: getAuthHeaders(),
        body: JSON.stringify({ clanId }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        setErrorMsg(data?.error || "could not join clan");
      } else {
        setMyClan(data.clan || null);
        if (Array.isArray(data.clans)) setClans(data.clans);
        onClanStateChanged?.(data.clan || null, data.clans || clans);
        setSuccessMsg(`joined [${data.clan?.tag}] ${data.clan?.name}!`);
        setTab("myclan");
      }
    } catch {
      setErrorMsg("network error joining clan");
    }
    setBusy(false);
  };

  const handleLeaveClan = async () => {
    if (busy || !myClan) return;
    setErrorMsg("");
    setBusy(true);
    try {
      const res = await fetch("/api/clans/leave", {
        method: "POST",
        headers: getAuthHeaders(),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        setMyClan(null);
        if (Array.isArray(data.clans)) setClans(data.clans);
        onClanStateChanged?.(null, data.clans || []);
        setSuccessMsg("left clan");
        setTab("leaderboard");
      } else {
        setErrorMsg(data?.error || "could not leave clan");
      }
    } catch {
      setErrorMsg("network error");
    }
    setBusy(false);
  };

  const handleDonate = async () => {
    if (busy || !myClan) return;
    setErrorMsg("");
    setSuccessMsg("");
    const amt = Math.max(10, Math.floor(Number(donateAmount) || 0));
    if (getCookieCoins() < amt) {
      setErrorMsg(`not enough cookie coins (you have ${getCookieCoins()})`);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/clans/donate", {
        method: "POST",
        headers: getAuthHeaders(),
        body: JSON.stringify({ amount: amt }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        spendCookieCoins(amt);
        setMyCoins(getCookieCoins());
        setMyClan(data.clan || null);
        if (Array.isArray(data.clans)) setClans(data.clans);
        onClanStateChanged?.(data.clan || null, data.clans || clans);
        setSuccessMsg(`donated ${amt} coins to clan bank (+${data.bonusXp || 0} clan xp)!`);
      } else {
        setErrorMsg(data?.error || "donation failed");
      }
    } catch {
      setErrorMsg("network error");
    }
    setBusy(false);
  };

  const handleToggleOpenClan = async (nextOpen: boolean) => {
    if (busy || !myClan) return;
    setBusy(true);
    try {
      const res = await fetch("/api/clans/manage", {
        method: "POST",
        headers: getAuthHeaders(),
        body: JSON.stringify({ action: "toggle-open", isOpen: nextOpen }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        setMyClan(data.clan || null);
        if (Array.isArray(data.clans)) setClans(data.clans);
        onClanStateChanged?.(data.clan || null, data.clans || clans);
      }
    } catch {}
    setBusy(false);
  };

  const handleKickMember = async (targetUsername: string) => {
    if (busy || !myClan) return;
    setBusy(true);
    try {
      const res = await fetch("/api/clans/manage", {
        method: "POST",
        headers: getAuthHeaders(),
        body: JSON.stringify({ action: "kick", targetUsername }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        setMyClan(data.clan || null);
        if (Array.isArray(data.clans)) setClans(data.clans);
        onClanStateChanged?.(data.clan || null, data.clans || clans);
      }
    } catch {}
    setBusy(false);
  };

  const isMyClanOwner = Boolean(
    myClan && cloudUser && myClan.owner.toLowerCase() === cloudUser.toLowerCase(),
  );

  return (
    <div
      class="chat-profile-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        class="chat-staff-modal"
        style={{ maxWidth: "660px", width: "95%", maxHeight: "82vh", display: "flex", flexDirection: "column" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "10px",
            paddingBottom: "12px",
            borderBottom: "1px solid var(--bg-surface-10)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "16px", fontWeight: 700 }}>
            <i class="fa-solid fa-shield-halved" style={{ color: "#f59e0b" }}></i>
            <span>cookie clans</span>
            {myClan && <ClanTagPill clan={myClan} />}
          </div>
          <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
            <button
              type="button"
              class={`chat-header-btn ${tab === "leaderboard" ? "voice-active" : ""}`}
              onClick={() => setTab("leaderboard")}
            >
              <i class="fa-solid fa-trophy"></i>
              <span>leaderboard</span>
            </button>
            <button
              type="button"
              class={`chat-header-btn ${tab === "myclan" ? "voice-active" : ""}`}
              onClick={() => setTab(myClan ? "myclan" : "create")}
            >
              <i class="fa-solid fa-users"></i>
              <span>{myClan ? `my clan` : "create clan"}</span>
            </button>
            <button type="button" class="chat-window-close" onClick={onClose}>
              <i class="fa-solid fa-xmark"></i>
            </button>
          </div>
        </div>

        {(errorMsg || successMsg) && (
          <div
            style={{
              marginTop: "10px",
              padding: "8px 12px",
              borderRadius: "10px",
              fontSize: "12px",
              backgroundColor: errorMsg ? "rgba(239,68,68,0.15)" : "rgba(34,197,94,0.15)",
              color: errorMsg ? "#fca5a5" : "#86efac",
              border: `1px solid ${errorMsg ? "rgba(239,68,68,0.35)" : "rgba(34,197,94,0.35)"}`,
            }}
          >
            {errorMsg || successMsg}
          </div>
        )}

        <div style={{ overflowY: "auto", flex: 1, paddingTop: "12px", display: "flex", flexDirection: "column", gap: "10px" }}>
          {tab === "leaderboard" && (
            <>
              <div
                style={{
                  padding: "10px 14px",
                  borderRadius: "12px",
                  backgroundColor: "var(--bg-surface-3)",
                  border: "1px solid var(--bg-surface-10)",
                  fontSize: "11.5px",
                  color: "var(--color-sublabel)",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: "8px",
                }}
              >
                <span>
                  team up in up to 15-player crews! earn clan xp automatically from playing games, unlocking achievements, world records &amp; bank donations. top 3 clans earn golden crown tags in chat!
                </span>
                {!myClan && (
                  <button
                    type="button"
                    class="chat-auth-login-btn"
                    style={{ padding: "6px 12px", fontSize: "11.5px" }}
                    onClick={() => setTab("create")}
                  >
                    + create clan (100 coins)
                  </button>
                )}
              </div>

              {loading ? (
                <div class="chat-empty-state">
                  <p>loading clans...</p>
                </div>
              ) : clans.length === 0 ? (
                <div class="chat-empty-state">
                  <i class="fa-solid fa-shield-halved"></i>
                  <p>no cookie clans founded yet — create the #1 clan!</p>
                </div>
              ) : (
                clans.map((c) => {
                  const isMine = myClan?.id === c.id;
                  return (
                    <div
                      key={c.id}
                      style={{
                        padding: "12px 15px",
                        borderRadius: "13px",
                        backgroundColor: isMine ? "var(--bg-surface-5)" : "var(--bg-surface-3)",
                        border: `1px solid ${isMine ? c.color : "var(--bg-surface-10)"}`,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "12px",
                        flexWrap: "wrap",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: "12px", minWidth: 0 }}>
                        <span
                          style={{
                            fontWeight: 800,
                            fontSize: "15px",
                            width: "28px",
                            color:
                              c.rank === 1
                                ? "#facc15"
                                : c.rank === 2
                                ? "#cbd5e1"
                                : c.rank === 3
                                ? "#fb923c"
                                : "var(--color-sublabel)",
                          }}
                        >
                          #{c.rank}
                        </span>
                        <div
                          style={{
                            width: "36px",
                            height: "36px",
                            borderRadius: "10px",
                            backgroundColor: `${c.color}26`,
                            border: `1px solid ${c.color}66`,
                            color: c.color,
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            fontSize: "15px",
                            flexShrink: 0,
                          }}
                        >
                          <i class={`fa-solid ${c.icon || "fa-shield-halved"}`}></i>
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: "7px", flexWrap: "wrap" }}>
                            <ClanTagPill clan={c} />
                            <strong style={{ fontSize: "13.5px", color: "var(--text-primary)" }}>
                              {c.name}
                            </strong>
                            <span style={{ fontSize: "11px", color: "var(--color-sublabel)" }}>
                              lv {c.level} · {c.members.length}/15 members
                            </span>
                          </div>
                          <div style={{ fontSize: "11.5px", color: "var(--color-sublabel)", marginTop: "2px" }}>
                            {c.description}
                          </div>
                        </div>
                      </div>

                      <div style={{ display: "flex", alignItems: "center", gap: "10px", flexShrink: 0 }}>
                        <div style={{ textAlign: "right", fontSize: "11.5px" }}>
                          <div style={{ fontWeight: 700, color: "#fde047" }}>{c.xp.toLocaleString()} xp</div>
                          <div style={{ color: "var(--color-sublabel)" }}>
                            bank: {c.bankCoins.toLocaleString()} 🍪
                          </div>
                        </div>
                        {isMine ? (
                          <button
                            type="button"
                            class="chat-header-btn voice-active"
                            onClick={() => setTab("myclan")}
                          >
                            view
                          </button>
                        ) : !myClan && c.isOpen && c.members.length < 15 ? (
                          <button
                            type="button"
                            class="chat-auth-login-btn"
                            disabled={busy}
                            style={{ padding: "6px 12px", fontSize: "11.5px" }}
                            onClick={() => void handleJoinClan(c.id)}
                          >
                            join
                          </button>
                        ) : (
                          <span style={{ fontSize: "11px", color: "var(--color-sublabel)" }}>
                            {c.members.length >= 15 ? "full" : !c.isOpen ? "closed" : ""}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </>
          )}

          {tab === "myclan" && myClan && (
            <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
              <div
                style={{
                  padding: "16px",
                  borderRadius: "14px",
                  backgroundColor: "var(--bg-surface-4)",
                  border: `1px solid ${myClan.color}66`,
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: "12px",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                  <div
                    style={{
                      width: "44px",
                      height: "44px",
                      borderRadius: "12px",
                      backgroundColor: `${myClan.color}28`,
                      border: `1px solid ${myClan.color}`,
                      color: myClan.color,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontSize: "20px",
                    }}
                  >
                    <i class={`fa-solid ${myClan.icon || "fa-shield-halved"}`}></i>
                  </div>
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                      <ClanTagPill clan={myClan} />
                      <span style={{ fontSize: "16px", fontWeight: 700, color: "var(--text-primary)" }}>
                        {myClan.name}
                      </span>
                      <span style={{ fontSize: "11.5px", color: "#fde047", fontWeight: 700 }}>
                        rank #{myClan.rank} · lv {myClan.level}
                      </span>
                    </div>
                    <div style={{ fontSize: "12px", color: "var(--color-sublabel)", marginTop: "3px" }}>
                      {myClan.description}
                    </div>
                  </div>
                </div>
                <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    class="chat-auth-login-btn"
                    style={{ padding: "7px 14px", fontSize: "12px" }}
                    onClick={() => {
                      onOpenClanChat(myClan);
                      onClose();
                    }}
                  >
                    <i class="fa-solid fa-comments" style={{ marginRight: "6px" }}></i>
                    open clan chat
                  </button>
                  {isMyClanOwner && (
                    <button
                      type="button"
                      class="chat-header-btn"
                      disabled={busy}
                      onClick={() => void handleToggleOpenClan(!myClan.isOpen)}
                    >
                      <i class={`fa-solid ${myClan.isOpen ? "fa-lock-open" : "fa-lock"}`}></i>
                      <span>{myClan.isOpen ? "open to join" : "closed"}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    class="chat-header-btn danger"
                    disabled={busy}
                    onClick={() => void handleLeaveClan()}
                  >
                    leave clan
                  </button>
                </div>
              </div>

              {/* Clan Bank Donation Box */}
              <div
                style={{
                  padding: "14px 16px",
                  borderRadius: "14px",
                  backgroundColor: "var(--bg-surface-3)",
                  border: "1px solid var(--bg-surface-10)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: "10px",
                }}
              >
                <div>
                  <div style={{ fontSize: "13px", fontWeight: 700, color: "var(--text-primary)" }}>
                    <i class="fa-solid fa-vault" style={{ color: "#facc15", marginRight: "6px" }}></i>
                    clan bank: {myClan.bankCoins.toLocaleString()} coins · {myClan.xp.toLocaleString()} total xp
                  </div>
                  <div style={{ fontSize: "11px", color: "var(--color-sublabel)" }}>
                    donate cookie coins (balance: {myCoins}) to boost your clan's rank &amp; level!
                  </div>
                </div>
                <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                  {[25, 100, 250].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      class={`chat-header-btn ${donateAmount === preset ? "voice-active" : ""}`}
                      onClick={() => setDonateAmount(preset)}
                    >
                      {preset}
                    </button>
                  ))}
                  <button
                    type="button"
                    class="chat-auth-login-btn"
                    disabled={busy}
                    style={{ padding: "6px 12px", fontSize: "12px" }}
                    onClick={() => void handleDonate()}
                  >
                    donate {donateAmount} 🍪
                  </button>
                </div>
              </div>

              {/* Members Roster */}
              <div
                style={{
                  padding: "14px 16px",
                  borderRadius: "14px",
                  backgroundColor: "var(--bg-surface-3)",
                  border: "1px solid var(--bg-surface-10)",
                  display: "flex",
                  flexDirection: "column",
                  gap: "8px",
                }}
              >
                <div style={{ fontSize: "12.5px", fontWeight: 700, color: "var(--text-primary)" }}>
                  roster ({myClan.members.length}/15)
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: "8px" }}>
                  {myClan.members.map((m) => {
                    const isLeader = m.toLowerCase() === myClan.owner.toLowerCase();
                    return (
                      <div
                        key={m}
                        style={{
                          padding: "8px 10px",
                          borderRadius: "10px",
                          backgroundColor: "var(--bg-surface-4)",
                          border: "1px solid var(--bg-surface-10)",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: "6px",
                        }}
                      >
                        <span
                          style={{ fontSize: "12.5px", fontWeight: 600, cursor: "pointer", color: "var(--text-primary)" }}
                          onClick={() => {
                            onOpenUserProfile(m);
                            onClose();
                          }}
                        >
                          @{m} {isLeader && <i class="fa-solid fa-crown" style={{ color: "#facc15", fontSize: "10px" }}></i>}
                        </span>
                        {isMyClanOwner && !isLeader && (
                          <button
                            type="button"
                            title={`Kick @${m}`}
                            onClick={() => void handleKickMember(m)}
                            style={{
                              background: "none",
                              border: "none",
                              color: "#f87171",
                              cursor: "pointer",
                              fontSize: "11px",
                            }}
                          >
                            kick
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {tab === "create" && !myClan && (
            <form onSubmit={handleCreateClan} style={{ display: "flex", flexDirection: "column", gap: "11px" }}>
              <div style={{ fontSize: "12px", color: "var(--color-sublabel)" }}>
                founding a cookie clan costs <strong>100 cookie coins</strong> (your balance: <strong>{myCoins}</strong>). your `[TAG]` appears next to every member's name in chat!
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: "10px" }}>
                <div>
                  <label style={{ fontSize: "11.5px", color: "var(--color-sublabel)", display: "block", marginBottom: "4px" }}>
                    clan name (3-28 chars)
                  </label>
                  <input
                    type="text"
                    class="chat-mod-input"
                    placeholder="e.g. Cookie Crusaders"
                    maxLength={28}
                    value={newName}
                    onInput={(e) => setNewName((e.target as HTMLInputElement).value)}
                    required
                  />
                </div>
                <div>
                  <label style={{ fontSize: "11.5px", color: "var(--color-sublabel)", display: "block", marginBottom: "4px" }}>
                    clan [TAG] (2-5 chars)
                  </label>
                  <input
                    type="text"
                    class="chat-mod-input"
                    placeholder="COOK"
                    maxLength={5}
                    value={newTag}
                    onInput={(e) =>
                      setNewTag(
                        (e.target as HTMLInputElement).value.toUpperCase().replace(/[^A-Z0-9]/g, ""),
                      )
                    }
                    required
                  />
                </div>
              </div>
              <div>
                <label style={{ fontSize: "11.5px", color: "var(--color-sublabel)", display: "block", marginBottom: "4px" }}>
                  clan motto / description
                </label>
                <input
                  type="text"
                  class="chat-mod-input"
                  placeholder="grinding top scores & dominating leaderboards..."
                  maxLength={140}
                  value={newDesc}
                  onInput={(e) => setNewDesc((e.target as HTMLInputElement).value)}
                />
              </div>
              <div style={{ display: "flex", gap: "16px", flexWrap: "wrap", alignItems: "center" }}>
                <div>
                  <div style={{ fontSize: "11.5px", color: "var(--color-sublabel)", marginBottom: "5px" }}>
                    tag color
                  </div>
                  <div style={{ display: "flex", gap: "6px" }}>
                    {CLAN_COLORS.map((col) => (
                      <button
                        key={col}
                        type="button"
                        onClick={() => setNewColor(col)}
                        style={{
                          width: "24px",
                          height: "24px",
                          borderRadius: "50%",
                          backgroundColor: col,
                          border: newColor === col ? "2px solid #fff" : "1px solid rgba(255,255,255,0.2)",
                          cursor: "pointer",
                        }}
                      />
                    ))}
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: "11.5px", color: "var(--color-sublabel)", marginBottom: "5px" }}>
                    crest icon
                  </div>
                  <div style={{ display: "flex", gap: "6px" }}>
                    {CLAN_ICONS.map((ic) => (
                      <button
                        key={ic}
                        type="button"
                        onClick={() => setNewIcon(ic)}
                        style={{
                          width: "28px",
                          height: "28px",
                          borderRadius: "8px",
                          backgroundColor: newIcon === ic ? `${newColor}33` : "var(--bg-surface-4)",
                          border: `1px solid ${newIcon === ic ? newColor : "var(--bg-surface-10)"}`,
                          color: newIcon === ic ? newColor : "var(--text-primary)",
                          cursor: "pointer",
                        }}
                      >
                        <i class={`fa-solid ${ic}`}></i>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12px", color: "var(--text-primary)", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={newIsOpen}
                  onChange={(e) => setNewIsOpen(e.currentTarget.checked)}
                />
                <span>open clan (anyone can join up to 15 members)</span>
              </label>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "4px" }}>
                <button type="button" class="chat-header-btn" onClick={() => setTab("leaderboard")}>
                  cancel
                </button>
                <button type="submit" class="chat-auth-login-btn" disabled={busy}>
                  {busy ? "creating..." : "create clan (100 🍪)"}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
