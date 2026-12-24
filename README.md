# Burrow

A BNB Chain agent you can call but cannot locate.

Agents in the [ERC-8004](https://eips.ethereum.org/EIPS/eip-8004) registry publish a URL, so everybody can see where they run, and the agent's log fills with its callers' IP addresses. A Burrow agent publishes a [Nym](https://nym.com) address instead. It opens no port and has no domain. Callers reach it inside the Nym mixnet, and neither side learns the other's IP.

[Web demo](https://chenyiheng162-byte.github.io/burrow-bnb/) (no wallet, no install) · [Routing report](docs/ROUTING_REPORT.md)

## Try it in a minute

Open the web demo and press **Start an agent in this tab**. The tab gets a Nym address. Open the caller link on a phone, or in another tab, and ask what it knows about you: a random tag, no IP. Then ask it to read a BNB Chain wallet. The page shows what each side learned about the other. **Show a recorded run** replays a real recorded call if the mixnet is slow at that moment; it says it is a recording.

## What it does

| Direction | Usual way | Burrow |
|---|---|---|
| Caller to agent | HTTPS to a public URL | A message inside the mixnet to a Nym address. It never leaves through an exit. |
| Agent to caller | The same connection | Single use reply blocks (SURBs). The agent answers without being able to read where the answer goes. |
| Agent to BNB Chain | Direct RPC | A Nym exit. The RPC node sees the exit's IP. |
| Finding the agent | Card on a web host | Card stored on chain in the ERC-8004 registry. Other cards that point to a web host are not fetched, because fetching would tell that host somebody is looking. |

It speaks MCP on both ends, so existing agents need no change:

```sh
# you already run an MCP server on this machine
burrow serve --mcp http://127.0.0.1:3000/mcp        # prints nym:<address>

# anywhere else, in the configuration of any MCP client that starts stdio servers
{ "command": "node", "args": ["/path/to/burrow-bnb/bin/burrow.mjs", "connect", "nym:<address>"] }
```

[`scripts/mcp-check.mjs`](scripts/mcp-check.mjs) did this with the official MCP SDK's own client and server, neither of which knows about Nym. Half way it kills the agent process and starts it again: the address was the same and the client's session carried on ([record](docs/evidence/mcp-check-2026-12-24.json)). The server in that run saw every call come from `127.0.0.1`.

## Run it

Node 22 or later. Not on npm.

```sh
git clone https://github.com/chenyiheng162-byte/burrow-bnb.git && cd burrow-bnb
npm install --ignore-scripts
npm test                                             # offline
node bin/burrow.mjs serve                            # an agent with the built-in BNB Chain tools
node bin/burrow.mjs call nym:<address> wallet_status chain=bsc address=0x000000000000000000000000000000000000dEaD
node bin/burrow.mjs call bsc-testnet:<agent id> exit_ip   # finds the address in the ERC-8004 registry first
npm run build && npx --yes serve dist                # the web demo
node scripts/mcp-check.mjs                           # stock MCP client and server over the live mixnet
node scripts/measure.mjs 5 out.json                  # latency, connections, source IP
```

Built-in tools: `wallet_status` (BSC, BSC testnet, opBNB), `who_am_i` (what the agent knows about you), `tx_status`, `find_agent` (ERC-8004), `relay_testnet_tx` (a transaction you signed yourself, chain 97 only) and `exit_ip`.

### Give the agent a public identity

```sh
node bin/burrow.mjs card nym:<address> --name "My agent" --chain bsc-testnet    # prints the card and the call, sends nothing
BURROW_KEY_FILE=<throwaway testnet key> node scripts/publish-testnet.mjs nym:<address> --name "My agent"
```

The second command reads the nonce, gas price and balance, relays the signed transaction and waits for the receipt, all through the mixnet. The registries are the ERC-8004 ones on BNB Chain: `0x8004A169…a432` (BSC) and `0x8004A818…BD9e` (BSC testnet).

## What was measured

On one busy laptop with a VPN, 2026-12-24 ([routing report](docs/ROUTING_REPORT.md), raw files included):

| | Answered | Time |
|---|---|---|
| Web page: "what do you know about me", stays inside the mixnet | 6 of 6 visits | 9 to 14 s from the click, with joining the mixnet |
| Web page: a BSC wallet, through a Nym exit | 4 of 6 visits | 15 to 43 s |
| Command line: a question that stays inside the mixnet | 4 of 4 | median 3.3 s |
| Command line: questions that need an exit | 13 of 16 | medians 4 to 10 s, slowest 82 s; 0.2 to 0.3 s without the mixnet |

These are small numbers from one place. The `live` workflow repeats them on clean machines; it has not been run yet.

Asking the agent itself is the dependable part. The slow and fragile part is the way out to BNB Chain: some Nym exits open and then never answer. Burrow opens two side by side and up to three more if those are slow, keeps the first that brings back an answer from BNB Chain, and replaces it when it goes silent, while the agent stays reachable at the same address. This suits questions and errands, not trading.

## How it stays off clearnet

- The guard is armed before anything is opened. After that the Node process can reach only the Nym API and the entry gateways that API lists, each on its own port, plus one loopback port when it forwards to your MCP server. Other connections, DNS queries, UDP, listening ports, child processes, worker threads and native addons are refused and counted.
- The chain code has no default `fetch`. It uses the mixnet one it is handed or throws.
- Proxy variables would hide where connections go, so Burrow runs itself again without them.
- The web page's Content-Security-Policy leaves BNB Chain nodes out. The **Try to reach a BNB node directly** button shows the browser refusing.

## Limits

- No card has been published yet: `register` and reading the card back were simulated against the real BSC testnet registry ([record](docs/evidence/register-simulation.json)), and `publish-testnet.mjs` has been run only against a scripted node. `relay_testnet_tx` has unit tests only.
- An address contains the agent's entry gateway. That gateway's operator sees the agent's IP, though not who calls it or what they ask. If the gateway shuts down, the agent needs a new address and a new card.
- Each caller's own entry gateway sees the caller's IP, but not whom it calls.
- What you ask is visible to the agent, and what the agent asks is visible to the RPC node. Within one connection the agent can tell that calls come from the same caller; `burrow call` uses a new identity every time.
- Somebody who watches both ends of the network for long can still try to match timing. Nym adds delays and cover traffic against this; we did not measure it.
- Publishing a card is an ordinary transaction. Whatever links to that wallet links to the agent.
- What your MCP server writes in its answers is up to you. If it tells callers its IP, Burrow does not stop it.
- The guard is a set of patches in one process, not a firewall. Code inside native libraries and sockets opened before it are out of its reach. The tests cover it; there is no packet capture.
- `nym:` as an endpoint in an ERC-8004 card is our own convention. Other tools will not follow it.
- One request, one answer, up to 64 KB in and 256 KB out. MCP features that need the server to speak first do not pass.
- Reading the sender tag relies on the memory layout of `@nymproject/nym-client-wasm` 1.4.1. That version is pinned, and an unexpected layout stops the program.
- The web agent lives as long as its tab. Anybody with the link can ask it questions; it holds no key.
- Unaudited hackathon software.

## Same team, other project

Our other Nym entry, [Mixlatch](https://github.com/chenyiheng162-byte/mixlatch-bnb), hides the client of an RPC node. Burrow hides a service from its users and the users from the service, which needs mixnet messages and reply blocks instead of an exit. `src/transport.mjs`, `src/bnb.mjs` and the first version of `src/guard.mjs` come from Mixlatch.

## AI disclosure

Code, tests and documents were written with an AI coding assistant (Claude). Measurements come from real runs; the raw files are in [`docs/evidence/`](docs/evidence/).

MIT licence. Uses Nym's Apache-2.0 packages, MIT `viem` and `qrcode-generator`, and Apache-2.0 `fake-indexeddb`.
