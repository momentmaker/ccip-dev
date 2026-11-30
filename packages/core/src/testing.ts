import type { CcipClient, MessagePage, TokenPage } from './ccip/client';
import { cursorAt, decodeCursor, encodeCursor } from './ccip/cursor';
import type { ListMessage, NetworkInfo, RegistryToken } from './ccip/schemas';
import type { CoingeckoClient, CoingeckoLists } from './coingecko';
import { UpstreamHttpError, type HttpDeps } from './http';
import type { PricesClient } from './prices';
import type { PegFile, PegHistoryFile, StakingFile } from './public';
import type { Label, LabelIndex } from './labels';
import type { SenderChain, SenderRow } from './senders';
import type { DailyBreakdown, DailyTotals, PriceInfo } from './types';
import type { RosterFile } from './roster';
import { PEG_POOL } from './peg';
import { SOLANA_MAINNET_GENESIS } from './passport-read-solana';
import { decodePegReading, pegLiveBody } from './peg-live';
import { MULTICALL3 } from './evm-abi';

export type FakeRoute = (url: string, init?: RequestInit) => Response | undefined | Promise<Response | undefined>;
export type FakeFetch = typeof fetch & { calls: { url: string; init?: RequestInit }[] };

export function fakeFetch(...routes: FakeRoute[]): FakeFetch {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fn = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    calls.push({ url, init });
    for (const route of routes) {
      const res = await route(url, init);
      if (res) return res;
    }
    throw new Error(`fakeFetch: no route for ${url}`);
  };
  return Object.assign(fn, { calls }) as unknown as FakeFetch;
}

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

export function instantDeps(fetchFn: typeof fetch): HttpDeps {
  return { fetch: fetchFn, sleep: async () => {}, clock: () => 0 };
}

const net = (name: string, displayName: string | null, chainSelector: string, chainId: string, chainFamily = 'EVM'): NetworkInfo => ({
  name, displayName, chainSelector, chainId, chainFamily, environment: 'mainnet',
});

export const NETWORKS = {
  ethereum: net('ethereum-mainnet', 'Ethereum Mainnet', '5009297550715157269', '1'),
  base: net('ethereum-mainnet-base-1', 'Base Mainnet', '15971525489660198786', '8453'),
  bsc: net('binance_smart_chain-mainnet', 'BNB Chain Mainnet', '11344663589394136015', '56'),
  sui: net('sui-mainnet', null, '17529533435026248318', '1', 'SUI'),
  solana: net('solana-mainnet', 'Solana', '124615329519749607', '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d', 'SVM'),
  ink: net('ethereum-mainnet-ink-1', 'Ink Mainnet', '3461204551265785888', '57073'),
  xlayer: net('ethereum-mainnet-xlayer-1', 'X Layer Mainnet', '3016212468291539606', '196'),
  hyperliquid: net('hyperliquid-mainnet', 'HyperEVM Mainnet', '2442541497099098535', '999'),
} as const;

export interface ListMessageSpec {
  id: string;
  sendTs: string;
  status?: string;
  sender?: string;
  src?: NetworkInfo;
  dst?: NetworkInfo;
  token?: { address: string; amount: string } | null;
  receiptTs?: string | null;
  readyForManualExecution?: boolean;
}

export function listMessage(spec: ListMessageSpec): ListMessage {
  return {
    messageId: spec.id,
    sender: spec.sender ?? '0x1111111111111111111111111111111111111111',
    receiver: '0x2222222222222222222222222222222222222222',
    origin: '0x3333333333333333333333333333333333333333',
    status: spec.status ?? 'SENT',
    readyForManualExecution: spec.readyForManualExecution ?? false,
    sourceNetworkInfo: spec.src ?? NETWORKS.base,
    destNetworkInfo: spec.dst ?? NETWORKS.bsc,
    sendTimestamp: spec.sendTs,
    receiptTimestamp: spec.receiptTs ?? null,
    sourceTokenAmount: spec.token ? { tokenAddress: spec.token.address, tokenAmount: spec.token.amount } : null,
  };
}

export interface FakeCcipOptions {
  /** Newest first, exactly as the API orders them. Cursors are string offsets into this array. */
  messages?: ListMessage[];
  /** Raw details by message id; an Error is thrown, and a missing id answers 404 as the API does. */
  details?: Record<string, unknown>;
  chains?: NetworkInfo[];
  tokens?: RegistryToken[];
  failCursors?: Set<string>;
}

export type FakeCcip = CcipClient & { listCalls: (string | null)[] };

