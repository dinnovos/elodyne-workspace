import { apiPost, apiPatch, SERVER_URL } from "./client";

export interface User {
  name: string;
  root_node_id: string | null;
  onboarding_completed: boolean;
  created_at: string;
  updated_at: string;
}

export interface CreateUserPayload {
  name: string;
}

export interface UpdateUserPayload {
  name?: string;
  root_node_id?: string;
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

export async function createUser(payload: CreateUserPayload): Promise<User> {
  return apiPost<User>("/api/v1/user", payload);
}

export async function updateUser(payload: UpdateUserPayload): Promise<User> {
  return apiPatch<User>("/api/v1/user", payload);
}
