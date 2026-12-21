export const fmtDate = (iso: string | undefined, locale: string) =>
  iso ? new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' }).format(new Date(iso)) : '';

/** Money always uses the data's currency, never the locale's. */
export const fmtMoney = (v: number | string | null | undefined, currency: string | null | undefined, locale: string) => {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v !== 'number') return String(v);
  if (!currency || !/^[A-Z]{3}$/.test(currency)) return new Intl.NumberFormat(locale, { maximumFractionDigits: 4 }).format(v);
  return new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: 4 }).format(v);
};

export const fmtNumber = (v: number, locale: string) => new Intl.NumberFormat(locale).format(v);

/** Countdown parts relative to `now` (the simulated clock). */
export function countdown(deadlineIso: string, nowMs: number): { overdue: boolean; days: number; hours: number; minutes: number } {
  const diff = new Date(deadlineIso).getTime() - nowMs;
  const abs = Math.abs(diff);
  return {
    overdue: diff < 0,
    days: Math.floor(abs / 86_400_000),
    hours: Math.floor((abs % 86_400_000) / 3_600_000),
    minutes: Math.floor((abs % 3_600_000) / 60_000),
  };
}

export const toLocalInput = (iso: string) => {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

export const fmtBytes = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
