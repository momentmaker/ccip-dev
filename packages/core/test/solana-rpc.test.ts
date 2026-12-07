import { describe, expect, it } from 'vitest';
import type { HttpDeps } from '../src/http';
import { getBlockTime, getGenesisHash, getMultipleAccounts, getSignaturesForAddress, getTransaction } from '../src/solana-rpc';
import { fakeFetch, jsonResponse, type FakeRoute } from '../src/testing';

const RPC = 'https://solana.example';
const SLOT = 475_574_816;
const MAINNET_GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const LINK_MINT = 'LinkhB3afbBKb2EQQu7s7umdZceV3wcvAUJhQAfQ23L';
const MISSING = 'Gm3EKBKnMy3B66haWpx9NfiKxUo9eb2vhTJ23XeMQV1V';
const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBjBXbbV7cjxSHz';

type Answer = { result: unknown } | { status: number; headers?: Record<string, string> };

/** Answers each JSON-RPC method from its queue of answers in turn, recording the requests it saw. */
function solanaNode(answers: Record<string, Answer[]>) {
  const requests: { method: string; params: unknown[] }[] = [];
  const route: FakeRoute = (url, init) => {
    if (url !== RPC) return undefined;
    const { method, params } = JSON.parse(String(init?.body)) as { method: string; params: unknown[] };
    requests.push({ method, params });
    const answer = answers[method]?.shift();
    if (!answer) throw new Error(`no answer queued for ${method}`);
    if ('status' in answer) return new Response('busy', { status: answer.status, headers: answer.headers });
    return jsonResponse({ jsonrpc: '2.0', id: 1, result: answer.result });
  };
  return { route, requests };
}

const depsWith = (route: FakeRoute, sleeps: number[] = []): HttpDeps => ({ fetch: fakeFetch(route), sleep: async (ms) => { sleeps.push(ms); }, clock: () => 0 });

const LINK_ACCOUNT = { owner: TOKEN_PROGRAM, lamports: 1_461_600, executable: false, rentEpoch: 0, space: 3, data: ['AQID', 'base64'] };
const accountsAnswer = { result: { context: { apiVersion: '4.4.2', slot: SLOT }, value: [LINK_ACCOUNT, null] } };

describe('getGenesisHash', () => {
  it('returns the genesis hash the endpoint answers', async () => {
    const node = solanaNode({ getGenesisHash: [{ result: MAINNET_GENESIS }] });
    expect(await getGenesisHash(depsWith(node.route), RPC)).toBe(MAINNET_GENESIS);
  });
});

describe('getMultipleAccounts', () => {
  it('returns the context slot, each account decoded from base64, and null for an account that does not exist', async () => {
    // #given a node holding the LINK mint but not the second key
    const node = solanaNode({ getMultipleAccounts: [accountsAnswer] });
    // #when both are fetched
    const read = await getMultipleAccounts(depsWith(node.route), RPC, [LINK_MINT, MISSING]);
    // #then the slot, the mint's owner and bytes, and a null come back
    expect(read).toEqual({ slot: SLOT, accounts: [{ owner: TOKEN_PROGRAM, lamports: 1_461_600, executable: false, data: Uint8Array.from([1, 2, 3]) }, null] });
  });

  it('asks for base64 data at finalized commitment', async () => {
    const node = solanaNode({ getMultipleAccounts: [accountsAnswer] });
    await getMultipleAccounts(depsWith(node.route), RPC, [LINK_MINT, MISSING]);
    expect(node.requests[0]!.params).toEqual([[LINK_MINT, MISSING], { encoding: 'base64', commitment: 'finalized' }]);
  });

  it('asks for only the given slice of each account when a data slice is passed', async () => {
    // #given a node holding the LINK mint
    const node = solanaNode({ getMultipleAccounts: [accountsAnswer] });
    // #when its first 45 bytes are fetched
    await getMultipleAccounts(depsWith(node.route), RPC, [LINK_MINT, MISSING], { offset: 0, length: 45 });
    // #then the request carries the slice
    expect(node.requests[0]!.params).toEqual([[LINK_MINT, MISSING], { encoding: 'base64', commitment: 'finalized', dataSlice: { offset: 0, length: 45 } }]);
  });

  it('succeeds after backing off from an HTTP 429', async () => {
    // #given a node that rate-limits once, asking for a 2 s wait
    const node = solanaNode({ getMultipleAccounts: [{ status: 429, headers: { 'retry-after': '2' } }, accountsAnswer] });
    const sleeps: number[] = [];
    // #when the accounts are fetched
    const read = await getMultipleAccounts(depsWith(node.route, sleeps), RPC, [LINK_MINT, MISSING]);
    // #then the read answers after waiting the asked 2 s
    expect([read.slot, sleeps]).toEqual([SLOT, [2000]]);
  });

  it('fails as an endpoint error after three server errors', async () => {
    const node = solanaNode({ getMultipleAccounts: [{ status: 500 }, { status: 502 }, { status: 500 }] });
    await expect(getMultipleAccounts(depsWith(node.route), RPC, [LINK_MINT])).rejects.toMatchObject({ name: 'ChainReadError', kind: 'endpoint' });
  });

  it('fails as an endpoint error when the answer is not an accounts list', async () => {
    const node = solanaNode({ getMultipleAccounts: [{ result: { value: 'nope' } }] });
    await expect(getMultipleAccounts(depsWith(node.route), RPC, [LINK_MINT])).rejects.toMatchObject({ name: 'ChainReadError', kind: 'endpoint' });
  });
});

