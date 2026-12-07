import { auth, db, API_BASE } from "./firebase-config.js";
import {
  collection, getDocs, query, where, limit
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { enablePushAlerts, disablePushAlerts, isPushAlertsEnabled } from "./push-alerts.js";

const $ = selector => document.querySelector(selector);
const postList = $("#memberPosts");
const notificationsList = $("#memberNotifications");
const returnsList = $("#memberReturns");
const savedSearchesList = $("#savedSearches");
const savedSearchMessage = $("#savedSearchMessage");

function card(title, description, href, actionLabel) {
  const article = document.createElement("article");
  article.className = "member-card";
  const heading = document.createElement("h3");
  heading.textContent = title;
  const detail = document.createElement("p");
  detail.textContent = description;
  article.append(heading, detail);
  if (href && actionLabel) {
    const link = document.createElement("a");
    link.className = "btn btn-outline btn-sm";
    link.href = href;
    link.textContent = actionLabel;
    article.append(link);
  }
  return article;
}

function showMessage(element, message, type = "info") {
  element.textContent = message;
  element.className = "alert alert-" + type;
  element.hidden = false;
}

async function memberApi(user, path, method = "GET", body) {
  const response = await fetch(API_BASE + "/api" + path, {
    method,
    headers: {
      Authorization: "Bearer " + await user.getIdToken(),
      "Content-Type": "application/json"
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}

async function loadPosts(user) {
  const snapshot = await getDocs(query(
    collection(db, "lost_found_posts"),
    where("ownerId", "==", user.uid),
    limit(30)
  ));
  postList.replaceChildren();
  if (snapshot.empty) {
    postList.append(card("No reports yet", "Your submitted Lost & Found reports will appear here.", "lost-found.html", "Create a report"));
    return;
  }
  snapshot.docs
    .map(doc => ({ id: doc.id, ...doc.data() }))
    .sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0))
    .forEach(post => {
      const article = card(
        `${post.postType || "ITEM"} · ${post.title || "Untitled report"}`,
        `${post.status || "UNKNOWN"} · ${post.cityName || "City not set"} · ${post.category || "Other"}`,
        post.status === "APPROVED" ? `post.html?id=${encodeURIComponent(post.id)}` : "",
        post.status === "APPROVED" ? "View report" : ""
      );
      if (post.status === "APPROVED") {
        const matchesButton = document.createElement("button");
        matchesButton.type = "button";
        matchesButton.className = "btn btn-sm";
        matchesButton.textContent = "Check possible matches";
        matchesButton.addEventListener("click", async () => {
          matchesButton.disabled = true;
          try {
            const result = await memberApi(user, `/posts/${encodeURIComponent(post.id)}/matches`);
            const matchBox = document.createElement("div");
            matchBox.className = "match-results";
            if (!result.matches.length) {
              matchBox.textContent = "No likely match found yet. We will notify you if a saved alert matches.";
            } else {
              result.matches.forEach(match => {
                matchBox.append(card(
                  `${match.postType} · ${match.title}`,
                  `${match.score}% possible match · ${match.category} · ${match.cityName}`,
                  `post.html?id=${encodeURIComponent(match.id)}`,
                  "View possible match"
                ));
              });
            }
            article.querySelector(".match-results")?.remove();
            matchBox.classList.add("match-results");
            article.append(matchBox);
          } catch (error) {
            showMessage($("#memberDashboardMessage"), error.message, "error");
          } finally {
            matchesButton.disabled = false;
          }
        });
        article.append(matchesButton);
      }
      postList.append(article);
    });
}

async function loadNotifications(user) {
  const snapshot = await getDocs(query(
    collection(db, "notifications"),
    where("uid", "==", user.uid),
    limit(30)
  ));
  notificationsList.replaceChildren();
  const items = snapshot.docs
    .map(doc => ({ id: doc.id, ...doc.data() }))
    .sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));
  if (!items.length) {
    notificationsList.append(card("No notifications", "New approvals and possible matches will show here."));
    return;
  }
  items.forEach(item => {
    const article = card(
      `${item.read ? "" : "New · "}${item.title || "Update"}`,
      item.message || "You have a Wapas Mila update.",
      item.postId ? `post.html?id=${encodeURIComponent(item.postId)}` : "",
      item.postId ? "Open item" : ""
    );
    if (!item.read) {
      const markRead = document.createElement("button");
      markRead.type = "button";
      markRead.className = "linklike";
      markRead.textContent = "Mark as read";
      markRead.addEventListener("click", async () => {
        try {
          await memberApi(user, `/notifications/${encodeURIComponent(item.id)}/read`, "POST", {});
          item.read = true;
          await loadNotifications(user);
        } catch (error) {
          showMessage($("#memberDashboardMessage"), error.message, "error");
        }
      });
      article.append(markRead);
    }
    notificationsList.append(article);
  });
}

