# Setup

How to run `cursor-cli/<model>` in your OpenClaw.

> **Status:** early release, on [ClawHub](https://clawhub.ai/plugins/openclaw-all-cli) and npm as [`openclaw-all-cli`](https://www.npmjs.com/package/openclaw-all-cli). Only Cursor CLI is supported; see [Cursor provider](providers/cursor.md) for what works.

## Requirements

| Component | Version | Check |
| --- | --- | --- |
| Node.js (for OpenClaw) | 24.16 up to 25, or 26.1 and later | `node --version` |
| OpenClaw | 2026.10.3 or later | `openclaw --version` |
| Cursor CLI (`cursor-agent`) | 2026.07.06 or later | `cursor-agent --version` |
| Cursor plan | Headless CLI allowed (admins can disable it) | see [step 1](#1-sign-in-to-cursor) |

Tested with OpenClaw 2026.10.3 and `cursor-agent` 2026.10.16 (developed against) and 2026.10.19 (proven on a clean install).

The plugin runs `cursor-agent --version` before its first process and fails a turn on a build older than 2026.07.06 (`unsupported_version`). Older OpenClaw builds treat CLI backends as text-only, with no tools and no streaming. Older `cursor-agent` builds can corrupt `cli-config.json` when several agents run at once.

### Install the requirements

Skip what `node --version`, `openclaw --version`, and `cursor-agent --version` already show in range.

1. **Node.js 24.16+.** OpenClaw refuses Node 25 and anything below 24.16 (it prints `Running on an unsupported Node`; `npm install -g` warns `EBADENGINE`). Install a current 24.x from [nodejs.org](https://nodejs.org/en/download), or with [nvm](https://github.com/nvm-sh/nvm): `nvm install 24`. Use a Node whose global npm prefix you can write (nvm does), so `npm install -g` needs no `sudo`.

   Without nvm or a browser, unpack the official tarball into your home (use `arm64` instead of `x64` on ARM; any 24.x from 24.16 on works):

   ```sh
   curl -fsSL https://nodejs.org/dist/v24.22.0/node-v24.22.0-linux-x64.tar.xz | tar -xJ -C "$HOME"
   export PATH="$HOME/node-v24.22.0-linux-x64/bin:$PATH"      # add this line to your shell profile
   node --version
   ```

   The global npm prefix is then that directory, so `npm install -g` needs no `sudo`.
2. **OpenClaw**, from npm. Pin the version this plugin was built against:

   ```sh
   npm install -g openclaw@2026.10.3
   openclaw --version
   ```

   Make sure the `bin` directory of `npm prefix -g` is on your `PATH`.
3. **Cursor CLI.** You can skip this step on Linux (glibc) or macOS: when the plugin finds no `cursor-agent`, the Connect methods offer to install the version pinned in the plugin into OpenClaw's state folder (see [Let the plugin install cursor-agent](#let-the-plugin-install-cursor-agent)). To install it yourself (Windows, Alpine, Nix, or by choice):

   ```sh
   curl https://cursor.com/install -fsS | bash      # behind a proxy it can fail once with SSL_ERROR_SYSCALL: run it again
   export PATH="$HOME/.local/bin:$PATH"     # the installer puts cursor-agent in ~/.local/bin
   cursor-agent --version
   ```

   Add that `PATH` line to your shell profile. The Gateway needs `cursor-agent` on its own `PATH`, or `cursor-cli.command` set (see [Configure](#3-configure)).

### Let the plugin install cursor-agent

On a Gateway host without `cursor-agent` (or with one older than 2026.07.06), the API key method and the terminal `login` method of [Sign in from the Control UI or the CLI](#sign-in-from-the-control-ui-or-the-cli) offer to install it, and install only after you say yes:

- **What:** Cursor's official package of the version pinned in the plugin release (`cursor-agent` 2026.11.11-b912975 today), 167 to 174 MiB to download and 527 to 602 MiB unpacked, depending on the platform (Linux packages are the smaller ones); the offer shows the exact sizes and the disk space it needs (726 to 808 MiB: about 730 MiB on Linux, about 790 to 810 MiB on macOS).
- **From where:** `https://downloads.cursor.com/` only, with redirects refused. The file's sha256 must match the hash pinned in the plugin before it is unpacked. The plugin downloads and unpacks the package itself; it never runs Cursor's install script or a shell.
- **Where it goes:** `<state dir>/tools/cursor-agent/<version>/`, where `<state dir>` is OpenClaw's state directory (`OPENCLAW_STATE_DIR`, default `~/.openclaw`). The method sets `plugins.entries.openclaw-all-cli.config.cursor-cli.command` to the absolute path of its `cursor-agent`. Nothing else changes: no `PATH`, no shell profile, nothing in `~/.local`, and a `cursor-agent` you installed yourself stays as it is. In Docker, keep the state directory on a volume and the install survives container restarts.
- **When:** only while you run a Connect method and say yes, never when the plugin is installed, at Gateway start, or during a turn. (Removal is different: when the key saved for it is removed, the plugin removes the install by itself, see [Remove the key and the managed CLI](#remove-the-key-and-the-managed-cli).)
- **Hosts:** Linux with glibc and macOS, on x64 or arm64. Windows, Alpine (musl), other processors, and OpenClaw in Nix mode (`OPENCLAW_NIX_MODE=1`) get no offer: the method says why and points here; install `cursor-agent` by hand (step 3 above).
- **Behind a proxy:** allow `downloads.cursor.com` and start the Gateway with `NODE_USE_ENV_PROXY=1`, or the download fails with the cause named.
- **Long downloads:** the Control UI dialog shows the progress. If it times out, run the same method from a terminal on the Gateway host, as the offer says: `openclaw models auth login --provider cursor-cli --method api-key-env` (or `--method login`).
- **If it fails** (download, proxy, hash, disk space, unpack limit, cancel, or a `cursor-agent` that does not run), the temporary folder is removed, the config is not changed, and an earlier install stays.
- **Update:** a working `cursor-agent` is never replaced on its own. After a plugin release that pins a newer version, run the terminal remove method below (yes to the CLI; the key can stay), then the API key method again (yes to the install). Older managed versions are removed after a successful install.
- **Remove:** see [Remove the key and the managed CLI](#remove-the-key-and-the-managed-cli).

Behind a firewall or HTTP proxy, allow `cursor.com`, `downloads.cursor.com` (the plugin's install of `cursor-agent`), and `*.cursor.sh` (the CLI, the model list, and the usage ledger at `api2.cursor.sh`). Node's `fetch` ignores `HTTPS_PROXY` unless the Gateway starts with `NODE_USE_ENV_PROXY=1`. A proxy that denies `telemetry.openclaw.ai:443` is harmless.

## 1. Sign in to Cursor

Pick one:

- **Login**, on a machine with a browser: `cursor-agent login`, then `cursor-agent status` must say you are logged in. On macOS the login is stored in the Keychain. On Linux it is `~/.config/cursor/auth.json`. Either is shared by every agent: the per-agent Cursor home (below) sees it (checked on Linux with a per-agent `CURSOR_CONFIG_DIR`). The plugin does not copy or change it.
- **API key**, on a headless host (`cursor-agent login` needs a browser): create a user API key in the Cursor Dashboard and save it with the API key method ([Sign in from the Control UI or the CLI](#sign-in-from-the-control-ui-or-the-cli)), which stores it as an OpenClaw auth profile and gives it to the Cursor process only (see [The API key](#the-api-key)). A key also counts as a login, and it is what lets the plugin record each turn's token usage (see [Usage](providers/cursor.md#usage)); with a login only, usage shows 0.

Check a key without exporting it. `cursor-agent status` ignores keys, so use `about`:

```sh
read -rs CURSOR_KEY                     # paste the key; nothing is echoed or kept in history
CURSOR_API_KEY="$CURSOR_KEY" cursor-agent about | grep 'User Email'
```

It must show your email. A wrong key prints `The provided API key is invalid`. If it prints `Not logged in` with a key set, run it once more (the first run right after installing `cursor-agent` can fail), and check the variable is non-empty without printing it: `[ -n "$CURSOR_KEY" ] && echo set`.

**Cursor stores credentials on disk.** The login (access and refresh tokens) lives in `~/.config/cursor/auth.json` on Linux (mode 0600; the Keychain on macOS). Whenever `cursor-agent` runs with `CURSOR_API_KEY`, it writes the key and its tokens to `$XDG_CONFIG_HOME/cursor/auth.json` too (default `~/.config/cursor/auth.json`; `CURSOR_CONFIG_DIR` does not move it), and later runs without a key then count as logged in. So the plugin moves that file for every run that gets a key from the plugin (the auth profile or the plugin config): a turn caches it in the agent's Cursor home (`<agentDir>/openclaw-all-cli/cursor-cli/key-cache/`, mode 0700), a model listing or probe in a throwaway folder it deletes afterwards, and this check in a throwaway home. The plugin deletes an agent's `key-cache` at the next Gateway start that loads the plugin, or at a turn of that agent that reaches the plugin without a key from it, so a removed key stops working and never reads as your own login. A key you export in the Gateway's environment, and a key an older plugin version ran `cursor-agent` with, did land in `~/.config/cursor/auth.json`. A command the model runs through `exec` as your user can read all of these files; see [The API key](#the-api-key). To remove every copy of a key, in this order: remove the auth profile (**Remove key** on the provider card, or `openclaw models auth logout cursor-cli:default`), and a key an older plugin version or you put in the plugin config (`openclaw config unset plugins.entries.openclaw-all-cli.config.cursor-cli.env`; then delete OpenClaw's rotated config copies next to `openclaw.json`: `openclaw.json.bak`, `openclaw.json.bak.1` to `.bak.4`, `openclaw.json.last-good`); restart the Gateway (that deletes the plugin's `key-cache` folders); then, if a key ever reached `~/.config/cursor/auth.json` (the Gateway's environment, or an older plugin version), `cursor-agent logout` (it also removes a browser login). Rotating the key at Cursor is the real remedy, since a copy may already have been read.

Each agent runs Cursor with its own config and chat store under `<agentDir>/openclaw-all-cli/cursor-cli/`, which the plugin creates.

### The API key

With OpenClaw's `exec` enabled, any command the model runs inherits the Gateway's environment and can read every variable in it, a `CURSOR_API_KEY` exported to the Gateway included. The plugin does not strip it. In order of preference:

1. **Use the login** (`cursor-agent login`). It keeps the credential out of the Gateway's environment and out of OpenClaw's files, but not out of reach of `exec`: the tokens sit in `~/.config/cursor/auth.json`, readable by a same-user command just like a key. Usage then shows 0 (see [Usage](providers/cursor.md#usage)).
2. **Save the key with the API key method** ([Sign in from the Control UI or the CLI](#sign-in-from-the-control-ui-or-the-cli)). OpenClaw keeps it in its auth store as the `api_key` profile `cursor-cli:default`; at each turn the plugin reads it from the profile OpenClaw picked for the run and gives it to the `cursor-agent` process only, and to the plugin's own probes, usage reads, and quota reads. It is not put into the Gateway's environment or the environment `exec` starts commands with. That keeps the key out of `env` output only, not out of reach (the login has the same limit): `exec` runs as the same user (unsandboxed by default), so a command can still read the key from `/proc/<pid>/environ` of the `cursor-agent` process, from OpenClaw's auth store, and from the agent's `key-cache/cursor/auth.json`, where `cursor-agent` itself writes the key and its tokens whenever it runs with a key (the plugin points it there instead of `~/.config/cursor/`, see the note on credentials on disk above). Against `exec`, exec approvals (`tools.exec.ask`) and a sandbox are the protection, for the login and the key alike.
3. **By hand, through the plugin config** (a fallback, for setups without the method). `cursor-cli.env` is passed to `cursor-agent` and to the plugin's own probes and usage reads, with the same reach as option 2; a profile key wins over it. Set it from the shell variable of the check above (in the same shell; in a new one `$CURSOR_KEY` is empty and the config gets an empty key), so the key text is never typed into a command. Run it after [step 2](#2-install-the-plugin) installs the plugin:

   ```sh
   openclaw config set plugins.entries.openclaw-all-cli.config.cursor-cli.env \
     "$(printf '{"CURSOR_API_KEY":"%s"}' "$CURSOR_KEY")" --strict-json
   unset CURSOR_KEY
   ```

   The key is visible in the process list for the moment the command runs. Do not also export it to the Gateway. The config file and its rotated copies hold the key, so protect them like any secret. For anything you do not trust, keep exec approvals on (`tools.exec.ask`) and run the agent in a sandbox, whichever option you use.
4. If you export the key to the Gateway anyway, keep exec approvals on (`tools.exec.ask`) and approve commands only from prompts you trust.

When more than one is set, the Cursor process gets the auth profile's key first, then the plugin config's, then the Gateway environment's; with none, `cursor-agent` uses its own login.

**Other `cursor-cli` profiles.** `printf '%s\n' "$CURSOR_KEY" | openclaw models auth paste-api-key --provider cursor-cli` saves a key as the profile `cursor-cli:manual` without the method's check. When OpenClaw picks that profile for a run (it picks the first `cursor-cli` profile in its order), the plugin gives its key to `cursor-agent` like the method's. Remove it with `openclaw models auth logout cursor-cli:manual --yes`. A profile also lets OpenClaw build a history prompt from a `cursor-cli` chat's own turns for a fresh Cursor chat after the chat was lost (OpenClaw 2026.10.3 did not complete that retry in the live probe). It does not carry history across a switch from an API model; the plugin's note and `sessions_history` do (see [Cursor provider](providers/cursor.md#chat-continuity-across-a-model-switch)). Whether a key is billed differently from the login is not settled yet.

### Sign in from the Control UI or the CLI

After [step 2](#2-install-the-plugin) (and a Gateway start), the provider is in the Control UI list: Models, **Connect provider**, group **OAC / Cursor-CLI**. The Control UI lists one method, the API key. The other two are terminal methods: `openclaw models auth login --provider cursor-cli --method <id>` runs all three. When `cursor-agent` is missing or too old, `api-key-env` and `login` offer to install it first ([Let the plugin install cursor-agent](#let-the-plugin-install-cursor-agent)); after a no they go on as below.

| Method (ID) | Where | What it does |
| --- | --- | --- |
| **Cursor CLI API key (CURSOR_API_KEY)** (`api-key-env`) | Control UI and terminal | Asks for a key (hidden), checks it with `cursor-agent about` (the key goes to that process's environment only, in a throwaway home), and saves it in OpenClaw's auth store as the profile `cursor-cli:default` ([option 2 of The API key](#the-api-key)): the plugin hands it to the `cursor-agent` process, the probes, and the usage reader only. The dialog ends without an error, and the provider card lists the profile. A key Cursor does not confirm (asked twice) is not saved. Without a `cursor-agent` (you declined the install, or the host is unsupported) the key is saved unchecked, with a note. A `CURSOR_API_KEY` an older version wrote to the plugin config is removed from there when the method saves the main agent's profile, which every agent falls back to (the note says so; other settings under `cursor-cli` are kept). The note also says that an older version may have left a copy in `~/.config/cursor/auth.json`, which keeps working after the key is removed, and that `cursor-agent logout` removes it (the plugin never touches that file). Saved for another agent, the profile takes precedence for that agent only, and the plugin-config key stays for the others (the note says so). The key is never logged or shown again. |
| **Use the cursor-agent login** (`login`) | terminal | Asks for nothing. It runs the same probe as the model list (`cursor-agent status`) and reports **logged in** or **not logged in**, with `cursor-agent login` as the fix. It stores nothing: OpenClaw keeps using the `cursor-agent` login. A key for the Cursor process does not count here; when one is saved (the auth profile `cursor-cli:default`, the plugin config, or the Gateway's environment), the report names where and says it takes precedence over the login. |
| **Remove the saved key or the installed Cursor CLI** (`remove`) | terminal | Asks whether to remove a `CURSOR_API_KEY` in the plugin config, and separately whether to remove the `cursor-agent` the plugin installed (it names the folder and its size). See [Remove the key and the managed CLI](#remove-the-key-and-the-managed-cli). |

**The provider card says "Not configured".** With only the `cursor-agent` login, the Control UI card for the provider (Models, provider cards) reads **Credentials: Not configured** and offers **Connect**, although every model answers. The plugin cannot change that honestly: the card is built from saved auth profiles, a key in config, or a key in the environment, and from nothing else. A login kept by the CLI is none of those, and OpenClaw reads a plugin's `syntheticAuthRefs` and `nonSecretAuthMarkers` only for its own bundled plugins (reported upstream as [openclaw/openclaw#184700](https://github.com/openclaw/openclaw/issues/184700)). The plugin writes no placeholder key and no fake profile to turn it green; a broken login must keep failing as unauthorized. To check the login, use `cursor-agent status`, `openclaw models auth login --provider cursor-cli --method login`, or `openclaw models list --provider cursor-cli`. A key saved with the API key method is a real auth profile, so the card lists it (with **Remove key**). A key in the plugin config or in the Gateway's environment did not change the card on OpenClaw 2026.10.10, and the card does not notice a lost credential, so judge the login by the model list and a turn; measurements in [Cursor provider card on OpenClaw latest](providers/cursor-card-latest.md). Details: [Cursor provider](providers/cursor.md#provider-list-and-sign-in-methods).

### Remove the key and the managed CLI

**The key saved by the API key method** is the auth profile `cursor-cli:default`: press **Remove key** on the provider card, or run `openclaw models auth logout cursor-cli:default`. The next turn runs without it. When the plugin installed `cursor-agent` for that key (it marks its folder with `.key-saved`), it also removes that `cursor-agent` by itself, at the next Gateway start that loads the plugin (a Gateway whose config names no `cursor-cli` may load it later, at first use; it sweeps then), or at a `cursor-cli` turn without a key that reaches the plugin, but only when no key is left anywhere (any `cursor-cli` key profile of any configured agent, the plugin config, the Gateway environment), no other `cursor-cli` turn runs or waits when the sweep starts and right before it deletes, and `cursor-agent status` reports no login of its own. In the Gateway such a turn rarely reaches the plugin: on 2026.11.3, after **Remove key** OpenClaw itself refuses the next `cursor-cli` chat turn ("No provider credential is configured for this model"), so the removal happens at the next Gateway start (checked live). A keyless turn run outside the Gateway (`openclaw agent --local`) starts it too. A key turn caches the key in the agent's `key-cache` folder, not in Cursor's own `~/.config/cursor/auth.json`, so a removed key does not make the status read as logged in; the plugin deletes that folder too. An auth store it cannot read keeps `cursor-agent`, as does an unclear status or a `cursor-agent` with its own login. That includes a copy of the key an older plugin version left in `~/.config/cursor/auth.json`: Cursor keeps working through it after **Remove key**, and the plugin reads it as your own login and keeps the CLI. The plugin never touches that file; run `cursor-agent logout` to remove it (that also ends a browser login). The turn that starts the removal does not wait for it; the Gateway log names the removed folder and how to connect again. A later turn fails because `cursor-agent` is gone: OpenClaw says `CLI backend executable could not be resolved`, or the plugin that it could not find the CLI binary. Connect again to install it.

**A key in the plugin config, or the managed CLI at any time:** run the remove method from a terminal:

```sh
openclaw models auth login --provider cursor-cli --method remove
```

It asks once for each thing it finds, and with neither it says `Nothing to remove: no CURSOR_API_KEY is saved in the plugin config, and the plugin has not installed Cursor CLI.` When the auth profile holds a key, it adds that the key in OpenClaw's auth store stays, naming **Remove key** and `openclaw models auth logout cursor-cli:default`.

- **The key in the plugin config:** a yes removes `CURSOR_API_KEY` from `plugins.entries.openclaw-all-cli.config.cursor-cli.env` and keeps every other setting. The note says the plugin deletes its own cached copy (the agents' `key-cache` folders) at the next Gateway start that loads it, or a `cursor-cli` turn without a key (a throwaway folder a model listing or probe is using stays until that run deletes it), and that other copies may remain: OpenClaw's rotated config copies next to `openclaw.json` (`openclaw.json.bak`, `openclaw.json.bak.1` to `.bak.4`, `openclaw.json.last-good`), and Cursor's own in `~/.config/cursor/auth.json` (the Keychain on macOS) if an older plugin version ran `cursor-agent` with the key. To remove those too: delete the rotated copies, then run `cursor-agent logout` (it also removes a browser login). Rotating the key at Cursor is the real remedy, since a copy may already have been read.
- **The managed CLI:** a yes closes the plugin's idle `cursor-agent` processes, deletes `<state dir>/tools/cursor-agent/`, and unsets `cursor-cli.command` when it points there (the plugin then looks for `cursor-agent` on the Gateway's `PATH` again). Run from a terminal it runs in its own process and cannot see the Gateway's turns, so it says so in the question, and a turn still using that `cursor-agent` may fail. A no keeps it, and the plugin then never removes it by itself. A `cursor-agent` you installed yourself is never removed.

By hand: `openclaw models auth logout cursor-cli:default`, `openclaw config unset plugins.entries.openclaw-all-cli.config.cursor-cli.env.CURSOR_API_KEY`, `openclaw config unset plugins.entries.openclaw-all-cli.config.cursor-cli.command` (only if it points into the state folder), stop the Gateway, and delete `~/.openclaw/tools/cursor-agent` (or `$OPENCLAW_STATE_DIR/tools/cursor-agent`).

## 2. Install the plugin

From ClawHub, the OpenClaw plugin catalog:

```sh
openclaw plugins install clawhub:openclaw-all-cli --accept-capabilities
```

`openclaw plugins search openclaw-all-cli` finds the listing (`code-plugin | community`). The install prints the package and its requirements, then ClawHub's security audit of the release. For 0.1.8 it reads "Outcome: Review" (scan `suspicious`): the scanner reports that Cursor's own read, grep, and glob can read any file the Gateway account can read, also in side questions (see [Permissions and tool availability](providers/cursor.md#permissions-and-tool-availability)). The audit does not stop the install. `--accept-capabilities` accepts what the plugin registers (the `cursor-cli` provider, backend, and usage reader); without it OpenClaw prints `requires capability consent` and installs nothing. No `--force` is needed for a first install or to replace an npm install. With a local Gateway running, OpenClaw applies the install through it; with none, it prints `Saved for the next Gateway start`. `openclaw plugins inspect openclaw-all-cli --json` shows `install.source: clawhub` and `install.clawpackSha256`, which equals the sha256 on the [GitHub release](https://github.com/xtimor/openclaw-all-cli/releases). Measured on OpenClaw 2026.11.3 and 2026.10.3.

From npm instead (the same tarball):

```sh
openclaw plugins install openclaw-all-cli --accept-capabilities --force
```

OpenClaw warns that an npm package is outside ClawHub review. `--force` confirms that warning (without it a terminal asks, and a script or agent shell gets `Install cancelled; rerun with --force`) and also replaces an earlier install. Each release carries npm provenance (built by this repository's GitHub Actions).

To update to the latest release, pick one path. Current OpenClaw refuses `plugins update` while the Gateway runs. With the Gateway running, run the install command again with `--force` (`openclaw plugins install clawhub:openclaw-all-cli --accept-capabilities --force`; without `--force` OpenClaw says `plugin already exists`). Or stop the Gateway through its service owner (`openclaw gateway stop`, or stop the Gateway container for Docker Compose), update, and start it again:

```sh
openclaw plugins update openclaw-all-cli
```

OpenClaw 2026.10.3 still accepts `plugins update` with the Gateway running. `update` fetches from the source of the install, ClawHub or npm.

**Moving from npm to ClawHub:** run the ClawHub install command above once. It replaces the npm install (no `--force`, and the npm copy is removed), and later updates come from ClawHub.

To install a fixed version: `openclaw plugins install clawhub:openclaw-all-cli@X.Y.Z --accept-capabilities --force` (`--force` replaces an installed version; npm: `openclaw-all-cli@X.Y.Z`, same flags). A pinned install stays on that version when you run `plugins update`; to follow the latest release again, run `openclaw plugins install clawhub:openclaw-all-cli --accept-capabilities --force`. To run your own build instead, see [Build from source](#build-from-source).

The plugin loads the first time a turn selects `cursor-cli/<model>`. It also loads at Gateway start when your config names a `cursor-cli/...` model; the account's models appear in `/model` only once it is loaded, so name one as the default model (see [Start the Gateway](#4-start-the-gateway)).

**Coming from the older `cursor-cli` plugin** (`@jeehou/openclaw-cursor-cli`, plugin id `cursor-cli`)? Remove it, do not only disable it: both plugins register the backend id `cursor-cli`, and OpenClaw keeps the first and refuses the second. The clash was seen with the older plugin disabled in config but left on disk. Run `openclaw plugins uninstall cursor-cli`, restart the Gateway, and check `openclaw plugins list` shows only `openclaw-all-cli` for Cursor. If both are present, the Gateway logs `cli backend already registered: cursor-cli (cursor-cli)` as an ERROR attributed to this plugin (see [Troubleshooting](#troubleshooting)).

## 3. Configure

All settings are optional. They live under `plugins.entries.openclaw-all-cli.config`:

| Key | Default | Meaning |
| --- | --- | --- |
| `cursor-cli.command` | `cursor-agent` | Path or name of the Cursor CLI. Set it when the Gateway's `PATH` does not include `cursor-agent`. |
| `cursor-cli.env` | none | Variables for the `cursor-agent` process only, such as `CURSOR_API_KEY` (a key in the auth profile `cursor-cli:default` wins over it). Kept out of the environment `exec` starts commands with only; not out of its reach (same user, and Cursor caches the key in the agent's `key-cache/` folder; see [The API key](#the-api-key)). |
| `cursor-cli.maxConcurrentTurns` | `4` | Turns that run at once (1 to 64). More wait in order for a free slot. |
| `cursor-cli.maxProcesses` | `8` | `cursor-agent` processes alive at once, idle ones included (1 to 64, at least `maxConcurrentTurns`). At the cap the least recently used idle process is closed. A process is also closed when its conversation ends, and after 15 idle minutes. |

The OpenClaw Control UI shows these settings as a form for the plugin, with a label and help for each field; `cursor-cli.env` values are hidden as secrets there and in `openclaw config get`, and the two limits sit under advanced.

A value outside 1 to 64 (or not an integer) is rejected by OpenClaw's config validation before the plugin loads, so fix it in the config. A `maxProcesses` below `maxConcurrentTurns` passes that check: the plugin ignores both caps with a warning, keeps your other settings such as `command`, and uses the defaults. Keep both under OpenClaw's own limit of 16 live sessions.

Model allow-list: when `agents.defaults.modelPolicy.allow` is set, it also decides which models `/model`, a session override, and `--model` may select, and the model picker lists only what it names. Add `cursor-cli/*` to it (or `cursor-cli/<name>` for single models), or remove or empty the list to allow any model; an agent with its own `agents.entries.<id>.modelPolicy.allow` needs the entry there too. Without it a Cursor model is refused before any reply: `Model override "cursor-cli/auto" is not allowed for agent "main" by agents.defaults.modelPolicy.allow. Add "cursor-cli/auto" or "cursor-cli/*" to agents.defaults.modelPolicy.allow, or remove/empty the list to allow any model.` (checked with OpenClaw 2026.10.3), and the Cursor rows are missing from the picker. A configured fallback stays eligible without the entry (OpenClaw's [CLI backends](https://docs.openclaw.ai/gateway/cli-backends) page). Add it with `openclaw config set agents.defaults.modelPolicy.allow '["cursor-cli/*"]' --strict-json` (list your other providers there too: the command replaces the list).

Compaction: Cursor's ACP mode has no compaction, so OpenClaw compacts its own transcript for `cursor-cli` agents (`/compact`, and before a turn when a chat grows past its budget). That needs an API model to write the summary. Set one, for example `openclaw config set agents.defaults.compaction.model <provider>/<model>`. Without it OpenClaw uses the agent's own model, which needs an API login; whether a Cursor API-key profile counts as one is unverified. If no usable model exists, `/compact` reports the host's reason (for example `No route-compatible authentication source is configured`); that a turn crossing the budget then fails is expected but untested. See [Compaction](providers/cursor.md#compaction).

Isolation needs no setting: every agent gets its own Cursor home with the same fixed permissions (see [Cursor provider](providers/cursor.md)). The plugin has no other settings.

Shell commands: the model's shell is OpenClaw's own `exec` tool (and `process`), so what it may run follows OpenClaw's `tools.exec.*` settings (`security`, `ask`, `timeoutSec`), its exec approvals, its sandbox, and `tools.deny`. Cursor's native shell stays denied. A command that needs approval waits for an approval client (the Control UI, an app, or a chat channel); a headless `openclaw agent` run is denied at once. A foreground command is stopped after 55 seconds (Cursor gives up at 60); long commands must run in the background and be polled with `process`, so keep `process` available. See [Shell commands](providers/cursor.md#shell-commands-openclaw-exec).

## 4. Start the Gateway

`openclaw agent` and `/model` talk to a Gateway. The default one listens on port 18789; if it is taken, pass `--port <n>` here and set `OPENCLAW_GATEWAY_PORT=<n>` for the other commands.

**You have no Gateway yet** (a fresh OpenClaw has no config, and the Gateway refuses to start without `gateway.mode`):

```sh
openclaw config set gateway.mode local
openclaw config set agents.defaults.model.primary cursor-cli/auto    # makes the plugin load at Gateway start
NO_COLOR=1 openclaw gateway run                                       # stays in the foreground; use a second terminal
```

Wait for the log line `[gateway] ready`, about 15 to 20 seconds on a first start (with `NO_COLOR=1` as above, `grep '\[gateway\] ready' gateway.log` finds it; with colors on, that pattern may miss, and a plain `grep -a ready` also matches an earlier `spawn broker ready` line). Stop it with Ctrl-C or SIGTERM. A loopback Gateway needs no auth setup for local commands. Start it from a shell where `cursor-agent` is on `PATH` (or `cursor-cli.command` is set), and with `NODE_USE_ENV_PROXY=1` behind a proxy. To keep it running, background it (`NO_COLOR=1 nohup openclaw gateway run > gateway.log 2>&1 &`; `$!` is the wrapper's pid, so find the Gateway with `ps -eo pid,comm,args | grep '[o]penclaw-gateway'`; Linux truncates the process name to 15 characters, so `pgrep -x openclaw-gateway` finds nothing) or use your own process manager. Stop it by pid: `kill -TERM <pid>`.

**After stopping, check for leftovers.** A stop with SIGTERM or SIGINT (Ctrl-C) closes every `cursor-agent` the plugin started together with its whole process group, so Cursor's `worker-server` and its `typescript-language-server` / `tsserver` children go with it, and the agent home's `pids/` folder is empty. What can still remain, and for how long:

- After a SIGKILL of the Gateway (or a crash), the processes stay until the next Gateway start, which stops them within 30 seconds for the agents the config names; any other agent's home is cleaned at its first use.
- A Gateway ended by a signal that skips its stop (for example SIGHUP) leaves the groups until the next start. Groups are detached, so a closed terminal no longer reaches `cursor-agent`.
- A `cursor-agent` group whose leader died while no Gateway ran is not stopped by the next start (nothing proves it is the plugin's); its `worker-server` exits by itself about 5 minutes after its last request.
- On Windows the plugin stops only the `cursor-agent` process, so its `worker-server` can stay for about 5 minutes.
- Children Cursor puts in a process group of their own are not covered (Cursor's native shell does; the plugin's static home denies it).
- A `worker-server` shared by two plugin processes (same agent and workspace, or Cursor's `/tmp/.cursor` fallback for long paths, where your own `cursor-agent` may share it) dies with the process that started it; the other one starts a new worker on its next request.
- A new chat Cursor refuses after it was created (an unknown model, a missing mode) keeps its small folder under `acp-sessions/`. So does a side question running when the Gateway is killed or crashes (also when its cleanup fails or the 3 s unload wait ends first), and a model listing aborted after `session/new`. These folders stay until removed by hand; the reaper removes none.
- A model listing in another host thread that answers the unload later than 150 ms, or whose thread the host ends, is not stopped until the next start's cleanup.
- The lock is released when the SIGKILL has been sent, not when the members have exited; members that remain after the SIGKILL, if any, have no lock and no later start stops them (they exit by themselves within about 5 minutes). Under a PID 1 that never reaps (a container without an init), zombie group members delay each close by up to 2 seconds, and the start-up cleanup waits the full grace per lock and logs "Part of the process group ... is still running" for zombie members.
- A model listing for which OpenClaw gives no agent directory is not recorded; a Gateway killed in its few seconds can leave that process behind.

To look: `ps -eo pid,pgid,comm,args | grep -E '[c]ursor|[w]orker-server|[t]sserver|[t]ypescript-language'`, and stop each leftover by pid with `kill <pid>`. Do not use `pkill -f`: it matches your own shell's command line.

**You already run a Gateway** (for example `~/.openclaw`): restart it once, so it loads the plugin you just installed and the default model above (set the default only if you want `cursor-cli` as your default model; otherwise the plugin loads on the first `cursor-cli/...` turn and `/model` lists the Cursor rows after it). Its environment must provide `cursor-agent` on `PATH`; with option 2 above the key is in the config, so the Gateway needs no key variable.

## 5. Verify

```sh
openclaw plugins inspect openclaw-all-cli --runtime --json
openclaw models list --provider cursor-cli
openclaw agent --model cursor-cli/auto --message "Say hi"
```

The first command must report `"status": "loaded"` and `cursor-cli` under `cliBackendIds`. The second lists your account's Cursor models (more than `auto`) and needs a running Gateway that has loaded the plugin and a login or key. The third runs through your Gateway and prints Cursor's reply; in a brand-new workspace that reply is OpenClaw's first-run greeting (it asks what to call it), which is normal. Add `--json` to see the turn's usage at `result.meta.agentMeta.usage` (`input`, `output`, `cacheRead`, `cacheWrite`, `total`; non-zero with a key, 0 with a login only). In the isolated OpenClaw (see Develop) no Gateway runs by default: run the command with `--local`, or start one as shown there and drop `--local`.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `Running on an unsupported Node (22.x)`, or `EBADENGINE` for `openclaw` | OpenClaw needs Node `>=24.16 <25 \|\| >=26.1` | Install Node 24.16+ (see [Install the requirements](#install-the-requirements)) and reinstall OpenClaw with it |
| `plugin "openclaw-all-cli" requires plugin API >=2026.10.3, but this OpenClaw runtime exposes 2026.10.2` | OpenClaw is older than 2026.10.3 | `npm install -g openclaw@2026.10.3` |
| `Cannot find module 'openclaw/plugin-sdk/...'` (or `TS2307`) during `npm run package` | The build cannot see OpenClaw's types: no global OpenClaw, or `npm install` removed the link | `npm link openclaw` after `npm install` (see [Build from source](#build-from-source)) |
| `Gateway start blocked: existing config is missing gateway.mode` | A fresh OpenClaw has no Gateway config | `openclaw config set gateway.mode local`, then start again |
| `Another gateway (pid N) already owns this state directory` | A Gateway for the same OpenClaw state is running | Use it, or stop it by pid (`kill -TERM <pid>`; `openclaw gateway stop` stops only a service install, not a `gateway run` process) and start again, or give the new one its own state with `--profile <name>` |
| The Gateway cannot bind port 18789 | Another program uses the port (wording unverified) | Stop that program, or start the Gateway with `--port <n>` and set `OPENCLAW_GATEWAY_PORT=<n>` for the other commands |
| `plugin provenance-invalid` warning, or the diagnostic "OpenClaw can't verify where this plugin came from" (`plugins inspect` shows `trust.reason`) | OpenClaw's own trust check: it trusts only official plugins. A ClawHub community install gets `provenance-invalid` (OpenClaw 2026.11.3 and 2026.10.3); on 2026.11.3 an npm install gets `third-party-npm` with no warning, on 2026.10.3 it gets `provenance-invalid` too; so does a local `.tgz` | Harmless; the plugin loads and runs. To check the release yourself: compare `install.clawpackSha256` in `plugins inspect --json` with the sha256 on the GitHub release, or run `npm audit signatures` in a project that depends on the npm package |
| `remote model catalog refresh failed` in the Gateway log at startup | Behind a proxy OpenClaw cannot refresh its remote model catalog | Harmless; ignore it |
| `Couldn't connect to OpenClaw.` from `openclaw agent` | No Gateway is running; `agent` without `--local` needs one | Start it ([step 4](#4-start-the-gateway)), or add `--local` |
| `curl`, `cursor-agent`, or the usage ledger time out or fail TLS behind a proxy | Cursor's hosts are blocked, or Node ignores the proxy | Allow `cursor.com` and `*.cursor.sh`; start the Gateway with `NODE_USE_ENV_PROXY=1` |
| `openclaw models list --provider cursor-cli` prints `No models found.` | No login and no key, or the plugin is not loaded | Sign in or set the key (step 1), restart the Gateway, name a `cursor-cli/...` default model |
| `CLI backend executable could not be resolved: cursor-agent` | The Gateway cannot find `cursor-agent` | Put it on the Gateway's `PATH`, or set `cursor-cli.command` |
| `cursor-cli/<model>` is `[indeterminate]` in `openclaw models status`, or `No models found.` from `openclaw models list --provider cursor-cli` | OpenClaw sees no Cursor login | Run `cursor-agent login` and check `cursor-agent status`, or give the Cursor process a key (step 1) |
| `OpenClaw gave no agent directory` | The host passed no `agentDir` for the turn | Report it with your OpenClaw version; the plugin will not share a home between agents |
| `Could not prepare the CLI home` | The plugin cannot write `cli-config.json` under the agent directory | Fix the directory's permissions or free disk space |
| `The CLI offers no "ask" mode` | A side question needs the `cursor-agent` read-only mode and this build has none | Run `cursor-agent update` |
| `cursor-cli keeps native read, grep, glob on in every turn...` | A run selected only some of Cursor's native `read`, `grep`, and `glob` (the message names the ones that stayed on). An empty selection (a tool cap, tools disabled, a system agent, or `tools.fs.workspaceOnly: true`) is served, with the three closed | Select all three or none, or run that turn on another model; for `workspaceOnly`, see [Workspace-only file access](providers/cursor.md#workspace-only-file-access-toolsfsworkspaceonly) |
| The model says it has no shell, or `exec` is missing | `tools.deny` hides `exec`, the run is capped or rooted, or the agent's exec host is `node` | Remove `exec` from `tools.deny`; run the turn without a cap; use exec host `gateway` or `sandbox` |
| The model reports that a tool call ran longer than 55 seconds and was stopped (or `MCP error -32001: Request timed out`) | Cursor gives up on a tool call after 60 seconds; the plugin stops a call at 55 | Ask for the command to run in the background and read it with `process`; do not hide `process` with `tools.deny` (without `process` the error tells the model not to run the call again) |
| `The CLI offers no "agent" mode, so it cannot run safely.` | A turn with host `exec` needs the `cursor-agent` agent mode and this build has none | Run `cursor-agent update` |
| `Cursor has no model "<name>" for this account` | The account does not have that model | Pick one from `openclaw models list --provider cursor-cli`, or check the plan |
| Only `cursor-cli/auto` is listed, or no `cursor-cli` model at all | **No login** (no model at all; also a refused key, a degraded `cursor-agent status`, or no `cursor-agent` to ask): the plugin lists nothing and logs nothing; after `cursor-agent login` (or setting `CURSOR_API_KEY`) the next read lists at once. **No answer** (only `cursor-cli/auto`, nothing logged): the login probe timed out; the next read asks again. **Failed listing** (only `cursor-cli/auto`): the Gateway log says `Could not list the Cursor CLI models` and why; the failure is remembered for 30 seconds, and `openclaw models list --provider cursor-cli --refresh` waits it out | Fix the login or `cursor-agent`, then run the refresh (after 30 seconds when a listing failed) |
| `Model override "cursor-cli/..." is not allowed for agent "..." by agents.defaults.modelPolicy.allow`, or the Cursor models are missing from `/model` and the picker | An explicit `modelPolicy.allow` (default or per agent) does not name `cursor-cli` | Add `cursor-cli/*` to it, or remove or empty the list (see [Configure](#3-configure)) |
| The Control UI dialog for Cursor CLI ends with `did not return a credential profile`, or `--method login` says `Cursor CLI is not logged in` | The first is a plugin version before the auth profile (or a key Cursor refused after the install); the second is the real login state | Update the plugin and connect again with a key; for the second run `cursor-agent login`, or use the API key method |
| No `cursor-cli` models in the Gateway's list | The plugin is not loaded yet, or `cursor-cli` has no working login (see the row "Only `cursor-cli/auto` is listed, or no `cursor-cli` model at all" above) | Name a `cursor-cli/...` model as the default model so it loads at Gateway start; for a missing login, fix the login as that row says |
| `cursor-agent <version> is too old: this plugin needs 2026.07.06 or newer` (`unsupported_version`) | The installed `cursor-agent` is older than the minimum | Run `cursor-agent update` |
| `All N CLI processes are busy` (`overloaded`) | The process cap is full of running turns (only possible when something broke the usual limits) | Retry; raise `maxProcesses`; report it if it repeats |
| `The plugin is shutting down` | The Gateway is stopping or the plugin is reloading | Retry once the Gateway is back |
| A log line `Stopped CLI process <pid>, which a previous Gateway left running` | A Gateway was killed and left `cursor-agent` running; the plugin cleaned it up | Nothing. Stop the Gateway with SIGTERM next time to avoid it |
| `` `ps` is not available `` | The host has no `ps`, so processes are not recorded and a killed Gateway's leftovers are not cleaned | Install `ps` (procps); check for stray `cursor-agent` processes by hand |
| `The CLI speaks ACP protocol N` | `cursor-agent` speaks a protocol this plugin does not | Run `cursor-agent update`, or update the plugin |
| The turn fails with `Cursor internal server error: Error: ...`, `Cursor rejected the request (invalid request format): ...`, `Cursor rate limit reached (usage limit): ...`, `Cursor hit a temporary rate limit (resource exhausted): ...`, `Cursor authentication failed (unauthorized): ...`, `Cursor payment required: ...`, `Cursor is overloaded ...`, or `Cursor timed out ...` | Cursor reported a failed turn (network, sign-in, plan, rate limit) and the plugin turned it into an error; the text after the colon is Cursor's own. A "rate limit reached (usage limit)" turn means the account's own plan is exhausted; a "hit a temporary rate limit" turn is a short backend throttle, unrelated to the plan, and retries on its own | For "usage limit": check the plan or payment method. For a temporary rate limit: wait and retry; no action needed. Otherwise: sign in again, or fix the network or proxy for `*.cursor.sh`. See [Errors](providers/cursor.md#errors) |
| `Cursor refused the request, check the API key and settings (API key revoked or not allowed for this organization): Check your settings to continue` | Cursor asked for a settings check: the API key is invalid or revoked, or the client is outdated | Set a valid `CURSOR_API_KEY` or sign in again; run `cursor-agent update` |
| `The CLI rejected its login` | `cursor-agent` refused the ACP login | Run `cursor-agent login` and check `cursor-agent status` |
| Usage shows 0 for `cursor-cli` turns | No `CURSOR_API_KEY` for the Cursor process (login only; see [The API key](#the-api-key)), or the usage ledger failed. The Gateway log then holds `Cursor usage: the API key was rejected (...)`, `Cursor usage: unexpected ledger answer (...)`, or `Cursor usage unavailable for 3 turns in a row (last: ...)`, each followed by "usage is off for 10 min"; a network error behind a proxy has no warning until the third turn | Set a valid `CURSOR_API_KEY`; behind an HTTP proxy start the Gateway with `NODE_USE_ENV_PROXY=1`; see [Usage](providers/cursor.md#usage) |
| After a switch the model does not know the earlier turns | Before 2026.12.1 OpenClaw does not copy history from another model into `cursor-cli` (2026.12.1 does); the model reads it with `sessions_history`. That tool is denied (`tools.deny`), or the chat runs with `--local`, which has no Gateway for it | Remove `sessions_history` from `tools.deny`; run the chat through a Gateway |
| `cli backend already registered: cursor-cli (cursor-cli)` (ERROR, logged for `openclaw-all-cli` at Gateway start) | Two plugins register the backend id `cursor-cli`. The name in brackets is the plugin that registered it first, here the older `cursor-cli` plugin (`@jeehou/openclaw-cursor-cli`); this plugin is the second one and OpenClaw refuses it, so its backend is not used. The plugin registers the id once and cannot tell from the config whether the older one is loaded, so it prints no warning of its own | Remove the older plugin: `openclaw plugins uninstall cursor-cli` (disabling it may not be enough), then restart the Gateway |
| `CLI session not found` (`session_expired`) | Cursor does not know the chat: it belongs to another agent's home or was deleted. OpenClaw may retry with a fresh chat and its own history only when it has history to reseed (2026.10.3 did not in the live probe; 2026.12.1 does, and the turn is answered) | Start a new chat with `/reset` |
| `Capability mismatch: Cursor CLI does not report <what> (parity row Pn), which the plugin's manifest needs` (`capability_mismatch`) | This `cursor-agent` build lacks a capability the plugin needs: session resume (P5) or HTTP MCP servers (P7). The turn failed right after the handshake: no chat was created or loaded and no prompt was sent. Resumed chats get the same text | Run `cursor-agent update`; if it repeats, report it with `cursor-agent --version` |
| `The CLI offered no "cursor_login" login method` | `cursor-agent` no longer lists the login method the plugin uses | Run `cursor-agent update`; report it with `cursor-agent --version` |
| `Another turn of this chat is still running in a CLI process` | Two turns reached one chat at the same time | Retry once the first turn is done |
| `The CLI does not list models` | The `cursor-agent` build reports no model list | Use `cursor-cli/auto`, or run `cursor-agent update` |
| `A turn is already running in this session` | Two turns reached one Cursor process | Wait for the first turn; if it repeats, report it in the repository issue tracker |
| `The CLI refused the request` | Cursor declined the prompt | Rephrase the prompt, or check the plan's content rules |
| `The working directory "<dir>" does not exist` | The agent's workspace was removed | Recreate the directory or change the agent's workspace |
| A turn hangs with no output | Known `cursor-agent` transport stalls | Update `cursor-agent`; the OpenClaw watchdog ends the turn |
| `package install requires compiled runtime output` | The plugin was installed without a build (for example with `--link`) | Install from ClawHub or npm ([step 2](#2-install-the-plugin)), or run `npm run package` and install the `.tgz` |

## Develop

This section is for working on the plugin. [Build from source](#build-from-source) below uses your global OpenClaw; the rest uses an isolated one. `npm run dev:env` sets up the isolated setup in one go (Node 24 and OpenClaw in `.spike/`, npm deps, `cursor-agent`). The isolated OpenClaw lives under `.spike/` (gitignored), never touches `~/.openclaw`, and gives the build its types, so `npm link openclaw` is not needed there:

```sh
npm run dev:setup      # installs Node 24 and OpenClaw 2026.10.3 into .spike/ when missing
npm run dev:install    # builds, packs, and installs this plugin into the isolated OpenClaw
npm run dev:openclaw -- agent --local --model cursor-cli/auto --message "Say hi"
npm run dev:openclaw -- gateway run --allow-unconfigured --auth none --port 18911   # a Gateway for multi-turn checks
OPENCLAW_GATEWAY_PORT=18911 npm run dev:openclaw -- agent --model cursor-cli/auto --message "Say hi"
npm test               # unit tests, import-boundary test, parity-suite test, and (when .spike holds OpenClaw) the host-contract tests
npm run typecheck
npm run test:live      # real cursor-agent; needs a Cursor login and no sandbox
npm run test:regression -- --openclaw latest   # Gateway regression tier; no Cursor login (default: --openclaw min)
npm run test:regression:ui -- --openclaw latest   # Control UI regression tier in headless Chromium; no Cursor login
npm run test:regression:live -- --openclaw latest   # live tier: test/live/ on the pinned cursor-agent; needs CURSOR_API_KEY
```

`npm test` needs no Cursor login. The host-contract tests (`test/host-contract.test.ts`) load OpenClaw's own code from `.spike/openclaw/node_modules/openclaw/dist` (or the directory in `OPENCLAW_ALL_CLI_HOST_DIST`) and run it against the plugin's real backend, so they pin what the backend relies on in OpenClaw 2026.10.3 (host-served `exec`/`process`, the MCP config file and its `--mcp-config` flag, the live-session fingerprint); they are skipped when that directory is missing. The parity-suite test (`test/parity-suite.test.ts`) fails when the manifest, the parity matrix, the provider page (`docs/providers/cursor.md`), and the live tests disagree. `npm run test:live` runs one live test per decided parity row plus the success-signal scenario (`test/live/success-signal.live.test.ts`); the success-signal scenario is skipped without `CURSOR_API_KEY` (its usage check needs the key).

`npm run test:regression` (`scripts/regression.sh gateway [--openclaw <min|latest|extended-stable|beta|X.Y.Z>]`) is the Gateway regression tier: it installs Node and the chosen OpenClaw into `.regression/openclaw-<version>/` (`min` is `package.json` `openclaw.compat.minGatewayVersion`; a dist-tag resolves through npm), packs the plugin, installs the `.tgz` into a fresh state there, and runs `test/regression/gateway/` against a real Gateway with the fake `cursor-agent` as the CLI. It prints the resolved OpenClaw version and the tarball's sha256, needs no secret, and never touches `.spike/` or `~/.openclaw`. `npm test` skips those files (they run only with `OPENCLAW_ALL_CLI_REGRESSION=1`, which the script sets). `scripts/regression.sh resolve min latest beta` prints what those requests resolve to, as JSON grouped by version; `--tgz <file>` tests an already packed plugin instead of building one (it becomes the one tarball in `.regression/pack`, which the update scenario installs again), and `--result <file>` writes a JSON summary of the run (both for CI, see [Release](release.md#regression-tier-in-ci)). `npm run test:regression:ui` (`scripts/regression.sh ui`) is the Control UI tier: the same setup, then `test/regression/ui/` drives the Control UI of such a Gateway in Playwright's headless Chromium (the pinned `playwright` devDependency; install its browser once with `npx playwright install chromium`). The page reaches only the Gateway on localhost; a failing check saves its screenshot and page text in `.regression/ui-screenshots/<version>/` and names them in its message.

`npm run test:regression:live` (`scripts/regression.sh live [--turn-cap <n>]`) is the live tier: it needs `CURSOR_API_KEY` (without it, it stops at once with one line and starts nothing) and the network to Cursor. The same OpenClaw setup, then it installs the `cursor-agent` build the plugin pins (`scripts/install-cursor-agent.mjs`: version, URL and sha256 from `src/adapters/cursor/install.ts`; a sha256 mismatch fails before anything is unpacked) into `.regression/cursor-agent/`, and runs `test/live/` on it with up to 3 tries per test, one file at a time. Every cursor-agent turn goes through a meter (`test/live/turn-meter.mjs`) that refuses turns past the cap (default 400, or `LIVE_TURN_CAP`) with `turn cap N reached`. After the run, `scripts/live-tokens.mjs` sums the run's Cursor tokens from the usage ledger by the run's own conversation ids (waiting up to 60 s for late events; still missing means `unknown`, never 0). The run's records are in `.regression/live/<version>/` (turn log, tries, tokens, measurements), and `--result <file>` adds them to the JSON summary. `LIVE_TESTS="test/live/a.live.test.ts test/live/b.live.test.ts"` narrows the files (for trying the tier, not for a gate). The tests run under `scripts/run-bounded.sh`: they are stopped, and the run is failed with the reason, after `LIVE_BUDGET_MINUTES` (default 105) or when Vitest has not exited `LIVE_EXIT_GRACE_SECONDS` (default 120) after the run ended; every process the run started (a Gateway, a mock server) is stopped when it ends, where `/proc` exists (Linux; on macOS the sweep after a run finds only what still descends from Vitest, and the live harness itself stops what a file left). On OpenClaw 2026.11 and later the model catalog comes from `catalog.openclaw.ai`; where that is unreachable, the checks that need a cursor-cli model in it (#75, Test connection) skip with that reason.

### Build from source

For a change of your own, or a commit that is not released yet. The build needs Node, npm, and a global OpenClaw installed with npm (it takes OpenClaw's types from there):

```sh
git clone https://github.com/xtimor/openclaw-all-cli.git
cd openclaw-all-cli
npm install
npm link openclaw        # after npm install: it points the build at the global OpenClaw's types
npm run package          # builds dist/ and writes openclaw-all-cli-<version>.tgz
openclaw plugins install ./openclaw-all-cli-$(node -p "require('./package.json').version").tgz --accept-capabilities --force
```

Run `npm link openclaw` after every `npm install`, which removes the link. Without it the build fails with `Cannot find module 'openclaw/plugin-sdk/...'`. After `git pull`, run `npm run package` again and reinstall the same way: the plugin runs from `dist/`, which is not rebuilt for you. Do not install the checkout directory with `--link`: OpenClaw scans the whole directory, and a checkout that also holds a development toolchain fails to load. The Gateway log warns `plugin provenance-invalid` for it (see Troubleshooting); that is harmless. To go back to the release: `openclaw plugins install clawhub:openclaw-all-cli --accept-capabilities --force`.

### Versions

The version in git is `0.0.0`. A release sets it from the tag `vX.Y.Z` (`scripts/release.sh`), so the tag is the single source. Do not bump it by hand. How to cut a release, run a dry run, and roll back: [Release](release.md).

### Changelog

[`CHANGELOG.md`](../CHANGELOG.md) lists what changed for users of the plugin, version by version. A change that alters what a user sees (behavior, setup or configuration, docs a user follows, a fixed issue) adds one line under `## Unreleased` in the same pull request; internal-only changes (CI, tests, tooling) add none. A release publishes its section as the GitHub release notes. The format, the checks, and how a release stamps the version: [Release](release.md#changelog).

### Checks (CI)

`npm run ci` runs every local check a pull request must pass (`scripts/ci-check.sh`, fail-fast, no Cursor login): the isolated Node and OpenClaw in `.spike/`, `npm ci`, typecheck, `npm test`, build, the package allowlist test (`test/package-contents.test.ts`, with the real `dist/`), `npm pack --dry-run`, and an install smoke check that installs the packed `.tgz` into a throwaway OpenClaw state and requires the plugin to be `loaded` with the `cursor-cli` backend. The smoke check never touches `.spike/state` or `~/.openclaw`. GitHub Actions (`.github/workflows/ci.yml`) runs the same script on every pull request and every push to `main`, with no secrets. GitHub Actions also runs two checks that `npm run ci` does not. The `actionlint` job runs [actionlint](https://github.com/rhysd/actionlint) (its official Docker image, pinned by digest) on every workflow: the job graphs, `needs` and outputs, expressions, reusable-workflow inputs and permissions, which GitHub otherwise checks only when a workflow runs. Its shellcheck pass lints the inline bash of every `run:` block (its pyflakes pass is off: no workflow runs Python). The `clawhub` job runs ClawHub's own CLI (`clawhub`, pinned to an exact version by `CLAWHUB_VERSION`) on the packed `.tgz`: Plugin Inspector (`clawhub package validate`) and `clawhub package publish --family code-plugin --dry-run`. It never publishes and needs no secret, so pull requests from forks run it too. Live tests (`npm run test:live`) are not part of it.
