// Admin additions: account review requests (with inline approve/reject/info actions),
// returned-item records, e-mail delivery tracking, and member warning history.
export function createAdminExtras({ api, h, toast, apiBase, getToken, onUserDecision, confirmAction }) {
  const $ = selector => document.querySelector(selector);
  const when = ms => (ms ? new Date(ms).toLocaleString() : "-");
  const cell = (...kids) => h("td", {}, ...kids);
  const rows = (body, items, build, emptyText, cols) => {
    if (!body) return;
    body.replaceChildren(...(items.length ? items.map(build)
      : [h("tr", {}, h("td", { colspan: String(cols), class: "hint" }, emptyText))]));
  };

  // ----- review requests -----
  async function loadReviews() {
    const { requests } = await api("/review-requests");
    rows($("#reviewBody"), requests, request => {
      const thread = h("div", {}, h("div", {}, request.message || "(no message)"),
        ...request.replies.map(reply => h("div", { class: "hint" },
          `${reply.from === "MEMBER" ? "Member" : "Admin"}: ${reply.message}`)));
      const reply = h("textarea", { rows: "2", maxlength: "1000", placeholder: "Reply to the member" });
      const send = status => async () => {
        try {
          await api(`/review-requests/${request.id}/reply`, "POST", { status, message: reply.value.trim() });
          toast("Reply saved. The member was notified.");
          await loadReviews();
        } catch (error) { toast(error.message, true); }
      };
      const accountBtns = h("div", { class: "acts", style: "margin-top:6px" },
        h("button", { class: "btn btn-sm", type: "button", onclick: () => onUserDecision?.({ uid: request.uid, fullName: request.fullName, email: request.email }, "approve") }, "Approve account"),
        h("button", { class: "btn btn-sm btn-outline", type: "button", onclick: () => onUserDecision?.({ uid: request.uid, fullName: request.fullName, email: request.email }, "request-info") }, "Request info"),
        h("button", { class: "btn btn-sm btn-warn", type: "button", onclick: () => onUserDecision?.({ uid: request.uid, fullName: request.fullName, email: request.email }, "reject") }, "Reject account")
      );
      return h("tr", {}, cell(h("b", {}, request.fullName || "-"), h("div", { class: "hint" }, request.email),
        h("div", { class: "hint" }, request.emailVerified ? "Email verified" : "Email NOT verified")),
        cell(when(request.createdAt)), cell(h("span", { class: "badge" }, request.status)), cell(thread),
        cell(request.status === "RESOLVED"
          ? h("span", { class: "hint" }, "Closed")
          : h("div", {}, reply,
            h("div", { class: "acts", style: "margin-top:6px" },
              h("button", { class: "btn btn-sm btn-outline", type: "button", onclick: send("IN_REVIEW") }, "Reply: in review"),
              h("button", { class: "btn btn-sm", type: "button", onclick: send("RESOLVED") }, "Reply & resolve")),
            accountBtns)));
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
      cell(h("b", {}, warning.fullName || warning.uid)),
      cell(`${warning.warningCount} / 3`, Number(warning.warningCount) >= 3 ? h("div", { class: "hint", style: "color:#b3261e;font-weight:700" }, "BLOCKED (3/3)") : null),
      cell(warning.restrictedUntil > Date.now() ? `Blocked until ${when(warning.restrictedUntil)}` : "-"),
      cell(h("div", {}, warning.type || "-"), warning.text ? h("div", { class: "hint" }, String(warning.text).slice(0, 120)) : null),
      cell(when(warning.createdAt))), "No warnings recorded.", 5);
  }

  // ----- contact us messages -----
  async function loadContactMessages() {
    const { messages } = await api("/contact-messages");
    rows($("#contactMessagesBody"), messages, msg => {
      const replyInput = h("textarea", { rows: "2", maxlength: "1000", placeholder: "Reply to sender (notifies user in-app)" });
      const sendReply = status => async () => {
        const reply = replyInput.value.trim();
        if (reply.length < 3) return toast("Write a short reply first (3+ characters).", true);
        try {
          await api(`/contact-messages/${encodeURIComponent(msg.id)}/reply`, "POST", { status, reply });
          toast("Reply saved and member notified.");
          await loadContactMessages();
        } catch (error) { toast(error.message, true); }
      };
      const mailtoHref = `mailto:${encodeURIComponent(msg.senderEmail || "")}?subject=${encodeURIComponent(`Re: ${msg.subject || "Wapas Mila Support"}`)}`;
      return h("tr", {},
        cell(h("b", {}, msg.senderName || "Member"), h("div", { class: "hint" }, msg.senderEmail || "-"),
          h("span", { class: "badge" }, msg.accountStatus || "USER"), h("div", { class: "hint" }, when(msg.createdAt))),
        cell(h("b", {}, msg.subject || "-"), h("div", { class: "hint" }, msg.category || "General"),
          h("div", { class: "hint" }, msg.status || "NEW")),
        cell(h("div", {}, msg.message || "-"),
          msg.adminReply ? h("div", { class: "hint", style: "margin-top:6px" }, `Admin reply: ${msg.adminReply}`) : null),
        cell(h("span", { class: `badge ${msg.emailStatus === "SENT" ? "badge-APPROVED" : ""}` }, msg.emailStatus || "SAVED")),
        cell(h("div", {}, replyInput,
          h("div", { class: "acts", style: "margin-top:6px" },
            h("button", { class: "btn btn-sm btn-outline", type: "button", onclick: sendReply("REPLIED") }, "Reply"),
            h("button", { class: "btn btn-sm", type: "button", onclick: sendReply("RESOLVED") }, "Reply & Resolve"),
            msg.senderEmail ? h("a", { class: "btn btn-sm btn-outline", href: mailtoHref }, "Reply via Gmail") : null))));
    }, "No Contact Us messages yet.", 5);
  }

  async function reconcile() {
    const ok = confirmAction
      ? await confirmAction({
        title: "Close Out Older Verified Returns",
        text: "Close out previously verified returns that are still public? This is safe to repeat.",
        okText: "Close Out Returns"
      })
      : false;
    if (!ok) return;
    try {
      const result = await api("/returns/reconcile", "POST");
      toast(`Reconciled: ${result.closed} closed, ${result.alreadyReturned} already returned.`);
      await loadReturned();
    } catch (error) { toast(error.message, true); }
  }
  $("#reconcileBtn")?.addEventListener("click", reconcile);

  const loadAll = () => Promise.all([
    loadReviews(), loadReturned(), loadEmails(), loadWarnings(), loadContactMessages()
  ].map(p => p.catch(e => toast(e.message, true))));
  return { loadAll, loadReviews, loadReturned, loadEmails, loadWarnings, loadContactMessages };
}
