import { createGameRuntime } from "./runtime.ts";
import { sanitizeScene } from "./schema.ts";

declare global {
  interface Window {
    __STUDIO3D_SCENE__?: unknown;
  }
}

function boot() {
  const root = document.getElementById("s3d-root") || document.body;
  document.getElementById("boot")?.remove();
  try {
    createGameRuntime(root, sanitizeScene(window.__STUDIO3D_SCENE__), {});
  } catch (err) {
    const msg = document.createElement("div");
    msg.style.cssText = "position:fixed;inset:0;display:flex;align-items:center;justify-content:center;color:#fca5a5;font:14px system-ui;background:#0b1020;text-align:center;padding:24px";
    msg.textContent = "This 3D game could not start (WebGL may be unavailable): " + ((err as Error)?.message || err);
    document.body.appendChild(msg);
  }
}

boot();
