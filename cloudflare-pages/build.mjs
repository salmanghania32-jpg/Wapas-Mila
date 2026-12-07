import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const outputDirectory = path.resolve(scriptDirectory, "dist");
const publicDirectory = path.resolve(scriptDirectory, "..", "public");

rmSync(outputDirectory, { recursive: true, force: true });
mkdirSync(outputDirectory, { recursive: true });
cpSync(publicDirectory, outputDirectory, { recursive: true });
writeFileSync(
  path.join(outputDirectory, "_routes.json"),
  JSON.stringify({ version: 1, include: ["/api", "/api/*"], exclude: [] }, null, 2) + "\n"
);
