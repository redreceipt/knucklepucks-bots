// The bot edits the Constitution itself. Every edit is logged in a locked "Amendment Log" thread on the Constitution,
// and the commish gets a copy with an Undo button.

import { lineDiff } from "./proposal.mjs";

export const LOG = "📜 Amendment Log";
const noPings = { parse: [] };
const fence = (text, lang = "") => `\`\`\`${lang}\n${text}\n\`\`\``;
const unfence = (text) => text.replace(/^```\n|\n```$/g, "");
const heading = (text) => text.split("\n").find((l) => l.trim() && l !== "--")?.replace(/\*/g, "").slice(0, 200) ?? "Constitution";

/** The log thread, created on the channel's last message the first time and locked so only the bot (and mods) post. */
async function amendmentLog(channel) {
	const named = (threads) => threads.find((t) => t.name === LOG);
	const thread = named((await channel.threads.fetchActive()).threads) ?? named((await channel.threads.fetchArchived()).threads);
	if (thread) {
		if (thread.archived) await thread.setArchived(false);
		return thread;
	}
	const created = await (await channel.messages.fetch({ limit: 1 })).first().startThread({ name: LOG, autoArchiveDuration: 10080 });
	await created.setLocked(true);
	return created;
}

/** Edits a Constitution message and logs the change. Returns the text it replaced. */
export async function amend(target, content, reason) {
	const before = target.content;
	await target.edit({ content, allowedMentions: noPings });
	await (await amendmentLog(target.channel)).send({ content: `${reason} → ${target.url}`, embeds: [{ description: fence(lineDiff(before, content).slice(0, 4000), "diff") }], allowedMentions: noPings });
	return before;
}

/** The commish's copy of an applied edit: the diff, the text it replaced, and an Undo button. */
export const appliedDm = (target, before, after, note) => ({
	content: note,
	embeds: [
		{ title: heading(before), url: target.url, description: fence(lineDiff(before, after).slice(0, 3500), "diff") },
		{ title: "Replaced text", description: fence(before) },
	],
	components: [{ type: 1, components: [{ type: 2, custom_id: "kp:undo", label: "Undo", style: 4 }] }],
});

/** Puts back the text an applied edit replaced (logged like any edit), then marks the commish's copy with `reason`. */
export async function undo(client, copy, reason, update = (payload) => copy.edit(payload)) {
	const [, channelId, messageId] = copy.embeds[0].url.match(/channels\/\d+\/(\d+)\/(\d+)/);
	const target = await (await client.channels.fetch(channelId)).messages.fetch(messageId);
	await amend(target, unfence(copy.embeds[1].description), reason);
	await update({ content: `${copy.content}\n${reason}`, components: [] });
}
