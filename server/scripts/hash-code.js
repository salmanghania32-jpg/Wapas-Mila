// Run:  npm run hash-code        (or: npm run hash-code -- --pair)
// Prints scrypt hash values for .env / Cloudflare Worker Secrets.
// The raw values are never saved anywhere.
import { hashCode } from "../codeHash.js";

function askHidden(prompt) {
  return new Promise(resolve => {
    process.stdout.write(prompt);
    const stdin = process.stdin;
    let value = "";
    if (stdin.isTTY) stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const onData = ch => {
      for (const c of ch) {
        if (c === "\r" || c === "\n" || c === "\u0004") {
          if (stdin.isTTY) stdin.setRawMode(false);
          stdin.pause(); stdin.removeListener("data", onData);
          process.stdout.write("\n");
          return resolve(value);
        } else if (c === "\u0003") { process.exit(1); }
        else if (c === "\u007f" || c === "\b") { value = value.slice(0, -1); }
        else value += c;
      }
    };
    stdin.on("data", onData);
  });
}

const usePair = process.argv.includes("--pair");
if (usePair) {
  const rawId = await askHidden("Type your ID Card Number (hidden, dashes optional): ");
  const normalizedId = String(rawId || "").replace(/[\s-]+/g, "").trim();
  if (normalizedId.length < 5) { console.log("\nID Card Number is too short."); process.exit(1); }
  const rawIdConfirm = await askHidden("Confirm ID Card Number (hidden): ");
  if (normalizedId !== String(rawIdConfirm || "").replace(/[\s-]+/g, "").trim()) {
    console.log("\nThe two ID Card entries do not match. Try again."); process.exit(1);
  }

  const rawFav = await askHidden("Type your Favourite Thing (hidden): ");
  const normalizedFav = String(rawFav || "").trim().toLowerCase();
  if (normalizedFav.length < 2) { console.log("\nFavourite Thing is too short."); process.exit(1); }
  const rawFavConfirm = await askHidden("Confirm Favourite Thing (hidden): ");
  if (normalizedFav !== String(rawFavConfirm || "").trim().toLowerCase()) {
    console.log("\nThe two Favourite Thing entries do not match. Try again."); process.exit(1);
  }

  console.log("\nCopy these TWO secrets into your .env or Cloudflare Worker Secrets:\n");
  console.log("ADMIN_ID_CARD_HASH=" + hashCode(normalizedId));
  console.log("ADMIN_FAV_THING_HASH=" + hashCode(normalizedFav));
  console.log("\nKeep your private answers safe. They cannot be recovered from the hashes.\n");
} else {
  const a = await askHidden("Type your private admin access code (hidden): ");
  if (a.length < 8) { console.log("\nPlease use at least 8 characters."); process.exit(1); }
  const b = await askHidden("Type it again to confirm (hidden): ");
  if (a !== b) { console.log("\nThe two entries do not match. Try again."); process.exit(1); }

  console.log("\nCopy this ENTIRE line into your .env or Cloudflare Worker Secrets:\n");
  console.log("ADMIN_CODE_HASH=" + hashCode(a));
  console.log("\nTip: To generate ID Card + Favourite Thing hashes instead, run: npm run hash-code -- --pair\n");
}