export function fakeCcip(opts: FakeCcipOptions = {}): FakeCcip {
  const messages = opts.messages ?? [];
  const listCalls: (string | null)[] = [];
  return {
    listCalls,
    async listMessages({ limit, cursor }): Promise<MessagePage> {
      listCalls.push(cursor ?? null);
      if (cursor && opts.failCursors?.has(cursor)) throw new UpstreamHttpError('GET /messages', 500);
      const offset = cursor ? Number(cursor) : 0;
      const slice = messages.slice(offset, offset + limit);
      const next = offset + limit < messages.length ? String(offset + limit) : null;
      return { messages: slice, raw: slice.map((m) => ({ ...m })), cursor: next };
    },
    async getMessageRaw(id) {
      const detail = opts.details?.[id];
      if (detail === undefined) throw new UpstreamHttpError('GET /messages/{id}', 404);
      if (detail instanceof Error) throw detail;
      return detail;
    },
    async listChains() {
      return opts.chains ?? [];
    },
    async listTokens({ limit, cursor }): Promise<TokenPage> {
      const all = opts.tokens ?? [];
      const offset = cursor ? Number(cursor) : 0;
      const next = offset + limit < all.length ? String(offset + limit) : null;
      return { tokens: all.slice(offset, offset + limit), cursor: next };
    },
  };
}

export interface FakeKeysetApiOptions {
  /** Any order: the fake sorts them newest first by (sendTimestamp, messageId), as the API does. */
  messages: ListMessage[];
  /** Any page that holds one of these message ids fails with HTTP 500, and its detail is a 404. */
  poison?: string[];
  chains?: NetworkInfo[];
}

export type FakeKeysetCall = { limit: number; cursor: string | null; sourceChainSelector?: string };
export type FakeKeysetApi = CcipClient & { listCalls: FakeKeysetCall[] };

/** Pages like the real API: codec cursors over a (timestamp, message id) keyset, with filters carried in the cursor. */
export function fakeKeysetApi(opts: FakeKeysetApiOptions): FakeKeysetApi {
  const position = (m: ListMessage) => ({ ts: Date.parse(m.sendTimestamp), id: BigInt(m.messageId) });
  const newestFirst = (a: ListMessage, b: ListMessage) => {
    const [pa, pb] = [position(a), position(b)];
    return pb.ts - pa.ts || (pb.id > pa.id ? 1 : pb.id < pa.id ? -1 : 0);
  };
  const sorted = [...opts.messages].sort(newestFirst);
  const poison = new Set((opts.poison ?? []).map((id) => id.toLowerCase()));
  const listCalls: FakeKeysetCall[] = [];
  return {
    listCalls,
    async listMessages({ limit, cursor, sourceChainSelector }): Promise<MessagePage> {
      listCalls.push({ limit, cursor: cursor ?? null, ...(sourceChainSelector ? { sourceChainSelector } : {}) });
      const params = cursor ? decodeCursor(cursor) : new URLSearchParams({ environment: 'mainnet' });
      if (!cursor && sourceChainSelector) params.set('sourceChainSelector', sourceChainSelector);
      const source = params.get('sourceChainSelector');
      const oldestTs = params.has('oldestSeenTimestamp') ? Number(params.get('oldestSeenTimestamp')) : Infinity;
      const oldestId = BigInt(params.get('oldestSeenMessageId') ?? 0);
      const remaining = sorted.filter((m) => {
        const { ts, id } = position(m);
        const pastCursor = ts < oldestTs || (ts === oldestTs && id < oldestId);
        return pastCursor && (source === null || m.sourceNetworkInfo.chainSelector === source);
      });
      const page = remaining.slice(0, limit);
      if (page.some((m) => poison.has(m.messageId.toLowerCase()))) throw new UpstreamHttpError('GET /messages', 500);
      const last = page.at(-1);
      const next = last && remaining.length > limit ? cursorAt(encodeCursor(params), position(last).ts, last.messageId) : null;
      return { messages: page, raw: page.map((m) => ({ ...m })), cursor: next };
    },
    async getMessageRaw(id) {
      const message = sorted.find((m) => m.messageId.toLowerCase() === id.toLowerCase());
      if (!message || poison.has(id.toLowerCase())) throw new UpstreamHttpError('GET /messages/{id}', 404);
      return { ...message };
    },
    async listChains() {
      return opts.chains ?? [];
    },
    async listTokens(): Promise<TokenPage> {
      return { tokens: [], cursor: null };
    },
  };
}

export interface FakePricesOptions {
  latest?: Record<string, PriceInfo>;
  history?: Record<string, Record<string, number>>;
  historical?: Record<string, Record<number, number>>;
  failHistorical?: Error;
}

export type FakePrices = PricesClient & { latestCalls: string[][]; historicalCalls: { key: string; timestamps: number[] }[] };

export function fakePrices(opts: FakePricesOptions = {}): FakePrices {
  const latestCalls: string[][] = [];
  const historicalCalls: { key: string; timestamps: number[] }[] = [];
  return {
    latestCalls,
    historicalCalls,
    async latest(keys) {
      latestCalls.push(keys);
      return new Map(keys.flatMap((k) => (opts.latest?.[k] ? [[k, opts.latest[k]] as const] : [])));
    },
    async dailyHistory(key, fromDay, toDay) {
      const series = opts.history?.[key] ?? {};
      return new Map(Object.entries(series).filter(([day]) => day >= fromDay && day <= toDay));
    },
    async historicalAt(key, timestamps) {
      historicalCalls.push({ key, timestamps });
      if (opts.failHistorical) throw opts.failHistorical;
      const series = opts.historical?.[key] ?? {};
      return new Map(timestamps.flatMap((t) => (series[t] === undefined ? [] : [[t, series[t]!] as const])));
    },
  };
}

