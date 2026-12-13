/** The gold seal on Bazzy Music licenses: the Bazzy logo turned all-gold inside a rosette, with
 *  "Certificate of Authenticity" around the top and the year around the bottom. Pure SVG, so it prints. */
export function GoldSeal({ year, size = 128, className = "" }: { year: string | number; size?: number; className?: string }) {
  const id = `seal-${year}`;
  // rosette edge: 48 points alternating between two radii
  const pts = Array.from({ length: 96 }, (_, i) => {
    const r = i % 2 ? 94 : 100, a = (i / 96) * Math.PI * 2;
    return `${(100 + r * Math.sin(a)).toFixed(2)},${(100 - r * Math.cos(a)).toFixed(2)}`;
  }).join(" ");
  return (
    <svg viewBox="0 0 200 200" width={size} height={size} className={className} role="img"
         aria-label={`Bazzy Music certificate of authenticity ${year}`}>
      <defs>
        <linearGradient id={`${id}-g`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#FFF1B8" />
          <stop offset="0.35" stopColor="#F5C842" />
          <stop offset="0.65" stopColor="#B8860B" />
          <stop offset="1" stopColor="#FFE08A" />
        </linearGradient>
        <radialGradient id={`${id}-face`} cx="0.4" cy="0.35" r="0.75">
          <stop offset="0" stopColor="#3A2A06" />
          <stop offset="1" stopColor="#120D02" />
        </radialGradient>
        {/* the logo in gold: grey it, then map dark → deep gold and light → pale gold */}
        <filter id={`${id}-gold`} colorInterpolationFilters="sRGB">
          <feColorMatrix type="saturate" values="0" />
          <feComponentTransfer>
            <feFuncR type="table" tableValues="0.16 0.72 1.0" />
            <feFuncG type="table" tableValues="0.11 0.55 0.93" />
            <feFuncB type="table" tableValues="0.02 0.12 0.62" />
          </feComponentTransfer>
        </filter>
        <clipPath id={`${id}-clip`}><circle cx="100" cy="100" r="44" /></clipPath>
        <path id={`${id}-top`} d="M 30 112 A 71 71 0 1 1 170 112" />
        <path id={`${id}-bot`} d="M 24 100 A 76 76 0 0 0 176 100" />
      </defs>

      <polygon points={pts} fill={`url(#${id}-g)`} />
      <circle cx="100" cy="100" r="88" fill={`url(#${id}-face)`} stroke={`url(#${id}-g)`} strokeWidth="2.5" />
      <circle cx="100" cy="100" r="81" fill="none" stroke={`url(#${id}-g)`} strokeWidth="0.8" strokeDasharray="1.5 2.5" />
      <circle cx="100" cy="100" r="50" fill="none" stroke={`url(#${id}-g)`} strokeWidth="1.5" />

      <text fill={`url(#${id}-g)`} fontSize="10.5" fontWeight="800" letterSpacing="0.9" fontFamily="ui-sans-serif, system-ui, sans-serif">
        <textPath href={`#${id}-top`} startOffset="50%" textAnchor="middle">CERTIFICATE OF AUTHENTICITY</textPath>
      </text>
      <text fill={`url(#${id}-g)`} fontSize="11.5" fontWeight="900" letterSpacing="2.2" fontFamily="ui-sans-serif, system-ui, sans-serif">
        <textPath href={`#${id}-bot`} startOffset="50%" textAnchor="middle">★ BAZZY MUSIC · {year} ★</textPath>
      </text>

      <image href="/brand/bazzy-logo.webp" x="56" y="56" width="88" height="88" clipPath={`url(#${id}-clip)`}
             filter={`url(#${id}-gold)`} preserveAspectRatio="xMidYMid slice" />
      <circle cx="100" cy="100" r="44" fill="none" stroke="#FFE9A0" strokeOpacity="0.5" strokeWidth="1" />
    </svg>
  );
}
