import { describe, expect, it } from "vitest";
import { formatComposite } from "../../utils/format-utils";

describe("formatComposite", () => {
  it("title-cases underscore-separated names", () => {
    expect(formatComposite("day_microphysics")).toBe("Day Microphysics");
    expect(formatComposite("true_color")).toBe("True Color");
  });

  it("upper-cases short segments as acronyms", () => {
    expect(formatComposite("ir_clouds")).toBe("IR Clouds");
  });

  it("falls back to N/A for a missing name", () => {
    expect(formatComposite(undefined)).toBe("N/A");
    expect(formatComposite("")).toBe("N/A");
  });
});
