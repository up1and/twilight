import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import { useState } from "react";
import TimeRangeSelector from "../../components/time-range-selector";

dayjs.extend(utc);

function mockRect(element: HTMLElement, width = 360, left = 100) {
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue({
    x: left,
    y: 0,
    left,
    top: 0,
    right: left + width,
    bottom: 48,
    width,
    height: 48,
    toJSON: () => ({})
  });
}

function ControlledSelector({
  initialTime,
  latestCompositeTime,
  isBuffering = false,
  onSelectedTimeChange,
  onTimeRangeChange
}: {
  initialTime: dayjs.Dayjs;
  latestCompositeTime?: dayjs.Dayjs;
  isBuffering?: boolean;
  onSelectedTimeChange?: (time: dayjs.Dayjs) => void;
  onTimeRangeChange?: (start: dayjs.Dayjs, end: dayjs.Dayjs) => void;
}) {
  const [selectedTime, setSelectedTime] = useState(initialTime);
  return (
    <TimeRangeSelector
      selectedTime={selectedTime}
      latestCompositeTime={latestCompositeTime}
      isBuffering={isBuffering}
      onSelectedTimeChange={(next) => {
        setSelectedTime(next);
        onSelectedTimeChange?.(next);
      }}
      onTimeRangeChange={onTimeRangeChange}
    />
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(Date.UTC(2025, 3, 20, 12, 0, 0)));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("TimeRangeSelector", () => {
  it("renders UTC time labels and notifies onTimeRangeChange", () => {
    const onTimeRangeChange = vi.fn();
    const initial = dayjs.utc("2025-04-20T10:00:00Z");

    render(
      <TimeRangeSelector
        selectedTime={initial}
        onTimeRangeChange={onTimeRangeChange}
      />
    );

    expect(screen.getByText("2025-04-20 10:00")).toBeInTheDocument();
    expect(screen.getByText("04:00")).toBeInTheDocument();
    expect(screen.getByText("10:00")).toBeInTheDocument();

    expect(onTimeRangeChange).toHaveBeenCalledTimes(1);
    const [start, end] = onTimeRangeChange.mock.calls[0];
    expect(start.isUTC()).toBe(true);
    expect(end.isUTC()).toBe(true);
    expect(start.format("YYYY-MM-DD HH:mm")).toBe("2025-04-20 04:00");
    expect(end.format("YYYY-MM-DD HH:mm")).toBe("2025-04-20 10:00");
  });

  it("normalizes a local-mode selectedTime into UTC display", () => {
    const localTime = dayjs(Date.UTC(2025, 3, 20, 4, 0, 0));

    render(<TimeRangeSelector selectedTime={localTime} />);

    expect(screen.getByText("2025-04-20 04:00")).toBeInTheDocument();
  });

  it("seeks symmetrically to the nearest interval on click", () => {
    const onSelectedTimeChange = vi.fn();
    const { container } = render(
      <TimeRangeSelector
        selectedTime={dayjs.utc("2025-04-20T10:00:00Z")}
        onSelectedTimeChange={onSelectedTimeChange}
      />
    );

    const timeline = container.querySelector<HTMLElement>(".timeline")!;
    mockRect(timeline, 360, 100);

    // 6 hours = 36 intervals of 10 min (10px per interval).
    // Click at 100 + 184px (closest to index 18 = 07:00, NOT 19).
    fireEvent.click(timeline, { clientX: 284 });
    expect(onSelectedTimeChange.mock.calls[0][0].format("HH:mm")).toBe("07:00");

    // Click at 100 + 186px (closest to index 19 = 07:10).
    fireEvent.click(timeline, { clientX: 286 });
    expect(onSelectedTimeChange.mock.calls[1][0].format("HH:mm")).toBe("07:10");
  });

  it("drags the marker with pointer events, pauses playback, and resets on pointerCancel", () => {
    const onSelectedTimeChange = vi.fn();
    const { container } = render(
      <ControlledSelector
        initialTime={dayjs.utc("2025-04-20T09:00:00Z")}
        onSelectedTimeChange={onSelectedTimeChange}
      />
    );

    const timeline = container.querySelector<HTMLElement>(".timeline")!;
    const marker = container.querySelector<HTMLElement>(".time-marker")!;
    mockRect(timeline, 360, 0);

    // Start playback first to confirm marker drag pauses it
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    expect(screen.getByRole("button", { name: "Pause" })).toBeInTheDocument();

    // Ignore right-click mouse pointer events
    fireEvent.pointerDown(marker, {
      pointerId: 1,
      pointerType: "mouse",
      button: 2,
      isPrimary: true,
      clientX: 300
    });
    expect(marker).not.toHaveClass("dragging");

    // Ignore non-primary pointer events
    fireEvent.pointerDown(marker, {
      pointerId: 2,
      pointerType: "touch",
      isPrimary: false,
      clientX: 300
    });
    expect(marker).not.toHaveClass("dragging");

    // Start valid primary drag
    fireEvent.pointerDown(marker, {
      pointerId: 3,
      pointerType: "touch",
      isPrimary: true,
      clientX: 360
    });
    expect(marker).toHaveClass("dragging");
    expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();

    fireEvent.pointerMove(marker, {
      pointerId: 3,
      pointerType: "touch",
      clientX: 180
    });
    expect(screen.getByText("2025-04-20 06:00")).toBeInTheDocument();

    // pointerCancel cleanly exits dragging state
    fireEvent.pointerCancel(marker, { pointerId: 3, pointerType: "touch" });
    expect(marker).not.toHaveClass("dragging");
  });

  it("drags the timeline, clamps cleanly at UTC now, and suppresses spurious post-drag click", () => {
    const onSelectedTimeChange = vi.fn();
    const onTimeRangeChange = vi.fn();
    const { container } = render(
      <ControlledSelector
        initialTime={dayjs.utc("2025-04-20T10:00:00Z")}
        onSelectedTimeChange={onSelectedTimeChange}
        onTimeRangeChange={onTimeRangeChange}
      />
    );

    const timeline = container.querySelector<HTMLElement>(".timeline")!;
    const input = container.querySelector<HTMLInputElement>(
      'input[type="datetime-local"]'
    )!;
    mockRect(timeline, 360, 0);

    // Drag right by 60px (+1 hour earlier) -> timeline ends at 09:00
    fireEvent.pointerDown(timeline, {
      pointerId: 10,
      pointerType: "mouse",
      button: 0,
      isPrimary: true,
      clientX: 200
    });
    fireEvent.pointerMove(timeline, {
      pointerId: 10,
      pointerType: "mouse",
      clientX: 260
    });
    fireEvent.pointerUp(timeline, {
      pointerId: 10,
      pointerType: "mouse",
      clientX: 260
    });

    expect(input).toHaveValue("2025-04-20T09:00");
    expect(screen.getByText("2025-04-20 09:00")).toBeInTheDocument();

    // Subsequent browser click event after drag must be suppressed
    const callsAfterDrag = onSelectedTimeChange.mock.calls.length;
    fireEvent.click(timeline, { clientX: 50 });
    expect(onSelectedTimeChange.mock.calls.length).toBe(callsAfterDrag);

    // Drag far left past UTC "now" (12:00) -> must clamp cleanly to 12:00
    fireEvent.pointerDown(timeline, {
      pointerId: 11,
      pointerType: "touch",
      isPrimary: true,
      clientX: 300
    });
    fireEvent.pointerMove(timeline, {
      pointerId: 11,
      pointerType: "touch",
      clientX: -300
    });
    fireEvent.pointerUp(timeline, {
      pointerId: 11,
      pointerType: "touch",
      clientX: -300
    });

    expect(input).toHaveValue("2025-04-20T12:00");
  });

  it("updates both timeline and selected time on datetime-local change as UTC, clamps future dates, and ignores empty input", () => {
    const onSelectedTimeChange = vi.fn();
    const { container } = render(
      <ControlledSelector
        initialTime={dayjs.utc("2025-04-20T10:00:00Z")}
        onSelectedTimeChange={onSelectedTimeChange}
      />
    );

    const input = container.querySelector<HTMLInputElement>(
      'input[type="datetime-local"]'
    )!;

    // Pick a time inside the current 04:00-10:00 UTC window
    fireEvent.change(input, { target: { value: "2025-04-20T08:14" } });
    expect(input).toHaveValue("2025-04-20T08:10");
    expect(screen.getByText("2025-04-20 08:10")).toBeInTheDocument();
    expect(onSelectedTimeChange.mock.calls[0][0].isUTC()).toBe(true);

    // Pick a future time -> clamped to UTC now (12:00)
    fireEvent.change(input, { target: { value: "2025-04-20T15:30" } });
    expect(input).toHaveValue("2025-04-20T12:00");
    expect(screen.getByText("2025-04-20 12:00")).toBeInTheDocument();

    // Empty value is safely ignored
    const callsBeforeEmpty = onSelectedTimeChange.mock.calls.length;
    fireEvent.change(input, { target: { value: "" } });
    expect(onSelectedTimeChange.mock.calls.length).toBe(callsBeforeEmpty);
  });

  it("switches lookback hours and closes dropdown on Escape or outside click", () => {
    const onTimeRangeChange = vi.fn();
    const { container } = render(
      <TimeRangeSelector
        selectedTime={dayjs.utc("2025-04-20T10:00:00Z")}
        onTimeRangeChange={onTimeRangeChange}
      />
    );

    const button = screen.getByRole("button", { name: "Last 6 hours" });
    expect(button).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");

    // Options are real buttons, so they are keyboard focusable and operable
    const options = Array.from(
      container.querySelectorAll<HTMLButtonElement>(".lookback-option")
    );
    expect(options).toHaveLength(3);
    expect(options.every((el) => el.tagName === "BUTTON")).toBe(true);
    expect(options.every((el) => el.type === "button")).toBe(true);
    expect(options[0]).toHaveAttribute("aria-pressed", "true");
    expect(options[1]).toHaveAttribute("aria-pressed", "false");
    expect(options[2]).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(screen.getByText("Last 12 hours"));
    expect(
      screen.getByRole("button", { name: "Last 12 hours" })
    ).toBeInTheDocument();

    const lastCall =
      onTimeRangeChange.mock.calls[onTimeRangeChange.mock.calls.length - 1];
    expect(lastCall[0].format("YYYY-MM-DD HH:mm")).toBe("2025-04-19 22:00");
    expect(lastCall[1].format("YYYY-MM-DD HH:mm")).toBe("2025-04-20 10:00");

    // Reopen and close with Escape
    fireEvent.click(screen.getByRole("button", { name: "Last 12 hours" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByText("Last 24 hours")).not.toBeInTheDocument();

    // Reopen and close with outside click
    fireEvent.click(screen.getByRole("button", { name: "Last 12 hours" }));
    fireEvent.mouseDown(document.body);
    expect(screen.queryByText("Last 24 hours")).not.toBeInTheDocument();
  });

  it("supports keyboard arrow navigation even when selectedTime is off-grid and ignores space inside input", () => {
    const onSelectedTimeChange = vi.fn();
    const { container } = render(
      <ControlledSelector
        initialTime={dayjs.utc("2025-04-20T09:03:00Z")}
        onSelectedTimeChange={onSelectedTimeChange}
      />
    );

    // Closest interval to 09:03 is 09:00 (end of window) -> ArrowLeft steps to 08:50, then ArrowRight returns to 09:00
    fireEvent.keyDown(document, { key: "ArrowLeft" });
    expect(screen.getByText("2025-04-20 08:50")).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "ArrowRight" });
    expect(screen.getByText("2025-04-20 09:00")).toBeInTheDocument();

    // Space inside datetime input must not toggle playback
    const input = container.querySelector<HTMLInputElement>(
      'input[type="datetime-local"]'
    )!;
    fireEvent.keyDown(input, { key: " " });
    expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();

    // Space on document toggles playback
    fireEvent.keyDown(document, { key: " " });
    expect(screen.getByRole("button", { name: "Pause" })).toBeInTheDocument();
  });

  it("advances playback every 500ms, restarts from beginning at end, and handles buffering timeout", () => {
    const { rerender } = render(
      <ControlledSelector initialTime={dayjs.utc("2025-04-20T10:00:00Z")} />
    );

    // At the end of the timeline: clicking Play restarts from 04:00
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    expect(screen.getByText("2025-04-20 04:00")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.getByText("2025-04-20 04:10")).toBeInTheDocument();

    // Enable buffering: playback should wait before advancing
    rerender(
      <ControlledSelector
        initialTime={dayjs.utc("2025-04-20T04:10:00Z")}
        isBuffering={true}
      />
    );

    act(() => {
      vi.advanceTimersByTime(2500);
    });
    expect(screen.getByText("2025-04-20 04:10")).toBeInTheDocument();

    // After 3000ms buffering timeout + 500ms step, playback forces advance
    act(() => {
      vi.advanceTimersByTime(1100);
    });
    expect(screen.getByText("2025-04-20 04:20")).toBeInTheDocument();
  });

  it("shows Ctrl overlay when Control is held and hides it on window blur", () => {
    const { container } = render(
      <TimeRangeSelector selectedTime={dayjs.utc("2025-04-20T10:00:00Z")} />
    );

    expect(container.querySelector(".timeline-overlay")).toBeNull();

    fireEvent.keyDown(window, { key: "Control" });
    expect(container.querySelector(".timeline-overlay")).not.toBeNull();

    fireEvent.blur(window);
    expect(container.querySelector(".timeline-overlay")).toBeNull();
  });

  it("never overshoots UTC now when rounding or dragging at :07 (clamps to :00, not :10)", () => {
    // Off the ten-minute boundary: 12:07 naively rounds up to the future 12:10
    vi.setSystemTime(new Date(Date.UTC(2025, 3, 20, 12, 7, 30)));

    const { container } = render(
      <ControlledSelector initialTime={dayjs.utc("2025-04-20T10:00:00Z")} />
    );

    const timeline = container.querySelector<HTMLElement>(".timeline")!;
    const input = container.querySelector<HTMLInputElement>(
      'input[type="datetime-local"]'
    )!;
    mockRect(timeline, 360, 0);

    // A past time whose nearest mark (12:10) lies in the future -> round down to 12:00
    fireEvent.change(input, { target: { value: "2025-04-20T12:06" } });
    expect(input).toHaveValue("2025-04-20T12:00");
    expect(screen.getByText("2025-04-20 12:00")).toBeInTheDocument();

    // Future input clamps to now and rounds down -> 12:00, never 12:10
    fireEvent.change(input, { target: { value: "2025-04-20T15:30" } });
    expect(input).toHaveValue("2025-04-20T12:00");

    // Dragging left (toward now) past the limit must also stop at 12:00
    fireEvent.pointerDown(timeline, {
      pointerId: 20,
      pointerType: "mouse",
      button: 0,
      isPrimary: true,
      clientX: 300
    });
    fireEvent.pointerMove(timeline, {
      pointerId: 20,
      pointerType: "mouse",
      clientX: -100
    });
    fireEvent.pointerUp(timeline, {
      pointerId: 20,
      pointerType: "mouse",
      clientX: -100
    });
    expect(input).toHaveValue("2025-04-20T12:00");
    expect(screen.queryByText("2025-04-20 12:10")).not.toBeInTheDocument();
  });

  it("recovers when pointer capture is lost without pointerup/pointercancel", () => {
    const { container } = render(
      <ControlledSelector initialTime={dayjs.utc("2025-04-20T09:00:00Z")} />
    );

    const timeline = container.querySelector<HTMLElement>(".timeline")!;
    const marker = container.querySelector<HTMLElement>(".time-marker")!;
    const input = container.querySelector<HTMLInputElement>(
      'input[type="datetime-local"]'
    )!;
    mockRect(timeline, 360, 0);

    // Marker loses capture mid-drag -> exits dragging and unblocks timeline drag
    fireEvent.pointerDown(marker, {
      pointerId: 30,
      pointerType: "touch",
      isPrimary: true,
      clientX: 300
    });
    expect(marker).toHaveClass("dragging");

    fireEvent.lostPointerCapture(marker, { pointerId: 30 });
    expect(marker).not.toHaveClass("dragging");

    // Timeline drag still works (stale markerDragRef would otherwise block it)
    fireEvent.pointerDown(timeline, {
      pointerId: 31,
      pointerType: "mouse",
      button: 0,
      isPrimary: true,
      clientX: 200
    });
    fireEvent.pointerMove(timeline, {
      pointerId: 31,
      pointerType: "mouse",
      clientX: 260
    });
    fireEvent.pointerUp(timeline, {
      pointerId: 31,
      pointerType: "mouse",
      clientX: 260
    });
    expect(input).toHaveValue("2025-04-20T08:00");

    // Timeline lost capture exits dragging state too
    fireEvent.pointerDown(timeline, {
      pointerId: 32,
      pointerType: "touch",
      isPrimary: true,
      clientX: 100
    });
    expect(timeline).toHaveClass("dragging");

    fireEvent.lostPointerCapture(timeline, { pointerId: 32 });
    expect(timeline).not.toHaveClass("dragging");
  });
});
