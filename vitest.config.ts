import type { TestSequencer, TestSpecification } from "vitest/node";
import { defineConfig } from "vitest/config";

const live = process.env.OPENCLAW_ALL_CLI_LIVE === "1";
const regression = process.env.OPENCLAW_ALL_CLI_REGRESSION === "1";

/**
 * The regression tiers' file order: by path, every run (epic-regression-gate ticket 4.10). The files share one OpenClaw
 * state, and Vitest's own order follows its cache of earlier runs, so a tier run could meet a state that no earlier run
 * had. Path order also keeps the conditions the scenarios were written under: in the Gateway tier auth-setup is first
 * (its #39 check needs a Gateway that loaded the plugin at start with an empty auth store), in the UI tier key-actions
 * saves a key before provider-card. No sharding: the tiers run unsharded.
 */
class PathOrder implements TestSequencer {
  shard(files: TestSpecification[]): TestSpecification[] {
    return files;
  }

  sort(files: TestSpecification[]): TestSpecification[] {
    return [...files].sort((a, b) => (a.moduleId < b.moduleId ? -1 : a.moduleId > b.moduleId ? 1 : 0));
  }
}

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    testTimeout: 15_000,
    // Live and regression tests share one isolated OpenClaw state per run; two `openclaw agent` runs at once contend for it.
    fileParallelism: !live && !regression,
    // A live test drives a real model: it passes when any of its 3 tries passes (epic-regression-gate ticket 4.5), and the
    // live tier's tries reporter (test/live/tries-reporter.ts) records how many it took. Every other test runs once.
    retry: live ? 2 : 0,
    ...(regression ? { sequence: { sequencer: PathOrder } } : {}),
  },
});
