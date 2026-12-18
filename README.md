# Knucklepucks bots

The Discord bots for the Knucklepucks dynasty fantasy football league. Both run on one small VM as systemd services.

- **[`svp/`](svp)** is SVP, the league's analyst. Mention it with a question and it answers from Sleeper data, projections, and news. It runs on [pi-durable](https://www.npmjs.com/package/@earendil-works/pi-durable) with a free OpenRouter model.
- **[`legislature/`](legislature)** runs `/proposal`, the league's rule-change process: commish review, a 24h debate, a 24h 👍/👎 vote, a veto with a 3/4 override, the History Book, and Constitution amendments the bot applies itself, with every edit logged on the server so it can be put back. See its [README](legislature/README.md).

Neither bot has a database for league state. Secrets and runtime state (`.env`, `auth.json`, SVP's SQLite, the Legislature's `amendments.jsonl`, `drafts.json`, and `jobs.json`) stay on the VM and are ignored by git.

## Deploy

On the VM:

```sh
git clone https://github.com/redreceipt/knucklepucks-bots && cd knucklepucks-bots
for bot in svp legislature; do (cd $bot && cp .env.example .env && npm ci --omit=dev); done   # then fill in each .env
sudo cp svp/svp.service legislature/legislature.service /etc/systemd/system/
sudo systemctl enable --now svp legislature
```

To update: `git pull`, run `npm ci --omit=dev` in any bot whose dependencies changed, then `sudo systemctl restart svp legislature`.
