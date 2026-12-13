import { useCallback, useEffect, useRef, useState } from "preact/hooks";

interface PuppetThread {
  username: string;
  channel: string;
  lastText: string;
  lastAuthor: string;
  lastAt: number;
  count: number;
  puppetActive: boolean;
}

interface PuppetMessage {
  id: string;
  author: string;
  text: string;
  timestamp: number;
  aiActions?: Array<{ type: string; arg: string }>;
}

export interface AdminAiPuppetTabProps {
  adminKey: string;
  onlineUsernames: string[];
  onNotify?: (msg: string, type?: "success" | "error") => void;
}

const PUPPET_ACTIONS: Array<{ type: string; label: string; argHint: string }> = [
  { type: "set_theme", label: "Switch Site Theme", argHint: "dracula, synthwave, christmas, nord..." },
  { type: "open_url", label: "Open URL in Proxy", argHint: "https://example.com" },
  { type: "launch_game", label: "Launch Specific Game", argHint: "game name (e.g. slope, minecraft)" },
  { type: "random_game", label: "Launch Random Game", argHint: "(no arg needed)" },
  { type: "toggle_snow", label: "Toggle Snowfall", argHint: "on, off, or toggle" },
  { type: "music_control", label: "Toggle Piano Music", argHint: "toggle" },
  { type: "open_3d_studio", label: "Open 3D Studio", argHint: "(no arg needed)" },
  { type: "open_2d_studio", label: "Open 2D Studio", argHint: "(no arg needed)" },
  { type: "open_music_studio", label: "Open Music Studio", argHint: "(no arg needed)" },
  { type: "open_christmas_shop", label: "Open Candy Shop", argHint: "(no arg needed)" },
  { type: "open_shop", label: "Open Cookie Shop", argHint: "(no arg needed)" },
  { type: "open_games", label: "Open Games Library", argHint: "optional search query" },
  { type: "toggle_dark_mode", label: "Toggle Dark Mode", argHint: "on or off" },
  { type: "toggle_fullscreen", label: "Toggle Fullscreen", argHint: "(no arg needed)" },
  { type: "close_tabs", label: "Close All Proxy Tabs", argHint: "(no arg needed)" },
  { type: "reload_page", label: "Reload User's Page", argHint: "(no arg needed)" },
];

