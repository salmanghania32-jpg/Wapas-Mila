import {
  formatRs,
  formatCompactRs,
  computeDashboardKpis,
  computeOrderStatusBreakdown,
  buildLiveActivityFeed,
  buildTopShopsAndProducts,
  isApprovedStatus,
  toMs
} from "./admin-dashboard-logic.js";

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(tag, attrs = {}, children = []) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== null && v !== undefined) el.setAttribute(k, String(v));
  }
  for (const c of children) {
    if (c) el.append(c);
  }
  return el;
}

function buildSparkline(values, color, gradId) {
  const pts = Array.isArray(values) && values.length >= 2 ? values.map(n => Math.max(0, Number(n) || 0)) : [0, 0, 0, 0, 0, 0, 0];
  const max = Math.max(1, ...pts);
  const w = 112;
  const h = 42;
  const padY = 5;
  const stepX = w / (pts.length - 1);
  const coords = pts.map((v, i) => [
    Math.round(i * stepX * 10) / 10,
    Math.round((h - padY - ((v / max) * (h - padY * 2))) * 10) / 10
  ]);
  const lineD = coords.map((p, i) => `${i === 0 ? "M" : "L"}${p[0]},${p[1]}`).join(" ");
  const areaD = `${lineD} L${w},${h} L0,${h} Z`;

  return svgEl("svg", { viewBox: `0 0 ${w} ${h}`, class: "wmad-spark", "aria-hidden": "true" }, [
    svgEl("defs", {}, [
      svgEl("linearGradient", { id: gradId, x1: "0", y1: "0", x2: "0", y2: "1" }, [
        svgEl("stop", { offset: "0%", "stop-color": color, "stop-opacity": "0.32" }),
        svgEl("stop", { offset: "100%", "stop-color": color, "stop-opacity": "0.02" })
      ])
    ]),
    svgEl("path", { d: areaD, fill: `url(#${gradId})` }),
    svgEl("path", { d: lineD, fill: "none", stroke: color, "stroke-width": "2.2", "stroke-linecap": "round", "stroke-linejoin": "round" })
  ]);
}

function buildSmoothPath(coords) {
  if (!coords.length) return "";
  if (coords.length === 1) return `M${coords[0][0]},${coords[0][1]}`;
  let d = `M${coords[0][0]},${coords[0][1]}`;
  for (let i = 1; i < coords.length; i++) {
    const prev = coords[i - 1];
    const cur = coords[i];
    const cx = ((prev[0] + cur[0]) / 2).toFixed(1);
    d += ` C${cx},${prev[1]} ${cx},${cur[1]} ${cur[0]},${cur[1]}`;
  }
  return d;
}

