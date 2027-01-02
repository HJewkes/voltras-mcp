import { encode } from 'uqr';

/** Scanners need four empty modules round the code. */
const QUIET_MODULES = 4;

/** Dark modules on a white tile, whatever the theme: some cameras miss an inverted code. */
export function QrCode({ text, size }: { text: string; size: number }): React.JSX.Element {
  const { data, size: modules } = encode(text, { ecc: 'M', border: QUIET_MODULES });
  return (
    <svg
      data-testid="qr"
      role="img"
      aria-label={`QR code for ${text}`}
      width={size}
      height={size}
      viewBox={`0 0 ${modules} ${modules}`}
      shapeRendering="crispEdges"
      style={{ borderRadius: 8, flexShrink: 0 }}
    >
      <rect width={modules} height={modules} fill="#fff" />
      <path d={darkModules(data)} fill="#000" />
    </svg>
  );
}

function darkModules(rows: boolean[][]): string {
  return rows
    .flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : '')))
    .join('');
}
