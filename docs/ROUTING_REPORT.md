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
- **From outside.** `scripts/syscall-check.mjs` runs the agent under `strace` on Linux and compares every address it asked the operating system to reach, native code included, with the Nym API and the gateways that API lists. It is a step of the `live` workflow; its parser is tested offline. In the one run so far, 26 December 2026 ([raw](evidence/syscalls-ci-1.json)), the agent answered `who_am_i`, `wallet_status` and `exit_ip`; `strace` saw the Nym API (9), Nym entry gateways (10), name lookups (21, the names were not inspected), port 0 connects that send nothing (8), and nothing else.
- **Limits.** The connection counts below come from Node's own socket events for the main thread, not from a packet capture.

## Measurements

One round asks the agent five things in turn. Agent and caller are separate processes, each with its own Nym identity. "Direct" does the same work without the mixnet. "Burrow" is the whole trip: caller, mixnet, agent, exit, BNB Chain and back. A call is given up after 180 s. A question the agent answers without going outside is the first row.

<!-- measured:start -->
### One busy laptop behind a VPN

Runs: 7. Calls through Burrow: 111 answered of 120.

| What the agent was asked | Direct, median | Burrow, median | Burrow, slowest answer | Burrow, answered |
|---|---|---|---|---|
| wallet_status on BSC | 0.2 s | 5.1 s | 82.3 s | 21 of 24 |
| tx_status on BSC testnet | 0.2 s | 4.6 s | 167.1 s | 22 of 24 |
| find_agent on BSC (ERC-8004) | 0.2 s | 8.9 s | 107.1 s | 22 of 24 |
| exit_ip (api.ipify.org) | 0.2 s | 4.8 s | 35.4 s | 22 of 24 |
| agent ping (never leaves the mixnet) | - | 2.3 s | 8.5 s | 24 of 24 |

| Raw file | Agent up after | Caller joined after | Agent process: TCP connections opened | Agent: clearnet attempts refused | Agent: listening sockets | Caller process, after the direct baseline |
|---|---|---|---|---|---|---|
| live-local-1.json | 5.8 s | 5.4 s | Nym API (4), Nym entry gateway (6) | 0 | 0 | Nym API (3), Nym entry gateway (2) |
| live-local-2.json | 6.3 s | 5.2 s | Nym API (92), Nym entry gateway (35), never connected (1) | 0 | 0 | Nym API (6), Nym entry gateway (2) |
| live-local-3.json | 6.0 s | 8.0 s | Nym API (4), Nym entry gateway (7) | 0 | 0 | Nym API (3), Nym entry gateway (3) |
| live-local-4.json | 6.2 s | 5.3 s | Nym API (3), Nym entry gateway (6) | 0 | 0 | Nym API (3), Nym entry gateway (2) |
| live-local-5.json | 8.1 s | 5.6 s | Nym API (15), Nym entry gateway (11) | 0 | 0 | Nym API (12), Nym entry gateway (2) |
| live-local-6.json | 10.8 s | 5.4 s | Nym API (23), Nym entry gateway (11) | 0 | 0 | Nym API (6), Nym entry gateway (2) |
| live-local-7.json | 6.8 s | 5.2 s | Nym API (12), Nym entry gateway (8) | 0 | 0 | Nym API (3), Nym entry gateway (2) |

Web page, two separate browser profiles, one after the other. The first question, which stays inside the mixnet: 57 answered of 63 visits. A BSC wallet read through an exit: 37 of 63. Runs 13 and later also ask for the tool that is not open: refused by the agent in 27 of 28.

