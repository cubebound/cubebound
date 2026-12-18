import type { ReactNode } from "react";

import { actionTile } from "@/lib/ui";

/* The cube action row's icons, drawn only in its phone tile layout (see
   `actionTile` in src/lib/ui.ts). Inline strokes in `currentColor`, so they
   take each button's own colour; decorative, since the word stays beside them. */

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={actionTile.icon}
    >
      {children}
    </svg>
  );
}

export function FollowIcon() {
  return (
    <Icon>
      <path d="M12 21s-7-4.4-9.3-9A5.3 5.3 0 0 1 12 6a5.3 5.3 0 0 1 9.3 6c-2.3 4.6-9.3 9-9.3 9z" />
    </Icon>
  );
}

export function ShareIcon() {
  return (
    <Icon>
      <path d="M12 3v12M7 8l5-5 5 5" />
      <path d="M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" />
    </Icon>
  );
}

export function BuyIcon() {
  return (
    <Icon>
      <circle cx="9" cy="20" r="1.5" />
      <circle cx="18" cy="20" r="1.5" />
      <path d="M2 3h3l2.7 12.4a1.5 1.5 0 0 0 1.5 1.1h8.6a1.5 1.5 0 0 0 1.5-1.1L21 7H6" />
    </Icon>
  );
}

export function DraftIcon() {
  return (
    <Icon>
      <rect x="3" y="6" width="12" height="15" rx="2" />
      <path d="M9 3h10a2 2 0 0 1 2 2v12" />
    </Icon>
  );
}

export function CloneIcon() {
  return (
    <Icon>
      <rect x="8" y="8" width="13" height="13" rx="2" />
      <path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3" />
    </Icon>
  );
}
