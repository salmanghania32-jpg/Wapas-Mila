# Wapas Mila

**Khoi hui cheez, wapas mil jayegi!**
*Help People. Return Lost Items. Earn Rewards.*

The project includes signup/login (email + Google), email verification, admin approval, city management, a separate Super Admin panel, Lost & Found posts, private chat, reports, returns and Hero rewards. Review the current limits below before promising or deploying optional features.

---

## How it is built (read this once)

```
Wapas-Mila-Phase-1/
  public/                 <- the website (index, signup, login, profile, admin, css, js)
  server/                 <- small secure server (Node.js + Firebase Admin SDK)
    scripts/              <- one-time helper commands (hash-code, seed, setup-admin)
  firestore.rules         <- database security rules
  firestore.indexes.json  <- database indexes
  firebase.json  .firebaserc
  .env.example            <- copy to ".env" and fill in
  package.json
```

**Why a server?** Your private admin access code and the Admin SDK key must never be inside website files. The server checks the access code, performs approvals/blocks/city changes, and writes the activity log. Firestore rules stop everyone else from doing those things.
The core login and Admin workflows use the Express server. Optional scheduled retention and upload-validation jobs use Cloud Functions and may require Firebase billing.

Security summary:
- The access code is never in the ZIP, HTML, CSS or browser JavaScript. Only a salted hash lives in your private `.env`.
- Super Admin is bound to ONE verified email/password account (custom claims + `OWNER_EMAIL`). A name or code alone gives nothing.
- Admin access also expires (default 2 hours) and must be unlocked again.
- Users cannot approve themselves: rules force `status = PENDING` on creation and forbid changing it.
- Public Lost & Found listings use a server-side field whitelist; Firestore does not expose complete post documents or owner IDs to anonymous visitors. Exact locations and ownership clues remain in the private collection.
- The service-account key stays on your computer in `server/serviceAccountKey.json` (git-ignored, outside `public/`).

---

## Part A - Get ready (Windows)

### 1. Extract the ZIP
Right-click `Wapas-Mila-Phase-1.zip` -> **Extract All...** -> choose e.g. `C:\Projects` -> Extract.
You now have `C:\Projects\Wapas-Mila-Phase-1`.

### 2. Install the tools (one time)
1. **Node.js 22 or newer (LTS)** from https://nodejs.org -> install with default options.
2. **VS Code** from https://code.visualstudio.com (you already have it).
3. Restart your PC if commands below are not recognised.

### 3. Open the project in VS Code
VS Code -> **File -> Open Folder...** -> select `Wapas-Mila-Phase-1`.
Open the terminal: **Terminal -> New Terminal**. Then run:

```
npm install
```

---

## Part B - Firebase setup (free "Spark" plan is enough)

### 4. Create a Firebase project
1. Go to https://console.firebase.google.com and sign in with Google.
2. **Add project** -> name it (e.g. `wapas-mila`) -> you may turn Google Analytics off -> **Create project**.
3. Open `.firebaserc` in VS Code and replace `YOUR-FIREBASE-PROJECT-ID` with your real Project ID (Project settings -> General).

### 5. Enable sign-in methods
Console -> **Build -> Authentication -> Get started -> Sign-in method**:
- **Email/Password** -> Enable -> Save.
- **Google** -> Enable -> choose a support email -> Save.
Then **Settings -> Authorized domains**: `localhost` is there by default. Add the exact site host users visit; for this Worker that is `wapas-mila-api.salmanghania32.workers.dev`. If the older `wapas-mila.salmanghania32.workers.dev` host is still used, add that separately.
For Google sign-in, keep the Firebase web app's `authDomain` as `wapas-mila.firebaseapp.com`. The Google OAuth redirect URI is `https://wapas-mila.firebaseapp.com/__/auth/handler`; when using a custom Google OAuth client, confirm that exact URI is registered in its Google Cloud Console credentials.

### 6. Create Firestore and add the web config
1. **Build -> Firestore Database -> Create database** -> pick a location near Pakistan (e.g. `asia-south1`) -> **Production mode** -> Create.
2. **Project settings (gear) -> General -> Your apps -> `</>` Web** -> register app (no hosting needed now) -> copy the `firebaseConfig` values.
3. Open `public/firebase-config.js` and paste the values (apiKey, authDomain, projectId, ...). These values are not secret.

