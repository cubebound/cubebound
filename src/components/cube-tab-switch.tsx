"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { createContext, useContext, type MouseEvent, type ReactNode } from "react";

import {
  CUBE_TAB_LABELS,
  CUBE_TABS,
  DEFAULT_CUBE_TAB,
  resolveCubeTab,
  type CubeTab,
} from "@/lib/cube-tabs";
import { tab as tabStyle } from "@/lib/ui";

/**
 * A cube page's tabs, switched on the client.
 *
 * Every tab is built from data the page has already read (the cards, the
 * primer, the change log), so the server renders all five at once and this
 * only decides which one shows. A tab click used to be a full render of a
 * dynamic route: the cube, the viewer, every card and the follow state read
 * again to show the same cards under a different heading.
 *
 * **The URL is still the source of truth.** A click `pushState`s the tab's
 * URL, which Next keeps `useSearchParams` in step with, and the active tab is
 * read back from there, so Back and Forward move between tabs, a copied link
 * opens on the tab it shows, and a server action's revalidation re-renders the
 * page for the tab you are on.
 *
 * **`prerendered` says whether the panels are on the page.** The editor's
 * `browse` and `import` modes render instead of the tabs, so from those the
 * tab links stay ordinary navigations.
 */
const Ctx = createContext<{ tab: CubeTab | null; param: string; prerendered: boolean }>({
  tab: DEFAULT_CUBE_TAB,
  param: "tab",
  prerendered: false,
});

export function CubeTabProvider({
  param,
  prerendered,
  children,
}: {
  /** `tab` on the public page, `mode` in the editor. */
  param: string;
  prerendered: boolean;
  children: ReactNode;
}) {
  const raw = useSearchParams().get(param);
  // The editor's two modes are not tabs; anything else resolves the way the
  // server resolves it, unrecognised values to the default tab.
  const tab = raw === "browse" || raw === "import" ? null : resolveCubeTab(raw ?? undefined);
  return <Ctx.Provider value={{ tab, param, prerendered }}>{children}</Ctx.Provider>;
}

export function useCubeTab(): CubeTab | null {
  return useContext(Ctx).tab;
}

/** The tab row. */
export function CubeTabRow({ basePath }: { basePath: string }) {
  const { tab: active, param, prerendered } = useContext(Ctx);
  return (
    <nav className="mt-4 flex flex-wrap items-center gap-2">
      {CUBE_TABS.map((name) => {
        const href = name === DEFAULT_CUBE_TAB ? basePath : `${basePath}?${param}=${name}`;
        const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
          // A new-tab or new-window click is the browser's, not ours.
          if (!prerendered || event.button !== 0) return;
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          if (name !== active) window.history.pushState(null, "", href);
        };
        return (
          <Link
            key={name}
            href={href}
            scroll={false}
            onClick={onClick}
            aria-current={name === active ? "page" : undefined}
            className={name === active ? tabStyle.active : tabStyle.inactive}
          >
            {CUBE_TAB_LABELS[name]}
          </Link>
        );
      })}
    </nav>
  );
}

/**
 * Content shown only on the given tabs. Hidden rather than unmounted, so going
 * back to a tab is instant and keeps its state: a 500-tile Mainboard is not
 * redrawn, and a half-written primer survives a look at the analytics.
 */
export function CubeTabPanel({ tabs, children }: { tabs: readonly CubeTab[]; children: ReactNode }) {
  const active = useCubeTab();
  return <div hidden={active === null || !tabs.includes(active)}>{children}</div>;
}
