import "dotenv/config";
import { createDatabase } from "./index.js";

async function main() {
  const databaseUrl = process.env.DATABASE_URL ?? "pglite://./data/pglite";
  const dbCtx = await createDatabase(databaseUrl);
  try {
    console.log(`Running migrations using driver=${dbCtx.driver}...`);
    await dbCtx.migrate();
    console.log("Migrations complete.");
  } finally {
    await dbCtx.close();
  }
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
