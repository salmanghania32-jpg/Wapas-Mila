// Pure notification classification, celebration detection, and formatting helpers.
// Kept DOM-free so both browser modules and node:test suites can import it directly.

const APPROVAL_HINTS = /\b(approved|live|active|restored|verified|paid|added to balance)\b/i;
const NEGATIVE_HINTS = /\b(rejected|suspended|blocked|returned|failed|removed|ended|cancelled)\b/i;

export function classifyNotification(item = {}) {
  const type = String(item.type || "").toUpperCase();
  const title = String(item.title || "Update");
  const message = String(item.message || "");
  const combined = `${title} ${message}`;
  const isNegative = NEGATIVE_HINTS.test(type) || (NEGATIVE_HINTS.test(title) && !APPROVAL_HINTS.test(title));

  if (type === "SHOP_STATUS" || type === "SHOP_APPROVED" || type === "SHOP_PRO" || type === "SHOP_FEATURED") {
    if (!isNegative && (APPROVAL_HINTS.test(combined) || type !== "SHOP_STATUS")) {
      const isPro = type === "SHOP_PRO" || /\bpro\s+shop\b/i.test(title);
      const isFeat = type === "SHOP_FEATURED" || /\bfeatured\b/i.test(title);
      return {
        category: "approval",
        roleKey: "shop",
        badge: isPro ? "Pro Shop Active" : isFeat ? "Shop Featured" : "Shop Approved",
        celebrationTitle: isPro
          ? "Mubarak Ho! Pro Shop Active"
          : isFeat
            ? "Mubarak Ho! Your Shop is Featured"
            : "Mubarak Ho! Your Shop is Live",
        accent: "emerald",
        icon: "shop",
        ctaLabel: "Open My Shop",
        ctaHref: "shop-manager.html",
        isApproval: true,
        isCelebration: true,
        isPositive: true
      };
    }
    return {
      category: "approval",
      roleKey: "shop",
      badge: "Shop Update",
      celebrationTitle: title,
      accent: "rose",
      icon: "shop",
      ctaLabel: "View My Shop",
      ctaHref: "shop-manager.html",
      isApproval: true,
      isCelebration: false,
      isPositive: false
    };
  }

  if (type === "RESELLER_STATUS" || type === "RESELLER_APPROVED") {
    if (!isNegative && (APPROVAL_HINTS.test(combined) || type === "RESELLER_APPROVED")) {
      return {
        category: "approval",
        roleKey: "reseller",
        badge: "Reseller Approved",
        celebrationTitle: "Mubarak Ho! Reseller Approved",
        accent: "gold",
        icon: "reseller",
        ctaLabel: "Get My Referral Link",
        ctaHref: "partners.html#reseller",
        isApproval: true,
        isCelebration: true,
        isPositive: true
      };
    }
    return {
      category: "approval",
      roleKey: "reseller",
      badge: "Reseller Update",
      celebrationTitle: title,
      accent: "rose",
      icon: "reseller",
      ctaLabel: "Open Reseller Hub",
      ctaHref: "partners.html#reseller",
      isApproval: true,
      isCelebration: false,
      isPositive: false
    };
  }

  if (type === "PARTNER_STATUS" || type === "PARTNER_APPROVED") {
    if (!isNegative && (APPROVAL_HINTS.test(combined) || type === "PARTNER_APPROVED")) {
      return {
        category: "approval",
        roleKey: "partner",
        badge: "Partner Approved",
        celebrationTitle: "Mubarak Ho! Partner Approved",
        accent: "teal",
        icon: "partner",
        ctaLabel: "Open Partner Workspace",
        ctaHref: "partners.html#partner",
        isApproval: true,
        isCelebration: true,
        isPositive: true
      };
    }
    return {
      category: "approval",
      roleKey: "partner",
      badge: "Partner Update",
      celebrationTitle: title,
      accent: "rose",
      icon: "partner",
      ctaLabel: "View Application",
      ctaHref: "partners.html#partner",
      isApproval: true,
      isCelebration: false,
      isPositive: false
    };
  }

  if (type === "DEAL_STATUS") {
    const isLive = !isNegative && APPROVAL_HINTS.test(combined);
    return {
      category: "earnings",
      roleKey: "deal",
      badge: isLive ? "Deal Live" : "Deal Update",
      celebrationTitle: isLive ? "Mubarak Ho! Your Deal is Live" : title,
      accent: isLive ? "gold" : "slate",
      icon: "deal",
      ctaLabel: isLive ? "See Live Deal" : "Manage Deals",
      ctaHref: isLive ? "shops.html" : "shop-manager.html",
      isApproval: isLive,
      isCelebration: isLive,
      isPositive: isLive
    };
  }

  if (type === "COMMISSION_APPROVED" || type === "COMMISSION_PAID" || type === "WITHDRAWAL_PAID") {
    const isPaid = type.endsWith("_PAID");
    return {
      category: "earnings",
      roleKey: "reseller",
      badge: isPaid ? "Payout Sent" : "Commission Added",
      celebrationTitle: isPaid ? "Alhamdulillah! Payout Sent" : "Mubarak Ho! Commission Added",
      accent: "gold",
      icon: "coin",
      ctaLabel: "Open Wallet",
      ctaHref: "partners.html#reseller",
      isApproval: false,
      isCelebration: true,
      isPositive: true
    };
  }

  if (type === "REFERRAL_ORDER_PENDING" || type === "NEW_SHOP_ORDER") {
    const isShopOrder = type === "NEW_SHOP_ORDER";
    return {
      category: "earnings",
      roleKey: isShopOrder ? "shop" : "reseller",
      badge: isShopOrder ? "New Order" : "Referral Order",
      celebrationTitle: isShopOrder ? "New Order Received!" : "Referral Order Placed!",
      accent: "emerald",
      icon: "bag",
      ctaLabel: isShopOrder ? "View Orders" : "Track Earnings",
      ctaHref: isShopOrder ? "shop-manager.html" : "partners.html#reseller",
      isApproval: false,
      isCelebration: true,
      isPositive: true
    };
  }

  if (type === "PAYMENT_STATUS") {
    const ok = !isNegative && APPROVAL_HINTS.test(combined);
    return {
      category: "earnings",
      roleKey: "payment",
      badge: ok ? "Payment Confirmed" : "Payment Update",
      celebrationTitle: ok ? "Mubarak Ho! Payment Approved" : title,
      accent: ok ? "emerald" : "rose",
      icon: "check",
      ctaLabel: "View Earn Hub",
      ctaHref: "earn.html",
      isApproval: ok,
      isCelebration: ok,
      isPositive: ok
    };
  }

  if (type === "ACCOUNT_APPROVED" || type === "ACCOUNT_UNBLOCKED") {
    return {
      category: "approval",
      roleKey: "account",
      badge: "Account Approved",
      celebrationTitle: "Mubarak Ho! Account Approved",
      accent: "emerald",
      icon: "check",
      ctaLabel: "Open Workspace",
      ctaHref: "workspace.html",
      isApproval: true,
      isCelebration: true,
      isPositive: true
    };
  }

  if (type === "POST_APPROVED") {
    return {
      category: "approval",
      roleKey: "post",
      badge: "Post Live",
      celebrationTitle: "Your Post is Live!",
      accent: "emerald",
      icon: "check",
      ctaLabel: "View My Posts",
      ctaHref: "workspace.html#posts",
      isApproval: true,
      isCelebration: true,
      isPositive: true
    };
  }

  return {
    category: "general",
    roleKey: "general",
    badge: "Update",
    celebrationTitle: title,
    accent: isNegative ? "rose" : "slate",
    icon: "bell",
    ctaLabel: "Open Workspace",
    ctaHref: "workspace.html#notifications",
    isApproval: false,
    isCelebration: false,
    isPositive: !isNegative
  };
}

