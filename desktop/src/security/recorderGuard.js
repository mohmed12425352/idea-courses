const { execFile } = require("node:child_process");
const path = require("node:path");

/**
 * Known screen recording, stream ripping, and capture tools on Windows/macOS/Linux.
 * Notice we intentionally DO NOT block normal browsers, Discord, Zoom, IDEs, or Adobe apps —
 * hardware WDA (`setContentProtection(true)`) already blacks out screen sharing in Zoom/Discord,
 * while dedicated screen-recording software triggers the active lockout shield!
 */
const BLACKLISTED_RECORDERS = new Map([
  ["obs64.exe", "OBS Studio"],
  ["obs32.exe", "OBS Studio"],
  ["obs.exe", "OBS Studio"],
  ["streamlabs obs.exe", "Streamlabs OBS"],
  ["bdcam.exe", "Bandicam"],
  ["bandicam.exe", "Bandicam"],
  ["camtasia.exe", "Camtasia Studio"],
  ["camrecorder.exe", "Camtasia Recorder"],
  ["trecorder.exe", "TechSmith Recorder"],
  ["sharex.exe", "ShareX Screen Recorder"],
  ["action.exe", "Mirillis Action!"],
  ["action_svc.exe", "Mirillis Action!"],
  ["fraps.exe", "Fraps"],
  ["xsplit.core.exe", "XSplit Broadcaster"],
  ["screenrec.exe", "ScreenRec"],
  ["icecreamscreenrecorder.exe", "Icecream Screen Recorder"],
  ["flashbackrecorder.exe", "FlashBack Recorder"],
  ["debut.exe", "Debut Video Capture"],
  ["zdsoft.exe", "ZD Soft Screen Recorder"],
  ["dxtory.exe", "Dxtory"],
  ["camstudio.exe", "CamStudio"],
  ["screencast-o-matic.exe", "Screencast-O-Matic"],
  ["apowersoft screen recorder.exe", "Apowersoft Recorder"],
  ["movavirecorder.exe", "Movavi Screen Recorder"],
  ["vidmore screen recorder.exe", "Vidmore Screen Recorder"],
  ["fonepaw screen recorder.exe", "FonePaw Recorder"],
  ["itop screen recorder.exe", "iTop Screen Recorder"],
]);

const MAC_BLACKLISTED_RECORDERS = [
  ["obs", "OBS Studio"],
  ["obs-browser-page", "OBS Studio"],
  ["streamlabs desktop", "Streamlabs OBS"],
  ["camtasia", "Camtasia Studio"],
  ["screenflow", "ScreenFlow"],
  ["kap", "Kap Screen Recorder"],
  ["cleanshot x", "CleanShot X"],
  ["cleanshot", "CleanShot X"],
  ["loom", "Loom"],
  ["movavi screen recorder", "Movavi Screen Recorder"],
  ["apowersoft", "Apowersoft Recorder"],
  ["screenrec", "ScreenRec"],
  ["bandicam", "Bandicam"],
  ["debut", "Debut Video Capture"],
];

class RecorderGuard {
  constructor({ intervalMs = 3500, enabled = true, onChange } = {}) {
    this.intervalMs = intervalMs;
    this.enabled = enabled;
    this.onChange = onChange;
    this.timer = null;
    this.scanning = false;
    this.scanCount = 0;
    this.lastScanAt = null;
    this.detected = [];
  }

  start() {
    if (this.timer) return;
    this.scanNow();
    this.timer = setInterval(() => this.scanNow(), this.intervalMs);
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  setEnabled(flag) {
    this.enabled = Boolean(flag);
    if (!this.enabled && this.detected.length > 0) {
      this.detected = [];
      this._emit();
    } else if (this.enabled) {
      this.scanNow();
    }
  }

  getStatus() {
    return {
      enabled: this.enabled,
      locked: this.enabled && this.detected.length > 0,
      detected: [...this.detected],
      scanCount: this.scanCount,
      lastScanAt: this.lastScanAt,
      monitoredSignatures: BLACKLISTED_RECORDERS.size,
    };
  }

  scanNow() {
    if (!this.enabled || this.scanning) return Promise.resolve(this.getStatus());
    if (process.platform === "darwin") {
      return this._scanMac();
    }
    if (process.platform !== "win32") {
      this.scanCount += 1;
      this.lastScanAt = new Date().toISOString();
      return Promise.resolve(this.getStatus());
    }

    this.scanning = true;
    return new Promise((resolve) => {
      execFile(
        "tasklist.exe",
        ["/FO", "CSV", "/NH"],
        { windowsHide: true, timeout: 6000, maxBuffer: 4 * 1024 * 1024 },
        (err, stdout) => {
          this.scanning = false;
          this.scanCount += 1;
          this.lastScanAt = new Date().toISOString();
          if (err || !stdout) {
            resolve(this.getStatus());
            return;
          }

          const foundSet = new Set();
          const lines = stdout.split(/\r?\n/);
          for (const line of lines) {
            if (!line) continue;
            const m = line.match(/^"([^"]+)"/);
            if (!m) continue;
            const procName = m[1].trim().toLowerCase();
            const label = BLACKLISTED_RECORDERS.get(procName);
            if (label) {
              foundSet.add(label);
            }
          }

          const nextDetected = Array.from(foundSet).sort();
          const prevKey = this.detected.join("|");
          const nextKey = nextDetected.join("|");
          if (prevKey !== nextKey) {
            this.detected = nextDetected;
            this._emit();
          }
          resolve(this.getStatus());
        },
      );
    });
  }

  _scanMac() {
    this.scanning = true;
    return new Promise((resolve) => {
      execFile(
        "ps",
        ["-axo", "comm"],
        { timeout: 6000, maxBuffer: 4 * 1024 * 1024 },
        (err, stdout) => {
          this.scanning = false;
          this.scanCount += 1;
          this.lastScanAt = new Date().toISOString();
          if (err || !stdout) {
            resolve(this.getStatus());
            return;
          }

          const foundSet = new Set();
          const lines = stdout.split(/\r?\n/);
          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line) continue;
            const base = path.basename(line).toLowerCase();
            const lower = line.toLowerCase();
            for (const [needle, label] of MAC_BLACKLISTED_RECORDERS) {
              if (base === needle || lower.includes(`/${needle}.app/`)) {
                foundSet.add(label);
              }
            }
          }

          const nextDetected = Array.from(foundSet).sort();
          if (this.detected.join("|") !== nextDetected.join("|")) {
            this.detected = nextDetected;
            this._emit();
          }
          resolve(this.getStatus());
        },
      );
    });
  }

  _emit() {
    if (typeof this.onChange === "function") {
      this.onChange(this.getStatus());
    }
  }
}

module.exports = {
  RecorderGuard,
  BLACKLISTED_RECORDERS,
};
