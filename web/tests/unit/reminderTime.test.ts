import { expect, test, vi } from 'vitest';
import { reminderInstant, reminderDisplay } from '../../src/reminderTime';

const zone = 'America/Los_Angeles';
test('rejects skipped minutes even with an occurrence selected', async () => {
  expect(await reminderInstant('2026-03-08T02:30',zone,'later')).toEqual({kind:'skipped'});
  expect(await reminderInstant('2026-10-04T02:15','Australia/Lord_Howe')).toEqual({kind:'skipped'});
});
test('both fall-back options refer to distinct instants', async () => {
  const local='2026-11-01T01:30';
  expect(await reminderInstant(local,zone)).toEqual({kind:'repeated',earlier:'-07:00',later:'-08:00'});
  expect(await reminderInstant(local,zone,'earlier')).toEqual({kind:'resolved',instant:'2026-11-01T08:30:00Z'});
  expect(await reminderInstant(local,zone,'later')).toEqual({kind:'resolved',instant:'2026-11-01T09:30:00Z'});
});
test('changing display zones preserves the instant regardless of device clock', async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('1999-01-01T00:00:00Z'));
    const instant='2026-07-12T22:15:00Z';
    const pacific=await reminderDisplay(instant,zone);
    expect(pacific.local).toBe('2026-07-12T15:15');
    expect(pacific.label).toMatch(/PDT|GMT-7/);
    const nepal=await reminderDisplay(instant,'Asia/Kathmandu');
    expect(nepal.local).toBe('2026-07-13T04:00');
    expect(await reminderInstant(nepal.local,'Asia/Kathmandu')).toEqual({kind:'resolved',instant});
  } finally { vi.useRealTimers(); }
});
test('rejects invalid dates, unknown zones and ambiguous source strings', async () => {
  await expect(reminderInstant('2026-02-30T09:00',zone)).rejects.toThrow();
  await expect(reminderInstant('2026-03-01T09:00','Invalid/Place')).rejects.toThrow();
  await expect(reminderInstant('2026-03-01T09:00Z',zone)).rejects.toThrow();
  await expect(reminderDisplay('2026-03-01T09:00',zone)).rejects.toThrow();
});
