# Wapas Mila — frontend redesign (public/ folder only)

Drop-in replacement for your `public/` folder. NOT deployed anywhere. Server, Worker and Firebase rules were not part of the upload and are untouched.

## Deploy to your existing Cloudflare Worker (after you have reviewed it locally)
1. Work on a COPY of your project. Keep your original as backup.
2. Replace the contents of your project's `public/` folder with the `public/` folder from this ZIP.
3. Run your normal local command (for example `npm start` or `wrangler dev`) and open /, /about.html, /login.html, /signup.html, /lost-found.html.
4. Check your wrangler config to see how static files are served (an `[assets]` directory or a static-assets binding). It must still point at `public/`. I have not seen that file.
5. Deploy only when satisfied, with the same command you use today (usually `npx wrangler deploy`).
6. After deploying, hard-refresh once. `sw.js` cache name was bumped to `wapas-mila-v16` so returning visitors get the new files.

## v14 changes (auth pages, header, admin)
- FIXED: login/signup photo overlapping the form (`page-wrap` was overriding the `auth-layout` grid). Photo panel is hidden on phones so the form comes first.
- Header corner now always shows Install App, Login and Sign up (Logout when signed in), also on phones (site.js). Install App opens a clear step-by-step dialog when the browser has no one-tap install (pwa.js).
- Admin signs in from the normal login page and is sent to admin.html (access-code step stays). `admin.html` still has its own sign-in as a fallback.
- style.css?v=14, service worker cache `wapas-mila-v17`.
