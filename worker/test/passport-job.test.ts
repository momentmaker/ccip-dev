import { addDays, base58Decode, METHOD_VERSION, normalizeRegistryToken, passportNotesHash, type NetworkInfo, type PassportCorrection, type PassportNotes, type PassportStatement, type ReviewedModules } from '@ccip-dev/core';
import type { PassportShardFile } from '@ccip-dev/core/public-passport';
import {
  evmCallKey, fakeEvmChain, fakeFetch, fakeSolanaNode, jsonResponse, solanaFixtureAccounts, type EvmHiccup, type FakeRoute, type RecordedCall, type RecordedSolanaAccount, type SolanaPoolFixture,
} from '@ccip-dev/core/testing';
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import directory from '../../config/ccip-directory.json';
import endpoints from '../../config/endpoints.json';
import burnMint151 from '../../packages/core/test/fixtures/passport/pools/ethereum-burn-mint-1.5.1.json';
import noHooks200 from '../../packages/core/test/fixtures/passport/pools/ethereum-lock-release-2.0.0-no-hooks.json';
import noPool from '../../packages/core/test/fixtures/passport/pools/ethereum-no-pool.json';
import principals from '../../packages/core/test/fixtures/passport/principals/ethereum.json';
import solanaPrincipals from '../../packages/core/test/fixtures/passport/principals/solana.json';
import linkOnSolana from '../../packages/core/test/fixtures/passport/solana/link.json';
import { CHAIN_TIME_LIMIT_MS, INVOCATION_READ_WINDOW_MS, RUN_BUDGET_MS, runPassport } from '../src/jobs/passport';
import * as store from '../src/store';
import { harness, readPublic, resetStorage, watchedDb, type Harness } from './helpers';

beforeEach(resetStorage);

interface PoolFixture {
  registry: string;
  token: string;
  pool: string | null;
  onRamps: Record<string, string>;
  calls: ({ to: string; data: string; result: string } | { to: string; data: string; revert: boolean })[];
  storage: Record<string, string>;
}

const BURN_MINT = burnMint151 as unknown as PoolFixture;
const NO_HOOKS = noHooks200 as unknown as PoolFixture;
const NO_POOL = noPool as unknown as PoolFixture;

const net = (name: string, chainSelector: string, chainId: string, chainFamily = 'EVM'): NetworkInfo => ({ name, displayName: name, chainSelector, chainId, chainFamily, environment: 'mainnet' });
const ETHEREUM = net('ethereum-mainnet', '5009297550715157269', '1');
const BASE = net('ethereum-mainnet-base-1', '15971525489660198786', '8453');
const ARBITRUM = net('ethereum-mainnet-arbitrum-1', '4949039107694359620', '42161');
const NOWHERE = net('nowhere-mainnet', '1111111111111111111', '777');

const RPC: Record<string, string> = endpoints.rpc;
const PROOFS: Record<string, string> = endpoints.proofs;
const REGISTRY = directory.chains as Record<string, { tokenAdminRegistry: string }>;
const LANES_URL = 'https://api.ccip.chain.link/v2/lanes';

/** Safe 1.3.0, two of three, with its probes recorded in the principals fixture. */
const SAFE = '0x62c212084ed4d2c1451c2e778f8ea9a15a47616b';
const WALLET = '0xd4d23209aae8630bf386b7393763a5b7865e57cb';
const RECORDED_OWNER = 'ecf08409a5e35aa58a887cf892c6af6648727281';
const BLOCK = 26_478_300;
const GROUP = '1e5901c9-23ca-5cde-b023-63d82251fe7f';

const D1 = '2026-11-24';
const D2 = '2026-11-25';
const D3 = '2026-11-26';
const D4 = '2026-11-27';
/** Eight days after the seeded rows were last listed, and eight days later still. */
const DELISTED = '2026-12-01';
const RELISTED = '2026-12-09';
const at = (day: string, hour = 1) => `${day}T${String(hour).padStart(2, '0')}:00:00.000Z`;

const word = (address: string) => address.slice(2).padStart(64, '0');

function recorded(fixture: PoolFixture, registry = fixture.registry): Record<string, RecordedCall> {
  return Object.fromEntries(fixture.calls.map((c) => [evmCallKey(c.to === fixture.registry ? registry : c.to, c.data), 'result' in c ? (c.result as RecordedCall) : 'revert']));
}

/** The 1.5.1 BurnMint pool with its registry administrator a 2-of-3 Safe and its owner as given. */
function burnMintCalls(owner: string): Record<string, RecordedCall> {
  const calls = Object.fromEntries(Object.entries(recorded(BURN_MINT)).map(([k, v]) => [k, v.replaceAll(RECORDED_OWNER, SAFE.slice(2)) as RecordedCall]));
  return { ...calls, ...(principals.calls as Record<string, RecordedCall>), [evmCallKey(BURN_MINT.pool!, '0x8da5cb5b')]: `0x${word(owner)}` };
}

interface ChainSpec {
  chain: NetworkInfo;
  calls: Record<string, RecordedCall>;
  storage?: Record<string, string>;
  code?: Record<string, string>;
  storageRoots?: Record<string, string>;
  chainId?: number;
  hiccups?: Partial<Record<string, EvmHiccup[]>>;
  onRequest?: (method: string, url: string) => void;
  blockAt?: string;
}

/** One chain's endpoint at its URL in config/endpoints.json, its blocks stamped `blockAt`, or 00:30 UTC on `day`. */
function chainRoute(spec: ChainSpec, day: string): FakeRoute {
  const fake = fakeEvmChain({
    chainId: spec.chainId ?? Number(spec.chain.chainId),
    latest: BLOCK + 12,
    timestamp: Date.parse(spec.blockAt ?? `${day}T00:30:00.000Z`) / 1000,
    calls: spec.calls,
    code: { ...principals.code, ...spec.code },
    storage: spec.storage,
    storageRoots: spec.storageRoots,
    hiccups: spec.hiccups,
  });
  return (url, init) => {
    if (url !== RPC[spec.chain.name] && url !== PROOFS[spec.chain.name]) return undefined;
    spec.onRequest?.((JSON.parse(String(init?.body)) as { method: string }).method, url);
    return fake(url, init);
  };
}

function lanesRoute(onRamps: Record<string, Record<string, string>>): FakeRoute {
  const lanes = Object.entries(onRamps).flatMap(([source, byDest]) =>
    Object.entries(byDest).map(([dest, onRamp]) => ({ sourceChainSelector: source, destChainSelector: dest, onRampAddress: onRamp, offRampAddress: '0x0', version: '2.0.0', status: 'OPERATIONAL' })));
  return (url) => (url === LANES_URL ? jsonResponse({ lanes }) : undefined);
}

interface SeedToken {
  chain: NetworkInfo;
  address: string;
  group?: string;
  symbol?: string;
  seenAt?: string;
}

async function seed(chains: NetworkInfo[], tokens: SeedToken[]): Promise<void> {
  await store.upsertChains(env.DB, chains, '2026-10-01T00:00:00.000Z');
  for (const t of tokens) {
    const token = normalizeRegistryToken({ chainSelector: t.chain.chainSelector, address: t.address, symbol: t.symbol ?? 'BMT', name: `${t.symbol ?? 'BMT'} Token`, decimals: 18, groupId: t.group ?? GROUP });
    await store.upsertTokens(env.DB, [token], t.seenAt ?? '2026-11-23T00:00:00.000Z');
  }
}

const ON = { PASSPORT: 'on', PASSPORT_PUBLIC: 'off', PASSPORT_SOLANA: 'off' };

interface Run {
  alerts: Harness['alerts'];
  urls: string[];
}

interface RunOptions {
  passportNotes?: PassportNotes;
  reviewedModules?: ReviewedModules;
  db?: D1Database;
  sleep?: (ms: number) => Promise<void>;
  clock?: () => number;
  /** How long the cron invocation's earlier jobs ran before Passport starts. */
  startsAfter?: number;
  archive?: R2Bucket;
}

/** One hourly run at `iso`; `advance` moves the run's clock, as a slow endpoint would. */
async function run(iso: string, routes: (advance: (ms: number) => void) => FakeRoute[], switches: Record<string, string> = ON, options: RunOptions = {}): Promise<Run> {
  let now = Date.parse(iso);
  let h: Harness | null = null;
  const advance = (ms: number) => {
    now += ms;
    h?.setNow(new Date(now).toISOString());
  };
  const f = fakeFetch(...routes(advance));
  const { startsAfter = 0, archive, ...harnessOptions } = options;
  h = harness({ now: iso, fetch: f, env: { ...switches, ...(archive === undefined ? {} : { ARCHIVE: archive }) }, ...harnessOptions });
  advance(startsAfter);
  await runPassport(h.c);
  return { alerts: h.alerts, urls: f.calls.map((c) => c.url) };
}

const ETH_LANES = lanesRoute({ [ETHEREUM.chainSelector]: { ...BURN_MINT.onRamps, ...NO_HOOKS.onRamps } });

/** One daily run against Ethereum holding the BurnMint row with the given owner. */
function burnMintDay(day: string, owner: string, switches: Record<string, string> = ON, hour = 1, options: RunOptions = {}): Promise<Run> {
  return run(at(day, hour), () => [ETH_LANES, chainRoute({ chain: ETHEREUM, calls: burnMintCalls(owner), storage: BURN_MINT.storage }, day)], switches, options);
}

const seedBurnMint = () => seed([ETHEREUM], [{ chain: ETHEREUM, address: BURN_MINT.token }]);

/** The no-pool fixture on another chain: its registry calls moved to that chain's registry. */
const noPoolOn = (chain: NetworkInfo, extra: Partial<ChainSpec> = {}): ChainSpec => ({ chain, calls: recorded(NO_POOL, REGISTRY[chain.chainSelector]!.tokenAdminRegistry), ...extra });
const NO_LANES = lanesRoute({});
const LANES_DOWN: FakeRoute = (url) => (url === LANES_URL ? new Response('', { status: 503 }) : undefined);

const all = async <T>(sql: string, ...params: unknown[]) => (await env.DB.prepare(sql).bind(...params).all<T>()).results;
const meta = (key: string) => store.getMeta(env.DB, key);

