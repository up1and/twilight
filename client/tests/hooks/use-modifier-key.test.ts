import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useModifierKey } from "../../hooks/use-modifier-key";

describe("useModifierKey", () => {
  it("tracks keydown and keyup for the target modifier key", () => {
    const { result } = renderHook(() => useModifierKey("Control"));
    expect(result.current).toBe(false);

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift" }));
    });
    expect(result.current).toBe(false);

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Control" }));
    });
    expect(result.current).toBe(true);

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keyup", { key: "Control" }));
    });
    expect(result.current).toBe(false);
  });

  it("resets on window blur to avoid stuck modifier keys", () => {
    const { result } = renderHook(() => useModifierKey("Control"));

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Control" }));
    });
    expect(result.current).toBe(true);

    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(result.current).toBe(false);
  });

  it("resets when the document becomes hidden", () => {
    const { result } = renderHook(() => useModifierKey("Control"));

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Control" }));
    });
    expect(result.current).toBe(true);

    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => true
    });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(result.current).toBe(false);

    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => false
    });
  });

  it("removes listeners on unmount", () => {
    const winRemove = vi.spyOn(window, "removeEventListener");
    const docRemove = vi.spyOn(document, "removeEventListener");

    const { unmount } = renderHook(() => useModifierKey("Control"));
    unmount();

    expect(winRemove).toHaveBeenCalledWith("keydown", expect.any(Function));
    expect(winRemove).toHaveBeenCalledWith("keyup", expect.any(Function));
    expect(winRemove).toHaveBeenCalledWith("blur", expect.any(Function));
    expect(docRemove).toHaveBeenCalledWith(
      "visibilitychange",
      expect.any(Function)
    );

    winRemove.mockRestore();
    docRemove.mockRestore();
  });
});
