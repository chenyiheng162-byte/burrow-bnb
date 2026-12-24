// Node bypass guard. Armed before the process opens anything. From then on every new TCP
// connection, DNS query or UDP send is refused and recorded, except to the Nym API, to the
// entry gateways the Nym API lists (each on its own port, added with allow()) and, when
// forwarding, one loopback port. Opening a listening port is refused as well. Child
// processes, worker threads and native addons would run outside these patches, so starting
// them is refused too. It is not an operating-system firewall: a socket opened earlier and
// code inside native libraries are out of its reach.
// Adapted from our Mixlatch project (MIT).
import net from 'node:net';
import dns from 'node:dns';
import dgram from 'node:dgram';
import childProcess from 'node:child_process';
import workerThreads from 'node:worker_threads';
import { syncBuiltinESMExports } from 'node:module';

export function armGuard({ allowSuffixes = ['.nymtech.net'], allowLoopbackPort } = {}) {
  const blocked = [];
  const allowed = [];
  const names = new Map(); // address -> the allowed host names it was looked up for
  const gateways = new Map(); // host name -> port
  const suffix = (host) => allowSuffixes.some((s) => host === s.slice(1) || host.endsWith(s));
  const ok = (host) => gateways.has(host) || suffix(host);
  const okPort = (host, port) => suffix(host) || gateways.get(host) === Number(port);
  const record = (kind, target) => {
    blocked.push({ kind, target, at: new Date().toISOString() });
    return Object.assign(new Error(`burrow: blocked clearnet ${kind} to ${target}`), { code: 'EBURROW' });
  };

  const connect = net.Socket.prototype.connect;
  const lookup = dns.lookup;
  const resolvers = dns.promises.lookup;
  const udpSend = dgram.Socket.prototype.send;
  const undo = [];
  const patch = (target, key, value) => {
    const original = target[key];
    undo.push(() => { target[key] = original; });
    target[key] = value;
  };
  const refuse = (kind, what) => function () { throw record(kind, what(...arguments)); };

  // dns.resolve*, reverse and both Resolver classes send their own queries,
  // without going through dns.lookup.
  for (const [target, promised] of [[dns, false], [dns.Resolver.prototype, false], [dns.promises, true], [dns.promises.Resolver.prototype, true]]) {
    for (const key of Object.getOwnPropertyNames(target).filter((k) => /^(resolve\w*|reverse|lookupService)$/.test(k))) {
      const original = target[key];
      patch(target, key, function (host, ...rest) {
        if (ok(String(host))) return original.call(this, host, ...rest);
        const err = record('dns', String(host));
        if (promised) return Promise.reject(err);
        const done = rest.at(-1);
        if (typeof done !== 'function') throw err;
        process.nextTick(done, err);
      });
    }
  }
  patch(childProcess.ChildProcess.prototype, 'spawn', refuse('child process', (o) => String(o?.file)));
  for (const key of ['spawnSync', 'execSync', 'execFileSync']) patch(childProcess, key, refuse('child process', (file) => String(file)));
  patch(workerThreads, 'Worker', class { constructor(file) { throw record('worker thread', String(file).slice(0, 80)); } });
  // replaces this process, patches and all, with another program (newer Node only)
  if (process.execve) patch(process, 'execve', refuse('child process', (file) => String(file)));
  patch(process, 'dlopen', refuse('native addon', (_, file) => String(file)));

  patch(net.Server.prototype, 'listen', refuse('listening port', (p) => String(p?.port ?? p?.path ?? p)));

  net.Socket.prototype.connect = function (...args) {
    // Node passes either (options, cb), ([options, cb]) or (port, host, cb).
    let a = args[0];
    if (Array.isArray(a)) a = a[0];
    const o = typeof a === 'object' && a !== null ? a : { port: a, host: typeof args[1] === 'string' ? args[1] : 'localhost' };
    const host = o.path ? o.path : String(o.host ?? 'localhost');
    // A Unix socket could lead to a local proxy, so it is refused too.
    const loop = allowLoopbackPort && ['127.0.0.1', '::1'].includes(host) && Number(o.port) === allowLoopbackPort;
    if (!o.path && (loop || okPort(host, o.port) || names.get(host)?.some((n) => okPort(n, o.port)))) {
      allowed.push({ kind: 'tcp', target: `${host}:${o.port}` });
      return connect.apply(this, args);
    }
    const err = record('tcp', o.path ? `unix ${host}` : `${host}:${o.port}`);
    process.nextTick(() => this.destroy(err));
    return this;
  };
  dns.lookup = function (host, options, cb) {
    const done = typeof options === 'function' ? options : cb;
    if (!ok(host)) return process.nextTick(done, record('dns', host));
    return lookup.call(dns, host, typeof options === 'function' ? {} : options, (e, address, family) => {
      for (const x of Array.isArray(address) ? address : [{ address }]) if (x?.address) names.set(x.address, [...new Set([...(names.get(x.address) ?? []), host])]);
      done(e, address, family);
    });
  };
  dns.promises.lookup = async (host, options) => {
    if (!ok(host)) throw record('dns', host);
    return resolvers.call(dns.promises, host, options);
  };
  dgram.Socket.prototype.send = function (...args) {
    const cb = args.findLast((x) => typeof x === 'function');
    const err = record('udp', 'datagram');
    if (cb) process.nextTick(cb, err);
    else throw err;
  };
  // Without this, `import { resolve4 } from 'node:dns'` keeps the unpatched function.
  syncBuiltinESMExports();

  return {
    blocked,
    allowed,
    allow(list) { for (const [host, port] of list) gateways.set(host, port); },
    disarm() {
      net.Socket.prototype.connect = connect;
      dns.lookup = lookup;
      dns.promises.lookup = resolvers;
      dgram.Socket.prototype.send = udpSend;
      for (const u of undo) u();
      syncBuiltinESMExports();
    },
  };
}
