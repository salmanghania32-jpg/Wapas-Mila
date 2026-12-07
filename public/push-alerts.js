import { API_BASE, configured, FCM_VAPID_KEY } from "./firebase-config.js";
import {
  getMessaging, getToken, isSupported, deleteToken
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging.js";

async function updateServerToken(user, token, method) {
  const response = await fetch(API_BASE + "/api/push-tokens", {
    method,
    headers: {
      Authorization: "Bearer " + await user.getIdToken(),
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ token })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "Could not update push alert settings.");
}

async function currentToken() {
  if (!("Notification" in globalThis) || !("serviceWorker" in navigator)
      || Notification.permission !== "granted" || !await isSupported()) return null;
  const registration = await navigator.serviceWorker.getRegistration("/fcm/");
  if (!registration || !FCM_VAPID_KEY || FCM_VAPID_KEY.startsWith("PASTE")) return null;
  return getToken(getMessaging(), {
    vapidKey: FCM_VAPID_KEY,
    serviceWorkerRegistration: registration
  });
}

export async function isPushAlertsEnabled(user) {
  const token = await currentToken();
  if (!token) return false;
  const response = await fetch(API_BASE + "/api/push-tokens/status", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + await user.getIdToken(),
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ token })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "Could not read push alert settings.");
  return result.enabled === true;
}

export async function enablePushAlerts(user) {
  if (!configured) throw new Error("Complete Firebase web configuration first.");
  if (!FCM_VAPID_KEY || FCM_VAPID_KEY.startsWith("PASTE")) {
    throw new Error("Add the Firebase Web Push certificate key to firebase-public-config.js first.");
  }
  if (!("Notification" in globalThis) || !("serviceWorker" in navigator) || !await isSupported()) {
    throw new Error("Push alerts are not supported by this browser.");
  }
  const permission = Notification.permission === "granted"
    ? "granted"
    : await Notification.requestPermission();
  if (permission !== "granted") throw new Error("Allow notifications in your browser to enable push alerts.");
  const registration = await navigator.serviceWorker.register("/firebase-messaging-sw.js", { scope: "/fcm/" });
  const token = await getToken(getMessaging(), { vapidKey: FCM_VAPID_KEY, serviceWorkerRegistration: registration });
  if (!token) throw new Error("Firebase did not return a push registration token.");
  await updateServerToken(user, token, "POST");
}

export async function disablePushAlerts(user) {
  const token = await currentToken();
  if (token) {
    await updateServerToken(user, token, "DELETE");
    await deleteToken(getMessaging());
  }
}
