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
  let contactMessagesCache = [];
  let contactFiltersWired = false;

  const REPLY_TEMPLATES = [
    {
      label: "Account Approval Update",
      build: name => `Assalam-o-Alaikum ${name}, thank you for contacting Wapas Mila. I have checked your account and our team is reviewing your details now. You will receive an update shortly.`
    },
    {
      label: "Request More Details",
      build: name => `Assalam-o-Alaikum ${name}, thank you for reaching out. Could you please share a few more details (such as your city, item category, or post title) so I can help you right away?`
    },
    {
      label: "Safety & Handover Guide",
      build: name => `Assalam-o-Alaikum ${name}, please keep all communication inside Wapas Mila Private Chat, never share phone numbers or pay advance fees, and meet in a busy daytime public place for any handover.`
    },
    {
      label: "Issue Resolved",
      build: name => `Assalam-o-Alaikum ${name}, thank you for your patience. Your request has been handled and verified. Please let us know if you need any further help on Wapas Mila.`
    }
  ];

  function updateContactInboxSummary(allMessages) {
    const newCount = allMessages.filter(m => (m.status || "NEW") === "NEW").length;
    const repliedCount = allMessages.filter(m => m.status === "REPLIED").length;
    const resolvedCount = allMessages.filter(m => m.status === "RESOLVED").length;

    const badgeEl = $("#contactTabBadge");
    if (badgeEl) {
      badgeEl.hidden = newCount === 0;
      badgeEl.textContent = String(newCount);
    }

    const statsEl = $("#contactInboxStats");
    if (statsEl) {
      statsEl.replaceChildren(
        h("div", { class: "admin-contact-stat" }, h("b", {}, String(allMessages.length)), h("span", {}, "Total Messages")),
        h("div", { class: `admin-contact-stat${newCount > 0 ? " is-urgent" : ""}` }, h("b", {}, String(newCount)), h("span", {}, "Needs Reply")),
        h("div", { class: "admin-contact-stat" }, h("b", {}, String(repliedCount)), h("span", {}, "Replied")),
        h("div", { class: "admin-contact-stat" }, h("b", {}, String(resolvedCount)), h("span", {}, "Resolved"))
      );
    }
  }

  function renderContactMessages() {
    const listEl = $("#contactMessagesList");
    if (!listEl) return;

    const statusFilter = $("#contactStatusFilter")?.value || "";
    const accountFilter = $("#contactAccountFilter")?.value || "";
    const needle = ($("#contactSearchInput")?.value || "").trim().toLowerCase();

    const filtered = contactMessagesCache.filter(msg => {
      const msgStatus = msg.status || "NEW";
      if (statusFilter && msgStatus !== statusFilter) return false;
      const isGuest = msg.accountStatus === "GUEST" || !msg.uid;
      if (accountFilter === "GUEST" && !isGuest) return false;
      if (accountFilter === "MEMBER" && isGuest) return false;
      if (needle) {
        const haystack = [
          msg.senderName,
          msg.senderEmail,
          msg.subject,
          msg.category,
          msg.message,
          msg.adminReply
        ].join(" ").toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      return true;
    });

    if (!filtered.length) {
      listEl.replaceChildren(
        h("div", { class: "admin-contact-empty" },
          contactMessagesCache.length
            ? "No messages match your current filters."
            : "No Contact Us messages yet. Messages sent via salmanghania32@gmail.com or Contact Us will appear here.")
      );
      return;
    }

    listEl.replaceChildren(...filtered.map(msg => {
      const senderFirst = (msg.senderName || "Friend").trim().split(/\s+/)[0] || "Friend";
      const msgStatus = msg.status || "NEW";
      const statusBadgeClass = msgStatus === "NEW"
        ? "badge-PENDING"
        : msgStatus === "RESOLVED"
          ? "badge-APPROVED"
          : "badge-APPROVED";
      const statusLabel = msgStatus === "NEW" ? "NEEDS REPLY" : msgStatus;
      const accountLabel = msg.accountStatus === "GUEST" || !msg.uid
        ? "Website Guest"
        : `${msg.accountStatus || "Member"}`;

      const replyInput = h("textarea", {
        rows: "3",
        maxlength: "1000",
        class: "admin-contact-textarea",
        placeholder: `Write a professional reply to ${msg.senderName || "the sender"}...`
      });

      const templateBtns = REPLY_TEMPLATES.map(tpl =>
        h("button", {
          type: "button",
          class: "admin-template-btn",
          onclick: () => {
            replyInput.value = tpl.build(senderFirst);
            replyInput.focus();
          }
        }, tpl.label)
      );

      const sendReply = status => async () => {
        const reply = replyInput.value.trim();
        if (reply.length < 3) return toast("Write a reply first (at least 3 characters).", true);
        try {
          await api(`/contact-messages/${encodeURIComponent(msg.id)}/reply`, "POST", { status, reply });
          toast(status === "RESOLVED"
            ? "Reply saved and message marked Resolved."
            : "Reply saved and delivered to the user.");
          await loadContactMessages();
        } catch (error) { toast(error.message, true); }
      };

      const gmailSubject = `Re: ${msg.subject || "Wapas Mila Support"}`;
      const gmailBody = replyInput.value.trim()
        || `Assalam-o-Alaikum ${senderFirst},\n\nRegarding your message on Wapas Mila:\n`;
      const gmailWebUrl = () => {
        const bodyNow = replyInput.value.trim() || gmailBody;
        return `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(msg.senderEmail || "")}&su=${encodeURIComponent(gmailSubject)}&body=${encodeURIComponent(bodyNow)}`;
      };

      const card = h("article", { class: `admin-contact-card${msgStatus === "NEW" ? " is-new" : ""}` },
        h("div", { class: "admin-contact-card-head" },
          h("div", { class: "admin-contact-sender" },
            h("div", { class: "admin-contact-sender-row" },
              h("strong", {}, msg.senderName || "Visitor"),
              h("span", { class: "admin-contact-type" }, accountLabel),
              h("span", { class: "admin-contact-topic" }, msg.category || "General")
            ),
            h("div", { class: "admin-contact-meta" },
              msg.senderEmail || "No email provided",
              " · ",
              when(msg.createdAt)
            )
          ),
          h("div", { class: "admin-contact-badges" },
            h("span", { class: `badge ${statusBadgeClass}` }, statusLabel),
            h("span", { class: "admin-contact-delivery" }, msg.emailStatus === "SENT" ? "Email Sent" : "Dashboard Inbox")
          )
        ),
        h("div", { class: "admin-contact-subject" }, msg.subject || "(No subject)"),
        h("p", { class: "admin-contact-body" }, msg.message || "-"),
        msg.adminReply
          ? h("div", { class: "admin-contact-replied-box" },
              h("div", { class: "admin-contact-replied-head" },
                h("strong", {}, "Your Reply (Salman Ghani)"),
                msg.repliedAt ? h("span", {}, when(msg.repliedAt)) : null
              ),
              h("p", {}, msg.adminReply)
            )
          : null,
        h("div", { class: "admin-contact-composer" },
          h("div", { class: "admin-reply-templates" },
            h("span", { class: "admin-template-label" }, "Quick reply:"),
            ...templateBtns
          ),
          replyInput,
          h("div", { class: "admin-contact-actions" },
            h("button", { class: "btn btn-sm", type: "button", onclick: sendReply("REPLIED") }, msg.adminReply ? "Send Updated Reply" : "Send Reply"),
            h("button", { class: "btn btn-sm btn-outline", type: "button", onclick: sendReply("RESOLVED") }, "Reply & Mark Resolved"),
            msg.senderEmail
              ? h("a", {
                  class: "btn btn-sm btn-outline",
                  href: gmailWebUrl(),
                  target: "_blank",
                  rel: "noopener noreferrer",
                  onclick: ev => { ev.currentTarget.href = gmailWebUrl(); }
                }, "Open in Gmail")
              : null
          )
        )
      );

      return card;
    }));
  }

  function wireContactFilters() {
    if (contactFiltersWired) return;
    contactFiltersWired = true;
    $("#contactStatusFilter")?.addEventListener("change", renderContactMessages);
    $("#contactAccountFilter")?.addEventListener("change", renderContactMessages);
    $("#contactSearchInput")?.addEventListener("input", renderContactMessages);
    $("#contactReloadBtn")?.addEventListener("click", async () => {
      const btn = $("#contactReloadBtn");
      if (btn) { btn.disabled = true; btn.textContent = "Refreshing..."; }
      try {
        await loadContactMessages();
        toast("Contact inbox refreshed.");
      } catch (e) {
        toast(e.message, true);
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = "Refresh Inbox"; }
      }
    });
  }

  async function loadContactMessages() {
    wireContactFilters();
    const { messages } = await api("/contact-messages");
    contactMessagesCache = Array.isArray(messages) ? messages : [];
    updateContactInboxSummary(contactMessagesCache);
    renderContactMessages();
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
