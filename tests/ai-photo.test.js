import test from "node:test";
import assert from "node:assert/strict";
import { guessCategoryFromText, cleanProductTitleFromText } from "../public/ai-photo.js";

test("guessCategoryFromText classifies Pakistani grocery products", () => {
  assert.equal(guessCategoryFromText("Al-Noor Special Cheeni 1kg Sugar"), "Grocery & General");
  assert.equal(guessCategoryFromText("Tapal Danedar Chai 900g"), "Grocery & General");
  assert.equal(guessCategoryFromText("Samsung A15 Back Cover"), "Mobile & Electronics");
  assert.equal(guessCategoryFromText("Panadol Extra 500mg tablet"), "Pharmacy & Health");
  assert.equal(guessCategoryFromText("Cotton Lawn Suit 3 Piece"), "Clothing & Fashion");
  assert.equal(guessCategoryFromText("Honda CG125 Brake Shoe"), "Bikes & Auto");
  assert.equal(guessCategoryFromText(""), "Grocery & General");
});

test("cleanProductTitleFromText extracts unit-bearing product names cleanly", () => {
  const ocr = "MADE IN PAKISTAN\nMRP Rs 145\nAl-Noor Cheeni 1kg\nNET WEIGHT";
  assert.equal(cleanProductTitleFromText(ocr), "Al-Noor Cheeni 1kg");
  assert.equal(cleanProductTitleFromText("", "IMG_20261228_Tapal-Tea-1kg.jpg"), "Tapal Tea 1kg");
  assert.equal(cleanProductTitleFromText("", "IMG_20261228_1234.jpg"), "");
});