export type FakeCoingecko = CoingeckoClient & { calls: number };

/** CoinGecko's id lists; empty unless given, and failing with `fail`. */
export function fakeCoingecko(lists: Partial<CoingeckoLists> = {}, options: { fail?: Error } = {}): FakeCoingecko {
  const fake: FakeCoingecko = {
    calls: 0,
    async lists() {
      fake.calls += 1;
      if (options.fail) throw options.fail;
      return { platforms: lists.platforms ?? [], coins: lists.coins ?? [] };
    },
    async dailyHistory() {
      return new Map();
    },
  };
  return fake;
}

const rosterMeme = (tag: string, count: number) => ({ tag, file: `${tag}.jpeg`, count });

/**
 * A small roster: eight tags (four of them one-meme, two never drawn) and four Marines, one per tier.
 * Shared by core and site tests.
 */
export const ROSTER_FIXTURE: RosterFile = {
  version: 1,
  updatedAt: '2026-10-13T14:00:00.000Z',
  snapshot: {
    version: 1,
    tags: [
      { tag: 'sergey', count: 400, chance: 0.4, meme: 'sergey.jpeg' },
      { tag: 'pepe', count: 100, chance: 0.2, meme: 'pepe.jpeg' },
      { tag: 'comfy', count: 25, chance: 0.1, meme: 'comfy.jpeg' },
      { tag: 'prophecy', count: 3, chance: 0.1, meme: 'prophecy.jpeg' },
      { tag: 'painting', count: 1, chance: 0.05, meme: 'painting.jpeg' },
      { tag: 'space', count: 1, chance: 0.05, meme: 'space.jpeg' },
      { tag: 'zoomer', count: 1, chance: 0.05, meme: 'zoomer.jpeg' },
      { tag: 'samurai', count: 1, chance: 0.05, meme: 'samurai.jpeg' },
    ],
  },
  marines: [
    { serial: 1, callsign: 'sergey-pepe-comfy', tags: ['sergey', 'pepe', 'comfy'], tier: 'common', score: 14.2, percentile: 31.5, memes: [rosterMeme('sergey', 400), rosterMeme('pepe', 100), rosterMeme('comfy', 25)], blood: 'LINK+', faith: '4IR', enlisted: '2026-10-13' },
    { serial: 2, callsign: 'painting-space-prophecy', tags: ['painting', 'space', 'prophecy'], tier: 'legendary', score: 18.74, percentile: 97.9, memes: [rosterMeme('painting', 1), rosterMeme('space', 1), rosterMeme('prophecy', 3)], blood: 'O-LINK', faith: 'SERGEY', enlisted: '2026-10-13' },
    { serial: 3, callsign: 'pepe-sergey-prophecy', tags: ['pepe', 'sergey', 'prophecy'], tier: 'uncommon', score: 16.3, percentile: 66.1, memes: [rosterMeme('pepe', 100), rosterMeme('sergey', 400), rosterMeme('prophecy', 3)], blood: 'LINK+', faith: 'STAKING', enlisted: '2026-10-14' },
    { serial: 4, callsign: 'comfy-painting-sergey', tags: ['comfy', 'painting', 'sergey'], tier: 'rare', score: 17.5, percentile: 88.2, memes: [rosterMeme('comfy', 25), rosterMeme('painting', 1), rosterMeme('sergey', 400)], blood: '7777777', faith: '4IR', enlisted: '2026-10-14' },
  ],
};

/** The day CCIPMetrics named xStocks the top sender and our daily named one of its addresses (2026-10-13). */
export const XSTOCKS_DAY = '2026-10-13';
/** xStocks's xBridge: one address on every EVM chain it bridges. */
export const XBRIDGE_EVM = '0x9ec0e4a4c411493773e01e2abf4d42395788846b';
/** The account xStocks's Solana xBridge program sends from: system-owned, so the candidates job used to skip it as a wallet. */
export const XBRIDGE_SOLANA = 'A8JPtC8mYrZKvainsrr3cGhTcoBeUV2vd8SXun55in3u';
/** xStocks's Solana xBridge program, which A8JP's sends invoke. */
export const XBRIDGE_PROGRAM = 'F2ZYgyh8YDG6rHo9F1T8Aw4WoTyy8eYN3GgM2LaPKcZN';
/** The day's next busiest senders, both unlabeled, on Base. */
export const BASE_SENDER_1 = '0x671be08d6d3c826c2f6d76915f1b54af484d4077';
export const BASE_SENDER_2 = '0xd791156a50c586c4e8b313d35bc8017b2556dfcc';

