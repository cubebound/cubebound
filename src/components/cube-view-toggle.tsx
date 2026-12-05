"use client";

import { CUBE_VIEWS, type CubeView } from "@/lib/cube-view";
import { segment } from "@/lib/ui";

import { useCubeView } from "./cube-view-context";

const LABELS: Record<CubeView, string> = { visual: "Visual", text: "List" };

/**
 * The List / Visual switch. The choice is client state in `CubeViewProvider`,
 * which also writes it to the cookie and the URL; see that file for why it no
 * longer navigates. `active` is the server's answer, used only outside a
 * provider.
 */
export default function CubeViewToggle({ active }: { active: CubeView }) {
  const context = useCubeView();
  const current = context?.view ?? active;

  return (
    <div
      role="group"
      aria-label="Card list view"
      className="inline-flex overflow-hidden rounded-md border border-line"
    >
      {CUBE_VIEWS.map((view) => (
        <button
          key={view}
          type="button"
          onClick={() => context?.choose(view)}
          aria-pressed={view === current}
          className={view === current ? segment.active : segment.inactive}
        >
          {LABELS[view]}
        </button>
      ))}
    </div>
  );
}
