import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { addressKey } from './addresses';
import { accountCursor, BorshCursor } from './borsh';
import type { HttpDeps } from './http';
import {
  MCMS_GROUPS,
  mcmsFewestSigners,
  ROLE_MEMBER_CAP,
  TIMELOCK_DEPTH,
  unidentified,
  weakestMember,
  type PartyClassification,
  type TimelockRole,
} from './passport-principals';
import { findProgramAddress, isOnCurve, pubkeyBytes } from './solana-pda';
import { getMultipleAccounts, getSignaturesForAddress, getTransaction, type SolanaAccount } from './solana-rpc';

export const SQUADS_V4 = 'SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf';
export const CHAINLINK_TIMELOCK = 'DoajfR5tK24xVw51fWcawUZWhAXD8yrBJVacc13neVQA';
export const CHAINLINK_ACCESS_CONTROLLER = '6KsN58MTnRQ8FfPaXHiFPPFGDRioikj9CdPvPxZJdCjb';
export const CHAINLINK_MCM = '5vNJx78mz7KVMjhuipyr9jKBKcMrKYGdjGkgE4LUmjKk';

const SYSTEM_PROGRAM = '11111111111111111111111111111111';
const TOKEN_PROGRAMS: ReadonlySet<string> = new Set(['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb']);

/**
 * The ids of every Chainlink timelock and MCM instance on mainnet, found on 2026-11-29 by getProgramAccounts on each
 * program with its Config or MultisigConfig discriminator. A signer PDA derives from its id, so a timelock or MCM signer
 * outside these reads as unidentified until its id is added here, which is a method change.
 */
const TIMELOCK_IDS = ['BG7wilBWT4mc6p9yFnmfcu3yX7r9dazl', 'Pr0LCLlmNIpFsDlyeWqz63ICbXkxY6qU', 'VTGdh3tPmjHyAiMXYM4yIPDgS5OwtpQ5'];
const MCM_IDS = [
  '75zJLYsFFXwLpxcM2SqHBTZkfBlATvAq',
  'kfEkfTG6H9Drb5fowKDwfVhdDkekgome',
  'hEjRE08jHA2ilqk12fgjE9OIjRJRd7m8',
  'T5nnVRiygAQELR5qMLXgXdRpc9aSRHcQ',
  'TY9ta8qEwyunzSHA3p6fXIiEz1OFNUIH',
  'dZZkEbry9DNhyrmSXOouBlgUfBmq03CW',
  'TWcWmYvM3KVdA3U3wQdZuyGb50KiVrQT',
  'vaHnxIuKW5qZ7iaf75BcKDldPCKbM9tG',
  'wLO5Ikt6WKVRV5uRLtYc2jUgFrb5CDzL',
];

const ACCOUNTS_PER_CALL = 100;
const SPL_MULTISIG_BYTES = 355;
const SPL_MAX_SIGNERS = 11;
const ACCESS_LIST_SLOTS = 64;
const SQUADS_VOTE = 2;
const VAULT_INDEXES = 256;
/** How many of a vault's newest transactions are searched for its multisig. */
const DISCOVERY_TRANSACTIONS = 5;

/** A Squads vault's multisig and the vault's index under it, proven by deriving the vault from both. */
export interface SquadsMatch {
  multisig: string;
  vaultIndex: number;
}

/** Remembers each vault's multisig between readings, so transaction history is searched once per vault. */
export interface SquadsVaultCache {
  get(vault: string): Promise<SquadsMatch | null>;
  put(vault: string, match: SquadsMatch): Promise<void>;
}

export interface SolanaPartyEndpoints {
  /** Account reads. */
  rpcUrl: string;
  /** getSignaturesForAddress and getTransaction, for finding a vault's multisig (KTD10). */
  historyRpcUrl: string;
}

interface Context {
  deps: HttpDeps;
  endpoints: SolanaPartyEndpoints;
  cache: SquadsVaultCache;
}

