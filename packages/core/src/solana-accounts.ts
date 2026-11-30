import { utf8ToBytes } from '@noble/hashes/utils.js';
import { accountCursor, BorshCursor } from './borsh';
import { findProgramAddress, pubkeyBytes } from './solana-pda';

export const SOLANA_ROUTER = 'Ccip842gzYHhvdDkSyi2YVCoAWPbYJoApMFzSxQroE9C';
export const SOLANA_SELECTOR = '124615329519749607';
/** The System Program's key, all zero bytes: Solana's default key, standing for no key in an account field. */
export const SOLANA_SYSTEM_PROGRAM = '11111111111111111111111111111111';
export const BPF_UPGRADEABLE_LOADER = 'BPFLoaderUpgradeab1e11111111111111111111111';

const seed = (text: string) => utf8ToBytes(text);

function selectorSeed(selector: string): Uint8Array {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, BigInt(selector), true);
  return bytes;
}

export function tokenAdminRegistryAddress(mint: string): string {
  return findProgramAddress([seed('token_admin_registry'), pubkeyBytes(mint)], SOLANA_ROUTER).address;
}

export function poolStateAddress(poolProgram: string, mint: string): string {
  return findProgramAddress([seed('ccip_tokenpool_config'), pubkeyBytes(mint)], poolProgram).address;
}

export function chainConfigAddress(poolProgram: string, mint: string, remoteSelector: string): string {
  return findProgramAddress([seed('ccip_tokenpool_chainconfig'), selectorSeed(remoteSelector), pubkeyBytes(mint)], poolProgram).address;
}

export function chainConfigV2Address(poolProgram: string, mint: string, remoteSelector: string): string {
  return findProgramAddress([seed('ccip_tokenpool_chainconfig_2_0'), selectorSeed(remoteSelector), pubkeyBytes(mint)], poolProgram).address;
}

/** The fast-finality (FTF) rate-limit override of a lane. */
export function chainConfigOverrideAddress(poolProgram: string, mint: string, remoteSelector: string): string {
  return findProgramAddress([seed('chainconfig_override'), selectorSeed(remoteSelector), pubkeyBytes(mint), seed('ftf')], poolProgram).address;
}

export function programDataAddress(program: string): string {
  return findProgramAddress([pubkeyBytes(program)], BPF_UPGRADEABLE_LOADER).address;
}

export const SOLANA_BURN_MINT_POOL = '41FGToCmdaWa1dgZLKFAjvmx6e6AjVTX7SVRibvsMGVB';
export const SOLANA_LOCK_RELEASE_POOL = '8eqh8wppT9c5rw4ERqNCffvU6cNFJWff9WmkcYtmGiqC';
export const SOLANA_CCTP_POOL = 'CCiTPESGEevd7TBU8EGBKrcxuRq7jx3YtW6tPidnscaZ';
export const SOLANA_LOMBARD_POOL = 'Lomb8TTCwJKEhZrJ1J8UbsCRjNSf7NNQUEr4qo3dkSk';

const REGISTRY_V2_BYTES = 170;
const REGISTRY_V4_BYTES = 173;
const LOOKUP_TABLE_HEADER_BYTES = 56;
const LOOKUP_TABLE_AUTHORITY_OFFSET = 21;
const LOOKUP_TABLE_POOL_PROGRAM = 2;
const LOOKUP_TABLE_POOL_STATE = 3;
const LOADER_PROGRAM = 2;
const LOADER_PROGRAM_DATA = 3;

/** An account whose bytes do not fit the layout it was read as; `account` names which. */
export class SolanaDecodeError extends Error {
  constructor(readonly account: string, detail: string) {
    super(`${account}: ${detail}`);
    this.name = 'SolanaDecodeError';
  }
}

function decodeAs<T>(account: string, decode: () => T): T {
  try {
    return decode();
  } catch (err) {
    if (err instanceof SolanaDecodeError) throw err;
    throw new SolanaDecodeError(account, err instanceof Error ? err.message : String(err));
  }
}

const keyOrNull = (key: string) => (key === SOLANA_SYSTEM_PROGRAM ? null : key);

export interface TokenAdminRegistry {
  version: number;
  administrator: string;
  pendingAdministrator: string | null;
  lookupTable: string | null;
  mint: string;
  /** 1 for a CCIP 1.6 pool, 2 for a 2.0 pool; null on v2 entries, which predate the field. */
  interfaceVersion: number | null;
}

