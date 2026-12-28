/**
 * Dify Apps mark: an accent tile holding a 2x2 app grid whose fourth module is a
 * dot, the app that is still being shipped. Colors are Dify tokens, so the mark
 * stays crisp on light, dark and dim without a JS theme check.
 */
export function Logo({ size = 36, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      className={`shrink-0 ${className ?? ""}`}
      aria-hidden="true"
      focusable="false"
    >
      <rect width="32" height="32" rx="8" style={{ fill: "var(--color-state-accent-solid)" }} />
      <g style={{ fill: "var(--color-text-primary-on-surface)" }}>
        <rect x="8" y="8" width="7" height="7" rx="1.75" />
        <rect x="8" y="17" width="7" height="7" rx="1.75" />
        <rect x="17" y="17" width="7" height="7" rx="1.75" />
        <circle cx="20.5" cy="11.5" r="3.5" />
      </g>
    </svg>
  );
}
