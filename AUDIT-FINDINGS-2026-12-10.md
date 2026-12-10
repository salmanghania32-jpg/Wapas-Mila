# Wapas Mila Code Audit — 2026-12-10

## Scope and safety

The repository was audited from the `audit-auth-security-fixes` branch at commit `a93f001b6eef1e882dd9a34ffa79733602b1fe71`. Existing Firebase data was not accessed, migrated, deleted, or modified. No production deployment or secret change was performed.

## Architecture

- Browser frontend: `public/`
- Express API and local server: `server/index.js`
- Cloudflare Worker API: `cloudflare-workers/`
- Static Pages build: `cloudflare-pages/`
- Firebase rules: `firestore.rules`, `storage.rules`
- Firebase scheduled functions: `functions/index.js`
- Tests: `tests/`

## Confirmed security and correctness findings

### Confirmed variable-shadowing bug

`public/admin.js` defines `loadAdminHeroes()` and declares `const h = d.data();`. This shadows the DOM helper `h(...)`, so the subsequent `h("tr", ...)` call throws `TypeError: h is not a function`. The local hero variable must be renamed, for example `const hero = d.data()`.

### Normal users must not receive browser-admin access

`public/app.js` currently contains an `isAdminAccount()` fallback that trusts `profile.role` and, in an earlier/current navigation path, can associate role-like profile fields with Admin UI. The browser must not decide admin access. Admin routing must rely only on a verified Firebase ID-token claim that includes `superAdmin === true`, `unlockUntil` as a future timestamp, and a server-side owner check.

The Admin API already has server-side owner and claim checks in Express and Worker implementations. `public/app.js` navigation and login redirects must be aligned with those checks and must not use `profile.role` or password/provider fallback as an admin decision.

### Positive areas already present

- Member status is forced to `PENDING` in signup/profile Firestore rules.
- Member feature APIs verify Firebase tokens and approved/verified profiles.
- Admin unlocks are server-side and use a private access-code hash plus owner binding.
- Worker and Express implementations include returned-item privacy, private chat participant checks, warning restrictions, duplicate email delivery claims, and transaction-based reward verification.
- Cloudflare public routes include a `returnedAt` guard and repository reconciliation support.
- Existing tests cover many route and business-rule scenarios, including duplicate rewards and returned-item privacy.

## Items not safely executable from this session

The available repository tools provide read/write access to GitHub, but do not provide a local shell or a Firebase emulator runtime. Therefore this session could not honestly run:

- `npm run check`
- `npm test`
- `npm run worker:dry-run`
- Firebase Emulator tests
- Live Firebase Auth/Firestore/Storage tests
- Cloudflare deployment

No test pass or deployment result is represented as executed in this session.

## Required production configuration not to change without authorization

- Firebase project identifiers and web configuration
- Firebase authorized domains and sign-in providers
- Admin owner identity and access-code hash
- Service-account credentials
- Cloudflare environment variables and secrets
- SMTP or e-mail provider configuration
- Production Firestore and Storage data

## Non-destructive next implementation work

1. Rename the hero variable in `public/admin.js` to remove the confirmed DOM-helper shadowing bug.
2. Remove every browser-side role/profile fallback that grants or suggests Admin access in `public/app.js` and navigation code.
3. Use only active, verified `superAdmin` claims for Admin UI state; leave final authorization to the server.
4. Fix Cloudflare public post routes if public browsing is intended without approved-member authentication.
5. Run the complete test suite in a repository checkout with Node 22 and configured emulator tools.
6. Review and deploy rules only to a non-production emulator/project first.

## Data protection

No migration or destructive operation is proposed. Existing users, chats, returned-item records, rewards, and certificates must remain unchanged. A reconciliation operation for legacy verified returns is already implemented as a non-destructive server route and should be reviewed before any operator runs it.
