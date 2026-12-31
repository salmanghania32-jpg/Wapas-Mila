import test from "node:test";
import assert from "node:assert/strict";
import {
  safeNextTarget,
  resolveAuthPortal,
  isCommercePortal,
  buildAuthPageHref,
  resolvePostAuthRedirect,
  getAuthPortalConfig
} from "../public/auth-portal-logic.js";

test("safeNextTarget permits both commerce and lost-found internal pages and blocks external URLs", () => {
  assert.equal(safeNextTarget("shop-manager.html"), "shop-manager.html");
  assert.equal(safeNextTarget("shops.html?shop=s1#deals"), "shops.html?shop=s1#deals");
  assert.equal(safeNextTarget("partners.html#partner"), "partners.html#partner");
  assert.equal(safeNextTarget("earn.html"), "earn.html");
  assert.equal(safeNextTarget("workspace.html#posts"), "workspace.html#posts");
  assert.equal(safeNextTarget("https://evil.example/shop-manager.html"), "");
  assert.equal(safeNextTarget("javascript:alert(1)"), "");
});

test("resolveAuthPortal cleanly separates shop, bazaar, earn, and lostfound portals", () => {
  assert.equal(resolveAuthPortal("shop-manager.html"), "shop");
  assert.equal(resolveAuthPortal("shops.html?shop=1"), "bazaar");
  assert.equal(resolveAuthPortal("partners.html#reseller"), "earn");
  assert.equal(resolveAuthPortal("earn.html"), "earn");
  assert.equal(resolveAuthPortal("bazaar-guide.html"), "earn");
  assert.equal(resolveAuthPortal("", "shop"), "shop");
  assert.equal(resolveAuthPortal("lost-found.html"), "lostfound");
  assert.equal(resolveAuthPortal("workspace.html"), "lostfound");
  assert.equal(resolveAuthPortal(""), "lostfound");
  assert.equal(isCommercePortal("shop"), true);
  assert.equal(isCommercePortal("bazaar"), true);
  assert.equal(isCommercePortal("earn"), true);
  assert.equal(isCommercePortal("lostfound"), false);
});

test("resolvePostAuthRedirect never hijacks commerce logins/signups into Lost & Found pages", () => {
  assert.equal(
    resolvePostAuthRedirect({ nextTarget: "shop-manager.html", status: "PENDING", emailVerified: false, fromSignup: true }),
    "shop-manager.html"
  );
  assert.equal(
    resolvePostAuthRedirect({ nextTarget: "shops.html?shop=abc", status: "APPROVED", emailVerified: true }),
    "shops.html?shop=abc"
  );
  assert.equal(
    resolvePostAuthRedirect({ nextTarget: "partners.html#partner", status: "PENDING", emailVerified: false }),
    "partners.html#partner"
  );
  assert.equal(
    resolvePostAuthRedirect({ nextTarget: "shop-manager.html", status: "BLOCKED", emailVerified: true }),
    ""
  );
  // Lost & Found keeps pending / verify / workspace flow intact
  assert.equal(
    resolvePostAuthRedirect({ nextTarget: "workspace.html", status: "PENDING", emailVerified: true }),
    "pending.html"
  );
  assert.equal(
    resolvePostAuthRedirect({ nextTarget: "workspace.html", status: "APPROVED", emailVerified: false }),
    "verify-email.html"
  );
  assert.equal(
    resolvePostAuthRedirect({ nextTarget: "workspace.html#posts", status: "APPROVED", emailVerified: true }),
    "workspace.html#posts"
  );
});

test("getAuthPortalConfig and buildAuthPageHref keep navigation and copy strictly isolated", () => {
  const shopCfg = getAuthPortalConfig("shop", "shop-manager.html");
  assert.equal(shopCfg.isCommerce, true);
  assert.ok(shopCfg.navLinks.every(l => !/lost\s*&\s*found|hero/i.test(l.label)));
  assert.doesNotMatch(shopCfg.signup.asideDesc, /lost|found/i);
  assert.equal(buildAuthPageHref("signup", "shop-manager.html", "shop"), "signup.html?next=shop-manager.html&portal=shop");

  const lfCfg = getAuthPortalConfig("lostfound", "workspace.html");
  assert.equal(lfCfg.isCommerce, false);
  assert.ok(lfCfg.navLinks.every(l => !/bazaar|my shop|earning/i.test(l.label)));
  assert.equal(buildAuthPageHref("login", "workspace.html"), "login.html?next=workspace.html");
});
