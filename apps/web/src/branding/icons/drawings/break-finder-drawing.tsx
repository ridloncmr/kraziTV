import { iconGradient } from "../icon-gradients.js";

/**
 * A strip of film parted in the middle, with a magnifying glass over the gap
 * where a break goes. `id` names the enclosing icon's `IconGradients`.
 */
export function BreakFinderDrawing({ id }: { id: string }) {
  return (
    <>
      {[3, 38].map((x) => (
        <g key={x} transform={`translate(${x} 11)`}>
          <rect
            width="23"
            height="34"
            rx="2"
            fill="#26384d"
            stroke="#14263c"
            strokeWidth="2"
          />
          <rect
            x="3"
            y="9"
            width="17"
            height="16"
            fill={iconGradient(id, "blue")}
          />
          {[4, 27].map((y) => (
            <path
              key={y}
              d={`M3 ${y + 1.5}h17`}
              stroke="#e6f0fa"
              strokeWidth="3"
              strokeDasharray="3.5 3.2"
            />
          ))}
        </g>
      ))}
      <path
        d="m41 42 12 12"
        stroke="#a56d18"
        strokeWidth="9"
        strokeLinecap="round"
      />
      <path
        d="m41 42 12 12"
        stroke="#ffd662"
        strokeWidth="5"
        strokeLinecap="round"
      />
      <circle
        cx="32"
        cy="31"
        r="14"
        fill="#eaf6ff"
        fillOpacity=".8"
        stroke={iconGradient(id, "silver")}
        strokeWidth="5"
      />
      <circle cx="32" cy="31" r="16.5" fill="none" stroke="#4b6682" />
      <path
        d="M32 22v18"
        stroke="#df4a2f"
        strokeWidth="4"
        strokeLinecap="round"
      />
    </>
  );
}
