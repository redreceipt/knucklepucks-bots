// SVP: a Sleeper league's fantasy analyst on Discord. pi-durable + a free OpenRouter model (GLM 5.3 by default), Sleeper + Firecrawl Alexandria tools.
import { readFile, writeFile } from "node:fs/promises";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { radiusProvider } from "@earendil-works/pi-ai/providers/radius";
import { AssistantEntry, createRegistry, defineExtension, defineTool, Harness, section } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { arr, bool, map, obj, opt, str, unknown } from "@earendil-works/pi-schema";

const LEAGUE_ID = process.env.SLEEPER_LEAGUE_ID;
// Anyone can invite a public bot; only this server may spend model and Firecrawl credits.
const GUILD_ID = process.env.DISCORD_GUILD_ID;
const LEAGUE_NOTES = process.env.LEAGUE_NOTES ?? "";
// "<provider>/<model id>", as in Pi's model picker.
const [provider, ...modelId] = (process.env.SVP_MODEL ?? "openrouter/z-ai/glm-5.3:free").split("/");
const MODEL = { provider, modelId: modelId.join("/") };
const AUTH_FILE = process.env.PI_AUTH_FILE ?? "auth.json";
const FIRECRAWL_KEY = process.env.FIRECRAWL_API_KEY;
const MAX_TOOL_CHARS = 30_000;

// Pi-format auth.json; serialized writes so a rotated OAuth refresh token is never lost.
let authLock = Promise.resolve();
const readAuth = async () => JSON.parse(await readFile(AUTH_FILE, "utf8").catch(() => "{}"));
const credentials = {
	read: async (id) => (await readAuth())[id],
	list: async () => Object.entries(await readAuth()).map(([providerId, c]) => ({ providerId, type: c.type })),
	modify: (id, fn) =>
		(authLock = authLock.then(async () => {
			const all = await readAuth();
			const next = await fn(all[id]);
			if (next) await writeFile(AUTH_FILE, JSON.stringify({ ...all, [id]: next }, null, 2), { mode: 0o600 });
			return next ?? all[id];
		})),
	delete: (id) =>
		(authLock = authLock.then(async () => {
			const { [id]: _, ...rest } = await readAuth();
			await writeFile(AUTH_FILE, JSON.stringify(rest, null, 2), { mode: 0o600 });
		})),
};

const text = (value) => {
	const s = typeof value === "string" ? value : JSON.stringify(value);
	return { output: [{ type: "text", text: s.length > MAX_TOOL_CHARS ? `${s.slice(0, MAX_TOOL_CHARS)}\n[truncated]` : s }] };
};
const getJson = async (url, init) => {
	const res = await fetch(url, init);
	if (!res.ok) throw new Error(`${res.status} ${res.statusText}: ${(await res.text()).slice(0, 500)}`);
	return res.json();
};
const sleeper = (path) => getJson(`https://api.sleeper.app/v1/${path}`);
const leagueType = (info) => ["redraft", "keeper", "dynasty"][info.settings.type] ?? "redraft";

// Sleeper's full player map is ~5 MB; refresh it at most daily.
let playerCache = { at: 0, players: {} };
const allPlayers = async () => {
	if (Date.now() - playerCache.at > 86_400_000) playerCache = { at: Date.now(), players: await sleeper("players/nfl") };
	return playerCache.players;
};
const brief = (id, p) =>
	p ? { id, name: p.full_name ?? `${p.first_name} ${p.last_name}`, pos: p.position, team: p.team, status: p.injury_status ?? p.status, age: p.age, exp: p.years_exp } : { id };

const sleeperGet = defineTool({
	name: "sleeper_get",
	description:
		"GET any Sleeper API v1 path (no leading slash), e.g. `state/nfl`, `league/<id>/matchups/<week>`, `league/<id>/transactions/<week>`, `league/<id>/traded_picks`, `draft/<id>/picks`, `players/nfl/trending/add`. Player ids in results resolve with `players`. `players/nfl` is blocked: use `players`.",
	parameters: obj({ path: str() }),
	execute: async ({ path }) => {
		if (!/^[\w/?=&.-]+$/.test(path) || path.includes("..") || /^players\/nfl\/?$/.test(path)) throw new Error("Invalid path");
		return text(await sleeper(path));
	},
});

