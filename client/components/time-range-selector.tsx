import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dayjs from "dayjs";
import { ChevronDown } from "lucide-react";
import { useModifierKey } from "../hooks/use-modifier-key";
import { useTimelinePlayback } from "../hooks/use-timeline-playback";
import {
  buildTimeIntervals,
  findClosestIntervalIndex,
  formatDateTimeInput,
  formatFullDateTime,
  intervalIndexToPercentage,
  percentageToIntervalIndex,
  roundToNearestTenMinutes,
  toUtc
} from "../utils/time-utils";
import "./time-range-selector.css";

const LOOKBACK_OPTIONS = [6, 12, 24] as const;
const DRAG_THRESHOLD_PX = 5;

interface TimelineDragState {
  pointerId: number;
  startX: number;
  startTimelineTime: dayjs.Dayjs;
  startSelectedTime: dayjs.Dayjs;
  hasMoved: boolean;
}

interface TimeRangeSelectorProps {
  selectedTime: dayjs.Dayjs;
  latestCompositeTime?: dayjs.Dayjs;
  onSelectedTimeChange?: (time: dayjs.Dayjs) => void;
  onTimeRangeChange?: (startTime: dayjs.Dayjs, endTime: dayjs.Dayjs) => void;
  isBuffering?: boolean;
}

const isIgnoredPointerEvent = (e: React.PointerEvent<HTMLElement>): boolean => {
  return e.isPrimary === false || (e.pointerType === "mouse" && e.button !== 0);
};

const releaseCaptureSafely = (target: HTMLElement, pointerId: number): void => {
  if (target.hasPointerCapture?.(pointerId)) {
    target.releasePointerCapture?.(pointerId);
  }
};

