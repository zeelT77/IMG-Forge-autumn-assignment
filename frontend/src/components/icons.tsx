// Line icons, all drawn on the same 24 by 24 grid.

const PATHS = {
  menu: "M4 7h16M4 12h16M4 17h16",
  search: "M11 5a6 6 0 100 12 6 6 0 000-12M15.5 15.5L20 20",
  bell: "M6 16.5V11a6 6 0 0112 0v5.5l1.5 2h-15zM10 21h4",
  person: "M12 4a4 4 0 100 8 4 4 0 000-8M4.5 20.5c.8-3.8 3.7-6 7.5-6s6.7 2.2 7.5 6",
  sun: "M12 8a4 4 0 100 8 4 4 0 000-8M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M18.7 5.3l-1.4 1.4M6.7 17.3l-1.4 1.4",
  key: "M8 11.5a4 4 0 100 8 4 4 0 000-8M11 12.7L19.5 4M16 7.5l3 3",
  lock: "M6 11h12v9.5H6zM8.5 11V8a3.5 3.5 0 017 0v3",
  keyboard: "M3 6.5h18v11H3zM7 10.5h.01M10.3 10.5h.01M13.7 10.5h.01M17 10.5h.01M8 14h8",
  leave: "M10 4.5H5v15h5M9.5 12H20M16 8l4 4-4 4",
  down: "M7 10l5 5 5-5",
  left: "M14 6l-6 6 6 6",
  right: "M10 6l6 6-6 6",
  alarm: "M12 6.5a7 7 0 100 14 7 7 0 000-14M12 10v4l2.5 1.5M3.5 7L7 3.8M20.5 7L17 3.8",
  check: "M5 12.5l4.5 4.5L19 7.5",
  cross: "M6.5 6.5l11 11M17.5 6.5l-11 11",
  branch: "M7 8.5v7M7 3.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5M7 15.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5M17 3.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5M17 8.5c0 4-3 5.5-7.7 6.8",
  flag: "M6 21V4M6 5h12l-3 4 3 4H6",
};

export type IconName = keyof typeof PATHS;

export const Icon = ({ name, size = 22 }: { name: IconName; size?: number }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} className="icon" aria-hidden="true">
    <path d={PATHS[name]} />
  </svg>
);
