export function HaloPointerMark({
  className = "h-5 w-5",
  framed = false,
}: {
  className?: string;
  framed?: boolean;
}) {
  if (framed) {
    return (
      <span
        aria-hidden="true"
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] border border-white/15 bg-gradient-to-b from-[#202029] to-[#0c0c10] shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_4px_12px_rgba(0,0,0,0.5)]"
      >
        <svg viewBox="0 0 24 24" fill="none" className="h-[18px] w-[18px]">
          <path
            d="M8.21 13.34L6.39 6.90C6.29 6.51 6.51 6.12 6.89 6.01C7.04 5.96 7.21 5.97 7.35 6.03L19.16 10.73C19.53 10.88 19.71 11.30 19.56 11.67C19.48 11.88 19.30 12.03 19.08 12.09L13.63 13.60C13.46 13.65 13.33 13.77 13.26 13.93L11.20 19.20C11.05 19.57 10.63 19.75 10.26 19.60C10.05 19.52 9.89 19.35 9.83 19.13Z"
            fill="#F5F5F7"
          />
        </svg>
      </span>
    );
  }

  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M8.21 13.34L6.39 6.90C6.29 6.51 6.51 6.12 6.89 6.01C7.04 5.96 7.21 5.97 7.35 6.03L19.16 10.73C19.53 10.88 19.71 11.30 19.56 11.67C19.48 11.88 19.30 12.03 19.08 12.09L13.63 13.60C13.46 13.65 13.33 13.77 13.26 13.93L11.20 19.20C11.05 19.57 10.63 19.75 10.26 19.60C10.05 19.52 9.89 19.35 9.83 19.13Z"
        fill="currentColor"
      />
    </svg>
  );
}
