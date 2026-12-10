import assert from "node:assert/strict";
import test from "node:test";

import {
  consumeAuthCallback,
  createAuthRedirectUrl,
  getAuthCallbackFromUrl,
  getAuthActionFromUrl,
  resolveAuthCallback,
} from "../src/lib/authCallback.ts";

test("successful invite survives hash cleanup and enters password setup", () => {
  const url = new URL(
    createAuthRedirectUrl("https://imiisa.fi/", "invite"),
  );
  url.hash = "#access_token=test-token&type=invite";

  const callback = getAuthCallbackFromUrl(url);
  url.hash = "";
  const resolved = resolveAuthCallback(callback, true);

  assert.equal(resolved.mode, "password");
  assert.equal(resolved.failed, false);
  assert.equal(resolved.callback.action, "invite");
});

test("successful recovery survives hash cleanup and enters password setup", () => {
  const url = new URL(
    createAuthRedirectUrl("https://imiisa.fi/", "recovery"),
  );
  url.hash = "#access_token=test-token&type=recovery";

  const callback = getAuthCallbackFromUrl(url);
  url.hash = "";
  const resolved = resolveAuthCallback(callback, true);

  assert.equal(resolved.mode, "password");
  assert.equal(resolved.failed, false);
  assert.equal(resolved.callback.action, "recovery");
});

test("normal login no longer reopens password setup after callback consumption", () => {
  const consumed = consumeAuthCallback();
  const resolved = resolveAuthCallback(consumed, true);

  assert.equal(consumed.action, null);
  assert.equal(resolved.mode, "signin");
  assert.equal(resolved.failed, false);
});

test("expired invite without session returns to sign in and clears intent", () => {
  const url = new URL(
    createAuthRedirectUrl("https://imiisa.fi/", "invite"),
  );
  url.hash =
    "#error=access_denied&error_code=otp_expired&error_description=Email+link+expired";

  const callback = getAuthCallbackFromUrl(url);
  const resolved = resolveAuthCallback(callback, false);

  assert.equal(resolved.mode, "signin");
  assert.equal(resolved.failed, true);
  assert.equal(resolved.callback.action, null);
});

test("expired recovery without session returns to sign in and clears intent", () => {
  const url = new URL(
    createAuthRedirectUrl("https://imiisa.fi/", "recovery"),
  );
  url.hash =
    "#error=access_denied&error_code=otp_expired&error_description=Email+link+expired";

  const callback = getAuthCallbackFromUrl(url);
  const resolved = resolveAuthCallback(callback, false);

  assert.equal(resolved.mode, "signin");
  assert.equal(resolved.failed, true);
  assert.equal(resolved.callback.action, null);
});

test("callback with invite action but no session is rejected", () => {
  const url = new URL(
    createAuthRedirectUrl("https://imiisa.fi/", "invite"),
  );
  const resolved = resolveAuthCallback(getAuthCallbackFromUrl(url), false);

  assert.equal(resolved.mode, "signin");
  assert.equal(resolved.failed, true);
});

test("old invite links remain compatible before hash cleanup", () => {
  const url = new URL(
    "https://imiisa.fi/#access_token=test-token&type=invite",
  );

  assert.equal(getAuthActionFromUrl(url), "invite");
});

test("old recovery links remain compatible before hash cleanup", () => {
  const url = new URL(
    "https://imiisa.fi/#access_token=test-token&type=recovery",
  );

  assert.equal(getAuthActionFromUrl(url), "recovery");
});

test("stable query action takes precedence over stale hash action", () => {
  const url = new URL(
    `${createAuthRedirectUrl("https://imiisa.fi/", "invite")}#type=recovery`,
  );

  assert.equal(getAuthActionFromUrl(url), "invite");
});