const players = defineTool({
	name: "players",
	description: "Look up NFL players by Sleeper ids and/or a name search. Returns id, name, position, team, injury status, age, years of experience.",
	parameters: obj({ ids: opt(arr(str())), name: opt(str()) }),
	execute: async ({ ids = [], name }) => {
		const all = await allPlayers();
		const q = name?.toLowerCase().replace(/[^a-z ]/g, "");
		const found = q
			? Object.entries(all)
					.filter(([, p]) => p.search_full_name && (p.full_name ?? "").toLowerCase().replace(/[^a-z ]/g, "").includes(q))
					.slice(0, 15)
			: [];
		return text([...ids.map((id) => [id, all[id]]), ...found].map(([id, p]) => brief(id, p)));
	},
});

const league = defineTool({
	name: "league",
	description:
		"League overview: settings, scoring, every team (owner, team name, record, points), and rosters with player names. Start here for league questions.",
	parameters: obj({}),
	execute: async () => {
		const [info, users, rosters, all] = await Promise.all([sleeper(`league/${LEAGUE_ID}`), sleeper(`league/${LEAGUE_ID}/users`), sleeper(`league/${LEAGUE_ID}/rosters`), allPlayers()]);
		const name = (id) => brief(id, all[id]);
		const userById = Object.fromEntries(users.map((u) => [u.user_id, u]));
		return text({
			league: { id: info.league_id, name: info.name, season: info.season, status: info.status, type: leagueType(info), teams: info.total_rosters, roster_positions: info.roster_positions, playoff_week_start: info.settings.playoff_week_start, scoring: info.scoring_settings },
			teams: rosters.map((r) => ({
				roster_id: r.roster_id,
				owner: userById[r.owner_id]?.display_name,
				team_name: userById[r.owner_id]?.metadata?.team_name,
				record: `${r.settings.wins}-${r.settings.losses}${r.settings.ties ? `-${r.settings.ties}` : ""}`,
				points_for: r.settings.fpts + (r.settings.fpts_decimal ?? 0) / 100,
				points_against: (r.settings.fpts_against ?? 0) + (r.settings.fpts_against_decimal ?? 0) / 100,
				starters: (r.starters ?? []).map(name),
				bench: (r.players ?? []).filter((p) => !r.starters?.includes(p) && !r.taxi?.includes(p) && !r.reserve?.includes(p)).map(name),
				ir: (r.reserve ?? []).map(name),
				taxi: (r.taxi ?? []).map(name),
			})),
		});
	},
});

const standings = defineTool({
	name: "standings",
	description:
		"Live standings, already ranked with Sleeper tiebreakers and the playoff line marked: during the regular season, records and seeds as if this week's live scores hold. Also each team's live score this week. Use for standings, live scores, and playoff-race questions; quote it instead of redoing the math.",
	parameters: obj({}),
	execute: async () => {
		const [{ week }, info, users, rosters] = await Promise.all([sleeper("state/nfl"), sleeper(`league/${LEAGUE_ID}`), sleeper(`league/${LEAGUE_ID}/users`), sleeper(`league/${LEAGUE_ID}/rosters`)]);
		const matchups = await sleeper(`league/${LEAGUE_ID}/matchups/${week}`);
		const { playoff_week_start, playoff_teams, last_scored_leg = 0 } = info.settings;
		// Records only include scored weeks; project this week only while it's unscored regular season.
		const pending = week < playoff_week_start && last_scored_leg < week;
		const userById = Object.fromEntries(users.map((u) => [u.user_id, u]));
		const pts = (whole, dec) => (whole ?? 0) + (dec ?? 0) / 100;
		const bySeed = (a, b) => b.w + b.t / 2 - (a.w + a.t / 2) || b.pf - a.pf || b.pa - a.pa;
		const record = ({ w, l, t }) => `${w}-${l}${t ? `-${t}` : ""}`;
		const teams = rosters.map((r) => {
			const s = r.settings;
			const u = userById[r.owner_id];
			const me = matchups.find((m) => m.roster_id === r.roster_id);
			const opp = me?.matchup_id && matchups.find((m) => m.matchup_id === me.matchup_id && m.roster_id !== r.roster_id);
			const now = { w: s.wins, l: s.losses, t: s.ties ?? 0, pf: pts(s.fpts, s.fpts_decimal), pa: pts(s.fpts_against, s.fpts_against_decimal) };
			const d = opp && Math.sign(me.points - opp.points);
			const final = pending && opp ? { w: now.w + (d > 0), l: now.l + (d < 0), t: now.t + !d, pf: now.pf + me.points, pa: now.pa + opp.points } : now;
			return { id: r.roster_id, name: `${u?.metadata?.team_name ?? `Team ${r.roster_id}`} (${u?.display_name})`, me, opp, d, now, final };
		});
		const lines = teams
			.sort((a, b) => bySeed(a.final, b.final))
			.map((t, i) => {
				const live = t.opp ? `${["trailing", "tied", "leading"][t.d + 1]} ${t.me.points.toFixed(2)}-${t.opp.points.toFixed(2)} vs ${teams.find((o) => o.id === t.opp.roster_id).name}` : "no matchup";
				return `${i + 1}. ${t.name}: ${record(t.final)}, ${t.final.pf.toFixed(2)} PF. Week ${week}: ${live}${i + 1 === playoff_teams ? "\n--- playoff line ---" : ""}`;
			});
		const header = pending
			? `Week ${week} live. Projected standings IF every current score holds: records and PF below already include this week's result as it stands now.`
			: `Week ${week} live. Regular-season standings (this week doesn't change records).`;
		return text(`${header} Top ${playoff_teams} make the playoffs, which start week ${playoff_week_start}. Ties: record, then points for, then points against.\n${lines.join("\n")}`);
	},
});

