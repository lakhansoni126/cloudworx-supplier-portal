import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client';
import type { Comment, Pin, Role } from '../api/types';
import { ErrorBox } from '../components/ui';
import { fmtDate } from '../format';
import { useAuth } from '../auth';
import { useClock, useRfqRoom } from '../hooks';
import PartViewer from './PartViewer';

const schema = z.object({ body: z.string().trim().min(1).max(2000) });
type FormValues = z.infer<typeof schema>;

type Props = { rfqId: string; partId: string; supplierId: string; role: Role; readOnly?: boolean };

/** Viewer + per-thread comment list. Default export so it can be lazy-loaded with the three.js chunk. */
export default function ViewerWithComments({ rfqId, partId, supplierId, role, readOnly = false }: Props) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  useRfqRoom(rfqId);
  const clock = useClock();
  const { user } = useAuth();
  const [selected, setSelected] = useState<string | null>(null);
  const [pending, setPending] = useState<Pin | null>(null);
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['comments', rfqId, supplierId],
    queryFn: () => api<Comment[]>(`/rfqs/${rfqId}/comments${role === 'supplier' ? '' : `?supplierId=${supplierId}`}`),
    refetchInterval: 10_000,
  });
  const comments = (q.data ?? []).filter((c) => role === 'supplier' || c.supplierId === supplierId);
  const form = useForm<FormValues>({ resolver: zodResolver(schema), defaultValues: { body: '' } });
  const post = useMutation({
    mutationFn: (v: FormValues) =>
      api<Comment>(`/rfqs/${rfqId}/comments`, { method: 'POST', body: { body: v.body, pin: replyTo ? null : pending, parentId: replyTo ?? undefined, supplierId } }),
    onMutate: async (v) => {
      const key = ['comments', rfqId, supplierId];
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<Comment[]>(key);
      const temp: Comment = {
        id: `tmp-${Date.now()}`, rfqId, partId, supplierId, authorRole: role, authorName: user?.name ?? '', body: v.body,
        pin: replyTo ? null : pending, parentId: replyTo ?? undefined, createdAt: clock.data?.now ?? new Date().toISOString(),
      };
      qc.setQueryData<Comment[]>(key, [...(prev ?? []), temp]);
      return { prev, key };
    },
    onError: (_e, _v, ctx) => { if (ctx) qc.setQueryData(ctx.key, ctx.prev); },
    onSuccess: (c) => {
      // swap the optimistic row for the server's (real author name) without waiting for the refetch
      qc.setQueryData<Comment[]>(['comments', rfqId, supplierId], (rows) => [...(rows ?? []).filter((r) => !r.id.startsWith('tmp-') && r.id !== c.id), c]);
      form.reset();
      setPending(null);
      setReplyTo(null);
      setSelected(c.pin ? c.id : null);
      void qc.invalidateQueries({ queryKey: ['comments', rfqId] });
    },
  });
  const top = comments.filter((c) => !c.parentId);
  const pinIndex = new Map(top.filter((c) => c.pin).map((c, i) => [c.id, i + 1]));

  return (
    <div className="viewer-layout">
      <PartViewer
        partId={partId} rfqId={rfqId} supplierId={supplierId} comments={comments} selectedCommentId={selected}
        pendingPin={pending} onCreatePin={setPending} onSelectComment={setSelected} readOnly={readOnly}
      />
      <aside className="comments" aria-label={t('comments.title')}>
        <h3>{t('comments.title')}</h3>
        {q.isLoading && <p className="muted">{t('common.loading')}</p>}
        {top.length === 0 && !q.isLoading && <p className="muted">{t('comments.empty')}</p>}
        <ul>
          {top.map((c) => (
            <li key={c.id} className={c.id === selected ? 'selected' : ''}>
              <button className="comment-btn" onClick={() => setSelected(c.pin ? c.id : null)} aria-pressed={c.id === selected}>
                {pinIndex.has(c.id) && <span className="pin-num">{pinIndex.get(c.id)}</span>}
                <strong>{c.authorName}</strong> <small className="muted">{t(`role.${c.authorRole}`)} · {fmtDate(c.createdAt, i18n.language)}</small>
                <div>{c.body}</div>
              </button>
              <ul className="replies">
                {comments.filter((r) => r.parentId === c.id).map((r) => (
                  <li key={r.id}><strong>{r.authorName}</strong> <small className="muted">{fmtDate(r.createdAt, i18n.language)}</small><div>{r.body}</div></li>
                ))}
              </ul>
              {!readOnly && <button className="link" onClick={() => { setReplyTo(c.id); setPending(null); }}>{t('comments.reply')}</button>}
            </li>
          ))}
        </ul>
        {!readOnly && (
          <form onSubmit={form.handleSubmit((v) => post.mutate(v))} aria-label={t('comments.add')}>
            {pending && !replyTo && (
              <p className="muted">{t('comments.pinOn', { node: pending.nodeName })} <button type="button" className="link" onClick={() => setPending(null)}>{t('comments.removePin')}</button></p>
            )}
            {replyTo && <p className="muted">{t('comments.replying')} <button type="button" className="link" onClick={() => setReplyTo(null)}>{t('common.cancel')}</button></p>}
            <label>
              {t('comments.body')}
              <textarea rows={3} maxLength={2000} {...form.register('body')} aria-invalid={!!form.formState.errors.body} />
            </label>
            {form.formState.errors.body && <p role="alert" className="error-box">{t('validation.required')}</p>}
            <ErrorBox error={post.error} />
            <button className="btn btn-primary" disabled={post.isPending}>{t('comments.post')}</button>
          </form>
        )}
      </aside>
    </div>
  );
}
