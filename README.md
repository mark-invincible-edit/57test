# Roblox Remote Admin Starter

A small remote-command console for a Roblox experience you own. The static website lives in `docs/` (GitHub Pages), the API lives in `cloudflare/` (Cloudflare Worker + SQLite-backed Durable Object), and the Roblox scripts live in `roblox/`.

This starter intentionally supports only three server-side commands:

- `announce <message>` — displays a banner to everyone in the matched server.
- `heal` — restores the selected player's health.
- `bring <username>` — moves the named player beside the selected player.

It does **not** evaluate arbitrary Luau or run `loadstring`.

## How the routing works

1. Every live Roblox server sends its `JobId`, `PlaceId`, and current player usernames/UserIds to the Worker every 5 seconds.
2. The Durable Object stores the live server registry and its recent players.
3. An admin enters a Roblox username and a command on the website.
4. The Worker finds the active server whose player list contains that username, then puts the command in that server's queue.
5. That server's next poll receives the command, runs the matching predefined handler, and reports the result.

A `JobId` is a server-instance identifier, not a network address. The Roblox server must poll the API; Cloudflare cannot directly open a connection to a Roblox server by JobId.

## Part A — Deploy the Cloudflare backend

### 1. Prerequisites

Install Node.js (LTS), create/sign in to a Cloudflare account, and open PowerShell or a terminal.

### 2. Configure the allowed website origin

Open `cloudflare/wrangler.jsonc` and replace:

```jsonc
"ALLOWED_ORIGIN": "https://YOUR_GITHUB_USERNAME.github.io"
```

with your GitHub Pages **origin**, for example:

```jsonc
"ALLOWED_ORIGIN": "https://myaccount.github.io"
```

Do not include the repository path or a trailing slash. If you use a custom domain, use its origin instead, e.g. `https://admin.example.com`.

### 3. Install and sign in to Wrangler

In a terminal, go into the `cloudflare` folder:

```powershell
cd path\to\roblox-remote-admin\cloudflare
npm install
npx wrangler login
```

### 4. Generate and save the server token

Run this command to generate a long random token:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Copy its output somewhere private. Then create the Cloudflare Worker secret:

```powershell
npx wrangler secret put SERVER_TOKEN
```

Paste the generated value when Wrangler asks. This is the credential used only by Roblox servers.

### 5. Create separate admin tokens

Generate a different random token for yourself and for each friend. Run the same Node command once per person. Do not reuse the server token.

Create one JSON object mapping an admin label to that person's token. Example format (replace the sample values):

```json
{"owner":"PASTE_OWNER_TOKEN_HERE","friend1":"PASTE_FRIEND1_TOKEN_HERE","friend2":"PASTE_FRIEND2_TOKEN_HERE"}
```

Then run:

```powershell
npx wrangler secret put ADMIN_TOKENS
```

Paste the full one-line JSON object. Give each friend only their own token. To revoke one friend, update the `ADMIN_TOKENS` secret without their entry. `wrangler secret put` publishes the updated secret; run `npx wrangler deploy` afterward if Wrangler does not automatically create a new deployment. Anyone with a token can use the commands, so only share it with people you trust.

### 6. Deploy the Worker

```powershell
npx wrangler deploy
```

Wrangler will print a URL similar to:

```text
https://roblox-remote-admin.YOUR-SUBDOMAIN.workers.dev
```

Keep that URL. The first deployment provisions the SQLite-backed Durable Object namespace used for the server registry and command queue.

### 6. Add the Worker secrets

Now that the Worker exists, create its two secrets:

```powershell
npx wrangler secret put SERVER_TOKEN
```

Paste the server token you generated when Wrangler asks. Then run:

```powershell
npx wrangler secret put ADMIN_TOKENS
```

Paste the full one-line admin JSON object. Give each friend only their own token. To revoke one friend, update the `ADMIN_TOKENS` secret without their entry. `wrangler secret put` publishes the updated secret; run `npx wrangler deploy` afterward if Wrangler does not automatically create a new deployment.


You can test the health endpoint in a browser:

```text
https://YOUR-WORKER-URL.workers.dev/api/health
```

It should return JSON containing `"ok":true`.

## Part B — Publish the website on GitHub Pages

1. Create a GitHub repository for the project.
2. Upload the project contents while keeping the `docs/` folder at the repository root.
3. Open `docs/config.js` and replace the example URL with your real Worker URL, without a trailing slash:

   ```js
   window.REMOTE_ADMIN_API = "https://roblox-remote-admin.YOUR-SUBDOMAIN.workers.dev";
   ```

