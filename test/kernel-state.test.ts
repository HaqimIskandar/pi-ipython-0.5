import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { DEFAULT_PACKAGE_REQUIREMENTS } from "../src/kernel/packages.ts";
import { ensureKernelPython, kernelPathEnv } from "../src/kernel/bootstrap.ts";
import { KernelClient } from "../src/kernel/client.ts";

const venv = await ensureKernelPython({ packages: DEFAULT_PACKAGE_REQUIREMENTS });
const clients: KernelClient[] = [];
const roots: string[] = [];

afterEach(async () => {
	for (const client of clients.splice(0)) await client.shutdown();
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function newClient(): Promise<KernelClient> {
	const root = mkdtempSync(join(tmpdir(), "pi-ipython-state-"));
	roots.push(root);
	const client = new KernelClient({
		cwd: root,
		resolvePython: async () => venv.python,
		env: kernelPathEnv(),
	});
	clients.push(client);
	return client;
}

function target(root: string) {
	return { path: join(root, "kernel-state.dill"), manifestPath: join(root, "kernel-state.json") };
}

describe("Kernel state over the wire", () => {
	test("a snapshot saves the namespace and its manifest", async () => {
		const client = await newClient();
		const dir = mkdtempSync(join(tmpdir(), "pi-ipython-snap-"));
		roots.push(dir);
		const spot = target(dir);
		const boot = await client.execute("x = 1\ndef double(n):\n    return n * 2");
		expect(boot.status).toBe("ok");

		const saved = await client.snapshotState(spot);

		expect(saved.status).toBe("ok");
		expect(saved.state?.saved).toEqual(expect.arrayContaining(["x", "double"]));
		expect(saved.state?.bytes).toBeGreaterThan(0);
		expect(existsSync(spot.path)).toBe(true);
		expect(existsSync(spot.manifestPath)).toBe(true);
	});

	test("a fresh Kernel restores what the snapshot holds", async () => {
		const first = await newClient();
		const dir = mkdtempSync(join(tmpdir(), "pi-ipython-snap-"));
		roots.push(dir);
		const spot = target(dir);
		await first.execute("x = 1\ndef double(n):\n    return n * 2");
		expect((await first.snapshotState(spot)).status).toBe("ok");

		const second = await newClient();
		const restored = await second.restoreState(spot.path);

		expect(restored.status).toBe("ok");
		expect(restored.state?.restored).toEqual(expect.arrayContaining(["x", "double"]));
		expect((await second.execute("x")).result).toBe("1");
		expect((await second.execute("double(21)")).result).toBe("42");
	});

	test("an unpicklable name is skipped while the rest still saves", async () => {
		const client = await newClient();
		const dir = mkdtempSync(join(tmpdir(), "pi-ipython-snap-"));
		roots.push(dir);
		// A socket is a resource dill cannot pickle; threading.Lock is not (dill carries it).
		await client.execute("import socket\nkeep = 7\nsock = socket.socket()");

		const saved = await client.snapshotState(target(dir));

		expect(saved.status).toBe("ok");
		expect(saved.state?.saved).toContain("keep");
		expect(saved.state?.skipped?.map((s) => s.name)).toContain("sock");
	});

	test("restoring a path with no snapshot reports why instead of throwing", async () => {
		const client = await newClient();
		const dir = mkdtempSync(join(tmpdir(), "pi-ipython-snap-"));
		roots.push(dir);

		const restored = await client.restoreState(join(dir, "absent.dill"));

		expect(restored.status).toBe("ok");
		expect(restored.state?.restored).toEqual([]);
		expect(restored.state?.reason).toContain("not found");
	});
});
