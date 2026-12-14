#!/usr/bin/env bun
/**
 * Duplicate Game Identifier & Working-Link Verifier for Operation Cookie
 *
 * Scans all game sources (including Radon Games, Kazwire, and dos.zone),
 * identifies duplicate titles across sources, probes each duplicate's live URL,
 * keeps ONLY the best working copy, and writes `public/assets/games-dedupe-filter.json`
 * so the frontend automatically excludes broken and duplicate copies.
 *
 * Usage: bun run dedupe-games
 */

import fs from "node:fs";
import path from "node:path";

const H = { "User-Agent": "Mozilla/5.0 (compatible; OperationCookie-Dedupe/1.0)" };

// Source preference tie-breaker when multiple duplicates both return HTTP 200 OK
const SOURCE_PRIORITY = [
  "wasm.rip",
  "gn-math",
  "selenite",
  "radon",
  "kazwire",
  "ccported",
  "3kh0",
  "velara",
  "truffled",
  "seraph",
  "alexr",
  "tglsc",
  "doszone",
];

function priorityOf(sourceKey) {
  const idx = SOURCE_PRIORITY.indexOf(sourceKey);
  return idx === -1 ? 999 : idx;
}

export function canonicalGameKey(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/\([^)]*(?:html5|flash|scratch|unblocked|webgl|port|v\d[\d.]*)[^)]*\)/gi, " ")
    .replace(/\b(?:unblocked|html5|webgl)\b/gi, " ")
    .replace(/[™®©'"`!?:;.,\-_/\\]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function prettifySlug(slug) {
  return String(slug || "")
    .replace(/-(?:19[789]\d|20[012]\d)$/, "")
    .replace(/-(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)$/i, "")
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

async function fetchJsonSafe(url, timeoutMs = 15000) {
  try {
    const res = await fetch(url, { headers: H, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function fetchTextSafe(url, timeoutMs = 15000) {
  try {
    const res = await fetch(url, { headers: H, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return "";
    return await res.text();
  } catch {
    return "";
  }
}

async function collectAllSources() {
  const entries = [];
  const push = (sourceKey, id, name, probeUrl) => {
    if (!name || !probeUrl) return;
    entries.push({ sourceKey, id: String(id), name: String(name).trim(), probeUrl });
  };

  console.log("Fetching catalogs from all game sources...");

  await Promise.allSettled([
    // 1. Selenite
    (async () => {
      const data = await fetchJsonSafe("https://selenite.cc/resources/games.json");
      if (!Array.isArray(data)) return;
      for (const g of data) {
        if (!g?.name || !g?.directory) continue;
        push("selenite", g.directory, g.name, `https://selenite.cc/resources/semag/${g.directory}/index.html`);
      }
      console.log(`  selenite: ${data.length}`);
    })(),

    // 2. gn-math
    (async () => {
      const data = await fetchJsonSafe("https://cdn.jsdelivr.net/gh/freebuisness/assets@latest/zones.json");
      if (!Array.isArray(data)) return;
      let n = 0;
      for (const z of data) {
        if (!z?.name || !z?.url || String(z.url).startsWith("http")) continue;
        const url = String(z.url).replace("{HTML_URL}", "https://cdn.jsdelivr.net/gh/freebuisness/html@main");
        push("gn-math", z.id ?? z.name, z.name, url);
        n++;
      }
      console.log(`  gn-math: ${n}`);
    })(),

    // 3. Velara
    (async () => {
      const data = await fetchJsonSafe("https://velara.cc/data/games.json");
      if (!Array.isArray(data)) return;
      for (const g of data) {
        if (!g?.title || !g?.location || g.grdmca) continue;
        const url = g.location.startsWith("http") ? g.location : `https://velara.cc${g.location}`;
        push("velara", g.location, g.title, url);
      }
      console.log(`  velara: ${data.length}`);
    })(),

    // 4. Truffled
    (async () => {
      const data = await fetchJsonSafe("https://truffled.lol/js/json/g.json");
      const list = Array.isArray(data) ? data : Array.isArray(data?.games) ? data.games : [];
      for (const g of list) {
        if (!g?.name || !g?.url) continue;
        const url = g.url.startsWith("http") ? g.url : `https://truffled.lol${g.url.startsWith("/") ? "" : "/"}${g.url}`;
        push("truffled", g.url, g.name, url);
      }
      console.log(`  truffled: ${list.length}`);
    })(),

    // 5. wasm.rip
    (async () => {
      const data = await fetchJsonSafe("https://wasm.rip/games.json");
      const list = Array.isArray(data) ? data : [];
      for (const g of list) {
        if (!g?.name || !g?.gameUrl) continue;
        const url = g.gameUrl.startsWith("http") ? g.gameUrl : `https://wasm.rip${g.gameUrl}`;
        push("wasm.rip", g.id ?? g.name, g.name, url);
      }
      console.log(`  wasm.rip: ${list.length}`);
    })(),

    // 6. 3kh0
    (async () => {
      const data = await fetchJsonSafe("https://raw.githubusercontent.com/3kh0/3kh0-lite/main/config/games.json");
      const list = Array.isArray(data) ? data : [];
      for (const g of list) {
        if (!g?.title || !g?.link) continue;
        const cleanLink = String(g.link).replace(/^\/+/, "");
        push("3kh0", cleanLink, g.title, `https://gitlab.com/3kh0/3kh0-assets/-/raw/main/${cleanLink}`);
      }
      console.log(`  3kh0: ${list.length}`);
    })(),

    // 7. Alexr
    (async () => {
      const data = await fetchJsonSafe("https://dskjfoisjfsjio.github.io/games.json");
      const list = Array.isArray(data) ? data : [];
      for (const g of list) {
        const name = g?.title || g?.name;
        if (!name || !g?.path) continue;
        push("alexr", g.path, name, `https://dskjfoisjfsjio.github.io/${String(g.path).replace(/^\/+/, "")}`);
      }
      console.log(`  alexr: ${list.length}`);
    })(),

    // 8. Radon Games (radon-games/radon-games-assets)
    (async () => {
      const [hList, uList] = await Promise.all([
        fetchJsonSafe("https://api.github.com/repos/radon-games/radon-games-assets/contents/html"),
        fetchJsonSafe("https://api.github.com/repos/radon-games/radon-games-assets/contents/unity"),
      ]);
      let n = 0;
      for (const [folder, arr] of [
        ["html", hList],
        ["unity", uList],
      ]) {
        if (!Array.isArray(arr)) continue;
        for (const item of arr) {
          if (item?.type !== "dir" || !item?.name) continue;
          push(
            "radon",
            `${folder}_${item.name}`,
            prettifySlug(item.name),
            `https://cdn.jsdelivr.net/gh/radon-games/radon-games-assets@main/${folder}/${encodeURIComponent(item.name)}/index.html`,
          );
          n++;
        }
      }
      console.log(`  radon: ${n}`);
    })(),

    // 9. Kazwire (fowntain/kazwire-pr)
    (async () => {
      const [meta, dirs] = await Promise.all([
        fetchJsonSafe("https://raw.githubusercontent.com/fowntain/kazwire-pr/master/src/routes/games/games.json"),
        fetchJsonSafe("https://api.github.com/repos/fowntain/kazwire-pr/contents/static/game"),
      ]);
      const hosted = new Set(
        Array.isArray(dirs) ? dirs.filter((d) => d?.type === "dir" && d?.name).map((d) => d.name.toLowerCase()) : [],
      );
      const list = Array.isArray(meta?.games) ? meta.games : [];
      let n = 0;
      for (const g of list) {
        if (!g?.id || !g?.name || g.emulator === "ruffle") continue;
        const embed = typeof g.embedURL === "string" ? g.embedURL.trim() : "";
        if (embed.includes("geforcenow.com")) continue;
        const hasHosted = hosted.has(String(g.id).toLowerCase());
        if (!hasHosted && !embed) continue;
        const probe = hasHosted
          ? `https://cdn.jsdelivr.net/gh/fowntain/kazwire-pr@master/static/game/${encodeURIComponent(g.id)}/index.html`
          : embed;
        push("kazwire", g.id, g.name, probe);
        n++;
      }
      console.log(`  kazwire: ${n}`);
    })(),

    // 10. dos.zone (scraped game cards with real per-game thumbnails)
    (async () => {
      const pages = [
        "https://dos.zone/",
        "https://dos.zone/top-games/",
        "https://dos.zone/mobile/",
        "https://dos.zone/3dfx/",
        "https://dos.zone/mp/",
      ];
      const htmls = await Promise.all(pages.map((u) => fetchTextSafe(u, 15000)));
      const seen = new Set();
      let n = 0;
      for (const html of htmls) {
        if (!html) continue;
        for (const m of html.matchAll(/<a\s+href="(\/[a-z0-9-]+)"\s+class="game-card[^"]*"[^>]*>([\s\S]*?)<\/a>/gi)) {
          const slug = m[1].replace(/^\/+|\/+$/g, "");
          if (!slug || seen.has(slug)) continue;
          const body = m[2];
          const cover = body.match(/<img[^>]+src="([^"]+)"/i)?.[1] || "";
          const title = body.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i)?.[1]?.replace(/<[^>]+>/g, "").trim() || "";
          if (!cover || !title) continue;
          seen.add(slug);
          push("doszone", slug, title, `https://dos.zone/${slug}/`);
          n++;
        }
      }
      console.log(`  doszone: ${n}`);
    })(),
  ]);

  return entries;
}

const probeCache = new Map();
async function checkUrlWorks(url) {
  if (probeCache.has(url)) return probeCache.get(url);
  const started = Date.now();
  let ok = false;
  try {
    let res = await fetch(url, {
      method: "HEAD",
      redirect: "follow",
      headers: H,
      signal: AbortSignal.timeout(6500),
    });
    if (res.status === 405 || res.status === 403) {
      res = await fetch(url, {
        method: "GET",
        redirect: "follow",
        headers: { ...H, Range: "bytes=0-511" },
        signal: AbortSignal.timeout(6500),
      });
    }
    ok = res.status >= 200 && res.status < 400;
  } catch {
    ok = false;
  }
  const result = { ok, ms: Date.now() - started };
  probeCache.set(url, result);
  return result;
}

async function runPool(items, concurrency, fn) {
  let idx = 0;
  const workers = Array.from({ length: concurrency }, async () => {
    while (idx < items.length) {
      const cur = items[idx++];
      await fn(cur);
    }
  });
  await Promise.all(workers);
}

async function main() {
  const all = await collectAllSources();
  const byKey = new Map();
  for (const item of all) {
    const key = canonicalGameKey(item.name);
    if (!key) continue;
    const list = byKey.get(key) || [];
    list.push(item);
    byKey.set(key, list);
  }

  const duplicateGroups = Array.from(byKey.entries()).filter(([, list]) => list.length > 1);
  console.log(`\nScanned ${all.length} total entries -> ${byKey.size} unique titles, ${duplicateGroups.length} duplicate groups.`);
  console.log("Probing duplicate candidates to keep only working copies...");

  const preferredSourceByKey = {};
  const blockedEntries = new Set();
  let keptWorking = 0;
  let removedDuplicates = 0;
  let allBrokenGroups = 0;

  await runPool(duplicateGroups, 20, async ([key, candidates]) => {
    // Sort candidates by source priority first
    const ordered = [...candidates].sort((a, b) => priorityOf(a.sourceKey) - priorityOf(b.sourceKey));
    let winner = null;
    for (const c of ordered) {
      const check = await checkUrlWorks(c.probeUrl);
      if (check.ok) {
        winner = c;
        break;
      }
    }
    if (winner) {
      preferredSourceByKey[key] = winner.sourceKey;
      keptWorking++;
      for (const c of ordered) {
        if (c !== winner) {
          blockedEntries.add(`${c.sourceKey}:${c.id}`);
          removedDuplicates++;
        }
      }
    } else {
      // Every duplicate copy failed live HTTP check -> block all of them
      allBrokenGroups++;
      for (const c of ordered) {
        blockedEntries.add(`${c.sourceKey}:${c.id}`);
        removedDuplicates++;
      }
    }
  });

  const outPath = path.resolve(process.cwd(), "public/assets/games-dedupe-filter.json");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const manifest = {
    generatedAt: new Date().toISOString(),
    stats: {
      totalScanned: all.length,
      uniqueTitles: byKey.size,
      duplicateGroups: duplicateGroups.length,
      keptWorkingDuplicates: keptWorking,
      allBrokenGroups,
      removedCount: blockedEntries.size,
    },
    preferredSourceByKey,
    blockedEntries: Array.from(blockedEntries),
  };
  fs.writeFileSync(outPath, JSON.stringify(manifest, null, 2), "utf-8");

  console.log(`\nDeduplication complete -> ${outPath}`);
  console.log(`  Kept working winners: ${keptWorking}`);
  console.log(`  Removed duplicate/broken entries: ${blockedEntries.size}`);
  console.log(`  Groups where all copies were broken: ${allBrokenGroups}`);
}

main().catch((err) => {
  console.error("Dedupe failed:", err);
  process.exit(1);
});
