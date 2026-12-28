// 100% FREE, Zero-API-Key Client-Side Product Photo Enhancer & Smart Label Helper
// - Compresses photos to save mobile data
// - Gently whitens outer/background pixels while keeping the product & packet text intact
// - Enhances brightness, contrast & text sharpness via a mild unsharp kernel
// - Suggests product name & category using fast keyword matching + optional lazy OCR

const CATEGORY_KEYWORDS = [
  { cat: "Grocery & General", words: ["cheeni", "sugar", "atta", "flour", "rice", "chawal", "oil", "ghee", "dal", "daal", "masala", "salt", "namak", "tea", "chai", "tapal", "lipton", "milk", "doodh", "olpers", "nestle", "biscuit", "surf", "soap", "sabun", "detergent", "shampoo", "toothpaste", "colgate", "pasta", "macaroni", "noodles", "maggi", "honey", "shahad", "spices", "jam", "ketchup", "sauce", "juice", "water", "paani", "drink", "soda", "cola", "pepsi", "sprite", "coffee", "butter", "cheese", "bread", "roti", "rusk", "1kg", "5kg", "500g", "250g", "1l", "litre", "liter", "gram", "pack"] },
  { cat: "Mobile & Electronics", words: ["mobile", "phone", "samsung", "iphone", "infinix", "tecno", "oppo", "vivo", "xiaomi", "redmi", "charger", "cable", "earbuds", "airpods", "handsfree", "headphone", "powerbank", "battery", "usb", "speaker", "watch", "smartwatch", "cover", "glass", "protector", "led", "bulb", "fan", "iron", "adapter", "bluetooth"] },
  { cat: "Clothing & Fashion", words: ["shirt", "tshirt", "t-shirt", "kurta", "shalwar", "kameez", "suit", "lawn", "cotton", "dress", "frock", "abaya", "dupatta", "shawl", "jeans", "pant", "trouser", "jacket", "hoodie", "shoes", "joota", "chappal", "sandal", "heel", "bag", "purse", "cap", "scarf", "saree", "lehenga"] },
  { cat: "Food & Bakery", words: ["cake", "pastry", "burger", "pizza", "biryani", "pulao", "tikka", "kebab", "samosa", "pakora", "sweet", "mithai", "barfi", "gulab", "jalebi", "cookie", "donut", "brownie", "sandwich", "shawarma", "roll", "fries", "bread", "bun"] },
  { cat: "Pharmacy & Health", words: ["tablet", "syrup", "capsule", "medicine", "dawai", "cream", "ointment", "drops", "vitamin", "panadol", "brufen", "calpol", "bandage", "mask", "sanitizer", "thermometer", "glucometer", "bp", "relief", "balm", "cough", "fever", "mg", "ml"] },
  { cat: "Beauty & Salon", words: ["lipstick", "foundation", "mascara", "eyeliner", "perfume", "attar", "body", "lotion", "facewash", "face wash", "serum", "moisturizer", "sunblock", "whitening", "mehndi", "henna", "nail", "hair", "gel", "wax", "powder", "compact", "makeup", "scrub", "toner"] },
  { cat: "Home & Hardware", words: ["paint", "brush", "drill", "hammer", "wrench", "pipe", "tap", "switch", "socket", "wire", "lock", "tala", "bucket", "mug", "plate", "cup", "glass", "jug", "pot", "pan", "cooker", "kettle", "pillow", "bedsheet", "curtain", "towel", "mat", "chair", "table"] },
  { cat: "Bikes & Auto", words: ["bike", "honda", "cg125", "cd70", "yamaha", "tyre", "tire", "tube", "chain", "brake", "clutch", "spark", "plug", "helmet", "mirror", "seat", "bumper", "filter", "mobil", "engine"] },
  { cat: "Books & Stationery", words: ["book", "kitab", "notebook", "copy", "register", "pen", "pencil", "marker", "eraser", "sharpener", "ruler", "scale", "diary", "paper", "stapler", "tape", "glue", "geometry"] },
  { cat: "Agriculture & Livestock", words: ["seed", "beej", "fertilizer", "khad", "urea", "dap", "spray", "pesticide", "feed", "chara", "wheat", "gandum", "cotton", "kapas", "maize", "makai"] }
];

export function guessCategoryFromText(text, fallback = "Grocery & General") {
  const hay = String(text || "").toLowerCase();
  if (!hay.trim()) return fallback;
  let best = fallback;
  let bestHits = 0;
  for (const row of CATEGORY_KEYWORDS) {
    let hits = 0;
    for (const w of row.words) {
      if (hay.includes(w)) hits++;
    }
    if (hits > bestHits) {
      bestHits = hits;
      best = row.cat;
    }
  }
  return best;
}

