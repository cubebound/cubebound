"use client";

import { createContext, useContext, useState, type ReactNode } from "react";

import { CUBE_VIEW_COOKIE, CUBE_VIEW_COOKIE_MAX_AGE, type CubeView } from "@/lib/cube-view";

/**
 * Which of a cube's two views is showing, shared by the toggle in the toolbar,
 * the density select beside it and the card lists in the body.
 *
 * **Client state, so switching is instant.** The server sends the same rows
 * for both views and they differ only in how `CubeSections` lays them out, so
 * the toggle used to spend a full server render of a dynamic route to change
 * what the browser already had. The server still resolves the first view from
 * `?view=` and the cookie (`src/lib/cube-view.ts`); after that the choice is
 * written to the cookie, for the next request, and to the URL with
 * `history.replaceState`, so a link copied from the page still shows what the
 * sender saw. Next keeps its router in step with `replaceState`, so a later
 * refresh renders the same view.
 */
const Ctx = createContext<{ view: CubeView; choose: (view: CubeView) => void } | null>(null);

/** Kept out of the component body: writing a global from inside one trips the
 *  compiler's immutability rule, and this is a plain browser side effect. */
function rememberChoice(view: CubeView): void {
  document.cookie = `${CUBE_VIEW_COOKIE}=${view}; path=/; max-age=${CUBE_VIEW_COOKIE_MAX_AGE}; samesite=lax`;
  const url = new URL(window.location.href);
  url.searchParams.set("view", view);
  window.history.replaceState(window.history.state, "", url);
}

export function CubeViewProvider({ initial, children }: { initial: CubeView; children: ReactNode }) {
  const [view, setView] = useState<CubeView>(initial);
  const choose = (next: CubeView) => {
    if (next === view) return;
    setView(next);
    rememberChoice(next);
  };
  return <Ctx.Provider value={{ view, choose }}>{children}</Ctx.Provider>;
}

/** `undefined` outside a provider, where a caller's own `view` prop applies. */
export function useCubeView() {
  return useContext(Ctx) ?? undefined;
}

/** Renders its children only in the visual view, e.g. the density select. */
export function VisualOnly({ children }: { children: ReactNode }) {
  return useContext(Ctx)?.view === "visual" ? <>{children}</> : null;
}