const firecrawl = (path, body) =>
	getJson(`https://api.firecrawl.dev/v2/${path}`, { method: "POST", headers: { authorization: `Bearer ${FIRECRAWL_KEY}`, "content-type": "application/json" }, body: JSON.stringify(body) });

const alexandria = defineTool({
	name: "alexandria",
	description:
		"Run a Firecrawl Alexandria data provider for typed, sourced fantasy data. Discover first with provider `firecrawl`, capability `find-tools`, options `{ query, objective, level: \"tools\", expand: [\"options\", \"examples\"] }`, then call the returned provider/capability with its options. Known: `cbssports-com` `fantasy-sports-rankings/projections` and `/stats`, `fftoday-com` `fantasy-sports-rankings/weekly_projections` and `/weekly_rankings` and `/season_projections`, `startwho-com` `fantasy-sports-rankings/projections` and `/ros_projections` and `/weekly_results`, `fantasyfootballcalculator-com` `fantasy-sports-rankings/rankings`.",
	parameters: obj({ provider: str(), capability: str(), options: opt(map(unknown())) }),
	execute: async ({ provider, capability, options }) => text((await firecrawl("scrape", { alexandria: { provider, capability, options } })).data?.alexandria ?? "no data"),
});

const webSearch = defineTool({
	name: "web_search",
	description: "Search recent web and news (injuries, depth charts, beat reports). Returns titles, URLs, snippets.",
	parameters: obj({ query: str(), news: opt(bool()) }),
	execute: async ({ query, news }) => text((await firecrawl("search", { query, limit: 6, sources: [news ? "news" : "web"] })).data),
});

const cli = process.argv[2] === "--ask";
const missing = ["SLEEPER_LEAGUE_ID", "FIRECRAWL_API_KEY", ...(cli ? [] : ["DISCORD_TOKEN", "DISCORD_GUILD_ID"])].filter((k) => !process.env[k]);
if (missing.length) throw new Error(`Missing env: ${missing.join(", ")}`);
const info = await sleeper(`league/${LEAGUE_ID}`);
const rec = info.scoring_settings?.rec ?? 0;
const scoring = rec === 1 ? "PPR" : rec === 0.5 ? "half-PPR" : rec ? `${rec}-PPR` : "standard";

const Svp = defineExtension({
	name: "svp",
	tools: [league, standings, sleeperGet, players, alexandria, webSearch],
	sections: [
		section(
			"preamble",
			() => `You are SVP, the ${info.name} fantasy football league's analyst in their Discord, with Scott Van Pelt's late-night SportsCenter voice: warm, quick, a little wry, never mean.
League: ${info.name} on Sleeper (league id ${LEAGUE_ID}), a ${info.total_rosters}-team ${leagueType(info)} league with ${scoring} scoring. ${LEAGUE_NOTES}
Messages arrive as "[<current time>, NFL week <n>] <discord name>: <message>". Trust that header for today's date and week. Discord names may differ from Sleeper names; use the league notes, and ask once if it still matters.
This conversation spans the whole season, so earlier tool results are likely stale: re-fetch anything that changes (scores, standings, rosters, injuries) before answering. Ground every claim in tool data: \`standings\` for records, live scores, and playoff races; \`league\` for rosters and settings; \`sleeper_get\` for other weeks' matchups, transactions, picks, and trending; \`alexandria\` for projections, rankings, and stats; \`web_search\` for news. Say when data is missing or stale instead of guessing.
Answer in Discord markdown, under 1800 characters: the take first, then 2-5 short supporting bullets with numbers.`,
			{ tag: false },
		),
	],
});