export function AdminAiPuppetTab({ adminKey, onlineUsernames, onNotify }: AdminAiPuppetTabProps) {
  const [threads, setThreads] = useState<PuppetThread[]>([]);
  const [selectedUser, setSelectedUser] = useState<string>("");
  const [customUserInput, setCustomUserInput] = useState<string>("");
  const [messages, setMessages] = useState<PuppetMessage[]>([]);
  const [puppetActive, setPuppetActive] = useState<boolean>(false);
  const [draft, setDraft] = useState<string>("");
  const [sending, setSending] = useState<boolean>(false);
  const [actionType, setActionType] = useState<string>("set_theme");
  const [actionArg, setActionArg] = useState<string>("");
  const [executingAction, setExecutingAction] = useState<boolean>(false);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  const authHeaders = useCallback(
    () => ({
      "Content-Type": "application/json",
      "x-admin-key": adminKey,
    }),
    [adminKey],
  );

  const fetchThreads = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/ai-puppet/threads", { headers: authHeaders() });
      const data = await res.json().catch(() => null);
      if (data?.success && Array.isArray(data.threads)) {
        setThreads(data.threads);
      }
    } catch {
      // ignore
    }
  }, [authHeaders]);

  const fetchMessages = useCallback(
    async (user: string) => {
      if (!user) return;
      try {
        const res = await fetch(`/api/admin/ai-puppet/messages?username=${encodeURIComponent(user)}`, {
          headers: authHeaders(),
        });
        const data = await res.json().catch(() => null);
        if (data?.success) {
          setMessages(Array.isArray(data.messages) ? data.messages : []);
          setPuppetActive(Boolean(data.puppetActive));
        }
      } catch {
        // ignore
      }
    },
    [authHeaders],
  );

  useEffect(() => {
    void fetchThreads();
    const id = window.setInterval(() => {
      void fetchThreads();
      if (selectedUser) void fetchMessages(selectedUser);
    }, 2500);
    return () => window.clearInterval(id);
  }, [fetchThreads, fetchMessages, selectedUser]);

  useEffect(() => {
    if (selectedUser) void fetchMessages(selectedUser);
  }, [selectedUser, fetchMessages]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, selectedUser]);

  const handleToggleTakeover = async () => {
    if (!selectedUser) return;
    const next = !puppetActive;
    try {
      const res = await fetch("/api/admin/ai-puppet/toggle", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({ username: selectedUser, active: next }),
      });
      const data = await res.json().catch(() => null);
      if (data?.success) {
        setPuppetActive(Boolean(data.puppetActive));
        onNotify?.(
          data.puppetActive
            ? `Manual AI takeover ON for @${selectedUser} (auto-AI paused)`
            : `Auto-AI resumed for @${selectedUser}`,
          "success",
        );
        void fetchThreads();
      }
    } catch {
      onNotify?.("Failed to toggle AI takeover", "error");
    }
  };

  const handleSendAsAi = async (withAction = false) => {
    if (!selectedUser) return;
    const text = draft.trim();
    if (!text && !withAction) return;
    setSending(true);
    try {
      const payload: Record<string, unknown> = { username: selectedUser, text };
      if (withAction) {
        payload.action = { type: actionType, arg: actionArg.trim() };
      }
      const res = await fetch("/api/admin/ai-puppet/send", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => null);
      if (!data?.success) throw new Error(data?.error || "Failed to send");
      setDraft("");
      setPuppetActive(true);
      await fetchMessages(selectedUser);
      void fetchThreads();
      if (withAction) {
        onNotify?.(`Sent AI message + executed ${actionType} on @${selectedUser}!`, "success");
      }
    } catch (e) {
      onNotify?.(e instanceof Error ? e.message : "Failed to send as Cookie AI", "error");
    } finally {
      setSending(false);
    }
  };

  const handleExecuteActionOnly = async () => {
    if (!selectedUser) return;
    setExecutingAction(true);
    try {
      const res = await fetch("/api/admin/ai-puppet/send", {
        method: "POST",
        headers: authHeaders(),
        body: JSON.stringify({
          username: selectedUser,
          text: "",
          action: { type: actionType, arg: actionArg.trim() },
        }),
      });
      const data = await res.json().catch(() => null);
      if (!data?.success) throw new Error(data?.error || "Failed to execute action");
      onNotify?.(`Executed "${actionType}" on @${selectedUser}'s browser!`, "success");
    } catch (e) {
      onNotify?.(e instanceof Error ? e.message : "Action failed", "error");
    } finally {
      setExecutingAction(false);
    }
  };

  const openCustomUser = () => {
    const clean = customUserInput.replace(/^@/, "").trim().toLowerCase();
    if (!clean || clean === "cookieai") return;
    setSelectedUser(clean);
    setCustomUserInput("");
  };

  const activeMeta = PUPPET_ACTIONS.find((a) => a.type === actionType);

  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "230px 1fr",
        gap: "12px",
        height: "520px",
        minHeight: "460px",
      }}
    >
      {/* Left: Users DMing Cookie AI + Quick Pick */}
      <div
        style={{
          background: "rgba(15, 23, 42, 0.72)",
          border: "1px solid rgba(56, 189, 248, 0.25)",
          borderRadius: "12px",
          padding: "10px",
          display: "flex",
          flexDirection: "column",
          gap: "8px",
          minHeight: 0,
        }}
      >
        <div style={{ fontWeight: 800, fontSize: "13px", color: "#38bdf8" }}>
          <i class="fa-solid fa-robot" /> AI Puppet Threads
        </div>

        <div style={{ display: "flex", gap: "4px" }}>
          <input
            type="text"
            placeholder="username..."
            value={customUserInput}
            onInput={(e) => setCustomUserInput(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") openCustomUser();
            }}
            style={{
              flex: 1,
              minWidth: 0,
              padding: "5px 8px",
              borderRadius: "7px",
              border: "1px solid rgba(148,163,184,0.28)",
              background: "#020617",
              color: "#fff",
              fontSize: "11.5px",
            }}
          />
          <button
            type="button"
            onClick={openCustomUser}
            style={{
              padding: "5px 9px",
              borderRadius: "7px",
              border: "none",
              background: "#0284c7",
              color: "#fff",
              fontWeight: 700,
              fontSize: "11px",
              cursor: "pointer",
            }}
          >
            Open
          </button>
        </div>

        {onlineUsernames.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: "4px" }}>
            {onlineUsernames.slice(0, 6).map((u) => (
              <button
                key={u}
                type="button"
                onClick={() => setSelectedUser(u.toLowerCase())}
                style={{
                  padding: "2px 7px",
                  borderRadius: "999px",
                  border: "1px solid rgba(74, 222, 128, 0.35)",
                  background:
                    selectedUser === u.toLowerCase() ? "rgba(56,189,248,0.28)" : "rgba(34,197,94,0.1)",
                  color: "#bbf7d0",
                  fontSize: "10.5px",
                  cursor: "pointer",
                }}
              >
                @{u}
              </button>
            ))}
          </div>
        )}

        <div style={{ flex: 1, overflowY: "auto", display: "flex", flexDirection: "column", gap: "4px" }}>
          {threads.length === 0 ? (
            <div style={{ fontSize: "11px", color: "#64748b", padding: "12px 4px" }}>
              No Cookie AI DM threads yet. Type any username above to start trolling as Cookie AI!
            </div>
          ) : (
            threads.map((t) => {
              const active = selectedUser === t.username;
              return (
                <button
                  key={t.channel}
                  type="button"
                  onClick={() => setSelectedUser(t.username)}
                  style={{
                    textAlign: "left",
                    padding: "7px 8px",
                    borderRadius: "8px",
                    border: active
                      ? "1px solid #38bdf8"
                      : "1px solid rgba(148,163,184,0.14)",
                    background: active ? "rgba(56,189,248,0.2)" : "rgba(2,6,23,0.5)",
                    color: "#e2e8f0",
                    cursor: "pointer",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "4px" }}>
                    <span style={{ fontWeight: 700, fontSize: "12px" }}>@{t.username}</span>
                    {t.puppetActive && (
                      <span
                        style={{
                          fontSize: "9px",
                          fontWeight: 800,
                          padding: "1px 5px",
                          borderRadius: "99px",
                          background: "#ef4444",
                          color: "#fff",
                        }}
                      >
                        LIVE
                      </span>
                    )}
                  </div>
                  <div
                    style={{
                      fontSize: "10.5px",
                      color: "#94a3b8",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      marginTop: "2px",
                    }}
                  >
                    {t.lastText || `${t.count} msgs`}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Right: Reverse Chat Window (YOU = Cookie AI) */}
      <div
        style={{
          background: "rgba(15, 23, 42, 0.72)",
          border: "1px solid rgba(56, 189, 248, 0.25)",
          borderRadius: "12px",
          display: "flex",
          flexDirection: "column",
          minHeight: 0,
          overflow: "hidden",
        }}
      >
        {!selectedUser ? (
          <div
            style={{
              flex: 1,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              color: "#94a3b8",
              padding: "24px",
              textAlign: "center",
              gap: "8px",
            }}
          >
            <i class="fa-solid fa-masks-theater" style={{ fontSize: "28px", color: "#38bdf8" }} />
            <div style={{ fontWeight: 800, fontSize: "14px", color: "#f8fafc" }}>
              Cookie AI Reverse Chat (Puppet Mode)
            </div>
            <div style={{ fontSize: "12px", maxWidth: "340px" }}>
              Pick a user on the left to read their DMs with Cookie AI, reply <b>as Cookie AI</b>, and remotely execute AI actions on their screen!
            </div>
          </div>
        ) : (
          <>
            {/* Header */}
            <div
              style={{
                padding: "9px 12px",
                borderBottom: "1px solid rgba(148,163,184,0.18)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "8px",
                background: "rgba(2, 6, 23, 0.55)",
              }}
            >
              <div>
                <div style={{ fontWeight: 800, fontSize: "13px", color: "#f8fafc" }}>
                  <span style={{ color: "#38bdf8" }}>You (Cookie AI)</span> ↔ @{selectedUser}
                </div>
                <div style={{ fontSize: "10.5px", color: "#94a3b8" }}>
                  {puppetActive
                    ? "Manual takeover ON — real AI auto-replies are paused"
                    : "Auto-AI is active — click Takeover ON or send a message to hijack"}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleToggleTakeover()}
                style={{
                  padding: "5px 11px",
                  borderRadius: "8px",
                  border: "none",
                  cursor: "pointer",
                  fontWeight: 800,
                  fontSize: "11px",
                  background: puppetActive
                    ? "linear-gradient(135deg,#ef4444,#b91c1c)"
                    : "linear-gradient(135deg,#22c55e,#16a34a)",
                  color: "#fff",
                }}
              >
                {puppetActive ? "Takeover: ON" : "Takeover: OFF"}
              </button>
            </div>

            {/* Message Feed */}
            <div
              style={{
                flex: 1,
                overflowY: "auto",
                padding: "10px 12px",
                display: "flex",
                flexDirection: "column",
                gap: "8px",
              }}
            >
              {messages.length === 0 ? (
                <div style={{ textAlign: "center", color: "#64748b", fontSize: "12px", marginTop: "24px" }}>
                  No messages in this DM yet. Send the first message as Cookie AI below!
                </div>
              ) : (
                messages.map((m) => {
                  const isAi = String(m.author || "").toLowerCase() === "cookieai";
                  return (
                    <div
                      key={m.id}
                      style={{
                        alignSelf: isAi ? "flex-end" : "flex-start",
                        maxWidth: "82%",
                        background: isAi
                          ? "linear-gradient(135deg, rgba(6,182,212,0.28), rgba(99,102,241,0.32))"
                          : "rgba(30, 41, 59, 0.85)",
                        border: isAi
                          ? "1px solid rgba(56,189,248,0.45)"
                          : "1px solid rgba(148,163,184,0.2)",
                        borderRadius: "10px",
                        padding: "7px 10px",
                      }}
                    >
                      <div style={{ fontSize: "10px", fontWeight: 800, color: isAi ? "#7dd3fc" : "#cbd5e1", marginBottom: "2px" }}>
                        {isAi ? "Cookie AI (You)" : `@${m.author}`}
                      </div>
                      <div style={{ fontSize: "12px", color: "#f8fafc", whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                        {m.text}
                      </div>
                      {Array.isArray(m.aiActions) && m.aiActions.length > 0 && (
                        <div style={{ marginTop: "4px", display: "flex", flexWrap: "wrap", gap: "4px" }}>
                          {m.aiActions.map((act, idx) => (
                            <span
                              key={idx}
                              style={{
                                fontSize: "10px",
                                padding: "1px 6px",
                                borderRadius: "99px",
                                background: "rgba(250,204,21,0.2)",
                                color: "#fde047",
                                border: "1px solid rgba(250,204,21,0.4)",
                              }}
                            >
                              ⚡ {act.type}{act.arg ? `: ${act.arg}` : ""}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
              <div ref={chatEndRef} />
            </div>

            {/* Remote Action Executor Bar */}
            <div
              style={{
                padding: "8px 10px",
                borderTop: "1px solid rgba(148,163,184,0.16)",
                background: "rgba(2, 6, 23, 0.65)",
                display: "flex",
                flexWrap: "wrap",
                gap: "6px",
                alignItems: "center",
              }}
            >
              <select
                value={actionType}
                onChange={(e) => setActionType(e.currentTarget.value)}
                style={{
                  padding: "5px 7px",
                  borderRadius: "7px",
                  border: "1px solid rgba(148,163,184,0.28)",
                  background: "#0f172a",
                  color: "#f8fafc",
                  fontSize: "11.5px",
                }}
              >
                {PUPPET_ACTIONS.map((a) => (
                  <option key={a.type} value={a.type}>
                    {a.label}
                  </option>
                ))}
              </select>

              <input
                type="text"
                value={actionArg}
                onInput={(e) => setActionArg(e.currentTarget.value)}
                placeholder={activeMeta?.argHint || "argument..."}
                style={{
                  flex: 1,
                  minWidth: "120px",
                  padding: "5px 8px",
                  borderRadius: "7px",
                  border: "1px solid rgba(148,163,184,0.28)",
                  background: "#0f172a",
                  color: "#f8fafc",
                  fontSize: "11.5px",
                }}
              />

              <button
                type="button"
                disabled={executingAction}
                onClick={() => void handleExecuteActionOnly()}
                title="Execute this AI action immediately on the user's browser"
                style={{
                  padding: "5px 11px",
                  borderRadius: "7px",
                  border: "none",
                  cursor: "pointer",
                  fontWeight: 800,
                  fontSize: "11.5px",
                  background: "linear-gradient(135deg,#f59e0b,#ea580c)",
                  color: "#fff",
                  whiteSpace: "nowrap",
                }}
              >
                <i class="fa-solid fa-bolt" /> Execute Action
              </button>
            </div>

            {/* Composer: Send as Cookie AI */}
            <div
              style={{
                padding: "8px 10px",
                borderTop: "1px solid rgba(148,163,184,0.16)",
                display: "flex",
                gap: "6px",
                background: "rgba(15, 23, 42, 0.9)",
              }}
            >
              <input
                type="text"
                value={draft}
                onInput={(e) => setDraft(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void handleSendAsAi(false);
                  }
                }}
                placeholder={`Reply to @${selectedUser} as Cookie AI...`}
                style={{
                  flex: 1,
                  padding: "7px 10px",
                  borderRadius: "8px",
                  border: "1px solid rgba(56,189,248,0.35)",
                  background: "#020617",
                  color: "#fff",
                  fontSize: "12px",
                }}
              />
              <button
                type="button"
                disabled={sending || !draft.trim()}
                onClick={() => void handleSendAsAi(false)}
                style={{
                  padding: "7px 13px",
                  borderRadius: "8px",
                  border: "none",
                  cursor: sending ? "wait" : "pointer",
                  fontWeight: 800,
                  fontSize: "12px",
                  background: "linear-gradient(135deg,#06b6d4,#6366f1)",
                  color: "#fff",
                  whiteSpace: "nowrap",
                }}
              >
                Send as AI
              </button>
              <button
                type="button"
                disabled={sending || !draft.trim()}
                onClick={() => void handleSendAsAi(true)}
                title="Send message as Cookie AI AND execute the selected action above"
                style={{
                  padding: "7px 10px",
                  borderRadius: "8px",
                  border: "1px solid rgba(250,204,21,0.45)",
                  cursor: sending ? "wait" : "pointer",
                  fontWeight: 800,
                  fontSize: "11.5px",
                  background: "rgba(245,158,11,0.2)",
                  color: "#fde047",
                  whiteSpace: "nowrap",
                }}
              >
                + ⚡
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export default AdminAiPuppetTab;
