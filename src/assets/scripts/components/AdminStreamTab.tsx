import { useCallback, useEffect, useState } from "preact/hooks";

export default function AdminStreamTab({ adminKey }: { adminKey: string }) {
  const [hasTakoKey, setHasTakoKey] = useState(false);
  const [takoPreview, setTakoPreview] = useState("");
  const [hasTmdbKey, setHasTmdbKey] = useState(false);
  const [tmdbPreview, setTmdbPreview] = useState("");
  const [takoKey, setTakoKey] = useState("");
  const [tmdbKey, setTmdbKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/admin/stream/config", {
        headers: { "x-admin-key": adminKey },
      });
      if (!r.ok) return;
      const d = await r.json();
      setHasTakoKey(Boolean(d?.hasTakoKey));
      setTakoPreview(d?.takoPreview || "");
      setHasTmdbKey(Boolean(d?.hasTmdbKey));
      setTmdbPreview(d?.tmdbPreview || "");
    } catch {}
  }, [adminKey]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (payload: Record<string, unknown>, okText: string) => {
    setSaving(true);
    setMsg("");
    try {
      const r = await fetch("/api/admin/stream/config", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-key": adminKey },
        body: JSON.stringify(payload),
      });
      if (!r.ok) throw new Error("failed to save");
      setTakoKey("");
      setTmdbKey("");
      setMsg(okText);
      await load();
    } catch (e) {
      setMsg((e as Error)?.message || "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "14px", padding: "8px 0" }}>
      <div class="admin-card" style={{ padding: "14px", borderRadius: "12px", background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.08)" }}>
        <h3 style={{ margin: "0 0 8px", fontSize: "14px" }}>stream api keys (tako + tmdb)</h3>
        <p style={{ margin: "0 0 12px", fontSize: "12px", opacity: 0.72 }}>
          saved to aiven database — persists across refreshes & restarts. your tako key stays server-side only and is injected on <code>/stream/*</code>.
        </p>

        <div style={{ display: "grid", gap: "10px" }}>
          <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
            <span>
              tako app key {hasTakoKey ? `(configured: ${takoPreview})` : "(required for playback & manga)"}
            </span>
            <input
              type="password"
              class="admin-input"
              placeholder="paste your TAKO_KEY from tako dashboard..."
              value={takoKey}
              onInput={(e) => setTakoKey((e.target as HTMLInputElement).value)}
            />
          </label>

          <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "12px" }}>
            <span>
              tmdb api key (v3) {hasTmdbKey ? `(configured: ${tmdbPreview})` : "(optional — enables full movie & tv search)"}
            </span>
            <input
              type="password"
              class="admin-input"
              placeholder="paste free TMDB v3 API key (optional)..."
              value={tmdbKey}
              onInput={(e) => setTmdbKey((e.target as HTMLInputElement).value)}
            />
          </label>

          <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
            <button
              type="button"
              class="admin-btn-primary"
              disabled={saving || (!takoKey.trim() && !tmdbKey.trim())}
              onClick={() =>
                void save(
                  {
                    ...(takoKey.trim() ? { takoKey: takoKey.trim() } : {}),
                    ...(tmdbKey.trim() ? { tmdbKey: tmdbKey.trim() } : {}),
                  },
                  "saved stream keys to aiven!",
                )
              }
            >
              {saving ? "saving..." : "save stream keys"}
            </button>
            {msg && <span style={{ fontSize: "12px", color: "#4ade80" }}>{msg}</span>}
          </div>
        </div>
      </div>
    </div>
  );
}
