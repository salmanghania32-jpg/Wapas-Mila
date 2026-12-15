// Interactive 3D spatial welcome intro for Wapas Mila (Web + PWA App)
(() => {
  const curtain = document.getElementById("wmIntroCurtain");
  if (!curtain) return;

  const canvas = document.getElementById("wmIntroCanvas");
  const stage = document.getElementById("wmIntroStage");
  const medallion = document.getElementById("wmIntroMedallion");
  const enterBtn = document.getElementById("wmIntroEnter");
  const skipBtn = document.getElementById("wmIntroSkip");
  const progressBar = document.getElementById("wmIntroProgress");
  const greetingEl = document.getElementById("wmIntroGreeting");
  const crestImg = document.getElementById("wmIntroCrestImg");
  const crestFallback = document.getElementById("wmIntroCrestFallback");
  const replayBtns = document.querySelectorAll("[data-replay-welcome]");

  const AUTO_MS = 4000;
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches || false;
  let rafId = 0;
  let autoTimer = 0;
  let dismissed = false;
  let startTime = 0;
  let targetTiltX = 0;
  let targetTiltY = 0;
  let curTiltX = 0;
  let curTiltY = 0;

  if (crestImg) {
    const showFallback = () => {
      crestImg.hidden = true;
      if (crestFallback) crestFallback.hidden = false;
    };
    crestImg.addEventListener("error", showFallback, { once: true });
    if (crestImg.complete && crestImg.naturalWidth === 0) showFallback();
  }

  function timeGreeting() {
    const h = new Date().getHours();
    if (h >= 5 && h < 12) return "Assalam-o-Alaikum · خوش آمدید";
    if (h >= 12 && h < 17) return "Khush Amdeed · خوش آمدید";
    return "Dil Se Khush Amdeed · خوش آمدید";
  }

  function updateGreeting(name) {
    if (!greetingEl) return;
    const clean = String(name || "").trim().split(/\s+/)[0];
    greetingEl.textContent = clean
      ? `Assalam-o-Alaikum, ${clean} · خوش آمدید`
      : timeGreeting();
  }

  try {
    const cachedName = localStorage.getItem("wm_user_first_name");
    updateGreeting(cachedName);
  } catch {
    updateGreeting("");
  }

  const INTRO_CYCLE_KEY = "wm_intro_cycle_v1";
  const SKIPS_BETWEEN_LOGOS = 5;

  function readCycleRemaining() {
    for (const store of [() => localStorage, () => sessionStorage]) {
      try {
        const raw = store().getItem(INTRO_CYCLE_KEY);
        if (raw !== null && raw !== "") {
          const parsed = Number.parseInt(raw, 10);
          return Number.isFinite(parsed) ? parsed : 0;
        }
      } catch { /* ignore */ }
    }
    return null;
  }

  function writeCycleRemaining(val) {
    const clean = String(Math.max(0, Math.floor(val)));
    try { localStorage.setItem(INTRO_CYCLE_KEY, clean); } catch { /* ignore */ }
    try { sessionStorage.setItem(INTRO_CYCLE_KEY, clean); } catch { /* ignore */ }
  }

  function shouldSkipOnArrival() {
    const ua = navigator.userAgent || "";
    if (/Googlebot|Google-InspectionTool|Storebot-Google|AdsBot-Google|Bingbot|Slurp|DuckDuckBot|Baiduspider|YandexBot|Applebot/i.test(ua)) {
      return true;
    }
    const params = new URLSearchParams(window.location.search);
    if (params.get("welcome") === "1") return false;
    if (params.get("welcome") === "0" || params.get("skipIntro") === "1") return true;
    const hash = window.location.hash || "";
    if (hash && hash.length > 1) return true;
    const remaining = readCycleRemaining();
    if (remaining !== null && remaining > 0) {
      writeCycleRemaining(remaining - 1);
      return true;
    }
    return false;
  }

  // Subtle architectural compass arcs strictly framing the 3D medallion (zero scattered dots over copy)
  function resizeCanvas() {
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = curtain.clientWidth || window.innerWidth;
    const h = curtain.clientHeight || window.innerHeight;
    canvas.width = Math.max(1, Math.floor(w * dpr));
    canvas.height = Math.max(1, Math.floor(h * dpr));
    const ctx = canvas.getContext("2d");
    if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function projectAndDraw(now) {
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const w = curtain.clientWidth || window.innerWidth;
    const h = curtain.clientHeight || window.innerHeight;
    ctx.clearRect(0, 0, w, h);

    let cx = w * 0.5;
    let cy = h * 0.36;
    let medallionR = Math.min(w, h) * 0.14;
    if (medallion) {
      const cRect = curtain.getBoundingClientRect();
      const mRect = medallion.getBoundingClientRect();
      if (mRect.width > 0 && cRect.width > 0) {
        cx = (mRect.left - cRect.left) + mRect.width * 0.5;
        cy = (mRect.top - cRect.top) + mRect.height * 0.5;
        medallionR = mRect.width * 0.5;
      }
    }
    const t = now * 0.001;
    const focal = 560;

    curTiltX += (targetTiltX - curTiltX) * 0.08;
    curTiltY += (targetTiltY - curTiltY) * 0.08;

    if (medallion && !reducedMotion) {
      const idleX = Math.sin(t * 1.05) * 0.18;
      const idleY = Math.cos(t * 0.85) * 0.14;
      const tiltX = curTiltX + idleX;
      const tiltY = curTiltY + idleY;
      const rx = (-tiltY * 11).toFixed(2);
      const ry = (tiltX * 13).toFixed(2);
      const floatY = (Math.sin(t * 1.6) * 4).toFixed(2);
      const mx = Math.max(12, Math.min(88, 36 + tiltX * 24)).toFixed(1);
      const my = Math.max(12, Math.min(88, 28 + tiltY * 20)).toFixed(1);
      medallion.style.setProperty("--mx", `${mx}%`);
      medallion.style.setProperty("--my", `${my}%`);
      medallion.style.transform =
        `perspective(1200px) rotateX(${rx}deg) rotateY(${ry}deg) translate3d(0, ${floatY}px, 20px)`;
    }

    const baseR = Math.max(70, medallionR);
    const trackConfigs = [
      { r: baseR * 1.24, rx: 1.08 + curTiltY * 0.12, rz: t * 0.16 + curTiltX * 0.12, color: "rgba(232, 196, 122, 0.22)" },
      { r: baseR * 1.38, rx: 1.22 - curTiltY * 0.10, rz: -t * 0.11 - curTiltX * 0.10, color: "rgba(74, 222, 128, 0.14)" }
    ];
    for (const tr of trackConfigs) {
      ctx.beginPath();
      const steps = 64;
      for (let s = 0; s <= steps; s++) {
        const a = (s / steps) * Math.PI * 2;
        const x0 = Math.cos(a) * tr.r;
        const y0 = Math.sin(a) * tr.r;
        const x1 = x0 * Math.cos(tr.rz) - y0 * Math.sin(tr.rz);
        const y1 = x0 * Math.sin(tr.rz) + y0 * Math.cos(tr.rz);
        const y2 = y1 * Math.cos(tr.rx);
        const z2 = y1 * Math.sin(tr.rx);
        const p = focal / (focal + z2);
        const px = cx + x1 * p;
        const py = cy + y2 * p;
        if (s === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = tr.color;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  }

  let lastShownSec = -1;
  function updateCountdownUI(elapsed) {
    if (progressBar) {
      const pct = Math.min(1, Math.max(0, elapsed / AUTO_MS));
      progressBar.style.transform = `scaleX(${pct.toFixed(4)})`;
    }
    if (skipBtn) {
      const secsLeft = Math.max(1, Math.ceil((AUTO_MS - elapsed) / 1000));
      if (secsLeft !== lastShownSec) {
        lastShownSec = secsLeft;
        skipBtn.textContent = `Skip · ${secsLeft}s`;
      }
    }
  }

  function frame(now) {
    if (dismissed) return;
    if (!reducedMotion) {
      projectAndDraw(now);
    }
    if (startTime) {
      const elapsed = now - startTime;
      updateCountdownUI(elapsed);
      if (elapsed >= AUTO_MS) {
        dismissIntro();
        return;
      }
    }
    rafId = window.requestAnimationFrame(frame);
  }

  function scheduleAutoDismiss() {
    window.clearTimeout(autoTimer);
    autoTimer = window.setTimeout(() => dismissIntro(), AUTO_MS);
  }

  function dismissIntro(immediate = false) {
    if (dismissed) return;
    dismissed = true;
    window.clearTimeout(autoTimer);
    window.cancelAnimationFrame(rafId);
    document.documentElement.classList.remove("wm-intro-open");
    curtain.setAttribute("aria-hidden", "true");
    if (immediate) {
      curtain.classList.add("is-leaving");
      curtain.hidden = true;
      return;
    }
    curtain.classList.add("is-leaving");
    window.setTimeout(() => {
      curtain.hidden = true;
    }, reducedMotion ? 240 : 620);
  }

  function openIntro() {
    dismissed = false;
    writeCycleRemaining(SKIPS_BETWEEN_LOGOS);
    lastShownSec = -1;
    startTime = performance.now();
    curtain.hidden = false;
    curtain.removeAttribute("aria-hidden");
    curtain.classList.remove("is-leaving");
    document.documentElement.classList.add("wm-intro-open");
    updateCountdownUI(0);
    resizeCanvas();
    projectAndDraw(performance.now());
    window.cancelAnimationFrame(rafId);
    rafId = window.requestAnimationFrame(frame);
    scheduleAutoDismiss();
    curtain.focus({ preventScroll: true });
  }

  // Pointer & touch 3D parallax interactions
  function handlePointer(clientX, clientY) {
    const w = window.innerWidth || 1;
    const h = window.innerHeight || 1;
    targetTiltX = ((clientX / w) - 0.5) * 2;
    targetTiltY = ((clientY / h) - 0.5) * 2;
  }

  curtain.addEventListener("pointermove", e => handlePointer(e.clientX, e.clientY), { passive: true });
  curtain.addEventListener("pointerleave", () => { targetTiltX = 0; targetTiltY = 0; }, { passive: true });
  enterBtn?.addEventListener("click", () => dismissIntro());
  skipBtn?.addEventListener("click", () => dismissIntro());
  document.addEventListener("keydown", e => {
    if (!dismissed && (e.key === "Escape" || (e.key === "Enter" && (document.activeElement === curtain || document.activeElement === document.body)))) {
      dismissIntro();
    }
  });
  window.addEventListener("resize", () => {
    if (!dismissed) resizeCanvas();
  }, { passive: true });

  // Swipe up anywhere on mobile splash dismisses naturally
  let touchStartY = 0;
  curtain.addEventListener("touchstart", e => {
    touchStartY = e.touches?.[0]?.clientY || 0;
  }, { passive: true });
  curtain.addEventListener("touchend", e => {
    const endY = e.changedTouches?.[0]?.clientY || 0;
    if (touchStartY && touchStartY - endY > 56) dismissIntro();
  }, { passive: true });

  // Allow instant replay from navigation/sidebar button
  replayBtns.forEach(btn => {
    btn.addEventListener("click", () => {
      openIntro();
    });
  });

  // Expose lightweight hook so app.js can personalize welcome name after auth loads
  window.WapasMilaIntro = { open: openIntro, dismiss: dismissIntro, setName: updateGreeting };

  if (shouldSkipOnArrival()) {
    dismissIntro(true);
  } else {
    openIntro();
  }
})();
