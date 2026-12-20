// Wapas Mila — 100% Free Client-Side Item Visual Generator (No APIs, No External Calls)
// Generates a privacy-safe, color-accurate, studio-styled illustrative visual from a user's script.

const CATEGORIES = [
  "Mobile", "Wallet", "ID Card", "Keys", "Bag",
  "Laptop", "Watch", "Jewellery", "Documents", "Pets",
  "Animals & Livestock", "Vehicles", "Machinery & Tools",
  "Electronics", "Stolen / Theft", "Clothing & Shoes",
  "Home & Furniture", "Other"
];

const COLOR_PALETTES = [
  { name: "Black", hex: "#1F2937", dark: "#111827", light: "#4B5563", accent: "#9CA3AF", keywords: ["black", "kala", "kale", "kaala", "kali", "siyaah", "matte black", "charcoal"] },
  { name: "Brown", hex: "#7C4A2D", dark: "#4A2B18", light: "#A46B49", accent: "#D6A884", keywords: ["brown", "bhura", "bhoora", "leather", "chamra", "chamray", "tan", "camel", "coffee", "chocolate"] },
  { name: "Blue", hex: "#1D4ED8", dark: "#1E3A8A", light: "#60A5FA", accent: "#BFDBFE", keywords: ["blue", "neela", "neeli", "navy", "sky", "royal blue", "cobalt", "denim"] },
  { name: "Red", hex: "#B91C1C", dark: "#7F1D1D", light: "#EF4444", accent: "#FCA5A5", keywords: ["red", "laal", "lal", "maroon", "crimson", "burgundy", "surkh"] },
  { name: "Green", hex: "#15803D", dark: "#14532D", light: "#22C55E", accent: "#BBF7D0", keywords: ["green", "sabz", "hara", "hari", "emerald", "olive", "mint"] },
  { name: "Silver", hex: "#94A3B8", dark: "#475569", light: "#CBD5E1", accent: "#F1F5F9", keywords: ["silver", "grey", "gray", "slati", "metallic", "steel", "titanium", "space grey", "chrome"] },
  { name: "Gold", hex: "#C8962E", dark: "#855E12", light: "#EAB308", accent: "#FEF08A", keywords: ["gold", "golden", "sunehri", "sona", "brass", "peetal", "champagne"] },
  { name: "White", hex: "#E5E7EB", dark: "#9CA3AF", light: "#FFFFFF", accent: "#F9FAFB", keywords: ["white", "safed", "off-white", "cream", "ivory", "pearl"] },
  { name: "Pink", hex: "#DB2777", dark: "#9D174D", light: "#F472B6", accent: "#FBCFE8", keywords: ["pink", "gulabi", "rose", "peach"] },
  { name: "Purple", hex: "#7E22CE", dark: "#581C87", light: "#A855F7", accent: "#E9D5FF", keywords: ["purple", "jamni", "violet", "lavender"] },
  { name: "Orange", hex: "#EA580C", dark: "#9A3412", light: "#FB923C", accent: "#FED7AA", keywords: ["orange", "narangi", "amber", "copper"] },
  { name: "Yellow", hex: "#CA8A04", dark: "#854D0E", light: "#FACC15", accent: "#FEF9C3", keywords: ["yellow", "peela", "peeli", "zard", "mustard"] }
];

const BRAND_HINTS = [
  "Samsung", "Apple", "iPhone", "Xiaomi", "Redmi", "Oppo", "Vivo", "Infinix", "Tecno", "Realme", "OnePlus", "Huawei", "Nokia",
  "Honda", "Toyota", "Suzuki", "Kia", "Hyundai", "Yamaha",
  "Dell", "HP", "Lenovo", "Asus", "Acer", "MacBook",
  "Casio", "Seiko", "Tissot", "Rolex", "Rado", "Fossil", "Citizen",
  "Jafferjees", "Gucci", "Nike", "Adidas", "Samsonite", "American Tourister"
];

