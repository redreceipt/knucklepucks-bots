// /proposal → commish discusses it privately, then approves or sends it back → #Votes post + "Discuss RC 0NN" thread → 👍/👎 vote → result in #Votes,
// the thread, and The-History-Book → the LLM amends the Constitution (every edit logged on disk) → commish may veto (3/4 override vote).
// No database: each proposal's state lives in its #Votes post; votes are reactions on it. Before approval, every copy of
// a draft lives in a message (the commish's DM, the proposer's receipt, the review thread) and in drafts.json. Slow LLM
// work is saved in jobs.json until it's done, so a restart finishes it.

import { ChannelType, Client, Events, GatewayIntentBits, MessageFlags } from "discord.js";
import { draftAmendment, proofread } from "./amend.mjs";
import { amend, revert } from "./constitution.mjs";
import { say } from "./copy.mjs";
import { jobs, storedMap } from "./store.mjs";
import { FIELDS, FRACTIONS, applyFixes, draftModal, draftPost, fixList, historyLine, needed, nextNumber, nextStep, numbered, overridePost, rc, readDraft, readFixes, readPost, resultPost, shortNames, tally, vetoPost, when, withStatus, year } from "./proposal.mjs";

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
const drafts = storedMap("drafts.json"); // user id → last form answers, so /proposal and Edit come back prefilled
function saveDraft(id, values) {
	values ? drafts.set(id, values) : drafts.delete(id);
	drafts.save();
}
const handled = new Set(); // commish DMs already acted on, against double clicks
let guild;

const button = (id, label, style) => ({ type: 2, custom_id: `kp:${id}`, label, style });
const link = (url, label) => ({ type: 2, style: 5, url, label });
const row = (...components) => ({ type: 1, components });
const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral });
const hours = (ms) => `${+(ms / HOUR).toFixed(2)}h`;
const noPings = { parse: [] };
const safely = (label, fn) => Promise.resolve().then(fn).catch((err) => console.error(`${label} failed:`, err));
const threadOf = (m) => client.channels.fetch(m.id).catch(() => null); // a message's thread shares its id
const vars = (p, extra) => ({ rc: rc(p.number), ...extra });
const fetchMessage = async (channelId, messageId) => (await client.channels.fetch(channelId)).messages.fetch(messageId);
const fetchUrl = (text) => fetchMessage(...text.match(/channels\/\d+\/(\d+)\/(\d+)/).slice(1)); // the first message link in `text`
const proposerOf = (dm) => dm.content.match(/<@(\d+)>/)[1]; // the commish DM mentions the proposer first
const votesChannel = () => client.channels.fetch(config.votes);
const nextRc = async () => nextNumber([...(await (await votesChannel()).messages.fetch({ limit: 100 })).values()].map((m) => m.content));
const reviewName = (title) => `Review: ${title}`.slice(0, 100);
/** The open private #Votes thread where the commish and the proposer talk a draft over, if there is one. */
const findReview = async (title) => (await (await votesChannel()).threads.fetchActive()).threads.find((t) => t.name === reviewName(title));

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
	work.resume();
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
	saveDraft(i.user.id, values);
	const count = members().size;
	const process = `**How it works:** the commish approves it → ${hours(config.discussionMs)} discussion thread in #Votes → ${hours(config.votingMs)} of 👍/👎 voting → passes with ${needed(FRACTIONS.vote, count)} of ${count} 👍 (2/3).`;
	const message = {
		content: say("preview", { process }),
		embeds: [{ description: draftPost(values, fullName(i.user.id), Date.now(), await nextRc()) }],
		components: [row(button("submit", "Send to the commish", 3), button("edit", "Edit", 2), button("scrap", "Scrap it", 4))],
	};
	// Edit swaps the preview in place; Revise from a sent-back DM leaves that DM alone.
	const fromPreview = i.isFromMessage() && i.message.components[0]?.components.some((c) => c.customId === "kp:submit");
	return fromPreview ? i.update(message) : i.reply({ ...message, flags: MessageFlags.Ephemeral });
}

