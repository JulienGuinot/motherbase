import type { CSSProperties } from 'react';

// The Motherbase mark: a geometric "M" on a brand tile, drawn in SVG so it is
// sharp at any size and identical in both themes. It replaces two marks that
// disagreed: a 24px raster of the mascot in the project rail, and a
// handwritten "M" set in the display font in the org shell.
//
// The tile is --brand: the one place the orange still appears by default.
type LogoProps = {
  /** Edge of the square tile, in px. */
  size?: number;
  className?: string;
  style?: CSSProperties;
  title?: string;
};

export default function Logo({ size = 18, className, style, title = 'Motherbase' }: LogoProps) {
  return (
    <svg
      className={className}
      style={{ display: 'inline-block', flexShrink: 0, ...style }}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <rect width="24" height="24" rx="6" fill="var(--brand)" />
      <path
        d="M6.5 17V7.5l5.5 6.25 5.5-6.25V17"
        fill="none"
        stroke="#fff"
        strokeWidth="2.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
