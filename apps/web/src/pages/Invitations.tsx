import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client';
import type { SupplierRfq } from '../api/types';
import { Countdown, ErrorBox } from '../components/ui';
import { Status } from '../components/Status';

export default function Invitations() {
  const { t } = useTranslation();
  const q = useQuery({ queryKey: ['rfqs', 'mine'], queryFn: () => api<SupplierRfq[]>('/rfqs'), refetchInterval: 10_000 });
  return (
    <section>
      <div className="page-head"><h1>{t('nav.invitations')}</h1></div>
      <ErrorBox error={q.error} />
      <table className="table">
        <thead><tr><th>{t('rfqs.number')}</th><th>{t('common.part')}</th><th>{t('common.deadline')}</th><th>{t('common.status')}</th><th>{t('invitations.latest')}</th></tr></thead>
        <tbody>
          {(q.data ?? []).length === 0 && !q.isLoading && <tr><td colSpan={5} className="muted">{t('common.noData')}</td></tr>}
          {(q.data ?? []).map((r) => (
            <tr key={r.id}>
              <td><Link to={`/invitations/${r.id}`}>{r.number}</Link></td>
              <td>{r.parts.map((p) => p.partNumber).join(', ')}</td>
              <td><Countdown deadlineAt={r.deadlineAt} /></td>
              <td><Status group="rfq" value={r.status} /></td>
              <td>{r.quote.latestVersion ? <>v{r.quote.latestVersion.versionNo} <Status group="extraction" value={r.quote.latestVersion.extraction.status} /></> : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
