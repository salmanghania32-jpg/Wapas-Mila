// Admin Manual Payout Queue & Ledger panel (zero automatic transfers).
// Manages payout requests, Rs. 500 -> Rs. 150 onboarding claims, shop prepaid top-ups,
// and reseller self-delivery COD orders with 48-hour hold verification.

export function createAdminPayoutQueue({ api, h, toast }) {
  const $ = s => document.querySelector(s);
  const fmtPkr = n => `Rs. ${Math.max(0, Math.round(Number(n) || 0)).toLocaleString("en-PK")}`;
  const fmtTime = ms => (ms ? new Date(ms).toLocaleString() : "-");

  let cache = null;
  let wired = false;

  const setBusy = (btn, text) => {
    if (!btn) return () => {};
    const prev = btn.textContent;
    btn.disabled = true;
    btn.textContent = text;
    return () => {
      btn.disabled = false;
      btn.textContent = prev;
    };
  };

  function statusBadge(status) {
    const st = String(status || "").toLowerCase();
    const map = {
      requested: { label: "Requested", cls: "is-pend" },
      paid: { label: "Paid", cls: "is-ok" },
      rejected: { label: "Rejected", cls: "is-bad" },
      pending_approval: { label: "Pending Approval", cls: "is-pend" },
      approved_unpaid: { label: "Approved (Credited)", cls: "is-ok" },
      pending: { label: "Pending Check", cls: "is-pend" },
      approved: { label: "Approved", cls: "is-ok" },
      pending_delivery: { label: "Pending Delivery", cls: "is-pend" },
      delivered_hold: { label: "Delivered · 48h Hold", cls: "is-hold" },
      settled: { label: "Settled", cls: "is-ok" },
      cancelled: { label: "Cancelled", cls: "is-bad" }
    };
    const info = map[st] || { label: st || "Unknown", cls: "is-pend" };
    return h("span", { class: `pq-status ${info.cls}` }, info.label);
  }

  function updateBadge(summary) {
    const badge = $("#payoutQueueTabBadge");
    if (!badge) return;
    const total =
      (Number(summary?.pendingPayouts) || 0) +
      (Number(summary?.pendingClaims) || 0) +
      (Number(summary?.pendingTopups) || 0) +
      (Number(summary?.pendingOrders) || 0);
    badge.textContent = String(total);
    badge.hidden = total <= 0;
  }

  function renderStats(summary) {
    const wrap = $("#pqStats");
    if (!wrap) return;
    const items = [
      ["Pending Payouts", String(summary?.pendingPayouts || 0), "is-warn"],
      ["Pending Claims", String(summary?.pendingClaims || 0), ""],
      ["Pending Top-ups", String(summary?.pendingTopups || 0), ""],
      ["Active COD Orders", String(summary?.pendingOrders || 0), ""],
      ["Platform Share Earned", fmtPkr(summary?.platformSharePkr || 0), "is-ok"],
      ["Total Paid Out", fmtPkr(summary?.totalPaidPkr || 0), "is-ok"]
    ];
    wrap.replaceChildren(...items.map(([label, value, cls]) =>
      h("div", { class: `admin-contact-stat pq-stat ${cls}` },
        h("span", {}, label),
        h("strong", {}, value)
      )
    ));
  }

  function renderPayoutRequests(list) {
    const wrap = $("#pqPayoutsWrap");
    if (!wrap) return;
    if (!list.length) {
      wrap.replaceChildren(h("p", { class: "hint" }, "No payout requests yet."));
      return;
    }

    const rows = list.map(po => {
      const isPending = po.status === "requested";
      const tidInput = h("input", {
        type: "text",
        class: "pq-tid-input",
        maxlength: "60",
        placeholder: "Outgoing Paid TID",
        value: po.paid_tid || ""
      });
      const markPaidBtn = h("button", { type: "button", class: "btn btn-sm" }, "Mark Paid");
      markPaidBtn.onclick = async () => {
        const paidTid = tidInput.value.trim();
        if (paidTid.length < 4) {
          toast("Enter the outgoing JazzCash or Easypaisa paid TID first.", true);
          tidInput.focus();
          return;
        }
        const restore = setBusy(markPaidBtn, "Saving...");
        try {
          await api(`/payout-requests/${encodeURIComponent(po.id)}/mark-paid`, "POST", { paid_tid: paidTid });
          toast(`Marked ${fmtPkr(po.amount_pkr)} paid to ${po.user_name}.`);
          await load();
        } catch (err) {
          toast(err.message || "Could not mark payout as paid.", true);
          restore();
        }
      };

      const rejectBtn = h("button", { type: "button", class: "btn btn-outline btn-sm" }, "Reject");
      rejectBtn.onclick = async () => {
        const restore = setBusy(rejectBtn, "Saving...");
        try {
          await api(`/payout-requests/${encodeURIComponent(po.id)}/reject`, "POST", {});
          toast(`Rejected payout request for ${po.user_name}.`);
          await load();
        } catch (err) {
          toast(err.message || "Could not reject payout request.", true);
          restore();
        }
      };

      const typeLabel = po.role === "partner" ? "Partner" : "Reseller";
      return h("tr", {},
        h("td", {}, h("span", { class: `pq-role ${po.role === "partner" ? "is-partner" : "is-reseller"}` }, typeLabel)),
        h("td", {},
          h("strong", {}, po.user_name || po.user_id || "-"),
          h("div", { class: "hint pq-sub" }, fmtTime(po.requested_at))
        ),
        h("td", {},
          h("strong", { class: "pq-mono" }, po.payout_number || "-"),
          h("div", { class: "hint pq-sub" }, po.payout_method || "JazzCash")
        ),
        h("td", { class: "pq-amt" }, fmtPkr(po.amount_pkr)),
        h("td", {}, statusBadge(po.status)),
        h("td", {},
          isPending
            ? h("div", { class: "pq-pay-actions" }, tidInput, markPaidBtn, rejectBtn)
            : h("div", { class: "hint pq-sub" },
                po.paid_tid ? `Paid TID: ${po.paid_tid}` : "—",
                po.paid_at ? h("div", {}, fmtTime(po.paid_at)) : null
              )
        )
      );
    });

    wrap.replaceChildren(
      h("div", { class: "table-wrap pq-table-wrap" },
        h("table", { class: "pq-table" },
          h("thead", {},
            h("tr", {},
              h("th", {}, "Type"),
              h("th", {}, "Name"),
              h("th", {}, "JazzCash / Easypaisa"),
              h("th", {}, "Amount (PKR)"),
              h("th", {}, "Status"),
              h("th", {}, "Outgoing Paid TID & Action")
            )
          ),
          h("tbody", {}, ...rows)
        )
      )
    );
  }

  function renderOnboardingClaims(list) {
    const wrap = $("#pqClaimsList");
    if (!wrap) return;
    if (!list.length) {
      wrap.replaceChildren(h("p", { class: "hint" }, "No Rs. 500 onboarding claims submitted yet."));
      return;
    }

    wrap.replaceChildren(...list.map(claim => {
      const isPending = claim.status === "pending_approval";
      const approveBtn = h("button", { type: "button", class: "btn btn-sm" }, "Approve");
      approveBtn.onclick = async () => {
        const restore = setBusy(approveBtn, "Approving...");
        try {
          const res = await api(`/onboarding-claims/${encodeURIComponent(claim.id)}/approve`, "POST", {});
          toast(res.alreadyProcessed
            ? "Claim was already approved (no double credit)."
            : `Approved! Partner credited ${fmtPkr(claim.partner_commission_pkr)}, platform share ${fmtPkr(claim.platform_share_pkr)}.`);
          await load();
        } catch (err) {
          toast(err.message || "Could not approve claim.", true);
          restore();
        }
      };

      const rejectBtn = h("button", { type: "button", class: "btn btn-outline btn-sm" }, "Reject");
      rejectBtn.onclick = async () => {
        const restore = setBusy(rejectBtn, "Rejecting...");
        try {
          await api(`/onboarding-claims/${encodeURIComponent(claim.id)}/reject`, "POST", {});
          toast("Onboarding claim rejected.");
          await load();
        } catch (err) {
          toast(err.message || "Could not reject claim.", true);
          restore();
        }
      };

      return h("article", { class: "admin-contact-card pq-card" },
        h("div", { class: "pq-card-head" },
          h("div", {},
            h("strong", {}, `${claim.shop_name || claim.shop_id} — ${fmtPkr(claim.fee_paid_pkr)}`),
            h("div", { class: "hint pq-sub" },
              `Method: ${claim.payment_method} · TID: ${claim.payment_tid} · Submitted ${fmtTime(claim.created_at)}`
            )
          ),
          statusBadge(claim.status)
        ),
        h("div", { class: "pq-meta-row" },
          h("span", {}, `Partner: ${claim.partner_name || (claim.partner_id ? claim.partner_id : "Direct (no partner)")}`),
          claim.partner_payout_number ? h("span", { class: "pq-mono" }, `Payout #: ${claim.partner_payout_number}`) : null,
          h("span", {}, `Partner Credit: ${fmtPkr(claim.partner_commission_pkr)}`),
          h("span", {}, `Platform Share: ${fmtPkr(claim.platform_share_pkr)}`)
        ),
        isPending ? h("div", { class: "acts" }, approveBtn, rejectBtn) : null
      );
    }));
  }

  function renderWalletTopups(list) {
    const wrap = $("#pqTopupsList");
    if (!wrap) return;
    if (!list.length) {
      wrap.replaceChildren(h("p", { class: "hint" }, "No shop prepaid wallet top-ups yet."));
      return;
    }

    wrap.replaceChildren(...list.map(t => {
      const isPending = t.status === "pending";
      const approveBtn = h("button", { type: "button", class: "btn btn-sm" }, "Approve & Credit");
      approveBtn.onclick = async () => {
        const restore = setBusy(approveBtn, "Approving...");
        try {
          const res = await api(`/wallet-topups/${encodeURIComponent(t.id)}/approve`, "POST", {});
          toast(res.alreadyProcessed
            ? "Top-up was already approved."
            : `Added ${fmtPkr(t.amount_pkr)} to ${t.shop_name || t.shop_id} prepaid wallet.`);
          await load();
        } catch (err) {
          toast(err.message || "Could not approve top-up.", true);
          restore();
        }
      };

      const rejectBtn = h("button", { type: "button", class: "btn btn-outline btn-sm" }, "Reject");
      rejectBtn.onclick = async () => {
        const restore = setBusy(rejectBtn, "Rejecting...");
        try {
          await api(`/wallet-topups/${encodeURIComponent(t.id)}/reject`, "POST", {});
          toast("Wallet top-up rejected.");
          await load();
        } catch (err) {
          toast(err.message || "Could not reject top-up.", true);
          restore();
        }
      };

      return h("article", { class: "admin-contact-card pq-card" },
        h("div", { class: "pq-card-head" },
          h("div", {},
            h("strong", {}, `${t.shop_name || t.shop_id} — ${fmtPkr(t.amount_pkr)}`),
            h("div", { class: "hint pq-sub" },
              `Method: ${t.payment_method} · TID: ${t.payment_tid} · ${fmtTime(t.created_at)}`
            )
          ),
          statusBadge(t.status)
        ),
        isPending ? h("div", { class: "acts" }, approveBtn, rejectBtn) : null
      );
    }));
  }

  function renderResellerOrders(list) {
    const wrap = $("#pqOrdersList");
    if (!wrap) return;
    if (!list.length) {
      wrap.replaceChildren(h("p", { class: "hint" }, "No reseller self-delivery COD orders yet."));
      return;
    }

    const nowMs = Date.now();
    wrap.replaceChildren(...list.map(ro => {
      const canHold = ro.status === "pending_delivery";
      const canSettle = ro.status === "pending_delivery" || ro.status === "delivered_hold";
      const canCancel = ro.status === "pending_delivery" || ro.status === "delivered_hold";
      const holdReady = ro.settle_after > 0 && nowMs >= ro.settle_after;
      const holdLabel = ro.status === "delivered_hold"
        ? (holdReady ? "48h return check complete — ready to settle" : `48h hold until ${fmtTime(ro.settle_after)}`)
        : "";

      const holdBtn = h("button", { type: "button", class: "btn btn-outline btn-sm" }, "Mark Delivered (48h Hold)");
      holdBtn.onclick = async () => {
        const restore = setBusy(holdBtn, "Updating...");
        try {
          await api(`/reseller-orders/${encodeURIComponent(ro.id)}/mark-delivered-hold`, "POST", {});
          toast(`Order ${ro.order_id} moved to 48-hour delivery hold.`);
          await load();
        } catch (err) {
          toast(err.message || "Could not update order.", true);
          restore();
        }
      };

      const settleBtn = h("button", { type: "button", class: "btn btn-sm" }, "Mark Delivered & Settle");
      settleBtn.onclick = async () => {
        const restore = setBusy(settleBtn, "Settling...");
        try {
          const res = await api(`/reseller-orders/${encodeURIComponent(ro.id)}/settle`, "POST", {});
          toast(res.alreadyProcessed
            ? "Order was already settled."
            : `Settled! ${fmtPkr(ro.margin_pkr)} moved to reseller available balance.`);
          await load();
        } catch (err) {
          toast(err.message || "Could not settle reseller order.", true);
          restore();
        }
      };

      const cancelBtn = h("button", { type: "button", class: "btn btn-outline btn-sm" }, "Cancel & Release Hold");
      cancelBtn.onclick = async () => {
        const restore = setBusy(cancelBtn, "Cancelling...");
        try {
          await api(`/reseller-orders/${encodeURIComponent(ro.id)}/cancel`, "POST", {});
          toast(`Order ${ro.order_id} cancelled and reserved margin released.`);
          await load();
        } catch (err) {
          toast(err.message || "Could not cancel order.", true);
          restore();
        }
      };

      return h("article", { class: "admin-contact-card pq-card" },
        h("div", { class: "pq-card-head" },
          h("div", {},
            h("strong", {}, `${ro.order_id} · ${ro.product_title || ro.product_id}`),
            h("div", { class: "hint pq-sub" },
              `Shop: ${ro.shop_name || ro.shop_id} · Reseller: ${ro.reseller_name || ro.reseller_id} · ${fmtTime(ro.created_at)}`
            )
          ),
          statusBadge(ro.status)
        ),
        h("div", { class: "pq-meta-row" },
          h("span", {}, `Base: ${fmtPkr(ro.base_price_pkr)}`),
          h("span", {}, `Resell COD: ${fmtPkr(ro.resell_price_pkr)}`),
          h("span", { class: "pq-margin" }, `Margin: ${fmtPkr(ro.margin_pkr)}`),
          ro.buyer_name ? h("span", {}, `Buyer: ${ro.buyer_name}${ro.buyer_phone ? ` (${ro.buyer_phone})` : ""}`) : null
        ),
        holdLabel ? h("p", { class: `hint pq-hold-note ${holdReady ? "is-ready" : ""}` }, holdLabel) : null,
        (canHold || canSettle || canCancel) ? h("div", { class: "acts" },
          canHold ? holdBtn : null,
          canSettle ? settleBtn : null,
          canCancel ? cancelBtn : null
        ) : null
      );
    }));
  }

  function renderShopWallets(list) {
    const wrap = $("#pqWalletsList");
    if (!wrap) return;
    if (!list.length) {
      wrap.replaceChildren(h("p", { class: "hint" }, "No shop commission wallets created yet."));
      return;
    }

    const rows = list.map(w => h("tr", {},
      h("td", {}, h("strong", {}, w.shop_name || w.shop_id)),
      h("td", { class: "pq-mono" }, fmtPkr(w.prepaid_balance_pkr)),
      h("td", { class: "pq-mono" }, fmtPkr(w.reserved_pkr)),
      h("td", { class: "pq-amt" }, fmtPkr(w.spendable_pkr)),
      h("td", {},
        h("span", { class: `pq-status ${w.reseller_orders_enabled ? "is-ok" : "is-bad"}` },
          w.reseller_orders_enabled ? "Enabled" : "Paused (< Rs. 200)"
        )
      )
    ));

    wrap.replaceChildren(
      h("div", { class: "table-wrap pq-table-wrap" },
        h("table", { class: "pq-table" },
          h("thead", {},
            h("tr", {},
              h("th", {}, "Shop"),
              h("th", {}, "Prepaid Balance"),
              h("th", {}, "Reserved"),
              h("th", {}, "Spendable"),
              h("th", {}, "Reseller Orders")
            )
          ),
          h("tbody", {}, ...rows)
        )
      )
    );
  }

  function render() {
    if (!cache) return;
    updateBadge(cache.summary);
    renderStats(cache.summary);
    renderPayoutRequests(cache.payoutRequests || []);
    renderOnboardingClaims(cache.claims || []);
    renderWalletTopups(cache.topups || []);
    renderResellerOrders(cache.resellerOrders || []);
    renderShopWallets(cache.shopWallets || []);
  }

  async function load() {
    if (!wired) {
      wired = true;
      $("#pqReloadBtn")?.addEventListener("click", () => {
        load().catch(e => toast(e.message || "Could not refresh payout queue.", true));
      });
    }
    const data = await api("/payout-ledger");
    cache = data;
    render();
    return data;
  }

  return { load };
}
