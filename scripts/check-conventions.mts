/**
 * Guards where Next's root-level convention files live.
 *
 * With the app in `src/app`, Next's build only registers `instrumentation`,
 * `middleware` and `proxy` files that sit beside `app/`, in `src/`. One at the
 * repository root is still compiled by Turbopack, so it looks fine in `.next/`
 * and under a local `next start`, which reads it straight off disk. But the
 * build never lists it as a required server file, so Vercel never packages it,
 * and at runtime Next swallows the `MODULE_NOT_FOUND`. That is how server-side
 * Sentry was off in production from August to December 2026 with nothing
 * failing: `register()` never ran, so neither did `Sentry.init` nor
 * `onRequestError`. See docs/monitoring.md.
 *
 * Pure, so it runs in CI on every push.
 *
 *   npm run check:conventions
 */
import { existsSync, readdirSync } from "node:fs";

const failures: string[] = [];
const expect = (ok: boolean, message: string) => {
  if (!ok) failures.push(message);
};

const CONVENTION = /^(instrumentation|instrumentation-client|middleware|proxy)\.(ts|tsx|js|mjs)$/;

expect(existsSync("src/app"), "expected the app directory at src/app");

const atRoot = readdirSync(".").filter((file) => CONVENTION.test(file));
expect(
  atRoot.length === 0,
  `${atRoot.join(", ")} at the repository root: with src/app, Next only registers ` +
    "these in src/, and a root-level one is compiled but never deployed",
);

const inSrc = readdirSync("src");
for (const file of ["instrumentation.ts", "instrumentation-client.ts"]) {
  expect(
    inSrc.includes(file),
    `src/${file} is missing: it is how Sentry starts (docs/monitoring.md)`,
  );
}

if (failures.length > 0) {
  console.error(`conventions check FAILED:\n - ${failures.join("\n - ")}`);
  process.exit(1);
}
console.log("conventions check passed");