export function cleanProductTitleFromText(rawText, fallbackName = "") {
  const cleanLine = s => String(s || "")
    .replace(/[^\p{L}\p{N}\s.\-/]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

  const lines = String(rawText || "")
    .split(/\r?\n/)
    .map(cleanLine)
    .filter(l => l.length >= 3 && l.length <= 46 && /[a-zA-Z]{2,}/.test(l));

  // Prefer lines with product units (1kg, 500g, 1L, etc.) or short clean words
  if (lines.length) {
    const scored = lines.map(l => {
      let score = 0;
      if (/\d+\s*(kg|g|gm|ml|l|ltr|litre|pcs|pack|mg)\b/i.test(l)) score += 6;
      if (l.split(" ").length <= 4) score += 3;
      if (/^[A-Z]/.test(l)) score += 1;
      if (/^(the|and|for|with|made|net|exp|mfg|mrp|rs|pkr|www|http)/i.test(l)) score -= 6;
      return { l, score };
    }).sort((a, b) => b.score - a.score);
    const pick = scored[0]?.l || "";
    if (pick && scored[0].score >= 0) return pick.slice(0, 80);
  }

  // Fallback to cleaned filename
  if (fallbackName) {
    const base = String(fallbackName)
      .replace(/\.[^.]+$/, "")
      .replace(/^(img|dsc|photo|pic|wa|screenshot|image)[\s_-]*\d*[\s_-]*/i, "")
      .replace(/[_-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (base.length >= 3 && /[a-zA-Z]{2,}/.test(base)) {
      return base.replace(/\b\w/g, c => c.toUpperCase()).slice(0, 80);
    }
  }
  return "";
}

function loadImageFromBlob(source) {
  return new Promise((resolve, reject) => {
    const url = typeof source === "string" ? source : URL.createObjectURL(source);
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (typeof source !== "string") URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      if (typeof source !== "string") URL.revokeObjectURL(url);
      reject(new Error("Photo load nahi ho saki."));
    };
    img.src = url;
  });
}

function sampleBorderColor(data, w, h) {
  const step = Math.max(2, Math.floor(Math.min(w, h) / 28));
  let sr = 0, sg = 0, sb = 0, cnt = 0;
  const add = (x, y) => {
    const i = (y * w + x) * 4;
    sr += data[i]; sg += data[i + 1]; sb += data[i + 2]; cnt++;
  };
  for (let x = 0; x < w; x += step) {
    add(x, Math.min(h - 1, 2));
    add(x, Math.max(0, h - 3));
  }
  for (let y = 0; y < h; y += step) {
    add(Math.min(w - 1, 2), y);
    add(Math.max(0, w - 3), y);
  }
  return cnt ? [sr / cnt, sg / cnt, sb / cnt] : [220, 220, 220];
}

function clampByte(v) {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

/**
 * Compresses original image & creates an enhanced white-background studio version
 * completely free in the browser (no API key, preserves product & packet text).
 */
export async function processProductPhoto(fileOrBlob, { maxSide = 920, onProgress = null } = {}) {
  if (onProgress) onProgress(15, "Photo choti ho rahi hai...");
  const img = await loadImageFromBlob(fileOrBlob);
  const iw = img.naturalWidth || img.width || 1;
  const ih = img.naturalHeight || img.height || 1;
  const scale = Math.min(1, maxSide / Math.max(iw, ih));
  const w = Math.max(1, Math.round(iw * scale));
  const h = Math.max(1, Math.round(ih * scale));

  // Original compressed canvas
  const origCanvas = document.createElement("canvas");
  origCanvas.width = w;
  origCanvas.height = h;
  const oCtx = origCanvas.getContext("2d", { willReadFrequently: true });
  oCtx.drawImage(img, 0, 0, w, h);
  const originalDataUrl = origCanvas.toDataURL("image/jpeg", 0.72);

  if (onProgress) onProgress(42, "AI roshni aur safai tez kar raha hai...");
  await new Promise(r => setTimeout(r, 10));

  // Work on a copy for studio brightening & soft border-aware whitening
  const srcImg = oCtx.getImageData(0, 0, w, h);
  const src = srcImg.data;
  const [br, bg, bb] = sampleBorderColor(src, w, h);

  // Measure average brightness for gentle auto-exposure
  let sumLum = 0, lumCnt = 0;
  for (let i = 0; i < src.length; i += 64) {
    sumLum += src[i] * 0.299 + src[i + 1] * 0.587 + src[i + 2] * 0.114;
    lumCnt++;
  }
  const avgLum = lumCnt ? sumLum / lumCnt : 128;
  const gamma = avgLum < 105 ? 0.78 : avgLum < 130 ? 0.86 : 0.94;
  const contrast = 1.12;
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) {
    let n = Math.pow(v / 255, gamma);
    n = (n - 0.5) * contrast + 0.5;
    lut[v] = clampByte(n * 255);
  }

  // Soft edge-connected flood fill mask for background (stops cleanly at product edges!)
  const total = w * h;
  const isBg = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0, tail = 0;
  const distSq = (r, g, b) => {
    const dr = r - br, dg = g - bg, db = b - bb;
    return dr * dr + dg * dg + db * db;
  };
  const BG_THRESH_SQ = 46 * 46; // gentle threshold so product & packet text are NEVER erased

  const seed = (x, y) => {
    const idx = y * w + x;
    if (isBg[idx]) return;
    const p = idx * 4;
    if (distSq(src[p], src[p + 1], src[p + 2]) <= BG_THRESH_SQ) {
      isBg[idx] = 1;
      queue[tail++] = idx;
    }
  };
  for (let x = 0; x < w; x += 2) { seed(x, 0); seed(x, h - 1); }
  for (let y = 0; y < h; y += 2) { seed(0, y); seed(w - 1, y); }

  // Limit flood fill steps so even huge photos finish instantaneously on budget phones
  const MAX_VISITS = Math.min(total, 260000);
  let visits = 0;
  while (head < tail && visits < MAX_VISITS) {
    const idx = queue[head++];
    visits++;
    const x = idx % w;
    const y = (idx / w) | 0;
    const neighbors = [
      x > 0 ? idx - 1 : -1,
      x < w - 1 ? idx + 1 : -1,
      y > 0 ? idx - w : -1,
      y < h - 1 ? idx + w : -1
    ];
    for (let k = 0; k < 4; k++) {
      const nIdx = neighbors[k];
      if (nIdx < 0 || isBg[nIdx]) continue;
      const p = nIdx * 4;
      if (distSq(src[p], src[p + 1], src[p + 2]) <= BG_THRESH_SQ) {
        isBg[nIdx] = 1;
        queue[tail++] = nIdx;
      }
    }
  }

  // Only apply whiteout if background mask looks sane (5% to 82% of image)
  const bgRatio = tail / total;
  const applyBgWhite = bgRatio >= 0.05 && bgRatio <= 0.82;

  const outCanvas = document.createElement("canvas");
  outCanvas.width = w;
  outCanvas.height = h;
  const outCtx = outCanvas.getContext("2d");
  const outImg = outCtx.createImageData(w, h);
  const out = outImg.data;

  for (let i = 0; i < total; i++) {
    const p = i * 4;
    if (applyBgWhite && isBg[i]) {
      // Smooth clean studio white background
      out[p] = 252;
      out[p + 1] = 253;
      out[p + 2] = 252;
      out[p + 3] = 255;
    } else {
      out[p] = lut[src[p]];
      out[p + 1] = lut[src[p + 1]];
      out[p + 2] = lut[src[p + 2]];
      out[p + 3] = 255;
    }
  }

  // Mild 3x3 unsharp clarity pass on non-background pixels to make packet text extra sharp
  const sharp = new Uint8ClampedArray(out.length);
  sharp.set(out);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const idx = row + x;
      if (applyBgWhite && isBg[idx]) continue;
      const p = idx * 4;
      const u = (idx - w) * 4, d = (idx + w) * 4, l = (idx - 1) * 4, r = (idx + 1) * 4;
      for (let c = 0; c < 3; c++) {
        const edge = out[p + c] * 5 - out[u + c] - out[d + c] - out[l + c] - out[r + c];
        sharp[p + c] = clampByte(out[p + c] * 0.72 + edge * 0.28);
      }
    }
  }
  outImg.data.set(sharp);
  outCtx.putImageData(outImg, 0, 0);

  if (onProgress) onProgress(72, "Background safed ho gaya — naam parh raha hai...");
  const cleanedDataUrl = outCanvas.toDataURL("image/jpeg", 0.8);
  return { originalDataUrl, cleanedDataUrl, width: w, height: h, bgWhitened: applyBgWhite };
}

