const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("desktopShell", {
  getBootstrapInfo: () => ipcRenderer.invoke("shell:bootstrap-info"),
  windowMinimize: () => ipcRenderer.send("shell:win-minimize"),
  windowToggleMaximize: () => ipcRenderer.invoke("shell:win-toggle-maximize"),
  windowClose: () => ipcRenderer.send("shell:win-close"),
  togglePinOnTop: () => ipcRenderer.invoke("shell:toggle-always-on-top"),
  setPlatformUrl: (url) => ipcRenderer.invoke("shell:set-platform-url", url),
  autoDetectUrl: () => ipcRenderer.invoke("shell:auto-detect-url"),
  startLocalBackend: () => ipcRenderer.invoke("shell:start-local-backend"),
  openExternal: (url) => ipcRenderer.invoke("shell:open-external", url),
  getSecurityStatus: () => ipcRenderer.invoke("shell:security-status"),
  triggerScanNow: () => ipcRenderer.invoke("shell:scan-recorders-now"),
  vaultList: () => ipcRenderer.invoke("vault:list"),
  vaultDelete: (lessonId) => ipcRenderer.invoke("vault:delete", lessonId),

  onWindowMaximized: (cb) => {
    const handler = (_e, isMax) => cb(isMax);
    ipcRenderer.on("shell:win-maximized", handler);
    return () => ipcRenderer.removeListener("shell:win-maximized", handler);
  },
  onSecurityUpdate: (cb) => {
    const handler = (_e, status) => cb(status);
    ipcRenderer.on("security:status-changed", handler);
    return () => ipcRenderer.removeListener("security:status-changed", handler);
  },
  onVaultProgress: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on("vault:progress", handler);
    return () => ipcRenderer.removeListener("vault:progress", handler);
  },
  onNavigateCommand: (cb) => {
    const handler = (_e, pathOrUrl) => cb(pathOrUrl);
    ipcRenderer.on("shell:navigate", handler);
    return () => ipcRenderer.removeListener("shell:navigate", handler);
  },
});
