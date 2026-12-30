export const RESELLER_TIERS = [
  { name: "Bronze", minOrders: 0, bonusPct: 0 },
  { name: "Silver", minOrders: 5, bonusPct: 10 },
  { name: "Gold", minOrders: 15, bonusPct: 15 }
];

export const PARTNER_TIERS = [
  { name: "Bronze Partner", minShops: 0 },
  { name: "Silver Partner", minShops: 3 },
  { name: "Gold Partner", minShops: 8 },
  { name: "Diamond Partner", minShops: 15 }
];

export const PARTNER_SHOP_MONTHLY_BONUS = 200;
export const PARTNER_DEAL_BONUS = 150;
export const MIN_WITHDRAWAL_RS = 500;
export const BASE_EXAMPLE_COMMISSION_RS = 100;

export function getResellerTier(deliveredOrders) {
  const count = Math.max(0, Math.floor(Number(deliveredOrders) || 0));
  let active = RESELLER_TIERS[0];
  for (const tier of RESELLER_TIERS) {
    if (count >= tier.minOrders) active = tier;
  }
  return active;
}

export function getPartnerTier(activeShops) {
  const count = Math.max(0, Math.floor(Number(activeShops) || 0));
  let active = PARTNER_TIERS[0];
  for (const tier of PARTNER_TIERS) {
    if (count >= tier.minShops) active = tier;
  }
  return active;
}

export function estimateResellerEarnings(deliveredOrders, commissionPerOrder = BASE_EXAMPLE_COMMISSION_RS) {
  const orders = Math.max(0, Math.floor(Number(deliveredOrders) || 0));
  const basePerOrder = Math.max(0, Number(commissionPerOrder) || BASE_EXAMPLE_COMMISSION_RS);
  const tier = getResellerTier(orders);
  const effectivePerOrder = Math.round(basePerOrder * (1 + tier.bonusPct / 100));
  const totalRs = orders * effectivePerOrder;
  return {
    orders,
    tier: tier.name,
    bonusPct: tier.bonusPct,
    effectivePerOrder,
    totalRs,
    canWithdraw: totalRs >= MIN_WITHDRAWAL_RS
  };
}

export function estimatePartnerEarnings({ activeShops = 0, dealsClosed = 0, teamCommissionRs = 0 } = {}) {
  const shops = Math.max(0, Math.floor(Number(activeShops) || 0));
  const deals = Math.max(0, Math.floor(Number(dealsClosed) || 0));
  const teamPool = Math.max(0, Number(teamCommissionRs) || 0);
  const tier = getPartnerTier(shops);
  const shopBonusRs = shops * PARTNER_SHOP_MONTHLY_BONUS;
  const dealBonusRs = deals * PARTNER_DEAL_BONUS;
  const teamShareRs = Math.round(teamPool * 0.1);
  const totalRs = shopBonusRs + dealBonusRs + teamShareRs;
  return {
    shops,
    deals,
    tier: tier.name,
    shopBonusRs,
    dealBonusRs,
    teamShareRs,
    totalRs,
    canWithdraw: totalRs >= MIN_WITHDRAWAL_RS
  };
}

export function formatRs(amount) {
  const num = Math.max(0, Math.round(Number(amount) || 0));
  return `Rs. ${num.toLocaleString("en-PK")}`;
}
