/**
 * Operation Cookie — Game Favorites, Universal Cloud Save Vault, Ratings/Reviews & Playtime Mastery Badges
 */

export const FAVORITE_GAMES_STORAGE_KEY = "cookie_favorite_games_v1";

export interface GameReviewSummary {
  up: number;
  down: number;
  total: number;
  pct: number;
}

export interface GameReviewEntry {
  username: string;
  positive: boolean;
  comment: string;
  createdAt: number;
  updatedAt: number;
  playSeconds?: number;
  clan?: {
    id: string;
    tag: string;
    name: string;
    color: string;
    icon?: string;
    rank?: number;
  } | null;
}

export interface PlaytimeMasteryBadge {
  tier: "none" | "rookie" | "bronze" | "silver" | "gold" | "diamond";
  label: string;
  color: string;
  icon: string;
}

const SKIP_SAVE_KEYS = new Set([
  "auth_user",
  "auth_token",
  "sunshine-sync-meta",
  "sunshine_device_storage_token",
  "sunshine_admin_key",
  "sunshine_admin_username",
]);

const SKIP_IDB_NAMES = new Set([
  "workbox-expiration",
  "sunshine-device-db",
  "__scramjet",
]);

export function normalizeGameKey(rawName: string | null | undefined): string {
  return String(rawName || "")
    .replace(/^game:\s*/i, "")
    .trim()
    .toLowerCase();
}