export const XSTOCKS_LABEL: Label = { name: 'xStocks', x: 'xStocksFi', kind: 'protocol', slug: 'xstocks' };

const XBRIDGE_CHAINS = [
  'ethereum-mainnet', 'ethereum-mainnet-arbitrum-1', 'ethereum-mainnet-optimism-1', 'ethereum-mainnet-mantle-1', 'ethereum-mainnet-ink-1',
  'ethereum-mainnet-xlayer-1', 'binance_smart_chain-mainnet', 'hyperliquid-mainnet', 'monad-mainnet',
];

/** labels.json's xStocks entries, as labels/projects/xstocks.toml builds them. */
export const XSTOCKS_LABELS: LabelIndex = Object.fromEntries([
  ...XBRIDGE_CHAINS.map((chain) => [`${chain}:${XBRIDGE_EVM}`, XSTOCKS_LABEL] as const),
  [`solana-mainnet:${XBRIDGE_SOLANA}`, XSTOCKS_LABEL] as const,
]);

/** The day's source chains, by selector. */
export const XSTOCKS_CHAINS: ReadonlyMap<string, SenderChain> = new Map(
  [NETWORKS.ethereum, NETWORKS.base, NETWORKS.bsc, NETWORKS.solana, NETWORKS.ink, NETWORKS.xlayer, NETWORKS.hyperliquid].map((n) => [
    n.chainSelector,
    { name: n.name, family: n.chainFamily },
  ]),
);

const senderRow = (network: NetworkInfo, address: string, messages: number, usd = 0): SenderRow => ({
  key: `${network.chainSelector}:${address}`,
  messages,
  usd_value: usd,
  fee_usd: messages / 4,
});

/**
 * The day's sender rows as daily_breakdown holds them: xStocks's 319 messages (81 Ink, 58 X Layer, 22 BNB Chain,
 * 6 Ethereum, 3 HyperEVM and 149 Solana), the two Base senders behind it (76 and 68), and 23 smaller Base senders
 * (22 of 50 and one of 6), 1,569 in all. Fees are a quarter of a dollar a message, so every sum is exact.
 */
export const XSTOCKS_SENDER_ROWS: SenderRow[] = [
  senderRow(NETWORKS.ink, XBRIDGE_EVM, 81),
  senderRow(NETWORKS.xlayer, XBRIDGE_EVM, 58),
  senderRow(NETWORKS.bsc, XBRIDGE_EVM, 22),
  senderRow(NETWORKS.ethereum, XBRIDGE_EVM, 6),
  senderRow(NETWORKS.hyperliquid, XBRIDGE_EVM, 3),
  senderRow(NETWORKS.solana, XBRIDGE_SOLANA, 149),
  senderRow(NETWORKS.base, BASE_SENDER_1, 76, 250_000),
  senderRow(NETWORKS.base, BASE_SENDER_2, 68),
  ...Array.from({ length: 22 }, (_, i) => senderRow(NETWORKS.base, `0x${String(i + 1).padStart(40, '0')}`, 50)),
  senderRow(NETWORKS.base, `0x${'9'.repeat(40)}`, 6),
];

export const XSTOCKS_TOTALS: DailyTotals = {
  day: XSTOCKS_DAY, messages: 1_569, token_messages: 0, usd_value: 250_000, fee_usd: 392.25, unique_senders: 31, median_delivery_s: null, unpriced_messages: 0,
};

export const xstocksBreakdown = (day = XSTOCKS_DAY): DailyBreakdown[] => XSTOCKS_SENDER_ROWS.map((r) => ({ day, dim: 'sender', ...r }));

/** LinkPool's staking address, and Deepbase's: an operator that stakes and one that joins in the fixture's week. */
export const STAKING_OPERATOR = '0x8d87cbd8c3632b7ef117a15f8100943a23b7d03b';
export const STAKING_NEW_OPERATOR = '0xcb3396ee80f304f979d7305731ff9264d60298b3';

