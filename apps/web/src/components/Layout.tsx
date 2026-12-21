import { useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client';
import type { Notification } from '../api/types';
import { useAuth } from '../auth';
import { LOCALES, setLocale } from '../i18n';
import { fmtDate } from '../format';
import { useClock, useLiveInvalidation } from '../hooks';
import { Badge, errorText, useToast } from './ui';

function ClockWidget({ canAdvance }: { canAdvance: boolean }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const toast = useToast();
  const clock = useClock();
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState('48');
  const advance = useMutation({
    mutationFn: (hours: number) =>
      api<{ now: string; jobsRun: { id: string; type: string; status: string }[] }>('/dev/clock/advance', { method: 'POST', body: { hours } }),
    onSuccess: (r) => {
      toast(r.jobsRun.length ? t('clock.jobsRun', { jobs: r.jobsRun.map((j) => `${j.type}:${j.status}`).join(', ') }) : t('clock.noJobs'));
      void qc.invalidateQueries();
      setOpen(false);
    },
    onError: (e) => toast(errorText(t, e), true),
  });
  return (
    <div className="clock">
      <span title={t('clock.label')}>🕒 {clock.data ? fmtDate(clock.data.now, i18n.language) : '…'}</span>
      {canAdvance && (
        <>
          <button className="btn btn-sm" aria-expanded={open} onClick={() => setOpen(!open)}>{t('clock.advance')}</button>
          {open && (
            <div className="popover" role="group" aria-label={t('clock.advance')}>
              {[1, 24, 168].map((h) => (
                <button key={h} className="btn btn-sm" disabled={advance.isPending} onClick={() => advance.mutate(h)}>
                  {h === 1 ? '+1 h' : h === 24 ? '+24 h' : '+7 d'}
                </button>
              ))}
              <label className="inline">
                {t('clock.customHours')}
                <input type="number" min={1} max={2000} value={custom} onChange={(e) => setCustom(e.target.value)} style={{ width: 80 }} />
              </label>
              <button className="btn btn-sm btn-primary" disabled={advance.isPending || !(Number(custom) > 0)} onClick={() => advance.mutate(Number(custom))}>
                {t('clock.go')}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Bell() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: ['notifications'], queryFn: () => api<Notification[]>('/notifications') });
  const read = useMutation({
    mutationFn: (id: string) => api(`/notifications/${id}/read`, { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
  const unread = (q.data ?? []).filter((n) => !n.readAt).length;
  return (
    <div className="bell">
      <button className="btn btn-sm" aria-label={t('notifications.title', { count: unread })} aria-expanded={open} onClick={() => setOpen(!open)}>
        🔔{unread > 0 && <span className="count">{unread}</span>}
      </button>
      {open && (
        <ul className="popover notif" aria-label={t('notifications.title', { count: unread })}>
          {(q.data ?? []).length === 0 && <li className="muted">{t('notifications.empty')}</li>}
          {(q.data ?? []).map((n) => (
            <li key={n.id} className={n.readAt ? '' : 'unread'}>
              <strong>{n.title}</strong>
              <div>{n.body}</div>
              {!n.readAt && <button className="link" onClick={() => read.mutate(n.id)}>{t('notifications.markRead')}</button>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Layout() {
  const { t, i18n } = useTranslation();
  const { user, logout } = useAuth();
  useLiveInvalidation(!!user);
  if (!user) return null;
  const internal = user.role !== 'supplier';
  return (
    <>
      <header className="topbar">
        <strong className="brand">{t('app.name')}</strong>
        <nav aria-label={t('nav.main')}>
          {internal && <NavLink to="/rfqs">{t('nav.rfqs')}</NavLink>}
          {internal && <NavLink to="/approvals">{t('nav.approvals')}</NavLink>}
          {internal && <NavLink to="/suppliers">{t('nav.suppliers')}</NavLink>}
          {user.role === 'manager' && <NavLink to="/audit">{t('nav.audit')}</NavLink>}
          {!internal && <NavLink to="/invitations">{t('nav.invitations')}</NavLink>}
        </nav>
        <span className="spacer" />
        <ClockWidget canAdvance={user.role === 'manager'} />
        <Bell />
        <label className="inline">
          <span className="sr-only">{t('common.language')}</span>
          <select aria-label={t('common.language')} value={i18n.language} onChange={(e) => setLocale(e.target.value as 'en' | 'ja' | 'hi')}>
            {LOCALES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
          </select>
        </label>
        <span className="who">{user.name} <Badge>{t(`role.${user.role}`)}</Badge></span>
        <button className="btn btn-sm" onClick={logout}>{t('common.signOut')}</button>
      </header>
      <main className="page"><Outlet /></main>
    </>
  );
}
