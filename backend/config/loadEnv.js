/**
 * loadEnv.js
 *
 * Minimal .env loader used by the root server.js (which does not depend on the
 * dotenv package). Reads KEY=VALUE pairs from the repo-root .env first, then
 * backend/.env, populating process.env only for keys not already set so real
 * environment variables always take precedence. Supports quoted values and
 * skips comments/blank lines.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const currentFile = fileURLToPath(import.meta.url);
const rootDirectory = path.resolve(path.dirname(currentFile), "../..");
const envCandidates = [
  path.resolve(rootDirectory, ".env"),
  path.resolve(rootDirectory, "backend", ".env"),
];

for (const envPath of envCandidates) {
  if (!fs.existsSync(envPath)) continue;
  try {
    const content = fs.readFileSync(envPath, "utf8");
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eqIndex = line.indexOf("=");
      if (eqIndex <= 0) continue;
      const key = line.slice(0, eqIndex).trim();
      let value = line.slice(eqIndex + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (key && !(key in process.env)) {
        process.env[key] = value;
      }
    }
  } catch (error) {
    console.warn(`Could not read ${envPath}:`, error.message);
  }
}
