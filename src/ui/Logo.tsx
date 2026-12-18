import { company } from "@/site.config";

/**
 * OwnKern mark: an "O" ring whose right half is a cyan-to-blue crescent, and the two
 * arms of a "K" leaving it. Redrawn as vector from the transparent logo masters in
 * public/brand/. The wordmark beside it is the company name in the display face.
 */
export function LogoMark({ size = 22, inverse = false }: { size?: number; inverse?: boolean }) {
  const ink = inverse ? "#ffffff" : "var(--ink)";
  // Identical gradient definitions repeated on one page are harmless.
  const bright = inverse ? "ok-bright-inverse" : "ok-bright";
  const deep = inverse ? "ok-deep-inverse" : "ok-deep";
  return (
    <svg width={(size * 866) / 586} height={size} viewBox="30 40 866 586" aria-hidden="true">
      <defs>
        <linearGradient id={bright} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#0be6f5" />
          <stop offset="1" stopColor="#1478f0" />
        </linearGradient>
        <linearGradient id={deep} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#14a8d8" />
          <stop offset="1" stopColor="#2457d6" />
        </linearGradient>
      </defs>
      <path d="M752 45H888L665 332L888 620H760L526 332Z" fill={ink} />
      <path d="M305 45.7A287 287 0 1 0 305 618.3L305 510.9A180 180 0 1 1 305 153.1Z" fill={ink} />
      <path d="M348 45.9A287 287 0 0 1 348 618.1L348 510.5A180 180 0 0 0 348 153.5Z" fill={`url(#${deep})`} />
      <path d="M348 45.9A287 287 0 0 1 348 618.1A342 342 0 0 0 348 45.9Z" fill={`url(#${bright})`} />
    </svg>
  );
}

export function Logo({ size = 22, inverse = false }: { size?: number; inverse?: boolean }) {
  const ink = inverse ? "#ffffff" : "var(--ink)";
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 10, color: ink }}>
      <LogoMark size={size} inverse={inverse} />
      <span
        style={{
          fontFamily: "var(--font-display)",
          fontWeight: 600,
          fontSize: size * 0.95,
          letterSpacing: "-0.02em",
          lineHeight: 1,
        }}
      >
        {company.name}
      </span>
    </span>
  );
}
