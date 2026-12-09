import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { test } from "node:test";

async function loadFetchHandler() {
  const source = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");
  let fetchHandler;
  vm.runInNewContext(source, {
    URL,
    self: {
      addEventListener(type, handler) {
        if (type === "fetch") fetchHandler = handler;
      }
    }
  });
  return fetchHandler;
}

test("service worker leaves Google auth scripts and Firebase APIs to the browser", async () => {
  const fetchHandler = await loadFetchHandler();
  for (const url of [
    "https://apis.google.com/js/api.js",
    "https://accounts.google.com/o/oauth2/auth",
    "https://identitytoolkit.googleapis.com/v1/accounts:createAuthUri",
    "https://wapas-mila-api.salmanghania32.workers.dev/api/health"
  ]) {
    let intercepted = false;
    fetchHandler({
      request: { method: "GET", url },
      respondWith() { intercepted = true; }
    });
    assert.equal(intercepted, false, `Service worker must not intercept ${new URL(url).hostname}${new URL(url).pathname}`);
  }
});
