import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createDatabase } from "./db/index.js";
import { configureLogging, getAppLogger } from "./logging.js";

let loggingReady = false;

async function main() {
  await configureLogging();
  loggingReady = true;
  const logger = getAppLogger("server");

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
          logger.error("Local queue worker error: {error}", { error: err });
        }
      });
  }

  const server = serve(
    {
      fetch: app.fetch,
      port: config.PORT,
    },
    (info) => {
      logger.info(
        "solilu listening on http://localhost:{port} (origin={origin}, db={db}, queue={queue}, media={media})",
        {
          port: info.port,
          origin: config.APP_ORIGIN,
          db: dbCtx.driver,
          queue: config.QUEUE_BACKEND,
          media: config.MEDIA_BACKEND,
        },
      );
    },
  );

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info("Shutting down solilu...");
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
  if (loggingReady) {
    getAppLogger("server").fatal("Fatal startup error: {error}", { error: err });
  } else {
    console.error("Fatal startup error:", err);
  }
  process.exit(1);
});