/** staking.json as published on Monday, Nov 2, 2026 at 14:00 UTC, with the real pool's figures and a made-up week of Oct 26. */
export const STAKING_FIXTURE = {
  schema_version: 1,
  updated_at: '2026-11-02T14:00:00.000Z',
  attribution: '',
  as_of_block: 1,
  since: '2023-11-28T16:58:23.000Z',
  periods: { unbonding_s: 2_419_200, claim_s: 604_800 },
  community: { total: 40_875_000, cap: 40_875_000, min_stake: 1, max_stake: 15_000, stakers: 8_528, ever: 10_485, at_max: 1_329, median: 1_946, mean: 4_793, full_since: '2023-12-07T23:13:35.000Z' },
  operator: { total: 1_646_261, cap: 4_125_000, min_stake: 1_000, max_stake: 75_000, stakers: 35, allowlisted: 41, removed: 14, at_max: 19 },
  rewards: { community_per_s: 0.056, operator_per_s: 0.0059, delegated_per_s: 0.0023, ends_at: '2027-03-17T04:55:34.000Z', community_rate_pct: 4.32, operator_rate_pct: 15.74 },
  holders: [],
  sizes: [],
  tenure: { first_month: 7_084, median_days: 1_063, by_year: [] },
  queue: {
    unbonding: { stakers: 156, link: 1_367_907, stakelink_stakers: 322, stakelink_link: 4_829_950 },
    claimable: { stakers: 23, link: 86_797, stakelink_stakers: 77, stakelink_link: 1_155_000 },
    days: [],
    closed: [],
    conversion: { others: { left: 3_101, total: 5_300 }, stakelink: { left: 1, total: 4_844 } },
    likely_to_leave: 800_355,
    lapsed: 496,
  },
  refills: {
    openings: 3_272, median_s: 12, p90_s: 504, same_block: 268, next_block: 1_378, hunters: 1_937, leaders: [],
    recent: [
      { opened_at: '2026-10-25T10:00:00.000Z', gap: 500, seconds: 0, blocks: 0, grabs: ['0xold'] },
      { opened_at: '2026-10-27T10:00:00.000Z', gap: 1_000, seconds: 24, blocks: 2, grabs: ['0xaa', '0xbb'] },
      { opened_at: '2026-10-29T10:00:00.000Z', gap: 2_000, seconds: 12, blocks: 1, grabs: ['0xaa'] },
    ],
  },
  weeks: [{ week: '2026-10-26', staked: 120_000, unstaked: 110_000, unbondings: 40, unbonding_link: 1_400_000, stakelink_unbonding_link: 1_140_000, new_stakers: 12, openings: 9 }],
  operators: [{ address: STAKING_OPERATOR, name: 'LinkPool', via: 'stakelink', stake: 75_000, since: '2023-11-28T16:58:23.000Z', status: 'active' }],
  operator_events: [
    { ts: '2026-11-01T09:00:00.000Z', kind: 'added', address: STAKING_NEW_OPERATOR, name: 'Deepbase', amount: null, stake: null },
    { ts: '2026-10-28T16:42:59.000Z', kind: 'unbonding', address: STAKING_OPERATOR, name: 'LinkPool', amount: null, stake: null },
    { ts: '2026-10-27T12:00:00.000Z', kind: 'unstaked', address: STAKING_OPERATOR, name: 'LinkPool', amount: 7_221, stake: 67_779 },
    { ts: '2026-10-20T12:00:00.000Z', kind: 'staked', address: STAKING_OPERATOR, name: 'LinkPool', amount: 100, stake: 75_000 },
  ],
  stakelink: { community_vaults: 408, community_link: 6_116_488, operator_vaults: 15, operator_link: 1_125_000 },
} satisfies StakingFile;

const pegWord = (hex: string) => `0x${hex.padStart(64, '0')}`;

/** The 5-minute peg batch as mainnet answered it on 2026-11-18, in pegCalls() order. */
export const PEG_LIVE_WORDS: readonly string[] = [
  '0ddfd468ad68b1a5', '0ddfd3241fe482f5',
  '3637b74cc47eeab8e5', '010f13edc6a35e758acb', '021e2146740dfb94c2ca', '054b220e04b467167cff', '0a959b37e0ab0330a727', '1527ec7c2a1bbf14ff68', '2f562f3987f01aec53f3',
  '3630cf1f9b7e3eb970', '010ef1588d717cff63b3', '021ddbd947f538cb4630', '054a701ed2609e904ff4', '0a94165e8c4e12d5a6d2', '15236cd412fd765be7fe', '29f443b8f4406c889e7b',
  '0', '0', '0', '0', '03d2140b40240175089b', '010f0cf064dd59200000',
  '0', '011f697916460a278ce290', '538a4a8a6d387293b0', '6af9d4b3', '3f480', '1',
].map(pegWord);

export const PEG_WORD = {
  spot: 0, ema: 1, poolStatus: 16, totalQueued: 17, canDeposit: 18, strategyDepositRoom: 19, unusedDeposits: 20, unusedDepositLimit: 21,
  allowInstantWithdrawals: 22, canWithdraw: 23, queuedWithdrawals: 24, lastWithdrawal: 25, minGap: 26, claimActive: 27,
} as const;

/** A word for an 18-decimal amount, for overriding PEG_LIVE_WORDS. */
export const pegAmountWord = (amount: number) => pegWord((BigInt(Math.round(amount * 1e6)) * 10n ** 12n).toString(16));

/** Answers the peg batch (any JSON-RPC batch whose first call is to the Curve pool) with PEG_LIVE_WORDS, some overridden by index. */
export function pegRpc(over: Partial<Record<number, string>> = {}): FakeRoute {
  return (_url, init) => {
    if (init?.body === undefined) return undefined;
    const body = JSON.parse(String(init.body)) as unknown;
    if (!Array.isArray(body) || (body[0] as { params?: [{ to?: string }] })?.params?.[0]?.to !== PEG_POOL) return undefined;
    return jsonResponse((body as { id: number }[]).map((c) => ({ jsonrpc: '2.0', id: c.id, result: over[c.id] ?? PEG_LIVE_WORDS[c.id] })));
  };
}

