import { useTranslation } from 'react-i18next';
import { Badge } from './ui';

const KIND: Record<string, string> = {
  draft: 'neutral', pending_bidlist_approval: 'warn', approved: 'ok', sent: 'info', closed: 'neutral', award_pending: 'warn', awarded: 'ok', cancelled: 'danger',
  candidate: 'neutral', active: 'ok', blocked: 'danger', queued: 'neutral', processing: 'info', done: 'ok', failed: 'danger',
  invited: 'info', submitted: 'ok', no_response: 'danger', not_awarded: 'neutral', pending: 'warn', rejected: 'danger', confirmed: 'ok',
};

export function Status({ group, value }: { group: 'rfq' | 'supplier' | 'extraction' | 'quote' | 'approval' | 'review'; value: string }) {
  const { t } = useTranslation();
  return <Badge kind={KIND[value]}>{t(`status.${group}.${value}`, { defaultValue: value })}</Badge>;
}
