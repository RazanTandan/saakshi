/**
 * Thin client for the coop API (same origin). Every non-GET request carries the session's
 * CSRF token (ADR-0012 §2); errors arrive as RFC 9457 problems and become ApiError.
 */

export class ApiError extends Error {
  readonly status: number;
  /** The problem `code` (e.g. "rate-limited") or the rule code of a rejected intent. */
  readonly code: string;
  readonly detail: string | undefined;
  readonly body: Record<string, unknown>;

  constructor(status: number, body: Record<string, unknown>) {
    const code = typeof body["code"] === "string" ? body["code"] : `http-${String(status)}`;
    super(typeof body["detail"] === "string" ? body["detail"] : code);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.detail = typeof body["detail"] === "string" ? body["detail"] : undefined;
    this.body = body;
  }
}

/** The network is down or the server did not answer. */
export class OfflineError extends Error {
  constructor(cause: unknown) {
    super("network unavailable", { cause });
    this.name = "OfflineError";
  }
}

export interface ApiOptions {
  fetch?: typeof fetch;
  base?: string;
  /** Called on any 401, so the app can return to the login screen. */
  onUnauthenticated?: () => void;
}

export class Api {
  private csrf: string | null = null;
  private readonly fetchImpl: typeof fetch;
  private readonly base: string;
  private onUnauthenticated: () => void;

  constructor(opts: ApiOptions = {}) {
    this.fetchImpl = opts.fetch ?? ((...args) => fetch(...args));
    this.base = opts.base ?? "";
    this.onUnauthenticated = opts.onUnauthenticated ?? (() => undefined);
  }

  /** Who to tell about a 401 (the session installs this once it is mounted). */
  setUnauthenticatedHandler(handler: () => void): void {
    this.onUnauthenticated = handler;
  }

  setCsrf(token: string | null): void {
    this.csrf = token;
  }

  get<T>(path: string): Promise<T> {
    return this.request<T>("GET", path);
  }

  post<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>("POST", path, body);
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (method !== "GET" && this.csrf !== null) headers["x-csrf-token"] = this.csrf;
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.base}${path}`, {
        method,
        headers,
        credentials: "same-origin",
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (err) {
      throw new OfflineError(err);
    }
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    let json: unknown = null;
    if (text !== "") {
      try {
        json = JSON.parse(text);
      } catch {
        json = { detail: text };
      }
    }
    if (!res.ok) {
      if (res.status === 401) this.onUnauthenticated();
      const problem = (json ?? {}) as Record<string, unknown>;
      const retryAfter = res.headers.get("retry-after");
      throw new ApiError(res.status, retryAfter === null ? problem : { ...problem, retryAfter });
    }
    return json as T;
  }
}
