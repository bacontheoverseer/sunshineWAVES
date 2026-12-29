import { BANGS, SEARCH_ENGINES } from "../core/config.ts";
import { useEffect } from "preact/hooks";
import { store, showBrowserView } from "../state/store.ts";
import { navigateIframeTo, updateHistoryUI } from "../core/iframe.ts";
import {
  encodeHttpProxyUrl,
  getProxyUrl,
  isServiceWorkerSupportedContext,
} from "../core/utils.ts";
import { checkContent } from "../core/contentFilter.ts";
import { resolveLuminGameUrl } from "../features/luminSdk.ts";

interface TabLike {
  iframe: HTMLIFrameElement;
  isUrlLoaded: boolean;
  historyManager: {
    getCurrentUrl(): string;
    canGoBack(): boolean;
    canGoForward(): boolean;
  };
}

interface SearchInputBindingsOptions {
  inputId: string;
  suggestionsId?: string | null;
  syncHistory?: boolean;
}

function isBangQuery(query: string): boolean {
  return query.trim().startsWith("!");
}

function parseBangQuery(
  query: string,
): { bang: string; searchQuery: string } | null {
  const trimmed = query.trim();
  if (!isBangQuery(trimmed)) return null;
  const parts = trimmed.substring(1).split(" ");
  if (parts.length === 0) return null;
  const bang = parts[0]!.toLowerCase();
  const searchQuery = parts.slice(1).join(" ");
  return { bang, searchQuery };
}

function executeBang(query: string): string | null {
  const parsed = parseBangQuery(query);
  if (!parsed) return null;
  const { bang, searchQuery } = parsed;
  const bangData = (BANGS as Record<string, { url: string }>)[bang];
  if (!bangData) return null;
  return bangData.url.includes("{query}")
    ? bangData.url.replace("{query}", encodeURIComponent(searchQuery))
    : bangData.url;
}

function isSameOriginOrLocalUrl(rawUrl: string): boolean {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return false;
  if (
    trimmed.startsWith("/") ||
    trimmed.startsWith("about:") ||
    trimmed.startsWith("blob:") ||
    trimmed.startsWith("data:")
  ) {
    return true;
  }
  try {
    if (typeof window !== "undefined") {
      const parsed = new URL(trimmed, window.location.origin);
      if (parsed.origin === window.location.origin) {
        return true;
      }
    }
  } catch {}
  return false;
}

function generateSearchUrl(query: string): string {
  query = query.trim();
  const searchEngine = localStorage.getItem("searchEngine") ?? "duckduckgo";
  const baseUrl =
    (SEARCH_ENGINES as Record<string, string>)[searchEngine] ||
    (SEARCH_ENGINES as Record<string, string>)["duckduckgo"]!;
  if (!query)
    return searchEngine === "duckduckgo"
      ? "https://duckduckgo.com/?q=&ia=web"
      : baseUrl;
  if (query.startsWith("/")) {
    try {
      return new URL(query, window.location.origin).href;
    } catch {
      return query;
    }
  }
  if (/^[a-zA-Z]+:\/\//.test(query)) {
    try {
      new URL(query);
      return query;
    } catch {}
  }
  if (/^(localhost|(\d{1,3}\.){3}\d{1,3})(:\d+)?(\/.*)?$/i.test(query))
    return `http://${query}`;
  if (!query.includes(" ")) {
    try {
      const urlWithHttps = new URL(`https://${query}`);
      const parts = urlWithHttps.hostname.split(".");
      if (
        urlWithHttps.hostname.includes(".") &&
        (parts[parts.length - 1]?.length ?? 0) >= 2 &&
        !/^\d+$/.test(parts[parts.length - 1] ?? "")
      ) {
        return urlWithHttps.toString();
      }
    } catch {}
  }
  const finalUrl = baseUrl + encodeURIComponent(query);
  return searchEngine === "duckduckgo" ? `${finalUrl}&ia=web` : finalUrl;
}

