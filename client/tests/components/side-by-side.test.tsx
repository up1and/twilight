import { fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SideBySide from "../../components/side-by-side";
import type { TimeDimensionLayerHandles } from "../../components/time-dimension-layer";

const h = vi.hoisted(() => {
  const handlers: Record<string, (() => void)[]> = {};
  let draggingEnabled = true;

  const map = {
    dragging: {
      enabled: vi.fn(() => draggingEnabled),
      disable: vi.fn(() => {
        draggingEnabled = false;
      }),
      enable: vi.fn(() => {
        draggingEnabled = true;
      })
    },
    getSize: vi.fn(() => ({ x: 100, y: 100 })),
    containerPointToLayerPoint: vi.fn(() => ({ x: 0, y: 0 })),
    on: vi.fn((event: string, handler: () => void) => {
      (handlers[event] ??= []).push(handler);
    }),
    off: vi.fn((event: string, handler: () => void) => {
      handlers[event] = (handlers[event] ?? []).filter(
        (entry) => entry !== handler
      );
    }),
    fire(event: string) {
      for (const handler of [...(handlers[event] ?? [])]) handler();
    }
  };

  return {
    map,
    reset() {
      draggingEnabled = true;
      for (const key of Object.keys(handlers)) delete handlers[key];
    }
  };
});

vi.mock("react-leaflet", () => ({ useMap: () => h.map }));

const layerHandle: TimeDimensionLayerHandles = {
  getCurrentLayer: () => null,
  getCachedLayers: () => []
};

function renderSideBySide() {
  return render(
    <SideBySide leftLayer={layerHandle} rightLayer={layerHandle} />
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  h.reset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("SideBySide", () => {
  it("re-enables map dragging when unmounted mid-drag", () => {
    const { container, unmount } = renderSideBySide();
    const divider = container.querySelector(".side-by-side-divider")!;

    fireEvent.mouseDown(divider);
    expect(h.map.dragging.disable).toHaveBeenCalledTimes(1);
    expect(h.map.dragging.enabled()).toBe(false);

    unmount();

    expect(h.map.dragging.enable).toHaveBeenCalledTimes(1);
    expect(h.map.dragging.enabled()).toBe(true);
  });

  it("cancels the pending clip updates on unmount", () => {
    const { unmount } = renderSideBySide();

    // layeradd schedules a deferred clip update via requestAnimationFrame
    h.map.fire("layeradd");

    unmount();
    vi.advanceTimersByTime(200);

    expect(h.map.getSize).not.toHaveBeenCalled();
  });
});
