import { createHash, timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';

const digest = (value: string) => createHash('sha256').update(value).digest();

/**
 * True when the value is `Bearer <key>`. Both sides are hashed first, so that the buffers have the same length and
 * the comparison takes the same time whatever the value is.
 */
export function hasKey(authorization: unknown, apiKey: string): boolean {
  if (typeof authorization !== 'string') return false;
  const match = /^Bearer (.*)$/s.exec(authorization);
  if (!match) return false;
  return timingSafeEqual(digest(match[1]), digest(apiKey));
}

/** Answers 401 to a request that does not carry the key. Without a key it lets every request through. */
export function requireKey(apiKey: string | undefined): RequestHandler {
  return (req, res, next) => {
    if (apiKey === undefined || hasKey(req.headers.authorization, apiKey)) return next();
    res.set('WWW-Authenticate', 'Bearer').status(401).json({ error: 'A valid API key is needed.' });
  };
}
