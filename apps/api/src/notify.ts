import { ObjectId } from 'mongodb';
import { clock } from './clock';
import { cols } from './db';
import { log } from './log';
import { emit, rooms } from './rt';
import type { Tx } from './tx';
import type { NotificationDoc, NotificationType } from './types';

export interface NotifyInput { type: NotificationType; title: string; body: string; data?: NotificationDoc['data'] }

/** Writes an in-app row and a simulated email outbox row per user, in the caller's transaction. */
export async function notifyUsers(t: Tx, userIds: ObjectId[], n: NotifyInput): Promise<void> {
  if (userIds.length === 0) return;
  const createdAt = clock.now();
  const inapp: NotificationDoc[] = userIds.map((userId) => ({ _id: new ObjectId(), userId, type: n.type, title: n.title, body: n.body, data: n.data ?? {}, channel: 'inapp', createdAt }));
  const email: NotificationDoc[] = inapp.map((d) => ({ ...d, _id: new ObjectId(), channel: 'email' }));
  await cols.notifications.insertMany([...inapp, ...email], { session: t.session });
  for (const e of email) log.info(`[email-outbox] to=${e.userId.toHexString()} subject="${e.title}"`);
  t.after(() => {
    for (const d of inapp) emit([rooms.user(d.userId.toHexString())], 'notification', { ...d, id: d._id.toHexString(), userId: d.userId.toHexString() });
  });
}

export const usersWithRole = async (t: Tx, role: 'manager' | 'buyer') => (await cols.users.find({ role }, { session: t.session }).toArray()).map((u) => u._id);
export const usersOfSuppliers = async (t: Tx, supplierIds: ObjectId[]) =>
  supplierIds.length ? (await cols.users.find({ supplierId: { $in: supplierIds } }, { session: t.session }).toArray()).map((u) => u._id) : [];