interface UnitRow {
  unit: string;
  result: string;
  announced: string | null;
  pending: string | null;
  pending_day: string | null;
  wire: string;
}
const units = () => all<UnitRow>('SELECT unit, result, announced, pending, pending_day, wire FROM passport_units ORDER BY unit');
const changes = () => all<{ chain: string; address: string; day: string; kind: string; detail: string }>('SELECT chain, address, day, kind, detail FROM passport_changes ORDER BY id');
const posts = () => all<{ id: string; day: string; kind: string; group_id: string | null; facts: string; state: string }>('SELECT id, day, kind, group_id, facts, state FROM passport_posts ORDER BY id');
const passportRow = (chain: NetworkInfo, address: string) =>
  env.DB.prepare('SELECT reading, read_day, first_read_day, delisted_day, arrival_day FROM passport_rows WHERE chain = ? AND address = ?')
    .bind(chain.chainSelector, address)
    .first<{ reading: string | null; read_day: string | null; first_read_day: string | null; delisted_day: string | null; arrival_day: string | null }>();
const chainState = (chain: NetworkInfo) =>
  env.DB.prepare('SELECT ok_day, failures, tried_day, attempts FROM passport_chains WHERE chain = ?').bind(chain.chainSelector).first<{ ok_day: string | null; failures: number; tried_day: string | null; attempts: number }>();
const SINGLE_KEY = `single-key/${ETHEREUM.chainSelector}:${BURN_MINT.token}`;
const rpcHosts = (urls: string[]) => [...new Set(urls.filter((u) => u !== LANES_URL))];

describe('runPassport switches', () => {
  it('makes no RPC call and writes nothing with PASSPORT off', async () => {
    // #given
    await seedBurnMint();
    // #when
    const { urls } = await run(at(D1), () => [], { PASSPORT: 'off', PASSPORT_PUBLIC: 'off' });
    // #then
    const counts = await all<{ n: number }>(
      `SELECT (SELECT COUNT(*) FROM passport_chains) + (SELECT COUNT(*) FROM passport_rows) + (SELECT COUNT(*) FROM passport_units)
        + (SELECT COUNT(*) FROM passport_changes) + (SELECT COUNT(*) FROM passport_posts) + (SELECT COUNT(*) FROM meta WHERE key LIKE 'passport:%') AS n`,
    );
    expect({ urls, written: counts[0]!.n }).toEqual({ urls: [], written: 0 });
  });

  it('stores readings and results with PASSPORT dry', async () => {
    // #given
    await seedBurnMint();
    // #when
    await burnMintDay(D1, SAFE, { PASSPORT: 'dry', PASSPORT_PUBLIC: 'on' });
    // #then
    const singleKey = (await units()).find((u) => u.unit === SINGLE_KEY)!;
    expect({ readDay: (await passportRow(ETHEREUM, BURN_MINT.token))?.read_day, singleKey: JSON.parse(singleKey.result).value }).toEqual({ readDay: D1, singleKey: 'clear' });
  });

  it.each([
    ['dry', 'on', 'seeded'],
    ['on', 'off', 'seeded'],
    ['on', 'drafts', 'due'],
    ['on', 'on', 'due'],
  ])('with PASSPORT %s and PASSPORT_PUBLIC %s, a post record is %s', async (passport, publicPosts, state) => {
    // #given
    await seedBurnMint();
    const switches = { PASSPORT: passport, PASSPORT_PUBLIC: publicPosts };
    await burnMintDay(D1, SAFE, switches);
    await burnMintDay(D2, WALLET, switches);
    // #when
    await burnMintDay(D3, WALLET, switches);
    // #then
    expect((await posts()).map((p) => p.state)).toEqual([state]);
  });

  it('covers AE6: the first run with PASSPORT on clears a dry run, sets passport:since and announces every result without a post', async () => {
    // #given
    await seedBurnMint();
    await burnMintDay(D1, WALLET, { PASSPORT: 'dry', PASSPORT_PUBLIC: 'off' });
    // #when
    await burnMintDay(D2, SAFE);
    // #then
    const stored = await units();
    expect({
      since: await meta('passport:since'),
      logDays: [...new Set((await changes()).map((c) => c.day))],
      logKinds: [...new Set((await changes()).map((c) => c.kind))],
      unannounced: stored.filter((u) => u.announced !== JSON.parse(u.result).value).map((u) => u.unit),
      posts: await posts(),
    }).toEqual({ since: D2, logDays: [D2], logKinds: ['first-reading'], unannounced: [], posts: [] });
  });
});

describe('runPassport readings and log', () => {
  it("logs an owner that changes between two days once, with the old and new address and the block's UTC day", async () => {
    // #given
    await seedBurnMint();
    await burnMintDay(D1, SAFE);
    // #when
    await burnMintDay(D2, WALLET);
    // #then
    const settings = (await changes()).filter((c) => c.kind === 'setting').map((c) => ({ day: c.day, address: c.address, detail: JSON.parse(c.detail) }));
    expect(settings).toEqual([
      { day: D2, address: BURN_MINT.token, detail: { setting: 'parties.poolOwner', from: { state: 'address', address: SAFE }, to: { state: 'address', address: WALLET } } },
    ]);
  });

  it('writes no log row for a reading identical to the stored one', async () => {
    // #given
    await seedBurnMint();
    await burnMintDay(D1, SAFE);
    const before = await changes();
    // #when
    await burnMintDay(D2, SAFE);
    // #then
    expect(await changes()).toEqual(before);
  });

  it('stores the first reading whole in the log, with its parties classified', async () => {
    // #given
    await seedBurnMint();
    // #when
    await burnMintDay(D1, SAFE);
    // #then
    const first = JSON.parse((await changes()).find((c) => c.kind === 'first-reading')!.detail);
    expect({ readOn: first.readOn, pool: first.settings.pool, safe: first.parties[SAFE] }).toEqual({
      readOn: D1,
      pool: BURN_MINT.pool,
      safe: { kind: 'safe', signers: 2, safe: { singleton: '0xd9db270c1b5e3bd161e8c8503c55ceabee709552', release: '1.3.0', threshold: 2, owners: 3 } },
    });
  });

  it('keeps the stored reading of a row whose pool calls fail, updates the chain\'s other rows, and names the row in one alert', async () => {
    // #given
    await seed([ETHEREUM], [{ chain: ETHEREUM, address: BURN_MINT.token }, { chain: ETHEREUM, address: NO_HOOKS.token, group: 'other-group', symbol: 'NHK' }]);
    const both = (owner: RecordedCall) => ({ ...recorded(NO_HOOKS), ...burnMintCalls(SAFE), [evmCallKey(BURN_MINT.pool!, '0x8da5cb5b')]: owner });
    const storage = { ...BURN_MINT.storage, ...NO_HOOKS.storage };
    await run(at(D1), () => [ETH_LANES, chainRoute({ chain: ETHEREUM, calls: both(`0x${word(SAFE)}`), storage }, D1)]);
    // #when
    const { alerts } = await run(at(D2), () => [ETH_LANES, chainRoute({ chain: ETHEREUM, calls: both('burn'), storage }, D2)]);
    // #then
    const callAlerts = alerts.filter((a) => a.signature.startsWith('passport-calls'));
    expect({
      failedRow: (await passportRow(ETHEREUM, BURN_MINT.token))?.read_day,
      otherRow: (await passportRow(ETHEREUM, NO_HOOKS.token))?.read_day,
      alerts: callAlerts.length,
      named: callAlerts[0]?.text.includes(BURN_MINT.token),
    }).toEqual({ failedRow: D1, otherRow: D2, alerts: 1, named: true });
  });

  it('treats a chain answering the wrong chain id as a failed reading and stores nothing', async () => {
    // #given
    await seed([ETHEREUM], [{ chain: ETHEREUM, address: NO_POOL.token }]);
    // #when
    await run(at(D1), () => [NO_LANES, chainRoute(noPoolOn(ETHEREUM, { chainId: 10 }), D1)]);
    // #then
    expect({ row: await passportRow(ETHEREUM, NO_POOL.token), log: await changes(), state: await chainState(ETHEREUM) }).toEqual({
      row: null,
      log: [],
      state: { ok_day: null, failures: 0, tried_day: D1, attempts: 1 },
    });
  });

  it('makes no RPC call for a chain with no endpoint and marks its rows "not readable" with that reason', async () => {
    // #given
    await seed([NOWHERE], [{ chain: NOWHERE, address: NO_POOL.token }]);
    // #when
    const { urls } = await run(at(D1), () => []);
    // #then
    const result = JSON.parse((await units()).find((u) => u.unit === `single-key/${NOWHERE.chainSelector}:${NO_POOL.token}`)!.result);
    expect({ urls, value: result.value, reason: result.reason }).toEqual({ urls: [], value: 'not readable', reason: 'no-endpoint' });
  });

  it('does not read a row the registry last listed eight days ago, marks it "no longer listed" and keeps its stored results', async () => {
    // #given
    await seed([ETHEREUM], [{ chain: ETHEREUM, address: NO_POOL.token }]);
    await run(at(D1), () => [NO_LANES, chainRoute(noPoolOn(ETHEREUM), D1)]);
    const stored = await units();
    // #when
    const { urls } = await run(at(DELISTED), () => []);
    // #then
    expect({ urls, delisted: (await passportRow(ETHEREUM, NO_POOL.token))?.delisted_day, units: await units() }).toEqual({ urls: [], delisted: DELISTED, units: stored });
  });

  it('posts nothing for a standing flag when a row no longer listed for eight days is listed again', async () => {
    // #given a single-wallet owner flagged and announced at launch, then the row unlisted from DELISTED to RELISTED
    await seedBurnMint();
    await burnMintDay(D1, WALLET);
    await run(at(DELISTED), () => []);
    await run(at(addDays(RELISTED, -1)), () => []);
    await seed([ETHEREUM], [{ chain: ETHEREUM, address: BURN_MINT.token, seenAt: `${RELISTED}T00:00:00.000Z` }]);
    // #when
    for (const day of [RELISTED, addDays(RELISTED, 1), addDays(RELISTED, 2)]) await burnMintDay(day, WALLET);
    // #then
    expect({ delisted: (await passportRow(ETHEREUM, BURN_MINT.token))?.delisted_day, posts: await posts() }).toEqual({ delisted: null, posts: [] });
  });
});

