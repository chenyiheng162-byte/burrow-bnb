// Node reads the proxy variables at start, and a proxy would hide where connections go (and make
// the guard refuse them). So a program that finds them set runs itself again without them.
import { spawn } from 'node:child_process';

export function dropProxyVariables(env) {
  const set = ['http_proxy', 'https_proxy', 'all_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NODE_USE_ENV_PROXY'].filter((k) => env[k]);
  for (const k of set) delete env[k];
  return set;
}

// A process started by another Burrow process ends with it. Otherwise, if the outer one is killed hard, the
// inner one lives on unseen and keeps the agent's address busy.
export const childEnv = (env = process.env) => ({ ...env, BURROW_PARENT: String(process.pid) });
export function endWithParent(end, everyMs = 1000) {
  const parent = Number(process.env.BURROW_PARENT);
  delete process.env.BURROW_PARENT; // not for the programs this one starts
  if (!parent) return;
  const timer = setInterval(() => { if (process.ppid !== parent) { clearInterval(timer); end(); } }, everyMs);
  timer.unref();
}

export async function withoutProxy() {
  const env = childEnv();
  const set = dropProxyVariables(env);
  if (!set.length) return;
  process.stderr.write(`ignoring ${set.join(', ')}\n`);
  const child = spawn(process.execPath, [...process.execArgv, ...process.argv.slice(1)], { stdio: 'inherit', env });
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => child.kill('SIGTERM')); // twice is harmless
  process.exit(await new Promise((r) => child.once('exit', (code) => r(code ?? 1))));
}
