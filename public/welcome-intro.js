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

  function shouldSkipOnArrival() {
    const ua = navigator.userAgent || "";
    if (/Googlebot|Google-InspectionTool|Storebot-Google|AdsBot-Google|Bingbot|Slurp|DuckDuckBot|Baiduspider|YandexBot|Applebot/i.test(ua)) {
      return true;
    }
    const params = new URLSearchParams(window.location.search);
    if (params.get("welcome") === "0" || params.get("skipIntro") === "1") return true;
    const hash = window.location.hash || "";
    if (hash && hash.length > 1) return true;
    return false;
  }

  // 3D spatial orbital rings + depth particles rendered via mathematical 3D projection
  const nodes = [];
  const NODE_COUNT = 54;
  for (let i = 0; i < NODE_COUNT; i++) {
    const ring = i < 24 ? 0 : i < 40 ? 1 : 2;
    const angle = (i / (ring === 0 ? 24 : ring === 1 ? 16 : 14)) * Math.PI * 2;
    const radius = ring === 0 ? 185 : ring === 1 ? 240 : 140 + (i % 7) * 34;
    const tilt = ring === 0 ? 0.42 : ring === 1 ? -0.52 : (i % 5 - 2) * 0.3;
    nodes.push({
      ring,
      angle,
      radius,
      tilt,
      size: ring === 2 ? 1.5 + (i % 3) * 0.8 : 1.7 + (i % 2) * 0.7,
      speed: ring === 0 ? 0.34 : ring === 1 ? -0.24 : 0.14 + (i % 3) * 0.04,
      gold: i % 3 !== 0
    });
  }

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
    let cy = h * (w < 640 ? 0.36 : 0.38);
    if (medallion) {
      const cRect = curtain.getBoundingClientRect();
      const mRect = medallion.getBoundingClientRect();
      if (mRect.width > 0 && cRect.width > 0) {
        cx = (mRect.left - cRect.left) + mRect.width * 0.5;
        cy = (mRect.top - cRect.top) + mRect.height * 0.5;
      }
    }
    const scale = Math.max(0.56, Math.min(1.1, Math.min(w, h) / 680));
    const t = now * 0.001;
    const focal = 520;

    // Smooth pointer parallax easing
    curTiltX += (targetTiltX - curTiltX) * 0.08;
    curTiltY += (targetTiltY - curTiltY) * 0.08;

    if (medallion && !reducedMotion) {
      const idleX = Math.sin(t * 1.15) * 0.22;
      const idleY = Math.cos(t * 0.9) * 0.16;
      const tiltX = curTiltX + idleX;
      const tiltY = curTiltY + idleY;
      const rx = (-tiltY * 13).toFixed(2);
      const ry = (tiltX * 15).toFixed(2);
      const floatY = (Math.sin(t * 1.8) * 5).toFixed(2);
      const mx = Math.max(12, Math.min(88, 36 + tiltX * 26)).toFixed(1);
      const my = Math.max(12, Math.min(88, 28 + tiltY * 22)).toFixed(1);
      medallion.style.setProperty("--mx", `${mx}%`);
      medallion.style.setProperty("--my", `${my}%`);
      medallion.style.transform =
        `perspective(1200px) rotateX(${rx}deg) rotateY(${ry}deg) translate3d(0, ${floatY}px, 28px)`;
    }

    // Draw subtle 3D tilted orbital tracks
    const trackConfigs = [
      { r: 178 * scale, rx: 1.05 + curTiltY * 0.16, rz: t * 0.22 + curTiltX * 0.15, color: "rgba(217, 179, 108, 0.24)" },
      { r: 224 * scale, rx: 1.18 - curTiltY * 0.14, rz: -t * 0.16 - curTiltX * 0.12, color: "rgba(74, 222, 128, 0.16)" }
    ];
    for (const tr of trackConfigs) {
      ctx.beginPath();
      const steps = 64;
      for (let s = 0; s <= steps; s++) {
        const a = (s / steps) * Math.PI * 2;
        const x0 = Math.cos(a) * tr.r;
        const y0 = Math.sin(a) * tr.r;
        // rotate around Z then X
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
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    // Draw orbiting 3D starlight / dust particles
    const projected = [];
    for (const n of nodes) {
      const a = n.angle + t * n.speed;
      const r = n.radius * scale;
      const x0 = Math.cos(a) * r;
      const y0 = Math.sin(a) * r * 0.44;
      const z0 = Math.sin(a) * r * 0.88;
      // apply tilt + pointer parallax
      const cosT = Math.cos(n.tilt + curTiltY * 0.22);
      const sinT = Math.sin(n.tilt + curTiltY * 0.22);
      const y1 = y0 * cosT - z0 * sinT;
      const z1 = y0 * sinT + z0 * cosT;
      const x1 = x0 * Math.cos(curTiltX * 0.2) - z1 * Math.sin(curTiltX * 0.2);
      const p = focal / (focal + z1);
      projected.push({
        x: cx + x1 * p,
        y: cy + y1 * p,
        z: z1,
        r: Math.max(0.8, n.size * p * (0.85 + scale * 0.2)),
        alpha: Math.max(0.14, Math.min(0.92, 0.56 - z1 / (r * 2.4))),
        gold: n.gold
      });
    }
    projected.sort((a, b) => b.z - a.z);
    for (const pt of projected) {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, pt.r, 0, Math.PI * 2);
      ctx.fillStyle = pt.gold
        ? `rgba(232, 196, 122, ${pt.alpha.toFixed(3)})`
        : `rgba(110, 231, 183, ${(pt.alpha * 0.85).toFixed(3)})`;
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
        skipBtn.textContent = `Skip · ${secsLeft}s →`;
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
    enterBtn?.focus({ preventScroll: true });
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
    if (!dismissed && (e.key === "Escape" || (e.key === "Enter" && document.activeElement === document.body))) {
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