describe('getBlockTime', () => {
  it('returns the unix time of a slot', async () => {
    const node = solanaNode({ getBlockTime: [{ result: 1_795_955_990 }] });
    expect(await getBlockTime(depsWith(node.route), RPC, SLOT)).toBe(1_795_955_990);
  });

  it('fails as an endpoint error when the node holds no time for the slot', async () => {
    const node = solanaNode({ getBlockTime: [{ result: null }] });
    await expect(getBlockTime(depsWith(node.route), RPC, SLOT)).rejects.toMatchObject({ name: 'ChainReadError', kind: 'endpoint' });
  });
});

describe('getSignaturesForAddress', () => {
  it('returns the signatures newest first with their slot, time and whether they failed', async () => {
    // #given a vault with one failed and one successful transaction
    const node = solanaNode({
      getSignaturesForAddress: [{ result: [
        { signature: 'sig2', slot: SLOT, blockTime: 1_795_955_990, err: { InstructionError: [0, 'Custom'] }, memo: null, confirmationStatus: 'finalized' },
        { signature: 'sig1', slot: SLOT - 10, blockTime: null, err: null, memo: null, confirmationStatus: 'finalized' },
      ] }],
    });
    // #when its history is fetched
    const signatures = await getSignaturesForAddress(depsWith(node.route), RPC, MISSING, { limit: 2 });
    // #then both come back in the node's order
    expect(signatures).toEqual([
      { signature: 'sig2', slot: SLOT, blockTime: 1_795_955_990, failed: true },
      { signature: 'sig1', slot: SLOT - 10, blockTime: null, failed: false },
    ]);
  });
});

describe('getTransaction', () => {
  it('returns the slot and every account key, those loaded from lookup tables last', async () => {
    // #given a v0 transaction with two static keys and two loaded ones
    const node = solanaNode({
      getTransaction: [{ result: {
        slot: SLOT,
        blockTime: 1_795_955_990,
        transaction: { message: { accountKeys: ['k1', 'k2'] }, signatures: ['sig1'] },
        meta: { err: null, loadedAddresses: { writable: ['w1'], readonly: ['r1'] } },
      } }],
    });
    // #when it is fetched
    // #then static, loaded-writable and loaded-readonly keys come back in that order
    expect(await getTransaction(depsWith(node.route), RPC, 'sig1')).toEqual({ slot: SLOT, blockTime: 1_795_955_990, accountKeys: ['k1', 'k2', 'w1', 'r1'] });
  });

  it('returns null for a transaction the node does not hold', async () => {
    const node = solanaNode({ getTransaction: [{ result: null }] });
    expect(await getTransaction(depsWith(node.route), RPC, 'sig1')).toBeNull();
  });
});

describe('Solana error messages', () => {
  const KEYED = 'https://rpc.example/?api-key=SECRET123';

  it('names a node answering malformed without its query string', async () => {
    const deps: HttpDeps = { fetch: fakeFetch(() => jsonResponse({ jsonrpc: '2.0', id: 1, result: 42 })), sleep: async () => {}, clock: () => 0 };
    const err = await getGenesisHash(deps, KEYED).catch((e: Error) => e);
    expect((err as Error).message).toContain('https://rpc.example');
    expect((err as Error).message).not.toContain('SECRET123');
  });
});
