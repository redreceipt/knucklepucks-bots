// The bot's voice. Edit freely; {name} placeholders are filled by say().

/** Embed color: the teal of the server crest, as in brand/. */
export const COLOR = 0x057462;

export const lines = {
	preview: ["**Here's how it'll look in #Votes.** Proofread it. Typos are forever.\n{process}"],
	submitted: [
		"📨 Sent to the commish. Core Value #6: no bitching while you wait.",
		"📨 On the commish's desk. Slap bets on the outcome are encouraged (Core Value #4).",
		"📨 Submitted. The commish will get to it. Probably.",
	],
	scrapped: ["🗑️ Scrapped. No take backs (Core Value #5), except this one.", "🗑️ Gone. Nobody will ever know."],
	receipt: ["📨 You sent **{title}** to the commish. Here's your copy. If they send it back, I'll DM you here; if they approve it, it goes up in #Votes."],
	commishDm: [
		"📬 New proposal from {proposer}. **Discuss** opens a private thread with them. **Approve** posts it in #Votes, starts the discussion thread, and opens voting {discussion} later.",
	],
	review: ["📝 {proposer}, {commish} wants to talk this one over before it goes to a vote. Only you and the commish can see this thread."],
	revised: ["📝 Here's the latest draft from {proposer}."],
	selfApproved: ["(Commish approving their own bill. Checks and balances are thriving.)"],
	notCommish: ["🚫 Nice try. Only the commish rules on proposals."],
	discussionStatus: ["💬 Discuss in the thread. Voting opens {opens}. Needs {needed} 👍 (2/3)."],
	debate: [
		"Discussion is open. Voting opens {opens}. Make your case, poke holes, steel man the no.",
		"Floor's open. Voting opens {opens}. Get your bitching in now; Core Value #6 applies once the votes are counted.",
	],
	votingStatus: ["🗳️ Voting is open until {closes}. React 👍 or 👎. Needs {needed} 👍 (2/3)."],
	votingOpen: [
		"@everyone voting is open on {rc}: react 👍 or 👎 on the post. {needed} 👍 makes it law; not voting is the same as a no. Closes {closes}. {link}",
		"@everyone {rc} is up for a vote. 👍 or 👎 on the post, {needed} 👍 to pass. Silence is a no. Closes {closes}. {link}",
	],
	passed: ["✅ {rc} passed {tally}. Hallelujah. Holy shit.", "✅ {rc} passed {tally}. The Constitution grows."],
	failed: ["❌ {rc} failed {tally}. Needed {need}. No bitching (Core Value #6).", "❌ {rc} failed {tally}. Needed {need}. Back to the lab."],
	todoPassed: ["📋 {rc} passed {tally}. Update Sleeper if it applies; I'll amend the Constitution. Vetoing it undoes my edits: {link}"],
	todoFailed: ["📋 {rc} failed {tally}. Nothing to update. {link}"],
	overrideStatus: ["🚫 Vetoed by the commish.\n🗳️ Override vote open until {closes}. React 👍 to overrule, 👎 to uphold. Needs {needed} 👍 (3/4)."],
	vetoNote: [
		"🚫 @everyone the commish vetoed {rc}:\n> {note}\nArticle I says 3/4 of the league can overrule a veto. React 👍 on the post to overrule, 👎 to uphold. Needs {needed} 👍. Closes {closes}. {link}",
	],
	overruled: ["✅ {rc}: veto overruled {tally}. It's law. The commish has been humbled."],
	upheld: ["🚫 {rc}: veto upheld {tally}. Needed {need}. The commish giveth and the commish taketh away."],
	todoOverruled: ["📋 {rc}'s veto was overruled {tally}. Update Sleeper if it applies; I'll amend the Constitution. {link}"],
	todoUpheld: ["📋 {rc}'s veto stands {tally}. Nothing to update. {link}"],
	sentback: ["↩️ The commish sent back **{title}**:\n> {note}\nHit **Revise** to fix it and send it again."],
	typos: ["✏️ I also spotted some typos. **Revise with fixes** fills them in for you."],
};

const pick = (list) => list[Math.floor(Math.random() * list.length)];

/** A random line of `kind`, with {placeholders} filled. */
export const say = (kind, vars = {}) => pick(lines[kind]).replace(/\{(\w+)\}/g, (_, key) => vars[key] ?? "");
