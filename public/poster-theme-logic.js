// Pure category-aware theme & showcase item selector for Wapas Mila shop QR posters.
// Zero DOM dependencies — safely testable in Node.js and usable in browser ES modules.

export const POSTER_THEMES = {
  clothes: {
    id: "clothes",
    label: "Kapray",
    kickerLabel: "Clothing & Fashion",
    tagline: "Taza Kapray Collection · Ghar Bethay Order",
    headerStart: "#0A3F25",
    headerEnd: "#146C3E",
    accent: "#D99B26",
    accentText: "#FDE68A",
    pageBg: "#FAF9F6",
    cardBg: "#FFFFFF",
    cardBorder: "#DDE5DF",
    frameBorder: "#CBD8CF",
    ink: "#111827",
    muted: "#475569",
    qrBorder: "#146C3E",
    footerBg: "#0A3F25",
    hasPhotos: true,
    examples: [
      { title: "Ladies Lawn Suits", subtitle: "Unstitched & Stitched", imageUrl: "/assets/poster/clothes-suit.jpg" },
      { title: "Men's Kurta & Suits", subtitle: "Cotton & Wash & Wear", imageUrl: "/assets/poster/clothes-mens.jpg" },
      { title: "Casual & Denim", subtitle: "Shirts, Jeans & Polos", imageUrl: "/assets/poster/clothes-casual.jpg" }
    ]
  },
  shoes: {
    id: "shoes",
    label: "Shoes",
    kickerLabel: "Shoes & Footwear",
    tagline: "Taza Footwear Collection · Ghar Bethay Order",
    headerStart: "#1E1B18",
    headerEnd: "#382F29",
    accent: "#C47A2C",
    accentText: "#FCD9A6",
    pageBg: "#F8F6F2",
    cardBg: "#FFFFFF",
    cardBorder: "#E5DED5",
    frameBorder: "#D6CBBF",
    ink: "#1C1917",
    muted: "#57534E",
    qrBorder: "#382F29",
    footerBg: "#1E1B18",
    hasPhotos: true,
    examples: [
      { title: "Sneakers & Joggers", subtitle: "Casual & Sports Wear", imageUrl: "/assets/poster/shoes-sneakers.jpg" },
      { title: "Formal & Peshawari", subtitle: "Pure Leather Quality", imageUrl: "/assets/poster/shoes-formal.jpg" },
      { title: "Ladies Sandals", subtitle: "Flats, Heels & Party", imageUrl: "/assets/poster/shoes-sandals.jpg" }
    ]
  },
  mobile: {
    id: "mobile",
    label: "Mobile",
    kickerLabel: "Mobile & Electronics",
    tagline: "Smartphones, Accessories & Repair · Order Online",
    headerStart: "#0F2742",
    headerEnd: "#1D4E7A",
    accent: "#E0A422",
    accentText: "#FDE68A",
    pageBg: "#F6F8FB",
    cardBg: "#FFFFFF",
    cardBorder: "#D8E2EC",
    frameBorder: "#C2D1E0",
    ink: "#0F172A",
    muted: "#475569",
    qrBorder: "#1D4E7A",
    footerBg: "#0F2742",
    hasPhotos: false,
    examples: [
      { title: "Smartphones", subtitle: "New & Verified Used", iconKey: "phone" },
      { title: "Chargers & Cables", subtitle: "Fast Charging Original", iconKey: "bolt" },
      { title: "Covers & Earbuds", subtitle: "Stylish Protection", iconKey: "audio" }
    ]
  },
  grocery: {
    id: "grocery",
    label: "Grocery",
    kickerLabel: "Grocery & General Store",
    tagline: "Rozana Rashan & Fresh Samaan · Fast Delivery",
    headerStart: "#124229",
    headerEnd: "#1E7245",
    accent: "#E0A422",
    accentText: "#FDE68A",
    pageBg: "#F7FAF7",
    cardBg: "#FFFFFF",
    cardBorder: "#D5E4D8",
    frameBorder: "#BFD6C4",
    ink: "#111827",
    muted: "#475569",
    qrBorder: "#1E7245",
    footerBg: "#124229",
    hasPhotos: false,
    examples: [
      { title: "Atta, Chawal & Daal", subtitle: "Fresh Daily Stock", iconKey: "bag" },
      { title: "Cooking Oil & Tea", subtitle: "Top Trusted Brands", iconKey: "basket" },
      { title: "Snacks & Drinks", subtitle: "Cold & Packaged Items", iconKey: "box" }
    ]
  },
  food: {
    id: "food",
    label: "Food",
    kickerLabel: "Food & Bakery",
    tagline: "Taza Khana & Bakery Items · Garam Delivery",
    headerStart: "#4A1E14",
    headerEnd: "#7A2E1B",
    accent: "#E2A634",
    accentText: "#FDE68A",
    pageBg: "#FAF7F4",
    cardBg: "#FFFFFF",
    cardBorder: "#E8DDD4",
    frameBorder: "#D9C8B9",
    ink: "#1C1917",
    muted: "#57534E",
    qrBorder: "#7A2E1B",
    footerBg: "#4A1E14",
    hasPhotos: false,
    examples: [
      { title: "Fresh Bakery", subtitle: "Cakes, Biscuits & Rusk", iconKey: "cake" },
      { title: "Fast Food Deals", subtitle: "Burgers, Pizza & Fries", iconKey: "dish" },
      { title: "Sweets & Drinks", subtitle: "Daily Fresh Prepared", iconKey: "cup" }
    ]
  },
  beauty: {
    id: "beauty",
    label: "Beauty",
    kickerLabel: "Beauty & Cosmetics",
    tagline: "Original Skincare, Makeup & Perfumes",
    headerStart: "#3E1B2F",
    headerEnd: "#68294B",
    accent: "#D99B4E",
    accentText: "#FDE6B8",
    pageBg: "#FAF7F9",
    cardBg: "#FFFFFF",
    cardBorder: "#E7DCE2",
    frameBorder: "#D8C5CF",
    ink: "#1F1620",
    muted: "#5B4A55",
    qrBorder: "#68294B",
    footerBg: "#3E1B2F",
    hasPhotos: false,
    examples: [
      { title: "Skincare Range", subtitle: "Creams, Serums & Wash", iconKey: "drop" },
      { title: "Makeup Essentials", subtitle: "Lipsticks & Compacts", iconKey: "spark" },
      { title: "Perfumes & Body", subtitle: "Long-Lasting Scents", iconKey: "bottle" }
    ]
  },
  pharmacy: {
    id: "pharmacy",
    label: "Pharmacy",
    kickerLabel: "Pharmacy & Health",
    tagline: "Original Medicines & Healthcare · Order Fast",
    headerStart: "#0E3F44",
    headerEnd: "#176B73",
    accent: "#E0A422",
    accentText: "#FDE68A",
    pageBg: "#F5FBFB",
    cardBg: "#FFFFFF",
    cardBorder: "#D2E5E7",
    frameBorder: "#B9D7DA",
    ink: "#0F172A",
    muted: "#475569",
    qrBorder: "#176B73",
    footerBg: "#0E3F44",
    hasPhotos: false,
    examples: [
      { title: "Daily Medicines", subtitle: "Verified & Sealed", iconKey: "plus" },
      { title: "Baby & Mother Care", subtitle: "Trusted Essentials", iconKey: "heart" },
      { title: "Health & Vitamins", subtitle: "Quality Supplements", iconKey: "shield" }
    ]
  },
  general: {
    id: "general",
    label: "General",
    kickerLabel: "Online Local Shop",
    tagline: "Direct Local Shopping · Ghar Bethay Order",
    headerStart: "#0A3F25",
    headerEnd: "#15803D",
    accent: "#D99B26",
    accentText: "#FDE68A",
    pageBg: "#F8FBF9",
    cardBg: "#FFFFFF",
    cardBorder: "#D6E5DB",
    frameBorder: "#C1D9C9",
    ink: "#0F172A",
    muted: "#475569",
    qrBorder: "#15803D",
    footerBg: "#0F172A",
    hasPhotos: false,
    examples: [
      { title: "Top Products", subtitle: "Fresh Stock Available", iconKey: "tag" },
      { title: "Cash on Delivery", subtitle: "Pay At Your Doorstep", iconKey: "box" },
      { title: "WhatsApp Order", subtitle: "Fast Direct Reply", iconKey: "chat" }
    ]
  }
};

