import { describe, expect, it } from 'vitest';
import { evaluateChecks, type PassportRow, type SingleKeyResult } from '../src/passport-checks';
import type { Party, RawSettings } from '../src/passport-read';
import type { PartyClassification } from '../src/passport-principals';
import { classifySolanaParties, squadsVaultAddress, type SquadsMatch, type SquadsVaultCache } from '../src/passport-principals-solana';
import { findProgramAddress, pubkeyBytes } from '../src/solana-pda';
import { fakeFetch, jsonResponse, type FakeRoute } from '../src/testing';
import solana from './fixtures/passport/principals/solana.json';

const RPC = 'https://solana.example';
const HISTORY = 'https://history.example';
const ENDPOINTS = { rpcUrl: RPC, historyRpcUrl: HISTORY };
const SOLANA = '124615329519749607';
const TODAY = '2026-11-30';

const LIVE = {
  reusdVault: '8trS7JTXGHrHmzE5UUnV1iJ11ipK3tkFZESHdeK2JETn',
  reusdMultisig: '5CSq8vgDr1QhcVjYD4Dwu4qd8m1WpUQ8BGS3Z1vzzcFq',
  primeVault: 'HYPHo7J1EZLJ5qmZujQDijyG77E2BzuMwJmCUQy88VBS',
  primeMultisig: 'G5DMew3Gp3qBPCHXKkGrrG9hiihSM41JbUtkcuh4ch5s',
  timelockSigner: 'GoFoFfEDgALWRTw5dSY3VZQSwbFpvBEhDv1sFAWzYpbf',
  proposerMcm: 'BYvKjvFwp26sbTNUJowoQpf2LQjR8mrKnY92cnCFLDai',
  bypasserMcm: '4znqm4V2iQYBqjSJvwwJN3TXSLGRxyf6W5pkyDCF3JWC',
  splMultisig: 'ALGjEEQcjtJS7aQXvDPoFTLdp74t1ub9w8rVwKbsSHB2',
  wallet: 'Hhg2VPSCkvhQd4pWki2kF2XuM5dV5y3uoPGrU2j6ruAG',
  linkPoolState: 'Gu68eAsbqHG8Jx6yLPWu3JDZEdCUzTFnrTCeRQKEy1br',
  unfundedWallet: '4EeLm8a1ptp84yyPr3nkn2GFjgUJzDqQ4kgAUb22w3nF',
} as const;
const NO_KEY = '11111111111111111111111111111111';
/** An off-curve key no recorded multisig derives, given the reUSD vault's history so its search finds nothing. */
const STRANGER_VAULT = findProgramAddress([new TextEncoder().encode('no multisig')], 'SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf').address;

type Accounts = Record<string, { owner: string; lamports: number; executable: boolean; data: string[] } | null>;

/** Two endpoints over the recording: accounts on one, history on the other; anything unrecorded holds nothing. */
function solanaNodes(signatures: Record<string, unknown[]> = solana.signatures, edits: Accounts = {}) {
  const requests: { url: string; method: string; params: unknown[] }[] = [];
  const accounts = { ...(solana.accounts as Accounts), ...edits };
  const transactions = solana.transactions as Record<string, unknown>;
  const route: FakeRoute = (url, init) => {
    const { method, params } = JSON.parse(String(init?.body)) as { method: string; params: unknown[] };
    requests.push({ url, method, params });
    const result = (value: unknown) => jsonResponse({ jsonrpc: '2.0', id: 1, result: value });
    if (url === RPC && method === 'getMultipleAccounts') return result({ context: { slot: solana.slot }, value: (params[0] as string[]).map((k) => accounts[k] ?? null) });
    if (url === HISTORY && method === 'getSignaturesForAddress') return result(signatures[params[0] as string] ?? []);
    if (url === HISTORY && method === 'getTransaction') return result(transactions[params[0] as string] ?? null);
    throw new Error(`no answer for ${method} on ${url}`);
  };
  return { route, requests };
}

