import { useCallback, useEffect, useState } from "preact/hooks";

interface SavedConfigRow {
  id: string;
  type: "target" | "jsdelivr" | "oracle" | "boomurl";
  label: string;
  preview: string;
  isPrimary: boolean;
  locked: boolean;
  createdAt: number;
}

interface MirrorItem {
  id: string;
  url: string;
  label: string;
  active: boolean;
  locked?: boolean;
  claims: number;
  reports: number;
  addedAt: number;
}

interface RecentDeploy {
  url: string;
  altUrl?: string | null;
  provider: string;
  createdAt: number;
}

const TYPE_LABELS: Record<SavedConfigRow["type"], string> = {
  target: "site url",
  jsdelivr: "jsdelivr + githack",
  oracle: "oracle cloud",
  boomurl: "boomurl",
};

export default function AdminLinksTab({ adminKey }: { adminKey: string }) {
  const [savedConfigs, setSavedConfigs] = useState<SavedConfigRow[]>([]);
  const [mirrorPool, setMirrorPool] = useState<MirrorItem[]>([]);
  const [recentDeploys, setRecentDeploys] = useState<RecentDeploy[]>([]);

  const [addType, setAddType] = useState<"jsdelivr" | "oracle" | "boomurl" | "target">("boomurl");
  const [label, setLabel] = useState("");
  const [targetUrl, setTargetUrl] = useState("");
  const [githubRepo, setGithubRepo] = useState("");
  const [githubBranch, setGithubBranch] = useState("main");
  const [githubToken, setGithubToken] = useState("");
  const [oracleParUrl, setOracleParUrl] = useState("");
  const [boomApiKey, setBoomApiKey] = useState("");
  const [boomEmail, setBoomEmail] = useState("");
  const [boomCode, setBoomCode] = useState("");
  const [boomCodeSent, setBoomCodeSent] = useState(false);
  const [boomBusy, setBoomBusy] = useState(false);
  const [makePrimary, setMakePrimary] = useState(true);

  const [bulkMirrors, setBulkMirrors] = useState("");
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  const loadConfig = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/links/config", {
        headers: { "x-admin-key": adminKey },
      });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data?.savedConfigs)) setSavedConfigs(data.savedConfigs);
      if (Array.isArray(data?.mirrorPool)) setMirrorPool(data.mirrorPool);
      if (Array.isArray(data?.recentDeploys)) setRecentDeploys(data.recentDeploys);
    } catch {}
  }, [adminKey]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const sendUpdate = async (payload: Record<string, unknown>, okText: string) => {
    setSaving(true);
    setStatusMsg("");
    setErrorMsg("");
    try {
      const res = await fetch("/api/admin/links/config", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-key": adminKey,
        },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || "failed to save");
      }
      if (Array.isArray(data.savedConfigs)) setSavedConfigs(data.savedConfigs);
      if (Array.isArray(data.mirrorPool)) setMirrorPool(data.mirrorPool);
      if (Array.isArray(data.recentDeploys)) setRecentDeploys(data.recentDeploys);
      setStatusMsg(okText);
      return true;
    } catch (e) {
      setErrorMsg((e as Error)?.message || "error saving");
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleAddConfig = async () => {
    const addConfig: Record<string, unknown> = {
      type: addType,
      label: label.trim(),
      makePrimary,
    };
    if (addType === "target") {
      addConfig.targetUrl = targetUrl.trim();
    } else if (addType === "jsdelivr") {
      addConfig.githubRepo = githubRepo.trim();
      addConfig.githubBranch = githubBranch.trim() || "main";
      addConfig.githubToken = githubToken.trim();
    } else if (addType === "oracle") {
      addConfig.oracleParUrl = oracleParUrl.trim();
    } else if (addType === "boomurl") {
      addConfig.boomApiKey = boomApiKey.trim();
    }
    const ok = await sendUpdate({ addConfig }, "saved config row!");
    if (ok) {
      setLabel("");
      setTargetUrl("");
      setGithubRepo("");
      setGithubToken("");
      setOracleParUrl("");
      setBoomApiKey("");
    }
  };

  const handleBoomRequestCode = async () => {
    if (!boomEmail.trim()) return;
    setBoomBusy(true);
    setStatusMsg("");
    setErrorMsg("");
    try {
      const r = await fetch("/api/admin/links/boomurl/request-code", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-key": adminKey },
        body: JSON.stringify({ email: boomEmail.trim() }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d?.ok) throw new Error(d?.error || "failed to send code");
      setBoomCodeSent(true);
      setStatusMsg("6-digit code sent to your email!");
    } catch (e) {
      setErrorMsg((e as Error)?.message || "error sending code");
    } finally {
      setBoomBusy(false);
    }
  };

  const handleBoomMintAndSave = async () => {
    if (!boomEmail.trim() || !boomCode.trim()) return;
    setBoomBusy(true);
    setStatusMsg("");
    setErrorMsg("");
    try {
      const r = await fetch("/api/admin/links/boomurl/mint-key", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-key": adminKey },
        body: JSON.stringify({ email: boomEmail.trim(), code: boomCode.trim() }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d?.ok || !d?.key) throw new Error(d?.error || "could not mint key");
      const ok = await sendUpdate(
        { addConfig: { type: "boomurl", label: label.trim() || boomEmail.trim(), boomApiKey: d.key, makePrimary } },
        "minted & saved boomurl api key to aiven!",
      );
      if (ok) {
        setBoomCode("");
        setBoomCodeSent(false);
      }
    } catch (e) {
      setErrorMsg((e as Error)?.message || "error minting key");
    } finally {
      setBoomBusy(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px", padding: "8px 0" }}>
      {/* Saved Config Rows */}
      <div class="admin-card" style={{ padding: "14px", borderRadius: "12px", background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.08)" }}>
        <h3 style={{ margin: "0 0 8px", fontSize: "14px" }}>saved provider configs ({savedConfigs.length})</h3>
        <p style={{ margin: "0 0 12px", fontSize: "12px", opacity: 0.7 }}>
          saved to aiven database — persists across refreshes and restarts. lock rows to protect them, or set any row as primary.
        </p>

        {savedConfigs.length === 0 ? (
          <div style={{ fontSize: "12px", opacity: 0.6, padding: "8px 0" }}>
            no provider configs saved yet — add one below.
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "7px", marginBottom: "14px" }}>
            {savedConfigs.map((row) => (
              <div
                key={row.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                  flexWrap: "wrap",
                  padding: "8px 10px",
                  borderRadius: "10px",
                  background: row.isPrimary ? "rgba(34, 197, 94, 0.08)" : "rgba(255,255,255,0.04)",
                  border: row.isPrimary
                    ? "1px solid rgba(34, 197, 94, 0.32)"
                    : "1px solid rgba(255,255,255,0.08)",
                  fontSize: "12px",
                }}
              >
                <span
                  style={{
                    fontSize: "10px",
                    fontWeight: 700,
                    padding: "2px 7px",
                    borderRadius: "999px",
                    background: "rgba(255,255,255,0.1)",
                  }}
                >
                  {TYPE_LABELS[row.type]}
                </span>
                <span style={{ fontWeight: 700 }}>{row.label}</span>
                <span style={{ opacity: 0.65, flex: 1, minWidth: "120px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {row.preview}
                </span>

                <button
                  type="button"
                  disabled={saving || row.isPrimary}
                  onClick={() => void sendUpdate({ setPrimaryConfigId: row.id }, "updated primary config!")}
                  style={{
                    fontSize: "11px",
                    padding: "5px 9px",
                    borderRadius: "7px",
                    border: "1px solid rgba(255,255,255,0.14)",
                    background: row.isPrimary ? "rgba(34,197,94,0.2)" : "rgba(255,255,255,0.06)",
                    color: row.isPrimary ? "#86efac" : "#fff",
                    cursor: row.isPrimary ? "default" : "pointer",
                    flexShrink: 0,
                    whiteSpace: "nowrap",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "5px",
                  }}
                >
                  <i class="fa-solid fa-star"></i>
                  <span>{row.isPrimary ? "primary" : "set primary"}</span>
                </button>

                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void sendUpdate({ toggleLockConfigId: row.id }, row.locked ? "unlocked row" : "locked row")}
                  style={{
                    fontSize: "11px",
                    padding: "5px 9px",
                    borderRadius: "7px",
                    border: "1px solid rgba(255,255,255,0.14)",
                    background: row.locked ? "rgba(251,191,36,0.18)" : "rgba(255,255,255,0.06)",
                    color: row.locked ? "#fde68a" : "#fff",
                    cursor: "pointer",
                    flexShrink: 0,
                    whiteSpace: "nowrap",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "5px",
                  }}
                >
                  <i class={`fa-solid ${row.locked ? "fa-lock" : "fa-lock-open"}`}></i>
                  <span>{row.locked ? "locked" : "lock"}</span>
                </button>

                <button
                  type="button"
                  disabled={saving || row.locked}
                  onClick={() => void sendUpdate({ deleteConfigId: row.id }, "deleted config row")}
                  title={row.locked ? "Unlock row first to delete" : "Delete row"}
                  style={{
                    fontSize: "11px",
                    padding: "5px 9px",
                    borderRadius: "7px",
                    border: "1px solid rgba(239,68,68,0.3)",
                    background: "rgba(239,68,68,0.12)",
                    color: "#fca5a5",
                    opacity: row.locked ? 0.35 : 1,
                    cursor: row.locked ? "not-allowed" : "pointer",
                    flexShrink: 0,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <i class="fa-solid fa-trash"></i>
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Add New Config Row Form */}
        <div style={{ borderTop: "1px solid rgba(255,255,255,0.08)", paddingTop: "12px", display: "grid", gap: "10px" }}>
          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
            {(["boomurl", "jsdelivr", "oracle", "target"] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setAddType(t)}
                style={{
                  fontSize: "12px",
                  fontWeight: 600,
                  padding: "6px 11px",
                  borderRadius: "8px",
                  border: addType === t ? "1px solid rgba(255,255,255,0.35)" : "1px solid rgba(255,255,255,0.1)",
                  background: addType === t ? "rgba(255,255,255,0.14)" : "rgba(255,255,255,0.03)",
                  color: "#fff",
                  cursor: "pointer",
                }}
              >
                + {TYPE_LABELS[t]}
              </button>
            ))}
          </div>

          <input
            type="text"
            class="admin-input"
            placeholder="nickname for this row (optional)"
            value={label}
            onInput={(e) => setLabel((e.target as HTMLInputElement).value)}
          />

          {addType === "target" && (
            <input
              type="text"
              class="admin-input"
              placeholder="https://analytics.bakeryos.net"
              value={targetUrl}
              onInput={(e) => setTargetUrl((e.target as HTMLInputElement).value)}
            />
          )}

          {addType === "jsdelivr" && (
            <>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 110px", gap: "8px" }}>
                <input
                  type="text"
                  class="admin-input"
                  placeholder="owner/repo (e.g. bacon/cookie-svgs)"
                  value={githubRepo}
                  onInput={(e) => setGithubRepo((e.target as HTMLInputElement).value)}
                />
                <input
                  type="text"
                  class="admin-input"
                  placeholder="main"
                  value={githubBranch}
                  onInput={(e) => setGithubBranch((e.target as HTMLInputElement).value)}
                />
              </div>
              <input
                type="password"
                class="admin-input"
                placeholder="github token (ghp_... or github_pat_...)"
                value={githubToken}
                onInput={(e) => setGithubToken((e.target as HTMLInputElement).value)}
              />
            </>
          )}

          {addType === "oracle" && (
            <input
              type="text"
              class="admin-input"
              placeholder="https://objectstorage.<region>.oraclecloud.com/p/.../o/"
              value={oracleParUrl}
              onInput={(e) => setOracleParUrl((e.target as HTMLInputElement).value)}
            />
          )}

          {addType === "boomurl" && (
            <div style={{ display: "grid", gap: "8px" }}>
              <input
                type="password"
                class="admin-input"
                placeholder="paste existing boomurl api key (boom_sk_...)"
                value={boomApiKey}
                onInput={(e) => setBoomApiKey((e.target as HTMLInputElement).value)}
              />
              <div style={{ fontSize: "11px", opacity: 0.65 }}>
                or mint a free boomurl key right here (no signup — just verify a 6-digit email code):
              </div>
              <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                <input
                  type="email"
                  class="admin-input"
                  style={{ flex: 1, minWidth: "180px" }}
                  placeholder="your email for boomurl 6-digit code"
                  value={boomEmail}
                  onInput={(e) => setBoomEmail((e.target as HTMLInputElement).value)}
                />
                <button
                  type="button"
                  disabled={boomBusy || !boomEmail.trim()}
                  onClick={() => void handleBoomRequestCode()}
                  style={{
                    fontSize: "12px",
                    padding: "6px 12px",
                    borderRadius: "8px",
                    border: "1px solid rgba(255,255,255,0.2)",
                    background: "rgba(255,255,255,0.08)",
                    color: "#fff",
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                  }}
                >
                  {boomBusy ? "sending..." : "send code"}
                </button>
              </div>
              {boomCodeSent && (
                <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                  <input
                    type="text"
                    class="admin-input"
                    style={{ flex: 1, minWidth: "140px" }}
                    placeholder="enter 6-digit code from email"
                    value={boomCode}
                    onInput={(e) => setBoomCode((e.target as HTMLInputElement).value)}
                  />
                  <button
                    type="button"
                    disabled={boomBusy || !boomCode.trim()}
                    onClick={() => void handleBoomMintAndSave()}
                    style={{
                      fontSize: "12px",
                      fontWeight: 600,
                      padding: "6px 12px",
                      borderRadius: "8px",
                      border: "1px solid rgba(34,197,94,0.45)",
                      background: "rgba(34,197,94,0.22)",
                      color: "#86efac",
                      cursor: "pointer",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {boomBusy ? "minting..." : "verify & save key"}
                  </button>
                </div>
              )}
            </div>
          )}

          <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
            <label style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "12px", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={makePrimary}
                onChange={(e) => setMakePrimary((e.target as HTMLInputElement).checked)}
              />
              <span>set as primary</span>
            </label>
            <button
              type="button"
              class="admin-btn-primary"
              disabled={saving}
              onClick={() => void handleAddConfig()}
            >
              {saving ? "saving..." : "save config row"}
            </button>
            {statusMsg && <span style={{ fontSize: "12px", color: "#4ade80" }}>{statusMsg}</span>}
            {errorMsg && <span style={{ fontSize: "12px", color: "#f87171" }}>{errorMsg}</span>}
          </div>
        </div>
      </div>

      {/* Extra Mirror Pool */}
      <div class="admin-card" style={{ padding: "14px", borderRadius: "12px", background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.08)" }}>
        <h3 style={{ margin: "0 0 8px", fontSize: "14px" }}>extra mirrors pool ({mirrorPool.length})</h3>
        <textarea
          class="admin-input"
          rows={3}
          placeholder="paste one url per line (apps script, oracle, cloudflare, custom links)"
          value={bulkMirrors}
          onInput={(e) => setBulkMirrors((e.target as HTMLTextAreaElement).value)}
          style={{ width: "100%", marginBottom: "8px" }}
        />
        <button
          type="button"
          class="admin-btn-primary"
          disabled={saving || !bulkMirrors.trim()}
          onClick={async () => {
            const ok = await sendUpdate({ addMirrorsText: bulkMirrors }, "added mirrors!");
            if (ok) setBulkMirrors("");
          }}
        >
          add mirrors
        </button>

        {mirrorPool.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: "6px", marginTop: "12px", maxHeight: "200px", overflowY: "auto" }}>
            {mirrorPool.map((m) => (
              <div
                key={m.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                  padding: "6px 8px",
                  borderRadius: "8px",
                  background: "rgba(255,255,255,0.04)",
                  fontSize: "12px",
                }}
              >
                <span style={{ opacity: m.active ? 1 : 0.45, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  [{m.label}] {m.url}
                </span>
                <span style={{ opacity: 0.65 }}>{m.claims} uses</span>
                <button
                  type="button"
                  onClick={() => void sendUpdate({ toggleLockMirrorId: m.id }, m.locked ? "unlocked mirror" : "locked mirror")}
                  style={{ fontSize: "11px", padding: "3px 7px", borderRadius: "6px", cursor: "pointer" }}
                >
                  {m.locked ? "locked" : "lock"}
                </button>
                <button
                  type="button"
                  onClick={() => void sendUpdate({ toggleMirrorId: m.id }, "updated mirror")}
                  style={{ fontSize: "11px", padding: "3px 7px", borderRadius: "6px", cursor: "pointer" }}
                >
                  {m.active ? "disable" : "enable"}
                </button>
                <button
                  type="button"
                  disabled={Boolean(m.locked)}
                  onClick={() => void sendUpdate({ removeMirrorId: m.id }, "removed mirror")}
                  style={{ fontSize: "11px", padding: "3px 7px", borderRadius: "6px", cursor: m.locked ? "not-allowed" : "pointer", color: "#f87171", opacity: m.locked ? 0.35 : 1 }}
                >
                  delete
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {recentDeploys.length > 0 && (
        <div class="admin-card" style={{ padding: "14px", borderRadius: "12px", background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.08)" }}>
          <h3 style={{ margin: "0 0 8px", fontSize: "14px" }}>recent generated links ({recentDeploys.length})</h3>
          <div style={{ display: "flex", flexDirection: "column", gap: "4px", maxHeight: "160px", overflowY: "auto", fontSize: "12px" }}>
            {recentDeploys.map((d) => (
              <div key={`${d.url}-${d.createdAt}`} style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                <span style={{ opacity: 0.65, minWidth: "115px" }}>{d.provider}</span>
                <a href={d.url} target="_blank" rel="noopener noreferrer" style={{ color: "#93c5fd", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {d.url}
                </a>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