| Raw file | Agent tab up after | First answer after, with joining the mixnet | Wallet answer after | Wallet read | Caller's Nym address found in what the agent received |
|---|---|---|---|---|---|
| web-local-1.json | 8.2 s | 11.5 s | 141.5 s | no answer | no |
| web-local-1.json | 7.9 s | 9.1 s | 14.8 s | answered | no |
| web-local-10.json | 9.8 s | 14.2 s | 179.7 s | no answer | no |
| web-local-10.json | 12.8 s | 35.4 s | 170.9 s | no answer | no |
| web-local-11.json | 13.9 s | 92.9 s | 175.0 s | no answer | no |
| web-local-12.json | 20.7 s | 82.4 s | 169.9 s | no answer | no |
| web-local-13.json | 9.0 s | 14.6 s | 200.0 s | no answer | no |
| web-local-13.json | 16.8 s | 376.6 s | 181.2 s | no answer | no |
| web-local-14.json | 18.7 s | 62.8 s | 183.0 s | no answer | no |
| web-local-14.json | 8.6 s | 15.9 s | 189.5 s | no answer | no |
| web-local-14.json | 8.6 s | 13.8 s | 181.3 s | no answer | no |
| web-local-15.json | 9.9 s | 82.1 s | 65.7 s | answered | no |
| web-local-15.json | 7.2 s | 12.8 s | 32.7 s | answered | no |
| web-local-15.json | 8.2 s | 17.0 s | 113.2 s | answered | no |
| web-local-16.json | 21.5 s | 150.7 s | 179.2 s | no answer | no |
| web-local-17.json | 10.9 s | 12.4 s | 26.3 s | answered | no |
| web-local-17.json | 10.3 s | 17.2 s | 57.9 s | answered | no |
| web-local-17.json | 10.0 s | 12.7 s | 21.7 s | answered | no |
| web-local-17.json | 20.8 s | 13.3 s | 19.9 s | answered | no |
| web-local-17.json | 12.7 s | 15.1 s | 21.4 s | answered | no |
| web-local-17.json | 10.0 s | 13.6 s | 43.8 s | answered | no |
| web-local-17.json | 10.6 s | 12.7 s | 24.5 s | answered | no |
| web-local-17.json | 10.6 s | 15.4 s | 22.3 s | answered | no |
| web-local-18.json | 10.6 s | 10.9 s | 18.7 s | answered | no |
| web-local-18.json | 10.0 s | 15.4 s | 26.0 s | answered | no |
| web-local-18.json | 9.9 s | 13.0 s | 18.4 s | answered | no |
| web-local-18.json | 10.3 s | 14.5 s | 21.4 s | answered | no |
| web-local-19.json | 10.0 s | 13.0 s | 19.3 s | answered | no |
| web-local-19.json | 10.3 s | 11.8 s | 19.9 s | answered | no |
| web-local-19.json | 10.9 s | 15.7 s | 21.4 s | answered | no |
| web-local-19.json | 10.0 s | 30.5 s | 20.2 s | answered | no |
| web-local-2.json | 8.4 s | 12.1 s | 17.9 s | answered | no |
| web-local-2.json | 10.0 s | 13.7 s | 17.1 s | answered | no |
| web-local-2.json | 9.0 s | 12.1 s | 43.0 s | answered | no |
| web-local-2.json | 8.0 s | 13.4 s | 133.0 s | no answer | no |
| web-local-20.json | 10.0 s | 14.5 s | 16.0 s | answered | no |
| web-local-20.json | 8.8 s | 14.5 s | 16.0 s | answered | no |
| web-local-20.json | 10.6 s | 15.1 s | 17.5 s | answered | no |
| web-local-3.json | 8.8 s | 13.9 s | 7.0 s | answered | no |
| web-local-3.json | 10.3 s | 97.6 s | 152.4 s | answered | no |
| web-local-4.json | 8.8 s | 13.0 s | 18.9 s | answered | no |
| web-local-4.json | 8.5 s | 9.7 s | 20.6 s | answered | no |
| web-local-4.json | 9.1 s | 13.1 s | 6.4 s | answered | no |
| web-local-4.json | 7.1 s | 11.4 s | 18.3 s | answered | no |
| web-local-4.json | 8.5 s | 13.1 s | 17.2 s | answered | no |
| web-local-5.json | 8.3 s | 12.7 s | 10.7 s | answered | no |
| web-local-5.json | 9.6 s | 13.4 s | 10.6 s | answered | no |
| web-local-5.json | 8.6 s | 13.3 s | 15.7 s | answered | no |
| web-local-5.json | 8.5 s | 12.5 s | 14.5 s | answered | no |
| web-local-6.json | 7.6 s | 11.8 s | 168.6 s | no answer | no |
| web-local-6.json | 8.8 s | 12.4 s | 168.2 s | no answer | no |
| web-local-7.json | 7.2 s | 13.4 s | 167.4 s | no answer | no |
| web-local-7.json | 6.6 s | 9.4 s | 167.7 s | no answer | no |
| web-local-7.json | 8.2 s | 11.2 s | 170.6 s | no answer | no |
| web-local-8.json | 1.8 s | - | - | agent did not start | - |
| web-local-8.json | 1.8 s | - | - | agent did not start | - |
| web-local-8.json | 1.9 s | - | - | agent did not start | - |
| web-local-8.json | 2.1 s | - | - | agent did not start | - |
| web-local-8.json | 2.1 s | - | - | agent did not start | - |
| web-local-9.json | 20.7 s | 16.4 s | 168.2 s | no answer | no |
| web-local-9.json | 13.8 s | 20.3 s | 168.6 s | no answer | no |
| web-local-9.json | 10.9 s | 19.3 s | 167.5 s | no answer | no |
| web-local-9.json | 9.3 s | 12.7 s | 167.9 s | no answer | no |

