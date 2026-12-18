import assert from "node:assert/strict";
import test from "node:test";
import { lines, say } from "../src/copy.mjs";
import { draftAmendment, proofread } from "../src/amend.mjs";
import { FIELDS, FRACTIONS, applyFixes, draftModal, draftPost, fixList, historyLine, lineDiff, needed, nextNumber, nextStep, numbered, overridePost, readDraft, readFixes, readPost, resultPost, shortNames, tally, vetoPost, withStatus } from "../src/proposal.mjs";

const HOUR = 3_600_000;
const DEC_18 = Date.UTC(2026, 11, 18, 17);
const bill = { title: "Switch to FAAB", change: "Waivers become blind FAAB bids with a $200 budget.", why: "Tanking shouldn't buy waiver priority.", effective: "2027 season" };
const league = Array.from({ length: 12 }, (_, n) => String(100000000000000000n + BigInt(n)));

test("modal fits Discord's limits and prefills revisions", () => {
	assert.ok(FIELDS.length <= 5);
	for (const f of FIELDS) {
		assert.ok(f.label.length <= 45 && f.description.length <= 100 && f.placeholder.length <= 100, f.id);
	}
	const modal = draftModal(bill);
	assert.ok(modal.title.length <= 45);
	assert.equal(modal.components[0].component.value, "Switch to FAAB");
	assert.equal(draftModal({ ...bill, why: "" }).components[2].component.value, undefined, "an empty answer is not sent as a value");
});

test("posts follow the league's #Votes format through every state", () => {
	const draft = draftPost(bill, "Casey Cole", DEC_18, 28);
	assert.equal(draft.split("\n").slice(0, 4).join("|"), "@everyone|RC 028 - Switch to FAAB|Casey Cole|12/18/26", "numbered as the next RC");
	assert.deepEqual(readPost(draft), { number: 28, title: "Switch to FAAB", proposer: "Casey Cole", result: null, state: null, deadline: null });
	assert.match(numbered(draft.replace("RC 028", "RC ???"), 29, "x", DEC_18), /^RC 029 - /m, "DMs sent before numbering still approve");

	const post = numbered(draft, 29, "💬 Discuss in the thread. Voting opens <t:1000:R>. Needs 8 👍 (2/3).", DEC_18 + 2 * 24 * HOUR);
	assert.match(post, /^@everyone\nRC 029 - Switch to FAAB\nCasey Cole\n12\/20\/26\n/);
	assert.deepEqual(readPost(post), { number: 29, title: "Switch to FAAB", proposer: "Casey Cole", result: null, state: "discussion", deadline: 1_000_000 });

	const voting = withStatus(post, "🗳️ Voting is open until <t:2000:f>. React 👍 or 👎. Needs 8 👍 (2/3).");
	assert.deepEqual([readPost(voting).state, readPost(voting).deadline], ["voting", 2_000_000]);
	assert.ok(voting.includes("Takes effect: 2027 season\n\n🗳️"), "the body survives status changes");

	const passed = resultPost(voting, tally({ yes: league.slice(0, 9), no: league.slice(9, 11), members: league, fraction: FRACTIONS.vote }));
	assert.match(passed, /^RC 029 - Switch to FAAB - Passed$/m);
	assert.match(passed, /Takes effect: 2027 season\n\nYes \(9\): <@\d+>(, <@\d+>){8}\nNo \(2\): <@\d+>, <@\d+>\nNo Vote \(1\): <@\d+>$/);
	assert.deepEqual([readPost(passed).result, readPost(passed).state], ["Passed", "done"]);

	const vetoed = vetoPost(passed, "🚫 Vetoed by the commish.\n🗳️ Override vote open until <t:3000:f>. Needs 9 👍 (3/4).");
	assert.match(vetoed, /^RC 029 - Switch to FAAB - Vetoed$/m);
	assert.deepEqual([readPost(vetoed).state, readPost(vetoed).deadline], ["override", 3_000_000]);
	assert.ok(vetoed.includes("No Vote (1)"), "the original vote stays on record");

	const upheld = overridePost(vetoed, tally({ yes: league.slice(0, 8), no: league.slice(8), members: league, fraction: FRACTIONS.override }));
	assert.match(upheld, /^RC 029 - Switch to FAAB - Vetoed, Upheld$/m);
	assert.match(upheld, /No Vote \(1\): <@\d+>\n\nOverride vote:\nYes \(8\): .*\nNo \(4\): .*$/);
	assert.deepEqual([readPost(upheld).result, readPost(upheld).state], ["Vetoed, Upheld", "done"]);
	assert.match(overridePost(vetoed, tally({ yes: league.slice(0, 9), no: [], members: league, fraction: FRACTIONS.override })), /- Vetoed, Overruled$/m);
});

