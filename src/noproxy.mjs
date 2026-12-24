// Node reads the proxy variables at start, and a proxy would hide where connections go (and make
// the guard refuse them). So a program that finds them set runs itself again without them.
import { spawn } from 'node:child_process';

export function dropProxyVariables(env) {
  const set = ['http_proxy', 'https_proxy', 'all_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NODE_USE_ENV_PROXY'].filter((k) => env[k]);
  for (const k of set) delete env[k];
  return set;
}

export async function withoutProxy() {
  const env = { ...process.env };
  const set = dropProxyVariables(env);
  if (!set.length) return;
  process.stderr.write(`ignoring ${set.join(', ')}\n`);
  const child = spawn(process.execPath, [...process.execArgv, ...process.argv.slice(1)], { stdio: 'inherit', env });
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => child.kill(s));
  process.exit(await new Promise((r) => child.once('exit', (code) => r(code ?? 1))));
}
