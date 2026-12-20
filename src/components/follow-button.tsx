"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { setFollowAction } from "@/app/explore/actions";
import { FollowIcon } from "@/components/action-icons";
import { compactCount } from "@/lib/compact-count";
import { actionTile } from "@/lib/ui";

/**
 * Follow or unfollow a cube.
 *
 * Optimistic: the label flips on click rather than after the round trip, and
 * reverts if the server disagrees. Following is a low-stakes toggle people
 * click while scanning a list, so waiting on the network to acknowledge it
 * makes the list feel broken.
 *
 * Signed-out visitors still see the control — hiding it hides the feature from
 * exactly the people who need an account for it — but it routes to sign-in.
 */
export default function FollowButton({
  cubeId,
  following,
  followers,
  returnPath,
  signedIn,
  size = "md",
  tile = false,
}: {
  cubeId: string;
  following: boolean;
  followers: number;
  returnPath: string;
  signedIn: boolean;
  size?: "sm" | "md";
  /** In a cube header that turns into phone tiles (`actionTile` in ui.ts). */
  tile?: boolean;
}) {
  const router = useRouter();
  const [optimistic, setOptimistic] = useState(following);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const height = size === "sm" ? "h-8 px-2.5 text-xs" : "h-9 px-3 text-sm";
  const base =
    `inline-flex ${height} items-center gap-1.5 rounded-md border font-medium transition ` +
    "disabled:opacity-60";
  // Neither state is filled. Following is a state, not a call to action, and on
  // the cube page a filled one would out-shout Clone, which is the visitor's
  // actual primary action. "On" is a tinted fill instead.
  const style =
    (optimistic
      ? "border-line-strong bg-sunken text-ink hover:bg-hover"
      : "border-line hover:bg-hover") + (tile ? ` justify-center ${actionTile.button}` : "");

  if (!signedIn) {
    return (
      <Link
        href="/login"
        className={`${base} ${style} ${tile ? actionTile.item : ""}`}
        title="Sign in to follow cubes"
      >
        <FollowLabel word="Follow" count={followers} tile={tile} />
      </Link>
    );
  }

  const shown = followers + (optimistic === following ? 0 : optimistic ? 1 : -1);

  return (
    <span className={`relative inline-flex items-center gap-2 ${tile ? actionTile.item : ""}`}>
      <button
        type="button"
        disabled={pending}
        aria-pressed={optimistic}
        onClick={() => {
          const next = !optimistic;
          setOptimistic(next);
          setError(null);
          startTransition(async () => {
            try {
              const result = await setFollowAction(cubeId, next, returnPath);
              if (result?.error) {
                setOptimistic(!next);
                setError(result.error);
                return;
              }
              router.refresh();
            } catch {
              setOptimistic(!next);
              setError("Couldn't reach the server.");
            }
          });
        }}
        className={`${base} ${style}`}
      >
        <FollowLabel word={optimistic ? "Following" : "Follow"} count={shown} tile={tile} />
      </button>
      {error && (
        <span className={`text-xs text-red-600 dark:text-red-400 ${tile ? actionTile.note : ""}`}>
          {error}
        </span>
      )}
    </span>
  );
}

/**
 * "Follow 12" on a wide row; on a phone tile, the heart and "12" above and the
 * word alone below. Both counts are rendered and the container query shows one,
 * so the server markup is already right before hydration. The tile's count is
 * shortened ("1.2k"); the wide one has room for the exact figure.
 */
function FollowLabel({ word, count, tile }: { word: string; count: number; tile: boolean }) {
  return (
    <>
      {tile && (
        <span className={actionTile.iconRow}>
          <FollowIcon />
          {count > 0 && <span className="tabular-nums opacity-70">{compactCount(count)}</span>}
        </span>
      )}
      <span className="inline-flex items-center gap-1.5">
        {word}
        {count > 0 && (
          <span className={`tabular-nums opacity-70 ${tile ? actionTile.wideOnly : ""}`}>{count}</span>
        )}
      </span>
    </>
  );
}
