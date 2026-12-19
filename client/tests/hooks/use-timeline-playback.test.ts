import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import { useTimelinePlayback } from "../../hooks/use-timeline-playback";
import { buildTimeIntervals } from "../../utils/time-utils";

dayjs.extend(utc);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useTimelinePlayback", () => {
  it("keeps the 500ms cadence when onSelectTime identity changes mid-step", () => {
    const intervals = buildTimeIntervals(dayjs.utc("2025-04-20T10:00:00Z"), 1);
    const selected = intervals[0].time;
    const first = vi.fn();
    const second = vi.fn();

    const { result, rerender } = renderHook(
      ({ onSelectTime }: { onSelectTime: (time: dayjs.Dayjs) => void }) =>
        useTimelinePlayback({
          selectedTime: selected,
          timeIntervals: intervals,
          isBuffering: false,
          onSelectTime
        }),
      { initialProps: { onSelectTime: first } }
    );

    act(() => {
      result.current.togglePlayback();
    });
    expect(result.current.isPlaying).toBe(true);

    // Halfway through the step, parent re-renders with a new inline callback
    act(() => {
      vi.advanceTimersByTime(250);
    });
    rerender({ onSelectTime: second });

    // The original 500ms deadline must still fire (not restart at 750ms)
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(second).toHaveBeenCalledTimes(1);
    expect(second.mock.calls[0][0].valueOf()).toBe(
      intervals[1].time.valueOf()
    );
  });

  it("restarts from the first interval when played from the end", () => {
    const intervals = buildTimeIntervals(dayjs.utc("2025-04-20T10:00:00Z"), 1);
    const onSelectTime = vi.fn();

    const { result } = renderHook(() =>
      useTimelinePlayback({
        selectedTime: intervals[intervals.length - 1].time,
        timeIntervals: intervals,
        isBuffering: false,
        onSelectTime
      })
    );

    act(() => {
      result.current.togglePlayback();
    });

    expect(onSelectTime).toHaveBeenCalledTimes(1);
    expect(onSelectTime.mock.calls[0][0].valueOf()).toBe(
      intervals[0].time.valueOf()
    );
  });

  it("stops advancing after pause()", () => {
    const intervals = buildTimeIntervals(dayjs.utc("2025-04-20T10:00:00Z"), 1);
    const onSelectTime = vi.fn();

    const { result } = renderHook(() =>
      useTimelinePlayback({
        selectedTime: intervals[0].time,
        timeIntervals: intervals,
        isBuffering: false,
        onSelectTime
      })
    );

    act(() => {
      result.current.togglePlayback();
    });
    expect(result.current.isPlaying).toBe(true);

    act(() => {
      result.current.pause();
    });
    expect(result.current.isPlaying).toBe(false);

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(onSelectTime).not.toHaveBeenCalled();
  });
});