const CATEGORY_PATTERNS = [
  { category: "Mobile", pattern: /\b(phone|mobile|smartphone|iphone|samsung|android|xiaomi|redmi|oppo|vivo|infinix|tecno|realme|oneplus|cellphone|sim)\b/i },
  { category: "Wallet", pattern: /\b(wallet|batwa|purse|cardholder|card holder|bifold|money clip)\b/i },
  { category: "ID Card", pattern: /\b(id card|cnic|shanakhti|student card|university card|employee card|driving licen[cs]e|metro card|atm card|debit card|credit card)\b/i },
  { category: "Keys", pattern: /\b(key|keys|chabi|chaabi|chabiyan|keyring|keychain|remote key|fob|bike key|car key|ghar ki chabi)\b/i },
  { category: "Bag", pattern: /\b(bag|backpack|school bag|laptop bag|handbag|tote|duffel|luggage|suitcase|pouch|basta|satchel)\b/i },
  { category: "Laptop", pattern: /\b(laptop|macbook|notebook pc|chromebook|thinkpad|ultrabook|tablet|ipad)\b/i },
  { category: "Watch", pattern: /\b(watch|ghari|wristwatch|smartwatch|smart watch|rolex|casio|apple watch)\b/i },
  { category: "Jewellery", pattern: /\b(ring|angoothi|necklace|haar|bracelet|bangle|choori|earring|jhumka|gold chain|locket|jewel|jewelry|jewellery)\b/i },
  { category: "Documents", pattern: /\b(document|documents|kagaz|kaghaz|passport|file|folder|degree|certificate|transcript|diploma|envelope|checkbook|chequebook|registry)\b/i },
  { category: "Pets", pattern: /\b(cat|kitten|billi|dog|puppy|kutta|parrot|tota|bird|pet|rabbit|khargosh|persian)\b/i },
  { category: "Animals & Livestock", pattern: /\b(cow|gaaye|gaye|buffalo|bhains|goat|bakri|bakra|sheep|bher|horse|ghora|camel|oont|bull|calf|livestock|janwar|maweshi|animal)\b/i },
  { category: "Vehicles", pattern: /\b(bike|motorcycle|motorbike|cd\s*70|honda\s*125|car|gari|gaari|rickshaw|van|truck|tractor|cycle|bicycle|scooter|loader)\b/i },
  { category: "Machinery & Tools", pattern: /\b(machinery|machine|generator|motor|water\s*pump|pump|tubewell|drill|welding|thresher|inverter|ups|solar|compressor|engine|tools)\b/i },
  { category: "Electronics", pattern: /\b(tv|led|fridge|freezer|ac|camera|speaker|power\s*bank|earbuds|router|battery|electronics|fan|oven)\b/i },
  { category: "Stolen / Theft", pattern: /\b(stolen|theft|chori|snatched|chheen|loot|robbery|daketi)\b/i },
  { category: "Clothing & Shoes", pattern: /\b(clothes|kapre|kapray|shirt|jacket|shoes|jootay|scarf|shawl|glasses|ainak)\b/i },
  { category: "Home & Furniture", pattern: /\b(furniture|chair|table|sofa|bed|cylinder|bartan|carpet|cooler|heater)\b/i }
];

export function redactSensitiveText(input) {
  let out = String(input || "").replace(/\s+/g, " ").trim();
  if (!out) return "";
  // Mask Pakistani phone numbers, international phone numbers, CNICs, emails, and URLs
  out = out.replace(/https?:\/\/\S+|www\.\S+/gi, "[link hidden]");
  out = out.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email hidden]");
  out = out.replace(/\b\d{5}[-\s]?\d{7}[-\s]?\d\b/g, "[ID hidden]");
  out = out.replace(/(?:\+?92|0092|0)?[\s.-]*3\d{2}[\s.-]*\d{3}[\s.-]*\d{4}\b/g, "[phone hidden]");
  out = out.replace(/\b\d{9,15}\b/g, "[number hidden]");
  return out.replace(/\s+/g, " ").trim();
}