describe('runPassport reviewed Safe modules', () => {
  const MODULE = '0xed5bd8416d59b05dd643f334dc9c858abe67b973';
  const MASTERCOPY = '0x9646fdad06d3e24444381f44362a3b0eb343d337';
  const PINNED_ROOT = `0x${'ab'.repeat(32)}`;
  const READ_ROOT = `0x${'cd'.repeat(32)}`;
  const PINS: ReviewedModules = { 1: { [MODULE]: { mastercopy: MASTERCOPY, storageRoot: PINNED_ROOT, reviewBlock: BLOCK - 100, reviewDate: D1, targets: [] } } };
  const GET_MODULES = `0xcc2f8452${word('0x1')}${word('0xa')}`;
  const modulesAnswer = `0x${word('0x40')}${word('0x1')}${word('0x1')}${word(MODULE)}` as RecordedCall;
  const moduleDay = (day: string, hour: number, reviewedModules: ReviewedModules, root = READ_ROOT, onRequest?: ChainSpec['onRequest']) => run(at(day, hour), () => [ETH_LANES, chainRoute({
    chain: ETHEREUM,
    onRequest,
    calls: { ...burnMintCalls(SAFE), [evmCallKey(SAFE, GET_MODULES)]: modulesAnswer },
    storage: BURN_MINT.storage,
    code: { [MODULE]: `0x363d3d373d3d3d363d73${MASTERCOPY.slice(2)}5af43d82803e903d91602b57fd5bf3` },
    storageRoots: { [MODULE]: root },
  }, day)], ON, { reviewedModules });
  const changedModuleDay = (day: string, hour: number) => moduleDay(day, hour, PINS);
  const moduleAlerts = (alerts: Harness['alerts']) => alerts.filter((a) => a.signature.startsWith('passport-module-changed'));

  it('AE2: alerts once, naming the chain, the module and both roots, when a reviewed module\'s root has changed', async () => {
    // #given
    await seedBurnMint();
    // #when
    const { alerts } = await changedModuleDay(D1, 1);
    // #then
    const sent = moduleAlerts(alerts);
    expect({ alerts: sent.length, named: [ETHEREUM.name, MODULE, PINNED_ROOT, READ_ROOT].every((part) => sent[0]?.text.includes(part)) }).toEqual({ alerts: 1, named: true });
  });

  it('does not repeat the alert in a second run the same day', async () => {
    // #given
    await seedBurnMint();
    await changedModuleDay(D1, 1);
    // #when
    const { alerts } = await changedModuleDay(D1, 2);
    // #then
    expect(moduleAlerts(alerts)).toEqual([]);
  });

  const unreadAlerts = (alerts: Harness['alerts']) => alerts.filter((a) => a.signature.startsWith('passport-module-unread'));

  it("alerts on the second day in a row that a reviewed module's storage root does not read, naming the chain and the module", async () => {
    // #given
    await seedBurnMint();
    const first = await moduleDay(D1, 1, PINS, 'malformed');
    // #when
    const { alerts } = await moduleDay(D2, 1, PINS, 'malformed');
    // #then
    const sent = unreadAlerts(alerts);
    expect({ first: unreadAlerts(first.alerts).length, alerts: sent.length, named: [ETHEREUM.name, MODULE].every((part) => sent[0]?.text.includes(part)) }).toEqual({ first: 0, alerts: 1, named: true });
  });

  it('starts the count again after a day whose storage root reads', async () => {
    // #given
    await seedBurnMint();
    await moduleDay(D1, 1, PINS, 'malformed');
    await moduleDay(D2, 1, PINS, PINNED_ROOT);
    // #when
    const { alerts } = await moduleDay(D3, 1, PINS, 'malformed');
    // #then
    expect(unreadAlerts(alerts)).toEqual([]);
  });

  it("reads a module's storage root only from Ethereum's proof endpoint", async () => {
    // #given
    await seedBurnMint();
    const proofUrls: string[] = [];
    // #when
    await moduleDay(D1, 1, PINS, READ_ROOT, (method, url) => method === 'eth_getProof' && proofUrls.push(url));
    // #then
    expect([...new Set(proofUrls)]).toEqual([PROOFS[ETHEREUM.name]]);
  });

  it('AE5: a single key stored "not readable" under the previous method that reads clear once its module is pinned is re-classified and posts nothing', async () => {
    // #given two days read with no module pinned, stored under the previous method
    await seedBurnMint();
    await moduleDay(D1, 1, {});
    await moduleDay(D2, 1, {});
    await env.DB.prepare(`UPDATE passport_units SET wire = json_set(wire, '$.method', ?) WHERE unit = ?`).bind(METHOD_VERSION - 1, SINGLE_KEY).run();
    const before = JSON.parse((await units()).find((u) => u.unit === SINGLE_KEY)!.result).value;
    // #when the module is pinned with the root it still has
    await moduleDay(D3, 1, PINS, PINNED_ROOT);
    // #then
    const logged = (await changes()).filter((c) => c.kind === 're-classified').map((c) => JSON.parse(c.detail) as { unit: string; from: string; to: string });
    expect({ before, logged: logged.filter((d) => d.unit === SINGLE_KEY), posts: await posts() }).toEqual({
      before: 'not readable',
      logged: [expect.objectContaining({ unit: SINGLE_KEY, from: 'not readable', to: 'clear' })],
      posts: [],
    });
  });
});

