import fs from "node:fs";

export type SemVerString = `${number}.${number}.${number}${string}`;

function loadPackageVersion(): SemVerString {
  try {
    const raw = fs.readFileSync(new URL("../package.json", import.meta.url), "utf8");
    const parsed = JSON.parse(raw) as { version?: unknown };
    if (
      typeof parsed.version === "string" &&
      /^\d+\.\d+\.\d+/.test(parsed.version.trim())
    ) {
      return parsed.version.trim() as SemVerString;
    }
  } catch {
    // Fallback when package.json is unavailable
  }
  return "1.0.0";
}

export const APP_VERSION: SemVerString = loadPackageVersion();
export const APP_USER_AGENT_SOFTWARE = `solilu/${APP_VERSION}`;
