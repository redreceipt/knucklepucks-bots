// /proposal → commish approves or sends back → #Votes post + "Discuss RC 0NN" thread → 👍/👎 vote → result in #Votes,
// the thread, and The-History-Book → commish may veto (3/4 override vote) → LLM-drafted Constitution changes to apply.
// No database: each proposal's state lives in its #Votes post; votes are reactions on it.

import { Client, Events, GatewayIntentBits, MessageFlags } from "discord.js";
import { draftAmendment } from "./amend.mjs";
import { say } from "./copy.mjs";
import { FIELDS, FRACTIONS, draftModal, draftPost, historyLine, lineDiff, needed, nextNumber, nextStep, numbered, overridePost, rc, readPost, resultPost, shortNames, tally, vetoPost, when, withStatus, year } from "./proposal.mjs";

const env = process.env;
const required = (key) => env[key] || (console.error(`Missing ${key}; see .env.example`), process.exit(1));
const HOUR = 3_600_000;
const config = {
	token: required("DISCORD_TOKEN"),
	guildId: required("GUILD_ID"),
	votes: required("VOTES_CHANNEL_ID"),
	history: required("HISTORY_CHANNEL_ID"),
	constitution: env.CONSTITUTION_CHANNEL_ID,
	llm: { apiKey: env.LLM_API_KEY, model: env.LLM_MODEL || "z-ai/glm-5.3:free,nvidia/nemotron-3.5-super-vl:free,openrouter/free", baseUrl: env.LLM_BASE_URL || "https://openrouter.ai/api/v1" },
	names: JSON.parse(env.NAMES || "{}"), // Discord user id → real name, as the History Book writes it
	commishRole: env.COMMISH_ROLE || "Commish",
	discussionMs: Number(env.DISCUSSION_HOURS || 24) * HOUR,
	votingMs: Number(env.VOTING_HOURS || 24) * HOUR,
};
const YES = "👍";
const NO = "👎";
const short = shortNames(config.names);
const fullName = (id) => config.names[id] ?? `<@${id}>`;
const shortName = (id) => short[id] ?? `<@${id}>`;

// Message Content lets the bot read posts it didn't write: the commish's old RC posts and Constitution.
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.MessageContent] });
const drafts = new Map(); // user id → last form answers, so Edit and revisions come back prefilled
const handled = new Set(); // commish DMs already acted on, against double clicks
let guild;

const button = (id, label, style) => ({ type: 2, custom_id: `kp:${id}`, label, style });
const row = (...components) => ({ type: 1, components });
const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral });
const hours = (ms) => `${+(ms / HOUR).toFixed(2)}h`;
const noPings = { parse: [] };
const safely = (label, fn) => Promise.resolve().then(fn).catch((err) => console.error(`${label} failed:`, err));
const threadOf = (m) => client.channels.fetch(m.id).catch(() => null); // a message's thread shares its id
const vars = (p, extra) => ({ rc: rc(p.number), ...extra });

// Commish actions and the scheduler share one queue, so nothing runs twice at once.
let queue = Promise.resolve();
const locked = (fn) => {
	const run = queue.then(fn);
	queue = run.catch(() => {});
	return run;
};

/** League members: every human in the server. Fetched once at startup; the members intent keeps the cache current. */
const members = () => guild.members.cache.filter((m) => !m.user.bot);
function commishes() {
	const holders = members().filter((m) => m.roles.cache.some((r) => r.name === config.commishRole));
	return holders.size ? holders : members().filter((m) => m.id === guild.ownerId);
}
const dmCommish = (payload) => Promise.all(commishes().map((c) => c.send(payload)));

client.once(Events.ClientReady, async () => {
	guild = await client.guilds.fetch(config.guildId);
	await guild.members.fetch();
	await guild.commands.set([{ name: "proposal", description: "Propose a rule change. I'll walk you through it." }]);
	await checkSetup();
	console.log(`${client.user.tag} is in session.`);
	const sweepNow = () => locked(sweep).catch((err) => console.error("sweep failed:", err));
	sweepNow();
	setInterval(sweepNow, 60_000);
});