describe('runPassport across hourly runs', () => {
  const THREE = [ETHEREUM, BASE, ARBITRUM];
  const threeChains = () => seed(THREE, THREE.map((chain) => ({ chain, address: NO_POOL.token })));

  it('stores the cursor when a run hits its budget after two chains, and the next run starts at the third chain', async () => {
    // #given
    await threeChains();
    const step = (RUN_BUDGET_MS - CHAIN_TIME_LIMIT_MS) / 2 + 5_000;
    const routes = (day: string) => (advance: (ms: number) => void) => [
      NO_LANES,
      ...THREE.map((chain) => chainRoute(noPoolOn(chain, { onRequest: (m) => m === 'eth_chainId' && advance(step) }), day)),
    ];
    // #when
    const first = await run(at(D1), routes(D1));
    const second = await run(at(D1, 2), routes(D1));
    // #then
    const firstHosts = rpcHosts(first.urls);
    expect({
      first: firstHosts.length,
      second: rpcHosts(second.urls),
      evaluated: await meta('passport:evaluated'),
    }).toEqual({ first: 2, second: THREE.map((c) => RPC[c.name]!).filter((u) => !firstHosts.includes(u)), evaluated: D1 });
  });

  it("leaves at least 150 ms between the starts of two requests to a chain's endpoint", async () => {
    // #given
    await seed([ETHEREUM], [{ chain: ETHEREUM, address: NO_POOL.token }]);
    let clockMs = 0;
    const starts: number[] = [];
    const sleep = async (ms: number) => {
      clockMs += ms;
    };
    // #when
    await run(at(D1), () => [NO_LANES, chainRoute(noPoolOn(ETHEREUM, { onRequest: () => starts.push(clockMs) }), D1)], ON, { sleep, clock: () => clockMs });
    // #then
    const gaps = starts.slice(1).map((start, i) => start - starts[i]!);
    expect({ read: (await chainState(ETHEREUM))?.ok_day, requests: starts.length > 5, closest: Math.min(...gaps) }).toEqual({ read: D1, requests: true, closest: 150 });
  });

  it('does no reading in a run after the day was evaluated', async () => {
    // #given
    await seed([ETHEREUM], [{ chain: ETHEREUM, address: NO_POOL.token }]);
    await run(at(D1), () => [NO_LANES, chainRoute(noPoolOn(ETHEREUM), D1)]);
    // #when
    const later = await run(at(D1, 2), () => [NO_LANES, chainRoute(noPoolOn(ETHEREUM), D1)]);
    // #then
    expect(later.urls).toEqual([]);
  });

  it('tries a chain whose endpoint times out once more in a later run, then keeps its reading and read day and counts one failure', async () => {
    // #given
    await seed([ETHEREUM], [{ chain: ETHEREUM, address: NO_POOL.token }]);
    await run(at(D1), () => [NO_LANES, chainRoute(noPoolOn(ETHEREUM), D1)]);
    const stored = await passportRow(ETHEREUM, NO_POOL.token);
    const timingOut = () => [NO_LANES, chainRoute(noPoolOn(ETHEREUM, { hiccups: { eth_chainId: ['timeout', 'timeout', 'timeout'] } }), D2)];
    await run(at(D2), timingOut);
    const afterFirst = await chainState(ETHEREUM);
    // #when
    const second = await run(at(D2, 2), timingOut);
    // #then
    expect({
      afterFirst: afterFirst?.failures,
      retried: rpcHosts(second.urls),
      failures: (await chainState(ETHEREUM))?.failures,
      row: await passportRow(ETHEREUM, NO_POOL.token),
    }).toEqual({ afterFirst: 0, retried: [RPC[ETHEREUM.name]], failures: 1, row: stored });
  });

  it('starts no chain once less than its time limit remains of the invocation\'s reading window', async () => {
    // #given
    await seed([ETHEREUM], [{ chain: ETHEREUM, address: NO_POOL.token }]);
    // #when
    const late = await run(at(D1), () => [NO_LANES, chainRoute(noPoolOn(ETHEREUM), D1)], ON, { startsAfter: INVOCATION_READ_WINDOW_MS - CHAIN_TIME_LIMIT_MS + 1_000 });
    // #then
    expect({ hosts: rpcHosts(late.urls), state: await chainState(ETHEREUM) }).toEqual({ hosts: [], state: null });
  });

  it('starts a chain when a whole time limit remains of the invocation\'s reading window', async () => {
    // #given
    await seed([ETHEREUM], [{ chain: ETHEREUM, address: NO_POOL.token }]);
    // #when
    const late = await run(at(D1), () => [NO_LANES, chainRoute(noPoolOn(ETHEREUM), D1)], ON, { startsAfter: INVOCATION_READ_WINDOW_MS - CHAIN_TIME_LIMIT_MS });
    // #then
    expect(rpcHosts(late.urls)).toEqual([RPC[ETHEREUM.name]]);
  });

  it('fails a chain for the day when its reading runs past its time limit, and moves on to the next chain', async () => {
    // #given
    await seed([ETHEREUM, BASE], [ETHEREUM, BASE].map((chain) => ({ chain, address: NO_POOL.token })));
    const routes = (advance: (ms: number) => void) => [
      NO_LANES,
      chainRoute(noPoolOn(ETHEREUM, { onRequest: (m) => m === 'eth_getBlockByNumber' && advance(CHAIN_TIME_LIMIT_MS + 1_000) }), D1),
      chainRoute(noPoolOn(BASE), D1),
    ];
    const first = await run(at(D1), routes);
    // #when
    const second = await run(at(D1, 2), routes);
    // #then
    expect({
      first: rpcHosts(first.urls),
      second: rpcHosts(second.urls),
      ethereum: await chainState(ETHEREUM),
      ethereumRow: await passportRow(ETHEREUM, NO_POOL.token),
    }).toEqual({
      first: [RPC[ETHEREUM.name]],
      second: [RPC[BASE.name]],
      ethereum: { ok_day: null, failures: 1, tried_day: D1, attempts: 2 },
      ethereumRow: null,
    });
  });

  it('alerts once with the chain name when a chain fails on three days, and resets the count on a later success', async () => {
    // #given
    await seed([ETHEREUM], [{ chain: ETHEREUM, address: NO_POOL.token }]);
    const down = (day: string) => () => [NO_LANES, chainRoute(noPoolOn(ETHEREUM, { hiccups: { eth_chainId: [500, 500, 500] } }), day)];
    const alerts: Harness['alerts'] = [];
    for (const day of [D1, D2, D3]) {
      for (const hour of [1, 2]) alerts.push(...(await run(at(day, hour), down(day))).alerts);
    }
    // #when
    await run(at(D4), () => [NO_LANES, chainRoute(noPoolOn(ETHEREUM), D4)]);
    // #then
    const chainAlerts = alerts.filter((a) => a.signature.startsWith('passport-chain'));
    expect({ alerts: chainAlerts.length, named: chainAlerts[0]?.text.includes(ETHEREUM.name), failures: (await chainState(ETHEREUM))?.failures }).toEqual({ alerts: 1, named: true, failures: 0 });
  });

  it('skips a chain whose pinned block is from the day before without using a try, and a later run that day reads it as the baseline', async () => {
    // #given
    await seedBurnMint();
    await run(at(D1), () => [ETH_LANES, chainRoute({ chain: ETHEREUM, calls: burnMintCalls(WALLET), storage: BURN_MINT.storage, blockAt: '2026-11-23T23:30:00.000Z' }, D1)]);
    const skipped = { row: await passportRow(ETHEREUM, BURN_MINT.token), state: await chainState(ETHEREUM), evaluated: await meta('passport:evaluated') };
    // #when
    await burnMintDay(D1, WALLET, ON, 2);
    await burnMintDay(D2, WALLET);
    await burnMintDay(D3, WALLET);
    // #then
    expect({ skipped, firstRead: (await passportRow(ETHEREUM, BURN_MINT.token))?.first_read_day, posts: await posts() }).toEqual({
      skipped: { row: null, state: null, evaluated: null },
      firstRead: D1,
      posts: [],
    });
  });

  it('evaluates what it has at 22:00 UTC with chains untried, and alerts that the day is incomplete', async () => {
    // #given
    await seed([ETHEREUM, BASE], [ETHEREUM, BASE].map((chain) => ({ chain, address: NO_POOL.token })));
    // #when
    const { alerts } = await run(at(D1, 22), (advance) => [
      NO_LANES,
      chainRoute(noPoolOn(ETHEREUM, { onRequest: (m) => m === 'eth_chainId' && advance(RUN_BUDGET_MS - CHAIN_TIME_LIMIT_MS + 1_000) }), D1),
      chainRoute(noPoolOn(BASE), D1),
    ]);
    // #then
    const incomplete = alerts.filter((a) => a.signature === 'passport-incomplete');
    expect({ evaluated: await meta('passport:evaluated'), alerts: incomplete.length, named: incomplete[0]?.text.includes(BASE.name) }).toEqual({ evaluated: D1, alerts: 1, named: true });
  });

  it('still evaluates at 22:00 UTC when the lanes endpoint is down and no lane list is stored', async () => {
    // #given
    await seed([ETHEREUM], [{ chain: ETHEREUM, address: NO_POOL.token }]);
    // #when
    const { alerts } = await run(at(D1, 22), () => [LANES_DOWN, chainRoute(noPoolOn(ETHEREUM), D1)]);
    // #then
    const incomplete = alerts.filter((a) => a.signature === 'passport-incomplete');
    expect({
      evaluated: await meta('passport:evaluated'),
      incompleteNamesEthereum: incomplete[0]?.text.includes(ETHEREUM.name),
      lanesAlert: alerts.some((a) => a.signature === 'passport-lanes'),
    }).toEqual({ evaluated: D1, incompleteNamesEthereum: true, lanesAlert: true });
  });

  it('reads with the last stored lane list when the lanes endpoint is down', async () => {
    // #given
    await seed([ETHEREUM], [{ chain: ETHEREUM, address: NO_POOL.token }]);
    await run(at(D1), () => [NO_LANES, chainRoute(noPoolOn(ETHEREUM), D1)]);
    // #when
    const { alerts } = await run(at(D2), () => [LANES_DOWN, chainRoute(noPoolOn(ETHEREUM), D2)]);
    // #then
    expect({ okDay: (await chainState(ETHEREUM))?.ok_day, lanesAlert: alerts.some((a) => a.signature === 'passport-lanes') }).toEqual({ okDay: D2, lanesAlert: true });
  });
});

describe('runPassport evaluation', () => {
  it('alerts once, naming the token and the change, when a result goes pending', async () => {
    // #given
    await seedBurnMint();
    await burnMintDay(D1, SAFE);
    // #when
    const { alerts } = await burnMintDay(D2, WALLET);
    // #then
    const pending = alerts.filter((a) => a.signature === 'passport-pending');
    expect({ alerts: pending.length, token: pending[0]?.text.includes('BMT'), change: pending[0]?.text.includes(`${SINGLE_KEY}: clear → flagged`) }).toEqual({ alerts: 1, token: true, change: true });
  });

  it('sends no pending alert for a result that would confirm without a post', async () => {
    // #given an owner the reader does not identify, so the single key is announced "not readable"
    await seedBurnMint();
    await burnMintDay(D1, '0xf433c2a2d6facecdd9edd7b8ce9ceaab96f41866');
    // #when the owner becomes a Safe and the result goes pending as clear
    const { alerts } = await burnMintDay(D2, SAFE);
    // #then
    expect(alerts.filter((a) => a.signature === 'passport-pending')).toEqual([]);
  });

  it('covers AE2: a single key on two days shows the flag on the first and raises it in one post record on the second', async () => {
    // #given
    await seedBurnMint();
    await burnMintDay(D1, SAFE);
    await burnMintDay(D2, WALLET);
    const flaggedOnD2 = JSON.parse((await units()).find((u) => u.unit === SINGLE_KEY)!.result).value;
    const postsOnD2 = await posts();
    // #when
    await burnMintDay(D3, WALLET);
    // #then
    const [record] = await posts();
    expect({ flaggedOnD2, postsOnD2, id: record?.id, changes: JSON.parse(record!.facts).changes }).toEqual({
      flaggedOnD2: 'flagged',
      postsOnD2: [],
      id: `${D3}-${GROUP}`,
      changes: [{ kind: 'raised', day: D3, correction: false, groupId: GROUP, unit: SINGLE_KEY }],
    });
  });

  it('leaves one set of log rows and post records when the day is evaluated twice', async () => {
    // #given a lane result stored under an older method version, so the day logs a re-classification
    await seedBurnMint();
    await burnMintDay(D1, SAFE);
    await burnMintDay(D2, WALLET);
    const lane = (await units()).find((u) => u.unit.startsWith('rate-limit/'))!.unit;
    await env.DB.prepare(`UPDATE passport_units SET wire = json_set(wire, '$.method', 0, '$.result', 'clear', '$.announced', 'clear') WHERE unit = ?`).bind(lane).run();
    await burnMintDay(D3, WALLET);
    const once = { log: await changes(), posts: await posts() };
    // #when
    await store.setMeta(env.DB, 'passport:evaluated', null);
    await burnMintDay(D3, WALLET, ON, 2);
    // #then
    const twice = { log: await changes(), posts: await posts() };
    expect({ reclassified: twice.log.filter((c) => c.kind === 're-classified').length, same: twice }).toEqual({ reclassified: 1, same: once });
  });

  it('confirms a readable token that arrives after launch on its second agreeing reading, in one post that a second evaluation that day does not repeat', async () => {
    // #given the record starts on D1 and the BurnMint row, its owner a single wallet, is first listed on D2
    await run(at(D1), () => []);
    await seed([ETHEREUM], [{ chain: ETHEREUM, address: BURN_MINT.token, seenAt: `${D2}T00:30:00.000Z` }]);
    const row = `${ETHEREUM.chainSelector}:${BURN_MINT.token}`;
    const flags = [...['11344663589394136015', '124615329519749607', '15971525489660198786', '4426351306075016396', '4949039107694359620', '8481857512324358265'].map((remote) => `rate-limit/${row}/${remote}`), SINGLE_KEY];
    const arrivalOf = () => env.DB.prepare('SELECT arrival, arrival_day FROM passport_rows WHERE chain = ? AND address = ?').bind(ETHEREUM.chainSelector, BURN_MINT.token).first<{ arrival: string; arrival_day: string | null }>();
    const unmatched: PassportNotes = {
      statements: [],
      corrections: [{ chain: ETHEREUM.name, token: BURN_MINT.token.toLowerCase(), check: 'single-key', remoteChain: null, remoteToken: null, basis: 'ffffffffffffffff', value: 'clear', reason: 'multi-signer', correctedOn: D3 }],
    };
    await burnMintDay(D2, WALLET);
    const firstReading = { row: await arrivalOf(), announced: [...new Set((await units()).map((u) => u.announced))], posts: await posts() };
    // #when
    await burnMintDay(D3, WALLET);
    const confirmed = { row: await arrivalOf(), posts: (await posts()).map((p) => JSON.parse(p.facts)) };
    await run(at(D3, 2), () => [], ON, { passportNotes: unmatched });
    // #then
    expect({
      firstReading,
      confirmed,
      again: { notes: await meta('passport:notes'), row: await arrivalOf(), posts: (await posts()).map((p) => JSON.parse(p.facts)) },
    }).toEqual({
      firstReading: { row: { arrival: JSON.stringify([{ day: D2, flags }]), arrival_day: null }, announced: [null], posts: [] },
      confirmed: {
        row: { arrival: JSON.stringify([{ day: D2, flags }, { day: D3, flags }]), arrival_day: D3 },
        posts: [{
          id: `${D3}-${GROUP}`, day: D3, kind: 'token', groupId: GROUP, name: 'BMT Token (BMT)', changes: [],
          arrivals: [{ kind: 'new token', groupId: GROUP, chains: [{ row, chain: ETHEREUM.chainSelector, readable: true, flags }], otherChainFlags: 0 }],
        }],
      },
      again: { notes: passportNotesHash(unmatched), row: confirmed.row, posts: confirmed.posts },
    });
  });

  it('alerts once with the count on a day that reaches the post cap', async () => {
    // #given eleven tokens first seen after launch on a chain no endpoint reads, so each arrives unreadable
    await seed([NOWHERE], [{ chain: NOWHERE, address: NO_POOL.token }]);
    await run(at(D1), () => []);
    const late = Array.from({ length: 11 }, (_, i) => ({ chain: NOWHERE, address: `0x${(i + 1).toString(16).padStart(40, '0')}`, group: `group-${i}`, seenAt: `${D2}T00:30:00.000Z` }));
    await seed([NOWHERE], late);
    await run(at(D2), () => []);
    // #when
    const { alerts } = await run(at(D3), () => []);
    // #then
    const cap = alerts.filter((a) => a.signature === 'passport-cap');
    expect({ alerts: cap.length, count: cap[0]?.text.includes('11 tokens'), records: (await posts()).map((p) => p.kind) }).toEqual({
      alerts: 1,
      count: true,
      records: [...Array.from({ length: 10 }, () => 'token'), 'summary'],
    });
  });
});

