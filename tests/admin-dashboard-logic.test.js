import test from "node:test";
import assert from "node:assert/strict";
import {
  formatRs,
  computePercentDelta,
  computeSalesAnalyticsSeries,
  computeOrderStatusBreakdown,
  buildApprovalQueueItems,
  buildLiveActivityFeed,
  buildTopShopsAndProducts,
  computeDashboardKpis
} from "../public/admin-dashboard-logic.js";

const NOW = new Date("2026-12-30T10:00:00Z").getTime();
const DAY = 24 * 60 * 60 * 1000;

test("formatRs always uses Rs. and never Indian rupee symbol", () => {
  assert.equal(formatRs(12450), "Rs. 12,450");
  assert.equal(formatRs(0), "Rs. 0");
  assert.equal(formatRs(2899).includes("₹"), false);
});

test("computePercentDelta returns null when prior week is zero (no fake %)", () => {
  assert.equal(computePercentDelta(5000, 0), null);
  assert.equal(computePercentDelta(120, 100), 20);
  assert.equal(computePercentDelta(80, 100), -20);
});

test("computeSalesAnalyticsSeries aggregates real weeklyBars fallback", () => {
  const series = computeSalesAnalyticsSeries({
    weeklyBars: [
      { label: "Peer", count: 2 },
      { label: "Mangal", count: 5 },
      { label: "Budh", count: 3 },
      { label: "Jumeraat", count: 4 },
      { label: "Jummah", count: 8 },
      { label: "Hafta", count: 1 },
      { label: "Itwar", count: 6 }
    ],
    nowMs: NOW
  });
  assert.equal(series.length, 7);
  assert.equal(series.reduce((s, b) => s + b.orders, 0), 29);
  assert.equal(series[4].dayLabel, "Jummah");
});

test("computeOrderStatusBreakdown computes Delivered, Pending, Cancelled percentages", () => {
  const res = computeOrderStatusBreakdown({
    orders: [
      { status: "DELIVERED" },
      { status: "DELIVERED" },
      { status: "NEW" },
      { status: "CANCELLED" }
    ]
  });
  assert.equal(res.total, 4);
  assert.equal(res.delivered, 2);
  assert.equal(res.pending, 1);
  assert.equal(res.cancelled, 1);
  assert.equal(res.deliveredPct, 50);
  assert.equal(res.pendingPct, 25);
  assert.equal(res.cancelledPct, 25);
});

test("buildApprovalQueueItems groups Deals, Shops, Resellers, Withdrawals, Lost Posts with discount & priority", () => {
  const { items, counts } = buildApprovalQueueItems({
    deals: [{ id: "d1", title: "Dalda Ghee", shopName: "Metro", originalPrice: 3250, dealPrice: 2899, status: "PENDING", createdAt: NOW - 8 * 3600000 }],
    shops: [{ id: "s1", name: "Ahmed Kiryana", city: "Shorkot", status: "PENDING", createdAt: NOW - 3600000 }],
    resellers: [{ id: "r1", fullName: "Ali Raza", city: "Shorkot", status: "PENDING_ADMIN", createdAt: NOW - 3600000 }],
    withdrawals: [{ id: "w1", fullName: "Usman", amount: 2500, method: "Easypaisa", status: "PENDING", createdAt: NOW - 1800000 }],
    posts: [{ id: "p1", type: "LOST", title: "CNIC Card", city: "Shorkot", status: "PENDING", createdAt: NOW - 900000 }],
    nowMs: NOW
  });
  assert.equal(counts.all, 5);
  assert.equal(counts.deals, 1);
  assert.equal(counts.shops, 1);
  assert.equal(counts.resellers, 1);
  assert.equal(counts.withdrawals, 1);
  assert.equal(counts.lost, 1);

  const deal = items.find(i => i.id === "d1");
  assert.equal(deal.discountPct, 11);
  assert.equal(deal.priority, "High");
  const wd = items.find(i => i.id === "w1");
  assert.equal(wd.priority, "High");
});

test("buildLiveActivityFeed & buildTopShopsAndProducts order accurately", () => {
  const feed = buildLiveActivityFeed({
    orders: [{ id: "ord_123456", totalAmount: 4500, buyerCity: "Shorkot", createdAt: NOW - 120000 }],
    posts: [{ id: "p1", type: "LOST", title: "Wallet", city: "Jhang", createdAt: NOW - 60000 }],
    nowMs: NOW
  });
  assert.equal(feed[0].kind, "lost");
  assert.equal(feed[1].kind, "order");

  const { topShops, topProducts } = buildTopShopsAndProducts({
    reportShops: [
      { id: "s1", name: "Ahmed Kiryana", city: "Shorkot", totalSales: 50000, deliveredOrders: 20 },
      { id: "s2", name: "Madina Mart", city: "Jhang", totalSales: 25000, deliveredOrders: 10 }
    ],
    orders: [
      { productTitle: "Cheeni 5kg", shopName: "Ahmed Kiryana", unitPrice: 750, totalAmount: 1500, quantity: 2, status: "DELIVERED" },
      { productTitle: "Atta 10kg", shopName: "Madina Mart", unitPrice: 1200, totalAmount: 1200, quantity: 1, status: "DELIVERED" }
    ]
  });
  assert.equal(topShops[0].name, "Ahmed Kiryana");
  assert.equal(topShops[0].pct, 100);
  assert.equal(topShops[1].pct, 50);
  assert.equal(topProducts[0].title, "Cheeni 5kg");
  assert.equal(topProducts[0].sold, 2);
});

test("computeDashboardKpis combines real counts across Bazaar & Lost and Found", () => {
  const kpis = computeDashboardKpis({
    reportShops: [{ id: "s1", name: "Shop A", totalSales: 12000, deliveredOrders: 6 }],
    deals: [{ id: "d1", status: "PENDING", createdAt: NOW - 1000 }],
    shops: [{ id: "s2", status: "PENDING", createdAt: NOW - 1000 }],
    returnedItems: [{ id: "ret1", returnedAt: NOW - DAY }],
    pendingMembersCount: 2,
    nowMs: NOW
  });
  assert.equal(kpis.totalSale, 12000);
  assert.equal(kpis.totalOrders, 6);
  assert.equal(kpis.totalPending, 4); // 1 deal + 1 shop + 2 pending members
  assert.equal(kpis.returnedCount, 1);
  assert.equal(kpis.saleDeltaPct, null);
});
