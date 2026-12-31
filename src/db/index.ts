import fs from "node:fs";
import path from "node:path";
import type { KvStore } from "@fedify/fedify";
import { PostgresKvStore } from "@fedify/postgres";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePg, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePglite, type PgliteDatabase } from "drizzle-orm/pglite";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import pg from "pg";
import postgres from "postgres";
import * as schema from "./schema.js";
import { getAppLogger } from "../logging.js";
import { PgliteKvStore } from "./kv.js";

export type AppDb = NodePgDatabase<typeof schema> | PgliteDatabase<typeof schema>;

export interface DatabaseContext {
  readonly driver: "pg" | "pglite";
  readonly db: NodePgDatabase<typeof schema>;
  readonly kv: KvStore;
  migrate(migrationsFolder?: string): Promise<void>;
  close(): Promise<void>;
}

export function isPgliteUrl(databaseUrl: string): boolean {
  return databaseUrl === "memory" || databaseUrl.startsWith("pglite://");
}

export async function createDatabase(databaseUrl: string): Promise<DatabaseContext> {
  if (isPgliteUrl(databaseUrl)) {
    let dataDir: string | undefined;
    if (databaseUrl !== "memory") {
      dataDir = databaseUrl.replace(/^pglite:\/\//, "");
      if (dataDir && dataDir !== "memory") {
        fs.mkdirSync(path.resolve(dataDir), { recursive: true });
      } else {
        dataDir = undefined;
      }
    }
    const client = new PGlite(dataDir);
    try {
      await client.waitReady;
      const db = drizzlePglite(client, { schema });
      const kv = new PgliteKvStore(client);
      await kv.initialize();

      return {
        driver: "pglite",
        // PgliteDatabase and NodePgDatabase share identical query APIs for PostgreSQL dialect
        db: db as unknown as NodePgDatabase<typeof schema>,
        kv,
        async migrate(migrationsFolder = path.resolve(process.cwd(), "drizzle")) {
          await migratePglite(db, { migrationsFolder });
        },
        async close() {
          await client.close();
        },
      };
    } catch (err) {
      await client.close().catch(() => {});
      throw err;
    }
  }

  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });
  pool.on("error", (err) => {
    getAppLogger("db").error("PostgreSQL pool idle client error: {error}", { error: err });
  });
  const db = drizzlePg(pool, { schema });

  const sqlClient = postgres(databaseUrl, {
    max: 5,
    prepare: false,
    idle_timeout: 30,
    connect_timeout: 10,
  });
  const kv = new PostgresKvStore(sqlClient);
  try {
    await kv.initialize();
  } catch (err) {
    await Promise.allSettled([sqlClient.end({ timeout: 5 }), pool.end()]);
    throw err;
  }

  return {
    driver: "pg",
    db,
    kv,
    async migrate(migrationsFolder = path.resolve(process.cwd(), "drizzle")) {
      await migratePg(db, { migrationsFolder });
    },
    async close() {
      await Promise.allSettled([sqlClient.end({ timeout: 5 }), pool.end()]);
    },
  };
}