describe('runPassport pool pairs', () => {
  const BASE_WORD = word(`0x${BigInt(BASE.chainSelector).toString(16)}`);
  const SUPPORTED_CHAINS = evmCallKey(BURN_MINT.pool!, '0xc4bffe2b');
  /** The Ethereum BurnMint pool, which lists Base, and the 2.0.0 pool on Base, which does not list Ethereum. */
  const ethereumSide = (calls = burnMintCalls(SAFE)): ChainSpec => ({ chain: ETHEREUM, calls, storage: BURN_MINT.storage });
  const baseSide: ChainSpec = { chain: BASE, calls: recorded(NO_HOOKS, REGISTRY[BASE.chainSelector]!.tokenAdminRegistry), storage: NO_HOOKS.storage };
  const LANES = lanesRoute({ [ETHEREUM.chainSelector]: BURN_MINT.onRamps, [BASE.chainSelector]: NO_HOOKS.onRamps });
  const readDay = (day: string, sides: ChainSpec[], hour = 1) => run(at(day, hour), () => [LANES, ...sides.map((s) => chainRoute(s, day))]);
  const seedPair = () => seed([ETHEREUM, BASE], [{ chain: ETHEREUM, address: BURN_MINT.token }, { chain: BASE, address: NO_HOOKS.token }]);
  const pairUnit = async () => (await units()).find((u) => u.unit.startsWith('pool-pointer/') && !u.unit.endsWith(':*'))!;
  const pairState = async () => {
    const u = await pairUnit();
    return { value: JSON.parse(u.result).value, announced: u.announced, pending: u.pending };
  };
  const pairPosts = async () => {
    const key = (await pairUnit()).unit;
    return (await posts()).filter((p) => p.facts.includes(key)).map((p) => ({ day: p.day, changes: JSON.parse(p.facts).changes.filter((c: { unit: string }) => c.unit === key) }));
  };

  /** Ethereum is read alone on D1 and Base alone on D2, so the pair's first reading together is on D3. */
  const readSidesApartThenTogether = async () => {
    await seedPair();
    await readDay(D1, [ethereumSide()], 22);
    await readDay(D2, [baseSide], 22);
    await readDay(D3, [ethereumSide(), baseSide]);
  };

  it('sets the baseline of a pair whose rows were first read on different days on the first day they read together, and never posts it', async () => {
    // #given
    await readSidesApartThenTogether();
    const onD3 = await pairState();
    // #when
    await readDay(D4, [ethereumSide(), baseSide]);
    // #then
    expect({ onD3, posts: await pairPosts() }).toEqual({ onD3: { value: 'flagged', announced: 'flagged', pending: null }, posts: [] });
  });

  it('keeps the baseline of such a pair when the notes change and the day is evaluated again', async () => {
    // #given
    await readSidesApartThenTogether();
    const notes: PassportNotes = {
      statements: [],
      corrections: [{ chain: ETHEREUM.name, token: BURN_MINT.token.toLowerCase(), check: 'single-key', remoteChain: null, remoteToken: null, basis: 'ffffffffffffffff', value: 'clear', reason: 'multi-signer', correctedOn: D3 }],
    };
    // #when
    await run(at(D3, 2), () => [], ON, { passportNotes: notes });
    const again = await pairState();
    const evaluatedWith = await meta('passport:notes');
    await readDay(D4, [ethereumSide(), baseSide]);
    // #then
    expect({ notes: evaluatedWith, again, posts: await pairPosts() }).toEqual({
      notes: passportNotesHash(notes),
      again: { value: 'flagged', announced: 'flagged', pending: null },
      posts: [],
    });
  });

  it('covers AE13: a new lane between rows read before goes pending when its pair is flagged, and raises on the next agreeing reading', async () => {
    // #given both rows read on D1, Ethereum's pool not yet listing Base
    await seedPair();
    const calls = burnMintCalls(SAFE);
    const withoutBase = calls[SUPPORTED_CHAINS]!.replace(BASE_WORD, '').replace(`${'0'.repeat(63)}6`, `${'0'.repeat(63)}5`) as RecordedCall;
    await readDay(D1, [ethereumSide({ ...calls, [SUPPORTED_CHAINS]: withoutBase }), baseSide]);
    const pairsOnD1 = (await units()).filter((u) => u.unit.startsWith('pool-pointer/') && !u.unit.endsWith(':*'));
    await readDay(D2, [ethereumSide(), baseSide]);
    const onD2 = await pairState();
    // #when
    await readDay(D3, [ethereumSide(), baseSide]);
    // #then
    const key = (await pairUnit()).unit;
    expect({ pairsOnD1, onD2, posts: await pairPosts() }).toEqual({
      pairsOnD1: [],
      onD2: { value: 'flagged', announced: null, pending: 'flagged' },
      posts: [{ day: D3, changes: [{ kind: 'raised', day: D3, correction: false, groupId: GROUP, unit: key }] }],
    });
  });
});

