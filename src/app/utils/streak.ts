/**
 * The daily-record streak: days in a row, by record date (the user's local
 * day), with at least one entry of any kind. Derived every time, never stored
 * as the source of truth.
 */
export interface Streak {
  /** Days in a row up to today, or up to yesterday while today has nothing yet. 0 once a day is missed. */
  days: number;
  /** Today already has a record, so the streak is safe for today. */
  loggedToday: boolean;
  /** The last day of the run (today or yesterday); null when there is no run. */
  endDate: string | null;
  /** The newest record date up to today. */
  lastDate: string | null;
}

/** 'YYYY-MM-DD' of the day `offset` days from `key`. Noon avoids DST edges. */
export function shiftDateKey(key: string, offset: number): string {
  const [y, m, d] = key.split('-').map(Number);
  const date = new Date(y, m - 1, d + offset, 12);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function computeStreak(dates: Iterable<string | null | undefined>, today: string): Streak {
  const days = new Set<string>();
  let lastDate: string | null = null;
  for (const raw of dates) {
    const key = (raw || '').slice(0, 10);
    // A record dated in the future (a planned bill) says nothing about habit.
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key) || key > today) continue;
    days.add(key);
    if (!lastDate || key > lastDate) lastDate = key;
  }
  const loggedToday = days.has(today);
  // Today isn't over: until midnight, a run that reached yesterday still counts.
  const start = loggedToday ? today : shiftDateKey(today, -1);
  if (!days.has(start)) return { days: 0, loggedToday, endDate: null, lastDate };
  let count = 0;
  let day = start;
  while (days.has(day)) {
    count += 1;
    day = shiftDateKey(day, -1);
  }
  return { days: count, loggedToday, endDate: start, lastDate };
}
