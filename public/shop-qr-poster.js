// Print-ready A5/A4 Counter QR Poster & WhatsApp Status Card generator for Wapas Mila shops.
// Pure client-side Canvas + qr-matrix.js (zero external QR APIs or network dependency).
// Automatically uses the shop's own 2–3 product photos first, and falls back to crisp
// category-matched studio photos (Clothes, Shoes, etc.) so every poster looks print-ready.
import { generateQrMatrix } from "./qr-matrix.js";
import {
  detectShopPosterTheme,
  selectPosterShowcaseItems,
  summarizePosterShowcase
} from "./poster-theme-logic.js";

function drawRoundedRect(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function wrapLines(ctx, text, maxWidth, maxLines = 2) {
  const words = String(text || "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const lines = [];
  let current = "";
  for (const word of words) {
    const test = current ? `${current} ${word}` : word;
    if (ctx.measureText(test).width <= maxWidth) {
      current = test;
    } else {
      if (current) lines.push(current);
      current = word;
      if (lines.length === maxLines - 1) break;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  const lastIdx = lines.length - 1;
  if (lastIdx >= 0 && ctx.measureText(lines[lastIdx]).width > maxWidth) {
    let s = lines[lastIdx];
    while (s.length > 3 && ctx.measureText(`${s}…`).width > maxWidth) s = s.slice(0, -1);
    lines[lastIdx] = `${s}…`;
  }
  return lines;
}

function drawCoverImage(ctx, img, x, y, w, h) {
  const imgRatio = img.naturalWidth / Math.max(1, img.naturalHeight);
  const boxRatio = w / Math.max(1, h);
  let sx = 0;
  let sy = 0;
  let sw = img.naturalWidth;
  let sh = img.naturalHeight;
  if (imgRatio > boxRatio) {
    sw = img.naturalHeight * boxRatio;
    sx = (img.naturalWidth - sw) / 2;
  } else {
    sh = img.naturalWidth / boxRatio;
    sy = (img.naturalHeight - sh) / 2;
  }
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

function loadImage(src) {
  return new Promise(resolve => {
    if (!src) return resolve(null);
    const img = new Image();
    if (!/^data:/i.test(src)) {
      img.crossOrigin = "anonymous";
    }
    const timer = setTimeout(() => resolve(null), 2800);
    img.onload = () => {
      clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
    img.src = src;
  });
}

function drawCategoryGlyph(ctx, iconKey, cx, cy, size, strokeColor) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = strokeColor;
  ctx.fillStyle = strokeColor;
  ctx.lineWidth = Math.max(4, size * 0.085);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const r = size * 0.42;

  switch (iconKey) {
    case "phone":
      drawRoundedRect(ctx, -r * 0.62, -r, r * 1.24, r * 2, r * 0.24);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-r * 0.18, r * 0.66);
      ctx.lineTo(r * 0.18, r * 0.66);
      ctx.stroke();
      break;
    case "bolt":
      ctx.beginPath();
      ctx.moveTo(r * 0.14, -r * 0.96);
      ctx.lineTo(-r * 0.56, r * 0.08);
      ctx.lineTo(0, r * 0.08);
      ctx.lineTo(-r * 0.16, r * 0.96);
      ctx.lineTo(r * 0.56, -r * 0.1);
      ctx.lineTo(0, -r * 0.1);
      ctx.closePath();
      ctx.stroke();
      break;
    case "audio":
      ctx.beginPath();
      ctx.arc(0, r * 0.06, r * 0.72, Math.PI, 0, false);
      ctx.stroke();
      drawRoundedRect(ctx, -r * 0.85, r * 0.05, r * 0.36, r * 0.7, r * 0.14);
      ctx.stroke();
      drawRoundedRect(ctx, r * 0.49, r * 0.05, r * 0.36, r * 0.7, r * 0.14);
      ctx.stroke();
      break;
    case "bag":
    case "basket":
      drawRoundedRect(ctx, -r * 0.78, -r * 0.38, r * 1.56, r * 1.28, r * 0.18);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, -r * 0.38, r * 0.42, Math.PI, 0, false);
      ctx.stroke();
      break;
    case "box":
      drawRoundedRect(ctx, -r * 0.78, -r * 0.68, r * 1.56, r * 1.36, r * 0.16);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-r * 0.78, -r * 0.18);
      ctx.lineTo(r * 0.78, -r * 0.18);
      ctx.moveTo(0, -r * 0.68);
      ctx.lineTo(0, -r * 0.18);
      ctx.stroke();
      break;
    case "plus":
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.86, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.42);
      ctx.lineTo(0, r * 0.42);
      ctx.moveTo(-r * 0.42, 0);
      ctx.lineTo(r * 0.42, 0);
      ctx.stroke();
      break;
    case "shield":
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.88);
      ctx.lineTo(r * 0.72, -r * 0.56);
      ctx.lineTo(r * 0.58, r * 0.24);
      ctx.lineTo(0, r * 0.88);
      ctx.lineTo(-r * 0.58, r * 0.24);
      ctx.lineTo(-r * 0.72, -r * 0.56);
      ctx.closePath();
      ctx.stroke();
      break;
    case "heart":
      ctx.beginPath();
      ctx.moveTo(0, r * 0.78);
      ctx.bezierCurveTo(-r * 1.05, r * 0.14, -r * 0.92, -r * 0.82, 0, -r * 0.34);
      ctx.bezierCurveTo(r * 0.92, -r * 0.82, r * 1.05, r * 0.14, 0, r * 0.78);
      ctx.stroke();
      break;
    case "chat":
      drawRoundedRect(ctx, -r * 0.84, -r * 0.68, r * 1.68, r * 1.16, r * 0.26);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-r * 0.3, r * 0.48);
      ctx.lineTo(-r * 0.54, r * 0.86);
      ctx.lineTo(r * 0.12, r * 0.48);
      ctx.stroke();
      break;
    default:
      ctx.beginPath();
      ctx.moveTo(-r * 0.74, 0);
      ctx.lineTo(0, -r * 0.74);
      ctx.lineTo(r * 0.74, -r * 0.74);
      ctx.lineTo(r * 0.74, 0);
      ctx.lineTo(0, r * 0.74);
      ctx.closePath();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(r * 0.3, -r * 0.3, r * 0.12, 0, Math.PI * 2);
      ctx.fill();
      break;
  }
  ctx.restore();
}

