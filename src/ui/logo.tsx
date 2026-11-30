// The Sac Herd mark (assets/icon.svg): a prompt chevron guiding a small herd of terminal cursors.
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from "react-native-svg";

export function Logo({ size = 64, bare = false }: { size?: number; bare?: boolean }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 1024 1024">
      {!bare && (
        <>
          <Defs>
            <LinearGradient id="sacherd-bg" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor="#2b3038" />
              <Stop offset="1" stopColor="#16191d" />
            </LinearGradient>
          </Defs>
          <Rect width={1024} height={1024} rx={230} fill="url(#sacherd-bg)" />
          <Rect x={4} y={4} width={1016} height={1016} rx={226} fill="none" stroke="#ffffff" strokeOpacity={0.09} strokeWidth={8} />
        </>
      )}
      <Path d="M195 318 L407 512 L195 706" fill="none" stroke="#61afef" strokeWidth={96} strokeLinecap="round" strokeLinejoin="round" />
      <Rect x={517} y={316} width={160} height={160} rx={46} fill="#e5c07b" />
      <Rect x={517} y={548} width={160} height={160} rx={46} fill="#98c379" />
      <Rect x={717} y={432} width={160} height={160} rx={46} fill="#e06c75" />
    </Svg>
  );
}
