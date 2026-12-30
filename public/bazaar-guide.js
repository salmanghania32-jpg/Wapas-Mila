import {
  estimateResellerEarnings,
  estimatePartnerEarnings,
  formatRs
} from "./bazaar-guide-logic.js";

const $ = s => document.querySelector(s);

function updateResellerCalc() {
  const ordersEl = $("#calcResOrders");
  const rateEl = $("#calcResRate");
  if (!ordersEl || !rateEl) return;
  const est = estimateResellerEarnings(Number(ordersEl.value), Number(rateEl.value));
  if ($("#calcResOrdersVal")) $("#calcResOrdersVal").textContent = String(est.orders);
  if ($("#calcResRateVal")) $("#calcResRateVal").textContent = formatRs(rateEl.value);
  if ($("#calcResTierBadge")) {
    $("#calcResTierBadge").textContent = est.bonusPct > 0
      ? `${est.tier} · +${est.bonusPct}%`
      : `${est.tier} · Base`;
  }
  if ($("#calcResPerOrder")) $("#calcResPerOrder").textContent = formatRs(est.effectivePerOrder);
  if ($("#calcResTotal")) $("#calcResTotal").textContent = formatRs(est.totalRs);
  if ($("#calcResWithdrawNote")) {
    $("#calcResWithdrawNote").textContent = est.canWithdraw
      ? "Withdrawal ready (Rs. 500 se zyada hai). Asal commission product/dukaan ke mutabiq set hota hai."
      : `Withdrawal ke liye ${formatRs(500 - est.totalRs)} aur darkar hain (minimum Rs. 500).`;
  }
}

function updatePartnerCalc() {
  const shopsEl = $("#calcParShops");
  const dealsEl = $("#calcParDeals");
  const teamEl = $("#calcParTeam");
  if (!shopsEl || !dealsEl || !teamEl) return;
  const est = estimatePartnerEarnings({
    activeShops: Number(shopsEl.value),
    dealsClosed: Number(dealsEl.value),
    teamCommissionRs: Number(teamEl.value)
  });
  if ($("#calcParShopsVal")) $("#calcParShopsVal").textContent = String(est.shops);
  if ($("#calcParDealsVal")) $("#calcParDealsVal").textContent = String(est.deals);
  if ($("#calcParTeamVal")) $("#calcParTeamVal").textContent = formatRs(teamEl.value);
  if ($("#calcParTierBadge")) $("#calcParTierBadge").textContent = est.tier;
  if ($("#calcParShopOut")) $("#calcParShopOut").textContent = formatRs(est.shopBonusRs);
  if ($("#calcParDealOut")) $("#calcParDealOut").textContent = formatRs(est.dealBonusRs);
  if ($("#calcParTotal")) $("#calcParTotal").textContent = formatRs(est.totalRs);
  if ($("#calcParTeamNote")) {
    $("#calcParTeamNote").textContent = `Team 10% hissa shamil: ${formatRs(est.teamShareRs)}. ${
      est.canWithdraw
        ? "Withdrawal ready (Rs. 500 se zyada hai)."
        : "Minimum withdrawal Rs. 500."
    }`;
  }
}

["calcResOrders", "calcResRate"].forEach(id => {
  $("#" + id)?.addEventListener("input", updateResellerCalc);
});
["calcParShops", "calcParDeals", "calcParTeam"].forEach(id => {
  $("#" + id)?.addEventListener("input", updatePartnerCalc);
});

updateResellerCalc();
updatePartnerCalc();
