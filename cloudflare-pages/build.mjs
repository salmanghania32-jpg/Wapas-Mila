import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.dirname(fileURLToPath(import.meta.url));
const outputDirectory = path.join(projectRoot, "dist");
const publicDirectory = path.resolve(projectRoot, "..", "public");

mkdirSync(outputDirectory, { recursive: true });
cpSync(publicDirectory, outputDirectory, { recursive: true });
writeFileSync(
  path.join(outputDirectory, "_routes.json"),
  JSON.stringify({ version: 1, include: ["/api", "/api/*"], exclude: [] }, null, 2) + "\n"
);
