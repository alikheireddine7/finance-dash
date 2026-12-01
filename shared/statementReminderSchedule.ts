export const statementReminderTimeZone = "Asia/Beirut";
export const statementReminderWeekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

const minute = 60_000;
const day = 24 * 60 * minute;
const week = 7 * day;
const beirutClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: statementReminderTimeZone, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function localTime(instant: number) {
  const parts = Object.fromEntries(beirutClock.formatToParts(instant).map(part => [part.type, Number(part.value)]));
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
}

function weekStart(instant: number) {
  const localDate = Math.floor(localTime(instant) / day) * day;
  return localDate - ((new Date(localDate).getUTCDay() + 6) % 7) * day;
}

function occurrence(start: number, weekday: number, time: string) {
  const [hour, minutes] = time.split(":").map(Number);
  const local = start + (weekday - 1) * day + (hour * 60 + minutes) * minute;
  const candidates = [local - day, local + day].map(instant => local - (localTime(instant) - instant)).sort((a, b) => a - b);
  // Use the first occurrence during a repeated hour, or shift forward through a daylight-saving gap.
  return candidates.find(instant => localTime(instant) === local) ?? candidates[1];
}

export function nextStatementWeeklyReminder(weekday: number, time: string, now: number, lastDueAt?: number) {
  const start = weekStart(now);
  const thisWeek = occurrence(start, weekday, time);
  if (thisWeek > now && (lastDueAt === undefined || weekStart(lastDueAt) !== start)) return thisWeek;
  return occurrence(start + week, weekday, time);
}

export function latestStatementWeeklyReminder(weekday: number, time: string, now: number) {
  const start = weekStart(now);
  const thisWeek = occurrence(start, weekday, time);
  return thisWeek <= now ? thisWeek : occurrence(start - week, weekday, time);
}
