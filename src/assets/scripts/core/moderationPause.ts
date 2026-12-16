import {
  DEVICE_STORAGE_TOKEN_KEY,
  getDeviceSignature,
  type DeviceSignature,
} from "./deviceSignature.ts";

const OVERLAY_ID = "opcookie-moderation-pause-overlay";
let isModerationPaused = false;
let guardInitialized = false;
let cachedDeviceSig: DeviceSignature | null = null;
let domObserver: MutationObserver | null = null;
let blockListenersBound = false;

function readSyncStorageToken(): string {
  try {
    return (localStorage.getItem(DEVICE_STORAGE_TOKEN_KEY) || "").trim();
  } catch {
    return "";
  }
}

export function getCachedDeviceSigSync(): DeviceSignature {
  const st = cachedDeviceSig?.storage_token || readSyncStorageToken();
  const fp = cachedDeviceSig?.fingerprint_id || "";
  return { fingerprint_id: fp, storage_token: st };
}

function buildOverlayElement(): HTMLDivElement {
  const backdrop = document.createElement("div");
  backdrop.id = OVERLAY_ID;
  backdrop.setAttribute("role", "alertdialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.setAttribute("aria-labelledby", "opcookie-mod-pause-title");
  backdrop.setAttribute("aria-describedby", "opcookie-mod-pause-body");
  backdrop.style.cssText = [
    "position: fixed",
    "inset: 0",
    "z-index: 2147483647",
    "display: flex",
    "align-items: center",
    "justify-content: center",
    "padding: 20px",
    "box-sizing: border-box",
    "background: rgba(8, 10, 16, 0.86)",
    "backdrop-filter: blur(14px)",
    "-webkit-backdrop-filter: blur(14px)",
    "pointer-events: all",
    "user-select: none",
  ].join(";");

  const card = document.createElement("div");
  card.style.cssText = [
    "width: 100%",
    "max-width: 410px",
    "background: #141720",
    "border: 1px solid rgba(255, 255, 255, 0.12)",
    "border-radius: 16px",
    "padding: 24px 24px 22px",
    "box-shadow: 0 24px 64px rgba(0, 0, 0, 0.65)",
    "color: #f8fafc",
    "font-family: Lexend, system-ui, -apple-system, sans-serif",
    "text-align: left",
    "box-sizing: border-box",
  ].join(";");

  const iconRow = document.createElement("div");
  iconRow.style.cssText = [
    "width: 38px",
    "height: 38px",
    "border-radius: 10px",
    "background: rgba(239, 68, 68, 0.14)",
    "border: 1px solid rgba(239, 68, 68, 0.3)",
    "color: #f87171",
    "display: flex",
    "align-items: center",
    "justify-content: center",
    "font-size: 16px",
    "margin-bottom: 14px",
  ].join(";");
  iconRow.innerHTML = `<i class="fa-solid fa-ban" aria-hidden="true"></i>`;

  const title = document.createElement("h2");
  title.id = "opcookie-mod-pause-title";
  title.textContent = "Moderation has paused your access to Operation Cookie.";
  title.style.cssText = [
    "margin: 0",
    "font-size: 17px",
    "font-weight: 600",
    "line-height: 1.35",
    "color: #f8fafc",
  ].join(";");

  const body = document.createElement("p");
  body.id = "opcookie-mod-pause-body";
  body.textContent =
    "This may be because you were caught breaking the Terms or Privacy Policy, or the owner/moderators has found your use unfit.";
  body.style.cssText = [
    "margin: 10px 0 0",
    "font-size: 13px",
    "font-weight: 400",
    "line-height: 1.55",
    "color: #94a3b8",
  ].join(";");

  card.appendChild(iconRow);
  card.appendChild(title);
  card.appendChild(body);
  backdrop.appendChild(card);
  return backdrop;
}

function haltBackgroundMediaAndFrames(): void {
  try {
    document.querySelectorAll("iframe").forEach((frame) => {
      try {
        frame.src = "about:blank";
        frame.remove();
      } catch {}
    });
    document.querySelectorAll<HTMLMediaElement>("audio, video").forEach((m) => {
      try {
        m.pause();
        m.muted = true;
      } catch {}
    });
  } catch {}
}

function mountOverlayIfMissing(): void {
  if (!isModerationPaused) return;
  const host = document.body || document.documentElement;
  if (!host) return;
  const existing = document.getElementById(OVERLAY_ID);
  if (existing && existing.parentNode === host) {
    existing.style.display = "flex";
    existing.style.visibility = "visible";
    existing.style.opacity = "1";
    existing.style.pointerEvents = "all";
    return;
  }
  if (existing) {
    try {
      existing.remove();
    } catch {}
  }
  host.appendChild(buildOverlayElement());
}

function bindInteractionLock(): void {
  if (blockListenersBound || typeof window === "undefined") return;
  blockListenersBound = true;
  const blockEvent = (e: Event) => {
    if (!isModerationPaused) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    e.stopPropagation();
  };
  const events: Array<keyof WindowEventMap> = [
    "keydown",
    "keyup",
    "keypress",
    "mousedown",
    "mouseup",
    "click",
    "dblclick",
    "contextmenu",
    "touchstart",
    "wheel",
    "submit",
  ];
  for (const evt of events) {
    window.addEventListener(evt, blockEvent, true);
  }
}

export function triggerModerationPause(): void {
  if (isModerationPaused) {
    mountOverlayIfMissing();
    return;
  }
  isModerationPaused = true;
  try {
    document.documentElement.dataset.moderationPaused = "1";
    if (document.body) {
      document.body.style.overflow = "hidden";
      document.body.style.pointerEvents = "none";
    }
  } catch {}

  haltBackgroundMediaAndFrames();
  bindInteractionLock();
  mountOverlayIfMissing();

  if (!domObserver && typeof MutationObserver !== "undefined") {
    domObserver = new MutationObserver(() => {
      if (!isModerationPaused) return;
      const el = document.getElementById(OVERLAY_ID);
      if (
        !el ||
        el.style.display === "none" ||
        el.style.visibility === "hidden" ||
        el.style.opacity === "0"
      ) {
        mountOverlayIfMissing();
      }
      haltBackgroundMediaAndFrames();
    });
    try {
      domObserver.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["style", "class", "hidden"],
      });
    } catch {}
  }
}