const models = createModels({ credentials });
// pi-ai's catalog lags OpenRouter's free variants: add the configured ":free" twin of a catalog model.
const openrouter = openrouterProvider();
const paid = MODEL.provider === "openrouter" && MODEL.modelId.endsWith(":free") && !openrouter.getModels().some((m) => m.id === MODEL.modelId) && openrouter.getModels().find((m) => m.id === MODEL.modelId.slice(0, -5));
const free = paid && { ...paid, id: MODEL.modelId, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
models.setProvider(free ? { ...openrouter, getModels: () => [...openrouter.getModels(), free], getAllModels: () => [...openrouter.getAllModels(), free] } : openrouter);
models.setProvider(radiusProvider());
// Built-in catalogs lag new models; load the live one.
const { errors } = await models.refresh({ providers: [MODEL.provider] });
if (errors.size) throw errors.get(MODEL.provider);
const registry = createRegistry();
registry.install(Svp);
const harness = await Harness.open(await openNodeSqliteStorage(process.env.SVP_DB ?? "svp.sqlite"), { models, registry, onReport: (e, i) => console.error("report", i.type, e?.message ?? e) }, ctx);
harness.resume();

// One durable conversation per Discord channel/thread.
const CHANNELS_FILE = process.env.SVP_CHANNELS ?? "channels.json";
const channels = JSON.parse(await readFile(CHANNELS_FILE, "utf8").catch(() => "{}"));
const conversationFor = async (key) => {
	const existing = channels[key] && (await harness.conversation(channels[key], ctx));
	// Conversations store their model; follow MODEL when it changes.
	if (existing) return (await existing.configure({ model: MODEL }, ctx), existing);
	const created = await harness.createConversation({ ownership: { kind: "ownerless" }, agent: { model: MODEL, thinkingLevel: "medium" } }, ctx);
	channels[key] = created.id;
	await writeFile(CHANNELS_FILE, JSON.stringify(channels, null, 2));
	return created;
};

export async function ask(key, author, content, requestId) {
	const [conversation, { week }] = await Promise.all([conversationFor(key), sleeper("state/nfl")]);
	const now = new Date().toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "full", timeStyle: "short" });
	const settled = await (await conversation.submit({ type: "input", content: `[${now}, NFL week ${week}] ${author}: ${content}`, requestId }, ctx)).wait(ctx);
	if (settled.status !== "done") return `Couldn't get there on that one (${settled.reason}). Try again?`;
	const answer = await conversation.commit((tx) => tx.entry(AssistantEntry, settled.answer), ctx);
	const message = answer?.model?.[0] ?? answer;
	return (message.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n").trim() || "…";
}

if (cli) {
	console.log(await ask("cli", "cli", process.argv.slice(3).join(" ")));
	await harness.close(ctx);
} else {
	const { Client, Events, GatewayIntentBits, cleanContent } = await import("discord.js");
	// MessageContent: Discord only sends text for direct user mentions, not for mentions of the bot's role.
	const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent] });
	client.once(Events.ClientReady, (c) => console.log(`ready as ${c.user.tag}`));
	client.on(Events.MessageCreate, async (msg) => {
		// Autocomplete offers both the bot user and its same-named managed role.
		const role = msg.mentions.roles.find((r) => r.tags?.botId === client.user.id);
		if (msg.author.bot || msg.guildId !== GUILD_ID || !(msg.mentions.users.has(client.user.id) || role)) return;
		const typing = setInterval(() => msg.channel.sendTyping().catch(() => {}), 8000);
		msg.channel.sendTyping().catch(() => {});
		try {
			// Drop the bot's own mention, then show other mentions as @names the model can match to league members.
			const question = cleanContent(msg.content.replace(new RegExp(`<@!?${client.user.id}>|<@&${role?.id}>`, "g"), ""), msg.channel).trim();
			const reply = await ask(msg.channelId, msg.member?.displayName ?? msg.author.username, question, msg.id);
			for (let i = 0; i < reply.length; i += 1900) await (i ? msg.channel.send(reply.slice(i, i + 1900)) : msg.reply(reply.slice(0, 1900)));
		} catch (e) {
			console.error(e);
			await msg.reply("Technical difficulties in the studio. Try again in a minute.").catch(() => {});
		} finally {
			clearInterval(typing);
		}
	});
	await client.login(process.env.DISCORD_TOKEN);
}