client.on(Events.InteractionCreate, async (i) => {
	try {
		if (i.isChatInputCommand() && i.commandName === "proposal") return await i.showModal(draftModal(drafts.get(i.user.id)));
		if (i.isModalSubmit() && i.customId === "kp:draft") return await preview(i);
		if (i.isModalSubmit() && i.customId === "kp:sendback") return await sendBack(i, i.fields.getTextInputValue("note"));
		if (i.isModalSubmit() && i.customId === "kp:veto") return await veto(i, i.fields.getTextInputValue("note"));
		if (i.isButton() && i.customId.startsWith("kp:")) return await onButton(i);
	} catch (err) {
		console.error(err);
		const oops = ephemeral("💥 Something broke. Tell the commish (and blame the refs).");
		await (i.deferred || i.replied ? i.followUp(oops) : i.reply(oops)).catch(() => {});
	}
});

async function preview(i) {
	const values = Object.fromEntries(FIELDS.map((f) => [f.id, (i.fields.getTextInputValue(f.id) ?? "").trim()]));
	drafts.set(i.user.id, values);
	const count = members().size;
	const process = `**How it works:** the commish approves it → ${hours(config.discussionMs)} discussion thread in #Votes → ${hours(config.votingMs)} of 👍/👎 voting → passes with ${needed(FRACTIONS.vote, count)} of ${count} 👍 (2/3).`;
	const message = {
		content: say("preview", { process }),
		embeds: [{ description: draftPost(values, fullName(i.user.id), Date.now()) }],
		components: [row(button("submit", "Send to the commish", 3), button("edit", "Edit", 2), button("scrap", "Scrap it", 4))],
	};
	return i.isFromMessage() ? i.update(message) : i.reply({ ...message, flags: MessageFlags.Ephemeral });
}

const noteModal = (id, title, label, description) => ({ custom_id: `kp:${id}`, title, components: [{ type: 18, label, description, component: { type: 4, custom_id: "note", style: 2, max_length: 300 } }] });

async function onButton(i) {
	const action = i.customId.slice(3);
	if (action === "edit") return i.showModal(draftModal(drafts.get(i.user.id)));
	if (action === "scrap") return i.update({ content: say("scrapped"), embeds: [], components: [] });
	if (action === "submit") return submit(i);
	if (!commishes().has(i.user.id)) return i.reply(ephemeral(say("notCommish")));
	if (action === "approve") return approve(i);
	if (action === "sendback") return i.showModal(noteModal("sendback", "Send back for edits", "What needs fixing?", "The proposer sees this."));
	if (action === "veto") return i.showModal(noteModal("veto", "Veto", "Why the veto?", "The league sees this in the thread."));
	if (action === "apply") return applyAmendment(i);
	if (action === "redraft") return redraft(i);
	if (action === "skip") return i.update({ content: `${i.message.content}\n⏭️ Skipped.`, components: [] });
}

async function submit(i) {
	const draft = i.message.embeds[0].description;
	const dm = {
		content: say("commishDm", { proposer: `<@${i.user.id}>`, discussion: hours(config.discussionMs) }),
		embeds: [{ description: draft }],
		components: [row(button("approve", "Approve", 3), button("sendback", "Send back", 2))],
	};
	const reached = (await Promise.all(commishes().map((c) => c.send(dm).then(() => 1, () => 0)))).reduce((a, b) => a + b, 0);
	if (!reached) return i.reply(ephemeral("📪 Couldn't DM the commish. Tell them to open their DMs, then hit Send again."));
	await i.update({ content: say("submitted"), embeds: [{ description: draft }], components: [] });
}

