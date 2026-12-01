const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const http = require("node:http");
const https = require("node:https");
const { getHardwareDeviceInfo, DESKTOP_SHARED_SECRET } = require("../security/hardwareId");

const MAGIC = Buffer.from("EDNV0001", "ascii");
const HEADER_BYTES = 64;
const CHUNK_PLAIN_SIZE = 1024 * 1024; // 1 MiB per authenticated GCM frame
const IV_BYTES = 12;
const TAG_BYTES = 16;
const FRAME_OVERHEAD = IV_BYTES + TAG_BYTES; // 28 bytes

function sanitizeId(id) {
  return String(id || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .slice(0, 100);
}

function deriveFileKey(fileSalt) {
  const hw = getHardwareDeviceInfo().hardwareId;
  return crypto.scryptSync(`${hw}::${DESKTOP_SHARED_SECRET}`, fileSalt, 32);
}

class OfflineVault {
  constructor(baseDir) {
    this.baseDir = baseDir;
    this.indexPath = path.join(baseDir, "vault-index.json");
    this.activeDownloads = new Map();
    fs.mkdirSync(this.baseDir, { recursive: true });
  }

  _readIndex() {
    try {
      if (!fs.existsSync(this.indexPath)) return {};
      const raw = fs.readFileSync(this.indexPath, "utf8");
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  _writeIndex(indexObj) {
    fs.mkdirSync(this.baseDir, { recursive: true });
    fs.writeFileSync(this.indexPath, JSON.stringify(indexObj, null, 2), "utf8");
  }

  list() {
    const idx = this._readIndex();
    const out = [];
    let dirty = false;
    for (const [key, item] of Object.entries(idx)) {
      const encPath = path.join(this.baseDir, `${sanitizeId(key)}.ednv`);
      if (fs.existsSync(encPath)) {
        out.push({
          ...item,
          vaultUrl: `edunova-vault://media/${encodeURIComponent(sanitizeId(key))}`,
        });
      } else {
        delete idx[key];
        dirty = true;
      }
    }
    if (dirty) this._writeIndex(idx);
    return out.sort((a, b) => String(b.downloadedAt || "").localeCompare(String(a.downloadedAt || "")));
  }

  has(lessonId) {
    const safeId = sanitizeId(lessonId);
    if (!safeId) return { exists: false };
    const idx = this._readIndex();
    const encPath = path.join(this.baseDir, `${safeId}.ednv`);
    if (idx[safeId] && fs.existsSync(encPath)) {
      return {
        exists: true,
        item: {
          ...idx[safeId],
          vaultUrl: `edunova-vault://media/${encodeURIComponent(safeId)}`,
        },
      };
    }
    return { exists: false };
  }

  delete(lessonId) {
    const safeId = sanitizeId(lessonId);
    if (!safeId) return { ok: false };
    const active = this.activeDownloads.get(safeId);
    if (active && typeof active.abort === "function") {
      active.abort();
    }
    const encPath = path.join(this.baseDir, `${safeId}.ednv`);
    const tmpPath = `${encPath}.part`;
    try {
      if (fs.existsSync(encPath)) fs.unlinkSync(encPath);
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    const idx = this._readIndex();
    delete idx[safeId];
    this._writeIndex(idx);
    return { ok: true, lessonId: safeId };
  }

  async download({
    lessonId,
    url,
    lessonTitle,
    courseTitle,
    courseSlug,
    duration,
    watermark,
    headers = {},
    onProgress,
  }) {
    const safeId = sanitizeId(lessonId);
    if (!safeId || !url) {
      throw new Error("بيانات الدرس أو رابط الفيديو غير صالحة للتحميل");
    }
    if (this.activeDownloads.has(safeId)) {
      return { ok: true, alreadyDownloading: true };
    }

    const encPath = path.join(this.baseDir, `${safeId}.ednv`);
    const tmpPath = `${encPath}.part`;
    const fileSalt = crypto.randomBytes(16);
    const key = deriveFileKey(fileSalt);

    let aborted = false;
    let currentReq = null;
    this.activeDownloads.set(safeId, {
      abort: () => {
        aborted = true;
        if (currentReq) currentReq.destroy(new Error("تم إلغاء التحميل"));
      },
    });

    const emit = (patch) => {
      if (typeof onProgress === "function") {
        onProgress({
          lessonId: safeId,
          lessonTitle: lessonTitle || "درس فيديو",
          courseTitle: courseTitle || "Idea Courses",
          ...patch,
        });
      }
    };

    try {
      emit({ status: "starting", percent: 0, receivedBytes: 0, totalBytes: 0 });

      const response = await this._openStreamWithRedirects(url, headers, (req) => {
        currentReq = req;
      });

      const contentType = String(response.headers["content-type"] || "video/mp4").split(";")[0].trim();
      if (contentType.includes("text/html")) {
        response.destroy();
        throw new Error("هذا الفيديو مضمّن عبر مشغّل خارجي ولا يدعم الحفظ المباشر أوفلاين");
      }

      const declaredTotal = Number(response.headers["content-length"] || 0);
      const fh = await fsp.open(tmpPath, "w");

      try {
        // Reserve 64-byte header (we write final totalPlainBytes once stream ends)
        await fh.write(Buffer.alloc(HEADER_BYTES), 0, HEADER_BYTES, 0);

        let writePos = HEADER_BYTES;
        let totalPlainBytes = 0;
        let carry = Buffer.alloc(0);
        let lastEmitTs = 0;

        const flushFrame = async (plainSlice) => {
          const iv = crypto.randomBytes(IV_BYTES);
          const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
          const enc = Buffer.concat([cipher.update(plainSlice), cipher.final()]);
          const tag = cipher.getAuthTag();
          const frame = Buffer.concat([iv, enc, tag]);
          await fh.write(frame, 0, frame.length, writePos);
          writePos += frame.length;
          totalPlainBytes += plainSlice.length;
        };

        for await (const chunk of response) {
          if (aborted) throw new Error("تم إلغاء التحميل");
          carry = carry.length === 0 ? chunk : Buffer.concat([carry, chunk]);
          while (carry.length >= CHUNK_PLAIN_SIZE) {
            const slice = carry.subarray(0, CHUNK_PLAIN_SIZE);
            carry = carry.subarray(CHUNK_PLAIN_SIZE);
            await flushFrame(slice);
          }

          const now = Date.now();
          if (now - lastEmitTs >= 180) {
            lastEmitTs = now;
            const currentReceived = totalPlainBytes + carry.length;
            const pct = declaredTotal > 0 ? Math.min(99, Math.round((currentReceived / declaredTotal) * 100)) : 50;
            emit({
              status: "downloading",
              percent: pct,
              receivedBytes: currentReceived,
              totalBytes: declaredTotal,
            });
          }
        }

        if (carry.length > 0) {
          await flushFrame(carry);
        }

        if (totalPlainBytes === 0) {
          throw new Error("الملف المحمّل فارغ");
        }

        // Write finalized 64-byte header
        const header = Buffer.alloc(HEADER_BYTES);
        MAGIC.copy(header, 0);
        header.writeBigUInt64BE(BigInt(totalPlainBytes), 8);
        header.writeUInt32BE(CHUNK_PLAIN_SIZE, 16);
        fileSalt.copy(header, 20);
        await fh.write(header, 0, HEADER_BYTES, 0);
        await fh.sync();
        await fh.close();

        if (fs.existsSync(encPath)) fs.unlinkSync(encPath);
        fs.renameSync(tmpPath, encPath);

        const idx = this._readIndex();
        const meta = {
          lessonId: safeId,
          lessonTitle: lessonTitle || "درس بدون عنوان",
          courseTitle: courseTitle || "Idea Courses",
          courseSlug: courseSlug || "",
          duration: duration || "",
          watermark: watermark || "",
          mimeType: contentType.startsWith("video/") ? contentType : "video/mp4",
          sizeBytes: totalPlainBytes,
          downloadedAt: new Date().toISOString(),
        };
        idx[safeId] = meta;
        this._writeIndex(idx);

        emit({
          status: "completed",
          percent: 100,
          receivedBytes: totalPlainBytes,
          totalBytes: totalPlainBytes,
          vaultUrl: `edunova-vault://media/${encodeURIComponent(safeId)}`,
        });

        return {
          ok: true,
          item: {
            ...meta,
            vaultUrl: `edunova-vault://media/${encodeURIComponent(safeId)}`,
          },
        };
      } catch (innerErr) {
        try {
          await fh.close();
        } catch {}
        throw innerErr;
      }
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {}
      emit({
        status: "error",
        percent: 0,
        error: err?.message || "فشل تحميل الدرس أوفلاين",
      });
      throw err;
    } finally {
      this.activeDownloads.delete(safeId);
    }
  }

  _openStreamWithRedirects(targetUrl, headers, onReq, redirectsLeft = 5) {
    return new Promise((resolve, reject) => {
      let parsed;
      try {
        parsed = new URL(targetUrl);
      } catch (e) {
        reject(e);
        return;
      }
      const client = parsed.protocol === "https:" ? https : http;
      const req = client.get(
        parsed,
        {
          headers: {
            Accept: "*/*",
            ...headers,
          },
        },
        (res) => {
          const code = res.statusCode || 0;
          if ([301, 302, 303, 307, 308].includes(code) && res.headers.location) {
            res.resume();
            if (redirectsLeft <= 0) {
              reject(new Error("عدد عمليات إعادة التوجيه كبير جداً"));
              return;
            }
            const nextUrl = new URL(res.headers.location, parsed).toString();
            this._openStreamWithRedirects(nextUrl, headers, onReq, redirectsLeft - 1).then(resolve, reject);
            return;
          }
          if (code < 200 || code >= 300) {
            res.resume();
            reject(new Error(`تعذّر تنزيل الفيديو (كود الاستجابة ${code})`));
            return;
          }
          resolve(res);
        },
      );
      if (typeof onReq === "function") onReq(req);
      req.on("error", reject);
    });
  }

  /**
   * Handles Electron `protocol.handle('edunova-vault', request)` with full HTTP 206 Range support!
   */
  async handleProtocolRequest(request) {
    try {
      const u = new URL(request.url);
      const rawSeg = decodeURIComponent(u.pathname.replace(/^\/+/, "") || u.hostname || "");
      const safeId = sanitizeId(rawSeg);
      const encPath = path.join(this.baseDir, `${safeId}.ednv`);

      if (!safeId || !fs.existsSync(encPath)) {
        return new Response("Not Found", { status: 404 });
      }

      const idx = this._readIndex();
      const mimeType = idx[safeId]?.mimeType || "video/mp4";

      const fh = await fsp.open(encPath, "r");
      try {
        const header = Buffer.alloc(HEADER_BYTES);
        await fh.read(header, 0, HEADER_BYTES, 0);

        if (!header.subarray(0, 8).equals(MAGIC)) {
          return new Response("Corrupted Vault File", { status: 500 });
        }

        const totalPlainBytes = Number(header.readBigUInt64BE(8));
        const chunkPlainSize = header.readUInt32BE(16) || CHUNK_PLAIN_SIZE;
        const fileSalt = header.subarray(20, 36);
        const key = deriveFileKey(fileSalt);
        const frameDiskSize = chunkPlainSize + FRAME_OVERHEAD;

        const rangeHeader = request.headers.get("range") || request.headers.get("Range");
        let start = 0;
        let end = Math.min(totalPlainBytes - 1, start + 2 * chunkPlainSize - 1);
        let isPartial = false;

        if (rangeHeader) {
          const m = rangeHeader.match(/bytes=(\d*)-(\d*)/i);
          if (m) {
            isPartial = true;
            start = m[1] ? parseInt(m[1], 10) : 0;
            end = m[2]
              ? Math.min(totalPlainBytes - 1, parseInt(m[2], 10))
              : Math.min(totalPlainBytes - 1, start + 2 * chunkPlainSize - 1);
          }
        } else {
          end = Math.min(totalPlainBytes - 1, 4 * chunkPlainSize - 1);
          isPartial = end < totalPlainBytes - 1;
        }

        if (start < 0 || start >= totalPlainBytes || end < start) {
          return new Response(null, {
            status: 416,
            headers: { "Content-Range": `bytes */${totalPlainBytes}` },
          });
        }

        const firstChunkIdx = Math.floor(start / chunkPlainSize);
        const lastChunkIdx = Math.floor(end / chunkPlainSize);
        const decryptedParts = [];

        for (let c = firstChunkIdx; c <= lastChunkIdx; c++) {
          const plainThisChunk = Math.min(chunkPlainSize, totalPlainBytes - c * chunkPlainSize);
          const diskOffset = HEADER_BYTES + c * frameDiskSize;
          const diskLen = plainThisChunk + FRAME_OVERHEAD;
          const frameBuf = Buffer.alloc(diskLen);
          const { bytesRead } = await fh.read(frameBuf, 0, diskLen, diskOffset);
          if (bytesRead < diskLen) {
            throw new Error("Unexpected EOF in encrypted vault frame");
          }
          const iv = frameBuf.subarray(0, IV_BYTES);
          const cipherData = frameBuf.subarray(IV_BYTES, diskLen - TAG_BYTES);
          const tag = frameBuf.subarray(diskLen - TAG_BYTES, diskLen);

          const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
          decipher.setAuthTag(tag);
          const plainChunk = Buffer.concat([decipher.update(cipherData), decipher.final()]);
          decryptedParts.push(plainChunk);
        }

        const combined = Buffer.concat(decryptedParts);
        const sliceOffset = start - firstChunkIdx * chunkPlainSize;
        const sliceLen = end - start + 1;
        const bodySlice = combined.subarray(sliceOffset, sliceOffset + sliceLen);

        return new Response(bodySlice, {
          status: isPartial ? 206 : 200,
          headers: {
            "Content-Type": mimeType,
            "Accept-Ranges": "bytes",
            "Content-Length": String(bodySlice.length),
            ...(isPartial ? { "Content-Range": `bytes ${start}-${end}/${totalPlainBytes}` } : {}),
            "Cache-Control": "no-store",
          },
        });
      } finally {
        await fh.close();
      }
    } catch (err) {
      console.error("[OfflineVault] protocol error:", err?.message || err);
      return new Response("Vault Decryption Error (Bound to original hardware)", { status: 403 });
    }
  }
}

module.exports = {
  OfflineVault,
};