export function getFavoriteGames(): string[] {
  try {
    const raw = localStorage.getItem(FAVORITE_GAMES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of parsed) {
      const k = normalizeGameKey(String(item || ""));
      if (k && !seen.has(k)) {
        seen.add(k);
        out.push(k);
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function isGameFavorited(gameName: string | null | undefined): boolean {
  const k = normalizeGameKey(gameName);
  if (!k) return false;
  return getFavoriteGames().includes(k);
}

export function toggleFavoriteGame(gameName: string | null | undefined): {
  favorited: boolean;
  favorites: string[];
} {
  const k = normalizeGameKey(gameName);
  const current = getFavoriteGames();
  if (!k) return { favorited: false, favorites: current };
  const exists = current.includes(k);
  const next = exists ? current.filter((x) => x !== k) : [k, ...current];
  try {
    localStorage.setItem(FAVORITE_GAMES_STORAGE_KEY, JSON.stringify(next));
  } catch {}
  try {
    window.dispatchEvent(
      new CustomEvent("cookie-favorites-updated", {
        detail: { game: k, favorited: !exists, favorites: next },
      }),
    );
  } catch {}
  return { favorited: !exists, favorites: next };
}

export function computePlaytimeMastery(seconds: number): PlaytimeMasteryBadge {
  const s = Math.max(0, Number(seconds) || 0);
  if (s >= 10 * 3600) {
    return { tier: "diamond", label: "diamond master", color: "#38bdf8", icon: "fa-gem" };
  }
  if (s >= 3 * 3600) {
    return { tier: "gold", label: "gold grinder", color: "#facc15", icon: "fa-crown" };
  }
  if (s >= 3600) {
    return { tier: "silver", label: "silver regular", color: "#cbd5e1", icon: "fa-medal" };
  }
  if (s >= 900) {
    return { tier: "bronze", label: "bronze player", color: "#fb923c", icon: "fa-award" };
  }
  if (s >= 60) {
    return { tier: "rookie", label: "rookie", color: "#4ade80", icon: "fa-seedling" };
  }
  return { tier: "none", label: "", color: "#94a3b8", icon: "fa-gamepad" };
}

interface DBRecord {
  key: unknown;
  value: unknown;
}

interface DBStoreDump {
  __isExportFormatV2: boolean;
  usesOutOfLineKeys: boolean;
  keyPath?: string | string[] | null;
  autoIncrement?: boolean;
  version?: number;
  data: DBRecord[];
}

async function dumpSingleDatabase(
  idb: IDBFactory,
  dbName: string,
): Promise<Record<string, DBStoreDump> | null> {
  return new Promise((resolve) => {
    try {
      const req = idb.open(dbName);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
      req.onsuccess = () => {
        const db = req.result;
        const storeNames = Array.from(db.objectStoreNames);
        if (storeNames.length === 0) {
          db.close();
          resolve(null);
          return;
        }
        const out: Record<string, DBStoreDump> = {};
        let tx: IDBTransaction;
        try {
          tx = db.transaction(storeNames, "readonly");
        } catch {
          db.close();
          resolve(null);
          return;
        }
        Promise.all(
          storeNames.map(
            (sName) =>
              new Promise<void>((resStore) => {
                try {
                  const st = tx.objectStore(sName);
                  const outOfLine = !st.keyPath && !st.autoIncrement;
                  const valReq = st.getAll();
                  valReq.onerror = () => resStore();
                  valReq.onsuccess = () => {
                    const vals = valReq.result || [];
                    if (outOfLine) {
                      const keyReq = st.getAllKeys();
                      keyReq.onerror = () => resStore();
                      keyReq.onsuccess = () => {
                        const keys = keyReq.result || [];
                        out[sName] = {
                          __isExportFormatV2: true,
                          usesOutOfLineKeys: true,
                          keyPath: st.keyPath as string | string[] | null,
                          autoIncrement: st.autoIncrement,
                          version: db.version,
                          data: keys.map((k, idx) => ({ key: k, value: vals[idx] })),
                        };
                        resStore();
                      };
                    } else {
                      out[sName] = {
                        __isExportFormatV2: true,
                        usesOutOfLineKeys: false,
                        keyPath: st.keyPath as string | string[] | null,
                        autoIncrement: st.autoIncrement,
                        version: db.version,
                        data: vals as DBRecord[],
                      };
                      resStore();
                    }
                  };
                } catch {
                  resStore();
                }
              }),
          ),
        ).then(() => {
          db.close();
          resolve(Object.keys(out).length > 0 ? out : null);
        });
      };
    } catch {
      resolve(null);
    }
  });
}

async function restoreSingleDatabase(
  idb: IDBFactory,
  dbName: string,
  dbDump: Record<string, DBStoreDump>,
): Promise<void> {
  const storeNames = Object.keys(dbDump || {});
  if (storeNames.length === 0) return;

  let db = await new Promise<IDBDatabase | null>((resolve) => {
    try {
      const r = idb.open(dbName);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => resolve(null);
      r.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  if (!db) return;

  let existingStores = Array.from(db.objectStoreNames);
  const missing = storeNames.filter((s) => !existingStores.includes(s));
  if (missing.length > 0) {
    const nextVer = Math.max(
      (db.version || 1) + 1,
      ...storeNames.map((s) => Number(dbDump[s]?.version) || 1),
    );
    db.close();
    db = await new Promise<IDBDatabase | null>((resolve) => {
      try {
        const up = idb.open(dbName, nextVer);
        up.onupgradeneeded = () => {
          const udb = up.result;
          for (const sName of storeNames) {
            if (udb.objectStoreNames.contains(sName)) continue;
            const meta = dbDump[sName];
            const opts: IDBObjectStoreParameters = {};
            if (meta?.keyPath) opts.keyPath = meta.keyPath;
            if (meta?.autoIncrement) opts.autoIncrement = true;
            try {
              udb.createObjectStore(sName, opts);
            } catch {}
          }
        };
        up.onsuccess = () => resolve(up.result);
        up.onerror = () => resolve(null);
        up.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    if (!db) return;
    existingStores = Array.from(db.objectStoreNames);
  }

  const validStores = storeNames.filter((s) => existingStores.includes(s));
  if (validStores.length === 0) {
    db.close();
    return;
  }

  try {
    const tx = db.transaction(validStores, "readwrite");
    await Promise.all(
      validStores.map(
        (sName) =>
          new Promise<void>((resStore) => {
            try {
              const st = tx.objectStore(sName);
              st.clear().onsuccess = () => {
                const dump = dbDump[sName];
                const records = Array.isArray(dump?.data) ? dump.data : [];
                const outOfLine = Boolean(dump?.usesOutOfLineKeys);
                Promise.all(
                  records.map(
                    (rec) =>
                      new Promise<void>((resPut) => {
                        try {
                          const putReq = outOfLine
                            ? st.put(rec.value, rec.key as IDBValidKey)
                            : st.put(rec);
                          putReq.onsuccess = () => resPut();
                          putReq.onerror = () => resPut();
                        } catch {
                          resPut();
                        }
                      }),
                  ),
                ).then(() => resStore());
              };
            } catch {
              resStore();
            }
          }),
      ),
    );
  } catch {}
  db.close();
}

function getAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  try {
    const token = localStorage.getItem("auth_token") || "";
    if (token) {
      headers["x-cloudsync-token"] = token;
      headers.Authorization = `Bearer ${token}`;
    }
  } catch {}
  return headers;
}

export async function saveActiveGameProgressToCloud(
  gameTitle: string,
  iframe?: HTMLIFrameElement | null,
): Promise<{ success: boolean; keyCount: number; dbCount: number; error?: string }> {
  const gameKey = normalizeGameKey(gameTitle);
  if (!gameKey) {
    return { success: false, keyCount: 0, dbCount: 0, error: "No active game selected" };
  }

  const lsSnapshot: Record<string, string> = {};
  // 1) Collect top-window localStorage (Scramjet/UV proxied games share same-origin storage with prefixes)
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || SKIP_SAVE_KEYS.has(k)) continue;
      // Skip large Operation Cookie chat/UI caches so per-game vault stays focused on game saves
      if (
        k.startsWith("cookie_chat_") ||
        k.startsWith("cookie_space_") ||
        k === "betaHomepageDecorations"
      ) {
        continue;
      }
      const val = localStorage.getItem(k);
      if (val !== null && val.length <= 512_000) {
        lsSnapshot[k] = val;
      }
    }
  } catch {}

  // 2) Also inspect iframe window's own localStorage in case it uses a sandboxed/sub-frame storage wrapper
  let originKey = "";
  try {
    const win = iframe?.contentWindow;
    if (win) {
      originKey = win.location?.pathname || "";
      const frameLs = win.localStorage;
      if (frameLs && frameLs !== localStorage) {
        for (let i = 0; i < frameLs.length; i++) {
          const k = frameLs.key(i);
          if (!k || SKIP_SAVE_KEYS.has(k)) continue;
          const val = frameLs.getItem(k);
          if (val !== null && val.length <= 512_000) {
            lsSnapshot[`__frame__:${k}`] = val;
          }
        }
      }
    }
  } catch {}

  // 3) Collect IndexedDB databases (Unity / Godot / Eaglercraft / RetroArch / HTML5 engines store saves in IDB!)
  const idbSnapshot: Record<string, Record<string, DBStoreDump>> = {};
  const collectFromIdbFactory = async (idb: IDBFactory | undefined) => {
    if (!idb || typeof idb.databases !== "function") return;
    try {
      const dbs = await idb.databases();
      for (const info of dbs) {
        const name = info.name;
        if (!name || SKIP_IDB_NAMES.has(name) || idbSnapshot[name]) continue;
        const dumped = await dumpSingleDatabase(idb, name);
        if (dumped) {
          idbSnapshot[name] = dumped;
        }
      }
    } catch {}
  };

  await collectFromIdbFactory(window.indexedDB);
  try {
    const frameIdb = iframe?.contentWindow?.indexedDB;
    if (frameIdb && frameIdb !== window.indexedDB) {
      await collectFromIdbFactory(frameIdb);
    }
  } catch {}

  try {
    const res = await fetch("/api/games/cloud-save", {
      method: "POST",
      credentials: "same-origin",
      headers: getAuthHeaders(),
      body: JSON.stringify({
        game: gameKey,
        save: {
          originKey,
          localStorage: lsSnapshot,
          indexedDB: idbSnapshot,
        },
      }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.success) {
      return {
        success: false,
        keyCount: 0,
        dbCount: 0,
        error: data?.error || "Sign in to CloudSync to save game progress",
      };
    }

    // Also trigger full CloudSync sync in background so global account sync stays up to date
    try {
      window.dispatchEvent(new CustomEvent("cloudsync-force-sync"));
    } catch {}

    return {
      success: true,
      keyCount: Object.keys(lsSnapshot).length,
      dbCount: Object.keys(idbSnapshot).length,
    };
  } catch {
    return {
      success: false,
      keyCount: 0,
      dbCount: 0,
      error: "Network error uploading cloud save",
    };
  }
}

export async function restoreActiveGameProgressFromCloud(
  gameTitle: string,
  iframe?: HTMLIFrameElement | null,
): Promise<{ success: boolean; updatedAt?: string; error?: string }> {
  const gameKey = normalizeGameKey(gameTitle);
  if (!gameKey) {
    return { success: false, error: "No active game selected" };
  }

  try {
    const res = await fetch(`/api/games/cloud-save?game=${encodeURIComponent(gameKey)}`, {
      credentials: "same-origin",
      headers: getAuthHeaders(),
      cache: "no-store",
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.success) {
      return {
        success: false,
        error: data?.error || "Sign in to CloudSync to restore game saves",
      };
    }
    const save = data.save;
    if (!save) {
      return {
        success: false,
        error: `No cloud save stored yet for "${gameTitle}" — click Save first!`,
      };
    }

    const lsData = (save.localStorage || {}) as Record<string, string>;
    const frameLsEntries: Array<[string, string]> = [];
    for (const [k, v] of Object.entries(lsData)) {
      if (SKIP_SAVE_KEYS.has(k) || typeof v !== "string") continue;
      if (k.startsWith("__frame__:")) {
        frameLsEntries.push([k.slice("__frame__:".length), v]);
      } else {
        try {
          localStorage.setItem(k, v);
        } catch {}
      }
    }

    if (frameLsEntries.length > 0) {
      try {
        const frameLs = iframe?.contentWindow?.localStorage;
        if (frameLs) {
          for (const [fk, fv] of frameLsEntries) {
            try {
              frameLs.setItem(fk, fv);
            } catch {}
          }
        }
      } catch {}
    }

    const idbData = (save.indexedDB || {}) as Record<string, Record<string, DBStoreDump>>;
    for (const [dbName, dbDump] of Object.entries(idbData)) {
      if (!dbName || SKIP_IDB_NAMES.has(dbName)) continue;
      await restoreSingleDatabase(window.indexedDB, dbName, dbDump);
    }

    // Reload the game iframe ONLY when an actual game URL is loaded (never reload an empty about:blank tab, which reloads the parent origin!)
    if (iframe && iframe.src && iframe.src !== "about:blank") {
      try {
        const frameHref = iframe.contentWindow?.location?.href || "";
        if (frameHref && frameHref !== "about:blank") {
          iframe.contentWindow?.location.reload();
        } else {
          iframe.src = iframe.src;
        }
      } catch {
        iframe.src = iframe.src;
      }
    }

    return {
      success: true,
      updatedAt: save.updatedAt || "",
    };
  } catch {
    return {
      success: false,
      error: "Connection error restoring game save",
    };
  }
}