const SHOES_PATTERN = /\b(shoe|shoes|footwear|joota|jootay|jute|jutti|chappal|chappals|sandal|sandals|sneaker|sneakers|jogger|joggers|boot|boots|khussa|peshawari|loafer|loafers|slipper|slippers|heel|heels|bata|service|ndure|stylo|servis)\b/i;
const CLOTHES_PATTERN = /\b(cloth|clothes|clothing|kapray|kapra|kapre|garment|garments|boutique|fashion|apparel|suit|suits|lawn|cotton|khaddar|linen|fabric|fabrics|textile|dress|dresses|kurta|kurtas|shalwar|kameez|bridal|dupatta|abaya|hijab|tailor|unstitched|stitched|ready.?to.?wear|menswear|womenswear|kids.?wear|jeans|shirt|shirts|trouser|trousers|poshak|libas)\b/i;
const MOBILE_PATTERN = /\b(mobile|mobiles|phone|phones|smartphone|electronic|electronics|laptop|computer|tablet|gadget|charger|earbud|accessory|accessories|telecom|repair|sim|tech)\b/i;
const GROCERY_PATTERN = /\b(grocery|groceries|kiryana|karyana|general\s*store|mart|supermarket|super\s*store|rashan|provisions|spices|flour|rice|atta|daal|oil|mart)\b/i;
const FOOD_PATTERN = /\b(food|bakery|baker|cake|cakes|sweet|sweets|mithai|restaurant|cafe|pizza|burger|shawarma|biryani|fast\s*food|bbq|tikka|tea|chai|dairy|milk|juice)\b/i;
const BEAUTY_PATTERN = /\b(beauty|salon|saloon|cosmetic|cosmetics|makeup|skincare|parlour|parlor|perfume|fragrance|attar|hair|barber|spa)\b/i;
const PHARMACY_PATTERN = /\b(pharmacy|medical|medicine|medicines|chemist|clinic|health|healthcare|dawa|dawakhana|hospital|optical)\b/i;

