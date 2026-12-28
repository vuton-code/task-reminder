import { test, expect } from '@playwright/test';

test('local time conversion works in the browser independently of device zone', async ({page}) => {
  await page.goto('/');
  const values = await page.evaluate(async () => {
    const path = '/src/reminderTime.ts';
    const { reminderInstant } = await import(path);
    return Promise.all(['2026-03-08T02:30','2026-11-01T01:30','2026-07-12T15:15']
      .map(value => reminderInstant(value,'America/Los_Angeles')));
  });
  expect(values).toEqual([{kind:'skipped'},{kind:'repeated',earlier:'-07:00',later:'-08:00'},
    {kind:'resolved',instant:'2026-07-12T22:15:00Z'}]);
});
