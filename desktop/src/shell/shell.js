(function () {
  const api = window.desktopShell;

  const webviewHost = document.getElementById("webviewHost");
  const topLoadingBar = document.getElementById("topLoadingBar");
  const splashOverlay = document.getElementById("splashOverlay");
  const splashBar = document.getElementById("splashBar");
  const splashStatus = document.getElementById("splashStatus");
  const offlineScreen = document.getElementById("offlineScreen");
  const offlineTargetUrl = document.getElementById("offlineTargetUrl");
  const btnAutoStartServer = document.getElementById("btnAutoStartServer");

  const secPill = document.getElementById("btnSecurityModal");
  const secLabel = document.getElementById("secLabel");
  const vaultCountBadge = document.getElementById("vaultCountBadge");
  const btnStudyPin = document.getElementById("btnStudyPin");
  const btnZoomReset = document.getElementById("btnZoomReset");

  const vaultBackdrop = document.getElementById("vaultBackdrop");
  const vaultListContainer = document.getElementById("vaultListContainer");
  const vaultPlayerBox = document.getElementById("vaultPlayerBox");
  const vaultVideoEl = document.getElementById("vaultVideoEl");
  const vaultPlayingTitle = document.getElementById("vaultPlayingTitle");
  const vaultWatermark = document.getElementById("vaultWatermark");
  const vaultSpeedSelect = document.getElementById("vaultSpeedSelect");
  const vaultProgressBanner = document.getElementById("vaultProgressBanner");
  const vaultProgressTitle = document.getElementById("vaultProgressTitle");
  const vaultProgressPct = document.getElementById("vaultProgressPct");
  const vaultProgressFill = document.getElementById("vaultProgressFill");

  const securityModal = document.getElementById("securityModal");
  const secModalRadarState = document.getElementById("secModalRadarState");
  const secModalHwId = document.getElementById("secModalHwId");
  const secModalPcMeta = document.getElementById("secModalPcMeta");
  const secModalScanCount = document.getElementById("secModalScanCount");

  const settingsModal = document.getElementById("settingsModal");
  const inputPlatformUrl = document.getElementById("inputPlatformUrl");

  const lockoutShield = document.getElementById("lockoutShield");
  const detectedRecorderNames = document.getElementById("detectedRecorderNames");

  let webview = null;
  let currentBaseUrl = "http://localhost:5173";
  let zoomFactor = 1.0;
  let bootInfo = null;
  let splashDismissed = false;

  function formatBytes(bytes) {
    const n = Number(bytes || 0);
    if (n <= 0) return "—";
    const mb = n / (1024 * 1024);
    return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
  }

  function dismissSplash() {
    if (splashDismissed) return;
    splashDismissed = true;
    splashBar.style.width = "100%";
    setTimeout(() => {
      splashOverlay.classList.add("fade-out");
      setTimeout(() => splashOverlay.classList.add("hidden"), 480);
    }, 220);
  }

  function applySecurityStatus(status) {
    if (!status) return;
    secModalScanCount.textContent = String(status.scanCount ?? 0);
    if (status.locked && status.detected?.length) {
      secPill.classList.add("danger");
      secLabel.textContent = `تحذير أمني: أغلق ${status.detected[0]}`;
      secModalRadarState.textContent = `محظور مؤقتاً (${status.detected.join(", ")})`;
      secModalRadarState.className = "sec-badge warn";
      detectedRecorderNames.textContent = status.detected.join(" • ");
      lockoutShield.classList.remove("hidden");
      try {
        vaultVideoEl.pause();
      } catch {}
    } else {
      secPill.classList.remove("danger");
      secLabel.textContent = "درع الحماية مفعّل • منع التصوير نشط";
      secModalRadarState.textContent = `آمن • يراقب ${status.monitoredSignatures || 27} برنامج تسجيل`;
      secModalRadarState.className = "sec-badge ok";
      lockoutShield.classList.add("hidden");
    }
  }

  async function refreshVaultUI() {
    const items = await api.vaultList();
    vaultCountBadge.textContent = String(items.length);
    if (!items.length) {
      vaultListContainer.innerHTML = `
        <div class="vault-empty">
          لا توجد دروس محمّلة أوفلاين بعد.<br/>
          افتح أي كورس مسجّل به واضغط على زر <strong>"تحميل الدرس أوفلاين (مشفّر)"</strong> لمشاهدته لاحقاً بدون إنترنت!
        </div>
      `;
      return;
    }

    vaultListContainer.innerHTML = items
      .map(
        (it) => `
        <div class="vault-item">
          <div class="vault-item-info">
            <h4>${escapeHtml(it.lessonTitle || "درس فيديو")}</h4>
            <p>${escapeHtml(it.courseTitle || "Idea Courses")} • ${formatBytes(it.sizeBytes)}${
              it.duration ? ` • ${escapeHtml(String(it.duration))}` : ""
            }</p>
          </div>
          <div class="vault-item-actions">
            <button class="btn-gold sm-play" data-play-id="${escapeAttr(it.lessonId)}">▶ تشغيل أوفلاين</button>
            <button class="btn-ghost sm" data-del-id="${escapeAttr(it.lessonId)}">حذف</button>
          </div>
        </div>
      `,
      )
      .join("");

    vaultListContainer.querySelectorAll("[data-play-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-play-id");
        const found = items.find((x) => x.lessonId === id);
        if (!found) return;
        vaultPlayingTitle.textContent = `${found.courseTitle} — ${found.lessonTitle}`;
        vaultWatermark.textContent =
          found.watermark || `Idea Courses • HW:${bootInfo?.deviceInfo?.shortCode || "LOCKED"}`;
        vaultPlayerBox.classList.remove("hidden");
        vaultVideoEl.src = found.vaultUrl;
        vaultVideoEl.playbackRate = Number(vaultSpeedSelect.value || 1);
        vaultVideoEl.play().catch(() => {});
      });
    });

    vaultListContainer.querySelectorAll("[data-del-id]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.getAttribute("data-del-id");
        if (!id) return;
        if (vaultVideoEl.src && vaultVideoEl.src.includes(encodeURIComponent(id))) {
          vaultVideoEl.pause();
          vaultVideoEl.removeAttribute("src");
          vaultPlayerBox.classList.add("hidden");
        }
        await api.vaultDelete(id);
        await refreshVaultUI();
      });
    });
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function escapeAttr(str) {
    return escapeHtml(str).replace(/'/g, "&#39;");
  }

  function mountWebview(preloadFileUrl, initialUrl, userAgent) {
    webviewHost.innerHTML = "";
    const wv = document.createElement("webview");
    wv.setAttribute("partition", "persist:edunova");
    wv.setAttribute("preload", preloadFileUrl);
    wv.setAttribute("allowpopups", "false");
    if (userAgent) {
      wv.setAttribute("useragent", userAgent);
    }
    wv.setAttribute("src", initialUrl);

    wv.addEventListener("did-start-loading", () => {
      topLoadingBar.classList.add("active");
    });

    wv.addEventListener("did-stop-loading", () => {
      topLoadingBar.classList.remove("active");
      dismissSplash();
    });

    wv.addEventListener("did-finish-load", () => {
      offlineScreen.classList.add("hidden");
      dismissSplash();
    });

    wv.addEventListener("did-fail-load", (e) => {
      // Ignore benign aborted navigations (-3) or subframe failures
      if (e.errorCode === -3 || !e.isMainFrame) return;
      topLoadingBar.classList.remove("active");
      offlineTargetUrl.textContent = currentBaseUrl;
      offlineScreen.classList.remove("hidden");
      dismissSplash();
    });

    wv.addEventListener("ipc-message", (e) => {
      if (e.channel === "open-vault-drawer") {
        refreshVaultUI();
        vaultBackdrop.classList.remove("hidden");
      }
    });

    webviewHost.appendChild(wv);
    webview = wv;
  }

  function navigateToRoute(routePath) {
    if (!webview) return;
    offlineScreen.classList.add("hidden");
    const target = routePath.startsWith("http")
      ? routePath
      : `${currentBaseUrl.replace(/\/+$/, "")}${routePath.startsWith("/") ? routePath : `/${routePath}`}`;
    webview.loadURL(target);
  }

  // Wire up Titlebar & Modals
  document.getElementById("btnMin").addEventListener("click", () => api.windowMinimize());
  document.getElementById("btnMax").addEventListener("click", () => api.windowToggleMaximize());
  document.getElementById("btnClose").addEventListener("click", () => api.windowClose());

  document.getElementById("btnHomeBrand").addEventListener("click", () => navigateToRoute("/"));
  document.querySelectorAll(".pill-link[data-route]").forEach((btn) => {
    btn.addEventListener("click", () => navigateToRoute(btn.getAttribute("data-route") || "/"));
  });

  document.getElementById("btnBack").addEventListener("click", () => {
    if (webview && webview.canGoBack()) webview.goBack();
  });
  document.getElementById("btnForward").addEventListener("click", () => {
    if (webview && webview.canGoForward()) webview.goForward();
  });
  document.getElementById("btnReload").addEventListener("click", () => {
    if (!webview) return;
    offlineScreen.classList.add("hidden");
    webview.reload();
  });

  btnStudyPin.addEventListener("click", async () => {
    const pinned = await api.togglePinOnTop();
    btnStudyPin.classList.toggle("pinned", Boolean(pinned));
  });

  function updateZoom(next) {
    zoomFactor = Math.max(0.7, Math.min(1.5, Math.round(next * 10) / 10));
    btnZoomReset.textContent = `${Math.round(zoomFactor * 100)}%`;
    if (webview) {
      try {
        webview.setZoomFactor(zoomFactor);
      } catch {}
    }
  }
  document.getElementById("btnZoomIn").addEventListener("click", () => updateZoom(zoomFactor + 0.1));
  document.getElementById("btnZoomOut").addEventListener("click", () => updateZoom(zoomFactor - 0.1));
  btnZoomReset.addEventListener("click", () => updateZoom(1.0));

  // Vault Drawer
  document.getElementById("btnVaultDrawer").addEventListener("click", async () => {
    await refreshVaultUI();
    vaultBackdrop.classList.remove("hidden");
  });
  document.getElementById("btnOpenOfflineFromError").addEventListener("click", async () => {
    await refreshVaultUI();
    vaultBackdrop.classList.remove("hidden");
  });
  document.getElementById("btnCloseVault").addEventListener("click", () => {
    vaultVideoEl.pause();
    vaultBackdrop.classList.add("hidden");
  });
  document.getElementById("btnCloseVaultPlayer").addEventListener("click", () => {
    vaultVideoEl.pause();
    vaultVideoEl.removeAttribute("src");
    vaultPlayerBox.classList.add("hidden");
  });
  vaultSpeedSelect.addEventListener("change", () => {
    vaultVideoEl.playbackRate = Number(vaultSpeedSelect.value || 1);
  });
  vaultVideoEl.addEventListener("contextmenu", (e) => e.preventDefault());

  // Security Modal
  secPill.addEventListener("click", async () => {
    const st = await api.getSecurityStatus();
    applySecurityStatus(st);
    securityModal.classList.remove("hidden");
  });
  document.getElementById("btnCloseSecurityModal").addEventListener("click", () => securityModal.classList.add("hidden"));
  document.getElementById("btnOkSecurityModal").addEventListener("click", () => securityModal.classList.add("hidden"));
  document.getElementById("btnScanNow").addEventListener("click", async () => {
    const st = await api.triggerScanNow();
    applySecurityStatus(st);
  });
  document.getElementById("btnRecheckLockout").addEventListener("click", async () => {
    const st = await api.triggerScanNow();
    applySecurityStatus(st);
  });

  // Settings Modal & Offline Actions
  document.getElementById("btnSettingsModal").addEventListener("click", () => {
    inputPlatformUrl.value = currentBaseUrl;
    settingsModal.classList.remove("hidden");
  });
  document.getElementById("btnChangeUrlFromError").addEventListener("click", () => {
    inputPlatformUrl.value = currentBaseUrl;
    settingsModal.classList.remove("hidden");
  });
  document.getElementById("btnCloseSettingsModal").addEventListener("click", () => settingsModal.classList.add("hidden"));

  document.querySelectorAll(".chip-btn[data-preset]").forEach((chip) => {
    chip.addEventListener("click", () => {
      inputPlatformUrl.value = chip.getAttribute("data-preset") || "";
    });
  });

  document.getElementById("btnSavePlatformUrl").addEventListener("click", async () => {
    const raw = inputPlatformUrl.value.trim();
    if (!raw) return;
    const saved = await api.setPlatformUrl(raw);
    if (saved?.url) {
      currentBaseUrl = saved.url;
      settingsModal.classList.add("hidden");
      offlineScreen.classList.add("hidden");
      if (webview) webview.loadURL(currentBaseUrl);
    }
  });

  document.getElementById("btnAutoDetectServer").addEventListener("click", async () => {
    const res = await api.autoDetectUrl();
    if (res?.url) {
      currentBaseUrl = res.url;
      inputPlatformUrl.value = currentBaseUrl;
      settingsModal.classList.add("hidden");
      offlineScreen.classList.add("hidden");
      if (webview) webview.loadURL(currentBaseUrl);
    }
  });

  document.getElementById("btnRetryConnect").addEventListener("click", async () => {
    const res = await api.autoDetectUrl();
    currentBaseUrl = res?.url || currentBaseUrl;
    offlineScreen.classList.add("hidden");
    if (webview) webview.loadURL(currentBaseUrl);
  });

  btnAutoStartServer.addEventListener("click", async () => {
    btnAutoStartServer.disabled = true;
    btnAutoStartServer.textContent = "جاري تشغيل السيرفر المحلي...";
    const res = await api.startLocalBackend();
    btnAutoStartServer.disabled = false;
    btnAutoStartServer.textContent = "تشغيل السيرفر المحلي تلقائياً";
    if (res?.url) {
      currentBaseUrl = res.url;
      offlineScreen.classList.add("hidden");
      if (webview) webview.loadURL(currentBaseUrl);
    }
  });

  // Live IPC listeners
  api.onSecurityUpdate((status) => applySecurityStatus(status));

  api.onVaultProgress((prog) => {
    if (!prog) return;
    if (prog.status === "starting" || prog.status === "downloading") {
      vaultProgressBanner.classList.remove("hidden");
      vaultProgressTitle.textContent = `جاري تشفير وتحميل: ${prog.lessonTitle}`;
      vaultProgressPct.textContent = `${prog.percent || 0}%`;
      vaultProgressFill.style.width = `${prog.percent || 0}%`;
    } else if (prog.status === "completed") {
      vaultProgressPct.textContent = "100% ✓";
      vaultProgressFill.style.width = "100%";
      refreshVaultUI();
      setTimeout(() => vaultProgressBanner.classList.add("hidden"), 1800);
    } else if (prog.status === "error") {
      vaultProgressTitle.textContent = prog.error || "فشل التحميل";
      setTimeout(() => vaultProgressBanner.classList.add("hidden"), 3000);
    }
  });

  api.onNavigateCommand((route) => navigateToRoute(route));

  // Bootstrap sequence
  (async function init() {
    splashBar.style.width = "45%";
    splashStatus.textContent = "توثيق بصمة الجهاز وتفعيل حماية ضد التصوير...";

    bootInfo = await api.getBootstrapInfo();
    currentBaseUrl = bootInfo.activeUrl;

    if (bootInfo.canStartLocalBackend) {
      btnAutoStartServer.classList.remove("hidden");
    }

    if (bootInfo.deviceInfo) {
      secModalHwId.textContent = bootInfo.deviceInfo.hardwareId;
      secModalPcMeta.textContent = `${bootInfo.deviceInfo.hostname} • ${bootInfo.deviceInfo.cpuCores} Cores • ${bootInfo.deviceInfo.totalMemGb}GB RAM`;
    }

    applySecurityStatus(bootInfo.securityStatus);
    await refreshVaultUI();

    splashBar.style.width = "82%";
    splashStatus.textContent = "جاري الاتصال الآمن بمنصة بشمهندس ميدو شلبي...";

    mountWebview(
      bootInfo.platformPreloadFileUrl,
      currentBaseUrl,
      bootInfo.deviceInfo?.userAgentTag || "",
    );

    // Fallback dismiss splash after max 4.5s even on slow networks
    setTimeout(dismissSplash, 4500);
  })();
})();