test("a maxed-out post through veto and override stays under 2,000 characters", () => {
	const long = Object.fromEntries(FIELDS.map((f) => [f.id, "x".repeat(f.max)]));
	const names = Object.fromEntries(league.map((id, n) => [id, ["Alex Avery", "Blake Brooks", "Casey Cole", "Drew Dalton", "Eli Evans", "Frankie Ford", "Ryan Gray", "Ryan Hart", "Jamie Irwin", "Jordan Jones", "Kelly King", "Logan Lee"][n]]));
	const short = shortNames(names);
	const name = (id) => short[id];
	const post = numbered(draftPost(long, "Kelly King", DEC_18, 999), 999, "x", DEC_18);
	const passed = resultPost(post, tally({ yes: league.slice(0, 8), no: league.slice(8, 10), members: league, fraction: FRACTIONS.vote, name }));
	const vetoed = vetoPost(passed, "🚫 Vetoed by the commish.\n🗳️ Override vote open until <t:1797612948:f>. React 👍 to overrule, 👎 to uphold. Needs 9 👍 (3/4).");
	const settled = overridePost(vetoed, tally({ yes: league.slice(0, 6), no: league.slice(6, 10), members: league, fraction: FRACTIONS.override, name }));
	for (const p of [passed, vetoed, settled]) assert.ok(p.length <= 2000, `${p.length} characters`);
});

test("thresholds count the whole league, as in the RC 025 thread", () => {
	assert.equal(needed(FRACTIONS.vote, 12), 8);
	assert.equal(needed(FRACTIONS.override, 12), 9);
	const rc028 = tally({ yes: league.slice(0, 7), no: league.slice(7), members: league, fraction: FRACTIONS.vote });
	assert.equal(rc028.passed, false, "7–5 was rejected");
	assert.equal(rc028.text, "7–5");
	const rc027 = tally({ yes: league.slice(0, 8), no: league.slice(8, 9), members: league, fraction: FRACTIONS.vote });
	assert.equal(rc027.passed, true, "8–1 with 3 no-votes passed");
	assert.equal(tally({ yes: ["outsider", ...league.slice(0, 7)], no: [], members: league, fraction: FRACTIONS.vote }).passed, false, "non-members don't count");
	const both = tally({ yes: league.slice(0, 8), no: [league[0]], members: league, fraction: FRACTIONS.vote });
	assert.deepEqual([both.text, both.passed], ["7–0", false], "reacting both ways counts as neither");
	assert.match(tally({ yes: [], no: [], members: league, fraction: FRACTIONS.vote }).lists, /^Yes \(0\): nobody\nNo \(0\): nobody\nNo Vote \(12\)/);
});

test("numbering continues from the league's own posts", () => {
	assert.equal(nextNumber(["@everyone \nRC 028 - Increase Interception Penalty - Rejected\nRyan", "RC 024 - Drop two bench spots - Passed", "chat"]), 29);
	assert.equal(nextNumber([]), 1);
	// As #Votes and the History Book really write them:
	assert.equal(nextNumber(["@everyone\n**RC 028 - Increase Interception Penalty from -1 to -2 - Rejected**\nRyan", "**RC 027 - Anti-Tanking (Revised) - Passed**", "**R.C.14: COVID Lineup Contingencies**"]), 29);
	assert.equal(nextNumber(["- R.C.1: IDP (Michael Neeley, Rejected)\n- RC 026 - 2/3 Majority Rules (Travis Lynes, 2023, Passed)"]), 27);
	assert.equal(nextNumber(["the RC 040 thread said", "ARC 050"]), 1, "only a line's own RC counts");
});

test("schedule: each live state acts once its deadline passes", () => {
	assert.equal(nextStep({ state: "discussion", deadline: 10, now: 9 }), null);
	assert.equal(nextStep({ state: "discussion", deadline: 10, now: 10 }), "openVoting");
	assert.equal(nextStep({ state: "voting", deadline: 10, now: 11 }), "closeVoting");
	assert.equal(nextStep({ state: "override", deadline: 10, now: 11 }), "closeOverride");
	for (const state of ["done", null]) assert.equal(nextStep({ state, deadline: 10, now: 99 }), null);
	assert.equal(nextStep({ state: "voting", deadline: null, now: 99 }), null);
});