function memoryCache(entries: Record<string, SquadsMatch> = {}): SquadsVaultCache & { puts: [string, SquadsMatch][] } {
  const stored = new Map(Object.entries(entries));
  const puts: [string, SquadsMatch][] = [];
  return {
    puts,
    get: async (vault) => stored.get(vault) ?? null,
    put: async (vault, match) => {
      puts.push([vault, match]);
      stored.set(vault, match);
    },
  };
}

async function classify(parties: readonly string[], { cache = memoryCache(), signatures, accounts }: { cache?: SquadsVaultCache; signatures?: Record<string, unknown[]>; accounts?: Accounts } = {}) {
  const nodes = solanaNodes(signatures, accounts);
  const out = await classifySolanaParties({ fetch: fakeFetch(nodes.route), sleep: async () => {}, clock: () => 0 }, ENDPOINTS, parties, cache);
  return { out, requests: nodes.requests };
}

const classifyOne = async (party: string, options?: Parameters<typeof classify>[1]): Promise<PartyClassification> => (await classify([party], options)).out.get(party)!;
const historyCalls = (requests: { url: string }[]) => requests.filter((r) => r.url === HISTORY).length;

const SPL_MULTISIG_REASON = 'an SPL Token multisig, whose m of n binds only SPL Token instructions; any other program sees the single key it was created at';

describe('classifySolanaParties: keys and SPL multisigs', () => {
  it('reads a system-owned on-curve key as a wallet with one signer', async () => {
    expect(await classifyOne(LIVE.wallet)).toEqual({ kind: 'wallet', signers: 1 });
  });

  it('reads an on-curve key that holds no account as a wallet', async () => {
    expect(await classifyOne(LIVE.unfundedWallet)).toEqual({ kind: 'wallet', signers: 1 });
  });

  it('leaves the live 1-of-2 SPL Token multisig unidentified, as only SPL Token enforces its m of n', async () => {
    expect(await classifyOne(LIVE.splMultisig)).toEqual({ kind: 'unidentified', signers: null, reason: SPL_MULTISIG_REASON });
  });

  it('reads the default key as absent without reading the chain', async () => {
    const { out, requests } = await classify([NO_KEY]);
    expect(out.get(NO_KEY)).toEqual({ kind: 'absent', signers: null });
    expect(requests).toHaveLength(0);
  });

  it('leaves an off-curve account owned by an unknown program unidentified, naming the program', async () => {
    expect(await classifyOne(LIVE.linkPoolState)).toEqual({ kind: 'unidentified', signers: null, reason: 'an account owned by the program 41FGToCmdaWa1dgZLKFAjvmx6e6AjVTX7SVRibvsMGVB' });
  });

  it('keys every classification by the exact base58 text', async () => {
    const { out } = await classify([LIVE.wallet, LIVE.wallet]);
    expect([...out.keys()]).toEqual([LIVE.wallet]);
  });
});

