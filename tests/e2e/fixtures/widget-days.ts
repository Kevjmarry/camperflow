import { expect, type Page } from '@playwright/test';

// Widget month calendar helpers (auto minimum stay, Kevin 2026-12-23).

/** Free future days now shown in the month calendar (cursor pointer = free, priced, in the window). */
export const shownFreeDays = (page: Page) => page.getByTestId('widget-day').evaluateAll((els) => {
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  return els.filter((e) => (e as HTMLElement).style.cursor === 'pointer' && (e.getAttribute('data-date') ?? '') > tomorrow)
    .map((e) => e.getAttribute('data-date')!);
});

const nextDay = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** The first run of `len` free days in a row in the shown months, paging forward when needed.
 *  A tap on its first day then always gets the minimum stay (when that is under `len` nights). */
export async function freeRun(page: Page, len = 15): Promise<string[]> {
  const next = page.getByTestId('widget-month-next');
  for (let i = 0; i < 14; i++) {
    const days = await shownFreeDays(page);
    for (let s = 0; s < days.length; s++) {
      const run = [days[s]];
      for (let k = s + 1; k < days.length && run.length < len && days[k] === nextDay(run[run.length - 1]); k++) run.push(days[k]);
      if (run.length >= len) return run;
    }
    if (!(await next.count()) || !(await next.isEnabled())) break;
    await next.click();
  }
  expect(false, `${len} free days in a row within the booking window`).toBe(true);
  return [];
}
