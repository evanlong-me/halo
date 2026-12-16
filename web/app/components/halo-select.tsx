"use client";

import { Select } from "@base-ui/react/select";
import { CheckIcon } from "./halo-logo";

export interface HaloSelectOption<T extends string> {
  value: T;
  label: string;
}

function ChevronDownMini({ className = "h-3.5 w-3.5" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M4.25 6.25 8 10l3.75-3.75" />
    </svg>
  );
}

/**
 * Botanical sunlit Select built on @base-ui/react/select.
 * Styled to harmonize with Halo's open sky-and-meadow frosted glass aesthetic.
 */
export function HaloSelect<T extends string>({
  value,
  onValueChange,
  options,
  prefix,
  ariaLabel,
  tone = "sky",
  disabled = false,
}: {
  value: T;
  onValueChange: (next: T) => void;
  options: readonly HaloSelectOption<T>[];
  prefix?: string;
  ariaLabel: string;
  tone?: "sky" | "light";
  disabled?: boolean;
}) {
  const isSky = tone === "sky";
  const selectedOption = options.find((o) => o.value === value) ?? options[0];

  return (
    <Select.Root
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (typeof next === "string") {
          onValueChange(next as T);
        }
      }}
    >
      <Select.Trigger
        aria-label={ariaLabel}
        className={`group flex h-10 w-full cursor-pointer items-center justify-between gap-2 rounded-full px-3.5 text-[13.5px] outline-none select-none transition-[background-color,box-shadow,color] duration-150 disabled:cursor-not-allowed disabled:opacity-60 ${
          isSky
            ? "bg-white/88 text-[#161b18] shadow-[0_10px_28px_-12px_rgba(12,32,26,0.28),0_0_0_0.5px_rgba(255,255,255,0.92)] backdrop-blur-xl hover:bg-white data-popup-open:bg-white data-popup-open:ring-1 data-popup-open:ring-[#236c4e]/45"
            : "bg-white/92 text-[#161b18] shadow-[0_8px_22px_-12px_rgba(20,38,28,0.14),0_0_0_0.5px_rgba(35,108,78,0.16)] backdrop-blur-xl hover:bg-white data-popup-open:ring-1 data-popup-open:ring-[#236c4e]/45"
        }`}
      >
        <span className="flex min-w-0 items-center gap-2">
          {prefix ? (
            <span className="shrink-0 text-[12px] font-medium text-[#236c4e]/85">{prefix}</span>
          ) : null}
          <Select.Value className="truncate font-medium text-[#161b18]">
            {() => selectedOption?.label ?? ""}
          </Select.Value>
        </span>
        <Select.Icon className="shrink-0 text-ink-muted transition-transform duration-200 group-data-popup-open:rotate-180 group-data-popup-open:text-[#236c4e]">
          <ChevronDownMini />
        </Select.Icon>
      </Select.Trigger>

      <Select.Portal>
        <Select.Positioner
          sideOffset={8}
          alignItemWithTrigger={false}
          className="z-50 outline-none select-none"
        >
          <Select.Popup className="min-w-[var(--anchor-width)] max-w-[min(320px,calc(100vw-2rem))] origin-[var(--transform-origin)] overflow-hidden rounded-2xl bg-[#fcfbf8]/96 p-1.5 text-[#161b18] shadow-[0_24px_60px_-14px_rgba(14,34,26,0.24),0_0_0_0.5px_rgba(35,108,78,0.18)] backdrop-blur-2xl outline-none transition-[transform,opacity] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] data-starting-style:scale-[0.97] data-starting-style:opacity-0 data-ending-style:scale-[0.97] data-ending-style:opacity-0">
            <Select.List className="max-h-[min(260px,var(--available-height))] space-y-0.5 overflow-y-auto">
              {options.map((option) => (
                <Select.Item
                  key={option.value}
                  value={option.value}
                  className="flex cursor-pointer items-center justify-between gap-3 rounded-xl px-3 py-2 text-[13.5px] text-[#3a4942] outline-none select-none transition-colors duration-100 data-highlighted:bg-[#236c4e]/[0.09] data-highlighted:text-[#143528] data-selected:font-medium data-selected:text-[#143528]"
                >
                  <Select.ItemText className="truncate">{option.label}</Select.ItemText>
                  <Select.ItemIndicator className="shrink-0 text-[#236c4e]">
                    <CheckIcon className="h-3.5 w-3.5" />
                  </Select.ItemIndicator>
                </Select.Item>
              ))}
            </Select.List>
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
}
