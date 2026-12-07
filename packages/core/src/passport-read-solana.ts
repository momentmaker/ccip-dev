import { bytesToHex } from '@noble/hashes/utils.js';
import { bySelector, canonicalHex } from './addresses';
import { base58Encode } from './base58';
import { ChainReadError, endpointName, READ_DEFAULTS } from './evm-read';
import type { HttpDeps } from './http';
import type { Party, PoolType, PoolVerifiers, RateLimit, RawLane, RawSettings, Readable, RowReading, SOLANA_POOL_TYPES } from './passport-read';
import {
  chainConfigAddress,
  chainConfigOverrideAddress,
  chainConfigV2Address,
  decodeChainConfig,
  decodeChainConfigOverride,
  decodeChainConfigV2,
  decodeLookupTable,
  decodePoolState,
  decodeProgram,
  decodeProgramData,
  decodeTokenAdminRegistry,
  programDataAddress,
  SOLANA_BURN_MINT_POOL,
  SOLANA_CCTP_POOL,
  SOLANA_LOCK_RELEASE_POOL,
  SOLANA_LOMBARD_POOL,
  SOLANA_ROUTER,
  SOLANA_SYSTEM_PROGRAM,
  SolanaDecodeError,
  tokenAdminRegistryAddress,
  type ChainConfig,
  type ChainConfigOverride,
  type ChainConfigV2,
  type LookupTable,
  type RateLimitBucket,
  type TokenAdminRegistry,
} from './solana-accounts';
import { getAccountsBatched, getBlockTime, getGenesisHash, type DataSlice, type SolanaAccount } from './solana-rpc';
import { dayOf } from './time';

export const SOLANA_MAINNET_GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';

const PROGRAM_DATA_HEADER: DataSlice = { offset: 0, length: 45 };

const PROGRAM_POOL_TYPES: Readonly<Record<string, (typeof SOLANA_POOL_TYPES)[number]>> = {
  [SOLANA_BURN_MINT_POOL]: 'BurnMint',
  [SOLANA_LOCK_RELEASE_POOL]: 'LockRelease',
  [SOLANA_CCTP_POOL]: 'CCTP',
  [SOLANA_LOMBARD_POOL]: 'Lombard',
};

export interface SolanaChainInput {
  /** Mints of the registry rows to read. */
  tokens: readonly string[];
  /** Every other CCIP chain with its family (`EVM`, `SVM`, ...): its chain config, where one exists, is a lane (KTD11). */
  remoteChains: readonly { selector: string; family: string }[];
}

export interface SolanaChainReading {
  /** The lowest slot any account batch was answered from (KTD8). */
  slot: number;
  /** Unix seconds of that slot's block. */
  timestamp: number;
  /** UTC day of `timestamp`. */
  readOn: string;
  readings: RowReading[];
}

export interface SolanaReadOptions {
  /** The oldest the lowest slot's block may be; openChain's limit by default. */
  maxAgeS?: number;
}