export function detectShopPosterTheme(shop = {}, overrideThemeId = "auto") {
  const cleanOverride = String(overrideThemeId || "auto").trim().toLowerCase();
  if (cleanOverride && cleanOverride !== "auto" && POSTER_THEMES[cleanOverride]) {
    return POSTER_THEMES[cleanOverride];
  }

  // Prioritize custom category and shop name first (so "Other" + "Shoes" or "Ali Shoes" always hits shoes!)
  const custom = String(shop?.customCategory || "");
  const name = String(shop?.name || "");
  const category = String(shop?.category || "");
  const desc = String(shop?.description || "");

  const primaryText = `${custom} ${name}`;
  const fullText = `${custom} ${category} ${name} ${desc}`;

  // Shoes check FIRST so "Shoes & Fashion" or "Joota House" under Clothing & Fashion still gets Shoes theme
  if (SHOES_PATTERN.test(primaryText)) return POSTER_THEMES.shoes;
  if (SHOES_PATTERN.test(category)) return POSTER_THEMES.shoes;

  if (CLOTHES_PATTERN.test(primaryText)) return POSTER_THEMES.clothes;
  if (category === "Clothing & Fashion") {
    if (SHOES_PATTERN.test(desc)) return POSTER_THEMES.shoes;
    return POSTER_THEMES.clothes;
  }

  if (MOBILE_PATTERN.test(primaryText) || category === "Mobile & Electronics") return POSTER_THEMES.mobile;
  if (GROCERY_PATTERN.test(primaryText) || category === "Grocery & General") return POSTER_THEMES.grocery;
  if (FOOD_PATTERN.test(primaryText) || category === "Food & Bakery") return POSTER_THEMES.food;
  if (BEAUTY_PATTERN.test(primaryText) || category === "Beauty & Salon") return POSTER_THEMES.beauty;
  if (PHARMACY_PATTERN.test(primaryText) || category === "Pharmacy & Health") return POSTER_THEMES.pharmacy;

  if (SHOES_PATTERN.test(fullText)) return POSTER_THEMES.shoes;
  if (CLOTHES_PATTERN.test(fullText)) return POSTER_THEMES.clothes;

  return POSTER_THEMES.general;
}