function drawWhatsAppPhoneIcon(ctx, cx, cy, r, color) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = color;
  ctx.lineWidth = 4.6;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  // Outer WhatsApp-style speech circle
  ctx.beginPath();
  ctx.arc(0, -1, r * 0.86, 0.25 * Math.PI, 2.02 * Math.PI, false);
  ctx.lineTo(-r * 0.78, r * 0.86);
  ctx.closePath();
  ctx.stroke();
  // Clean phone handset silhouette inside
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(-r * 0.36, -r * 0.3);
  ctx.quadraticCurveTo(-r * 0.42, -r * 0.08, -r * 0.14, r * 0.18);
  ctx.quadraticCurveTo(r * 0.12, r * 0.42, r * 0.34, r * 0.34);
  ctx.lineTo(r * 0.42, r * 0.2);
  ctx.quadraticCurveTo(r * 0.3, r * 0.08, r * 0.18, r * 0.12);
  ctx.lineTo(r * 0.1, r * 0.18);
  ctx.quadraticCurveTo(-r * 0.06, r * 0.06, -r * 0.18, -r * 0.1);
  ctx.lineTo(-r * 0.12, -r * 0.18);
  ctx.quadraticCurveTo(-r * 0.08, -r * 0.3, -r * 0.2, -r * 0.42);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export function buildShopStoreUrl(shopId, origin = "") {
  const cleanId = String(shopId || "").trim();
  const base = origin || (typeof window !== "undefined" ? window.location.origin : "https://wapas-mila.pages.dev");
  return `${base.replace(/\/$/, "")}/shops.html?shop=${encodeURIComponent(cleanId)}`;
}

