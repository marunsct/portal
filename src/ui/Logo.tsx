import { company } from "@/site.config";

/**
 * OwnKern mark: an open "O" and a "K" whose stem is a cyan-to-blue half disc,
 * redrawn as vector from the logo masters in public/brand/. The wordmark beside it
 * is the company name in the display face.
 */
export function LogoMark({ size = 22, inverse = false }: { size?: number; inverse?: boolean }) {
  const ink = inverse ? "#ffffff" : "var(--ink)";
  // One gradient id per colour scheme; identical definitions on one page are harmless.
  const gradientId = inverse ? "ok-grad-inverse" : "ok-grad";
  return (
    <svg width={(size * 680) / 580} height={size} viewBox="160 140 680 580" aria-hidden="true">
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#00e1ff" />
          <stop offset="1" stopColor="#0a5cff" />
        </linearGradient>
      </defs>
      <path d="M485 152.2A280 280 0 1 0 485 707.8L485 581A155 155 0 1 1 485 279Z" fill={ink} />
      <path d="M517 160A328 328 0 0 1 517 695Z" fill={`url(#${gradientId})`} />
      <path d="M695 155H830L712 430L830 700H690L590 430Z" fill={ink} />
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
