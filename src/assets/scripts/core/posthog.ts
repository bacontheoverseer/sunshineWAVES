import posthog from "posthog-js";

const buildToken = (import.meta.env.VITE_PUBLIC_POSTHOG_PROJECT_TOKEN as string | undefined) || "";
const buildHost = (import.meta.env.VITE_PUBLIC_POSTHOG_HOST as string | undefined) || "";

function isTouchMobileOrTablet(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/(iPad|iPhone|iPod|Android|Mobile)/i.test(ua)) return true;
  if (navigator.platform === "MacIntel" && (navigator.maxTouchPoints || 0) > 1) return true;
  return false;
}

interface IdentifiableUser {
  id?: string | number;
  username?: string;
}

let identifiedId: string | null = null;
let posthogInitialized = false;

export function identifyUser(user: IdentifiableUser | null | undefined): void {
  if (!posthog.__loaded) return;
  const id = user?.id;
  if (id === undefined || id === null || id === "") return;
  const distinctId = String(id);
  if (identifiedId === distinctId) return;
  identifiedId = distinctId;
  posthog.identify(distinctId, user?.username ? { username: user.username } : undefined);
}

export function resetIdentity(): void {
  if (!posthog.__loaded || identifiedId === null) return;
  identifiedId = null;
  posthog.reset();
}

function hydrateIdentityFromStorage(): void {
  try {
    const raw = localStorage.getItem("auth_user");
    if (raw) identifyUser(JSON.parse(raw));
  } catch {}
}

function initPostHogClient(token: string, rawHost?: string): void {
  const cleanToken = String(token || "").trim();
  if (!cleanToken || posthogInitialized) return;
  posthogInitialized = true;
  const apiHost = String(rawHost || "").trim() || "/pulse";
  const mobile = isTouchMobileOrTablet();
  posthog.init(cleanToken, {
    api_host: apiHost,
    ui_host: "https://us.posthog.com",
    defaults: "2026-01-30",
    capture_exceptions: true,
    disable_session_recording: mobile,
  });
  hydrateIdentityFromStorage();
}

if (buildToken) {
  initPostHogClient(buildToken, buildHost || "/pulse");
} else if (typeof window !== "undefined") {
  // Runtime fallback when built without VITE_PUBLIC_POSTHOG_* build args (e.g. worker VPSes)
  void fetch("/api/config/public", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((cfg) => {
      if (cfg && typeof cfg.posthogToken === "string" && cfg.posthogToken.trim()) {
        initPostHogClient(cfg.posthogToken, cfg.posthogHost || "/pulse");
      }
    })
    .catch(() => {});
}

if (typeof window !== "undefined") {
  window.addEventListener("cloudsync-auth-changed", (e) => {
    const user = (e as CustomEvent<IdentifiableUser | null>).detail;
    if (user) identifyUser(user);
    else resetIdentity();
  });

  hydrateIdentityFromStorage();
}

export default posthog;
