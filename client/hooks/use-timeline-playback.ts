import { useCallback, useEffect, useRef, useState } from "react";
import type dayjs from "dayjs";
import {
  findClosestIntervalIndex,
  type TimeInterval
} from "../utils/time-utils";

const PLAYBACK_STEP_MS = 500;
const BUFFERING_POLL_MS = 100;
const BUFFERING_TIMEOUT_MS = 3000;

interface UseTimelinePlaybackOptions {
  selectedTime: dayjs.Dayjs;
  timeIntervals: TimeInterval[];
  isBuffering: boolean;
  onSelectTime: (time: dayjs.Dayjs) => void;
}

export function useTimelinePlayback({
  selectedTime,
  timeIntervals,
  isBuffering,
  onSelectTime
}: UseTimelinePlaybackOptions) {
  const [isPlaying, setIsPlaying] = useState(false);
  const bufferingStartRef = useRef<number | null>(null);
  // Keep the latest callback in a ref so an unstable `onSelectTime` prop
  // identity (e.g. an inline arrow from the parent) never restarts the timer.
  const onSelectTimeRef = useRef(onSelectTime);

  useEffect(() => {
    onSelectTimeRef.current = onSelectTime;
  }, [onSelectTime]);

  const pause = useCallback(() => {
    setIsPlaying(false);
  }, []);

  const togglePlayback = useCallback(() => {
    if (isPlaying) {
      setIsPlaying(false);
      return;
    }

    if (timeIntervals.length === 0) return;

    const currentIndex = findClosestIntervalIndex(timeIntervals, selectedTime);

    if (currentIndex === -1 || currentIndex >= timeIntervals.length - 1) {
      onSelectTimeRef.current(timeIntervals[0].time);
    } else if (
      timeIntervals[currentIndex].time.valueOf() !== selectedTime.valueOf()
    ) {
      onSelectTimeRef.current(timeIntervals[currentIndex].time);
    }

    setIsPlaying(true);
  }, [isPlaying, selectedTime, timeIntervals]);

  useEffect(() => {
    if (!isPlaying || timeIntervals.length === 0) {
      bufferingStartRef.current = null;
      return;
    }

    let timeoutId: ReturnType<typeof setTimeout>;
    let cancelled = false;

    const step = () => {
      if (cancelled) return;

      const currentIndex = findClosestIntervalIndex(
        timeIntervals,
        selectedTime
      );

      if (currentIndex === -1 || currentIndex >= timeIntervals.length - 1) {
        setIsPlaying(false);
        bufferingStartRef.current = null;
        return;
      }

      if (isBuffering) {
        if (bufferingStartRef.current === null) {
          bufferingStartRef.current = Date.now();
        }

        const bufferingDuration = Date.now() - bufferingStartRef.current;
        if (bufferingDuration < BUFFERING_TIMEOUT_MS) {
          timeoutId = setTimeout(step, BUFFERING_POLL_MS);
          return;
        }

        bufferingStartRef.current = null;
      } else {
        bufferingStartRef.current = null;
      }

      timeoutId = setTimeout(() => {
        if (!cancelled) {
          onSelectTimeRef.current(timeIntervals[currentIndex + 1].time);
        }
      }, PLAYBACK_STEP_MS);
    };

    step();

    return () => {
      cancelled = true;
      clearTimeout(timeoutId);
    };
  }, [isPlaying, selectedTime, timeIntervals, isBuffering]);

  return { isPlaying, pause, togglePlayback };
}