type Members = { address: string; roles: TimelockRole[] }[];
type Identity = Exclude<PartyClassification, { kind: 'timelock' }> | { kind: 'timelock'; minDelay: string; members: Members };

interface Signer {
  id: Uint8Array;
  config: string;
}

const idBytes = (id: string): Uint8Array => utf8ToBytes(id);
const derive = (seeds: Uint8Array[], program: string): string => findProgramAddress(seeds, program).address;

function signerMap(ids: readonly string[], signerSeed: string, configSeed: string, program: string): Map<string, Signer> {
  return new Map(
    ids.map((text) => {
      const id = idBytes(text);
      return [derive([utf8ToBytes(signerSeed), id], program), { id, config: derive([utf8ToBytes(configSeed), id], program) }];
    }),
  );
}

let pinnedSigners: { timelocks: Map<string, Signer>; mcms: Map<string, Signer> } | null = null;
function signers(): { timelocks: Map<string, Signer>; mcms: Map<string, Signer> } {
  pinnedSigners ??= {
    timelocks: signerMap(TIMELOCK_IDS, 'timelock_signer', 'timelock_config', CHAINLINK_TIMELOCK),
    mcms: signerMap(MCM_IDS, 'multisig_signer', 'multisig_config', CHAINLINK_MCM),
  };
  return pinnedSigners;
}

