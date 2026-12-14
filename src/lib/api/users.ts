import { apiPost, apiPatch, SERVER_URL } from "./client";

export interface User {
  name: string;
  onboarding_completed: boolean;
  created_at: string;
  updated_at: string;
}

export interface CreateUserPayload {
  name: string;
}

export interface UpdateUserPayload {
  name?: string;
  onboarding_completed?: boolean;
}

/** What the server says about the user: found, definitely none yet, or not reachable at all. */
export type UserLookup =
  | { state: "found"; user: User }
  | { state: "none" }
  | { state: "unreachable"; reason: string };

/**
 * Looks the user up telling "there is no user" (a fresh install: show the welcome wizard)
 * apart from "the server did not answer" (show a connection error, create nothing).
 */
export async function lookupUser(): Promise<UserLookup> {
  let res: Response;
  try {
    res = await fetch(`${SERVER_URL}/api/v1/user`);
  } catch (e) {
    return { state: "unreachable", reason: e instanceof Error ? e.message : String(e) };
  }
  if (res.status === 404) return { state: "none" };
  if (!res.ok) return { state: "unreachable", reason: `${res.status} ${res.statusText}` };
  return { state: "found", user: await res.json() as User };
}

/** How long the app waits for a server that is still starting before it says it is down. */
export const SERVER_WAIT_MS = import.meta.env.DEV ? 3_000 : 20_000;
const SERVER_RETRY_EVERY_MS = 500;

/**
 * `lookupUser` that keeps asking while the server does not answer: the desktop app launches its
 * server at the same time as the window, and the server needs a moment to open the database.
 * Only a server that stays silent for `waitMs` counts as unreachable.
 */
export async function lookupUserWaiting(waitMs: number = SERVER_WAIT_MS): Promise<UserLookup> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const lookup = await lookupUser();
    if (lookup.state !== "unreachable" || Date.now() >= deadline) return lookup;
    await new Promise<void>((resolve) => setTimeout(resolve, SERVER_RETRY_EVERY_MS));
  }
}

export async function createUser(payload: CreateUserPayload): Promise<User> {
  return apiPost<User>("/api/v1/user", payload);
}

export async function updateUser(payload: UpdateUserPayload): Promise<User> {
  return apiPatch<User>("/api/v1/user", payload);
}