/** Mainnet holds v2 (170 bytes) and v4 (173 bytes) entries; v4 appends bump, interface version and one flag. */
export function decodeTokenAdminRegistry(data: Uint8Array): TokenAdminRegistry {
  return decodeAs('TokenAdminRegistry', () => {
    if (data.length !== REGISTRY_V2_BYTES && data.length !== REGISTRY_V4_BYTES) throw new Error(`${data.length} bytes, neither a v2 (${REGISTRY_V2_BYTES}) nor a v4 (${REGISTRY_V4_BYTES}) entry`);
    const cursor = accountCursor(data, 'TokenAdminRegistry');
    const version = cursor.u8();
    const administrator = cursor.pubkey();
    const pendingAdministrator = keyOrNull(cursor.pubkey());
    const lookupTable = keyOrNull(cursor.pubkey());
    cursor.skip(32);
    const mint = cursor.pubkey();
    cursor.bool();
    let interfaceVersion: number | null = null;
    if (data.length === REGISTRY_V4_BYTES) {
      cursor.u8();
      interfaceVersion = cursor.u8();
    }
    return { version, administrator, pendingAdministrator, lookupTable, mint, interfaceVersion };
  });
}

export interface LookupTable {
  authority: string | null;
  addresses: string[];
  poolProgram: string;
  /** The pool's State account, which remote pools name as the pool. */
  poolState: string;
}

/** A pool's address lookup table: a 56-byte header, then 32-byte addresses in CCIP's fixed order. */
export function decodeLookupTable(data: Uint8Array): LookupTable {
  return decodeAs('lookup table', () => {
    const header = new BorshCursor(data, LOOKUP_TABLE_AUTHORITY_OFFSET);
    const authority = header.option(() => header.pubkey());
    const body = data.subarray(LOOKUP_TABLE_HEADER_BYTES);
    if (data.length < LOOKUP_TABLE_HEADER_BYTES || body.length % 32 !== 0) throw new Error(`${data.length} bytes is not a 56-byte header followed by 32-byte addresses`);
    const cursor = new BorshCursor(body);
    const addresses = Array.from({ length: body.length / 32 }, () => cursor.pubkey());
    if (addresses.length <= LOOKUP_TABLE_POOL_STATE) throw new Error(`${addresses.length} addresses, too few to name a pool program and State`);
    return { authority, addresses, poolProgram: addresses[LOOKUP_TABLE_POOL_PROGRAM]!, poolState: addresses[LOOKUP_TABLE_POOL_STATE]! };
  });
}

export interface PoolState {
  version: number;
  tokenProgram: string;
  mint: string;
  decimals: number;
  poolSigner: string;
  poolTokenAccount: string;
  owner: string;
  proposedOwner: string | null;
  rateLimitAdmin: string;
  routerOnrampAuthority: string;
  router: string;
  rebalancer: string;
  canAcceptLiquidity: boolean;
  listEnabled: boolean;
  allowList: string[];
  rmnRemote: string;
}

/** The BaseConfig every pool program shares; CCTP and Lombard append fields after it, which are not read. */
export function decodePoolState(data: Uint8Array): PoolState {
  return decodeAs('pool State', () => {
    const c = accountCursor(data, 'State');
    return {
      version: c.u8(),
      tokenProgram: c.pubkey(),
      mint: c.pubkey(),
      decimals: c.u8(),
      poolSigner: c.pubkey(),
      poolTokenAccount: c.pubkey(),
      owner: c.pubkey(),
      proposedOwner: keyOrNull(c.pubkey()),
      rateLimitAdmin: c.pubkey(),
      routerOnrampAuthority: c.pubkey(),
      router: c.pubkey(),
      rebalancer: c.pubkey(),
      canAcceptLiquidity: c.bool(),
      listEnabled: c.bool(),
      allowList: c.pubkeys(),
      rmnRemote: c.pubkey(),
    };
  });
}

export interface RateLimitBucket {
  tokens: bigint;
  lastUpdated: bigint;
  isEnabled: boolean;
  capacity: bigint;
  rate: bigint;
}

/** Amounts are in the Solana mint's decimals. */
export interface ChainConfig {
  /** The leading version byte of CCTP and Lombard chain configs; null on the standard layout, which has none. */
  version: number | null;
  remotePools: Uint8Array[];
  remoteToken: Uint8Array;
  remoteDecimals: number;
  inbound: RateLimitBucket;
  outbound: RateLimitBucket;
}

const hasVersionedChainConfig = (poolProgram: string) => poolProgram === SOLANA_CCTP_POOL || poolProgram === SOLANA_LOMBARD_POOL;

