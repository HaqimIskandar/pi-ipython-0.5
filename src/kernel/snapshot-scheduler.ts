/**
 * Debounced snapshot scheduling (ADR 0009): a burst of Cells writes state once, and shutdown can
 * force a last write. The scheduler owns no Kernel knowledge; it only decides when `flush` runs.
 */

/** A Cell's changes are written once the model has been idle this long. */
export const SNAPSHOT_DEBOUNCE_MS = 1500;

/** A flush that hangs must not hold shutdown open forever. */
export const SNAPSHOT_FLUSH_TIMEOUT_MS = 10_000;

export interface SnapshotSchedulerOptions {
	flush: () => Promise<void>;
	debounceMs?: number;
	timeoutMs?: number;
	/** Reported instead of thrown when a debounced flush fails: there is no caller to hand it to. */
	onError?: (error: Error) => void;
}

export class SnapshotScheduler {
	private timer?: ReturnType<typeof setTimeout>;
	private inflight?: Promise<void>;
	/** A restore is pending: writing now would overwrite the payload that could still be read. */
	private held = false;
	/** The next schedule is the one right after a restore, and must not rewrite identical bytes. */
	private suppressed = false;
	private disposed = false;

	constructor(private readonly options: SnapshotSchedulerOptions) {}

	/** Ask for a write once the debounce elapses. Repeated calls inside the window coalesce. */
	schedule(): void {
		if (this.disposed || this.held) return;
		if (this.suppressed) {
			this.suppressed = false;
			return;
		}
		if (this.timer !== undefined || this.inflight !== undefined) return;
		const debounceMs = this.options.debounceMs ?? SNAPSHOT_DEBOUNCE_MS;
		const timer = setTimeout(() => {
			this.timer = undefined;
			void this.run().catch(() => undefined);
		}, debounceMs);
		timer.unref?.();
		this.timer = timer;
	}

	/** Write now (shutdown, Kernel replacement). Rejects on timeout; concurrent callers share one run. */
	flush(): Promise<void> {
		if (this.disposed || this.held) return Promise.resolve();
		this.clearTimer();
		if (!this.inflight) {
			const running = this.options.flush();
			// The raced promise may still settle after a timeout: give it a handler so it cannot go unhandled.
			void running.catch(() => undefined);
			this.inflight = this.withTimeout(running).finally(() => {
				this.inflight = undefined;
			});
		}
		return this.inflight;
	}

	/** Drop exactly one upcoming schedule: the write right after an armed restore. */
	suppressNext(): void {
		this.suppressed = true;
	}

	/** Block writes until `release`: a failed restore leaves the payload as the fresher copy. */
	hold(): void {
		this.held = true;
		this.clearTimer();
	}

	release(): void {
		this.held = false;
	}

	/** Stop scheduling. Does not flush: callers that need the last write call `flush()` before this. */
	dispose(): void {
		this.disposed = true;
		this.clearTimer();
	}

	private async run(): Promise<void> {
		try {
			await this.flush();
		} catch (error) {
			this.options.onError?.(error instanceof Error ? error : new Error(String(error)));
		}
	}

	private async withTimeout(running: Promise<void>): Promise<void> {
		const timeoutMs = this.options.timeoutMs ?? SNAPSHOT_FLUSH_TIMEOUT_MS;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const timeout = new Promise<never>((_resolve, reject) => {
			timer = setTimeout(() => reject(new Error(`snapshot flush timed out after ${timeoutMs}ms`)), timeoutMs);
			timer.unref?.();
		});
		try {
			await Promise.race([running, timeout]);
		} finally {
			if (timer !== undefined) clearTimeout(timer);
		}
	}

	private clearTimer(): void {
		if (this.timer === undefined) return;
		clearTimeout(this.timer);
		this.timer = undefined;
	}
}
