export type AuthAction = "invite" | "recovery";

export type AuthCallbackSnapshot = {
  action: AuthAction | null;
  error: string | null;
};

export function getAuthActionFromUrl(url: URL): AuthAction | null {
  const queryAction = url.searchParams.get("auth_action");
  if (queryAction === "invite" || queryAction === "recovery") {
    return queryAction;
  }

  const hashAction = new URLSearchParams(url.hash.slice(1)).get("type");
  return hashAction === "invite" || hashAction === "recovery"
    ? hashAction
    : null;
}

export function getAuthCallbackFromUrl(url: URL): AuthCallbackSnapshot {
  const params = new URLSearchParams(url.hash.slice(1));
  const error =
    url.searchParams.get("error_description") ??
    params.get("error_description");
  return {
    action: getAuthActionFromUrl(url),
    error,
  };
}

export function resolveAuthCallback(
  callback: AuthCallbackSnapshot,
  hasSession: boolean,
) {
  if (callback.error || (callback.action && !hasSession)) {
    return {
      callback: { action: null, error: callback.error } as AuthCallbackSnapshot,
      mode: "signin" as const,
      failed: true,
    };
  }
  return {
    callback,
    mode: callback.action ? "password" as const : "signin" as const,
    failed: false,
  };
}

export function consumeAuthCallback(): AuthCallbackSnapshot {
  return { action: null, error: null };
}

export function createAuthRedirectUrl(
  baseUrl: string,
  action: AuthAction,
) {
  const url = new URL(baseUrl);
  url.searchParams.set("auth_action", action);
  return url.toString();
}
