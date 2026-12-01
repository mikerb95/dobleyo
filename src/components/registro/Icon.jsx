// Íconos de trazo de la app de registro. Mismo estilo que Icon.astro
// (24x24, trazo 1.75, sin relleno), en React porque la app es una isla.

import React from "react";

const PATHS = {
  back: <path d="M15 18l-6-6 6-6" />,
  close: <path d="M18 6 6 18M6 6l12 12" />,
  chevron: <path d="M9 6l6 6-6 6" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  bean: (
    <>
      <ellipse cx="12" cy="12" rx="6.5" ry="9" transform="rotate(35 12 12)" />
      <path d="M8.6 17.2c2.6-1.6 3.4-3.6 3.4-5.2s.8-3.6 3.4-5.2" />
    </>
  ),
  flame: <path d="M12 21c3.9 0 6.5-2.6 6.5-6.2 0-3.7-2.9-5.6-3.9-9.3-.4 2.3-1.7 3.6-3 4.3.3-2.6-.7-5.3-3-6.8.3 3.3-3.1 5.9-3.1 10.6C5.5 18.4 8.1 21 12 21z" />,
  bag: (
    <>
      <path d="M6.5 7h11l1 13.5h-13z" />
      <path d="M9 7V5.5a3 3 0 0 1 6 0V7" />
    </>
  ),
  truck: (
    <>
      <path d="M2.5 6.5h11v9h-11zM13.5 9.5h4l3 3v3h-7" />
      <circle cx="6.5" cy="17.5" r="1.8" />
      <circle cx="17" cy="17.5" r="1.8" />
    </>
  ),
  box: (
    <>
      <path d="M3.5 7.5 12 3l8.5 4.5v9L12 21l-8.5-4.5z" />
      <path d="M3.5 7.5 12 12l8.5-4.5M12 12v9" />
    </>
  ),
  shelf: <path d="M4 3.5v17M20 3.5v17M4 8.5h16M4 14h16M4 19.5h16" />,
  tag: (
    <>
      <path d="M3.5 12.2V4.5a1 1 0 0 1 1-1h7.7l8.3 8.3-8.7 8.7z" />
      <circle cx="8.2" cy="8.2" r="1.4" />
    </>
  ),
  cup: (
    <>
      <path d="M4.5 9h12v5a5 5 0 0 1-5 5h-2a5 5 0 0 1-5-5z" />
      <path d="M16.5 10.5h1.5a2.5 2.5 0 0 1 0 5h-1.8M8 3.5c0 1.3 1 1.7 1 3M12 3.5c0 1.3 1 1.7 1 3" />
    </>
  ),
  download: <path d="M12 3.5v11M7.5 10l4.5 4.5 4.5-4.5M4.5 19.5h15" />,
  grid: <path d="M4 4h6.5v6.5H4zM13.5 4H20v6.5h-6.5zM4 13.5h6.5V20H4zM13.5 13.5H20V20h-6.5z" />,
};

export default function Icon({ name, size = 24, className }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {PATHS[name]}
    </svg>
  );
}
