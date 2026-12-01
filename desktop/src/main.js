const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const https = require("node:https");
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  ipcMain,
  protocol,
  session,
  shell,
  clipboard,
  nativeImage,
} = require("electron");

// CRITICAL FIX FOR WINDOWS WDA_EXCLUDEFROMCAPTURE + GPU VIDEO RENDERING:
// Prevents DirectComposition hardware video overlays from colliding with setContentProtection(true),
// ensuring crisp 1080p video frames alongside audio while remaining 100% black to screen recorders.
if (process.platform === "win32") {
  app.commandLine.appendSwitch("disable-direct-composition-video-overlays");
  app.commandLine.appendSwitch(
    "disable-features",
    "DirectCompositionVideoOverlays,HardwareMediaKeyHandling,SpareRendererForSitePerProcess,CalculateNativeWinOcclusion",
  );
} else {
  app.commandLine.appendSwitch(
    "disable-features",
    "HardwareMediaKeyHandling,SpareRendererForSitePerProcess",
  );
}

const { getHardwareDeviceInfo, createDesktopAuthHeaders } = require("./security/hardwareId");
const { RecorderGuard } = require("./security/recorderGuard");
const { OfflineVault } = require("./vault/offlineVault");

const IS_DEV = process.argv.includes("--dev");

protocol.registerSchemesAsPrivileged([
  {
    scheme: "edunova-vault",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      bypassCSP: true,
      corsEnabled: true,
    },
  },
]);

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

const APP_ROOT = path.resolve(__dirname, "..");
const CONFIG_PATH = path.join(APP_ROOT, "config.json");
const ICON_ICO_PATH = path.join(APP_ROOT, "assets", "icon.ico");
const ICON_PNG_PATH = path.join(APP_ROOT, "assets", "icon.png");

function loadAppConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
  } catch {
    return {
      appTitle: "Idea Courses — بشمهندس ميدو شلبي",
      defaultUrls: ["https://apps-backend-production-d2608a9b.up.railway.app"],
      productionUrl: "https://apps-backend-production-d2608a9b.up.railway.app",
      contentProtection: true,
      recorderWatchdog: true,
      legacyHeaderToken: "50f9e0aa7e5a37399a3d021b",
    };
  }
}

const appConfig = loadAppConfig();
let mainWindow = null;
let tray = null;
let offlineVault = null;
let recorderGuard = null;
let activePlatformUrl =
  appConfig.productionUrl ||
  appConfig.defaultUrls?.[0] ||
  "https://apps-backend-production-d2608a9b.up.railway.app";

function getPrefsPath() {
  return path.join(app.getPath("userData"), "desktop-prefs.json");
}

function readPrefs() {
  try {
    const p = getPrefsPath();
    if (!fs.existsSync(p)) return {};
    return JSON.parse(fs.readFileSync(p, "utf8")) || {};
  } catch {
    return {};
  }
}

function writePrefs(patch) {
  try {
    const next = { ...readPrefs(), ...patch };
    fs.mkdirSync(path.dirname(getPrefsPath()), { recursive: true });
    fs.writeFileSync(getPrefsPath(), JSON.stringify(next, null, 2), "utf8");
  } catch {}
}

function probeUrlAlive(urlStr, timeoutMs = 2500) {
  return new Promise((resolve) => {
    try {
      const parsed = new URL(urlStr);
      const client = parsed.protocol === "https:" ? https : http;
      const req = client.request(parsed, { method: "GET", timeout: timeoutMs }, (res) => {
        res.resume();
        resolve((res.statusCode || 500) < 500);
      });
      req.on("timeout", () => {
        req.destroy();
        resolve(false);
      });
      req.on("error", () => resolve(false));
      req.end();
    } catch {
      resolve(false);
    }
  });
}

async function resolveBestPlatformUrl() {
  const candidates = [
    appConfig.productionUrl,
    ...(Array.isArray(appConfig.defaultUrls) ? appConfig.defaultUrls : []),
  ].filter(Boolean);

  const unique = Array.from(new Set(candidates));
  for (const url of unique) {
    // eslint-disable-next-line no-await-in-loop
    const ok = await probeUrlAlive(url);
    if (ok) {
      activePlatformUrl = url;
      return url;
    }
  }
  activePlatformUrl = unique[0] || "https://apps-backend-production-d2608a9b.up.railway.app";
  return activePlatformUrl;
}

