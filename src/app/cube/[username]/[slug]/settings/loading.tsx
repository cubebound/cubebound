import { SkeletonForm } from "@/components/skeleton";

/** Shown while cube settings render: a form, so a form's shape, not the cube
 *  page's columns. See src/components/skeleton.tsx for why it exists. */
export default function Loading() {
  return <SkeletonForm />;
}
