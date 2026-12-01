import { ADAPTERS } from "./registry.ts";
import { sharedModelCatalog } from "./core/catalog.ts";
import { warnBeforeRuntime } from "./core/logger.ts";
import { createSyntheticAuthProvider } from "./core/synthetic-auth.ts";

/**
 * Provider-catalog entry named in `openclaw.plugin.json` (`providerCatalogEntry`). OpenClaw loads
 * it before the plugin runtime to ask whether each CLI's own login counts as auth, and which models
 * the account has. Composition root like `plugin.ts`. The model catalog is the adapter's shared one, the same the runtime
 * provider serves (`registerAdapters`).
 */
export default ADAPTERS.map((adapter) => createSyntheticAuthProvider(adapter, sharedModelCatalog(adapter, warnBeforeRuntime)));
