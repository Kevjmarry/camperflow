import { test, expect } from '@playwright/test';

// AI crawlers (Kevin 2026-12-29): robots.txt keeps the known AI crawlers out of the whole app and
// search engines out of the staff app, guest pages and API; every page asks AI tools not to reuse it.

test('robots.txt blocks AI crawlers and private areas; pages carry noai', async ({ page }) => {
  await page.goto('/en/staff/login');
  const res = await page.request.get('/robots.txt');
  expect(res.status()).toBe(200);
  const txt = await res.text();
  for (const bot of ['GPTBot', 'ClaudeBot', 'Google-Extended', 'PerplexityBot', 'CCBot', 'Bytespider']) {
    expect(txt, bot).toMatch(new RegExp(`User-Agent: ${bot}\\n`, 'i'));
  }
  // The AI group disallows everything; everyone else only the private areas.
  const aiGroup = txt.split(/\n\s*\n/).find((g) => /User-Agent: GPTBot/i.test(g)) ?? '';
  expect(aiGroup).toMatch(/Disallow: \/\s*$/m);
  const allGroup = txt.split(/\n\s*\n/).find((g) => /User-Agent: \*/i.test(g)) ?? '';
  for (const path of ['/api/', '/*/staff', '/*/guest']) expect(allGroup).toContain(`Disallow: ${path}`);

  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noai, noimageai/);
});
