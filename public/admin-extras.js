// Admin additions: account review requests (with inline approve/reject/info actions),
// returned-item records, e-mail delivery tracking, and member warning history.
export function createAdminExtras({ api, h, toast, apiBase, getToken, renderAvatarEl, onUserDecision, confirmAction, askReason, onReturnedChange, onMarketplaceChange }) {
  const $ = selector => document.querySelector(selector);
  const when = ms => (ms ? new Date(ms).toLocaleString() : "-");
  const cell = (...kids) => h("td", {}, ...kids);
  const rows = (body, items, build, emptyText, cols) => {
    if (!body) return;
    body.replaceChildren(...(items.length ? items.map(build)
      : [h("tr", {}, h("td", { colspan: String(cols), class: "hint" }, emptyText))]));
  };

  const setBusy = (btn, busyText) => {
    if (!btn) return () => {};
    const prevText = btn.textContent;
    const prevDisabled = btn.disabled;
    btn.disabled = true;
    if (busyText) btn.textContent = busyText;
    return () => {
      btn.disabled = prevDisabled;
      btn.textContent = prevText;
    };
  };

  const mediaSrc = url => {
    const raw = String(url || "").trim();
    if (!raw) return "";
    if (raw.startsWith("/") && apiBase) return `${apiBase}${raw}`;
    return raw;
  };

  const initialsOf = (name, fallback = "WM") => {
    const src = String(name || fallback).trim();
    const parts = src.split(/\s+/).filter(Boolean);
    return (parts.length >= 2 ? parts[0][0] + parts[1][0] : src.slice(0, 2)).toUpperCase();
  };

  function openImagePreview(url, title = "Image Preview", subtitle = "") {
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

  function makeLogoThumb(url, name, subtitle = "", extraClass = "") {
    const cls = `wmad-entity-logo${extraClass ? ` ${extraClass}` : ""}`;
    const src = mediaSrc(url);
    const makeMonogram = () => h("span", { class: `${cls} is-monogram`, "aria-hidden": "true" }, initialsOf(name, "SH"));
    if (!src) return makeMonogram();
    const wrap = h("div", { class: `${cls} is-img`, title: "Click to enlarge" });
    const img = h("img", { src, alt: `${name || "Shop"} logo`, loading: "lazy", referrerpolicy: "no-referrer" });
    img.addEventListener("error", () => wrap.replaceWith(makeMonogram()));
    wrap.addEventListener("click", () => openImagePreview(src, `${name || "Shop"} Logo`, subtitle));
    wrap.append(img);
    return wrap;
  }

  function makeAvatarNode({ uid = "", path = "", name = "", email = "", photoURL = "", subtitle = "", sizeClass = "" } = {}) {
    const cls = `wmad-entity-avatar${sizeClass ? ` ${sizeClass}` : ""}`;
    const el = h("span", { class: cls, title: name ? `${name} photo` : "Profile photo" }, initialsOf(name || email, "WM"));
    if (renderAvatarEl) {
      renderAvatarEl(el, { uid, path, name, email, photoURL: mediaSrc(photoURL) });
    } else if (photoURL) {
      const src = mediaSrc(photoURL);
      const img = h("img", { src, alt: `${name || "User"} photo`, referrerpolicy: "no-referrer" });
      img.addEventListener("error", () => el.replaceChildren(document.createTextNode(initialsOf(name || email, "WM"))));
      el.replaceChildren(img);
    }
    el.addEventListener("click", () => {
      const img = el.querySelector("img");
      if (img && img.src) {
        openImagePreview(img.src, `${name || "Profile"} Photo`, subtitle || email || "");
      }
    });
    return el;
  }

  function detailItem(label, value) {
    if (value === null || value === undefined || String(value).trim() === "") return null;
    return h("div", { class: "wmad-detail-cell" },
      h("span", { class: "wmad-detail-label" }, label),
      h("strong", { class: "wmad-detail-val" }, String(value))
    );
  }

  function renderShopPaymentChips(shop) {
    const chips = [];
    const accounts = Array.isArray(shop?.paymentAccounts) ? shop.paymentAccounts : [];
    for (const acc of accounts) {
      const label = acc.provider === "BANK" ? (acc.bankName || "Bank") : (acc.label || acc.provider || "Account");
      const meta = [acc.number, acc.title].filter(Boolean).join(" · ");
      if (meta) chips.push(h("span", { class: "wmad-pay-chip" }, h("b", {}, label), ` ${meta}`));
    }
    if (!chips.length) {
      if (shop?.easypaisaNumber) chips.push(h("span", { class: "wmad-pay-chip" }, h("b", {}, "Easypaisa"), ` ${shop.easypaisaNumber}${shop.easypaisaTitle ? ` · ${shop.easypaisaTitle}` : ""}`));
      if (shop?.jazzcashNumber) chips.push(h("span", { class: "wmad-pay-chip" }, h("b", {}, "JazzCash"), ` ${shop.jazzcashNumber}${shop.jazzcashTitle ? ` · ${shop.jazzcashTitle}` : ""}`));
      if (shop?.bankAccountNumber) chips.push(h("span", { class: "wmad-pay-chip" }, h("b", {}, shop.bankName || "Bank"), ` ${shop.bankAccountNumber}${shop.bankAccountTitle ? ` · ${shop.bankAccountTitle}` : ""}`));
    }
    if (!chips.length) return null;
    return h("div", { class: "wmad-pay-chips" }, h("span", { class: "wmad-detail-label" }, "Payment Accounts:"), ...chips);
  }

  // ----- review requests -----
  let reviewRequestsCache = [];
  function renderReviews() {
    rows($("#reviewBody"), reviewRequestsCache, request => {
      const replies = Array.isArray(request.replies) ? request.replies : [];
      const thread = h("div", {}, h("div", {}, request.message || "(no message)"),
        ...replies.map(reply => h("div", { class: "hint" },
          `${reply.from === "MEMBER" ? "Member" : "Admin"}: ${reply.message}`)));
      const reply = h("textarea", { rows: "2", maxlength: "1000", placeholder: "Reply to the member" });
      const send = (status, btn) => async () => {
        const msgText = reply.value.trim();
        const restore = setBusy(btn, "Saving...");
        try {
          await api(`/review-requests/${request.id}/reply`, "POST", { status, message: msgText });
          request.status = status;
          if (msgText) {
            request.replies = [...replies, { from: "ADMIN", message: msgText, at: Date.now() }];
          }
          renderReviews();
          toast("Reply saved. The member was notified.");
        } catch (error) {
          toast(error.message, true);
          restore();
        }
      };
      const makeAcctBtn = (label, cls, action) => {
        const btn = h("button", { class: cls, type: "button" }, label);
        btn.onclick = () => onUserDecision?.({ uid: request.uid, fullName: request.fullName, email: request.email }, action, btn);
        return btn;
      };
      const accountBtns = h("div", { class: "acts", style: "margin-top:6px" },
        makeAcctBtn("Approve account", "btn btn-sm", "approve"),
        makeAcctBtn("Request info", "btn btn-sm btn-outline", "request-info"),
        makeAcctBtn("Reject account", "btn btn-sm btn-warn", "reject")
      );
      const inReviewBtn = h("button", { class: "btn btn-sm btn-outline", type: "button" }, "Reply: in review");
      inReviewBtn.onclick = send("IN_REVIEW", inReviewBtn);
      const resolveBtn = h("button", { class: "btn btn-sm", type: "button" }, "Reply & resolve");
      resolveBtn.onclick = send("RESOLVED", resolveBtn);
      return h("tr", {}, cell(h("b", {}, request.fullName || "-"), h("div", { class: "hint" }, request.email),
        h("div", { class: "hint" }, request.emailVerified ? "Email verified" : "Email NOT verified")),
        cell(when(request.createdAt)), cell(h("span", { class: "badge" }, request.status)), cell(thread),
        cell(request.status === "RESOLVED"
          ? h("span", { class: "hint" }, "Closed")
          : h("div", {}, reply,
            h("div", { class: "acts", style: "margin-top:6px" }, inReviewBtn, resolveBtn),
            accountBtns)));
    }, "No account review requests.", 5);
  }

  async function loadReviews(prefetched = null) {
    const data = prefetched && Array.isArray(prefetched.requests) ? prefetched : await api("/review-requests");
    reviewRequestsCache = Array.isArray(data.requests) ? data.requests : [];
    renderReviews();
  }

  // ----- returned items (pending verification + verified history) -----
  function loadAdminPostThumb(item, photoEl, isVerified = false) {
    if (!item.photoCount || !photoEl) return;
    const endpoint = isVerified
      ? `${apiBase}/api/admin/returned-items/${encodeURIComponent(item.id)}/photos/0`
      : `${apiBase}/api/admin/posts/${encodeURIComponent(item.id)}/photos/0`;
    getToken()
      .then(token => fetch(endpoint, { headers: { Authorization: `Bearer ${token}` } }))
      .then(response => (response.ok ? response.blob() : Promise.reject()))
      .then(blob => photoEl.replaceWith(h("img", { src: URL.createObjectURL(blob), alt: "", style: "width:64px;height:64px;object-fit:cover;border-radius:8px" })))
      .catch(() => { photoEl.textContent = "Photo unavailable"; });
  }

  async function loadReturned() {
    const data = await api("/returned-items");
    const items = Array.isArray(data.items) ? data.items : [];
    const pending = Array.isArray(data.pending) ? data.pending : [];
    const awaitingCount = pending.filter(p => p.status === "AWAITING_ADMIN").length;
    const badgeEl = $("#returnedTabBadge");
    if (badgeEl) {
      badgeEl.hidden = awaitingCount === 0;
      badgeEl.textContent = String(awaitingCount);
    }

    rows($("#pendingReturnsBody"), pending, item => {
      const photo = h("span", { class: "hint" }, item.photoCount ? "Loading photo..." : "No photo");
      loadAdminPostThumb(item, photo, false);

      const isDisputed = item.status === "DISPUTED";
      const statusBadge = h("span", { class: `badge ${isDisputed ? "badge-REJECTED" : "badge-PENDING"}` },
        isDisputed ? "DISPUTED" : "AWAITING VERIFICATION");

      const acts = [];
      if (!isDisputed) {
        const verifyBtn = h("button", { class: "btn btn-sm", type: "button" }, "Verify & Award Star");
        verifyBtn.onclick = async () => {
          const ok = confirmAction
            ? await confirmAction({
              title: "Verify Return & Issue Certificate?",
              text: `Confirm handover of "${item.title || item.id}" between ${item.ownerName || "Owner"} and ${item.finderName || "Finder"}? This closes the listing, awards 1 Hero star, and issues a certificate.`,
              okText: "Verify Return"
            })
            : false;
          if (!ok) return;
          const restore = setBusy(verifyBtn, "Verifying...");
          try {
            await api(`/returns/${encodeURIComponent(item.id)}/verify`, "POST");
            toast("Return verified! Hero star and certificate issued.");
            await loadReturned();
            onReturnedChange?.();
          } catch (error) {
            toast(error.message, true);
            restore();
          }
        };
        acts.push(verifyBtn);
      }

      const disputeBtn = h("button", { class: "btn btn-sm btn-warn", type: "button" }, isDisputed ? "Update Dispute" : "Dispute");
      disputeBtn.onclick = async () => {
        const reason = askReason
          ? await askReason({
            title: `Mark Return Disputed (${item.title || item.id})`,
            hint: "Record why this return is under investigation.",
            required: true,
            defaultValue: item.dispute || "",
            submitText: "Mark Disputed",
            danger: true
          })
          : null;
        if (!reason) return;
        const restore = setBusy(disputeBtn, "Saving...");
        try {
          await api(`/returns/${encodeURIComponent(item.id)}/dispute`, "POST", { reason });
          toast("Return marked as disputed for investigation.");
          await loadReturned();
          onReturnedChange?.();
        } catch (error) {
          toast(error.message, true);
          restore();
        }
      };
      acts.push(disputeBtn);

      return h("tr", {},
        cell(photo),
        cell(h("b", {}, item.title || "-"),
          h("div", { class: "hint" }, `${item.postType || "ITEM"} · ${item.category || ""}`),
          item.dispute ? h("div", { class: "hint", style: "color:#b3261e" }, `Dispute: ${item.dispute}`) : null),
        cell(item.cityName || "-"),
        cell(
          h("div", {}, `Owner: ${item.ownerName || item.ownerId} ${item.ownerConfirmed ? "✓" : "(pending)"}`),
          h("div", {}, `Finder: ${item.finderName || item.finderId} ${item.finderConfirmed ? "✓" : "(pending)"}`)
        ),
        cell(statusBadge, item.updatedAt ? h("div", { class: "hint" }, when(item.updatedAt)) : null),
        cell(h("div", { class: "acts" }, ...acts))
      );
    }, "No return handovers awaiting verification.", 6);

    rows($("#returnedBody"), items, item => {
      const photo = h("span", { class: "hint" }, item.photoCount ? "Loading photo..." : "No photo");
      loadAdminPostThumb(item, photo, true);
      return h("tr", {}, cell(photo), cell(h("b", {}, item.title || "-"), h("div", { class: "hint" }, `${item.postType} · ${item.category || ""}`),
        h("div", { class: "hint" }, item.description)),
        cell(`${item.cityName || "-"}`), cell(h("div", {}, `Owner: ${item.ownerName} (${item.ownerEmail})`), h("div", {}, `Finder: ${item.finderName} (${item.finderEmail})`)),
        cell(when(item.returnedAt)), cell(h("span", { class: "badge badge-APPROVED" }, "Returned"),
          item.stillPublic ? h("div", { class: "hint", style: "color:#b3261e" }, "Still public - run reconcile") : null));
    }, "No returned items yet.", 6);
  }

  // ----- e-mail deliveries -----
  let emailDeliveriesCache = [];
  let emailConfigCache = { configured: false, provider: "NONE", missing: [] };
  let emailControlsWired = false;

  const EMAIL_STATUS_UI = {
    SENT: { label: "Sent", cls: "badge-APPROVED" },
    HANDLED_MANUALLY: { label: "Handled Manually", cls: "badge-APPROVED" },
    NOT_CONFIGURED: { label: "Setup Pending", cls: "badge-PENDING" },
    QUEUED: { label: "Queued", cls: "badge-PENDING" },
    SENDING: { label: "Sending", cls: "badge-PENDING" },
    FAILED: { label: "Failed (Will Retry)", cls: "badge-REJECTED" },
    FAILED_PERMANENT: { label: "Failed (Stopped)", cls: "badge-REJECTED" }
  };

  function friendlyEmailError(delivery) {
    if (delivery.status === "SENT") return "Delivered automatically";
    if (delivery.status === "HANDLED_MANUALLY") return "Confirmed manually by Admin";
    const err = String(delivery.lastError || "").trim();
    if (!err || err === "NOT_CONFIGURED") {
      return emailConfigCache?.configured
        ? "Waiting for scheduled retry"
        : "Server email provider not configured yet";
    }
    if (err === "INVALID_RECIPIENT") return "Invalid recipient email address";
    if (err === "NETWORK") return "Temporary network error";
    if (err === "SMTP_ERROR") return "SMTP delivery error";
    if (err === "HTTP_401") return "Invalid EMAIL_API_KEY (email provider rejected authentication)";
    if (err === "HTTP_403") return "Sender domain (wapasmila.store) or API key rejected by email provider (HTTP 403)";
    if (err === "HTTP_422") return "Email provider rejected sender/recipient format (HTTP 422)";
    if (err === "HTTP_429") return "Email rate limit reached (will retry automatically)";
    if (/^HTTP_5\d\d$/.test(err)) return `Temporary email provider error (${err}, will retry)`;
    if (err === "UNEXPECTED") return "Unexpected error while sending email";
    return err;
  }

  function buildApprovalMailText(delivery) {
    const name = String(delivery.recipientName || "Member").trim() || "Member";
    const loginUrl = `${location.origin}/login.html`;
    return [
      `Assalam-o-Alaikum ${name},`,
      "",
      "Good news! Your Wapas Mila account has been approved by the Admin team.",
      "Your full member workspace is now active — you can report lost or found items and message other members safely.",
      "",
      `Log in here: ${loginUrl}`,
      "",
      "— Salman Ghani, Wapas Mila Team"
    ].join("\n");
  }

  function buildApprovalMailto(delivery) {
    const to = String(delivery.to || "").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(to)) return "";
    const subject = encodeURIComponent("Your Wapas Mila account has been approved");
    const body = encodeURIComponent(buildApprovalMailText(delivery));
    return `mailto:${encodeURIComponent(to)}?subject=${subject}&body=${body}`;
  }

  function renderEmailHeaderAndStats() {
    const banner = $("#emailConfigBanner");
    const retryAllBtn = $("#emailRetryAllBtn");
    const testBtn = $("#emailTestBtn");
    const configured = Boolean(emailConfigCache?.configured);
    const missing = Array.isArray(emailConfigCache?.missing) ? emailConfigCache.missing : [];
    const attentionCount = emailDeliveriesCache.filter(d => !["SENT", "HANDLED_MANUALLY"].includes(d.status)).length;

    if (testBtn) {
      testBtn.hidden = !configured;
    }

    if (retryAllBtn) {
      retryAllBtn.hidden = !configured || attentionCount === 0;
      retryAllBtn.textContent = attentionCount ? `Retry All Pending (${attentionCount})` : "Retry All Pending";
    }

    const tabBadge = $("#emailTabBadge");
    if (tabBadge) {
      tabBadge.hidden = attentionCount === 0;
      tabBadge.textContent = String(attentionCount);
    }

    if (banner) {
      banner.hidden = false;
      banner.className = `admin-email-banner ${configured ? "is-ok" : "is-setup"}`;
      if (configured) {
        const sourceTag = emailConfigCache?.providerSource ? ` via ${emailConfigCache.providerSource}` : "";
        const senderNote = emailConfigCache?.fromAddress ? ` Sender: ${emailConfigCache.fromAddress}.` : "";
        const domainNote = emailConfigCache?.siteUrl ? ` Active domain: ${emailConfigCache.siteUrl}.` : "";
        banner.replaceChildren(
          h("div", { class: "admin-email-banner-copy" },
            h("strong", {}, `Automated Email Delivery Active (${emailConfigCache.provider || "Configured"}${sourceTag})`),
            h("p", {}, `Approved accounts automatically receive an email notification along with their instant in-app approval alert.${senderNote}${domainNote}`))
        );
      } else {
        const missingList = missing.length ? missing.join(", ") : "EMAIL_SMTP_URL or EMAIL_API_KEY, EMAIL_FROM, PUBLIC_SITE_URL";
        const runtimeLabel = emailConfigCache?.runtime ? ` (${emailConfigCache.runtime})` : "";
        const seenKeys = Array.isArray(emailConfigCache?.seenEmailEnvKeys) ? emailConfigCache.seenEmailEnvKeys.filter(Boolean) : [];
        banner.replaceChildren(
          h("div", { class: "admin-email-banner-copy" },
            h("strong", {}, `Automated Email Setup Pending${runtimeLabel} — In-App Approval Alerts Are Active`),
            h("p", {}, "Members already receive instant in-app approval notifications and can log in immediately. The live backend does not yet see: ", h("code", {}, missingList), "."),
            seenKeys.length
              ? h("p", { class: "hint", style: "margin:4px 0 0" }, "Email-related keys visible on live runtime (names only): ", h("code", {}, seenKeys.join(", ")), ".")
              : null,
            h("p", { class: "hint", style: "margin:4px 0 0" }, "On Cloudflare, open ", h("strong", {}, "Workers & Pages -> wapas-mila -> Settings -> Variables and Secrets"), " (Worker, not Pages), add ", h("code", {}, "EMAIL_API_KEY"), " (or ", h("code", {}, "RESEND_API_KEY"), ") as a ", h("strong", {}, "Production Secret"), " with your ", h("code", {}, "re_..."), " key, and click ", h("strong", {}, "Deploy"), " so the live Worker reloads the secret."))
        );
      }
    }

    const statsEl = $("#emailStatsStrip");
    if (statsEl) {
      const sentCount = emailDeliveriesCache.filter(d => d.status === "SENT").length;
      const handledCount = emailDeliveriesCache.filter(d => d.status === "HANDLED_MANUALLY").length;
      const pendingCount = emailDeliveriesCache.filter(d => ["NOT_CONFIGURED", "QUEUED", "SENDING"].includes(d.status)).length;
      const failedCount = emailDeliveriesCache.filter(d => ["FAILED", "FAILED_PERMANENT"].includes(d.status)).length;
      statsEl.replaceChildren(
        h("div", { class: "admin-contact-stat" }, h("b", {}, String(emailDeliveriesCache.length)), h("span", {}, "Total Records")),
        h("div", { class: "admin-contact-stat" }, h("b", {}, String(sentCount)), h("span", {}, "Sent Automatically")),
        h("div", { class: `admin-contact-stat${pendingCount > 0 ? " is-urgent" : ""}` }, h("b", {}, String(pendingCount)), h("span", {}, "Waiting Setup / Queue")),
        h("div", { class: "admin-contact-stat" }, h("b", {}, String(failedCount)), h("span", {}, "Failed")),
        h("div", { class: "admin-contact-stat" }, h("b", {}, String(handledCount)), h("span", {}, "Handled Manually"))
      );
    }
  }

  function renderEmailTable() {
    const statusFilter = $("#emailStatusFilter")?.value || "ALL";
    const search = ($("#emailSearchInput")?.value || "").trim().toLowerCase();
    const filtered = emailDeliveriesCache.filter(d => {
      if (statusFilter === "ATTENTION" && ["SENT", "HANDLED_MANUALLY"].includes(d.status)) return false;
      if (statusFilter === "FAILED" && !["FAILED", "FAILED_PERMANENT"].includes(d.status)) return false;
      if (!["ALL", "ATTENTION", "FAILED"].includes(statusFilter) && d.status !== statusFilter) return false;
      if (search) {
        const hay = `${d.recipientName || ""} ${d.to || ""} ${d.kind || ""}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    const configured = Boolean(emailConfigCache?.configured);
    rows($("#emailBody"), filtered, delivery => {
      const badgeMeta = EMAIL_STATUS_UI[delivery.status] || { label: delivery.status || "Unknown", cls: "badge-PENDING" };
      const kindLabel = delivery.kind === "APPROVAL" ? "Approval" : (delivery.kind || "-");
      const timeLabel = delivery.status === "SENT"
        ? when(delivery.sentAt)
        : delivery.status === "HANDLED_MANUALLY"
          ? `Handled ${when(delivery.handledAt || delivery.sentAt)}`
          : delivery.status === "NOT_CONFIGURED" && !configured
            ? "Paused until setup"
            : delivery.nextRetryAt
              ? `Retry ${when(delivery.nextRetryAt)}`
              : "-";

      let actionNode;
      if (delivery.status === "SENT") {
        actionNode = h("span", { class: "hint" }, "Delivered");
      } else if (delivery.status === "HANDLED_MANUALLY") {
        actionNode = h("span", { class: "hint" }, "Handled");
      } else {
        const btns = [];
        if (configured) {
          const retryBtn = h("button", { class: "btn btn-sm", type: "button" }, "Retry now");
          retryBtn.onclick = async () => {
            const restore = setBusy(retryBtn, "Sending...");
            try {
              const result = await api(`/email-deliveries/${delivery.id}/retry`, "POST");
              if (result.emailConfig) emailConfigCache = result.emailConfig;
              delivery.status = result.status || delivery.status;
              if (typeof result.attempts === "number") delivery.attempts = result.attempts;
              if (result.status === "SENT") {
                delivery.sentAt = Date.now();
                delivery.lastError = "";
                toast("Approval email sent successfully.");
              } else {
                delivery.lastError = result.lastError || delivery.lastError || "";
                if (result.status === "NOT_CONFIGURED") {
                  toast("Automated email provider is still not configured on the server.", true);
                } else {
                  toast(friendlyEmailError(delivery) || `Email status: ${result.status}`, true);
                }
              }
              renderEmailHeaderAndStats();
              renderEmailTable();
            } catch (error) {
              toast(error.message, true);
              restore();
            }
          };
          btns.push(retryBtn);
        } else {
          const mailto = buildApprovalMailto(delivery);
          if (mailto) {
            btns.push(h("a", { class: "btn btn-sm", href: mailto }, "Email App"));
          }
          btns.push(h("button", {
            class: "btn btn-sm btn-outline", type: "button", onclick: async () => {
              const text = buildApprovalMailText(delivery);
              try {
                await navigator.clipboard.writeText(text);
                toast(`Copied approval message for ${delivery.recipientName || delivery.to}.`);
              } catch {
                toast("Could not copy automatically. Use 'Email App' instead.", true);
              }
            }
          }, "Copy Text"));
        }
        const handledBtn = h("button", { class: "btn btn-sm btn-outline", type: "button" }, "Mark Handled");
        handledBtn.onclick = async () => {
          const restore = setBusy(handledBtn, "Saving...");
          try {
            await api(`/email-deliveries/${delivery.id}/mark-handled`, "POST", { notifyInApp: true });
            delivery.status = "HANDLED_MANUALLY";
            delivery.handledAt = Date.now();
            renderEmailHeaderAndStats();
            renderEmailTable();
            toast("Marked as handled manually. In-app approval alert is active.");
          } catch (error) {
            toast(error.message, true);
            restore();
          }
        };
        btns.push(handledBtn);
        actionNode = h("div", { class: "acts admin-email-actions" }, ...btns);
      }

      return h("tr", {},
        cell(h("strong", {}, delivery.recipientName || "-"), h("span", { class: "admin-email-addr" }, delivery.to || "-")),
        cell(kindLabel),
        cell(h("span", { class: `badge ${badgeMeta.cls}` }, badgeMeta.label)),
        cell(String(delivery.attempts)),
        cell(h("span", { class: "hint" }, friendlyEmailError(delivery))),
        cell(timeLabel),
        cell(actionNode));
    }, emailDeliveriesCache.length ? "No email records match this filter." : "No approval emails recorded yet.", 7);
  }

  function wireEmailControls() {
    if (emailControlsWired) return;
    emailControlsWired = true;
    $("#emailStatusFilter")?.addEventListener("change", renderEmailTable);
    $("#emailSearchInput")?.addEventListener("input", renderEmailTable);
    $("#emailReloadBtn")?.addEventListener("click", async () => {
      const btn = $("#emailReloadBtn");
      if (btn) { btn.disabled = true; btn.textContent = "Refreshing..."; }
      try {
        await loadEmails();
        toast("Email delivery status refreshed.");
      } catch (error) {
        toast(error.message, true);
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = "Refresh"; }
      }
    });
    $("#emailTestBtn")?.addEventListener("click", async () => {
      const btn = $("#emailTestBtn");
      if (btn) { btn.disabled = true; btn.textContent = "Testing..."; }
      try {
        const result = await api("/email-deliveries/test", "POST");
        toast(`Test email sent to ${result.to || "admin email"}.`);
      } catch (error) {
        toast(error.message, true);
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = "Send Test Email"; }
      }
    });
    $("#emailRetryAllBtn")?.addEventListener("click", async () => {
      const btn = $("#emailRetryAllBtn");
      if (btn) { btn.disabled = true; btn.textContent = "Sending..."; }
      try {
        const result = await api("/email-deliveries/retry-all", "POST");
        toast(`Batch complete: ${result.sent} sent, ${result.failed} remaining.`);
        await loadEmails();
      } catch (error) {
        toast(error.message, true);
      } finally {
        if (btn) btn.disabled = false;
        renderEmailHeaderAndStats();
      }
    });
  }

  async function loadEmails() {
    wireEmailControls();
    const data = await api("/email-deliveries");
    emailDeliveriesCache = Array.isArray(data.deliveries) ? data.deliveries : [];
    emailConfigCache = data.emailConfig || { configured: false, provider: "NONE", missing: [] };
    renderEmailHeaderAndStats();
    renderEmailTable();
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

      const sendReply = (status, btn) => async () => {
        const reply = replyInput.value.trim();
        if (reply.length < 3) return toast("Write a reply first (at least 3 characters).", true);
        const restore = setBusy(btn, "Sending...");
        try {
          await api(`/contact-messages/${encodeURIComponent(msg.id)}/reply`, "POST", { status, reply });
          msg.adminReply = reply;
          msg.status = status;
          msg.repliedAt = Date.now();
          updateContactInboxSummary(contactMessagesCache);
          renderContactMessages();
          toast(status === "RESOLVED"
            ? "Reply saved and message marked Resolved."
            : "Reply saved and delivered to the user.");
        } catch (error) {
          toast(error.message, true);
          restore();
        }
      };

      const gmailSubject = `Re: ${msg.subject || "Wapas Mila Support"}`;
      const gmailBody = replyInput.value.trim()
        || `Assalam-o-Alaikum ${senderFirst},\n\nRegarding your message on Wapas Mila:\n`;
      const gmailWebUrl = () => {
        const bodyNow = replyInput.value.trim() || gmailBody;
        return `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(msg.senderEmail || "")}&su=${encodeURIComponent(gmailSubject)}&body=${encodeURIComponent(bodyNow)}`;
      };

      const sendBtn = h("button", { class: "btn btn-sm", type: "button" }, msg.adminReply ? "Send Updated Reply" : "Send Reply");
      sendBtn.onclick = sendReply("REPLIED", sendBtn);
      const resolveBtn = h("button", { class: "btn btn-sm btn-outline", type: "button" }, "Reply & Mark Resolved");
      resolveBtn.onclick = sendReply("RESOLVED", resolveBtn);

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
            sendBtn,
            resolveBtn,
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

  async function loadContactMessages(prefetched = null) {
    wireContactFilters();
    const data = prefetched && Array.isArray(prefetched.messages) ? prefetched : await api("/contact-messages");
    contactMessagesCache = Array.isArray(data.messages) ? data.messages : [];
    updateContactInboxSummary(contactMessagesCache);
    renderContactMessages();
  }

  // ----- community feedback messages -----
  let communityMessagesCache = [];
  let communityFiltersWired = false;

  const COMMUNITY_REPLY_TEMPLATES = [
    {
      label: "Thank You & Noted",
      build: name => `Assalam-o-Alaikum ${name}, thank you for sharing your feedback with the Wapas Mila community! We have noted your suggestion for our improvement roadmap.`
    },
    {
      label: "Planned Next Update",
      build: name => `Assalam-o-Alaikum ${name}, great suggestion! Our team is working on this improvement and will include it in an upcoming Wapas Mila release.`
    },
    {
      label: "Fixed / Updated",
      build: name => `Assalam-o-Alaikum ${name}, thank you for reporting this. We have updated the website experience—please refresh and let us know how it feels now.`
    },
    {
      label: "Need More Info",
      build: name => `Assalam-o-Alaikum ${name}, thank you for the feedback. Could you share a bit more detail on which screen or device you noticed this so we can improve it faster?`
    }
  ];

  function updateCommunitySummary(allMessages) {
    const needsReplyCount = allMessages.filter(m => (m.status || "VISIBLE") === "VISIBLE" && !m.adminReply).length;
    const repliedCount = allMessages.filter(m => Boolean(m.adminReply) || m.status === "REPLIED").length;
    const hiddenCount = allMessages.filter(m => m.status === "HIDDEN").length;

    const badgeEl = $("#communityTabBadge");
    if (badgeEl) {
      badgeEl.hidden = needsReplyCount === 0;
      badgeEl.textContent = String(needsReplyCount);
    }

    const statsEl = $("#communityInboxStats");
    if (statsEl) {
      statsEl.replaceChildren(
        h("div", { class: "admin-contact-stat" }, h("b", {}, String(allMessages.length)), h("span", {}, "Total Feedback")),
        h("div", { class: `admin-contact-stat${needsReplyCount > 0 ? " is-urgent" : ""}` }, h("b", {}, String(needsReplyCount)), h("span", {}, "Needs Reply")),
        h("div", { class: "admin-contact-stat" }, h("b", {}, String(repliedCount)), h("span", {}, "Admin Replied")),
        h("div", { class: "admin-contact-stat" }, h("b", {}, String(hiddenCount)), h("span", {}, "Hidden"))
      );
    }
  }

  function renderCommunityMessages() {
    const listEl = $("#communityMessagesList");
    if (!listEl) return;

    const statusFilter = $("#communityStatusFilter")?.value || "";
    const categoryFilter = $("#communityCategoryFilter")?.value || "";
    const needle = ($("#communitySearchInput")?.value || "").trim().toLowerCase();

    const filtered = communityMessagesCache.filter(msg => {
      const msgStatus = msg.status || "VISIBLE";
      if (statusFilter && msgStatus !== statusFilter) return false;
      if (categoryFilter && msg.category !== categoryFilter) return false;
      if (needle) {
        const haystack = [
          msg.authorFullName,
          msg.authorDisplayName,
          msg.authorEmail,
          msg.authorCity,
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
          communityMessagesCache.length
            ? "No community feedback matches your current filters."
            : "No community feedback posted yet. Signed-in members can post suggestions on the Community page.")
      );
      return;
    }

    listEl.replaceChildren(...filtered.map(msg => {
      const firstName = (msg.authorFullName || msg.authorDisplayName || "Friend").trim().split(/\s+/)[0] || "Friend";
      const msgStatus = msg.status || "VISIBLE";
      const badgeClass = msgStatus === "HIDDEN"
        ? "badge-REJECTED"
        : msg.adminReply || msgStatus === "REPLIED"
          ? "badge-APPROVED"
          : "badge-PENDING";
      const statusLabel = msgStatus === "HIDDEN"
        ? "HIDDEN"
        : (msg.adminReply || msgStatus === "REPLIED")
          ? "REPLIED"
          : "NEEDS REPLY";

      const replyInput = h("textarea", {
        rows: "3",
        maxlength: "1000",
        class: "admin-contact-textarea",
        placeholder: `Write an official reply to ${msg.authorDisplayName || firstName} (visible on Community page)...`
      });
      if (msg.adminReply) replyInput.value = msg.adminReply;

      const templateBtns = COMMUNITY_REPLY_TEMPLATES.map(tpl =>
        h("button", {
          type: "button",
          class: "admin-template-btn",
          onclick: () => {
            replyInput.value = tpl.build(firstName);
            replyInput.focus();
          }
        }, tpl.label)
      );

      const sendBtn = h("button", { class: "btn btn-sm", type: "button" }, msg.adminReply ? "Update Official Reply" : "Publish Reply");
      sendBtn.onclick = async () => {
        const reply = replyInput.value.trim();
        if (reply.length < 3) return toast("Write a reply first (at least 3 characters).", true);
        const restore = setBusy(sendBtn, "Publishing...");
        try {
          await api(`/community-messages/${encodeURIComponent(msg.id)}/reply`, "POST", { action: "REPLY", reply });
          msg.adminReply = reply;
          msg.status = "REPLIED";
          msg.repliedAt = Date.now();
          updateCommunitySummary(communityMessagesCache);
          renderCommunityMessages();
          toast("Official Admin reply published to the Community page.");
        } catch (error) {
          toast(error.message, true);
          restore();
        }
      };

      const visBtn = h("button", { class: "btn btn-sm btn-outline", type: "button" }, msgStatus === "HIDDEN" ? "Show in Community" : "Hide from Community");
      visBtn.onclick = async () => {
        const action = msgStatus === "HIDDEN" ? "SHOW" : "HIDE";
        const restore = setBusy(visBtn, action === "HIDE" ? "Hiding..." : "Showing...");
        try {
          await api(`/community-messages/${encodeURIComponent(msg.id)}/reply`, "POST", { action });
          msg.status = action === "HIDE" ? "HIDDEN" : (msg.adminReply ? "REPLIED" : "VISIBLE");
          updateCommunitySummary(communityMessagesCache);
          renderCommunityMessages();
          toast(action === "HIDE" ? "Feedback hidden from member view." : "Feedback restored to member view.");
        } catch (error) {
          toast(error.message, true);
          restore();
        }
      };

      const delBtn = h("button", { class: "btn btn-sm btn-warn", type: "button" }, "Delete");
      delBtn.onclick = async () => {
        const ok = confirmAction
          ? await confirmAction({
            title: "Delete Community Feedback?",
            text: `Permanently delete this feedback message from ${msg.authorFullName || msg.authorDisplayName || "member"}?`,
            okText: "Delete Feedback",
            danger: true
          })
          : false;
        if (!ok) return;
        const restore = setBusy(delBtn, "Deleting...");
        try {
          await api(`/community-messages/${encodeURIComponent(msg.id)}/reply`, "POST", { action: "DELETE" });
          communityMessagesCache = communityMessagesCache.filter(item => item.id !== msg.id);
          updateCommunitySummary(communityMessagesCache);
          renderCommunityMessages();
          toast("Community feedback deleted.");
        } catch (error) {
          toast(error.message, true);
          restore();
        }
      };

      return h("article", { class: `admin-contact-card${msgStatus === "VISIBLE" && !msg.adminReply ? " is-new" : ""}` },
        h("div", { class: "admin-contact-card-head" },
          h("div", { class: "admin-contact-sender" },
            h("div", { class: "admin-contact-sender-row" },
              h("strong", {}, msg.authorFullName || msg.authorDisplayName || "Member"),
              h("span", { class: "admin-contact-type" }, `Public alias: ${msg.authorDisplayName || "Member"}`),
              h("span", { class: "admin-contact-topic" }, msg.category || "Suggested Changes"),
              msg.rating ? h("span", { class: "admin-contact-delivery" }, `${msg.rating}/5 ★`) : null
            ),
            h("div", { class: "admin-contact-meta" },
              [
                msg.authorEmail || "No email",
                msg.authorCity || "Pakistan",
                msg.accountStatus || "PENDING",
                when(msg.createdAt)
              ].join(" · ")
            )
          ),
          h("div", { class: "admin-contact-badges" },
            h("span", { class: `badge ${badgeClass}` }, statusLabel)
          )
        ),
        h("p", { class: "admin-contact-body" }, msg.message || "-"),
        msg.adminReply
          ? h("div", { class: "admin-contact-replied-box" },
              h("div", { class: "admin-contact-replied-head" },
                h("strong", {}, "Published Official Reply (Wapas Mila Admin)"),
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
            sendBtn,
            visBtn,
            delBtn
          )
        )
      );
    }));
  }

  function wireCommunityFilters() {
    if (communityFiltersWired) return;
    communityFiltersWired = true;
    $("#communityStatusFilter")?.addEventListener("change", renderCommunityMessages);
    $("#communityCategoryFilter")?.addEventListener("change", renderCommunityMessages);
    $("#communitySearchInput")?.addEventListener("input", renderCommunityMessages);
    $("#communityReloadBtn")?.addEventListener("click", async () => {
      const btn = $("#communityReloadBtn");
      if (btn) { btn.disabled = true; btn.textContent = "Refreshing..."; }
      try {
        await loadCommunityMessages();
        toast("Community feedback refreshed.");
      } catch (e) {
        toast(e.message, true);
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = "Refresh Community"; }
      }
    });
  }

  async function loadCommunityMessages(prefetched = null) {
    wireCommunityFilters();
    const data = prefetched && Array.isArray(prefetched.messages) ? prefetched : await api("/community-messages");
    communityMessagesCache = Array.isArray(data.messages) ? data.messages : [];
    updateCommunitySummary(communityMessagesCache);
    renderCommunityMessages();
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
    const restore = setBusy($("#reconcileBtn"), "Closing out...");
    try {
      const result = await api("/returns/reconcile", "POST");
      toast(`Reconciled: ${result.closed} closed, ${result.alreadyReturned} already returned.`);
      await loadReturned();
    } catch (error) { toast(error.message, true); }
    finally { restore(); }
  }
  $("#reconcileBtn")?.addEventListener("click", reconcile);

  // ----- SadaPay payments queue -----
  let paymentsCache = [];
  let paymentsFiltersWired = false;
  const paymentThumbUrls = new Map();

  function updatePaymentsSummary(items) {
    const stats = $("#paymentsStats");
    const badge = $("#paymentsTabBadge");
    const pending = items.filter(x => x.status === "PENDING_ADMIN").length;
    const approved = items.filter(x => x.status === "APPROVED").length;
    const approvedAmount = items.filter(x => x.status === "APPROVED").reduce((s, x) => s + (Number(x.amount) || 0), 0);
    if (badge) {
      badge.hidden = pending === 0;
      badge.textContent = String(pending);
    }
    if (stats) {
      stats.replaceChildren(
        h("div", { class: "admin-contact-stat" }, h("strong", {}, String(pending)), h("span", {}, "Pending Review")),
        h("div", { class: "admin-contact-stat" }, h("strong", {}, String(approved)), h("span", {}, "Approved")),
        h("div", { class: "admin-contact-stat" }, h("strong", {}, `Rs. ${approvedAmount}`), h("span", {}, "Confirmed Revenue")),
        h("div", { class: "admin-contact-stat" }, h("strong", {}, String(items.length)), h("span", {}, "Total Requests"))
      );
    }
  }

  async function loadPaymentScreenshotBlob(id, imgEl, fallbackEl) {
    if (paymentThumbUrls.has(id)) {
      imgEl.src = paymentThumbUrls.get(id);
      imgEl.hidden = false;
      if (fallbackEl) fallbackEl.hidden = true;
      return;
    }
    try {
      const token = await getToken();
      const res = await fetch(`${apiBase}/api/admin/payment-requests/${encodeURIComponent(id)}/screenshot`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!res.ok) throw new Error("Missing");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      paymentThumbUrls.set(id, url);
      imgEl.src = url;
      imgEl.hidden = false;
      if (fallbackEl) fallbackEl.hidden = true;
    } catch {
      if (fallbackEl) {
        fallbackEl.textContent = "Preview unavailable";
        fallbackEl.hidden = false;
      }
    }
  }

  function renderPayments() {
    const list = $("#adminPaymentsList");
    if (!list) return;
    const statusFilter = $("#paymentsStatusFilter")?.value ?? "PENDING_ADMIN";
    const q = String($("#paymentsSearchInput")?.value || "").trim().toLowerCase();
    const filtered = paymentsCache.filter(item => {
      if (statusFilter && item.status !== statusFilter) return false;
      if (!q) return true;
      const hay = [item.tid, item.userName, item.userEmail, item.shopName, item.city, item.planName, item.postId, item.notes]
        .join(" ").toLowerCase();
      return hay.includes(q);
    });

    if (!filtered.length) {
      list.replaceChildren(h("p", { class: "empty" }, "No SadaPay payment requests match this filter."));
      return;
    }

    list.replaceChildren(...filtered.map(item => {
      const imgEl = h("img", {
        class: "wm-pay-admin-thumb wmad-click-zoom",
        alt: `Payment screenshot ${item.tid}`,
        title: "Click to view full screenshot",
        hidden: true
      });
      const fallbackEl = h("span", { class: "hint wmad-proof-status" }, "Loading screenshot...");
      const openFull = async () => {
        if (!paymentThumbUrls.has(item.id)) await loadPaymentScreenshotBlob(item.id, imgEl, fallbackEl);
        const url = paymentThumbUrls.get(item.id);
        if (url) {
          openImagePreview(url, `${item.planName || "Payment"} · Rs. ${item.amount}`, `TID: ${item.tid || "—"} · ${item.userName || "Member"}`);
        } else {
          toast("Screenshot abhi unavailable hai.", true);
        }
      };
      imgEl.addEventListener("click", openFull);
      const viewBtn = h("button", { class: "btn btn-outline btn-sm", type: "button" }, "Zoom Receipt");
      viewBtn.addEventListener("click", openFull);
      loadPaymentScreenshotBlob(item.id, imgEl, fallbackEl);

      const noteInput = h("input", {
        type: "text",
        maxlength: "250",
        placeholder: "Optional admin note / rejection reason...",
        value: item.adminNote || "",
        class: "wm-pay-admin-note"
      });
      const approveBtn = h("button", { class: "btn btn-sm", type: "button" }, "Approve & Activate");
      const rejectBtn = h("button", { class: "btn btn-sm btn-warn", type: "button" }, "Reject");

      const handleAction = async (action, btn) => {
        const restore = setBusy(btn, action === "approve" ? "Approving..." : "Rejecting...");
        try {
          const res = await api(`/payment-requests/${encodeURIComponent(item.id)}/${action}`, "POST", {
            note: noteInput.value.trim()
          });
          item.status = res.status;
          item.adminNote = noteInput.value.trim();
          updatePaymentsSummary(paymentsCache);
          renderPayments();
          toast(action === "approve" ? "Payment approved & activated." : "Payment rejected.");
          onMarketplaceChange?.();
        } catch (err) {
          toast(err.message, true);
          restore();
        }
      };
      approveBtn.addEventListener("click", () => handleAction("approve", approveBtn));
      rejectBtn.addEventListener("click", () => handleAction("reject", rejectBtn));

      const statusBadgeClass = item.status === "APPROVED" ? "badge-approved" : item.status === "REJECTED" ? "badge-rejected" : "badge-pending";
      const verdictLabel = item.aiChecked
        ? `AI Check: ${item.verificationVerdict} (${Math.round((item.verificationConfidence || 0) * 100)}%)`
        : "Basic Check Passed";

      return h("article", { class: "admin-contact-card wm-pay-admin-card wmad-entity-card" },
        h("div", { class: "admin-contact-top wmad-entity-head" },
          h("div", { class: "wmad-entity-identity" },
            makeAvatarNode({
              uid: item.uid || "",
              name: item.userName || "Member",
              email: item.userEmail || "",
              subtitle: `TID: ${item.tid || "—"}`
            }),
            h("div", { class: "wmad-entity-title" },
              h("strong", {}, `${item.userName || "Member"} · Rs. ${Number(item.amount || 0).toLocaleString()}`),
              h("div", { class: "hint" }, `${item.userEmail || item.uid || ""} · ${when(item.createdAt)}`)
            )
          ),
          h("div", { class: "admin-contact-badges" },
            h("span", { class: "badge badge-approved" }, verdictLabel),
            h("span", { class: `badge ${statusBadgeClass}` }, item.status)
          )
        ),
        h("div", { class: "wm-pay-admin-body wmad-proof-layout" },
          h("div", { class: "wm-pay-admin-shot wmad-proof-thumb-box" },
            h("span", { class: "wmad-media-label" }, "Payment Screenshot"),
            h("div", { class: "wmad-proof-frame" }, imgEl, fallbackEl),
            viewBtn
          ),
          h("div", { class: "wm-pay-admin-meta" },
            h("div", { class: "wmad-detail-grid" },
              detailItem("Plan", item.planName || "—"),
              detailItem("Expected / Paid", `Rs. ${Number(item.expectedAmount || 0).toLocaleString()} / Rs. ${Number(item.amount || 0).toLocaleString()}`),
              detailItem("TID", item.tid || "—"),
              detailItem("City", item.city || ""),
              detailItem("Shop", item.shopName || ""),
              detailItem("Post ID", item.postId || ""),
              detailItem("Detected Recipient", item.detectedRecipient || ""),
              detailItem("Detected Amount", item.detectedAmount ? `Rs. ${item.detectedAmount}` : "")
            ),
            item.notes ? h("p", { class: "wmad-entity-desc" }, `Note: ${item.notes}`) : null,
            Array.isArray(item.verificationReasons) && item.verificationReasons.length
              ? h("p", { class: "hint" }, `Check note: ${item.verificationReasons.join(" · ")}`)
              : null,
            noteInput,
            h("div", { class: "admin-contact-actions" },
              item.status !== "APPROVED" ? approveBtn : null,
              item.status !== "REJECTED" ? rejectBtn : null
            )
          )
        )
      );
    }));
  }

  function wirePaymentsFilters() {
    if (paymentsFiltersWired) return;
    paymentsFiltersWired = true;
    $("#paymentsStatusFilter")?.addEventListener("change", renderPayments);
    $("#paymentsSearchInput")?.addEventListener("input", renderPayments);
    $("#paymentsReloadBtn")?.addEventListener("click", async () => {
      const btn = $("#paymentsReloadBtn");
      const restore = setBusy(btn, "Refreshing...");
      try {
        await loadPayments();
        toast("Payments refreshed.");
      } catch (e) {
        toast(e.message, true);
      } finally {
        restore();
      }
    });
  }

  // ---------- Featured Deals & Sales Queue (24h / 7-Day) ----------
  let dealsCache = [];
  let dealsFiltersWired = false;
  const dealProofUrls = new Map();

  function formatDealTimeLeft(ms) {
    const n = Math.max(0, Number(ms) || 0);
    if (!n) return "Expired";
    const totalMin = Math.floor(n / 60000);
    const days = Math.floor(totalMin / 1440);
    const hrs = Math.floor((totalMin % 1440) / 60);
    const mins = totalMin % 60;
    if (days > 0) return `${days}d ${hrs}h left`;
    if (hrs > 0) return `${hrs}h ${mins}m left`;
    return `${Math.max(1, mins)}m left`;
  }

  async function loadDealProofBlob(dealId, imgEl, fallbackEl) {
    if (dealProofUrls.has(dealId)) {
      imgEl.src = dealProofUrls.get(dealId);
      imgEl.hidden = false;
      if (fallbackEl) fallbackEl.hidden = true;
      return dealProofUrls.get(dealId);
    }
    try {
      const token = await getToken();
      const res = await fetch(`${apiBase}/api/admin/deals/${encodeURIComponent(dealId)}/proof`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!res.ok) throw new Error("Missing");
      const url = URL.createObjectURL(await res.blob());
      dealProofUrls.set(dealId, url);
      imgEl.src = url;
      imgEl.hidden = false;
      if (fallbackEl) fallbackEl.hidden = true;
      return url;
    } catch {
      if (fallbackEl) {
        fallbackEl.textContent = "Proof unavailable";
        fallbackEl.hidden = false;
      }
      return null;
    }
  }

  async function openDealProofDialog(deal) {
    try {
      let url = dealProofUrls.get(deal.id);
      if (!url) {
        const token = await getToken();
        const res = await fetch(`${apiBase}/api/admin/deals/${encodeURIComponent(deal.id)}/proof`, {
          headers: { Authorization: `Bearer ${token}` }
        });
        if (!res.ok) throw new Error("Payment proof could not be loaded.");
        url = URL.createObjectURL(await res.blob());
        dealProofUrls.set(deal.id, url);
      }
      openImagePreview(url, `${deal.productTitle || "Deal"} · Payment Receipt`, `TID: ${deal.paymentRef || "—"} · ${deal.shopName || ""}`);
    } catch (e) {
      toast(e.message || "Could not open proof.", true);
    }
  }

  function renderAdminDeals() {
    const list = $("#adminDealsList");
    const stats = $("#adminDealsStats");
    if (!list) return;
    const pending = dealsCache.filter(d => d.status === "PENDING_ADMIN").length;
    const live = dealsCache.filter(d => d.active).length;
    const revenue = dealsCache
      .filter(d => d.status === "APPROVED" || d.status === "ENDED")
      .reduce((sum, d) => sum + (Number(d.feeAmount) || 0), 0);
    if (stats) {
      stats.replaceChildren(
        h("div", { class: "admin-contact-stat" }, h("b", {}, String(pending)), h("span", {}, "Pending Review")),
        h("div", { class: "admin-contact-stat" }, h("b", {}, `${live} / 6`), h("span", {}, "Live Slots (Max 6)")),
        h("div", { class: "admin-contact-stat" }, h("b", {}, `Rs. ${revenue.toLocaleString()}`), h("span", {}, "Deal Revenue")),
        h("div", { class: "admin-contact-stat" }, h("b", {}, String(dealsCache.length)), h("span", {}, "Total Deals"))
      );
    }
    const statusFilter = $("#adminDealsStatusFilter")?.value ?? "PENDING_ADMIN";
    const q = String($("#adminDealsSearchInput")?.value || "").trim().toLowerCase();
    const filtered = dealsCache.filter(d => {
      if (statusFilter && d.status !== statusFilter) return false;
      if (q) {
        const hay = [d.shopName, d.productTitle, d.paymentRef, d.shopCity, d.ownerName, d.ownerEmail, d.planId].join(" ").toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    if (!filtered.length) {
      list.replaceChildren(h("p", { class: "empty" }, "No featured deal requests match this filter."));
      return;
    }
    list.replaceChildren(...filtered.map(deal => {
      const noteInput = h("input", {
        type: "text",
        maxlength: "250",
        class: "wm-pay-admin-note",
        placeholder: "Optional admin note / rejection reason...",
        value: deal.adminNote || ""
      });
      const act = async (action, btn, label) => {
        const restore = setBusy(btn, "Saving...");
        try {
          await api(`/deals/${encodeURIComponent(deal.id)}/${action}`, "POST", { note: noteInput.value.trim() });
          toast(`${label}: ${deal.productTitle}`);
          await loadDeals();
          onMarketplaceChange?.();
        } catch (e) {
          toast(e.message, true);
          restore();
        }
      };
      const cls = deal.active
        ? "badge-approved"
        : deal.status === "REJECTED"
          ? "badge-rejected"
          : "badge-pending";
      const statusLabel = deal.active ? `LIVE · ${formatDealTimeLeft(deal.remainingMs)}` : deal.status;
      const flags = Array.isArray(deal.fraudFlags) ? [...deal.fraudFlags] : [];
      if (!deal.imageUrl) flags.push("NO_PHOTO");
      if ((Number(deal.discountPct) || 0) < 10) flags.push("LOW_DISCOUNT");

      const prodSrc = mediaSrc(deal.imageUrl);
      const prodBox = h("div", { class: "wmad-proof-thumb-box" },
        h("span", { class: "wmad-media-label" }, "Product Photo"),
        h("div", { class: "wmad-proof-frame" },
          prodSrc
            ? (() => {
                const pImg = h("img", { src: prodSrc, alt: deal.productTitle || "Deal product", class: "wm-pay-admin-thumb wmad-click-zoom", referrerpolicy: "no-referrer", title: "Click to enlarge" });
                pImg.addEventListener("click", () => openImagePreview(prodSrc, deal.productTitle || "Deal Product", deal.shopName || ""));
                pImg.addEventListener("error", () => pImg.replaceWith(h("span", { class: "hint wmad-proof-status" }, "Photo unavailable")));
                return pImg;
              })()
            : h("span", { class: "hint wmad-proof-status" }, "No product photo")
        ),
        prodSrc ? h("button", { class: "btn btn-outline btn-sm", type: "button", onclick: () => openImagePreview(prodSrc, deal.productTitle || "Deal Product", deal.shopName || "") }, "Zoom Photo") : null
      );

      let proofBox;
      if (deal.hasProof) {
        const proofImg = h("img", {
          class: "wm-pay-admin-thumb wmad-click-zoom",
          alt: `Payment proof ${deal.paymentRef || ""}`,
          title: "Click to view full receipt",
          hidden: true
        });
        const proofFallback = h("span", { class: "hint wmad-proof-status" }, "Loading receipt...");
        proofImg.addEventListener("click", () => openDealProofDialog(deal));
        loadDealProofBlob(deal.id, proofImg, proofFallback);
        proofBox = h("div", { class: "wmad-proof-thumb-box is-receipt" },
          h("span", { class: "wmad-media-label" }, "Payment Screenshot"),
          h("div", { class: "wmad-proof-frame" }, proofImg, proofFallback),
          h("button", { class: "btn btn-outline btn-sm", type: "button", onclick: () => openDealProofDialog(deal) }, "Zoom Receipt")
        );
      } else {
        proofBox = h("div", { class: "wmad-proof-thumb-box is-missing" },
          h("span", { class: "wmad-media-label" }, "Payment Screenshot"),
          h("div", { class: "wmad-proof-frame" }, h("span", { class: "hint wmad-proof-status" }, "No proof uploaded"))
        );
      }

      return h("article", { class: "card admin-contact-card wm-pay-admin-card wmad-entity-card" },
        h("div", { class: "admin-contact-top wmad-entity-head" },
          h("div", { class: "wmad-entity-identity" },
            makeLogoThumb(deal.shopLogoUrl || deal.imageUrl, deal.shopName || deal.productTitle, deal.shopCity || ""),
            h("div", { class: "wmad-entity-title" },
              h("strong", {}, `${deal.productTitle} — Rs. ${Number(deal.dealPrice || 0).toLocaleString()}`),
              h("p", { class: "hint" }, `${deal.shopName} · ${deal.shopCity || "—"} · ${deal.planId === "DEAL_7D" ? "Haftay Ki Deal (7 Din · Rs. 500)" : "Aaj Ki Deal (1 Din · Rs. 200)"}`)
            )
          ),
          h("div", { class: "admin-contact-badges" },
            ...flags.map(flag => h("span", { class: "badge badge-rejected" }, flag.replace(/_/g, " "))),
            h("span", { class: `badge ${cls}` }, statusLabel)
          )
        ),
        h("div", { class: "wmad-deal-media-grid" },
          prodBox,
          proofBox,
          h("div", { class: "wm-pay-admin-meta" },
            h("div", { class: "wmad-detail-grid" },
              detailItem("Original Price", `Rs. ${Number(deal.originalPrice || 0).toLocaleString()}`),
              detailItem("Deal Price", `Rs. ${Number(deal.dealPrice || 0).toLocaleString()}`),
              detailItem("Discount", `${Number(deal.discountPct || 0)}% OFF`),
              detailItem("Plan", deal.planId === "DEAL_7D" ? "7 Days · Rs. 500" : "1 Day · Rs. 200"),
              detailItem("Payment Method", deal.paymentMethod || "EASYPAISA"),
              detailItem("TID", deal.paymentRef || "—"),
              detailItem("Owner", `${deal.ownerName || "Seller"}${deal.ownerEmail ? ` (${deal.ownerEmail})` : ""}`),
              detailItem("Submitted", when(deal.createdAt))
            ),
            deal.headline ? h("p", { class: "wmad-entity-desc" }, `Headline: ${deal.headline}`) : null,
            noteInput,
            h("div", { class: "admin-contact-actions", style: "margin-top:10px;display:flex;flex-wrap:wrap;gap:8px" },
              deal.hasProof ? h("button", { class: "btn btn-outline btn-sm", type: "button", onclick: () => openDealProofDialog(deal) }, "View Proof") : null,
              deal.status !== "APPROVED" ? h("button", { class: "btn btn-sm", type: "button", onclick: e => act("approve", e.currentTarget, "Deal is now LIVE") }, "Approve (Go Live)") : null,
              deal.status === "PENDING_ADMIN" ? h("button", { class: "btn btn-warn btn-sm", type: "button", onclick: e => act("reject", e.currentTarget, "Deal rejected") }, "Reject") : null,
              deal.active ? h("button", { class: "btn btn-outline btn-sm", type: "button", onclick: e => act("end", e.currentTarget, "Deal ended") }, "End Early") : null,
              h("button", {
                class: "btn btn-danger btn-sm",
                type: "button",
                onclick: async e => {
                  const btn = e.currentTarget;
                  const ok = confirmAction
                    ? await confirmAction({ title: "Delete Deal", text: `Delete deal "${deal.productTitle}" permanently?`, okText: "Delete", danger: true })
                    : false;
                  if (ok) act("delete", btn, "Deleted");
                }
              }, "Delete")
            )
          )
        )
      );
    }));
  }

  function wireDealsFilters() {
    if (dealsFiltersWired) return;
    dealsFiltersWired = true;
    $("#adminDealsStatusFilter")?.addEventListener("change", renderAdminDeals);
    $("#adminDealsSearchInput")?.addEventListener("input", renderAdminDeals);
    $("#dealsReloadBtn")?.addEventListener("click", async () => {
      const btn = $("#dealsReloadBtn");
      const restore = setBusy(btn, "Refreshing...");
      try {
        await loadDeals();
        toast("Deals refreshed.");
      } catch (e) {
        toast(e.message, true);
      } finally {
        restore();
      }
    });
  }

  async function loadDeals() {
    wireDealsFilters();
    const data = await api("/deals");
    dealsCache = Array.isArray(data.deals) ? data.deals : [];
    renderAdminDeals();
  }

  async function loadPayments() {
    wirePaymentsFilters();
    const data = await api("/payment-requests");
    paymentsCache = Array.isArray(data.requests) ? data.requests : [];
    updatePaymentsSummary(paymentsCache);
    renderPayments();
    await loadDeals().catch(() => {});
  }

  // ---------- Local Shops & Stores Management ----------
  let shopsCache = [];
  let proRequestsCache = [];
  let shopsFiltersWired = false;

  function renderAdminProRequests() {
    const wrap = $("#adminProRequestsWrap");
    const list = $("#adminProRequestsList");
    if (!wrap || !list) return;
    if (!proRequestsCache.length) {
      wrap.hidden = true;
      list.replaceChildren();
      return;
    }
    wrap.hidden = false;
    list.replaceChildren(...proRequestsCache.map(reqItem => {
      const noteInput = h("input", { type: "text", class: "wm-pay-admin-note", placeholder: "Optional admin note / reason", value: reqItem.adminNote || "" });
      const act = async (action, label, btn) => {
        const restore = setBusy(btn, "Saving...");
        try {
          await api(`/pro-plan-requests/${encodeURIComponent(reqItem.id)}/${action}`, "POST", { note: noteInput.value.trim() });
          toast(`${label}: ${reqItem.shopName}`);
          await loadShops();
          onMarketplaceChange?.();
        } catch (e) { toast(e.message, true); restore(); }
      };
      const badgeCls = reqItem.status === "APPROVED" ? "badge-approved" : reqItem.status === "REJECTED" ? "badge-rejected" : "badge-pending";
      return h("article", { class: "card admin-contact-card" },
        h("div", { class: "admin-contact-top" },
          h("div", {},
            h("strong", {}, `${reqItem.shopName} — ${reqItem.planLabel || reqItem.billingCycle}`),
            h("p", { class: "hint", style: "margin:2px 0 0" }, `${reqItem.ownerName || "Owner"}${reqItem.ownerEmail ? ` · ${reqItem.ownerEmail}` : ""}${reqItem.shopCity ? ` · ${reqItem.shopCity}` : ""}`)
          ),
          h("div", { class: "admin-contact-badges" },
            h("span", { class: "badge badge-approved" }, `Rs. ${Number(reqItem.amountPkr || 0).toLocaleString()}`),
            h("span", { class: `badge ${badgeCls}` }, reqItem.status)
          )
        ),
        h("div", { class: "wmad-detail-grid" },
          detailItem("Plan", `${reqItem.billingCycle} (${reqItem.durationDays} din)`),
          detailItem("Method", reqItem.paymentMethod || "SadaPay"),
          detailItem("TID", reqItem.tid || "—"),
          detailItem("Sender Phone", reqItem.senderPhone || "—"),
          detailItem("Submitted", when(reqItem.createdAt))
        ),
        reqItem.status === "PENDING_ADMIN" ? noteInput : null,
        reqItem.status === "PENDING_ADMIN" ? h("div", { class: "admin-contact-actions", style: "margin-top:8px;display:flex;gap:8px;flex-wrap:wrap" },
          h("button", { class: "btn btn-sm", type: "button", onclick: e => act("approve", `PRO Active (${reqItem.durationDays}d)`, e.currentTarget) }, `Approve (${reqItem.durationDays} din PRO)`),
          h("button", { class: "btn btn-danger btn-sm", type: "button", onclick: e => act("reject", "Rejected", e.currentTarget) }, "Reject")
        ) : null
      );
    }));
  }

  function renderAdminShops() {
    renderAdminProRequests();
    const list = $("#adminShopsList");
    const stats = $("#adminShopsStats");
    const badge = $("#shopsTabBadge");
    if (!list) return;
    const pendingProReqs = proRequestsCache.filter(r => r.status === "PENDING_ADMIN").length;
    const pending = shopsCache.filter(s => s.status === "PENDING_ADMIN").length;
    const approved = shopsCache.filter(s => s.status === "APPROVED").length;
    const pro = shopsCache.filter(s => s.planTier === "PRO").length;
    const totalPending = pending + pendingProReqs;
    if (badge) { badge.hidden = !totalPending; badge.textContent = String(totalPending); }
    if (stats) {
      stats.replaceChildren(
        h("div", { class: "admin-contact-stat" }, h("b", {}, String(shopsCache.length)), h("span", {}, "Total Shops")),
        h("div", { class: "admin-contact-stat" }, h("b", {}, String(pending)), h("span", {}, "Pending Review")),
        h("div", { class: "admin-contact-stat" }, h("b", {}, String(approved)), h("span", {}, "Live Approved")),
        h("div", { class: "admin-contact-stat" }, h("b", {}, String(pro)), h("span", {}, "Pro Stores"))
      );
    }
    const statusFilter = $("#adminShopsStatusFilter")?.value || "";
    const q = ($("#adminShopsSearchInput")?.value || "").trim().toLowerCase();
    const filtered = shopsCache.filter(s => {
      if (statusFilter && s.status !== statusFilter) return false;
      if (q) {
        const hay = `${s.name} ${s.ownerName} ${s.ownerEmail} ${s.city} ${s.area} ${s.whatsapp}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    if (!filtered.length) {
      list.replaceChildren(h("p", { class: "empty" }, "No shops match the current filter."));
      return;
    }
    list.replaceChildren(...filtered.map(shop => {
      const noteInput = h("input", { type: "text", class: "wm-pay-admin-note", placeholder: "Optional admin note / reason", value: shop.adminNote || "" });
      const act = async (action, label, btn = null, extraBody = {}) => {
        const restore = setBusy(btn, "Saving...");
        try {
          await api(`/shops/${encodeURIComponent(shop.id)}/${action}`, "POST", { note: noteInput.value.trim(), ...extraBody });
          toast(`${label}: ${shop.name}`);
          await loadShops();
          onMarketplaceChange?.();
        } catch (e) { toast(e.message, true); restore(); }
      };
      const cls = shop.status === "APPROVED" ? "badge-approved" : shop.status === "REJECTED" ? "badge-rejected" : "badge-pending";
      const coverSrc = mediaSrc(shop.coverUrl);
      const coverNode = coverSrc
        ? (() => {
            const box = h("div", { class: "wmad-entity-cover", title: "Click to view full cover banner" });
            const cImg = h("img", { src: coverSrc, alt: `${shop.name} cover`, loading: "lazy", referrerpolicy: "no-referrer" });
            cImg.addEventListener("error", () => box.remove());
            box.addEventListener("click", () => openImagePreview(coverSrc, `${shop.name} Cover Banner`, `${shop.city || ""}${shop.area ? `, ${shop.area}` : ""}`));
            box.append(cImg);
            return box;
          })()
        : null;
      const ratingLabel = Number(shop.ratingCount) > 0 ? `${shop.ratingAvg} ★ (${shop.ratingCount})` : "No reviews yet";
      const openProducts = () => openShopProductsManager(shop);
      const shopIdentity = h("div", {
        class: "wmad-entity-identity wmad-shop-clickable",
        role: "button",
        tabindex: "0",
        title: "Click to view, add, edit or delete products & photos",
        onclick: openProducts,
        onkeydown: e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openProducts(); } }
      },
        makeLogoThumb(shop.logoUrl, shop.name, `${shop.category || "Shop"} · ${shop.city || ""}`),
        h("div", { class: "wmad-entity-title" },
          h("strong", { class: "wmad-shop-title-link" }, shop.name, h("span", { class: "wmad-shop-manage-hint" }, " · Manage Products →")),
          h("div", { class: "wmad-owner-chip" },
            makeAvatarNode({
              uid: shop.ownerUid || "",
              path: shop.ownerPhotoPath || "",
              name: shop.ownerName || "Owner",
              email: shop.ownerEmail || "",
              photoURL: shop.ownerPhotoURL || "",
              subtitle: `Owner of ${shop.name}`,
              sizeClass: "is-sm"
            }),
            h("span", {}, `${shop.ownerName || "Member"}${shop.ownerEmail ? ` · ${shop.ownerEmail}` : ""}`)
          )
        )
      );
      return h("article", { class: "card admin-contact-card wmad-entity-card" },
        coverNode,
        h("div", { class: "admin-contact-top wmad-entity-head" },
          shopIdentity,
          h("div", { class: "admin-contact-badges" },
            shop.isHandoverPoint ? h("span", { class: "badge badge-approved" }, "HANDOVER POINT") : null,
            shop.planTier === "PRO"
              ? h("span", { class: "badge badge-approved" }, shop.planDaysLeft ? `PRO (${shop.planDaysLeft}d)` : "PRO")
              : (shop.planExpired ? h("span", { class: "badge badge-rejected" }, "PRO EXPIRED") : h("span", { class: "badge" }, "FREE")),
            shop.featured ? h("span", { class: "badge badge-approved" }, "FEATURED") : null,
            h("span", { class: `badge ${cls}` }, shop.status)
          )
        ),
        h("div", { class: "wmad-detail-grid" },
          detailItem("Category", shop.category === "Other" && shop.customCategory ? shop.customCategory : (shop.category || "—")),
          detailItem("City / Area", `${shop.city || "—"}${shop.area ? `, ${shop.area}` : ""}`),
          detailItem("WhatsApp", shop.whatsapp || "—"),
          detailItem("Timing", shop.timing || "—"),
          detailItem("Products", `${Number(shop.productCount || 0)} / ${Number(shop.maxProducts || 20)}`),
          detailItem("Rating", ratingLabel),
          detailItem("Delivery", `Rs. ${Number(shop.deliveryFee || 0).toLocaleString()} (Free >= Rs. ${Number(shop.freeDeliveryMin || 0).toLocaleString()})`),
          detailItem("Plan Expiry", shop.planExpiresAt ? when(shop.planExpiresAt) : "—"),
          detailItem("Referral Code", shop.referralCodeUsed || ""),
          detailItem("Joined", when(shop.createdAt))
        ),
        renderShopPaymentChips(shop),
        shop.description ? h("p", { class: "wmad-entity-desc" }, shop.description) : null,
        noteInput,
        h("div", { class: "admin-contact-actions", style: "margin-top:10px;display:flex;flex-wrap:wrap;gap:8px" },
          h("button", { class: "btn btn-sm", type: "button", onclick: openProducts }, `Products & Photos (${Number(shop.productCount || 0)})`),
          shop.status !== "APPROVED" ? h("button", { class: "btn btn-sm", type: "button", onclick: e => act("approve", "Approved", e.currentTarget) }, "Approve") : null,
          shop.status !== "REJECTED" ? h("button", { class: "btn btn-outline btn-sm", type: "button", onclick: e => act("reject", "Rejected", e.currentTarget) }, "Reject") : null,
          shop.planTier !== "PRO"
            ? h("button", { class: "btn btn-sm", type: "button", onclick: e => act("pro", "PRO Monthly (30d)", e.currentTarget, { billingCycle: "MONTHLY" }) }, "Mark Pro (30d)")
            : h("button", { class: "btn btn-outline btn-sm", type: "button", onclick: e => act("free", "Set to FREE", e.currentTarget) }, "Set Free"),
          shop.planTier !== "PRO"
            ? h("button", { class: "btn btn-outline btn-sm", type: "button", onclick: e => act("pro", "PRO Yearly (365d)", e.currentTarget, { billingCycle: "YEARLY" }) }, "Mark Pro (1 Yr)")
            : null,
          !shop.featured
            ? h("button", { class: "btn btn-outline btn-sm", type: "button", onclick: e => act("feature", "Featured", e.currentTarget) }, "Feature")
            : h("button", { class: "btn btn-outline btn-sm", type: "button", onclick: e => act("unfeature", "Unfeatured", e.currentTarget) }, "Unfeature"),
          h("button", {
            class: "btn btn-danger btn-sm",
            type: "button",
            onclick: async e => {
              const btn = e.currentTarget;
              const ok = confirmAction
                ? await confirmAction({ title: "Delete Shop", text: `Delete "${shop.name}" and all its products permanently?`, okText: "Delete", danger: true })
                : false;
              if (ok) act("delete", "Deleted", btn);
            }
          }, "Delete")
        )
      );
    }));
  }

  function compressAdminProductImage(file, maxSide = 1080, quality = 0.82) {
    return new Promise((resolve, reject) => {
      if (!file || !/^image\/(jpeg|png|webp)$/i.test(file.type || "")) {
        return reject(new Error("Sirf JPG, PNG ya WebP photo select karein."));
      }
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("Photo read nahi ho saki."));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("Valid image file select karein."));
        img.onload = () => {
          const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
          const w = Math.max(1, Math.round((img.width || 1) * scale));
          const hPx = Math.max(1, Math.round((img.height || 1) * scale));
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = hPx;
          const ctx = canvas.getContext("2d");
          ctx.fillStyle = "#FFFFFF";
          ctx.fillRect(0, 0, w, hPx);
          ctx.drawImage(img, 0, 0, w, hPx);
          resolve(canvas.toDataURL("image/jpeg", quality));
        };
        img.src = String(reader.result || "");
      };
      reader.readAsDataURL(file);
    });
  }

  async function openShopProductsManager(shop) {
    document.getElementById("wmadShopProductsDlg")?.remove();
    let products = [];
    let categories = [
      "Mobile & Electronics", "Clothing & Fashion", "Grocery & General", "Food & Bakery",
      "Pharmacy & Health", "Bikes & Auto", "Books & Stationery", "Home & Hardware",
      "Beauty & Salon", "Agriculture & Livestock", "Services & Repair", "Jewellery & Watches",
      "Home & Furniture", "Other"
    ];
    let editingProduct = null;
    let formMode = false;

    const statusMsg = h("div", { class: "wmad-sp-alert", hidden: true });
    const showStatus = (text, isErr = false) => {
      if (!text) { statusMsg.hidden = true; statusMsg.textContent = ""; return; }
      statusMsg.hidden = false;
      statusMsg.className = `wmad-sp-alert ${isErr ? "is-error" : "is-ok"}`;
      statusMsg.textContent = text;
    };

    const countBadge = h("span", { class: "badge badge-approved" }, `${Number(shop.productCount || 0)} Products`);
    const topActionBtn = h("button", { class: "btn btn-sm", type: "button" }, "+ Add Product");
    const bodyEl = h("div", { class: "wmad-sp-body" }, h("p", { class: "hint" }, "Products load ho rahe hain..."));

    const closeDlg = () => {
      dlg.close();
      dlg.remove();
    };

    const dlg = h("dialog", { id: "wmadShopProductsDlg", class: "chat-review-dialog wmad-shop-prod-dlg" },
      h("div", { class: "wmad-sp-head" },
        h("div", { class: "wmad-sp-head-left" },
          makeLogoThumb(shop.logoUrl, shop.name, `${shop.category || "Shop"} · ${shop.city || ""}`),
          h("div", { class: "wmad-sp-title-wrap" },
            h("div", { class: "wmad-sp-title-row" },
              h("h3", {}, shop.name),
              countBadge
            ),
            h("p", { class: "hint" }, `Owner: ${shop.ownerName || "Member"}${shop.ownerEmail ? ` · ${shop.ownerEmail}` : ""} · Har tabdeeli owner ko foran show hogi.`)
          )
        ),
        h("div", { class: "wmad-sp-head-actions" },
          topActionBtn,
          h("button", { class: "btn btn-outline btn-sm", type: "button", onclick: closeDlg }, "Close")
        )
      ),
      statusMsg,
      bodyEl
    );

    dlg.addEventListener("click", ev => { if (ev.target === dlg) closeDlg(); });
    dlg.addEventListener("cancel", () => dlg.remove());
    document.body.appendChild(dlg);
    dlg.showModal();

    const syncShopCount = (newCount) => {
      const n = Math.max(0, Number(newCount) || 0);
      shop.productCount = n;
      countBadge.textContent = `${n} Product${n === 1 ? "" : "s"}`;
      const cached = shopsCache.find(s => s.id === shop.id);
      if (cached) cached.productCount = n;
      renderAdminShops();
    };

    const renderList = () => {
      formMode = false;
      editingProduct = null;
      topActionBtn.textContent = "+ Add Product";
      topActionBtn.className = "btn btn-sm";
      if (!products.length) {
        bodyEl.replaceChildren(
          h("div", { class: "wmad-sp-empty" },
            h("strong", {}, "Is dukaan mein abhi koi product nahi hai"),
            h("p", { class: "hint" }, "Upar '+ Add Product' par click kar ke product aur photo add karein — owner ko bhi foran nazar aayega."),
            h("button", { class: "btn btn-sm", type: "button", onclick: () => renderForm(null) }, "+ Pehla Product Add Karein")
          )
        );
        return;
      }
      bodyEl.replaceChildren(
        h("div", { class: "wmad-sp-grid" }, ...products.map(prod => {
          const imgSrc = mediaSrc(prod.imageUrl);
          const extraCount = Array.isArray(prod.extraImages) ? prod.extraImages.length : 0;
          const imgNode = imgSrc
            ? h("div", {
                class: "wmad-sp-thumb",
                title: "Click to zoom photo",
                onclick: () => openImagePreview(imgSrc, prod.title, `${shop.name} · Rs. ${Number(prod.price || 0).toLocaleString()}`)
              },
                h("img", { src: imgSrc, alt: prod.title, loading: "lazy", referrerpolicy: "no-referrer" }),
                extraCount > 0 ? h("span", { class: "wmad-sp-photo-count" }, `+${extraCount} photos`) : null
              )
            : h("div", { class: "wmad-sp-thumb is-empty" }, h("span", {}, "No Photo"));

          const delBtn = h("button", {
            class: "btn btn-danger btn-sm",
            type: "button",
            onclick: async () => {
              const ok = confirmAction
                ? await confirmAction({
                    title: "Delete Product",
                    text: `"${prod.title}" ko "${shop.name}" se permanently delete karein?`,
                    okText: "Delete",
                    danger: true
                  })
                : false;
              if (!ok) return;
              const restore = setBusy(delBtn, "Deleting...");
              try {
                const res = await api(`/shops/${encodeURIComponent(shop.id)}/products/${encodeURIComponent(prod.id)}`, "DELETE");
                products = products.filter(p => p.id !== prod.id);
                syncShopCount(res.productCount ?? products.length);
                showStatus(`Deleted: ${prod.title}`);
                toast(`Product deleted: ${prod.title}`);
                onMarketplaceChange?.();
                renderList();
              } catch (e) {
                showStatus(e.message || "Delete failed.", true);
                restore();
              }
            }
          }, "Delete");

          return h("article", { class: "wmad-sp-card" },
            imgNode,
            h("div", { class: "wmad-sp-card-info" },
              h("strong", { class: "wmad-sp-prod-title" }, prod.title),
              h("div", { class: "wmad-sp-price-row" },
                h("b", {}, `Rs. ${Number(prod.price || 0).toLocaleString()}`),
                Number(prod.originalPrice) > Number(prod.price)
                  ? h("s", { class: "hint" }, `Rs. ${Number(prod.originalPrice).toLocaleString()}`)
                  : null
              ),
              h("div", { class: "wmad-sp-meta" },
                h("span", { class: `badge ${prod.stockStatus === "OUT_OF_STOCK" ? "badge-rejected" : "badge-approved"}` },
                  prod.stockStatus === "OUT_OF_STOCK" ? "Out of Stock" : `In Stock (${Number(prod.stockCount || 0)})`),
                h("span", { class: "hint" }, prod.category || "Other")
              ),
              Number(prod.resellerBonus) > 0
                ? h("div", { class: "hint" }, `Reseller Bonus: Rs. ${Number(prod.resellerBonus).toLocaleString()}`)
                : null,
              prod.description ? h("p", { class: "wmad-sp-desc" }, prod.description) : null,
              h("div", { class: "wmad-sp-card-actions" },
                h("button", { class: "btn btn-outline btn-sm", type: "button", onclick: () => { showStatus(""); renderForm(prod); } }, "Edit / Photos"),
                delBtn
              )
            )
          );
        }))
      );
    };

    const renderForm = (prod) => {
      formMode = true;
      editingProduct = prod || null;
      topActionBtn.textContent = "← Back to Products";
      topActionBtn.className = "btn btn-outline btn-sm";

      let newMainDataUrl = "";
      let removeMain = false;
      const existingMainUrl = prod?.imageUrl ? mediaSrc(prod.imageUrl) : "";

      let keptExtras = Array.isArray(prod?.extraImages)
        ? prod.extraImages.map(x => ({ mediaId: String(x.mediaId || ""), url: mediaSrc(x.url) })).filter(x => x.mediaId && x.url)
        : [];
      let newExtras = [];

      const titleInput = h("input", { type: "text", required: true, maxlength: "100", placeholder: "e.g. Men's Cotton Kurta Shalwar", value: prod?.title || "" });
      const priceInput = h("input", { type: "number", required: true, min: "1", max: "100000000", placeholder: "e.g. 2500", value: prod?.price || "" });
      const origPriceInput = h("input", { type: "number", min: "0", max: "100000000", placeholder: "Optional purana rate", value: prod?.originalPrice || "" });
      const catSelect = h("select", {}, ...categories.map(c => {
        const opt = h("option", { value: c }, c);
        if (c === (prod?.category || shop.category || "Other")) opt.selected = true;
        return opt;
      }));
      const stockInput = h("input", { type: "number", min: "0", max: "1000000", value: prod ? String(Number(prod.stockCount || 0)) : "10" });
      const stockStatusSelect = h("select", {},
        h("option", { value: "IN_STOCK", selected: (prod?.stockStatus || "IN_STOCK") !== "OUT_OF_STOCK" }, "In Stock"),
        h("option", { value: "OUT_OF_STOCK", selected: prod?.stockStatus === "OUT_OF_STOCK" }, "Out of Stock")
      );
      const bonusInput = h("input", { type: "number", min: "0", max: "50000", placeholder: "0", value: prod?.resellerBonus || "" });
      const descInput = h("textarea", { rows: "3", maxlength: "500", placeholder: "Product detail, size, color, warranty wagaira..." }, prod?.description || "");

      const mainPreviewBox = h("div", { class: "wmad-sp-photo-preview" });
      const mainFileInput = h("input", {
        type: "file",
        accept: "image/jpeg,image/png,image/webp",
        hidden: true,
        onchange: async e => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          try {
            newMainDataUrl = await compressAdminProductImage(file, 1080, 0.82);
            removeMain = false;
            renderPhotos();
          } catch (err) { showStatus(err.message, true); }
        }
      });

      const extrasRow = h("div", { class: "wmad-sp-extras-row" });
      const extraFileInput = h("input", {
        type: "file",
        accept: "image/jpeg,image/png,image/webp",
        hidden: true,
        onchange: async e => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          if (keptExtras.length + newExtras.length >= 2) {
            showStatus("Max 2 extra photos allowed.", true);
            return;
          }
          try {
            const url = await compressAdminProductImage(file, 1080, 0.82);
            newExtras.push(url);
            renderPhotos();
          } catch (err) { showStatus(err.message, true); }
        }
      });

      const renderPhotos = () => {
        const displayMain = newMainDataUrl || (!removeMain ? existingMainUrl : "");
        if (displayMain) {
          mainPreviewBox.replaceChildren(
            h("img", { src: displayMain, alt: "Main product photo", referrerpolicy: "no-referrer" }),
            h("button", {
              type: "button",
              class: "wmad-sp-photo-rm",
              title: "Remove main photo",
              onclick: () => { newMainDataUrl = ""; removeMain = true; renderPhotos(); }
            }, "×")
          );
        } else {
          mainPreviewBox.replaceChildren(h("span", { class: "hint" }, "No main photo"));
        }

        const chips = [];
        keptExtras.forEach((item, idx) => {
          chips.push(h("div", { class: "wmad-sp-extra-slot" },
            h("img", { src: item.url, alt: `Extra photo ${idx + 1}`, referrerpolicy: "no-referrer" }),
            h("button", { type: "button", class: "wmad-sp-photo-rm", title: "Remove photo", onclick: () => { keptExtras.splice(idx, 1); renderPhotos(); } }, "×")
          ));
        });
        newExtras.forEach((dataUrl, idx) => {
          chips.push(h("div", { class: "wmad-sp-extra-slot" },
            h("img", { src: dataUrl, alt: `New extra photo ${idx + 1}` }),
            h("button", { type: "button", class: "wmad-sp-photo-rm", title: "Remove photo", onclick: () => { newExtras.splice(idx, 1); renderPhotos(); } }, "×")
          ));
        });
        if (keptExtras.length + newExtras.length < 2) {
          chips.push(h("button", {
            type: "button",
            class: "wmad-sp-extra-add",
            onclick: () => extraFileInput.click()
          }, "+ Extra Photo"));
        }
        extrasRow.replaceChildren(...chips);
      };
      renderPhotos();

      const submitBtn = h("button", { class: "btn", type: "submit" }, prod ? "Save Changes" : "Add Product to Shop");
      const form = h("form", {
        class: "wmad-sp-form",
        onsubmit: async e => {
          e.preventDefault();
          const title = titleInput.value.trim();
          const price = Math.round(Number(priceInput.value) || 0);
          if (title.length < 2 || price <= 0) {
            showStatus("Barah-e-karam sahi product naam aur price (Rs.) darj karein.", true);
            return;
          }
          const payload = {
            title,
            price,
            originalPrice: Math.max(0, Math.round(Number(origPriceInput.value) || 0)),
            category: catSelect.value,
            stockCount: Math.max(0, Math.floor(Number(stockInput.value) || 0)),
            stockStatus: stockStatusSelect.value,
            resellerBonus: Math.max(0, Math.round(Number(bonusInput.value) || 0)),
            description: descInput.value.trim()
          };
          if (prod) {
            if (newMainDataUrl) payload.imageDataUrl = newMainDataUrl;
            else if (removeMain) payload.removeImage = true;
            payload.keepExtraImageMediaIds = keptExtras.map(x => x.mediaId);
            if (newExtras.length) payload.extraImageDataUrls = newExtras;
          } else {
            if (newMainDataUrl) payload.imageDataUrl = newMainDataUrl;
            if (newExtras.length) payload.extraImageDataUrls = newExtras;
          }

          const restore = setBusy(submitBtn, "Saving...");
          showStatus("");
          try {
            if (prod) {
              const res = await api(`/shops/${encodeURIComponent(shop.id)}/products/${encodeURIComponent(prod.id)}`, "PUT", payload);
              products = products.map(p => (p.id === prod.id ? res.product : p));
              showStatus(`Saved: ${res.product.title}`);
              toast(`Product updated: ${res.product.title}`);
            } else {
              const res = await api(`/shops/${encodeURIComponent(shop.id)}/products`, "POST", payload);
              products = [res.product, ...products];
              syncShopCount(res.productCount ?? products.length);
              showStatus(`Added: ${res.product.title}`);
              toast(`Product added to ${shop.name}`);
            }
            onMarketplaceChange?.();
            renderList();
          } catch (err) {
            showStatus(err.message || "Save failed.", true);
            restore();
          }
        }
      },
        h("div", { class: "wmad-sp-photo-section" },
          h("div", { class: "wmad-sp-main-photo-col" },
            h("label", {}, "Main Photo"),
            mainPreviewBox,
            mainFileInput,
            h("button", { type: "button", class: "btn btn-outline btn-sm", onclick: () => mainFileInput.click() }, existingMainUrl || newMainDataUrl ? "Change Photo" : "Upload Photo")
          ),
          h("div", { class: "wmad-sp-extra-photo-col" },
            h("label", {}, "Extra Photos (max 2)"),
            extraFileInput,
            extrasRow
          )
        ),
        h("div", { class: "wmad-sp-fields-grid" },
          h("label", { class: "wmad-sp-span2" }, "Product Naam *", titleInput),
          h("label", {}, "Price (Rs.) *", priceInput),
          h("label", {}, "Original Price (Rs.)", origPriceInput),
          h("label", {}, "Category", catSelect),
          h("label", {}, "Stock Count", stockInput),
          h("label", {}, "Stock Status", stockStatusSelect),
          h("label", {}, "Reseller Bonus (Rs.)", bonusInput),
          h("label", { class: "wmad-sp-span2" }, "Description", descInput)
        ),
        h("div", { class: "wmad-sp-form-actions" },
          submitBtn,
          h("button", { type: "button", class: "btn btn-outline", onclick: () => { showStatus(""); renderList(); } }, "Cancel")
        )
      );

      bodyEl.replaceChildren(
        h("h4", { class: "wmad-sp-form-heading" }, prod ? `Edit Product: ${prod.title}` : `Naya Product Add Karein (${shop.name})`),
        form
      );
    };

    topActionBtn.addEventListener("click", () => {
      showStatus("");
      if (formMode) renderList();
      else renderForm(null);
    });

    try {
      const data = await api(`/shops/${encodeURIComponent(shop.id)}/products`);
      products = Array.isArray(data.products) ? data.products : [];
      if (Array.isArray(data.categories) && data.categories.length) categories = data.categories;
      syncShopCount(products.length);
      renderList();
    } catch (e) {
      showStatus(e.message || "Could not load products.", true);
      bodyEl.replaceChildren(h("p", { class: "empty" }, "Products load nahi ho sake."));
    }
  }

  async function loadShops() {
    if (!shopsFiltersWired) {
      shopsFiltersWired = true;
      $("#adminShopsStatusFilter")?.addEventListener("change", renderAdminShops);
      $("#adminShopsSearchInput")?.addEventListener("input", renderAdminShops);
      $("#shopsReloadBtn")?.addEventListener("click", async () => {
        const restore = setBusy($("#shopsReloadBtn"), "Refreshing...");
        try { await loadShops(); toast("Shops refreshed."); } catch (e) { toast(e.message, true); } finally { restore(); }
      });
    }
    const [data, proData] = await Promise.all([
      api("/shops"),
      api("/pro-plan-requests").catch(() => ({ requests: [] }))
    ]);
    shopsCache = Array.isArray(data.shops) ? data.shops : [];
    proRequestsCache = Array.isArray(proData.requests) ? proData.requests : [];
    renderAdminShops();
  }

  // ---------- Resellers, Partners, Withdrawals & Payouts Management ----------
  let partnersWired = false;
  async function loadPartners() {
    if (!partnersWired) {
      partnersWired = true;
      $("#partnersReloadBtn")?.addEventListener("click", async () => {
        const restore = setBusy($("#partnersReloadBtn"), "Refreshing...");
        try { await loadPartners(); toast("Resellers & Partners refreshed."); } catch (e) { toast(e.message, true); } finally { restore(); }
      });
    }
    const data = await api("/partners");
    const partners = Array.isArray(data.partners) ? data.partners : [];
    const resellers = Array.isArray(data.resellers) ? data.resellers : [];
    const commissions = Array.isArray(data.commissions) ? data.commissions : [];
    const withdrawals = Array.isArray(data.withdrawals) ? data.withdrawals : [];
    const shopSettlements = Array.isArray(data.shopSettlements) ? data.shopSettlements : [];
    const shopCommissionDues = Array.isArray(data.shopCommissionDues) ? data.shopCommissionDues : [];
    const pendingApps = partners.filter(p => p.status === "PENDING_ADMIN").length;
    const pendingResellers = resellers.filter(r => (r.status || "PENDING_ADMIN") === "PENDING_ADMIN").length;
    const pendingWithdrawals = withdrawals.filter(w => w.status === "PENDING_ADMIN").length;
    const pendingSettlements = shopSettlements.filter(s => s.status === "PENDING_ADMIN").length;
    const totalDueBalance = shopCommissionDues.reduce((sum, row) => sum + (Number(row.remainingDue) || 0), 0);
    const unpaidComms = commissions.filter(c => c.status === "APPROVED").length;

    const badge = $("#partnersTabBadge");
    if (badge) {
      const total = pendingApps + pendingResellers + pendingWithdrawals + pendingSettlements;
      badge.hidden = !total;
      badge.textContent = String(total);
    }
    const stats = $("#adminPartnersStats");
    if (stats) {
      stats.replaceChildren(
        h("div", { class: `admin-contact-stat${pendingResellers > 0 ? " is-urgent" : ""}` }, h("b", {}, String(pendingResellers)), h("span", {}, "Pending Resellers")),
        h("div", { class: `admin-contact-stat${pendingWithdrawals > 0 ? " is-urgent" : ""}` }, h("b", {}, String(pendingWithdrawals)), h("span", {}, "Pending Withdrawals")),
        h("div", { class: `admin-contact-stat${pendingSettlements > 0 ? " is-urgent" : ""}` }, h("b", {}, String(pendingSettlements)), h("span", {}, "TID Checks")),
        h("div", { class: `admin-contact-stat${totalDueBalance > 0 ? " is-urgent" : ""}` }, h("b", {}, `Rs. ${totalDueBalance.toLocaleString()}`), h("span", {}, "Shop Due Baqi")),
        h("div", { class: `admin-contact-stat${pendingApps > 0 ? " is-urgent" : ""}` }, h("b", {}, String(pendingApps)), h("span", {}, "Pending Partners")),
        h("div", { class: "admin-contact-stat" }, h("b", {}, String(unpaidComms)), h("span", {}, "Approved Unpaid"))
      );
    }

    const wList = $("#adminWithdrawalsList");
    if (wList) {
      wList.replaceChildren(...(withdrawals.length ? withdrawals.map(w => {
        const txInput = h("input", {
          type: "text",
          class: "wm-pay-admin-note",
          placeholder: "TX Ref / TID (or rejection reason)",
          value: w.txRef || w.adminNote || ""
        });
        const act = async (action, label, btn = null) => {
          const restore = setBusy(btn, "Saving...");
          try {
            const val = txInput.value.trim();
            await api(`/withdrawals/${encodeURIComponent(w.id)}/${action}`, "POST", { txRef: val, note: val });
            toast(label);
            await loadPartners();
            onMarketplaceChange?.();
          } catch (e) { toast(e.message, true); restore(); }
        };
        const cls = w.status === "PAID" ? "badge-approved" : w.status === "REJECTED" ? "badge-rejected" : "badge-pending";
        return h("article", { class: "card admin-contact-card wmad-entity-card" },
          h("div", { class: "admin-contact-top wmad-entity-head" },
            h("div", { class: "wmad-entity-identity" },
              makeAvatarNode({
                uid: w.resellerUid || "",
                path: w.photoPath || "",
                name: w.resellerName || "Reseller",
                photoURL: w.photoURL || "",
                subtitle: `Withdrawal Rs. ${Number(w.amount || 0).toLocaleString()}`
              }),
              h("div", { class: "wmad-entity-title" },
                h("strong", {}, `Rs. ${Number(w.amount || 0).toLocaleString()} — ${w.resellerName || "Reseller"}`),
                h("p", { class: "hint" }, `Code: ${w.resellerCode || "—"} · ${when(w.createdAt)}`)
              )
            ),
            h("span", { class: `badge ${cls}` }, w.status)
          ),
          h("div", { class: "wmad-detail-grid" },
            detailItem("Method", w.payoutMethod || "EASYPAISA"),
            detailItem("Account Title", w.payoutTitle || "—"),
            detailItem("Account Number", w.payoutNumber || "—"),
            detailItem("Requested", when(w.createdAt)),
            detailItem("Paid At", w.paidAt ? when(w.paidAt) : "")
          ),
          w.status === "PENDING_ADMIN" ? h("div", { style: "margin-top:8px" },
            txInput,
            h("div", { class: "admin-contact-actions", style: "margin-top:8px;display:flex;gap:8px;flex-wrap:wrap" },
              h("button", { class: "btn btn-sm", type: "button", onclick: e => act("mark-paid", "Withdrawal marked PAID!", e.currentTarget) }, "Mark Paid (Sent)"),
              h("button", { class: "btn btn-outline btn-sm", type: "button", onclick: e => act("reject", "Withdrawal rejected & balance refunded.", e.currentTarget) }, "Reject & Refund")
            )
          ) : (w.txRef || w.adminNote ? h("p", { class: "hint", style: "margin-top:6px" }, `Ref/Note: ${w.txRef || w.adminNote}`) : null)
        );
      }) : [h("p", { class: "empty" }, "No reseller withdrawal requests yet.")]));
    }

    const sList = $("#adminSettlementsList");
    if (sList) {
      sList.replaceChildren(...(shopSettlements.length ? shopSettlements.map(s => {
        const noteInput = h("input", {
          type: "text",
          class: "wm-pay-admin-note",
          placeholder: "Optional admin note / rejection reason",
          value: s.adminNote || ""
        });
        const act = async (action, label, btn = null) => {
          const restore = setBusy(btn, "Saving...");
          try {
            await api(`/commission-settlements/${encodeURIComponent(s.id)}/${action}`, "POST", { note: noteInput.value.trim() });
            toast(label);
            await loadPartners();
            onMarketplaceChange?.();
          } catch (e) { toast(e.message, true); restore(); }
        };
        const cls = s.status === "APPROVED" ? "badge-approved" : s.status === "REJECTED" ? "badge-rejected" : "badge-pending";
        return h("article", { class: "card admin-contact-card wmad-entity-card" },
          h("div", { class: "admin-contact-top wmad-entity-head" },
            h("div", { class: "wmad-entity-identity" },
              makeLogoThumb(s.shopLogoUrl || "", s.shopName || s.shopId, `TID: ${s.tid || "—"}`),
              h("div", { class: "wmad-entity-title" },
                h("strong", {}, `Rs. ${Number(s.amount || 0).toLocaleString()} — ${s.shopName || s.shopId}`),
                h("p", { class: "hint" }, `${s.paymentMethod || "SADAPAY"} · TID: ${s.tid || "—"} · ${when(s.createdAt)}`)
              )
            ),
            h("span", { class: `badge ${cls}` }, s.status)
          ),
          s.note ? h("p", { class: "wmad-entity-desc" }, s.note) : null,
          s.status === "PENDING_ADMIN" ? h("div", { style: "margin-top:8px" },
            noteInput,
            h("div", { class: "admin-contact-actions", style: "margin-top:8px;display:flex;gap:8px;flex-wrap:wrap" },
              h("button", { class: "btn btn-sm", type: "button", onclick: e => act("approve", "Commission payment verified!", e.currentTarget) }, "Approve (Received)"),
              h("button", { class: "btn btn-outline btn-sm", type: "button", onclick: e => act("reject", "Commission TID rejected.", e.currentTarget) }, "Reject TID")
            )
          ) : (s.adminNote ? h("p", { class: "hint", style: "margin-top:6px" }, `Note: ${s.adminNote}`) : null)
        );
      }) : [h("p", { class: "empty" }, "Abhi kisi dukaan ne commission payment TID submit nahi kiya.")]));
    }

    const dList = $("#adminCommissionDuesList");
    if (dList) {
      dList.replaceChildren(...(shopCommissionDues.length ? shopCommissionDues.map(row => {
        const cls = row.remainingDue > 0 ? "badge-pending" : "badge-approved";
        return h("article", { class: "card admin-contact-card wmad-entity-card" },
          h("div", { class: "admin-contact-top wmad-entity-head" },
            h("div", { class: "wmad-entity-identity" },
              makeLogoThumb(row.shopLogoUrl || "", row.shopName || row.shopId, `${row.billableOrderCount} delivered orders`),
              h("div", { class: "wmad-entity-title" },
                h("strong", {}, row.shopName || row.shopId),
                h("p", { class: "hint" }, `${row.billableOrderCount} delivered orders · Paid: Rs. ${row.settledAmount.toLocaleString()} · Pending: Rs. ${row.pendingVerificationAmount.toLocaleString()}`)
              )
            ),
            h("span", { class: `badge ${cls}` }, row.remainingDue > 0 ? `Due: Rs. ${row.remainingDue.toLocaleString()}` : "Cleared")
          )
        );
      }) : [h("p", { class: "empty" }, "Abhi kisi dukaan par delivered reseller commission due nahi hai.")]));
    }

    const rList = $("#adminResellersList");
    if (rList) {
      rList.replaceChildren(...(resellers.length ? resellers.map(r => {
        const uid = r.uid || r.id;
        const st = r.status === "ACTIVE" ? "APPROVED" : (r.status || "PENDING_ADMIN");
        const noteInput = h("input", { type: "text", class: "wm-pay-admin-note", placeholder: "Optional admin note / reason", value: r.adminNote || "" });
        const act = async (action, label, btn = null) => {
          const restore = setBusy(btn, "Saving...");
          try {
            await api(`/resellers/${encodeURIComponent(uid)}/${action}`, "POST", { note: noteInput.value.trim() });
            toast(`${label}: ${r.displayName || r.name || r.code}`);
            await loadPartners();
            onMarketplaceChange?.();
          } catch (e) { toast(e.message, true); restore(); }
        };
        const cls = st === "APPROVED" ? "badge-approved" : (st === "REJECTED" || st === "SUSPENDED") ? "badge-rejected" : "badge-pending";
        const rName = r.displayName || r.name || "Member";
        return h("article", { class: "card admin-contact-card wmad-entity-card" },
          h("div", { class: "admin-contact-top wmad-entity-head" },
            h("div", { class: "wmad-entity-identity" },
              makeAvatarNode({
                uid,
                path: r.photoPath || "",
                name: rName,
                email: r.email || "",
                photoURL: r.photoURL || "",
                subtitle: `Reseller · ${r.code || ""}`
              }),
              h("div", { class: "wmad-entity-title" },
                h("strong", {}, `${rName}${r.code ? ` · ${r.code}` : ""}`),
                r.linkedShopName
                  ? h("div", { class: "wmad-owner-chip" },
                      makeLogoThumb(r.shopLogoUrl || "", r.linkedShopName, "Linked shop", "is-xs"),
                      h("span", {}, `Shop: ${r.linkedShopName}`)
                    )
                  : h("div", { class: "hint" }, r.email || "Reseller account")
              )
            ),
            h("span", { class: `badge ${cls}` }, st)
          ),
          h("div", { class: "wmad-detail-grid" },
            detailItem("Code", r.code || "—"),
            detailItem("City / Area", `${r.city || "—"}${r.area ? `, ${r.area}` : ""}`),
            detailItem("Phone", r.phone || "—"),
            detailItem("Email", r.email || "—"),
            detailItem("Payout Method", r.payoutMethod || "EASYPAISA"),
            detailItem("Payout Title", r.payoutTitle || "—"),
            detailItem("Payout Number", r.payoutNumber || "—"),
            detailItem("Channel", r.promotionChannel || "—"),
            detailItem("Joined", when(r.createdAt))
          ),
          r.note ? h("p", { class: "wmad-entity-desc" }, r.note) : null,
          noteInput,
          h("div", { class: "admin-contact-actions", style: "margin-top:8px;display:flex;gap:8px;flex-wrap:wrap" },
            st !== "APPROVED" ? h("button", { class: "btn btn-sm", type: "button", onclick: e => act("approve", "Reseller approved", e.currentTarget) }, "Approve Workspace") : null,
            st !== "REJECTED" ? h("button", { class: "btn btn-outline btn-sm", type: "button", onclick: e => act("reject", "Reseller rejected", e.currentTarget) }, "Reject") : null,
            st === "APPROVED" ? h("button", { class: "btn btn-warn btn-sm", type: "button", onclick: e => act("suspend", "Reseller suspended", e.currentTarget) }, "Suspend") : null,
            h("button", {
              class: "btn btn-danger btn-sm",
              type: "button",
              onclick: async e => {
                const btn = e.currentTarget;
                const ok = confirmAction
                  ? await confirmAction({ title: "Delete Reseller", text: `Delete reseller "${r.displayName || r.code}" permanently?`, okText: "Delete", danger: true })
                  : false;
                if (ok) act("delete", "Deleted", btn);
              }
            }, "Delete")
          )
        );
      }) : [h("p", { class: "empty" }, "No reseller applications yet.")]));
    }

    const pList = $("#adminPartnersList");
    if (pList) {
      pList.replaceChildren(...(partners.length ? partners.map(p => {
        const noteInput = h("input", { type: "text", class: "wm-pay-admin-note", placeholder: "Optional admin note", value: p.adminNote || "" });
        const act = async (action, btn = null) => {
          const restore = setBusy(btn, "Saving...");
          try {
            await api(`/partners/${encodeURIComponent(p.id)}/${action}`, "POST", { note: noteInput.value.trim() });
            toast(`Partner ${action}d.`);
            await loadPartners();
            onMarketplaceChange?.();
          } catch (e) { toast(e.message, true); restore(); }
        };
        const cls = p.status === "APPROVED" ? "badge-approved" : p.status === "REJECTED" ? "badge-rejected" : "badge-pending";
        const pCoverSrc = mediaSrc(p.shopCoverUrl);
        const coverStrip = pCoverSrc
          ? (() => {
              const box = h("div", { class: "wmad-entity-cover", title: "Click to view shop cover" });
              const cImg = h("img", { src: pCoverSrc, alt: `${p.shopName || p.name} cover`, loading: "lazy", referrerpolicy: "no-referrer" });
              cImg.addEventListener("error", () => box.remove());
              box.addEventListener("click", () => openImagePreview(pCoverSrc, `${p.shopName || p.name} Cover`, p.city || ""));
              box.append(cImg);
              return box;
            })()
          : null;
        const primaryMedia = p.shopLogoUrl
          ? makeLogoThumb(p.shopLogoUrl, p.shopName || p.name, p.city || "")
          : makeAvatarNode({
              uid: p.uid || "",
              path: p.photoPath || "",
              name: p.name || p.shopName || "Partner",
              email: p.email || "",
              photoURL: p.photoURL || "",
              subtitle: p.role === "CITY_PARTNER" ? "City Partner" : "Safe Handover Partner"
            });
        return h("article", { class: "card admin-contact-card wmad-entity-card" },
          coverStrip,
          h("div", { class: "admin-contact-top wmad-entity-head" },
            h("div", { class: "wmad-entity-identity" },
              primaryMedia,
              h("div", { class: "wmad-entity-title" },
                h("strong", {}, `${p.shopName || p.name} (${p.role === "CITY_PARTNER" ? "City Partner" : "Safe Handover"})`),
                h("div", { class: "wmad-owner-chip" },
                  makeAvatarNode({
                    uid: p.uid || "",
                    path: p.photoPath || "",
                    name: p.name || "Partner",
                    email: p.email || "",
                    photoURL: p.photoURL || "",
                    subtitle: p.shopName || "Partner",
                    sizeClass: "is-sm"
                  }),
                  h("span", {}, `${p.name || "Partner"}${p.email ? ` · ${p.email}` : ""}`)
                )
              )
            ),
            h("span", { class: `badge ${cls}` }, p.status)
          ),
          h("div", { class: "wmad-detail-grid" },
            detailItem("Partner Code", p.partnerCode || "—"),
            detailItem("Role", p.role === "CITY_PARTNER" ? "City Partner" : "Safe Handover"),
            detailItem("City / Area", `${p.city || "—"}${p.area ? `, ${p.area}` : ""}`),
            detailItem("WhatsApp", p.whatsapp || "—"),
            detailItem("Email", p.email || "—"),
            detailItem("Hours", p.operatingHours || ""),
            detailItem("Address", p.address || ""),
            detailItem("Linked Shop", p.linkedShopName || ""),
            detailItem("Joined", when(p.createdAt))
          ),
          p.message ? h("p", { class: "wmad-entity-desc" }, p.message) : null,
          noteInput,
          h("div", { class: "admin-contact-actions", style: "margin-top:8px;display:flex;gap:8px;flex-wrap:wrap" },
            p.status !== "APPROVED" ? h("button", { class: "btn btn-sm", type: "button", onclick: e => act("approve", e.currentTarget) }, "Approve Workspace") : null,
            p.status !== "REJECTED" ? h("button", { class: "btn btn-outline btn-sm", type: "button", onclick: e => act("reject", e.currentTarget) }, "Reject") : null,
            h("button", {
              class: "btn btn-danger btn-sm",
              type: "button",
              onclick: async e => {
                const btn = e.currentTarget;
                const ok = confirmAction
                  ? await confirmAction({ title: "Delete Partner", text: `Delete partner "${p.shopName || p.name}" permanently?`, okText: "Delete", danger: true })
                  : false;
                if (ok) act("delete", btn);
              }
            }, "Delete")
          )
        );
      }) : [h("p", { class: "empty" }, "No partner applications yet.")]));
    }

    const cList = $("#adminCommissionsList");
    if (cList) {
      cList.replaceChildren(...(commissions.length ? commissions.map(c => {
        const markPaid = async e => {
          const restore = setBusy(e.currentTarget, "Saving...");
          try {
            await api(`/commissions/${encodeURIComponent(c.id)}/mark-paid`, "POST", {});
            toast("Commission marked as PAID.");
            await loadPartners();
            onMarketplaceChange?.();
          } catch (err) { toast(err.message, true); restore(); }
        };
        const cls = c.status === "PAID" || c.status === "APPROVED" ? "badge-approved" : c.status === "CANCELLED" ? "badge-rejected" : "badge-pending";
        return h("article", { class: "card admin-contact-card wmad-entity-card" },
          h("div", { class: "admin-contact-top wmad-entity-head" },
            h("div", { class: "wmad-entity-identity" },
              makeAvatarNode({
                uid: c.resellerUid || "",
                path: c.photoPath || "",
                name: c.resellerName || "Reseller",
                photoURL: c.photoURL || "",
                subtitle: `Commission Rs. ${Number(c.amount || 0).toLocaleString()}`,
                sizeClass: "is-sm"
              }),
              h("div", { class: "wmad-entity-title" },
                h("strong", {}, `Rs. ${Number(c.amount || 0).toLocaleString()} — ${c.description || c.kind}`),
                h("p", { class: "hint" }, `Code: ${c.resellerCode || "—"} · ${c.resellerName || c.resellerUid} · Payout: ${c.payoutNumber || "—"} · ${when(c.createdAt)}`)
              )
            ),
            h("span", { class: `badge ${cls}` }, c.status)
          ),
          c.status === "APPROVED" ? h("div", { style: "margin-top:8px" },
            h("button", { class: "btn btn-sm", type: "button", onclick: markPaid }, "Mark Paid Directly")
          ) : null
        );
      }) : [h("p", { class: "empty" }, "No referral commissions yet.")]));
    }
  }

  const loadAll = () => Promise.all([
    loadReviews(), loadReturned(), loadEmails(), loadWarnings(), loadContactMessages(), loadCommunityMessages(), loadPayments(), loadShops(), loadPartners()
  ].map(p => p.catch(e => toast(e.message, true))));
  return { loadAll, loadReviews, loadReturned, loadEmails, loadWarnings, loadContactMessages, loadCommunityMessages, loadPayments, loadDeals, loadShops, loadPartners };
}

