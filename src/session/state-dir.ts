// Durable per-session state (ADR 0009): a Kernel's namespace outlives the OS tmpdir it was born in.
// One directory per pi session, under the agent dir, so a resume finds the same payload a quit wrote.

import path from "node:path";

/** Where a session's snapshot and manifest live: `<agentDir>/pi-ipython/state/<sessionId>`. */
export function stateDirIn(agentDir: string, sessionId: string): string {
	return path.join(agentDir, "pi-ipython", "state", sessionDirName(sessionId));
}

/** The pickled namespace. */
export function snapshotPathIn(stateDir: string): string {
	return path.join(stateDir, "kernel-state.dill");
}

/** The manifest: which names were saved, skipped, or failed, and when. */
export function manifestPathIn(stateDir: string): string {
	return path.join(stateDir, "kernel-state.json");
}

/**
 * A session id is opaque and may carry separators, so it cannot be used as a path component as-is.
 * Everything outside `[A-Za-z0-9._-]` becomes `_` and runs of dots collapse, so the result can neither
 * escape the state root nor collapse to it.
 */
function sessionDirName(sessionId: string): string {
	const safe = sessionId.replace(/[^A-Za-z0-9._-]/gu, "_").replace(/\.{2,}/gu, "_");
	return safe === "" || /^\.+$/u.test(safe) ? "_" : safe;
}
