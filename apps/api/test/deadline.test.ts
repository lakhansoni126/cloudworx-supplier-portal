import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { clock } from '../src/clock';
import { cols } from '../src/db';
import { advance, as, draftRfq, seedFresh, sentRfq, setupEnv, submitRfq, teardownEnv, upload } from './helpers';

beforeAll(setupEnv);
afterAll(teardownEnv);
beforeEach(seedFresh);

const reminders = (rfqId: string) => cols.auditLog.countDocuments({ rfqId, action: 'rfq.reminder_sent' });

describe('simulated clock and deadline jobs', () => {
  it('reminds once 24 h before the deadline and closes at the deadline', async () => {
    const { rfqId } = await sentRfq({ hours: 48 });
    await advance(23);
    expect(await reminders(rfqId)).toBe(0);
    const r = await advance(2);
    expect(r.jobsRun).toEqual([expect.objectContaining({ type: 'rfq.reminder', status: 'done' })]);
    expect(await reminders(rfqId)).toBe(1);
    expect(await cols.notifications.countDocuments({ type: 'rfq.reminder', channel: 'inapp' })).toBe(2);
    await advance(0.5);
    expect(await reminders(rfqId)).toBe(1); // no duplicate

    const closed = await advance(24);
    expect(closed.jobsRun.map((j) => j.type)).toEqual(['rfq.close']);
    const rfq = await (await as('buyer')).get(`/rfqs/${rfqId}`);
    expect(rfq.body.status).toBe('closed');
    const quotes = await cols.quotes.find({}).toArray();
    expect(quotes.map((q) => q.status)).toEqual(['no_response', 'no_response']);
    const late = await upload('apex', rfqId);
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('RFQ_CLOSED');
    expect(await cols.notifications.countDocuments({ type: 'rfq.closed', channel: 'inapp' })).toBe(1);
  });

  it('does not remind suppliers who already submitted in this round', async () => {
    const { rfqId } = await sentRfq({ hours: 48 });
    expect((await upload('apex', rfqId)).status).toBe(202);
    await advance(25);
    const notes = await cols.notifications.find({ type: 'rfq.reminder', channel: 'inapp' }).toArray();
    expect(notes).toHaveLength(1);
    const kaito = await cols.users.findOne({ email: 'kaito@supplier.local' });
    expect(notes[0].userId.equals(kaito!._id)).toBe(true);
  });

  it('accepts an upload one minute before the deadline', async () => {
    const { rfqId } = await sentRfq({ hours: 48 });
    await advance(48 - 1 / 60);
    expect((await upload('apex', rfqId)).status).toBe(202);
    await advance(0.1);
    expect((await upload('apex', rfqId)).status).toBe(409);
  });
});

/** Hours to the next Friday 10:00 UTC. */
const toFriday = () => {
  const d = clock.now();
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 10));
  target.setUTCDate(target.getUTCDate() + ((5 - target.getUTCDay() + 7) % 7));
  if (target <= d) target.setUTCDate(target.getUTCDate() + 7);
  return (target.getTime() - d.getTime()) / 3_600_000;
};

describe('approval escalation', () => {
  it('escalates to managers after 2 working days, skipping the weekend', async () => {
    const { rfqId } = await draftRfq({ hours: 24 * 60 });
    await advance(toFriday());
    const approvalId = await submitRfq(rfqId);
    const a = (await cols.approvals.findOne({}))!;
    expect(a.requestedAt.getUTCDay()).toBe(5);
    expect(a.dueAt.getUTCDay()).toBe(2); // Friday + 2 working days = Tuesday
    await advance(72); // Monday 10:00
    expect((await cols.approvals.findOne({}))!.escalated).toBe(false);
    const r = await advance(25); // Tuesday 11:00
    expect(r.jobsRun).toEqual([expect.objectContaining({ type: 'approval.escalate', status: 'done' })]);
    expect((await cols.approvals.findOne({}))!.escalated).toBe(true);
    expect(await cols.auditLog.countDocuments({ action: 'approval.escalated', 'entity.id': approvalId })).toBe(1);
    const mgr = await cols.users.findOne({ role: 'manager' });
    expect(await cols.notifications.countDocuments({ type: 'approval.escalated', userId: mgr!._id, channel: 'inapp' })).toBe(1);
    const list = await (await as('manager')).get('/approvals?status=pending');
    expect(list.body[0]).toMatchObject({ escalated: true, rfqNumber: expect.stringMatching(/^RFQ-/) });
  });

  it('a decision before the due date cancels the escalation job', async () => {
    const { rfqId } = await draftRfq();
    const approvalId = await submitRfq(rfqId);
    await (await as('manager')).post(`/approvals/${approvalId}/decision`).send({ decision: 'approve' });
    expect((await cols.jobs.findOne({ dedupeKey: `approval.escalate:${approvalId}` }))!.status).toBe('cancelled');
    await advance(24 * 5);
    expect(await cols.auditLog.countDocuments({ action: 'approval.escalated' })).toBe(0);
  });
});
