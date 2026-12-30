/**
 * "How it works" in pictures: the same example record is signed, stamped by three witnesses, and
 * read on a member's phone. Decorative: the step's text says the same thing.
 */
import type { ReactNode } from "react";

function Art({ children }: { children: ReactNode }) {
  return (
    <svg
      className="step-art"
      viewBox="0 0 320 180"
      preserveAspectRatio="xMidYMax meet"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

function Signed({ amount }: { amount: string }) {
  return (
    <Art>
      <rect className="paper" x="62" y="20" width="182" height="142" rx="8" />
      <path className="faint" d="M82 44h58M82 104h142" />
      <text x="82" y="82">
        {amount}
      </text>
      <path
        className="pen"
        d="M84 140c10-22 18-26 20-18s-8 22-2 20 12-18 17-17-2 15 4 14 9-12 14-12 0 11 6 10 10-8 24-9"
      />
      <circle className="gold" cx="244" cy="126" r="29" />
      <path className="key" d="M233 135a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM241 127h19M254 127v7" />
    </Art>
  );
}

function Stamped({ amount }: { amount: string }) {
  return (
    <Art>
      <rect className="paper" x="50" y="14" width="220" height="120" rx="8" />
      <path className="faint" d="M70 38h58" />
      <text x="70" y="76">
        {amount}
      </text>
      {[88, 160, 232].map((x, i) => (
        <g
          key={x}
          className="stamp"
          transform={`translate(${String(x)} 130) rotate(${String([-9, 4, -5][i])})`}
        >
          <circle className="stamp-back" r="32" />
          <circle r="25" />
          <path d="M-11 1l8 8L11-8" />
        </g>
      ))}
    </Art>
  );
}

function Verified({ amount }: { amount: string }) {
  return (
    <Art>
      <g transform="rotate(-8 82 108)">
        <rect className="card-back" x="22" y="70" width="124" height="78" rx="8" />
        <path className="card-line" d="M36 90h44M36 104h30" />
        <path
          className="qr"
          d="M100 86h12v12h-12zM120 86h12v12h-12zM100 106h12v12h-12zM120 106h5v5h-5zM127 113h5v5h-5z"
        />
      </g>
      <rect className="phone" x="142" y="8" width="118" height="190" rx="15" />
      <path className="faint" d="M188 21h26" />
      <circle className="ok" cx="201" cy="66" r="25" />
      <path className="ok-tick" d="M190 67l8 8 14-17" />
      <text className="small-amount" x="201" y="122" textAnchor="middle">
        {amount}
      </text>
      <path className="faint" d="M166 142h70M178 156h46" />
    </Art>
  );
}

export const STEP_ART = [Signed, Stamped, Verified] as const;
