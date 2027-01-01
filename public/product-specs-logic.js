// Pure, zero-dependency product specs, category auto-detection, variants, and 3-photo gallery logic.
// Shared across Shop Manager, Bazaar checkout, and unit tests.

export const MAX_PRODUCT_PHOTOS = 3;
export const MAX_EXTRA_PHOTOS = 2;

const CATEGORY_KEYWORDS = [
  {
    category: "Mobile & Electronics",
    words: [
      "iphone", "samsung", "galaxy", "infinix", "tecno", "xiaomi", "redmi", "poco",
      "oppo", "vivo", "realme", "nokia", "oneplus", "pixel", "huawei", "honor",
      "mobile", "phone", "smartphone", "android", "tablet", "ipad", "laptop",
      "macbook", "computer", "earbuds", "airpods", "headphone", "handsfree",
      "speaker", "charger", "cable", "power bank", "powerbank", "smartwatch",
      "smart watch", "lcd", "led tv", "tv", "router", "camera", "pta", "cover",
      "protector", "usb", "ssd", "hdd", "ram", "graphics"
    ]
  },
  {
    category: "Clothing & Fashion",
    words: [
      "shirt", "t-shirt", "tshirt", "polo", "kurta", "kameez", "shalwar", "suit",
      "3 piece", "2 piece", "lawn", "cotton", "khaddar", "linen", "karandi",
      "silk", "chiffon", "frock", "lehenga", "maxi", "abaya", "hijab", "dupatta",
      "stole", "shawl", "jeans", "pant", "trouser", "jacket", "hoodie", "sweater",
      "coat", "blazer", "kapra", "kapray", "dress", "unstitched", "stitched",
      "joota", "jootay", "shoe", "shoes", "sandal", "chappal", "khussa", "slipper",
      "sneaker", "boot", "heel", "loafer", "jogger", "handbag", "purse", "wallet",
      "watch", "sunglass", "cap"
    ]
  },
  {
    category: "Food & Bakery",
    words: [
      "biryani", "pulao", "pizza", "burger", "shawarma", "cake", "pastry",
      "mithai", "barfi", "gulab jamun", "jalebi", "roti", "naan", "paratha",
      "samosa", "pakora", "halwa", "bakery", "bread", "bun", "rusk", "donut",
      "brownie", "dessert", "korma", "karahi", "tikka", "kabab", "bbq"
    ]
  },
  {
    category: "Grocery & General",
    words: [
      "cheeni", "sugar", "chawal", "rice", "basmati", "aata", "atta", "flour",
      "ghee", "dalda", "oil", "cooking oil", "daal", "masala", "chai", "tea",
      "tapal", "lipton", "doodh", "milk", "nido", "olpers", "surf", "excel",
      "ariel", "sabun", "soap", "detergent", "biscuit", "juice", "cold drink",
      "pepsi", "coke", "water", "namak", "salt", "mirch", "haldi", "spices",
      "dry fruit", "badam", "honey", "shehad", "jam", "ketchup", "noodle", "pasta",
      "tissue", "diaper", "pampers", "kiryana", "grocery", "rashan"
    ]
  },
  {
    category: "Beauty & Salon",
    words: [
      "cream", "lotion", "serum", "lipstick", "makeup", "perfume", "attar",
      "foundation", "mascara", "eyeliner", "blush", "compact", "face wash",
      "facewash", "scrub", "mask", "shampoo", "conditioner", "hair oil", "mehndi",
      "henna", "nail polish", "sunblock", "sunscreen", "cleanser", "toner",
      "body spray", "deodorant", "trimmer", "straightener"
    ]
  },
  {
    category: "Pharmacy & Health",
    words: [
      "medicine", "dawai", "syrup", "capsule", "panadol", "vitamin", "calcium",
      "drops", "ointment", "bandage", "bp monitor", "thermometer", "glucometer",
      "sanitizer", "supplement", "protein", "inhaler", "ors"
    ]
  },
  {
    category: "Bikes & Auto",
    words: [
      "bike", "motorcycle", "honda", "cd 70", "cd70", "cg 125", "125", "yamaha",
      "suzuki", "tyre", "tire", "tube", "helmet", "engine oil", "brake",
      "headlight", "indicator", "mirror", "chain", "sprocket", "car", "wiper",
      "bumper", "battery", "seat cover"
    ]
  },
  {
    category: "Home & Hardware",
    words: [
      "sofa", "chair", "bed", "table", "almari", "cupboard", "mattress", "pillow",
      "blanket", "bedsheet", "curtain", "carpet", "fan", "cooler", "ac", "fridge",
      "freezer", "oven", "microwave", "juicer", "blender", "kettle", "iron",
      "istari", "washing machine", "geyser", "heater", "bulb", "led", "wire",
      "switch", "paint", "drill", "hammer", "lock", "tala", "bartan", "pressure cooker",
      "dinner set", "thermos", "bottle"
    ]
  },
  {
    category: "Books & Stationery",
    words: [
      "book", "kitab", "quran", "novel", "dictionary", "register", "copy",
      "notebook", "pen", "pencil", "marker", "highlighter", "calculator",
      "geometry", "school bag", "eraser", "sharpener", "diary", "stationery"
    ]
  },
  {
    category: "Agriculture & Livestock",
    words: [
      "seed", "beej", "khad", "urea", "dap", "fertilizer", "spray", "pesticide",
      "herbicide", "tractor", "wanda", "fodder", "chaara", "poultry", "goat",
      "bakra", "cow", "buffalo", "motor", "tube well", "tarpaulin"
    ]
  }
];

