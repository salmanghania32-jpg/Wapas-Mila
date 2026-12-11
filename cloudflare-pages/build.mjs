import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const outputDirectory = path.resolve(scriptDirectory, "dist");
const publicDirectory = path.resolve(scriptDirectory, "..", "public");
const generatedImagesDirectory = path.resolve(scriptDirectory, "..", "src", "assets", "images");
const privateAdminSource = path.resolve(scriptDirectory, "..", "server", "private-admin.html");

copyFileSync(privateAdminSource, path.join(publicDirectory, "wm-ops-7x9k.html"));
rmSync(outputDirectory, { recursive: true, force: true });
mkdirSync(outputDirectory, { recursive: true });
cpSync(publicDirectory, outputDirectory, { recursive: true });
if (existsSync(generatedImagesDirectory)) {
  const destImages = path.join(outputDirectory, "src", "assets", "images");
  mkdirSync(destImages, { recursive: true });
  cpSync(generatedImagesDirectory, destImages, { recursive: true });
}
copyFileSync(privateAdminSource, path.join(outputDirectory, "wm-ops-7x9k.html"));
writeFileSync(
  path.join(outputDirectory, "_routes.json"),
  JSON.stringify({ version: 1, include: ["/api", "/api/*"], exclude: [] }, null, 2) + "\n"
);
