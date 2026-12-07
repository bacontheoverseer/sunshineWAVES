import { useEffect, useState } from "preact/hooks";
import {
  CHRISTMAS_PERKS,
  CHRISTMAS_RED_THEME_ID,
  canClaimDailyChristmasGift,
  claimDailyChristmasGift,
  getActiveChristmasPerks,
  getCandyCanes,
  getOwnedChristmasPerks,
  isChristmasSeason,
  purchaseChristmasPerk,
  setChristmasPerkActive,
  type ChristmasPerkId,
} from "../core/christmasEvent.ts";

export default function ChristmasShopModal() {
  const [isOpen, setIsOpen] = useState(false);
  const [candyCanes, setCandyCanes] = useState<number>(() => getCandyCanes());
  const [owned, setOwned] = useState<ChristmasPerkId[]>(() => getOwnedChristmasPerks());
  const [activeMap, setActiveMap] = useState<Record<string, boolean>>(() =>
    getActiveChristmasPerks(),
  );
  const [canClaimDaily, setCanClaimDaily] = useState<boolean>(() => canClaimDailyChristmasGift());
  const [currentTheme, setCurrentTheme] = useState<string>(
    () => localStorage.getItem("theme") || "default",
  );
  const [statusMsg, setStatusMsg] = useState<{ text: string; type: "ok" | "err" } | null>(null);

  const refresh = () => {
    setCandyCanes(getCandyCanes());
    setOwned(getOwnedChristmasPerks());
    setActiveMap(getActiveChristmasPerks());
    setCanClaimDaily(canClaimDailyChristmasGift());
    setCurrentTheme(localStorage.getItem("theme") || "default");
  };

  useEffect(() => {
    const onOpen = () => {
      if (!isChristmasSeason()) return;
      refresh();
      setStatusMsg(null);
      setIsOpen(true);
    };
    const onClose = () => setIsOpen(false);
    const onUpdate = () => refresh();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsOpen(false);
    };
    document.addEventListener("openChristmasShop", onOpen);
    document.addEventListener("closeChristmasShop", onClose);
    window.addEventListener("candy-canes-updated", onUpdate);
    window.addEventListener("christmas-perks-updated", onUpdate);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("openChristmasShop", onOpen);
      document.removeEventListener("closeChristmasShop", onClose);
      window.removeEventListener("candy-canes-updated", onUpdate);
      window.removeEventListener("christmas-perks-updated", onUpdate);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  if (!isOpen || !isChristmasSeason()) return null;

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 100000,
        background: "rgba(6, 4, 8, 0.72)",
        backdropFilter: "blur(8px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px",
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) setIsOpen(false);
      }}
    >
      <div
        style={{
          width: "min(640px, 96vw)",
          maxHeight: "88vh",
          overflowY: "auto",
          borderRadius: "20px",
          background:
            "linear-gradient(160deg, rgba(45, 10, 16, 0.97) 0%, rgba(18, 12, 18, 0.98) 65%)",
          border: "1px solid rgba(248, 113, 113, 0.35)",
          boxShadow: "0 28px 80px rgba(0, 0, 0, 0.65)",
          padding: "22px",
          color: "#f8fafc",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "12px",
            marginBottom: "14px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <div
              style={{
                width: "40px",
                height: "40px",
                borderRadius: "12px",
                background: "rgba(239, 68, 68, 0.18)",
                border: "1px solid rgba(248, 113, 113, 0.45)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: "#f87171",
                fontSize: "19px",
              }}
            >
              <i class="fa-solid fa-candy-cane"></i>
            </div>
            <div>
              <h2 style={{ margin: 0, fontSize: "18px", fontWeight: 700, textTransform: "lowercase" }}>
                christmas seasonal shop
              </h2>
              <div style={{ fontSize: "11.5px", color: "#fca5a5" }}>
                limited-time holiday perks · play christmas games to earn candy canes!
              </div>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "6px",
                padding: "6px 12px",
                borderRadius: "999px",
                background: "rgba(239, 68, 68, 0.2)",
                border: "1px solid rgba(252, 165, 165, 0.4)",
                color: "#fecaca",
                fontSize: "13px",
                fontWeight: 700,
              }}
            >
              <i class="fa-solid fa-candy-cane" style={{ color: "#f87171" }}></i>
              <span>{candyCanes.toLocaleString()}</span>
            </span>
            <button
              type="button"
              onClick={() => setIsOpen(false)}
              aria-label="Close seasonal shop"
              style={{
                width: "32px",
                height: "32px",
                borderRadius: "999px",
                border: "1px solid rgba(255,255,255,0.14)",
                background: "rgba(255,255,255,0.06)",
                color: "#e2e8f0",
                cursor: "pointer",
              }}
            >
              <i class="fa-solid fa-xmark"></i>
            </button>
          </div>
        </div>

        {/* How to earn + Daily Gift */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "12px",
            flexWrap: "wrap",
            padding: "12px 14px",
            borderRadius: "14px",
            background: "rgba(255, 255, 255, 0.04)",
            border: "1px solid rgba(255, 255, 255, 0.09)",
            marginBottom: "14px",
          }}
        >
          <div style={{ fontSize: "12px", color: "#e2e8f0", lineHeight: 1.45 }}>
            <div>
              <i class="fa-solid fa-gamepad" style={{ color: "#4ade80", marginRight: "6px" }}></i>
              <strong>+25 candy canes</strong> when launching any christmas/winter game, plus{" "}
              <strong>+15/min</strong> while playing!
            </div>
          </div>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            {canClaimDaily && (
              <button
                type="button"
                onClick={() => {
                  const res = claimDailyChristmasGift();
                  if (res.ok) {
                    refresh();
                    setStatusMsg({ text: `claimed +${res.amount} daily candy canes!`, type: "ok" });
                  }
                }}
                style={{
                  padding: "7px 12px",
                  borderRadius: "999px",
                  border: "1px solid rgba(74, 222, 128, 0.5)",
                  background: "rgba(34, 197, 94, 0.2)",
                  color: "#bbf7d0",
                  fontSize: "12px",
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                <i class="fa-solid fa-gift" style={{ marginRight: "5px" }}></i>
                claim daily +35
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setIsOpen(false);
                document.getElementById("choi")?.click();
                window.setTimeout(() => {
                  window.dispatchEvent(new CustomEvent("sunshine:filter-christmas-games"));
                }, 140);
              }}
              style={{
                padding: "7px 12px",
                borderRadius: "999px",
                border: "1px solid rgba(248, 113, 113, 0.45)",
                background: "rgba(239, 68, 68, 0.18)",
                color: "#fecaca",
                fontSize: "12px",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              <i class="fa-solid fa-snowflake" style={{ marginRight: "5px" }}></i>
              play christmas games
            </button>
          </div>
        </div>

        {statusMsg && (
          <div
            style={{
              marginBottom: "12px",
              padding: "9px 12px",
              borderRadius: "10px",
              fontSize: "12px",
              background:
                statusMsg.type === "ok"
                  ? "rgba(34, 197, 94, 0.16)"
                  : "rgba(239, 68, 68, 0.18)",
              border:
                statusMsg.type === "ok"
                  ? "1px solid rgba(74, 222, 128, 0.4)"
                  : "1px solid rgba(248, 113, 113, 0.45)",
              color: statusMsg.type === "ok" ? "#bbf7d0" : "#fecaca",
            }}
          >
            {statusMsg.text}
          </div>
        )}

        {/* Perks Grid */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
            gap: "12px",
          }}
        >
          {CHRISTMAS_PERKS.map((perk) => {
            const isOwned = owned.includes(perk.id);
            const isActive = perk.isTheme
              ? currentTheme === CHRISTMAS_RED_THEME_ID
              : isOwned && activeMap[perk.id] !== false;
            return (
              <div
                key={perk.id}
                style={{
                  padding: "14px",
                  borderRadius: "14px",
                  background: isActive
                    ? "rgba(239, 68, 68, 0.14)"
                    : "rgba(255, 255, 255, 0.04)",
                  border: isActive
                    ? "1px solid rgba(248, 113, 113, 0.55)"
                    : "1px solid rgba(255, 255, 255, 0.09)",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                  gap: "12px",
                }}
              >
                <div>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "8px",
                      marginBottom: "6px",
                    }}
                  >
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "7px",
                        fontSize: "13.5px",
                        fontWeight: 700,
                      }}
                    >
                      <i
                        class={`fa-solid ${perk.icon}`}
                        style={{ color: perk.isTheme ? "#f87171" : "#93c5fd" }}
                      ></i>
                      <span>{perk.name}</span>
                    </span>
                    <span
                      style={{
                        fontSize: "9.5px",
                        textTransform: "uppercase",
                        letterSpacing: "0.05em",
                        padding: "2px 6px",
                        borderRadius: "999px",
                        background: "rgba(255,255,255,0.08)",
                        color: "#cbd5e1",
                      }}
                    >
                      {perk.badge}
                    </span>
                  </div>
                  <p style={{ margin: 0, fontSize: "12px", color: "#cbd5e1", lineHeight: 1.45 }}>
                    {perk.description}
                  </p>
                </div>

                <div>
                  {!isOwned ? (
                    <button
                      type="button"
                      onClick={() => {
                        const res = purchaseChristmasPerk(perk.id);
                        if (res.ok) {
                          refresh();
                          setStatusMsg({ text: `unlocked ${perk.name}!`, type: "ok" });
                        } else {
                          setStatusMsg({
                            text: res.error || "not enough candy canes",
                            type: "err",
                          });
                        }
                      }}
                      style={{
                        width: "100%",
                        padding: "8px 12px",
                        borderRadius: "10px",
                        border: "1px solid rgba(248, 113, 113, 0.5)",
                        background:
                          candyCanes >= perk.price
                            ? "linear-gradient(90deg, #dc2626, #b91c1c)"
                            : "rgba(255,255,255,0.06)",
                        color: candyCanes >= perk.price ? "#fff" : "#94a3b8",
                        fontSize: "12.5px",
                        fontWeight: 700,
                        cursor: "pointer",
                      }}
                    >
                      <i class="fa-solid fa-candy-cane" style={{ marginRight: "6px" }}></i>
                      buy for {perk.price} candy canes
                    </button>
                  ) : perk.isTheme ? (
                    <button
                      type="button"
                      onClick={() => {
                        const nextTheme = isActive ? "default" : CHRISTMAS_RED_THEME_ID;
                        try {
                          localStorage.setItem("theme", nextTheme);
                          if (nextTheme === "default") {
                            document.documentElement.removeAttribute("data-theme");
                          } else {
                            document.documentElement.setAttribute("data-theme", nextTheme);
                          }
                        } catch {}
                        setCurrentTheme(nextTheme);
                        setStatusMsg({
                          text:
                            nextTheme === CHRISTMAS_RED_THEME_ID
                              ? "equipped exclusive christmas red theme!"
                              : "switched back to default theme",
                          type: "ok",
                        });
                      }}
                      style={{
                        width: "100%",
                        padding: "8px 12px",
                        borderRadius: "10px",
                        border: "1px solid rgba(74, 222, 128, 0.45)",
                        background: isActive
                          ? "rgba(34, 197, 94, 0.2)"
                          : "rgba(239, 68, 68, 0.2)",
                        color: "#fff",
                        fontSize: "12.5px",
                        fontWeight: 700,
                        cursor: "pointer",
                      }}
                    >
                      {isActive ? "equipped (click to reset)" : "equip christmas red theme"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setChristmasPerkActive(perk.id, !isActive);
                        refresh();
                      }}
                      style={{
                        width: "100%",
                        padding: "8px 12px",
                        borderRadius: "10px",
                        border: isActive
                          ? "1px solid rgba(74, 222, 128, 0.45)"
                          : "1px solid rgba(255,255,255,0.16)",
                        background: isActive
                          ? "rgba(34, 197, 94, 0.2)"
                          : "rgba(255,255,255,0.07)",
                        color: isActive ? "#bbf7d0" : "#e2e8f0",
                        fontSize: "12.5px",
                        fontWeight: 700,
                        cursor: "pointer",
                      }}
                    >
                      {isActive ? "active (turn off)" : "owned (turn on)"}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
