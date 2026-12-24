import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseTrace, sortTrace } from '../scripts/syscall-check.mjs';

// Lines as strace 6 prints them.
const TRACE = `
101 connect(20, {sa_family=AF_UNIX, sun_path="/var/run/nscd/socket"}, 110) = -1 ENOENT (No such file or directory)
101 connect(20, {sa_family=AF_INET, sin_port=htons(53), sin_addr=inet_addr("127.0.0.53")}, 16) = 0
101 sendto(20, ""..., 39, MSG_NOSIGNAL, NULL, 0) = 39
101 connect(20, {sa_family=AF_INET, sin_port=htons(0), sin_addr=inet_addr("192.0.2.1")}, 16) = 0
101 connect(20, {sa_family=AF_UNSPEC, sa_data=""...}, 16) = 0
100 connect(21, {sa_family=AF_INET, sin_port=htons(443), sin_addr=inet_addr("192.0.2.1")}, 16) = -1 EINPROGRESS (Operation now in progress)
100 connect(22, {sa_family=AF_INET6, sin6_port=htons(9001), sin6_flowinfo=htonl(0), inet_pton(AF_INET6, "2001:db8::5", &sin6_addr), sin6_scope_id=0}, 28) = -1 EINPROGRESS (Operation now in progress)
100 connect(23, {sa_family=AF_INET, sin_port=htons(443), sin_addr=inet_addr("198.51.100.9")}, 16 <unfinished ...>
100 sendto(24, ""..., 10, 0, {sa_family=AF_INET, sin_port=htons(4444), sin_addr=inet_addr("198.51.100.9")}, 16) = 10
100 listen(25, 511) = 0
100 <... connect resumed>) = -1 EINPROGRESS (Operation now in progress)
`;
test('a system call trace is sorted into Nym, name lookups and everything else', () => {
  const { seen, other } = sortTrace(parseTrace(TRACE), { api: new Set(['192.0.2.1']), gateways: new Map([['2001:db8::5', new Set([9001])]]) });
  assert.deepEqual(Object.values(seen), [1, 1, 2, 1]);
  assert.deepEqual(other, ['connect 198.51.100.9:443', 'sendto 198.51.100.9:4444', 'listen a listening socket']);
});
