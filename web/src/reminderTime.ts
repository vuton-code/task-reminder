type TemporalAPI = typeof import('temporal-polyfill').Temporal;

async function temporal(): Promise<TemporalAPI> {
  const native = (globalThis as { Temporal?: TemporalAPI }).Temporal;
  return native ?? (await import('temporal-polyfill')).Temporal;
}

type Choice = 'earlier' | 'later';

// datetime-local has no offset. A missing occurrence must never silently move
// forward and a repeated minute needs an explicit choice.
export async function reminderInstant(local: string, timeZone: string, choice?: Choice) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(local) || local.startsWith('0000') ||
      !/^[A-Za-z][A-Za-z0-9_+./-]*$/.test(timeZone)) {
    throw new RangeError('Enter a date, time and named time zone.');
  }
  const T = await temporal();
  const wall = T.PlainDateTime.from(local);
  const zoned = (disambiguation: Choice) => T.ZonedDateTime.from(
    { year: wall.year, month: wall.month, day: wall.day, hour: wall.hour, minute: wall.minute, timeZone },
    { disambiguation, overflow: 'reject' }
  );
  const earlier = zoned('earlier');
  const later = zoned('later');
  if (!earlier.toPlainDateTime().equals(wall) || !later.toPlainDateTime().equals(wall)) {
    return { kind: 'skipped' } as const;
  }
  if (!earlier.equals(later) && !choice) {
    return { kind: 'repeated', earlier: earlier.offset, later: later.offset } as const;
  }
  const selected = choice === 'later' ? later : earlier;
  return { kind: 'resolved', instant: selected.toInstant().toString() } as const;
}

export async function reminderDisplay(instant: string, timeZone: string) {
  const T = await temporal();
  const value = T.Instant.from(instant).toZonedDateTimeISO('UTC').withTimeZone(timeZone);
  const label = new Intl.DateTimeFormat('en-US', {
    year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    timeZoneName: 'short', timeZone
  }).format(value.epochMilliseconds);
  return { label, local: value.toPlainDateTime().toString({ smallestUnit: 'minute' }), offset: value.offset };
}