/** Runs a commish action from a DM once, even if the button is clicked twice. */
async function once(i, fn) {
	await i.deferUpdate();
	await locked(async () => {
		if (handled.has(i.message.id)) return;
		handled.add(i.message.id);
		await fn();
	});
}

const approve = (i) =>
	once(i, async () => {
		const draft = i.message.embeds[0].description;
		const p = readPost(draft);
		const proposerId = i.message.content.match(/<@(\d+)>/)[1];
		const votes = await client.channels.fetch(config.votes);
		const number = nextNumber([...(await votes.messages.fetch({ limit: 100 })).values()].map((m) => m.content));
		const opens = Date.now() + config.discussionMs;
		const status = say("discussionStatus", { opens: when(opens), needed: needed(FRACTIONS.vote, members().size) });
		const post = await votes.send({ content: numbered(draft, number, status, Date.now()), allowedMentions: { parse: ["everyone"], users: [proposerId] } });
		const thread = await post.startThread({ name: `Discuss ${rc(number)}`, autoArchiveDuration: 10080 });
		await thread.send([say("debate", { opens: when(opens) }), i.user.id === proposerId && say("selfApproved")].filter(Boolean).join("\n"));
		drafts.delete(proposerId);
		await i.editReply({ content: `✅ Approved by <@${i.user.id}> as ${post.url}`, components: [] });
	});

const sendBack = (i, note) =>
	once(i, async () => {
		const p = readPost(i.message.embeds[0].description);
		const proposerId = i.message.content.match(/<@(\d+)>/)[1];
		await i.editReply({ content: `↩️ Sent back by <@${i.user.id}>: ${note}`, components: [] });
		const sent = await client.users.send(proposerId, say("sentback", { title: p.title, note })).then(() => true, () => false);
		if (!sent) await i.followUp(ephemeral(`📪 Couldn't DM <@${proposerId}>. Tell them yourself.`));
	});

/** After a vote passes: the commish vetoes, which opens a 3/4 override vote on the same post. */
const veto = (i, note) =>
	once(i, async () => {
		const [, channelId, messageId] = i.message.content.match(/channels\/\d+\/(\d+)\/(\d+)/);
		const m = await (await client.channels.fetch(channelId)).messages.fetch(messageId);
		const p = readPost(m.content);
		if (p.result !== "Passed") return i.editReply({ content: `${i.message.content}\n(${rc(p.number)} is already settled.)`, components: [] });
		const closes = Date.now() + config.votingMs;
		const need = needed(FRACTIONS.override, members().size);
		await m.react(YES);
		await m.react(NO);
		await m.edit({ content: vetoPost(m.content, say("overrideStatus", { closes: when(closes, "f"), needed: need })), allowedMentions: noPings });
		await safely("history book", () => setHistory(p, "Vetoed"));
		await safely("reopen thread", async () => {
			const thread = await threadOf(m);
			await thread.edit({ archived: false, locked: false });
			await thread.send({ content: say("vetoNote", vars(p, { note, needed: need, closes: when(closes), link: m.url })), allowedMentions: { parse: ["everyone"] } });
		});
		await i.editReply({ content: `🚫 Vetoed by <@${i.user.id}>: ${note}\nOverride vote open until ${when(closes, "f")}: ${m.url}`, components: [] });
	});

/** Every minute: move each live proposal in #Votes along once its deadline passes. */
async function sweep() {
	const votes = await client.channels.fetch(config.votes);
	for (const m of (await votes.messages.fetch({ limit: 100 })).values()) {
		if (m.author.id !== client.user.id) continue;
		const p = readPost(m.content);
		const step = nextStep({ state: p.state, deadline: p.deadline, now: Date.now() });
		if (step) await safely(`${rc(p.number)} ${step}`, () => steps[step](m, p));
	}
}