/** A recorded call's answer: its return data, a revert, or an out-of-gas error that also fails any aggregate3 batch holding it. */
export type RecordedCall = `0x${string}` | 'revert' | 'burn';
export type EvmHiccup = 403 | 429 | 500 | 503 | { status: 429 | 503; retryAfter: string } | 'timeout' | 'header not found' | 'unknown state' | 'limit exceeded';

export interface FakeEvmChainOptions {
  chainId: number;
  latest: number;
  /** Unix seconds, answered for every block. */
  timestamp: number;
  /** Answers by evmCallKey(to, data). */
  calls: Record<string, RecordedCall>;
  /** Multicall3 with no code, or answering getChainId() with another id. Deployed and honest when left out. */
  multicall3?: 'absent' | { chainId: number };
  /** Failures for a method's requests, first to last, before it answers normally. */
  hiccups?: Partial<Record<string, EvmHiccup[]>>;
  /** Code by address; any other address has none, except Multicall3. */
  code?: Record<string, string>;
  /** Storage words by `${address}:${slot}`, an unset slot reading zero; or a node that refuses eth_getStorageAt. */
  storage?: Record<string, string> | 'unsupported';
  /**
   * eth_getProof storage roots by address, an unrecorded address answering the empty trie's root; 'malformed' answers a
   * proof with no storageHash. Or a node that does not have eth_getProof.
   */
  storageRoots?: Record<string, string | 'malformed'> | 'unsupported';
}

export type FakeEvmChain = FakeRoute & { requests: { method: string; params: unknown[] }[] };

export const evmCallKey = (to: string, data: string) => `${to.toLowerCase()}:${data.toLowerCase()}`;

const EMPTY_TRIE_ROOT = '0x56e81f171bcc55a6ff8345e692c0f86e5b48e01b996cadc001622fb5e363b421';

const abiWord = (n: number | bigint) => BigInt(n).toString(16).padStart(64, '0');

/** aggregate3's calls, read straight from the calldata layout rather than through the codec under test. */
function aggregate3Calls(calldata: string): { to: string; data: string }[] {
  const hex = calldata.slice(10);
  const num = (at: number) => Number(BigInt(`0x${hex.slice(at * 2, at * 2 + 64)}`));
  const start = num(0);
  const content = start + 32;
  return Array.from({ length: num(start) }, (_, i) => {
    const tuple = content + num(content + 32 * i);
    const bytes = tuple + num(tuple + 64);
    const data = bytes + 32;
    return { to: `0x${hex.slice(tuple * 2 + 24, tuple * 2 + 64)}`, data: `0x${hex.slice(data * 2, (data + num(bytes)) * 2)}` };
  });
}

function aggregate3Answer(results: { success: boolean; data: string }[]): string {
  const heads: string[] = [];
  const tails: string[] = [];
  let offset = 32 * results.length;
  for (const r of results) {
    const data = r.data.slice(2);
    const tail = `${abiWord(r.success ? 1 : 0)}${abiWord(0x40)}${abiWord(data.length / 2)}${data.padEnd(Math.ceil(data.length / 64) * 64, '0')}`;
    heads.push(abiWord(offset));
    tails.push(tail);
    offset += tail.length / 2;
  }
  return `0x${abiWord(0x20)}${abiWord(results.length)}${heads.join('')}${tails.join('')}`;
}

