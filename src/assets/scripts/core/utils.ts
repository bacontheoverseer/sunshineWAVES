const _MK = "q7Zx!9pL";

const _KEY_BYTES: Uint8Array =
  typeof TextEncoder !== "undefined"
    ? new TextEncoder().encode(_MK)
    : (() => {
        const a = new Uint8Array(_MK.length);
        for (let i = 0; i < _MK.length; i++) a[i] = _MK.charCodeAt(i) & 0xff;
        return a;
      })();

function _xorTransform(str: string): string {
  let out = "";
  for (let i = 0; i < str.length; i++) {
    out += String.fromCharCode(
      str.charCodeAt(i) ^ _MK.charCodeAt(i % _MK.length),
    );
  }
  return out;
}

function _xorBytes(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++)
    out[i] = bytes[i]! ^ _KEY_BYTES[i % _KEY_BYTES.length]!;
  return out;
}

function _bytesToBinaryString(bytes: Uint8Array): string {
  let s = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return s;
}

function _binaryStringToBytes(binStr: string): Uint8Array {
  const out = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) out[i] = binStr.charCodeAt(i) & 0xff;
  return out;
}

function _base64UrlEncodeBytes(bytes: Uint8Array): string {
  const b64 = btoa(_bytesToBinaryString(bytes));
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function _base64UrlDecodeToBytes(b64url: string): Uint8Array {
  let p = b64url.replace(/-/g, "+").replace(/_/g, "/");
  while (p.length % 4) p += "=";
  return _binaryStringToBytes(atob(p));
}

export function isServiceWorkerSupportedContext(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean(window.isSecureContext) &&
    "serviceWorker" in navigator
  );
}

function _decodeXorToken(encodedPart: string): string | null {
  try {
    const xoredBytes = _base64UrlDecodeToBytes(encodedPart);
    const rawBytes = _xorBytes(xoredBytes);
    const percentEncoded =
      typeof TextDecoder !== "undefined"
        ? new TextDecoder().decode(rawBytes)
        : _bytesToBinaryString(rawBytes);
    const result = decodeURIComponent(percentEncoded);
    if (result.startsWith("http://") || result.startsWith("https://")) {
      return result;
    }
  } catch (_e) {}
  return null;
}

export function decodeUrl(encodedUrl: string): string {
  if (!encodedUrl) return "";

  try {
    const urlObject = new URL(encodedUrl, window.location.origin);
    if (urlObject.pathname.startsWith("/p/")) {
      const rest = urlObject.pathname.slice("/p/".length);
      const slashIdx = rest.indexOf("/");
      const encodedPart = slashIdx === -1 ? rest : rest.slice(0, slashIdx);
      const subPath = slashIdx === -1 ? "" : rest.slice(slashIdx + 1);
      const baseDecoded = _decodeXorToken(encodedPart);
      if (baseDecoded) {
        if (subPath || urlObject.search) {
          try {
            const rel = (subPath || "") + urlObject.search + urlObject.hash;
            return new URL(rel, baseDecoded).href;
          } catch {}
        }
        return baseDecoded + urlObject.hash;
      }
    }
    if (urlObject.pathname.startsWith("/!!/")) {
      let encodedPart = urlObject.pathname.slice("/!!/".length);
      if (encodedPart.endsWith("/")) encodedPart = encodedPart.slice(0, -1);

      const decoded = _decodeXorToken(encodedPart);
      if (decoded) {
        return decoded + urlObject.search + urlObject.hash;
      }

      if (
        encodedPart.startsWith("http://") ||
        encodedPart.startsWith("https://")
      ) {
        return encodedPart + urlObject.search + urlObject.hash;
      }
      try {
        return (
          decodeURIComponent(encodedPart) + urlObject.search + urlObject.hash
        );
      } catch {
        return encodedPart + urlObject.search + urlObject.hash;
      }
    }
  } catch (_e) {}

  try {
    const urlObject = new URL(encodedUrl, window.location.origin);
    const uvConfig = (
      window as unknown as Record<string, Record<string, unknown>>
    )["__uv$config"];
    const uvPrefix = (uvConfig?.["prefix"] as string | undefined) ?? "/b/u/r/";
    if (urlObject.pathname.startsWith(uvPrefix)) {
      const encodedPart = urlObject.pathname.slice(uvPrefix.length);
      const decodeFn = uvConfig?.["decodeUrl"] as ((s: string) => string) | undefined;
      if (typeof decodeFn === "function") {
        return decodeFn(encodedPart) + urlObject.search + urlObject.hash;
      }
      const xorDecoded = _decodeXorToken(encodedPart);
      if (xorDecoded) {
        return xorDecoded + urlObject.search + urlObject.hash;
      }
      return decodeURIComponent(encodedPart) + urlObject.search + urlObject.hash;
    }
    const sjPrefix = "/b/s/r/";
    if (urlObject.pathname.startsWith(sjPrefix)) {
      const pathPart = urlObject.pathname.slice(sjPrefix.length);
      if (pathPart.startsWith("http://") || pathPart.startsWith("https://")) {
        return pathPart + urlObject.search + urlObject.hash;
      }
      return decodeURIComponent(pathPart) + urlObject.search + urlObject.hash;
    }
    const sj = (
      window as unknown as Record<
        string,
        { decode?: (s: string) => string } | undefined
      >
    )["sj"];
    if (sj && typeof sj.decode === "function" && encodedUrl.includes("/b/s/")) {
      return sj.decode(encodedUrl);
    }
  } catch (_e) {}

  try {
    return decodeURIComponent(encodedUrl);
  } catch {
    return encodedUrl;
  }
}