test("history book line matches the existing list", () => {
	assert.equal(historyLine({ number: 29, title: "Switch to FAAB", proposer: "Casey Cole" }, "Vetoed, Upheld", "2026"), "- RC 029 - Switch to FAAB (Casey Cole, 2026, Vetoed, Upheld)");
});

test("vote lists use the league's names", () => {
	const names = { 1: "Ryan Hart", 2: "Ryan Gray", 3: "Casey Cole", 4: "Logan Lee" };
	const short = shortNames(names);
	assert.deepEqual(short, { 1: "Ryan H", 2: "Ryan G", 3: "Casey", 4: "Logan" });
	const t = tally({ yes: ["1", "3"], no: ["2"], members: ["1", "2", "3", "4", "5"], fraction: FRACTIONS.vote, name: (id) => short[id] ?? `<@${id}>` });
	assert.equal(t.lists, "Yes (2): Ryan H, Casey\nNo (1): Ryan G\nNo Vote (2): Logan, <@5>");
});

test("diff shows only changed lines", () => {
	assert.equal(lineDiff("Roster\n- Bench - 14\n- IR - 2", "Roster\n- Bench - 12\n- IR - 2"), "- - Bench - 14\n+ - Bench - 12");
	assert.equal(lineDiff("a\nb", "a\nb\nc"), "+ c");
	assert.equal(lineDiff("a\nb", "b"), "- a");
});

test("amendments land on the part they rewrite, whatever number the model quotes", async (t) => {
	const parts = [
		{ id: "a", content: "Article II\n\nSection 2 - Rosters\n- Bench - 14\n- IR - 2\n- Taxi - 3" },
		{ id: "b", content: "Article III\n\nSection 4 - Trades\nThe deadline will be the Monday of Week 11.\nThere is no trade review period." },
	];
	const reply = {
		summary: "Deadline moves to Week 10.",
		edits: [
			{ part: 1, content: "Article III\n\nSection 4 - Trades\nThe deadline will be the Monday of Week 10.\nThere is no trade review period." }, // wrong number, right text
			{ part: 2, content: "Something unrelated entirely" }, // keeps nothing of any part
			{ part: 1, content: parts[0].content }, // unchanged
			{ part: 1, content: "x".repeat(2001) },
		],
	};
	t.mock.method(globalThis, "fetch", async (url, init) => {
		const body = JSON.parse(init.body);
		assert.equal(url, "https://openrouter.ai/api/v1/chat/completions");
		assert.deepEqual(body.models, ["z-ai/glm-5.3:free", "nvidia/nemotron-3.5-super-vl:free"]);
		assert.match(body.messages[1].content, /=== Part 2 ===\nArticle III/);
		return { ok: true, json: async () => ({ choices: [{ message: { content: `\`\`\`json\n${JSON.stringify(reply)}\n\`\`\`` } }] }) };
	});
	const out = await draftAmendment({ parts, post: "RC 031 - Shorten the trade deadline", apiKey: "k", model: "z-ai/glm-5.3:free, nvidia/nemotron-3.5-super-vl:free", baseUrl: "https://openrouter.ai/api/v1" });
	assert.deepEqual(out, { summary: "Deadline moves to Week 10.", edits: [{ id: "b", content: reply.edits[0].content }] });
});

test("a draft reopens from any message that holds it", () => {
	assert.deepEqual(readDraft(draftPost(bill, "Casey Cole", DEC_18, 29)), bill);
	const noWhy = { ...bill, why: "", change: "Line one.\n\nLine two." };
	assert.deepEqual(readDraft(draftPost(noWhy, "<@1>", DEC_18, 29)), noWhy);
	assert.deepEqual(readDraft(draftPost(bill, "x", DEC_18, 29).replace("RC 029", "RC ???")), bill, "DMs sent before numbering");
});

test("typo fixes apply where they match, survive a round trip through the DM, and respect the form", () => {
	const draft = { ...bill, change: "Waivers become blind FAAB bids with a $200 budjet. Ties go to teh worst record." };
	const [fixed, applied] = applyFixes(draft, [
		{ from: "$200 budjet", to: "$200 budget" },
		{ from: "teh worst", to: "the worst" },
		{ from: "not in the draft", to: "anything" },
		{ from: "Switch", to: "Switch" },
		null,
		{ from: "FAAB", to: 5 },
		{ from: "2027 season", to: "x".repeat(101) },
	]);
	assert.equal(fixed.change, "Waivers become blind FAAB bids with a $200 budget. Ties go to the worst record.", "$ in a fix stays literal");
	assert.equal(fixed.effective, bill.effective, "a fix can't push a field past its limit");
	assert.equal(applied.length, 2);
	const tricky = [...applied, { from: 'say "hi" \\ → there', to: "ok" }];
	assert.deepEqual(readFixes(fixList(tricky)), tricky);
	assert.equal(fixList(applied), '"$200 budjet" → "$200 budget"\n"teh worst" → "the worst"');
});

