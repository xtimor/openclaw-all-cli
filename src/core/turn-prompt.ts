import { OPENCLAW_MCP_SERVER, splitMcpArgs } from "./mcp-target.ts";
import { SYSTEM_PROMPT_TRANSPORT_MARKER, neutralizeBlockMarkers } from "./system-prompt.ts";
import type { ExecutionMode } from "./ports.ts";
import type { ExecuteContext } from "./sdk-types.ts";

/** The note's last sentence: where to read what the model cannot see, under OpenClaw's policy. */
const READ_HISTORY =
  'When the user refers to something you cannot see here, read the conversation with the OpenClaw tool `sessions_history` (sessionKey "current") before you answer, if that tool is available.';

/**
 * AD-2, AD-5: names OpenClaw and its tool, never a CLI. Before OpenClaw 2026.12.1 the host refuses to copy history
 * across an auth boundary, so the model reads it through a tool that stays under OpenClaw's policy.
 */
export const CONTINUITY_NOTE =
  "[OpenClaw] This chat is part of an OpenClaw conversation. Turns answered by other models, before this chat started or between your turns, are not in your context. " +
  READ_HISTORY;

/**
 * The note on a host that replays its transcript into a fresh CLI chat (OpenClaw 2026.12.1 and later, issues #144 and
 * #146): the earlier turns may follow in the host's history prompt, so the note does not deny them. Turns answered
 * between this chat's turns are still not in the chat: the host replays history only into a fresh chat.
 */
export const CONTINUITY_NOTE_WITH_REPLAY =
  "[OpenClaw] This chat is part of an OpenClaw conversation. Turns answered by other models before this chat started may follow as OpenClaw's history; turns they answer between your turns are not in your context. " +
  READ_HISTORY;

/**
 * An argument the backend's `resolveExecutionArgs` appends when the host serves its own `exec` for
 * the run (`hostOwnedTools`), which `execute` does not receive otherwise. `execute` removes it
 * before the CLI is launched and tells the adapter through `OpenParams.hostShell`.
 */
export const HOST_SHELL_ARG = "--openclaw-all-cli:host-shell";

/** The tool whose presence in the host's tool list makes a turn a host-shell turn. */
export const HOST_SHELL_TOOL = "exec";

/** The tool that polls a command `exec` moved to the background. */
export const HOST_PROCESS_TOOL = "process";

/**
 * AD-2: names OpenClaw and its tools, never a CLI. The CLI's own shell is refused by its config
 * without the host being asked, so the model learns where commands run from this sentence (issue #76).
 * Without `process` a command cannot be polled, so the text says to keep commands short instead.
 *
 * A finished `exec` call's result is the command's output. A model took a short output (`out:<16 hex digits>`) for a
 * process handle, polled `process` with it, and ran the command again, up to three times in one turn, then quoted an
 * earlier run (issue #156): a command with side effects ran more than once. So the sentence says the result is the
 * output, whatever it looks like, and not to run the command again to check it; `process` takes only the session
 * `exec` names for a command still running.
 */
export function shellNote(hasProcess: boolean): string {
  return (
    "[OpenClaw] The native shell is disabled in this chat. Run commands with the OpenClaw `exec` tool. " +
    "A finished `exec` call returns the command's own output, even when that output is short or looks like an ID: " +
    "report it as it is, and do not run the command again to check it. " +
    (hasProcess
      ? "Run long commands in the background and poll them with the OpenClaw `process` tool, using only the session that `exec` names for a command still running."
      : "Keep commands short: a command that runs too long is stopped.")
  );
}

/**
 * OpenClaw tools that change files or records, in the order the sentence below names them: the core file tools,
 * the file-transfer plugin's writer, and the Workboard and memory-wiki writers. The host's tool list carries names
 * only (no read-only hint), so this is a fixed list, not a classification of every tool.
 */
export const MUTATING_HOST_TOOLS: readonly string[] = ["write", "edit", "apply_patch", "file_write", "workboard_create", "workboard_comment", "wiki_apply"];

/**
 * Whether the host's tool list for a turn holds an OpenClaw tool that changes files or records. A turn without `exec`
 * that has one needs the CLI's mode that acts on a request: in a read-only mode the model refused every write the
 * OpenClaw tools allow, whatever the prompt said (issue #102, live).
 */
export function offersHostWrites(listed: readonly string[]): boolean {
  return MUTATING_HOST_TOOLS.some((name) => listed.includes(name));
}

/** `a`, `a and b`, `a, b and c`, each in backticks. */
function namesInProse(names: readonly string[]): string {
  const quoted = names.map((name) => `\`${name}\``);
  return quoted.length > 1 ? `${quoted.slice(0, -1).join(", ")} and ${quoted.at(-1)}` : (quoted[0] ?? "");
}

/**
 * AD-2: names OpenClaw and its tools, never a CLI. A turn without OpenClaw `exec` runs in a CLI mode that may offer no
 * native edit tool, and the native shell, write and edit are denied anyway (AD-9); a model took that for a read-only
 * session and refused changes the OpenClaw tools allow, on consecutive turns (issue #102). So every prompt of such a
 * process says it. `listed` is the host's tool list for the turn; nothing when it holds no tool that changes things.
 */
