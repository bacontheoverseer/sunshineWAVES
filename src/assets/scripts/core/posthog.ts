import posthog from "posthog-js";

const token = import.meta.env.VITE_PUBLIC_POSTHOG_PROJECT_TOKEN as string | undefined;
const host = import.meta.env.VITE_PUBLIC_POSTHOG_HOST as string | undefined;

function reportMissing(name: string) {
  if (import.meta.env.DEV) {
    throw new Error(
      `${name} variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once ${name} is configured`,
    );
  }
}

function isTouchMobileOrTablet(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/(iPad|iPhone|iPod|Android|Mobile)/i.test(ua)) return true;
  if (navigator.platform === "MacIntel" && (navigator.maxTouchPoints || 0) > 1) return true;
  return false;
}

if (token && host) {
  const mobile = isTouchMobileOrTablet();
  posthog.init(token, {
    api_host: host,
    defaults: "2026-01-30",
    // Global error handler: wraps window.onerror and onunhandledrejection
    capture_exceptions: true,
    // Disable heavy rrweb DOM session recording on iPad/mobile to prevent WebKit Jetsam OOM tab reloads
    disable_session_recording: mobile,
  });
} else {
  if (!token) reportMissing("VITE_PUBLIC_POSTHOG_PROJECT_TOKEN");
  if (!host) reportMissing("VITE_PUBLIC_POSTHOG_HOST");
}

interface IdentifiableUser {
  id?: string | number;
  username?: string;
}

let identifiedId: string | null = null;

// Identify with the app's stable user id (never the username/email, which are mutable);
// the username travels as a person property.
export function identifyUser(user: IdentifiableUser | null | undefined): void {
  if (!posthog.__loaded) return;
  const id = user?.id;
  if (id === undefined || id === null || id === "") return;
  const distinctId = String(id);
  if (identifiedId === distinctId) return;
  identifiedId = distinctId;
  posthog.identify(distinctId, user?.username ? { username: user.username } : undefined);
}

// Reset only when moving out of an identified session, so an anonymous visitor keeps their id.
export function resetIdentity(): void {
  if (!posthog.__loaded || identifiedId === null) return;
  identifiedId = null;
  posthog.reset();
}

if (typeof window !== "undefined") {
  // Every login, register, session restore and auth refresh in cloudsync.ts dispatches this event.
  window.addEventListener("cloudsync-auth-changed", (e) => {
    const user = (e as CustomEvent<IdentifiableUser | null>).detail;
    if (user) identifyUser(user);
    else resetIdentity();
  });

  // Already-logged-in user on page load: identify from the persisted session.
  try {
    const raw = localStorage.getItem("auth_user");
    if (raw) identifyUser(JSON.parse(raw));
  } catch {}
}

export default posthog;
