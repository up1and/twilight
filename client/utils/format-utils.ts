/**
 * Format a composite key for display, e.g. "day_microphysics" ->
 * "Day Microphysics". Segments of two characters or fewer are treated as
 * acronyms ("ir_clouds" -> "IR Clouds").
 */
export function formatComposite(name: string | undefined): string {
  if (!name) return "N/A";
  return name
    .split("_")
    .map((segment) =>
      segment.length <= 2
        ? segment.toUpperCase()
        : segment.charAt(0).toUpperCase() + segment.slice(1).toLowerCase()
    )
    .join(" ");
}