### 7. Download the Admin SDK key (keep it private!)
Project settings -> **Service accounts -> Generate new private key**.
Save the file as `server\serviceAccountKey.json` inside the project folder.
**Never** upload, e-mail or place this file inside `public\`.

### 8. Create your `.env` file
1. In VS Code, copy `.env.example` and name the copy `.env`.
2. Set `OWNER_EMAIL` to the email you will use as owner (Google or email/password account), and set `OWNER_NAME` to the owner's display name.

### 9. Create the private admin access code (on the server)
In the terminal:
```
npm run hash-code
```
Type your private code (the typing is hidden), type it again, then copy the line it prints (`ADMIN_CODE_HASH=scrypt$...`) into `.env`.
Use a long code you do not use anywhere else, and keep a copy somewhere safe. It cannot be recovered from the hash.

### 10. Deploy the security rules and indexes
```
npm install -g firebase-tools
firebase login
firebase deploy --only firestore
```
(Close/reopen the terminal if `firebase` is not recognised.) This uploads `firestore.rules` and `firestore.indexes.json`. Index building can take a minute or two.

### 11. Load the cities (Shorkot enabled, all others disabled)
```
npm run seed
```

### 12. Securely initialise Salman Ghani as Super Admin
1. Start the site: `npm start` and open http://localhost:3000.
2. Sign up with email/password using **exactly** the `OWNER_EMAIL`. Choose Shorkot as city.
3. Open the verification email and click the link (check Spam).
4. Stop the server (`Ctrl + C`) and run:
```
npm run setup-admin
```
It binds the Super Admin role to that verified account and auto-approves it.
5. `npm start` again -> open http://localhost:3000/admin.html -> sign in with the same email/password -> enter your access code. Admin sign-in uses email/password only.

---

## Part C - Run and deploy

### 13. Run locally
```
npm start
```
Website: http://localhost:3000  -  Admin: http://localhost:3000/admin.html
(Opening `index.html` by double-click will NOT work; use `npm start`.)

The website can also be installed as a Progressive Web App (PWA): use **Install App** in the top bar, or the browser's **Install / Add to Home Screen** menu. PWA installation on phones requires the deployed HTTPS website; localhost is installable on the computer running the server. The app shell can open offline, but sign-in, posts, chat and uploads still need an internet connection.

### 14. Deploy
The application has an Express API and a static frontend. Keep Firebase Authentication and Firestore as they are; do not deploy Firestore rules as part of hosting.

**Part 1 - Render backend**
- Create a Render Web Service from this repository using the included `render.yaml`. Automatic deploys are disabled in that blueprint; deploy manually only after the required secrets are ready.
- The service uses Node 22, `npm install`, `npm start`, and `/api/health` as its health check.
- Set the required Render environment variables: `FIREBASE_SERVICE_ACCOUNT_JSON` (valid Firebase Admin service-account JSON), `OWNER_EMAIL`, `OWNER_NAME`, `ADMIN_CODE_HASH`, `ADMIN_SESSION_MINUTES`, and `RATE_LIMIT_HMAC_KEY` (at least 32 random characters).
- Generate a new admin code hash with `npm run hash-code`; never reuse the example or commit the resulting hash. Enter the hash and service-account JSON directly into Render's secret environment settings, not into source files.
- Render provides `PORT`. `EMAIL_SMTP_URL`, `EMAIL_FROM`, and `PUBLIC_SITE_URL` are optional; add all three only if enabling saved-search email alerts and approval emails. Approval emails are sent server-side after Admin approval, only to verified email addresses. Delivery status is recorded in `approval_email_deliveries`; missing SMTP settings or unverified email is recorded as skipped. Configure `TRUST_PROXY=1` only after confirming the Render proxy hop configuration.
- Keep `GOOGLE_APPLICATION_CREDENTIALS` unset on Render; the server loads `FIREBASE_SERVICE_ACCOUNT_JSON` first. The local service-account file is for development only.

**Part 2 - Cloudflare Pages frontend and Workers API**
- The Cloudflare Pages project root is `cloudflare-pages`, build command is `node build.mjs`, and output directory is `dist`. The build copies the existing `public/` website and keeps the repository's Firebase `functions/` directory separate.
- The standalone Worker serves static files from `cloudflare-pages/dist`; its Wrangler assets config runs the Worker first only for `/api` and `/api/*`, and preserves explicit `.html` URLs such as `/login.html` without clean-URL redirects. `worker:dev` and `worker:dry-run` build these assets before starting Wrangler.
- Deploy the API Worker and its assets together with `npm run worker:deploy` (or use `npm run worker:dry-run` first); publishing `cloudflare-pages/dist` as a static-only site does not deploy the Worker runtime.
- `cloudflare-workers/routes.js` implements the 38 API routes declared in the Express backend, and the health endpoint reports the Worker route inventory. The Express backend and Render service remain the rollback. Do not change production Pages routing to use the Worker until the remaining production-only dependencies have been reviewed.
- User signup, email/password login, Google login and email verification remain on the existing Firebase Web SDK flow; the Express backend has no corresponding login/signup API routes. The Worker verifies Firebase ID tokens for protected API requests.
- `cloudflare-workers/firebase-rest.js` provides Workers-native REST/OAuth access for Firebase Auth Admin, Firestore, Cloud Storage and FCM. Firestore writes use atomic commits with update-time preconditions; query reads inside transactions are intentionally rejected rather than silently weakening consistency. Firestore REST calls made with a service account bypass Firestore Rules, so each Worker route must retain its route-level authorization and ownership checks. Do not configure production credentials or deploy the Worker as part of this migration.
- Configure Worker variables `FIREBASE_PROJECT_ID`, `FIREBASE_STORAGE_BUCKET`, `OWNER_EMAIL`, `OWNER_NAME`, `ADMIN_SESSION_MINUTES`, `CORS_ORIGINS` (comma-separated Pages origins, if cross-origin requests are required), and `RATE_LIMIT_HMAC_KEY`. Configure `FIREBASE_SERVICE_ACCOUNT_JSON` only as a Cloudflare Worker Secret after separate approval; it is required for privileged Auth, Firestore, Storage, and FCM requests. Use the same least-privilege service account policy as the current backend and never put this JSON in Pages variables or frontend files.
- The Worker does not have an SMTP mail transport. Approval-email delivery is therefore unavailable in Worker-only runtime; the Admin UI labels this explicitly. For approval emails, route `/api` through the Render/Express backend and configure the private SMTP settings there. FCM delivery and production signed Storage URLs require live Google credentials and were not tested. The seven scheduled/event-driven Firebase Functions remain under `functions/` and are not Worker HTTP routes.
- The Pages Function forwards `/api` and `/api/*` requests to `WORKER_API_ORIGIN` when set, or falls back to `RENDER_API_ORIGIN` for rollback. Keep the existing Render origin configured until the Worker migration is complete.
- Leave `API_BASE` empty in `public/firebase-config.js`; browser requests already use relative `/api/...` paths. This keeps the Pages domain as the browser-visible origin.
- Run `npm run check`, `npm test`, `npm run worker:dry-run`, and `npm run test:worker-emulator` for local verification. The emulator script uses the demo project ID and does not connect to production. For manual Worker development, run `npm run worker:dev`.
- Since browser API calls are same-origin through Pages, `CORS_ORIGINS` is not required for this proxy setup. The current CSP permits same-origin API requests; no Render host needs to be added to `connect-src`.
- Add the deployed Pages domain under Firebase Authentication -> Settings -> Authorized domains. Keep Firebase Authentication and Firestore configuration unchanged.
- Pages Functions require Git integration or Wrangler deployment; Cloudflare dashboard Direct Upload does not support Pages Functions. Do not put Firebase Admin credentials, admin hashes, or other server secrets in Pages settings or frontend files.

Free Render services may sleep while idle, so the first request can be delayed. Do not deploy Firestore rules or change production Firebase data during hosting setup.

**Alternative - deploy the full Express app on Vercel**
- Set `public/firebase-public-config.js` to the Firebase Web app config before deploying. These browser settings are public identifiers.
- Import this project into Vercel from a Git repository, or run `npx vercel` in the project folder and follow the prompts. The root `index.js` exports the Express app; Vercel serves `public/` assets and routes requests to the app.
- In the Vercel project settings, add the server variables from `.env` that the app needs: `OWNER_EMAIL`, `OWNER_NAME`, `ADMIN_CODE_HASH`, `ADMIN_SESSION_MINUTES`, `RATE_LIMIT_HMAC_KEY`, and `FIREBASE_SERVICE_ACCOUNT_JSON` (the complete service-account JSON). Add optional email settings only if used. Do not commit `.env` or the service-account key. Vercel does not automatically receive your local `.env` file.
- For a same-origin Vercel deployment, leave `CORS_ORIGINS` empty. Add the Vercel domain under Firebase Authentication -> Settings -> Authorized domains.
- Vercel does not deploy Firebase Cloud Functions; deploy those separately with the Firebase CLI if you use scheduled jobs.

---

## Free-tier limits (Firebase Spark plan, approximate - check Firebase pricing for current numbers)
- Authentication: email/password and Google sign-in are free.
- Firestore: ~1 GiB storage, ~50,000 reads and ~20,000 writes per day. The admin dashboard reads up to a few hundred documents per refresh, so avoid refreshing constantly.
- Hosting: ~10 GB storage and ~360 MB/day transfer.
- Email verification and password-reset emails use Firebase's default sender (they may land in Spam).
- Optional Cloud Functions and Cloud Storage are required for scheduled retention and photo/chat uploads; confirm current Firebase billing requirements before enabling them.

## What each login status does
| Status | Result |
|---|---|
| PENDING | "Your account is waiting for Admin Approval." (no member access) |
| REJECTED | "Your registration was not approved. Contact Admin." (signed out) |
| BLOCKED | Access refused and signed out; sessions are revoked when blocked |
| APPROVED + verified email | Can use protected features |

## Database (Firestore) collections
- `users/{uid}` - profile, `status`, `role`, `cityId` (written once by the user; changed only by the server)
- `phones/{mobile}` - one document per mobile number (prevents duplicate numbers)
- `cities/{cityId}` - `name`, `province`, `country`, `enabled`
- `admin_logs/{id}` - who did what, when (readable only by the unlocked Super Admin)
- `website_settings/public` - registration switch, country availability, announcement
- `website_settings/owner` - the bound Super Admin account (server-only)

## Current feature status
- Implemented: approved public posts, item detail pages, category/city/date/text filters, safe WhatsApp links, private ownership clues, private chat, reports, member dashboard, saved-search in-app alerts, heuristic text matching, return confirmations, Admin verification, rewards and certificates.
- Matching is a rules-based text/date/location similarity score, not AI; it can produce false matches and needs human confirmation.
- Photo uploads support image attachments and server-side file-signature checks. Photo search compares coarse colour histograms in the browser; it is experimental and is not object recognition.
- English/Urdu toggle, browser-only coarse photo-colour similarity, nearby radius search using opt-in coarse post coordinates, Firebase Cloud Messaging push alerts, optional SMTP approval and saved-search emails, and Firestore-backed shared API rate limits have been implemented in code. The alerts require the setup below; photo similarity is not AI/object recognition and nearby matching only finds posts that opted to include coarse coordinates. UI translation coverage is still partial.
- Admin dashboards use Firebase aggregate counts and bounded record lists; city distribution is based on up to the latest 500 approved posts, and user/post tables page through the latest 200 fetched records.
- Cloud Functions provide scheduled post expiry, private-data/photo retention, reminder jobs, return reminders and uploaded-file checks. They must be deployed and verified separately; Storage and scheduled Functions may require the Blaze plan.
- Automated tests cover match scoring, return-participant resolution, notification ownership, coarse geolocation, distance calculation, and photo-histogram similarity. Firebase Auth/Firestore/Storage authorization, moderation, push/email delivery and full return flows still need Emulator/integration tests before production deployment.

## Optional Storage and scheduled Functions setup

1. Enable Firestore, Authentication and Cloud Storage in the existing Firebase project.
2. Set `public/firebase-public-config.js` with the real web app config and `storageBucket`. These web app settings are public identifiers, not credentials.
3. Put `server/serviceAccountKey.json` in place or set `FIREBASE_SERVICE_ACCOUNT_JSON`.
4. Create `.env` from `.env.example` for the Express server. Generate a unique `RATE_LIMIT_HMAC_KEY` using the command in `.env.example`; never commit it. The shared limiter uses Firestore and fails closed if this key or Firestore is unavailable. Enable Firestore TTL for `api_rate_limits.expiresAt` when deploying indexes.
5. For browser push, enable Firebase Cloud Messaging, create a Web Push certificate key, and put that public key in `public/firebase-public-config.js`. Allow notification permission in the browser and deploy both service workers. Push device tokens are stored server-side and are never exposed to Firestore clients.
6. For approval and saved-search email, optionally configure private `EMAIL_SMTP_URL`, `EMAIL_FROM`, and `PUBLIC_SITE_URL` in the server `.env`; configure a trusted SMTP sender. Approval messages contain the account approval notice and profile link. Saved-search alerts send only public listing title/city/link to verified member email addresses.
7. For deployed Functions, create `functions/.env.<your-project-id>` containing `POST_RETENTION_DAYS=30` (or `0` for immediate photo/private-data deletion). This file is ignored by Git. Do not assume the server `.env` is automatically available to deployed Functions.
8. Deploy configuration and rules:
   ```powershell
   firebase login
   firebase deploy --only firestore,storage
   ```
9. Install and deploy the scheduled/server-side Functions:
   ```powershell
   cd functions
   npm install
   cd ..
   firebase deploy --only functions
   ```
   Scheduled Functions and Cloud Storage may require the Firebase Blaze billing plan and a Google Cloud billing account. Configure and verify the retention environment variable for the deployed Functions before relying on scheduled deletion.
10. If Firebase Hosting serves the UI while the Express API is on another domain, add that exact API origin to the Hosting CSP `connect-src` and `img-src` directives in `firebase.json`, and set the website origin in the server's `CORS_ORIGINS`. Prefer deploying the server and website on one origin when practical.
11. Test Firestore rules, Storage rules, scheduled jobs and upload-signature rejection in the Firebase Emulator or a non-production project before deploying to production.
12. Start locally:
   ```powershell
   npm start
   ```
   Open `http://localhost:3000/lost-found.html`, `/chat.html` and `/heroes.html`.

The 14-day expiry scheduler, 3-day expiry notice, retention purge, monthly-star reset, unresolved-found reminders and upload validation run from `functions/index.js`. These jobs do not run until Functions are deployed.

## Troubleshooting
- **"Firebase is not configured yet"** -> fill `public/firebase-public-config.js` (Firebase setup step 2).
- **Cities list empty / "Could not load cities"** -> run `firebase deploy --only firestore` and `npm run seed`.
- **"auth/operation-not-allowed"** -> enable the sign-in method in Firebase Authentication.
- **"auth/unauthorized-domain"** -> add your domain in Authentication -> Settings -> Authorized domains.
- **Admin says "Access denied."** -> you must use the exact `OWNER_EMAIL` account, verified, after `npm run setup-admin`, and the correct code. After 5 wrong tries you are locked for 15 minutes.
- **"Service-account key not found"** -> follow Firebase setup step 3 (file name and folder must match).
- **Signup says "mobile number may already be registered"** -> that number is already used by another account.
- **Query needs an index** (browser console link) -> run `firebase deploy --only firestore` again.
- **Changed `.env`** -> restart `npm start`.

## Important reminders
- Never share `.env` or `serviceAccountKey.json`.
- If you ever shared your access code with anyone or in a chat, make a new one with `npm run hash-code`.


## Returned-item visibility and pending-account review

- A post with a matching `returns/{postId}` record in `VERIFIED` status is now excluded from public lists, public detail, public photos, and possible-match results in both Express and Cloudflare Worker APIs. The original `lost_found_posts` record and stored photos are retained for participant history, certificates, rewards, and Admin review.
- Pending users can submit one open approval-review request from their account page. The Admin Safety panel lists requests and supports a single reply; the member can see the Admin response in the same account page. These records are server-written and are not directly writable by clients.
- The Admin Heroes & Rewards panel includes verified-return history. Existing return confirmation, reward, and certificate transaction rules are retained.
- Chat contact-information screening now normalizes Arabic-Indic and Eastern Arabic/Persian digits before checking phone-number patterns.
- Deploy the updated Firestore composite indexes from `firestore.indexes.json` before relying on the new pending-review request queries. No Firebase deployment is performed by this package.
