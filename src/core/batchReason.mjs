// One line a batch notice can show for a per-note failure: "<note path>:
// <first line of the error>", with the error's class name and any absolute OS
// path (which would show the user's account name) taken out. YAML errors are
// multi-line (an excerpt of the note's properties with a caret): only their
// first line is kept.

const ABSOLUTE_PATH = /(?:[A-Za-z]:[\\/]|\\\\|\/(?:Users|home|root|var|private|mnt|Volumes|storage|data)\/)[^'"\s,;)]*/g;

/**
 * @param {string} path the vault path of the note
 * @param {unknown} err what the failed operation threw
 * @returns {string}
 */
export function batchReason(path, err) {
	let message = err instanceof Error ? err.message : typeof err === "string" ? err : "";
	message = message.split(/\r?\n/)[0].trim().replace(/^[A-Za-z]*(?:Error|Exception):\s*/, "");
	message = message.replace(ABSOLUTE_PATH, "…");
	if (message.length > 160) message = `${message.slice(0, 157)}…`;
	if (!message) message = "unknown error";
	// Our own messages already start with the path.
	return message.startsWith(`${path}:`) ? message : `${path}: ${message}`;
}
