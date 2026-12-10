// Admin additions: account review requests, returned-item records, e-mail delivery tracking,
// and member warning history. All data comes from Admin-only Worker routes.
export function createAdminExtras({ api, h, toast, apiBase, getToken }) {
  const $ = selector => document.querySelector(selector);
  const when = ms => (ms ? new Date(ms).toLocaleString() : "-");
  const cell = (...kids) => h("td", {}, ...kids);
  const rows = (body, items, build, emptyText, cols) => {
    body.replaceChildren(...(items.length ? items.map(build)
      : [h("tr", {}, h("td", { colspan: String(cols), class: "hint" }, emptyText))]));
  };

  // ----- review requests -----
  async function loadReviews() {
    const { requests } = await api("/review-requests");
    rows($("#reviewBody"), requests, request => {
      const thread = h("div", {}, h("div", {}, request.message || "(no message)"),
        ...request.replies.map(reply => h("div", { class: "hint" }, `Admin: ${reply.message}`)));
      const reply = h("textarea", { rows: "2", maxlength: "1000", placeholder: "Reply to the member" });
      const send = status => async () => {
        try {
          await api(`/review-requests/${request.id}/reply`, "POST", { status, message: reply.value.trim() });
          toast("Reply saved. The member was notified.");
          await loadReviews();
        } catch (error) { toast(error.message, true); }
      };
      return h("tr", {}, cell(h("b", {}, request.fullName || "-"), h("div", { class: "hint" }, request.email),
        h("div", { class: "hint" }, request.emailVerified ? "Email verified" : "Email NOT verified")),
        cell(when(request.createdAt)), cell(h("span", { class: "badge" }, request.status)), cell(thread),
        cell(request.status === "RESOLVED" ? h("span", { class: "hint" }, "Closed") : h("div", {}, reply,
          h("div", { class: "acts" },
            h("button", { class: "btn btn-sm btn-outline", type: "button", onclick: send("IN_REVIEW") }, "Reply: in review"),
            h("button", { class: "btn btn-sm", type: "button", onclick: send("RESOLVED") }, "Reply & resolve")))));
    }, "No account review requests.", 5);
  }

  // ----- returned items -----
  async function loadReturned() {
    const { items } = await api("/returned-items");
    rows($("#returnedBody"), items, item => {
      const photo = h("span", { class: "hint" }, item.photoCount ? "Loading photo..." : "No photo");
      if (item.photoCount) {
        getToken().then(token => fetch(`${apiBase}/api/admin/returned-items/${encodeURIComponent(item.id)}/photos/0`,
          { headers: { Authorization: `Bearer ${token}` } }))
          .then(response => (response.ok ? response.blob() : Promise.reject()))
          .then(blob => photo.replaceWith(h("img", { src: URL.createObjectURL(blob), alt: "", style: "width:64px;height:64px;object-fit:cover;border-radius:8px" })))
          .catch(() => { photo.textContent = "Photo unavailable"; });
      }
      return h("tr", {}, cell(photo), cell(h("b", {}, item.title || "-"), h("div", { class: "hint" }, `${item.postType} · ${item.category || ""}`),
        h("div", { class: "hint" }, item.description)),
        cell(`${item.cityName || "-"}`), cell(h("div", {}, `Owner: ${item.ownerName} (${item.ownerEmail})`), h("div", {}, `Finder: ${item.finderName} (${item.finderEmail})`)),
        cell(when(item.returnedAt)), cell(h("span", { class: "badge badge-APPROVED" }, "Returned"),
          item.stillPublic ? h("div", { class: "hint", style: "color:#b3261e" }, "Still public - run reconcile") : null));
    }, "No returned items yet.", 6);
  }

  // ----- e-mail deliveries -----
  async function loadEmails() {
    const { deliveries } = await api("/email-deliveries");
    rows($("#emailBody"), deliveries, delivery => h("tr", {},
      cell(delivery.recipientName || "-", h("div", { class: "hint" }, delivery.to)), cell(delivery.kind),
      cell(h("span", { class: "badge" }, delivery.status)), cell(String(delivery.attempts)),
      cell(delivery.lastError || "-"), cell(delivery.sentAt ? when(delivery.sentAt) : delivery.nextRetryAt ? `Retry ${when(delivery.nextRetryAt)}` : "-"),
      cell(delivery.status === "SENT" ? h("span", { class: "hint" }, "Delivered") : h("button", { class: "btn btn-sm btn-outline", type: "button", onclick: async () => {
        try { const result = await api(`/email-deliveries/${delivery.id}/retry`, "POST"); toast(`E-mail status: ${result.status}`); await loadEmails(); }
        catch (error) { toast(error.message, true); }
      } }, "Retry now"))), "No approval e-mails yet.", 7);
  }

  // ----- warning history -----
  async function loadWarnings() {
    const { warnings } = await api("/warnings");
    rows($("#warningBody"), warnings, warning => h("tr", {},
      cell(h("b", {}, warning.fullName || warning.uid)), cell(`${warning.warningCount} / 3`),
      cell(warning.restrictedUntil > Date.now() ? `Restricted until ${when(warning.restrictedUntil)}` : "-"),
      cell(warning.type || "-"), cell(when(warning.createdAt))), "No warnings recorded.", 5);
  }

  async function reconcile() {
    if (!confirm("Close out previously verified returns that are still public? This is safe to repeat.")) return;
    try {
      const result = await api("/returns/reconcile", "POST");
      toast(`Reconciled: ${result.closed} closed, ${result.alreadyReturned} already returned.`);
      await loadReturned();
    } catch (error) { toast(error.message, true); }
  }
  $("#reconcileBtn")?.addEventListener("click", reconcile);

  const loadAll = () => Promise.all([loadReviews(), loadReturned(), loadEmails(), loadWarnings()].map(p => p.catch(e => toast(e.message, true))));
  return { loadAll, loadReviews, loadReturned, loadEmails, loadWarnings };
}
