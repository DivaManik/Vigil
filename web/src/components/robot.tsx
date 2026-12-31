// The robot's face, from the approved design: flat shapes, calm, worried or happy.
const G = "#12866f", D = "#0c6654", C = "#f3f1ea", Y = "#ffc62e", N = "#04161a";

const line = (d: string, w = 9) => <path d={d} fill="none" stroke={Y} strokeWidth={w} strokeLinecap="round" />;
const FACE = {
  calm: (
    <>
      <g className="lids">
        <rect x="84" y="122" width="24" height="38" rx="12" fill={Y} />
        <rect x="148" y="122" width="24" height="38" rx="12" fill={Y} />
      </g>
      {line("M114 164Q128 178 142 164", 8)}
    </>
  ),
  worried: (
    <>
      <path fill={Y} d="M84 137L108 124V149a12 12 0 0 1-24 0ZM148 124L172 137V149a12 12 0 0 1-24 0Z" />
      {line("M114 174Q128 160 142 174", 8)}
    </>
  ),
};
export type Mood = keyof typeof FACE;

const limb = (d: string, c = G) => <path d={d} fill="none" stroke={c} strokeWidth={36} strokeLinecap="round" strokeLinejoin="round" />;
const leg = (x: number) => (
  <>
    <path d={`M${x} 380V462`} stroke={x > 128 ? D : G} strokeWidth="44" />
    <path d={`M${x - 22} 470V452a24 24 0 0 1 24 -14q24 4 26 32Z`} fill={x > 128 ? D : G} />
  </>
);

export function Bust({ mood }: { mood: Mood }) {
  return (
    <svg className="scene" viewBox="-14 0 284 330" preserveAspectRatio="xMidYMax meet" aria-hidden="true">
      <g className="breathe">
        {limb("M196 272Q236 274 236 314V362", D)}
        {leg(158)}
        {leg(98)}
        <path fill={G} d="M104 224H152V250H104Z" />
        <rect x="56" y="244" width="144" height="142" fill={C} />
        {limb("M60 272Q20 274 20 314V362")}
        <g className="head">
          <path fill={G} d="M28 150A100 94 0 0 1 228 150V178A54 54 0 0 1 174 232H82A54 54 0 0 1 28 178Z" />
          <path fill={G} d="M119 34H137V62H119Z" />
          <circle cx="128" cy="26" r="20" fill={Y} />
          <rect x="50" y="96" width="156" height="104" rx="46" fill={C} />
          <rect x="60" y="106" width="136" height="84" rx="37" fill={N} />
          <g className="look">{FACE[mood]}</g>
        </g>
      </g>
    </svg>
  );
}

/** Press it and it hops. */
export function Robot({ mood = "calm" }: { mood?: Mood }) {
  return (
    <span
      className="robot"
      aria-hidden="true"
      data-mood={mood}
      onClick={(e) => {
        const c = e.currentTarget.classList;
        c.remove("hop");
        void e.currentTarget.offsetWidth;
        c.add("hop");
      }}
      onAnimationEnd={(e) => e.animationName === "hop" && e.currentTarget.classList.remove("hop")}
    >
      <Bust mood={mood} />
    </span>
  );
}
