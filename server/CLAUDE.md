# server/ – bridge, MCP server, command line

| File | Job |
|---|---|
| `config.mjs` | token, `config.json`, lists `READ`/`WRITE`/`PROPOSE`, calling the bridge |
| `access.mjs` | import roots and client folders: blocked folders, checking paths, allow/revoke |
| `bridge.mjs` | checks every request, passes only what is allowed to the panel |
| `output.mjs` | output folder and package (copies only allowed media) |
| `mcp.mjs` | MCP tools – exactly the commands in `ALLOWED` – and the tool contract (`CONTRACT`, `contract.json`) |
| `ppro.mjs` | command line for the same bridge; folders, clients and token only here, not via bridge or MCP |
| `session.mjs` | operating session for real projects, Claude or Codex, no shell; the eval runner uses the same lockdown |
| `codex.mjs` | Codex: lockdown, attack test, attestation, quota |
| `acceptance.mjs` | example client without a language model, template for your own |
| `texts.mjs` | texts of `ppro.mjs` and `session.mjs`, English and German |

Token, configuration, socket and log: `~/.config/claude-premiere-bridge/` (folder `0700`). The log has JSON lines without the
token, rotates at 1 MB and throttles rejections at the panel port.

## Connections

- Socket: `Authorization: Bearer`. Panel: challenge-response, the token never goes over the wire. Other programs connect only by
  starting `mcp.mjs` themselves over stdio.
- The token is read per request, login and place in the queue: after `token-rotate` the old one counts nowhere, not even for
  waiting requests; a logged-in panel is dropped at once (4003). File missing or broken → everything rejected.
- Browsers are rejected (`Origin`, `Sec-Fetch-Site`, foreign `Host`, no `application/json`): 403 without reading the body.
- Strangers cannot bring the bridge down: an error ends only that request or connection. Panel port: no `Origin` except
  `file://`, at most 4 connections without login, 8 MB per message, nonsense before login disconnects at once.
- Commands reach the panel one after another, also after a timeout: the queue waits for Premiere's real answer. Deliberate
  exception: if the panel is disconnected (replaced, token rotated), its open commands end with NOT_READY and the queue moves on –
  what Premiere still does then, the bridge does not see.

## Commands and contract

- What MCP does not offer cannot be reached over HTTP. Only reading commands go into `READ`, everything else counts as writing.
- No command (MCP, HTTP, WebSocket) applies a sort plan; while one is open there is no new one.
- Tools, schemas and error codes are in `contract.json`; every change raises `CONTRACT` (semver), then `node mcp.mjs --contract`.
- Stay thin: no business logic of other systems in bridge, MCP or panel.
- `ppro.mjs` and `session.mjs` follow the system language (`LC_ALL`, `LC_MESSAGES`, `LANG`), every text in English and German.
  Tool descriptions, results and errors stay English, except the German button and plan names the model passes on to the user.

## Paths

- Import only from `importRoots` (absolute, after resolving links and `..`) and only media files, no XML or project files.
- Client folders (`clients`; the old key `kunden` is rejected) do not overlap. Projects are opened and created only inside them,
  path = client folder + name, never a path from the caller.
- If the active project lies in a client folder, only that folder counts for import. A client's media never go into other projects
  or packages, even if an import root contains the folder. Active project unknown → NOT_READY, never the import roots.
- `status` names only the client of the active project (GDPR, data minimisation).
- Output (render, XML, package) only in client projects, into a new folder `<client>/Output/<timestamp>/`, created by the bridge,
  never overwritten.
- Folders and clients are allowed only at a terminal with a typed “yes” or “ja”. A process of the user, including Claude's shell,
  can get around that check; the boundary is hard only through MCP and bridge. So review shell commands, do not allow them
  wholesale.
- Eval mode: import only from `evals/fixture/media`, in a client project only from its folder; clients only in
  `evals/work/clients/*` (resolved inside it).

## Codex

Only locked down (everything on by default switched off, fail-closed) and only with a passed attack test for exactly this
version, model, feature list and tool list (`EXPECTED` → `attack.json`). Every run is also checked from outside: folders, token,
bridge. Program and its own login: `~/.config/premiere-mcp-codex/` or `PPRO_CODEX_HOME` – never in the repo, never `~/.codex`.

## Commands

```bash
node ppro.mjs token           # token for the panel to the clipboard (30 s; terminal only)
node ppro.mjs token-rotate    # new token (terminal + "yes"): the old one stops working at once, the panel pairs again
node ppro.mjs roots           # import roots; allow/revoke <dir> only at a terminal with "yes"
node ppro.mjs clients         # client folders; client <name> <dir> / client-revoke <name> only at a terminal with "yes"
node session.mjs --codex      # operating session with Codex, prompt by prompt, only with a passed attack test
node codex.mjs --attack       # attack test against the simulation; passed = attestation
node codex.mjs --quota        # Codex quota and model; the runner stops when the state is unknown
node mcp.mjs --contract       # rewrite contract.json – only with a raised CONTRACT
node acceptance.mjs [--real]  # client without a language model: timeline with tracks, gap and markers, checked frame-accurately
```
