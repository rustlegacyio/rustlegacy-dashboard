// No Node imports here: the dictionaries using this module run in the browser too.

const TZ = 'Europe/Paris';

export type Units = { s: string; min: string; h: string; d: string; mb: string; gb: string; tb: string };

/** Numbers, plurals, durations, sizes and Europe/Paris dates for one locale; spread into each dictionary. */
export function formats(locale: string, u: Units) {
  // Narrow and normal no-break spaces (fr thousands) become plain spaces, as the monospace figures expect.
  const spaces = (s: string) => s.replace(/[\u202f\u00a0]/g, ' ');
  const int = new Intl.NumberFormat(locale);
  const dec = (digits: number) => new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const one = dec(1);
  const pct = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
  const rules = new Intl.PluralRules(locale);
  const date = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { timeZone: TZ, hourCycle: 'h23', ...o });
  const clock = date({ hour: '2-digit', minute: '2-digit' });
  const dateTime = date({ day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const dayMonth = date({ day: '2-digit', month: '2-digit' });
  const logTime = date({ day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    locale,
    num: (n: number) => spaces(int.format(n)),
    /** `n` digits after the decimal separator of the locale. */
    fixed: (v: number, n: number) => spaces(dec(n).format(v)),
    /** "<n> <word>" with the locale's plural category: `few` (Slavic 2-4) falls back to `other`. Non-integers below 2 stay singular in French, as before. */
    plural: (n: number, one: string, other: string, few?: string) => {
      const c = rules.select(n);
      return `${n} ${c === 'one' ? one : c === 'few' ? (few ?? other) : other}`;
    },
    /**
     * Human duration, seconds floored: 0 or invalid -> "0 min"; "45 s"; "1 min", "1 min 30"; "1 h", "1 h 12"; "1 j", "2 j 3 h"
     * (French units shown; each locale gives its own).
     */
    duration: (seconds: number) => {
      if (!Number.isFinite(seconds) || seconds < 1) return `0 ${u.min}`;
      const s = Math.floor(seconds);
      if (s < 60) return `${s} ${u.s}`;
      if (s < 3600) {
        const m = Math.floor(s / 60);
        const r = s % 60;
        return r ? `${m} ${u.min} ${pad(r)}` : `${m} ${u.min}`;
      }
      if (s < 86_400) {
        const h = Math.floor(s / 3600);
        const m = Math.floor((s % 3600) / 60);
        return m ? `${h} ${u.h} ${pad(m)}` : `${h} ${u.h}`;
      }
      const d = Math.floor(s / 86_400);
      const h = Math.floor((s % 86_400) / 3600);
      return h ? `${d} ${u.d} ${h} ${u.h}` : `${d} ${u.d}`;
    },
    /** "5,4 Go", "512 Mo", "2,0 To" (decimal separator of the locale); 0 is "0 Mo"; negative or non-finite is "—". */
    bytes: (bytes: number) => {
      if (!Number.isFinite(bytes) || bytes < 0) return '—';
      const tib = bytes / 1024 ** 4;
      if (tib >= 1e6) return `> ${spaces(int.format(1_000_000))} ${u.tb}`;
      if (tib >= 1) return `${spaces(one.format(tib))} ${u.tb}`;
      const gib = bytes / 1024 ** 3;
      if (gib >= 1) return `${one.format(gib)} ${u.gb}`;
      return `${Math.round(bytes / 1024 ** 2)} ${u.mb}`;
    },
    /** Fraction 0..1 as a percentage with the locale's sign and spacing: "91,6 %", "91.6%". */
    percent: (fraction: number) => spaces(pct.format(fraction)),
    /** "HH:MM" in Europe/Paris. */
    clock: (ms: number) => clock.format(ms),
    /** "02/11/2026 20:30" in Europe/Paris (separators of the locale). */
    dateTime: (ms: number) => dateTime.format(ms).replace(',', ''),
    /** "02/11 20:30" in Europe/Paris (feeds that span several days). */
    /** « 24/12 ». */
    dayMonth: (ms: number) => dayMonth.format(ms),
    shortDateTime: (ms: number) => `${dayMonth.format(ms)} ${clock.format(ms)}`,
    /** "02/11 20:30:15" in Europe/Paris (log lines). */
    logTime: (ms: number) => logTime.format(ms).replace(',', ''),
  };
}
