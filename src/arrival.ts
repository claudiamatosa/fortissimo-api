import type { Request, RequestHandler, Response } from 'express';

const TIMER = Symbol('arrival timer');
type Held = { [TIMER]?: NodeJS.Timeout };

/**
 * Gives the body of the request `limit` milliseconds from now to arrive whole, in place of any time it had. When the
 * time is up and the body is still incomplete, the request ends with 408, or, when a response was sent already, the
 * connection is closed.
 */
export function limitArrival(req: Request, res: Response, limit: number): void {
  const held = res.locals as Held;
  clearTimeout(held[TIMER]);
  if (req.complete) return;
  const timer = setTimeout(() => {
    if (req.complete) return;
    if (!res.headersSent) {
      res.status(408).set('Connection', 'close').json({ error: 'The request took too long to arrive.' });
    }
    req.socket.destroySoon();
  }, limit);
  held[TIMER] = timer;
  const clear = () => clearTimeout(timer);
  req.once('end', clear);
  req.once('close', clear);
}

/**
 * The first handler of every request. The request gets the short time to arrive (`limit`); only an upload that has
 * passed the checks of origin and key gets more (see routes.ts). A response that is sent before the body has arrived,
 * such as 401, 403 or 404, carries `Connection: close`, and the connection is closed once it is sent, so that a client
 * can't keep sending to a request that has ended.
 */
export const arrival =
  (limit: number): RequestHandler =>
  (req, res, next) => {
    limitArrival(req, res, limit);
    const writeHead = res.writeHead;
    res.writeHead = function (this: Response, ...args: Parameters<Response['writeHead']>) {
      if (!req.complete) this.setHeader('Connection', 'close');
      return writeHead.apply(this, args);
    } as Response['writeHead'];
    res.once('finish', () => {
      if (!req.complete) req.socket.destroySoon();
    });
    next();
  };
