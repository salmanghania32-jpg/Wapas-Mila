import assert from "node:assert/strict";
import { test } from "node:test";
import { firebaseAuthDiagnostic } from "../public/auth-diagnostics.js";

test("Firebase auth diagnostics retain code and message while redacting credentials", () => {
  const diagnostic = firebaseAuthDiagnostic({
    code: "auth/internal-error",
    message: "API key AIzaSyDUMMY_API_KEY_0123456789; failed request?key=AIzaSyDUMMY_API_KEY_0123456789 and Bearer opaque-token plus token eyJabcdefghijk.payload.signature"
  });

  assert.equal(diagnostic.code, "auth/internal-error");
  assert.match(diagnostic.message, /failed request\?key=\[REDACTED\]/i);
  assert.match(diagnostic.message, /\[REDACTED_API_KEY\]/);
  assert.match(diagnostic.message, /Bearer \[REDACTED\]/);
  assert.match(diagnostic.message, /\[REDACTED_TOKEN\]/);
  assert.doesNotMatch(diagnostic.message, /AIzaSyDUMMY|eyJabcdefghijk|payload\.signature/);
});

test("Firebase auth diagnostics redact common OAuth, query, Basic auth, and credential-field secrets", () => {
  const diagnostic = firebaseAuthDiagnostic({
    message: 'request?refresh_token=refresh-secret&password=pw-secret Authorization: Basic dXNlcjpwYXNz access_token="ya29.oauth-secret-value" client_secret: secret-value'
  });

  assert.match(diagnostic.message, /refresh_token=\[REDACTED\]/);
  assert.match(diagnostic.message, /password=\[REDACTED\]/);
  assert.match(diagnostic.message, /Basic \[REDACTED\]/);
  assert.match(diagnostic.message, /access_token=\[REDACTED\]/);
  assert.match(diagnostic.message, /client_secret: \[REDACTED\]/);
  assert.doesNotMatch(diagnostic.message, /refresh-secret|pw-secret|dXNlcjpwYXNz|oauth-secret-value|secret-value/);
});

test("Firebase auth diagnostics redact credentials embedded in URLs", () => {
  const diagnostic = firebaseAuthDiagnostic({
    message: "Request failed at https://user-name:super-secret@example.test/path"
  });

  assert.match(diagnostic.message, /https:\/\/\[REDACTED\]@example\.test/);
  assert.doesNotMatch(diagnostic.message, /super-secret/);
});

test("Firebase auth diagnostics handle missing error fields", () => {
  assert.deepEqual(firebaseAuthDiagnostic({}), {
    code: "auth/unknown",
    message: "No error message provided."
  });
});
