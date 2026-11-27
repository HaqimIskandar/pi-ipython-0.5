import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Context, fauxAssistantMessage, fauxToolCall, type ToolResultMessage } from "@earendil-works/pi-ai";
import { afterEach, expect, test } from "vitest";
import { snapshotPathIn, stateDirIn } from "../src/session/state-dir.ts";
import { createHarness, type Harness, resultText, writeConfigs } from "./harness.ts";

const harnesses: Harness[] = [];
const agentDirs: string[] = [];

afterEach(async () => {
	for (const harness of harnesses.splice(0)) await harness.dispose();
	for (const dir of agentDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempAgentDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-ipython-state-"));
	agentDirs.push(dir);
	return dir;
}

async function harness(options: Parameters<typeof createHarness>[0] = {}): Promise<Harness> {
	const created = await createHarness(options);
	harnesses.push(created);
	return created;
}

const CELL = "answer = 42\ndef double(x):\n    return x * 2";
const SNAPSHOT_DIR = (agentDir: string, sessionId: string) => stateDirIn(agentDir, sessionId);

/** The manifest's contents, or undefined when the session wrote none. */
function manifest(agentDir: string, sessionId: string): string | undefined {
	const file = join(SNAPSHOT_DIR(agentDir, sessionId), "kernel-state.json");
	return existsSync(file) ? readFileSync(file, "utf8") : undefined;
}

/** One turn: the model calls the Cell, then the next request's messages are captured. */
async function runCellSeeing(harness: Harness, code: string): Promise<{ result: ToolResultMessage; seen: string }> {
	let seen = "";
	harness.setResponses([
		fauxAssistantMessage(fauxToolCall("ipython", { code }), { stopReason: "toolUse" }),
		(context: Context) => {
			seen = JSON.stringify(context.messages);
			return fauxAssistantMessage("done");
		},
	]);
	const before = harness.session.messages.length;
	await harness.session.prompt("continue");
	const result = harness.session.messages.slice(before).find((m): m is ToolResultMessage => m.role === "toolResult")!;
	return { result, seen };
}

test("a resumed session restores the namespace and says so", async () => {
	const agentDir = tempAgentDir();
	const first = await harness({ agentDir });
	await first.runCells(CELL);
	const sessionId = first.session.sessionManager.getSessionId();
	const entries = first.fileEntries();
	await first.dispose();
	harnesses.splice(harnesses.indexOf(first), 1);

	expect(existsSync(snapshotPathIn(SNAPSHOT_DIR(agentDir, sessionId)))).toBe(true);
	expect(manifest(agentDir, sessionId)).toContain("answer");

	const second = await harness({ agentDir, entries, sessionStartEvent: { type: "session_start", reason: "resume" } });
	const { result, seen } = await runCellSeeing(second, "(answer, double(21))");
	expect(resultText(result)).toBe("(42, 42)");
	expect(seen).toContain("restored");
	expect(seen).toContain("answer");
});

test("a fresh session never restores, even with another session's snapshot on disk", async () => {
	const agentDir = tempAgentDir();
	const first = await harness({ agentDir });
	await first.runCells(CELL);
	const sessionId = first.session.sessionManager.getSessionId();
	await first.dispose();
	harnesses.splice(harnesses.indexOf(first), 1);
	expect(existsSync(snapshotPathIn(SNAPSHOT_DIR(agentDir, sessionId)))).toBe(true);

	const fresh = await harness({ agentDir });
	const { result, seen } = await runCellSeeing(fresh, "answer");
	expect(resultText(result)).toContain("NameError");
	expect(seen).not.toContain("restored");
});

test("a fork never restores: it starts from a fresh Kernel and says state is gone", async () => {
	const agentDir = tempAgentDir();
	const first = await harness({ agentDir });
	await first.runCells(CELL);
	const entries = first.fileEntries();
	await first.dispose();
	harnesses.splice(harnesses.indexOf(first), 1);

	// A fork keeps the conversation but gets its own session id (pi's forkFrom does the same).
	const forked = entries.map((entry) => (entry.type === "session" ? { ...entry, id: "forked-session" } : entry));
	const second = await harness({ agentDir, entries: forked, sessionStartEvent: { type: "session_start", reason: "fork" } });
	const { result, seen } = await runCellSeeing(second, "answer");
	expect(resultText(result)).toContain("NameError");
	expect(seen).not.toContain("restored");
	expect(seen).toContain("ipython_state_lost");
});

test("a corrupt payload leaves a fresh Kernel, says so, and is never overwritten", async () => {
	const agentDir = tempAgentDir();
	const first = await harness({ agentDir });
	await first.runCells(CELL);
	const sessionId = first.session.sessionManager.getSessionId();
	const entries = first.fileEntries();
	await first.dispose();
	harnesses.splice(harnesses.indexOf(first), 1);

	const payload = snapshotPathIn(SNAPSHOT_DIR(agentDir, sessionId));
	const corrupt = Buffer.from("not a snapshot");
	writeFileSync(payload, corrupt);

	const second = await harness({ agentDir, entries, sessionStartEvent: { type: "session_start", reason: "resume" } });
	const { result, seen } = await runCellSeeing(second, "y = 1");
	expect(result.isError).toBe(false);
	expect(seen).toContain("ipython_state_lost");
	expect(seen).toContain("restore");

	// Past the debounce, with a later Cell written: the failed restore still owns the file.
	await second.runCells("z = 2");
	await new Promise((resolve) => setTimeout(resolve, 1800));
	expect(readFileSync(payload)).toEqual(corrupt);
});

test("snapshot: false writes nothing and never restores", async () => {
	const agentDir = tempAgentDir();
	const first = await harness({
		agentDir,
		setup: (dirs) => writeConfigs(dirs, { snapshot: { enabled: false } }),
	});
	await first.runCells(CELL);
	const sessionId = first.session.sessionManager.getSessionId();
	await first.dispose();
	harnesses.splice(harnesses.indexOf(first), 1);

	expect(existsSync(SNAPSHOT_DIR(agentDir, sessionId))).toBe(false);
});
test("startup that opens an existing session restores without a State-loss notice", async () => {
	const agentDir = tempAgentDir();
	const first = await harness({ agentDir });
	await first.runCells(CELL);
	const sessionId = first.session.sessionManager.getSessionId();
	const entries = first.fileEntries();
	await first.dispose();
	harnesses.splice(harnesses.indexOf(first), 1);

	const second = await harness({ agentDir, entries, sessionStartEvent: { type: "session_start", reason: "startup" } });
	const { result, seen } = await runCellSeeing(second, "(answer, double(21))");
	expect(resultText(result)).toBe("(42, 42)");
	expect(seen).toContain("restored");
	expect(seen).not.toContain("ipython_state_lost");
	expect(existsSync(snapshotPathIn(stateDirIn(agentDir, sessionId)))).toBe(true);
});
