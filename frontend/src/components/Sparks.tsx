/** Sparks from the forge. Decoration, so screen readers skip it. */
export const Sparks = () => (
  <svg className="sparks" viewBox="0 0 260 120" aria-hidden="true">
    {SPARKS.map(([x, y, size, color], i) => (
      <path
        key={i}
        d={`M${x} ${y - size}L${x + size * 0.34} ${y}L${x} ${y + size}L${x - size * 0.34} ${y}Z`}
        transform={`rotate(38 ${x} ${y})`}
        fill={color}
      />
    ))}
  </svg>
);

const AMBER = "#ffc42e";
const CORAL = "#ff7a59";
const SKY = "#7fe3ff";
const SPARKS: [x: number, y: number, size: number, color: string][] = [
  [226, 34, 30, AMBER],
  [178, 62, 19, CORAL],
  [238, 88, 15, SKY],
  [142, 28, 12, AMBER],
  [116, 82, 14, SKY],
  [196, 104, 9, AMBER],
  [82, 48, 8, CORAL],
  [48, 96, 6, AMBER],
];
