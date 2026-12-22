/**
 * The Impact partner API, read-only, for the daily import.
 *
 * Kept beside the route rather than in `src/lib/`, which holds modules the
 * browser may import: this reads a server-only secret.
 *
 * The credentials are `IMPACT_ACCOUNT_SID` and `IMPACT_AUTH_TOKEN`, set in
 * Vercel's **Production** environment only, as Secret values: never
 * `NEXT_PUBLIC_`, never in Preview or `.env.local`. The token is scoped to GET
 * on Actions, Clicks and Reports. See "Affiliate performance (Impact)" in
 * docs/monitoring.md.
 *
 * **Nothing here logs or throws a response body or a request header.** Bodies
 * carry customer fields and headers carry the token, so an error says which
 * path failed and its status, and nothing else.
 */

const API = "https://api.impact.com";
const TIMEOUT_MS = 20_000;

export type ImpactCredentials = { sid: string; token: string };

/** The credentials, or null when either is unset (dev, CI, previews). */
export function impactCredentials(): ImpactCredentials | null {
  const sid = process.env.IMPACT_ACCOUNT_SID?.trim();
  const token = process.env.IMPACT_AUTH_TOKEN?.trim();
  return sid && token ? { sid, token } : null;
}

/** A failed call: the stage, the path without its query, and the status. */
export class ImpactError extends Error {
  constructor(
    readonly stage: string,
    path: string,
    readonly status: number | null,
  ) {
    super(`impact ${stage}: ${status ?? "no response"} from ${path.split("?")[0]}`);
    this.name = "ImpactError";
  }
}

function url(creds: ImpactCredentials, path: string): string {
  // Paging links come back absolute-pathed under /Mediapartners/<sid>/.
  if (path.startsWith("/Mediapartners/")) return `${API}${path}`;
  return `${API}/Mediapartners/${encodeURIComponent(creds.sid)}${path}`;
}

async function request(creds: ImpactCredentials, stage: string, path: string, accept: string) {
  const target = url(creds, path);
  // Only ever our own API host, so a paging link can never send the token elsewhere.
  if (new URL(target).origin !== API) throw new ImpactError(stage, "(foreign host)", null);
  let response: Response;
  try {
    response = await fetch(target, {
      headers: {
        Authorization: `Basic ${Buffer.from(`${creds.sid}:${creds.token}`).toString("base64")}`,
        Accept: accept,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new ImpactError(stage, path, null);
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new ImpactError(stage, path, response.status);
  }
  return response;
}

export async function getJson(creds: ImpactCredentials, stage: string, path: string): Promise<unknown> {
  const response = await request(creds, stage, path, "application/json");
  try {
    return await response.json();
  } catch {
    throw new ImpactError(stage, path, response.status);
  }
}

export async function getText(creds: ImpactCredentials, stage: string, path: string): Promise<string> {
  const response = await request(creds, stage, path, "text/csv, application/json");
  return response.text();
}

/** Impact's date parameter format: ISO 8601 to the second, in UTC. */
export function impactDate(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}