const noteModal = (id, title, label, description) => ({ custom_id: `kp:${id}`, title, components: [{ type: 18, label, description, component: { type: 4, custom_id: "note", style: 2, max_length: 300 } }] });

async function onButton(i) {
	const action = i.customId.slice(3);
	if (action === "edit") return i.showModal(draftModal(drafts.get(i.user.id)));
	if (action === "scrap") return i.update({ content: say("scrapped"), embeds: [], components: [] });
	if (action === "submit") return submit(i);
	if (action === "revise") return i.showModal(draftModal(readDraft(i.message.embeds[0].description)));
	if (action === "revisefixed") return i.showModal(draftModal(applyFixes(readDraft(i.message.embeds[0].description), readFixes(i.message.embeds[1].description))[0]));
	if (!commishes().has(i.user.id)) return i.reply(ephemeral(say("notCommish")));
	if (action === "approve") return approve(i);
	if (action === "discuss") return discuss(i);
	if (action === "sendback") return i.showModal(noteModal("sendback", "Send back for edits", "What needs fixing?", "The proposer sees this."));
	if (action === "veto") return i.showModal(noteModal("veto", "Veto", "Why the veto?", "The league sees this in the thread."));
	if (action === "redraft") return redraft(i);
}

async function submit(i) {
	const draft = i.message.embeds[0].description;
	const dm = {
		content: say("commishDm", { proposer: `<@${i.user.id}>`, discussion: hours(config.discussionMs) }),
		embeds: [{ description: draft }],
		components: [row(button("approve", "Approve", 3), button("discuss", "Discuss", 1), button("sendback", "Send back", 2))],
	};
	const reached = (await Promise.all(commishes().map((c) => c.send(dm).then(() => 1, () => 0)))).reduce((a, b) => a + b, 0);
	if (!reached) return i.reply(ephemeral("📪 Couldn't DM the commish. Tell them to open their DMs, then hit Send again."));
	const receipt = await i.user.send({ content: say("receipt", { title: readPost(draft).title }), embeds: [{ description: draft }] }).then(() => "", () => " (Open your DMs so I can send you updates.)");
	await i.update({ content: say("submitted") + receipt, embeds: [{ description: draft }], components: [] });
}

/** Opens a private #Votes thread with the proposer and the commish, with the draft on top, or reuses the open one. */
async function discuss(i) {
	await i.deferUpdate();
	const draft = i.message.embeds[0].description;
	const proposerId = proposerOf(i.message);
	const thread = await locked(async () => {
		const open = await findReview(readPost(draft).title);
		const thread = open ?? (await (await votesChannel()).threads.create({ name: reviewName(readPost(draft).title), type: ChannelType.PrivateThread, invitable: false, autoArchiveDuration: 10080 }));
		for (const id of [proposerId, ...commishes().keys()]) await thread.members.add(id);
		const posted = open && (await open.messages.fetch({ limit: 50 })).some((m) => m.embeds[0]?.description === draft);
		if (!posted) await thread.send({ content: say(open ? "revised" : "review", { proposer: `<@${proposerId}>`, commish: `<@${i.user.id}>` }), embeds: [{ description: draft }] });
		return thread;
	});
	await i.editReply({ components: [row(button("approve", "Approve", 3), link(thread.url, "Discussion"), button("sendback", "Send back", 2))] });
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
		const proposerId = proposerOf(i.message);
		const votes = await votesChannel();
		const number = await nextRc();
		const opens = Date.now() + config.discussionMs;
		const status = say("discussionStatus", { opens: when(opens), needed: needed(FRACTIONS.vote, members().size) });
		const post = await votes.send({ content: numbered(draft, number, status, Date.now()), allowedMentions: { parse: ["everyone"], users: [proposerId] } });
		const thread = await post.startThread({ name: `Discuss ${rc(number)}`, autoArchiveDuration: 10080 });
		await thread.send([say("debate", { opens: when(opens) }), i.user.id === proposerId && say("selfApproved")].filter(Boolean).join("\n"));
		saveDraft(proposerId, null);
		await i.editReply({ content: `✅ Approved by <@${i.user.id}> as ${post.url}`, components: [] });
		await safely("close review", async () => {
			const review = await findReview(p.title);
			await review?.send(`✅ Approved as ${rc(number)}: ${post.url}`);
			await review?.edit({ archived: true, locked: true });
		});
	});