/** Solana's field order: tokens and last update, then the config's enabled flag, capacity and rate. */
function readBucket(c: BorshCursor): RateLimitBucket {
  return { tokens: c.u64(), lastUpdated: c.u64(), isEnabled: c.bool(), capacity: c.u64(), rate: c.u64() };
}

/** The account is allocated for the longest remote addresses, so bytes after the outbound limit are ignored. */
export function decodeChainConfig(data: Uint8Array, poolProgram: string): ChainConfig {
  return decodeAs('ChainConfig', () => {
    const c = accountCursor(data, 'ChainConfig');
    const version = hasVersionedChainConfig(poolProgram) ? c.u8() : null;
    const remotePools = Array.from({ length: c.u32() }, () => c.bytes());
    return { version, remotePools, remoteToken: c.bytes(), remoteDecimals: c.u8(), inbound: readBucket(c), outbound: readBucket(c) };
  });
}

export interface CcvConfig {
  thresholdAmount: bigint;
  outboundCcvs: string[];
  thresholdOutboundCcvs: string[];
  inboundCcvs: string[];
  thresholdInboundCcvs: string[];
}

export interface ChainConfigV2 {
  bump: number;
  version: number;
  remoteChainSelector: string;
  mint: string;
  finality: { flags: number; blockDepth: number };
  fees: { destGasOverhead: number; destBytesOverhead: number; finalityFeeCents: number; fastFinalityFeeCents: number; finalityBps: number; fastFinalityBps: number; isEnabled: boolean };
  ccv: CcvConfig;
}

/** A lane's CCIP 2.0 settings; Lombard stores version before bump, every other program bump before version. */
export function decodeChainConfigV2(data: Uint8Array, poolProgram: string): ChainConfigV2 {
  return decodeAs('ChainConfigV2', () => {
    const c = accountCursor(data, 'ChainConfigV2');
    const [first, second] = [c.u8(), c.u8()];
    const [bump, version] = poolProgram === SOLANA_LOMBARD_POOL ? [second, first] : [first, second];
    return {
      bump,
      version,
      remoteChainSelector: c.u64().toString(),
      mint: c.pubkey(),
      finality: { flags: c.u16(), blockDepth: c.u16() },
      fees: { destGasOverhead: c.u32(), destBytesOverhead: c.u32(), finalityFeeCents: c.u32(), fastFinalityFeeCents: c.u32(), finalityBps: c.u16(), fastFinalityBps: c.u16(), isEnabled: c.bool() },
      ccv: { thresholdAmount: c.u64(), outboundCcvs: c.pubkeys(), thresholdOutboundCcvs: c.pubkeys(), inboundCcvs: c.pubkeys(), thresholdInboundCcvs: c.pubkeys() },
    };
  });
}

export interface ChainConfigOverride {
  bump: number;
  version: number;
  remoteChainSelector: string;
  mint: string;
  inbound: RateLimitBucket;
  outbound: RateLimitBucket;
  /** 0 is fast finality (FTF), the only override type. */
  overrideType: number;
}

/** A lane's fast-finality rate limits, which apply in place of the lane's own for fast-finality transfers. */
export function decodeChainConfigOverride(data: Uint8Array): ChainConfigOverride {
  return decodeAs('ChainConfigOverride', () => {
    const c = accountCursor(data, 'ChainConfigOverride');
    return { bump: c.u8(), version: c.u8(), remoteChainSelector: c.u64().toString(), mint: c.pubkey(), inbound: readBucket(c), outbound: readBucket(c), overrideType: c.u8() };
  });
}

function loaderCursor(data: Uint8Array, expected: number, name: string): BorshCursor {
  const c = new BorshCursor(data);
  const tag = c.u32();
  if (tag !== expected) throw new Error(`loader account tag ${tag}, not ${expected} (${name})`);
  return c;
}

/** A BPF upgradeable-loader program account, which only points at the ProgramData holding its code and authority. */
export function decodeProgram(data: Uint8Array): { programData: string } {
  return decodeAs('Program', () => ({ programData: loaderCursor(data, LOADER_PROGRAM, 'Program').pubkey() }));
}

/** A null upgrade authority means the program is frozen: nobody can change its code. */
export function decodeProgramData(data: Uint8Array): { slot: bigint; upgradeAuthority: string | null } {
  return decodeAs('ProgramData', () => {
    const c = loaderCursor(data, LOADER_PROGRAM_DATA, 'ProgramData');
    return { slot: c.u64(), upgradeAuthority: c.option(() => c.pubkey()) };
  });
}
