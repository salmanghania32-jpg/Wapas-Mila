import test from "node:test";
import assert from "node:assert/strict";
import {
  expandSearchTerms,
  filterAndSortProducts,
  buildSearchSuggestions,
  computeActiveFilterCount
} from "../public/bazaar-filter.js";

const SHOPS = [
  { id: "s1", name: "Ahmed Kiryana", city: "Shorkot", ratingAvg: 4.8, isOpen: true, deliveryFee: 0, verified: true },
  { id: "s2", name: "Mobile Hub", city: "Shorkot", ratingAvg: 4.1, isOpen: false, deliveryFee: 150, verified: true },
  { id: "s3", name: "Lahore Mart", city: "Lahore", ratingAvg: 3.4, isOpen: true, deliveryFee: 100, verified: true }
];

const PRODS = [
  { id: "p1", shopId: "s1", shopCity: "Shorkot", title: "Al-Noor Special Sugar 1kg", category: "Grocery & General", price: 110, originalPrice: 140, orderCount: 25, stockStatus: "IN_STOCK", imageUrl: "/a.jpg", createdAt: 100 },
  { id: "p2", shopId: "s2", shopCity: "Shorkot", title: "Wireless Earbuds Pro", category: "Mobile & Electronics", price: 1499, originalPrice: 2499, orderCount: 10, stockStatus: "IN_STOCK", imageUrl: "/b.jpg", createdAt: 300 },
  { id: "p3", shopId: "s1", shopCity: "Shorkot", title: "Chakki Atta 10kg", category: "Grocery & General", price: 1250, originalPrice: 0, orderCount: 40, stockStatus: "IN_STOCK", imageUrl: "/c.jpg", createdAt: 200 },
  { id: "p4", shopId: "s3", shopCity: "Lahore", title: "Running Sneakers Jogger", category: "Clothing & Fashion", price: 2200, originalPrice: 2800, orderCount: 5, stockStatus: "OUT_OF_STOCK", imageUrl: "/d.jpg", createdAt: 400 }
];

test("Roman Urdu synonyms match English product names", () => {
  assert.ok(expandSearchTerms("cheeni")[0].includes("sugar"));
  const res = filterAndSortProducts(PRODS, SHOPS, { search: "cheeni" });
  assert.deepEqual(res.map(p => p.id), ["p1"]);
});

test("price_asc, price_desc, bestseller, discount, and newest sorting work cleanly", () => {
  assert.deepEqual(filterAndSortProducts(PRODS, SHOPS, { sort: "price_asc" }).map(p => p.id), ["p1", "p3", "p2", "p4"]);
  assert.deepEqual(filterAndSortProducts(PRODS, SHOPS, { sort: "price_desc" }).map(p => p.id), ["p4", "p2", "p3", "p1"]);
  assert.deepEqual(filterAndSortProducts(PRODS, SHOPS, { sort: "bestseller" }).map(p => p.id), ["p3", "p1", "p2", "p4"]);
  assert.deepEqual(filterAndSortProducts(PRODS, SHOPS, { sort: "discount" })[0].id, "p2");
  assert.deepEqual(filterAndSortProducts(PRODS, SHOPS, { sort: "newest" })[0].id, "p4");
});

test("filters handle shoes alias, price range, open shops, free delivery, in-stock, and rating", () => {
  assert.deepEqual(filterAndSortProducts(PRODS, SHOPS, { category: "__SHOES__" }).map(p => p.id), ["p4"]);
  assert.deepEqual(filterAndSortProducts(PRODS, SHOPS, { minPrice: 100, maxPrice: 1300 }).map(p => p.id), ["p1", "p3"]);
  assert.deepEqual(filterAndSortProducts(PRODS, SHOPS, { onlyOpen: true, onlyInStock: true }).map(p => p.id).sort(), ["p1", "p3"]);
  assert.deepEqual(filterAndSortProducts(PRODS, SHOPS, { onlyFreeDel: true }).map(p => p.id).sort(), ["p1", "p3"]);
  assert.deepEqual(filterAndSortProducts(PRODS, SHOPS, { minRating: 4.5 }).map(p => p.id).sort(), ["p1", "p3"]);
});

test("buildSearchSuggestions and computeActiveFilterCount return crisp results", () => {
  const sug = buildSearchSuggestions("cheeni", PRODS);
  assert.equal(sug.length, 1);
  assert.equal(sug[0].price, 110);
  assert.equal(computeActiveFilterCount({ sort: "best" }), 0);
  assert.equal(computeActiveFilterCount({ sort: "price_asc", onlyOpen: true, maxPrice: 500 }), 3);
});