/** Sends a draft back with the commish's note and a Revise button that reopens it from the DM; the proofreader adds typo fixes after. */
const sendBack = (i, note) =>
	once(i, async () => {
		const draft = i.message.embeds[0].description;
		const p = readPost(draft);
		const proposerId = proposerOf(i.message);
		const dm = await client.users.send(proposerId, { content: say("sentback", { title: p.title, note }), embeds: [{ description: draft }], components: [row(button("revise", "Revise", 1))] }).catch(() => null);
		await i.editReply({ content: `↩️ Sent back by <@${i.user.id}>: ${note}`, components: [] });
		if (!dm) await i.followUp(ephemeral(`📪 Couldn't DM <@${proposerId}>. Tell them yourself.`));
		else if (config.llm.apiKey) work.start(`typos:${dm.id}`, "typos", { dm: [dm.channelId, dm.id], commish: [i.message.channelId, i.message.id] });
		await safely("review note", async () => (await findReview(p.title))?.send(`↩️ <@${i.user.id}> sent it back: ${note}`));
	});

/** After a vote passes: the commish vetoes, which opens a 3/4 override vote on the same post. */
const veto = (i, note) =>
	once(i, async () => {
		const m = await fetchUrl(i.message.content);
		const p = readPost(m.content);
		if (p.result !== "Passed") return i.editReply({ content: `${i.message.content}\n(${rc(p.number)} is already settled.)`, components: [] });
		const closes = Date.now() + config.votingMs;
		const need = needed(FRACTIONS.override, members().size);
		await m.react(YES);
		await m.react(NO);
		await m.edit({ content: vetoPost(m.content, say("overrideStatus", { closes: when(closes, "f"), needed: need })), allowedMentions: noPings });
		await safely("history book", () => setHistory(p, "Vetoed"));
		await safely("revert amendments", () => revertAmendments(p));
		await safely("reopen thread", async () => {
			const thread = await threadOf(m);
			await thread.edit({ archived: false, locked: false });
			await thread.send({ content: say("vetoNote", vars(p, { note, needed: need, closes: when(closes), link: m.url })), allowedMentions: { parse: ["everyone"] } });
		});
		await i.editReply({ content: `🚫 Vetoed by <@${i.user.id}>: ${note}\nOverride vote open until ${when(closes, "f")}: ${m.url}`, components: [] });
	});

