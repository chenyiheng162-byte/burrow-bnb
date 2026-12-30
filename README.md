# Burrow

Call a BNB Chain agent over Nym without connecting to it directly.

**[Open the page](https://chenyiheng162-byte.github.io/burrow-bnb/)** and press two buttons: your agent answers one question and refuses another. That first round is practice inside the page; the next button puts the same agent on the live Nym mixnet. Or run both sides on your own machine, over the mixnet, with one command (Node 22 or later; no key, no wallet):

```sh
npx --yes https://github.com/chenyiheng162-byte/burrow-bnb/archive/main.tar.gz demo
```

```text
  7 s  It has no URL and no open port, only this address: nym:9kpBViZZQRoPZMv6M68q...
 22 s  ANSWERED  quote         "Logo design: 0.2 BNB, two days." (14.6 s, with joining)
 23 s  REFUSED   lowest_price  "not open to callers of this agent" (1.4 s)
 23 s  What the server behind the agent saw: quote from 127.0.0.1. No caller IP, and the refused question never got there.
```

The demo needs a direct connection to a Nym entry gateway: on a network where a proxy, VPN or firewall blocks direct gateway connections it will fail (proxy variables are ignored, not used), and it then says so and points at the recorded run on the page. The first run downloads about 80 MB of packages; with an empty npm cache, download and demo together took 61 s on our connection from a local copy, and 95 s and 122 s in two later runs that downloaded from GitHub. If nothing comes back in three minutes, it says so and ends; start it again.

A Burrow agent can publish a [Nym](https://nym.com) address in the [ERC-8004](https://eips.ethereum.org/EIPS/eip-8004) registry. It needs no public listening port or domain. The mixnet delivers messages without sharing either side's IP with the other. Each entry gateway still sees the IP of the device that connects to it.

[87-second video](https://chenyiheng162-byte.github.io/burrow-bnb/burrow-demo.mp4) · [Routing report](docs/ROUTING_REPORT.md)

![The live page: the agent refused to tell its lowest price, and below that the whole message each side received](docs/caller.png)

## Try it in a minute

1. **Practice, at once.** Write what your agent may tell callers and what it keeps to itself. Then ask for both: one answer, one refusal. This runs inside the page and sends nothing, and it says so. The gate and the message format are the ones of the live agent.
2. **Live.** Press **Start an agent in this tab**. The tab gets a Nym address, and the same two questions now go through the mixnet. Ask from the same tab, or open the link on a phone. Ask what it knows about you. It returns the random tag and your message. The tag contains no caller IP.
3. **BNB Chain.** Ask it to read a wallet. That one needs a Nym exit and is the part that can be slow or fail. If starting the agent or waiting for a reply takes more than 25 seconds, the page offers a recorded call and labels it as a recording.

## The Nym track checklist

| The track asks for | Where to check it |
|---|---|
| Every outbound flow listed as mixnet or clearnet, with each exception explained | [Flows](docs/ROUTING_REPORT.md#flows) |
| Source IP with and without the mixnet | **Compare IP addresses** on the page; [recorded on four machines](docs/ROUTING_REPORT.md#source-ip) |
| Detection or prevention of an accidental bypass | `npm test` (offline); [report](docs/ROUTING_REPORT.md#preventing-an-accidental-bypass); `strace` check in the [`live` workflow](.github/workflows/live.yml) |
| Latency of at least three flows with and without the mixnet | [Measurements](docs/ROUTING_REPORT.md#measurements): five flows, four of them with a direct baseline |
| Working end to end on BNB Chain | Wallet and transaction lookups on BSC and BSC testnet and ERC-8004 lookups on BSC, in the same measurements. A card of ours is on BSC testnet as [agent 3451](https://testnet.bscscan.com/tx/0x677575e6def3890257b74a4542fc4d4edeafa4e3bf48e342ad7bdd42e1cdaec1) |

## What it does

| Direction | Usual way | Burrow |
|---|---|---|
| Caller to agent | HTTPS to a public URL | A message inside the mixnet to a Nym address. It never leaves through an exit. |
| Agent to caller | The same connection | Single use reply blocks (SURBs). The agent answers without being able to read where the answer goes. |
| Agent to BNB Chain | Direct RPC | A Nym exit. The RPC node sees the exit's IP. |
| Finding the agent | Card on a web host | Card stored on chain in the ERC-8004 registry. Other cards that point to a web host are not fetched, because fetching would tell that host somebody is looking. |

It speaks MCP on both ends, so existing agents need no change (the package is not on npm: in a clone, `burrow` means `node bin/burrow.mjs`):

```sh
# you already run an MCP server on this machine
burrow serve --mcp http://127.0.0.1:3000/mcp --tools quote,status        # prints nym:<address>

# anywhere else, in the configuration of any MCP client that starts stdio servers
{ "command": "node", "args": ["/path/to/burrow-bnb/bin/burrow.mjs", "connect", "nym:<address>"] }
```

[`scripts/mcp-check.mjs`](scripts/mcp-check.mjs) did this with the official MCP SDK's own client and server, neither of which knows about Nym ([record](docs/evidence/mcp-check-2026-12-24.json)). In that run:

- the server saw every call come from `127.0.0.1`;
- a tool that was not named in `--tools` could be neither seen nor called;
- 50 KB went in and 200 KB came back complete, in 16 s;
- the agent was killed with SIGKILL and started again. It was back at the same address in about five seconds (4 in this record, 5 in the run filmed for the video), and the client's MCP session, which the server counts calls in, went on.

An address can be passed on, and a card is public, so think of every tool you open as open to everybody. That is why `serve --mcp` does not start without `--tools`. Some MCP clients give up after 60 s; raise that limit if yours lets you, because a slow mixnet can take longer.

## Run it

Node 22 or later. Not on npm.

```sh
git clone https://github.com/chenyiheng162-byte/burrow-bnb.git && cd burrow-bnb
npm install --ignore-scripts
npm test                                             # offline
node bin/burrow.mjs demo                             # the two-process demo; needs a direct connection to a Nym gateway, a proxy-only network will fail
node bin/burrow.mjs serve                            # an agent with the built-in BNB Chain tools
node bin/burrow.mjs call nym:<address> wallet_status chain=bsc address=0x000000000000000000000000000000000000dEaD
node bin/burrow.mjs call bsc-testnet:<agent id> exit_ip   # finds the address in the ERC-8004 registry first
npm run build && npx --yes serve dist                # the web demo
node scripts/mcp-check.mjs                           # stock MCP client and server over the live mixnet
node scripts/measure.mjs 5 out.json                  # latency, connections, source IP
LOCAL_ONLY=1 node scripts/web-check.mjs 0             # page checks without the mixnet, after npm run build
```

`web-check` looks for Chrome or Chromium in the usual places (including a Playwright download) and adds `--no-sandbox` when run as root; set `CHROME=/path/to/chrome` to choose a specific browser, for example `CHROME=google-chrome LOCAL_ONLY=1 node scripts/web-check.mjs 0`.

Built-in tools: `wallet_status` (BSC, BSC testnet, opBNB), `who_am_i` (what the agent knows about you), `tx_status`, `find_agent` (ERC-8004), `relay_testnet_tx` (a transaction you signed yourself, chain 97 only) and `exit_ip`.

### Give the agent a public identity

```sh
node bin/burrow.mjs card nym:<address> --name "My agent" --chain bsc-testnet    # prints the card and the call, sends nothing
BURROW_KEY_FILE=<throwaway testnet key> node scripts/publish-testnet.mjs nym:<address> --name "My agent"
node scripts/publish-testnet.mjs nym:<address> --name "My agent" --sponsored   # no wallet, no tBNB
```

The second command reads the nonce, gas price and balance, relays the signed transaction and waits for the receipt, all through the mixnet. With `--sponsored` the gas is paid by MegaFuel, the testnet paymaster that BNB Chain's [bnbagent-sdk](https://github.com/bnb-chain/bnbagent-sdk) uses, and the key is made in memory and thrown away. The registries are the ERC-8004 ones on BNB Chain: `0x8004A169…a432` (BSC) and `0x8004A818…BD9e` (BSC testnet).

## What was measured

On one busy laptop with a VPN, 24 to 26 December 2026 UTC ([routing report](docs/ROUTING_REPORT.md), raw files included):

| | Answered | Time |
|---|---|---|
| Web page: a question that stays inside the mixnet | 57 of 63 visits; in 5 of the other 6 Nym's API was failing and the agent could not start. Since the fixes below: **19 of 19** | median 13 s from the click, with joining the mixnet. Since the fixes: slowest 30 s, before: 151 s |
| Web page: the closed tool | refused by the agent in 27 of 28 visits; one visit got no answer at all. Since the fixes: 19 of 19 | median 2 s, slowest 18 s |
| Web page: a BSC wallet, through a Nym exit | 37 of 63 visits. Since the fixes: **19 of 19** | since the fixes: median 21 s, slowest 58 s; 94 s in the run filmed for the video, which is not counted here |
| `burrow demo`: one answer and one refusal ([runs](docs/evidence/demo-runs.txt)) | 24 of 25. Since the fixes: 15 of 15 | done after 22 to 47 s since the fixes |
| Command line: a question that stays inside the mixnet | 24 of 24 | median 2.3 s |
| Command line: questions that need an exit | 87 of 96. The last run alone: 20 of 20 (made before the last change to how exits are opened) | medians 5 to 9 s, slowest 167 s; 0.2 s without the mixnet |

These are small numbers from one laptop, and every run is in them, also the bad ones. On 25 December the page did badly for hours: in 27 visits it read a wallet three times, and in 5 of the 27 the agent could not even start. We then found three causes ([how](docs/evidence/web-page-diagnosis.txt)). Our test browser was downloading its own components, more than 40 MB in the visit we measured, and the mixnet's packets waited behind that. Some Nym entry gateways accept a connection and then hardly take any data; the page and the command line now notice this after three seconds and take another. And the page ran short of processor time, so it now opens the heavy part, the way out to BNB Chain, only when somebody asks for it. The 19 visits after that answered everything. All of the above is one laptop.

The [`live` workflow](.github/workflows/live.yml) then repeated the measurements on four GitHub-hosted Linux runners, 26 December 2026 UTC ([run](https://github.com/chenyiheng162-byte/burrow-bnb/actions/runs/51874662464)). These are lightly loaded data centre machines, so read them as a second, easier place, not as what a home connection will see.

| On the GitHub runners | Answered | Time |
|---|---|---|
| Web page: a question that stays inside the mixnet | 12 of 12 visits | median 9 s from the click, with joining; slowest 12 s |
| Web page: the closed tool | refused by the agent in 12 of 12 | median 1.2 s, slowest 2.4 s |
| Web page: a BSC wallet, through a Nym exit | 12 of 12 | median 13 s, slowest 23 s |
| Command line: a question that stays inside the mixnet | 20 of 20 | median 1.0 s, slowest 6.9 s |
| Command line: questions that need an exit | 80 of 80 | median 3.0 s, slowest 21 s |

Asking the agent itself is the dependable part. The slow and fragile part is the way out to BNB Chain: some Nym exits open and then never answer. Several misses came together, in stretches of minutes when no exit worked. Burrow opens two side by side and up to three more if those are slow, keeps the first that brings back an answer from BNB Chain, and looks for another when it goes silent, also while nobody is asking. It keeps asking the old one until the new one works, because it may only have been slow. On the command line, if five exits in a row fail while somebody is asking, the agent starts a fresh process with the same address: we saw one process fail for 16 minutes while new ones found exits at once. Meanwhile the agent stays reachable at the same address. This suits questions and errands, not trading.

## How it stays off clearnet

- The guard is armed before anything is opened. After that the Node process can reach only Nym's own hosts under `nymtech.net` (the API among them), the entry gateways that API lists, each on its own port, plus one loopback port when it forwards to your MCP server. Other connections, DNS queries, UDP, listening ports, child processes, worker threads and native addons are refused and counted. [`scripts/syscall-check.mjs`](scripts/syscall-check.mjs) checks the same from outside with `strace`, native code included; it is part of the `live` workflow. In its one run so far ([record](docs/evidence/syscalls-ci-1.json)) the agent answered three calls and reached the Nym API and entry gateways, made name lookups (counted, the names were not inspected) and no connection to any other address.
- The chain code has no default `fetch`. It uses the mixnet one it is handed or throws.
- Proxy variables would hide where connections go, so Burrow runs itself again without them.
- The web page's Content-Security-Policy leaves BNB Chain nodes out of the HTTPS hosts it may call. It has to allow any `wss:` host for the entry gateways, so it would not stop a node reached by WebSocket; the page has no code that opens one. The **Try to reach a BNB node directly** button shows the browser refusing.

## Limits

- The card on chain ([agent 3451](https://testnet.bscscan.com/tx/0x677575e6def3890257b74a4542fc4d4edeafa4e3bf48e342ad7bdd42e1cdaec1), BSC testnet, 26 December 2026, [record](docs/evidence/register-testnet.json)) is a demonstration: its key was thrown away and its agent is not kept running. `relay_testnet_tx` has unit tests only.
- An address contains the agent's entry gateway. That gateway's operator sees the agent's IP, though not who calls it or what they ask. If the gateway shuts down, the agent needs a new address and a new card.
- Each caller's own entry gateway sees the caller's IP, but not whom it calls.
- What you ask is visible to the agent, and what the agent asks is visible to the RPC node. Within one connection the agent can tell that calls come from the same caller; `burrow call` uses a new identity every time.
- Somebody who watches both ends of the network for long can still try to match timing. Nym adds delays and cover traffic against this; we did not measure it.
- Publishing a card is an ordinary transaction. Whatever links to that wallet links to the agent.
- `--tools` limits which tools can be called, not what they are called with. There is no caller login and no payment.
- What your MCP server writes in its answers is up to you. If it tells callers its IP, Burrow does not stop it.
- The guard is a set of patches in one process, not a firewall. Code inside native libraries and sockets opened before it are out of its reach. The tests cover it; there is no packet capture, and the system call check has been run once, on Linux.
- `nym:` as an endpoint in an ERC-8004 card is our own convention. Other tools will not follow it.
- One request, one answer, up to 64 KB in and 256 KB out. MCP features that need the server to speak first do not pass.
- Reading the sender tag relies on the memory layout of `@nymproject/nym-client-wasm` 1.4.1. That version is pinned, and an unexpected layout stops the program.
- The key file (`~/.burrow/agent.state`) is the agent's identity and is not encrypted; only your user can read it. Run one copy at a time: the gateway lets an address in once.
- The web agent lives as long as its tab. Anybody with the link can ask it questions; it holds no key.
- Unaudited hackathon software.

## Same team, other project

Our other Nym entry, [Mixlatch](https://github.com/chenyiheng162-byte/mixlatch-bnb), hides whoever calls an RPC node, including an MCP server that makes such calls. It has no way in: nobody can call it through the mixnet. Burrow is the way in. It hides a service from its users and the users from the service, which needs mixnet messages and reply blocks instead of an exit. `src/transport.mjs`, `src/bnb.mjs` and the first version of `src/guard.mjs` come from Mixlatch.

## AI disclosure

Claude and Codex assisted with code, tests and documentation. Measurements come from real runs; the raw files are in [`docs/evidence/`](docs/evidence/).

MIT licence. Uses Nym's Apache-2.0 packages, MIT `viem` and `qrcode-generator`, and Apache-2.0 `fake-indexeddb`.
