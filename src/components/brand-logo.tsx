export function BrandLogo({
  className = "h-10 w-auto",
  darkText = true,
}: {
  className?: string;
  darkText?: boolean;
}) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 360 88"
      fill="none"
      className={className}
      aria-label="N&S Multimedia"
    >
      <defs>
        <linearGradient id="nsBrandGold" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#FFE07D" />
          <stop offset="50%" stopColor="#E5B842" />
          <stop offset="100%" stopColor="#B8891E" />
        </linearGradient>
      </defs>
      <g
        stroke="url(#nsBrandGold)"
        strokeWidth="7"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <polyline points="82,16 62,36 82,56" />
        <polyline points="60,16 40,36 60,56" />
        <polyline points="38,16 18,36 38,56" />
      </g>
      <text
        x="180"
        y="53"
        textAnchor="middle"
        fill={darkText ? "#0F172A" : "#F8FAFC"}
        fontFamily="Heebo, system-ui, -apple-system, sans-serif"
        fontWeight="900"
        fontSize="48"
        letterSpacing="1"
      >
        N&amp;S
      </text>
      <g
        stroke="url(#nsBrandGold)"
        strokeWidth="7"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <polyline points="278,16 298,36 278,56" />
        <polyline points="300,16 320,36 300,56" />
        <polyline points="322,16 342,36 322,56" />
      </g>
      <text
        x="180"
        y="78"
        textAnchor="middle"
        fill={darkText ? "#926C15" : "#EAB93E"}
        fontFamily="Heebo, system-ui, -apple-system, sans-serif"
        fontWeight="800"
        fontSize="14.5"
        letterSpacing="5.5"
      >
        MULTIMEDIA
      </text>
    </svg>
  );
}