/** The commish's Try again after a failed Constitution draft. */
const redraft = (i) =>
	once(i, async () => {
		const m = await fetchUrl(i.message.content);
		await i.editReply({ content: `${i.message.content}\n🔁 Trying again…`, components: [] });
		amendLater(m);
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
		if (t.passed) amendLater(m); // saved at once, so a restart from here on still amends
		await settle(m, p, t, t.passed ? "passed" : "failed", t.passed ? "Passed" : "Rejected");
		if (!t.passed) return dmCommish(say("todoFailed", vars(p, { tally: t.text, link: m.url })));
		await dmCommish({ content: say("todoPassed", vars(p, { tally: t.text, link: m.url })), components: [row(button("veto", "Veto", 4))] });
	},

	async closeOverride(m, p) {
		const t = await count(m, FRACTIONS.override);
		await m.edit({ content: overridePost(m.content, t), allowedMentions: noPings });
		if (t.passed) amendLater(m);
		await settle(m, p, t, t.passed ? "overruled" : "upheld", `Vetoed, ${t.passed ? "Overruled" : "Upheld"}`);
		await dmCommish(say(t.passed ? "todoOverruled" : "todoUpheld", vars(p, { tally: t.text, link: m.url })));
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

// LLM work, which can take minutes on free models: it runs outside the queue and stays in jobs.json until it ends.
const work = jobs(
	"jobs.json",
	{
		amend: async ([channelId, messageId]) => {
			const m = await fetchMessage(channelId, messageId);
			await amendConstitution(m, readPost(m.content));
		},
		/** Adds the proofreader's fixes to a sent-back DM, with Revise with fixes, and to the commish's copy. */
		typos: async ({ dm, commish }) => {
			const message = await fetchMessage(...dm);
			if (message.embeds.length > 1) return; // done before a restart
			const draft = message.embeds[0].description;
			const fixes = await proofread({ values: readDraft(draft), ...config.llm });
			if (!fixes.length) return;
			const embeds = [{ description: draft }, { title: "✏️ Suggested fixes", description: fixList(fixes) }];
			await message.edit({ content: `${message.content}\n${say("typos")}`, embeds, components: [row(button("revise", "Revise", 1), button("revisefixed", "Revise with fixes", 3))] });
			await (await fetchMessage(...commish)).edit({ embeds });
		},
	},
	(id, err) => console.error(`${id} failed:`, err),
);
const amendLater = (m) => work.start(`amend:${m.id}`, "amend", [m.channelId, m.id]);

/** Has the model draft the Constitution change and applies it. Every edit is logged on disk with the text it replaced. */
async function amendConstitution(m, p) {
	if (!config.constitution || !config.llm.apiKey) return;
	const channel = await client.channels.fetch(config.constitution);
	const messages = [...(await channel.messages.fetch({ limit: 100 })).values()].reverse();
	try {
		if (!messages.some((x) => x.content)) throw new Error("the Constitution came back empty; is Message Content Intent on?");
		const { summary, edits } = await draftAmendment({ parts: messages.map((x) => ({ id: x.id, content: x.content })), post: m.content, ...config.llm });
		const { result } = readPost((await m.fetch()).content);
		if (result !== "Passed" && result !== "Vetoed, Overruled") return; // vetoed while the model was drafting
		if (!edits.length) return dmCommish(`📜 ${rc(p.number)}: no Constitution change needed. ${summary}`);
		for (const edit of edits) {
			const target = messages.find((x) => x.id === edit.id);
			if (target.author.id !== client.user.id) {
				await dmCommish({ content: `📜 ${rc(p.number)}: I can only edit messages I posted, so paste this into ${target.url}`, embeds: [{ description: `\`\`\`\n${edit.content}\n\`\`\`` }] });
				continue;
			}
			await amend(target, edit.content, `${rc(p.number)} · ${p.title} (${result})`, p.number);
		}
		await dmCommish(`📜 Amended the Constitution for ${rc(p.number)}: ${summary} The old text is in my log if you need it back.`);
	} catch (err) {
		await dmCommish({ content: `⚠️ Couldn't draft the Constitution change for ${rc(p.number)} (${err.message}). ${m.url}`, components: [row(button("redraft", "Try again", 1))] });
		throw err;
	}
}

/** A veto undoes the Constitution edits its vote made, from the log. */
async function revertAmendments(p) {
	const changed = await revert(fetchUrl, p.number, `${rc(p.number)} was vetoed`);
	if (changed.length) await dmCommish(`⚠️ ${rc(p.number)} was vetoed, but these Constitution messages changed since I edited them, so I left them alone: ${changed.join(" ")}`);
}

async function checkSetup() {
	const me = await guild.members.fetchMe();
	const basics = ["ViewChannel", "SendMessages", "ReadMessageHistory"];
	const checks = [
		[config.votes, [...basics, "MentionEveryone", "AddReactions", "ManageMessages", "CreatePublicThreads", "CreatePrivateThreads", "SendMessagesInThreads", "ManageThreads"]],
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