export function detectVisualColors(text, fallbackColor = "") {
  const combined = `${fallbackColor || ""} ${text || ""}`.toLowerCase();
  const matched = [];
  for (const palette of COLOR_PALETTES) {
    if (palette.keywords.some(kw => new RegExp(`\\b${kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(combined))) {
      matched.push(palette);
    }
  }
  if (!matched.length) {
    return {
      primary: { name: "Emerald Slate", hex: "#334155", dark: "#1E293B", light: "#64748B", accent: "#CBD5E1" },
      secondary: null
    };
  }
  return { primary: matched[0], secondary: matched[1] || null };
}

export function inferVisualCategory(scriptText, selectedCategory = "") {
  const text = String(scriptText || "");
  for (const entry of CATEGORY_PATTERNS) {
    if (entry.pattern.test(text)) return entry.category;
  }
  return CATEGORIES.includes(selectedCategory) ? selectedCategory : "Other";
}

export function parseVisualScript({
  script = "",
  title = "",
  description = "",
  postType = "LOST",
  category = "",
  brand = "",
  color = "",
  cityName = "",
  approximateLocation = ""
} = {}) {
  const cleanScript = redactSensitiveText(script);
  const cleanTitle = redactSensitiveText(title);
  const cleanDesc = redactSensitiveText(description);
  const merged = [cleanScript, cleanTitle, cleanDesc, brand, color].filter(Boolean).join(" ");

  const resolvedCategory = inferVisualCategory(cleanScript || cleanTitle, category);
  const { primary, secondary } = detectVisualColors(merged, color);

  let detectedBrand = redactSensitiveText(brand).slice(0, 32);
  if (!detectedBrand) {
    for (const candidate of BRAND_HINTS) {
      if (new RegExp(`\\b${candidate}\\b`, "i").test(merged)) {
        detectedBrand = candidate;
        break;
      }
    }
  }

  const normalizedType = postType === "FOUND" ? "FOUND" : postType === "STOLEN" ? "STOLEN" : "LOST";
  const displayHeadline = cleanTitle || cleanScript.slice(0, 72) || `${resolvedCategory} Item`;
  const displayNotes = (cleanScript || cleanDesc).slice(0, 125);
  const displayLocation = [redactSensitiveText(approximateLocation), redactSensitiveText(cityName)]
    .filter(Boolean)
    .join(", ")
    .slice(0, 58);

  return {
    postType: normalizedType,
    category: resolvedCategory,
    headline: displayHeadline.slice(0, 72),
    notes: displayNotes,
    brand: detectedBrand,
    colorLabel: redactSensitiveText(color).slice(0, 28) || (secondary ? `${primary.name} / ${secondary.name}` : primary.name),
    primaryColor: primary,
    secondaryColor: secondary,
    locationLabel: displayLocation || "Pakistan"
  };
}

function roundRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function wrapLines(ctx, text, maxWidth, maxLines = 2) {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = word;
      if (lines.length >= maxLines) break;
    } else {
      line = test;
    }
  }
  if (line && lines.length < maxLines) lines.push(line);
  if (lines.length === maxLines && words.length > lines.join(" ").split(/\s+/).length) {
    lines[maxLines - 1] = lines[maxLines - 1].replace(/\s*\S*$/, "") + "...";
  }
  return lines;
}

function drawItemIllustration(ctx, cx, cy, category, primary, secondary, notesLower) {
  ctx.save();
  ctx.translate(cx, cy);

  // Soft studio pedestal shadow
  const shadowGrad = ctx.createRadialGradient(0, 155, 10, 0, 155, 175);
  shadowGrad.addColorStop(0, "rgba(15, 23, 42, 0.22)");
  shadowGrad.addColorStop(1, "rgba(15, 23, 42, 0)");
  ctx.fillStyle = shadowGrad;
  ctx.beginPath();
  ctx.ellipse(0, 155, 170, 26, 0, 0, Math.PI * 2);
  ctx.fill();

  const bodyGrad = ctx.createLinearGradient(-120, -140, 130, 140);
  bodyGrad.addColorStop(0, primary.light);
  bodyGrad.addColorStop(0.5, primary.hex);
  bodyGrad.addColorStop(1, primary.dark);

  const trimColor = secondary ? secondary.hex : primary.accent;

  switch (category) {
    case "Mobile": {
      // Phone chassis
      roundRectPath(ctx, -84, -155, 168, 300, 26);
      ctx.fillStyle = bodyGrad;
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = primary.dark;
      ctx.stroke();

      // Screen bezel & OLED wallpaper
      roundRectPath(ctx, -72, -142, 144, 274, 18);
      const scr = ctx.createLinearGradient(-72, -142, 72, 132);
      scr.addColorStop(0, "#0F172A");
      scr.addColorStop(0.55, "#1E293B");
      scr.addColorStop(1, "#064E3B");
      ctx.fillStyle = scr;
      ctx.fill();

      // Camera island / dynamic notch
      roundRectPath(ctx, -26, -132, 52, 14, 7);
      ctx.fillStyle = "#020617";
      ctx.fill();

      // Screen time + lock icon visual
      ctx.fillStyle = "rgba(255,255,255,0.88)";
      ctx.font = "700 32px 'Plus Jakarta Sans', system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("12:30", 0, -56);
      ctx.fillStyle = "rgba(255,255,255,0.45)";
      roundRectPath(ctx, -46, -24, 92, 34, 10);
      ctx.fillStyle = "rgba(255,255,255,0.12)";
      ctx.fill();
      ctx.fillStyle = "#A7F3D0";
      ctx.font = "600 12px 'DM Sans', system-ui, sans-serif";
      ctx.fillText("PROTECTED DEVICE", 0, -3);

      // Optional cracked glass visual if script mentions crack/broken
      if (/crack|broken|toot|shatter|scratch/i.test(notesLower)) {
        ctx.strokeStyle = "rgba(255,255,255,0.55)";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(48, -110); ctx.lineTo(18, -74); ctx.lineTo(34, -46); ctx.lineTo(-4, -18);
        ctx.moveTo(18, -74); ctx.lineTo(-15, -88);
        ctx.stroke();
      }
      // Subtle silicone case edge highlight
      ctx.strokeStyle = trimColor;
      ctx.lineWidth = 2.5;
      roundRectPath(ctx, -84, -155, 168, 300, 26);
      ctx.stroke();
      break;
    }

    case "Wallet": {
      // Back flap & card peek
      roundRectPath(ctx, -152, -98, 290, 185, 22);
      ctx.fillStyle = primary.dark;
      ctx.fill();

      // Card peeking out
      roundRectPath(ctx, -110, -124, 92, 56, 8);
      ctx.fillStyle = secondary ? secondary.hex : "#15803D";
      ctx.fill();
      roundRectPath(ctx, 18, -118, 92, 52, 8);
      ctx.fillStyle = "#E2E8F0";
      ctx.fill();

      // Main bifold body
      roundRectPath(ctx, -145, -82, 290, 182, 22);
      ctx.fillStyle = bodyGrad;
      ctx.fill();

      // Leather stitching border
      ctx.save();
      ctx.setLineDash([7, 6]);
      ctx.lineWidth = 2;
      ctx.strokeStyle = primary.accent;
      roundRectPath(ctx, -133, -70, 266, 158, 16);
      ctx.stroke();
      ctx.restore();

      // Clasp strap
      roundRectPath(ctx, 84, -14, 72, 46, 12);
      ctx.fillStyle = primary.dark;
      ctx.fill();
      ctx.fillStyle = "#EAB308";
      ctx.beginPath();
      ctx.arc(106, 9, 8, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case "Keys": {
      // Metallic keychain ring
      ctx.lineWidth = 10;
      ctx.strokeStyle = "#CBD5E1";
      ctx.beginPath();
      ctx.arc(-40, -68, 36, 0, Math.PI * 2);
      ctx.stroke();
      ctx.lineWidth = 3;
      ctx.strokeStyle = "#64748B";
      ctx.beginPath();
      ctx.arc(-40, -68, 36, 0, Math.PI * 2);
      ctx.stroke();

      // Leather / colored key fob
      ctx.save();
      ctx.translate(-78, -28);
      ctx.rotate(-0.32);
      roundRectPath(ctx, -28, 0, 56, 118, 18);
      ctx.fillStyle = bodyGrad;
      ctx.fill();
      ctx.strokeStyle = trimColor;
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.fillStyle = "#F8FAFC";
      ctx.beginPath();
      ctx.arc(0, 18, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Key 1 (car/bike key)
      ctx.save();
      ctx.translate(-14, -44);
      ctx.rotate(0.45);
      roundRectPath(ctx, -24, -16, 48, 54, 14);
      ctx.fillStyle = "#1E293B";
      ctx.fill();
      ctx.fillStyle = "#E2E8F0";
      ctx.fillRect(-7, 36, 14, 108);
      ctx.fillRect(7, 106, 9, 10);
      ctx.fillRect(7, 124, 12, 12);
      ctx.restore();

      // Key 2 (brass house key)
      ctx.save();
      ctx.translate(-30, -34);
      ctx.rotate(-0.08);
      ctx.fillStyle = "#D97706";
      ctx.beginPath();
      ctx.arc(0, 14, 24, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#F8FAFC";
      ctx.beginPath();
      ctx.arc(0, 14, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#D97706";
      ctx.fillRect(-6, 34, 12, 105);
      ctx.fillRect(6, 102, 8, 8);
      ctx.fillRect(6, 118, 11, 10);
      ctx.restore();
      break;
    }

    case "Bag": {
      // Backpack handle
      ctx.lineWidth = 14;
      ctx.strokeStyle = primary.dark;
      ctx.beginPath();
      ctx.arc(0, -118, 36, Math.PI, 0);
      ctx.stroke();

      // Main bag shell
      roundRectPath(ctx, -112, -108, 224, 244, 48);
      ctx.fillStyle = bodyGrad;
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = primary.dark;
      ctx.stroke();

      // Top zipper curve
      ctx.strokeStyle = trimColor;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(-92, -40);
      ctx.quadraticCurveTo(0, -64, 92, -40);
      ctx.stroke();

      // Front pocket
      roundRectPath(ctx, -82, 8, 164, 108, 24);
      ctx.fillStyle = primary.dark;
      ctx.fill();
      ctx.strokeStyle = trimColor;
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // Pocket zipper
      ctx.fillStyle = "#E2E8F0";
      ctx.fillRect(-58, 30, 116, 4);
      roundRectPath(ctx, 42, 26, 12, 18, 3);
      ctx.fill();
      break;
    }

    case "Laptop": {
      // Screen lid
      roundRectPath(ctx, -158, -135, 316, 200, 16);
      ctx.fillStyle = bodyGrad;
      ctx.fill();
      roundRectPath(ctx, -145, -122, 290, 174, 10);
      ctx.fillStyle = "#0F172A";
      ctx.fill();
      // Subtle screen glow
      const glow = ctx.createLinearGradient(-145, -122, 145, 52);
      glow.addColorStop(0, "rgba(21,128,61,0.28)");
      glow.addColorStop(1, "rgba(56,189,248,0.12)");
      ctx.fillStyle = glow;
      ctx.fill();

      // Base deck
      ctx.beginPath();
      ctx.moveTo(-162, 68);
      ctx.lineTo(162, 68);
      ctx.lineTo(188, 122);
      ctx.lineTo(-188, 122);
      ctx.closePath();
      ctx.fillStyle = primary.light;
      ctx.fill();
      ctx.strokeStyle = primary.dark;
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // Trackpad
      roundRectPath(ctx, -42, 92, 84, 22, 5);
      ctx.fillStyle = primary.dark;
      ctx.fill();
      break;
    }

    case "Watch": {
      // Top & bottom straps
      roundRectPath(ctx, -38, -162, 76, 324, 18);
      ctx.fillStyle = bodyGrad;
      ctx.fill();

      // Metallic bezel
      ctx.beginPath();
      ctx.arc(0, 0, 84, 0, Math.PI * 2);
      ctx.fillStyle = secondary ? secondary.hex : "#CBD5E1";
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = "#475569";
      ctx.stroke();

      // Crown
      roundRectPath(ctx, 80, -14, 14, 28, 4);
      ctx.fillStyle = "#94A3B8";
      ctx.fill();

      // Dial face
      ctx.beginPath();
      ctx.arc(0, 0, 68, 0, Math.PI * 2);
      ctx.fillStyle = "#0F172A";
      ctx.fill();

      // Hour markers
      for (let i = 0; i < 12; i++) {
        const ang = (i * Math.PI) / 6;
        ctx.strokeStyle = i % 3 === 0 ? "#FACC15" : "#94A3B8";
        ctx.lineWidth = i % 3 === 0 ? 3 : 1.5;
        ctx.beginPath();
        ctx.moveTo(Math.cos(ang) * 52, Math.sin(ang) * 52);
        ctx.lineTo(Math.cos(ang) * 61, Math.sin(ang) * 61);
        ctx.stroke();
      }
      // Hands
      ctx.strokeStyle = "#FFFFFF";
      ctx.lineWidth = 4;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(0, 0); ctx.lineTo(-24, -26);
      ctx.moveTo(0, 0); ctx.lineTo(36, -12);
      ctx.stroke();
      ctx.fillStyle = "#22C55E";
      ctx.beginPath(); ctx.arc(0, 0, 5, 0, Math.PI * 2); ctx.fill();
      break;
    }

    case "ID Card":
    case "Documents": {
      const isDoc = category === "Documents";
      if (isDoc) {
        // Folder back + document sheet
        roundRectPath(ctx, -140, -118, 280, 232, 16);
        ctx.fillStyle = bodyGrad;
        ctx.fill();
        roundRectPath(ctx, -120, -138, 120, 42, 12);
        ctx.fillStyle = primary.dark;
        ctx.fill();
        roundRectPath(ctx, -112, -96, 224, 186, 10);
        ctx.fillStyle = "#FFFFFF";
        ctx.fill();
        ctx.fillStyle = "#15803D";
        ctx.fillRect(-86, -68, 110, 12);
        ctx.fillStyle = "#CBD5E1";
        for (let row = 0; row < 5; row++) {
          ctx.fillRect(-86, -34 + row * 24, row === 4 ? 120 : 172, 8);
        }
      } else {
        // Privacy-safe ID card mockup
        roundRectPath(ctx, -164, -104, 328, 208, 18);
        ctx.fillStyle = "#FFFFFF";
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.strokeStyle = primary.hex;
        ctx.stroke();
        // Top header bar
        roundRectPath(ctx, -164, -104, 328, 46, 14);
        ctx.fillStyle = bodyGrad;
        ctx.fill();
        // Placeholder photo silhouette
        roundRectPath(ctx, -140, -34, 78, 96, 10);
        ctx.fillStyle = "#E2E8F0";
        ctx.fill();
        ctx.fillStyle = "#94A3B8";
        ctx.beginPath(); ctx.arc(-101, 2, 18, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(-101, 46, 28, Math.PI, 0); ctx.fill();
        // Masked detail bars
        ctx.fillStyle = "#CBD5E1";
        ctx.fillRect(-42, -26, 168, 14);
        ctx.fillRect(-42, 4, 130, 10);
        ctx.fillRect(-42, 30, 148, 10);
        ctx.fillStyle = "#15803D";
        ctx.fillRect(-42, 60, 96, 12);
      }
      break;
    }

    case "Jewellery": {
      // Velvet ring/jewellery display box + gold/silver ring
      roundRectPath(ctx, -110, -35, 220, 145, 24);
      ctx.fillStyle = primary.dark;
      ctx.fill();
      roundRectPath(ctx, -110, -105, 220, 88, 24);
      ctx.fillStyle = bodyGrad;
      ctx.fill();
      // Cushion ring
      ctx.lineWidth = 14;
      ctx.strokeStyle = "#FACC15";
      ctx.beginPath();
      ctx.arc(0, 12, 46, 0, Math.PI * 2);
      ctx.stroke();
      // Gem stone
      ctx.fillStyle = "#38BDF8";
      ctx.beginPath();
      ctx.moveTo(0, -56);
      ctx.lineTo(22, -34);
      ctx.lineTo(0, -18);
      ctx.lineTo(-22, -34);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = "#FFFFFF";
      ctx.lineWidth = 2;
      ctx.stroke();
      break;
    }

    case "Pets": {
      // Friendly pet badge / paw + collar illustration
      ctx.beginPath();
      ctx.arc(0, 10, 118, 0, Math.PI * 2);
      ctx.fillStyle = primary.accent;
      ctx.fill();
      ctx.lineWidth = 5;
      ctx.strokeStyle = primary.hex;
      ctx.stroke();

      // Paw print
      ctx.fillStyle = primary.hex;
      ctx.beginPath();
      ctx.ellipse(0, 32, 42, 34, 0, 0, Math.PI * 2);
      ctx.fill();
      const toes = [[-48, -14, -0.35], [-18, -36, -0.12], [18, -36, 0.12], [48, -14, 0.35]];
      for (const [tx, ty, rot] of toes) {
        ctx.save();
        ctx.translate(tx, ty);
        ctx.rotate(rot);
        ctx.beginPath();
        ctx.ellipse(0, 0, 16, 22, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      break;
    }

    case "Animals & Livestock": {
      // Friendly livestock emblem badge
      ctx.beginPath();
      ctx.arc(0, 6, 118, 0, Math.PI * 2);
      ctx.fillStyle = primary.accent;
      ctx.fill();
      ctx.lineWidth = 6;
      ctx.strokeStyle = primary.hex;
      ctx.stroke();
      ctx.fillStyle = primary.dark;
      ctx.beginPath();
      ctx.ellipse(0, 12, 64, 52, 0, 0, Math.PI * 2);
      ctx.fill();
      // Ears
      ctx.beginPath();
      ctx.ellipse(-66, -18, 28, 13, -0.5, 0, Math.PI * 2);
      ctx.ellipse(66, -18, 28, 13, 0.5, 0, Math.PI * 2);
      ctx.fill();
      // Horns
      ctx.strokeStyle = "#E5E7EB";
      ctx.lineWidth = 10;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(-36, -34);
      ctx.quadraticCurveTo(-56, -70, -28, -82);
      ctx.moveTo(36, -34);
      ctx.quadraticCurveTo(56, -70, 28, -82);
      ctx.stroke();
      // Muzzle
      ctx.fillStyle = "#FDE68A";
      ctx.beginPath();
      ctx.ellipse(0, 34, 34, 22, 0, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    case "Vehicles": {
      // Stylized vehicle silhouette with wheels
      roundRectPath(ctx, -135, -18, 270, 68, 22);
      ctx.fillStyle = bodyGrad;
      ctx.fill();
      ctx.strokeStyle = primary.dark;
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-82, -18);
      ctx.lineTo(-48, -74);
      ctx.lineTo(54, -74);
      ctx.lineTo(92, -18);
      ctx.closePath();
      ctx.fillStyle = primary.light;
      ctx.fill();
      ctx.stroke();
      // Wheels
      [-76, 76].forEach(wx => {
        ctx.beginPath();
        ctx.arc(wx, 52, 34, 0, Math.PI * 2);
        ctx.fillStyle = "#111827";
        ctx.fill();
        ctx.beginPath();
        ctx.arc(wx, 52, 16, 0, Math.PI * 2);
        ctx.fillStyle = "#CBD5E1";
        ctx.fill();
      });
      break;
    }

    case "Machinery & Tools": {
      // Clean industrial gear & tool icon
      ctx.fillStyle = primary.hex;
      ctx.strokeStyle = primary.dark;
      ctx.lineWidth = 4;
      ctx.beginPath();
      for (let i = 0; i < 16; i++) {
        const a = (i * Math.PI) / 8;
        const r = i % 2 === 0 ? 110 : 84;
        const px = Math.cos(a) * r;
        const py = Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, 42, 0, Math.PI * 2);
      ctx.fillStyle = "#FFFFFF";
      ctx.fill();
      ctx.stroke();
      break;
    }

    case "Stolen / Theft": {
      // Alert shield icon
      ctx.beginPath();
      ctx.moveTo(0, -112);
      ctx.lineTo(96, -70);
      ctx.lineTo(84, 30);
      ctx.quadraticCurveTo(60, 88, 0, 118);
      ctx.quadraticCurveTo(-60, 88, -84, 30);
      ctx.lineTo(-96, -70);
      ctx.closePath();
      ctx.fillStyle = "#B91C1C";
      ctx.fill();
      ctx.lineWidth = 6;
      ctx.strokeStyle = "#7F1D1D";
      ctx.stroke();
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(-10, -48, 20, 68);
      ctx.beginPath();
      ctx.arc(0, 48, 12, 0, Math.PI * 2);
      ctx.fill();
      break;
    }

    default: {
      // Clean parcel / personal belonging illustration
      roundRectPath(ctx, -118, -95, 236, 200, 28);
      ctx.fillStyle = bodyGrad;
      ctx.fill();
      ctx.strokeStyle = primary.dark;
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.fillStyle = trimColor;
      ctx.fillRect(-18, -95, 36, 200);
      roundRectPath(ctx, -64, -34, 128, 68, 14);
      ctx.fillStyle = "#FFFFFF";
      ctx.fill();
      ctx.fillStyle = primary.dark;
      ctx.font = "800 18px 'Plus Jakarta Sans', system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("ITEM", 0, 6);
      break;
    }
  }

  ctx.restore();
}

export async function generateItemVisualFile(options = {}) {
  const parsed = parseVisualScript(options);

  const width = 1200;
  const height = 900;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas rendering is unavailable in this browser.");

  // Background gradient
  const isFound = parsed.postType === "FOUND";
  const bg = ctx.createLinearGradient(0, 0, width, height);
  bg.addColorStop(0, isFound ? "#F0FDF4" : "#FFFBEB");
  bg.addColorStop(0.55, "#FFFFFF");
  bg.addColorStop(1, "#F1F5F9");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  // Subtle decorative studio grid dots
  ctx.fillStyle = isFound ? "rgba(21,128,61,0.08)" : "rgba(180,83,9,0.08)";
  for (let gx = 60; gx < width; gx += 48) {
    for (let gy = 60; gy < height; gy += 48) {
      ctx.beginPath();
      ctx.arc(gx, gy, 1.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Outer card frame
  roundRectPath(ctx, 38, 38, width - 76, height - 76, 30);
  ctx.fillStyle = "rgba(255,255,255,0.88)";
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = isFound ? "#BBF7D0" : "#FDE68A";
  ctx.stroke();

  // Top Header: LOST / FOUND badge + illustrative notice
  roundRectPath(ctx, 76, 74, 174, 48, 12);
  ctx.fillStyle = isFound ? "#15803D" : "#B45309";
  ctx.fill();
  ctx.fillStyle = "#FFFFFF";
  ctx.font = "800 22px 'Plus Jakarta Sans', system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(isFound ? "FOUND ITEM" : "LOST ITEM", 163, 106);

  // Category pill
  ctx.font = "700 18px 'DM Sans', system-ui, sans-serif";
  const catLabel = parsed.category.toUpperCase();
  const catWidth = Math.max(120, ctx.measureText(catLabel).width + 36);
  roundRectPath(ctx, 266, 76, catWidth, 44, 12);
  ctx.fillStyle = "#F1F5F9";
  ctx.fill();
  ctx.fillStyle = "#334155";
  ctx.fillText(catLabel, 266 + catWidth / 2, 105);

  // Transparency watermark badge (top right)
  const wmText = "ILLUSTRATIVE VISUAL · GENERATED FROM DESCRIPTION";
  ctx.font = "700 14px 'JetBrains Mono', monospace";
  const wmWidth = ctx.measureText(wmText).width + 30;
  roundRectPath(ctx, width - 76 - wmWidth, 78, wmWidth, 40, 10);
  ctx.fillStyle = "#F8FAFC";
  ctx.fill();
  ctx.strokeStyle = "#CBD5E1";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = "#475569";
  ctx.textAlign = "right";
  ctx.fillText(wmText, width - 91, 103);

  // Center Illustration Studio Stage
  roundRectPath(ctx, 76, 152, width - 152, 418, 24);
  const stageBg = ctx.createRadialGradient(width / 2, 345, 30, width / 2, 345, 390);
  stageBg.addColorStop(0, "#FFFFFF");
  stageBg.addColorStop(1, isFound ? "#ECFDF5" : "#FEF3C7");
  ctx.fillStyle = stageBg;
  ctx.fill();
  ctx.strokeStyle = "#E2E8F0";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  drawItemIllustration(
    ctx,
    width / 2,
    358,
    parsed.category,
    parsed.primaryColor,
    parsed.secondaryColor,
    parsed.notes.toLowerCase()
  );

  // Headline & Description area
  ctx.textAlign = "left";
  ctx.fillStyle = "#0F172A";
  ctx.font = "800 36px 'Plus Jakarta Sans', system-ui, sans-serif";
  const titleLines = wrapLines(ctx, parsed.headline, width - 160, 1);
  ctx.fillText(titleLines[0] || "Lost & Found Item", 78, 632);

  if (parsed.notes && parsed.notes.toLowerCase() !== parsed.headline.toLowerCase()) {
    ctx.fillStyle = "#475569";
    ctx.font = "500 22px 'DM Sans', system-ui, sans-serif";
    const noteLines = wrapLines(ctx, parsed.notes, width - 160, 2);
    noteLines.forEach((line, idx) => ctx.fillText(line, 78, 672 + idx * 30));
  }

  // Attribute chips bottom bar
  const chips = [
    `Color: ${parsed.colorLabel}`,
    parsed.brand ? `Brand: ${parsed.brand}` : "",
    `Area: ${parsed.locationLabel}`
  ].filter(Boolean);

  let chipX = 78;
  const chipY = 762;
  ctx.font = "700 18px 'DM Sans', system-ui, sans-serif";
  for (const label of chips) {
    const w = Math.min(360, ctx.measureText(label).width + 32);
    if (chipX + w > width - 290) break;
    roundRectPath(ctx, chipX, chipY, w, 44, 12);
    ctx.fillStyle = "#F1F5F9";
    ctx.fill();
    ctx.fillStyle = "#1E293B";
    ctx.fillText(label, chipX + 16, chipY + 28);
    chipX += w + 12;
  }

  // Footer brand mark
  ctx.textAlign = "right";
  ctx.fillStyle = "#15803D";
  ctx.font = "800 22px 'Plus Jakarta Sans', system-ui, sans-serif";
  ctx.fillText("Wapas Mila", width - 78, 785);
  ctx.fillStyle = "#64748B";
  ctx.font = "500 14px 'DM Sans', system-ui, sans-serif";
  ctx.fillText("Privacy-Safe Community Visual", width - 78, 808);

  // Export WebP (preferred) or JPEG fallback
  let blob = await new Promise(resolve => canvas.toBlob(resolve, "image/webp", 0.88));
  let ext = "webp";
  if (!blob || blob.type !== "image/webp") {
    blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.9));
    ext = "jpg";
  }
  if (!blob) throw new Error("Could not export generated visual.");

  const safeSlug = parsed.category.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return {
    file: new File([blob], `wapas-mila-visual-${safeSlug}-${Date.now()}.${ext}`, {
      type: blob.type || `image/${ext}`,
      lastModified: Date.now()
    }),
    parsed
  };
}
