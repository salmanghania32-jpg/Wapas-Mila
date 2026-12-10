# Wapas Mila – Design 3 Final: Implementation Report

Base: last commit `b9ffbd2` ("Update Wapas Mila website") of `Wapas-Mila-Phase-1.rar`.
Nothing was deployed. Nothing was committed to your repo. Deliver via `wapas-mila-design3.patch` (`git apply`) or the changed-files zip.

## 1. Read this first

1. **Source recovered from git only.** The RAR could not be unpacked here (no RAR tool, no network), but its `.git` objects were stored uncompressed, so I rebuilt the tree from the last commit. **Any uncommitted edits in your working folder were not visible to me.** Apply the patch to your real folder and check for conflicts.
2. **Browser UI was never run.** No browser was available. Frontend files are syntax-checked and every DOM id the scripts use was checked against the HTML, but pages have **not** been seen on screen. Visual/responsive checks are on you (see section 5).
3. **Firebase emulator tests were not run** (no Firebase tooling offline).
4. **A real bug in your current data was found:** the existing "verify return" flow never closed the post. A verified-return post stayed `APPROVED` and **public** until its 14-day expiry. This is fixed for new returns; for returns already verified you must run **Admin → Returned Items → "Close out older verified returns"** once after deploying.

## 2. What was implemented

| Spec section | Result |
|---|---|
| 1 Approved dashboard | `workspace.html/js/css`: sidebar (all 11 items), top bar (search, city filter, bell, photo, Approved badge), welcome, approval status, active posts, unread messages, returned items, stars, activity, gallery, chat preview, Report Lost/Found buttons. Data from new `GET /api/me/dashboard` (real queries, no placeholders). |
| 2 Returned items | Verify transaction now sets post `RETURNED` (+ `returnedAt`, `statusBeforeReturn`) and stores an immutable `itemSnapshot` on the return record. Public list/detail/photo/search/matches/new-chat all exclude it, **server-side**; list also re-checks `returnedAt` as defense in depth. Nothing deleted (photos, private data, chat, owner IDs kept). Retention job (`functions/index.js`) now skips `RETURNED`. Admin edit/restore/remove/extend refuse it. Private history: `GET /api/me/returned-items` (+photos) for the two participants only, Returned badge; Admin: `GET /api/admin/returned-items`. |
| 3 Pending page | `pending.html/js`: exact heading and message, status, submission date, email, Refresh Status, Request Review, Logout. Login/profile route pending users there. Pending users get **403 from every member API** (tested). |
| 4 Review requests | `POST /api/account/review-requests`, `GET /api/account/status`. Optional 500-char message, no links. Limits: one open request, 24 h cooldown, 5 per account, atomic (concurrent double-submit creates one). Admin tab to list, reply, set In review/Resolved; member gets an in-app notification. Admin identity/email never returned to members. |
| 5 Approval email | On approve: one delivery doc per user (`approval_<uid>`) with a transactional lease. Statuses `QUEUED/SENDING/SENT/FAILED/NOT_CONFIGURED/FAILED_PERMANENT`, attempts, error code, backoff. Retried by a cron (every 15 min) and Admin "Retry now". **A SENT email can never be re-sent**, including re-approval after reject. Approval never fails because email failed. Server-side only; key lives in Worker secrets. |
| 6 Private chat | Existing messages, warnings, moderation untouched. Added: conversation list API with photo/name, unread counters, sent/delivered/read receipts, rolling new-message notification, block/unblock (both directions), existing report. Third warning now also opens an Admin report. |
| 7 Rewards | Existing rules unchanged. `GET /api/me/rewards` from stored data. Tested: repeat and concurrent verification give exactly one star/history/certificate. |
| 8 Admin | New tabs: Review Requests, Returned Items, Emails & Warnings (email status + retry, warning history). "Block" button relabelled "Suspend" (same backend action, reversible). Existing audit log records all new actions. |
| 9 Security | Firebase Auth/Firestore/Storage/Worker architecture kept; `firestore.rules` adds admin-read-only rules for new collections; no secrets in code. |

