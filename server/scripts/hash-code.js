// Run:  npm run hash-code
// Asks for your private admin access code (typing is hidden) and prints the hash line for .env.
// The code itself is never saved anywhere.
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

const a = await askHidden("Type your private admin access code (hidden): ");
if (a.length < 8) { console.log("\nPlease use at least 8 characters."); process.exit(1); }
const b = await askHidden("Type it again to confirm (hidden): ");
if (a !== b) { console.log("\nThe two entries do not match. Try again."); process.exit(1); }

console.log("\nCopy this ENTIRE line into your .env file (replace the empty ADMIN_CODE_HASH= line):\n");
console.log("ADMIN_CODE_HASH=" + hashCode(a));
console.log("\nKeep your access code in a safe place. It cannot be recovered from the hash.\n");
