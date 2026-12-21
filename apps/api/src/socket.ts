import type { Server as HttpServer } from 'node:http';
import jwt from 'jsonwebtoken';
import { Server } from 'socket.io';
import { ObjectId } from 'mongodb';
import { verifyToken } from './auth';
import { clock } from './clock';
import { config } from './config';
import { cols } from './db';
import { rooms, setIo } from './rt';
import { SENT_PLUS } from './types';

export function initSocket(http: HttpServer): Server {
  const io = new Server(http, { path: '/socket.io', cors: { origin: config.corsOrigin.split(',') }, serveClient: false });
  setIo(io);
  io.use((socket, next) => {
    const token = (socket.handshake.auth as { token?: string } | undefined)?.token;
    const user = token ? verifyToken(token) : null;
    if (!user || (user.role === 'supplier' && !user.supplierId)) return next(new Error('UNAUTHENTICATED'));
    socket.data.user = user;
    socket.data.exp = (jwt.decode(token as string) as { exp?: number } | null)?.exp;
    next();
  });
  io.on('connection', (socket) => {
    const u = socket.data.user as NonNullable<ReturnType<typeof verifyToken>>;
    // A socket must not outlive its token (JWT expiry is real time, not the simulated clock).
    const exp = socket.data.exp as number | undefined;
    if (exp) {
      const t = setTimeout(() => socket.disconnect(true), Math.min(Math.max(exp * 1000 - clock.realMs(), 0), 2 ** 31 - 1));
      t.unref();
      socket.once('disconnect', () => clearTimeout(t));
    }
    socket.join(rooms.user(u.id));
    if (u.role === 'supplier' && u.supplierId) socket.join(rooms.supplier(u.supplierId));
    else socket.join(rooms.internal);

    // Same access check as GET /rfqs/:id, then join the matching room server-side.
    socket.on('rfq:join', async (msg: { rfqId?: string } | undefined, ack?: (r: { ok: boolean; error?: string }) => void) => {
      const reply = ack ?? (() => undefined);
      try {
        const id = typeof msg?.rfqId === 'string' && /^[0-9a-f]{24}$/i.test(msg.rfqId) ? new ObjectId(msg.rfqId) : null;
        const filter = id && (u.role === 'supplier' ? { _id: id, 'bidList.supplierId': new ObjectId(u.supplierId), status: { $in: SENT_PLUS } } : { _id: id });
        const found = filter ? await cols.rfqs.findOne(filter, { projection: { _id: 1 } }) : null;
        if (!found || !id) return reply({ ok: false, error: 'NOT_FOUND' });
        socket.join(u.role === 'supplier' && u.supplierId ? rooms.rfqSupplier(id.toHexString(), u.supplierId) : rooms.rfqInternal(id.toHexString()));
        reply({ ok: true });
      } catch {
        reply({ ok: false, error: 'NOT_FOUND' });
      }
    });
    socket.on('rfq:leave', (msg: { rfqId?: string } | undefined) => {
      if (typeof msg?.rfqId !== 'string') return;
      socket.leave(u.role === 'supplier' && u.supplierId ? rooms.rfqSupplier(msg.rfqId, u.supplierId) : rooms.rfqInternal(msg.rfqId));
    });
  });
  return io;
}
