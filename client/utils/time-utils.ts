import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";

dayjs.extend(utc);

export interface TimeInterval {
  time: dayjs.Dayjs;
  label: string;
  dateLabel: string | null;
  isHour: boolean;
  isMidnight: boolean;
  isAfterLatest: boolean;
}

// Convert any supported date input into a UTC Dayjs instance
export const toUtc = (date: dayjs.Dayjs | Date | string): dayjs.Dayjs => {
  return dayjs.isDayjs(date) ? date.utc() : dayjs.utc(date);
};

// Initialize time, ensuring minutes are rounded to the nearest 10 in UTC.
// When `notAfter` is given, the result never exceeds it: future input is
// clamped to `notAfter`, and if rounding up would still cross it (e.g.
// notAfter = 12:07, nearest = 12:10) the time is rounded down instead.
export const roundToNearestTenMinutes = (
  date: dayjs.Dayjs | Date | string,
  notAfter?: dayjs.Dayjs
): dayjs.Dayjs => {
  const target = toUtc(date);
  const limit = notAfter ? toUtc(notAfter) : undefined;
  const capped = limit && target.isAfter(limit) ? limit : target;
  const minutes = capped.minute();

  const rounded = capped
    .minute(Math.round(minutes / 10) * 10)
    .second(0)
    .millisecond(0);

  if (!limit || !rounded.isAfter(limit)) return rounded;

  // Rounding up would cross `notAfter` (e.g. 12:07 -> 12:10) — round down.
  return capped
    .minute(Math.floor(minutes / 10) * 10)
    .second(0)
    .millisecond(0);
};

export const formatTime = (date: dayjs.Dayjs): string => {
  return toUtc(date).format("HH:mm");
};

export const formatDate = (date: dayjs.Dayjs): string => {
  return toUtc(date).format("MM-DD");
};

export const formatFullDateTime = (date: dayjs.Dayjs): string => {
  return toUtc(date).format("YYYY-MM-DD HH:mm");
};

export const formatDateTimeInput = (date: dayjs.Dayjs): string => {
  return toUtc(date).format("YYYY-MM-DDTHH:mm");
};

export const buildTimeIntervals = (
  endTime: dayjs.Dayjs,
  lookbackHours: number,
  latestCompositeTime?: dayjs.Dayjs
): TimeInterval[] => {
  const utcEnd = toUtc(endTime);
  const startTime = utcEnd.subtract(lookbackHours, "hour");
  const totalIntervals = (lookbackHours * 60) / 10;
  const intervals: TimeInterval[] = [];

  for (let i = 0; i <= totalIntervals; i++) {
    const time = startTime.add(i * 10, "minute");
    if (time.isAfter(utcEnd)) break;

    const isAfterLatest = latestCompositeTime
      ? time.isAfter(latestCompositeTime)
      : false;
    const isMidnight = time.hour() === 0 && time.minute() === 0;

    intervals.push({
      time,
      label: formatTime(time),
      dateLabel: isMidnight ? formatDate(time) : null,
      isHour: time.minute() === 0,
      isMidnight,
      isAfterLatest
    });
  }

  return intervals;
};

export const findClosestIntervalIndex = (
  intervals: TimeInterval[],
  targetTime: dayjs.Dayjs
): number => {
  if (intervals.length === 0) return -1;

  const targetMs = targetTime.valueOf();
  const exactIndex = intervals.findIndex(
    (interval) => interval.time.valueOf() === targetMs
  );
  if (exactIndex !== -1) return exactIndex;

  let closestIndex = 0;
  let minDiff = Number.POSITIVE_INFINITY;

  intervals.forEach((interval, i) => {
    const diff = Math.abs(interval.time.valueOf() - targetMs);
    if (diff < minDiff) {
      minDiff = diff;
      closestIndex = i;
    }
  });

  return closestIndex;
};

export const intervalIndexToPercentage = (
  index: number,
  intervalCount: number
): number => {
  if (intervalCount <= 1) return 0;
  return (index / (intervalCount - 1)) * 100;
};

export const percentageToIntervalIndex = (
  percentage: number,
  intervalCount: number
): number => {
  if (intervalCount <= 0) return -1;
  if (intervalCount === 1) return 0;
  const clamped = Math.max(0, Math.min(1, percentage));
  return Math.round(clamped * (intervalCount - 1));
};