const steps = {
	async openVoting(m, p) {
		const closes = Date.now() + config.votingMs;
		const need = needed(FRACTIONS.vote, members().size);
		await m.react(YES); // reacting again is a no-op, so a retry after a failed edit is safe
		await m.react(NO);
		await m.edit({ content: withStatus(m.content, say("votingStatus", { closes: when(closes, "f"), needed: need })), allowedMentions: noPings });
		await safely("thread note", async () => (await threadOf(m))?.send({ content: say("votingOpen", vars(p, { needed: need, closes: when(closes), link: m.url })), allowedMentions: { parse: ["everyone"] } }));
	},

	async closeVoting(m, p) {
		const t = await count(m, FRACTIONS.vote);
		await m.edit({ content: resultPost(m.content, t), allowedMentions: noPings }); // the commit point: never closes twice
		await settle(m, p, t, t.passed ? "passed" : "failed", t.passed ? "Passed" : "Rejected");
		if (!t.passed) return dmCommish(say("todoFailed", vars(p, { tally: t.text, link: m.url })));
		await dmCommish({ content: say("todoPassed", vars(p, { tally: t.text, link: m.url })), components: [row(button("veto", "Veto", 4))] });
		safely("amendment", () => proposeAmendment(m, p)); // not awaited: free models can take minutes, and the queue shouldn't wait
	},

	async closeOverride(m, p) {
		const t = await count(m, FRACTIONS.override);
		await m.edit({ content: overridePost(m.content, t), allowedMentions: noPings });
		await settle(m, p, t, t.passed ? "overruled" : "upheld", `Vetoed, ${t.passed ? "Overruled" : "Upheld"}`);
		await dmCommish(say(t.passed ? "todoOverruled" : "todoUpheld", vars(p, { tally: t.text, link: m.url })));
		if (t.passed) safely("amendment", () => proposeAmendment(m, p));
	},
};

/** Tallies the post's 👍/👎 reactions. */
async function count(m, fraction) {
	const voters = async (emoji) => [...((await m.reactions.resolve(emoji)?.users.fetch({ limit: 100 })) ?? new Map()).keys()].filter((id) => id !== client.user.id);
	return tally({ yes: await voters(YES), no: await voters(NO), members: [...members().keys()], fraction, name: shortName });
}

/** After a vote: clear the reactions, close the thread with the result, and record it in The-History-Book. */
async function settle(m, p, t, line, result) {
	await safely("clear reactions", () => m.reactions.removeAll());
	await safely("close thread", async () => {
		const thread = await threadOf(m);
		await thread?.send(say(line, vars(p, { tally: t.text, need: t.need })));
		await thread?.edit({ locked: true, archived: true });
	});
	await safely("history book", () => setHistory(p, result));
}

/** Writes a proposal's line in the bot's History Book list: replaces it if there, else appends (new message when full). */
async function setHistory(p, result) {
	const line = historyLine(p, result, year(Date.now()));
	const prefix = `- ${rc(p.number)} - `;
	const book = await client.channels.fetch(config.history);
	const mine = [...(await book.messages.fetch({ limit: 20 })).values()].filter((m) => m.author.id === client.user.id);
	const existing = mine.find((m) => m.content.split("\n").some((l) => l.startsWith(prefix)));
	if (existing) return existing.edit({ content: existing.content.split("\n").map((l) => (l.startsWith(prefix) ? line : l)).join("\n"), allowedMentions: noPings });
	const list = mine.find((m) => /^- (RC|R\.C\.)/m.test(m.content));
	if (list && list.content.length + line.length < 2000) return list.edit({ content: `${list.content}\n${line}`, allowedMentions: noPings });
	return book.send({ content: line, allowedMentions: noPings });
}

