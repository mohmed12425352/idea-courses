const { contextBridge, ipcRenderer } = require("electron");

// Synchronously fetch deterministic hardware device fingerprint at preload startup
const deviceInfo = ipcRenderer.sendSync("platform:get-device-info-sync");

function pauseAllPageMedia() {
  try {
    document.querySelectorAll("video, audio").forEach((el) => {
      try {
        el.pause();
      } catch {}
    });
    document.querySelectorAll("iframe").forEach((frame) => {
      try {
        const cw = frame.contentWindow;
        if (!cw) return;
        cw.postMessage(JSON.stringify({ event: "command", func: "pauseVideo", args: [] }), "*");
        cw.postMessage(JSON.stringify({ method: "pause" }), "*");
        cw.postMessage({ method: "pause" }, "*");
      } catch {}
    });
  } catch {}
}

ipcRenderer.on("security:status-changed", (_e, status) => {
  if (status?.locked) {
    pauseAllPageMedia();
  }
  try {
    window.dispatchEvent(new CustomEvent("edunova:security-status", { detail: status }));
  } catch {}
});

ipcRenderer.on("vault:progress", (_e, progress) => {
  try {
    window.dispatchEvent(new CustomEvent("edunova:vault-progress", { detail: progress }));
  } catch {}
});

// Harden DOM interactions inside platform view (prevent media drag-out & PrintScreen clipboard leak)
window.addEventListener("DOMContentLoaded", () => {
  document.addEventListener(
    "dragstart",
    (e) => {
      const tag = e.target?.tagName?.toLowerCase();
      if (tag === "video" || tag === "img" || tag === "a") {
        e.preventDefault();
      }
    },
    true,
  );
});

contextBridge.exposeInMainWorld("edunovaDesktop", {
  isDesktop: true,
  appName: "Idea Courses Desktop",
  instructor: "بشمهندس ميدو شلبي",
  version: "2.0.0",

  getHardwareId: () => deviceInfo?.hardwareId || "",
  getDeviceInfo: () => ({ ...deviceInfo }),

  getSecurityStatus: () => ipcRenderer.invoke("shell:security-status"),

  vaultList: () => ipcRenderer.invoke("vault:list"),
  vaultHas: (lessonId) => ipcRenderer.invoke("vault:has", lessonId),
  vaultDownload: (payload) => ipcRenderer.invoke("vault:download", payload),
  vaultDelete: (lessonId) => ipcRenderer.invoke("vault:delete", lessonId),

  openOfflineVaultDrawer: () => ipcRenderer.sendToHost("open-vault-drawer"),
  reconnect: () => ipcRenderer.invoke("shell:reconnect"),

  onSecurityStatus: (cb) => {
    const listener = (e) => cb(e.detail);
    window.addEventListener("edunova:security-status", listener);
    return () => window.removeEventListener("edunova:security-status", listener);
  },

  onVaultProgress: (cb) => {
    const listener = (e) => cb(e.detail);
    window.addEventListener("edunova:vault-progress", listener);
    return () => window.removeEventListener("edunova:vault-progress", listener);
  },
});
