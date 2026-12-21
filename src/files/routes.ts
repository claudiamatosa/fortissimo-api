import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import busboy from 'busboy';
import { Router } from 'express';
import { limitArrival } from '../arrival.ts';
import { type FileStore, TooLarge, TooManyBytes, TooManyWaiting } from './fileStore.ts';

/**
 * Routes for uploads and for the files that jobs made. An upload that has passed the checks of origin and key gets
 * `uploadMs` to arrive, in place of the short time of every request.
 */
export function fileRoutes(files: FileStore, fileBytes: number, uploadMs: number): Router {
  const router = Router();

  router.post('/files', (req, res, next) => {
    if (!req.is('multipart/form-data')) {
      res.status(400).json({ error: 'Send the file as multipart/form-data, in a field named "file".' });
      return;
    }
    if (files.full()) {
      res
        .status(429)
        .set('Connection', 'close')
        .json({ error: 'Too many uploads are waiting for a job. Try again later.' });
      return;
    }
    if (files.fullBytes()) {
      res
        .status(507)
        .set('Connection', 'close')
        .json({ error: 'The uploads that wait for a job or are used by a job hold too many bytes. Try again later.' });
      return;
    }
    limitArrival(req, res, uploadMs);
    let parser: busboy.Busboy;
    try {
      // One byte more than the limit, so that a file of exactly the limit is not cut short and a larger one passes the limit.
      parser = busboy({
        headers: req.headers,
        defParamCharset: 'utf8',
        limits: { fileSize: fileBytes + 1, fields: 10, parts: 20 },
      });
    } catch {
      res.status(400).json({ error: 'The request is not a valid form.' });
      return;
    }

    let stored: ReturnType<FileStore['add']> | undefined;
    const answer = (status: number, body: object) => {
      if (res.headersSent) return;
      res.status(status).set('Connection', 'close').json(body);
    };
    // The rest of the body is not read once the response is a failure.
    const refuse = (error: unknown) => {
      req.unpipe(parser);
      if (error instanceof TooLarge) answer(413, { error: error.message });
      else if (error instanceof TooManyBytes) answer(507, { error: error.message });
      else if (error instanceof TooManyWaiting) answer(429, { error: error.message });
      // An error of the file system, such as no permission or no room, is a fault of the server: the error handler of
      // server.ts logs it and responds with 500.
      else if ((error as NodeJS.ErrnoException).syscall !== undefined) {
        if (!res.headersSent) next(error);
      } else answer(400, { error: 'The file could not be read.' });
    };

    parser.on('file', (field, stream, info) => {
      if (field !== 'file' || stored) {
        stream.resume();
        return;
      }
      // The name is kept as text and never used as a path: the file is stored under a generated ID.
      stored = files.add(info.filename ?? 'file', stream, fileBytes);
      stored.catch(refuse);
    });

    // A file that was stored but is not answered with 201 can't be used by anyone, so it is removed.
    const discard = () => {
      // A file that can't be removed is gone at the next start; a rejection here would end the process.
      stored?.then(
        (file) => files.remove([file.id]).catch(() => {}),
        () => {},
      );
    };

    parser.on('error', () => {
      answer(400, { error: 'The request is not a valid form.' });
      discard();
    });

    // The form has ended cleanly: only now is the upload answered.
    parser.on('finish', async () => {
      if (!stored) return answer(400, { error: 'The form has no field named "file".' });
      try {
        const file = await stored;
        // The client may have gone while the file was written.
        if (res.headersSent || res.destroyed || !res.writable) return discard();
        answer(201, { id: file.id, name: file.name, bytes: file.bytes });
      } catch {
        // `refuse` has sent the response already.
      }
    });

    // A request that ends before the form does leaves no file, also when the file part was complete. The socket is
    // watched too: when it is closed after a response such as 408, the request does not always emit 'close'.
    let gone = false;
    const leave = () => {
      if (gone || req.complete) return;
      gone = true;
      parser.destroy();
      discard();
    };
    req.on('close', leave);
    req.socket.once('close', leave);
    req.once('end', () => req.socket.off('close', leave));
    req.pipe(parser);
  });

  router.get('/files/:id', async (req, res) => {
    const file = files.get(req.params.id);
    // Only what a job made is served. An upload is answered like an ID that does not exist.
    if (!file?.result) {
      res.status(404).json({ error: 'There is no such file.' });
      return;
    }
    res.set({ 'Content-Type': 'audio/wav', 'Content-Length': String(file.bytes), 'X-Content-Type-Options': 'nosniff' });
    try {
      await pipeline(createReadStream(file.path), res);
    } catch {
      if (res.headersSent) {
        res.destroy();
      } else {
        res.removeHeader('Content-Length');
        res.status(404).json({ error: 'There is no such file.' });
      }
    }
  });

  return router;
}
