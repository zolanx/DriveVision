import { describe, expect, it } from "vitest";
import {
  cronMatchesDate,
  getCronDateParts,
  isValidCronExpression,
  parseCronExpression
} from "../src/cron";

describe("cron expressions", () => {
  it("matches every 30 minutes in Beijing time", () => {
    const atHalfPast = new Date("2026-12-04T08:30:00.000Z");
    const atQuarterPast = new Date("2026-12-04T08:15:00.000Z");
    expect(cronMatchesDate("*/30 * * * *", atHalfPast)).toBe(true);
    expect(cronMatchesDate("*/30 * * * *", atQuarterPast)).toBe(false);
  });

  it("supports ranges, lists and weekdays", () => {
    const thursdayMorning = new Date("2026-12-04T01:00:00.000Z");
    expect(cronMatchesDate("0 9 * * 1-5", thursdayMorning)).toBe(true);
    expect(cronMatchesDate("0 9 * * 0,6", thursdayMorning)).toBe(false);
  });

  it("uses OR semantics when both day fields are restricted", () => {
    const fourth = new Date("2026-12-04T01:00:00.000Z");
    expect(cronMatchesDate("0 9 4 * 1", fourth)).toBe(true);
    expect(cronMatchesDate("0 9 5 * 5", fourth)).toBe(true);
  });

  it("normalizes Sunday 7 to 0", () => {
    const parsed = parseCronExpression("0 9 * * 7");
    expect(parsed.dayOfWeek.values.has(0)).toBe(true);
  });

  it("rejects malformed expressions", () => {
    expect(isValidCronExpression("*/0 * * * *")).toBe(false);
    expect(isValidCronExpression("60 * * * *")).toBe(false);
    expect(isValidCronExpression("* * * *")).toBe(false);
    expect(isValidCronExpression("@daily")).toBe(false);
  });

  it("returns timezone-aware date parts", () => {
    expect(
      getCronDateParts(new Date("2026-12-04T16:30:00.000Z"), "Asia/Shanghai")
    ).toEqual({
      minute: 30,
      hour: 0,
      dayOfMonth: 5,
      month: 12,
      dayOfWeek: 6
    });
  });
});
