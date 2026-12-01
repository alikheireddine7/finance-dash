import assert from "node:assert/strict";
import test from "node:test";
import { latestStatementWeeklyReminder, nextStatementWeeklyReminder } from "./statementReminderSchedule";

test("a Beirut reminder keeps its wall-clock time as the UTC offset changes", () => {
  const before = Date.parse("2026-03-22T07:15:00Z");
  const after = Date.parse("2026-03-29T06:15:00Z");
  assert.equal(nextStatementWeeklyReminder(7, "09:15", before), after);
  assert.equal(latestStatementWeeklyReminder(7, "09:15", after - 1), before);
  assert.equal(latestStatementWeeklyReminder(7, "09:15", after), after);
});

test("a skipped or repeated clock time still has exactly one weekly occurrence", () => {
  assert.equal(nextStatementWeeklyReminder(7, "00:30", Date.parse("2026-03-28T20:00:00Z")), Date.parse("2026-03-28T22:30:00Z"));
  const repeatedHour = Date.parse("2026-10-24T20:30:00Z");
  assert.equal(nextStatementWeeklyReminder(6, "23:30", repeatedHour - 1), repeatedHour);
  assert.equal(latestStatementWeeklyReminder(6, "23:30", repeatedHour + 3_600_000), repeatedHour);
});

test("editing the day and time after delivery keeps the next alert in the following Beirut week", () => {
  const monday = Date.parse("2026-12-07T07:00:00Z");
  assert.equal(nextStatementWeeklyReminder(2, "09:00", monday + 1, monday), Date.parse("2026-12-15T07:00:00Z"));
});