test("proofreading keeps only fixes that apply, and gives up fast", async (t) => {
	t.mock.method(globalThis, "fetch", async (url, init) => {
		assert.match(JSON.parse(init.body).messages[1].content, /^Title: Switch to FAAB\n\nThe rule: /);
		const fixes = [{ from: "blind FAAB", to: "blind-FAAB" }, { from: "nowhere", to: "here" }];
		return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ fixes }) } }] }) };
	});
	assert.deepEqual(await proofread({ values: bill, apiKey: "k", model: "m", baseUrl: "https://x" }), [{ from: "blind FAAB", to: "blind-FAAB" }]);
});

test("copy fills every placeholder", () => {
	for (const [kind, list] of Object.entries(lines)) {
		const vars = Object.fromEntries([...list.join(" ").matchAll(/\{(\w+)\}/g)].map(([, k]) => [k, "X"]));
		for (let n = 0; n < 20; n++) assert.doesNotMatch(say(kind, vars), /[{}]/, kind);
	}
});

test("every Constitution edit is logged, and a veto reverts only what's unchanged since", async () => {
	const { amend, readLog, revert } = await import("../src/constitution.mjs");
	const { mkdtemp, rm } = await import("node:fs/promises");
	const dir = await mkdtemp(`${(await import("node:os")).tmpdir()}/kp-`);
	const file = `${dir}/amendments.jsonl`;
	const message = (url, content) => ({ url, content, edit: async (p) => Object.assign(message.all[url], { content: p.content }) });
	message.all = { a: message("a", "- Bench - 14"), b: message("b", "Deadline: week 11") };
	await amend(message.all.a, "- Bench - 12", "RC 029 · Drop two bench spots (Passed)", 29, file);
	await amend(message.all.b, "Deadline: week 10", "RC 029 · Drop two bench spots (Passed)", 29, file);
	await amend(message.all.b, "Deadline: week 9", "RC 030 · Earlier deadline (Passed)", 30, file);
	assert.deepEqual((await readLog(file)).map((e) => [e.rc, e.url, e.before, e.after]), [
		[29, "a", "- Bench - 14", "- Bench - 12"],
		[29, "b", "Deadline: week 11", "Deadline: week 10"],
		[30, "b", "Deadline: week 10", "Deadline: week 9"],
	]);
	const changed = await revert(async (url) => message.all[url], 29, "RC 029 was vetoed", file);
	assert.equal(message.all.a.content, "- Bench - 14", "reverted");
	assert.equal(message.all.b.content, "Deadline: week 9", "a later rule's edit is left alone");
	assert.deepEqual(changed, ["b"]);
	assert.deepEqual(await revert(async (url) => message.all[url], 29, "again", file), ["b"], "reverting twice changes nothing more");
	assert.equal((await readLog(file)).length, 4, "the revert is logged too");
	await rm(dir, { recursive: true });
});

test("drafts and slow work survive a restart", async () => {
	const { jobs, storedMap } = await import("../src/store.mjs");
	const { mkdtemp, rm } = await import("node:fs/promises");
	const dir = await mkdtemp(`${(await import("node:os")).tmpdir()}/kp-`);
	const drafts = storedMap(`${dir}/drafts.json`);
	drafts.set("1", bill);
	drafts.save();
	assert.deepEqual(storedMap(`${dir}/drafts.json`).get("1"), bill);

	const file = `${dir}/jobs.json`;
	const dying = jobs(file, { typos: () => new Promise(() => {}) }, assert.fail); // the process dies mid-call
	dying.start("typos:9", "typos", { dm: ["c", "m"] });
	assert.equal(dying.start("typos:9", "typos", {}), undefined, "a job in flight isn't started twice");
	const ran = [];
	await jobs(file, { typos: async (args) => ran.push(args) }, assert.fail).resume(); // the next process
	assert.deepEqual(ran, [{ dm: ["c", "m"] }]);
	assert.equal(storedMap(file).size, 0, "finished jobs are removed");

	const failed = [];
	await jobs(file, { amend: async () => { throw new Error("LLM 429"); } }, (id) => failed.push(id)).start("amend:7", "amend", []);
	assert.deepEqual([failed, storedMap(file).size], [["amend:7"], 0], "a failed job is reported and removed, not retried forever");
	await rm(dir, { recursive: true });
});
