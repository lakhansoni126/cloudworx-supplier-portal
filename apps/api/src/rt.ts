import type { Server } from 'socket.io';

let io: Server | null = null;
export const setIo = (s: Server | null) => {
  io = s;
};

/** Emit to the union of rooms (no-op without a socket server). Call only after commit. */
export function emit(rooms: string[], event: string, payload: unknown) {
  if (!io || rooms.length === 0) return;
  io.to(rooms).emit(event, payload);
}
export const emitAll = (event: string, payload: unknown) => io?.emit(event, payload);

export const rooms = {
  internal: 'internal',
  user: (id: string) => `user:${id}`,
  supplier: (id: string) => `supplier:${id}`,
  rfqInternal: (rfqId: string) => `rfq:${rfqId}:internal`,
  rfqSupplier: (rfqId: string, supplierId: string) => `rfq:${rfqId}:supplier:${supplierId}`,
};
