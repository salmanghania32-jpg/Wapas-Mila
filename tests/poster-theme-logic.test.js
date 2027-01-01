import test from "node:test";
import assert from "node:assert/strict";
import {
  detectShopPosterTheme,
  selectPosterShowcaseItems,
  summarizePosterShowcase,
  formatPosterPrice
} from "../public/poster-theme-logic.js";

test("detects Clothes theme for Clothing & Fashion and Kapray/Boutique names", () => {
  assert.equal(detectShopPosterTheme({ name: "Bilal Kapray House", category: "Clothing & Fashion" }).id, "clothes");
  assert.equal(detectShopPosterTheme({ name: "Saima Boutique", category: "Other", customCategory: "Ladies Lawn Suits" }).id, "clothes");
  assert.equal(detectShopPosterTheme({ name: "Al-Noor Garments", category: "Other" }).id, "clothes");
});

test("detects Shoes theme even when category is Other or Clothing & Fashion", () => {
  assert.equal(detectShopPosterTheme({ name: "Khan Shoes Center", category: "Other", customCategory: "Shoes" }).id, "shoes");
  assert.equal(detectShopPosterTheme({ name: "Madina Joota House", category: "Clothing & Fashion" }).id, "shoes");
  assert.equal(detectShopPosterTheme({ name: "Chappal Mahal", category: "Other", customCategory: "Footwear" }).id, "shoes");
  assert.equal(detectShopPosterTheme({ name: "Classic Traders", category: "Other", customCategory: "Sneakers & Sandals" }).id, "shoes");
});

test("detects Mobile, Grocery, Food, Beauty, Pharmacy, and General fallback accurately", () => {
  assert.equal(detectShopPosterTheme({ name: "Ali Mobile Zone", category: "Mobile & Electronics" }).id, "mobile");
  assert.equal(detectShopPosterTheme({ name: "Rehman Kiryana", category: "Grocery & General" }).id, "grocery");
  assert.equal(detectShopPosterTheme({ name: "Bawa Bakery", category: "Food & Bakery" }).id, "food");
  assert.equal(detectShopPosterTheme({ name: "Glow Cosmetics", category: "Beauty & Salon" }).id, "beauty");
  assert.equal(detectShopPosterTheme({ name: "Shifa Medical Store", category: "Pharmacy & Health" }).id, "pharmacy");
  assert.equal(detectShopPosterTheme({ name: "Star Traders", category: "Other" }).id, "general");
});

test("clothes shop with 0 products gets ONLY clothes studio photos", () => {
  const items = selectPosterShowcaseItems({ name: "Bilal Kapray", category: "Clothing & Fashion" }, []);
  assert.equal(items.length, 3);
  for (const item of items) {
    assert.match(item.imageUrl, /\/assets\/poster\/clothes-/);
    assert.equal(item.isRealProduct, false);
  }
});

test("shoes shop with 0 products gets ONLY shoes studio photos", () => {
  const items = selectPosterShowcaseItems({ name: "Khan Shoes", category: "Other", customCategory: "Footwear" }, []);
  assert.equal(items.length, 3);
  for (const item of items) {
    assert.match(item.imageUrl, /\/assets\/poster\/shoes-/);
    assert.equal(item.isRealProduct, false);
  }
});

test("shop with EXACTLY 2 uploaded product photos shows ONLY those 2 real photos", () => {
  const shop = { name: "Noor Fabrics", category: "Clothing & Fashion" };
  const products = [
    { title: "Winter Shawl", price: 2400, stockStatus: "OUT_OF_STOCK", imageUrl: "/uploads/shawl.jpg" },
    { title: "Summer Lawn 3pc", price: 3250, stockStatus: "IN_STOCK", imageUrl: "https://example.com/lawn.jpg" },
    { title: "No Photo Item", price: 500, stockStatus: "IN_STOCK", imageUrl: "" }
  ];
  const items = selectPosterShowcaseItems(shop, products);
  assert.equal(items.length, 2);
  assert.equal(items[0].title, "Summer Lawn 3pc");
  assert.equal(items[0].subtitle, "Rs. 3,250");
  assert.equal(items[0].isRealProduct, true);
  assert.equal(items[1].title, "Winter Shawl");
  assert.equal(items[1].isRealProduct, true);
  assert.equal(summarizePosterShowcase(items, detectShopPosterTheme(shop)), "Aap ki dukaan ki 2 asal product photos se bana");
});

test("shop with 1 real photo fills remaining 2 slots from matched category theme", () => {
  const shop = { name: "Khan Shoes", category: "Other", customCategory: "Shoes" };
  const products = [
    { title: "Black Leather Loafer", price: 4200, stockStatus: "IN_STOCK", imageUrl: "/uploads/loafer.jpg" }
  ];
  const items = selectPosterShowcaseItems(shop, products);
  assert.equal(items.length, 3);
  assert.equal(items[0].isRealProduct, true);
  assert.match(items[1].imageUrl, /\/assets\/poster\/shoes-/);
  assert.match(items[2].imageUrl, /\/assets\/poster\/shoes-/);
  assert.match(summarizePosterShowcase(items, detectShopPosterTheme(shop)), /1 product photo \+ Shoes/);
});

test("formatPosterPrice handles valid and empty prices cleanly", () => {
  assert.equal(formatPosterPrice(1500), "Rs. 1,500");
  assert.equal(formatPosterPrice(0), "");
  assert.equal(formatPosterPrice(null), "");
});
