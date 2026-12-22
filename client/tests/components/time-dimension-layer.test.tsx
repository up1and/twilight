import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import TimeDimensionLayer from "../../components/time-dimension-layer";

dayjs.extend(utc);

const h = vi.hoisted(() => {
  class FakeTileLayer {
    url: string;
    handlers: Record<string, (() => void)[]> = {};
    opacity = 0;
    zIndex = 0;
    added = false;

    constructor(url: string) {
      this.url = url;
    }

    on(event: string, handler: () => void) {
      (this.handlers[event] ??= []).push(handler);
      return this;
    }

    addTo() {
      this.added = true;
      return this;
    }

    setOpacity(value: number) {
      this.opacity = value;
      return this;
    }

    setZIndex(value: number) {
      this.zIndex = value;
      return this;
    }

    fire(event: string) {
      for (const handler of this.handlers[event] ?? []) handler();
    }
  }

  class FakeMap {
    handlers: Record<string, (() => void)[]> = {};
    layers = new Set<unknown>();

    on(event: string, handler: () => void) {
      (this.handlers[event] ??= []).push(handler);
    }

    off(event: string, handler: () => void) {
      this.handlers[event] = (this.handlers[event] ?? []).filter(
        (entry) => entry !== handler
      );
    }

    addLayer(layer: unknown) {
      this.layers.add(layer);
    }

    removeLayer(layer: unknown) {
      this.layers.delete(layer);
    }

    hasLayer(layer: unknown) {
      return this.layers.has(layer);
    }

    fire(event: string) {
      for (const handler of [...(this.handlers[event] ?? [])]) handler();
    }
  }

  const map = new FakeMap();
  const layers: FakeTileLayer[] = [];
  const tileLayer = vi.fn((url: string) => {
    const layer = new FakeTileLayer(url);
    layers.push(layer);
    return layer;
  });

  return { map, layers, tileLayer };
});

vi.mock("react-leaflet", () => ({ useMap: () => h.map }));

vi.mock("leaflet", () => ({
  default: { tileLayer: h.tileLayer }
}));

const urlTemplate = "https://tiles.test/{time}/{z}/{x}/{y}.png";
const currentTime = dayjs.utc("2025-04-20T04:00:00Z");

beforeEach(() => {
  h.layers.length = 0;
  h.map.handlers = {};
  h.map.layers.clear();
  h.tileLayer.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("TimeDimensionLayer", () => {
  it("does not mark the whole layer as errored when a single tile fails", () => {
    const onBufferingChange = vi.fn();

    render(
      <TimeDimensionLayer
        urlTemplate={urlTemplate}
        currentTime={currentTime}
        timelineTime={currentTime}
        onBufferingChange={onBufferingChange}
      />
    );

    const [current] = h.layers;

    act(() => current.fire("loading"));
    expect(onBufferingChange).toHaveBeenCalledWith(true);

    // One tile fails while the rest are still in flight.
    act(() => current.fire("tileerror"));
    expect(onBufferingChange).not.toHaveBeenCalledWith(false);

    // Leaflet fires `load` once every tile settled, errored ones included.
    act(() => {
      current.fire("tileload");
      current.fire("load");
    });
    expect(onBufferingChange).toHaveBeenLastCalledWith(false);
  });

  it("marks a layer as errored only when none of its tiles loaded", () => {
    const onBufferingChange = vi.fn();
    const timelineTime = currentTime.add(20, "minute");

    render(
      <TimeDimensionLayer
        urlTemplate={urlTemplate}
        currentTime={currentTime}
        timelineTime={timelineTime}
        onBufferingChange={onBufferingChange}
      />
    );

    // Creation order: current 04:00, then preloads 04:10 and 03:50.
    const [current, next] = h.layers;

    // Every tile of the preloaded 04:10 layer fails.
    act(() => {
      next.fire("tileerror");
      next.fire("load");
    });

    act(() => current.fire("loading"));
    act(() => current.fire("load"));

    // The failed neighbour counts as settled, so buffering can stop.
    expect(onBufferingChange).toHaveBeenLastCalledWith(false);
  });

  it("does not report buffering for preloaded adjacent layers", () => {
    const onBufferingChange = vi.fn();
    const timelineTime = currentTime.add(20, "minute");

    render(
      <TimeDimensionLayer
        urlTemplate={urlTemplate}
        currentTime={currentTime}
        timelineTime={timelineTime}
        onBufferingChange={onBufferingChange}
      />
    );

    const [current, next, previous] = h.layers;

    act(() => {
      next.fire("loading");
      previous.fire("loading");
    });
    expect(onBufferingChange).not.toHaveBeenCalled();

    act(() => {
      next.fire("tileload");
      next.fire("load");
      previous.fire("load");
    });
    expect(onBufferingChange).not.toHaveBeenCalled();

    // Only the layer on screen drives the indicator.
    act(() => current.fire("loading"));
    expect(onBufferingChange).toHaveBeenLastCalledWith(true);
    act(() => current.fire("tileload"));
    act(() => current.fire("load"));
    expect(onBufferingChange).toHaveBeenLastCalledWith(false);
  });

  it("reports buffering when switching to a preloaded layer that is still loading", () => {
    const onBufferingChange = vi.fn();
    const timelineTime = currentTime.add(20, "minute");

    const { rerender } = render(
      <TimeDimensionLayer
        urlTemplate={urlTemplate}
        currentTime={currentTime}
        timelineTime={timelineTime}
        onBufferingChange={onBufferingChange}
      />
    );

    rerender(
      <TimeDimensionLayer
        urlTemplate={urlTemplate}
        currentTime={currentTime.add(10, "minute")}
        timelineTime={timelineTime}
        onBufferingChange={onBufferingChange}
      />
    );

    expect(onBufferingChange).toHaveBeenCalledWith(true);
  });
});