function broadcastToAllViews(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function configurePlatformSession() {
  const platformSession = session.fromPartition("persist:edunova");

  const handler = (request) => offlineVault.handleProtocolRequest(request);
  protocol.handle("edunova-vault", handler);
  platformSession.protocol.handle("edunova-vault", handler);

  // Keep 100% genuine Chromium User-Agent for YouTube/GoogleVideo; attach Desktop Auth Headers ONLY to our own server!
  platformSession.webRequest.onBeforeSendHeaders((details, callback) => {
    try {
      const u = new URL(details.url);
      let platformHost = "";
      try {
        platformHost = new URL(activePlatformUrl).hostname;
      } catch {}

      const isOwnHost =
        u.hostname === "localhost" ||
        u.hostname === "127.0.0.1" ||
        (platformHost && u.hostname === platformHost);

      if (isOwnHost) {
        const authHeaders = createDesktopAuthHeaders(appConfig.legacyHeaderToken);
        Object.assign(details.requestHeaders, authHeaders);
      }
    } catch {}
    callback({ requestHeaders: details.requestHeaders });
  });
}

function hardenWebContents(contents) {
  contents.on("before-input-event", (event, input) => {
    const key = String(input.key || "").toLowerCase();
    const ctrl = input.control || input.meta;
    const shift = input.shift;

    if (key === "printscreen") {
      try {
        clipboard.clear();
      } catch {}
      event.preventDefault();
      return;
    }

    if (!IS_DEV) {
      const blockedCombo =
        key === "f12" ||
        (ctrl && shift && ["i", "j", "c"].includes(key)) ||
        (ctrl && ["u", "s", "p"].includes(key));
      if (blockedCombo) {
        event.preventDefault();
      }
    }
  });

  if (!IS_DEV) {
    contents.on("devtools-opened", () => {
      contents.closeDevTools();
    });
  }

  contents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      let platformHost = "";
      try {
        platformHost = new URL(activePlatformUrl).hostname;
      } catch {}

      const isInternal =
        parsed.hostname === "localhost" ||
        parsed.hostname === "127.0.0.1" ||
        (platformHost && parsed.hostname === platformHost);

      if (isInternal) {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.loadURL(url);
        }
      } else if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        shell.openExternal(url).catch(() => {});
      }
    } catch {}
    return { action: "deny" };
  });
}

function createTray() {
  try {
    const iconFile =
      process.platform === "win32" && fs.existsSync(ICON_ICO_PATH) ? ICON_ICO_PATH : ICON_PNG_PATH;
    let img = nativeImage.createFromPath(iconFile);
    if (process.platform === "darwin" && !img.isEmpty()) {
      img = img.resize({ width: 18, height: 18 });
    }
    tray = new Tray(img);
    tray.setToolTip("Idea Courses — بشمهندس ميدو شلبي");

    const contextMenu = Menu.buildFromTemplate([
      {
        label: "فتح منصة Idea Courses",
        click: () => {
          if (mainWindow) {
            mainWindow.show();
            mainWindow.focus();
          }
        },
      },
      {
        label: "تحديث الصفحة",
        click: () => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.reload();
          }
        },
      },
      { type: "separator" },
      {
        label: "تثبيت النافذة فوق البرامج",
        type: "checkbox",
        checked: false,
        click: (menuItem) => {
          if (mainWindow) {
            mainWindow.setAlwaysOnTop(menuItem.checked, "screen-saver");
          }
        },
      },
      {
        label: "فحص الحماية الآن",
        click: () => {
          if (recorderGuard) recorderGuard.scanNow();
        },
      },
      { type: "separator" },
      {
        label: "إغلاق التطبيق",
        click: () => {
          app.isQuiting = true;
          app.quit();
        },
      },
    ]);

    tray.setContextMenu(contextMenu);
    tray.on("double-click", () => {
      if (mainWindow) {
        mainWindow.show();
        mainWindow.focus();
      }
    });
  } catch (err) {
    console.error("[Tray] init warning:", err?.message || err);
  }
}

