import type { LiveSession } from "./language-model";
import { AgyProcessPoolRegistry } from "./process";
import { registerAgyAcpProvider } from "./register";
import type { OpenCodeV2Cleanup, OpenCodeV2PluginContext, OpenCodeV2PluginDefinition } from "./types";

/**
 * Plugin id. It stays `google-agy` (the id of earlier releases) so hosts that
 * already know this plugin see the same id after the upgrade.
 */
export const AGY_PLUGIN_ID = "google-agy";

export const defaultPoolRegistry = new AgyProcessPoolRegistry<LiveSession>();

/** OpenCode v2 setup: registers the google-agy-acp provider. */
export async function setupAgyPlugin(ctx: OpenCodeV2PluginContext): Promise<OpenCodeV2Cleanup | void> {
  try {
    const reg = await registerAgyAcpProvider(ctx, { poolRegistry: defaultPoolRegistry });
    return () => reg.dispose();
  } catch (e) {
    console.warn(`[Agy Auth] google-agy-acp registration failed: ${e instanceof Error ? e.message : e}`);
  }
}

export const agyPluginDefinition: OpenCodeV2PluginDefinition = {
  id: AGY_PLUGIN_ID,
  setup: setupAgyPlugin,
};