4. Commit and push the change.
5. In the repository, open **Settings → Pages**.
6. Choose **Deploy from a branch**, select your default branch (usually `main`), and choose the `/docs` folder. Save.
7. Wait for GitHub Pages to publish the page, then open the Pages URL.

The website code is public by design. It contains no admin tokens or server credentials. Each admin enters their token into the page; the page keeps it only in that browser tab's `sessionStorage`.

## Part C — Connect your Roblox experience

### 1. Enable HTTP requests

In Roblox Studio, open **File → Experience Settings → Security** and enable **Allow HTTP Requests**.

### 2. Add the server secret

In the Creator Dashboard for your experience, open **Secrets**, create a secret with this exact name:

```text
REMOTE_ADMIN_SERVER_TOKEN
```

Set its value to the exact same value you used for Cloudflare's `SERVER_TOKEN` secret. Restrict its allowed domain to your Worker hostname only, for example:

```text
roblox-remote-admin.YOUR-SUBDOMAIN.workers.dev
```

Do not put the token in a Luau script. The server script reads it using `HttpService:GetSecret()`.

For Studio local testing, create the matching entry under **Experience Settings → Security → Local Secrets** as well. Roblox's live Secrets Store is not available to ordinary local playtests; use a published live server to verify the production setup.

### 3. Add the server script

1. Open `roblox/RemoteAdminServer.server.lua`.
2. Replace `API_BASE` with your Cloudflare Worker URL (no trailing slash).
3. Copy the script into a normal **Script** under `ServerScriptService`.

### 4. Add the announcement LocalScript

Copy `roblox/RemoteAdminAnnouncements.client.lua` into a **LocalScript** under `StarterPlayer → StarterPlayerScripts`.

### 5. Publish and test

Publish the experience, join it with at least two accounts, and open your GitHub Pages console. Enter one player's exact Roblox username, connect with an admin token, then try:

```text
announce hello from the admin console
heal
bring AnotherPlayerUsername
```

`heal` targets the player whose username you entered in the website's Player username field. `bring` moves the username in the command to that selected player. `announce` displays to everyone in that server.

## Important behavior and limitations

- The website finds a server only after its Roblox script has checked in. A just-joined player may take up to one polling interval (about 5 seconds) to appear.
- A server is treated as offline after 25 seconds without a heartbeat.
- Queued commands expire after 60 seconds if the target server does not retrieve them.
- Each admin token is limited to 10 submitted commands per minute.
- When a server retrieves a command, the queue marks it delivered before the Roblox script executes it. This avoids repeated execution if a later poll happens, but a server crash at that exact moment can leave the command stuck as delivered. Resubmit it after checking the server.
- The starter has no in-game permission checks for which player may be affected beyond the admin website token and the three allowlisted handlers. Do not add destructive commands without adding appropriate server-side permission checks and logging.
- Use a private, high-entropy token per friend. Anyone who obtains an admin token can run the enabled commands.
- `JobId` is not a public remote-execution endpoint. The Roblox server initiates all communication with Cloudflare.

## Troubleshooting

**Website says origin not allowed:** Make sure `ALLOWED_ORIGIN` in `wrangler.jsonc` exactly matches the scheme + host shown in your GitHub Pages address. Do not include `/repository-name`.

**Website says invalid admin token:** Check the `ADMIN_TOKENS` JSON formatting and make sure you pasted the right friend's token. Update the Worker secret if you changed it.

**No active servers appear:** Check that HTTP requests are enabled, the server script is in `ServerScriptService`, the experience is published, the server secret name/value/domain are correct, and `API_BASE` points to the deployed Worker.

**The server reports that a username was not found:** Wait a few seconds, confirm the Roblox username spelling (not display name), and make sure the player is still in that server.

**Announcement does not display:** Confirm the LocalScript is in `StarterPlayerScripts` and that it is a LocalScript, not a Script.

## Files

- `docs/` — GitHub Pages site.
- `cloudflare/src/index.js` — API and Durable Object implementation.
- `cloudflare/wrangler.jsonc` — Cloudflare deployment configuration.
- `roblox/RemoteAdminServer.server.lua` — server listener and approved command handlers.
- `roblox/RemoteAdminAnnouncements.client.lua` — client-side announcement banner.
