import assert from "node:assert/strict";
import { test } from "node:test";
import {
  classifyNotification,
  filterNotifications,
  findNewApprovalCelebrations,
  formatBadgeCount,
  formatRelativeTime
} from "../public/bell-logic.js";

test("classifyNotification distinguishes Shop, Reseller, Partner, Pro, and Order approvals accurately", () => {
  const shopApproved = classifyNotification({
    type: "SHOP_APPROVED",
    title: "Shop Approved: Lahore Mobile Hub",
    message: "Your shop is now live!"
  });
  assert.equal(shopApproved.badge, "Shop Approved");
  assert.equal(shopApproved.isCelebration, true);
  assert.equal(shopApproved.isPositive, true);
  assert.equal(shopApproved.ctaHref, "shop-manager.html");

  const resellerApproved = classifyNotification({
    type: "RESELLER_STATUS",
    title: "Reseller Workspace Approved!",
    message: "Your unique referral code WM-ALI01 is live."
  });
  assert.equal(resellerApproved.badge, "Reseller Approved");
  assert.equal(resellerApproved.accent, "gold");
  assert.equal(resellerApproved.ctaHref, "partners.html#reseller");

  const partnerApproved = classifyNotification({
    type: "PARTNER_STATUS",
    title: "Partner Application Approved!",
    message: "Your Partner Code is WM-P101."
  });
  assert.equal(partnerApproved.badge, "Partner Approved");
  assert.equal(partnerApproved.accent, "teal");
  assert.equal(partnerApproved.isCelebration, true);

  const shopRejected = classifyNotification({
    type: "SHOP_STATUS",
    title: "Shop Rejected: Test",
    message: "Could not be approved."
  });
  assert.equal(shopRejected.isCelebration, false);
  assert.equal(shopRejected.isPositive, false);
});

test("findNewApprovalCelebrations skips already-seen and read alerts", () => {
  const items = [
    { id: "n1", type: "SHOP_APPROVED", title: "Shop Approved", read: false },
    { id: "n2", type: "RESELLER_STATUS", title: "Reseller Workspace Approved!", read: false },
    { id: "n3", type: "PARTNER_APPROVED", title: "Partner Approved", read: true },
    { id: "n4", type: "SHOP_STATUS", title: "Shop Rejected", read: false }
  ];
  const found = findNewApprovalCelebrations(items, new Set(["n1"]));
  assert.equal(found.length, 1);
  assert.equal(found[0].item.id, "n2");
});

test("filterNotifications groups notifications into All, Approvals, and Orders & Pay", () => {
  const items = [
    { id: "1", type: "SHOP_APPROVED", title: "Shop Approved" },
    { id: "2", type: "NEW_SHOP_ORDER", title: "New Order" },
    { id: "3", type: "ADMIN_NOTICE", title: "Notice" }
  ];
  assert.equal(filterNotifications(items, "all").length, 3);
  assert.equal(filterNotifications(items, "approvals").length, 1);
  assert.equal(filterNotifications(items, "earnings").length, 1);
});

test("formatRelativeTime and formatBadgeCount format cleanly", () => {
  const now = 1_700_000_000_000;
  assert.equal(formatRelativeTime(now - 10_000, now), "Just now");
  assert.equal(formatRelativeTime(now - 5 * 60_000, now), "5m ago");
  assert.equal(formatRelativeTime(now - 3 * 3600_000, now), "3h ago");
  assert.equal(formatRelativeTime(now - 26 * 3600_000, now), "Yesterday");
  assert.equal(formatBadgeCount(0), "");
  assert.equal(formatBadgeCount(3), "3");
  assert.equal(formatBadgeCount(14), "9+");
});
