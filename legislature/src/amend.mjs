// The bot's clerk, a free LLM: drafts Constitution amendments for passed rules and proofreads proposals the commish sends back.

import { FIELDS, applyFixes } from "./proposal.mjs";

const INSTRUCTIONS = `You are the clerk of the Knucklepucks fantasy football league. A rule change just passed; amend the league Constitution to match it.
- Change only what the rule requires. Keep every other character, the formatting, numbering, headings, and voice exactly as they are.
- If the rule adds something new, put it in the most fitting article and section, adding a section with the next number if needed.
- Update anything the rule makes contradictory (for example, roster totals when roster spots change).
- If the Constitution already says what the rule says, make no edits.
- Each part is one Discord message and must stay under 1900 characters. Return a changed part in full.
Reply with JSON only: {"summary": "one sentence: what you changed and where", "edits": [{"part": <part number>, "content": "<the part's full new text>"}]}`;

/** Free models get rate-limited at busy times: retry 429s and 5xx with growing waits, each try with its own timeout. */
async function complete(url, init, waits, timeout) {
	for (const wait of [...waits, null]) {
		const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeout) });
		if (res.ok || (res.status !== 429 && res.status < 500) || wait === null) return res;
		await new Promise((r) => setTimeout(r, wait));
	}
}

const lines = (text) => new Set(text.split("\n").filter((l) => l.trim()));

/** The part an edit rewrites: the one it shares the most lines with (models misquote part numbers), if it keeps at least half of it. */
export function targetOf(content, parts) {
	const mine = lines(content);
	const shared = (p) => [...lines(p.content)].filter((l) => mine.has(l)).length;
	const best = parts.reduce((a, b) => (shared(b) > shared(a) ? b : a));
	return shared(best) >= lines(best.content).size / 2 ? best : null;
}

/** One JSON answer from the model. `model` may list up to 3 comma-separated fallbacks, which OpenRouter tries in order when one is rate-limited. */
async function ask({ apiKey, model, baseUrl, system, user, waits = [20_000, 60_000, 120_000], timeout = 300_000 }) {
	const res = await complete(
		`${baseUrl}/chat/completions`,
		{
			method: "POST",
			headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
			body: JSON.stringify({
				...(model.includes(",") ? { models: model.split(",").map((m) => m.trim()) } : { model }),
				response_format: { type: "json_object" },
				messages: [
					{ role: "system", content: system },
					{ role: "user", content: user },
				],
			}),
		},
		waits,
		timeout,
	);
	const body = await res.json();
	if (!res.ok || body.error) throw new Error(`LLM ${res.status}: ${body.error?.message ?? "no answer"}`);
	return JSON.parse(body.choices[0].message.content.replace(/^```(?:json)?\s*|\s*```$/g, ""));
}

/** Asks the model for edits to `parts` ([{ id, content }]) that enact `post`. Returns { summary, edits: [{ id, content }] } with only real, valid changes. */
export async function draftAmendment({ parts, post, ...llm }) {
	const answer = await ask({ ...llm, system: INSTRUCTIONS, user: `Passed rule change:\n${post}\n\n${parts.map((p, n) => `=== Part ${n + 1} ===\n${p.content}`).join("\n\n")}` });
	const edits = new Map();
	for (const { content } of answer.edits ?? []) {
		if (typeof content !== "string" || !content.trim() || content.length > 2000) continue;
		const target = targetOf(content, parts);
		if (target && content !== target.content) edits.set(target.id, content);
	}
	return { summary: String(answer.summary ?? ""), edits: [...edits].map(([id, content]) => ({ id, content })) };
}

const PROOFREAD = `You proofread rule-change proposals for a fantasy football league. Fix only clear spelling, typo, grammar, and punctuation mistakes. Never change meaning, numbers, names, slang, swearing, or tone, and don't rewrite for style.
Reply with JSON only: {"fixes": [{"from": "<the mistake with a few words around it, copied exactly>", "to": "<the same words, fixed>"}]}, or {"fixes": []} if there are none.`;

/** Typo and grammar fixes for a proposal's form answers: [{ from, to }], only ones that apply cleanly. Gives up fast, since the proposer is waiting. */
export async function proofread({ values, ...llm }) {
	const answer = await ask({ ...llm, system: PROOFREAD, user: FIELDS.map((f) => `${f.label}: ${values[f.id] ?? ""}`).join("\n\n"), waits: [10_000], timeout: 60_000 });
	return applyFixes(values, Array.isArray(answer.fixes) ? answer.fixes : [])[1];
}
