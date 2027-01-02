import { useEffect, useRef, useState } from "preact/hooks";

export const PANIC_KEY_STORAGE = "cookie_panic_key_v1";
export type PanicKeyPreset = "shift+escape" | "backtick" | "ctrl+shift+x" | "f9" | "off";

function getSavedPanicKey(): PanicKeyPreset {
  try {
    const v = localStorage.getItem(PANIC_KEY_STORAGE) || "backtick";
    if (v === "shift+escape" || v === "backtick" || v === "ctrl+shift+x" || v === "f9" || v === "off") {
      return v;
    }
  } catch {}
  return "backtick";
}

function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el) return false;
  const tag = (el.tagName || "").toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select" || Boolean(el.isContentEditable);
}

export default function PanicKeyOverlay() {
  const [active, setActive] = useState(false);
  const activeRef = useRef(false);
  activeRef.current = active;
  const prevTitleRef = useRef<string>("");
  const mutedElsRef = useRef<HTMLMediaElement[]>([]);

  const togglePanic = (forceState?: boolean) => {
    const next = typeof forceState === "boolean" ? forceState : !activeRef.current;
    if (next === activeRef.current) return;
    activeRef.current = next;
    setActive(next);
    if (next) {
      try {
        const setOverride = (window as unknown as { __setCloakPanicOverride?: (v: boolean) => void }).__setCloakPanicOverride;
        if (typeof setOverride === "function") {
          setOverride(true);
        } else {
          prevTitleRef.current = document.title;
          document.title = "MathPath – Personalized Learning";
        }
      } catch {}
      try {
        const list: HTMLMediaElement[] = [];
        document.querySelectorAll<HTMLMediaElement>("audio, video").forEach((m) => {
          if (!m.muted) {
            m.muted = true;
            list.push(m);
          }
        });
        mutedElsRef.current = list;
      } catch {}
    } else {
      try {
        const setOverride = (window as unknown as { __setCloakPanicOverride?: (v: boolean) => void }).__setCloakPanicOverride;
        if (typeof setOverride === "function") {
          setOverride(false);
        } else if (prevTitleRef.current) {
          document.title = prevTitleRef.current;
        }
      } catch {}
      try {
        for (const m of mutedElsRef.current) {
          m.muted = false;
        }
        mutedElsRef.current = [];
      } catch {}
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const preset = getSavedPanicKey();
      if (preset === "off") return;

      // Shift+Escape always works as a universal panic toggle even when another preset is selected
      const isShiftEsc = e.shiftKey && e.key === "Escape";
      let matched = isShiftEsc;
      if (!matched) {
        if (preset === "backtick" && (e.key === "`" || e.key === "~") && !isTypingTarget(e.target)) {
          matched = true;
        } else if (preset === "ctrl+shift+x" && e.ctrlKey && e.shiftKey && (e.key === "X" || e.key === "x")) {
          matched = true;
        } else if (preset === "f9" && e.key === "F9") {
          matched = true;
        }
      }
      if (matched) {
        e.preventDefault();
        e.stopPropagation();
        togglePanic();
      }
    };

    const onTrigger = () => togglePanic(true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("sunshine:panic-now", onTrigger);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("sunshine:panic-now", onTrigger);
    };
  }, []);

  if (!active) return null;

  return (
    <div
      id="cookie-panic-overlay"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 2147483647,
        background: "#0d0d0d",
      }}
    >
      <iframe
        src="/ed.html"
        title="MathPath – Personalized Learning"
        style={{
          width: "100%",
          height: "100%",
          border: "none",
          display: "block",
        }}
      />
      <button
        type="button"
        title="Return to session (or press Panic Key / Shift+Esc)"
        onClick={() => togglePanic(false)}
        style={{
          position: "fixed",
          right: "8px",
          bottom: "8px",
          width: "18px",
          height: "18px",
          borderRadius: "50%",
          background: "rgba(255,255,255,0.08)",
          border: "none",
          cursor: "pointer",
          zIndex: 2147483647,
        }}
      />
    </div>
  );
}