export function isModerationAccessPaused(): boolean {
  return isModerationPaused;
}

export async function checkModerationAccessStatus(): Promise<boolean> {
  try {
    const sig = cachedDeviceSig || (await getDeviceSignature());
    cachedDeviceSig = sig;
    let token = "";
    try {
      token = localStorage.getItem("auth_token") || "";
    } catch {}
    const res = await fetch("/api/moderation/access-status", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}`, "x-cloudsync-token": token } : {}),
        ...(sig.fingerprint_id ? { "x-device-fingerprint": sig.fingerprint_id } : {}),
        ...(sig.storage_token ? { "x-device-storage-token": sig.storage_token } : {}),
      },
      body: JSON.stringify({
        fingerprint_id: sig.fingerprint_id,
        storage_token: sig.storage_token,
      }),
    });
    const data = await res.json().catch(() => null);
    if (data?.paused) {
      triggerModerationPause();
      return true;
    }
  } catch {}
  return false;
}

function patchFetchWithDeviceHeaders(): void {
  if (typeof window === "undefined" || typeof window.fetch !== "function") return;
  const origFetch = window.fetch.bind(window);
  window.fetch = async function (input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    let urlStr = "";
    if (typeof input === "string") urlStr = input;
    else if (input instanceof URL) urlStr = input.toString();
    else if (input instanceof Request) urlStr = input.url;

    const isSameOriginApi =
      urlStr.startsWith("/api/") ||
      urlStr.startsWith("/!!/") ||
      urlStr.startsWith(`${window.location.origin}/api/`) ||
      urlStr.startsWith(`${window.location.origin}/!!/`);

    if (isModerationPaused && isSameOriginApi && !urlStr.includes("/api/moderation/access-status")) {
      return new Response(
        JSON.stringify({
          success: false,
          paused: true,
          banned: true,
          error: "Moderation has paused your access to Operation Cookie.",
        }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      );
    }

    let nextInit = init;
    if (isSameOriginApi) {
      const sig = getCachedDeviceSigSync();
      if (sig.fingerprint_id || sig.storage_token) {
        const headers = new Headers(
          init?.headers || (input instanceof Request ? input.headers : undefined),
        );
        if (sig.fingerprint_id && !headers.has("x-device-fingerprint")) {
          headers.set("x-device-fingerprint", sig.fingerprint_id);
        }
        if (sig.storage_token && !headers.has("x-device-storage-token")) {
          headers.set("x-device-storage-token", sig.storage_token);
        }
        nextInit = { ...init, headers };
      }
    }

    const res = await origFetch(input, nextInit);
    if (res.status === 403 && isSameOriginApi) {
      try {
        const clone = res.clone();
        const data = await clone.json().catch(() => null);
        if (data?.paused === true || data?.banned === true) {
          triggerModerationPause();
        }
      } catch {}
    }
    return res;
  };
}

export function initModerationPauseGuard(): void {
  if (guardInitialized || typeof window === "undefined") return;
  guardInitialized = true;
  patchFetchWithDeviceHeaders();

  window.addEventListener("sunshine-account-banned", () => {
    triggerModerationPause();
  });

  window.addEventListener("cloudsync-auth-changed", () => {
    void checkModerationAccessStatus();
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && !isModerationPaused) {
      void checkModerationAccessStatus();
    }
  });

  void checkModerationAccessStatus();
}
