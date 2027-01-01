/**
 * Reading and writing data.json, without Obsidian's `loadData` / `saveData`.
 *
 * Both of those hide failures. `Vault.readJson` catches every read AND parse
 * error, logs it and resolves `undefined`, which looks exactly like a fresh
 * install; `Vault.writeJson` wraps the write in an empty `catch {}`. So a
 * data.json truncated by a crash or a sync conflict loaded as "no settings",
 * and the next save of anything (a toggle, a license check) wrote defaults
 * over every saved workflow, profile, pin and the license key. And a
 * write that failed (full disk, read-only vault, a sync client holding the
 * file) was reported to no one.
 *
 * Pure: the plugin hands in the adapter calls, so this is tested under plain
 * Node in tests/settings-store.test.mjs.
 */

/** The slice of Obsidian's DataAdapter this module uses. */
export interface SettingsIO {
	exists(path: string): Promise<boolean>;
	read(path: string): Promise<string>;
	write(path: string, data: string): Promise<void>;
}

export type LoadOutcome =
	/**
	 * The file parsed (or does not exist yet: `data` is null and `text` absent).
	 * `text` is the exact string that parsed.
	 */
	| { kind: "ok"; data: unknown; text?: string }
	/** It did not parse; the bytes were copied to `backupPath` first. */
	| { kind: "recovered"; backupPath: string; error: unknown }
	/**
	 * It could not be read, or its copy could not be written. Saving now would
	 * destroy the only copy, so the caller must hold every write this session.
	 */
	| { kind: "unreadable"; error: unknown };

/**
 * `dir` is the plugin folder (`manifest.dir`); `now` names the backup.
 *
 * `retry` is for a file that may be mid-write or briefly locked (a plugin reload
 * right after a save, a sync client or antivirus holding it): a first read or
 * parse failure waits, reads once more and only then counts as unreadable or
 * corrupt. Without it the first failure is final.
 */
export async function loadSettingsFile(
	io: SettingsIO,
	dir: string,
	now: number,
	retry?: { wait(ms: number): Promise<void>; delayMs?: number },
): Promise<LoadOutcome> {
	const path = `${dir}/data.json`;
	let text: string;
	try {
		if (!(await io.exists(path))) return { kind: "ok", data: null };
	} catch (error) {
		return { kind: "unreadable", error };
	}
	try {
		text = await io.read(path);
	} catch (firstReadError) {
		if (!retry) return { kind: "unreadable", error: firstReadError };
		try {
			await retry.wait(retry.delayMs ?? 250);
			text = await io.read(path);
		} catch (secondReadError) {
			return { kind: "unreadable", error: secondReadError };
		}
	}
	let error: unknown;
	try {
		return { kind: "ok", data: JSON.parse(text) as unknown, text };
	} catch (parseError) {
		error = parseError;
	}
	if (retry) {
		try {
			await retry.wait(retry.delayMs ?? 250);
			text = await io.read(path);
		} catch (readError) {
			return { kind: "unreadable", error: readError };
		}
		try {
			return { kind: "ok", data: JSON.parse(text) as unknown, text };
		} catch (parseError) {
			error = parseError;
		}
	}
	const backupPath = `${dir}/data.unreadable-${now}.json`;
	try {
		await io.write(backupPath, text);
	} catch {
		return { kind: "unreadable", error };
	}
	return { kind: "recovered", backupPath, error };
}

/**
 * Serializes writes to one file. Each write runs after the previous one
 * settles and serializes its state AT ITS TURN (`snapshot` is called then, not
 * when the write was requested), so a slow earlier write can never land last
 * with an older copy. At most one write is in flight and one is queued: callers
 * arriving while a write is queued share it. A failed write rejects to every
 * caller that shared it and does not stop the writes queued behind it. Sharing
 * is only correct because every caller snapshots the same live state (the
 * plugin has one call site).
 */
export class SerialWriter {
	private tail: Promise<void> = Promise.resolve();
	/** The write that is queued but has not started. Callers arriving before it
	 * starts share it: it serializes the state at its turn, so it already
	 * includes their change. */
	private queued: Promise<void> | null = null;

	constructor(private readonly writeFn: (data: string) => Promise<void>) {}

	write(snapshot: () => string): Promise<void> {
		if (this.queued) return this.queued;
		const next = this.tail.then(() => {
			this.queued = null;
			return this.writeFn(snapshot());
		});
		this.queued = next;
		this.tail = next.catch(() => undefined);
		return next;
	}
}