export function filterNotifications(items = [], tab = "all") {
  const list = Array.isArray(items) ? items : [];
  if (tab === "approvals") {
    return list.filter(n => classifyNotification(n).category === "approval");
  }
  if (tab === "earnings") {
    return list.filter(n => classifyNotification(n).category === "earnings");
  }
  return list;
}

export function findNewApprovalCelebrations(items = [], seenIds = [], { maxItems = 3, unreadOnly = true } = {}) {
  const seen = seenIds instanceof Set ? seenIds : new Set(Array.isArray(seenIds) ? seenIds : []);
  const out = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || !item.id || seen.has(item.id)) continue;
    if (unreadOnly && item.read) continue;
    const meta = classifyNotification(item);
    if (meta.isCelebration && meta.isPositive) {
      out.push({ item, meta });
      if (out.length >= maxItems) break;
    }
  }
  return out;
}

export function formatRelativeTime(ms, nowMs = Date.now()) {
  const ts = Number(ms) || 0;
  if (!ts) return "Just now";
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 45) return "Just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay === 1) return "Yesterday";
  if (diffDay < 7) return `${diffDay}d ago`;
  try {
    return new Date(ts).toLocaleDateString("en-PK", { day: "numeric", month: "short" });
  } catch {
    return "Earlier";
  }
}

export function formatBadgeCount(count) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (n === 0) return "";
  if (n > 9) return "9+";
  return String(n);
}
