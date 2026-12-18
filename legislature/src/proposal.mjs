// Pure proposal logic. The bot's #Votes post is the record, in the league's existing format:
//
//   @everyone
//   RC 029 - Title            (+ " - Passed" / " - Rejected" / " - Vetoed" / " - Vetoed, Upheld" / " - Vetoed, Overruled")
//   Proposer Name             (or a <@mention> for anyone missing from NAMES)
//   12/18/26
//
//   What changes ... / Why: ... / Takes effect: ...
//
//   status                    (the next deadline as a Discord timestamp, then the Yes / No / No Vote lists)

/** Modal fields, in order. */
export const FIELDS = [
	{ id: "title", label: "Title", description: "Short and memorable, like “Switch to FAAB”.", style: 1, min: 4, max: 80, placeholder: "e.g. Convert a bench spot to a 2nd IR spot" },
	{ id: "change", label: "The rule", description: "Exactly what changes. Write it like it's going in the Constitution.", style: 2, min: 20, max: 900, placeholder: "e.g. Rosters get a second IR spot. Bench drops from 14 to 13." },
	{ id: "why", label: "Why", description: "Sell it. What does it fix?", style: 2, max: 400, required: false, placeholder: "e.g. Injuries add up, and someone gets wrecked every year." },
	{ id: "effective", label: "Takes effect", description: "When it starts.", style: 1, min: 3, max: 100, placeholder: "e.g. Immediately / 2027 rookie draft" },
];

/** Article I, Section 2: rules pass with 2/3 of the league; overruling a commissioner veto takes 3/4. */
export const FRACTIONS = { vote: [2, 3], override: [3, 4] };

const RC_LINE = /^RC (\d+|\?\?\?) - (.*?)(?: - (Passed|Rejected|Vetoed(?:, Upheld|, Overruled)?))?$/;
export const rc = (number) => `RC ${String(number).padStart(3, "0")}`;
export const when = (ms, style = "R") => `<t:${Math.floor(ms / 1000)}:${style}>`;

const TZ = "America/New_York";
const date = (now) => new Date(now).toLocaleDateString("en-US", { timeZone: TZ, month: "numeric", day: "numeric", year: "2-digit" });
export const year = (now) => new Date(now).toLocaleDateString("en-US", { timeZone: TZ, year: "numeric" });

/** The modal that collects a proposal, prefilled with `values` when revising. */
export const draftModal = (values = {}) => ({
	custom_id: "kp:draft",
	title: "Rule change proposal",
	components: FIELDS.map((f) => ({
		type: 18,
		label: f.label,
		description: f.description,
		component: { type: 4, custom_id: f.id, style: f.style, placeholder: f.placeholder, required: f.required ?? true, min_length: f.min, max_length: f.max, value: values[f.id] || undefined },
	})),
});

/** The post without a status, as the proposer previews it and the commish reviews it, numbered as the next RC. `proposer` is a name or mention. */
export const draftPost = (v, proposer, now, number) =>
	["@everyone", `${rc(number)} - ${v.title}`, proposer, date(now), "", v.change, ...(v.why ? ["", `Why: ${v.why}`] : []), "", `Takes effect: ${v.effective}`].join("\n");

const splitLast = (text, separator) => {
	const at = text.lastIndexOf(separator);
	return at < 0 ? [text] : [text.slice(0, at), text.slice(at + separator.length)];
};

/** The form answers back out of a draft post, so a draft in any message (a DM, the preview) can be reopened. */
export function readDraft(post) {
	const [rest, effective = ""] = splitLast(post.split("\n").slice(5).join("\n"), "\n\nTakes effect: ");
	const [change, why = ""] = splitLast(rest, "\n\nWhy: ");
	return { title: readPost(post).title, change, why, effective };
}

/** Applies proofreading fixes ({ from, to }) to form answers, each at its first match, within the form's limits. Returns [values, the fixes that applied]. */
export function applyFixes(values, fixes) {
	const out = { ...values };
	const applied = [];
	for (const { from, to } of fixes.slice(0, 12).map(Object)) {
		if (typeof from !== "string" || typeof to !== "string" || !from || from === to || from.length > 150 || to.length > 150) continue;
		const field = FIELDS.find((f) => out[f.id]?.includes(from));
		const fixed = field && out[field.id].replace(from, () => to);
		if (!field || fixed.length > field.max) continue;
		out[field.id] = fixed;
		applied.push({ from, to });
	}
	return [out, applied];
}

/** Fixes as the proposer reads them, one per line: "teh rule" → "the rule". readFixes parses them back. */
export const fixList = (fixes) => fixes.map((f) => `${JSON.stringify(f.from)} → ${JSON.stringify(f.to)}`).join("\n");
const QUOTED = String.raw`"(?:[^"\\]|\\.)*"`;
export const readFixes = (text) => [...text.matchAll(new RegExp(`^(${QUOTED}) → (${QUOTED})$`, "gm"))].map(([, from, to]) => ({ from: JSON.parse(from), to: JSON.parse(to) }));

