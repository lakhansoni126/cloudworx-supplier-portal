import { ApiError } from '../errors';

export type Actor = 'buyer' | 'manager' | 'supplier' | 'system';
interface Edge { from: string; to: string; who: Actor[] }

export const machines = {
  supplier: [
    { from: 'candidate', to: 'approved', who: ['manager'] },
    { from: 'approved', to: 'active', who: ['system'] },
    { from: 'candidate', to: 'blocked', who: ['manager'] },
    { from: 'approved', to: 'blocked', who: ['manager'] },
    { from: 'active', to: 'blocked', who: ['manager'] },
    // blocked -> stateBeforeBlock only: the specific target is checked by the caller
    { from: 'blocked', to: 'candidate', who: ['manager'] },
    { from: 'blocked', to: 'approved', who: ['manager'] },
    { from: 'blocked', to: 'active', who: ['manager'] },
  ],
  rfq: [
    { from: 'draft', to: 'pending_bidlist_approval', who: ['buyer'] },
    { from: 'pending_bidlist_approval', to: 'approved', who: ['manager'] },
    { from: 'pending_bidlist_approval', to: 'draft', who: ['manager'] },
    { from: 'approved', to: 'sent', who: ['buyer'] },
    { from: 'sent', to: 'closed', who: ['system'] },
    { from: 'closed', to: 'sent', who: ['buyer'] },
    { from: 'closed', to: 'award_pending', who: ['buyer'] },
    { from: 'award_pending', to: 'awarded', who: ['manager'] },
    { from: 'award_pending', to: 'closed', who: ['manager'] },
    { from: 'draft', to: 'cancelled', who: ['buyer'] },
    { from: 'pending_bidlist_approval', to: 'cancelled', who: ['buyer'] },
    { from: 'approved', to: 'cancelled', who: ['buyer'] },
    { from: 'sent', to: 'cancelled', who: ['buyer'] },
  ],
} satisfies Record<string, Edge[]>;

export type MachineName = keyof typeof machines;

/** Targets this actor may reach from `from`. */
export const allowedFrom = (machine: MachineName, from: string, actor: Actor): string[] =>
  (machines[machine] as Edge[]).filter((e) => e.from === from && e.who.includes(actor)).map((e) => e.to);

/** Throws ILLEGAL_TRANSITION (409) for a move that does not exist for this actor, FORBIDDEN (403) for a move another human role owns. */
export function assertTransition(machine: MachineName, from: string, to: string, actor: Actor): void {
  const edges = (machines[machine] as Edge[]).filter((e) => e.from === from && e.to === to);
  if (edges.some((e) => e.who.includes(actor))) return;
  const humanOwned = edges.some((e) => e.who.some((w) => w !== 'system'));
  if (humanOwned) throw new ApiError(403, 'FORBIDDEN', `Role ${actor} may not move ${machine} from ${from} to ${to}`);
  throw new ApiError(409, 'ILLEGAL_TRANSITION', `Illegal ${machine} transition ${from} -> ${to}`, { from, to, allowed: allowedFrom(machine, from, actor) });
}
