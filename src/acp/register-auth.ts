import { createHash } from "node:crypto";
import type {
  OpenCodeV2AuthMethod,
  OpenCodeV2CommandMethod,
  OpenCodeV2ExternalMethod,
  OpenCodeV2PluginContext,
  OpenCodeV2Registration,
} from "./types";
import type { AgyProbe } from "./binary";
import { AGY_ACP_PROVIDER_ID } from "./constants";
import { classifyAgyError } from "./errors";
import type { AgyAuthMethod } from "./process";
import { AGY_ACP_PROVIDER_NAME, isRegistration } from "./register-catalog";

export type AgyAcpStatus =
  | { status: "checking" }
  | { status: "missing"; message: string }
  | { status: "failed"; message: string }
  | { status: "needs_auth"; message: string }
  | { status: "ready"; version: string };

export interface AgyAcpAuthMethodRegistration {
  integrationID: string;
  method: OpenCodeV2AuthMethod;
}

const EXTERNAL_IDS: ReadonlySet<string> = new Set(["oauth-personal", "oauth-business", "agent-platform"]);
const OAUTH_PERSONAL_LABEL = "Google login (personal account, via agy)";
const OAUTH_BUSINESS_LABEL = "Google login (Gemini Enterprise / Workspace, via agy)";

function externalMethod(
  id: string,
  label: string,
  title: string,
  description: string,
): { integrationID: string; method: OpenCodeV2ExternalMethod } {
  return {
    integrationID: AGY_ACP_PROVIDER_ID,
    method: {
      id,
      type: "external",
      label,
      form: [{ key: "confirmed", type: "boolean", title, description, default: true }],
    },
  };
}

function commandMethod(
  id: string,
  label: string,
  agyPath: string,
): { integrationID: string; method: OpenCodeV2CommandMethod } {
  return {
    integrationID: AGY_ACP_PROVIDER_ID,
    method: {
      id,
      type: "command",
      label,
      command: [agyPath, "acp", "--login"],
    },
  };
}

export function normalizeAgyPath(agyPath?: string): string | undefined {
  return agyPath && agyPath.trim().length > 0 ? agyPath : undefined;
}

/**
 * Auth methods, mapped to agy's ACP `authMethods`. When `agyPath` is available,
 * Google login methods use native OpenCode v2 `type: "command"` (`agy acp --login`);
 * otherwise they fall back to `type: "external"` terminal instructions. The plugin
 * never touches agy's OAuth tokens. The API key is stored by OpenCode (method type `key`).
 */
export function buildAuthMethods(agyPath?: string): AgyAcpAuthMethodRegistration[] {
  const commandPath = normalizeAgyPath(agyPath);
  return [
    commandPath
      ? commandMethod("oauth-personal", OAUTH_PERSONAL_LABEL, commandPath)
      : externalMethod(
          "oauth-personal",
          OAUTH_PERSONAL_LABEL,
          "Sign in with agy",
          'Run "agy" in a terminal and sign in with your Google account, then confirm here.',
        ),
    commandPath
      ? commandMethod("oauth-business", OAUTH_BUSINESS_LABEL, commandPath)
      : externalMethod(
          "oauth-business",
          OAUTH_BUSINESS_LABEL,
          "Sign in with agy",
          'Run "agy" in a terminal and sign in with your Gemini Enterprise or Workspace account, then confirm here.',
        ),
    { integrationID: AGY_ACP_PROVIDER_ID, method: { type: "key", label: "Gemini API key" } },
    externalMethod(
      "agent-platform",
      "Vertex AI / Agent Platform (Application Default Credentials)",
      "Use Application Default Credentials",
      'Run "gcloud auth application-default login" (or set GOOGLE_APPLICATION_CREDENTIALS) and configure the Google Cloud project for agy, then confirm here. Nothing is stored by OpenCode.',
    ),
  ];
}

export const AGY_ACP_AUTH_METHODS = buildAuthMethods();

export async function registerIntegration(
  ctx: OpenCodeV2PluginContext,
  getAgyPath?: () => string | undefined,
): Promise<OpenCodeV2Registration | undefined> {
  const handle = await (ctx.integration as any)?.transform?.((editor: any) => {
    editor?.update?.(AGY_ACP_PROVIDER_ID, (integration: any) => {
      integration.name = AGY_ACP_PROVIDER_NAME;
    });
    for (const registration of buildAuthMethods(getAgyPath?.())) editor?.method?.update?.(registration);
  });
  return isRegistration(handle) ? handle : undefined;
}

export interface ResolvedAuth {
  /**
   * Non-secret identity of the active credential; changes on connection or key
   * switch. Holds a truncated SHA-256 of an API key, never the key itself.
   */
  identity: string;
  connection: unknown;
  method: AgyAuthMethod;
  apiKey?: string;
}

/** Reads the active OpenCode connection. No connection means agy's own Google login. */
export async function resolveAuth(ctx: OpenCodeV2PluginContext): Promise<ResolvedAuth> {
  const api = ctx.integration?.connection;
  let connection: any;
  let credential: any;
  try {
    connection = await api?.active?.(AGY_ACP_PROVIDER_ID);
    if (connection) credential = await api?.resolve?.(connection);
  } catch {
    connection = undefined;
    credential = undefined;
  }
  const identity = connection ? `${connection.type}:${connection.id ?? connection.name}` : "none";
  if (credential?.type === "key" && typeof credential.key === "string") {
    const keyId = createHash("sha256").update(credential.key).digest("hex").slice(0, 16);
    return { identity: `${identity}#key:${keyId}`, connection, method: "gemini-api-key", apiKey: credential.key };
  }
  if ((credential?.type === "external" || credential?.type === "command") && EXTERNAL_IDS.has(credential.methodID)) {
    return { identity, connection, method: credential.methodID as AgyAuthMethod };
  }
  return { identity, connection, method: "oauth-personal" };
}

export function statusFromProbe(probe: AgyProbe): AgyAcpStatus {
  switch (probe.status) {
    case "ready":
      return { status: "ready", version: probe.version };
    case "missing":
      return { status: "missing", message: classifyAgyError(probe).message };
    case "too_old":
      return { status: "failed", message: classifyAgyError(probe).message };
    default:
      return { status: "failed", message: `agy CLI check failed (${probe.path}): ${probe.error}` };
  }
}

/** Mirrors a status into OpenCode's connection status (only `needs_auth` exists there). */
export async function publishStatus(ctx: OpenCodeV2PluginContext, status: AgyAcpStatus): Promise<void> {
  const api = ctx.integration?.connection;
  if (!api?.status || !api.active) return;
  try {
    const connection = await api.active(AGY_ACP_PROVIDER_ID);
    if (!connection) return;
    await api.status({
      integrationID: AGY_ACP_PROVIDER_ID,
      connection,
      status: status.status === "needs_auth" ? { status: "needs_auth", message: status.message } : undefined,
    });
  } catch {
    // Status display is best-effort.
  }
}
