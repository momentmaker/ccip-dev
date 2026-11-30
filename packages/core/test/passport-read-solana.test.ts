import { concatBytes } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import { base58Decode } from '../src/base58';
import { accountDiscriminator } from '../src/borsh';
import type { HttpDeps } from '../src/http';
import type { RawLane, RowReading } from '../src/passport-read';
import { readSolanaChain, type SolanaChainInput } from '../src/passport-read-solana';
import { chainConfigAddress, programDataAddress, SOLANA_BURN_MINT_POOL } from '../src/solana-accounts';
import { fakeFetch, fakeSolanaNode, jsonResponse, solanaFixtureAccounts, type FakeRoute, type FakeSolanaNodeOptions, type RecordedSolanaAccount } from '../src/testing';
import link from './fixtures/passport/solana/link.json';
import mew from './fixtures/passport/solana/mew.json';
import usdc from './fixtures/passport/solana/usdc.json';

const RPC = 'https://solana.example';
const BLOCK_TIME = 1_795_960_000;
const NOW_MS = (BLOCK_TIME + 600) * 1000;
const TIMELOCK = 'GoFoFfEDgALWRTw5dSY3VZQSwbFpvBEhDv1sFAWzYpbf';
const NO_KEY = '11111111111111111111111111111111';
const LINK_STATE = 'Gu68eAsbqHG8Jx6yLPWu3JDZEdCUzTFnrTCeRQKEy1br';
const UNLISTED_MINT = 'MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP4';

const ETHEREUM = '5009297550715157269';
const BASE = '15971525489660198786';
const SONIC = '1673871237479749969';
const ARBITRUM = '4949039107694359620';
const POLYGON = '4051577828743386545';
const SVM_REMOTE = '9999999999999999999';

const EVM_CHAINS = [ETHEREUM, BASE, SONIC, ARBITRUM, POLYGON, '3734403246176062136', '1923510103922296319', '6433500567565415381'];
const REMOTES: SolanaChainInput['remoteChains'] = EVM_CHAINS.map((selector) => ({ selector, family: 'EVM' }));

const deps = (route: FakeRoute): HttpDeps => ({ fetch: fakeFetch(route), sleep: async () => {}, clock: () => NOW_MS });

function node(accounts: Record<string, RecordedSolanaAccount>, overrides: Partial<FakeSolanaNodeOptions> = {}) {
  return fakeSolanaNode({ slot: link.slot, blockTime: BLOCK_TIME, accounts, ...overrides });
}

async function readRow(accounts: Record<string, RecordedSolanaAccount>, token: string, remoteChains = REMOTES): Promise<RowReading> {
  const reading = await readSolanaChain(deps(node(accounts)), RPC, { tokens: [token], remoteChains });
  return reading.readings[0]!;
}

function lanesOf(row: RowReading): RawLane[] {
  if (row.status !== 'read' || !('value' in row.settings.lanes)) throw new Error(`no lanes in ${JSON.stringify(row)}`);
  return row.settings.lanes.value;
}

const limit = (capacity: string, rate: string) => ({ value: { isEnabled: true, capacity, rate } });
const linkLane = (remoteChainSelector: string, pool: string, token: string): RawLane => ({
  remoteChainSelector,
  remoteToken: { value: token },
  remotePools: { value: [pool] },
  outbound: limit('50000000000000', '13880000000'),
  inbound: limit('50000000000000', '13880000000'),
  fastOutbound: { reason: 'getter missing' },
  fastInbound: { reason: 'getter missing' },
  poolVerifiers: { reason: 'getter missing' },
  laneVerifiers: { value: { onRamp: '1.x' } },
});

const u32 = (n: number) => Uint8Array.of(n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24);
const u64 = (n: bigint) => Uint8Array.from({ length: 8 }, (_, i) => Number((n >> BigInt(8 * i)) & 0xffn));
const remoteAddress = (bytes: Uint8Array) => concatBytes(u32(bytes.length), bytes);
const bucket = () => concatBytes(u64(0n), u64(0n), Uint8Array.of(1), u64(1000n), u64(10n));

