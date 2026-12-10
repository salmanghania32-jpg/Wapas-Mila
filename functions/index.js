const { onSchedule } = require("firebase-functions/v2/scheduler");
const { onDocumentCreated, onDocumentUpdated } = require("firebase-functions/v2/firestore");
const { onObjectFinalized } = require("firebase-functions/v2/storage");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue, Timestamp } = require("firebase-admin/firestore");
const { getStorage } = require("firebase-admin/storage");

initializeApp();
const db = getFirestore();
const bucket = getStorage().bucket();

const scheduledOptions = {
  schedule: "every 60 minutes",
  timeZone: "Asia/Karachi",
  region: "asia-south1"
};

function retentionDays() {
  const configured = Number(process.env.POST_RETENTION_DAYS);
  return Number.isFinite(configured) && configured >= 0 ? Math.floor(configured) : 30;
}

async function notify(uid, title, message) {
  if (!uid) return;
  await db.collection("notifications").add({
    uid, title, message, read: false, createdAt: FieldValue.serverTimestamp()
  });
}

exports.expirePosts = onSchedule(scheduledOptions, async () => {
  const now = Timestamp.now();
  const soon = Timestamp.fromMillis(now.toMillis() + 3 * 24 * 60 * 60 * 1000);
  const approved = await db.collection("lost_found_posts")
    .where("status", "==", "APPROVED").get();

  for (const doc of approved.docs) {
    const post = doc.data();
    const expiry = post.expiryDate?.toMillis ? post.expiryDate.toMillis() : null;
    if (!expiry) continue;
    if (expiry <= now.toMillis()) {
      await doc.ref.update({ status: "EXPIRED", expiredAt: now, updatedAt: now });
      await db.collection("expired_posts").doc(doc.id).set({
        postId: doc.id,
        ownerId: post.ownerId || "",
        title: post.title || "",
        city: post.cityName || "",
        publishedDate: post.publishedAt || post.createdAt || null,
        expiryDate: post.expiryDate || null,
        expiredTimestamp: now
      });
      await notify(post.ownerId, "Post expired", `${post.title} expired after 14 days.`);
      if (retentionDays() <= 0) {
        await db.doc("lost_found_private/" + doc.id).delete();
      }
    } else if (expiry <= soon.toMillis() && !post.expiryReminderSent) {
      await doc.ref.update({ expiryReminderSent: true });
      await notify(post.ownerId, "Post expires soon", `${post.title} expires within 3 days.`);
    }
  }
});

exports.remindUnresolvedFoundPosts = onSchedule({
  schedule: "every 24 hours",
  timeZone: "Asia/Karachi",
  region: "asia-south1"
}, async () => {
  const found = await db.collection("lost_found_posts")
    .where("status", "==", "APPROVED")
    .where("postType", "==", "FOUND").get();
  const now = Date.now();
  for (const doc of found.docs) {
    const post = doc.data();
    const returnSnap = await db.doc("returns/" + doc.id).get();
    if (returnSnap.exists) continue;
    const published = post.publishedAt?.toMillis?.() || post.createdAt?.toMillis?.();
    if (!published) continue;
    const age = now - published;
    const day = 24 * 60 * 60 * 1000;
    const reminder = age >= 7 * day ? 7 : age >= 3 * day ? 3 : age >= day ? 1 : 0;
    if (!reminder || post["reminder" + reminder + "Sent"]) continue;
    await doc.ref.update({ ["reminder" + reminder + "Sent"]: true });
    await notify(post.ownerId, "Confirm the return",
      `Please confirm the unresolved found-item return for "${post.title}".`);
  }
});

exports.resetMonthlyStars = onSchedule({
  schedule: "0 0 1 * *",
  timeZone: "Asia/Karachi",
  region: "asia-south1"
}, async () => {
  const users = await db.collection("users").get();
  const batch = db.batch();
  users.docs.forEach(doc => {
    batch.update(doc.ref, {
      previousMonthlyStars: doc.data().monthlyStars || 0,
      monthlyStars: 0,
      starMonth: new Date().toISOString().slice(0, 7)
    });
  });
  await batch.commit();
});

exports.moderateChatMessage = onDocumentCreated({
  document: "chats/{chatId}/messages/{messageId}",
  region: "asia-south1"
}, async event => {
  const message = event.data.data();
  const chatId = event.params.chatId;
  const chat = await db.doc("chats/" + chatId).get();
  if (!chat.exists || !chat.data().participantIds?.includes(message.senderId)) {
    await event.data.ref.delete();
  }
});

exports.deleteExpiredPhotos = onDocumentUpdated({
  document: "lost_found_posts/{postId}",
  region: "asia-south1"
}, async event => {
  const before = event.data.before.data();
  const after = event.data.after.data();
  if (before.status !== "EXPIRED" && after.status === "EXPIRED") {
    if (retentionDays() <= 0) {
      const [files] = await bucket.getFiles({ prefix: `lost-found/${after.ownerId}/${event.params.postId}/` });
      await Promise.all(files.map(file => file.delete({ ignoreNotFound: true })));
      await db.doc("lost_found_private/" + event.params.postId).delete();
      await db.doc("expired_posts/" + event.params.postId).delete();
      await event.data.after.ref.update({
        privateDataPurged: true,
        privateDataPurgedAt: FieldValue.serverTimestamp()
      });
    }
  }
});