describe('classifySolanaParties: Squads vaults', () => {
  it('finds the reUSD vault\'s 3-of-5 multisig in its newest transaction, on the history endpoint, and caches it', async () => {
    const cache = memoryCache();
    const { out, requests } = await classify([LIVE.reusdVault], { cache });
    expect(out.get(LIVE.reusdVault)).toEqual({ kind: 'squads', signers: 3, multisig: { threshold: 3, members: 5 } });
    expect(cache.puts).toEqual([[LIVE.reusdVault, { multisig: LIVE.reusdMultisig, vaultIndex: 0 }]]);
    expect(requests.filter((r) => r.url === HISTORY).map((r) => r.method)).toEqual(['getSignaturesForAddress', 'getTransaction']);
  });

  it('counts only the voting members of PRIME\'s 4-of-8 multisig', async () => {
    expect(await classifyOne(LIVE.primeVault)).toEqual({ kind: 'squads', signers: 4, multisig: { threshold: 4, members: 7 } });
  });

  it('uses a cached match that still derives the vault without reading history', async () => {
    const cache = memoryCache({ [LIVE.reusdVault]: { multisig: LIVE.reusdMultisig, vaultIndex: 0 } });
    const { out, requests } = await classify([LIVE.reusdVault], { cache });
    expect(out.get(LIVE.reusdVault)).toMatchObject({ kind: 'squads', signers: 3 });
    expect(historyCalls(requests)).toBe(0);
    expect(cache.puts).toEqual([]);
  });

  it('searches history again when the cached multisig no longer derives the vault, and caches the new match', async () => {
    const cache = memoryCache({ [LIVE.reusdVault]: { multisig: LIVE.primeMultisig, vaultIndex: 0 } });
    const { out, requests } = await classify([LIVE.reusdVault], { cache });
    expect(out.get(LIVE.reusdVault)).toMatchObject({ kind: 'squads', signers: 3, multisig: { members: 5 } });
    expect(historyCalls(requests)).toBeGreaterThan(0);
    expect(cache.puts).toEqual([[LIVE.reusdVault, { multisig: LIVE.reusdMultisig, vaultIndex: 0 }]]);
  });

  it('leaves a vault unidentified when no account in its history derives it, and caches nothing (AE5)', async () => {
    const cache = memoryCache();
    const signatures = { [STRANGER_VAULT]: solana.signatures[LIVE.reusdVault] };
    expect(await classifyOne(STRANGER_VAULT, { cache, signatures })).toMatchObject({ kind: 'unidentified', signers: null, reason: expect.stringContaining('no Squads vault') });
    expect(cache.puts).toEqual([]);
  });

  it('leaves an off-curve key with no history unidentified', async () => {
    expect(await classifyOne(STRANGER_VAULT)).toMatchObject({ kind: 'unidentified', signers: null });
  });

  it('leaves a controlled multisig unidentified, as its config authority can change the members alone', async () => {
    // #given the reUSD multisig with the wallet written over its config authority (bytes 40 to 72)
    const recorded = (solana.accounts as Accounts)[LIVE.reusdMultisig]!;
    const bytes = Uint8Array.from(atob(recorded.data[0]!), (c) => c.charCodeAt(0));
    bytes.set(pubkeyBytes(LIVE.wallet), 40);
    const accounts = { [LIVE.reusdMultisig]: { ...recorded, data: [btoa(String.fromCharCode(...bytes)), 'base64'] } };
    // #when its vault is classified
    const result = await classifyOne(LIVE.reusdVault, { accounts });
    // #then it is unidentified, naming the authority
    expect(result).toMatchObject({ kind: 'unidentified', signers: null, reason: expect.stringContaining(LIVE.wallet) });
  });

  it('accepts a vault at an index other than 0', async () => {
    const vault = squadsVaultAddress(LIVE.reusdMultisig, 3);
    const cache = memoryCache();
    const signatures = { [vault]: solana.signatures[LIVE.reusdVault] };
    expect(await classifyOne(vault, { cache, signatures })).toMatchObject({ kind: 'squads', signers: 3 });
    expect(cache.puts).toEqual([[vault, { multisig: LIVE.reusdMultisig, vaultIndex: 3 }]]);
  });
});

describe('classifySolanaParties: the Chainlink timelock', () => {
  it('takes the weakest of the live timelock\'s proposer and bypasser MCMs, leaving out itself as admin', async () => {
    const { out, requests } = await classify([LIVE.timelockSigner]);
    expect(out.get(LIVE.timelockSigner)).toEqual({
      kind: 'timelock',
      signers: 4,
      timelock: {
        minDelay: '10800',
        members: [
          { address: LIVE.proposerMcm, roles: ['proposer'], kind: 'mcms', signers: 4 },
          { address: LIVE.bypasserMcm, roles: ['bypasser'], kind: 'mcms', signers: 8 },
        ],
        decidedBy: [LIVE.proposerMcm],
      },
    });
    expect(historyCalls(requests)).toBe(0);
  });
});

