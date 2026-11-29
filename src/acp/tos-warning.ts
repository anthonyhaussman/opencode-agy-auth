import type { PluginClient } from "./types";

export const AGY_TOS_APPEAL_URL =
  "https://docs.google.com/forms/d/e/1FAIpQLScOJWibQ_-hYuVv63kJTgEqlgAaOwRLGFTbXm-QY1gz8U0CGA/viewform";

export const AGY_TOS_WARNING_TITLE = "Antigravity Terms of Service Risk";

export const AGY_ACP_TOS_WARNING =
  "Google's Antigravity policy names OpenCode as a third-party tool. The google-agy-acp provider drives your local " +
  "agy CLI, but its Google-login methods may still get your Google account disabled. The Gemini API key and " +
  "Vertex (Agent Platform) methods are the recommended way to use google-agy-acp.";

let acpTosWarningEmitted = false;

/**
 * Emits the google-agy-acp Terms of Service warning once per process.
 * Always logs to the console; also shows an error toast when the client supports it.
 */
export function emitAgyAcpTosWarning(client?: PluginClient): void {
  if (acpTosWarningEmitted) {
    return;
  }
  acpTosWarningEmitted = true;
  console.warn(`[Agy Auth] WARNING: ${AGY_ACP_TOS_WARNING} Appeal form: ${AGY_TOS_APPEAL_URL}`);

  const showToast = client?.tui?.showToast;
  if (!showToast) {
    return;
  }

  try {
    void Promise.resolve(
      showToast.call(client.tui, {
        body: {
          title: AGY_TOS_WARNING_TITLE,
          message: AGY_ACP_TOS_WARNING,
          variant: "error",
          duration: 15000,
        },
      }),
    ).catch(() => undefined);
  } catch {
    // Toast delivery is best-effort; the console warning already ran.
  }
}

/** Resets the once-per-process guard. Test-only. */
export function resetAgyTosWarningForTesting(): void {
  acpTosWarningEmitted = false;
}