/** A failure answering a node request fails the chain, as openChain's opening steps do. */
async function nodeStep<T>(rpcUrl: string, what: string, step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (err) {
    if (err instanceof ChainReadError) throw err;
    throw new ChainReadError('endpoint', `${endpointName(rpcUrl)}: ${what} failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Accounts fetched in batches of up to 100, each batch one bank; the lowest batch slot dates the whole reading. */
class Accounts {
  private readonly accounts = new Map<string, SolanaAccount | null>();
  lowestSlot: number | null = null;

  constructor(private readonly deps: HttpDeps, private readonly rpcUrl: string) {}

  async fetch(keys: readonly string[], dataSlice?: DataSlice): Promise<void> {
    const wanted = [...new Set(keys)].filter((k) => !this.accounts.has(k));
    const read = await nodeStep(this.rpcUrl, 'getMultipleAccounts', () => getAccountsBatched(this.deps, this.rpcUrl, wanted, dataSlice));
    wanted.forEach((key, j) => this.accounts.set(key, read.accounts[j]!));
    if (read.slot !== null) this.lowestSlot = Math.min(this.lowestSlot ?? read.slot, read.slot);
  }

  get(key: string): SolanaAccount | null {
    const account = this.accounts.get(key);
    if (account === undefined) throw new Error(`account ${key} was never fetched`);
    return account;
  }
}

/** A key that is not a 32-byte base58 public key cannot name a mint, so its row is unread rather than failing the chain. */
function derived<T>(derive: () => T): T | null {
  try {
    return derive();
  } catch {
    return null;
  }
}

function decoded<T>(decode: () => T): T | null {
  try {
    return decode();
  } catch (err) {
    if (err instanceof SolanaDecodeError) return null;
    throw err;
  }
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** KTD3: an EVM remote as a 20-byte 0x address (from 20 raw bytes or a left-padded word), an SVM remote in base58, any other as lowercase hex. */
function remoteAddress(family: string, bytes: Uint8Array): string {
  if (family === 'SVM' && bytes.length === 32) return base58Encode(bytes);
  const hex = `0x${bytesToHex(bytes)}`;
  return family === 'EVM' ? canonicalHex(hex) : hex;
}

const keyParty = (key: string): Party => (key === SOLANA_SYSTEM_PROGRAM ? { state: 'absent' } : { state: 'address', address: key });
const rateLimit = (bucket: RateLimitBucket): Readable<RateLimit> => ({ value: { isEnabled: bucket.isEnabled, capacity: String(bucket.capacity), rate: String(bucket.rate) } });
const DISABLED: Readable<RateLimit> = { value: { isEnabled: false, capacity: '0', rate: '0' } };
const noPool = { reason: 'no pool set' } as const;
const noPoolParty: Party = { state: 'missing', reason: 'no pool set' };

/** A lane's three chain-config PDAs. */
interface LaneKeys {
  config: string;
  v2: string;
  override: string;
}

/** One mint's accounts as the reading's stages find them. */
interface Row {
  mint: string;
  registryAddress: string | null;
  registry: TokenAdminRegistry | null;
  table: LookupTable | null;
  /** Each remote chain's lane PDAs under the pool's program, once the lookup table decodes. */
  laneKeys: Map<string, LaneKeys> | null;
}

interface Lane {
  selector: string;
  family: string;
  config: ChainConfig;
  v2: ChainConfigV2 | null;
  override: ChainConfigOverride | null;
}

/** A lane's 2.0 finality as getAllowedFinalityConfig's bytes4: flags, then block depth, each big-endian u16. */
const finalityBytes4 = (v2: ChainConfigV2) => `0x${v2.finality.flags.toString(16).padStart(4, '0')}${v2.finality.blockDepth.toString(16).padStart(4, '0')}`;

/** The pool's finality from its 2.0 lanes: missing on a pool with none, unanswered when its lanes disagree. */
function allowedFinality(lanes: readonly Lane[]): Readable<string> {
  const values = new Set(lanes.flatMap((l) => (l.v2 === null ? [] : [finalityBytes4(l.v2)])));
  if (values.size === 0) return { reason: 'getter missing' };
  return values.size === 1 ? { value: [...values][0]! } : { reason: 'getter unanswered' };
}

function rawLane(lane: Lane): RawLane {
  const { v2, override } = lane;
  const fast = (pick: (o: ChainConfigOverride) => RateLimitBucket): Readable<RateLimit> => (override !== null ? rateLimit(pick(override)) : v2 !== null ? DISABLED : { reason: 'getter missing' });
  const poolVerifiers: Readable<PoolVerifiers> = v2 === null
    ? { reason: 'getter missing' }
    : { value: { outbound: [...v2.ccv.outboundCcvs].sort(byText), thresholdOutbound: [...v2.ccv.thresholdOutboundCcvs].sort(byText), inbound: [...v2.ccv.inboundCcvs].sort(byText), thresholdInbound: [...v2.ccv.thresholdInboundCcvs].sort(byText) } };
  return {
    remoteChainSelector: lane.selector,
    remoteToken: { value: remoteAddress(lane.family, lane.config.remoteToken) },
    remotePools: { value: lane.config.remotePools.map((p) => remoteAddress(lane.family, p)).sort(byText) },
    outbound: rateLimit(lane.config.outbound),
    inbound: rateLimit(lane.config.inbound),
    fastOutbound: fast((o) => o.outbound),
    fastInbound: fast((o) => o.inbound),
    poolVerifiers,
    laneVerifiers: v2 === null ? { value: { onRamp: '1.x' } } : { reason: 'no onramp' },
  };
}

/** KTD2: the program's upgrade authority; a frozen program has none, and a program whose loader accounts do not read is unknown. */
function upgradeAuthority(accounts: Accounts, program: string, programData: string): Party {
  const unknown: Party = { state: 'unanswered', reason: 'proxy status unknown' };
  const programAccount = accounts.get(program);
  const dataAccount = accounts.get(programData);
  if (programAccount === null || dataAccount === null) return unknown;
  if (decoded(() => decodeProgram(programAccount.data))?.programData !== programData) return unknown;
  const header = decoded(() => decodeProgramData(dataAccount.data));
  if (header === null) return unknown;
  return header.upgradeAuthority === null ? { state: 'absent' } : { state: 'address', address: header.upgradeAuthority };
}

interface ReadContext {
  accounts: Accounts;
  remoteChains: SolanaChainInput['remoteChains'];
  /** Each pool program's ProgramData address. */
  programData: ReadonlyMap<string, string>;
}

function laneAccounts(ctx: ReadContext, program: string, laneKeys: ReadonlyMap<string, LaneKeys>): Lane[] | null {
  const lanes: Lane[] = [];
  for (const { selector, family } of ctx.remoteChains) {
    const keys = laneKeys.get(selector)!;
    const account = ctx.accounts.get(keys.config);
    if (account === null) continue;
    const config = decoded(() => decodeChainConfig(account.data, program));
    const v2Account = ctx.accounts.get(keys.v2);
    const overrideAccount = ctx.accounts.get(keys.override);
    const v2 = v2Account === null ? null : decoded(() => decodeChainConfigV2(v2Account.data, program));
    const override = overrideAccount === null ? null : decoded(() => decodeChainConfigOverride(overrideAccount.data));
    if (config === null || (v2Account !== null && v2 === null) || (overrideAccount !== null && override === null)) return null;
    lanes.push({ selector, family, config, v2, override });
  }
  return lanes.sort((a, b) => bySelector(a.selector, b.selector));
}

function poolType(program: string, registry: TokenAdminRegistry): PoolType {
  const name = PROGRAM_POOL_TYPES[program] ?? 'OwnProgram';
  const version = registry.interfaceVersion === 2 ? '2.0' : '1.6';
  return { typeAndVersion: `${name} ${version}`, name, version, line: version, standard: true };
}

function readRow(ctx: ReadContext, row: Row): RowReading {
  const { mint } = row;
  const unread = (failure: string): RowReading => ({ token: mint, status: 'unread', failures: [failure] });
  if (row.registryAddress === null) return unread(`${mint} is not a 32-byte base58 mint`);

  const registryAccount = ctx.accounts.get(row.registryAddress);
  const registry = row.registry;
  if (registryAccount !== null && registry === null) return unread(`TokenAdminRegistry ${row.registryAddress} of ${mint} does not decode`);
  const base = { token: mint, administrator: registry?.administrator ?? SOLANA_SYSTEM_PROGRAM, pendingAdministrator: registry?.pendingAdministrator ?? SOLANA_SYSTEM_PROGRAM };
  const registryAdministrator = keyParty(base.administrator);
  if (registry === null || registry.lookupTable === null) {
    const parties = { poolOwner: noPoolParty, registryAdministrator, rateLimitAdmin: noPoolParty, hooksOwner: noPoolParty, proxyAdmin: noPoolParty };
    return { token: mint, status: 'read', settings: { ...base, pool: SOLANA_SYSTEM_PROGRAM, poolType: noPool, parties, hooks: noPool, allowedFinality: noPool, lanes: noPool } };
  }
  const table = row.table;
  if (table === null) return unread(`lookup table ${registry.lookupTable} of ${mint} is missing or does not decode`);

  const program = table.poolProgram;
  const proxyAdmin = upgradeAuthority(ctx.accounts, program, ctx.programData.get(program)!);
  const stateAccount = ctx.accounts.get(table.poolState);
  const state = stateAccount === null ? null : decoded(() => decodePoolState(stateAccount.data));
  const lanes = state === null ? null : laneAccounts(ctx, program, row.laneKeys!);
  const pool = { pool: table.poolState, poolProgram: program };
  const hooksOwner: Party = { state: 'absent' };

  if (state === null || lanes === null) {
    const missing = { reason: stateAccount === null ? 'getter unanswered' : 'getter missing' } as const;
    const owner: Party = missing.reason === 'getter missing' ? { state: 'missing', reason: missing.reason } : { state: 'unanswered', reason: missing.reason };
    const parties = { poolOwner: owner, registryAdministrator, rateLimitAdmin: owner, hooksOwner, proxyAdmin };
    return { token: mint, status: 'read', settings: { ...base, ...pool, poolType: missing, parties, hooks: missing, allowedFinality: missing, lanes: missing } };
  }

  const parties = { poolOwner: keyParty(state.owner), registryAdministrator, rateLimitAdmin: keyParty(state.rateLimitAdmin), hooksOwner, proxyAdmin };
  return {
    token: mint,
    status: 'read',
    settings: { ...base, ...pool, poolType: { value: poolType(program, registry) }, parties, hooks: { value: null }, allowedFinality: allowedFinality(lanes), lanes: { value: lanes.map(rawLane) } },
  };
}

/**
 * Reads Solana's registry rows (KTD1, KTD8, KTD11): checks the node serves mainnet, then fetches each mint's registry
 * entry, its lookup table, the pool's State and program accounts with ProgramData's header only, every remote chain's
 * chain config, and the 2.0 accounts of the lanes that exist. The lowest batch slot dates the reading and must be no
 * older than `maxAgeS`. A node failure fails the chain; a row whose registry entry or lookup table does not decode
 * comes back unread while the other rows are read.
 */
export async function readSolanaChain(deps: HttpDeps, rpcUrl: string, input: SolanaChainInput, options: SolanaReadOptions = {}): Promise<SolanaChainReading> {
  const { maxAgeS = READ_DEFAULTS.maxAgeS } = options;
  const genesis = await nodeStep(rpcUrl, 'getGenesisHash', () => getGenesisHash(deps, rpcUrl));
  if (genesis !== SOLANA_MAINNET_GENESIS) throw new ChainReadError('wrong-chain', `${endpointName(rpcUrl)} serves genesis ${genesis}, expected Solana mainnet's ${SOLANA_MAINNET_GENESIS}`);

  const accounts = new Accounts(deps, rpcUrl);
  const rows: Row[] = input.tokens.map((mint) => ({ mint, registryAddress: derived(() => tokenAdminRegistryAddress(mint)), registry: null, table: null, laneKeys: null }));

  await accounts.fetch(rows.flatMap((r) => (r.registryAddress === null ? [] : [r.registryAddress])));
  for (const row of rows) {
    const account = row.registryAddress === null ? null : accounts.get(row.registryAddress);
    row.registry = account === null ? null : decoded(() => decodeTokenAdminRegistry(account.data));
  }

  const withTable = rows.filter((r) => r.registry?.lookupTable != null);
  await accounts.fetch(withTable.map((r) => r.registry!.lookupTable!));
  for (const row of withTable) {
    const account = accounts.get(row.registry!.lookupTable!);
    row.table = account === null ? null : decoded(() => decodeLookupTable(account.data));
  }

  const pools = rows.filter((r): r is Row & { table: LookupTable } => r.table !== null);
  const programs = [...new Set(pools.map((r) => r.table.poolProgram))];
  const programData = new Map(programs.map((program) => [program, programDataAddress(program)]));
  await accounts.fetch([...pools.map((r) => r.table.poolState), ...programs]);
  await accounts.fetch([...programData.values()], PROGRAM_DATA_HEADER);

  for (const row of pools) {
    const program = row.table.poolProgram;
    row.laneKeys = new Map(input.remoteChains.map(({ selector }) => [selector, {
      config: chainConfigAddress(program, row.mint, selector),
      v2: chainConfigV2Address(program, row.mint, selector),
      override: chainConfigOverrideAddress(program, row.mint, selector),
    }]));
  }
  await accounts.fetch(pools.flatMap((r) => [...r.laneKeys!.values()].map((k) => k.config)));
  await accounts.fetch(pools.flatMap((r) => [...r.laneKeys!.values()].filter((k) => accounts.get(k.config) !== null).flatMap((k) => [k.v2, k.override])));

  if (accounts.lowestSlot === null) await accounts.fetch([SOLANA_ROUTER]);
  const slot = accounts.lowestSlot!;
  const timestamp = await nodeStep(rpcUrl, 'getBlockTime', () => getBlockTime(deps, rpcUrl, slot));
  const ageS = deps.clock() / 1000 - timestamp;
  if (ageS > maxAgeS) throw new ChainReadError('stale-node', `${endpointName(rpcUrl)} read Solana at slot ${slot}, ${Math.round(ageS)} s old, over the ${maxAgeS} s limit`);

  const ctx: ReadContext = { accounts, remoteChains: input.remoteChains, programData };
  return { slot, timestamp, readOn: dayOf(new Date(timestamp * 1000)), readings: rows.map((row) => readRow(ctx, row)) };
}
