import { useState, useEffect, useCallback, useRef } from "preact/hooks";
import {
  formatCookieCoins,
  getCookieCoins,
  parseCoinAmountInput,
  spendCookieCoins,
} from "../core/cookieCoins.ts";

export interface ClanBadgeInfo {
  id: string;
  tag: string;
  name: string;
  color: string;
  icon?: string;
  rank?: number;
  level?: number;
}

export interface ClanBankRequest {
  id: string;
  username: string;
  amount: number;
  reason?: string;
  createdAt: number;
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
  memberXp?: Record<string, number>;
  memberCount?: number;
  maxMembers?: number;
  isOpen: boolean;
  xp: number;
  level: number;
  rank: number;
  bankCoins: number;
  bankRequests?: ClanBankRequest[];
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
        backgroundColor: `${c}22`,
        border: `1px solid ${isTop3 ? "#facc15" : `${c}70`}`,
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
  isSiteOwner = false,
  onClose,
  onOpenClanChat,
  onOpenUserProfile,
  onClanStateChanged,
}: {
  cloudUser: string | null;
  isSiteOwner?: boolean;
  onClose: () => void;
  onOpenClanChat: (clan: CookieClanSummary) => void;
  onOpenUserProfile: (username: string) => void;
  onClanStateChanged?: (
    myClan: CookieClanSummary | null,
    allClans: CookieClanSummary[],
    didMutate?: boolean,
  ) => void;
}) {
  const [tab, setTab] = useState<"leaderboard" | "myclan" | "create">("leaderboard");
  const [clans, setClans] = useState<CookieClanSummary[]>([]);
  const [myClan, setMyClan] = useState<CookieClanSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [successMsg, setSuccessMsg] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedClanId, setExpandedClanId] = useState<string | null>(null);

  // Create form
  const [newName, setNewName] = useState("");
  const [newTag, setNewTag] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newColor, setNewColor] = useState("#f59e0b");
  const [newIcon, setNewIcon] = useState("fa-shield-halved");
  const [newIsOpen, setNewIsOpen] = useState(true);

  // Leader edit state
  const [editingInfo, setEditingInfo] = useState(false);
  const [editDesc, setEditDesc] = useState("");
  const [editColor, setEditColor] = useState("#f59e0b");
  const [editIcon, setEditIcon] = useState("fa-shield-halved");

  // Donate & Bank Request state
  const [donateInput, setDonateInput] = useState("100");
  const [myCoins, setMyCoins] = useState(() => getCookieCoins());
  const parsedDonateAmount = parseCoinAmountInput(donateInput);
  const [bankReqInput, setBankReqInput] = useState("");
  const [bankReqReason, setBankReqReason] = useState("");
  const parsedBankReqAmount = parseCoinAmountInput(bankReqInput);

  const onClanStateChangedRef = useRef(onClanStateChanged);
  onClanStateChangedRef.current = onClanStateChanged;
  const lastNotifiedSigRef = useRef<string>("");

  const notifyParent = useCallback(
    (mine: CookieClanSummary | null, list: CookieClanSummary[], didMutate = false) => {
      const sig = mine
        ? `${mine.id}:${mine.xp}:${mine.bankCoins}:${mine.members.length}:${mine.rank}:${mine.isOpen}:${mine.color}:${mine.icon}:${mine.description}:${mine.bankRequests?.length || 0}`
        : "none";
      if (!didMutate && sig === lastNotifiedSigRef.current) return;
      lastNotifiedSigRef.current = sig;
      onClanStateChangedRef.current?.(mine, list, didMutate);
    },
    [],
  );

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
        notifyParent(mine, list, false);
      }
    } catch {}
    setLoading(false);
  }, [notifyParent]);

  useEffect(() => {
    void refreshClans();
    const syncCoins = () => setMyCoins(getCookieCoins());
    window.addEventListener("cookie-coins-updated", syncCoins);
    return () => window.removeEventListener("cookie-coins-updated", syncCoins);
  }, [refreshClans]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (tab === "myclan" && !myClan && !loading) {
      setTab("create");
    } else if (tab === "create" && myClan) {
      setTab("myclan");
    }
  }, [tab, myClan, loading]);

  const handleCreateClan = async (e: Event) => {
    e.preventDefault();
    if (busy) return;
    setErrorMsg("");
    setSuccessMsg("");
    if (!cloudUser) {
      setErrorMsg("Sign in to CloudSync first to create a clan.");
      return;
    }
    const CREATE_COST = 100;
    if (getCookieCoins() < CREATE_COST) {
      setErrorMsg(`Creating a Cookie Clan costs ${CREATE_COST} coins (you have ${getCookieCoins()}).`);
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
        setErrorMsg(data?.error || "Failed to create clan");
        setBusy(false);
        return;
      }
      spendCookieCoins(CREATE_COST);
      setMyCoins(getCookieCoins());
      const nextList = Array.isArray(data.clans) ? data.clans : clans;
      setMyClan(data.clan || null);
      setClans(nextList);
      notifyParent(data.clan || null, nextList, true);
      setSuccessMsg(`Created [${data.clan?.tag}] ${data.clan?.name}!`);
      setTab("myclan");
    } catch {
      setErrorMsg("Network error while creating clan");
    }
    setBusy(false);
  };

  const handleJoinClan = async (clanId: string) => {
    if (busy) return;
    setErrorMsg("");
    setSuccessMsg("");
    if (!cloudUser) {
      setErrorMsg("Sign in to CloudSync first to join a clan.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/clans/join", {
        method: "POST",
        headers: getAuthHeaders(),
        body: JSON.stringify({ clanId }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        setErrorMsg(data?.error || "Could not join clan");
      } else {
        const nextList = Array.isArray(data.clans) ? data.clans : clans;
        setMyClan(data.clan || null);
        setClans(nextList);
        notifyParent(data.clan || null, nextList, true);
        setSuccessMsg(`Joined [${data.clan?.tag}] ${data.clan?.name}!`);
        setTab("myclan");
      }
    } catch {
      setErrorMsg("Network error while joining clan");
    }
    setBusy(false);
  };

  const handleLeaveClan = async () => {
    if (busy || !myClan) return;
    setErrorMsg("");
    setSuccessMsg("");
    setBusy(true);
    try {
      const res = await fetch("/api/clans/leave", {
        method: "POST",
        headers: getAuthHeaders(),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        const nextList = Array.isArray(data.clans) ? data.clans : [];
        setMyClan(null);
        setClans(nextList);
        setEditingInfo(false);
        notifyParent(null, nextList, true);
        setSuccessMsg("Left clan.");
        setTab("leaderboard");
      } else {
        setErrorMsg(data?.error || "Could not leave clan");
      }
    } catch {
      setErrorMsg("Network error");
    }
    setBusy(false);
  };

  const handleDonate = async () => {
    if (busy || !myClan) return;
    setErrorMsg("");
    setSuccessMsg("");
    const amt = parseCoinAmountInput(donateInput);
    if (amt < 1) {
      setErrorMsg("Enter a valid coin amount (e.g. 250, 50k, 1t).");
      return;
    }
    if (!isSiteOwner && getCookieCoins() < amt) {
      setErrorMsg(`Not enough Cookie Coins (balance: ${formatCookieCoins(getCookieCoins())}).`);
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
        if (!isSiteOwner) {
          spendCookieCoins(amt);
          setMyCoins(getCookieCoins());
        }
        const nextList = Array.isArray(data.clans) ? data.clans : clans;
        setMyClan(data.clan || null);
        setClans(nextList);
        notifyParent(data.clan || null, nextList, true);
        setSuccessMsg(
          `Added ${formatCookieCoins(amt)} coins to clan bank (+${(data.bonusXp || 0).toLocaleString()} Clan XP)!`
        );
      } else {
        setErrorMsg(data?.error || "Donation failed");
      }
    } catch {
      setErrorMsg("Network error");
    }
    setBusy(false);
  };

  const handleToggleOpenClan = async (nextOpen: boolean) => {
    if (busy || !myClan) return;
    setErrorMsg("");
    setBusy(true);
    try {
      const res = await fetch("/api/clans/manage", {
        method: "POST",
        headers: getAuthHeaders(),
        body: JSON.stringify({ action: "toggle-open", isOpen: nextOpen }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        const nextList = Array.isArray(data.clans) ? data.clans : clans;
        setMyClan(data.clan || null);
        setClans(nextList);
        notifyParent(data.clan || null, nextList, true);
      } else {
        setErrorMsg(data?.error || "Failed to update clan status");
      }
    } catch {}
    setBusy(false);
  };

  const handleSaveClanInfo = async (e: Event) => {
    e.preventDefault();
    if (busy || !myClan) return;
    setErrorMsg("");
    setSuccessMsg("");
    setBusy(true);
    try {
      const res = await fetch("/api/clans/manage", {
        method: "POST",
        headers: getAuthHeaders(),
        body: JSON.stringify({
          action: "update-info",
          description: editDesc.trim(),
          color: editColor,
          icon: editIcon,
        }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        const nextList = Array.isArray(data.clans) ? data.clans : clans;
        setMyClan(data.clan || null);
        setClans(nextList);
        setEditingInfo(false);
        notifyParent(data.clan || null, nextList, true);
        setSuccessMsg("Updated clan crest & motto.");
      } else {
        setErrorMsg(data?.error || "Failed to update clan");
      }
    } catch {
      setErrorMsg("Network error");
    }
    setBusy(false);
  };

  const handleKickMember = async (targetUsername: string) => {
    if (busy || !myClan) return;
    setErrorMsg("");
    setBusy(true);
    try {
      const res = await fetch("/api/clans/manage", {
        method: "POST",
        headers: getAuthHeaders(),
        body: JSON.stringify({ action: "kick", targetUsername }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        const nextList = Array.isArray(data.clans) ? data.clans : clans;
        setMyClan(data.clan || null);
        setClans(nextList);
        notifyParent(data.clan || null, nextList, true);
      } else {
        setErrorMsg(data?.error || "Could not kick member");
      }
    } catch {}
    setBusy(false);
  };

  const handleRequestFromBank = async () => {
    if (busy || !myClan) return;
    setErrorMsg("");
    setSuccessMsg("");
    const amt = parseCoinAmountInput(bankReqInput);
    if (amt < 1) {
      setErrorMsg("Enter a valid request amount (e.g. 500, 50k, 1t).");
      return;
    }
    if (amt > myClan.bankCoins) {
      setErrorMsg(`Clan bank only has ${formatCookieCoins(myClan.bankCoins)} coins available.`);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/clans/bank-request", {
        method: "POST",
        headers: getAuthHeaders(),
        body: JSON.stringify({ amount: amt, reason: bankReqReason.trim() }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        const nextList = Array.isArray(data.clans) ? data.clans : clans;
        setMyClan(data.clan || null);
        setClans(nextList);
        notifyParent(data.clan || null, nextList, true);
        setBankReqInput("");
        setBankReqReason("");
        setSuccessMsg(`Requested ${formatCookieCoins(amt)} coins from @${myClan.owner}!`);
      } else {
        setErrorMsg(data?.error || "Could not submit bank request");
      }
    } catch {
      setErrorMsg("Network error");
    }
    setBusy(false);
  };

  const handleResolveBankRequest = async (
    requestId: string,
    approve: boolean,
    reqUser: string,
    reqAmt: number
  ) => {
    if (busy || !myClan) return;
    setErrorMsg("");
    setSuccessMsg("");
    setBusy(true);
    try {
      const res = await fetch("/api/clans/manage", {
        method: "POST",
        headers: getAuthHeaders(),
        body: JSON.stringify({
          action: approve ? "approve-bank-request" : "deny-bank-request",
          requestId,
        }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        const nextList = Array.isArray(data.clans) ? data.clans : clans;
        setMyClan(data.clan || null);
        setClans(nextList);
        notifyParent(data.clan || null, nextList, true);
        setSuccessMsg(
          approve
            ? `Sent ${formatCookieCoins(reqAmt)} coins from the clan bank to @${reqUser}!`
            : `Removed bank request from @${reqUser}.`
        );
      } else {
        setErrorMsg(data?.error || "Failed to update bank request");
      }
    } catch {
      setErrorMsg("Network error");
    }
    setBusy(false);
  };

  const handleAdminDeleteClan = async (clanId: string, clanName: string) => {
    if (busy || !isSiteOwner) return;
    setErrorMsg("");
    setSuccessMsg("");
    setBusy(true);
    try {
      const res = await fetch("/api/clans/manage", {
        method: "POST",
        headers: getAuthHeaders(),
        body: JSON.stringify({ action: "admin-delete", clanId }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        const nextList = Array.isArray(data.clans) ? data.clans : clans.filter((x) => x.id !== clanId);
        const nextMine = data.clan ?? (myClan?.id === clanId ? null : myClan);
        setMyClan(nextMine);
        setClans(nextList);
        notifyParent(nextMine, nextList, true);
        setSuccessMsg(`Deleted clan "${clanName}".`);
      } else {
        setErrorMsg(data?.error || "Could not delete clan");
      }
    } catch {
      setErrorMsg("Network error");
    }
    setBusy(false);
  };

  const isMyClanOwner = Boolean(
    myClan && cloudUser && myClan.owner.toLowerCase() === cloudUser.toLowerCase(),
  );

  const filteredClans = searchQuery.trim()
    ? clans.filter((c) => {
        const q = searchQuery.trim().toLowerCase();
        return (
          c.name.toLowerCase().includes(q) ||
          c.tag.toLowerCase().includes(q) ||
          c.description.toLowerCase().includes(q) ||
          c.owner.toLowerCase().includes(q)
        );
      })
    : clans;

  const nextLevelXp = myClan ? myClan.level * myClan.level * 120 : 120;
  const prevLevelXp = myClan && myClan.level > 1 ? (myClan.level - 1) * (myClan.level - 1) * 120 : 0;
  const levelProgressPct = myClan
    ? Math.min(100, Math.max(4, Math.round(((myClan.xp - prevLevelXp) / Math.max(1, nextLevelXp - prevLevelXp)) * 100)))
    : 0;

  return (
    <div
      class="chat-profile-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        class="chat-staff-modal"
        style={{
          maxWidth: "660px",
          width: "95%",
          maxHeight: "84vh",
          display: "flex",
          flexDirection: "column",
          padding: "18px 20px",
          boxSizing: "border-box",
        }}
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
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "15.5px", fontWeight: 700 }}>
            <i class="fa-solid fa-shield-halved" style={{ color: "#f59e0b" }}></i>
            <span>Cookie Clans</span>
            {myClan && <ClanTagPill clan={myClan} />}
          </div>
          <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" }}>
            <button
              type="button"
              class={`chat-header-btn ${tab === "leaderboard" ? "voice-active" : ""}`}
              onClick={() => {
                setErrorMsg("");
                setSuccessMsg("");
                setTab("leaderboard");
              }}
            >
              <i class="fa-solid fa-trophy"></i>
              <span>Leaderboard</span>
            </button>
            <button
              type="button"
              class={`chat-header-btn ${tab === "myclan" || tab === "create" ? "voice-active" : ""}`}
              onClick={() => {
                setErrorMsg("");
                setSuccessMsg("");
                setTab(myClan ? "myclan" : "create");
              }}
            >
              <i class={`fa-solid ${myClan ? "fa-users" : "fa-plus"}`}></i>
              <span>{myClan ? "My Clan" : "Create Clan"}</span>
            </button>
            <button
              type="button"
              class="chat-header-btn"
              title="Refresh clans"
              disabled={loading}
              onClick={() => void refreshClans()}
            >
              <i class={`fa-solid fa-rotate-right ${loading ? "fa-spin" : ""}`}></i>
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
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "8px",
              backgroundColor: errorMsg ? "rgba(239,68,68,0.14)" : "rgba(34,197,94,0.14)",
              color: errorMsg ? "#fca5a5" : "#86efac",
              border: `1px solid ${errorMsg ? "rgba(239,68,68,0.32)" : "rgba(34,197,94,0.32)"}`,
            }}
          >
            <span>{errorMsg || successMsg}</span>
            <button
              type="button"
              onClick={() => {
                setErrorMsg("");
                setSuccessMsg("");
              }}
              style={{
                background: "none",
                border: "none",
                color: "inherit",
                cursor: "pointer",
                padding: "0 4px",
                fontSize: "12px",
              }}
            >
              <i class="fa-solid fa-xmark"></i>
            </button>
          </div>
        )}

        <div
          style={{
            overflowY: "auto",
            flex: 1,
            paddingTop: "12px",
            display: "flex",
            flexDirection: "column",
            gap: "10px",
          }}
        >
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
                <span style={{ flex: "1 1 280px", lineHeight: 1.4 }}>
                  Team up in 15-player squads. Earn Clan XP from playing games, achievements, world records, and bank donations. Top 3 clans earn crown tags in chat.
                </span>
                <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                  {clans.length > 3 && (
                    <input
                      type="text"
                      class="chat-mod-input"
                      placeholder="Filter clans..."
                      value={searchQuery}
                      onInput={(e) => setSearchQuery((e.target as HTMLInputElement).value)}
                      style={{ width: "140px", padding: "5px 9px", fontSize: "11.5px" }}
                    />
                  )}
                  {!myClan && (
                    <button
                      type="button"
                      class="chat-auth-login-btn"
                      style={{ padding: "6px 12px", fontSize: "11.5px", whiteSpace: "nowrap" }}
                      onClick={() => setTab("create")}
                    >
                      + Create Clan (100 coins)
                    </button>
                  )}
                </div>
              </div>

              {loading && clans.length === 0 ? (
                <div class="chat-empty-state">
                  <p>Loading clans...</p>
                </div>
              ) : filteredClans.length === 0 ? (
                <div class="chat-empty-state">
                  <i class="fa-solid fa-shield-halved"></i>
                  <p>
                    {clans.length === 0
                      ? "No Cookie Clans founded yet — start the #1 clan!"
                      : "No clans match your search."}
                  </p>
                </div>
              ) : (
                filteredClans.map((c) => {
                  const isMine = myClan?.id === c.id;
                  const isExpanded = expandedClanId === c.id;
                  return (
                    <div
                      key={c.id}
                      style={{
                        padding: "11px 14px",
                        borderRadius: "12px",
                        backgroundColor: isMine ? "var(--bg-surface-5)" : "var(--bg-surface-3)",
                        border: `1px solid ${isMine ? c.color : "var(--bg-surface-10)"}`,
                        display: "flex",
                        flexDirection: "column",
                        gap: "8px",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: "12px",
                          flexWrap: "wrap",
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: "11px",
                            minWidth: 0,
                            flex: 1,
                            cursor: "pointer",
                          }}
                          onClick={() => setExpandedClanId(isExpanded ? null : c.id)}
                        >
                          <span
                            style={{
                              fontWeight: 800,
                              fontSize: "14px",
                              width: "26px",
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
                              backgroundColor: `${c.color}22`,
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
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: "7px", flexWrap: "wrap" }}>
                              <ClanTagPill clan={c} />
                              <strong style={{ fontSize: "13.5px", color: "var(--text-primary)" }}>
                                {c.name}
                              </strong>
                              <span style={{ fontSize: "11px", color: "var(--color-sublabel)" }}>
                                Lv {c.level} · {c.members.length}/15
                              </span>
                            </div>
                            <div
                              style={{
                                fontSize: "11.5px",
                                color: "var(--color-sublabel)",
                                marginTop: "2px",
                                whiteSpace: "nowrap",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                              }}
                            >
                              {c.description}
                            </div>
                          </div>
                        </div>

                        <div style={{ display: "flex", alignItems: "center", gap: "10px", flexShrink: 0 }}>
                          <div style={{ textAlign: "right", fontSize: "11.5px" }}>
                            <div style={{ fontWeight: 700, color: "#fde047" }}>{c.xp.toLocaleString()} XP</div>
                            <div style={{ color: "var(--color-sublabel)", fontSize: "10.5px" }}>
                              Bank: {formatCookieCoins(c.bankCoins)} coins
                            </div>
                          </div>
                          {isMine ? (
                            <button
                              type="button"
                              class="chat-header-btn voice-active"
                              onClick={() => setTab("myclan")}
                            >
                              Manage
                            </button>
                          ) : !myClan && c.isOpen && c.members.length < 15 ? (
                            <button
                              type="button"
                              class="chat-auth-login-btn"
                              disabled={busy}
                              style={{ padding: "6px 12px", fontSize: "11.5px" }}
                              onClick={() => void handleJoinClan(c.id)}
                            >
                              Join
                            </button>
                          ) : (
                            <span
                              style={{
                                fontSize: "10.5px",
                                color: "var(--color-sublabel)",
                                padding: "3px 7px",
                                borderRadius: "6px",
                                backgroundColor: "var(--bg-surface-4)",
                              }}
                            >
                              {c.members.length >= 15 ? "Full" : !c.isOpen ? "Closed" : "Member"}
                            </span>
                          )}
                          {isSiteOwner && (
                            <button
                              type="button"
                              class="chat-header-btn"
                              title={`Owner: delete [${c.tag}] ${c.name}`}
                              disabled={busy}
                              style={{ color: "#f87171", borderColor: "rgba(239,68,68,0.35)" }}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleAdminDeleteClan(c.id, c.name);
                              }}
                            >
                              <i class="fa-solid fa-trash"></i>
                            </button>
                          )}
                        </div>
                      </div>

                      {isExpanded && (
                        <div
                          style={{
                            paddingTop: "8px",
                            borderTop: "1px solid var(--bg-surface-10)",
                            display: "flex",
                            flexWrap: "wrap",
                            gap: "6px",
                            alignItems: "center",
                            fontSize: "11px",
                            color: "var(--color-sublabel)",
                          }}
                        >
                          <span style={{ fontWeight: 600 }}>Members ({c.members.length}/15):</span>
                          {c.members.map((m) => (
                            <span
                              key={m}
                              onClick={() => {
                                onOpenUserProfile(m);
                                onClose();
                              }}
                              style={{
                                padding: "2px 8px",
                                borderRadius: "6px",
                                backgroundColor: "var(--bg-surface-4)",
                                color: "var(--text-primary)",
                                cursor: "pointer",
                                fontWeight: m.toLowerCase() === c.owner.toLowerCase() ? 700 : 500,
                              }}
                            >
                              @{m}
                              {m.toLowerCase() === c.owner.toLowerCase() ? " ★" : ""}
                            </span>
                          ))}
                        </div>
                      )}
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
                  padding: "15px 16px",
                  borderRadius: "14px",
                  backgroundColor: "var(--bg-surface-4)",
                  border: `1px solid ${myClan.color}66`,
                  display: "flex",
                  flexDirection: "column",
                  gap: "12px",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: "12px",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "12px", minWidth: 0 }}>
                    <div
                      style={{
                        width: "44px",
                        height: "44px",
                        borderRadius: "12px",
                        backgroundColor: `${myClan.color}24`,
                        border: `1px solid ${myClan.color}`,
                        color: myClan.color,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontSize: "19px",
                        flexShrink: 0,
                      }}
                    >
                      <i class={`fa-solid ${myClan.icon || "fa-shield-halved"}`}></i>
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                        <ClanTagPill clan={myClan} />
                        <span style={{ fontSize: "15.5px", fontWeight: 700, color: "var(--text-primary)" }}>
                          {myClan.name}
                        </span>
                        <span style={{ fontSize: "11.5px", color: "#fde047", fontWeight: 700 }}>
                          Rank #{myClan.rank} · Lv {myClan.level}
                        </span>
                      </div>
                      <div style={{ fontSize: "12px", color: "var(--color-sublabel)", marginTop: "3px" }}>
                        {myClan.description}
                      </div>
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: "7px", flexWrap: "wrap" }}>
                    <button
                      type="button"
                      class="chat-auth-login-btn"
                      style={{ padding: "7px 13px", fontSize: "12px" }}
                      onClick={() => {
                        onOpenClanChat(myClan);
                        onClose();
                      }}
                    >
                      <i class="fa-solid fa-comments" style={{ marginRight: "6px" }}></i>
                      Clan Chat
                    </button>
                    {isMyClanOwner && (
                      <>
                        <button
                          type="button"
                          class="chat-header-btn"
                          disabled={busy}
                          onClick={() => {
                            if (!editingInfo) {
                              setEditDesc(myClan.description || "");
                              setEditColor(myClan.color || "#f59e0b");
                              setEditIcon(myClan.icon || "fa-shield-halved");
                            }
                            setEditingInfo((v) => !v);
                          }}
                        >
                          <i class="fa-solid fa-pen"></i>
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          class="chat-header-btn"
                          disabled={busy}
                          onClick={() => void handleToggleOpenClan(!myClan.isOpen)}
                        >
                          <i class={`fa-solid ${myClan.isOpen ? "fa-lock-open" : "fa-lock"}`}></i>
                          <span>{myClan.isOpen ? "Open" : "Closed"}</span>
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      class="chat-header-btn danger"
                      disabled={busy}
                      onClick={() => void handleLeaveClan()}
                    >
                      Leave
                    </button>
                  </div>
                </div>

                {/* Level XP Progress Bar */}
                <div>
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      fontSize: "10.5px",
                      color: "var(--color-sublabel)",
                      marginBottom: "4px",
                    }}
                  >
                    <span>Level {myClan.level} Progress</span>
                    <span>
                      {myClan.xp.toLocaleString()} / {nextLevelXp.toLocaleString()} XP
                    </span>
                  </div>
                  <div
                    style={{
                      height: "6px",
                      borderRadius: "999px",
                      backgroundColor: "var(--bg-surface-10)",
                      overflow: "hidden",
                    }}
                  >
                    <div
                      style={{
                        height: "100%",
                        width: `${levelProgressPct}%`,
                        backgroundColor: myClan.color || "#f59e0b",
                        borderRadius: "999px",
                      }}
                    />
                  </div>
                </div>

                {isMyClanOwner && editingInfo && (
                  <form
                    onSubmit={handleSaveClanInfo}
                    style={{
                      paddingTop: "10px",
                      borderTop: "1px solid var(--bg-surface-10)",
                      display: "flex",
                      flexDirection: "column",
                      gap: "10px",
                    }}
                  >
                    <input
                      type="text"
                      class="chat-mod-input"
                      placeholder="Clan motto / description"
                      maxLength={140}
                      value={editDesc}
                      onInput={(e) => setEditDesc((e.target as HTMLInputElement).value)}
                    />
                    <div style={{ display: "flex", gap: "14px", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
                      <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                        {CLAN_COLORS.map((col) => (
                          <button
                            key={col}
                            type="button"
                            onClick={() => setEditColor(col)}
                            style={{
                              width: "20px",
                              height: "20px",
                              borderRadius: "50%",
                              backgroundColor: col,
                              border: editColor === col ? "2px solid #fff" : "1px solid rgba(255,255,255,0.2)",
                              cursor: "pointer",
                            }}
                          />
                        ))}
                      </div>
                      <div style={{ display: "flex", gap: "5px", alignItems: "center" }}>
                        {CLAN_ICONS.map((ic) => (
                          <button
                            key={ic}
                            type="button"
                            onClick={() => setEditIcon(ic)}
                            style={{
                              width: "26px",
                              height: "26px",
                              borderRadius: "7px",
                              backgroundColor: editIcon === ic ? `${editColor}33` : "var(--bg-surface-3)",
                              border: `1px solid ${editIcon === ic ? editColor : "var(--bg-surface-10)"}`,
                              color: editIcon === ic ? editColor : "var(--text-primary)",
                              cursor: "pointer",
                            }}
                          >
                            <i class={`fa-solid ${ic}`}></i>
                          </button>
                        ))}
                      </div>
                      <div style={{ display: "flex", gap: "6px" }}>
                        <button type="button" class="chat-header-btn" onClick={() => setEditingInfo(false)}>
                          Cancel
                        </button>
                        <button type="submit" class="chat-auth-login-btn" disabled={busy} style={{ padding: "5px 12px", fontSize: "11.5px" }}>
                          Save
                        </button>
                      </div>
                    </div>
                  </form>
                )}
              </div>

              {/* Clan Bank Donation Box */}
              <div
                style={{
                  padding: "13px 16px",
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
                    Clan Bank: {formatCookieCoins(myClan.bankCoins)} coins
                  </div>
                  <div style={{ fontSize: "11px", color: "var(--color-sublabel)" }}>
                    Add any custom amount (your balance:{" "}
                    {isSiteOwner ? "unlimited (owner)" : formatCookieCoins(myCoins)}) — supports 50k, 10m, 1t, etc.
                  </div>
                </div>
                <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" }}>
                  {["100", "1k", "10k", ...(isSiteOwner ? ["1m", "1t"] : [])].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      class={`chat-header-btn ${parsedDonateAmount === parseCoinAmountInput(preset) ? "voice-active" : ""}`}
                      onClick={() => setDonateInput(preset)}
                    >
                      {preset}
                    </button>
                  ))}
                  {!isSiteOwner && myCoins > 0 && (
                    <button
                      type="button"
                      class={`chat-header-btn ${parsedDonateAmount === myCoins ? "voice-active" : ""}`}
                      onClick={() => setDonateInput(String(myCoins))}
                    >
                      Max
                    </button>
                  )}
                  <input
                    type="text"
                    class="chat-mod-input"
                    placeholder="Custom (e.g. 500, 50k, 1t)"
                    value={donateInput}
                    onInput={(e) => setDonateInput((e.target as HTMLInputElement).value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleDonate();
                      }
                    }}
                    style={{ width: "155px", padding: "6px 10px", fontSize: "12px" }}
                  />
                  <button
                    type="button"
                    class="chat-auth-login-btn"
                    disabled={busy || parsedDonateAmount < 1 || (!isSiteOwner && myCoins < parsedDonateAmount)}
                    style={{ padding: "6px 12px", fontSize: "12px" }}
                    onClick={() => void handleDonate()}
                  >
                    {parsedDonateAmount >= 1 ? `Add ${formatCookieCoins(parsedDonateAmount)} coins` : "Add coins"}
                  </button>
                </div>

                {/* Request Coins From Clan Owner */}
                <div
                  style={{
                    width: "100%",
                    paddingTop: "10px",
                    marginTop: "4px",
                    borderTop: "1px solid var(--bg-surface-10)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "8px",
                  }}
                >
                  <div style={{ fontSize: "12px", fontWeight: 700, color: "var(--text-primary)" }}>
                    <i class="fa-solid fa-hand-holding-dollar" style={{ color: "#38bdf8", marginRight: "6px" }}></i>
                    Request from Clan Bank
                    <span style={{ fontWeight: 400, color: "var(--color-sublabel)", marginLeft: "6px", fontSize: "11px" }}>
                      (approved by @{myClan.owner})
                    </span>
                  </div>
                  <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" }}>
                    <input
                      type="text"
                      class="chat-mod-input"
                      placeholder="Amount (e.g. 500, 50k, 1t)"
                      value={bankReqInput}
                      onInput={(e) => setBankReqInput((e.target as HTMLInputElement).value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleRequestFromBank();
                        }
                      }}
                      style={{ width: "165px", padding: "6px 10px", fontSize: "12px" }}
                    />
                    <input
                      type="text"
                      class="chat-mod-input"
                      placeholder="Reason (optional)"
                      maxLength={80}
                      value={bankReqReason}
                      onInput={(e) => setBankReqReason((e.target as HTMLInputElement).value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleRequestFromBank();
                        }
                      }}
                      style={{ flex: 1, minWidth: "140px", padding: "6px 10px", fontSize: "12px" }}
                    />
                    <button
                      type="button"
                      class="chat-header-btn voice-active"
                      disabled={busy || parsedBankReqAmount < 1 || parsedBankReqAmount > myClan.bankCoins}
                      onClick={() => void handleRequestFromBank()}
                    >
                      <i class="fa-solid fa-paper-plane"></i>
                      <span>
                        {parsedBankReqAmount >= 1
                          ? `Request ${formatCookieCoins(parsedBankReqAmount)}`
                          : "Request"}
                      </span>
                    </button>
                  </div>

                  {Array.isArray(myClan.bankRequests) && myClan.bankRequests.length > 0 && (
                    <div style={{ display: "flex", flexDirection: "column", gap: "6px", marginTop: "2px" }}>
                      <div style={{ fontSize: "11px", fontWeight: 700, color: "var(--color-sublabel)" }}>
                        Pending Requests ({myClan.bankRequests.length})
                      </div>
                      {myClan.bankRequests.map((reqItem) => {
                        const isMineReq =
                          Boolean(cloudUser && reqItem.username.toLowerCase() === cloudUser.toLowerCase());
                        return (
                          <div
                            key={reqItem.id}
                            style={{
                              padding: "8px 10px",
                              borderRadius: "10px",
                              backgroundColor: "var(--bg-surface-4)",
                              border: "1px solid var(--bg-surface-10)",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: "8px",
                              flexWrap: "wrap",
                            }}
                          >
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div style={{ fontSize: "12px", fontWeight: 700, color: "var(--text-primary)" }}>
                                @{reqItem.username} requested{" "}
                                <span style={{ color: "#facc15" }}>
                                  {formatCookieCoins(reqItem.amount)} coins
                                </span>
                              </div>
                              {reqItem.reason && (
                                <div style={{ fontSize: "11px", color: "var(--color-sublabel)" }}>
                                  &ldquo;{reqItem.reason}&rdquo;
                                </div>
                              )}
                            </div>
                            <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                              {isMyClanOwner && (
                                <>
                                  <button
                                    type="button"
                                    class="chat-auth-login-btn"
                                    disabled={busy || reqItem.amount > myClan.bankCoins}
                                    style={{
                                      padding: "4px 10px",
                                      fontSize: "11px",
                                      backgroundColor: "#22c55e",
                                      color: "#052e16",
                                    }}
                                    onClick={() =>
                                      void handleResolveBankRequest(
                                        reqItem.id,
                                        true,
                                        reqItem.username,
                                        reqItem.amount
                                      )
                                    }
                                  >
                                    <i class="fa-solid fa-check"></i> Approve
                                  </button>
                                  <button
                                    type="button"
                                    class="chat-header-btn"
                                    disabled={busy}
                                    style={{
                                      padding: "4px 9px",
                                      fontSize: "11px",
                                      color: "#f87171",
                                      borderColor: "rgba(239,68,68,0.35)",
                                    }}
                                    onClick={() =>
                                      void handleResolveBankRequest(
                                        reqItem.id,
                                        false,
                                        reqItem.username,
                                        reqItem.amount
                                      )
                                    }
                                  >
                                    <i class="fa-solid fa-xmark"></i> Deny
                                  </button>
                                </>
                              )}
                              {!isMyClanOwner && isMineReq && (
                                <button
                                  type="button"
                                  class="chat-header-btn"
                                  disabled={busy}
                                  style={{ padding: "4px 9px", fontSize: "11px", color: "#f87171" }}
                                  onClick={() =>
                                    void handleResolveBankRequest(
                                      reqItem.id,
                                      false,
                                      reqItem.username,
                                      reqItem.amount
                                    )
                                  }
                                >
                                  Cancel
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* Members Roster */}
              <div
                style={{
                  padding: "13px 16px",
                  borderRadius: "14px",
                  backgroundColor: "var(--bg-surface-3)",
                  border: "1px solid var(--bg-surface-10)",
                  display: "flex",
                  flexDirection: "column",
                  gap: "8px",
                }}
              >
                <div style={{ fontSize: "12.5px", fontWeight: 700, color: "var(--text-primary)" }}>
                  Squad Roster ({myClan.members.length}/15)
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(185px, 1fr))", gap: "8px" }}>
                  {myClan.members.map((m) => {
                    const isLeader = m.toLowerCase() === myClan.owner.toLowerCase();
                    const contributedXp = Number(myClan.memberXp?.[m.toLowerCase()] || 0);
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
                        <div style={{ minWidth: 0 }}>
                          <div
                            style={{
                              fontSize: "12.5px",
                              fontWeight: 600,
                              cursor: "pointer",
                              color: "var(--text-primary)",
                              whiteSpace: "nowrap",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                            }}
                            onClick={() => {
                              onOpenUserProfile(m);
                              onClose();
                            }}
                          >
                            @{m}{" "}
                            {isLeader && (
                              <i class="fa-solid fa-crown" style={{ color: "#facc15", fontSize: "10px" }}></i>
                            )}
                          </div>
                          {contributedXp > 0 && (
                            <div style={{ fontSize: "10.5px", color: "var(--color-sublabel)" }}>
                              {contributedXp.toLocaleString()} XP contributed
                            </div>
                          )}
                        </div>
                        {isMyClanOwner && !isLeader && (
                          <button
                            type="button"
                            title={`Kick @${m}`}
                            disabled={busy}
                            onClick={() => void handleKickMember(m)}
                            style={{
                              background: "none",
                              border: "none",
                              color: "#f87171",
                              cursor: "pointer",
                              fontSize: "11px",
                              flexShrink: 0,
                            }}
                          >
                            Kick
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
              <div style={{ fontSize: "12px", color: "var(--color-sublabel)", lineHeight: 1.4 }}>
                Founding a Cookie Clan costs <strong>100 Cookie Coins</strong> (your balance:{" "}
                <strong>{formatCookieCoins(myCoins)}</strong>). Your <code>[TAG]</code> appears next to every member's name in chat and leaderboards.
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: "10px" }}>
                <div>
                  <label style={{ fontSize: "11.5px", color: "var(--color-sublabel)", display: "block", marginBottom: "4px" }}>
                    Clan Name (3–28 chars)
                  </label>
                  <input
                    type="text"
                    class="chat-mod-input"
                    placeholder="Cookie Crusaders"
                    maxLength={28}
                    value={newName}
                    onInput={(e) => setNewName((e.target as HTMLInputElement).value)}
                    required
                  />
                </div>
                <div>
                  <label style={{ fontSize: "11.5px", color: "var(--color-sublabel)", display: "block", marginBottom: "4px" }}>
                    Clan [TAG] (2–5 chars)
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
                  Clan Motto / Description
                </label>
                <input
                  type="text"
                  class="chat-mod-input"
                  placeholder="Grinding top scores & climbing leaderboards"
                  maxLength={140}
                  value={newDesc}
                  onInput={(e) => setNewDesc((e.target as HTMLInputElement).value)}
                />
              </div>
              <div style={{ display: "flex", gap: "16px", flexWrap: "wrap", alignItems: "center" }}>
                <div>
                  <div style={{ fontSize: "11.5px", color: "var(--color-sublabel)", marginBottom: "5px" }}>
                    Tag Color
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
                    Crest Icon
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
                <span>Open clan (anyone can join up to 15 members)</span>
              </label>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "4px" }}>
                <button type="button" class="chat-header-btn" onClick={() => setTab("leaderboard")}>
                  Cancel
                </button>
                <button type="submit" class="chat-auth-login-btn" disabled={busy}>
                  {busy ? "Creating..." : "Create Clan (100 coins)"}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
