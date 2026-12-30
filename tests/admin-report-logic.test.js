import test from "node:test";
import assert from "node:assert/strict";
import {
  formatRs,
  getMonthKey,
  getPreviousMonthKey,
  rankShops,
  rankResellers,
  rankPartners,
  buildWeeklyOrderBars,
  sortReviewsForAdmin,
  buildAdminAlerts,
  buildMonthlyChampionsPayload,
  computeRatingStats,
  safeWhatsappHref,
  ROMAN_DAYS
} from "../public/admin-report-logic.js";

const NOW = Date.UTC(2026, 11, 29, 12, 0, 0); // Tue Dec 29, 2026 (PKT 17:00)

test("formatRs always uses Rs. and never uses Indian rupee symbol", () => {
  assert.equal(formatRs(92000), "Rs. 92,000");
  assert.equal(formatRs(0), "Rs. 0");
  assert.equal(formatRs(18500).includes("₹"), false);
  assert.equal(formatRs(-500), "-Rs. 500");
});

test("month key helpers handle January rollover cleanly", () => {
  assert.equal(getMonthKey(NOW), "2026-12");
  assert.equal(getPreviousMonthKey(NOW), "2026-11");
  const jan = Date.UTC(2027, 0, 2, 10, 0, 0);
  assert.equal(getPreviousMonthKey(jan), "2026-12");
});

test("rankShops counts DELIVERED orders only and flags weakest shop accurately", () => {
  const shops = [
    { id: "s1", name: "Ahmed Kiryana", city: "Shorkot", status: "APPROVED", whatsapp: "03001112233" },
    { id: "s2", name: "Fake Order Mart", city: "Jhang", status: "APPROVED", whatsapp: "03004445566" }
  ];
  const orders = [
    { shopId: "s1", status: "DELIVERED", totalAmount: 2000, createdAt: NOW - 1000, deliveredAt: NOW - 1000 },
    { shopId: "s1", status: "DELIVERED", totalAmount: 3500, createdAt: NOW - 2000, deliveredAt: NOW - 2000 },
    { shopId: "s2", status: "DELIVERED", totalAmount: 500, createdAt: NOW - 1000, deliveredAt: NOW - 1000 },
    { shopId: "s2", status: "RETURNED", totalAmount: 9000, createdAt: NOW - 1000, updatedAt: NOW - 1000 },
    { shopId: "s2", status: "RETURNED", totalAmount: 9000, createdAt: NOW - 1500, updatedAt: NOW - 1500 },
    { shopId: "s2", status: "CANCELLED", totalAmount: 9000, createdAt: NOW - 1800, updatedAt: NOW - 1800 }
  ];
  const reviews = [
    { shopId: "s1", stars: 5 },
    { shopId: "s1", stars: 4 },
    { shopId: "s2", stars: 1 }
  ];
  const res = rankShops({ shops, orders, reviews, warnings: [{ entityType: "shop", entityId: "s2" }], period: "week", nowMs: NOW });
  assert.equal(res.bestShop.id, "s1");
  assert.equal(res.bestShop.deliveredOrders, 2);
  assert.equal(res.bestShop.sale, 5500);
  assert.equal(res.bestShop.avgRating, 4.5);
  assert.equal(res.weakestShop.id, "s2");
  assert.equal(res.weakestShop.returnedCount, 2);
  assert.equal(res.weakestShop.warningCount, 1);
});

test("rankResellers ranks by delivered orders and splits Pending vs Paid Rs.", () => {
  const resellers = [
    { uid: "r1", code: "ALI1", fullName: "Ali Raza", city: "Shorkot" },
    { uid: "r2", code: "BIL2", fullName: "Bilal", city: "Jhang" }
  ];
  const orders = [
    { referralCode: "ALI1", status: "DELIVERED", deliveredAt: NOW - 1000 },
    { referralCode: "ALI1", status: "DELIVERED", deliveredAt: NOW - 2000 },
    { referralCode: "BIL2", status: "RETURNED", updatedAt: NOW - 1000 },
    { referralCode: "BIL2", status: "RETURNED", updatedAt: NOW - 2000 },
    { referralCode: "BIL2", status: "PENDING", createdAt: NOW - 3000 }
  ];
  const commissions = [
    { resellerUid: "r1", status: "PAID", amount: 3000 },
    { resellerUid: "r1", status: "APPROVED", amount: 1800 },
    { resellerUid: "r2", status: "CANCELLED", amount: 5000 }
  ];
  const res = rankResellers({ resellers, orders, commissions, period: "week", nowMs: NOW });
  assert.equal(res.bestReseller.uid, "r1");
  assert.equal(res.bestReseller.deliveredOrders, 2);
  assert.equal(res.bestReseller.paidAmount, 3000);
  assert.equal(res.bestReseller.pendingAmount, 1800);
  assert.equal(res.list[1].deliveredOrders, 0);
  assert.equal(res.list[1].pendingAmount, 0);
});

