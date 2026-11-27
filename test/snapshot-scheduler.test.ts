import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SNAPSHOT_DEBOUNCE_MS, SnapshotScheduler } from "../src/kernel/snapshot-scheduler.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function scheduler(flush: () => Promise<void>, timeoutMs = 50) {
	return new SnapshotScheduler({ flush, timeoutMs });
}

describe("SnapshotScheduler", () => {
	test("coalesces a burst of schedules into one flush", async () => {
		const flush = vi.fn(async () => {});
		const s = scheduler(flush);
		s.schedule();
		s.schedule();
		s.schedule();
		await vi.advanceTimersByTimeAsync(SNAPSHOT_DEBOUNCE_MS);

		expect(flush).toHaveBeenCalledTimes(1);
	});

	test("does not flush before the debounce elapses", async () => {
		const flush = vi.fn(async () => {});
		const s = scheduler(flush);
		s.schedule();
		await vi.advanceTimersByTimeAsync(SNAPSHOT_DEBOUNCE_MS - 50);
		expect(flush).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(60);
		expect(flush).toHaveBeenCalledTimes(1);
	});

	test("an explicit flush runs at once and cancels the pending timer", async () => {
		const flush = vi.fn(async () => {});
		const s = scheduler(flush);
		s.schedule();
		await s.flush();
		await vi.advanceTimersByTimeAsync(SNAPSHOT_DEBOUNCE_MS * 2);

		expect(flush).toHaveBeenCalledTimes(1);
	});

	test("concurrent flushes share one run", async () => {
		let release: () => void = () => {};
		const flush = vi.fn(() => new Promise<void>((resolve) => { release = resolve; }));
		const s = scheduler(flush);
		const first = s.flush();
		const second = s.flush();
		expect(flush).toHaveBeenCalledTimes(1);
		release();
		await Promise.all([first, second]);
	});

	test("a debounced flush that hangs is reported, not thrown into the timer", async () => {
		const onError = vi.fn();
		const s = new SnapshotScheduler({ flush: () => new Promise<void>(() => {}), timeoutMs: 50, onError });
		s.schedule();
		await vi.advanceTimersByTimeAsync(SNAPSHOT_DEBOUNCE_MS + 50);

		expect(onError).toHaveBeenCalledTimes(1);
		expect(String(onError.mock.calls[0]![0])).toContain("timed out");
	});

	test("an explicit flush surfaces the timeout to its caller", async () => {
		const s = scheduler(() => new Promise<void>(() => {}), 50);
		const flushing = s.flush();
		const settled = expect(flushing).rejects.toThrow(/timed out/);
		await vi.advanceTimersByTimeAsync(50);
		await settled;
	});

	test("suppressNext drops exactly one schedule", async () => {
		const flush = vi.fn(async () => {});
		const s = scheduler(flush);
		s.suppressNext();
		s.schedule();
		await vi.advanceTimersByTimeAsync(SNAPSHOT_DEBOUNCE_MS * 2);
		expect(flush).not.toHaveBeenCalled();

		s.schedule();
		await vi.advanceTimersByTimeAsync(SNAPSHOT_DEBOUNCE_MS);
		expect(flush).toHaveBeenCalledTimes(1);
	});

	test("hold blocks schedules and flushes until release", async () => {
		const flush = vi.fn(async () => {});
		const s = scheduler(flush);
		s.hold();
		s.schedule();
		await s.flush();
		await vi.advanceTimersByTimeAsync(SNAPSHOT_DEBOUNCE_MS * 2);
		expect(flush).not.toHaveBeenCalled();

		s.release();
		s.schedule();
		await vi.advanceTimersByTimeAsync(SNAPSHOT_DEBOUNCE_MS);
		expect(flush).toHaveBeenCalledTimes(1);
	});

	test("dispose cancels a pending flush", async () => {
		const flush = vi.fn(async () => {});
		const s = scheduler(flush);
		s.schedule();
		s.dispose();
		await vi.advanceTimersByTimeAsync(SNAPSHOT_DEBOUNCE_MS * 2);
		expect(flush).not.toHaveBeenCalled();
	});
});