export function askToolsNote(listed: readonly string[]): string | undefined {
  const present = MUTATING_HOST_TOOLS.filter((name) => listed.includes(name));
  if (present.length === 0) return undefined;
  const one = present.length === 1;
  return (
    "[OpenClaw] The native shell, write and edit tools are disabled in this chat. That does not make this chat or this session read-only: " +
    `every OpenClaw tool offered here stays usable, and ${namesInProse(present)} ${one ? "changes" : "change"} files and records. ` +
    `Never refuse a change on the grounds that the chat is read-only; make it with ${one ? "that tool" : "those tools"}.`
  );
}

/** The tool a run with an `outputSchema` must call; the host fails the run without that call. */
export const HOST_STRUCTURED_TOOL = "structured_output";

/**
 * Whether a turn's `toolStart` shows a call of the host's `structured_output` (#154). An adapter names an MCP call in
 * OpenClaw's terms, `mcp__<server>__<tool>` (the ACP transport's `DescribeToolCall`), and the plugin gives its proxy the server name
 * `OPENCLAW_MCP_SERVER`, so the call shows as `mcp__openclaw__structured_output`; the bare tool name counts too, for an
 * adapter that shows the host's tool as the host names it. Checked live with the first adapter's pinned CLI: its ACP
 * updates title the call `openclaw: structured_output` (the live tier's turn meter logged it in each run of the #75 and
 * bug 40 rows), and the adapter shows it as `mcp__openclaw__structured_output`. Only the display name is read, never the
 * arguments, and the MCP proxy reads nothing of the call (AD-12).
 */
export function showsStructuredOutputCall(name: string): boolean {
  return name === HOST_STRUCTURED_TOOL || name === `mcp__${OPENCLAW_MCP_SERVER}__${HOST_STRUCTURED_TOOL}`;
}

/**
 * AD-2: names OpenClaw and its tool, never a CLI. A model that does not infer the need from the tool's
 * description answers in prose and the run fails, so the prompt says it (issue #75). It ends the prompt
 * (`composePrompt`'s `tail`): the host closes a collector child's prompt with "reply normally in your final assistant
 * message", and a codex model obeyed that last line and skipped the tool (bug 40).
 *
 * The host also fails a run whose final message is empty ("CLI backend returned an empty response"), with or without
 * the call. The sentence once said only that prose alone fails, and gpt-5.5 took it to mean the answer goes through the
 * tool instead of a message: it called the tool and then ended with no text, 2 of 2 runs on OpenClaw 2026.12.1 (#154).
 * So it asks for both. A turn that still misses either gets one follow-up (`structuredFollowUp`).
 */
export function structuredOutputNote(): string {
  return (
    "[OpenClaw] Give your final answer by calling the OpenClaw `structured_output` tool, then also write that answer as your final message. " +
    "An answer in prose alone fails the run, also where the text above says to reply normally, and so does an empty final message."
  );
}

/**
 * AD-2: names OpenClaw and its tool, never a CLI. The one follow-up prompt of a turn whose host tool list offers
 * `structured_output` (#154): sent in the same turn when its prompt ended without a call to the tool (the #75 symptom:
 * the host fails the run with "structured_output was not called") or with the call but no reply text (the host fails
 * it as an empty response). Nothing when the turn has both. `called`: the turn's tool events show a call of the tool
 * (`showsStructuredOutputCall`). `replied`: the turn has reply text.
 */
export function structuredFollowUp(called: boolean, replied: boolean): string | undefined {
  if (!called) {
    return (
      "[OpenClaw] You did not call the OpenClaw `structured_output` tool, so this run fails. Call it now with your final answer. " +
      (replied ? "Do not write the answer again." : "Then also write that answer as your final message.")
    );
  }
  if (!replied) {
    return "[OpenClaw] Your final message was empty, so this run fails. Write your final answer now as your final message. Do not call `structured_output` again.";
  }
  return undefined;
}

/**
 * What the host put into the launch args: whether it serves a shell tool for this turn, the path of
 * its MCP config file, and the launch args without any of that (the CLI must not see the host's flags).
 */
export function splitHostShell(ctx: ExecuteContext): { hostShell: boolean; mcpConfigPath: string | undefined; args: string[] } {
  // The system-prompt marker is the host's to read, never the CLI's: strip it if a host passes it on.
  const { args, mcpConfigPath } = splitMcpArgs(ctx.args);
  return {
    hostShell: ctx.args.includes(HOST_SHELL_ARG),
    mcpConfigPath,
    args: args.filter((arg) => arg !== HOST_SHELL_ARG && arg !== SYSTEM_PROMPT_TRANSPORT_MARKER),
  };
}

/** A side question runs beside the chat, never in it (AD-13: mode is part of the reuse key). */
export function modeOf(ctx: ExecuteContext): ExecutionMode {
  return ctx.executionMode === "side-question" ? "side-question" : "agent";
}

/**
 * `system` is the block, when this turn sends one. With a system prompt on, the rest of the turn's
 * text (user text and both contexts, which may carry channel messages or tool output) is stripped of
 * the block's header and tags, so it can never pass for a system block. `tail` comes last, after the host's appended
 * context.
 */
export function composePrompt(ctx: ExecuteContext, note?: string, system?: string, guard = false, promptText = ctx.prompt, tail?: string): string {
  const { prependContext, appendContext } = ctx.promptContext ?? {};
  const plain = (text: string | undefined) => (guard && text ? neutralizeBlockMarkers(text) : text);
  return [system, note, plain(prependContext), plain(promptText), plain(appendContext), tail].filter((part): part is string => Boolean(part)).join("\n\n");
}
