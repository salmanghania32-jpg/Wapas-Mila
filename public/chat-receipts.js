// Pure helpers for private-chat receipts and unread counts.
// Imported by the browser workspace AND by the Worker tests, so it must stay dependency-free.

export function toMs(value) {
  if (value == null) return 0;
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value.toMillis === "function") return value.toMillis();
  if (typeof value.seconds === "number") return value.seconds * 1000 + Math.floor((value.nanoseconds || 0) / 1e6);
  return 0;
}

// Receipt for a message the viewer SENT. Returns null for messages from the other person.
//   SENT      - stored on the server
//   DELIVERED - the other participant has loaded their conversation list/thread since it was sent
//   READ      - the other participant opened the thread since it was sent
// Receipts are derived from per-participant timestamps stored on the chat document, so they are
// only as accurate as those server-written timestamps ("where supported").
export function messageReceipt(message, viewerUid, chat) {
  if (!message || !chat || message.senderId !== viewerUid) return null;
  const otherId = (chat.participantIds || []).find(id => id !== viewerUid);
  if (!otherId) return "SENT";
  const sentAt = toMs(message.createdAt);
  if (toMs(chat.lastReadAt?.[otherId]) >= sentAt && sentAt > 0) return "READ";
  if (toMs(chat.lastDeliveredAt?.[otherId]) >= sentAt && sentAt > 0) return "DELIVERED";
  return "SENT";
}

export function unreadCount(chat, uid) {
  const value = Number(chat?.unread?.[uid] || 0);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

export function totalUnread(chats, uid) {
  return (chats || []).reduce((sum, chat) => sum + unreadCount(chat, uid), 0);
}
