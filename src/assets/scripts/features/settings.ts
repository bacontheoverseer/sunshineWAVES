import { setChromebookModeEnabled } from "../core/chromebookMode.ts";

export {};

interface SiteCloakingPreset {
  title: string;
  icon: string;
}

interface DBExportRecord {
  key: unknown;
  value: unknown;
}

interface DBExportStore {
  __isExportFormatV2: boolean;
  usesOutOfLineKeys: boolean;
  keyPath?: string | string[] | null;
  autoIncrement?: boolean;
  version?: number;
  data: DBExportRecord[];
}

type DBExport = Record<string, DBExportStore>;

interface MasterExport {
  localStorage: Record<string, string>;
  sessionStorage: Record<string, string>;
  cookies: string;
  indexedDB: Record<string, DBExport>;
  [key: string]: unknown;
}

declare global {
  interface Window {
    sunshineUpdate?: { hideSuccess: (calledByOther: boolean) => void };
    bypassPreventClosing?: boolean;
    initializeSettingsMenu?: () => void;
    hideWatchMenu?: () => void;
  }
}

function _initSettings(): void {
  function openDB(dbName: string): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      if (!("indexedDB" in window)) {
        return reject(new Error("indexeddb is not supported in this browser."));
      }
      const request = indexedDB.open(dbName);
      request.onerror = (event: Event) =>
        reject(`error opening db: ${(event.target as IDBOpenDBRequest).error}`);
      request.onsuccess = (event: Event) =>
        resolve((event.target as IDBOpenDBRequest).result);
    });
  }

  async function _exportDB(dbName: string): Promise<DBExport | null> {
    const db = await openDB(dbName);
    const exportData: DBExport = {};
    const storeNames = Array.from(db.objectStoreNames);

    if (storeNames.length === 0) {
      db.close();
      return null;
    }

    const transaction = db.transaction(storeNames, "readonly");
    await Promise.all(
      storeNames.map((storeName) => {
        return new Promise<void>((resolve, reject) => {
          const store = transaction.objectStore(storeName);
          const usesOutOfLineKeys = !store.keyPath && !store.autoIncrement;

          const valuesRequest: IDBRequest<unknown[]> = store.getAll();
          valuesRequest.onerror = (event: Event) => {
            console.error(
              `error reading values from store ${storeName}:`,
              (event.target as IDBRequest).error,
            );
            reject((event.target as IDBRequest).error);
          };
          valuesRequest.onsuccess = (event: Event) => {
            const values = (event.target as IDBRequest<unknown[]>).result;

            if (usesOutOfLineKeys) {
              const keysRequest: IDBRequest<IDBValidKey[]> = store.getAllKeys();
              keysRequest.onerror = (event: Event) => {
                console.error(
                  `error reading keys from store ${storeName}:`,
                  (event.target as IDBRequest).error,
                );
                reject((event.target as IDBRequest).error);
              };
              keysRequest.onsuccess = (keyEvent: Event) => {
                const keys = (keyEvent.target as IDBRequest<IDBValidKey[]>)
                  .result;
                  exportData[storeName] = {
                    __isExportFormatV2: true,
                    usesOutOfLineKeys: true,
                    keyPath: store.keyPath as string | string[] | null,
                    autoIncrement: store.autoIncrement,
                    version: db.version,
                    data: keys.map((key, i) => ({
                      key: key,
                      value: values[i],
                    })),
                  };
                  resolve();
                };
              } else {
                exportData[storeName] = {
                  __isExportFormatV2: true,
                  usesOutOfLineKeys: false,
                  keyPath: store.keyPath as string | string[] | null,
                  autoIncrement: store.autoIncrement,
                  version: db.version,
                  data: values as DBExportRecord[],
                };
                resolve();
              }
          };
        });
      }),
    );

    db.close();
    return exportData;
  }

  const EXPORT_SKIP_LOCAL_KEYS = new Set([
    "auth_user",
    "auth_token",
    "cloudsync_token",
    "sunshine-sync-meta",
    "cookie_claimed_grant_ids_v1",
    "cookie_master_status_v1",
    "sunshine_ad_free_until",
    "sunshine_server_ads_override",
    "cookie_device_storage_token_v1",
    "cookie_locked_guest_id_v1",
  ]);

  window.sunshineExportAllData = async function (): Promise<MasterExport> {
    const masterExport: MasterExport = {
      localStorage: Object.keys(localStorage).reduce(
        (acc: Record<string, string>, key: string) => {
          if (!EXPORT_SKIP_LOCAL_KEYS.has(key)) {
            acc[key] = localStorage.getItem(key) as string;
          }
          return acc;
        },
        {},
      ),
      sessionStorage: {
        ...(sessionStorage as unknown as Record<string, string>),
      },
      cookies: document.cookie,
      indexedDB: {},
    };

    const IDB_EXPORT_SKIP = new Set([
      "workbox-expiration",
      "sunshine-device-db",
      "sunshine_device_sig_db",
      "sunshine_auth_session_db",
      "$scramjet",
      "__scramjet",
      "__op",
      "__uv",
      "__baremux",
      "$baremux",
    ]);
    if ("indexedDB" in window && typeof indexedDB.databases === "function") {
      const dbs = await indexedDB.databases();
      if (dbs && dbs.length > 0) {
        await Promise.all(
          dbs.map(async (dbInfo: IDBDatabaseInfo) => {
            const dbName = dbInfo.name;
            if (!dbName || IDB_EXPORT_SKIP.has(dbName)) return;
            try {
              const dbData = await _exportDB(dbName);
              if (dbData) {
                masterExport.indexedDB[dbName] = dbData;
              }
            } catch (err) {
              console.error(`failed to export db: ${dbName}`, err);
            }
          }),
        );
      }
    } else {
      try {
        const dbData = await _exportDB("__op");
        if (dbData) {
          masterExport.indexedDB["__op"] = dbData;
        }
      } catch (err) {
        console.error("failed to export default db: __op", err);
      }
    }
    return masterExport;
  };

  async function exportAllData(fileName: string): Promise<void> {
    try {
      const masterExport = await window.sunshineExportAllData!();

      const dataStr = JSON.stringify(masterExport, null, 2);
      const dataBlob = new Blob([dataStr], {
        type: "application/json",
      });
      const url = URL.createObjectURL(dataBlob);

      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error("error exporting all data:", err);
    }
  }

  window.sunshineImportDataFromObject = async function (
    data: unknown,
    progressCallback: (msg: string) => void = () => {},
  ): Promise<void> {
    const importedData = data as MasterExport;
    if (
      !importedData ||
      !importedData.localStorage ||
      !importedData.indexedDB
    ) {
      return;
    }

    try {
      progressCallback("clearing local storage...");
      const preservedSessionKeys: Record<string, string> = {};
      for (const sessionKey of EXPORT_SKIP_LOCAL_KEYS) {
        const existingValue = localStorage.getItem(sessionKey);
        if (existingValue !== null) {
          preservedSessionKeys[sessionKey] = existingValue;
        }
      }
      const preRestoreCoinsRaw = localStorage.getItem("cookie_coins_balance_v1");
      const preRestoreCoinsNum =
        preRestoreCoinsRaw !== null && preRestoreCoinsRaw.trim() !== ""
          ? Number(preRestoreCoinsRaw)
          : NaN;
      const preRestoreCoinsAt = Number(localStorage.getItem("cookie_coins_updated_at_v1") || 0) || 0;

      // Never call localStorage.clear() during cloud restore (it temporarily deletes auth_token/auth_user and logs out other tabs)
      const incomingKeys = new Set(Object.keys(importedData.localStorage));
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && !EXPORT_SKIP_LOCAL_KEYS.has(k) && !incomingKeys.has(k)) {
          keysToRemove.push(k);
        }
      }
      for (const k of keysToRemove) {
        try {
          localStorage.removeItem(k);
        } catch {}
      }
      for (const [sessionKey, sessionValue] of Object.entries(
        preservedSessionKeys,
      )) {
        try {
          if (localStorage.getItem(sessionKey) !== sessionValue) {
            localStorage.setItem(sessionKey, sessionValue);
          }
        } catch {}
      }
      const totalKeys = Object.keys(importedData.localStorage).length;
      let currentKey = 0;

      for (const [key, value] of Object.entries(importedData.localStorage)) {
        if (EXPORT_SKIP_LOCAL_KEYS.has(key)) {
          currentKey++;
          continue;
        }
        try {
          localStorage.setItem(key, value);
        } catch (e) {
          console.warn(`failed to import localStorage key: ${key}`, e);
        }
        currentKey++;
        if (currentKey % 10 === 0)
          progressCallback(
            `importing settings (${Math.round((currentKey / totalKeys) * 100)}%)...`,
          );
      }

      // Never let a stale cloud snapshot clobber a newer local Cookie Coins balance (e.g. from a live gift)
      if (Number.isFinite(preRestoreCoinsNum) && preRestoreCoinsNum >= 0) {
        const importedCoinsRaw = localStorage.getItem("cookie_coins_balance_v1");
        const importedCoinsNum =
          importedCoinsRaw !== null && importedCoinsRaw.trim() !== ""
            ? Number(importedCoinsRaw)
            : NaN;
        const importedCoinsAt = Number(localStorage.getItem("cookie_coins_updated_at_v1") || 0) || 0;
        if (
          !Number.isFinite(importedCoinsNum) ||
          (preRestoreCoinsAt > importedCoinsAt && preRestoreCoinsNum !== importedCoinsNum)
        ) {
          try {
            localStorage.setItem("cookie_coins_balance_v1", String(Math.floor(preRestoreCoinsNum)));
            localStorage.setItem("cookie_coins_updated_at_v1", String(preRestoreCoinsAt || Date.now()));
          } catch {}
        }
      }

      if (importedData.cookies) {
        progressCallback("importing cookies...");
        try {
          const cookies = importedData.cookies.split(";");
          cookies.forEach((cookie) => {
            const eqPos = cookie.indexOf("=");
            if (eqPos > -1) {
              const name = cookie.substring(0, eqPos).trim();
              const value = cookie.substring(eqPos + 1).trim();
              document.cookie = `${name}=${value}; path=/; max-age=31536000`;
            }
          });
        } catch (e) {
          console.warn(`failed to import cookies`, e);
        }
      }

      const IDB_IMPORT_SKIP = new Set([
        "workbox-expiration",
        "sunshine-device-db",
      "sunshine_device_sig_db",
      "sunshine_auth_session_db",
        "$scramjet",
        "__scramjet",
        "__op",
        "__uv",
        "__baremux",
        "$baremux",
      ]);
      const dbNames = Object.keys(importedData.indexedDB).filter(
        (name) => !IDB_IMPORT_SKIP.has(name),
      );
      if (dbNames.length > 0) {
        let dbIndex = 0;
        await Promise.all(
          dbNames.map(async (dbName) => {
            dbIndex++;
            progressCallback(
              `importing database... (${dbIndex}/${dbNames.length})`,
            );

            const dbData = importedData.indexedDB[dbName];
            if (!dbData) return;
            const storeNames = Object.keys(dbData);
            if (storeNames.length === 0) return;

            try {
              let db = await openDB(dbName);
              let dbStoreNames = Array.from(db.objectStoreNames);
              const missingStores = storeNames.filter((name) => !dbStoreNames.includes(name));

              // Create missing IndexedDB objectStores on fresh Chromebooks before importing game saves!
              if (missingStores.length > 0) {
                const nextVersion = Math.max(
                  (db.version || 1) + 1,
                  ...storeNames.map((s) => Number(dbData[s]?.version) || 1),
                );
                db.close();
                db = await new Promise<IDBDatabase>((resolve, reject) => {
                  const upReq = indexedDB.open(dbName, nextVersion);
                  upReq.onupgradeneeded = () => {
                    const upgradeDb = upReq.result;
                    for (const sName of storeNames) {
                      if (upgradeDb.objectStoreNames.contains(sName)) continue;
                      const meta = dbData[sName];
                      const opts: IDBObjectStoreParameters = {};
                      if (meta?.keyPath) {
                        opts.keyPath = meta.keyPath;
                      }
                      if (meta?.autoIncrement) {
                        opts.autoIncrement = true;
                      }
                      try {
                        upgradeDb.createObjectStore(sName, opts);
                      } catch {}
                    }
                  };
                  upReq.onsuccess = () => resolve(upReq.result);
                  upReq.onerror = () => reject(upReq.error);
                  upReq.onblocked = () => reject(new Error("blocked"));
                });
                dbStoreNames = Array.from(db.objectStoreNames);
              }

              const validStoreNames = storeNames.filter((name) => dbStoreNames.includes(name));

              if (validStoreNames.length === 0) {
                db.close();
                return;
              }

              const transaction = db.transaction(validStoreNames, "readwrite");

              await Promise.all(
                validStoreNames.map((storeName) => {
                  return new Promise<void>((resolve, reject) => {
                    const store = transaction.objectStore(storeName);
                    store.clear().onsuccess = () => {
                      const storeData = dbData[storeName];
                      let records: unknown[] = [];
                      let usesOutOfLineKeys = false;
                      if (
                        storeData &&
                        typeof storeData === "object" &&
                        storeData.hasOwnProperty("__isExportFormatV2")
                      ) {
                        records = storeData.data;
                        usesOutOfLineKeys = storeData.usesOutOfLineKeys;
                      } else {
                        records = storeData as unknown as unknown[];
                      }

                      if (!Array.isArray(records)) {
                        resolve();
                        return;
                      }

                      Promise.all(
                        records.map((record) => {
                          return new Promise<void>((resolveAdd) => {
                            let addRequest: IDBRequest;
                            if (usesOutOfLineKeys) {
                              const rec = record as DBExportRecord;
                              if (
                                rec &&
                                typeof rec === "object" &&
                                rec.hasOwnProperty("key") &&
                                rec.hasOwnProperty("value")
                              ) {
                                addRequest = store.put(
                                  rec.value,
                                  rec.key as IDBValidKey,
                                );
                              } else {
                                resolveAdd();
                                return;
                              }
                            } else {
                              addRequest = store.put(record);
                            }
                            addRequest.onsuccess = () => resolveAdd();
                            addRequest.onerror = () => resolveAdd();
                          });
                        }),
                      ).then(() => resolve());
                    };
                  });
                }),
              );
              db.close();
            } catch (err) {
              console.error(`failed to import data for db: ${dbName}`, err);
            }
          }),
        );
      }
    } catch (err) {
      console.error("error importing data:", err);
      progressCallback("import error!");
    }
  };

  function importAllData(): void {
    try {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ".json,application/json";

      input.onchange = (e) => {
        const file = (e.target as HTMLInputElement).files?.[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = async (event: ProgressEvent<FileReader>) => {
          let importedData: MasterExport;
          try {
            importedData = JSON.parse(event.target!.result as string);
          } catch (err) {
            console.error("error parsing data file:", err);
            return;
          }

          if (
            !importedData ||
            !importedData.localStorage ||
            !importedData.sessionStorage ||
            !importedData.indexedDB
          ) {
            return;
          }

          try {
            const preservedAuth: Record<string, string> = {};
            for (const k of EXPORT_SKIP_LOCAL_KEYS) {
              const v = localStorage.getItem(k);
              if (v !== null) preservedAuth[k] = v;
            }
            const incomingManualKeys = new Set(Object.keys(importedData.localStorage));
            const manualRemove: string[] = [];
            for (let i = 0; i < localStorage.length; i++) {
              const k = localStorage.key(i);
              if (k && !EXPORT_SKIP_LOCAL_KEYS.has(k) && !incomingManualKeys.has(k)) {
                manualRemove.push(k);
              }
            }
            for (const k of manualRemove) {
              try {
                localStorage.removeItem(k);
              } catch {}
            }
            for (const [k, v] of Object.entries(preservedAuth)) {
              try {
                if (localStorage.getItem(k) !== v) {
                  localStorage.setItem(k, v);
                }
              } catch {}
            }
            for (const [key, value] of Object.entries(
              importedData.localStorage,
            )) {
              if (EXPORT_SKIP_LOCAL_KEYS.has(key)) continue;
              try {
                localStorage.setItem(key, value);
              } catch (e) {
                console.warn(`failed to import localStorage key: ${key}`, e);
              }
            }

            if (importedData.sessionStorage) {
              sessionStorage.clear();
              for (const [key, value] of Object.entries(
                importedData.sessionStorage,
              )) {
                try {
                  sessionStorage.setItem(key, value);
                } catch (e) {
                  console.warn(`failed to import sessionStorage key: ${key}`, e);
                }
              }
            }

            const IDB_IMPORT_SKIP = new Set([
        "workbox-expiration",
        "sunshine-device-db",
      "sunshine_device_sig_db",
      "sunshine_auth_session_db",
        "$scramjet",
        "__scramjet",
        "__op",
        "__uv",
        "__baremux",
        "$baremux",
      ]);
      const dbNames = Object.keys(importedData.indexedDB).filter(
        (name) => !IDB_IMPORT_SKIP.has(name),
      );
            if (dbNames.length > 0) {
              await Promise.all(
                dbNames.map(async (dbName) => {
                  const dbData = importedData.indexedDB[dbName];
                  if (!dbData) return;
                  const storeNames = Object.keys(dbData);
                  if (storeNames.length === 0) return;

                  try {
                    const db = await openDB(dbName);
                    const dbStoreNames = Array.from(db.objectStoreNames);

                    const validStoreNames = storeNames.filter((name) => {
                      if (!dbStoreNames.includes(name)) {
                        console.warn(
                          `skipping unknown store: ${name} in db: ${dbName}`,
                        );
                        return false;
                      }
                      return true;
                    });

                    if (validStoreNames.length === 0) {
                      db.close();
                      return;
                    }

                    const transaction = db.transaction(
                      validStoreNames,
                      "readwrite",
                    );
                    let importCount = 0;

                    await Promise.all(
                      validStoreNames.map((storeName) => {
                        return new Promise<void>((resolve, reject) => {
                          const store = transaction.objectStore(storeName);
                          const clearRequest = store.clear();

                          clearRequest.onerror = (event: Event) =>
                            reject(
                              `Failed to clear store ${storeName}: ${(event.target as IDBRequest).error}`,
                            );
                          clearRequest.onsuccess = () => {
                            const storeData = dbData[storeName];
                            let records: unknown[] = [];
                            let usesOutOfLineKeys = false;

                            if (
                              storeData &&
                              typeof storeData === "object" &&
                              storeData.hasOwnProperty("__isExportFormatV2")
                            ) {
                              records = storeData.data;
                              usesOutOfLineKeys = storeData.usesOutOfLineKeys;
                            } else {
                              records = storeData as unknown as unknown[];
                              usesOutOfLineKeys = false;
                            }

                            if (!Array.isArray(records)) {
                              reject(
                                `Data for store ${storeName} is not an array.`,
                              );
                              return;
                            }

                            Promise.all(
                              records.map((record) => {
                                return new Promise<void>((resolveAdd) => {
                                  let addRequest: IDBRequest;
                                  if (usesOutOfLineKeys) {
                                    const rec = record as DBExportRecord;
                                    if (
                                      rec &&
                                      typeof rec === "object" &&
                                      rec.hasOwnProperty("key") &&
                                      rec.hasOwnProperty("value")
                                    ) {
                                      addRequest = store.put(
                                        rec.value,
                                        rec.key as IDBValidKey,
                                      );
                                    } else {
                                      console.warn(
                                        `skipping malformed out-of-line record in ${storeName}`,
                                      );
                                      resolveAdd();
                                      return;
                                    }
                                  } else {
                                    addRequest = store.put(record);
                                  }

                                  addRequest.onsuccess = () => {
                                    importCount++;
                                    resolveAdd();
                                  };
                                  addRequest.onerror = (event: Event) => {
                                    const keyInfo = usesOutOfLineKeys
                                      ? (record as DBExportRecord)
                                        ? (record as DBExportRecord).key
                                        : "unknown"
                                      : "N/A";
                                    console.warn(
                                      `failed to add record to ${storeName} (key: ${keyInfo}):`,
                                      (event.target as IDBRequest).error,
                                    );
                                    resolveAdd();
                                  };
                                });
                              }),
                            ).then(() => resolve());
                          };
                        });
                      }),
                    );

                    transaction.oncomplete = () => {
                      console.log(
                        `imported ${importCount} records into ${dbName}.`,
                      );
                    };

                    db.close();
                  } catch (err) {
                    console.error(
                      `failed to import data for db: ${dbName}`,
                      err,
                    );
                  }
                }),
              );
            }
          } catch (err) {
            console.error("error importing data:", err);
          }
        };
        reader.readAsText(file);
      };

      input.click();
    } catch (err) {
      console.error("error importing settings:", err);
    }
  }

  window.addEventListener("beforeunload", function (e: BeforeUnloadEvent) {
    if (window.bypassPreventClosing) return;
    const preventClosingEnabled =
      localStorage.getItem("preventClosing") !== "false";
    if (preventClosingEnabled) {
      e.preventDefault();
      e.returnValue = "";
      return "";
    }
  });

  const originalTitle = (window as any)._title || document.title;
  const originalFavicon = document.querySelector("link[rel*='icon']")
    ? (document.querySelector("link[rel*='icon']") as HTMLLinkElement).href
    : "logo.png";
  let titleObserver: MutationObserver | null = null;

  const siteCloakingPresets: Record<string, SiteCloakingPreset> = {
    none: {
      title: "Home",
      icon: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect width='32' height='32' rx='8' fill='%232d6cdf'/><text x='16' y='22' font-size='18' font-family='sans-serif' font-weight='bold' text-anchor='middle' fill='white'>M</text></svg>",
    },
    "google classroom": {
      title: "Home - Classroom",
      icon: "https://www.gstatic.com/classroom/logo_square_rounded.svg",
    },
    coursera: {
      title: "Coursera | Degrees, Certificates, & Free Online Courses",
      icon: "https://d3njjcbhbojbot.cloudfront.net/web/images/favicons/favicon-v2-32x32.png",
    },
    "khan academy": {
      title: "Dashboard | Khan Academy",
      icon: "https://cdn.kastatic.org/images/favicon.ico",
    },
    desmos: {
      title: "Desmos | Graphing Calculator",
      icon: "https://www.desmos.com/assets/img/apps/graphing/favicon.ico",
    },
    mathpath: {
      title: "MathPath – Personalized Learning",
      icon: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect width='32' height='32' rx='8' fill='%232d6cdf'/><text x='16' y='22' font-size='18' font-family='sans-serif' font-weight='bold' text-anchor='middle' fill='white'>M</text></svg>",
    },
    google: {
      title: "Google",
      icon: "https://www.google.com/favicon.ico",
    },
    "google docs": {
      title: "Google Docs",
      icon: "https://ssl.gstatic.com/docs/documents/images/kix-favicon-2023q4.ico",
    },
    "google drive": {
      title: "Google Drive",
      icon: "https://ssl.gstatic.com/images/branding/product/1x/drive_2020q4_32dp.png",
    },
    youtube: {
      title: "YouTube",
      icon: "https://www.youtube.com/s/desktop/014dbbed/img/favicon_32x32.png",
    },
    schoology: {
      title: "Home | Schoology",
      icon: "https://asset-cdn.schoology.com/sites/all/themes/schoology_theme/favicon.ico",
    },
    wikipedia: {
      title: "Wikipedia, the free encyclopedia",
      icon: "https://en.wikipedia.org/static/favicon/wikipedia.ico",
    },
    canva: {
      title: "Home - Canva",
      icon: "https://static.canva.com/domain-assets/canva/static/images/favicon-1.ico",
    },
  };

  // Strip any identifying OpenGraph / description / generator metadata from <head>
  try {
    document
      .querySelectorAll(
        'meta[property^="og:"], meta[name^="twitter:"], meta[name="description"], meta[name="keywords"], meta[name="author"], meta[name="generator"], meta[name="application-name"]',
      )
      .forEach((m) => m.remove());
  } catch {}

  let focusCloakingEnabled: boolean =
    localStorage.getItem("focusCloaking") === "true";
  let panicOverrideActive: boolean = false;
  let expectedTitle: string = originalTitle;
  let isUnloading: boolean = false;

  function applyExpectedTitleAndIcon(
    titleToSet: string,
    iconToSet: string,
  ): void {
    expectedTitle = titleToSet;
    if (document.title !== titleToSet) {
      document.title = titleToSet;
    }

    let favicons = document.querySelectorAll("link[rel*='icon']");
    if (favicons.length === 0) {
      let favicon = document.createElement("link");
      favicon.rel = "shortcut icon";
      favicon.href = iconToSet;
      document.head.appendChild(favicon);
    } else {
      favicons.forEach((el) => {
        if ((el as HTMLLinkElement).href !== iconToSet) {
          (el as HTMLLinkElement).href = iconToSet;
        }
      });
    }
  }

  function updateTitleAndIcon(): void {
    let currentSiteCloakingName =
      localStorage.getItem("siteCloaking") || "google classroom";
    if (currentSiteCloakingName === "default") {
      currentSiteCloakingName = "google classroom";
      localStorage.setItem("siteCloaking", "google classroom");
    }

    const fallbackPreset = siteCloakingPresets["google classroom"];
    let titleToSet = fallbackPreset.title;
    let iconToSet = fallbackPreset.icon;

    let isTabActive = !isUnloading && !document.hidden && document.hasFocus();

    if (panicOverrideActive) {
      titleToSet = siteCloakingPresets.mathpath.title;
      iconToSet = siteCloakingPresets.mathpath.icon;
    } else if (focusCloakingEnabled && isTabActive) {
      titleToSet = siteCloakingPresets.mathpath.title;
      iconToSet = siteCloakingPresets.mathpath.icon;
    } else {
      const preset = siteCloakingPresets[currentSiteCloakingName] || fallbackPreset;
      titleToSet = preset.title;
      iconToSet = preset.icon;
    }

    applyExpectedTitleAndIcon(titleToSet, iconToSet);
  }

  (window as any).__setCloakPanicOverride = (active: boolean) => {
    panicOverrideActive = Boolean(active);
    updateTitleAndIcon();
  };

  (window as any).__openCloakedTab = (targetPath?: string): boolean => {
    try {
      let sel = localStorage.getItem("siteCloaking") || "google classroom";
      if (sel === "default" || sel === "none") sel = "google classroom";
      const preset = siteCloakingPresets[sel] || siteCloakingPresets["google classroom"];
      const rawUrl = targetPath
        ? /^https?:\/\//i.test(targetPath)
          ? targetPath
          : `${window.location.origin}${targetPath.startsWith("/") ? targetPath : "/" + targetPath}`
        : window.location.origin;
      const win = window.open("about:blank", "_blank");
      if (!win || win.closed) return false;
      const doc = win.document;
      doc.open();
      const safeTitle = preset.title
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
      const safeIcon = preset.icon.replace(/"/g, "&quot;");
      const safeSrc = rawUrl.replace(/"/g, "&quot;");
      doc.write(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex, nofollow, noarchive, nosnippet"><meta name="referrer" content="no-referrer"><title>${safeTitle}</title><link rel="icon" href="${safeIcon}"><style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;overflow:hidden;background:#05060f}</style></head><body><iframe src="${safeSrc}" allow="fullscreen; pointer-lock; autoplay; clipboard-read; clipboard-write; microphone; camera" allowfullscreen></iframe></body></html>`,
      );
      doc.close();
      return true;
    } catch {
      return false;
    }
  };

  const titleTag = document.querySelector("title");
  if (titleTag && !titleObserver) {
    titleObserver = new MutationObserver(function (
      _mutations: MutationRecord[],
    ) {
      if (document.title !== expectedTitle) {
        document.title = expectedTitle;
      }
    });
    titleObserver.observe(titleTag, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  function applyInitialSiteCloaking(siteCloakingName: string): void {
    if (siteCloakingName) {
      localStorage.setItem(
        "siteCloaking",
        siteCloakingName === "default" ? "google classroom" : siteCloakingName,
      );
    }
    updateTitleAndIcon();
  }

  window.addEventListener("focus", () => {
    setTimeout(updateTitleAndIcon, 10);
  });

  window.addEventListener("blur", () => {
    setTimeout(updateTitleAndIcon, 10);
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      updateTitleAndIcon();
    } else {
      setTimeout(updateTitleAndIcon, 10);
    }
  });

  window.addEventListener("beforeunload", () => {
    isUnloading = true;
    updateTitleAndIcon();
  });

  function executeTabCloak(
    linkCloaking: string,
    siteCloakingName: string,
  ): void {
    let inFrame: boolean;
    try {
      inFrame = window !== top;
    } catch (e) {
      inFrame = true;
    }

    if (linkCloaking.toLowerCase() === "none" || inFrame) return;

    const preset =
      siteCloakingPresets[siteCloakingName] ||
      siteCloakingPresets["google classroom"];

    const title: string = preset.title;
    const icon: string = preset.icon;

    let popup: Window | null;

    if (linkCloaking === "about:blank") {
      popup = window.open("", "_blank");
      if (!popup || popup.closed) {
        return;
      }
      const doc = popup.document;
      doc.title = title;

      const metaRobots = doc.createElement("meta");
      metaRobots.name = "robots";
      metaRobots.content = "noindex, nofollow, noarchive, nosnippet";
      doc.head.appendChild(metaRobots);

      const metaRef = doc.createElement("meta");
      metaRef.name = "referrer";
      metaRef.content = "no-referrer";
      doc.head.appendChild(metaRef);

      const linkRel = doc.createElement("link");
      linkRel.rel = "icon";
      linkRel.href = icon;
      doc.head.appendChild(linkRel);

      const iframe = doc.createElement("iframe");
      iframe.style.cssText =
        "height: 100%; width: 100%; border: none; position: fixed; top: 0; right: 0; left: 0; bottom: 0;";
      iframe.setAttribute(
        "allow",
        "fullscreen; pointer-lock; autoplay; clipboard-read; clipboard-write; microphone; camera",
      );
      iframe.setAttribute("allowfullscreen", "true");
      iframe.src = window.location.origin;
      doc.body.appendChild(iframe);
    } else if (linkCloaking === "blob:") {
      const iframeSrc = window.location.origin;
      const safeTitle = title
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
      const safeIcon = icon.replace(/"/g, "&quot;");

      const html = `<!doctype html><html><head><meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer"><title>${safeTitle}</title><link rel="icon" href="${safeIcon}"></head><body style="margin:0;overflow:hidden"><iframe allow="fullscreen; pointer-lock; autoplay; clipboard-read; clipboard-write; microphone; camera" allowfullscreen style="height: 100%; width: 100%; border: none; position: fixed; top: 0; right: 0; left: 0; bottom: 0;" src="${iframeSrc}"></iframe></body></html>`;
      const blob = new Blob([html], {
        type: "text/html",
      });
      const blobUrl = URL.createObjectURL(blob);
      popup = window.open(blobUrl, "_blank");
      if (!popup || popup.closed) {
        return;
      }
    }

    window.bypassPreventClosing = true;
    window.location.replace("https://classroom.google.com/");
  }

  function runInitialCloak(linkCloakingValue: string): void {
    let siteCloakingName =
      localStorage.getItem("siteCloaking") || "google classroom";
    if (siteCloakingName === "default") siteCloakingName = "google classroom";
    executeTabCloak(linkCloakingValue, siteCloakingName);
  }

  let initialSiteCloaking =
    localStorage.getItem("siteCloaking") || "google classroom";
  if (initialSiteCloaking === "default") {
    initialSiteCloaking = "google classroom";
    localStorage.setItem("siteCloaking", "google classroom");
  }
  const initialLinkCloaking = localStorage.getItem("linkCloaking") || "none";

  applyInitialSiteCloaking(initialSiteCloaking);

  const savedTheme = localStorage.getItem("theme") || "default";
  if (savedTheme && savedTheme !== "default") {
    document.documentElement.setAttribute("data-theme", savedTheme);
  } else {
    document.documentElement.removeAttribute("data-theme");
  }
  document.documentElement.classList.toggle(
    "dark-mode",
    localStorage.getItem("darkMode") === "true",
  );
  setChromebookModeEnabled(localStorage.getItem("chromebookMode") === "true");

  window.addEventListener("load", () => runInitialCloak(initialLinkCloaking));

  document.addEventListener("linkCloakingUpdated", (e: Event) => {
    const detail = (
      e as CustomEvent<{ linkCloaking: string; siteCloaking: string }>
    ).detail;
    executeTabCloak(detail.linkCloaking, detail.siteCloaking);
  });

  document.addEventListener("focusCloakingUpdated", (e: Event) => {
    focusCloakingEnabled = (e as CustomEvent<boolean>).detail;
    updateTitleAndIcon();
  });

  // Footer bottom-left now renders the interactive "status" link directly in Footer.tsx

  document.addEventListener("siteCloakingUpdated", (e: Event) =>
    applyInitialSiteCloaking((e as CustomEvent<string>).detail),
  );
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", _initSettings, { once: true });
} else {
  _initSettings();
}
