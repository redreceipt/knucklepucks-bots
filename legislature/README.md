# Knucklepucks Legislature

A bare-bones Discord bot for the league's rule-change process (Constitution, Article I, Section 2).

1. **`/proposal`** opens a form: Title, The rule, Why, and Takes effect. You see a preview of the exact #Votes post, numbered as the next RC, with **Send**, **Edit**, and **Scrap** buttons. Sending it DMs you a copy.
2. **Commish:** everyone with the Commish role gets a DM with **Approve**, **Discuss**, and **Send back**. Discuss opens a private thread in #Votes with the proposer and the commish. Send back DMs the proposer the note, typo and grammar fixes from a free LLM, and **Revise** / **Revise with fixes** buttons that reopen the draft.
3. **Discussion (24h):** the bot posts the next `RC 0NN` in #Votes, using the league's format and tagging @everyone. It also opens a **Discuss RC 0NN** thread. Nobody can vote yet.
4. **Voting (24h):** the bot adds 👍 and 👎 to the post and pings @everyone in the thread. Members click the existing reactions; #Votes stays read-only.
5. **Results:** the bot edits the post to `RC 0NN - Title - Passed/Rejected` and adds `Yes (n)`, `No (n)`, and `No Vote (n)` lists with first names. It clears the reactions, posts the result in the thread and locks it, then writes the line in The-History-Book. Passing takes 2/3 of the whole league (8 of 12). Not voting counts the same as a no; reacting both ways counts as neither.
6. **Veto:** when a vote passes, the commish's DM has a **Veto** button. A veto reopens the thread and runs a 24h override vote on the same post that needs 3/4 (9). The result is recorded as `Vetoed, Upheld` or `Vetoed, Overruled`.
7. **Constitution:** for passed rules (and overruled vetoes), a free LLM drafts the amendment and the bot applies it, then DMs the commish a one-line summary. Every edit is first logged in `amendments.jsonl` on the server (never committed), with the full text before and after. A veto reverts that rule's edits from the log, but won't overwrite a message that changed since. If drafting fails, the DM has a **Try again** button.

There's no database. State lives in the #Votes posts, and the bot checks them every minute, so restarts are safe. Before approval, a draft lives in the commish's DM, the proposer's copy, and `drafts.json` on the server. LLM work (Constitution drafts, typo checks) stays in `jobs.json` until it's done, so a restart finishes it. Neither file is committed.

## Setup

1. Go to <https://discord.com/developers/applications> and click **New Application**. On the **Bot** page, turn on **Server Members Intent** and **Message Content Intent**, then click **Reset Token**.
2. Invite the bot:
   `https://discord.com/oauth2/authorize?client_id=<APP_ID>&scope=bot+applications.commands&permissions=395137199168`
3. Copy `.env.example` to `.env` and fill it in.
4. Run `npm ci --omit=dev`, then install the service: `sudo cp legislature.service /etc/systemd/system/ && sudo systemctl enable --now legislature`. View logs with `journalctl -u legislature -f`.

To put a Constitution message back, run `node --env-file=.env src/restore.mjs` to list the log, then `node --env-file=.env src/restore.mjs <n>` to restore the text entry *n* replaced (the restore is logged too).

To change the voice, edit `src/copy.mjs`. The look lives in `brand/`: the avatar (a football-leather gavel over the server crest's crossed sticks) and the banner, as SVG sources and the PNGs that get uploaded. After changing them, run `node --env-file=.env src/brand.mjs`. Run the tests with `npm test`.
