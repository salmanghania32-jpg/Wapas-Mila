const ALLOWED_NEXT_PAGES = /^(lost-found|workspace|pending|heroes|post|chat|profile|certificate|community|shop-manager|shops|partners|earn|bazaar-guide|about|contact)\.html$/;

export function safeNextTarget(raw, origin = "https://wapasmila.store") {
  if (!raw) return "";
  try {
    const u = new URL(String(raw), origin);
    if (u.origin !== origin) return "";
    const p = u.pathname.replace(/^\/+/, "");
    if (ALLOWED_NEXT_PAGES.test(p)) {
      return p + u.search + u.hash;
    }
  } catch { /* ignore invalid urls */ }
  return "";
}

export function resolveAuthPortal(nextRaw = "", portalParam = "", origin = "https://wapasmila.store") {
  const explicit = String(portalParam || "").trim().toLowerCase();
  if (explicit === "shop" || explicit === "seller" || explicit === "myshop") return "shop";
  if (explicit === "bazaar" || explicit === "shopping" || explicit === "shops") return "bazaar";
  if (explicit === "earn" || explicit === "earning" || explicit === "partner" || explicit === "partners" || explicit === "reseller") return "earn";
  if (explicit === "lostfound" || explicit === "lost-found" || explicit === "lf" || explicit === "workspace") return "lostfound";

  const safe = safeNextTarget(nextRaw, origin);
  const page = safe.split(/[?#]/)[0].toLowerCase();
  if (page === "shop-manager.html") return "shop";
  if (page === "shops.html") return "bazaar";
  if (page === "partners.html" || page === "earn.html" || page === "bazaar-guide.html") return "earn";
  return "lostfound";
}

export function isCommercePortal(portal) {
  return portal === "shop" || portal === "bazaar" || portal === "earn";
}

export function buildAuthPageHref(authPage, nextRaw = "", portalParam = "", origin = "https://wapasmila.store") {
  const file = authPage === "signup" ? "signup.html" : "login.html";
  const safe = safeNextTarget(nextRaw, origin);
  const portal = resolveAuthPortal(safe, portalParam, origin);
  const params = new URLSearchParams();
  if (safe) params.set("next", safe);
  if (portal !== "lostfound") params.set("portal", portal);
  const qs = params.toString();
  return qs ? `${file}?${qs}` : file;
}

export function resolvePostAuthRedirect({
  nextTarget = "",
  status = "",
  emailVerified = false,
  fromSignup = false,
  wantWelcome = false,
  origin = "https://wapasmila.store"
} = {}) {
  const safe = safeNextTarget(nextTarget, origin);
  const portal = resolveAuthPortal(safe, "", origin);
  const upperStatus = String(status || "").trim().toUpperCase();

  if (upperStatus === "BLOCKED" || upperStatus === "REJECTED") {
    return "";
  }

  // Keep Shopping / My Shop / Earning completely separate from Lost & Found pages.
  // Backend guards still enforce shop approval and account restrictions.
  if (isCommercePortal(portal) && safe) {
    return safe;
  }

  const isCommunity = safe === "community.html" || safe.startsWith("community.html?");
  if (upperStatus === "PENDING") {
    return isCommunity ? safe : "pending.html";
  }

  if (upperStatus === "APPROVED" && emailVerified) {
    return safe || (fromSignup || wantWelcome ? "workspace.html?welcome=1" : "workspace.html");
  }

  if (isCommunity) return safe;
  return "verify-email.html";
}

export function getAuthPortalConfig(portal = "lostfound", nextTarget = "", origin = "https://wapasmila.store") {
  const safe = safeNextTarget(nextTarget, origin);

  if (portal === "shop") {
    const backHref = safe || "shop-manager.html";
    return {
      portal: "shop",
      isCommerce: true,
      brandSub: "My Shop",
      backHref,
      backLabel: "← Back to My Shop",
      navLinks: [
        { href: "shops.html", label: "Bazaar" },
        { href: "shop-manager.html", label: "My Shop" },
        { href: "partners.html", label: "Earning" },
        { href: "bazaar-guide.html", label: "Kamao Guide" },
        { href: "index.html?welcome=1", label: "Portal Badlo" }
      ],
      footerTitle: "My Shop & Bazaar",
      footerDesc: "Rs. 0 commission online dukaan. Apna rate khud badlo, deals lagao aur seedha WhatsApp par orders wasool karo.",
      footerCol1Title: "Bazaar Portal",
      footerCol1Links: [
        { href: "shops.html", label: "Local Bazaar" },
        { href: "shop-manager.html", label: "My Shop" },
        { href: "partners.html", label: "Earning Hub" },
        { href: "bazaar-guide.html", label: "Kamao Guide" }
      ],
      footerCol2Title: "Seller Account",
      footerCol2Links: [
        { href: buildAuthPageHref("login", backHref, "shop", origin), label: "Seller Log In" },
        { href: buildAuthPageHref("signup", backHref, "shop", origin), label: "Create Free Shop Account" },
        { href: "index.html?welcome=1", label: "Switch Portal" }
      ],
      footerTagline: "Sirf 1 minute mein dukaan — Rs. 0 commission, direct WhatsApp orders.",
      showcaseKicker: "My Shop · Seller Portal",
      showcaseTitle: "Sirf 1 Minute Me Apni Dukaan Banao",
      showcaseSub: "Bilkul muft online store — koi commission nahi. Direct WhatsApp orders aur mukammal rate control.",
      showcasePoints: [
        "Orders seedha aap ke WhatsApp par",
        "Product, rate aur stock khud manage karein",
        "Aaj Ki Deal lagayein aur zyada customers payein",
        "Admin approval ke baad dukaan live hoti hai"
      ],
      login: {
        documentTitle: "Seller Login — My Shop | Wapas Mila",
        asideEyebrow: "Wapas Mila · My Shop",
        asideHeadingHtml: "Apni dukaan<br><em>online chalao.</em>",
        asideDesc: "Apna seller account login karein aur seedha apna My Shop Dashboard kholein.",
        asideFoot: "Free Seller Account · Rs. 0 Commission · Direct Shop Dashboard",
        kicker: "MY SHOP · SELLER ACCESS",
        title: "Apni Dukaan Login Karein",
        sub: "Products, rates, deals aur WhatsApp orders manage karne ke liye login karein.",
        steps: ["Sign In", "My Shop", "Orders & Deals"],
        submitText: "Log in to My Shop",
        switchPrefix: "Dukaan abhi nahi bani?",
        switchLabel: "Muft Account Banao →"
      },
      signup: {
        documentTitle: "Create Seller Account — My Shop | Wapas Mila",
        asideEyebrow: "Sirf 1 Minute · Rs. 0 Commission",
        asideHeadingHtml: "Apna karobar<br><em>aage barhao.</em>",
        asideDesc: "Ek free seller account banayein aur seedha apni dukaan setup karein. Products, deals aur orders sab ek jagah.",
        asideFoot: "Free Account → Dukaan Banao → Admin Approval ke baad Live",
        kicker: "ASAAN SELLER ACCOUNT · 4 CHEEZEIN",
        title: "Dukaan Ke Liye Account Banao",
        sub: "Sirf Naam, Number, Gmail aur Password — bas account ban gaya! Photo ya shehar ki zaroorat nahi.",
        steps: ["4 Fields", "Account Ready", "Dukaan Banao"],
        submitText: "Account Banao & Dukaan Kholo",
        switchPrefix: "Pehle se account hai?",
        switchLabel: "Seller Log in"
      }
    };
  }

  if (portal === "bazaar") {
    const backHref = safe || "shops.html";
    return {
      portal: "bazaar",
      isCommerce: true,
      brandSub: "Bazaar",
      backHref,
      backLabel: "← Back to Bazaar",
      navLinks: [
        { href: "shops.html", label: "Bazaar" },
        { href: "shops.html?open=orders", label: "Mere Order" },
        { href: "shop-manager.html", label: "My Shop" },
        { href: "partners.html", label: "Earning" },
        { href: "index.html?welcome=1", label: "Portal Badlo" }
      ],
      footerTitle: "Wapas Mila Bazaar",
      footerDesc: "Apne shehar ki verified dukaanon se be-fikr kharidari aur Cash on Delivery orders.",
      footerCol1Title: "Shopping",
      footerCol1Links: [
        { href: "shops.html", label: "All Shops" },
        { href: "shops.html#deals", label: "Aaj Ki Deals" },
        { href: "shops.html?open=orders", label: "Mere Order" },
        { href: "shop-manager.html", label: "Apni Dukaan Banao" }
      ],
      footerCol2Title: "Customer Account",
      footerCol2Links: [
        { href: buildAuthPageHref("login", backHref, "bazaar", origin), label: "Log In" },
        { href: buildAuthPageHref("signup", backHref, "bazaar", origin), label: "Create Free Account" },
        { href: "index.html?welcome=1", label: "Switch Portal" }
      ],
      footerTagline: "Verified local shops · Cash on Delivery · Direct order tracking.",
      showcaseKicker: "Wapas Mila · Local Bazaar",
      showcaseTitle: "Verified Local Shops Se Asaan Kharidari",
      showcaseSub: "Apne shehar ki dukaanon se products dekho, order karo aur ghar baithe delivery pao.",
      showcasePoints: [
        "Verified dukaanon ki fresh deals aur rates",
        "Asaan Cash on Delivery checkout",
        "Apne tamam orders ek hi jagah track karein",
        "Direct WhatsApp shop contact"
      ],
      login: {
        documentTitle: "Customer Login — Bazaar | Wapas Mila",
        asideEyebrow: "Wapas Mila · Bazaar",
        asideHeadingHtml: "Asaan aur mehfooz<br><em>kharidari.</em>",
        asideDesc: "Apne Bazaar account mein login karein, orders track karein aur verified local shops se kharidari karein.",
        asideFoot: "Cash on Delivery · Verified Shops · Easy Order Tracking",
        kicker: "BAZAAR · CUSTOMER ACCESS",
        title: "Bazaar Login Karein",
        sub: "Orders lagane aur track karne ke liye apne account mein sign in karein.",
        steps: ["Sign In", "Order Karein", "COD Delivery"],
        submitText: "Log in to Bazaar",
        switchPrefix: "Naye customer hain?",
        switchLabel: "Muft Account Banao →"
      },
      signup: {
        documentTitle: "Create Account — Bazaar | Wapas Mila",
        asideEyebrow: "Wapas Mila · Local Bazaar",
        asideHeadingHtml: "Apne shehar ka<br><em>bazaar ghar baithe.</em>",
        asideDesc: "Free account banayein aur verified local shops se direct orders aur daily deals ka faida uthayein.",
        asideFoot: "Free Account → Shop & Order → Ghar Baithe Delivery",
        kicker: "ASAAN SHOPPING ACCOUNT · 4 CHEEZEIN",
        title: "Shopping Account Banao",
        sub: "Sirf Naam, Number, Gmail aur Password — bas account ban gaya! Seedha order karein.",
        steps: ["4 Fields", "Account Ready", "Order Karein"],
        submitText: "Account Banao & Bazaar Kholo",
        switchPrefix: "Pehle se account hai?",
        switchLabel: "Log in"
      }
    };
  }

  if (portal === "earn") {
    const backHref = safe || "partners.html";
    return {
      portal: "earn",
      isCommerce: true,
      brandSub: "Earning",
      backHref,
      backLabel: "← Back to Earning",
      navLinks: [
        { href: "shops.html", label: "Bazaar" },
        { href: "partners.html", label: "Earning" },
        { href: "bazaar-guide.html", label: "Kamao Guide" },
        { href: "shop-manager.html", label: "My Shop" },
        { href: "index.html?welcome=1", label: "Portal Badlo" }
      ],
      footerTitle: "Ghar Baithe Kamao",
      footerDesc: "Bina investment ke Reseller ya Partner ban kar halal aur pakki kamai shuru karein.",
      footerCol1Title: "Earning Hub",
      footerCol1Links: [
        { href: "partners.html", label: "Reseller & Partner" },
        { href: "bazaar-guide.html", label: "Kamao Guide" },
        { href: "shops.html", label: "Local Bazaar" },
        { href: "shop-manager.html", label: "My Shop" }
      ],
      footerCol2Title: "Member Access",
      footerCol2Links: [
        { href: buildAuthPageHref("login", backHref, "earn", origin), label: "Log In" },
        { href: buildAuthPageHref("signup", backHref, "earn", origin), label: "Create Free Account" },
        { href: "index.html?welcome=1", label: "Switch Portal" }
      ],
      footerTagline: "Zero investment · Verified payouts · Dedicated Reseller & Partner Hub.",
      showcaseKicker: "Wapas Mila · Earning Hub",
      showcaseTitle: "Ghar Baithe Halal Aur Pakki Kamai",
      showcaseSub: "Reseller ban kar products bechein ya Partner ban kar dukaanen jorein aur apna commission kamayein.",
      showcasePoints: [
        "Zero investment — free Reseller & Partner apply",
        "Unique referral link aur code track karein",
        "Delivered orders par clear commission payout",
        "Bazaar ke andar hi alag Earning Dashboard"
      ],
      login: {
        documentTitle: "Earning Login — Reseller & Partner | Wapas Mila",
        asideEyebrow: "Wapas Mila · Earning",
        asideHeadingHtml: "Apni kamai ka<br><em>dashboard kholo.</em>",
        asideDesc: "Reseller ya Partner account mein login karein aur apne orders, referrals aur payouts dekhein.",
        asideFoot: "Reseller & Partner Hub · Verified Payouts",
        kicker: "EARNING · MEMBER ACCESS",
        title: "Earning Portal Login",
        sub: "Reseller ya Partner dashboard aur apply form kholne ke liye sign in karein.",
        steps: ["Sign In", "Apply / Track", "Commission Payout"],
        submitText: "Log in to Earning",
        switchPrefix: "Pehli baar aaye hain?",
        switchLabel: "Muft Account Banao →"
      },
      signup: {
        documentTitle: "Create Earning Account — Reseller & Partner | Wapas Mila",
        asideEyebrow: "Ghar Baithe Kamao",
        asideHeadingHtml: "Bina investment<br><em>kamai shuru karein.</em>",
        asideDesc: "Free account banayein aur seedha Reseller ya Partner ke liye apply karein.",
        asideFoot: "Free Account → Apply Karein → Kamai Shuru",
        kicker: "ASAAN EARNING ACCOUNT · 4 CHEEZEIN",
        title: "Kamai Ke Liye Account Banao",
        sub: "Sirf Naam, Number, Gmail aur Password — bas account ban gaya! Seedha Earning hub khulega.",
        steps: ["4 Fields", "Account Ready", "Kamai Shuru"],
        submitText: "Account Banao & Earning Kholo",
        switchPrefix: "Pehle se account hai?",
        switchLabel: "Log in"
      }
    };
  }

  // Default: strictly Lost & Found portal (zero Shopping / My Shop / Earning mixing)
  const backHref = safe || "lost-found.html";
  return {
    portal: "lostfound",
    isCommerce: false,
    brandSub: "Lost & Found",
    backHref: "lost-found.html",
    backLabel: "← Back to Lost & Found",
    navLinks: [
      { href: "lost-found.html", label: "Lost & Found" },
      { href: "heroes.html", label: "Hero Wall" },
      { href: "community.html", label: "Community" },
      { href: "about.html", label: "About" },
      { href: "contact.html", label: "Contact" },
      { href: "index.html?welcome=1", label: "Portal Badlo" }
    ],
    footerTitle: "Lost & Found — Wapas Mila",
    footerDesc: "A trusted community that helps people recover lost belongings and recognizes honest helpers.",
    footerCol1Title: "Lost & Found",
    footerCol1Links: [
      { href: "lost-found.html", label: "Lost & Found" },
      { href: "heroes.html", label: "Hero Wall" },
      { href: "community.html", label: "Community Feedback" },
      { href: "about.html", label: "About Wapas Mila" }
    ],
    footerCol2Title: "Member Workspace",
    footerCol2Links: [
      { href: buildAuthPageHref("login", backHref, "lostfound", origin), label: "Log in" },
      { href: buildAuthPageHref("signup", backHref, "lostfound", origin), label: "Create an account" },
      { href: "workspace.html", label: "User Workspace" },
      { href: "chat.html", label: "Private chat" }
    ],
    footerTagline: "Jo kho jaye safar mein, usey raah dikhayein — har amanat ghar laute, har chehra muskuraye.",
    showcaseKicker: "",
    showcaseTitle: "",
    showcaseSub: "",
    showcasePoints: [],
    login: {
      documentTitle: "Login — Lost & Found | Wapas Mila",
      asideEyebrow: "Lost & Found Community",
      asideHeadingHtml: "Good to have<br><em>you with us.</em>",
      asideDesc: "Sign in to report lost belongings, return found items, message verified members safely, and open your User Workspace.",
      asideFoot: "100% Free · Verified Lost & Found Community",
      kicker: "LOST & FOUND ACCESS",
      title: "Welcome back",
      sub: "Sign in to post lost or found reports, chat safely, and track return updates.",
      steps: ["Sign In", "User Workspace", "Posts & Chat"],
      submitText: "Log in",
      switchPrefix: "New to Lost & Found?",
      switchLabel: "Create an account"
    },
    signup: {
      documentTitle: "Create Account — Lost & Found | Wapas Mila",
      asideEyebrow: "Join the community",
      asideHeadingHtml: "Make a little<br><em>good happen.</em>",
      asideDesc: "Create your account to report lost items, share found belongings and help someone find their way home.",
      asideFoot: "Fast signup → Pending approval → Automatic shift to User Workspace.",
      kicker: "GET STARTED",
      title: "Create your account",
      sub: "Join Wapas Mila Lost & Found in under a minute. After signup, you will go straight to your Pending page until approved by Admin.",
      steps: ["Create Profile", "Pending Page", "User Workspace"],
      submitText: "Create account",
      switchPrefix: "Already have an account?",
      switchLabel: "Log in"
    }
  };
}