async function createMainWindow() {
  const prefs = readPrefs();
  const width = prefs.width || 1360;
  const height = prefs.height || 860;

  // Load directly in BrowserWindow (NO deprecated <webview> tag!) to guarantee zero DPI/OOP-iframe rendering glitches
  mainWindow = new BrowserWindow({
    width,
    height,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: "#0b090d",
    title: appConfig.appTitle || "Idea Courses — بشمهندس ميدو شلبي",
    icon: fs.existsSync(ICON_ICO_PATH) ? ICON_ICO_PATH : ICON_PNG_PATH,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      partition: "persist:edunova",
      preload: path.join(__dirname, "preload-platform.js"),
      nodeIntegration: false,
      contextIsolation: true,
      spellcheck: false,
      devTools: IS_DEV,
    },
  });

  if (process.platform === "darwin") {
    const macMenu = Menu.buildFromTemplate([
      {
        label: "Idea Courses",
        submenu: [
          { role: "about" },
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { role: "unhide" },
          { type: "separator" },
          { role: "quit" },
        ],
      },
      {
        label: "Edit",
        submenu: [
          { role: "undo" },
          { role: "redo" },
          { type: "separator" },
          { role: "cut" },
          { role: "copy" },
          { role: "paste" },
          { role: "selectAll" },
        ],
      },
    ]);
    Menu.setApplicationMenu(macMenu);
  } else {
    Menu.setApplicationMenu(null);
  }

  if (appConfig.contentProtection !== false) {
    mainWindow.setContentProtection(true);
  }

  if (prefs.maximized) {
    mainWindow.maximize();
  }

  mainWindow.once("ready-to-show", () => {
    if (appConfig.contentProtection !== false && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setContentProtection(true);
    }
    mainWindow.show();
  });

  mainWindow.on("focus", () => {
    if (appConfig.contentProtection !== false && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setContentProtection(true);
    }
  });

  mainWindow.webContents.on("did-fail-load", (_event, errorCode, _errorDesc, _validatedURL, isMainFrame) => {
    if (errorCode === -3 || !isMainFrame) return;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.loadFile(path.join(__dirname, "shell", "offline.html")).catch(() => {});
    }
  });

  const persistBounds = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const isMax = mainWindow.isMaximized();
    if (!isMax) {
      const b = mainWindow.getBounds();
      writePrefs({ width: b.width, height: b.height, maximized: false });
    } else {
      writePrefs({ maximized: true });
    }
  };

  mainWindow.on("resize", persistBounds);
  mainWindow.on("maximize", persistBounds);
  mainWindow.on("unmaximize", persistBounds);
  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  const targetUrl = await resolveBestPlatformUrl();
  await mainWindow.loadURL(targetUrl);
}

function registerIpcHandlers() {
  ipcMain.on("platform:get-device-info-sync", (event) => {
    event.returnValue = getHardwareDeviceInfo();
  });

  ipcMain.handle("shell:reconnect", async () => {
    const url = await resolveBestPlatformUrl();
    if (mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadURL(url);
    }
    return { ok: true, url };
  });

  ipcMain.handle("shell:security-status", () => {
    return recorderGuard ? recorderGuard.getStatus() : { enabled: true, locked: false, detected: [] };
  });

  ipcMain.handle("shell:scan-recorders-now", async () => {
    if (recorderGuard) return await recorderGuard.scanNow();
    return { enabled: true, locked: false, detected: [] };
  });

  ipcMain.handle("vault:list", () => offlineVault.list());
  ipcMain.handle("vault:has", (_e, lessonId) => offlineVault.has(lessonId));
  ipcMain.handle("vault:delete", (_e, lessonId) => offlineVault.delete(lessonId));
  ipcMain.handle("vault:download", async (_e, payload) => {
    const fullUrl = String(payload?.url || "").startsWith("/")
      ? `${activePlatformUrl.replace(/\/+$/, "")}${payload.url}`
      : String(payload?.url || "");

    const authHeaders = createDesktopAuthHeaders(appConfig.legacyHeaderToken);
    if (payload?.accessToken) {
      authHeaders.Authorization = `Bearer ${payload.accessToken}`;
    }

    return offlineVault.download({
      ...payload,
      url: fullUrl,
      headers: authHeaders,
      onProgress: (prog) => {
        broadcastToAllViews("vault:progress", prog);
      },
    });
  });
}

app.on("second-instance", () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

app.on("web-contents-created", (_event, contents) => {
  hardenWebContents(contents);
});

app.whenReady().then(async () => {
  if (process.platform === "win32") {
    app.setAppUserModelId("eg.ideacourses.medoshalaby.apps.desktop");
  }

  const vaultDir = path.join(app.getPath("userData"), "vault");
  offlineVault = new OfflineVault(vaultDir);

  configurePlatformSession();
  registerIpcHandlers();

  recorderGuard = new RecorderGuard({
    enabled: appConfig.recorderWatchdog !== false,
    intervalMs: 3500,
    onChange: (status) => {
      broadcastToAllViews("security:status-changed", status);
    },
  });
  recorderGuard.start();

  await createMainWindow();
  createTray();
});

app.on("window-all-closed", () => {
  if (recorderGuard) recorderGuard.stop();
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("activate", () => {
  if (!mainWindow) {
    createMainWindow();
  }
});