describe('runPassport statements and corrections', () => {
  const singleKey = async () => JSON.parse((await units()).find((u) => u.unit === SINGLE_KEY)!.result) as { value: string; reason: string; basis: string; corrected: boolean };
  const announced = async () => (await units()).find((u) => u.unit === SINGLE_KEY)!.announced;
  const correctionLog = async () => (await changes()).filter((c) => c.kind === 'correction').map((c) => ({ day: c.day, address: c.address, detail: JSON.parse(c.detail) }));
  const correcting = (basis: string): PassportNotes => ({
    statements: [],
    corrections: [{ chain: ETHEREUM.name, token: BURN_MINT.token.toLowerCase(), check: 'single-key', remoteChain: null, remoteToken: null, basis, value: 'clear', reason: 'multi-signer', correctedOn: D2 } satisfies PassportCorrection],
  });
  const STATEMENT: PassportStatement = {
    chain: ETHEREUM.name, token: BURN_MINT.token.toLowerCase(), check: 'single-key', remoteChain: null, remoteToken: null, answers: 'flagged',
    text: 'The deployer key moves to a Safe next week.', saidOn: D2, attachedOn: D3, verifiedVia: 'x', verifiedSource: 'example',
  };

  it('covers AE9: a correction with a matching basis changes the result, and the log row is a correction', async () => {
    // #given
    await seedBurnMint();
    await burnMintDay(D1, WALLET);
    const { basis } = await singleKey();
    // #when
    await burnMintDay(D2, WALLET, ON, 1, { passportNotes: correcting(basis) });
    // #then
    const result = await singleKey();
    expect({ value: result.value, corrected: result.corrected, log: await correctionLog() }).toEqual({
      value: 'clear',
      corrected: true,
      log: [{ day: D2, address: BURN_MINT.token, detail: { unit: SINGLE_KEY, from: 'flagged', to: 'clear', basis } }],
    });
  });

  it('covers AE9: a correction that holds on the next reading posts the clearing as a correction', async () => {
    // #given
    await seedBurnMint();
    await burnMintDay(D1, WALLET);
    const notes = correcting((await singleKey()).basis);
    await burnMintDay(D2, WALLET, ON, 1, { passportNotes: notes });
    // #when
    await burnMintDay(D3, WALLET, ON, 1, { passportNotes: notes });
    // #then
    expect({ changes: JSON.parse((await posts())[0]!.facts).changes, log: (await correctionLog()).length }).toEqual({
      changes: [{ kind: 'cleared', day: D3, correction: true, groupId: GROUP, unit: SINGLE_KEY }],
      log: 1,
    });
  });

  it('changes nothing for a correction whose basis no longer matches the reading', async () => {
    // #given
    await seedBurnMint();
    await burnMintDay(D1, WALLET);
    // #when
    await burnMintDay(D2, WALLET, ON, 1, { passportNotes: correcting('ffffffffffffffff') });
    // #then
    const result = await singleKey();
    expect({ value: result.value, corrected: result.corrected, log: await correctionLog() }).toEqual({ value: 'flagged', corrected: false, log: [] });
  });

  it('covers AE7: a statement on a flagged result leaves the result, the announced state and the day\'s post records unchanged', async () => {
    // #given
    await seedBurnMint();
    await burnMintDay(D1, SAFE);
    await burnMintDay(D2, WALLET);
    await burnMintDay(D3, WALLET);
    const before = { units: await units(), posts: await posts() };
    const notes: PassportNotes = { statements: [STATEMENT], corrections: [] };
    // #when
    await run(at(D3, 2), () => [], ON, { passportNotes: notes });
    // #then
    expect({ notes: await meta('passport:notes'), value: (await singleKey()).value, announced: await announced(), units: await units(), posts: await posts() }).toEqual({
      notes: passportNotesHash(notes),
      value: 'flagged',
      announced: 'flagged',
      ...before,
    });
  });

  it('does not evaluate again in an hourly run whose notes are unchanged', async () => {
    // #given
    await seedBurnMint();
    await burnMintDay(D1, WALLET);
    const watched = watchedDb(/FROM tokens ORDER BY chain, address/);
    // #when
    await run(at(D1, 2), () => [], ON, { db: watched.db });
    // #then
    expect(watched.prepared()).toBe(0);
  });

  it('evaluates again in an hourly run whose notes changed after the day was evaluated, with no reading', async () => {
    // #given
    await seedBurnMint();
    await burnMintDay(D1, WALLET);
    const notes = correcting((await singleKey()).basis);
    // #when
    const { urls } = await run(at(D1, 2), () => [], ON, { passportNotes: notes });
    // #then
    expect({ urls, value: (await singleKey()).value, notes: await meta('passport:notes') }).toEqual({ urls: [], value: 'clear', notes: passportNotesHash(notes) });
  });

  it('replaces the day\'s correction log row when the notes change again that day', async () => {
    // #given
    await seedBurnMint();
    await burnMintDay(D1, WALLET);
    await burnMintDay(D2, WALLET);
    const corrected = correcting((await singleKey()).basis);
    await run(at(D2, 2), () => [], ON, { passportNotes: corrected });
    // #when
    await run(at(D2, 3), () => [], ON, { passportNotes: { ...corrected, statements: [STATEMENT] } });
    // #then
    expect((await correctionLog()).map((l) => [l.day, l.detail.from, l.detail.to])).toEqual([[D2, 'flagged', 'clear']]);
  });

  it.each([
    ['reading the registry, before any write', /FROM tokens ORDER BY chain, address/],
    ['replacing the correction log, after the unit rows landed', /DELETE FROM passport_changes WHERE day = \? AND kind = 'correction'/],
  ])('keeps the day\'s correction log row, with its original from, when an evaluation that day dies %s and is run again', async (_case, failAt) => {
    // #given
    await seedBurnMint();
    await burnMintDay(D1, WALLET);
    const corrected = correcting((await singleKey()).basis);
    await burnMintDay(D2, WALLET, ON, 1, { passportNotes: corrected });
    const changedNotes = { ...corrected, statements: [STATEMENT] };
    const failing = watchedDb(failAt, { fail: true });
    await expect(run(at(D2, 2), () => [], ON, { passportNotes: changedNotes, db: failing.db })).rejects.toThrow('D1_ERROR');
    // #when
    await run(at(D2, 3), () => [], ON, { passportNotes: changedNotes });
    // #then
    expect((await correctionLog()).map((l) => [l.day, l.detail.from, l.detail.to])).toEqual([[D2, 'flagged', 'clear']]);
  });

  it('drops the day\'s correction log row when the correction is removed that day', async () => {
    // #given
    await seedBurnMint();
    await burnMintDay(D1, WALLET);
    await run(at(D1, 2), () => [], ON, { passportNotes: correcting((await singleKey()).basis) });
    // #when
    await run(at(D1, 3), () => [], ON, { passportNotes: { statements: [], corrections: [] } });
    // #then
    expect({ value: (await singleKey()).value, log: await correctionLog() }).toEqual({ value: 'flagged', log: [] });
  });
});

describe('runPassport post records evaluated again', () => {
  const basis = async () => (JSON.parse((await units()).find((u) => u.unit === SINGLE_KEY)!.result) as { basis: string }).basis;
  const clearing = (b: string): PassportNotes => ({
    statements: [],
    corrections: [{ chain: ETHEREUM.name, token: BURN_MINT.token.toLowerCase(), check: 'single-key', remoteChain: null, remoteToken: null, basis: b, value: 'clear', reason: 'multi-signer', correctedOn: D3 }],
  });

  /** D3 confirms the single key D2 read, so it writes one post record; a correction later that day clears the result again. */
  async function raisedThenCorrected(claim: (id: string) => Promise<void>) {
    await seedBurnMint();
    await burnMintDay(D1, SAFE);
    await burnMintDay(D2, WALLET);
    await burnMintDay(D3, WALLET);
    const before = await posts();
    await claim(before[0]!.id);
    await run(at(D3, 2), () => [], ON, { passportNotes: clearing(await basis()) });
    return { before, after: await posts() };
  }

  it.each([
    ['sent', '', 'sent:2026-11-26T01:05:00.000Z'],
    ['claimed', '', 'pending:2026-11-26T01:05:00.000Z'],
    ['sent to one output only', '#telegram-preview', 'sent:2026-11-26T01:05:00.000Z'],
  ])('keeps a record whose broadcast was %s exactly as it was', async (_case, suffix, value) => {
    // #when
    const { before, after } = await raisedThenCorrected((id) => store.setMeta(env.DB, `broadcast:passport:${id}${suffix}`, value));
    // #then
    expect({ count: before.length, after }).toEqual({ count: 1, after: before });
  });

  it('replaces a record whose broadcast nobody claimed', async () => {
    // #when
    const { before, after } = await raisedThenCorrected(async () => {});
    // #then
    expect({ count: before.length, after }).toEqual({ count: 1, after: [] });
  });

  it('evaluates again a day holding eleven post records, one of them sent', async () => {
    // #given eleven tokens first seen after launch on a chain no endpoint reads, so each arrives unreadable on D3
    await seed([NOWHERE], [{ chain: NOWHERE, address: NO_POOL.token }]);
    await run(at(D1), () => []);
    const late = Array.from({ length: 11 }, (_, i) => ({ chain: NOWHERE, address: `0x${(i + 1).toString(16).padStart(40, '0')}`, group: `group-${i}`, seenAt: `${D2}T00:30:00.000Z` }));
    await seed([NOWHERE], late);
    await run(at(D2), () => []);
    await run(at(D3), () => []);
    const before = await posts();
    await store.setMeta(env.DB, `broadcast:passport:${before[0]!.id}`, 'sent:2026-11-26T01:05:00.000Z');
    // #when
    await run(at(D3, 2), () => [], ON, { passportNotes: clearing('ffffffffffffffff') });
    // #then
    expect({ count: before.length, after: await posts() }).toEqual({ count: 11, after: before });
  });

  it('keeps the post cap and names no token twice when a correction re-evaluates a day whose summary and flag post went out', async () => {
    // #given a flag raise on BMT and eleven unreadable arrivals on D3: BMT and nine arrivals get records, two share the summary
    await seedBurnMint();
    await burnMintDay(D1, SAFE);
    const late = Array.from({ length: 11 }, (_, i) => ({ chain: NOWHERE, address: `0x${(i + 1).toString(16).padStart(40, '0')}`, group: `group-${String(i).padStart(2, '0')}`, symbol: `T${i}`, seenAt: `${D2}T00:30:00.000Z` }));
    await seed([ETHEREUM, NOWHERE], late);
    await burnMintDay(D2, WALLET);
    await burnMintDay(D3, WALLET);
    const before = await posts();
    const sent = before.filter((p) => p.kind === 'summary' || p.group_id === GROUP);
    for (const p of sent) await store.setMeta(env.DB, `broadcast:passport:${p.id}`, 'sent:2026-11-26T01:05:00.000Z');
    // #when the correction clears BMT's raise, so the day's planning changes
    await run(at(D3, 2), () => [], ON, { passportNotes: clearing(await basis()) });
    // #then
    const after = await posts();
    const groups = after.flatMap((p) => (p.kind === 'token' ? [p.group_id!] : (JSON.parse(p.facts) as { groupIds: string[] }).groupIds));
    expect({
      sentBefore: sent.map((p) => p.kind),
      tokenRecords: after.filter((p) => p.kind === 'token').length,
      summaries: after.filter((p) => p.kind === 'summary').length,
      namedTwice: groups.filter((g, i) => groups.indexOf(g) !== i),
      sentAfter: after.filter((p) => sent.some((s) => s.id === p.id)),
    }).toEqual({ sentBefore: ['token', 'summary'], tokenRecords: 10, summaries: 1, namedTwice: [], sentAfter: sent });
  });
});

