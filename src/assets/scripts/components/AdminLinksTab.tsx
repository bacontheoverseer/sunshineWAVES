import { useCallback, useEffect, useState } from "preact/hooks";

interface MirrorItem {
  id: string;
  url: string;
  label: string;
  active: boolean;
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

export default function AdminLinksTab({ adminKey }: { adminKey: string }) {
  const [targetUrl, setTargetUrl] = useState("");
  const [githubRepo, setGithubRepo] = useState("");
  const [githubBranch, setGithubBranch] = useState("main");
  const [githubToken, setGithubToken] = useState("");
  const [hasGithubToken, setHasGithubToken] = useState(false);
  const [oracleParUrl, setOracleParUrl] = useState("");
  const [hasOracleParUrl, setHasOracleParUrl] = useState(false);
  const [oraclePreview, setOraclePreview] = useState("");
  const [bulkMirrors, setBulkMirrors] = useState("");
  const [mirrorPool, setMirrorPool] = useState<MirrorItem[]>([]);
  const [recentDeploys, setRecentDeploys] = useState<RecentDeploy[]>([]);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");

  const loadConfig = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/links/config", {
        headers: { "x-admin-key": adminKey },
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data?.config) {
        setTargetUrl(data.config.targetUrl || "");
        setGithubRepo(data.config.githubRepo || "");
        setGithubBranch(data.config.githubBranch || "main");
        setHasGithubToken(Boolean(data.config.hasGithubToken));
        setHasOracleParUrl(Boolean(data.config.hasOracleParUrl));
        setOraclePreview(data.config.oracleParPreview || "");
      }
      if (Array.isArray(data?.mirrorPool)) setMirrorPool(data.mirrorPool);
      if (Array.isArray(data?.recentDeploys)) setRecentDeploys(data.recentDeploys);
    } catch {}
  }, [adminKey]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const saveUpdate = async (payload: Record<string, unknown>, successText = "saved!") => {
    setSaving(true);
    setStatusMsg("");
    try {
      const res = await fetch("/api/admin/links/config", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-key": adminKey,
        },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error("failed to save");
      setStatusMsg(successText);
      setGithubToken("");
      setOracleParUrl("");
      setBulkMirrors("");
      await loadConfig();
    } catch (e) {
      setStatusMsg((e as Error)?.message || "error saving");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px", padding: "8px 0" }}>
      <div class="admin-card" style={{ padding: "14px", borderRadius: "12px", background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.08)" }}>
        <h3 style={{ margin: "0 0 8px", fontSize: "14px" }}>link generator providers</h3>
        <p style={{ margin: "0 0 12px", fontSize: "12px", opacity: 0.7 }}>
          here.now (svg & html) and direct svg links work automatically. optionally connect github (for jsdelivr/githack svg mass-deploy) or an oracle object storage par url below.
        </p>

        <div style={{ display: "grid", gap: "10px" }}>
          <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
            <span>default target url (leave blank for current origin)</span>
            <input
              type="text"
              class="admin-input"
              placeholder="https://analytics.bakeryos.net"
              value={targetUrl}
              onInput={(e) => setTargetUrl((e.target as HTMLInputElement).value)}
            />
          </label>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 120px", gap: "8px" }}>
            <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
              <span>github repo for jsdelivr svg (owner/repo)</span>
              <input
                type="text"
                class="admin-input"
                placeholder="username/svg-mirrors"
                value={githubRepo}
                onInput={(e) => setGithubRepo((e.target as HTMLInputElement).value)}
              />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
              <span>branch</span>
              <input
                type="text"
                class="admin-input"
                value={githubBranch}
                onInput={(e) => setGithubBranch((e.target as HTMLInputElement).value)}
              />
            </label>
          </div>

          <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
            <span>github personal access token {hasGithubToken ? "(configured ✓)" : "(not set)"}</span>
            <input
              type="password"
              class="admin-input"
              placeholder={hasGithubToken ? "enter new token to replace..." : "ghp_..."}
              value={githubToken}
              onInput={(e) => setGithubToken((e.target as HTMLInputElement).value)}
            />
          </label>

          <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
            <span>oracle object storage par write url {hasOracleParUrl ? `(${oraclePreview})` : "(not set)"}</span>
            <input
              type="text"
              class="admin-input"
              placeholder="https://objectstorage.us-ashburn-1.oraclecloud.com/p/.../n/.../b/.../o/"
              value={oracleParUrl}
              onInput={(e) => setOracleParUrl((e.target as HTMLInputElement).value)}
            />
          </label>

          <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
            <button
              type="button"
              class="admin-btn-primary"
              disabled={saving}
              onClick={() =>
                void saveUpdate(
                  {
                    targetUrl,
                    githubRepo,
                    githubBranch,
                    ...(githubToken.trim() ? { githubToken: githubToken.trim() } : {}),
                    ...(oracleParUrl.trim() ? { oracleParUrl: oracleParUrl.trim() } : {}),
                  },
                  "provider settings saved!",
                )
              }
            >
              {saving ? "saving..." : "save provider settings"}
            </button>
            {statusMsg && <span style={{ fontSize: "12px", color: "#4ade80" }}>{statusMsg}</span>}
          </div>
        </div>
      </div>

      <div class="admin-card" style={{ padding: "14px", borderRadius: "12px", background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.08)" }}>
        <h3 style={{ margin: "0 0 8px", fontSize: "14px" }}>apps script & custom mirror pool ({mirrorPool.length})</h3>
        <textarea
          class="admin-input"
          rows={3}
          placeholder="paste one url per line (https://script.google.com/macros/s/.../exec, oracle, cloudflare, etc.)"
          value={bulkMirrors}
          onInput={(e) => setBulkMirrors((e.target as HTMLTextAreaElement).value)}
          style={{ width: "100%", marginBottom: "8px" }}
        />
        <button
          type="button"
          class="admin-btn-primary"
          disabled={saving || !bulkMirrors.trim()}
          onClick={() => void saveUpdate({ addMirrorsText: bulkMirrors }, "added mirrors to pool!")}
        >
          add mirrors to pool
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
                {m.reports > 0 && <span style={{ color: "#f87171" }}>{m.reports} reports</span>}
                <button
                  type="button"
                  onClick={() => void saveUpdate({ toggleMirrorId: m.id }, "updated mirror")}
                  style={{ fontSize: "11px", padding: "3px 7px", borderRadius: "6px", cursor: "pointer" }}
                >
                  {m.active ? "disable" : "enable"}
                </button>
                <button
                  type="button"
                  onClick={() => void saveUpdate({ removeMirrorId: m.id }, "removed mirror")}
                  style={{ fontSize: "11px", padding: "3px 7px", borderRadius: "6px", cursor: "pointer", color: "#f87171" }}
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
          <h3 style={{ margin: "0 0 8px", fontSize: "14px" }}>recent auto-deployed links ({recentDeploys.length})</h3>
          <div style={{ display: "flex", flexDirection: "column", gap: "4px", maxHeight: "160px", overflowY: "auto", fontSize: "12px" }}>
            {recentDeploys.map((d) => (
              <div key={`${d.url}-${d.createdAt}`} style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                <span style={{ opacity: 0.65, minWidth: "95px" }}>{d.provider}</span>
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
