export const PUBLIC_SITE_URL = "https://wapasmila.store";

function cleanText(value, maxLen = 120) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

export function buildPostShareData(post = {}) {
  const rawType = String(post.postType || "LOST").toUpperCase();
  const postType = rawType === "FOUND" ? "FOUND" : rawType === "STOLEN" ? "STOLEN" : "LOST";
  const isLive = post.status === "APPROVED" && Boolean(post.id);
  const postUrl = isLive
    ? `${PUBLIC_SITE_URL}/post.html?id=${encodeURIComponent(post.id)}`
    : `${PUBLIC_SITE_URL}/`;

  const fallbackTitle = postType === "FOUND" ? "Found Item" : postType === "STOLEN" ? "Stolen Item Alert" : "Lost Item";
  const title = cleanText(post.title, 100) || fallbackTitle;
  const category = cleanText(post.category, 40);
  const city = cleanText(post.cityName, 50);
  const area = cleanText(post.approximateLocation, 70);
  const place = [area, city].filter(Boolean).join(", ");

  const header = postType === "FOUND"
    ? `✅ FOUND on Wapas Mila: ${title}`
    : postType === "STOLEN"
      ? `🚨 STOLEN / THEFT ALERT on Wapas Mila: ${title}`
      : `🔍 LOST on Wapas Mila: ${title}`;

  const lines = [header];
  if (place) lines.push(`📍 Area: ${place}`);
  if (category) lines.push(`📂 Category: ${category}`);
  lines.push("");
  if (isLive) {
    lines.push(postType === "STOLEN"
      ? "Please help spot & recover this stolen item! View details or report a sighting privately on Wapas Mila:"
      : "Help reunite it safely! View details or message privately on Wapas Mila:");
    lines.push(postUrl);
  } else {
    lines.push("I just posted this on Wapas Mila (free & verified community for lost, found, stolen items, animals & machinery):");
  }
  lines.push("");
  lines.push(`Post anything free (lost, found, stolen, animals, vehicles, machinery) at: ${PUBLIC_SITE_URL}`);

  const message = lines.join("\n");
  const whatsappUrl = `https://wa.me/?text=${encodeURIComponent(message)}`;
  const facebookUrl = `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(postUrl)}&quote=${encodeURIComponent(message)}`;

  return {
    postType,
    isLive,
    postUrl,
    message,
    whatsappUrl,
    facebookUrl
  };
}

export async function copyShareText(text) {
  const value = String(text || "");
  if (!value) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch { /* fall back to textarea copy */ }
  try {
    const area = document.createElement("textarea");
    area.value = value;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.left = "-9999px";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return Boolean(ok);
  } catch {
    return false;
  }
}

function makeSvg(pathD, viewBox = "0 0 24 24", fill = true) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", viewBox);
  svg.setAttribute("width", "18");
  svg.setAttribute("height", "18");
  svg.setAttribute("aria-hidden", "true");
  if (fill) {
    svg.setAttribute("fill", "currentColor");
  } else {
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
  }
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", pathD);
  svg.appendChild(path);
  return svg;
}

const WA_ICON_PATH = "M12.04 2a9.9 9.9 0 0 0-8.48 15.05L2 22l5.12-1.52A9.92 9.92 0 1 0 12.04 2Zm5.8 14.08c-.25.7-1.44 1.34-2 1.42-.51.07-1.15.1-1.86-.12-.43-.14-.98-.32-1.69-.63-2.98-1.29-4.92-4.3-5.07-4.5-.15-.2-1.21-1.61-1.21-3.07 0-1.46.76-2.18 1.03-2.48.27-.3.59-.37.79-.37h.57c.18 0 .43-.07.67.51.25.6.84 2.06.92 2.21.07.15.12.33.02.53-.1.2-.15.33-.3.5-.15.17-.31.38-.45.51-.15.15-.3.31-.13.6.17.3.76 1.25 1.63 2.02 1.12 1 2.06 1.31 2.36 1.46.3.15.47.13.64-.07.17-.2.74-.86.94-1.16.2-.3.4-.25.67-.15.27.1 1.72.81 2.02.96.3.15.49.22.56.34.07.12.07.7-.18 1.4Z";
const FB_ICON_PATH = "M14 13.5h2.5l1-4H14v-2c0-1.03 0-2 2-2h1.5V2.14c-.326-.043-1.557-.14-2.857-.14C11.928 2 10 3.657 10 6.7v2.8H7v4h3V22h4v-8.5Z";
const COPY_ICON_PATH = "M8 4v12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7.242a2 2 0 0 0-.602-1.43L16.083 2.57A2 2 0 0 0 14.685 2H10a2 2 0 0 0-2 2Zm8 14v2a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h2";

export function createShareBar(post, { compact = false, onCopy } = {}) {
  const data = buildPostShareData(post);
  const bar = document.createElement("div");
  bar.className = `wm-share-bar${compact ? " compact" : ""}`;

  const wa = document.createElement("a");
  wa.className = "wm-share-btn wa";
  wa.href = data.whatsappUrl;
  wa.target = "_blank";
  wa.rel = "noopener noreferrer";
  wa.setAttribute("aria-label", "Share on WhatsApp with Wapas Mila link");
  wa.append(makeSvg(WA_ICON_PATH), document.createTextNode(compact ? "WhatsApp" : "Share on WhatsApp"));

  const fb = document.createElement("a");
  fb.className = "wm-share-btn fb";
  fb.href = data.facebookUrl;
  fb.target = "_blank";
  fb.rel = "noopener noreferrer";
  fb.setAttribute("aria-label", "Share on Facebook with Wapas Mila link");
  fb.append(makeSvg(FB_ICON_PATH), document.createTextNode(compact ? "Facebook" : "Share on Facebook"));

  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "wm-share-btn copy";
  copy.setAttribute("aria-label", "Copy ready-made message and link");
  const copyLabel = document.createTextNode(compact ? "Copy Link" : "Copy Message & Link");
  copy.append(makeSvg(COPY_ICON_PATH, "0 0 24 24", false), copyLabel);
  copy.addEventListener("click", async () => {
    const ok = await copyShareText(data.message);
    if (ok) {
      copyLabel.textContent = "Copied!";
      copy.classList.add("copied");
      setTimeout(() => {
        copyLabel.textContent = compact ? "Copy Link" : "Copy Message & Link";
        copy.classList.remove("copied");
      }, 2200);
    }
    if (typeof onCopy === "function") onCopy(ok, data);
  });

  bar.append(wa, fb, copy);
  return bar;
}
