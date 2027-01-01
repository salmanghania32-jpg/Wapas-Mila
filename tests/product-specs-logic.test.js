import test from "node:test";
import assert from "node:assert/strict";
import {
  detectCategoryFromTitle,
  getSpecSchemaForCategory,
  parseVariantOptions,
  appendPresetChip,
  normalizeSpecsObject,
  extractSelectableVariantGroups,
  extractSpecDisplayRows,
  buildCompactSpecBadgeText,
  formatVariantSummary,
  getProductGalleryUrls,
  MAX_PRODUCT_PHOTOS
} from "../public/product-specs-logic.js";

test("detectCategoryFromTitle detects Mobile, Clothing, Grocery, Shoes, Beauty accurately", () => {
  assert.equal(detectCategoryFromTitle("Infinix Hot 40 Pro 8/256", "Other"), "Mobile & Electronics");
  assert.equal(detectCategoryFromTitle("Samsung Galaxy A15", "Other"), "Mobile & Electronics");
  assert.equal(detectCategoryFromTitle("Lawn 3 Piece Unstitched Suit", "Other"), "Clothing & Fashion");
  assert.equal(detectCategoryFromTitle("Leather Joota Mardana", "Other"), "Clothing & Fashion");
  assert.equal(detectCategoryFromTitle("Dalda Cooking Oil 5L", "Other"), "Grocery & General");
  assert.equal(detectCategoryFromTitle("Cheeni 1kg", "Other"), "Grocery & General");
  assert.equal(detectCategoryFromTitle("Random Mystery Box", "Home & Hardware"), "Home & Hardware");
});

test("getSpecSchemaForCategory returns RAM/Storage/Color/PTA for Mobiles, Size/Color/Fabric for Clothing, Size numbers for Shoes", () => {
  const mobile = getSpecSchemaForCategory("Mobile & Electronics", "Redmi Note 13");
  const mKeys = mobile.fields.map(f => f.key);
  assert.ok(mKeys.includes("ram"));
  assert.ok(mKeys.includes("storage"));
  assert.ok(mKeys.includes("color"));
  assert.ok(mKeys.includes("ptaStatus"));

  const cloth = getSpecSchemaForCategory("Clothing & Fashion", "Cotton Kurta");
  const cKeys = cloth.fields.map(f => f.key);
  assert.ok(cKeys.includes("size"));
  assert.ok(cKeys.includes("color"));
  assert.ok(cKeys.includes("fabric"));

  const shoes = getSpecSchemaForCategory("Clothing & Fashion", "Men Leather Shoes");
  assert.equal(shoes.fields[0].key, "size");
  assert.ok(shoes.fields[0].presets.includes("42"));

  const accessory = getSpecSchemaForCategory("Mobile & Electronics", "Silicone Back Cover");
  assert.ok(!accessory.fields.map(f => f.key).includes("ram"));
});

test("parseVariantOptions & appendPresetChip toggle chips cleanly without duplicates", () => {
  assert.deepEqual(parseVariantOptions("Black, White, black, Blue"), ["Black", "White", "Blue"]);
  assert.equal(appendPresetChip("Black, White", "Gold"), "Black, White, Gold");
  assert.equal(appendPresetChip("Black, White", "white"), "Black");
});

test("normalizeSpecsObject strips unknown keys and keeps safe trimmed values", () => {
  const clean = normalizeSpecsObject({
    ram: " 8GB ",
    storage: "128GB, 256GB",
    color: "Black, Blue",
    evilScript: "<script>alert(1)</script>"
  });
  assert.deepEqual(clean, {
    ram: "8GB",
    storage: "128GB, 256GB",
    color: "Black, Blue"
  });
});

test("extractSelectableVariantGroups returns only fields with 2+ options for buyer chip pickers", () => {
  const groups = extractSelectableVariantGroups(
    { ram: "8GB", storage: "128GB, 256GB", color: "Black, Blue, Gold", ptaStatus: "PTA Approved" },
    "Mobile & Electronics",
    "Infinix Note 40"
  );
  assert.deepEqual(groups.map(g => g.key), ["storage", "color"]);
  assert.deepEqual(groups[0].options, ["128GB", "256GB"]);
});

test("buildCompactSpecBadgeText & formatVariantSummary create crisp UI labels", () => {
  const badge = buildCompactSpecBadgeText({ ram: "8GB", storage: "256GB", color: "Black" }, "Mobile & Electronics", "Phone");
  assert.equal(badge, "8GB • 256GB • Black");
  const summary = formatVariantSummary({ color: "Black", ram: "8GB", storage: "256GB" });
  assert.equal(summary, "Color: Black • RAM: 8GB • Storage: 256GB");
  const rows = extractSpecDisplayRows({ size: "M, L", fabric: "Lawn" }, "Clothing & Fashion", "Suit");
  assert.equal(rows.length, 2);
});

test("getProductGalleryUrls deduplicates and caps at 3 photos max", () => {
  const urls = getProductGalleryUrls({
    imageUrl: "/api/public/media/m1",
    images: ["/api/public/media/m1", "/api/public/media/m2", "/api/public/media/m3", "/api/public/media/m4"],
    extraImages: [{ url: "/api/public/media/m2" }, { url: "javascript:alert(1)" }]
  });
  assert.equal(urls.length, MAX_PRODUCT_PHOTOS);
  assert.deepEqual(urls, ["/api/public/media/m1", "/api/public/media/m2", "/api/public/media/m3"]);
});
