import { describe, expect, it } from "vitest";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import {
  buildTimeIntervals,
  findClosestIntervalIndex,
  intervalIndexToPercentage,
  percentageToIntervalIndex,
  roundToNearestTenMinutes,
  toUtc
} from "../../utils/time-utils";

dayjs.extend(utc);

describe("toUtc", () => {
  it("converts a local dayjs instance to a UTC dayjs representing the same instant", () => {
    const localTime = dayjs(Date.UTC(2025, 3, 20, 4, 10));
    const utcTime = toUtc(localTime);

    expect(utcTime.isUTC()).toBe(true);
    expect(utcTime.valueOf()).toBe(localTime.valueOf());
    expect(utcTime.format("YYYY-MM-DD HH:mm")).toBe("2025-04-20 04:10");
  });

  it("handles UTC dayjs, Date, and ISO string inputs", () => {
    const fromUtc = toUtc(dayjs.utc("2025-04-20T04:10:00Z"));
    const fromDate = toUtc(new Date(Date.UTC(2025, 3, 20, 4, 10)));
    const fromString = toUtc("2025-04-20T04:10:00");

    expect(fromUtc.isUTC()).toBe(true);
    expect(fromDate.isUTC()).toBe(true);
    expect(fromString.isUTC()).toBe(true);
    expect(fromUtc.format("YYYY-MM-DD HH:mm")).toBe("2025-04-20 04:10");
    expect(fromDate.format("YYYY-MM-DD HH:mm")).toBe("2025-04-20 04:10");
    expect(fromString.format("YYYY-MM-DD HH:mm")).toBe("2025-04-20 04:10");
  });
});

describe("roundToNearestTenMinutes", () => {
  it("rounds down when minutes are below the midpoint", () => {
    const result = roundToNearestTenMinutes(
      dayjs.utc("2025-04-20T04:04:59.999Z")
    );

    expect(result.isUTC()).toBe(true);
    expect(result.format("YYYY-MM-DD HH:mm:ss")).toBe("2025-04-20 04:00:00");
  });

  it("rounds up when minutes are at or above the midpoint", () => {
    const result = roundToNearestTenMinutes(
      dayjs.utc("2025-04-20T04:05:00.000Z")
    );

    expect(result.isUTC()).toBe(true);
    expect(result.format("YYYY-MM-DD HH:mm:ss")).toBe("2025-04-20 04:10:00");
  });

  it("rolls over to the next hour when rounding 55 minutes", () => {
    const result = roundToNearestTenMinutes(
      dayjs.utc("2025-04-20T04:55:30.000Z")
    );

    expect(result.isUTC()).toBe(true);
    expect(result.format("YYYY-MM-DD HH:mm:ss")).toBe("2025-04-20 05:00:00");
  });

  it("clears seconds and milliseconds even on exact ten-minute marks", () => {
    const result = roundToNearestTenMinutes(
      dayjs.utc("2025-04-20T04:10:42.123Z")
    );

    expect(result.second()).toBe(0);
    expect(result.millisecond()).toBe(0);
  });

  it("accepts Date and ISO string inputs", () => {
    const fromDate = roundToNearestTenMinutes(
      new Date(Date.UTC(2025, 3, 20, 4, 12))
    );
    const fromString = roundToNearestTenMinutes("2025-04-20T04:12:00");

    expect(fromDate.isUTC()).toBe(true);
    expect(fromString.isUTC()).toBe(true);
    expect(fromDate.format("HH:mm")).toBe("04:10");
    expect(fromString.format("HH:mm")).toBe("04:10");
  });
});

describe("buildTimeIntervals", () => {
  it("generates 10-minute intervals spanning the lookback window in UTC", () => {
    const end = dayjs.utc("2025-04-20T02:00:00Z");
    const intervals = buildTimeIntervals(end, 6);

    expect(intervals).toHaveLength(37);
    expect(intervals[0].time.isUTC()).toBe(true);
    expect(intervals[0].time.format("YYYY-MM-DD HH:mm")).toBe(
      "2025-04-19 20:00"
    );
    expect(intervals[36].time.format("YYYY-MM-DD HH:mm")).toBe(
      "2025-04-20 02:00"
    );
  });

  it("marks midnight UTC with a dateLabel and hours with isHour", () => {
    const end = dayjs.utc("2025-04-20T02:00:00Z");
    const intervals = buildTimeIntervals(end, 6);
    const midnight = intervals.find(
      (i) => i.time.hour() === 0 && i.time.minute() === 0
    );

    expect(midnight).toBeDefined();
    expect(midnight?.isMidnight).toBe(true);
    expect(midnight?.isHour).toBe(true);
    expect(midnight?.dateLabel).toBe("04-20");

    const nonMidnightHour = intervals.find(
      (i) => i.time.hour() === 1 && i.time.minute() === 0
    );
    expect(nonMidnightHour?.isHour).toBe(true);
    expect(nonMidnightHour?.dateLabel).toBeNull();
  });

  it("flags intervals strictly after latestCompositeTime", () => {
    const end = dayjs.utc("2025-04-20T02:00:00Z");
    const latest = dayjs.utc("2025-04-20T01:30:00Z");
    const intervals = buildTimeIntervals(end, 2, latest);

    const atLatest = intervals.find((i) => i.time.valueOf() === latest.valueOf());
    const afterLatest = intervals.filter((i) => i.isAfterLatest);

    expect(atLatest?.isAfterLatest).toBe(false);
    expect(afterLatest.map((i) => i.label)).toEqual(["01:40", "01:50", "02:00"]);
  });

  it("normalizes a local-mode endTime into UTC", () => {
    const localEnd = dayjs(Date.UTC(2025, 3, 20, 4, 0, 0));
    const intervals = buildTimeIntervals(localEnd, 1);

    expect(intervals[intervals.length - 1].time.isUTC()).toBe(true);
    expect(intervals[intervals.length - 1].time.valueOf()).toBe(
      localEnd.valueOf()
    );
    expect(intervals[intervals.length - 1].label).toBe("04:00");
  });
});

