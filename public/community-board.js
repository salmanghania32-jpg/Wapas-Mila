// Shared privacy-safe Community Feedback & Suggestions board used by community.html and workspace.html.
// Every message, author name, and Admin reply is rendered strictly via textContent (no HTML injection).

const DEFAULT_CATEGORIES = [
  "Suggested Changes",
  "Lost & Found",
  "Buy & Shop / Checkout",
  "Shops & Sellers",
  "Partners & Resellers",
  "Website Experience",
  "New Feature Idea",
  "Design & Ease of Use",
  "Bug / Issue"
];

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (value !== false && value != null) node.setAttribute(key, String(value));
  }
  node.append(...children.filter(child => child != null));
  return node;
}

function formatFeedbackTime(ms) {
  if (!ms) return "Just now";
  const diffMin = Math.max(0, Math.floor((Date.now() - ms) / 60000));
  if (diffMin < 1) return "Just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  return new Date(ms).toLocaleDateString(undefined, { dateStyle: "medium" });
}

function maskPreviewAuthor(fullName, alias) {
  const cleanAlias = String(alias || "").replace(/\s+/g, " ").trim();
  if (cleanAlias && !cleanAlias.includes("@")) return cleanAlias.slice(0, 32);
  const raw = String(fullName || "").replace(/\s+/g, " ").trim();
  if (!raw || raw.includes("@")) return "Community Member";
  const parts = raw.split(" ").filter(Boolean);
  if (parts.length >= 2) return `${parts[0].slice(0, 20)} ${parts[parts.length - 1].charAt(0).toUpperCase()}.`;
  return parts[0].slice(0, 24);
}

