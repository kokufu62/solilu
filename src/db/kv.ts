import { isDeepStrictEqual } from "node:util";
import type { KvKey, KvStore, KvStoreListEntry, KvStoreSetOptions } from "@fedify/fedify";
import type { PGlite } from "@electric-sql/pglite";

/**
 * PostgreSQL-backed KvStore implementation for PGlite local/test mode.
 * Mirrors the schema & semantics of @fedify/postgres PostgresKvStore.
 */
export class PgliteKvStore implements KvStore {
  readonly #client: PGlite;
  readonly #tableName: string;
  #initialized = false;

  constructor(client: PGlite, tableName = "fedify_kv_v2") {
    this.#client = client;
    this.#tableName = tableName;
  }

  async initialize(): Promise<void> {
    if (this.#initialized) return;
    await this.#client.exec(`
      CREATE TABLE IF NOT EXISTS "${this.#tableName}" (
        key text[] NOT NULL PRIMARY KEY,
        value jsonb NOT NULL,
        expires timestamptz
      );
      CREATE INDEX IF NOT EXISTS "${this.#tableName}_expires_idx"
        ON "${this.#tableName}" (expires)
        WHERE expires IS NOT NULL;
    `);
    this.#initialized = true;
  }

  #computeExpires(options?: KvStoreSetOptions): Date | null {
    if (!options?.ttl) return null;
    const ms =
      typeof options.ttl.total === "function"
        ? options.ttl.total({ unit: "millisecond" })
        : 0;
    return new Date(Date.now() + ms);
  }

  async get<T = unknown>(key: KvKey): Promise<T | undefined> {
    await this.initialize();
    const res = await this.#client.query<{ value: T; expires: string | null }>(
      `SELECT value, expires FROM "${this.#tableName}" WHERE key = $1`,
      [Array.from(key)],
    );
    const row = res.rows[0];
    if (!row) return undefined;
    if (row.expires && new Date(row.expires).getTime() <= Date.now()) {
      await this.delete(key);
      return undefined;
    }
    return row.value;
  }

  async set(key: KvKey, value: unknown, options?: KvStoreSetOptions): Promise<void> {
    await this.initialize();
    if (value === undefined) {
      await this.delete(key);
      return;
    }
    const expires = this.#computeExpires(options);
    await this.#client.query(
      `INSERT INTO "${this.#tableName}" (key, value, expires)
       VALUES ($1, $2::jsonb, $3)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, expires = EXCLUDED.expires`,
      [Array.from(key), JSON.stringify(value), expires],
    );
  }

  async delete(key: KvKey): Promise<void> {
    await this.initialize();
    await this.#client.query(`DELETE FROM "${this.#tableName}" WHERE key = $1`, [
      Array.from(key),
    ]);
  }

  async cas(
    key: KvKey,
    expectedValue: unknown,
    newValue: unknown,
    options?: KvStoreSetOptions,
  ): Promise<boolean> {
    await this.initialize();
    const keyArr = Array.from(key);
    const expires = this.#computeExpires(options);
    return await this.#client.transaction(async (tx) => {
      const res = await tx.query<{ value: unknown; expires: string | null }>(
        `SELECT value, expires FROM "${this.#tableName}" WHERE key = $1 FOR UPDATE`,
        [keyArr],
      );
      const row = res.rows[0];
      const expired = row?.expires ? new Date(row.expires).getTime() <= Date.now() : false;
      const current = !row || expired ? undefined : row.value;

      if (expectedValue === undefined) {
        if (current !== undefined) return false;
        if (newValue === undefined) {
          await tx.query(`DELETE FROM "${this.#tableName}" WHERE key = $1`, [keyArr]);
          return true;
        }
        await tx.query(
          `INSERT INTO "${this.#tableName}" (key, value, expires)
           VALUES ($1, $2::jsonb, $3)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, expires = EXCLUDED.expires`,
          [keyArr, JSON.stringify(newValue), expires],
        );
        return true;
      }

      if (!isDeepStrictEqual(current, expectedValue)) {
        return false;
      }

      if (newValue === undefined) {
        await tx.query(`DELETE FROM "${this.#tableName}" WHERE key = $1`, [keyArr]);
      } else {
        await tx.query(
          `UPDATE "${this.#tableName}" SET value = $2::jsonb, expires = $3 WHERE key = $1`,
          [keyArr, JSON.stringify(newValue), expires],
        );
      }
      return true;
    });
  }

  async *list(prefix?: KvKey): AsyncIterable<KvStoreListEntry> {
    await this.initialize();
    const prefixArr = prefix ? Array.from(prefix) : [];
    const res =
      prefixArr.length > 0
        ? await this.#client.query<{ key: string[]; value: unknown }>(
            `SELECT key, value FROM "${this.#tableName}"
             WHERE (expires IS NULL OR expires > NOW())
               AND array_length(key, 1) >= $2
               AND key[1:$2] = $1::text[]`,
            [prefixArr, prefixArr.length],
          )
        : await this.#client.query<{ key: string[]; value: unknown }>(
            `SELECT key, value FROM "${this.#tableName}"
             WHERE (expires IS NULL OR expires > NOW())`,
          );
    for (const row of res.rows) {
      yield { key: row.key as unknown as KvKey, value: row.value };
    }
  }
}
