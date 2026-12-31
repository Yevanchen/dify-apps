/**
 * Dify brand marks derived from the official Dify Brand Guidelines & Design Kit.
 * All colors use Dify semantic tokens so light, dark, and dim stay crisp without
 * JS theme checks.
 */

const DIF_LIGATURE_DOT =
  "M23.146 22.63c2.59 0 3.546-1.588 3.546-3.547s-.956-3.548-3.546-3.548-3.546 1.587-3.546 3.546c0 1.96.958 3.547 3.546 3.547v.001Z";
const DIF_LIGATURE_STEM =
  "M35.56 23.389v2.28h-5.827v5.068h5.827v12.667h-9.627V25.668H13.267v5.067h7.094v12.667H12v5.068h38v-5.068h-8.867V30.735H50v-5.067h-8.867V20.6H50v-5.066h-6.587c-4.33 0-7.853 3.523-7.853 7.854Z";

const WORDMARK_I_DOT =
  "M88.3295 15.5795C94.0043 15.5795 96.1098 12.0962 96.1098 7.78976C96.1098 3.48331 94.0143 0 88.3295 0C82.6448 0 80.5493 3.48331 80.5493 7.78976C80.5493 12.0962 82.6448 15.5795 88.3295 15.5795Z";
const WORDMARK_D =
  "M23.6114 0.0100098H0V72.3162H23.6114C52.7772 72.3162 61.1089 55.6325 61.1089 36.1581C61.1089 16.6837 52.7772 0.0100098 23.6114 0.0100098ZM23.8921 61.1938H13.3347V11.1325H23.8921C40.6657 11.1325 47.7842 19.374 47.7842 36.1581C47.7842 52.9422 40.6657 61.1837 23.8921 61.1837V61.1938Z";
const WORDMARK_IF =
  "M115.55 17.2559V22.265H102.777V33.3875H115.55V61.2038H94.4354V22.255H66.6632V33.3775H82.2137V61.1938H63.876V72.3162H147.203V61.1938H127.762V33.3775H147.203V22.255H127.762V11.1325H147.203V0.0100098H132.755C123.26 0.0100098 115.53 7.74958 115.53 17.2559H115.55Z";
const WORDMARK_Y =
  "M186.806 22.255L175.697 58.4131L164.588 22.255H151.394L167.505 69.0237C169.18 73.8923 166.342 77.8775 161.199 77.8775H155.554V89H163.856C171.095 89 177.612 84.4125 180.058 77.5964L200 22.255H186.806Z";

/**
 * Compact square Dify mark holding the official "if" ligature. Used for the
 * collapsed sidebar, standalone icon slots, and generated favicons/PWA icons.
 */
export function Logo({ size = 36, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      className={`shrink-0 ${className ?? ""}`}
      aria-hidden="true"
      focusable="false"
    >
      <rect
        x="1"
        y="1"
        width="62"
        height="62"
        rx="14"
        style={{ fill: "var(--color-background-default)", stroke: "var(--color-divider-solid)" }}
        strokeWidth="2"
      />
      <g style={{ fill: "var(--color-state-accent-solid)" }}>
        <path d={DIF_LIGATURE_DOT} />
        <path d={DIF_LIGATURE_STEM} />
      </g>
    </svg>
  );
}

/**
 * Official two-tone Dify wordmark (`D`/`y` neutral, typewriter `if` accent).
 */
export function DifyWordmark({ height = 20, className }: { height?: number; className?: string }) {
  const width = Math.round((height * 200) / 89);
  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 200 89"
      fill="none"
      className={`shrink-0 ${className ?? ""}`}
      aria-hidden="true"
      focusable="false"
    >
      <path d={WORDMARK_I_DOT} style={{ fill: "var(--color-state-accent-solid)" }} />
      <path d={WORDMARK_D} style={{ fill: "var(--color-text-inverted)" }} />
      <path d={WORDMARK_IF} style={{ fill: "var(--color-state-accent-solid)" }} />
      <path d={WORDMARK_Y} style={{ fill: "var(--color-text-inverted)" }} />
    </svg>
  );
}

/**
 * First-party product lockup pairing the official two-tone Dify wordmark with
 * the product suffix (baseline-aligned, no partner divider). Falls back to
 * the square mark + name for non-Dify brand strings.
 */
export function BrandLockup({
  brand,
  size = "md",
  className,
}: {
  brand: string;
  size?: "sm" | "md";
  className?: string;
}) {
  if (brand.startsWith("Dify ")) {
    const suffix = brand.slice(5);
    return (
      <span className={`inline-flex min-w-0 items-center gap-1.5 ${className ?? ""}`}>
        <span className="sr-only">{brand}</span>
        <DifyWordmark height={size === "sm" ? 18 : 20} className="shrink-0" />
        <span
          aria-hidden="true"
          className={
            size === "sm"
              ? "-mt-[2px] truncate text-[14px] font-semibold leading-none tracking-[-0.02em] text-foreground"
              : "-mt-[2.5px] truncate text-[15px] font-semibold leading-none tracking-[-0.02em] text-foreground"
          }
        >
          {suffix}
        </span>
      </span>
    );
  }
  return (
    <span className={`inline-flex min-w-0 items-center gap-2 ${className ?? ""}`}>
      <Logo size={size === "sm" ? 22 : 24} />
      <span
        className={
          size === "sm"
            ? "truncate text-[14px] font-semibold tracking-tight text-foreground"
            : "truncate text-[15px] font-semibold tracking-tight text-foreground"
        }
      >
        {brand}
      </span>
    </span>
  );
}
