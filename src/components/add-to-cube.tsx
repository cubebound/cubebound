"use client";

import Link from "next/link";
import { useEffect, useState, useTransition, type ReactNode } from "react";

import {
  addCardAction,
  addTargetAction,
  cubeCopiesAction,
  listCubeChoicesAction,
} from "@/app/cube/actions";
import { SkeletonLine } from "@/components/skeleton";
import type { CubeChoice } from "@/db/queries/cubes";
import { btn, errorText, link, selectSm } from "@/lib/ui";

type Choice = CubeChoice & { editPath: string };

/**
 * The cube the reader last had open, remembered on this device.
 *
 * A convenience and nothing more: the server re-checks ownership of whatever
 * this holds and falls back to the most recently edited cube, so a stale or
 * missing value only costs the reader a click on Change. Storage can throw in
 * a private window, hence the guards.
 */
const LAST_CUBE_KEY = "cubebound:last-cube";

export function rememberCube(cubeId: string): void {
  try {
    localStorage.setItem(LAST_CUBE_KEY, cubeId);
  } catch {
    // Storage unavailable; the server's fallback covers it.
  }
}

function recalledCube(): string | null {
  try {
    return localStorage.getItem(LAST_CUBE_KEY);
  } catch {
    return null;
  }
}

/** Written by the editor on open, so "the cube you are working on" is literal. */
export function RememberCube({ cubeId }: { cubeId: string }) {
  useEffect(() => rememberCube(cubeId), [cubeId]);
  return null;
}

const LOST =
  "Lost contact with the server. Nothing was added. Check your connection and try again.";

/**
 * Add the open card to one of your cubes, from anywhere a card's detail box
 * opens outside the editor.
 *
 * **One request when the box opens, one more only if asked for.** Opening
 * resolves the cube you last had open, or your most recently edited one, and
 * how many copies of this card it holds. Your whole list loads only when you
 * press Change, because most of the time you are adding to the one cube
 * already on screen.
 *
 * **The box never changes size when this arrives.** `signedIn` comes from the
 * page, which reads the request-cached viewer the nav already paid for, so a
 * signed-out reader gets nothing and no request at all, and a signed-in one
 * gets the control's final shape from the first frame: the row, a placeholder
 * where the cube name will be, a disabled Add, and the hint line. Rendering
 * nothing while loading grew the box by both rows, and since the box is
 * centred it jumped upward as it opened. Every state below keeps the same two
 * rows for the same reason.
 *
 * The add itself is the editor's `addCardAction`, so ownership, suspension,
 * the token refusal and the change log all apply unchanged, and the card lands
 * in the section it would by default. Every call here catches a rejected
 * promise, per the root CLAUDE.md, so a dropped request is a message, not the
 * error page.
 */
export default function AddToCube({ cardId, signedIn }: { cardId: string; signedIn: boolean }) {
  if (!signedIn) return null;
  return <AddToCubeControl cardId={cardId} />;
}

/** The two rows every state occupies, so nothing reflows between them. */
function Rows({ row, hint }: { row: ReactNode; hint?: ReactNode }) {
  return (
    <div className="space-y-2 text-sm">
      <div className="flex min-h-9 flex-wrap items-center gap-2">{row}</div>
      <p className="min-h-4 text-xs text-subtle" aria-live="polite">
        {hint}
      </p>
    </div>
  );
}