async function getUrl(url: string): Promise<string> {
  // Never wrap same-origin or local paths (/api/ugs/*, /api/radon/*, /api/kazwire/*,
  // /api/doszone/*, /api/playables/*, /api/ccported/*, /api/3kh0/*, /assets/gs/*, /!!/*, /p/*)
  // in Scramjet or Ultraviolet — Scramjet aborts on same-origin fetches.
  if (isSameOriginOrLocalUrl(url)) {
    try {
      return new URL(url, window.location.origin).href;
    } catch {
      return url;
    }
  }
  if (!isServiceWorkerSupportedContext()) {
    return encodeHttpProxyUrl(url);
  }
  const selectedBackend = localStorage.getItem("backend") ?? "scramjet";
  const withDeadline = (p: Promise<unknown> | undefined, ms = 4500) =>
    p
      ? Promise.race([p, new Promise<void>((r) => setTimeout(r, ms))]).catch(
          () => {},
        )
      : Promise.resolve();
  if ((window as any).sunshineApp?.ensureProxyReady) {
    await withDeadline((window as any).sunshineApp.ensureProxyReady(), 6000);
  }
  if (
    selectedBackend === "ultraviolet" &&
    (window as any)["__uv$config"]?.encodeUrl
  ) {
    return (
      (window as any)["__uv$config"].prefix +
      (window as any)["__uv$config"].encodeUrl(url)
    );
  } else if (selectedBackend === "scramjet") {
    const w = window as unknown as {
      ensureScramjetReady?: () => Promise<void>;
      scramjetReady?: Promise<void>;
    };
    if (typeof w.ensureScramjetReady === "function") {
      await withDeadline(w.ensureScramjetReady(), 4500);
    } else if (w.scramjetReady) {
      await withDeadline(w.scramjetReady, 4500);
    }
    return "/b/s/r/" + url;
  }
  return url;
}

export async function handleSearch(
  query: string,
  activeTab: TabLike,
  _gameName?: string,
): Promise<void> {
  if (!activeTab || !query.trim()) return;

  const filterResult = checkContent(query);
  if (filterResult.blocked) {
    if (typeof (window as any).showToast === "function") {
      (window as any).showToast(filterResult.reason || "Content blocked by safety filter", "error");
    } else {
      alert(`⚠️ Blocked by Sunshine Safety Filter:\n\n${filterResult.reason}`);
    }
    return;
  }

  showBrowserView();
  activeTab.isUrlLoaded = true;

  if (query.trim().startsWith("luminsdk://")) {
    const rawId = query.trim().slice("luminsdk://".length);
    const gameId = decodeURIComponent(rawId);
    try {
      const playableUrl = await resolveLuminGameUrl(gameId);
      const allowAttrs = activeTab.iframe.getAttribute("allow") || "";
      const requiredAllow = ["autoplay", "fullscreen", "pointer-lock", "gamepad"];
      const mergedAllow = Array.from(
        new Set([
          ...allowAttrs.split(";").map((s) => s.trim()).filter(Boolean),
          ...requiredAllow,
        ]),
      ).join("; ");
      activeTab.iframe.setAttribute("allow", mergedAllow);
      navigateIframeTo(activeTab.iframe, playableUrl);
    } catch (err) {
      console.error("Failed to resolve LuminSDK game URL:", err);
      if (typeof (window as any).showToast === "function") {
        (window as any).showToast("failed to load game from luminsdk", "error");
      }
    }
    return;
  }

  const searchURL = executeBang(query) || generateSearchUrl(query);

  const urlCheck = checkContent(searchURL);
  if (urlCheck.blocked) {
    if (typeof (window as any).showToast === "function") {
      (window as any).showToast(urlCheck.reason || "Content blocked by safety filter", "error");
    } else {
      alert(`⚠️ Blocked by Sunshine Safety Filter:\n\n${urlCheck.reason}`);
    }
    return;
  }
  // Same-origin / server-served game routes (/api/ugs/*, /api/radon/*, /api/kazwire/*,
  // /api/doszone/*, /api/playables/*, /api/ccported/*, /api/3kh0/*, /assets/gs/*, /!!/*, /p/*)
  // must NEVER be sent through Scramjet or Ultraviolet.
  if (isSameOriginOrLocalUrl(searchURL)) {
    let directUrl = searchURL;
    try {
      directUrl = new URL(searchURL, window.location.origin).href;
    } catch {}
    navigateIframeTo(activeTab.iframe, directUrl);
    return;
  }

  const isGame =
    /jsdelivr|googleusercontent|githack|selenite|edunet|velara|vsembed|vidsrc\.me|gn-math\.dev|truffled/.test(
      searchURL,
    );
  if (isGame) {
    let processedURL = searchURL;
    if (
      !processedURL.includes("?") &&
      !processedURL.split("/").pop()!.includes(".")
    ) {
      processedURL = processedURL.endsWith("/")
        ? processedURL + "index.html"
        : processedURL + "/index.html";
    }
    navigateIframeTo(activeTab.iframe, getProxyUrl(processedURL));
  } else {
    const isCloudGamingHost =
      /^https?:\/\/([^/]+\.)?(easyfun\.gg|now\.gg|geforcenow\.com|xbox\.com)\//i.test(
        searchURL,
      );

    if (isCloudGamingHost) {
      const allowAttrs = activeTab.iframe.getAttribute("allow") || "";
      const requiredAllow = [
        "autoplay",
        "fullscreen",
        "pointer-lock",
        "gamepad",
        "clipboard-read",
        "clipboard-write",
        "microphone",
        "camera",
      ];
      const mergedAllow = Array.from(
        new Set([
          ...allowAttrs.split(";").map((s) => s.trim()).filter(Boolean),
          ...requiredAllow,
        ]),
      ).join("; ");
      activeTab.iframe.setAttribute("allow", mergedAllow);
    }

    const finalUrlToLoad = await getUrl(searchURL);

    navigateIframeTo(activeTab.iframe, finalUrlToLoad);
  }
}