/** The approved post: numbered (again, in case another RC went up since the draft), dated today, with a status. */
export function numbered(draft, number, status, now) {
	const lines = draft.split("\n");
	lines[1] = lines[1].replace(/^RC (\d+|\?\?\?)/, rc(number));
	lines[3] = date(now);
	return `${lines.join("\n")}\n\n${status}`;
}

/** [proposal, status]: everything after the "Takes effect" line is status. */
function split(post) {
	const end = post.indexOf("\n", post.lastIndexOf("\nTakes effect: ") + 1);
	return end < 0 ? [post, ""] : [post.slice(0, end), post.slice(end + 2)];
}
export const withStatus = (post, status) => `${split(post)[0]}\n\n${status}`;

function withResult(post, result) {
	const lines = post.split("\n");
	const p = readPost(post);
	lines[1] = `${rc(p.number)} - ${p.title} - ${result}`;
	return lines.join("\n");
}

export function readPost(post) {
	const lines = post.split("\n");
	const [, number, title, result = null] = lines[1]?.match(RC_LINE) ?? [];
	const status = split(post)[1];
	const deadline = [...status.matchAll(/<t:(\d+):\w>/g)].at(-1)?.[1];
	const state = result === "Vetoed" ? "override" : result ? "done" : status.startsWith("🗳️") ? "voting" : status.startsWith("💬") ? "discussion" : null;
	return { number: Number(number) || null, title, proposer: lines[2] ?? "", result, state, deadline: deadline ? Number(deadline) * 1000 : null };
}

/** Yes votes needed out of the whole league, the way the league counts: 2/3 of 12 is 8, 3/4 is 9. */
export const needed = ([top, bottom], members) => Math.ceil((members * top) / bottom);

/** The highest RC number in any of these messages, plus one. Lines may start with markdown, as in "**RC 028 - …**" or "- R.C.14: …". */
export const nextNumber = (contents) => Math.max(0, ...contents.flatMap((c) => [...c.matchAll(/^[\s*_>~-]*R\.?C\.?\s*0*(\d+)\b/gm)].map((m) => Number(m[1])))) + 1;

/** What a live proposal needs once its deadline passes. */
export const nextStep = ({ state, deadline, now }) => (deadline && now >= deadline ? ({ discussion: "openVoting", voting: "closeVoting", override: "closeOverride" }[state] ?? null) : null);

/** Names as the league writes them in vote lists: first names, plus a last initial when two people share one ("Ryan L"). */
export function shortNames(names) {
	const first = (full) => full.split(" ")[0];
	const shared = (full) => Object.values(names).filter((other) => first(other) === first(full)).length > 1;
	return Object.fromEntries(Object.entries(names).map(([id, full]) => [id, shared(full) ? `${first(full)} ${full.split(" ")[1]?.[0] ?? ""}`.trim() : first(full)]));
}

/**
 * Final count of 👍/👎 reactions. Only league members count, and anyone who left both counts as neither;
 * everyone who didn't vote is a No Vote. `name` renders a member id.
 */
export function tally({ yes, no, members, fraction, name = (id) => `<@${id}>` }) {
	const counts = (id) => members.includes(id) && !(yes.includes(id) && no.includes(id));
	const y = yes.filter(counts);
	const n = no.filter(counts);
	const noVote = members.filter((id) => !y.includes(id) && !n.includes(id));
	const need = needed(fraction, members.length);
	const list = (ids) => ids.map(name).join(", ") || "nobody";
	return {
		passed: y.length >= need,
		need,
		text: `${y.length}–${n.length}`,
		lists: [`Yes (${y.length}): ${list(y)}`, `No (${n.length}): ${list(n)}`, ...(noVote.length ? [`No Vote (${noVote.length}): ${list(noVote)}`] : [])].join("\n"),
	};
}

/** The closed post: result on the RC line, vote lists as the status. */
export const resultPost = (post, t) => withStatus(withResult(post, t.passed ? "Passed" : "Rejected"), t.lists);

/** A vetoed post keeps its vote lists and adds the override vote's deadline. */
export const vetoPost = (post, status) => withStatus(withResult(post, "Vetoed"), `${split(post)[1]}\n\n${status}`);

/** The settled override: its own vote lists replace its deadline. */
export const overridePost = (post, t) =>
	withStatus(withResult(post, `Vetoed, ${t.passed ? "Overruled" : "Upheld"}`), split(post)[1].replace(/\n\n🚫[\s\S]*$/, `\n\nOverride vote:\n${t.lists}`));

/** One line for The-History-Book, in its format. */
export const historyLine = (p, result, year) => `- ${rc(p.number)} - ${p.title} (${p.proposer}, ${year}, ${result})`;

/** Changed lines between two texts, "- old" / "+ new", via longest common subsequence. */
export function lineDiff(before, after) {
	const a = before.split("\n");
	const b = after.split("\n");
	const common = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
	for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) common[i][j] = a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
	const out = [];
	for (let i = 0, j = 0; i < a.length || j < b.length; ) {
		if (i < a.length && j < b.length && a[i] === b[j]) i++, j++;
		else if (i < a.length && (j === b.length || common[i + 1][j] >= common[i][j + 1])) out.push(`- ${a[i++]}`);
		else out.push(`+ ${b[j++]}`);
	}
	return out.join("\n");
}