async function loadReturns(user) {
  const [asOwner, asFinder, certificates] = await Promise.all([
    getDocs(query(collection(db, "returns"), where("ownerId", "==", user.uid), limit(25))),
    getDocs(query(collection(db, "returns"), where("finderId", "==", user.uid), limit(25))),
    getDocs(query(collection(db, "certificates"), where("uid", "==", user.uid), limit(25)))
  ]);
  returnsList.replaceChildren();
  const seen = new Set();
  [...asOwner.docs, ...asFinder.docs]
    .map(doc => ({ id: doc.id, ...doc.data() }))
    .sort((a, b) => (b.updatedAt?.toMillis?.() || 0) - (a.updatedAt?.toMillis?.() || 0))
    .forEach(item => {
      if (seen.has(item.id)) return;
      seen.add(item.id);
      returnsList.append(card(
        `Return ${item.status || "PENDING"}`,
        `Updated ${item.updatedAt?.toDate?.().toLocaleDateString() || "recently"}.`,
        "",
        ""
      ));
    });
  certificates.docs.forEach(doc => {
    const item = doc.data();
    returnsList.append(card(
      item.title || "Verified return certificate",
      "A return verified by the Wapas Mila Admin.",
      `certificate.html?id=${encodeURIComponent(doc.id)}`,
      "View / print certificate"
    ));
  });
  if (!returnsList.childElementCount) {
    returnsList.append(card("No return history yet", "Verified returns and certificates will appear here."));
  }
}

async function loadSavedSearches(user) {
  const result = await memberApi(user, "/saved-searches");
  savedSearchesList.replaceChildren();
  if (!result.searches.length) {
    savedSearchesList.append(card("No saved searches", "Save filters to receive in-app alerts when a new approved item matches."));
    return;
  }
  result.searches.forEach(search => {
    const summary = [search.query, search.postType, search.category, search.cityName].filter(Boolean).join(" · ");
    const article = card("Saved search", summary);
    const emailStatus = document.createElement("p");
    emailStatus.textContent = search.emailAlerts ? "Email alerts on" : "Email alerts off";
    article.append(emailStatus);
    const toggleEmail = document.createElement("button");
    toggleEmail.type = "button";
    toggleEmail.className = "btn btn-outline btn-sm";
    toggleEmail.disabled = $("#saveSearchForm").dataset.emailEnabled !== "true";
    toggleEmail.textContent = search.emailAlerts ? "Turn email off" : "Turn email on";
    toggleEmail.addEventListener("click", async () => {
    toggleEmail.disabled = true;
    try {
      await memberApi(user, "/saved-searches", "POST", {
        query: search.query,
        postType: search.postType,
        category: search.category,
        cityName: search.cityName,
        emailAlerts: !search.emailAlerts
      });
      await loadSavedSearches(user);
    } catch (error) {
      showMessage(savedSearchMessage, error.message, "error");
      toggleEmail.disabled = false;
    }
    });
    article.append(toggleEmail);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "btn btn-outline btn-sm";
    remove.textContent = "Remove";
    remove.addEventListener("click", async () => {
      try {
        await memberApi(user, `/saved-searches/${encodeURIComponent(search.id)}`, "DELETE");
        await loadSavedSearches(user);
      } catch (error) {
        showMessage(savedSearchMessage, error.message, "error");
      }
    });
    article.append(remove);
    savedSearchesList.append(article);
  });
}

export async function loadMemberDashboard(user, profile) {
  $("#memberDashboard").hidden = false;
  $("#heroPoints").textContent = String(profile.verifiedReturns || 0);
  $("#heroStars").textContent = String(profile.monthlyStars || 0);
  const pushButton = $("#pushAlertsButton");
  pushButton.addEventListener("click", async () => {
    const status = $("#pushAlertsStatus");
    pushButton.disabled = true;
    try {
      if (pushButton.dataset.enabled === "true") {
        await disablePushAlerts(user);
        pushButton.dataset.enabled = "false";
        pushButton.textContent = "Enable browser push alerts";
        status.textContent = "Browser push alerts are disabled.";
      } else {
        await enablePushAlerts(user);
        pushButton.dataset.enabled = "true";
        pushButton.textContent = "Disable browser push alerts";
        status.textContent = "Push alerts enabled on this browser.";
      }
    } catch (error) {
      showMessage($("#memberDashboardMessage"), error.message, "error");
    } finally {
      pushButton.disabled = false;
    }
  });
  try {
    const enabled = await isPushAlertsEnabled(user);
    pushButton.dataset.enabled = String(enabled);
    if (enabled) pushButton.textContent = "Disable browser push alerts";
    if (!enabled && "Notification" in globalThis && Notification.permission === "denied") {
      $("#pushAlertsStatus").textContent = "Notifications are blocked in browser settings.";
    }
  } catch (error) {
    showMessage($("#memberDashboardMessage"), error.message, "error");
  }
  try {
    const capabilities = await memberApi(user, "/notification-capabilities");
    const emailAlerts = $("#savedEmailAlerts");
    emailAlerts.disabled = !capabilities.emailAlerts;
    $("#saveSearchForm").dataset.emailEnabled = String(capabilities.emailAlerts);
    $("#emailAlertStatus").textContent = capabilities.emailAlerts
      ? "Optional email alerts are available."
      : "Email alerts need private SMTP settings on the server.";
  } catch (error) {
    showMessage($("#memberDashboardMessage"), error.message, "error");
  }
  $("#saveSearchForm").addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    try {
      await memberApi(user, "/saved-searches", "POST", {
        query: data.get("query"),
        postType: data.get("postType"),
        category: data.get("category"),
        cityName: data.get("cityName"),
        emailAlerts: data.get("emailAlerts") === "on"
      });
      form.reset();
      showMessage(savedSearchMessage, "Saved. New matching approved posts will appear in your notifications.", "success");
      await loadSavedSearches(user);
    } catch (error) {
      showMessage(savedSearchMessage, error.message, "error");
    }
  });
  await Promise.all([
    loadPosts(user), loadNotifications(user), loadReturns(user), loadSavedSearches(user)
  ]);
}
