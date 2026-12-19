import type { NextFunction, Request, Response } from "express";
import type Redis from "ioredis";
import { logger } from "../lib/logger";

const log = logger.child({ module: "rateLimit" });

/**
 * Fixed-window rate limiter backed by Redis, so the limit holds across API
 * processes. If Redis is unavailable the request is refused (503) rather than
 * let through unlimited.
 */
export function rateLimit(opts: {
  redis: Redis;
  name: string;
  windowMs: number;
  max: number;
  key: (req: Request) => string | null;
}) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const id = opts.key(req);
    if (!id) return next();
    const window = Math.floor(Date.now() / opts.windowMs);
    const key = `ratelimit:${opts.name}:${id}:${window}`;
    try {
      const count = await opts.redis.incr(key);
      if (count === 1) await opts.redis.pexpire(key, opts.windowMs);
      res.setHeader("X-RateLimit-Limit", String(opts.max));
      res.setHeader("X-RateLimit-Remaining", String(Math.max(0, opts.max - count)));
      if (count > opts.max) {
        const retryAfter = Math.ceil(((window + 1) * opts.windowMs - Date.now()) / 1000);
        res.setHeader("Retry-After", String(retryAfter));
        return res.status(429).json({ error: `rate limit exceeded; retry in ${retryAfter}s` });
      }
      next();
    } catch (err) {
      log.error({ err: (err as Error).message, limiter: opts.name }, "rate limiter unavailable");
      res.status(503).json({ error: "rate limiter unavailable; try again shortly" });
    }
  };
}
