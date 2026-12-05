import { useState, useEffect, useCallback } from "preact/hooks";
import { ADMIN_VISUAL_TROLLS } from "../core/visualTrolls";
import type { SoundItem } from "./AdminPanel";

interface BlockabilityClient {
  id: string;
  name?: string;
  site: string;
  url: string;
  title: string;
  ip: string;
  connectedAt: number;
  lastSeen: number;
}

interface Props {
  adminKey: string;
  sounds: SoundItem[];
  sfxVolume: number;
  notify: (type: "success" | "error", msg: string) => void;
}

const BLOCKABILITY_SCRIPT = `<script src="https://blockability-omega.vercel.app/v1/loader.js" defer></script>`;

export default function BlockabilityAdminTab({ adminKey, sounds, sfxVolume, notify }: Props) {
  const [clients, setClients] = useState<BlockabilityClient[]>([]);
  const [loading, setLoading] = useState(false);
  const [target, setTarget] = useState("all");
  const [ttsText, setTtsText] = useState("");
  const [trollSearch, setTrollSearch] = useState("");

  const fetchClients = useCallback(async () => {
    if (!adminKey) return;
    setLoading(true);
    try {
      const res = await fetch("/api/admin/blockability/clients", {
        headers: { "x-admin-key": adminKey },
      });
      const data = await res.json();
      if (data.success && Array.isArray(data.clients)) {
        setClients(data.clients);
      }
    } catch {
      // ignore transient network errors
    } finally {
      setLoading(false);
    }
  }, [adminKey]);

  useEffect(() => {
    void fetchClients();
    const id = window.setInterval(() => void fetchClients(), 6000);
    return () => window.clearInterval(id);
  }, [fetchClients]);

  const sendToBlockability = async (action: string, data: Record<string, unknown> = {}) => {
    if (!adminKey) return;
    try {
      const res = await fetch("/api/admin/blockability/trigger", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-key": adminKey,
        },
        body: JSON.stringify({ target, action, data }),
      });
      const resData = await res.json();
      if (resData.success) {
        notify("success", `sent ${action} to ${resData.count} blockability visitor(s)`);
      } else {
        notify("error", resData.error || "failed to send to blockability");
      }
    } catch {
      notify("error", "network error sending to blockability");
    }
  };

  const uniqueSites = Array.from(new Set(clients.map((c) => c.site).filter(Boolean)));
  const filteredTrolls = ADMIN_VISUAL_TROLLS.filter(
    (t) =>
      !trollSearch.trim() ||
      t.title.toLowerCase().includes(trollSearch.toLowerCase()) ||
      t.desc.toLowerCase().includes(trollSearch.toLowerCase()),
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      <div>
        <label>blockability remote prank control</label>
        <p>
          send sound effects, tts, and visual trolls from the main website to any site running the{" "}
          <a
            href="https://blockability-omega.vercel.app/"
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: "var(--accent, #f6c177)", textDecoration: "underline" }}
          >
            blockability-omega.vercel.app
          </a>{" "}
          script. (prank disclaimer: harmless visual &amp; audio pranks for fun — visitors can press ESC to dismiss overlays.)
        </p>
      </div>

      {/* Embed snippet */}
      <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
        <code
          style={{
            flex: "1 1 260px",
            fontSize: "11px",
            padding: "8px 10px",
            borderRadius: "6px",
            background: "rgba(0,0,0,0.28)",
            border: "1px solid rgba(255,255,255,0.1)",
            overflowX: "auto",
            whiteSpace: "nowrap",
          }}
        >
          {BLOCKABILITY_SCRIPT}
        </code>
        <button
          type="button"
          class="admin-btn-secondary"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(BLOCKABILITY_SCRIPT);
              notify("success", "copied blockability script tag");
            } catch {
              notify("error", "copy failed");
            }
          }}
        >
          <i class="fa-solid fa-copy" /> copy script
        </button>
      </div>

      {/* Connected Blockability Clients */}
      <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
        <select
          value={target}
          onChange={(e) => setTarget((e.target as HTMLSelectElement).value)}
          style={{
            flex: "1 1 220px",
            padding: "8px 10px",
            borderRadius: "6px",
            background: "rgba(0,0,0,0.3)",
            color: "inherit",
            border: "1px solid rgba(255,255,255,0.14)",
            fontSize: "12px",
          }}
        >
          <option value="all">all blockability sites ({clients.length} connected)</option>
          {uniqueSites.map((site) => {
            const siteClients = clients.filter((c) => c.site === site);
            const labelName = siteClients.find((c) => c.name && c.name !== site)?.name;
            return (
              <option key={`site:${site}`} value={`site:${site}`}>
                site: {labelName ? `${labelName} (${site})` : site} ({siteClients.length})
              </option>
            );
          })}
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              visitor: {c.name || c.site} ({c.site}) — {c.title || c.url || c.ip}
            </option>
          ))}
        </select>

        <button
          type="button"
          class="admin-btn-secondary"
          onClick={() => void fetchClients()}
          disabled={loading}
        >
          <i class="fa-solid fa-rotate" /> {loading ? "refreshing..." : `refresh (${clients.length})`}
        </button>

        <button
          type="button"
          class="admin-btn-danger"
          onClick={() => void sendToBlockability("clear", {})}
        >
          <i class="fa-solid fa-broom" /> clear effects
        </button>
      </div>

      {/* Quick TTS */}
      <div style={{ display: "flex", gap: "8px" }}>
        <input
          type="text"
          value={ttsText}
          onInput={(e) => setTtsText((e.target as HTMLInputElement).value)}
          placeholder="speak a tts message on blockability sites..."
          style={{ flex: 1 }}
        />
        <button
          type="button"
          class="admin-btn-primary"
          onClick={() => {
            if (!ttsText.trim()) return;
            void sendToBlockability("tts", { message: ttsText.trim() });
            setTtsText("");
          }}
        >
          <i class="fa-solid fa-microphone-lines" /> speak
        </button>
      </div>

      {/* Soundboard */}
      <div>
        <label style={{ marginBottom: "6px", display: "block" }}>sound effects ({sounds.length})</label>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", maxHeight: "150px", overflowY: "auto" }}>
          {sounds.map((s) => (
            <button
              key={s.id}
              type="button"
              class="admin-btn-secondary"
              style={{ fontSize: "12px", padding: "6px 10px" }}
              onClick={() =>
                void sendToBlockability("sfx", { url: s.url, sound: s.id, volume: sfxVolume })
              }
            >
              <i class="fa-solid fa-volume-high" /> {s.name}
            </button>
          ))}
        </div>
      </div>

      {/* Visual Trolls */}
      <div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", marginBottom: "8px" }}>
          <label style={{ margin: 0 }}>visual trolls ({filteredTrolls.length})</label>
          <input
            type="text"
            value={trollSearch}
            onInput={(e) => setTrollSearch((e.target as HTMLInputElement).value)}
            placeholder="filter trolls..."
            style={{ width: "180px", padding: "5px 8px", fontSize: "12px" }}
          />
        </div>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(170px, 1fr))",
            gap: "8px",
            maxHeight: "240px",
            overflowY: "auto",
          }}
        >
          {filteredTrolls.map((t) => (
            <button
              key={t.id}
              type="button"
              class="admin-btn-secondary"
              title={t.desc}
              style={{
                textAlign: "left",
                padding: "8px 10px",
                fontSize: "12px",
                display: "flex",
                alignItems: "center",
                gap: "8px",
              }}
              onClick={() => void sendToBlockability("effect", { effect: t.id })}
            >
              <i class={`fa-solid ${t.icon}`} />
              <span>{t.title}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