## 3. Behaviour changes you should know about

- **`GET /api/public/posts` and `/:id` now require an approved, verified member** (previously open to anyone, although `lost-found.js` claimed the API would enforce this). Both pages already send the token. The `/photos/:index` route stays public for `<img>` tags, but only for live posts. Express (`server/index.js`) was **not** updated and remains open.
- `tests/cloudflare-worker-routes.test.js`: the "Worker routes == Express routes exactly" assertion became "every Express route still exists on the Worker, plus exactly these 17 named new routes". Count 38 -> 55.
- Emulator test: the listing request now sends the member token (**not run**).
- Service-worker cache bumped `v17 -> v18`.

## 4. Test results (Node test runner)

56 tests, 0 failures: 10 existing files unchanged in intent (30) + new `tests/workspace.test.js` (26). New tests drive the real `handleRequest` against a stateful Firestore fake with optimistic-concurrency transactions. They cover: pending lockout (11 routes x pending/anonymous), review limits and races, approval email (content, escaping, dedupe, concurrency, 5xx retry, 4xx permanent, unconfigured), return closing, privacy of history, public hiding, no-edit/restore, legacy reconcile, rewards not duplicated, unread/receipts, blocking, three-warning moderation, dashboard numbers, and 403/401 on all new Admin routes.

Caveat: the sandbox had no `node_modules`, so `scrypt-js` was replaced by a local, git-ignored shim built on Node's crypto to run the suite. It is not in the patch. Run `npm test` on your machine to confirm with the real dependency.

**Skipped / not verified:** Firebase emulator test; real email delivery to Gmail; real browser rendering, mobile/tablet/desktop layout; push/FCM; Storage rules; `functions/` retention change (written, not executed); Express backend parity.

## 5. Remaining configuration and checks (before you deploy)

1. **Email provider** (Worker secrets; nothing is sent until set): `wrangler secret put EMAIL_API_KEY`; set vars `EMAIL_FROM` (verified sender) and `PUBLIC_SITE_URL` (e.g. `https://your-domain`). Defaults to Resend's API; set `EMAIL_API_URL` for another HTTPS provider with the same JSON shape. Until configured, approvals still work and show `NOT_CONFIGURED` in Admin.
2. Deploy `firestore.rules`; deploy Worker (cron trigger `*/15 * * * *` is in `wrangler.jsonc`); redeploy Pages and `functions/`.
3. **Run the reconcile button once** (see section 1.4).
4. Manually test on real devices: pending sign-up -> request review -> Admin reply -> approve -> email -> login lands on workspace; chat on a phone-sized screen; returned item hidden from Explore.
5. Existing members were approved before this feature; none are "pending", so the pending page only affects new sign-ups.

## 6. Decisions and open questions

- **"Five-star milestone after ten returned items"** doesn't match the current code (1 star per verified return, 10 *monthly* stars unlock the monthly reward). I changed no reward rules. The Hero badge shows at 10 monthly stars, or once any prize was approved. Tell me if you want a different rule.
- Email sent to the registered address (any provider, Gmail included).
- Posts already purged by the existing retention job before a return is verified cannot be restored; the snapshot preserves what remained.
- Pending users without a verified email can still request review; Admin sees "Email NOT verified".
- `profile.html` is kept for photo/alerts/appeals; the workspace "My Profile" is read-only and links there.
- Express server not updated (legacy); the Worker is the deployed API.

## 7. Files

Modified: `cloudflare-workers/{routes,app,index}.js`, `wrangler.jsonc`, `firestore.rules`, `functions/index.js`, `public/{app,admin}.js`, `public/admin.html`, `public/sw.js`, 3 test files.
New: `cloudflare-workers/workspace-logic.js`, `public/{pending.html,pending.js,workspace.html,workspace.js,workspace.css,admin-extras.js,chat-receipts.js}`, `tests/workspace.test.js`.
