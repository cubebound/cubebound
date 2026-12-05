import { SkeletonForm } from "@/components/skeleton";

/** Without this, /cubes/new borrowed /cubes' list skeleton. */
export default function Loading() {
  return <SkeletonForm width="max-w-3xl" fields={3} />;
}
