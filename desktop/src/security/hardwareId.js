const os = require("node:os");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");

const DESKTOP_SHARED_SECRET = "edunova-idea-courses-desktop-v2-ehab-elgalaly";
const LEGACY_HENDER_TOKEN = "50f9e0aa7e5a37399a3d021b";

let cachedInfo = null;

function readWindowsMachineGuid() {
  if (process.platform !== "win32") return "";
  try {
    const out = execFileSync(
      "reg.exe",
      ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"],
      { encoding: "utf8", windowsHide: true, timeout: 2500 },
    );
    const match = out.match(/MachineGuid\s+REG_SZ\s+([^\r\n]+)/i);
    return match ? match[1].trim() : "";
  } catch {
    return "";
  }
}

function readMacHardwareUuid() {
  if (process.platform !== "darwin") return "";
  try {
    const out = execFileSync(
      "ioreg",
      ["-rd1", "-c", "IOPlatformExpertDevice"],
      { encoding: "utf8", timeout: 2500 },
    );
    const match = out.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/i);
    return match ? match[1].trim() : "";
  } catch {
    return "";
  }
}

function getHardwareDeviceInfo() {
  if (cachedInfo) return cachedInfo;

  const cpus = os.cpus() || [];
  const cpuModel = (cpus[0]?.model || "GenericCPU").trim();
  const cpuCores = cpus.length || 1;
  const totalMemGb = Math.round(os.totalmem() / (1024 * 1024 * 1024));
  const hostname = os.hostname() || (os.platform() === "darwin" ? "Mac" : "Windows-PC");
  const platform = `${os.platform()}-${os.arch()}`;
  const machineGuid = readWindowsMachineGuid() || readMacHardwareUuid();

  const rawSeed = [
    machineGuid || hostname,
    cpuModel,
    String(cpuCores),
    String(totalMemGb),
    platform,
  ].join("|");

  const digest = crypto
    .createHmac("sha256", DESKTOP_SHARED_SECRET)
    .update(rawSeed)
    .digest("hex");

  const hardwareId = `desktop_hw_${digest.slice(0, 24)}`;
  const shortCode = digest.slice(0, 8).toUpperCase();
  const osTag =
    os.platform() === "darwin"
      ? `Macintosh; Mac OS X ${os.release()}; ${os.arch()}`
      : "Windows NT 10.0; Win64; x64";

  cachedInfo = {
    hardwareId,
    shortCode,
    hostname,
    cpuModel,
    cpuCores,
    totalMemGb,
    platform,
    osRelease: os.release(),
    hasMachineGuid: Boolean(machineGuid),
    userAgentTag: `IdeaCoursesDesktop/2.0 (${osTag}; PC:${hostname}; HW:${shortCode})`,
  };

  return cachedInfo;
}

function createDesktopAuthHeaders(legacyToken = LEGACY_HENDER_TOKEN) {
  const info = getHardwareDeviceInfo();
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = crypto
    .createHmac("sha256", DESKTOP_SHARED_SECRET)
    .update(`${info.hardwareId}.${ts}`)
    .digest("hex")
    .slice(0, 32);

  return {
    henderauthtoken: legacyToken,
    "x-edunova-desktop": "2.0.0",
    "x-edunova-device-id": info.hardwareId,
    "x-edunova-pc-name": encodeURIComponent(info.hostname),
    "x-edunova-ts": ts,
    "x-edunova-desktop-sig": sig,
  };
}

module.exports = {
  getHardwareDeviceInfo,
  createDesktopAuthHeaders,
  DESKTOP_SHARED_SECRET,
};