/** One EVM chain's JSON-RPC endpoint: its id, blocks, Multicall3 and the view calls in a recorded map, one request at a time. */
export function fakeEvmChain(opts: FakeEvmChainOptions): FakeEvmChain {
  const requests: { method: string; params: unknown[] }[] = [];
  const hiccups = Object.fromEntries(Object.entries(opts.hiccups ?? {}).map(([m, h]) => [m, [...(h ?? [])]]));
  const multicallId = opts.multicall3 === undefined ? opts.chainId : opts.multicall3 === 'absent' ? null : opts.multicall3.chainId;
  const recorded = (to: string, data: string): RecordedCall => {
    const answer = opts.calls[evmCallKey(to, data)];
    if (answer === undefined) throw new Error(`fakeEvmChain: no recorded answer for ${evmCallKey(to, data)}`);
    return answer;
  };
  const route: FakeRoute = (_url, init) => {
    if (init?.body === undefined) return undefined;
    const body = JSON.parse(String(init.body)) as { id: number; method: string; params: unknown[] };
    if (Array.isArray(body) || typeof body.method !== 'string') return undefined;
    requests.push({ method: body.method, params: body.params });
    const hiccup = hiccups[body.method]?.shift();
    if (hiccup === 'timeout') throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    if (typeof hiccup === 'number') return new Response('', { status: hiccup });
    if (typeof hiccup === 'object') return new Response('', { status: hiccup.status, headers: { 'retry-after': hiccup.retryAfter } });
    const result = (value: unknown) => jsonResponse({ jsonrpc: '2.0', id: body.id, result: value });
    const error = (code: number, message: string) => jsonResponse({ jsonrpc: '2.0', id: body.id, error: { code, message } });
    if (hiccup === 'header not found') return error(-32000, hiccup);
    if (hiccup === 'unknown state') return error(-32000, 'Unknown state: the block state is not available');
    if (hiccup === 'limit exceeded') return error(-32005, hiccup);
    switch (body.method) {
      case 'eth_chainId':
        return result(`0x${opts.chainId.toString(16)}`);
      case 'eth_blockNumber':
        return result(`0x${opts.latest.toString(16)}`);
      case 'eth_getBlockByNumber': {
        const n = Number(BigInt(String(body.params[0])));
        return result(n > opts.latest ? null : { number: `0x${n.toString(16)}`, hash: `0x${abiWord(n)}`, timestamp: `0x${opts.timestamp.toString(16)}` });
      }
      case 'eth_getCode': {
        const address = String(body.params[0]).toLowerCase();
        if (address === MULTICALL3.address) return result(multicallId !== null ? '0x6080604052' : '0x');
        return result(opts.code?.[address] ?? '0x');
      }
      case 'eth_getStorageAt': {
        if (opts.storage === 'unsupported') return error(-32601, 'the method eth_getStorageAt does not exist/is not available');
        return result(opts.storage?.[`${String(body.params[0]).toLowerCase()}:${String(body.params[1]).toLowerCase()}`] ?? `0x${abiWord(0)}`);
      }
      case 'eth_getProof': {
        if (opts.storageRoots === 'unsupported') return error(-32601, 'the method eth_getProof does not exist/is not available');
        const address = String(body.params[0]).toLowerCase();
        const root = opts.storageRoots?.[address] ?? EMPTY_TRIE_ROOT;
        return result(root === 'malformed' ? { address, storageProof: [] } : { address, storageHash: root, storageProof: [] });
      }
      case 'eth_call': {
        const { to, data } = body.params[0] as { to: string; data: string };
        if (to.toLowerCase() === MULTICALL3.address && multicallId !== null) {
          if (data === MULTICALL3.getChainId) return result(`0x${abiWord(multicallId)}`);
          const answers = aggregate3Calls(data).map((c) => recorded(c.to, c.data));
          if (answers.includes('burn')) return error(-32000, 'out of gas');
          return result(aggregate3Answer(answers.map((a) => (a === 'revert' ? { success: false, data: '0x' } : { success: true, data: a }))));
        }
        const answer = recorded(to, data);
        if (answer === 'revert') return error(3, 'execution reverted');
        if (answer === 'burn') return error(-32000, 'out of gas');
        return result(answer);
      }
      default:
        return error(-32601, `the method ${body.method} does not exist/is not available`);
    }
  };
  return Object.assign(route, { requests });
}

export const PEG_FILE_FIXTURE: PegFile = {
  schema_version: 1,
  updated_at: '2026-11-18T01:35:00.000Z',
  attribution: 'Data: Curve (prices.curve.finance), Ethereum mainnet, stake.link contracts',
  thresholds: { private: 0.003, public: 0.0075 },
  ...pegLiveBody(decodePegReading(PEG_LIVE_WORDS.map((w) => BigInt(w)))),
  episode: null,
  recent_episodes: [
    { id: 2, side: 'premium', opened_at: '2026-09-25T20:00:00.000Z', closed_at: '2026-09-26T16:00:00.000Z', peak_gap: 0.0564, peak_at: '2026-09-25T22:00:00.000Z', best_size: 50_000, best_profit: 1_204.5, public: true, public_at: '2026-09-25T20:05:00.000Z' },
  ],
};

