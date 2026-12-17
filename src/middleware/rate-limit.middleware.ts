import type { NextFunction, Request, Response } from "express";

interface Bucket {
  count: number;
  resetAt: number;
}

interface RateLimitOptions {
  /** Distinguishes limiters that share a key (e.g. the same IP on different routes). */
  name: string;
  windowMs: number;
  max: number;
  message?: string;
  key?: (req: Request) => string | null;
}

const buckets = new Map<string, Bucket>();
let lastSweep = Date.now();

function sweep(now: number) {
  if (now - lastSweep < 60_000) return;
  lastSweep = now;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}

export function clientIp(req: Request) {
  return req.ip || req.socket.remoteAddress || "unknown";
}

/** Login identifier from the request body, scoped by workspace slug. */
export function bodyIdentity(req: Request) {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const raw = body.email ?? body.phone ?? body.identifier;
  if (typeof raw !== "string" || !raw.trim()) return null;
  const tenant = typeof body.tenantSlug === "string" ? body.tenantSlug.trim().toLowerCase() : "";
  return `${tenant}:${raw.trim().toLowerCase()}`;
}

/**
 * Fixed-window, in-process limiter. Counts every request, so failed and
 * successful attempts both consume the budget.
 */
export function rateLimit(options: RateLimitOptions) {
  const keyOf = options.key ?? clientIp;
  return (req: Request, res: Response, next: NextFunction) => {
    const subject = keyOf(req);
    if (!subject) {
      next();
      return;
    }
    const now = Date.now();
    sweep(now);
    const key = `${options.name}|${subject}`;
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + options.windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > options.max) {
      const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader("Retry-After", String(retryAfter));
      res.status(429).json({
        error: {
          code: "TOO_MANY_REQUESTS",
          message: options.message ?? "Too many attempts. Please wait a few minutes and try again.",
        },
      });
      return;
    }
    next();
  };
}