export function useSearchInputBindings({
  inputId,
  suggestionsId,
  syncHistory = false,
}: SearchInputBindingsOptions): void {
  useEffect(() => {
    const input = document.getElementById(inputId) as HTMLInputElement | null;
    if (!input) return;

    const onInput = () => {
      if (!syncHistory) return;
      const activeTab = store.getActiveTab();
      if (!activeTab?.historyManager) return;
      updateHistoryUI(activeTab as any, {
        currentUrl: input.value,
        canGoBack: activeTab.historyManager.canGoBack(),
        canGoForward: activeTab.historyManager.canGoForward(),
      });
    };

    const onFocus = () => {
      if (!syncHistory) return;
      const activeTab = store.getActiveTab();
      if (!activeTab?.historyManager) return;
      updateHistoryUI(activeTab as any, {
        currentUrl: activeTab.historyManager.getCurrentUrl(),
        canGoBack: activeTab.historyManager.canGoBack(),
        canGoForward: activeTab.historyManager.canGoForward(),
      });
    };

    const onKeyup = async (e: KeyboardEvent) => {
      if (e.key !== "Enter" || document.activeElement !== input) return;
      const suggestions = suggestionsId
        ? document.getElementById(suggestionsId)
        : null;
      if (
        suggestions?.style.display === "block" &&
        suggestions.querySelector(".active")
      ) {
        return;
      }
      await (window as any).sunshineApp?.handleSearch?.(input.value.trim());
      if (suggestions) suggestions.style.display = "none";
      input.blur();
    };

    input.addEventListener("input", onInput);
    input.addEventListener("focus", onFocus);
    input.addEventListener("keyup", onKeyup);

    return () => {
      input.removeEventListener("input", onInput);
      input.removeEventListener("focus", onFocus);
      input.removeEventListener("keyup", onKeyup);
    };
  }, [inputId, suggestionsId, syncHistory]);
}
