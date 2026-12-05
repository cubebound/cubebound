import { SkeletonCardGrid } from "@/components/skeleton";

/** Shown while the card browser renders. Without it, clicking Cards in the nav
 *  left the previous page frozen for the whole render (see skeleton.tsx). A
 *  filter change does not show it: that navigation runs in a transition, which
 *  keeps the current results on screen until the new ones are ready. */
export default function Loading() {
  return <SkeletonCardGrid />;
}