test("rankPartners aggregates brought shops, delivered orders, and Pending/Paid earnings", () => {
  const partners = [{ id: "p1", uid: "u1", partnerCode: "PRT-USMAN", fullName: "Usman", city: "Shorkot" }];
  const shops = [
    { id: "s1", referralCodeUsed: "PRT-USMAN" },
    { id: "s2", referralCodeUsed: "PRT-USMAN" },
    { id: "s3", referralCodeUsed: "OTHER" }
  ];
  const orders = [
    { shopId: "s1", status: "DELIVERED", deliveredAt: NOW - 1000 },
    { shopId: "s2", status: "DELIVERED", deliveredAt: NOW - 1000 },
    { shopId: "s2", status: "RETURNED", updatedAt: NOW - 1000 }
  ];
  const commissions = [
    { partnerId: "p1", status: "PAID", amount: 5000 },
    { partnerId: "p1", status: "PENDING", amount: 2200 }
  ];
  const res = rankPartners({ partners, shops, orders, commissions, period: "week", nowMs: NOW });
  assert.equal(res.bestPartner.shopsCount, 2);
  assert.equal(res.bestPartner.shopDeliveredOrders, 2);
  assert.equal(res.bestPartner.paidAmount, 5000);
  assert.equal(res.bestPartner.pendingAmount, 2200);
});

test("buildWeeklyOrderBars returns 7 Roman Urdu days and excludes returned/cancelled orders", () => {
  const day = 24 * 60 * 60 * 1000;
  const orders = [
    { status: "DELIVERED", createdAt: NOW },
    { status: "PENDING", createdAt: NOW - day },
    { status: "RETURNED", createdAt: NOW },
    { status: "CANCELLED", createdAt: NOW }
  ];
  const chart = buildWeeklyOrderBars(orders, NOW);
  assert.equal(chart.bars.length, 7);
  assert.equal(chart.total, 2);
  assert.ok(chart.bars.every(b => ROMAN_DAYS.includes(b.label)));
  assert.equal(chart.bars[6].count, 1);
  assert.equal(chart.bars[5].count, 1);
});

test("sortReviewsForAdmin places < 3 star reviews first in priority order", () => {
  const sorted = sortReviewsForAdmin([
    { id: "a", stars: 5, createdAt: 500 },
    { id: "b", stars: 2, createdAt: 100 },
    { id: "c", stars: 1, createdAt: 200 },
    { id: "d", stars: 4, createdAt: 600 }
  ]);
  assert.deepEqual(sorted.map(x => x.id), ["c", "b", "d", "a"]);
  assert.equal(sorted[0].isLow, true);
  assert.equal(sorted[3].isLow, false);
});

test("buildMonthlyChampionsPayload strips all PII and safeWhatsappHref formats PK numbers", () => {
  const payload = buildMonthlyChampionsPayload({
    monthKey: "2026-11",
    shopRank: { bestShop: { id: "s1", name: "Ahmed Kiryana", city: "Shorkot", deliveredOrders: 48, avgRating: 4.8, whatsapp: "03001112233" } },
    resellerRank: { bestReseller: { name: "Ali Raza", city: "Shorkot", deliveredOrders: 32, payoutNumber: "03009998877" } },
    partnerRank: { bestPartner: { name: "Usman Khan", city: "Jhang", shopsCount: 6, shopDeliveredOrders: 90, email: "x@y.com" } },
    publishedAt: NOW
  });
  assert.equal("whatsapp" in payload.bestShop, false);
  assert.equal("payoutNumber" in payload.bestReseller, false);
  assert.equal(payload.bestReseller.firstName, "Ali");
  assert.equal("email" in payload.bestPartner, false);
  assert.equal(payload.bestPartner.firstName, "Usman");
  assert.equal(safeWhatsappHref("0300-1234567", "Assalam o Alaikum"), "https://wa.me/923001234567?text=Assalam%20o%20Alaikum");
  assert.equal(safeWhatsappHref("invalid"), "");
  assert.deepEqual(computeRatingStats([{ stars: 5 }, { stars: 3 }]), { avgRating: 4, reviewCount: 2, lowStarCount: 0 });
});

test("buildAdminAlerts generates Laal Khabar items for approvals, holds, low reviews, and feedback", () => {
  const alerts = buildAdminAlerts({
    shops: [{ status: "PENDING" }],
    resellers: [{ payoutHold: true }],
    partners: [],
    orders: Array.from({ length: 8 }, () => ({ buyerPhone: "03001234567", status: "PENDING" })),
    reviews: [{ stars: 2, adminReply: "" }],
    feedback: [{ adminReply: "" }]
  });
  assert.equal(alerts.length, 5);
});
