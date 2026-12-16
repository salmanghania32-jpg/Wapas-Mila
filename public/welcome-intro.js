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

  const AUTO_MS = 2000;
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
    if (clean) {
      greetingEl.textContent = `Assalam-o-Alaikum, ${clean} · خوش آمدید`;
      greetingEl.hidden = false;
    } else {
      greetingEl.textContent = timeGreeting();
      greetingEl.hidden = true;
    }
  }

  try {
    const cachedName = localStorage.getItem("wm_user_first_name");
    updateGreeting(cachedName);
  } catch {
    updateGreeting("");
  }

  const INTRO_CYCLE_KEY = "wm_intro_cycle_v3";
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

    // Flowing emerald & warm gold aurora waves across the dark backdrop
    const waveOffset = Math.sin(t * 0.7) * 18;
    const ribbonSpecs = [
      { y0: h * 0.78, c1y: h * 0.42, c2y: h * 0.62, y1: h * 0.16, width: Math.max(44, h * 0.11), color: "rgba(52, 211, 153, 0.10)" },
      { y0: h * 0.84, c1y: h * 0.56, c2y: h * 0.28, y1: h * 0.24, width: Math.max(22, h * 0.055), color: "rgba(232, 196, 122, 0.11)" },
      { y0: h * 0.72, c1y: h * 0.68, c2y: h * 0.34, y1: h * 0.20, width: 2.2, color: "rgba(167, 243, 208, 0.22)" },
      { y0: h * 0.81, c1y: h * 0.48, c2y: h * 0.52, y1: h * 0.28, width: 1.4, color: "rgba(246, 229, 184, 0.22)" }
    ];
    ctx.save();
    ctx.lineCap = "round";
    for (const r of ribbonSpecs) {
      ctx.beginPath();
      ctx.moveTo(-w * 0.08, r.y0 + waveOffset * 0.4);
      ctx.bezierCurveTo(w * 0.28, r.c1y - waveOffset, w * 0.68, r.c2y + waveOffset, w * 1.08, r.y1 - waveOffset * 0.5);
      ctx.strokeStyle = r.color;
      ctx.lineWidth = r.width;
      ctx.stroke();
    }
    ctx.restore();

    curTiltX += (targetTiltX - curTiltX) * 0.08;
    curTiltY += (targetTiltY - curTiltY) * 0.08;

    if (medallion && !reducedMotion) {
      const idleX = Math.sin(t * 1.2) * 0.16;
      const idleY = Math.cos(t * 0.95) * 0.12;
      const tiltX = curTiltX + idleX;
      const tiltY = curTiltY + idleY;
      const rx = (-tiltY * 11).toFixed(2);
      const ry = (tiltX * 13).toFixed(2);
      const floatY = (Math.sin(t * 1.8) * 3.5).toFixed(2);
      const mx = Math.max(12, Math.min(88, 36 + tiltX * 24)).toFixed(1);
      const my = Math.max(12, Math.min(88, 28 + tiltY * 20)).toFixed(1);
      medallion.style.setProperty("--mx", `${mx}%`);
      medallion.style.setProperty("--my", `${my}%`);
      medallion.style.transform =
        `perspective(1200px) rotateX(${rx}deg) rotateY(${ry}deg) translate3d(0, ${floatY}px, 20px)`;
    }

    // Two crossed luminous orbital ellipse rings framing the medallion
    const baseR = Math.max(66, medallionR);
    const orbits = [
      { rx: baseR * 1.62, ry: baseR * 0.52, tilt: -0.30 + curTiltY * 0.06, color: "rgba(232, 196, 122, 0.46)", dotColor: "rgba(250, 231, 182, 0.92)", speed: 1.35 },
      { rx: baseR * 1.54, ry: baseR * 0.48, tilt: 0.28 - curTiltY * 0.06, color: "rgba(94, 234, 212, 0.36)", dotColor: "rgba(134, 239, 172, 0.88)", speed: -1.10 }
    ];
    for (const orb of orbits) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(orb.tilt);
      ctx.beginPath();
      ctx.ellipse(0, 0, orb.rx, orb.ry, 0, 0, Math.PI * 2);
      ctx.strokeStyle = orb.color;
      ctx.lineWidth = 1.25;
      ctx.stroke();

      const dotA = t * orb.speed;
      const dx = Math.cos(dotA) * orb.rx;
      const dy = Math.sin(dotA) * orb.ry;
      ctx.beginPath();
      ctx.arc(dx, dy, 2.4, 0, Math.PI * 2);
      ctx.fillStyle = orb.dotColor;
      ctx.fill();
      ctx.restore();
    }

    // Subtle floating golden motes around the emblem stage
    for (let i = 0; i < 14; i++) {
      const angle = i * 0.72 + t * 0.14;
      const dist = baseR * (1.25 + ((i * 37) % 100) / 70);
      const px = cx + Math.cos(angle) * dist * 1.45;
      const py = cy + Math.sin(angle * 1.3) * dist * 0.72;
      const alpha = 0.22 + 0.28 * Math.abs(Math.sin(t * 1.4 + i));
      ctx.beginPath();
      ctx.arc(px, py, (i % 3 === 0 ? 1.8 : 1.15), 0, Math.PI * 2);
      ctx.fillStyle = i % 2 === 0 ? `rgba(246, 229, 184, ${alpha.toFixed(2)})` : `rgba(134, 239, 172, ${alpha.toFixed(2)})`;
      ctx.fill();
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