/** Has the model draft the Constitution change, then DMs the commish one reviewable edit per message. */
async function proposeAmendment(m, p) {
	if (!config.constitution || !config.llm.apiKey) return;
	const channel = await client.channels.fetch(config.constitution);
	const messages = [...(await channel.messages.fetch({ limit: 100 })).values()].reverse();
	try {
		if (!messages.some((x) => x.content)) throw new Error("the Constitution came back empty; is Message Content Intent on?");
		const { summary, edits } = await draftAmendment({ parts: messages.map((x) => ({ id: x.id, content: x.content })), post: m.content, ...config.llm });
		if (!edits.length) return dmCommish(`📜 ${rc(p.number)}: I don't think the Constitution needs a change. ${summary}`);
		await dmCommish(`📜 Constitution changes for ${rc(p.number)}: ${summary}`);
		for (const edit of edits) await dmCommish(amendmentMessage(messages.find((x) => x.id === edit.id), edit.content));
	} catch (err) {
		await dmCommish({ content: `⚠️ Couldn't draft the Constitution change for ${rc(p.number)} (${err.message}). ${m.url}`, components: [row(button("redraft", "Try again", 1))] });
		throw err;
	}
}

const redraft = (i) =>
	once(i, async () => {
		const [, channelId, messageId] = i.message.content.match(/channels\/\d+\/(\d+)\/(\d+)/);
		const m = await (await client.channels.fetch(channelId)).messages.fetch(messageId);
		await i.editReply({ content: `${i.message.content}\n🔁 Trying again…`, components: [] });
		safely("amendment", () => proposeAmendment(m, readPost(m.content)));
	});

/** One Constitution edit for the commish: a diff, the full new text, and Apply/Skip when the bot can edit that message. */
function amendmentMessage(target, content) {
	const mine = target.author.id === client.user.id;
	return {
		content: mine ? "Apply this edit?" : "I can only edit messages I posted, so paste this into yours:",
		embeds: [
			{ title: target.content.split("\n").find((l) => l.trim() && l !== "--")?.slice(0, 200) ?? "Constitution", url: target.url, description: `\`\`\`diff\n${lineDiff(target.content, content).slice(0, 3500)}\n\`\`\`` },
			{ description: `\`\`\`\n${content}\n\`\`\`` },
		],
		components: mine ? [row(button("apply", "Apply", 3), button("skip", "Skip", 2))] : [],
	};
}

async function applyAmendment(i) {
	const [, channelId, messageId] = i.message.embeds[0].url.match(/channels\/\d+\/(\d+)\/(\d+)/);
	const content = i.message.embeds[1].description.replace(/^```\n|\n```$/g, "");
	const target = await (await client.channels.fetch(channelId)).messages.fetch(messageId);
	await target.edit({ content, allowedMentions: noPings });
	await i.update({ content: `✅ Applied: ${target.url}`, components: [] });
}

async function checkSetup() {
	const me = await guild.members.fetchMe();
	const basics = ["ViewChannel", "SendMessages", "ReadMessageHistory"];
	const checks = [
		[config.votes, [...basics, "MentionEveryone", "AddReactions", "ManageMessages", "CreatePublicThreads", "SendMessagesInThreads", "ManageThreads"]],
		[config.history, basics],
		[config.constitution, basics],
	];
	for (const [id, perms] of checks.filter(([id]) => id)) {
		const channel = await guild.channels.fetch(id).catch(() => null);
		const missing = channel?.permissionsFor(me).missing(perms) ?? [];
		if (!channel) console.error(`⚠️ Can't see channel ${id}.`);
		else if (missing.length) console.error(`⚠️ #${channel.name} is missing: ${missing.join(", ")}`);
	}
	console.log(`Commish: ${commishes().map((m) => m.user.tag).join(", ") || "nobody?"}; league members: ${members().size}`);
	const unnamed = members().filter((m) => !config.names[m.id]);
	if (unnamed.size) console.log(`No NAMES entry (shown as mentions): ${unnamed.map((m) => `${m.id} ${m.displayName}`).join(", ")}`);
}

client.on(Events.Error, (err) => console.error(err));
process.on("SIGTERM", () => client.destroy().then(() => process.exit(0)));
client.login(config.token);