describe('runPassport on Solana', () => {
  const SOLANA = net('solana-mainnet', '124615329519749607', '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d', 'SVM');
  const SOLANA_RPC = RPC[SOLANA.name]!;
  const LINK = linkOnSolana as unknown as SolanaPoolFixture;
  const LINK_STATE = 'Gu68eAsbqHG8Jx6yLPWu3JDZEdCUzTFnrTCeRQKEy1br';
  const SOLANA_ON = { ...ON, PASSPORT_SOLANA: 'on' };
  const SOLANA_DRY = { ...ON, PASSPORT_SOLANA: 'dry' };
  const SOLANA_ROW = `${SOLANA.chainSelector}:${LINK.mint}`;

  type RecordedAccounts = Record<string, { owner: string; data: string[] } | null>;
  /** The accounts behind LINK's parties: Chainlink's timelock, its access controllers and its MCMs. */
  const PARTY_ACCOUNTS: Record<string, RecordedSolanaAccount> = Object.fromEntries(
    Object.entries(solanaPrincipals.accounts as RecordedAccounts).flatMap(([address, a]) => (a === null ? [] : [[address, { address, owner: a.owner, data: a.data[0]! }]])),
  );

  const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const base64ToHex = (data: string) => toHex(Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0)));
  const hexToBase64 = (hex: string) => btoa(String.fromCharCode(...hex.match(/../g)!.map((h) => parseInt(h, 16))));

  /** The recorded Ethereum pool names this token and pool on Solana; the fixed one names LINK's mint and State. */
  const ETHEREUM_NAMES_ON_SOLANA = { token: '0a167e7c5296649af23296209c0d921b1f9aa1bca18df3960084a1771e670561', pool: '3899a7869372bdeef2cb310ec86f18fd3be8f51378f5f7d529135f2ba54fd9e6' };
  const fixedEthereumCalls = (): Record<string, RecordedCall> => Object.fromEntries(Object.entries(burnMintCalls(SAFE)).map(([k, v]) => [
    k,
    v.replace(ETHEREUM_NAMES_ON_SOLANA.token, toHex(base58Decode(LINK.mint))).replace(ETHEREUM_NAMES_ON_SOLANA.pool, toHex(base58Decode(LINK_STATE))) as RecordedCall,
  ]));
  /** LINK's Ethereum chain config names the real LINK token and pool; the fixed one names the BurnMint fixture's. */
  function fixedSolanaAccounts(): Record<string, RecordedSolanaAccount> {
    const config = LINK.lanes[ETHEREUM.chainSelector]!.chainConfig!;
    const hex = base64ToHex(config.data).replace('1b7492c3bd23a4adb448710e4275ff14a5288932', BURN_MINT.pool!.slice(2)).replace('514910771af9ca656af840dff83e8264ecf986ca', BURN_MINT.token.slice(2));
    return { ...solanaFixtureAccounts(LINK), ...PARTY_ACCOUNTS, [config.address]: { ...config, data: hexToBase64(hex) } };
  }

  interface SolanaSpec {
    accounts?: Record<string, RecordedSolanaAccount>;
    genesisHash?: string;
    onRequest?: (method: string) => void;
  }

  /** Solana's endpoint holding LINK's recorded accounts and its parties', every slot's block at 00:30 UTC on `day`. */
  function solanaRoute(day: string, spec: SolanaSpec = {}, answers = SOLANA_RPC): FakeRoute {
    const node = fakeSolanaNode({
      slot: LINK.slot,
      blockTime: Date.parse(`${day}T00:30:00.000Z`) / 1000,
      accounts: spec.accounts ?? { ...solanaFixtureAccounts(LINK), ...PARTY_ACCOUNTS },
      genesisHash: spec.genesisHash,
    });
    const history = { getSignaturesForAddress: solanaPrincipals.signatures, getTransaction: solanaPrincipals.transactions } as Record<string, Record<string, unknown>>;
    return (url, init) => {
      if (url !== answers) return undefined;
      const { id, method, params } = JSON.parse(String(init?.body)) as { id: number; method: string; params: [string] };
      spec.onRequest?.(method);
      const recorded = history[method];
      if (recorded !== undefined) return jsonResponse({ jsonrpc: '2.0', id, result: recorded[params[0]] ?? (method === 'getTransaction' ? null : []) });
      return node(url, init);
    };
  }

  interface PairDay {
    hour?: number;
    ethereumCalls?: Record<string, RecordedCall>;
    solana?: (advance: (ms: number) => void) => SolanaSpec;
    solanaUrl?: string;
    archive?: R2Bucket;
  }

  /** One hourly run against Ethereum's BurnMint row and Solana's LINK row, in one group. */
  const pairDay = (day: string, switches: Record<string, string>, o: PairDay = {}) =>
    run(at(day, o.hour ?? 1), (advance) => [
      ETH_LANES,
      chainRoute({ chain: ETHEREUM, calls: o.ethereumCalls ?? burnMintCalls(SAFE), storage: BURN_MINT.storage }, day),
      solanaRoute(day, o.solana?.(advance), o.solanaUrl),
    ], switches, { archive: o.archive });
  const seedPair = () => seed([ETHEREUM, SOLANA], [{ chain: ETHEREUM, address: BURN_MINT.token }, { chain: SOLANA, address: LINK.mint }]);

  const pairUnit = async () => (await units()).find((u) => u.unit.startsWith('pool-pointer/') && u.unit.includes(SOLANA_ROW) && !u.unit.endsWith(':*'))!;
  const solanaRows = async (shard: Record<string, unknown> | null) =>
    ((shard as PassportShardFile | null)?.tokens.find((t) => t.id === GROUP)?.rows ?? []).filter((r) => r.chain === SOLANA.chainSelector).map((r) => ({ read_on: r.read_on, unreadable: r.unreadable }));
  const archived = async (key: string) => ((await env.ARCHIVE.get(key))?.json() ?? null) as Promise<Record<string, unknown> | null>;
  const dryShard = () => archived('passport-solana-dry/v1/passport/1.json');
  const solanaUrls = (urls: string[]) => urls.filter((u) => u === SOLANA_RPC).length;

  /** LINK's State with its pool owner (at byte 138, after the discriminator and five fields) set to `owner`. */
  function ownedBy(owner: string): Record<string, RecordedSolanaAccount> {
    const accounts = { ...solanaFixtureAccounts(LINK), ...PARTY_ACCOUNTS };
    const state = accounts[LINK_STATE]!;
    const hex = base64ToHex(state.data);
    return { ...accounts, [LINK_STATE]: { ...state, data: hexToBase64(hex.slice(0, 276) + toHex(base58Decode(owner)) + hex.slice(276 + 64)) } };
  }
  const REUSD_VAULT = '8trS7JTXGHrHmzE5UUnV1iJ11ipK3tkFZESHdeK2JETn';
  const squadsMeta = () => all<{ key: string }>("SELECT key FROM meta WHERE key LIKE 'passport:squads:%' ORDER BY key");
  const poolOwnerKind = (shard: Record<string, unknown> | null) =>
    (shard as PassportShardFile | null)?.tokens.find((t) => t.id === GROUP)?.rows.find((r) => r.chain === SOLANA.chainSelector)?.single_key?.parties.find((p) => p.role === 'poolOwner')?.kind;

  /** The archive, with get or put throwing for the keys `fails` names. */
  function failingArchive(fails: { get?: (key: string) => boolean; put?: (key: string) => boolean }): R2Bucket {
    const archive = env.ARCHIVE;
    return {
      get: async (key: string, ...rest: unknown[]) => {
        if (fails.get?.(key)) throw new Error(`R2 get of ${key} failed`);
        return (archive.get as (...a: unknown[]) => unknown)(key, ...rest);
      },
      put: async (key: string, ...rest: unknown[]) => {
        if (fails.put?.(key)) throw new Error(`R2 put of ${key} failed`);
        return (archive.put as (...a: unknown[]) => unknown)(key, ...rest);
      },
      head: (key: string) => archive.head(key),
      list: (o?: R2ListOptions) => archive.list(o),
      delete: (keys: string | string[]) => archive.delete(keys),
    } as unknown as R2Bucket;
  }
  const DRY_STATE = 'passport-solana-dry/state/';
  const DRY_FILES = 'passport-solana-dry/v1/';
  const dryAlerts = (alerts: Harness['alerts']) => alerts.filter((a) => a.signature === 'passport-solana-dry').length;

  it('caches a Squads vault party\'s multisig in meta with PASSPORT_SOLANA on', async () => {
    // #given LINK's pool owned by reUSD's Squads vault
    await seedPair();
    // #when
    await pairDay(D1, SOLANA_ON, { solana: () => ({ accounts: ownedBy(REUSD_VAULT) }) });
    // #then
    expect({ meta: await squadsMeta(), owner: poolOwnerKind(await readPublic('passport/1.json')) }).toEqual({ meta: [{ key: `passport:squads:${REUSD_VAULT}` }], owner: 'squads' });
  });

  it('writes no Squads vault match to D1 in a dry run that classifies a Squads vault party', async () => {
    // #given
    await seedPair();
    // #when
    await pairDay(D1, SOLANA_DRY, { solana: () => ({ accounts: ownedBy(REUSD_VAULT) }) });
    // #then
    expect({ meta: await squadsMeta(), owner: poolOwnerKind(await dryShard()) }).toEqual({ meta: [], owner: 'squads' });
  });

  const HELIUS = 'https://mainnet.helius-rpc.com/?api-key=k-test';
  const SOLANA_HELIUS = { ...SOLANA_DRY, HELIUS_API_KEY: 'k-test' };

  it('reads Solana through Helius, and nothing through the configured endpoint, when HELIUS_API_KEY is set', async () => {
    // #given
    await seedPair();
    // #when
    const { urls } = await pairDay(D1, SOLANA_HELIUS, { solanaUrl: HELIUS });
    // #then
    expect({
      dry: await solanaRows(await dryShard()),
      helius: urls.filter((u) => u === HELIUS).length > 0,
      configured: solanaUrls(urls),
      unknownSolana: urls.filter((u) => u.includes('helius') && u !== HELIUS),
    }).toEqual({ dry: [{ read_on: D1, unreadable: null }], helius: true, configured: 0, unknownSolana: [] });
  });

  it('keeps the Helius key out of the warning and alerts when Helius refuses the Worker', async () => {
    // #given Helius answering HTTP 403 to every request
    await seedPair();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const refused: FakeRoute = (url) => (url === HELIUS ? new Response('forbidden', { status: 403 }) : undefined);
    // #when
    try {
      const { alerts } = await run(at(D1, 1), () => [ETH_LANES, chainRoute({ chain: ETHEREUM, calls: burnMintCalls(SAFE), storage: BURN_MINT.storage }, D1), refused], SOLANA_HELIUS);
      // #then
      const warnings = warn.mock.calls.map((args) => args.map(String).join(' '));
      const texts = [...warnings, ...alerts.map((a) => a.text)];
      expect({
        warnedSolana: warnings.some((w) => w.includes(SOLANA.name) && w.includes('https://mainnet.helius-rpc.com')),
        leaked: texts.filter((t) => t.includes('k-test')),
      }).toEqual({ warnedSolana: true, leaked: [] });
    } finally {
      warn.mockRestore();
    }
  });

  it('reads and evaluates the EVM chains, skipping Solana, when the dry state cannot be loaded, and alerts', async () => {
    // #given
    await seedPair();
    // #when
    const { alerts, urls } = await pairDay(D1, SOLANA_DRY, { archive: failingArchive({ get: (key) => key.startsWith(DRY_STATE) }) });
    // #then
    expect({ ethereum: (await chainState(ETHEREUM))?.ok_day, evaluated: await meta('passport:evaluated'), solanaCalls: solanaUrls(urls), alerts: dryAlerts(alerts) }).toEqual({
      ethereum: D1, evaluated: D1, solanaCalls: 0, alerts: 1,
    });
  });

  it('reads and evaluates the EVM chains when the dry state cannot be saved, and alerts', async () => {
    // #given
    await seedPair();
    // #when
    const { alerts } = await pairDay(D1, SOLANA_DRY, { archive: failingArchive({ put: (key) => key.startsWith(DRY_STATE) }) });
    // #then
    expect({ ethereum: (await chainState(ETHEREUM))?.ok_day, evaluated: await meta('passport:evaluated'), alerted: dryAlerts(alerts) > 0 }).toEqual({ ethereum: D1, evaluated: D1, alerted: true });
  });

  it('finishes the run and alerts when the dry evaluation cannot be published', async () => {
    // #given
    await seedPair();
    // #when
    const { alerts } = await pairDay(D1, SOLANA_DRY, { archive: failingArchive({ put: (key) => key.startsWith(DRY_FILES) }) });
    // #then
    expect({ evaluated: await meta('passport:evaluated'), public: await solanaRows(await readPublic('passport/1.json')), alerts: dryAlerts(alerts) }).toEqual({
      evaluated: D1, public: [{ read_on: null, unreadable: 'non-evm-chain' }], alerts: 1,
    });
  });

  it('covers AE6: with PASSPORT_SOLANA dry, the public files show Solana not readable, nothing about it is stored or posted, and the archive holds its results', async () => {
    // #given
    await seedPair();
    // #when
    await pairDay(D1, SOLANA_DRY);
    // #then
    expect({
      public: await solanaRows(await readPublic('passport/1.json')),
      storedReading: (await passportRow(SOLANA, LINK.mint))?.reading ?? null,
      posts: await posts(),
      dry: await solanaRows(await dryShard()),
      state: ((await archived(`passport-solana-dry/state/${D1}.json`)) as { chain: { okDay: string } } | null)?.chain.okDay,
    }).toEqual({ public: [{ read_on: null, unreadable: 'non-evm-chain' }], storedReading: null, posts: [], dry: [{ read_on: D1, unreadable: null }], state: D1 });
  });

  it('changes no D1 row in the dry pass: the tables end as they would with Solana off', async () => {
    // #given
    const snapshot = async () => ({
      chains: await all('SELECT * FROM passport_chains ORDER BY chain'),
      rows: await all('SELECT * FROM passport_rows ORDER BY chain, address'),
      units: await units(),
      changes: await changes(),
      posts: await posts(),
      meta: await all("SELECT key, value FROM meta WHERE key LIKE 'passport:%' ORDER BY key"),
    });
    await seedPair();
    await pairDay(D1, ON);
    const solanaOff = await snapshot();
    await resetStorage();
    await seedPair();
    // #when
    await pairDay(D1, SOLANA_DRY);
    // #then
    expect(await snapshot()).toEqual(solanaOff);
  });

  it('keeps Solana\'s dry reading from the 01:00 run for the evaluation in a later run', async () => {
    // #given Solana's reading takes so long that Ethereum is left for the next run
    await seedPair();
    const slow = (advance: (ms: number) => void): SolanaSpec => ({ onRequest: (m) => m === 'getGenesisHash' && advance(RUN_BUDGET_MS - CHAIN_TIME_LIMIT_MS + 1_000) });
    const first = await pairDay(D1, SOLANA_DRY, { solana: slow });
    const afterFirst = { evaluated: await meta('passport:evaluated'), ethereum: await chainState(ETHEREUM), solanaCalls: solanaUrls(first.urls) > 0 };
    // #when
    const second = await pairDay(D1, SOLANA_DRY, { hour: 2 });
    // #then
    expect({ afterFirst, solanaCalls: solanaUrls(second.urls), evaluated: await meta('passport:evaluated'), dry: await solanaRows(await dryShard()) }).toEqual({
      afterFirst: { evaluated: null, ethereum: null, solanaCalls: true },
      solanaCalls: 0,
      evaluated: D1,
      dry: [{ read_on: D1, unreadable: null }],
    });
  });

  it('reads no Solana with PASSPORT dry, whatever PASSPORT_SOLANA says', async () => {
    // #given
    await seedPair();
    // #when
    const { urls } = await pairDay(D1, { PASSPORT: 'dry', PASSPORT_PUBLIC: 'off', PASSPORT_SOLANA: 'on' });
    // #then
    expect({ solanaCalls: solanaUrls(urls), solanaState: await chainState(SOLANA) }).toEqual({ solanaCalls: 0, solanaState: null });
  });

  it('covers AE1: the first day with PASSPORT_SOLANA on makes a flagged Ethereum-Solana pointer a baseline, with no post record', async () => {
    // #given Ethereum read alone while Solana was off
    await seedPair();
    await pairDay(D1, ON);
    // #when
    await pairDay(D2, SOLANA_ON);
    // #then
    const pair = await pairUnit();
    expect({ value: JSON.parse(pair.result).value, announced: pair.announced, firstRead: (await passportRow(SOLANA, LINK.mint))?.first_read_day, posts: await posts() }).toEqual({
      value: 'flagged', announced: 'flagged', firstRead: D2, posts: [],
    });
  });

  it('covers AE2: after that baseline, pools fixed on two later days post the flag cleared', async () => {
    // #given
    await seedPair();
    await pairDay(D1, ON);
    await pairDay(D2, SOLANA_ON);
    const fixed: PairDay = { ethereumCalls: fixedEthereumCalls(), solana: () => ({ accounts: fixedSolanaAccounts() }) };
    // #when
    await pairDay(D3, SOLANA_ON, fixed);
    await pairDay(D4, SOLANA_ON, fixed);
    // #then
    const key = (await pairUnit()).unit;
    const cleared = (await posts()).flatMap((p) => (JSON.parse(p.facts).changes as { unit: string; kind: string; day: string }[]).filter((c) => c.unit === key).map((c) => [c.day, c.kind]));
    expect(cleared).toEqual([[D4, 'cleared']]);
  });

  it('reads and evaluates the EVM chains when Solana fails to open, and tries Solana again in the next run', async () => {
    // #given
    await seedPair();
    const wrongChain = () => ({ genesisHash: '4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY' });
    const first = await pairDay(D1, SOLANA_ON, { solana: wrongChain });
    const afterFirst = { ethereum: (await chainState(ETHEREUM))?.ok_day, evaluated: await meta('passport:evaluated'), solanaCalls: solanaUrls(first.urls) > 0 };
    // #when
    const second = await pairDay(D1, SOLANA_ON, { hour: 2, solana: wrongChain });
    // #then
    expect({ afterFirst, retried: solanaUrls(second.urls) > 0, evaluated: await meta('passport:evaluated'), solana: await chainState(SOLANA) }).toEqual({
      afterFirst: { ethereum: D1, evaluated: null, solanaCalls: true },
      retried: true,
      evaluated: D1,
      solana: { ok_day: null, failures: 1, tried_day: D1, attempts: 2 },
    });
  });

  it('evaluates the public day without waiting for a dry Solana that failed to open', async () => {
    // #given
    await seedPair();
    // #when
    await pairDay(D1, SOLANA_DRY, { solana: () => ({ genesisHash: '4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY' }) });
    // #then
    expect(await meta('passport:evaluated')).toBe(D1);
  });

  it("counts Solana's reading time against the run's budget", async () => {
    // #given
    await seedPair();
    const slow = (advance: (ms: number) => void): SolanaSpec => ({ onRequest: (m) => m === 'getGenesisHash' && advance(RUN_BUDGET_MS - CHAIN_TIME_LIMIT_MS + 1_000) });
    // #when
    const { urls } = await pairDay(D1, SOLANA_ON, { solana: slow });
    // #then
    expect({ solana: (await chainState(SOLANA))?.ok_day, ethereumCalls: urls.filter((u) => u === RPC[ETHEREUM.name]).length }).toEqual({ solana: D1, ethereumCalls: 0 });
  });

  it('publishes a Solana row\'s pool State account with the program that owns it', async () => {
    // #given
    await seedPair();
    // #when
    await pairDay(D1, SOLANA_ON);
    // #then
    const shard = (await readPublic('passport/1.json')) as PassportShardFile;
    const rows = shard.tokens.find((t) => t.id === GROUP)!.rows.map((r) => ({ chain: r.chain, pool: r.pool, program: r.pool_program }));
    expect(rows).toEqual([
      { chain: SOLANA.chainSelector, pool: LINK_STATE, program: LINK.poolProgram },
      { chain: ETHEREUM.chainSelector, pool: BURN_MINT.pool, program: undefined },
    ]);
  });

  it('shows a Solana row whose registry entry names no pool with no pool', async () => {
    // #given a mint the registry program holds no entry for
    await seedPair();
    // #when
    await pairDay(D1, SOLANA_ON, { solana: () => ({ accounts: {} }) });
    // #then
    const row = ((await readPublic('passport/1.json')) as PassportShardFile).tokens.find((t) => t.id === GROUP)?.rows.find((r) => r.chain === SOLANA.chainSelector);
    expect({ read: row?.read_on, pool: row?.pool }).toEqual({ read: D1, pool: null });
  });
});
