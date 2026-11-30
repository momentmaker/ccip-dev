import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  chainConfigAddress,
  chainConfigOverrideAddress,
  chainConfigV2Address,
  decodeLookupTable,
  decodeTokenAdminRegistry,
  getMultipleAccounts,
  isRevert,
  MULTICALL3,
  openChain,
  programDataAddress,
  readPassportChain,
  tokenAdminRegistryAddress,
  type HttpDeps,
  type RowReading,
  type SolanaAccount,
} from '@ccip-dev/core';
import { getJson } from './lib/http';

const ROOT = path.resolve(import.meta.dirname, '..');
const FIXTURE_DIR = path.join(ROOT, 'packages/core/test/fixtures/passport/pools');
const SOLANA_FIXTURE_DIR = path.join(ROOT, 'packages/core/test/fixtures/passport/solana');
const LANES_URL = 'https://api.ccip.chain.link/v2/lanes';
const CHAINS_URL = 'https://api.ccip.chain.link/v2/chains?environment=mainnet';
const SOLANA = 'solana-mainnet';
const SOLANA_SELECTOR = '124615329519749607';
const SOLANA_BATCH = 100;
const PROGRAM_DATA_HEADER_BYTES = 45;
const USAGE = 'usage: pnpm passport:record <chain name from config/endpoints.json> <token address or Solana mint> <fixture name> [Solana RPC URL, by default the endpoints entry]';

interface Directory {
  chains: Record<string, { chainId: number; name: string; tokenAdminRegistry: string }>;
}
interface Endpoints {
  rpc: Record<string, string>;
}
interface ChainsAnswer {
  chains: { chainSelector: string }[];
}
interface LanesAnswer {
  lanes: { sourceChainSelector: string; destChainSelector: string; onRampAddress: string }[];
}

export type RecordedAnswer = { to: string; data: string; result: string } | { to: string; data: string; revert: true };

/** Every eth_call and eth_getStorageAt answer that passes through, the last answer for a request winning over a retried failure. */
function recordingFetch(): { fetch: typeof fetch; calls: Map<string, RecordedAnswer>; storage: Map<string, string | 'unsupported'>; failures: Map<string, string> } {
  const calls = new Map<string, RecordedAnswer>();
  const storage = new Map<string, string | 'unsupported'>();
  const failures = new Map<string, string>();
  const recording = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const res = await fetch(input, init);
    const request = typeof init?.body === 'string' ? (JSON.parse(init.body) as { method?: string; params?: unknown[] }) : {};
    if (request.method !== 'eth_call' && request.method !== 'eth_getStorageAt') return res;
    const body = (await res.clone().json().catch(() => null)) as { result?: string; error?: { message?: string } } | null;
    if (request.method === 'eth_call') {
      const { to, data } = request.params![0] as { to: string; data: string };
      if (to.toLowerCase() === MULTICALL3.address) return res;
      const key = `${to.toLowerCase()}:${data.toLowerCase()}`;
      if (typeof body?.result === 'string') {
        calls.set(key, { to: to.toLowerCase(), data: data.toLowerCase(), result: body.result.toLowerCase() });
        failures.delete(key);
      } else if (body?.error?.message !== undefined && isRevert(body.error.message)) {
        calls.set(key, { to: to.toLowerCase(), data: data.toLowerCase(), revert: true });
        failures.delete(key);
      } else {
        failures.set(key, body?.error?.message ?? `HTTP ${res.status}`);
      }
      return res;
    }
    const [address, slot] = request.params as [string, string];
    const key = `${address.toLowerCase()}:${slot.toLowerCase()}`;
    storage.set(key, typeof body?.result === 'string' ? body.result.toLowerCase() : 'unsupported');
    return res;
  };
  return { fetch: recording as typeof fetch, calls, storage, failures };
}

async function readJson<T>(file: string): Promise<T> {
  return JSON.parse(await readFile(path.join(ROOT, file), 'utf8')) as T;
}

const laneSelectors = (row: RowReading) => (row.status === 'read' && 'value' in row.settings.lanes ? row.settings.lanes.value.map((l) => l.remoteChainSelector) : []);

type RecordedAccount = { address: string; owner: string; data: string } | null;

const recordAccount = (address: string, account: SolanaAccount | null, keepBytes?: number): RecordedAccount =>
  account === null ? null : { address, owner: account.owner, data: Buffer.from(keepBytes === undefined ? account.data : account.data.subarray(0, keepBytes)).toString('base64') };

/**
 * Finds a Solana mint's registry entry, lookup table, pool and lanes, then reads every account the decoders need in one
 * getMultipleAccounts call, so the fixture is one slot's snapshot. Lanes are the chain configs that exist among every
 * CCIP selector; ProgramData keeps only its header, as the program's code follows it.
 */
