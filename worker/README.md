# Free coach relay (Cloudflare Worker)

Lets visitors without their own Anthropic key get a few Claude coach reviews a day.

- The site sends the **engine facts** of one game (or pattern statistics). The relay checks and trims every
  field, builds the prompt itself with the site's own prompt code (`web/js/coach.js`), and calls Claude.
  It never forwards free text, so it can't be used as a general-purpose Claude.
- Limits: `PER_IP_PER_DAY` reviews per visitor (default 3) and `PER_DAY` for everyone (default 100), set in
  `wrangler.toml`. Only successful reviews count. Visitors are counted by a one-way hash of IP address and
  date, stored in Workers KV for two days.
- Only the site's own address may call it (`ALLOWED_ORIGINS`).
- Backstop: use an Anthropic key from a Console workspace with a low monthly spend limit (e.g. $5).

## Set up (once, about 5 minutes)

Run these in Terminal from the project folder. You need Node.js and a free Cloudflare account.

```bash
cd worker
npx wrangler@4 login                              # opens the browser to sign in to Cloudflare
npx wrangler@4 kv namespace create USAGE          # prints an id; copy it
```

Add these lines to the end of `worker/wrangler.toml`, with the id from the step above:

```toml
[[kv_namespaces]]
binding = "USAGE"
id = "PASTE-THE-ID-HERE"
```

Then store the key (it's typed into Terminal and kept by Cloudflare; it never goes in a file) and deploy:

```bash
npx wrangler@4 secret put ANTHROPIC_API_KEY       # paste the key from your capped Console workspace
npx wrangler@4 deploy                             # prints the relay's address, e.g. https://chess-coach-relay.<you>.workers.dev
```

Finally, put that address in `web/js/config.js` as `RELAY_URL` and push. The site shows "Free: 3 coach reviews
left today" from then on.

## Change limits or the model

Edit `PER_IP_PER_DAY`, `PER_DAY` or `MODEL` in `wrangler.toml`, then `npx wrangler@4 deploy`.

## Tests

`npm test` (no network or Cloudflare account needed: Anthropic and KV are replaced by fakes).
