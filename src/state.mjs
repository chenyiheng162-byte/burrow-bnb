// Nym's WASM client keeps its keys in IndexedDB, which Node does not have. An agent's
// Nym address is those keys, so they are copied to a file and put back on start.
import 'fake-indexeddb/auto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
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

export async function loadState(file) {
  if (!existsSync(file)) return null;
  const { clientId, address, dbs } = deserialize(readFileSync(file));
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
