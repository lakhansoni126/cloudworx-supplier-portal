import { config } from '../config';

const DAY = 86_400_000;
const isOff = (d: Date) => d.getUTCDay() === 0 || d.getUTCDay() === 6 || config.holidays.includes(d.toISOString().slice(0, 10));

/** Mon-Fri (UTC) minus HOLIDAYS; time of day is kept. */
export function addWorkingDays(from: Date, n: number): Date {
  const d = new Date(from.getTime());
  for (let i = 0; i < n; i++) {
    do d.setTime(d.getTime() + DAY);
    while (isOff(d));
  }
  return d;
}