/** A standard-layout ChainConfig naming one remote pool and a remote token by their raw bytes. */
function chainConfigAccount(address: string, pool: Uint8Array, token: Uint8Array): RecordedSolanaAccount {
  const data = concatBytes(accountDiscriminator('ChainConfig'), u32(1), remoteAddress(pool), remoteAddress(token), Uint8Array.of(9), bucket(), bucket());
  return { address, owner: SOLANA_BURN_MINT_POOL, data: btoa(String.fromCharCode(...data)) };
}

describe('readSolanaChain', () => {
  it("reads LINK's row: its State as the pool, its parties, its lanes and their limits", async () => {
    // #given a node serving LINK's recorded accounts
    // #when LINK is read against every CCIP selector
    const row = await readRow(solanaFixtureAccounts(link), link.mint);
    // #then the reading matches the accounts as decoded by hand
    expect(row).toEqual({
      token: link.mint,
      status: 'read',
      settings: {
        token: link.mint,
        administrator: TIMELOCK,
        pendingAdministrator: NO_KEY,
        pool: LINK_STATE,
        poolProgram: SOLANA_BURN_MINT_POOL,
        poolType: { value: { typeAndVersion: 'BurnMint 1.6', name: 'BurnMint', version: '1.6', line: '1.6', standard: true } },
        parties: {
          poolOwner: { state: 'address', address: TIMELOCK },
          registryAdministrator: { state: 'address', address: TIMELOCK },
          rateLimitAdmin: { state: 'address', address: TIMELOCK },
          hooksOwner: { state: 'absent' },
          proxyAdmin: { state: 'address', address: TIMELOCK },
        },
        hooks: { value: null },
        allowedFinality: { reason: 'getter missing' },
        lanes: {
          value: [
            linkLane(SONIC, '0x554652e7f10fb8aa3e12226213c6826f98b09cf0', '0x71052bae71c25c78e37fd12e5ff1101a71d9018f'),
            linkLane(ETHEREUM, '0x1b7492c3bd23a4adb448710e4275ff14a5288932', '0x514910771af9ca656af840dff83e8264ecf986ca'),
            linkLane(BASE, '0xba148baf60ccc4d7d86aed4fcff04d5b3265cad4', '0x88fb150bdc53a65fe94dea0c9ba0a6daf8c6e196'),
          ],
        },
      },
    });
  });

  it('dates the reading by the block time of the lowest slot any batch answered from', async () => {
    // #given a node whose batches answer from slots that move up and down
    const fake = node(solanaFixtureAccounts(link), { slot: (call) => [500, 480, 520, 510][call] ?? 530 });
    // #when LINK is read
    const reading = await readSolanaChain(deps(fake), RPC, { tokens: [link.mint], remoteChains: REMOTES });
    // #then the lowest slot is kept, its block time asked for and its day the reading's day
    expect([reading.slot, reading.timestamp, reading.readOn, fake.requests.find((r) => r.method === 'getBlockTime')?.params]).toEqual([480, BLOCK_TIME, '2026-11-29', [480]]);
  });

  it('reads a mint with no registry entry as having no pool set', async () => {
    // #given a node holding nothing for the mint
    // #when it is read
    const row = await readRow({}, UNLISTED_MINT);
    // #then it reads like an EVM registry row with no pool
    const noPool = { state: 'missing', reason: 'no pool set' };
    expect(row).toEqual({
      token: UNLISTED_MINT,
      status: 'read',
      settings: {
        token: UNLISTED_MINT,
        administrator: NO_KEY,
        pendingAdministrator: NO_KEY,
        pool: NO_KEY,
        poolType: { reason: 'no pool set' },
        parties: { poolOwner: noPool, registryAdministrator: { state: 'absent' }, rateLimitAdmin: noPool, hooksOwner: noPool, proxyAdmin: noPool },
        hooks: { reason: 'no pool set' },
        allowedFinality: { reason: 'no pool set' },
        lanes: { reason: 'no pool set' },
      },
    });
  });

  it('keeps a selector with no chain config out of the lanes', async () => {
    // #given LINK, which holds no chain config for Arbitrum
    // #when it is read against Arbitrum among others
    const lanes = lanesOf(await readRow(solanaFixtureAccounts(link), link.mint));
    // #then Arbitrum is not a lane
    expect(lanes.map((l) => l.remoteChainSelector)).not.toContain(ARBITRUM);
  });

  it('renders a 32-byte left-padded EVM remote token and a 20-byte EVM remote pool as lowercase 20-byte hex', async () => {
    // #given LINK's Ethereum lane, which stores the token padded to 32 bytes and the pool as 20 bytes
    // #when it is read
    const lane = lanesOf(await readRow(solanaFixtureAccounts(link), link.mint)).find((l) => l.remoteChainSelector === ETHEREUM)!;
    // #then both read as 0x addresses
    expect([lane.remoteToken, lane.remotePools]).toEqual([{ value: '0x514910771af9ca656af840dff83e8264ecf986ca' }, { value: ['0x1b7492c3bd23a4adb448710e4275ff14a5288932'] }]);
  });

  it('renders a remote pool and token on an SVM chain in base58', async () => {
    // #given LINK with a lane to an SVM chain storing the remote pool and token as 32-byte keys
    const pool = 'Gu68eAsbqHG8Jx6yLPWu3JDZEdCUzTFnrTCeRQKEy1br';
    const address = chainConfigAddress(SOLANA_BURN_MINT_POOL, link.mint, SVM_REMOTE);
    const accounts = { ...solanaFixtureAccounts(link), [address]: chainConfigAccount(address, base58Decode(pool), base58Decode(link.mint)) };
    // #when it is read with that chain named SVM
    const lanes = lanesOf(await readRow(accounts, link.mint, [...REMOTES, { selector: SVM_REMOTE, family: 'SVM' }]));
    // #then the remote addresses read in base58
    const lane = lanes.find((l) => l.remoteChainSelector === SVM_REMOTE)!;
    expect([lane.remoteToken, lane.remotePools]).toEqual([{ value: link.mint }, { value: [pool] }]);
  });

  it("maps a CCIP 2.0 lane's verifier lists and fast-finality limits as an EVM 2.0 pool's", async () => {
    // #given USDC, whose Polygon lane holds a ChainConfigV2 and no fast-finality override
    // #when it is read
    const row = await readRow(solanaFixtureAccounts(usdc), usdc.mint);
    const polygon = lanesOf(row).find((l) => l.remoteChainSelector === POLYGON)!;
    // #then the lane carries the pool's verifiers and disabled fast limits, and the pool waits for finality
    const off = { value: { isEnabled: false, capacity: '0', rate: '0' } };
    const ccip = 'CCiTPESGEevd7TBU8EGBKrcxuRq7jx3YtW6tPidnscaZ';
    expect({ poolType: row.status === 'read' && row.settings.poolType, allowedFinality: row.status === 'read' && row.settings.allowedFinality, poolVerifiers: polygon.poolVerifiers, fastOutbound: polygon.fastOutbound, fastInbound: polygon.fastInbound, laneVerifiers: polygon.laneVerifiers }).toEqual({
      poolType: { value: { typeAndVersion: 'CCTP 2.0', name: 'CCTP', version: '2.0', line: '2.0', standard: true } },
      allowedFinality: { value: '0x00000000' },
      poolVerifiers: { value: { outbound: [ccip], thresholdOutbound: [], inbound: [ccip], thresholdInbound: [] } },
      fastOutbound: off,
      fastInbound: off,
      laneVerifiers: { reason: 'no onramp' },
    });
  });

  it("types an issuer's own program with the standard layout as OwnProgram", async () => {
    // #given MEW, whose pool runs on its own program
    // #when it is read
    const row = await readRow(solanaFixtureAccounts(mew), mew.mint);
    // #then its pool type is the standard OwnProgram
    expect(row.status === 'read' && row.settings.poolType).toEqual({ value: { typeAndVersion: 'OwnProgram 1.6', name: 'OwnProgram', version: '1.6', line: '1.6', standard: true } });
  });

  it('reads a pool whose State does not decode with the standard layout as an unrecognised pool type', async () => {
    // #given LINK with its State's bytes replaced
    const accounts = solanaFixtureAccounts(link);
    accounts[LINK_STATE] = { ...accounts[LINK_STATE]!, data: btoa('not a State account') };
    // #when it is read
    const row = await readRow(accounts, link.mint);
    // #then the pool type, owner and lanes are missing, so the checks read it as not recognised
    expect(row.status === 'read' && [row.settings.poolType, row.settings.parties.poolOwner, row.settings.lanes]).toEqual([
      { reason: 'getter missing' },
      { state: 'missing', reason: 'getter missing' },
      { reason: 'getter missing' },
    ]);
  });

  it('asks for only the header of ProgramData, never the program code', async () => {
    // #given a node serving LINK's accounts
    const fake = node(solanaFixtureAccounts(link));
    // #when LINK is read
    await readSolanaChain(deps(fake), RPC, { tokens: [link.mint], remoteChains: REMOTES });
    // #then the request holding ProgramData asks for its first 45 bytes
    const request = fake.requests.find((r) => r.method === 'getMultipleAccounts' && (r.params[0] as string[]).includes(programDataAddress(SOLANA_BURN_MINT_POOL)));
    expect(request?.params[1]).toMatchObject({ dataSlice: { offset: 0, length: 45 } });
  });

  it('asks for at most 100 accounts in one request', async () => {
    // #given 250 candidate remote chains
    const many = Array.from({ length: 250 }, (_, i) => ({ selector: String(1_000_000n + BigInt(i)), family: 'EVM' }));
    const fake = node(solanaFixtureAccounts(link));
    // #when LINK is read against them
    await readSolanaChain(deps(fake), RPC, { tokens: [link.mint], remoteChains: [...REMOTES, ...many] });
    // #then no request names more than 100 keys
    const sizes = fake.requests.filter((r) => r.method === 'getMultipleAccounts').map((r) => (r.params[0] as string[]).length);
    expect(Math.max(...sizes)).toBe(100);
  });

  it('fails the chain as stale when the lowest slot is more than 3 hours old', async () => {
    // #given a node whose slot's block is 3 hours and 1 second old
    const fake = node(solanaFixtureAccounts(link), { blockTime: NOW_MS / 1000 - 3 * 3600 - 1 });
    // #when LINK is read
    // #then the chain fails as stale
    await expect(readSolanaChain(deps(fake), RPC, { tokens: [link.mint], remoteChains: REMOTES })).rejects.toMatchObject({ name: 'ChainReadError', kind: 'stale-node' });
  });

  it('fails the chain as the wrong chain when the genesis hash is not mainnet', async () => {
    // #given a devnet node
    const fake = node(solanaFixtureAccounts(link), { genesisHash: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' });
    // #when it is read
    // #then the chain fails as the wrong chain, before any account is asked for
    await expect(readSolanaChain(deps(fake), RPC, { tokens: [link.mint], remoteChains: REMOTES })).rejects.toMatchObject({ name: 'ChainReadError', kind: 'wrong-chain' });
  });

  it('fails the chain as an endpoint error when the endpoint stops answering mid-read', async () => {
    // #given a node that answers two account batches and then only server errors
    const fake = node(solanaFixtureAccounts(link));
    let batches = 0;
    const failing: FakeRoute = (url, init) => {
      if (String(init?.body).includes('getMultipleAccounts') && ++batches > 2) return jsonResponse({ error: 'down' }, 503);
      return fake(url, init);
    };
    // #when LINK is read
    // #then the whole chain fails, so the worker keeps every row's stored reading
    await expect(readSolanaChain(deps(failing), RPC, { tokens: [link.mint], remoteChains: REMOTES })).rejects.toMatchObject({ name: 'ChainReadError', kind: 'endpoint' });
  });
});
