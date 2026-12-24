// Built as one self-contained file, because one copy of Nym's client can open only one tunnel
// and the page may need another copy.
import { disconnectMixTunnel, mixFetch, setupMixTunnel } from '@nymproject/mix-fetch';

export const copy = { setup: setupMixTunnel, send: mixFetch, close: disconnectMixTunnel };
