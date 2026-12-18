// The bot edits the Constitution itself and keeps every edit in a local log (JSON lines, never committed),
// so any change can be put back: `node --env-file=.env src/restore.mjs` lists it, `... restore.mjs <n>` restores entry n.

import { appendFile, readFile } from "node:fs/promises";

export const LOG_FILE = process.env.AMENDMENT_LOG || "amendments.jsonl";

export const readLog = async (file = LOG_FILE) => (await readFile(file, "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => JSON.parse(line));

/** Appends one edit, with the full text before and after, to the log. */
export const record = (entry, file = LOG_FILE) => appendFile(file, `${JSON.stringify({ at: new Date().toISOString(), rc: null, ...entry })}\n`);

/** Logs, then edits, a Constitution message. `rc` ties the edit to a proposal so a veto can revert it. */
export async function amend(target, content, reason, rc = null, file = LOG_FILE) {
	await record({ rc, reason, url: target.url, before: target.content, after: content }, file);
	await target.edit({ content, allowedMentions: { parse: [] } });
}

/**
 * Puts back what a proposal's edits replaced, newest first. Skips messages already back to their old text, and won't
 * overwrite a message that changed since; returns the URLs of those for the commish to check.
 */
export async function revert(fetchMessage, rc, reason, file = LOG_FILE) {
	const changed = [];
	for (const e of (await readLog(file)).filter((e) => e.rc === rc).reverse()) {
		const target = await fetchMessage(e.url);
		if (target.content === e.before) continue;
		if (target.content !== e.after) changed.push(e.url);
		else await amend(target, e.before, reason, null, file);
	}
	return changed;
}
