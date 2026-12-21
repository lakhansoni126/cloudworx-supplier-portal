import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useTranslation } from 'react-i18next';
import { homeFor, useAuth } from '../auth';
import { ErrorBox } from '../components/ui';
import { LOCALES, setLocale } from '../i18n';

const schema = z.object({ email: z.string().email(), password: z.string().min(1) });
type Values = z.infer<typeof schema>;

const DEMO = [
  ['buyer@portal.local', 'Buyer#2026', 'buyer'],
  ['manager@portal.local', 'Manager#2026', 'manager'],
  ['apex@supplier.local', 'Supplier#2026', 'Apex Castings'],
  ['kaito@supplier.local', 'Supplier#2026', 'Kaito Precision'],
] as const;

export default function Login() {
  const { t, i18n } = useTranslation();
  const { user, login } = useAuth();
  const nav = useNavigate();
  const [error, setError] = useState<unknown>(null);
  const { register, handleSubmit, setValue, formState: { errors, isSubmitting } } = useForm<Values>({ resolver: zodResolver(schema) });
  if (user) return <Navigate to={homeFor(user.role)} replace />;
  return (
    <div className="login">
      <form className="card" onSubmit={handleSubmit(async (v) => {
        setError(null);
        try { nav(homeFor((await login(v.email, v.password)).role), { replace: true }); } catch (e) { setError(e); }
      })} aria-label={t('login.title')}>
        <h1>{t('app.name')}</h1>
        <label className="inline right">
          <span className="sr-only">{t('common.language')}</span>
          <select aria-label={t('common.language')} value={i18n.language} onChange={(e) => setLocale(e.target.value as 'en' | 'ja' | 'hi')}>
            {LOCALES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
          </select>
        </label>
        <label>{t('login.email')}<input type="email" autoComplete="username" {...register('email')} aria-invalid={!!errors.email} /></label>
        {errors.email && <p role="alert" className="error-box">{t('validation.email')}</p>}
        <label>{t('login.password')}<input type="password" autoComplete="current-password" {...register('password')} aria-invalid={!!errors.password} /></label>
        {errors.password && <p role="alert" className="error-box">{t('validation.required')}</p>}
        <ErrorBox error={error} />
        <button className="btn btn-primary" disabled={isSubmitting}>{t('login.submit')}</button>
        {import.meta.env.DEV && (
          <div className="demo">
            <small className="muted">{t('login.demo')}</small>
            {DEMO.map(([e, p, label]) => (
              <button type="button" key={e} className="link" onClick={() => { setValue('email', e); setValue('password', p); }}>{label}</button>
            ))}
          </div>
        )}
      </form>
    </div>
  );
}