function renderSalesAnalyticsChart(host, series, h) {
  if (!host) return;
  host.replaceChildren();
  const data = Array.isArray(series) && series.length ? series : [];
  const totalSales = data.reduce((s, b) => s + (b.sales || 0), 0);
  const totalOrders = data.reduce((s, b) => s + (b.orders || 0), 0);

  if (totalSales === 0 && totalOrders === 0) {
    host.append(h("div", { class: "wmad-chart-empty" },
      h("strong", {}, "Abhi pichle 7 din me koi order record nahi hai"),
      h("span", {}, "Jaise hi naya order ya sale aayegi, yahan live graph ban jayega.")
    ));
    return;
  }

  const w = 640;
  const ch = 228;
  const padL = 56;
  const padR = 20;
  const padT = 22;
  const padB = 34;
  const plotW = w - padL - padR;
  const plotH = ch - padT - padB;
  const maxSale = Math.max(100, ...data.map(d => d.sales || 0));
  const maxOrd = Math.max(4, ...data.map(d => d.orders || 0));
  const stepX = data.length > 1 ? plotW / (data.length - 1) : plotW;

  const saleCoords = data.map((d, i) => [
    Math.round((padL + i * stepX) * 10) / 10,
    Math.round((padT + plotH - ((d.sales || 0) / maxSale) * plotH) * 10) / 10
  ]);
  const ordCoords = data.map((d, i) => [
    Math.round((padL + i * stepX) * 10) / 10,
    Math.round((padT + plotH - ((d.orders || 0) / maxOrd) * plotH) * 10) / 10
  ]);

  const saleLine = buildSmoothPath(saleCoords);
  const saleArea = `${saleLine} L${saleCoords[saleCoords.length - 1][0]},${padT + plotH} L${saleCoords[0][0]},${padT + plotH} Z`;
  const ordLine = buildSmoothPath(ordCoords);

  const svgKids = [
    svgEl("defs", {}, [
      svgEl("linearGradient", { id: "wmadSaleGrad", x1: "0", y1: "0", x2: "0", y2: "1" }, [
        svgEl("stop", { offset: "0%", "stop-color": "#0EA85D", "stop-opacity": "0.28" }),
        svgEl("stop", { offset: "100%", "stop-color": "#0EA85D", "stop-opacity": "0.02" })
      ])
    ])
  ];

  // Grid lines & Y labels
  for (let g = 0; g <= 4; g++) {
    const gy = padT + (plotH * g) / 4;
    const val = Math.round(maxSale * (1 - g / 4));
    svgKids.push(svgEl("line", { x1: padL, y1: gy, x2: w - padR, y2: gy, stroke: "#E6EFEA", "stroke-dasharray": g === 4 ? "none" : "4 4" }));
    const label = svgEl("text", { x: padL - 10, y: gy + 4, "text-anchor": "end", fill: "#60756A", "font-size": "11", "font-weight": "600" });
    label.textContent = totalSales > 0 ? formatCompactRs(val).replace("Rs. ", "") : String(Math.round(maxOrd * (1 - g / 4)));
    svgKids.push(label);
  }

  if (totalSales > 0) {
    svgKids.push(svgEl("path", { d: saleArea, fill: "url(#wmadSaleGrad)" }));
    svgKids.push(svgEl("path", { d: saleLine, fill: "none", stroke: "#0B8F4E", "stroke-width": "3", "stroke-linecap": "round" }));
  }
  svgKids.push(svgEl("path", { d: ordLine, fill: "none", stroke: "#E0A82E", "stroke-width": "2.4", "stroke-linecap": "round" }));

  const tooltip = h("div", { class: "wmad-chart-tip", hidden: true });
  const wrap = h("div", { class: "wmad-chart-wrap" });

  data.forEach((d, i) => {
    const xLabel = svgEl("text", { x: saleCoords[i][0], y: ch - 10, "text-anchor": "middle", fill: "#53695E", "font-size": "11", "font-weight": "700" });
    xLabel.textContent = d.dayLabel;
    svgKids.push(xLabel);

    const dotS = totalSales > 0 ? svgEl("circle", { cx: saleCoords[i][0], cy: saleCoords[i][1], r: "4.5", fill: "#FFFFFF", stroke: "#0B8F4E", "stroke-width": "2.5" }) : null;
    const dotO = svgEl("circle", { cx: ordCoords[i][0], cy: ordCoords[i][1], r: "4", fill: "#FFFFFF", stroke: "#D99A18", "stroke-width": "2.2" });
    if (dotS) svgKids.push(dotS);
    svgKids.push(dotO);

    const hit = svgEl("rect", {
      x: Math.max(padL - 8, saleCoords[i][0] - stepX / 2),
      y: padT,
      width: Math.max(24, stepX),
      height: plotH + 6,
      fill: "transparent",
      style: "cursor:pointer"
    });
    const showTip = () => {
      tooltip.replaceChildren(
        h("strong", {}, `${d.dayLabel} • ${d.dateLabel}`),
        h("span", { class: "is-sale" }, `Sale: ${formatRs(d.sales)}`),
        h("span", { class: "is-ord" }, `${d.orders} Order`)
      );
      tooltip.hidden = false;
      const pct = Math.min(82, Math.max(12, (saleCoords[i][0] / w) * 100));
      tooltip.style.left = `${pct}%`;
    };
    hit.addEventListener("mouseenter", showTip);
    hit.addEventListener("click", showTip);
    svgKids.push(hit);
  });

  wrap.addEventListener("mouseleave", () => { tooltip.hidden = true; });
  wrap.append(svgEl("svg", { viewBox: `0 0 ${w} ${ch}`, class: "wmad-area-svg", role: "img", "aria-label": "Sales Analytics 7 days chart" }, svgKids), tooltip);
  host.append(wrap);
}

