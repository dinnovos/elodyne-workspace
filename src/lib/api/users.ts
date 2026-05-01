import { apiGet, apiPost, apiPatch } from "./client";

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

export async function getUser(): Promise<User | null> {
  try {
    return await apiGet<User>("/api/v1/user");
  } catch (e: unknown) {
    if (e instanceof Error && e.message.startsWith("404")) return null;
    throw e;
  }
}

export async function createUser(payload: CreateUserPayload): Promise<User> {
  return apiPost<User>("/api/v1/user", payload);
}

export async function updateUser(payload: UpdateUserPayload): Promise<User> {
  return apiPatch<User>("/api/v1/user", payload);
}
