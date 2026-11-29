// What a regression result row (scripts/regression-result.mjs) says about its test files, shared by the release gate
// (scripts/release-gate.mjs) and the release loop (scripts/release-loop.mjs), so the two never read a row differently.
// Dependency-free and pure: the gate's publish path imports this module and nothing of the loop. Names come back raw;
// each caller makes them one line with its own rules.

/** A `failed` entry of a file-level error (`<file>: <message>`); a test's is `<file> > <name>…`. */
export const FILE_ERROR = /^([^\s>:]+\.[cm]?[jt]sx?): /;

/**
 * The test files of a result that failed outside their tests (a module error, a describe's `beforeAll`), by name, raw:
 * the result writer adds a `<file>: <message>` entry to `failed`, and for the live tier merges the tries reporter's
 * `fileErrors` into `files` as `failed`, so a file error counts even when the same file also has a failed test.
 */
export function fileErrorFiles(row) {
  const tests = Array.isArray(row?.tests) ? row.tests : [];
  const out = new Set();
  for (const entry of Array.isArray(row?.failed) ? row.failed : []) {
    const match = FILE_ERROR.exec(String(entry));
    if (match) out.add(match[1]);
  }
  for (const file of Array.isArray(row?.files) ? row.files : []) {
    if (file?.result === "failed" && !tests.some((test) => test?.state === "failed" && test.file === file.file)) out.add(String(file.file ?? ""));
  }
  return [...out];
}