exports.purgeExpiredPrivateData = onSchedule({
  schedule: "every 24 hours",
  timeZone: "Asia/Karachi",
  region: "asia-south1"
}, async () => {
  const days = retentionDays();
  const cutoff = Timestamp.fromMillis(Date.now() - days * 24 * 60 * 60 * 1000);
  const expired = await db.collection("expired_posts")
    .where("expiredTimestamp", "<=", cutoff)
    .orderBy("expiredTimestamp", "asc")
    .limit(200)
    .get();

  for (const archivedPost of expired.docs) {
    const data = archivedPost.data();
    const postId = data.postId || archivedPost.id;
    const privateRef = db.doc("lost_found_private/" + postId);
    const publicRef = db.doc("lost_found_posts/" + postId);
    // A verified return is a permanent historical record: keep its photos and private data.
    // Only the expiry-archive entry (a purge queue marker) is removed.
    const guardSnapshot = await publicRef.get();
    if (guardSnapshot.exists && (guardSnapshot.data().status === "RETURNED" || guardSnapshot.data().returnedAt)) {
      await archivedPost.ref.delete();
      continue;
    }
    await privateRef.delete();
    if (data.ownerId) {
      const [files] = await bucket.getFiles({ prefix: `lost-found/${data.ownerId}/${postId}/` });
      await Promise.all(files.map(file => file.delete({ ignoreNotFound: true })));
    }
    const publicSnapshot = await publicRef.get();
    if (publicSnapshot.exists) {
      await publicRef.update({
        privateDataPurged: true,
        privateDataPurgedAt: FieldValue.serverTimestamp()
      });
    }
    await archivedPost.ref.delete();
  }
});

async function matchesFileSignature(path, contentType) {
  const [sample] = await bucket.file(path).download({ start: 0, end: 15 });
  if (contentType === "image/jpeg") {
    return sample.length >= 3 && sample[0] === 0xff && sample[1] === 0xd8 && sample[2] === 0xff;
  }
  if (contentType === "image/png") {
    return sample.length >= 8 && sample.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }
  if (contentType === "image/webp") {
    return sample.length >= 12 && sample.toString("ascii", 0, 4) === "RIFF"
      && sample.toString("ascii", 8, 12) === "WEBP";
  }
  if (contentType === "application/pdf") return sample.subarray(0, 5).toString("ascii") === "%PDF-";
  return false;
}

exports.scanChatAttachment = onObjectFinalized({
  region: "asia-south1"
}, async event => {
  const path = event.data.name || "";
  if (!path.startsWith("chat-private/")) return;
  const parts = path.split("/");
  if (parts.length < 4) return;
  const chatId = parts[1];
  const contentType = event.data.contentType || "";
  const actualSize = Number(event.data.size || 0);
  const acceptedTypes = ["application/pdf","image/jpeg","image/png","image/webp"];
  const matches = await db.collection("pending_attachments").where("path", "==", path).limit(1).get();
  if (matches.empty) {
    await bucket.file(path).delete();
    return;
  }
  const attachmentRef = matches.docs[0].ref;
  const attachment = matches.docs[0].data();
  let validSignature = false;
  if (acceptedTypes.includes(contentType) && actualSize > 0 && actualSize <= 10 * 1024 * 1024) {
    validSignature = await matchesFileSignature(path, contentType);
  }
  if (!acceptedTypes.includes(contentType) || actualSize <= 0 || actualSize > 10 * 1024 * 1024
      || actualSize !== Number(attachment.declaredSize)
      || attachment.chatId !== chatId || attachment.uploaderId !== parts[2]
      || attachment.contentType !== contentType || !validSignature) {
    await attachmentRef.update({
      status: "REJECTED",
      scanStatus: "INVALID_UPLOAD",
      scannedAt: FieldValue.serverTimestamp()
    });
    await bucket.file(path).delete();
    return;
  }
  let extractedText = "";
  let suspicious = true;

  if (process.env.OCR_PROVIDER === "google" && contentType.startsWith("image/")) {
    try {
      const vision = require("@google-cloud/vision");
      const client = new vision.ImageAnnotatorClient();
      const [result] = await client.textDetection(`gs://${event.data.bucket}/${path}`);
      extractedText = result.fullTextAnnotation?.text || "";
      const text = extractedText.toLowerCase();
      suspicious = /(?:\+?92|0)?3\d{9}|@[a-z0-9.-]+|whatsapp|telegram|wa\.me|t\.me|payment|gift card|crypto/.test(text);
    } catch (error) {
      console.error("OCR provider unavailable:", error.message);
      suspicious = true;
    }
  }

  await attachmentRef.update({
    suspicious,
    ocrTextPrivate: extractedText.slice(0, 5000),
    scanStatus: process.env.OCR_PROVIDER === "google" ? "SCANNED" : "RULES_FALLBACK",
    scannedAt: FieldValue.serverTimestamp()
  });
});

exports.validateLostFoundPhoto = onObjectFinalized({
  region: "asia-south1"
}, async event => {
  const path = event.data.name || "";
  const parts = path.split("/");
  if (parts.length !== 4 || parts[0] !== "lost-found") return;
  const [, ownerId, postId, filename] = parts;
  const fileMatch = /^(0|1|2|3|4)\.(jpg|png|webp)$/.exec(filename);
  const postRef = db.doc("lost_found_posts/" + postId);
  const postSnapshot = await postRef.get();
  const contentType = event.data.contentType || "";
  const extensionMatches = {
    jpg: "image/jpeg",
    png: "image/png",
    webp: "image/webp"
  };
  const size = Number(event.data.size || 0);
  const validSignature = fileMatch && extensionMatches[fileMatch[2]] === contentType
    && size > 0 && size <= 5 * 1024 * 1024
    ? await matchesFileSignature(path, contentType)
    : false;
  const validPost = postSnapshot.exists
    && postSnapshot.data().ownerId === ownerId
    && ["PENDING", "APPROVED"].includes(postSnapshot.data().status)
    && Number(postSnapshot.data().photoCount) > Number(fileMatch?.[1]);
  if (!validSignature || !validPost) {
    await bucket.file(path).delete({ ignoreNotFound: true });
  }
});