function AddToCubeControl({ cardId }: { cardId: string }) {
  const [target, setTarget] = useState<Choice | null>(null);
  const [copies, setCopies] = useState(0);
  const [state, setState] = useState<"loading" | "hidden" | "none" | "ready">("loading");
  const [choices, setChoices] = useState<Choice[] | null>(null);
  const [picking, setPicking] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    let live = true;
    addTargetAction(cardId, recalledCube())
      .then((result) => {
        if (!live) return;
        if ("signedOut" in result) return setState("hidden");
        if ("error" in result) {
          setError(result.error);
          return setState("ready");
        }
        if (!result.cube) return setState("none");
        setTarget(result.cube);
        setCopies(result.copies);
        setState("ready");
      })
      // Failing to learn the target hides the control rather than showing a
      // broken one; the rest of the box is unaffected.
      .catch(() => live && setState("hidden"));
    return () => {
      live = false;
    };
  }, [cardId]);

  // A failed lookup keeps its space empty rather than collapsing: the rest of
  // the box is unaffected, and it does not move.
  if (state === "hidden") return <Rows row={null} />;

  if (state === "loading") {
    return (
      <Rows
        row={
          <>
            <span className="flex items-center gap-1.5 text-muted">
              Add to <SkeletonLine className="h-4 w-28" />
            </span>
            <button type="button" disabled className={`${btn.primarySm} ml-auto`}>
              Add
            </button>
          </>
        }
      />
    );
  }

  if (state === "none") {
    return (
      <Rows
        row={
          <p className="text-muted">
            <Link href="/cubes/new" className={link}>
              Create a cube
            </Link>{" "}
            to add cards to it from here.
          </p>
        }
      />
    );
  }

  const openPicker = () => {
    setPicking(true);
    if (choices) return;
    startTransition(async () => {
      // A failed load closes the picker again, so Change is back on screen to
      // retry; left open, its select sat disabled on "Loading" for good.
      try {
        const result = await listCubeChoicesAction();
        if ("error" in result) {
          setError(result.error);
          setPicking(false);
        } else setChoices(result.cubes);
      } catch {
        setError(LOST);
        setPicking(false);
      }
    });
  };

  const choose = (cubeId: string) => {
    const next = choices?.find((c) => c.id === cubeId);
    if (!next) return;
    setTarget(next);
    setPicking(false);
    setMessage(null);
    setError(null);
    rememberCube(next.id);
    startTransition(async () => {
      try {
        const result = await cubeCopiesAction(next.id, cardId);
        if ("error" in result) setError(result.error);
        else setCopies(result.copies);
      } catch {
        setError(LOST);
      }
    });
  };

  /**
   * Counts the copy and says so on the click, then confirms with the server.
   * An add is one row the reader can see the outcome of, so waiting on the
   * action's auth, ownership, insert and change log before saying "Added" was
   * pure delay. A refusal or a dropped request takes the copy back off and
   * shows why. Add stays clickable: each press is its own copy, which is what
   * the count already says.
   */
  const add = () => {
    if (!target) return;
    setError(null);
    setCopies((n) => n + 1);
    setMessage(`Added to ${target.name}.`);
    rememberCube(target.id);
    const undo = (why: string) => {
      setCopies((n) => Math.max(0, n - 1));
      setMessage(null);
      setError(why);
    };
    addCardAction(target.id, cardId)
      .then((result) => {
        if (result.error) undo(result.error);
      })
      .catch(() => undo(LOST));
  };

  return (
    <Rows
      row={
        <>
        {picking ? (
          <select
            autoFocus
            aria-label="Cube to add to"
            value={target?.id ?? ""}
            onChange={(event) => choose(event.target.value)}
            onBlur={() => choices && setPicking(false)}
            disabled={!choices}
            className={`${selectSm} max-w-60`}
          >
            {!choices && <option value={target?.id ?? ""}>Loading your cubes…</option>}
            {choices?.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.name}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-muted">
            Add to{" "}
            {target && (
              <Link href={target.editPath} className="font-medium text-ink hover:underline">
                {target.name}
              </Link>
            )}{" "}
            <button type="button" onClick={openPicker} className={link}>
              Change
            </button>
          </span>
        )}
        <button
          type="button"
          onClick={add}
          disabled={pending || !target}
          className={`${btn.primarySm} ml-auto`}
        >
          Add
        </button>
        </>
      }
      hint={
        error ? (
          <span className={errorText}>{error}</span>
        ) : message ? (
          `${message} ${copies} ${copies === 1 ? "copy" : "copies"} in the cube now.`
        ) : copies > 0 ? (
          `Already in this cube (${copies} ${copies === 1 ? "copy" : "copies"}). Add puts in another.`
        ) : (
          "Goes in the section the cube files it under."
        )
      }
    />
  );
}
