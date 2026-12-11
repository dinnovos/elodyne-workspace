import { SERVER_URL } from "../../config";

export { SERVER_URL };

/** A failed answer, with the status so a caller can word it for the person. */
export class HttpError extends Error {
  /** `body`: what the server sent with the error, when it was JSON (e.g. the existing item of a 409). */
  constructor(message: string, readonly status: number, readonly body?: unknown) {
    super(message);
    this.name = "HttpError";
  }
}

async function throwIfError(res: Response): Promise<void> {
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    let body: unknown;
    try {
      body = await res.json();
      const error = (body as { error?: unknown } | null)?.error;
      if (typeof error === "string" && error) msg = error;
    } catch { /* ignore parse errors */ }
    throw new HttpError(msg, res.status, body);
  }
}

export async function apiGet<T>(
  path: string,
  params?: Record<string, string | number | boolean>,
): Promise<T> {
  const url = new URL(`${SERVER_URL}${path}`);
  if (params) {
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined) url.searchParams.set(k, String(v));
    });
  }
  const res = await fetch(url.toString());
  await throwIfError(res);
  return res.json() as Promise<T>;
}

export async function apiPost<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${SERVER_URL}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  await throwIfError(res);
  return res.json() as Promise<T>;
}

/** A file the server sends (an image), as a blob. A fetch, not an `<img src>`: it carries the app's origin like every other call. */
export async function apiGetBlob(path: string): Promise<Blob> {
  const res = await fetch(`${SERVER_URL}${path}`);
  await throwIfError(res);
  return res.blob();
}

/** Sends a file as it is (not JSON); `type` is what the file is, e.g. "image/png". */
export async function apiPostBinary<T>(path: string, body: Blob, type: string): Promise<T> {
  const res = await fetch(`${SERVER_URL}${path}`, {
    method: "POST",
    headers: { "Content-Type": type },
    body,
  });
  await throwIfError(res);
  return res.json() as Promise<T>;
}

export async function apiPut<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${SERVER_URL}${path}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  await throwIfError(res);
  return res.json() as Promise<T>;
}

export async function apiPatch<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${SERVER_URL}${path}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  await throwIfError(res);
  return res.json() as Promise<T>;
}

export async function apiDelete(path: string): Promise<void> {
  const res = await fetch(`${SERVER_URL}${path}`, { method: "DELETE" });
  await throwIfError(res);
}
