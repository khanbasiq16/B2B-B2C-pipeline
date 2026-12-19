import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Integration tests use the real Postgres from apps/api/.env and an
    // isolated Redis database (6) so they never touch the app's queues.
    env: {
      REDIS_URL: "redis://localhost:6379/6",
      TEST_MODE: "true",
      EXTENSION_READS_PER_MINUTE: "5",
      LOG_LEVEL: "warn",
      CRAWLER_ALLOW_PRIVATE_HOSTS: "true",
      NODE_ENV: "production",
    },
    // Integration files share one database; run files one at a time.
    fileParallelism: false,
  },
});