export function encodeMochiUrl(url: string): string {
  if (!url) return "";
  try {
    const percentEncoded = encodeURIComponent(String(url));
    if (typeof TextEncoder !== "undefined") {
      const bytes = new TextEncoder().encode(percentEncoded);
      return _base64UrlEncodeBytes(_xorBytes(bytes));
    }

    const xored = _xorTransform(percentEncoded);
    return btoa(xored)
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  } catch (_e) {
    try {
      return encodeURIComponent(String(url));
    } catch {
      return "";
    }
  }
}

export function getProxyUrl(url: string): string {
  if (!url) return "";
  const trimmed = String(url).trim();
  if (
    !trimmed ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("data:") ||
    trimmed.startsWith("blob:") ||
    trimmed.startsWith("about:")
  ) {
    return trimmed;
  }
  try {
    if (typeof window !== "undefined" && trimmed.startsWith(window.location.origin)) {
      return trimmed;
    }
  } catch {}
  const encoded = encodeMochiUrl(trimmed);
  return "/!!/" + encoded + "/";
}

/**
 * Encodes an http(s) target URL for the server-side rewriting proxy (`/p/.../`),
 * used when browser Service Workers are unavailable (e.g., plain HTTP contexts).
 */
export function encodeHttpProxyUrl(url: string): string {
  if (!url) return "";
  const trimmed = String(url).trim();
  if (
    !trimmed ||
    trimmed.startsWith("/p/") ||
    trimmed.startsWith("/!!/") ||
    trimmed.startsWith("about:") ||
    trimmed.startsWith("data:") ||
    trimmed.startsWith("blob:")
  ) {
    return trimmed;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return `/p/${encodeMochiUrl(trimmed)}/`;
  }
  return trimmed;
}

export function normalizeGameHistoryUrl(candidate: string | null | undefined): string | null {
  if (!candidate || typeof candidate !== "string") return null;
  try {
    const parsed = new URL(candidate);
    if (parsed.hostname && parsed.hostname.includes("gn-math.dev")) {
      const rawId = parsed.searchParams.get("id");
      if (rawId) {
        const cleanId = decodeURIComponent(rawId).trim().split(/[?&#]/)[0]!.trim();
        if (cleanId) {
          return `${parsed.protocol}//${parsed.host}/?id=${encodeURIComponent(cleanId)}`;
        }
      }
    }
    let pathname = parsed.pathname || "/";
    pathname = pathname.replace(/\/+$/, "") || "/";
    pathname = pathname.replace(/\/index\.(html?|php)$/i, "") || "/";
    return `${parsed.protocol}//${parsed.host}${pathname}${parsed.search}`;
  } catch {
    return candidate.trim().replace(/\/+$/, "").toLowerCase();
  }
}

export function canonicalize(u: string): string {
  try {
    const url = new URL(u);
    url.pathname = url.pathname.replace(/\/+$/, "");
    url.hostname = url.hostname.toLowerCase();
    return url.toString();
  } catch {
    return u;
  }
}