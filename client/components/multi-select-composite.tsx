import { useState, useRef, useEffect } from "react";
import type React from "react";
import { ChevronDown, Check, Sun, Moon } from "lucide-react";

import type { CompositeType, AvailabilityType } from "../utils/types";
import { formatComposite } from "../utils/format-utils";
import { useModifierKey } from "../hooks/use-modifier-key";
import "./multi-select-composite.css";

interface MultiSelectCompositeProps {
  options: CompositeType[];
  selectedOptions: CompositeType[];
  onChange: (selected: CompositeType[]) => void;
  maxSelections?: number;
  availability?: Record<string, AvailabilityType>;
}

const iconFor = (type?: AvailabilityType) => {
  switch (type) {
    case "day":
      return <Sun size={10} className="availability-icon" />;
    case "night":
      return <Moon size={10} className="availability-icon" />;
    default:
      return null;
  }
};

export default function MultiSelectComposite({
  options,
  selectedOptions,
  onChange,
  maxSelections = 2,
  availability = {}
}: MultiSelectCompositeProps) {
  const [isSelectOpen, setIsSelectOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const isCtrlPressed = useModifierKey("Control");

  // Handle selection toggle
  const toggleOption = (option: CompositeType, e: React.MouseEvent) => {
    // If Ctrl is pressed, handle multi-select
    if (isCtrlPressed || e.ctrlKey) {
      if (selectedOptions.includes(option)) {
        // Only allow deselection if more than one option is selected
        // This ensures at least one option is always selected
        if (selectedOptions.length > 1) {
          onChange(selectedOptions.filter((item) => item !== option));
        }
      } else if (selectedOptions.length < maxSelections) {
        // Add option if under max selections
        onChange([...selectedOptions, option]);
      }
    } else {
      // Single select mode - just select this option if it's not already selected
      if (!selectedOptions.includes(option)) {
        onChange([option]);
      }
    }
  };

  // Close dropdown when clicking outside or pressing Escape
  useEffect(() => {
    if (!isSelectOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(event.target as Node)
      ) {
        setIsSelectOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault(); // Prevent page scrolling
        event.stopPropagation(); // Prevent event bubbling
        setIsSelectOpen(false);
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [isSelectOpen]);

  return (
    <div className="multi-select-composite" ref={dropdownRef}>
      <button
        type="button"
        className="multi-select-button"
        onClick={() => setIsSelectOpen(!isSelectOpen)}
        aria-haspopup="listbox"
        aria-expanded={isSelectOpen}
      >
        <span className="selected-content">
          {selectedOptions.map((opt, i) => (
            <span key={opt} className="selected-item">
              <span>{formatComposite(opt)}</span>
              {i < selectedOptions.length - 1 && <span className="sep">,</span>}
            </span>
          ))}
        </span>
        <ChevronDown size={14} className="dropdown-icon" />
      </button>

      {isSelectOpen && (
        <div className="multi-select-dropdown" role="listbox">
          {options.map((option) => (
            <button
              type="button"
              role="option"
              aria-selected={selectedOptions.includes(option)}
              key={option}
              className={`multi-select-option ${
                selectedOptions.includes(option) ? "selected" : ""
              }`}
              onClick={(e) => toggleOption(option, e)}
            >
              <span>{formatComposite(option)}</span>
              {iconFor(availability[option])}
              <span
                className={
                  selectedOptions.includes(option)
                    ? "check-mark"
                    : "check-mark check-hidden"
                }
              >
                <Check size={14} strokeWidth={2.5} />
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
