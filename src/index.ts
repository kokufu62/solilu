import { AsyncLocalStorage } from "node:async_hooks";
import { serve } from "@hono/node-server";
import { configure, getConsoleSink } from "@logtape/logtape";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createDatabase } from "./db/index.js";

async function main() {
  await configure({
    contextLocalStorage: new AsyncLocalStorage(),
    sinks: { console: getConsoleSink() },
    loggers: [
      { category: ["logtape", "meta"], lowestLevel: "error", sinks: ["console"] },
      { category: ["fedify"], lowestLevel: "info", sinks: ["console"] },
      { category: ["solilu"], lowestLevel: "info", sinks: ["console"] },
    ],
  });

  const config = loadConfig();
  const dbCtx = await createDatabase(config.DATABASE_URL);
  await dbCtx.migrate();

  const { app, federation } = createApp(dbCtx, config);

  // In local dev mode, start the in-process queue worker manually.
  // In Cloud Tasks production mode, Cloud Run stays stateless and Cloud Tasks invokes POST /internal/tasks/fedify.
  const queueAbort = new AbortController();
  if (config.QUEUE_BACKEND === "local") {
    void federation
      .startQueue({ dbCtx, config }, { signal: queueAbort.signal })
      .catch((err) => {
        if (!queueAbort.signal.aborted) {
          console.error("[solilu] Local queue worker error:", err);
        }
      });
  }

  const server = serve(
    {
      fetch: app.fetch,
      port: config.PORT,
    },
    (info) => {
      console.log(
        `solilu listening on http://localhost:${info.port} (origin=${config.APP_ORIGIN}, db=${dbCtx.driver}, queue=${config.QUEUE_BACKEND}, media=${config.MEDIA_BACKEND})`,
      );
    },
  );

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log("Shutting down solilu...");
    queueAbort.abort();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    await dbCtx.close();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("Fatal startup error:", err);
  process.exit(1);
});