export function squadsVaultAddress(multisig: string, vaultIndex: number): string {
  return derive([utf8ToBytes('multisig'), pubkeyBytes(multisig), utf8ToBytes('vault'), Uint8Array.of(vaultIndex)], SQUADS_V4);
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => bytesToHex(a) === bytesToHex(b);
const reasonOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

async function readAccounts(ctx: Context, keys: readonly string[]): Promise<Map<string, SolanaAccount | null>> {
  const found = new Map<string, SolanaAccount | null>();
  for (let i = 0; i < keys.length; i += ACCOUNTS_PER_CALL) {
    const batch = keys.slice(i, i + ACCOUNTS_PER_CALL);
    const { accounts } = await getMultipleAccounts(ctx.deps, ctx.endpoints.rpcUrl, batch);
    batch.forEach((key, n) => found.set(key, accounts[n] ?? null));
  }
  return found;
}

/** SPL Token's Multisig: m, n, is_initialized, then eleven signer slots. */
function splMultisig(data: Uint8Array): Identity {
  const [m, n, initialized] = [data[0]!, data[1]!, data[2]!];
  if (initialized !== 1 || m < 1 || m > n || n > SPL_MAX_SIGNERS) return unidentified(`an SPL Token multisig whose m ${m}, n ${n} and initialized flag ${initialized} are not a working multisig`);
  return { kind: 'spl-multisig', signers: m, multisig: { threshold: m, members: n } };
}

interface SquadsMultisig {
  configAuthority: string;
  threshold: number;
  voters: number;
}

/** Squads v4's Multisig account (programs/squads_multisig_program/src/state/multisig.rs). */
function decodeSquads(data: Uint8Array): SquadsMultisig {
  const c = accountCursor(data, 'Multisig');
  c.skip(32);
  const configAuthority = c.pubkey();
  const threshold = c.u16();
  c.u32();
  c.u64();
  c.u64();
  c.option(() => c.pubkey());
  c.u8();
  const members = Array.from({ length: c.u32() }, () => ({ key: c.pubkey(), permissions: c.u8() }));
  return { configAuthority, threshold, voters: members.filter((m) => (m.permissions & SQUADS_VOTE) !== 0).length };
}

const isSquadsMultisig = (account: SolanaAccount | null | undefined): account is SolanaAccount => {
  if (account?.owner !== SQUADS_V4) return false;
  try {
    decodeSquads(account.data);
    return true;
  } catch {
    return false;
  }
};

/** A config authority other than the default key can change the members and threshold on its own. */
function squadsIdentity(multisig: string, account: SolanaAccount): Identity {
  const { configAuthority, threshold, voters } = decodeSquads(account.data);
  if (configAuthority !== SYSTEM_PROGRAM) return unidentified(`a Squads multisig ${multisig} whose config authority ${configAuthority} can change its members alone`);
  if (threshold < 1 || threshold > voters) return unidentified(`a Squads multisig ${multisig} whose threshold ${threshold} does not fit its ${voters} voting members`);
  return { kind: 'squads', signers: threshold, multisig: { threshold, members: voters } };
}

function vaultIndexOf(multisig: string, vault: string): number | null {
  for (let index = 0; index < VAULT_INDEXES; index++) if (squadsVaultAddress(multisig, index) === vault) return index;
  return null;
}

/** KTD9: the multisig is a Squads-owned account in one of the vault's newest transactions from which the vault derives. */
async function discoverMultisig(ctx: Context, vault: string): Promise<{ match: SquadsMatch; account: SolanaAccount } | null> {
  const recent = await getSignaturesForAddress(ctx.deps, ctx.endpoints.historyRpcUrl, vault, { limit: DISCOVERY_TRANSACTIONS });
  for (const { signature } of recent) {
    const tx = await getTransaction(ctx.deps, ctx.endpoints.historyRpcUrl, signature);
    if (tx === null) continue;
    const accounts = await readAccounts(ctx, [...new Set(tx.accountKeys)]);
    for (const [key, account] of accounts) {
      if (!isSquadsMultisig(account)) continue;
      const vaultIndex = vaultIndexOf(key, vault);
      if (vaultIndex !== null) return { match: { multisig: key, vaultIndex }, account };
    }
  }
  return null;
}

/** A cached match counts only while the vault still derives from it and the multisig still reads; otherwise it is found again. */
async function vaultIdentity(ctx: Context, vault: string): Promise<Identity> {
  const cached = await ctx.cache.get(vault);
  if (cached !== null && squadsVaultAddress(cached.multisig, cached.vaultIndex) === vault) {
    const account = (await readAccounts(ctx, [cached.multisig])).get(cached.multisig);
    if (isSquadsMultisig(account)) return squadsIdentity(cached.multisig, account);
  }
  const found = await discoverMultisig(ctx, vault);
  if (found === null) return unidentified(`an off-curve key with no data, owned by no program, that is no known timelock or MCM signer and no Squads vault found in its ${DISCOVERY_TRANSACTIONS} newest transactions`);
  await ctx.cache.put(vault, found.match);
  return squadsIdentity(found.match.multisig, found.account);
}

/** MCM MultisigConfig (Borsh): chain id, multisig id, owner, proposed owner, group quorums and parents, then signers. */
function mcmsIdentity(signer: Signer, account: SolanaAccount | null | undefined): Identity {
  if (account?.owner !== CHAINLINK_MCM) return unidentified(`an MCM signer whose config ${signer.config} is not an MCM account`);
  try {
    const c = accountCursor(account.data, 'MultisigConfig');
    c.u64();
    const id = new Uint8Array(Array.from({ length: 32 }, () => c.u8()));
    if (!sameBytes(id, signer.id)) return unidentified(`an MCM config ${signer.config} holding another multisig id`);
    c.skip(64);
    const quorums = Array.from({ length: MCMS_GROUPS }, () => c.u8());
    const parents = Array.from({ length: MCMS_GROUPS }, () => c.u8());
    const list = Array.from({ length: c.u32() }, () => ({ address: `0x${bytesToHex(Uint8Array.from(Array.from({ length: 20 }, () => c.u8())))}`, index: c.u8(), group: c.u8() }));
    const fewest = mcmsFewestSigners({ signers: list, quorums, parents });
    if (fewest === null) return unidentified('an MCMS whose configuration fails the checks its own set_config applies');
    return { kind: 'mcms', signers: fewest, mcms: { rootQuorum: quorums[0]!, signers: list.length } };
  } catch (err) {
    return unidentified(`an MCM config ${signer.config} that does not decode: ${reasonOf(err)}`);
  }
}

interface TimelockConfig {
  owner: string;
  proposerList: string;
  bypasserList: string;
  minDelay: bigint;
}

/** The timelock Config (zero-copy): timelock id, owner, proposed owner, the four role lists, then min_delay. */
function decodeTimelockConfig(signer: Signer, data: Uint8Array): TimelockConfig {
  const c = accountCursor(data, 'Config');
  const id = new Uint8Array(Array.from({ length: 32 }, () => c.u8()));
  if (!sameBytes(id, signer.id)) throw new Error(`config ${signer.config} holds another timelock id`);
  const owner = c.pubkey();
  c.pubkey();
  const proposerList = c.pubkey();
  c.pubkey();
  c.pubkey();
  const bypasserList = c.pubkey();
  return { owner, proposerList, bypasserList, minDelay: c.u64() };
}

/** An access controller (zero-copy): owner, proposed owner, 64 member slots and the count in use. */
function decodeAccessList(data: Uint8Array): { owner: string; members: string[] } {
  const c = accountCursor(data, 'AccessController');
  const owner = c.pubkey();
  c.pubkey();
  const slots = Array.from({ length: ACCESS_LIST_SLOTS }, () => c.pubkey());
  const length = c.u64();
  if (length > BigInt(ACCESS_LIST_SLOTS)) throw new Error(`an access list claiming ${length} of ${ACCESS_LIST_SLOTS} slots`);
  return { owner, members: slots.slice(0, Number(length)) };
}

/**
 * KTD12: proposers and bypassers come from their access lists; the admins are the config's owner and the owners of those
 * two lists, as each can grant itself a role. Merged by address in the order proposers, bypassers, admins.
 */
async function timelockIdentity(ctx: Context, signer: Signer, configAccount: SolanaAccount | null | undefined): Promise<Identity> {
  if (configAccount?.owner !== CHAINLINK_TIMELOCK) return unidentified(`a timelock signer whose config ${signer.config} is not a timelock account`);
  let config: TimelockConfig;
  try {
    config = decodeTimelockConfig(signer, configAccount.data);
  } catch (err) {
    return unidentified(`a timelock config ${signer.config} that does not decode: ${reasonOf(err)}`);
  }
  const lists = await readAccounts(ctx, [config.proposerList, config.bypasserList]);
  const decoded: Record<'proposer' | 'bypasser', { owner: string; members: string[] }> = { proposer: { owner: '', members: [] }, bypasser: { owner: '', members: [] } };
  for (const [role, address] of [['proposer', config.proposerList], ['bypasser', config.bypasserList]] as const) {
    const account = lists.get(address);
    if (account?.owner !== CHAINLINK_ACCESS_CONTROLLER) return unidentified(`a timelock whose ${role} list ${address} is not an access controller account`);
    try {
      decoded[role] = decodeAccessList(account.data);
    } catch (err) {
      return unidentified(`a timelock whose ${role} list ${address} does not decode: ${reasonOf(err)}`);
    }
    if (decoded[role].members.length > ROLE_MEMBER_CAP) return unidentified(`a timelock whose ${role} role lists ${decoded[role].members.length} members, over the cap of ${ROLE_MEMBER_CAP}`);
  }
  const members: Members = [];
  const add = (address: string, role: TimelockRole) => {
    const entry = members.find((m) => m.address === address);
    if (entry === undefined) members.push({ address, roles: [role] });
    else if (!entry.roles.includes(role)) entry.roles.push(role);
  };
  decoded.proposer.members.forEach((m) => add(m, 'proposer'));
  decoded.bypasser.members.forEach((m) => add(m, 'bypasser'));
  [config.owner, decoded.proposer.owner, decoded.bypasser.owner].forEach((m) => add(m, 'admin'));
  return { kind: 'timelock', minDelay: config.minDelay.toString(), members };
}

/** Programs are read before any history is searched, so an off-curve key that is a known signer never costs a search. */
async function identifyAll(ctx: Context, addresses: readonly string[], known: Map<string, Identity>): Promise<void> {
  const { timelocks, mcms } = signers();
  const accounts = await readAccounts(ctx, addresses);
  const offCurve: string[] = [];
  for (const address of addresses) {
    const account = accounts.get(address) ?? null;
    if (account !== null && TOKEN_PROGRAMS.has(account.owner) && account.data.length === SPL_MULTISIG_BYTES) known.set(address, splMultisig(account.data));
    else if (account !== null && account.owner === SQUADS_V4) known.set(address, unidentified('a Squads account, which acts only through its vaults'));
    else if (account !== null && account.owner !== SYSTEM_PROGRAM) known.set(address, unidentified(`an account owned by the program ${account.owner}`));
    else if (isOnCurve(pubkeyBytes(address))) known.set(address, { kind: 'wallet', signers: 1 });
    else offCurve.push(address);
  }
  const pinned = offCurve.map((a) => timelocks.get(a) ?? mcms.get(a)).filter((s): s is Signer => s !== undefined);
  const configs = await readAccounts(ctx, pinned.map((s) => s.config));
  for (const address of offCurve) {
    const timelock = timelocks.get(address);
    const mcm = mcms.get(address);
    if (timelock !== undefined) known.set(address, await timelockIdentity(ctx, timelock, configs.get(timelock.config)));
    else if (mcm !== undefined) known.set(address, mcmsIdentity(mcm, configs.get(mcm.config)));
    else known.set(address, await vaultIdentity(ctx, address));
  }
}

function resolve(address: string, level: number, above: readonly string[], known: Map<string, Identity>): PartyClassification {
  if (address === SYSTEM_PROGRAM) return { kind: 'absent', signers: null };
  const identity = known.get(address);
  if (identity === undefined) throw new Error(`party ${address} was not read`);
  if (identity.kind !== 'timelock') return identity;
  if (level >= TIMELOCK_DEPTH) return unidentified(`a timelock ${level} levels deep, whose members would sit deeper than ${TIMELOCK_DEPTH}`);
  const path = [...above, address];
  // A member that is this timelock or one above it acts only through the others, so it adds no way to act.
  const resolved = identity.members.filter((m) => !path.includes(m.address)).map((m) => ({ ...m, as: resolve(m.address, level + 1, path, known) }));
  return weakestMember(identity.minDelay, resolved);
}

/**
 * Classifies the distinct party addresses of the Solana chain, each read once: the default key is absent; an SPL Token
 * multisig counts m of n; a system-owned on-curve key is a wallet; a pinned Chainlink timelock signer resolves its
 * proposers, bypassers and admins to a depth of three, and a pinned MCM signer counts its root quorum's fewest signers;
 * any other off-curve key with no program is tried as a Squads vault (KTD9); everything else is unidentified. The mint
 * and freeze authorities are never passed here (R7). Keys keep their base58 case (addressKey). A ChainReadError from
 * either endpoint propagates: the chain's reading fails rather than store a guess.
 */
export async function classifySolanaParties(
  deps: HttpDeps,
  endpoints: SolanaPartyEndpoints,
  addresses: readonly string[],
  cache: SquadsVaultCache,
): Promise<Map<string, PartyClassification>> {
  const ctx: Context = { deps, endpoints, cache };
  const parties = [...new Set(addresses.map(addressKey))];
  const known = new Map<string, Identity>();
  let frontier = parties;
  for (let level = 1; level <= TIMELOCK_DEPTH && frontier.length > 0; level++) {
    const fresh = [...new Set(frontier)].filter((a) => a !== SYSTEM_PROGRAM && !known.has(a));
    await identifyAll(ctx, fresh, known);
    frontier = fresh.flatMap((address) => {
      const identity = known.get(address)!;
      return identity.kind === 'timelock' ? identity.members.map((m) => m.address) : [];
    });
  }
  return new Map(parties.map((party) => [party, resolve(party, 1, [], known)]));
}
