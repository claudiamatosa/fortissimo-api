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

/**
 * The rule for the origin of a request from a browser, for the socket and for /files. A request without `Origin` comes
 * from a program, not from a page, and passes. A page passes when the origin is listed in ALLOWED_ORIGINS, or when it
 * is a page of this server, such as the Sandbox, with an origin that has the host that the request was sent to.
 */
export function originAllowed(origin: string | undefined, host: string | undefined, allowedOrigins: string[]): boolean {
  if (!origin || allowedOrigins.includes(origin)) return true;
  try {
    return host !== undefined && new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * Responds with 403 to a request from a page of another site. A form with a file is a simple request, which a browser
 * sends from any page without a preflight request, and CORS only keeps the page from reading the response.
 */
export function requireOrigin(allowedOrigins: string[]): RequestHandler {
  return (req, res, next) => {
    if (originAllowed(req.headers.origin, req.headers.host, allowedOrigins)) return next();
    res.status(403).set('Connection', 'close').json({ error: 'Requests from this origin are not allowed.' });
  };
}

/** Answers 401 to a request that does not carry the key. Without a key it lets every request through. */
export function requireKey(apiKey: string | undefined): RequestHandler {
  return (req, res, next) => {
    if (apiKey === undefined || hasKey(req.headers.authorization, apiKey)) return next();
    res.set('WWW-Authenticate', 'Bearer').status(401).json({ error: 'A valid API key is needed.' });
  };
}
