import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { Request, Response } from 'express';
import { notFound } from './errors';

export interface SendOpts { file: string; contentType: string; etag?: string; cacheControl: string; downloadName?: string }

/** Streams from disk with ETag (304) and Range (206) support; never buffers the file. */
export async function sendFileStream(req: Request, res: Response, o: SendOpts): Promise<void> {
  const st = await stat(o.file).catch(() => null);
  if (!st?.isFile()) throw notFound('File');
  const etag = o.etag ?? `W/"${st.size}-${Math.floor(st.mtimeMs)}"`;
  res.setHeader('ETag', etag);
  res.setHeader('Cache-Control', o.cacheControl);
  res.setHeader('Content-Type', o.contentType);
  res.setHeader('Accept-Ranges', 'bytes');
  if (o.downloadName) res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(o.downloadName)}`);
  if (req.headers['if-none-match'] === etag) {
    res.status(304).end();
    return;
  }
  let start = 0;
  let end = st.size - 1;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (m && (m[1] || m[2])) {
    if (m[1]) {
      start = Number(m[1]);
      if (m[2]) end = Math.min(Number(m[2]), end);
    } else {
      start = Math.max(0, st.size - Number(m[2]));
    }
    if (start > end || start >= st.size) {
      res.status(416).setHeader('Content-Range', `bytes */${st.size}`).end();
      return;
    }
    res.status(206).setHeader('Content-Range', `bytes ${start}-${end}/${st.size}`);
  }
  res.setHeader('Content-Length', end - start + 1);
  if (req.method === 'HEAD') return void res.end();
  createReadStream(o.file, { start, end }).on('error', () => res.destroy()).pipe(res);
}
