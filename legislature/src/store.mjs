// The bot's little on-disk state (never committed): drafts not yet sent, and slow work still in flight.

import { readFileSync, renameSync, writeFileSync } from "node:fs";

/** A Map kept in a JSON file. save() writes through a temp file, so a crash never leaves half a file. */
export function storedMap(file) {
	let saved = {};
	try {
		saved = JSON.parse(readFileSync(file, "utf8"));
	} catch {}
	const map = new Map(Object.entries(saved));
	map.save = () => {
		writeFileSync(`${file}.tmp`, JSON.stringify(Object.fromEntries(map)));
		renameSync(`${file}.tmp`, file);
	};
	return map;
}

/**
 * Slow work, such as LLM calls that take seconds to minutes. Each job is saved before it runs and removed once it ends,
 * however it ends, so resume() after a restart finishes what the last process left. `kinds` maps a kind to an async function of its args.
 */
export function jobs(file, kinds, onError) {
	const saved = storedMap(file);
	const run = (id) =>
		Promise.resolve()
			.then(() => kinds[saved.get(id).kind](saved.get(id).args))
			.catch((err) => onError(id, err))
			.finally(() => {
				saved.delete(id);
				saved.save();
			});
	return {
		/** Starts a job unless one with this id is already in flight. */
		start(id, kind, args) {
			if (saved.has(id)) return;
			saved.set(id, { kind, args });
			saved.save();
			return run(id);
		},
		resume: () => Promise.all([...saved.keys()].map(run)),
	};
}