function renderOrderDonutChart(host, breakdown, h) {
  if (!host) return;
  host.replaceChildren();
  const { delivered, pending, cancelled, total, deliveredPct, pendingPct, cancelledPct } = breakdown;

  const r = 56;
  const c = 2 * Math.PI * r;
  const segs = [
    { val: delivered, color: "#0B9B54" },
    { val: pending, color: "#E3A72A" },
    { val: cancelled, color: "#E14949" }
  ];

  const circles = [
    svgEl("circle", { cx: "74", cy: "74", r: String(r), fill: "none", stroke: "#EEF4F0", "stroke-width": "18" })
  ];
  if (total > 0) {
    let offset = 0;
    for (const seg of segs) {
      if (seg.val <= 0) continue;
      const len = (seg.val / total) * c;
      circles.push(svgEl("circle", {
        cx: "74", cy: "74", r: String(r), fill: "none",
        stroke: seg.color, "stroke-width": "18",
        "stroke-dasharray": `${len.toFixed(2)} ${(c - len).toFixed(2)}`,
        "stroke-dashoffset": String(-offset.toFixed(2)),
        transform: "rotate(-90 74 74)"
      }));
      offset += len;
    }
  }

  const svg = svgEl("svg", { viewBox: "0 0 148 148", class: "wmad-donut-svg", role: "img", "aria-label": "Order status breakdown" }, circles);
  const center = h("div", { class: "wmad-donut-center" },
    h("strong", {}, total.toLocaleString("en-PK")),
    h("span", {}, "Kul Order")
  );

  const legend = h("div", { class: "wmad-donut-legend" },
    h("div", { class: "wmad-dl-row" },
      h("span", { class: "wmad-dl-label" }, h("i", { class: "is-green" }), "Delivered"),
      h("strong", {}, String(delivered)),
      h("small", {}, `${deliveredPct}%`)
    ),
    h("div", { class: "wmad-dl-row" },
      h("span", { class: "wmad-dl-label" }, h("i", { class: "is-gold" }), "Pending"),
      h("strong", {}, String(pending)),
      h("small", {}, `${pendingPct}%`)
    ),
    h("div", { class: "wmad-dl-row" },
      h("span", { class: "wmad-dl-label" }, h("i", { class: "is-red" }), "Cancelled"),
      h("strong", {}, String(cancelled)),
      h("small", {}, `${cancelledPct}%`)
    )
  );

  const note = h("div", { class: "wmad-donut-note" },
    total > 0
      ? `Delivered rate ${deliveredPct}% (${delivered}/${total} order)`
      : "Abhi koi order status record nahi hai."
  );

  host.append(
    h("div", { class: "wmad-donut-layout" },
      h("div", { class: "wmad-donut-box" }, svg, center),
      legend
    ),
    note
  );
}