const SHOE_RE = /\b(joota|jootay|shoe|shoes|sandal|chappal|khussa|slipper|sneaker|boot|heel|loafer|jogger|pumps|slide)\b/i;
const PHONE_RE = /\b(iphone|samsung|galaxy|infinix|tecno|xiaomi|redmi|poco|oppo|vivo|realme|nokia|oneplus|pixel|huawei|honor|mobile|phone|smartphone|tablet|ipad|laptop|macbook|computer|android)\b/i;
const AUDIO_ACC_RE = /\b(cover|case|protector|glass|charger|cable|adapter|earbuds|airpods|headphone|handsfree|speaker|power bank|powerbank|stand|holder|mount)\b/i;

export function detectCategoryFromTitle(title = "", fallbackCategory = "Other") {
  const clean = String(title || "").trim().toLowerCase();
  if (clean.length < 2) return fallbackCategory || "Other";

  let bestCat = "";
  let bestScore = 0;

  for (const group of CATEGORY_KEYWORDS) {
    let score = 0;
    for (const kw of group.words) {
      if (kw.includes(" ")) {
        if (clean.includes(kw)) score += 3;
      } else {
        const re = new RegExp(`(^|[^a-z0-9])${kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`, "i");
        if (re.test(clean)) score += kw.length >= 5 ? 2 : 1;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestCat = group.category;
    }
  }

  return bestCat || fallbackCategory || "Other";
}

export function getSpecSchemaForCategory(category = "Other", title = "") {
  const cat = String(category || "").trim();
  const titleStr = String(title || "").trim();

  if (cat === "Mobile & Electronics") {
    const isAccessory = AUDIO_ACC_RE.test(titleStr) && !PHONE_RE.test(titleStr.replace(AUDIO_ACC_RE, ""));
    if (isAccessory) {
      return {
        heading: "Mobile / Electronics Details",
        hint: "Compatible model, color ya type likho (comma se multiple options).",
        fields: [
          { key: "brand", label: "Brand / Model", type: "text", placeholder: "e.g. Samsung A15, iPhone 15", presets: ["Samsung", "iPhone", "Infinix", "Tecno", "Redmi", "Universal"] },
          { key: "color", label: "Color / Rang", type: "text", selectable: true, placeholder: "e.g. Black, Clear, Blue", presets: ["Black", "White", "Blue", "Clear", "Red", "Green"] },
          { key: "condition", label: "Halat", type: "select", options: ["", "New (Naya)", "Used (Istemaal Shuda)"] },
          { key: "warranty", label: "Warranty (optional)", type: "text", placeholder: "e.g. 7 Days Check, 6 Months", presets: ["No Warranty", "7 Days Check", "3 Months", "6 Months", "1 Year"] }
        ]
      };
    }
    return {
      heading: "Mobile & Electronics Details (Auto)",
      hint: "Comma se 1 se zyada options likh sakte ho — customer order karte waqt chun sakega.",
      fields: [
        { key: "brand", label: "Brand / Model", type: "text", placeholder: "e.g. Infinix Hot 40, iPhone 13", presets: ["Samsung", "iPhone", "Infinix", "Tecno", "Redmi", "Oppo", "Vivo", "Realme"] },
        { key: "ram", label: "RAM", type: "text", selectable: true, placeholder: "e.g. 6GB, 8GB", presets: ["3GB", "4GB", "6GB", "8GB", "12GB", "16GB"] },
        { key: "storage", label: "Storage / Memory", type: "text", selectable: true, placeholder: "e.g. 128GB, 256GB", presets: ["64GB", "128GB", "256GB", "512GB", "1TB"] },
        { key: "color", label: "Color / Rang", type: "text", selectable: true, placeholder: "e.g. Black, Blue, Gold", presets: ["Black", "White", "Blue", "Green", "Gold", "Silver", "Purple"] },
        { key: "condition", label: "Halat (Condition)", type: "select", options: ["", "Box Pack (New)", "Open Box", "Used (Istemaal Shuda)"] },
        { key: "ptaStatus", label: "PTA Status", type: "select", options: ["", "PTA Approved", "Non-PTA", "CPID / Patch", "Official Warranty"] },
        { key: "battery", label: "Battery / Camera (optional)", type: "text", placeholder: "e.g. 5000mAh • 50MP", presets: ["5000mAh", "6000mAh", "108MP Camera", "50MP Camera"] },
        { key: "warranty", label: "Warranty (optional)", type: "text", placeholder: "e.g. 1 Year Official", presets: ["1 Year Official", "7 Days Check", "6 Months", "No Warranty"] }
      ]
    };
  }

  if (cat === "Clothing & Fashion") {
    if (SHOE_RE.test(titleStr)) {
      return {
        heading: "Jootay / Footwear Details (Auto)",
        hint: "Size aur color comma se likho — buyer apna size chun kar order karega.",
        fields: [
          { key: "size", label: "Size (Number)", type: "text", selectable: true, placeholder: "e.g. 40, 41, 42, 43", presets: ["36", "37", "38", "39", "40", "41", "42", "43", "44", "45"] },
          { key: "color", label: "Color / Rang", type: "text", selectable: true, placeholder: "e.g. Black, Brown", presets: ["Black", "Brown", "White", "Tan", "Blue", "Maroon", "Grey"] },
          { key: "material", label: "Material", type: "text", placeholder: "e.g. Leather, Mesh, Canvas", presets: ["Leather", "Suede", "Canvas", "Mesh", "Synthetic"] },
          { key: "gender", label: "Kis Ke Liye", type: "select", options: ["", "Men (Mardana)", "Women (Zanana)", "Kids (Bachon Ka)", "Unisex"] },
          { key: "brand", label: "Brand (optional)", type: "text", placeholder: "e.g. Servis, Bata, Ndure, Local" }
        ]
      };
    }
    return {
      heading: "Kapray / Fashion Details (Auto)",
      hint: "Size aur color comma se likho (e.g. S, M, L, XL) — buyer order me chun sakega.",
      fields: [
        { key: "size", label: "Size", type: "text", selectable: true, placeholder: "e.g. S, M, L, XL ya Unstitched", presets: ["XS", "S", "M", "L", "XL", "XXL", "Unstitched"] },
        { key: "color", label: "Color / Rang", type: "text", selectable: true, placeholder: "e.g. Black, White, Red", presets: ["Black", "White", "Blue", "Red", "Green", "Pink", "Maroon", "Yellow", "Multi"] },
        { key: "fabric", label: "Kapra / Fabric", type: "text", placeholder: "e.g. Lawn, Cotton, Khaddar", presets: ["Lawn", "Cotton", "Khaddar", "Linen", "Silk", "Chiffon", "Wash & Wear", "Karandi"] },
        { key: "gender", label: "Kis Ke Liye", type: "select", options: ["", "Women (Zanana)", "Men (Mardana)", "Kids (Bachon Ka)", "Unisex"] },
        { key: "brand", label: "Brand / Collection (optional)", type: "text", placeholder: "e.g. Khaadi, Sapphire, Local Stitch" },
        { key: "pieces", label: "Pieces (optional)", type: "select", options: ["", "1 Piece", "2 Piece", "3 Piece", "Full Suit"] }
      ]
    };
  }

  if (cat === "Grocery & General" || cat === "Food & Bakery") {
    return {
      heading: cat === "Food & Bakery" ? "Khana / Bakery Details (Auto)" : "Kiryana / Grocery Details (Auto)",
      hint: "Wazan ya pack size add karo (e.g. 500g, 1kg, 5kg).",
      fields: [
        { key: "weight", label: "Wazan / Pack Size", type: "text", selectable: true, placeholder: "e.g. 500g, 1kg, 5kg", presets: ["250g", "500g", "1kg", "2kg", "5kg", "10kg", "1L", "5L", "1 Pack"] },
        { key: "brand", label: "Brand / Company", type: "text", placeholder: "e.g. Dalda, Shan, Nestle, Guard" },
        { key: "flavour", label: "Variety / Flavour (optional)", type: "text", selectable: true, placeholder: "e.g. Basmati, Spicy, Classic", presets: ["Classic", "Spicy", "Original", "Basmati", "Super Kernel"] }
      ]
    };
  }

  if (cat === "Beauty & Salon" || cat === "Pharmacy & Health") {
    return {
      heading: cat === "Pharmacy & Health" ? "Health / Dawai Details (Auto)" : "Beauty & Care Details (Auto)",
      hint: "Size/volume aur shade/type add kar sakte ho.",
      fields: [
        { key: "weight", label: "Size / Volume", type: "text", selectable: true, placeholder: "e.g. 50ml, 100ml, 1 Pack", presets: ["30ml", "50ml", "100ml", "200ml", "500ml", "1 Pack"] },
        { key: "brand", label: "Brand / Company", type: "text", placeholder: "e.g. Garnier, Nivea, Local" },
        { key: "color", label: "Shade / Color (optional)", type: "text", selectable: true, placeholder: "e.g. Natural, Ivory, Pink" },
        { key: "skinType", label: "Use / Type (optional)", type: "text", placeholder: "e.g. All Skin, Original, Dry" }
      ]
    };
  }

  return {
    heading: "Product Details (Optional)",
    hint: "Brand, color, size ya warranty add karo taake customer asani se order kare.",
    fields: [
      { key: "brand", label: "Brand / Company", type: "text", placeholder: "e.g. Honda, Orient, Philips" },
      { key: "color", label: "Color / Rang", type: "text", selectable: true, placeholder: "e.g. Black, White, Silver", presets: ["Black", "White", "Silver", "Blue", "Red", "Green"] },
      { key: "size", label: "Size / Wazan / Model", type: "text", selectable: true, placeholder: "e.g. Small, Large, 12 inch" },
      { key: "material", label: "Material / Khasosiyat", type: "text", placeholder: "e.g. Steel, Plastic, Original" },
      { key: "condition", label: "Halat (Condition)", type: "select", options: ["", "New (Naya)", "Used (Istemaal Shuda)"] },
      { key: "warranty", label: "Warranty (optional)", type: "text", placeholder: "e.g. 1 Year, 7 Days Check", presets: ["No Warranty", "7 Days Check", "6 Months", "1 Year"] }
    ]
  };
}

export function parseVariantOptions(rawValue = "") {
  const str = String(rawValue || "").trim();
  if (!str) return [];
  const seen = new Set();
  const out = [];
  for (const part of str.split(/[,|]+/)) {
    const val = part.replace(/\s+/g, " ").trim().slice(0, 32);
    if (!val) continue;
    const key = val.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(val);
    if (out.length >= 10) break;
  }
  return out;
}

export function appendPresetChip(currentValue = "", chipText = "") {
  const chip = String(chipText || "").trim();
  if (!chip) return String(currentValue || "");
  const list = parseVariantOptions(currentValue);
  const existsIdx = list.findIndex(x => x.toLowerCase() === chip.toLowerCase());
  if (existsIdx >= 0) {
    list.splice(existsIdx, 1);
    return list.join(", ");
  }
  if (list.length >= 10) return list.join(", ");
  list.push(chip);
  return list.join(", ");
}

const ALLOWED_SPEC_KEYS = new Set([
  "brand", "ram", "storage", "color", "size", "fabric", "material",
  "condition", "ptaStatus", "warranty", "battery", "gender", "pieces",
  "weight", "flavour", "skinType"
]);

export function normalizeSpecsObject(raw = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    const key = String(k || "").trim();
    if (!ALLOWED_SPEC_KEYS.has(key)) continue;
    const val = String(v ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
    if (!val) continue;
    out[key] = val;
  }
  return out;
}

export function extractSelectableVariantGroups(specs = {}, category = "Other", title = "") {
  const cleanSpecs = normalizeSpecsObject(specs);
  const schema = getSpecSchemaForCategory(category, title);
  const groups = [];
  for (const field of schema.fields) {
    if (!field.selectable) continue;
    const raw = cleanSpecs[field.key];
    if (!raw) continue;
    const options = parseVariantOptions(raw);
    if (options.length >= 2) {
      groups.push({ key: field.key, label: field.label, options });
    }
  }
  return groups;
}

export function extractSpecDisplayRows(specs = {}, category = "Other", title = "") {
  const cleanSpecs = normalizeSpecsObject(specs);
  const schema = getSpecSchemaForCategory(category, title);
  const seen = new Set();
  const rows = [];
  for (const field of schema.fields) {
    const val = cleanSpecs[field.key];
    if (!val) continue;
    seen.add(field.key);
    rows.push({
      key: field.key,
      label: field.label.replace(/\s*\(optional\)/i, "").trim(),
      value: val
    });
  }
  // Include any legacy/extra allowed keys from another category
  for (const [key, val] of Object.entries(cleanSpecs)) {
    if (seen.has(key) || !val) continue;
    rows.push({
      key,
      label: key.replace(/([A-Z])/g, " $1").replace(/^./, s => s.toUpperCase()),
      value: val
    });
  }
  return rows;
}

export function buildCompactSpecBadgeText(specs = {}, category = "Other", title = "") {
  const cleanSpecs = normalizeSpecsObject(specs);
  const priority = category === "Mobile & Electronics"
    ? ["ram", "storage", "color", "ptaStatus", "condition"]
    : category === "Clothing & Fashion"
      ? ["size", "fabric", "color", "gender", "material"]
      : ["weight", "flavour", "brand", "size", "color"];

  const parts = [];
  for (const key of priority) {
    const val = cleanSpecs[key];
    if (!val) continue;
    const short = key === "ptaStatus" || key === "condition" ? val.split(" (")[0] : val;
    parts.push(short.length > 18 ? `${short.slice(0, 17)}…` : short);
    if (parts.length >= 3) break;
  }
  if (!parts.length) {
    const fallback = extractSpecDisplayRows(cleanSpecs, category, title);
    for (const r of fallback.slice(0, 2)) {
      parts.push(r.value.length > 18 ? `${r.value.slice(0, 17)}…` : r.value);
    }
  }
  return parts.join(" • ");
}

export function formatVariantSummary(selectedOptions = {}) {
  if (!selectedOptions || typeof selectedOptions !== "object") return "";
  const labelMap = {
    ram: "RAM",
    storage: "Storage",
    color: "Color",
    size: "Size",
    weight: "Wazan",
    flavour: "Variety",
    brand: "Brand",
    fabric: "Fabric",
    material: "Material",
    ptaStatus: "PTA",
    condition: "Condition",
    gender: "Type",
    pieces: "Pieces",
    warranty: "Warranty"
  };
  const parts = [];
  for (const [k, v] of Object.entries(selectedOptions)) {
    const val = String(v ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
    if (!val || !ALLOWED_SPEC_KEYS.has(k)) continue;
    parts.push(`${labelMap[k] || k}: ${val}`);
  }
  return parts.join(" • ");
}

export function getProductGalleryUrls(prod = {}) {
  const out = [];
  const seen = new Set();
  const push = raw => {
    const u = String(raw || "").trim();
    if (!u || seen.has(u)) return;
    if (!/^(\/|https?:\/\/|data:image\/)/i.test(u)) return;
    seen.add(u);
    out.push(u);
  };
  push(prod.imageUrl);
  if (Array.isArray(prod.images)) {
    for (const img of prod.images) push(img);
  }
  if (Array.isArray(prod.extraImages)) {
    for (const img of prod.extraImages) push(typeof img === "string" ? img : img?.url);
  }
  return out.slice(0, MAX_PRODUCT_PHOTOS);
}