### Four GitHub-hosted runners (the `live` workflow)

Runs: 4. Calls through Burrow: 100 answered of 100.

| What the agent was asked | Direct, median | Burrow, median | Burrow, slowest answer | Burrow, answered |
|---|---|---|---|---|
| wallet_status on BSC | 0.1 s | 2.6 s | 12.3 s | 20 of 20 |
| tx_status on BSC testnet | 0.1 s | 2.3 s | 16.4 s | 20 of 20 |
| find_agent on BSC (ERC-8004) | 0.1 s | 3.7 s | 16.0 s | 20 of 20 |
| exit_ip (api.ipify.org) | 0.1 s | 1.6 s | 20.6 s | 20 of 20 |
| agent ping (never leaves the mixnet) | - | 1.0 s | 6.9 s | 20 of 20 |

| Raw file | Agent up after | Caller joined after | Agent process: TCP connections opened | Agent: clearnet attempts refused | Agent: listening sockets | Caller process, after the direct baseline |
|---|---|---|---|---|---|---|
| live-ci-1.json | 8.4 s | 6.2 s | Nym API (6), Nym entry gateway (6) | 0 | 0 | Nym API (3), Nym entry gateway (2) |
| live-ci-2.json | 5.7 s | 5.6 s | Nym API (3), Nym entry gateway (6) | 0 | 0 | Nym API (3), Nym entry gateway (2) |
| live-ci-3.json | 7.2 s | 7.2 s | Nym API (4), Nym entry gateway (6) | 0 | 0 | Nym API (3), Nym entry gateway (2) |
| live-ci-4.json | 7.4 s | 6.5 s | Nym API (4), Nym entry gateway (6) | 0 | 0 | Nym API (3), Nym entry gateway (2) |

Web page, two separate browser profiles, one after the other. The first question, which stays inside the mixnet: 12 answered of 12 visits. A BSC wallet read through an exit: 12 of 12. All of these visits also ask for the tool that is not open: refused by the agent in 12 of 12.

| Raw file | Agent tab up after | First answer after, with joining the mixnet | Wallet answer after | Wallet read | Caller's Nym address found in what the agent received |
|---|---|---|---|---|---|
| web-ci-1.json | 7.0 s | 9.4 s | 14.2 s | answered | no |
| web-ci-1.json | 7.6 s | 10.0 s | 12.7 s | answered | no |
| web-ci-1.json | 7.5 s | 10.6 s | 17.8 s | answered | no |
| web-ci-2.json | 6.4 s | 8.2 s | 10.3 s | answered | no |
| web-ci-2.json | 5.4 s | 7.3 s | 13.0 s | answered | no |
| web-ci-2.json | 5.8 s | 9.4 s | 14.8 s | answered | no |
| web-ci-3.json | 7.9 s | 12.4 s | 16.6 s | answered | no |
| web-ci-3.json | 10.0 s | 10.6 s | 12.7 s | answered | no |
| web-ci-3.json | 7.9 s | 7.9 s | 23.2 s | answered | no |
| web-ci-4.json | 6.6 s | 8.8 s | 15.1 s | answered | no |
| web-ci-4.json | 6.6 s | 8.5 s | 12.1 s | answered | no |
| web-ci-4.json | 6.9 s | 8.2 s | 11.2 s | answered | no |
<!-- measured:end -->

How to read it:

- **The laptop.** Everything under the first heading is from one busy laptop with a commercial VPN and a load average of 30 to 45, where long-running background jobs are given low priority by a local script. That may slow the mixnet client; we did not separate it from the network. 
- **The GitHub runners.** The second heading is [one run of the `live` workflow](https://github.com/chenyiheng162-byte/burrow-bnb/actions/runs/51874662464) on 26 December 2026 UTC: four Linux runners, load average about 1, each with 5 command line rounds and 3 web page visits. All 100 calls through Burrow and all 12 visits were answered. These are data centre machines and one short window of time; they do not show that the slow hours seen on the laptop cannot happen there. No exit was replaced during the command line runs. The bullets below are about the laptop runs.
- The runs are very different: `live-local-1` answered everything, and `live-local-2`, 16 minutes later, met one exit after another that did not work and was stopped after its first saved round. Between them the way of opening exits changed from two at a time with a 40 s limit to the one described in the README. `web-local-1` is from before that change and `web-local-2` from after it.
- `live-local-3`, `web-local-3` and later are from after a second fix. Until then a question gave up after three tries of 45 s, and waiting for a new exit used up those tries. Now it goes on for up to 165 s in all. In `web-local-3` one wallet answer arrived after 152 s that would have been an error before. These runs also met better exits, so the numbers do not show how much the fix is worth.
- That same visit needed 98 s for its first answer, which uses no exit. The caller had sent its question four times. We do not know which hop was slow.
- One more run, started at 19:20 with the first version, was stopped after three questions because no exit worked for five minutes ([log](evidence/stopped-run-1920.txt)). Several shorter runs before the guard and exit handling took their present form were development runs and are not counted; they too had stretches with no working exit.
- `live-local-4` and `web-local-5` ran with the exit handling that also tries out an idle exit every 90 s.
- **The evening when exits did not work.** `web-local-6` to `web-local-9` were made on 25 December between 01:41 and 02:25 UTC, with a load average of 35 to 63. The agent came up in 9 of 14 visits and answered the first question in all 9, but not one wallet was read. In the 5 visits of `web-local-8` the agent could not start; minutes later two endpoints of the Nym API answered 502. A test outside Burrow, with Nym's tunnel client alone, opened four exits; within the 170 s it was given, none reached any of the four hosts it was to ask (three BSC nodes and `api.ipify.org`). We do not know whether the exits, the way to them or this laptop was the cause.
- Two of those visits showed a mistake of ours: an exit had just worked, one slow answer made Burrow drop it, and nothing better turned up. Burrow now goes on asking the old exit until a new one works. In `live-local-6` this helped: from 03:13 to 03:16 UTC the old exit answered 15 questions in a row while its replacement did not open.
- **A process that stays stuck.** In `live-local-5` (25 December, 02:35 UTC) the agent opened one exit after another for 16 minutes and none worked. In the middle of that, between 02:42 and 02:47, new processes on the same machine, using Nym's client alone, tried 24 exits and 19 of them brought back an answer from BNB Chain (a side check, no raw file kept). The agent then reached its old limit of 30 copies of the client, started again with the same address, and had a working exit 78 s later. We do not know what goes wrong inside the old process. Burrow now starts a fresh one after five failures instead of 30, if somebody is asking.
- `live-local-6` is the first run with that change. It also showed a mistake in it: once the agent started again although its old exit had recovered. `live-local-7`, 25 of 25, is with that corrected. A pause between failed exit attempts was added to the code after that run, so no command line run has the code exactly as published. No exit failed in that run, so it does not show the restart at work; `live-local-6` does, with one question lost on the way.
- For runs 5 and 6 the agent's connection counts are those of its last process only.
- **Why the page did worse than the command line.** `web-local-10` to `web-local-12` (03:33 to 03:55 UTC) read no wallet in 4 visits, and up to 93 s passed before the first answer, right after the command line had answered 25 of 25. In `web-local-10` Nym's API refused some clients within two seconds, and the page used up five attempts in four seconds; attempts are now spread out. That was not enough: `web-local-13` to `web-local-16` read 3 wallets in 9 visits. Three causes came out ([measurements](evidence/web-page-diagnosis.txt)):
  - Our check starts Chrome with an empty profile, and Chrome then downloads its own components, more than 40 MB in the visit we looked at. Frames from the Nym gateways waited behind that. The check now switches these downloads off, so its later numbers are not comparable with the earlier ones.
  - Some entry gateways accept the connection and take almost no data. The page and the command line now drop one that leaves more than 100 KB waiting after 3 s. That adds 3 s to joining a new address. An agent that comes back keeps its gateway, because the address contains it. No `live-local` run has this check yet.
  - A local script puts busy processes on background priority, and one tunnel client keeps more than half a processor core busy. The page now opens its way out to BNB Chain with the first question that needs it.
- `web-local-17` and `web-local-18` are with all three, at a load average of 9 to 16: 12 of 12 visits answered the open question, refused the closed one and read a wallet. We did not measure how much each change is worth on its own. `web-local-19` and `web-local-20` repeat this at a load average of 12 to 28: 7 of 7. `web-local-20` is from after a change to a warning on the page that does not touch the network code. The visit filmed for the video is not counted: its wallet read took 94 s. `web-local-16` was meant to have four visits; it was cut short during the second.
- In every visit but one in which the agent was up, the question that stays inside the mixnet was answered, also while no exit worked. The exception is the second visit of `web-local-13`.

### An agent tab in the background

Whoever opens the caller page in a new tab puts the agent's tab in the background, where Chrome slows timers, and Nym's client paces its packets with timers. One visit per version, with the caller asking after more than six minutes ([log](evidence/background-tab.txt)):

| Version | "What do you know about me" | Wallet |
|---|---|---|
| the browser's own timers | 109 s, then three times no answer in 180 s | no answer in 180 s |
| timers moved into a worker | 4.0, 2.2, 1.9, 1.8 s | failed, no working exit in time |
| and an idle exit tried out every 90 s | 5.9, 2.5, 1.8, 1.5 s | 5.0 s |

Recompute the tables with `node scripts/report.mjs --write`. Measure again with `node scripts/measure.mjs 5 docs/evidence/live-<name>.json`, or start the `live` workflow on GitHub, which uses clean machines and prints unmasked IP addresses because they belong to the runner.

## Source IP

`exit_ip` asks `api.ipify.org` through the agent. In `live-local-1` the service saw 89.58.x.x through the agent and a different address directly. The direct one is withheld because it belongs to a home connection. The page's **Compare IP addresses** button shows yours. The `live` workflow prints both for a GitHub runner; these addresses belong to GitHub and to the Nym exit, so they are not masked:

| Raw file | What api.ipify.org saw directly | What it saw through the agent |
|---|---|---|
| live-ci-1.json | 57.154.4.118 | 185.246.188.214 |
| live-ci-2.json | 20.175.12.178 | 103.82.101.76 |
| live-ci-3.json | 3.42.157.118 | 85.17.180.121 |
| live-ci-4.json | 40.124.103.247 | 45.95.169.133 |

## Ordinary MCP client and server

[`scripts/mcp-check.mjs`](../scripts/mcp-check.mjs), 2026-12-24 20:10 UTC. The client and server are the official SDK's; the server keeps state per MCP session and was started with two of its three tools opened. Seconds are counted from the start of the run ([raw](evidence/mcp-check-2026-12-24.json)).

| Seconds | Step | Result |
|---|---|---|
| 7 | agent address | `nym:5xkHxeGTQi4H2DPDWrcmPRKwS8D8LWjXV27chFA81z1X.GjmSPnQbD8nr...` |
| 17 | client connected to | `plain-server` 1.0.0 |
| 19 | tools | `whoami`, `repeat`; the third tool is not listed |
| 21 | whoami | `connectionFrom` 127.0.0.1, `callsInThisSession` 1 |
| 23 | calling the third tool | refused: not open to callers of this agent |
| 39 | 50 KB sent, 200 KB back | complete, 16 s |
| 39 | agent killed (SIGKILL) | |
| 43 | started again | same address |
| 46 | whoami, same client | `callsInThisSession` 2 |

The [video](https://chenyiheng162-byte.github.io/burrow-bnb/burrow-demo.mp4) shows another run of the same check, made for it. There the agent was killed at 40 s and back at 45 s. The clock counts whole seconds, so "about five seconds" is as exact as these two runs allow.

An earlier version of this check killed only an outer process on this machine, so the old agent lived on and the gateway refused the new one ("already an open connection"). Burrow's inner processes now end with the outer one, and a restarted agent waits for the gateway instead of advising a new address.

## ERC-8004

`node scripts/simulate-register.mjs` asked a public BSC testnet node to simulate `register` on the real registry and to read the card back in the same block. It would succeed with 569,239 gas, and the address read back was the one put in ([raw](evidence/register-simulation.json)). Nothing was signed or sent by the simulation.

On 26 December 2026 UTC we then published a card for real: `publish-testnet.mjs --sponsored` signed at gas price 0, MegaFuel paid, and everything went through the mixnet. It is agent 3451, [block 150643880](https://testnet.bscscan.com/tx/0x677575e6def3890257b74a4542fc4d4edeafa4e3bf48e342ad7bdd42e1cdaec1) ([record](evidence/register-testnet.json)). A second process that was given only `bsc-testnet:3451` then looked the card up and got a BSC wallet read from the agent, through the mixnet.