export function createAdminOverview({ api, h, toast, apiBase = "", getToken, renderAvatarEl, openTab, confirmAction, askReason, getLostData, onAfterAction }) {
  let state = {
    tab: "all",
    search: "",
    lastPayload: null
  };
  const dealProofUrls = new Map();

  const mediaSrc = url => {
    const raw = String(url || "").trim();
    if (!raw) return "";
    if (raw.startsWith("/") && apiBase) return `${apiBase}${raw}`;
    return raw;
  };

  function openLightbox(url, title = "Preview", subtitle = "") {
    if (!url) return;
    const closeDlg = dlg => {
      dlg?.close();
      dlg?.remove();
    };
    const dlg = h("dialog", { class: "chat-review-dialog wmad-lightbox-dlg" },
      h("div", { class: "wmad-lightbox-head" },
        h("div", {},
          h("h3", {}, title),
          subtitle ? h("p", { class: "hint" }, subtitle) : null
        ),
        h("button", {
          class: "btn btn-outline btn-sm",
          type: "button",
          onclick: e => closeDlg(e.currentTarget.closest("dialog"))
        }, "Close")
      ),
      h("div", { class: "wmad-lightbox-body" },
        h("img", { src: url, alt: title, referrerpolicy: "no-referrer" })
      )
    );
    dlg.addEventListener("click", ev => {
      if (ev.target === dlg) closeDlg(dlg);
    });
    dlg.addEventListener("cancel", () => dlg.remove());
    document.body.appendChild(dlg);
    dlg.showModal();
  }

  async function openDealProof(item, btn) {
    if (!item?.id) return;
    const prevText = btn?.textContent || "";
    if (btn) { btn.disabled = true; btn.textContent = "Loading..."; }
    try {
      let url = dealProofUrls.get(item.id);
      if (!url) {
        const token = getToken ? await getToken() : "";
        const res = await fetch(`${apiBase}/api/admin/deals/${encodeURIComponent(item.id)}/proof`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {}
        });
        if (!res.ok) throw new Error("Receipt screenshot load nahi ho saka.");
        url = URL.createObjectURL(await res.blob());
        dealProofUrls.set(item.id, url);
      }
      openLightbox(url, `${item.title} — Payment Receipt`, item.subtitle || "");
    } catch (e) {
      toast(e?.message || "Payment receipt load nahi ho saka.", true);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = prevText || "Receipt"; }
    }
  }

  async function executeQueueAction(item, action, btn) {
    const label = action === "approve" ? "Approve" : "Reject";
    let note = "";
    if (action === "reject") {
      const reason = await askReason?.({
        title: `${item.kindLabel} Reject Karo`,
        hint: `"${item.title}" ko reject karne ki wajah likhein (optional).`,
        submitText: "Reject Karo",
        danger: true
      });
      if (reason === null || reason === undefined) return;
      note = String(reason || "").trim();
    } else if (item.kind === "withdrawals") {
      const ok = await confirmAction?.({
        title: "Withdrawal Approve / Paid Karo",
        text: `${item.title} ko ${formatRs(item.amountRs)} bhej diya gaya?`,
        okText: "Haan, Approve Karo"
      });
      if (!ok) return;
    }

    if (btn) btn.disabled = true;
    try {
      if (item.kind === "deals") {
        await api(`/deals/${encodeURIComponent(item.id)}/${action}`, "POST", { note });
      } else if (item.kind === "shops") {
        await api(`/shops/${encodeURIComponent(item.id)}/${action}`, "POST", { note });
      } else if (item.kind === "resellers") {
        const isPartner = item.kindLabel === "Partner";
        const path = isPartner
          ? `/partners/${encodeURIComponent(item.id)}/${action}`
          : `/resellers/${encodeURIComponent(item.id)}/${action}`;
        await api(path, "POST", { note });
      } else if (item.kind === "withdrawals") {
        const wAction = action === "approve" ? "mark-paid" : "reject";
        await api(`/withdrawals/${encodeURIComponent(item.id)}/${wAction}`, "POST", { txRef: note, note });
      } else if (item.kind === "lost") {
        await api(`/posts/${encodeURIComponent(item.id)}/${action}`, "POST", { reason: note });
      }
      toast(`${item.kindLabel} ${action === "approve" ? "approve ho gaya!" : "reject ho gaya."}`);
      await load();
      onAfterAction?.();
    } catch (e) {
      toast(e?.message || `${label} failed.`, true);
      if (btn) btn.disabled = false;
    }
  }

  async function executeDealDelete(dealId, title, btn) {
    const ok = await confirmAction?.({
      title: "Aaj Ki Deal Delete Karo",
      text: `"${title || "Deal"}" ko permanently delete karna hai?`,
      okText: "Delete",
      danger: true
    });
    if (!ok) return;
    if (btn) btn.disabled = true;
    try {
      await api(`/deals/${encodeURIComponent(dealId)}/delete`, "POST", {});
      toast(`Deal delete ho gayi: ${title || ""}`);
      await load();
      onAfterAction?.();
    } catch (e) {
      toast(e?.message || "Deal delete nahi ho saki.", true);
      if (btn) btn.disabled = false;
    }
  }

  function renderKpis(kpis) {
    const grid = document.getElementById("wmadKpiGrid");
    if (!grid) return;
    grid.replaceChildren();

    const makeCard = ({ tone, iconPath, label, value, deltaText, deltaTone, spark, gradId, badgeCount }) => {
      const icon = svgEl("svg", { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2.1", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" },
        iconPath.map(d => svgEl("path", { d }))
      );
      return h("article", { class: `wmad-kpi is-${tone}` },
        h("div", { class: "wmad-kpi-top" },
          h("span", { class: "wmad-kpi-ico" }, icon),
          h("div", { class: "wmad-kpi-meta" },
            h("span", { class: "wmad-kpi-label" }, label),
            h("strong", { class: "wmad-kpi-val" }, value)
          ),
          badgeCount > 0 ? h("span", { class: "wmad-kpi-alert" }, String(badgeCount)) : null
        ),
        h("div", { class: "wmad-kpi-foot" },
          h("span", { class: `wmad-kpi-delta is-${deltaTone}` }, deltaText),
          buildSparkline(spark, tone === "amber" ? "#E09F1F" : tone === "blue" ? "#2563EB" : tone === "teal" ? "#0E9F84" : "#0B9B54", gradId)
        )
      );
    };

    const saleDelta = kpis.saleDeltaPct === null
      ? "Asal data • live"
      : `${kpis.saleDeltaPct >= 0 ? "↑" : "↓"} ${Math.abs(kpis.saleDeltaPct)}% vs pichla hafta`;
    const ordDelta = kpis.ordersDeltaPct === null
      ? "Pichle 7 din live"
      : `${kpis.ordersDeltaPct >= 0 ? "↑" : "↓"} ${Math.abs(kpis.ordersDeltaPct)}% vs pichla hafta`;

    grid.append(
      makeCard({
        tone: "green",
        iconPath: ["M12 2v20", "M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"],
        label: "Total Sale",
        value: formatRs(kpis.totalSale),
        deltaText: saleDelta,
        deltaTone: kpis.saleDeltaPct !== null && kpis.saleDeltaPct < 0 ? "down" : "up",
        spark: kpis.saleSpark,
        gradId: "wmadSpSale"
      }),
      makeCard({
        tone: "blue",
        iconPath: ["M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z", "M3 6h18", "M16 10a4 4 0 0 1-8 0"],
        label: "Orders",
        value: kpis.totalOrders.toLocaleString("en-PK"),
        deltaText: ordDelta,
        deltaTone: kpis.ordersDeltaPct !== null && kpis.ordersDeltaPct < 0 ? "down" : "up",
        spark: kpis.ordersSpark,
        gradId: "wmadSpOrd"
      }),
      makeCard({
        tone: "amber",
        iconPath: ["M12 22c5.52 0 10-4.48 10-10S17.52 2 12 2 2 6.48 2 12s4.48 10 10 10Z", "M12 6v6l4 2"],
        label: "Pending Approval",
        value: kpis.totalPending.toLocaleString("en-PK"),
        deltaText: kpis.newPendingToday > 0 ? `↑ ${kpis.newPendingToday} naye aaj` : (kpis.totalPending > 0 ? "Action zaroori" : "Sab clear hai"),
        deltaTone: kpis.totalPending > 0 ? "warn" : "up",
        spark: kpis.pendingSpark,
        gradId: "wmadSpPend",
        badgeCount: kpis.totalPending
      }),
      makeCard({
        tone: "teal",
        iconPath: ["M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0Z", "M12 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z"],
        label: "Lost & Found Match",
        value: kpis.returnedCount.toLocaleString("en-PK"),
        deltaText: "Verified wapsi",
        deltaTone: "up",
        spark: kpis.matchSpark,
        gradId: "wmadSpMatch"
      })
    );
  }

  function renderApprovalQueue(queue) {
    const badgeTotal = document.getElementById("wmadQueuePendingPill");
    if (badgeTotal) {
      badgeTotal.textContent = queue.counts.all > 0 ? `${queue.counts.all} pending` : "Sab clear";
      badgeTotal.classList.toggle("is-clear", queue.counts.all === 0);
    }

    const tabsWrap = document.getElementById("wmadQueueTabs");
    if (tabsWrap) {
      tabsWrap.querySelectorAll("[data-qtab]").forEach(btn => {
        const key = btn.getAttribute("data-qtab");
        const count = queue.counts[key] ?? 0;
        btn.classList.toggle("is-active", key === state.tab);
        const cntEl = btn.querySelector(".wmad-qtab-cnt");
        if (cntEl) {
          cntEl.textContent = String(count);
          cntEl.hidden = count === 0;
        }
      });
    }

    const listEl = document.getElementById("wmadQueueList");
    if (!listEl) return;
    listEl.replaceChildren();

    const q = state.search.trim().toLowerCase();
    const filtered = queue.items.filter(item => {
      if (state.tab !== "all" && item.kind !== state.tab) return false;
      if (!q) return true;
      return `${item.title} ${item.subtitle} ${item.kindLabel}`.toLowerCase().includes(q);
    });

    if (!filtered.length) {
      listEl.append(h("div", { class: "wmad-empty" },
        h("strong", {}, q ? "Is search me koi pending item nahi mila" : "Koi pending approval nahi hai 🎉"),
        h("span", {}, "Nayi Deal, Shop, Reseller, Withdrawal ya Lost Post aate hi yahan show hogi.")
      ));
      return;
    }

    filtered.slice(0, 12).forEach(item => {
      const iconText = item.kind === "deals" ? "🔥" : item.kind === "shops" ? "🏪" : item.kind === "withdrawals" ? "💳" : item.kind === "lost" ? "🔎" : "👤";
      const makeFallbackIcon = () => h("span", { class: `wmad-q-ico is-${item.kind}` }, iconText);
      const src = mediaSrc(item.photoUrl);
      let thumb;
      if ((item.kind === "resellers" || item.kind === "withdrawals") && !item.raw?.shopLogoUrl && renderAvatarEl && (item.photoPath || item.uid || src)) {
        const av = h("span", { class: "wmad-q-avatar", title: item.title });
        renderAvatarEl(av, {
          uid: item.uid || "",
          path: item.photoPath || "",
          name: item.title,
          email: item.raw?.email || "",
          photoURL: src
        });
        thumb = av;
      } else if (src) {
        const img = h("img", {
          src,
          alt: item.title,
          loading: "lazy",
          referrerpolicy: "no-referrer",
          class: "wmad-q-thumb-img",
          title: "Click to enlarge"
        });
        img.addEventListener("error", () => img.replaceWith(makeFallbackIcon()));
        img.addEventListener("click", () => openLightbox(src, item.title, item.subtitle));
        thumb = img;
      } else {
        thumb = makeFallbackIcon();
      }

      const priceCol = item.kind === "deals" && item.newPrice > 0
        ? h("div", { class: "wmad-q-price" },
            item.oldPrice > item.newPrice ? h("s", {}, formatRs(item.oldPrice)) : null,
            h("strong", {}, formatRs(item.newPrice)),
            item.discountPct > 0 ? h("span", { class: "wmad-q-disc" }, `-${item.discountPct}% OFF`) : null
          )
        : item.kind === "withdrawals" && item.amountRs > 0
          ? h("div", { class: "wmad-q-price" }, h("strong", {}, formatRs(item.amountRs)))
          : h("div", { class: "wmad-q-price is-tag" }, h("span", { class: "wmad-q-kind" }, item.kindLabel));

      const proofBtn = item.kind === "deals" && item.hasProof
        ? h("button", { type: "button", class: "wmad-btn-proof", title: "View payment screenshot" }, "Receipt")
        : null;
      if (proofBtn) proofBtn.addEventListener("click", () => openDealProof(item, proofBtn));

      const approveBtn = h("button", { type: "button", class: "wmad-btn-approve" }, "✓ Approve");
      const rejectBtn = h("button", { type: "button", class: "wmad-btn-reject" }, "✕ Reject");
      approveBtn.addEventListener("click", () => executeQueueAction(item, "approve", approveBtn));
      rejectBtn.addEventListener("click", () => executeQueueAction(item, "reject", rejectBtn));
      const deleteBtn = item.kind === "deals"
        ? h("button", { type: "button", class: "wmad-deal-del-btn", title: "Delete deal" }, "Delete")
        : null;
      if (deleteBtn) deleteBtn.addEventListener("click", () => executeDealDelete(item.id, item.title, deleteBtn));

      listEl.append(h("div", { class: "wmad-q-row" },
        h("div", { class: "wmad-q-main" },
          h("div", { class: "wmad-q-thumb" }, thumb),
          h("div", { class: "wmad-q-copy" },
            h("strong", {}, item.title),
            h("small", {}, `${item.subtitle} • ${item.ageLabel}`)
          )
        ),
        priceCol,
        h("span", { class: `wmad-prio is-${item.priority.toLowerCase()}` }, item.priority),
        h("div", { class: "wmad-q-actions" }, proofBtn, approveBtn, rejectBtn, deleteBtn)
      ));
    });
  }

  function renderActivityFeed(feed) {
    const host = document.getElementById("wmadActivityList");
    if (!host) return;
    host.replaceChildren();
    if (!feed.length) {
      host.append(h("div", { class: "wmad-empty is-compact" },
        h("strong", {}, "Abhi koi recent activity nahi"),
        h("span", {}, "Naye order, lost post, ya reseller join yahan time ke sath dikhenge.")
      ));
      return;
    }
    const iconMap = { order: "🛍️", deal: "🔥", shop: "🏪", reseller: "🤝", partner: "👑", withdrawal: "💳", lost: "🔎", match: "✅" };
    feed.forEach(ev => {
      host.append(h("div", { class: "wmad-act-item" },
        h("span", { class: `wmad-act-ico is-${ev.tone}`, "aria-hidden": "true" }, iconMap[ev.kind] || "•"),
        h("div", { class: "wmad-act-copy" },
          h("strong", {}, ev.title),
          h("small", {}, ev.meta)
        ),
        h("time", {}, ev.timeLabel)
      ));
    });
  }

  function renderTopLists({ topShops, topProducts }) {
    const shopsEl = document.getElementById("wmadTopShops");
    if (shopsEl) {
      shopsEl.replaceChildren();
      if (!topShops.length) {
        shopsEl.append(h("p", { class: "wmad-list-empty" }, "Abhi koi shop sale record nahi hai."));
      } else {
        topShops.forEach(s => {
          const logoSrc = mediaSrc(s.logoUrl);
          let avatarNode;
          if (logoSrc) {
            const img = h("img", { src: logoSrc, alt: s.name, class: "wmad-top-img", referrerpolicy: "no-referrer", title: "Click to enlarge" });
            img.addEventListener("error", () => img.replaceWith(h("span", { class: "wmad-top-avatar" }, s.name.slice(0, 1).toUpperCase())));
            img.addEventListener("click", () => openLightbox(logoSrc, s.name, s.city || "Shop Logo"));
            avatarNode = img;
          } else {
            avatarNode = h("span", { class: "wmad-top-avatar" }, s.name.slice(0, 1).toUpperCase());
          }
          shopsEl.append(h("div", { class: "wmad-top-row" },
            h("div", { class: "wmad-top-name" },
              avatarNode,
              h("div", {},
                h("strong", {}, s.name),
                h("small", {}, `${s.city || "Pakistan"} • ${s.orders} order`)
              )
            ),
            h("div", { class: "wmad-top-metric" },
              h("strong", {}, formatRs(s.sales)),
              h("div", { class: "wmad-bar-track" },
                h("span", { class: "wmad-bar-fill", style: `width:${s.pct}%` })
              )
            ),
            h("span", { class: "wmad-top-pct" }, `${s.pct}%`)
          ));
        });
      }
    }

    const prodsEl = document.getElementById("wmadTopProducts");
    if (prodsEl) {
      prodsEl.replaceChildren();
      if (!topProducts.length) {
        prodsEl.append(h("p", { class: "wmad-list-empty" }, "Abhi koi product order record nahi hai."));
      } else {
        topProducts.forEach(p => {
          prodsEl.append(h("div", { class: "wmad-top-row" },
            h("div", { class: "wmad-top-name" },
              p.imageUrl
                ? h("img", { src: p.imageUrl, alt: p.title, class: "wmad-top-img", referrerpolicy: "no-referrer" })
                : h("span", { class: "wmad-top-avatar is-gold" }, p.title.slice(0, 1).toUpperCase()),
              h("div", {},
                h("strong", {}, p.title),
                h("small", {}, p.isDealFallback ? `${p.shopName || "Deal"} • Active` : `${p.shopName || "Dukaan"} • ${p.sold} sold`)
              )
            ),
            h("div", { class: "wmad-top-metric" },
              h("strong", {}, formatRs(p.price)),
              h("div", { class: "wmad-bar-track" },
                h("span", { class: "wmad-bar-fill is-gold", style: `width:${p.pct}%` })
              )
            ),
            h("span", { class: "wmad-top-pct" }, p.isDealFallback ? "LIVE" : String(p.sold))
          ));
        });
      }
    }
  }

  function renderApprovedDealsStrip(deals) {
    const host = document.getElementById("wmadApprovedDeals");
    const countEl = document.getElementById("wmadApprovedDealsCount");
    if (!host) return;
    host.replaceChildren();
    const liveDeals = (deals || []).filter(d => isApprovedStatus(d?.status)).sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt)).slice(0, 6);
    if (countEl) countEl.textContent = `${liveDeals.length} active deals`;
    if (!liveDeals.length) {
      host.append(h("p", { class: "wmad-list-empty" }, "Abhi koi approved deal live nahi hai."));
      return;
    }
    liveDeals.forEach(d => {
      const orig = Math.max(0, Math.round(Number(d.originalPrice || 0)));
      const price = Math.max(0, Math.round(Number(d.dealPrice || d.price || 0)));
      const delBtn = d.id
        ? h("button", { type: "button", class: "wmad-deal-del-btn", title: "Delete deal" }, "Delete")
        : null;
      if (delBtn) delBtn.addEventListener("click", () => executeDealDelete(d.id, d.title || d.productTitle || "Deal", delBtn));
      const imgSrc = mediaSrc(d.imageUrl);
      const thumbNode = imgSrc
        ? (() => {
            const img = h("img", { src: imgSrc, alt: d.title || "Deal", referrerpolicy: "no-referrer", class: "wmad-click-zoom", title: "Click to enlarge" });
            img.addEventListener("click", () => openLightbox(imgSrc, d.title || d.productTitle || "Deal", d.shopName || "Wapas Mila Bazaar"));
            img.addEventListener("error", () => img.replaceWith(h("span", { class: "wmad-deal-ico" }, "🔥")));
            return img;
          })()
        : h("span", { class: "wmad-deal-ico" }, "🔥");
      host.append(h("article", { class: "wmad-deal-card" },
        h("div", { class: "wmad-deal-top" },
          thumbNode,
          h("div", { class: "wmad-deal-copy" },
            h("strong", {}, d.title || d.productTitle || "Deal"),
            h("small", {}, d.shopName || "Wapas Mila Bazaar")
          )
        ),
        h("div", { class: "wmad-deal-foot" },
          orig > price ? h("s", {}, formatRs(orig)) : null,
          h("strong", {}, formatRs(price)),
          h("span", { class: "wmad-deal-ok" }, "✓ Approved"),
          delBtn
        )
      ));
    });
  }

  function syncSidebarAndBellBadges({ queue, totalPending, reportShopsCount }) {
    const setBadge = (id, count) => {
      const el = document.getElementById(id);
      if (!el) return;
      const n = Math.max(0, Math.round(Number(count) || 0));
      el.textContent = String(n);
      el.hidden = n === 0;
    };
    setBadge("adminBellBadge", totalPending);
    setBadge("queueNavBadge", queue.counts.all);
    setBadge("dealsNavBadge", queue.counts.deals);
    setBadge("ordersNavBadge", reportShopsCount);
    setBadge("shopsTabBadge", queue.counts.shops);
    setBadge("partnersTabBadge", queue.counts.resellers + queue.counts.withdrawals);
    setBadge("paymentsTabBadge", queue.counts.deals);
    setBadge("lostNavBadge", queue.counts.lost);
  }

  function renderAll(payload) {
    state.lastPayload = payload;
    const lostData = getLostData?.() || { posts: [], pendingMembersCount: 0, returnedItems: [] };
    const returnedList = (lostData.returnedItems && lostData.returnedItems.length)
      ? lostData.returnedItems
      : (payload.returnedItemsFromApi || []);
    const kpis = computeDashboardKpis({
      reportShops: payload.report?.shops || [],
      reportKpis: payload.report?.kpis || {},
      weeklyBars: payload.report?.weeklyBars || [],
      deals: payload.deals,
      shops: payload.shops,
      resellers: payload.resellers,
      partners: payload.partners,
      withdrawals: payload.withdrawals,
      posts: lostData.posts || [],
      returnedItems: returnedList,
      pendingMembersCount: lostData.pendingMembersCount || 0
    });

    const statusBreakdown = computeOrderStatusBreakdown({ reportShops: payload.report?.shops || [] });
    const feed = buildLiveActivityFeed({
      deals: payload.deals,
      shops: payload.shops,
      resellers: payload.resellers,
      partners: payload.partners,
      withdrawals: payload.withdrawals,
      posts: lostData.posts || [],
      returnedItems: returnedList
    });
    const top = buildTopShopsAndProducts({
      reportShops: payload.report?.shops || [],
      deals: payload.deals,
      shops: payload.shops
    });

    renderKpis(kpis);
    renderSalesAnalyticsChart(document.getElementById("wmadSalesChart"), kpis.series, h);
    renderOrderDonutChart(document.getElementById("wmadOrderDonut"), statusBreakdown, h);
    renderApprovalQueue(kpis.queue);
    renderActivityFeed(feed);
    renderTopLists(top);
    renderApprovedDealsStrip(payload.deals);
    syncSidebarAndBellBadges({
      queue: kpis.queue,
      totalPending: kpis.totalPending,
      reportShopsCount: Number(payload.report?.kpis?.todayOrders || 0)
    });
  }

  async function load() {
    const [report, shopsRes, partnersRes, dealsRes, returnedRes] = await Promise.all([
      api("/report?period=month").catch(() => ({ ok: false, shops: [], weeklyBars: [], kpis: {} })),
      api("/shops").catch(() => ({ shops: [] })),
      api("/partners").catch(() => ({ partners: [], resellers: [], withdrawals: [] })),
      api("/deals").catch(() => ({ deals: [] })),
      api("/returned-items").catch(() => ({ items: [] }))
    ]);
    const payload = {
      report: report || {},
      shops: shopsRes?.shops || [],
      partners: partnersRes?.partners || [],
      resellers: partnersRes?.resellers || [],
      withdrawals: partnersRes?.withdrawals || [],
      deals: dealsRes?.deals || [],
      returnedItemsFromApi: returnedRes?.items || []
    };
    const lostExtra = getLostData?.() || {};
    if (!lostExtra.returnedItems?.length && payload.returnedItemsFromApi.length) {
      renderAll({ ...payload });
    } else {
      renderAll(payload);
    }
    return payload;
  }

  // Bind queue tabs & global search
  document.getElementById("wmadQueueTabs")?.addEventListener("click", e => {
    const btn = e.target.closest("[data-qtab]");
    if (!btn) return;
    state.tab = btn.getAttribute("data-qtab") || "all";
    if (state.lastPayload) renderAll(state.lastPayload);
  });

  document.getElementById("adminGlobalSearch")?.addEventListener("input", e => {
    state.search = String(e.target.value || "");
    if (state.lastPayload) {
      const q = state.search.trim();
      if (q) {
        const lostData = getLostData?.() || {};
        const kpis = computeDashboardKpis({
          reportShops: state.lastPayload.report?.shops || [],
          deals: state.lastPayload.deals,
          shops: state.lastPayload.shops,
          resellers: state.lastPayload.resellers,
          partners: state.lastPayload.partners,
          withdrawals: state.lastPayload.withdrawals,
          posts: lostData.posts || [],
          returnedItems: (lostData.returnedItems && lostData.returnedItems.length)
            ? lostData.returnedItems
            : (state.lastPayload.returnedItemsFromApi || []),
          pendingMembersCount: lostData.pendingMembersCount || 0
        });
        renderApprovalQueue(kpis.queue);
      } else {
        renderAll(state.lastPayload);
      }
    }
  });

  document.getElementById("adminBellBtn")?.addEventListener("click", () => {
    openTab?.("overview");
    document.getElementById("wmadQueueCard")?.scrollIntoView({ behavior: "smooth", block: "start" });
  });

  return {
    load,
    refreshWithLostData: () => { if (state.lastPayload) renderAll(state.lastPayload); }
  };
}
