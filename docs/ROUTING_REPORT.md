# Routing report

Every flow Burrow makes, what was measured, and what was not. Raw files are in [`evidence/`](evidence/).

## Flows

| Flow | Route | Who learns what |
|---|---|---|
| Caller asks the agent | inside the mixnet, end to end | The agent gets the question and a random tag. No exit is involved. |
| Agent answers | inside the mixnet, with the caller's single use reply blocks | The agent cannot read where they lead. |
| Agent's requests to BSC, BSC testnet, opBNB | mixnet, through an exit | The RPC node sees the exit's IP. TLS runs from the agent to the node, so the exit sees the host name and not the question. |
| DNS for those hosts | mixnet, DNS over HTTPS inside the tunnel (done by Nym's client) | A public resolver sees the exit's IP. |
| Looking up `bsc:<id>` in the ERC-8004 registry | mixnet, through an exit | Same as other RPC. |
| Publishing a card (`scripts/publish-testnet.mjs`) | mixnet, through an exit | The transaction itself is public. |
| Nym API, `validator.nymtech.net` | **clearnet** | Needed to find gateways before any tunnel exists. It sees the IP and that Nym is used. |
| WebSocket to an entry gateway | **clearnet** | The first hop of the mixnet. The gateway sees the IP, not the other side. |
| DNS for the Nym API and gateway names | **clearnet** | Your resolver sees that Nym is used. |
| Forwarding to your MCP server (`--mcp`) | loopback | Does not leave the machine. |
| Web demo: loading the page | **clearnet** | The web host sees the IP. |
| Web demo: **Compare IP addresses**, one request to `api.ipify.org` | **clearnet**, only when pressed | It is the direct half of the comparison. |
| `measure.mjs` baseline, `simulate-register.mjs` | **clearnet** | Developer checks. The agent and the caller do not make them. |

Nothing falls back to clearnet when the mixnet fails. The call fails.

## Preventing an accidental bypass

- **Node.** [`src/guard.mjs`](../src/guard.mjs) is armed first. It allows the Nym API and the host and port of each entry gateway the API lists. `npm test` checks that a direct IP connection, `fetch` to a BNB node, a gateway host on another port, another loopback port, a Unix socket, a listening port and a child process are all refused. During development it also stopped a request that a proxy variable had redirected to a local proxy; Burrow now drops those variables.
- **Browser.** The page's Content-Security-Policy does not list any BNB Chain host. It has to allow `wss:` in general because gateways are chosen at run time, so a deliberately written WebSocket to elsewhere would get out.
- **Limits.** The connection counts below come from Node's own socket events for the main thread, not from a packet capture.

## Measurements

One round asks the agent five things in turn. Agent and caller are separate processes, each with its own Nym identity. "Direct" does the same work without the mixnet. "Burrow" is the whole trip: caller, mixnet, agent, exit, BNB Chain and back. A call is given up after 180 s. A question the agent answers without going outside is the first row.

<!-- measured:start -->
Runs: 2. Calls through Burrow: 17 answered of 20.

| What the agent was asked | Direct, median | Burrow, median | Burrow, 95th percentile | Burrow, answered |
|---|---|---|---|---|
| wallet_status on BSC | 0.2 s | 5.1 s | 82.3 s | 4 of 4 |
| tx_status on BSC testnet | 0.2 s | 5.7 s | 18.2 s | 3 of 4 |
| find_agent on BSC (ERC-8004) | 0.2 s | 10.2 s | 10.5 s | 3 of 4 |
| exit_ip (api.ipify.org) | 0.3 s | 4.3 s | 12.7 s | 3 of 4 |
| agent ping (never leaves the mixnet) | - | 3.3 s | 5.6 s | 4 of 4 |

| Raw file | Agent up after | Caller joined after | Agent process: TCP connections opened | Agent: clearnet attempts refused | Agent: listening sockets | Caller process, after the direct baseline |
|---|---|---|---|---|---|---|
| live-local-1.json | 5.8 s | 5.4 s | Nym API (4), Nym entry gateway (6) | 0 | 0 | Nym API (3), Nym entry gateway (2) |
| live-local-2.json | 6.3 s | 5.2 s | Nym API (92), Nym entry gateway (35), never connected (1) | 0 | 0 | Nym API (6), Nym entry gateway (2) |

Web page, two separate browser profiles, two questions each. "What do you know about me" stays inside the mixnet: 6 answered of 6 visits. A BSC wallet read through an exit: 4 of 6.

| Raw file | Agent tab up after | First answer after, with joining the mixnet | Wallet answer after | Wallet read | Caller's Nym address found in what the agent received |
|---|---|---|---|---|---|
| web-local-1.json | 8.2 s | 11.5 s | 141.5 s | no answer | no |
| web-local-1.json | 7.9 s | 9.1 s | 14.8 s | answered | no |
| web-local-2.json | 8.4 s | 12.1 s | 17.9 s | answered | no |
| web-local-2.json | 10.0 s | 13.7 s | 17.1 s | answered | no |
| web-local-2.json | 9.0 s | 12.1 s | 43.0 s | answered | no |
| web-local-2.json | 8.0 s | 13.4 s | 133.0 s | no answer | no |
<!-- measured:end -->

How to read it:

- **Only one machine so far.** All of this is from one busy laptop with a commercial VPN and a load average of 30 to 45, where long-running background jobs are given low priority by a local script. That may slow the mixnet client; we did not separate it from the network. The `live` workflow for clean machines is in the repository and has not been run yet.
- The two runs are very different: `live-local-1` answered everything, and `live-local-2`, 16 minutes later, met one exit after another that did not work and was stopped after its first saved round. Between them the way of opening exits changed from two at a time with a 40 s limit to the one described in the README. `web-local-1` is from before that change and `web-local-2` from after it.
- One more run, started at 19:20 with the first version, was stopped after three questions because no exit worked for five minutes ([log](evidence/stopped-run-1920.txt)). Several shorter runs before the guard and exit handling took their present form were development runs and are not counted; they too had stretches with no working exit.
- In both runs the question that stays inside the mixnet was answered, also while no exit worked.

Recompute the tables with `node scripts/report.mjs --write`. Measure again with `node scripts/measure.mjs 5 docs/evidence/live-<name>.json`, or start the `live` workflow on GitHub, which uses clean machines and prints unmasked IP addresses because they belong to the runner.

## Source IP

`exit_ip` asks `api.ipify.org` through the agent. In `live-local-1` the service saw 89.58.x.x through the agent and a different address directly. The direct one is withheld because it belongs to a home connection. The page's **Compare IP addresses** button shows yours, and the `live` workflow prints both for a GitHub runner.

## Ordinary MCP client and server

[`scripts/mcp-check.mjs`](../scripts/mcp-check.mjs), 2026-12-24 19:42 UTC. The client and server are the official SDK's. Seconds are counted from the start of the run ([raw](evidence/mcp-check-2026-12-24.json)).

| Seconds | Step | Result |
|---|---|---|
| 8 | agent address | `nym:7wBiLkGbLUc9maWg8EEbtRX3brBCzLRyoZmoqteWXHei.BTEbNt51jdw...` |
| 19 | client connected to | `{"name": "plain-server", "version": "1.0.0"}` |
| 28 | tools | `["whoami"]` |
| 36 | whoami | `{"connectionFrom": "127.0.0.1", "headers": ["accept", "accep...` |
| 36 | agent killed | `true` |
| 42 | restarted with the same address | `true` |
| 49 | same client session still answered | `true` |

## ERC-8004

`node scripts/simulate-register.mjs` asked a public BSC testnet node to simulate `register` on the real registry and to read the card back in the same block. It would succeed with 569,239 gas, and the address read back was the one put in ([raw](evidence/register-simulation.json)). Nothing was signed or sent.