describe("findClosestIntervalIndex", () => {
  const intervals = buildTimeIntervals(dayjs.utc("2025-04-20T02:00:00Z"), 1);

  it("returns -1 for an empty list", () => {
    expect(
      findClosestIntervalIndex([], dayjs.utc("2025-04-20T01:30:00Z"))
    ).toBe(-1);
  });

  it("finds an exact match", () => {
    expect(
      findClosestIntervalIndex(intervals, dayjs.utc("2025-04-20T01:30:00Z"))
    ).toBe(3);
  });

  it("falls back to the nearest interval when slightly off-grid", () => {
    expect(
      findClosestIntervalIndex(intervals, dayjs.utc("2025-04-20T01:34:00Z"))
    ).toBe(3);
    expect(
      findClosestIntervalIndex(intervals, dayjs.utc("2025-04-20T01:36:00Z"))
    ).toBe(4);
  });
});

describe("intervalIndexToPercentage and percentageToIntervalIndex", () => {
  it("maps index and percentage symmetrically", () => {
    const count = 37;
    for (let i = 0; i < count; i++) {
      const pct = intervalIndexToPercentage(i, count) / 100;
      expect(percentageToIntervalIndex(pct, count)).toBe(i);
    }
  });

  it("rounds to the nearest interval instead of flooring", () => {
    // 5 intervals -> indices 0, 1, 2, 3, 4 at 0%, 25%, 50%, 75%, 100%
    expect(percentageToIntervalIndex(0.24, 5)).toBe(1);
    expect(percentageToIntervalIndex(0.62, 5)).toBe(2);
    expect(percentageToIntervalIndex(0.63, 5)).toBe(3);
    expect(percentageToIntervalIndex(0.9, 5)).toBe(4);
  });

  it("clamps out-of-range percentages and handles degenerate counts", () => {
    expect(percentageToIntervalIndex(-0.5, 5)).toBe(0);
    expect(percentageToIntervalIndex(1.5, 5)).toBe(4);
    expect(percentageToIntervalIndex(0.5, 1)).toBe(0);
    expect(percentageToIntervalIndex(0.5, 0)).toBe(-1);
    expect(intervalIndexToPercentage(0, 1)).toBe(0);
  });
});

describe("roundToNearestTenMinutes with notAfter", () => {
  const now = dayjs.utc("2025-04-20T04:07:30Z");

  it("rounds to the nearest ten minutes when that stays at or before notAfter", () => {
    expect(
      roundToNearestTenMinutes(dayjs.utc("2025-04-20T04:02:00Z"), now).format(
        "HH:mm"
      )
    ).toBe("04:00");
    expect(
      roundToNearestTenMinutes(dayjs.utc("2025-04-20T03:58:00Z"), now).format(
        "HH:mm"
      )
    ).toBe("04:00");
  });

  it("falls back to rounding down when rounding up would cross notAfter", () => {
    // 04:06 -> nearest is 04:10, which is after notAfter (04:07:30) -> 04:00
    const result = roundToNearestTenMinutes(
      dayjs.utc("2025-04-20T04:06:00Z"),
      now
    );

    expect(result.isUTC()).toBe(true);
    expect(result.format("HH:mm:ss.SSS")).toBe("04:00:00.000");
  });

  it("clamps future input to notAfter and still never overshoots it", () => {
    const future = dayjs.utc("2025-04-20T15:30:00Z");
    const result = roundToNearestTenMinutes(future, now);

    expect(result.isUTC()).toBe(true);
    expect(result.format("YYYY-MM-DD HH:mm")).toBe("2025-04-20 04:00");
    expect(result.isAfter(now)).toBe(false);
  });

  it("keeps an exact ten-minute notAfter unchanged", () => {
    const exactNow = dayjs.utc("2025-04-20T04:10:00Z");
    const result = roundToNearestTenMinutes(exactNow, exactNow);

    expect(result.format("HH:mm")).toBe("04:10");
    expect(result.isAfter(exactNow)).toBe(false);
  });
});
