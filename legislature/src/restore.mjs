// Lists the Constitution edit log, or puts back the text entry <n> replaced (and logs that too).
// Usage, from legislature/: node --env-file=.env src/restore.mjs [n]

import { REST, Routes } from "discord.js";
import { readLog, record } from "./constitution.mjs";

const log = await readLog();
const n = Number(process.argv[2]);
if (!n) {
	log.forEach((e, i) => console.log(`${i + 1}. ${e.at}  ${e.reason}  ${e.url}`));
	process.exit(0);
}
const entry = log[n - 1];
if (!entry) throw new Error(`No entry ${n}; there are ${log.length}.`);
const [, channelId, messageId] = entry.url.match(/channels\/\d+\/(\d+)\/(\d+)/);
const rest = new REST().setToken(process.env.DISCORD_TOKEN);
const current = await rest.get(Routes.channelMessage(channelId, messageId));
await record({ reason: `Restored by hand to the text before entry ${n}`, url: entry.url, before: current.content, after: entry.before });
await rest.patch(Routes.channelMessage(channelId, messageId), { body: { content: entry.before, allowed_mentions: { parse: [] } } });
console.log(`Restored ${entry.url} to its text before entry ${n}.`);
