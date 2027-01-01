// datetime-local values in the company's time zone, not the device's (the server and CI run in UTC,
// staff phones may be set anywhere): what Operations shows is what My jobs books.

function parts(ms: number, timeZone: string) {
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ms));
  const g = (k: string) => p.find((x) => x.type === k)?.value ?? '00';
  return { y: g('year'), mo: g('month'), d: g('day'), h: g('hour') === '24' ? '00' : g('hour'), mi: g('minute'), s: g('second') };
}

/** The 'YYYY-MM-DDTHH:mm' wall time of an instant in `timeZone` (device time if none). */
export function zonedInput(ms: number, timeZone?: string | null): string {
  try {
    if (timeZone) {
      const x = parts(ms, timeZone);
      return `${x.y}-${x.mo}-${x.d}T${x.h}:${x.mi}`;
    }
  } catch { /* unknown zone: device time */ }
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Offset (ms) of `timeZone` from UTC at an instant. */
function offset(ms: number, timeZone: string): number {
  const x = parts(ms, timeZone);
  return Date.UTC(+x.y, +x.mo - 1, +x.d, +x.h, +x.mi, +x.s) - Math.floor(ms / 1000) * 1000;
}

/** A 'YYYY-MM-DDTHH:mm' wall time in `timeZone` as an ISO instant (two lookups for clock changes). */
export function zonedInputToIso(value: string, timeZone?: string | null): string {
  if (!timeZone) return new Date(value).toISOString();
  try {
    const rough = Date.parse(`${value}:00Z`);
    const first = rough - offset(rough, timeZone);
    return new Date(rough - offset(first, timeZone)).toISOString();
  } catch {
    return new Date(value).toISOString();
  }
}
