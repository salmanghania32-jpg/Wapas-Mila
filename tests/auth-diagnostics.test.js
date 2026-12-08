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

test("Firebase auth diagnostics handle missing error fields", () => {
  assert.deepEqual(firebaseAuthDiagnostic({}), {
    code: "auth/unknown",
    message: "No error message provided."
  });
});
