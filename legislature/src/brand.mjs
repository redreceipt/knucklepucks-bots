// Uploads the bot's look from brand/: avatar, profile banner, app icon, and About Me. Run on the server after changing them:
// node --env-file=.env src/brand.mjs

import { readFile } from "node:fs/promises";

const ABOUT = "Runs the Knucklepucks rule-change process. Pitch a rule with /proposal: the commish reviews it, the league debates and votes, and passed rules go into the Constitution.";

const png = async (name) => `data:image/png;base64,${(await readFile(new URL(`../brand/${name}`, import.meta.url))).toString("base64")}`;
async function patch(path, body) {
	const res = await fetch(`https://discord.com/api/v10${path}`, { method: "PATCH", headers: { authorization: `Bot ${process.env.DISCORD_TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(body) });
	if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
}

const avatar = await png("avatar.png");
await patch("/users/@me", { avatar, banner: await png("banner.png") });
await patch("/applications/@me", { icon: avatar, description: ABOUT });
console.log("Avatar, banner, app icon, and About Me are up.");
