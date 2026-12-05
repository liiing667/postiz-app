// Canonical time helpers for scheduled posts.
//
// A schedule is persisted as one absolute instant in Post.publishDate. The
// IANA zone is display provenance only: changing a viewer's timezone must not
// reinterpret the stored instant. Older clients sometimes sent a naive
// "YYYY-MM-DDTHH:mm:ss" string that was produced from the UTC wall clock;
// parseScheduleInstant keeps that contract by treating naive values as UTC.

export const SCHEDULE_TIME_FALLBACK_ZONE = 'UTC';

const NAIVE_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;

export type ScheduleTimeInput = Date | string | number;

export const isValidTimeZone = (
  timeZone?: string | null,
): timeZone is string => {
  if (!timeZone || typeof timeZone !== 'string') {
    return false;
  }

  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date());
    return true;
  } catch {
    return false;
  }
};

export const normalizeScheduleTimeZone = (
  timeZone?: string | null,
): string | null => (isValidTimeZone(timeZone) ? timeZone : null);

export function parseScheduleInstant(value: ScheduleTimeInput): Date {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new Error('Invalid schedule time');
    }
    return new Date(value.getTime());
  }

  if (typeof value === 'number') {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      throw new Error('Invalid schedule time');
    }
    return date;
  }

  const raw = String(value || '').trim();
  const naive = raw.match(NAIVE_DATE_TIME);

  if (naive) {
    const [, year, month, day, hour, minute, second = '0', millisecond = '0'] =
      naive;
    return new Date(
      Date.UTC(
        Number(year),
        Number(month) - 1,
        Number(day),
        Number(hour),
        Number(minute),
        Number(second),
        Number(millisecond.padEnd(3, '0')),
      ),
    );
  }

  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid schedule time: ${raw}`);
  }
  return parsed;
}

export const toScheduleInstantISO = (value: ScheduleTimeInput): string =>
  parseScheduleInstant(value).toISOString();

// Convert a wall-clock selection in an IANA zone to the absolute instant the
// editor intends. The first pass estimates the offset at the naive UTC wall
// marker; a second pass corrects DST transition boundaries.
export function parseScheduleWallTime(
  wall: string,
  timeZone?: string | null,
): Date {
  const match = String(wall || '').match(
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/,
  );

  if (!match) {
    return parseScheduleInstant(wall);
  }

  const [, year, month, day, hour, minute, second = '0', millisecond = '0'] =
    match;
  const wallUtc = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
    Number(millisecond.padEnd(3, '0')),
  );
  const zone = normalizeScheduleTimeZone(timeZone);

  if (!zone) {
    return new Date(wallUtc);
  }

  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  const offsetAt = (instant: number) => {
    const parts: Record<string, number> = {};
    for (const part of formatter.formatToParts(new Date(instant))) {
      parts[part.type] = Number(part.value);
    }
    const zonedWall = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour % 24,
      parts.minute,
      parts.second,
    );
    return Math.round((zonedWall - instant) / 60000);
  };

  let offsetMinutes = offsetAt(wallUtc);
  let instant = wallUtc - offsetMinutes * 60000;
  offsetMinutes = offsetAt(instant);
  instant = wallUtc - offsetMinutes * 60000;
  return new Date(instant);
}

export interface ScheduleWallTime {
  instant: string;
  timeZone: string;
  date: string;
  time: string;
  formatted: string;
}

export function formatScheduleWallTime(
  value: ScheduleTimeInput,
  timeZone?: string | null,
  locale = 'en-GB',
): ScheduleWallTime {
  const instant = parseScheduleInstant(value);
  const zone =
    normalizeScheduleTimeZone(timeZone) || SCHEDULE_TIME_FALLBACK_ZONE;
  const formatter = new Intl.DateTimeFormat(locale, {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  const parts = Object.fromEntries(
    formatter.formatToParts(instant).map((part) => [part.type, part.value]),
  );
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const time = `${parts.hour}:${parts.minute}:${parts.second}`;

  return {
    instant: instant.toISOString(),
    timeZone: zone,
    date,
    time,
    formatted: `${date} ${time}`,
  };
}

// The stable identity of one scheduled occurrence/revision. Post.id is the
// schedule row; revision + absolute instant distinguish a deliberate
// reschedule (including a timezone save that changed the intended instant).
export function buildScheduleIdentityKey(input: {
  id: string;
  publishDate: ScheduleTimeInput;
  scheduleRevision?: number | null;
}): string {
  const revision = Number.isFinite(input.scheduleRevision)
    ? Number(input.scheduleRevision)
    : 1;
  return `${input.id}:r${revision}:${parseScheduleInstant(input.publishDate).toISOString()}`;
}