export function mountCommunityBoard({
  container,
  profile = null,
  apiFetch,
  previewMode = false,
  previewStore = null,
  onCountChange = null
}) {
  if (!container) return { reload: async () => {} };

  const state = {
    categories: [...DEFAULT_CATEGORIES],
    messages: [],
    stats: { totalVisible: 0, repliedCount: 0 },
    filterTab: "ALL",
    filterCategory: "",
    searchQuery: "",
    selectedRating: 0,
    loading: false,
    confirmDeleteId: "",
    deletingId: ""
  };

  const maskedIdentity = maskPreviewAuthor(profile?.fullName, profile?.publicAlias);
  const cityText = String(profile?.cityName || "Pakistan").trim() || "Pakistan";
  const isBlocked = String(profile?.status || "").toUpperCase() === "BLOCKED";

  // 1. Top English Prompt Banner
  const hero = el("section", { class: "wm-comm-hero", "aria-labelledby": "wmCommPromptTitle" },
    el("span", { class: "wm-comm-kicker", text: "Member Community Feedback" }),
    el("h2", {
      id: "wmCommPromptTitle",
      text: "Share Your Feedback — Tell Us What Changes We Should Make"
    }),
    el("p", {
      class: "wm-comm-lead",
      text: "Share honest feedback about Lost & Found, Buy & Shop (orders, COD & online payment), Local Online Shops, or Resellers & Partners — and read official replies from the Wapas Mila Admin team."
    }),
    el("p", {
      class: "wm-comm-privacy",
      text: "Privacy Protected · Signed-in members only · Your email, phone number, CNIC, and private details are never shared publicly"
    })
  );

  // 2. KPI Summary Strip
  const totalCountEl = el("b", { text: "0" });
  const repliedCountEl = el("b", { text: "0" });
  const myCountEl = el("b", { text: "0" });
  const statsGrid = el("div", { class: "wm-comm-stats" },
    el("div", { class: "wm-comm-stat" }, totalCountEl, el("span", { text: "Community Messages" })),
    el("div", { class: "wm-comm-stat is-replied" }, repliedCountEl, el("span", { text: "Official Admin Replies" })),
    el("div", { class: "wm-comm-stat" }, myCountEl, el("span", { text: "Your Messages" }))
  );

  // 3. Composer Card
  const categorySelect = el("select", { id: "wmCommCategory", "aria-label": "Feedback Topic" },
    ...state.categories.map(cat => el("option", { value: cat, text: cat }))
  );

  const ratingButtons = [];
  const ratingClearBtn = el("button", {
    type: "button",
    class: "wm-comm-rate-clear",
    text: "Clear",
    hidden: true,
    onclick: () => setRating(0)
  });

  function setRating(val) {
    state.selectedRating = state.selectedRating === val ? 0 : val;
    ratingButtons.forEach((btn, idx) => {
      const active = idx + 1 <= state.selectedRating;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
    ratingClearBtn.hidden = state.selectedRating === 0;
  }

  for (let i = 1; i <= 5; i++) {
    const btn = el("button", {
      type: "button",
      class: "wm-comm-rate-btn",
      "aria-label": `Rate ${i} out of 5`,
      "aria-pressed": "false",
      text: `${i}★`,
      onclick: () => setRating(i)
    });
    ratingButtons.push(btn);
  }

  const msgInput = el("textarea", {
    id: "wmCommInput",
    rows: "4",
    minlength: "5",
    maxlength: "1200",
    required: true,
    placeholder: "Share feedback about Lost & Found, shopping/checkout, your shop, or reseller/partner features..."
  });
  const charCounter = el("span", { class: "wm-comm-counter", text: "0 / 1200" });
  msgInput.addEventListener("input", () => {
    charCounter.textContent = `${msgInput.value.length} / 1200`;
  });

  const composerStatus = el("div", { class: "wm-comm-alert", hidden: true, role: "status" });
  const submitBtn = el("button", {
    type: "submit",
    class: "btn wm-comm-submit",
    text: "Publish Feedback",
    disabled: isBlocked
  });

  function showComposerAlert(message, type = "info") {
    composerStatus.hidden = !message;
    composerStatus.className = `wm-comm-alert ${type === "error" ? "is-error" : type === "success" ? "is-success" : ""}`.trim();
    composerStatus.textContent = message || "";
  }

  const composerForm = el("form", { class: "wm-comm-form" },
    el("div", { class: "wm-comm-field" },
      el("label", { for: "wmCommCategory", text: "Topic" }),
      categorySelect
    ),
    el("div", { class: "wm-comm-field" },
      el("label", { text: "Website Experience Rating (Optional)" }),
      el("div", { class: "wm-comm-rating-row" }, ...ratingButtons, ratingClearBtn)
    ),
    el("div", { class: "wm-comm-field" },
      el("div", { class: "wm-comm-label-row" },
        el("label", { for: "wmCommInput", text: "Your Feedback & Suggested Changes" }),
        charCounter
      ),
      msgInput
    ),
    composerStatus,
    el("div", { class: "wm-comm-form-actions" },
      submitBtn
    ),
    el("p", {
      class: "wm-comm-safety-note",
      text: isBlocked
        ? "Blocked accounts can read feedback, but posting is disabled until your account is restored."
        : "Phone numbers, email addresses, CNIC numbers, and external links are automatically blocked for privacy."
    })
  );

  const composerCard = el("section", { class: "wm-comm-card wm-comm-composer" },
    el("div", { class: "wm-comm-card-head" },
      el("h3", { text: "Post Your Feedback" }),
      el("small", {
        class: "wm-comm-identity",
        text: `Posting safely as ${maskedIdentity} · ${cityText} (email & mobile hidden)`
      })
    ),
    composerForm
  );

  // 4. Filter Toolbar & Feed Column
  const tabButtons = [
    ["ALL", "All Feedback"],
    ["REPLIED", "Admin Replies"],
    ["MINE", "My Feedback"]
  ].map(([tabKey, label]) => el("button", {
    type: "button",
    class: `wm-comm-tab ${tabKey === "ALL" ? "is-active" : ""}`.trim(),
    text: label,
    "data-tab": tabKey,
    onclick: () => {
      state.filterTab = tabKey;
      tabButtons.forEach(b => b.classList.toggle("is-active", b.dataset.tab === tabKey));
      renderFeed();
    }
  }));

  const filterCategorySelect = el("select", { "aria-label": "Filter by topic" },
    el("option", { value: "", text: "All Topics" }),
    ...state.categories.map(cat => el("option", { value: cat, text: cat }))
  );
  filterCategorySelect.addEventListener("change", () => {
    state.filterCategory = filterCategorySelect.value;
    renderFeed();
  });

  const searchInput = el("input", {
    type: "search",
    placeholder: "Search feedback or city...",
    "aria-label": "Search community feedback"
  });
  searchInput.addEventListener("input", () => {
    state.searchQuery = searchInput.value.trim().toLowerCase();
    renderFeed();
  });

  const refreshBtn = el("button", {
    type: "button",
    class: "btn btn-outline btn-sm wm-comm-refresh",
    text: "Refresh",
    onclick: () => loadMessages(true)
  });

  const toolbar = el("div", { class: "wm-comm-toolbar" },
    el("div", { class: "wm-comm-tabs", role: "tablist", "aria-label": "Filter community messages" }, ...tabButtons),
    el("div", { class: "wm-comm-filters" }, filterCategorySelect, searchInput, refreshBtn)
  );

  const feedList = el("div", { class: "wm-comm-list", "aria-live": "polite" });
  const feedCol = el("section", { class: "wm-comm-feed-col" }, toolbar, feedList);

  const layout = el("div", { class: "wm-comm-layout" }, composerCard, feedCol);
  const root = el("div", { class: "wm-comm-shell" }, hero, statsGrid, layout);
  container.replaceChildren(root);

  function syncCategoryDropdowns(categories) {
    if (!Array.isArray(categories) || !categories.length) return;
    state.categories = categories;
    const prevComposer = categorySelect.value;
    const prevFilter = filterCategorySelect.value;
    categorySelect.replaceChildren(...categories.map(cat => el("option", { value: cat, text: cat })));
    if (categories.includes(prevComposer)) categorySelect.value = prevComposer;
    filterCategorySelect.replaceChildren(
      el("option", { value: "", text: "All Topics" }),
      ...categories.map(cat => el("option", { value: cat, text: cat }))
    );
    if (categories.includes(prevFilter)) filterCategorySelect.value = prevFilter;
  }

  function renderStats() {
    const total = state.messages.length;
    const replied = state.messages.filter(m => Boolean(m.adminReply)).length;
    const mine = state.messages.filter(m => m.isMine).length;
    totalCountEl.textContent = String(total);
    repliedCountEl.textContent = String(replied);
    myCountEl.textContent = String(mine);
    if (typeof onCountChange === "function") onCountChange({ total, replied, mine });
  }

  async function handleDelete(itemId) {
    state.deletingId = itemId;
    renderFeed();
    try {
      if (previewMode && previewStore) {
        previewStore.messages = previewStore.messages.filter(m => m.id !== itemId);
        state.messages = [...previewStore.messages];
      } else {
        await apiFetch(`/community/messages/${encodeURIComponent(itemId)}`, "DELETE");
        state.messages = state.messages.filter(m => m.id !== itemId);
      }
      state.confirmDeleteId = "";
      renderStats();
      showComposerAlert("Your community feedback message was deleted.", "success");
    } catch (error) {
      showComposerAlert(error.message || "Could not delete this message.", "error");
    } finally {
      state.deletingId = "";
      renderFeed();
    }
  }

  function buildMessageCard(item) {
    const metaParts = [
      item.authorCity || "Pakistan",
      item.authorBadge || "Member",
      formatFeedbackTime(item.createdAt)
    ].filter(Boolean).join(" · ");

    const rightControls = [
      el("span", { class: "wm-comm-topic-text", text: item.category || "Suggested Changes" })
    ];
    if (item.rating) {
      rightControls.push(el("span", { class: "wm-comm-dot", text: "·", "aria-hidden": "true" }));
      rightControls.push(el("span", { class: "wm-comm-stars-text", text: `${item.rating}/5 ★` }));
    }

    if (item.isMine) {
      if (state.confirmDeleteId === item.id) {
        rightControls.push(
          el("button", {
            type: "button",
            class: "wm-comm-del-confirm",
            disabled: state.deletingId === item.id,
            text: state.deletingId === item.id ? "Deleting..." : "Confirm Delete",
            onclick: () => handleDelete(item.id)
          }),
          el("button", {
            type: "button",
            class: "wm-comm-del-cancel",
            text: "Cancel",
            onclick: () => { state.confirmDeleteId = ""; renderFeed(); }
          })
        );
      } else {
        rightControls.push(
          el("button", {
            type: "button",
            class: "wm-comm-del-btn",
            text: "Delete",
            onclick: () => { state.confirmDeleteId = item.id; renderFeed(); }
          })
        );
      }
    }

    const replyBlock = item.adminReply
      ? el("div", { class: "wm-comm-admin-reply" },
        el("div", { class: "wm-comm-admin-reply-head" },
          el("strong", { text: `${item.repliedByLabel || "Wapas Mila Admin"} · Official Reply` }),
          item.repliedAt ? el("span", { text: formatFeedbackTime(item.repliedAt) }) : null
        ),
        el("p", { text: item.adminReply })
      )
      : null;

    return el("article", { class: `wm-comm-card wm-comm-item ${item.adminReply ? "has-reply" : ""}`.trim() },
      el("div", { class: "wm-comm-item-head" },
        el("div", { class: "wm-comm-author" },
          el("strong", { text: item.authorName || "Community Member" }),
          el("span", { class: "wm-comm-meta", text: metaParts })
        ),
        el("div", { class: "wm-comm-item-side" }, ...rightControls)
      ),
      el("p", { class: "wm-comm-msg", text: item.message || "" }),
      replyBlock
    );
  }

  function renderFeed() {
    if (state.loading && !state.messages.length) {
      feedList.replaceChildren(el("div", { class: "wm-comm-empty", text: "Loading community messages..." }));
      return;
    }

    const filtered = state.messages.filter(item => {
      if (state.filterTab === "REPLIED" && !item.adminReply) return false;
      if (state.filterTab === "MINE" && !item.isMine) return false;
      if (state.filterCategory && item.category !== state.filterCategory) return false;
      if (state.searchQuery) {
        const hay = `${item.authorName} ${item.authorCity} ${item.category} ${item.message} ${item.adminReply}`.toLowerCase();
        if (!hay.includes(state.searchQuery)) return false;
      }
      return true;
    });

    if (!filtered.length) {
      const emptyMsg = state.messages.length
        ? "No community feedback matches your current filter."
        : "No feedback posted yet. Be the first member to share your suggestion above!";
      feedList.replaceChildren(el("div", { class: "wm-comm-empty", text: emptyMsg }));
      return;
    }

    feedList.replaceChildren(...filtered.map(buildMessageCard));
  }

  async function loadMessages(showRefreshState = false) {
    state.loading = true;
    if (showRefreshState) refreshBtn.disabled = true;
    if (!state.messages.length) renderFeed();
    try {
      if (previewMode && previewStore) {
        state.messages = [...(previewStore.messages || [])];
      } else {
        const data = await apiFetch("/community/messages", "GET");
        if (Array.isArray(data?.categories)) syncCategoryDropdowns(data.categories);
        state.messages = Array.isArray(data?.messages) ? data.messages : [];
      }
      renderStats();
      renderFeed();
    } catch (error) {
      feedList.replaceChildren(el("div", {
        class: "wm-comm-empty is-error",
        text: error.message || "Could not load community feedback. Please refresh."
      }));
    } finally {
      state.loading = false;
      refreshBtn.disabled = false;
    }
  }

  composerForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (isBlocked) return;
    const message = msgInput.value.trim();
    if (message.length < 5 || message.length > 1200) {
      showComposerAlert("Please write your feedback between 5 and 1200 characters.", "error");
      msgInput.focus();
      return;
    }
    submitBtn.disabled = true;
    submitBtn.textContent = "Publishing...";
    showComposerAlert("");
    try {
      const payload = {
        category: categorySelect.value || "Suggested Changes",
        rating: state.selectedRating || null,
        message
      };
      if (previewMode && previewStore) {
        const item = {
          id: "pv-comm-" + Date.now(),
          authorName: maskedIdentity,
          authorCity: cityText,
          authorBadge: "Verified Member",
          category: payload.category,
          rating: payload.rating,
          message,
          status: "VISIBLE",
          adminReply: "",
          repliedByLabel: "",
          createdAt: Date.now(),
          repliedAt: 0,
          isMine: true
        };
        previewStore.messages.unshift(item);
        state.messages = [...previewStore.messages];
      } else {
        const res = await apiFetch("/community/messages", "POST", payload);
        if (res?.item) {
          state.messages = [res.item, ...state.messages.filter(m => m.id !== res.item.id)];
        } else {
          await loadMessages(false);
        }
      }
      msgInput.value = "";
      charCounter.textContent = "0 / 1200";
      setRating(0);
      renderStats();
      renderFeed();
      showComposerAlert("Thank you! Your feedback is now live in the Community and sent to the Admin Dashboard.", "success");
    } catch (error) {
      showComposerAlert(error.message || "Could not publish your feedback.", "error");
    } finally {
      submitBtn.disabled = isBlocked;
      submitBtn.textContent = "Publish Feedback";
    }
  });

  loadMessages(false);
  return { reload: () => loadMessages(true) };
}
