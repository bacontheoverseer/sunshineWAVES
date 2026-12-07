(function installProxyIdbGuard() {
  if (typeof IDBFactory === "undefined" || !IDBFactory.prototype?.open) return;
  const SCRAMJET_STORES = [
    "config",
    "cookies",
    "redirectTrackers",
    "referrerPolicies",
    "publicSuffixList",
  ];
  const PROXY_DB_NAMES = new Set(["$scramjet", "__op", "__uv"]);
  const openDbs = new Set();
  self.__sunshineCloseScramjetDbs = () => {
    for (const db of openDbs) {
      try {
        db.close();
      } catch {}
    }
    openDbs.clear();
  };
  const origOpen = IDBFactory.prototype.open;
  IDBFactory.prototype.open = function patchedProxyOpen(name, version) {
    // Omit version=1 for internal proxy DBs ($scramjet, __op, __uv) so browsers where
    // an older CloudSync restore bumped the DB to v2+ open at the existing version instead
    // of throwing VersionError: The requested version (1) is less than the existing version (2).
    const req =
      PROXY_DB_NAMES.has(name) && version === 1
        ? origOpen.call(this, name)
        : origOpen.apply(this, arguments);
    if (name === "$scramjet") {
      req.addEventListener("upgradeneeded", (ev) => {
        try {
          const db = ev.target?.result || req.result;
          if (!db) return;
          for (const store of SCRAMJET_STORES) {
            if (!db.objectStoreNames.contains(store)) {
              db.createObjectStore(store);
            }
          }
        } catch {}
      });
    } else if (name === "__op" || name === "__uv") {
      req.addEventListener("upgradeneeded", (ev) => {
        try {
          const db = ev.target?.result || req.result;
          if (!db) return;
          if (!db.objectStoreNames.contains("cookies")) {
            db.createObjectStore("cookies", { keyPath: "id" }).createIndex("path", "path");
          }
        } catch {}
      });
    }
    if (PROXY_DB_NAMES.has(name)) {
      req.addEventListener("success", () => {
        try {
          const db = req.result;
          if (!db) return;
          openDbs.add(db);
          db.addEventListener("close", () => openDbs.delete(db));
          db.addEventListener("versionchange", () => {
            try {
              db.close();
            } catch {}
            openDbs.delete(db);
          });
        } catch {}
      });
    }
    return req;
  };
})();

if (isScramjet) {
  importScripts("/b/s/jetty.all.js");
  const { ScramjetServiceWorker } = $scramjetLoadWorker();
  scramjet = new ScramjetServiceWorker();
} else if (isUltraviolet) {
  importScripts("/b/u/bunbun.js", "/b/u/concon.js", "/b/u/serser.js");
  uv = new UVServiceWorker();
}