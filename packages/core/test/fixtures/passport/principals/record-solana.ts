/**
 * Records the Solana accounts and history the party classifier reads: the parties below, the accounts behind them, and
 * each Squads vault's recent signatures with its newest transaction and that transaction's accounts. Run from
 * packages/core: `pnpm exec tsx test/fixtures/passport/principals/record-solana.ts > test/fixtures/passport/principals/solana.json`.
 * The list is written by hand, apart from the classifier, so the fixture says what the chain answered.
 */
const RPC = 'https://api.mainnet-beta.solana.com';
const SQUADS = 'SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf';
const SIGNATURES = 5;

const PARTIES = {
  '8trS7JTXGHrHmzE5UUnV1iJ11ipK3tkFZESHdeK2JETn': 'Squads vault (index 0) of multisig 5CSq8v…, 3 of 5: owner, registry administrator and rate-limit admin of reUSD',
  'HYPHo7J1EZLJ5qmZujQDijyG77E2BzuMwJmCUQy88VBS': 'Squads vault (index 0) of multisig G5DMew…, 4 of 8 with 7 voters: owner, registry administrator and rate-limit admin of PRIME',
  'GoFoFfEDgALWRTw5dSY3VZQSwbFpvBEhDv1sFAWzYpbf': 'Chainlink timelock signer: upgrade authority of the shared BurnMint program, owner of the LINK pool',
  'ALGjEEQcjtJS7aQXvDPoFTLdp74t1ub9w8rVwKbsSHB2': 'SPL Token multisig, 1 of 2: mint authority of reUSD (never a party; a fixture of the layout)',
  'Hhg2VPSCkvhQd4pWki2kF2XuM5dV5y3uoPGrU2j6ruAG': 'wallet: rate-limit admin of MEW',
  'Gu68eAsbqHG8Jx6yLPWu3JDZEdCUzTFnrTCeRQKEy1br': 'LINK pool State, an off-curve account owned by the BurnMint program',
} as const;

const BEHIND = {
  '5CSq8vgDr1QhcVjYD4Dwu4qd8m1WpUQ8BGS3Z1vzzcFq': 'Squads multisig of reUSD vault 8trS7J…',
  'G5DMew3Gp3qBPCHXKkGrrG9hiihSM41JbUtkcuh4ch5s': 'Squads multisig of PRIME vault HYPHo7…',
  '9PAyynENMcbo5hhKhsC4CMMAN7HizZa9ndJx78VvfLW5': 'timelock Config of GoFoFfED…',
  'HeeJqaG2tcLF6rk4Z3MYuWvZt38BVcBL2anS2Db75hfr': 'proposer access controller of 9PAyyn…',
  'Gy7sHb3kewuJHGrgeaAEjJXgPtZpDhZYfBBw5CTV5dbo': 'bypasser access controller of 9PAyyn…',
  '3EmzQjuMvYkvTvCyN42exxDgvTK9HHZxBwLxVdVQRLq8': 'MCM MultisigConfig of proposer BYvKjv…',
  'EFiaui1EEQyGY1jQrzpmiyQP1LcVfrqNbwi1eoUEYYgT': 'MCM MultisigConfig of bypasser 4znqm4…',
} as const;

const VAULTS = ['8trS7JTXGHrHmzE5UUnV1iJ11ipK3tkFZESHdeK2JETn', 'HYPHo7J1EZLJ5qmZujQDijyG77E2BzuMwJmCUQy88VBS'];

interface RpcAccount {
  owner: string;
  lamports: number;
  executable: boolean;
  data: [string, 'base64'];
}

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${method}`);
  const body = (await res.json()) as { result?: T; error?: { message: string } };
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result as T;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 600));
const COMMITMENT = { commitment: 'finalized' } as const;

async function accounts(keys: string[], keepData: (account: RpcAccount) => boolean): Promise<{ slot: number; accounts: Record<string, RpcAccount | null> }> {
  const answer = await rpc<{ context: { slot: number }; value: (RpcAccount | null)[] }>('getMultipleAccounts', [keys, { encoding: 'base64', ...COMMITMENT }]);
  const kept = answer.value.map((a) => (a === null ? null : { owner: a.owner, lamports: a.lamports, executable: a.executable, data: [keepData(a) ? a.data[0] : '', 'base64'] as [string, 'base64'] }));
  return { slot: answer.context.slot, accounts: Object.fromEntries(keys.map((k, i) => [k, kept[i]!])) };
}

const read = await accounts([...Object.keys(PARTIES), ...Object.keys(BEHIND)], () => true);
const recordedAccounts: Record<string, RpcAccount | null> = { ...read.accounts };
const signatures: Record<string, unknown[]> = {};
const transactions: Record<string, unknown> = {};

for (const vault of VAULTS) {
  await settle();
  const list = await rpc<{ signature: string; slot: number; blockTime: number | null; err: unknown }[]>('getSignaturesForAddress', [vault, { limit: SIGNATURES, ...COMMITMENT }]);
  signatures[vault] = list.map(({ signature, slot, blockTime, err }) => ({ signature, slot, blockTime, err }));
  await settle();
  const tx = await rpc<{ slot: number; blockTime: number | null; transaction: { message: { accountKeys: string[] } }; meta: { loadedAddresses?: { writable: string[]; readonly: string[] } } }>('getTransaction', [
    list[0]!.signature,
    { encoding: 'json', maxSupportedTransactionVersion: 0, ...COMMITMENT },
  ]);
  transactions[list[0]!.signature] = { slot: tx.slot, blockTime: tx.blockTime, transaction: { message: { accountKeys: tx.transaction.message.accountKeys } }, meta: { loadedAddresses: tx.meta.loadedAddresses ?? { writable: [], readonly: [] } } };
  const keys = [...tx.transaction.message.accountKeys, ...(tx.meta.loadedAddresses?.writable ?? []), ...(tx.meta.loadedAddresses?.readonly ?? [])];
  await settle();
  const fresh = keys.filter((k) => !(k in recordedAccounts));
  Object.assign(recordedAccounts, (await accounts(fresh, (a) => a.owner === SQUADS)).accounts);
}

console.log(
  JSON.stringify(
    {
      recorded: `answers from ${RPC} on ${new Date().toISOString().slice(0, 10)} at finalized commitment; the parties and the accounts behind them from one getMultipleAccounts at slot ${read.slot}; each vault's ${SIGNATURES} newest signatures and its newest transaction; that transaction's accounts keep their data only when Squads owns them`,
      slot: read.slot,
      parties: PARTIES,
      behind: BEHIND,
      accounts: recordedAccounts,
      signatures,
      transactions,
    },
    null,
    2,
  ),
);

export {};
