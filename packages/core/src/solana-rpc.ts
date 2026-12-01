import { z } from 'zod';
import { postJsonRpc, type JsonRpcCall } from './eth-rpc';
import { ChainReadError, endpointName, rpcRequest } from './evm-read';
import type { HttpDeps } from './http';

const COMMITMENT = 'finalized';

export interface SolanaAccount {
  owner: string;
  lamports: number;
  executable: boolean;
  data: Uint8Array;
}

/** Accounts read in one call, so from one bank: `slot` is that bank's slot, and a key with no account reads null. */
export interface SolanaAccounts {
  slot: number;
  accounts: (SolanaAccount | null)[];
}

export interface SolanaSignature {
  signature: string;
  slot: number;
  blockTime: number | null;
  failed: boolean;
}

export interface SolanaTransaction {
  slot: number;
  blockTime: number | null;
  /** Static keys first, then those loaded from lookup tables (writable, then read-only), the order instructions index. */
  accountKeys: string[];
}

/** Solana answers null for things it does not hold (an account, a transaction), so a null result is an answer here. */
const solanaRpc: JsonRpcCall = async (deps, url, method, params) => {
  const body = await postJsonRpc(deps, url, method, params);
  if (body.error !== undefined && body.error !== null) throw new Error(body.error.message ?? 'error');
  return body.result ?? null;
};

const SLOT = z.number().int().nonnegative();

const AccountInfo = z.object({
  owner: z.string(),
  lamports: z.number(),
  executable: z.boolean(),
  data: z.tuple([z.string(), z.literal('base64')]),
});

const MultipleAccounts = z.object({ context: z.object({ slot: SLOT }), value: z.array(AccountInfo.nullable()) });

const Signatures = z.array(z.object({ signature: z.string(), slot: SLOT, blockTime: z.number().int().nullable().optional(), err: z.unknown() }));

const Transaction = z
  .object({
    slot: SLOT,
    blockTime: z.number().int().nullable().optional(),
    transaction: z.object({ message: z.object({ accountKeys: z.array(z.string()) }) }),
    meta: z.object({ loadedAddresses: z.object({ writable: z.array(z.string()), readonly: z.array(z.string()) }).optional() }).nullable(),
  })
  .nullable();

/** A request whose answer fails `schema` means the endpoint misbehaved, so the chain's reading fails. */
async function call<S extends z.ZodType>(deps: HttpDeps, rpcUrl: string, method: string, params: unknown[], schema: S): Promise<z.output<S>> {
  const answer = await rpcRequest(deps, rpcUrl, method, params, solanaRpc);
  const parsed = schema.safeParse(answer);
  if (!parsed.success) throw new ChainReadError('endpoint', `${endpointName(rpcUrl)}: ${method} answered malformed: ${JSON.stringify(answer)?.slice(0, 200)}`);
  return parsed.data;
}

export function getGenesisHash(deps: HttpDeps, rpcUrl: string): Promise<string> {
  return call(deps, rpcUrl, 'getGenesisHash', [], z.string());
}

/** A byte range of each account's data, so a large account (a program's code) is never downloaded whole. */
export interface DataSlice {
  offset: number;
  length: number;
}

/** Up to 100 accounts at finalized commitment, in key order; with `dataSlice`, only that range of each account's data. */
export async function getMultipleAccounts(deps: HttpDeps, rpcUrl: string, keys: readonly string[], dataSlice?: DataSlice): Promise<SolanaAccounts> {
  const config = { encoding: 'base64', commitment: COMMITMENT, ...(dataSlice === undefined ? {} : { dataSlice }) };
  const answer = await call(deps, rpcUrl, 'getMultipleAccounts', [keys, config], MultipleAccounts);
  return {
    slot: answer.context.slot,
    accounts: answer.value.map((a) => (a === null ? null : { owner: a.owner, lamports: a.lamports, executable: a.executable, data: Uint8Array.from(atob(a.data[0]), (c) => c.charCodeAt(0)) })),
  };
}

export const MAX_ACCOUNTS_PER_CALL = 100;

/** Accounts from batched calls, in key order; `slot` is the lowest batch's slot, null when there were no keys. */
export interface BatchedSolanaAccounts {
  slot: number | null;
  accounts: (SolanaAccount | null)[];
}

/** Any number of accounts, read one getMultipleAccounts call of up to 100 keys at a time, in order; a call answering the wrong count fails the chain. */
export async function getAccountsBatched(deps: HttpDeps, rpcUrl: string, keys: readonly string[], dataSlice?: DataSlice): Promise<BatchedSolanaAccounts> {
  const accounts: (SolanaAccount | null)[] = [];
  let slot: number | null = null;
  for (let i = 0; i < keys.length; i += MAX_ACCOUNTS_PER_CALL) {
    const batch = keys.slice(i, i + MAX_ACCOUNTS_PER_CALL);
    const read = await getMultipleAccounts(deps, rpcUrl, batch, dataSlice);
    if (read.accounts.length !== batch.length) throw new ChainReadError('endpoint', `${endpointName(rpcUrl)}: getMultipleAccounts answered ${read.accounts.length} accounts for ${batch.length} keys`);
    accounts.push(...read.accounts);
    slot = Math.min(slot ?? read.slot, read.slot);
  }
  return { slot, accounts };
}

/** The unix time of a slot's block; a node holding no time for it fails the chain, as the reading cannot be dated. */
export async function getBlockTime(deps: HttpDeps, rpcUrl: string, slot: number): Promise<number> {
  const time = await call(deps, rpcUrl, 'getBlockTime', [slot], z.number().int().nullable());
  if (time === null) throw new ChainReadError('endpoint', `${endpointName(rpcUrl)}: getBlockTime holds no time for slot ${slot}`);
  return time;
}

/** An address's finalized transactions, newest first. */
export async function getSignaturesForAddress(deps: HttpDeps, rpcUrl: string, address: string, options: { limit?: number; before?: string } = {}): Promise<SolanaSignature[]> {
  const answer = await call(deps, rpcUrl, 'getSignaturesForAddress', [address, { commitment: COMMITMENT, ...options }], Signatures);
  return answer.map((s) => ({ signature: s.signature, slot: s.slot, blockTime: s.blockTime ?? null, failed: s.err !== null && s.err !== undefined }));
}

/** A finalized transaction's slot and account keys; null when the node does not hold it. */
export async function getTransaction(deps: HttpDeps, rpcUrl: string, signature: string): Promise<SolanaTransaction | null> {
  const params = [signature, { encoding: 'json', commitment: COMMITMENT, maxSupportedTransactionVersion: 0 }];
  const answer = await call(deps, rpcUrl, 'getTransaction', params, Transaction);
  if (answer === null) return null;
  const loaded = answer.meta?.loadedAddresses;
  return {
    slot: answer.slot,
    blockTime: answer.blockTime ?? null,
    accountKeys: [...answer.transaction.message.accountKeys, ...(loaded?.writable ?? []), ...(loaded?.readonly ?? [])],
  };
}
