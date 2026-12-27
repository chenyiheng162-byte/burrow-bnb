// Nym's WASM client keeps its keys in IndexedDB, which Node does not have. An agent's
// Nym address is those keys, so they are copied to a file and put back on start.
import 'fake-indexeddb/auto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { deserialize, serialize } from 'node:v8';

const done = (r) => new Promise((yes, no) => { r.onsuccess = () => yes(r.result); r.onerror = () => no(r.error); r.onblocked = () => no(new Error('IndexedDB blocked')); });

async function dump(match) {
  const out = [];
  for (const { name, version } of await indexedDB.databases()) {
    if (!name.includes(match)) continue;
    const db = await done(indexedDB.open(name));
    const stores = [];
    for (const store of db.objectStoreNames) {
      const os = db.transaction(store).objectStore(store);
      const [keys, values] = await Promise.all([done(os.getAllKeys()), done(os.getAll())]);
      stores.push({ store, keyPath: os.keyPath, autoIncrement: os.autoIncrement, keys, values });
    }
    db.close();
    out.push({ name, version, stores });
  }
  return out;
}

export async function saveState(file, clientId, address) {
  const dbs = await dump(clientId);
  if (!dbs.length) throw new Error('no Nym keys found to save');
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, serialize({ clientId, address, dbs }), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

// The state file is the agent's identity and is not encrypted; saveState writes it readable
// only by its owner (0600, in a 0700 folder). Say so at start, and say more if the
// permissions have been loosened since.
export function keyFileWarning(file, mode) {
  const shared = (mode & 0o077) !== 0;
  return `warning: the key file ${file} is not encrypted; anyone who can read it can become this agent. `
    + (shared
      ? `It is currently readable by others (mode ${(mode & 0o777).toString(8)}); run: chmod 600 ${file}`
      : 'It is readable only by you; keep it that way and back it up like a key.');
}

// A damaged file otherwise fails with "Unable to deserialize cloned data", which names neither
// the file nor a way out.
function readState(file) {
  const bytes = readFileSync(file);
  try {
    const state = deserialize(bytes);
    const validStore = (s) => typeof s?.store === 'string' && Array.isArray(s.keys)
      && Array.isArray(s.values) && s.keys.length === s.values.length;
    const validDatabase = (db) => typeof db?.name === 'string' && Number.isInteger(db.version)
      && db.version > 0 && Array.isArray(db.stores) && db.stores.every(validStore);
    if (typeof state?.clientId === 'string' && state.clientId && typeof state.address === 'string' && state.address
      && Array.isArray(state.dbs) && state.dbs.length && state.dbs.every(validDatabase)) return state;
  } catch { /* reported below */ }
  throw new Error(`The key file ${file} is damaged or in the wrong format. Restore a backup, or move it away to start with a new address and publish a new card.`);
}

// Read once before anything else starts: restarting cannot repair a bad key file.
export function checkState(file) {
  if (existsSync(file)) readState(file);
}

export async function loadState(file, { log = (s) => console.error(s) } = {}) {
  if (!existsSync(file)) return null;
  log(keyFileWarning(file, statSync(file).mode));
  const { clientId, address, dbs } = readState(file);
  for (const { name, version, stores } of dbs) {
    const open = indexedDB.open(name, version);
    open.onupgradeneeded = () => {
      for (const s of stores) open.result.createObjectStore(s.store, { ...(s.keyPath != null && { keyPath: s.keyPath }), autoIncrement: s.autoIncrement });
    };
    const db = await done(open);
    for (const s of stores) {
      const os = db.transaction(s.store, 'readwrite').objectStore(s.store);
      await Promise.all(s.values.map((v, i) => done(s.keyPath != null ? os.put(v) : os.put(v, s.keys[i]))));
    }
    db.close();
  }
  return { clientId, address };
}
