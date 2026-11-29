import { agyPluginDefinition, setupAgyPlugin } from "./src/acp/plugin";
import type { OpenCodeV2PluginDefinition } from "./src/acp/types";

export { agyPluginDefinition, setupAgyPlugin };
export type * from "./src/acp/types";

const plugin: OpenCodeV2PluginDefinition = agyPluginDefinition;

export default plugin;
