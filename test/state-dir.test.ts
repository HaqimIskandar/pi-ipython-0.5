import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { manifestPathIn, snapshotPathIn, stateDirIn } from "../src/session/state-dir.ts";

describe("stateDirIn", () => {
	test("puts a session's state under the agent dir, not the OS tmpdir", () => {
		expect(stateDirIn("/agent", "abc-123")).toBe(join("/agent", "pi-ipython", "state", "abc-123"));
	});

	test("sanitises a hostile session id so it cannot escape the state root", () => {
		const dir = stateDirIn("/agent", "../../etc/passwd");
		expect(dir.startsWith(join("/agent", "pi-ipython", "state") + "/")).toBe(true);
		expect(dir).not.toContain("..");
		expect(dir.slice(dir.lastIndexOf("/") + 1)).not.toMatch(/[^A-Za-z0-9._-]/u);
	});

	test("keeps dots, dashes and underscores, so ordinary ids survive intact", () => {
		expect(stateDirIn("/agent", "2026-11-27.abc_def")).toBe(join("/agent", "pi-ipython", "state", "2026-11-27.abc_def"));
	});

	test("an empty or dot-only id does not collapse to the state root itself", () => {
		for (const id of ["", ".", ".."]) {
			const dir = stateDirIn("/agent", id);
			expect(dir).not.toBe(join("/agent", "pi-ipython", "state"));
			expect(dir.slice(dir.lastIndexOf("/") + 1)).not.toBe("");
		}
	});
});

describe("snapshot files", () => {
	test("names the payload and the manifest inside the state dir", () => {
		expect(snapshotPathIn("/agent/pi-ipython/state/s1")).toBe(join("/agent/pi-ipython/state/s1", "kernel-state.dill"));
		expect(manifestPathIn("/agent/pi-ipython/state/s1")).toBe(join("/agent/pi-ipython/state/s1", "kernel-state.json"));
	});
});