async function recordSolana(rpcUrl: string, mint: string, name: string): Promise<void> {
  const deps: HttpDeps = { fetch, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)), clock: () => Date.now() };
  const read = async (keys: string[]) => (await getMultipleAccounts(deps, rpcUrl, keys)).accounts;
  const dataOf = (account: SolanaAccount | null | undefined, what: string) => {
    if (!account) throw new Error(`${mint}: no ${what} account`);
    return account.data;
  };

  const registryAddress = tokenAdminRegistryAddress(mint);
  const registry = decodeTokenAdminRegistry(dataOf((await read([registryAddress]))[0], 'TokenAdminRegistry'));
  if (registry.lookupTable === null) throw new Error(`${mint}: the registry entry names no lookup table, so no pool is set`);
  const table = decodeLookupTable(dataOf((await read([registry.lookupTable]))[0], 'lookup table'));

  const selectors = (await getJson<ChainsAnswer>(CHAINS_URL)).chains.map((c) => c.chainSelector).filter((s) => s !== SOLANA_SELECTOR);
  const lanes: string[] = [];
  for (let i = 0; i < selectors.length; i += SOLANA_BATCH) {
    const batch = selectors.slice(i, i + SOLANA_BATCH);
    const accounts = await read(batch.map((s) => chainConfigAddress(table.poolProgram, mint, s)));
    lanes.push(...batch.filter((_, j) => accounts[j] !== null));
  }

  const laneKeys = lanes.flatMap((s) => [chainConfigAddress(table.poolProgram, mint, s), chainConfigV2Address(table.poolProgram, mint, s), chainConfigOverrideAddress(table.poolProgram, mint, s)]);
  const keys = [registryAddress, registry.lookupTable, table.poolState, table.poolProgram, programDataAddress(table.poolProgram), ...laneKeys];
  if (keys.length > SOLANA_BATCH) throw new Error(`${mint}: ${keys.length} accounts do not fit one getMultipleAccounts call of ${SOLANA_BATCH}`);
  const snapshot = await getMultipleAccounts(deps, rpcUrl, keys);
  const at = (i: number, keepBytes?: number) => recordAccount(keys[i]!, snapshot.accounts[i]!, keepBytes);

  const fixture = {
    recorded: `accounts from ${rpcUrl} on ${new Date().toISOString().slice(0, 10)}, all from one getMultipleAccounts at slot ${snapshot.slot}; lanes are the chain configs that exist among the selectors of ${CHAINS_URL}; ProgramData cut to its ${PROGRAM_DATA_HEADER_BYTES}-byte header`,
    mint,
    slot: snapshot.slot,
    poolProgram: table.poolProgram,
    registry: at(0),
    lookupTable: at(1),
    state: at(2),
    program: at(3),
    programData: at(4, PROGRAM_DATA_HEADER_BYTES),
    lanes: Object.fromEntries(lanes.map((s, j) => [s, { chainConfig: at(5 + 3 * j), chainConfigV2: at(6 + 3 * j), override: at(7 + 3 * j) }])),
  };
  const file = path.join(SOLANA_FIXTURE_DIR, `${name}.json`);
  await mkdir(SOLANA_FIXTURE_DIR, { recursive: true });
  await writeFile(file, `${JSON.stringify(fixture, null, 2)}\n`);
  console.log(`${path.relative(ROOT, file)}: pool ${table.poolState} on program ${table.poolProgram}, ${lanes.length} lanes, slot ${snapshot.slot}`);
}

/** Reads one token on one chain through the Passport reader, one call at a time, and writes every answer it needed. */
async function main(): Promise<void> {
  const [chainName, token, name, solanaRpcUrl] = process.argv.slice(2);
  if (!chainName || !token || !name) throw new Error(USAGE);
  const endpoints = await readJson<Endpoints>('config/endpoints.json');
  if (chainName === SOLANA) return recordSolana(solanaRpcUrl ?? endpoints.rpc[SOLANA]!, token, name);
  const directory = await readJson<Directory>('config/ccip-directory.json');
  const [selector, chain] = Object.entries(directory.chains).find(([, c]) => c.name === chainName) ?? [];
  const rpcUrl = endpoints.rpc[chainName];
  if (!selector || !chain || !rpcUrl) throw new Error(`${chainName} needs an entry in config/ccip-directory.json and config/endpoints.json`);

  const lanes = await getJson<LanesAnswer>(LANES_URL);
  const onRamps = Object.fromEntries(lanes.lanes.filter((l) => l.sourceChainSelector === selector).map((l) => [l.destChainSelector, l.onRampAddress.toLowerCase()]));

  const recorder = recordingFetch();
  const deps: HttpDeps = { fetch: recorder.fetch, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)), clock: () => Date.now() };
  const pinned = await openChain(deps, rpcUrl, { chainId: chain.chainId });
  const [row] = await readPassportChain(deps, { ...pinned, multicall3: false }, { registry: chain.tokenAdminRegistry, onRamps, tokens: [token] });
  if (recorder.failures.size > 0) throw new Error(`calls that failed, so nothing was written:\n${[...recorder.failures].map(([k, v]) => `  ${k}: ${v}`).join('\n')}`);

  const usedOnRamps = Object.fromEntries(laneSelectors(row!).filter((s) => s in onRamps).map((s) => [s, onRamps[s]!]));
  const fixture = {
    recorded: `answers from ${rpcUrl} on ${new Date().toISOString().slice(0, 10)}, every call at block ${pinned.block} (0x${pinned.block.toString(16)}); OnRamps from ${LANES_URL}`,
    chain: chainName,
    selector,
    chainId: chain.chainId,
    block: pinned.block,
    blockHash: pinned.blockHash,
    timestamp: pinned.timestamp,
    registry: chain.tokenAdminRegistry,
    token: token.toLowerCase(),
    pool: row!.status === 'read' ? row!.settings.pool : null,
    poolType: row!.status === 'read' && 'value' in row!.settings.poolType ? row!.settings.poolType.value.typeAndVersion : null,
    onRamps: usedOnRamps,
    calls: [...recorder.calls.values()],
    storage: Object.fromEntries(recorder.storage),
  };
  const file = path.join(FIXTURE_DIR, `${name}.json`);
  await writeFile(file, `${JSON.stringify(fixture, null, 2)}\n`);
  console.log(`${path.relative(ROOT, file)}: ${fixture.poolType ?? 'no pool'} at ${fixture.pool}, block ${pinned.block}, ${fixture.calls.length} calls`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
