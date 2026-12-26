import fs from "node:fs";
import path from "node:path";

const FORBIDDEN_PATTERNS = [
  /\bAGPL\b/i,
  /(?<!L)\bGPL-3/i,
  /(?<!L)\bGPL-2/i,
  /\bSSPL\b/i,
  /\bBUSL\b/i,
  /\bEUPL\b/i,
];

// Sharp's optional platform binaries dynamically/prebuilt-link LGPL-3.0 libvips (permitted per SPEC.md)
const LGPL_ALLOWLIST_PREFIXES = ["@img/sharp-"];

const rootDir = process.cwd();
const nodeModulesDir = path.join(rootDir, "node_modules");

if (!fs.existsSync(nodeModulesDir)) {
  console.error("node_modules not found. Run pnpm install first.");
  process.exit(1);
}

const visited = new Set();
const violations = [];
let scanned = 0;

function extractLicense(pkg) {
  if (typeof pkg.license === "string") return pkg.license;
  if (pkg.license && typeof pkg.license.type === "string") return pkg.license.type;
  if (Array.isArray(pkg.licenses)) {
    return pkg.licenses.map((l) => (typeof l === "string" ? l : l.type)).join(" OR ");
  }
  return "UNKNOWN";
}

function scanPackageDir(dir) {
  const realDir = fs.realpathSync(dir);
  if (visited.has(realDir)) return;
  visited.add(realDir);

  const pkgJsonPath = path.join(realDir, "package.json");
  if (!fs.existsSync(pkgJsonPath)) return;

  try {
    const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"));
    const license = extractLicense(pkg);
    scanned++;

    // Allow dual-licensed packages that include a permissive option (e.g., "(MIT OR GPL-2.0)")
    // Note: match SPDX " OR " operator specifically, NOT "-or-" inside "AGPL-3.0-or-later"
    const orBranches = license.split(/(?:^|[\s)])OR(?:[\s(]|$)/);
    const hasPermissiveOr =
      orBranches.length > 1 &&
      orBranches.some(
        (branch) =>
          /\b(MIT|Apache-2\.0|BSD|ISC|0BSD|CC0-1\.0|Unlicense)\b/i.test(branch) &&
          !/\bLGPL\b/i.test(branch) &&
          !FORBIDDEN_PATTERNS.some((p) => p.test(branch)),
      );
    const isAllowedLgpl =
      /\bLGPL\b/i.test(license) &&
      LGPL_ALLOWLIST_PREFIXES.some((prefix) => (pkg.name ?? "").startsWith(prefix));
    if (!hasPermissiveOr && !isAllowedLgpl) {
      if (/\bLGPL\b/i.test(license)) {
        violations.push({ name: pkg.name ?? realDir, version: pkg.version ?? "?", license });
      }
      for (const pattern of FORBIDDEN_PATTERNS) {
        if (pattern.test(license)) {
          violations.push({ name: pkg.name ?? realDir, version: pkg.version ?? "?", license });
          break;
        }
      }
    }
  } catch {
    // ignore non-package folders
  }
}

function walkNodeModules(base) {
  const pnpmDir = path.join(base, ".pnpm");
  if (fs.existsSync(pnpmDir)) {
    for (const entry of fs.readdirSync(pnpmDir)) {
      const innerNm = path.join(pnpmDir, entry, "node_modules");
      if (!fs.existsSync(innerNm)) continue;
      for (const pkgEntry of fs.readdirSync(innerNm)) {
        const full = path.join(innerNm, pkgEntry);
        if (pkgEntry.startsWith("@")) {
          if (fs.statSync(full).isDirectory()) {
            for (const scoped of fs.readdirSync(full)) {
              scanPackageDir(path.join(full, scoped));
            }
          }
        } else {
          scanPackageDir(full);
        }
      }
    }
  }
}

walkNodeModules(nodeModulesDir);

console.log(`Scanned ${scanned} installed packages for forbidden copyleft licenses.`);
if (violations.length > 0) {
  console.error("Forbidden licenses detected:");
  for (const v of violations) {
    console.error(` - ${v.name}@${v.version}: ${v.license}`);
  }
  process.exit(1);
}
console.log("License check passed: no AGPL/GPL/SSPL/BUSL dependencies found.");
