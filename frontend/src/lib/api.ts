export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export function getCsrfToken(): string {
  return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content || "";
}

export function setCsrfToken(token: string) {
  let meta = document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]');
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = "csrf-token";
    document.head.appendChild(meta);
  }
  meta.content = token;
}

export async function refreshCsrf(path = "/"): Promise<void> {
  try {
    const res = await fetch(path, { credentials: "include" });
    const html = await res.text();
    const match = html.match(/name="csrf-token"\s+content="([^"]+)"/);
    if (match?.[1]) setCsrfToken(match[1]);
  } catch {
    // Ignore when offline
  }
}

export async function api<T = unknown>(url: string, options: RequestInit = {}): Promise<T> {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    throw new ApiError("You are offline. Check your connection and retry.", 0);
  }
  const method = (options.method || "GET").toUpperCase();
  const headers = new Headers(options.headers || {});
  if (!(options.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
    headers.set("X-CSRFToken", getCsrfToken());
  }
  const res = await fetch(url, { ...options, headers, credentials: "include" });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = { error: res.ok ? "Unexpected response format" : `Server error (${res.status})` };
  }
  if (!res.ok) {
    throw new ApiError(
      (typeof data.error === "string" && data.error) || `Request failed (${res.status}). Please retry.`,
      res.status
    );
  }
  return data as T;
}