const party = (address: string): Party => ({ state: 'address', address });

function solanaRow(parties: { owner: string; upgradeAuthority: string | null }, classified: Map<string, PartyClassification>): PassportRow {
  const settings: RawSettings = {
    token: '2uxaYT1fVrp6Fg2BrxQcyKSW91hefM6dG9krpbeDiirT',
    administrator: parties.owner,
    pendingAdministrator: NO_KEY,
    pool: 'GGinmYvCagQUfXdYAvBD2G3G24jecgeyWYpiK7oBwrM2',
    poolType: { value: { typeAndVersion: 'BurnMint', name: 'BurnMint', version: '', line: null, standard: true } },
    parties: {
      poolOwner: party(parties.owner),
      registryAdministrator: party(parties.owner),
      rateLimitAdmin: party(parties.owner),
      hooksOwner: { state: 'absent' },
      proxyAdmin: parties.upgradeAuthority === null ? { state: 'absent' } : party(parties.upgradeAuthority),
    },
    hooks: { value: null },
    allowedFinality: { reason: 'getter missing' },
    lanes: { value: [] },
  };
  const reading = { readOn: TODAY, settings, parties: Object.fromEntries(classified) };
  return { chain: SOLANA, token: settings.token, symbol: 'reUSD', name: 'reUSD', decimals: 6, priceUsd: null, unreadableByDesign: null, reading };
}

async function singleKey(owner: string, upgradeAuthority: string | null, options?: Parameters<typeof classify>[1]): Promise<SingleKeyResult> {
  const { out } = await classify([owner, ...(upgradeAuthority === null ? [] : [upgradeAuthority])], options);
  const results = evaluateChecks({ rows: [solanaRow({ owner, upgradeAuthority }, out)], corrections: [], previous: [], verifierNames: {}, today: TODAY });
  return results.find((r): r is SingleKeyResult => r.check === 'single-key')!;
}

describe('single key on Solana', () => {
  it('is clear (multi-signer) for a Squads 3-of-5 owner with the Chainlink timelock as upgrade authority (AE3)', async () => {
    const result = await singleKey(LIVE.reusdVault, LIVE.timelockSigner);
    expect(result).toMatchObject({ value: 'clear', reason: 'multi-signer' });
    expect(result.facts.parties.map((p) => [p.role, p.kind, p.signers, p.keys])).toEqual([
      ['poolOwner', 'squads', 3, 5],
      ['registryAdministrator', 'squads', 3, 5],
      ['rateLimitAdmin', 'squads', 3, 5],
      ['hooksOwner', 'absent', null, null],
      ['proxyAdmin', 'timelock', 4, null],
    ]);
  });

  it('is flagged, decided by the upgrade authority, when a wallet can upgrade the pool program (AE4)', async () => {
    expect(await singleKey(LIVE.reusdVault, LIVE.wallet)).toMatchObject({ value: 'flagged', reason: 'single-key', facts: { decidedBy: ['proxyAdmin'] } });
  });

  it('is "not readable (party-unidentified)" when the owner vault\'s multisig cannot be found (AE5)', async () => {
    const signatures = { [STRANGER_VAULT]: solana.signatures[LIVE.reusdVault] };
    expect(await singleKey(STRANGER_VAULT, LIVE.timelockSigner, { signatures })).toMatchObject({ value: 'not readable', reason: 'party-unidentified', facts: { decidedBy: ['poolOwner', 'registryAdministrator', 'rateLimitAdmin'] } });
  });

  it('counts a frozen program\'s upgrade authority as absent', async () => {
    const result = await singleKey(LIVE.reusdVault, null);
    expect(result).toMatchObject({ value: 'clear', reason: 'multi-signer' });
    expect(result.facts.parties.find((p) => p.role === 'proxyAdmin')).toEqual({ role: 'proxyAdmin', address: null, kind: 'absent', signers: null, keys: null });
  });
});
