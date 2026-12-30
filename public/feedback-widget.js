// Small, clean floating "Apni Rai / Shikayat" button + modal for Home, Shops & Community.
// Uses strict safe DOM creation (no raw innerHTML with user content) and submits to POST /api/feedback.

(() => {
  if (!document.body || document.getElementById("wmFeedbackFab")) return;
  const page = (location.pathname.split("/").pop() || "index.html").toLowerCase();
  if (page === "admin-report.html" || page.includes("wm-ops-7x9k") || page === "shop-manager.html") return;

  const pageSource = page === "shops.html" ? "shops" : page === "community.html" ? "community" : "home";

  function h(tag, attrs = {}, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
      else if (v === true) node.setAttribute(k, "");
      else node.setAttribute(k, String(v));
    }
    for (const kid of kids.flat()) {
      if (kid === null || kid === undefined || kid === false) continue;
      node.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return node;
  }

  let selectedKind = "SUGGESTION";
  const kindMeta = [
    { id: "SUGGESTION", label: "Apni Rai" },
    { id: "COMPLAINT", label: "Shikayat" },
    { id: "SHOP_COMPLAINT", label: "Dukaan Shikayat" }
  ];

  const fab = h("button", {
    id: "wmFeedbackFab",
    type: "button",
    class: "wm-fb-fab",
    "aria-label": "Apni Rai ya Shikayat dein",
    title: "Apni Rai / Shikayat Dein"
  },
    h("span", { class: "wm-fb-fab-ico", "aria-hidden": "true", text: "💬" }),
    h("span", { class: "wm-fb-fab-txt", text: "Rai / Shikayat" })
  );

  const kindBtns = kindMeta.map(m =>
    h("button", {
      type: "button",
      class: `wm-fb-kind-btn${m.id === selectedKind ? " is-active" : ""}`,
      "data-kind": m.id,
      text: m.label,
      onclick: () => {
        selectedKind = m.id;
        kindBtns.forEach(b => b.classList.toggle("is-active", b.dataset.kind === selectedKind));
        shopField.hidden = selectedKind !== "SHOP_COMPLAINT";
      }
    })
  );

  const nameInput = h("input", { type: "text", maxlength: "80", placeholder: "Aap ka naam *", required: true });
  const cityInput = h("input", { type: "text", maxlength: "60", placeholder: "e.g. Shorkot" });
  const phoneInput = h("input", { type: "tel", maxlength: "20", placeholder: "03001234567" });
  const shopNameInput = h("input", { type: "text", maxlength: "100", placeholder: "Kis dukaan ki shikayat hai?" });
  const shopField = h("div", { class: "wm-fb-field", hidden: true },
    h("label", { text: "Dukaan ka Naam" }),
    shopNameInput
  );
  const msgInput = h("textarea", { rows: "3", maxlength: "1000", placeholder: "Apni rai ya shikayat aasan lafzon mein likhein...", required: true });
  const statusEl = h("p", { class: "wm-fb-status", hidden: true });
  const submitBtn = h("button", { type: "submit", class: "wm-fb-submit", text: "Admin Ko Bhejo" });

  const form = h("form", { class: "wm-fb-form" },
    h("div", { class: "wm-fb-kinds" }, ...kindBtns),
    h("div", { class: "wm-fb-field" }, h("label", { text: "Naam *" }), nameInput),
    h("div", { class: "wm-fb-grid2" },
      h("div", { class: "wm-fb-field" }, h("label", { text: "Shehar" }), cityInput),
      h("div", { class: "wm-fb-field" }, h("label", { text: "WhatsApp (optional)" }), phoneInput)
    ),
    shopField,
    h("div", { class: "wm-fb-field" }, h("label", { text: "Baat / Shikayat *" }), msgInput),
    statusEl,
    h("div", { class: "wm-fb-actions" },
      h("button", { type: "button", class: "wm-fb-cancel", text: "Band Karo", onclick: () => dlg.close() }),
      submitBtn
    )
  );

  const dlg = h("dialog", { id: "wmFeedbackDlg", class: "wm-fb-dlg" },
    h("div", { class: "wm-fb-head" },
      h("div", { class: "wm-fb-brand" },
        h("img", { src: "/assets/icon-96.png?v=2028", alt: "Wapas Mila", width: "36", height: "36" }),
        h("div", {},
          h("strong", { text: "Apni Rai / Shikayat" }),
          h("small", { text: "Seedha Wapas Mila Admin ko paigham" })
        )
      ),
      h("button", { type: "button", class: "wm-fb-close", "aria-label": "Band karo", text: "×", onclick: () => dlg.close() })
    ),
    form
  );

  form.addEventListener("submit", async e => {
    e.preventDefault();
    statusEl.hidden = false;
    statusEl.className = "wm-fb-status";
    statusEl.textContent = "Bheja ja raha hai...";
    submitBtn.disabled = true;
    try {
      const res = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: selectedKind,
          name: nameInput.value.trim(),
          city: cityInput.value.trim(),
          phone: phoneInput.value.trim(),
          shopName: shopNameInput.value.trim(),
          message: msgInput.value.trim(),
          pageSource
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Send nahi ho saka.");
      statusEl.className = "wm-fb-status is-ok";
      statusEl.textContent = data.message || "Shukriya! Admin ko paigham mil gaya.";
      nameInput.value = "";
      cityInput.value = "";
      phoneInput.value = "";
      shopNameInput.value = "";
      msgInput.value = "";
      setTimeout(() => { dlg.close(); statusEl.hidden = true; }, 1600);
    } catch (err) {
      statusEl.className = "wm-fb-status is-err";
      statusEl.textContent = err.message || "Abhi send nahi ho saka.";
    } finally {
      submitBtn.disabled = false;
    }
  });

  fab.addEventListener("click", () => {
    statusEl.hidden = true;
    dlg.showModal();
  });

  document.body.append(fab, dlg);
})();
