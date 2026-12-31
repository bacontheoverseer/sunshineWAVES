import pg from "pg";
import dotenv from "dotenv";

dotenv.config({ quiet: true });

const { Pool } = pg;

const rawUrl =
  String(process.env.USE_SUPABASE_CLOUDSYNC || "").trim().toLowerCase() === "false"
    ? ""
    : (process.env.AIVEN_DATABASE_URL || "").trim();
export const isAivenConfigured = Boolean(rawUrl);

const POOL_DEFAULTS = {
  max: 5,
  idleTimeoutMillis: 15000,
  connectionTimeoutMillis: 10000,
  statement_timeout: 15000,
  query_timeout: 15000,
  keepAlive: true,
  keepAliveInitialDelayMillis: 10000,
};

function buildPoolConfig(connectionUrl) {
  if (!connectionUrl) {
    return { ...POOL_DEFAULTS };
  }
  try {
    const parsed = new URL(connectionUrl);
    return {
      host: parsed.hostname,
      port: Number(parsed.port || 5432),
      user: decodeURIComponent(parsed.username),
      password: decodeURIComponent(parsed.password),
      database: parsed.pathname.replace(/^\//, "") || "defaultdb",
      ...POOL_DEFAULTS,
      ssl: { rejectUnauthorized: false },
    };
  } catch {
    return {
      connectionString: connectionUrl,
      ...POOL_DEFAULTS,
      ssl: { rejectUnauthorized: false },
    };
  }
}

function isTransientConnectionError(err) {
  if (!err) return false;
  const code = String(err.code || "").toUpperCase();
  if (
    code === "ECONNRESET" ||
    code === "ETIMEDOUT" ||
    code === "EPIPE" ||
    code === "ECONNREFUSED" ||
    code === "ENOTFOUND" ||
    code === "EAI_AGAIN" ||
    code === "57P01" ||
    code === "57P02" ||
    code === "57P03" ||
    code === "08000" ||
    code === "08003" ||
    code === "08006"
  ) {
    return true;
  }
  const msg = String(err.message || "");
  return /connection terminated|client has encountered a connection error|socket hang up|cannot use a pool after calling end|connection ended|timeout expired|the database system is starting up/i.test(
    msg
  );
}

function createManagedPool() {
  if (!isAivenConfigured) return null;
  const p = new Pool(buildPoolConfig(rawUrl));
  p.on("error", (err) => {
    console.warn("[aiven-db] Idle client error (handled):", err?.message || err);
  });
  return p;
}

export let pool = createManagedPool();

let lastClockTickAt = Date.now();
let lastResetAt = 0;

export function resetPool(reason = "reconnect") {
  if (!isAivenConfigured) return null;
  const now = Date.now();
  // Avoid thrashing if multiple requests notice a resume at the exact same millisecond
  if (pool && now - lastResetAt < 1000 && reason !== "force") {
    return pool;
  }
  lastResetAt = now;
  const oldPool = pool;
  pool = createManagedPool();
  if (oldPool) {
    oldPool.end().catch(() => {});
  }
  console.log(`[aiven-db] Pool recreated (${reason})`);
  return pool;
}

function checkForVmResume(source = "timer") {
  const now = Date.now();
  const gapMs = now - lastClockTickAt;
  lastClockTickAt = now;
  // Normal timer ticks every 5s; a jump > 20s indicates the Fly microVM was suspended & resumed
  if (isAivenConfigured && gapMs > 20000) {
    resetPool(`vm-resume-${source}-${Math.round(gapMs / 1000)}s`);
    return true;
  }
  return false;
}

if (isAivenConfigured) {
  // Detect Fly.io VM suspend/resume via wall-clock jump and warm a fresh DB connection immediately
  const resumeWatchTimer = setInterval(() => {
    if (checkForVmResume("timer") && pool) {
      pool.query("SELECT 1;").catch((err) => {
        console.warn("[aiven-db] Post-resume warm-up query warning:", err?.message || err);
      });
    }
  }, 5000);
  if (typeof resumeWatchTimer.unref === "function") {
    resumeWatchTimer.unref();
  }

  // Lightweight background keep-alive every 3 hours so Aiven Free does not power off during quiet periods
  const THREE_HOURS_MS = 3 * 60 * 60 * 1000;
  const keepAliveTimer = setInterval(async () => {
    try {
      await query("SELECT 1;");
    } catch (err) {
      console.warn("[aiven-db] Keep-alive query warning:", err?.message || err);
    }
  }, THREE_HOURS_MS);
  if (typeof keepAliveTimer.unref === "function") {
    keepAliveTimer.unref();
  }
}

export async function query(text, params = []) {
  if (!isAivenConfigured) {
    throw new Error("AIVEN_DATABASE_URL is not configured");
  }
  // If a request arrives immediately after VM unsuspend before the 5s timer ticks, reset stale sockets first
  checkForVmResume("request");
  if (!pool) {
    resetPool("init");
  }
  try {
    return await pool.query(text, params);
  } catch (err) {
    if (isTransientConnectionError(err)) {
      resetPool(`retry:${err?.code || "conn"}`);
      return await pool.query(text, params);
    }
    throw err;
  }
}

export function createClusterListenerClient() {
  if (!isAivenConfigured || !rawUrl) return null;
  const cfg = buildPoolConfig(rawUrl);
  // Dedicated single pg.Client for LISTEN/NOTIFY (no statement/query timeout)
  return new pg.Client({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    database: cfg.database,
    connectionString: cfg.connectionString,
    ssl: cfg.ssl,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10000,
  });
}

export default {
  get pool() {
    return pool;
  },
  query,
  resetPool,
  createClusterListenerClient,
  isAivenConfigured,
};