let tesseractLoader = null;
function loadTesseractLazy() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  if (tesseractLoader) return tesseractLoader;
  tesseractLoader = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";
    script.async = true;
    script.crossOrigin = "anonymous";
    const timer = setTimeout(() => reject(new Error("OCR timeout")), 5500);
    script.onload = () => {
      clearTimeout(timer);
      if (window.Tesseract) resolve(window.Tesseract);
      else reject(new Error("OCR unavailable"));
    };
    script.onerror = () => {
      clearTimeout(timer);
      reject(new Error("OCR load failed"));
    };
    document.head.appendChild(script);
  });
  return tesseractLoader;
}

/**
 * Free, zero-API-key product name & category reader with strict timeout
 * so slow networks never stall the shopkeeper.
 */
export async function detectProductDetails(imageDataUrl, fileName = "", fallbackCategory = "Grocery & General") {
  let detectedText = "";
  try {
    const Tesseract = await loadTesseractLazy();
    const res = await Promise.race([
      Tesseract.recognize(imageDataUrl, "eng", { logger: () => {} }),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 6500))
    ]);
    detectedText = String(res?.data?.text || "");
  } catch {
    detectedText = "";
  }
  const title = cleanProductTitleFromText(detectedText, fileName);
  const category = guessCategoryFromText(`${detectedText} ${title} ${fileName}`, fallbackCategory);
  return { title, category, ocrMatched: Boolean(detectedText.trim()) };
}
