import "dotenv/config";
import { loadConfig } from "../config.js";
import { createDatabase } from "../db/index.js";
import { normalizeLocale } from "../i18n/index.js";
import { APP_VERSION } from "../version.js";
import { runDecommission } from "./decommission.js";
import { initializeSoloInstance } from "./init.js";

function parseArgs(argv: string[]) {
  const [command, ...rest] = argv;
  const flags = new Map<string, string | boolean>();
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]!;
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = rest[i + 1];
      if (!next || next.startsWith("--")) {
        flags.set(key, true);
      } else {
        flags.set(key, next);
        i++;
      }
    }
  }
  return { command, flags };
}

function printUsage() {
  console.log(`solilu v${APP_VERSION} management CLI

Commands:
  init --username <name> [--display-name <name>] [--site-name <name>] [--contact-email <email>] [--lang <ja|en>] [--timezone <IANA>] [--federation <on|off> | --no-federation]
      Initialize the single operator actor, encrypted RSA/Ed25519 keys, default legal pages for the chosen language, and a one-time Passkey setup URL.

  decommission --phase <1|2> --confirm-origin <origin> [--dry-run] [--wait-minutes <10>] [--force-skip-wait]
      Two-phase safe ActivityPub server decommissioning:
        Phase 1: Mark 'deleting', keep 200 Person + public keys, deliver Delete(Actor) (Tombstone without formerType).
        Phase 2: Verify terminal deliveries + wait window, then mark 'tombstoned' (410 Gone) and purge followers.
`);
}

async function main() {
  const rawArgs = process.argv.slice(2);
  const cleanedArgs = rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs;
  const { command, flags } = parseArgs(cleanedArgs);
  if (!command || flags.has("help")) {
    printUsage();
    process.exit(0);
  }

  const config = loadConfig();
  const dbCtx = await createDatabase(config.DATABASE_URL);
  await dbCtx.migrate();

  try {
    if (command === "init") {
      const username = String(flags.get("username") ?? "");
      if (!username) {
        throw new Error("--username is required (ASCII letters, digits, underscores only)");
      }
      const displayName = String(flags.get("display-name") ?? username);
      const siteName = flags.has("site-name") ? String(flags.get("site-name")) : undefined;
      const contactEmail = flags.has("contact-email")
        ? String(flags.get("contact-email"))
        : undefined;
      const locale = flags.has("lang")
        ? normalizeLocale(String(flags.get("lang")))
        : undefined;
      const timezone = flags.has("timezone") ? String(flags.get("timezone")) : undefined;
      let federationEnabled: boolean | undefined;
      if (flags.get("no-federation") === true) {
        federationEnabled = false;
      } else if (flags.has("federation")) {
        const rawFed = String(flags.get("federation")).trim().toLowerCase();
        if (rawFed === "on" || rawFed === "true" || rawFed === "1") {
          federationEnabled = true;
        } else if (rawFed === "off" || rawFed === "false" || rawFed === "0") {
          federationEnabled = false;
        } else {
          throw new Error("--federation must be 'on' or 'off'");
        }
      }

      const res = await initializeSoloInstance(dbCtx, config, {
        username,
        displayName,
        siteName,
        contactEmail,
        locale,
        timezone,
        federationEnabled,
      });

      console.log(`Initialized actor '@${res.username}@${new URL(config.APP_ORIGIN).host}'.`);
      console.log(`ActivityPub federation: ${res.federationEnabled ? "enabled" : "disabled"}`);
      console.log(`Keys generated: ${res.createdKeys ? "yes (RSA-2048 + Ed25519)" : "existing keys kept"}`);
      console.log(`Passkey setup URL (expires ${res.setupTokenExpiresAt.toISOString()}):`);
      console.log(`  ${res.setupUrl}`);
      return;
    }

    if (command === "decommission") {
      const phaseNum = Number(flags.get("phase"));
      if (phaseNum !== 1 && phaseNum !== 2) {
        throw new Error("--phase must be 1 or 2");
      }
      const confirmOrigin = String(flags.get("confirm-origin") ?? "");
      const dryRun = flags.get("dry-run") === true;
      const forceSkipWait = flags.get("force-skip-wait") === true;
      const rawWait = flags.get("wait-minutes");
      if (rawWait === true) {
        throw new Error("--wait-minutes requires a non-negative number");
      }
      const waitMinutes = rawWait !== undefined ? Number(rawWait) : 10;
      if (!Number.isFinite(waitMinutes) || waitMinutes < 0) {
        throw new Error("--wait-minutes must be a non-negative finite number");
      }

      const res = await runDecommission(dbCtx, config, {
        phase: phaseNum,
        confirmOrigin,
        dryRun,
        waitMinutes,
        forceSkipWait,
      });

      console.log(res.summary);
      if (res.deliveries && res.deliveries.length > 0) {
        console.table(
          res.deliveries.map((d) => ({
            inbox: d.inboxUri,
            status: d.status,
            attempts: d.attempts,
            lastError: d.lastError ?? "",
          })),
        );
      }
      return;
    }

    printUsage();
    process.exit(1);
  } finally {
    await dbCtx.close();
  }
}

main().catch((err) => {
  console.error("CLI Error:", err instanceof Error ? err.message : err);
  process.exit(1);
});