export function formatPosterPrice(price) {
  const num = Number(price);
  if (!Number.isFinite(num) || num <= 0) return "";
  return `Rs. ${Math.round(num).toLocaleString("en-PK")}`;
}

function isUsableImageUrl(url) {
  const s = String(url || "").trim();
  if (!s) return false;
  return /^(https?:\/\/|\/|data:image\/)/i.test(s);
}

/**
 * Returns showcase cards for the QR poster:
 * - If the shop has 3+ uploaded product photos: returns top 3 real products (preferring IN_STOCK).
 * - If the shop has EXACTLY 2 uploaded product photos: returns ONLY those 2 real products (wide 2-card layout).
 * - If the shop has 1 uploaded product photo: returns that 1 real product + 2 category examples (3 cards).
 * - If the shop has 0 uploaded product photos: returns 3 matched category examples/photos.
 */
export function selectPosterShowcaseItems(shop = {}, products = [], themeOverride = null, options = {}) {
  const theme = themeOverride && typeof themeOverride === "object"
    ? themeOverride
    : detectShopPosterTheme(shop, typeof themeOverride === "string" ? themeOverride : "auto");

  const useShopProducts = options.preferShopProducts !== false;
  const realCards = [];

  if (useShopProducts && Array.isArray(products) && products.length > 0) {
    const withPhotos = products
      .filter(p => p && isUsableImageUrl(p.imageUrl))
      .sort((a, b) => {
        const aStock = a.stockStatus === "OUT_OF_STOCK" ? 1 : 0;
        const bStock = b.stockStatus === "OUT_OF_STOCK" ? 1 : 0;
        if (aStock !== bStock) return aStock - bStock;
        const aPrice = Number(a.price) > 0 ? 0 : 1;
        const bPrice = Number(b.price) > 0 ? 0 : 1;
        return aPrice - bPrice;
      });

    for (const prod of withPhotos.slice(0, 3)) {
      const priceLabel = formatPosterPrice(prod.price);
      realCards.push({
        title: String(prod.title || prod.name || theme.label).trim().slice(0, 36),
        subtitle: priceLabel || "Available Online",
        imageUrl: String(prod.imageUrl).trim(),
        isRealProduct: true
      });
    }
  }

  // Exact 2 or 3 real shop photos: keep poster 100% authentic to the shop's own products!
  if (realCards.length === 2 || realCards.length === 3) {
    return realCards;
  }

  const cards = [...realCards];
  for (const ex of theme.examples) {
    if (cards.length >= 3) break;
    cards.push({
      title: ex.title,
      subtitle: ex.subtitle,
      imageUrl: ex.imageUrl || "",
      iconKey: ex.iconKey || "tag",
      isRealProduct: false
    });
  }

  return cards.slice(0, 3);
}

export function summarizePosterShowcase(items = [], theme = POSTER_THEMES.general) {
  const realCount = Array.isArray(items) ? items.filter(i => i && i.isRealProduct).length : 0;
  if (realCount >= 3) return "Aap ki dukaan ki 3 asal product photos se bana";
  if (realCount === 2) return "Aap ki dukaan ki 2 asal product photos se bana";
  if (realCount === 1) return `Aap ki 1 product photo + ${theme.label} examples`;
  return `${theme.label} style examples se bana`;
}