export default function TimeRangeSelector({
  selectedTime: selectedTimeProp,
  latestCompositeTime,
  onSelectedTimeChange,
  onTimeRangeChange,
  isBuffering = false
}: TimeRangeSelectorProps) {
  const selectedTime = useMemo(
    () => toUtc(selectedTimeProp),
    [selectedTimeProp]
  );

  const [timelineTime, setTimelineTime] = useState<dayjs.Dayjs>(() =>
    roundToNearestTenMinutes(toUtc(selectedTimeProp || dayjs.utc()))
  );
  const [lookbackHours, setLookbackHours] = useState<number>(6);
  const [isDraggingMarker, setIsDraggingMarker] = useState<boolean>(false);
  const [isDraggingTimeline, setIsDraggingTimeline] = useState<boolean>(false);
  const [isLookbackOpen, setIsLookbackOpen] = useState<boolean>(false);

  const timelineRef = useRef<HTMLDivElement>(null);
  const lookbackDropdownRef = useRef<HTMLDivElement>(null);
  const markerDragRef = useRef<{ pointerId: number } | null>(null);
  const timelineDragRef = useRef<TimelineDragState | null>(null);
  const suppressNextClickRef = useRef<boolean>(false);

  const isCtrlPressed = useModifierKey("Control");

  const startTime = useMemo(
    () => timelineTime.subtract(lookbackHours, "hour"),
    [timelineTime, lookbackHours]
  );

  const timeIntervals = useMemo(
    () => buildTimeIntervals(timelineTime, lookbackHours, latestCompositeTime),
    [timelineTime, lookbackHours, latestCompositeTime]
  );

  const markerPosition = useMemo(() => {
    const index = findClosestIntervalIndex(timeIntervals, selectedTime);
    if (index === -1) return 0;
    return intervalIndexToPercentage(index, timeIntervals.length);
  }, [timeIntervals, selectedTime]);

  const updateSelectedTime = useCallback(
    (time: dayjs.Dayjs) => {
      const roundedTime = roundToNearestTenMinutes(time);
      onSelectedTimeChange?.(roundedTime);
    },
    [onSelectedTimeChange]
  );

  const { isPlaying, pause, togglePlayback } = useTimelinePlayback({
    selectedTime: selectedTime,
    timeIntervals,
    isBuffering,
    onSelectTime: updateSelectedTime
  });

  const seekToClientX = useCallback(
    (clientX: number) => {
      if (!timelineRef.current || timeIntervals.length === 0) return;

      const rect = timelineRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;

      const percentage = (clientX - rect.left) / rect.width;
      const index = percentageToIntervalIndex(
        percentage,
        timeIntervals.length
      );
      const target = timeIntervals[index];
      if (!target) return;

      if (target.time.valueOf() !== selectedTime.valueOf()) {
        updateSelectedTime(target.time);
      }
    },
    [timeIntervals, selectedTime, updateSelectedTime]
  );

  // Marker pointer handlers
  const handleMarkerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isIgnoredPointerEvent(e)) return;

    e.stopPropagation();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    markerDragRef.current = { pointerId: e.pointerId };
    setIsDraggingMarker(true);
    pause();
  };

  const handleMarkerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (markerDragRef.current?.pointerId !== e.pointerId) return;

    e.stopPropagation();
    seekToClientX(e.clientX);
  };

  const endMarkerDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (markerDragRef.current?.pointerId !== e.pointerId) return;

    e.stopPropagation();
    markerDragRef.current = null;
    setIsDraggingMarker(false);
    releaseCaptureSafely(e.currentTarget, e.pointerId);
  };

  // Clear state if pointer capture is lost without pointerup/pointercancel
  const handleMarkerLostPointerCapture = (
    e: React.PointerEvent<HTMLDivElement>
  ) => {
    if (markerDragRef.current?.pointerId !== e.pointerId) return;

    markerDragRef.current = null;
    setIsDraggingMarker(false);
  };

  // Timeline pointer handlers
  const handleTimelinePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isIgnoredPointerEvent(e) || markerDragRef.current) return;

    suppressNextClickRef.current = false;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    timelineDragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startTimelineTime: timelineTime,
      startSelectedTime: selectedTime,
      hasMoved: false
    };
    setIsDraggingTimeline(true);
    pause();
  };

  const handleTimelinePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = timelineDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId || !timelineRef.current) return;

    const dragDeltaX = e.clientX - drag.startX;
    if (!drag.hasMoved && Math.abs(dragDeltaX) <= DRAG_THRESHOLD_PX) return;
    drag.hasMoved = true;

    const rect = timelineRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;

    const minutesShift = (dragDeltaX * lookbackHours * 60) / rect.width;
    const now = dayjs.utc();
    const rawEnd = drag.startTimelineTime.subtract(minutesShift, "minute");
    const roundedEnd = roundToNearestTenMinutes(rawEnd, now);
    const actualShiftMinutes = drag.startTimelineTime.diff(
      roundedEnd,
      "minute",
      true
    );
    const roundedSelected = roundToNearestTenMinutes(
      drag.startSelectedTime.subtract(actualShiftMinutes, "minute"),
      now
    );

    setTimelineTime((prev) =>
      prev.valueOf() === roundedEnd.valueOf() ? prev : roundedEnd
    );
    if (roundedSelected.valueOf() !== selectedTime.valueOf()) {
      updateSelectedTime(roundedSelected);
    }
  };

  const handleTimelinePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = timelineDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    const wasDrag = drag.hasMoved;
    timelineDragRef.current = null;
    setIsDraggingTimeline(false);
    suppressNextClickRef.current = true;
    releaseCaptureSafely(e.currentTarget, e.pointerId);

    if (!wasDrag) {
      seekToClientX(e.clientX);
    }
  };

  const handleTimelinePointerCancel = (
    e: React.PointerEvent<HTMLDivElement>
  ) => {
    const drag = timelineDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    timelineDragRef.current = null;
    setIsDraggingTimeline(false);
    suppressNextClickRef.current = false;
    releaseCaptureSafely(e.currentTarget, e.pointerId);
  };

  // Clear state if pointer capture is lost without pointerup/pointercancel
  const handleTimelineLostPointerCapture = (
    e: React.PointerEvent<HTMLDivElement>
  ) => {
    const drag = timelineDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    timelineDragRef.current = null;
    setIsDraggingTimeline(false);
    suppressNextClickRef.current = false;
  };

  // Supports programmatic clicks (without preceding pointer events)
  const handleTimelineClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }

    seekToClientX(e.clientX);
  };

  // Handle keyboard navigation and playback control
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target?.tagName === "INPUT" ||
        target?.tagName === "SELECT" ||
        target?.tagName === "TEXTAREA" ||
        isLookbackOpen
      ) {
        return;
      }

      if (e.key === " " || e.key === "Spacebar") {
        e.preventDefault();
        e.stopPropagation();
        togglePlayback();
        return;
      }

      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        e.stopPropagation();

        if (timeIntervals.length === 0) return;

        const currentIndex = findClosestIntervalIndex(
          timeIntervals,
          selectedTime
        );
        if (currentIndex === -1) return;

        const delta = e.key === "ArrowLeft" ? -1 : 1;
        const newIndex = Math.max(
          0,
          Math.min(currentIndex + delta, timeIntervals.length - 1)
        );
        const targetInterval = timeIntervals[newIndex];
        if (!targetInterval) return;

        updateSelectedTime(targetInterval.time);
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [
    selectedTime,
    timeIntervals,
    togglePlayback,
    updateSelectedTime,
    isLookbackOpen
  ]);

  // Close lookback dropdown when clicking outside or pressing Escape
  useEffect(() => {
    if (!isLookbackOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (
        lookbackDropdownRef.current &&
        !lookbackDropdownRef.current.contains(event.target as Node)
      ) {
        setIsLookbackOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setIsLookbackOpen(false);
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [isLookbackOpen]);

  // Handle datetime-local input change (UTC)
  const handleTimelineChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const rawValue = e.target.value;
    if (!rawValue) return;

    const parsed = dayjs.utc(rawValue);
    if (!parsed.isValid()) return;

    const rounded = roundToNearestTenMinutes(parsed, dayjs.utc());

    setTimelineTime(rounded);
    updateSelectedTime(rounded);
  };

  // Shift timeline window if selectedTime moves outside it
  useEffect(() => {
    const roundedSelected = roundToNearestTenMinutes(selectedTime, dayjs.utc());
    if (
      roundedSelected.isBefore(startTime) ||
      roundedSelected.isAfter(timelineTime)
    ) {
      setTimelineTime((prev) =>
        prev.valueOf() === roundedSelected.valueOf() ? prev : roundedSelected
      );
    }
  }, [selectedTime, startTime, timelineTime]);

  // Notify parent component of time range change
  useEffect(() => {
    onTimeRangeChange?.(startTime, timelineTime);
  }, [startTime, timelineTime, onTimeRangeChange]);

  return (
    <div className="time-range-selector">
      <div className="time-controls-container">
        <div className="time-controls">
          {/* Play/Pause button */}
          <button
            type="button"
            className={`play-button ${isPlaying ? "playing" : ""}`}
            onClick={togglePlayback}
          >
            {isPlaying ? "Pause" : "Play"}
          </button>

          {/* Lookback hours selector */}
          <div className="lookback-wrapper" ref={lookbackDropdownRef}>
            <button
              type="button"
              className="lookback-button"
              aria-expanded={isLookbackOpen}
              onClick={() => setIsLookbackOpen((open) => !open)}
            >
              Last {lookbackHours} hours
              <ChevronDown size={14} className="dropdown-icon" />
            </button>
            {isLookbackOpen && (
              <div className="lookback-dropdown">
                {LOOKBACK_OPTIONS.map((hours) => (
                  <button
                    key={hours}
                    type="button"
                    aria-pressed={lookbackHours === hours}
                    className={`lookback-option ${
                      lookbackHours === hours ? "selected" : ""
                    }`}
                    onClick={() => {
                      setLookbackHours(hours);
                      setIsLookbackOpen(false);
                    }}
                  >
                    Last {hours} hours
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Datetime picker */}
          <div className="datetime-picker">
            <input
              type="datetime-local"
              value={formatDateTimeInput(timelineTime)}
              onChange={handleTimelineChange}
              max={formatDateTimeInput(dayjs.utc())}
            />
          </div>
        </div>
      </div>

      <div className="timeline-container">
        <div
          ref={timelineRef}
          className={`timeline ${isDraggingTimeline ? "dragging" : ""}`}
          onClick={handleTimelineClick}
          onPointerDown={handleTimelinePointerDown}
          onPointerMove={handleTimelinePointerMove}
          onPointerUp={handleTimelinePointerUp}
          onPointerCancel={handleTimelinePointerCancel}
          onLostPointerCapture={handleTimelineLostPointerCapture}
        >
          {/* Render tick marks and labels */}
          {timeIntervals.map((interval, index) => {
            const position =
              timeIntervals.length > 1
                ? intervalIndexToPercentage(index, timeIntervals.length)
                : 50;

            return (
              <div
                key={interval.time.valueOf()}
                className={`time-interval ${
                  interval.isAfterLatest ? "after-latest" : ""
                }`}
                style={{
                  left: `${position}%`
                }}
              >
                {/* Date label for midnight (inside the timeline) */}
                {interval.dateLabel && (
                  <div className="date-label">{interval.dateLabel}</div>
                )}

                {/* Tick container for vertical centering */}
                <div className="tick-container">
                  <div
                    className={`tick-mark ${interval.isHour ? "hour" : ""}`}
                  ></div>
                </div>

                {/* Hour label (below the tick) */}
                {interval.isHour && (
                  <div className="time-label">{interval.label}</div>
                )}
              </div>
            );
          })}

          {/* Overlay for darkening left side when Ctrl is pressed */}
          {isCtrlPressed && timeIntervals.length > 0 && (
            <div
              className="timeline-overlay"
              style={{
                left: "0%",
                width: `${markerPosition}%`
              }}
            />
          )}

          {/* Selected time marker with time display above */}
          {timeIntervals.length > 0 && (
            <div
              className={`time-marker ${isPlaying ? "playing" : ""} ${
                isDraggingMarker ? "dragging" : ""
              }`}
              style={{ left: `${markerPosition}%` }}
              onPointerDown={handleMarkerPointerDown}
              onPointerMove={handleMarkerPointerMove}
              onPointerUp={endMarkerDrag}
              onPointerCancel={endMarkerDrag}
              onLostPointerCapture={handleMarkerLostPointerCapture}
            >
              {/* Time display above the marker */}
              <div className="marker-label">
                {formatFullDateTime(selectedTime)}
              </div>

              {/* Triangle pointer */}
              <div className="marker-pointer"></div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
