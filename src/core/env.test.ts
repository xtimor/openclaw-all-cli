import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { cliProcessEnv } from "./env.ts";

describe("cliProcessEnv", () => {
  const home = { CURSOR_CONFIG_DIR: "/agent/home" };
  const turn = (env: Record<string, string>, cwd = "/work") => ({ env, cwd });

  it("replaces a temp dir inside the working directory with the Gateway's, and drops one the Gateway does not set", () => {
    const env = cliProcessEnv(turn({ PATH: "/bin", TMPDIR: "/work/.openclaw/tmp", TMP: "/work/scratch", TEMP: "/work" }), home, { TMPDIR: "/gw" });
    expect(env).toEqual({ PATH: "/bin", TMPDIR: "/gw", CURSOR_CONFIG_DIR: "/agent/home" });
  });

  it("replaces OpenClaw's run scratch outside the working directory too (a session root above it)", () => {
    expect(cliProcessEnv(turn({ TMPDIR: "/project/.openclaw/tmp" }, "/project/sub"), home, { TMPDIR: "/gw" }).TMPDIR).toBe("/gw");
    expect(cliProcessEnv(turn({ TMPDIR: "/elsewhere/.openclaw/tmp" }), home, { TMPDIR: "/gw" }).TMPDIR).toBe("/gw");
  });

  it("keeps a temp dir outside the user's files, and a variable the host did not set", () => {
    const env = cliProcessEnv(turn({ TMPDIR: "/var/tmp", TEMP: "/work-other/tmp" }), home, { TMPDIR: "/gw", TMP: "/gw" });
    expect(env.TMPDIR).toBe("/var/tmp");
    expect(env.TEMP).toBe("/work-other/tmp");
    expect("TMP" in env).toBe(false);
  });

  it("never hands over a Gateway temp dir that itself lies in the working directory", () => {
    const env = cliProcessEnv(turn({ TMPDIR: "/work/.openclaw/tmp" }), home, { TMPDIR: "/work/tmp" });
    expect("TMPDIR" in env).toBe(false);
  });

  it("lets the home's env win, as before", () => {
    expect(cliProcessEnv(turn({ CURSOR_CONFIG_DIR: "/host" }), home, {}).CURSOR_CONFIG_DIR).toBe("/agent/home");
  });

  describe("with a symlinked working directory", () => {
    const root = mkdtempSync(join(tmpdir(), "oac-env-"));
    const real = join(root, "real");
    const link = join(root, "link");
    mkdirSync(join(real, "logs"), { recursive: true });
    symlinkSync(real, link);
    afterAll(() => rmSync(root, { recursive: true, force: true }));

    it("treats the real path of the working directory as the working directory (OpenClaw resolves it)", () => {
      expect(cliProcessEnv(turn({ TMPDIR: join(real, "logs") }, link), home, { TMPDIR: "/gw" }).TMPDIR).toBe("/gw");
    });
  });
});
