import "dotenv/config";
import { createApp } from "./app";
import { env } from "./lib/env";
import { logger } from "./lib/logger";

const log = logger.child({ module: "server" });

createApp().listen(env.API_PORT, () => {
  log.info({ port: env.API_PORT, envTestModeDefault: env.TEST_MODE }, "API server listening");
});