export function formatDisplayHost(url) {
  try {
    const u = new URL(url);
    return u.host;
  } catch {
    return String(url || "wapas-mila.pages.dev")
      .replace(/^https?:\/\//i, "")
      .split("/")[0] || "wapas-mila.pages.dev";
  }
}

export function canvasToPngBlob(canvas) {
  return new Promise(resolve => {
    try {
      canvas.toBlob(blob => resolve(blob || null), "image/png");
    } catch {
      resolve(null);
    }
  });
}

export async function downloadPosterCanvasPng(canvas, shopName) {
  const fileName = `${slugifyShopFileName(shopName)}-qr-poster.png`;
  const blob = await canvasToPngBlob(canvas);
  if (blob) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return { ok: true, fileName, blob };
  }
  try {
    const dataUrl = canvas.toDataURL("image/png");
    const a = document.createElement("a");
    a.href = dataUrl;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    return { ok: true, fileName, blob: null };
  } catch {
    return { ok: false, fileName, blob: null };
  }
}

export async function renderShopQrPosterCanvas(canvas, shop, options = {}) {
  const W = 1080;
  const H = 1520;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return { storeUrl: "", theme: detectShopPosterTheme(shop), showcaseItems: [], realProductCount: 0, summaryText: "" };

  const storeUrl = options.storeUrl || buildShopStoreUrl(shop?.id, options.origin);
  const hostName = formatDisplayHost(storeUrl);
  const themeOverride = options.themeOverride || "auto";
  const theme = detectShopPosterTheme(shop, themeOverride);
  const products = Array.isArray(options.products) ? options.products : [];
  const preferShopProducts = themeOverride !== "auto"
    ? Boolean(options.preferShopProducts)
    : true;
  const showcaseItems = selectPosterShowcaseItems(shop, products, theme, { preferShopProducts });
  const realProductCount = showcaseItems.filter(i => i.isRealProduct).length;
  const summaryText = summarizePosterShowcase(showcaseItems, theme);

  const shopName = String(shop?.name || "Meri Dukaan").trim();
  const city = String(shop?.city || "Shorkot").trim();
  const rawCategory = shop?.category === "Other" && shop?.customCategory
    ? shop.customCategory
    : (shop?.customCategory || shop?.category || theme.kickerLabel);
  const displayCategory = String(rawCategory || theme.kickerLabel).trim();
  const whatsapp = String(shop?.whatsapp || "").trim();

  // Load WM logo and showcase photos in parallel (fast 2.8s timeout per image)
  const [logoImg, ...itemImages] = await Promise.all([
    loadImage("/assets/icon-96.png?v=2028"),
    ...showcaseItems.map(item => (item.imageUrl ? loadImage(item.imageUrl) : Promise.resolve(null)))
  ]);

  // 1. Warm paper backdrop + crisp print frame
  ctx.fillStyle = theme.pageBg;
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = theme.frameBorder;
  ctx.lineWidth = 3;
  drawRoundedRect(ctx, 22, 22, W - 44, H - 44, 34);
  ctx.stroke();

  // 2. Top Header Band (Website Name + WM Logo)
  const headGrad = ctx.createLinearGradient(44, 42, W - 44, 246);
  headGrad.addColorStop(0, theme.headerStart);
  headGrad.addColorStop(1, theme.headerEnd);
  ctx.fillStyle = headGrad;
  drawRoundedRect(ctx, 44, 42, W - 88, 200, 28);
  ctx.fill();

  ctx.fillStyle = theme.accent;
  drawRoundedRect(ctx, 44, 228, W - 88, 16, 8);
  ctx.fill();

  ctx.fillStyle = "#FFFFFF";
  drawRoundedRect(ctx, 80, 78, 120, 120, 24);
  ctx.fill();
  if (logoImg) {
    ctx.save();
    drawRoundedRect(ctx, 88, 86, 104, 104, 18);
    ctx.clip();
    ctx.drawImage(logoImg, 88, 86, 104, 104);
    ctx.restore();
  } else {
    ctx.fillStyle = theme.headerStart;
    ctx.font = "800 46px 'Plus Jakarta Sans', system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("WM", 140, 138);
  }

  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#FFFFFF";
  ctx.font = "800 48px 'Plus Jakarta Sans', system-ui, sans-serif";
  ctx.fillText("Wapas Mila Bazaar", 228, 132);
  ctx.fillStyle = theme.accentText;
  ctx.font = "600 26px 'DM Sans', system-ui, sans-serif";
  ctx.fillText(wrapLines(ctx, hostName, 560, 1)[0] || hostName, 228, 174);

  ctx.textAlign = "right";
  ctx.fillStyle = "rgba(255,255,255,0.88)";
  ctx.font = "700 20px 'Plus Jakarta Sans', system-ui, sans-serif";
  ctx.fillText("VERIFIED", W - 84, 126);
  ctx.fillStyle = theme.accentText;
  ctx.font = "700 24px 'Plus Jakarta Sans', system-ui, sans-serif";
  ctx.fillText("ONLINE SHOP", W - 84, 158);

  // 3. Hero Shop Name Zone
  ctx.textAlign = "center";
  ctx.fillStyle = theme.muted;
  ctx.font = "700 24px 'DM Sans', system-ui, sans-serif";
  const kickerText = `${city.toUpperCase()}  ·  ${displayCategory.toUpperCase()}`;
  ctx.fillText(wrapLines(ctx, kickerText, W - 140, 1)[0] || kickerText, W / 2, 294);

  ctx.fillStyle = theme.ink;
  let nameFontSize = 68;
  ctx.font = `800 ${nameFontSize}px 'Plus Jakarta Sans', system-ui, sans-serif`;
  let nameLines = wrapLines(ctx, shopName, W - 140, 2);
  if (nameLines.length > 1) {
    nameFontSize = 54;
    ctx.font = `800 ${nameFontSize}px 'Plus Jakarta Sans', system-ui, sans-serif`;
    nameLines = wrapLines(ctx, shopName, W - 140, 2);
  } else if (ctx.measureText(nameLines[0] || "").width > W - 160) {
    nameFontSize = 56;
    ctx.font = `800 ${nameFontSize}px 'Plus Jakarta Sans', system-ui, sans-serif`;
  }

  let cursorY = nameLines.length === 1 ? 368 : 352;
  for (const line of nameLines) {
    ctx.fillText(line, W / 2, cursorY);
    cursorY += nameFontSize + 10;
  }

  ctx.fillStyle = theme.headerEnd;
  ctx.font = "600 26px 'DM Sans', system-ui, sans-serif";
  const tagY = Math.max(418, cursorY - 22);
  ctx.fillText(theme.tagline, W / 2, tagY);

  // 4. Adaptive 2-Card OR 3-Card Product Showcase Strip (Shop's own 2–3 photos!)
  const count = Math.max(1, showcaseItems.length);
  const stripTop = tagY + 34;
  const sidePad = 56;
  const cardGap = count === 2 ? 28 : 22;
  const cardW = (W - sidePad * 2 - cardGap * (count - 1)) / count;
  const cardH = 316;
  const imgH = count === 2 ? 230 : 226;

  showcaseItems.forEach((item, idx) => {
    const cx = sidePad + idx * (cardW + cardGap);
    const cy = stripTop;
    const loadedImg = itemImages[idx];

    ctx.save();
    ctx.shadowColor = "rgba(15, 23, 42, 0.08)";
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 8;
    ctx.fillStyle = theme.cardBg;
    drawRoundedRect(ctx, cx, cy, cardW, cardH, 20);
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = theme.cardBorder;
    ctx.lineWidth = 2;
    drawRoundedRect(ctx, cx, cy, cardW, cardH, 20);
    ctx.stroke();

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(cx + 20, cy + 2);
    ctx.lineTo(cx + cardW - 20, cy + 2);
    ctx.arcTo(cx + cardW - 2, cy + 2, cx + cardW - 2, cy + 20, 18);
    ctx.lineTo(cx + cardW - 2, cy + imgH);
    ctx.lineTo(cx + 2, cy + imgH);
    ctx.lineTo(cx + 2, cy + 20);
    ctx.arcTo(cx + 2, cy + 2, cx + 20, cy + 2, 18);
    ctx.closePath();
    ctx.clip();
    if (loadedImg && loadedImg.naturalWidth > 0) {
      drawCoverImage(ctx, loadedImg, cx + 2, cy + 2, cardW - 4, imgH);
    } else {
      const tileGrad = ctx.createLinearGradient(cx, cy, cx + cardW, cy + imgH);
      tileGrad.addColorStop(0, theme.pageBg);
      tileGrad.addColorStop(1, theme.cardBorder);
      ctx.fillStyle = tileGrad;
      ctx.fillRect(cx + 2, cy + 2, cardW - 4, imgH);
      drawCategoryGlyph(ctx, item.iconKey, cx + cardW / 2, cy + imgH / 2, 108, theme.headerEnd);
    }
    ctx.restore();

    ctx.textAlign = "left";
    ctx.fillStyle = theme.ink;
    ctx.font = count === 2
      ? "700 25px 'Plus Jakarta Sans', system-ui, sans-serif"
      : "700 22px 'Plus Jakarta Sans', system-ui, sans-serif";
    ctx.fillText(wrapLines(ctx, item.title, cardW - 28, 1)[0] || item.title, cx + 16, cy + imgH + 38);

    ctx.fillStyle = item.isRealProduct ? theme.headerEnd : theme.muted;
    ctx.font = item.isRealProduct
      ? `700 ${count === 2 ? 23 : 21}px 'DM Sans', system-ui, sans-serif`
      : "500 18px 'DM Sans', system-ui, sans-serif";
    ctx.fillText(wrapLines(ctx, item.subtitle, cardW - 28, 1)[0] || item.subtitle, cx + 16, cy + imgH + 68);
  });

  // 5. QR Scan Action Band
  const qrBandY = stripTop + cardH + 40;
  const qrCardSize = Math.min(436, H - 224 - qrBandY);
  const qrCardX = 56;

  ctx.save();
  ctx.shadowColor = "rgba(15, 23, 42, 0.12)";
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 10;
  ctx.fillStyle = "#FFFFFF";
  drawRoundedRect(ctx, qrCardX, qrBandY, qrCardSize, qrCardSize, 28);
  ctx.fill();
  ctx.restore();

  ctx.strokeStyle = theme.qrBorder;
  ctx.lineWidth = 6;
  drawRoundedRect(ctx, qrCardX, qrBandY, qrCardSize, qrCardSize, 28);
  ctx.stroke();

  const qr = generateQrMatrix(storeUrl);
  const quietModules = 4;
  const totalModules = qr.size + quietModules * 2;
  const innerSize = qrCardSize - 32;
  const cell = innerSize / totalModules;
  const startX = qrCardX + 16 + quietModules * cell;
  const startY = qrBandY + 16 + quietModules * cell;

  ctx.fillStyle = "#0F172A";
  for (let r = 0; r < qr.size; r++) {
    for (let c = 0; c < qr.size; c++) {
      if (qr.matrix[r][c]) {
        ctx.fillRect(startX + c * cell, startY + r * cell, cell + 0.35, cell + 0.35);
      }
    }
  }

  const rx = qrCardX + qrCardSize + 44;
  const rw = W - 56 - rx;
  ctx.textAlign = "left";
  ctx.fillStyle = theme.headerEnd;
  ctx.font = "800 34px 'Plus Jakarta Sans', system-ui, sans-serif";
  ctx.fillText("Scan & Order Karein", rx, qrBandY + 46);

  ctx.fillStyle = theme.muted;
  ctx.font = "500 22px 'DM Sans', system-ui, sans-serif";
  ctx.fillText("Ghar bethay mobile se dekhein", rx, qrBandY + 80);

  const steps = [
    ["01.", "Phone camera kholein"],
    ["02.", "QR code par rakhein"],
    ["03.", "Direct WhatsApp order"]
  ];
  let sy = qrBandY + 132;
  steps.forEach(([num, label]) => {
    ctx.fillStyle = theme.accent;
    ctx.font = "800 24px 'DM Sans', system-ui, sans-serif";
    ctx.fillText(num, rx, sy);
    ctx.fillStyle = theme.ink;
    ctx.font = "600 24px 'DM Sans', system-ui, sans-serif";
    ctx.fillText(label, rx + 50, sy);
    sy += 44;
  });

  ctx.strokeStyle = theme.frameBorder;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(rx, sy - 10);
  ctx.lineTo(rx + rw, sy - 10);
  ctx.stroke();

  ctx.fillStyle = theme.headerEnd;
  ctx.font = "700 22px 'DM Sans', system-ui, sans-serif";
  ctx.fillText("✓  Cash on Delivery Available", rx, sy + 28);
  ctx.fillText("✓  Original & Verified Quality", rx, sy + 64);

  ctx.fillStyle = theme.muted;
  ctx.font = "600 18px 'DM Sans', system-ui, sans-serif";
  ctx.fillText("Online Dukaan Link:", rx, sy + 110);
  ctx.fillStyle = theme.ink;
  ctx.font = "700 20px 'JetBrains Mono', monospace";
  ctx.fillText(wrapLines(ctx, hostName, rw, 1)[0] || hostName, rx, sy + 138);
  const pathPart = `/shops.html?shop=${encodeURIComponent(String(shop?.id || "").trim())}`;
  ctx.fillStyle = theme.muted;
  ctx.font = "500 16px 'JetBrains Mono', monospace";
  ctx.fillText(wrapLines(ctx, pathPart, rw, 1)[0] || pathPart, rx, sy + 162);

  // 6. Hero Footer Contact Bar (Huge WhatsApp Number + Website Name)
  const footY = H - 196;
  const footH = 152;
  ctx.fillStyle = theme.footerBg;
  drawRoundedRect(ctx, 44, footY, W - 88, footH, 26);
  ctx.fill();

  ctx.fillStyle = theme.accent;
  drawRoundedRect(ctx, 44, footY, W - 88, 8, 4);
  ctx.fill();

  const waDisplay = whatsapp ? whatsapp : "Order Via Wapas Mila";
  ctx.font = "800 50px 'Plus Jakarta Sans', system-ui, sans-serif";
  const waTextW = ctx.measureText(waDisplay).width;
  const iconR = 26;
  const totalWaW = whatsapp ? (iconR * 2 + 18 + waTextW) : waTextW;
  const waCenterY = footY + 74;

  if (whatsapp) {
    drawWhatsAppPhoneIcon(ctx, W / 2 - totalWaW / 2 + iconR, waCenterY - 12, iconR, theme.accentText);
    ctx.textAlign = "left";
    ctx.fillStyle = theme.accentText;
    ctx.fillText(waDisplay, W / 2 - totalWaW / 2 + iconR * 2 + 18, waCenterY + 6);
  } else {
    ctx.textAlign = "center";
    ctx.fillStyle = theme.accentText;
    ctx.fillText(waDisplay, W / 2, waCenterY + 6);
  }

  ctx.textAlign = "center";
  ctx.fillStyle = "rgba(255,255,255,0.88)";
  ctx.font = "600 22px 'DM Sans', system-ui, sans-serif";
  ctx.fillText(`WhatsApp Order  ·  Wapas Mila Bazaar  ·  ${hostName}`, W / 2, footY + 120);

  return { storeUrl, theme, showcaseItems, realProductCount, summaryText };
}

export function slugifyShopFileName(name) {
  return String(name || "shop")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "shop";
}
