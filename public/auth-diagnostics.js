const REDACTIONS = [
  [/AIza[0-9A-Za-z_-]{20,}/g, "[REDACTED_API_KEY]"],
  [/([?&]key=)[^&\s"'<>)]*/gi, "$1[REDACTED]"],
  [/\bBearer\s+[^\s"'<>]+/gi, "Bearer [REDACTED]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[REDACTED_TOKEN]"]
];

export function firebaseAuthDiagnostic(error) {
  let message = typeof error?.message === "string" ? error.message : "No error message provided.";
  for (const [pattern, replacement] of REDACTIONS) message = message.replace(pattern, replacement);
  return {
    code: typeof error?.code === "string" ? error.code : "auth/unknown",
    message
  };
}
