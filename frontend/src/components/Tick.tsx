/** A tick that draws itself when it appears. */
export function Tick({ size = 22 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} className="tick" aria-hidden="true">
      <circle cx="12" cy="12" r="10.5" />
      <path d="M7 12.5l3.4 3.4L17 9" />
    </svg>
  );
}