export const PEG_HISTORY_FIXTURE: PegHistoryFile = {
  schema_version: 1,
  updated_at: '2026-11-18T01:00:00.000Z',
  attribution: PEG_FILE_FIXTURE.attribution,
  thresholds: { private: 0.003, public: 0.0075 },
  hours: [
    ['2026-11-17T23:00:00.000Z', 0.9997, 0.9998, 0.9996, 0.9997],
    ['2026-11-18T00:00:00.000Z', 0.9997, 0.9998, 0.9995, 0.9996],
    ['2026-11-18T01:00:00.000Z', 0.9996, 0.9998, 0.9996, 0.99975],
  ],
  days: [
    ['2026-09-23T00:00:00.000Z', 0.9949, 0.9967, 0.9914, 0.9939],
    ['2026-09-25T00:00:00.000Z', 0.9916, 1.0564, 0.9912, 1.0186],
    ['2026-11-17T00:00:00.000Z', 0.9997, 0.9998, 0.9996, 0.9997],
    ['2026-11-18T00:00:00.000Z', 0.9997, 0.9998, 0.9995, 0.99975],
  ],
  markers: [{ hour: '2026-09-23T16:00:00.000Z', kind: 'stakelink_unbonding', vaults: 80, link: null }],
  episodes: [
    { side: 'discount', start: '2026-09-22T12:00:00.000Z', end: '2026-09-25T19:00:00.000Z', peak_gap: -0.0088, peak_at: '2026-09-25T11:00:00.000Z', hours: 79 },
    { side: 'premium', start: '2026-09-25T19:00:00.000Z', end: '2026-09-26T16:00:00.000Z', peak_gap: 0.0564, peak_at: '2026-09-25T21:00:00.000Z', hours: 21 },
  ],
  records: {
    deepest_discount: { gap: -0.0088, hour: '2026-09-25T11:00:00.000Z' },
    highest_premium: { gap: 0.0564, hour: '2026-09-25T21:00:00.000Z' },
    longest: { side: 'discount', start: '2026-09-22T12:00:00.000Z', end: '2026-09-25T19:00:00.000Z', peak_gap: -0.0088, peak_at: '2026-09-25T11:00:00.000Z', hours: 79 },
    last_end: '2026-09-26T16:00:00.000Z',
  },
};

/** An account as recorded in a Solana fixture: its address, owning program and base64 data. */
export interface RecordedSolanaAccount {
  address: string;
  owner: string;
  data: string;
}

/** A fixture scripts/passport-record.ts writes for one Solana mint: one slot's registry entry, pool accounts and lanes. */
export interface SolanaPoolFixture {
  mint: string;
  slot: number;
  poolProgram: string;
  registry: RecordedSolanaAccount | null;
  lookupTable: RecordedSolanaAccount | null;
  state: RecordedSolanaAccount | null;
  program: RecordedSolanaAccount | null;
  programData: RecordedSolanaAccount | null;
  lanes: Record<string, { chainConfig: RecordedSolanaAccount | null; chainConfigV2: RecordedSolanaAccount | null; override: RecordedSolanaAccount | null }>;
}

/** A fixture's accounts by address, ready for fakeSolanaNode. */
export function solanaFixtureAccounts(fixture: SolanaPoolFixture): Record<string, RecordedSolanaAccount> {
  const lanes = Object.values(fixture.lanes).flatMap((l) => [l.chainConfig, l.chainConfigV2, l.override]);
  const accounts = [fixture.registry, fixture.lookupTable, fixture.state, fixture.program, fixture.programData, ...lanes];
  return Object.fromEntries(accounts.filter((a): a is RecordedSolanaAccount => a !== null).map((a) => [a.address, a]));
}

export interface FakeSolanaNodeOptions {
  /** Mainnet's when left out. */
  genesisHash?: string;
  /** The slot each getMultipleAccounts answers from, by the call's index (0 for the first); or one slot for all. */
  slot: number | ((call: number) => number);
  /** Unix seconds, answered by getBlockTime for every slot. */
  blockTime: number;
  /** Accounts by address; any other address holds no account. */
  accounts: Readonly<Record<string, RecordedSolanaAccount>>;
}

export type FakeSolanaNode = FakeRoute & { requests: { method: string; params: unknown[] }[] };

/** One Solana JSON-RPC endpoint holding a fixed set of accounts, honouring getMultipleAccounts' dataSlice. */
export function fakeSolanaNode(opts: FakeSolanaNodeOptions): FakeSolanaNode {
  const requests: { method: string; params: unknown[] }[] = [];
  let accountCalls = 0;
  const route: FakeRoute = (_url, init) => {
    if (init?.body === undefined) return undefined;
    const body = JSON.parse(String(init.body)) as { id: number; method: string; params: unknown[] };
    requests.push({ method: body.method, params: body.params });
    const result = (value: unknown) => jsonResponse({ jsonrpc: '2.0', id: body.id, result: value });
    switch (body.method) {
      case 'getGenesisHash':
        return result(opts.genesisHash ?? SOLANA_MAINNET_GENESIS);
      case 'getBlockTime':
        return result(opts.blockTime);
      case 'getMultipleAccounts': {
        const [keys, config] = body.params as [string[], { dataSlice?: { offset: number; length: number } }];
        const slot = typeof opts.slot === 'number' ? opts.slot : opts.slot(accountCalls);
        accountCalls++;
        const value = keys.map((key) => {
          const account = opts.accounts[key];
          if (account === undefined) return null;
          const bytes = atob(account.data);
          const slice = config.dataSlice === undefined ? bytes : bytes.slice(config.dataSlice.offset, config.dataSlice.offset + config.dataSlice.length);
          return { owner: account.owner, lamports: 1, executable: false, rentEpoch: 0, space: bytes.length, data: [btoa(slice), 'base64'] };
        });
        return result({ context: { apiVersion: '4.4.2', slot }, value });
      }
      default:
        return jsonResponse({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: `Method not found: ${body.method}` } });
    }
  };
  return Object.assign(route, { requests });
}
