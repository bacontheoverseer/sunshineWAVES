import { useEffect, useRef, useState } from "preact/hooks";
import {
  describeAiAction,
  executeAiAction,
  executeAiActions,
  type AiActionExecutionResult,
  type AiAgentAction,
} from "../core/aiAgent.ts";
import { getCookieCoins } from "../core/cookieCoins.ts";
import posthog from "../core/posthog.ts";

interface AiChatMsg {
  id: string;
  role: "user" | "assistant";
  content: string;
  actions?: AiAgentAction[];
  executed?: AiActionExecutionResult[];
  createdAt: number;
}

const STORAGE_KEY = "sunshine_cookie_ai_history_v1";
const SESSION_STORAGE_KEY = "sunshine_cookie_ai_session_v1";

// One id per saved conversation so server-side AI traces group into a single session.
function getAiConversationId(): string {
  try {
    let id = localStorage.getItem(SESSION_STORAGE_KEY);
    if (!id) {
      id = `cookie-ai-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem(SESSION_STORAGE_KEY, id);
    }
    return id;
  } catch {
    return "";
  }
}

const QUICK_PROMPTS = [
  "switch theme to tokyo night",
  "open youtube.com",
  "build a 3d lava obby",
  "open games",
];

function loadSavedHistory(): AiChatMsg[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(-30) as AiChatMsg[];
  } catch {
    return [];
  }
}

export default function AiAssistantModal() {
  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState<AiChatMsg[]>(() => loadSavedHistory());
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onToggle = () => setIsOpen((v) => !v);
    const onOpen = () => setIsOpen(true);
    const onClose = () => setIsOpen(false);
    document.addEventListener("toggleAiAssistant", onToggle);
    document.addEventListener("openAiAssistant", onOpen);
    document.addEventListener("closeAiAssistant", onClose);
    return () => {
      document.removeEventListener("toggleAiAssistant", onToggle);
      document.removeEventListener("openAiAssistant", onOpen);
      document.removeEventListener("closeAiAssistant", onClose);
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.setTimeout(() => inputRef.current?.focus(), 60);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(messages.slice(-30)));
    } catch {}
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [messages, isOpen]);

  if (!isOpen) return null;

  const sendMessage = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if (!text || sending) return;
    setErrorMsg(null);
    if (overrideText === undefined) setInput("");

    const userMsg: AiChatMsg = {
      id: `u_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      role: "user",
      content: text,
      createdAt: Date.now(),
    };
    const nextHistory = [...messages, userMsg].slice(-30);
    setMessages(nextHistory);
    setSending(true);

    try {
      let authToken = "";
      let username = "";
      try {
        authToken = localStorage.getItem("auth_token") || "";
        const rawUser = localStorage.getItem("auth_user");
        if (rawUser) username = JSON.parse(rawUser)?.username || "";
      } catch {}

      const res = await fetch("/api/ai/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(authToken ? { "x-cloudsync-token": authToken } : {}),
        },
        body: JSON.stringify({
          messages: nextHistory.slice(-12).map((m) => ({
            role: m.role,
            content: m.content,
          })),
          context: {
            username,
            theme: localStorage.getItem("theme") || "default",
            coins: getCookieCoins(),
            conversationId: getAiConversationId(),
          },
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || `Request failed (${res.status})`);
      }

      const actions: AiAgentAction[] = Array.isArray(data.actions) ? data.actions : [];
      const executed = executeAiActions(actions);
      posthog.capture("ai_assistant_message_sent", {
        action_count: actions.length,
        used_quick_prompt: overrideText !== undefined,
      });

      const aiMsg: AiChatMsg = {
        id: `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        role: "assistant",
        content: String(data.reply || "done!"),
        actions,
        executed,
        createdAt: Date.now(),
      };
      setMessages((prev) => [...prev, aiMsg].slice(-30));

      // If the AI navigated away to a page/game/proxy URL, close the assistant overlay cleanly
      if (
        executed.some(
          (r) =>
            r.ok &&
            r.action.type !== "set_theme" &&
            r.action.type !== "toggle_dark_mode",
        )
      ) {
        window.setTimeout(() => setIsOpen(false), 650);
      }
    } catch (err) {
      setErrorMsg((err as Error)?.message || "Cookie AI couldn't respond right now");
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 10030,
        background: "rgba(4, 6, 12, 0.72)",
        backdropFilter: "blur(10px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px",
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) setIsOpen(false);
      }}
    >
      <div
        style={{
          width: "min(620px, 95vw)",
          height: "min(680px, 86vh)",
          display: "flex",
          flexDirection: "column",
          borderRadius: "18px",
          background: "var(--bg-body, #0f121b)",
          border: "1px solid var(--bg-surface-10, rgba(255, 255, 255, 0.12))",
          boxShadow: "0 20px 54px rgba(0, 0, 0, 0.6)",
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
            gap: "10px",
            padding: "14px 18px",
            background: "var(--bg-surface-2, #0b0d14)",
            borderBottom: "1px solid var(--bg-surface-10, rgba(255,255,255,0.08))",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <div
              style={{
                width: "34px",
                height: "34px",
                borderRadius: "10px",
                background: "var(--bg-surface-4, rgba(255,255,255,0.06))",
                border: "1px solid var(--bg-surface-10, rgba(255,255,255,0.12))",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: "var(--text-primary, #f1f5f9)",
                fontSize: "14px",
              }}
            >
              <i class="fa-solid fa-robot"></i>
            </div>
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: "7px" }}>
                <span style={{ fontSize: "14.5px", fontWeight: 700 }}>cookie ai</span>
                <span
                  style={{
                    fontSize: "9.5px",
                    fontWeight: 700,
                    padding: "1px 6px",
                    borderRadius: "999px",
                    background: "var(--bg-surface-4, rgba(255,255,255,0.08))",
                    border: "1px solid var(--bg-surface-10, rgba(255,255,255,0.14))",
                    color: "var(--color-sublabel, #94a3b8)",
                    letterSpacing: "0.04em",
                    textTransform: "lowercase",
                  }}
                >
                  ai
                </span>
              </div>
              <div style={{ fontSize: "11px", color: "var(--color-sublabel, #94a3b8)" }}>
                assistant
              </div>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            <button
              type="button"
              title="Open DM with Cookie AI in Chat"
              onClick={() => {
                setIsOpen(false);
                window.setTimeout(() => {
                  document.dispatchEvent(new CustomEvent("openChatDmAi"));
                }, 80);
              }}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "5px",
                padding: "6px 10px",
                borderRadius: "9px",
                border: "1px solid var(--bg-surface-10, rgba(255,255,255,0.12))",
                background: "var(--bg-surface-4, rgba(255,255,255,0.06))",
                color: "var(--text-primary, #f1f5f9)",
                fontSize: "11.5px",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              <i class="fa-solid fa-comments"></i>
              <span>open in chat</span>
            </button>
            {messages.length > 0 && (
              <button
                type="button"
                title="Clear conversation"
                onClick={() => {
                  setMessages([]);
                  setErrorMsg(null);
                  try {
                    localStorage.removeItem(STORAGE_KEY);
                    localStorage.removeItem(SESSION_STORAGE_KEY);
                  } catch {}
                }}
                style={{
                  width: "30px",
                  height: "30px",
                  borderRadius: "9px",
                  border: "1px solid var(--border-subtle, rgba(255,255,255,0.1))",
                  background: "transparent",
                  color: "var(--text-muted, #94a3b8)",
                  cursor: "pointer",
                }}
              >
                <i class="fa-solid fa-trash-can"></i>
              </button>
            )}
            <button
              type="button"
              aria-label="Close Cookie AI"
              onClick={() => setIsOpen(false)}
              style={{
                width: "30px",
                height: "30px",
                borderRadius: "9px",
                border: "1px solid var(--border-subtle, rgba(255,255,255,0.1))",
                background: "var(--bg-surface-5, rgba(255,255,255,0.05))",
                color: "var(--text-secondary, #cbd5e1)",
                cursor: "pointer",
              }}
            >
              <i class="fa-solid fa-xmark"></i>
            </button>
          </div>
        </div>

        {/* Messages */}
        <div
          ref={listRef}
          style={{
            flex: 1,
            overflowY: "auto",
            padding: "16px 18px",
            display: "flex",
            flexDirection: "column",
            gap: "12px",
          }}
        >
          {messages.length === 0 ? (
            <div
              style={{
                margin: "auto 0",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                textAlign: "center",
                gap: "12px",
                padding: "16px",
              }}
            >
              <div
                style={{
                  width: "46px",
                  height: "46px",
                  borderRadius: "14px",
                  background: "var(--bg-surface-4, rgba(255,255,255,0.06))",
                  border: "1px solid var(--bg-surface-10, rgba(255,255,255,0.12))",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  color: "var(--text-primary, #f1f5f9)",
                  fontSize: "18px",
                }}
              >
                <i class="fa-solid fa-robot"></i>
              </div>
              <div style={{ fontSize: "14.5px", fontWeight: 700 }}>
                cookie ai
              </div>
              <div
                style={{
                  fontSize: "12.5px",
                  color: "var(--color-sublabel, #94a3b8)",
                  maxWidth: "380px",
                  lineHeight: 1.5,
                }}
              >
                ask questions, open sites in the proxy, switch themes, or build a game in creative studio.
              </div>
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  justifyContent: "center",
                  gap: "7px",
                  marginTop: "6px",
                }}
              >
                {QUICK_PROMPTS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => void sendMessage(q)}
                    style={{
                      padding: "6px 12px",
                      borderRadius: "999px",
                      border: "1px solid var(--bg-surface-10, rgba(255,255,255,0.12))",
                      background: "var(--bg-surface-4, rgba(255,255,255,0.05))",
                      color: "var(--text-primary, #e2e8f0)",
                      fontSize: "11.5px",
                      fontWeight: 500,
                      cursor: "pointer",
                    }}
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((m) => {
              const isUser = m.role === "user";
              return (
                <div
                  key={m.id}
                  style={{
                    alignSelf: isUser ? "flex-end" : "flex-start",
                    maxWidth: "84%",
                    display: "flex",
                    flexDirection: "column",
                    gap: "6px",
                  }}
                >
                  <div
                    style={{
                      padding: "10px 13px",
                      borderRadius: isUser ? "14px 14px 4px 14px" : "14px 14px 14px 4px",
                      background: isUser
                        ? "var(--btn-primary-bg, #2563eb)"
                        : "var(--bg-surface-4, rgba(255,255,255,0.05))",
                      color: isUser
                        ? "var(--btn-primary-text, #ffffff)"
                        : "var(--text-primary, #f1f5f9)",
                      border: isUser
                        ? "1px solid transparent"
                        : "1px solid var(--bg-surface-10, rgba(255,255,255,0.08))",
                      fontSize: "13px",
                      lineHeight: 1.5,
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-word",
                    }}
                  >
                    {m.content}
                  </div>
                  {Array.isArray(m.actions) && m.actions.length > 0 && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                      {m.actions.map((act, idx) => (
                        <button
                          key={`${m.id}_a_${idx}`}
                          type="button"
                          onClick={() => {
                            const r = executeAiAction(act);
                            window.showToast?.(
                              r.ok ? "success" : "error",
                              r.ok ? `ran: ${r.label}` : `failed: ${r.label}`,
                              "robot",
                            );
                          }}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "5px",
                            padding: "4px 9px",
                            borderRadius: "999px",
                            border: "1px solid rgba(34,197,94,0.4)",
                            background: "rgba(34,197,94,0.12)",
                            color: "#86efac",
                            fontSize: "11px",
                            fontWeight: 600,
                            cursor: "pointer",
                          }}
                        >
                          <i class="fa-solid fa-check"></i>
                          <span>{describeAiAction(act)}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}

          {sending && (
            <div
              style={{
                alignSelf: "flex-start",
                padding: "9px 13px",
                borderRadius: "14px",
                background: "var(--bg-surface-4, rgba(255,255,255,0.05))",
                border: "1px solid var(--border-subtle, rgba(255,255,255,0.08))",
                fontSize: "12.5px",
                color: "#7dd3fc",
              }}
            >
              <i class="fa-solid fa-spinner fa-spin" style={{ marginRight: "7px" }}></i>
              cookie ai is thinking...
            </div>
          )}

          {errorMsg && (
            <div
              style={{
                padding: "9px 12px",
                borderRadius: "10px",
                background: "rgba(239,68,68,0.14)",
                border: "1px solid rgba(239,68,68,0.35)",
                color: "#fca5a5",
                fontSize: "12px",
              }}
            >
              <i class="fa-solid fa-circle-exclamation" style={{ marginRight: "6px" }}></i>
              {errorMsg}
            </div>
          )}
        </div>

        {/* Input */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendMessage();
          }}
          style={{
            display: "flex",
            gap: "8px",
            padding: "12px 16px",
            background: "var(--bg-surface-1, #0b0d14)",
            borderTop: "1px solid var(--border-subtle, rgba(255,255,255,0.08))",
          }}
        >
          <input
            ref={inputRef}
            type="text"
            value={input}
            disabled={sending}
            onInput={(e) => setInput((e.target as HTMLInputElement).value)}
            placeholder="message cookie ai..."
            style={{
              flex: 1,
              padding: "10px 14px",
              borderRadius: "12px",
              border: "1px solid var(--bg-surface-10, rgba(255,255,255,0.14))",
              background: "var(--bg-surface-4, #151822)",
              color: "var(--text-primary, #f1f5f9)",
              fontSize: "13px",
              outline: "none",
            }}
          />
          <button
            type="submit"
            disabled={sending || !input.trim()}
            style={{
              padding: "10px 16px",
              borderRadius: "12px",
              border: "none",
              background:
                sending || !input.trim()
                  ? "var(--bg-surface-4, rgba(255,255,255,0.08))"
                  : "var(--btn-primary-bg, #2563eb)",
              color:
                sending || !input.trim()
                  ? "var(--color-sublabel, #64748b)"
                  : "var(--btn-primary-text, #ffffff)",
              fontSize: "13px",
              fontWeight: 700,
              cursor: sending || !input.trim() ? "not-allowed" : "pointer",
            }}
          >
            <i class="fa-solid fa-paper-plane"></i>
          </button>
        </form>
      </div>
    </div>
  );
}
