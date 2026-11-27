# Python state is snapshotted per session and restored only on resume

A pi session owns one Kernel for its lifetime (ADR 0001), and pi starts that Kernel fresh for every session. So a restart, a `/resume` into a new process, or a Kernel replacement leaves the model believing it still has the variables and imports it defined, while the new Kernel has none of them. Since Unharnessed's runtime already implements `dill` snapshot and restore (REPL protocol v3, `runtime/src/rlm/repl.md`), v2 (#13) makes the host use it instead of only reporting the loss.

The snapshot lives in a durable per-session directory, `~/.pi/agent/pi-ipython/state/<sessionId>/kernel-state.dill` plus `kernel-state.json`, keyed by `ctx.sessionManager.getSessionId()`. The existing `tmpdir()` session directory stays ephemeral and keeps command logs only; it must not hold state that has to outlive the process.

**When it is written.** A debounce of 1500 ms after each completed Cell, on an unref'd timer, so a burst of Cells writes once. A final flush runs on `session_shutdown` and on dispose, with its own timeout, and blocks new Cells while it runs so none can splice ahead of it. Compaction never snapshots and never prunes the live namespace (ADR 0002): an oversized name is skipped in the payload and stays alive in the Kernel. Caps: 16 MiB per name, 256 MiB per payload. A name that cannot be `dill`-serialised, or that busts a cap, is skipped and reported, never fatal.

**When it is read.** At Kernel start, before the runtime bootstrap, so the bootstrap refreshes live handles (`rlm`, skills) over anything restored. Only a resumed session restores: the same session id, reached with `session_start` reason `resume` or `startup`. A new session and a fork never restore. The resume path replaces the State-loss notice with a Restored notice carrying the counts and the skipped names, because "your state is back, minus these" and "your state is gone" lead the model to different next Cells.

**Why a failed restore keeps the file.** If the restore fails or times out, the namespace never received the saved state, so the on-disk payload is the fresher copy. A pending-restore guard suppresses the next snapshot until a restore succeeds; without it the first idle debounce would overwrite a healthy snapshot with a nearly empty one. A successful restore arms a one-shot skip instead, so the bootstrap's own snapshot does not rewrite identical bytes and does not defeat the arm.

## Considered Options

- **A detached Kernel over a socket, owned by a supervisor**, which also survives a Kernel crash rather than only a pi restart. Rejected for v2: it replaces the stdio protocol, the ownership model, and the dead-host reaping in `src/kernel/orphans.ts`, and every loss observed so far was a pi restart or a Kernel replacement running inside a live pi. Revisit it when a Kernel crash with unsaved work is observed after snapshots ship.
- **Snapshot only on shutdown.** Cheapest, but a crash or a killed pi loses everything, which is the case that motivated the feature.
- **Restore on fork.** Rejected: a fork is a new conversation, and a namespace carried from the parent makes the model's belief about what it defined differ from the branch it is now in.

## Consequences

- A restored namespace can be smaller than the live Kernel held; the Restored notice names what was skipped so the model rebuilds it instead of assuming it survived.
- Open files, sockets, live threads, subprocess and `bash` handles never restore. They are per-name `dill` failures, reported like any other skip.
- A payload records its format version; a snapshot written by a newer extension is not restored, and one written by an older version is rewritten on the next debounce.
- The first Cell after a Kernel replacement still does not run (ADR 0003); a resumed session gets its state back, and a replaced Kernel inside a live session gets a restore attempt on the next start, not a replayed Cell.
