const REDACTIONS = [
  [/AIza[0-9A-Za-z_-]{20,}/g, "[REDACTED_API_KEY]"],
  [/([?&](?:key|api_key|access_token|id_token|refresh_token|token|password)=)[^&\s\"'<>)]*/gi, "$1[REDACTED]"],
  [/\b(Bearer|Basic)\s+[^\s\"'<>]+/gi, "$1 [REDACTED]"],
  [/\b((?:access_token|refresh_token|id_token|client_secret|password|api_key|apikey)\s*[:=]\s*[\"']?)[^\s\"',;}\]]+/gi, "$1[REDACTED]"],
  [/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, "$1[REDACTED]@"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[REDACTED_TOKEN]"],
  [/\bya29\.[A-Za-z0-9._~-]{10,}/g, "[REDACTED_TOKEN]"]
];

export function firebaseAuthDiagnostic(error) {
  let message = typeof error?.message === "string" ? error.message : "No error message provided.";
  for (const [pattern, replacement] of REDACTIONS) message = message.replace(pattern, replacement);
  return {
    code: typeof error?.code === "string" ? error.code : "auth/unknown",
    message
  };
}
