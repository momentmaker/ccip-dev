import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  addressWord, decodeArray, decodeString, decodeTuple, decodeValue, encodeCall, minimalProxy, MODULE_PAGE, readStorageRoot, rpcRequest, SAFE_SENTINEL, toHex, uintWord,
  ZODIAC_ROLES_V2_MASTERCOPY, type HttpDeps, type PinnedChain,
} from '@ccip-dev/core';

const ROOT = path.resolve(import.meta.dirname, '..');
const ETHERSCAN = 'https://api.etherscan.io/v2/api';
const USAGE = 'usage: pnpm passport:review-module <chain name from config/endpoints.json> <Safe address> [--simulate-on <chain name> <module of the same mastercopy>] [--record <fixture file>]';
/** KTD8: far enough behind the head that the explorer has indexed the block and a reorg is unlikely. */
const REVIEW_LAG_S = 300;
const LOG_PAGE = 1000;
const LOG_PAGES_MAX = 10;
const TX_PAGE = 100;
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

/** The Roles v2 MultiSendUnwrapper, listed in zodiaceco/zodiac-modifier-roles README.md at a14c836c493b518b0843aea436c9fb6f9d386b70. */
const MULTISEND_UNWRAPPERS = ['0x93b7fcbc63ed8a3a24b59e1c3e6649d50b7427c0'];
/** safe-global/safe-deployments src/assets/v1.3.0, v1.4.1 and v1.5.0, multi_send.json and multi_send_call_only.json, every deployment type. */
const SAFE_MULTISENDS = [
  '0xa238cbeb142c10ef7ad8442c6d1f9e89e07e7761', '0x998739bfdaadde7c933b942a68053933098f9eda', '0x0dfcccb95225ffb03c6fbb2559b530c2b7c8a912',
  '0x40a2accbd92bca938b02010e17a5b8929b49130d', '0xa1dabef33b3b82c7814b6d82a79e50f4ac44102b', '0xf220d3b4dfb23c4ade8c88e526c1353abacbc38f',
  '0x38869bf66a61cf6bdb996a6ae40d5853fd43b526', '0x309d0b190fecca8e1d5d8309a16f7e3cb133e885',
  '0x9641d764fc13c8b624c04430c7356c1c7c8102e2', '0x0408ef011960d02349d50286d20531229bcef773',
  '0x218543288004cd07832472d464648173c77d7eb7', '0xa83c336b20401af773b6219ba5027174338d1836',
];
/** Free endpoints that answered debug_traceCall with the prestateTracer in diff mode, and eth_getProof minutes behind the head, on 2026-11-30. */
const TRACE_RPCS: Record<string, string[]> = {
  'ethereum-mainnet': ['https://eth.drpc.org', 'https://eth.api.pocket.network'],
  'ethereum-mainnet-arbitrum-1': ['https://arb-one.api.pocket.network'],
};

const EIP1967_IMPLEMENTATION_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const SELECTORS = {
  getModulesPaginated: '0xcc2f8452',
  typeAndVersion: '0x181f5a77',
  owner: '0x8da5cb5b',
  execTransactionWithRole: '0xc6fe8747',
  execTransactionWithRoleReturnData: '0x2b99e506',
} as const;
const CUSTOM_OPERATOR = 22;
const MAX_OPERATOR = 31;
const MAX_PARAM_TYPE = 6;
const MAX_OPTIONS = 3;

/** keccak256 of each event the Roles v2 mastercopy can emit, signatures from its verified source on Etherscan. */
export const ROLES_TOPICS = {
  OwnershipTransferred: '0x8be0079c531659141344cd1fd0a4f28419497f9722a3daafe3b4186f6b6457e0',
  AvatarSet: '0x52ae88b092de36f87fb43fe794eb1381023b9c1bce563a871154022c63dce342',
  TargetSet: '0x90cc2f570a6eb594b1580ea3e41247d2d73a55281889e86bd4ec2fc29c7e62d6',
  Initialized: '0xc7f505b2f371ae2175ee4913f4499e1f2633a7b5936321eed1cdaeb6115181d2',
  RolesModSetup: '0x34d3b96a088381c6843a1f9d94d251afa88f83cc7a0d17fc23a7057506a3fc6d',
  EnabledModule: '0xecdf3a3effea5783a3c4c2140e677577666428d44ed9d474a0b3a4c9943f8440',
  DisabledModule: '0xaab4fa2b463f581b2b32cb3b7e3b704b9ce37cc209b5fb4d77e593ace4054276',
  HashExecuted: '0x8c8e19e7e8e193118a05465d7676e82215052d3cb150628fbf598105dc2bb6ab',
  HashInvalidated: '0x89a77869d7b8125ba16e08a92ddc8cc26fb1fa47241971167954489a5e66c255',
  ConsumeAllowance: '0x90355d540c2980efb4c360996dfc5405ee87e812e4f3db843857547cbdb5af65',
  SetUnwrapAdapter: '0x1330d96b64c7e86736f77e027ca34223dd3d1d08049281281c9d597d8098ed59',
  AllowTarget: '0x05e4ec9b54e94ad676ef61d57214f6d57d752ed2022dea5e5f956d5df7ccb250',
  RevokeTarget: '0x3ccf62aacc3286173cedf5c20ec550071636a2faf0a3b28d93841736a43f822b',
  ScopeTarget: '0x277465b84f512b759d745fab70327b693ee21ce592fca91a3f491739a25fa76a',
  AllowFunction: '0x9603b65b11492fec54ccc3d9feb93536f804d82e12228187ff730a253fc283ee',
  RevokeFunction: '0x32a3a599b308fc900a0e6513db2ad40bf0c94367da90048a4b308d8c6b2dd6ea',
  ScopeFunction: '0x4f6c340456f64db31a3d003c1224ba1de058557b1cdf71f21ae48ce4a4f64f52',
  SetAllowance: '0x63d7ec44a20b176da1d60d75259d264ee67b3d8213706afa71a28f69ed8ebece',
  AssignRoles: '0x9f8368fa4ddcbd561efd7ad2a2174235bf5b840a73fb18f20db9705c11462498',
  SetDefaultRole: '0x60c85b61661a191efceebca036d48b290e04a1f08dd96472b920adbdd50c64e8',
} as const;
export type RolesEventName = keyof typeof ROLES_TOPICS;
const EVENT_BY_TOPIC = new Map<string, RolesEventName>(Object.entries(ROLES_TOPICS).map(([name, topic]) => [topic, name as RolesEventName]));

export interface EtherscanLog {
  address: string;
  topics: string[];
  data: string;
  blockNumber: string;
  logIndex: string;
  transactionHash: string;
}

export interface Condition {
  parent: number;
  paramType: number;
  operator: number;
  compValue: string;
}

interface TargetClearance {
  clearance: 'target' | 'function';
  options: number;
}

interface FunctionScope {
  target: string;
  selector: string;
  options: number;
  /** null for a function allowed whole (AllowFunction), the flattened tree for a scoped one (ScopeFunction). */
  conditions: Condition[] | null;
}

export interface RoleState {
  members: Set<string>;
  targets: Map<string, TargetClearance>;
  functions: Map<string, FunctionScope>;
}

export interface ModuleState {
  owner: string | null;
  avatar: string | null;
  target: string | null;
  modules: Set<string>;
  roles: Map<string, RoleState>;
  defaultRoles: Map<string, string>;
  adapters: Map<string, { to: string; selector: string; adapter: string }>;
  allowances: { key: string; block: number }[];
  undecoded: { topic: string; block: number; tx: string }[];
  replayed: number;
}

export type Simulation =
  | { chain: string; module: string; mastercopy: string | null; tx: string; block: number; reverted: boolean; post: Record<string, unknown> }
  | { error: string };

export interface ModuleFacts {
  module: string;
  code: string;
  logs: EtherscanLog[];
  /** What each permission target answers at the review block; null where the call reverts or answers nothing usable. */
  targets: Record<string, { typeAndVersion: string | null; owner: string | null }>;
  /** Code and EIP-1967 implementation slot of each unwrap adapter and the contract it unwraps for. */
  contracts: Record<string, { code: string; implementationSlot: string }>;
  simulation: Simulation;
  storageRoot: string | null;
}

export interface ModuleReviewFacts {
  recorded?: string;
  chain: string;
  chainId: number;
  safe: string;
  block: number;
  reviewed: string;
  modules: ModuleFacts[];
}

export interface Permission {
  role: string;
  target: string;
  /** null when the whole target is cleared. */
  selector: string | null;
  options: number;
  conditions: Condition[] | null;
  /** A function scope counts only while its target is scoped to functions; otherwise it lies dormant in storage. */
  active: boolean;
}

export interface Pin {
  chainId: number;
  module: string;
  mastercopy: string;
  storageRoot: string;
  block: number;
  reviewed: string;
  targets: string[];
}

export interface ModuleReview {
  module: string;
  mastercopy: string | null;
  state: ModuleState;
  permissions: Permission[];
  disqualifiers: string[];
  pin: Pin | null;
}

class Undecodable extends Error {}

/** Byte positions into an event's data; every read checks it stays inside. */
function abiReader(data: string) {
  const hex = data.toLowerCase().replace(/^0x/, '');
  if (!/^(?:[0-9a-f]{2})*$/.test(hex)) throw new Undecodable();
  const size = hex.length / 2;
  const word = (at: number): bigint => {
    if (at < 0 || at + 32 > size) throw new Undecodable();
    return BigInt(`0x${hex.slice(at * 2, at * 2 + 64)}`);
  };
  const small = (at: number, max: number): number => {
    const value = word(at);
    if (value > BigInt(max)) throw new Undecodable();
    return Number(value);
  };
  const address = (at: number): string => {
    const value = word(at);
    if (value >> 160n !== 0n) throw new Undecodable();
    return `0x${value.toString(16).padStart(40, '0')}`;
  };
  const bytes32 = (at: number): string => `0x${word(at).toString(16).padStart(64, '0')}`;
  const bytes4 = (at: number): string => {
    const value = bytes32(at);
    if (!value.endsWith('0'.repeat(56))) throw new Undecodable();
    return value.slice(0, 10);
  };
  const offset = (at: number, base: number): number => small(at, size) + base;
  const bytes = (at: number): string => {
    const length = small(at, size);
    if (at + 32 + length > size) throw new Undecodable();
    return `0x${hex.slice((at + 32) * 2, (at + 32 + length) * 2)}`;
  };
  return { size, word, small, address, bytes32, bytes4, offset, bytes };
}

const topicAddress = (log: EtherscanLog, i: number): string => {
  const topic = log.topics[i];
  if (topic === undefined) throw new Undecodable();
  return abiReader(topic).address(0);
};

function decodeConditions(r: ReturnType<typeof abiReader>, at: number): Condition[] {
  const length = r.small(at, r.size);
  const content = at + 32;
  return Array.from({ length }, (_, i) => {
    const tuple = r.offset(content + 32 * i, content);
    return {
      parent: r.small(tuple, 255),
      paramType: r.small(tuple + 32, MAX_PARAM_TYPE),
      operator: r.small(tuple + 64, MAX_OPERATOR),
      compValue: r.bytes(r.offset(tuple + 96, tuple)),
    };
  });
}

function roleOf(state: ModuleState, key: string): RoleState {
  let role = state.roles.get(key);
  if (role === undefined) {
    role = { members: new Set(), targets: new Map(), functions: new Map() };
    state.roles.set(key, role);
  }
  return role;
}

function applyEvent(state: ModuleState, name: RolesEventName, log: EtherscanLog, block: number): void {
  const r = abiReader(log.data);
  const fnKey = (target: string, selector: string) => `${target}:${selector}`;
  switch (name) {
    case 'OwnershipTransferred': state.owner = topicAddress(log, 2); return;
    case 'AvatarSet': state.avatar = topicAddress(log, 2); return;
    case 'TargetSet': state.target = topicAddress(log, 2); return;
    case 'RolesModSetup':
      state.owner = topicAddress(log, 2);
      state.avatar = topicAddress(log, 3);
      state.target = r.address(0);
      return;
    case 'Initialized': r.word(0); return;
    case 'HashExecuted':
    case 'HashInvalidated': r.word(0); return;
    case 'ConsumeAllowance': r.word(64); return;
    case 'EnabledModule': state.modules.add(r.address(0)); return;
    case 'DisabledModule': state.modules.delete(r.address(0)); return;
    case 'SetDefaultRole': state.defaultRoles.set(r.address(0), r.bytes32(32)); return;
    case 'AssignRoles': {
      const module = r.address(0);
      const keysAt = r.offset(32, 0);
      const flagsAt = r.offset(64, 0);
      const count = r.small(keysAt, r.size);
      if (r.small(flagsAt, r.size) !== count) throw new Undecodable();
      for (let i = 0; i < count; i++) {
        const members = roleOf(state, r.bytes32(keysAt + 32 + 32 * i)).members;
        if (r.small(flagsAt + 32 + 32 * i, 1) === 1) members.add(module);
        else members.delete(module);
      }
      return;
    }
    case 'AllowTarget': roleOf(state, r.bytes32(0)).targets.set(r.address(32), { clearance: 'target', options: r.small(64, MAX_OPTIONS) }); return;
    case 'ScopeTarget': roleOf(state, r.bytes32(0)).targets.set(r.address(32), { clearance: 'function', options: 0 }); return;
    case 'RevokeTarget': roleOf(state, r.bytes32(0)).targets.delete(r.address(32)); return;
    case 'AllowFunction': {
      const [target, selector] = [r.address(32), r.bytes4(64)];
      roleOf(state, r.bytes32(0)).functions.set(fnKey(target, selector), { target, selector, options: r.small(96, MAX_OPTIONS), conditions: null });
      return;
    }
    case 'ScopeFunction': {
      const [target, selector] = [r.address(32), r.bytes4(64)];
      const conditions = decodeConditions(r, r.offset(96, 0));
      roleOf(state, r.bytes32(0)).functions.set(fnKey(target, selector), { target, selector, options: r.small(128, MAX_OPTIONS), conditions });
      return;
    }
    case 'RevokeFunction': roleOf(state, r.bytes32(0)).functions.delete(fnKey(r.address(32), r.bytes4(64))); return;
    case 'SetAllowance': r.word(160); state.allowances.push({ key: r.bytes32(0), block }); return;
    case 'SetUnwrapAdapter': {
      const [to, selector, adapter] = [r.address(0), r.bytes4(32), r.address(64)];
      if (adapter === ZERO_ADDRESS) state.adapters.delete(fnKey(to, selector));
      else state.adapters.set(fnKey(to, selector), { to, selector, adapter });
      return;
    }
  }
}

/**
 * The module's state after every log up to and including `block`, in chain order. A log the Roles v2 mastercopy cannot
 * emit, or one whose data does not decode, is kept in `undecoded` and changes nothing.
 */
export function replayRoles(logs: readonly EtherscanLog[], block: number): ModuleState {
  const state: ModuleState = {
    owner: null, avatar: null, target: null, modules: new Set(), roles: new Map(), defaultRoles: new Map(),
    adapters: new Map(), allowances: [], undecoded: [], replayed: 0,
  };
  const ordered = logs
    .map((log) => ({ log, block: Number(BigInt(log.blockNumber)), index: Number(BigInt(log.logIndex === '0x' ? '0x0' : log.logIndex)) }))
    .filter((l) => l.block <= block)
    .sort((a, b) => a.block - b.block || a.index - b.index);
  for (const { log, block: at } of ordered) {
    const topic = (log.topics[0] ?? '').toLowerCase();
    const name = EVENT_BY_TOPIC.get(topic);
    try {
      if (name === undefined) throw new Undecodable();
      applyEvent(state, name, log, at);
      state.replayed++;
    } catch (err) {
      if (!(err instanceof Undecodable)) throw err;
      state.undecoded.push({ topic, block: at, tx: log.transactionHash });
    }
  }
  return state;
}

/** Every permission each role holds, whole targets first; dormant function scopes are listed as inactive. */
export function permissionsOf(state: ModuleState): Permission[] {
  return [...state.roles].flatMap(([role, r]) => [
    ...[...r.targets].filter(([, t]) => t.clearance === 'target')
      .map(([target, t]): Permission => ({ role, target, selector: null, options: t.options, conditions: null, active: true })),
    ...[...r.functions.values()].map((f): Permission => ({
      role, target: f.target, selector: f.selector, options: f.options, conditions: f.conditions, active: r.targets.get(f.target)?.clearance === 'function',
    })),
  ]);
}

export function mastercopyOf(code: string): string | null {
  const lower = code.toLowerCase();
  const candidate = `0x${lower.slice(22, 62)}`;
  return lower === minimalProxy(candidate) ? candidate : null;
}

function proxyReason(facts: ModuleFacts, address: string): string | null {
  const contract = facts.contracts[address];
  if (contract === undefined) return 'was not read';
  if (contract.code === '0x') return 'has no code';
  if (mastercopyOf(contract.code) !== null) return 'is a proxy (EIP-1167 clone)';
  if (BigInt(contract.implementationSlot) !== 0n) return 'is a proxy (EIP-1967 implementation slot set)';
  return null;
}

function adapterReasons(facts: ModuleFacts, state: ModuleState): string[] {
  return [...state.adapters.values()].flatMap(({ to, selector, adapter }) => {
    const reasons: string[] = [];
    if (!MULTISEND_UNWRAPPERS.includes(adapter)) reasons.push(`unwrap adapter ${adapter} is not the published Zodiac MultiSendUnwrapper`);
    if (!SAFE_MULTISENDS.includes(to)) reasons.push(`unwrap adapter ${adapter} unwraps ${selector} on ${to}, which is not a published safe-global MultiSend or MultiSendCallOnly`);
    for (const address of [adapter, to]) {
      const proxy = proxyReason(facts, address);
      if (proxy !== null) reasons.push(`unwrap ${address === adapter ? 'adapter' : 'target'} ${address} ${proxy}`);
    }
    return reasons;
  });
}

function simulationReasons(simulation: Simulation, mastercopy: string | null): string[] {
  if ('error' in simulation) return [`the role-use simulation did not run: ${simulation.error}`];
  if (simulation.mastercopy !== mastercopy) return [`the role-use simulation ran on ${simulation.module}, whose mastercopy ${simulation.mastercopy} is not this module's`];
  if (simulation.reverted) return [`the role-use simulation of ${simulation.tx} reverts at block ${simulation.block}, so it proves nothing`];
  if (Object.keys(simulation.post).some((a) => a.toLowerCase() === simulation.module)) {
    return [`the role-use simulation of ${simulation.tx} wrote the module ${simulation.module}, so its storage root would change with use`];
  }
  return [];
}

/** KTD4 and KTD7: every reason the module cannot be pinned. */
function disqualify(facts: ModuleReviewFacts, m: ModuleFacts, state: ModuleState, permissions: readonly Permission[], mastercopy: string | null): string[] {
  const reasons: string[] = [];
  if (mastercopy !== ZODIAC_ROLES_V2_MASTERCOPY) reasons.push(`the module is not an EIP-1167 clone of the Roles v2 mastercopy ${ZODIAC_ROLES_V2_MASTERCOPY}`);
  for (const u of state.undecoded) reasons.push(`event ${u.topic} at block ${u.block} (tx ${u.tx}) is not decoded`);
  for (const a of state.allowances) reasons.push(`SetAllowance for ${a.key} at block ${a.block}`);
  if (state.owner !== facts.safe) reasons.push(`the module's owner ${state.owner ?? 'unknown'} is not the Safe`);
  if (state.avatar !== facts.safe) reasons.push(`the module's avatar ${state.avatar ?? 'unknown'} is not the Safe`);
  if (state.target !== facts.safe) reasons.push(`the module's target ${state.target ?? 'unknown'} is not the Safe`);
  for (const p of permissions) {
    const what = `${p.target}${p.selector === null ? ' (whole target)' : ` ${p.selector}`} for role ${p.role}`;
    if (p.options > 0) reasons.push(`${what} has execution options ${p.options}`);
    if (p.conditions?.some((c) => c.operator === CUSTOM_OPERATOR)) reasons.push(`${what} has a condition with the Custom operator`);
    if (p.selector === null) {
      const probe = m.targets[p.target];
      if (probe === undefined) reasons.push(`${what} was not probed for typeAndVersion()`);
      else if (probe.typeAndVersion !== null) reasons.push(`${what} clears a whole CCIP contract (${probe.typeAndVersion})`);
    }
  }
  for (const target of new Set(permissions.map((p) => p.target))) {
    if (target === facts.safe) reasons.push(`target ${target} is the Safe`);
    if (target === m.module) reasons.push(`target ${target} is the module itself`);
  }
  reasons.push(...adapterReasons(m, state), ...simulationReasons(m.simulation, mastercopy));
  if (m.storageRoot === null) reasons.push('the storage root was not read at the review block');
  return reasons;
}

export function reviewSafe(facts: ModuleReviewFacts): ModuleReview[] {
  return facts.modules.map((m) => {
    const state = replayRoles(m.logs, facts.block);
    const permissions = permissionsOf(state);
    const mastercopy = mastercopyOf(m.code);
    const disqualifiers = disqualify(facts, m, state, permissions, mastercopy);
    const pin = disqualifiers.length > 0 || mastercopy === null || m.storageRoot === null ? null : {
      chainId: facts.chainId,
      module: m.module,
      mastercopy,
      storageRoot: m.storageRoot,
      block: facts.block,
      reviewed: facts.reviewed,
      targets: [...new Set(permissions.filter((p) => p.active).map((p) => p.target))].sort(),
    };
    return { module: m.module, mastercopy, state, permissions, disqualifiers, pin };
  });
}

function permissionLine(p: Permission): string {
  const conditions = p.conditions === null ? '' : `, ${p.conditions.length} conditions (operators ${p.conditions.map((c) => c.operator).join(', ')})`;
  const what = p.selector === null ? 'whole target' : `function ${p.selector}`;
  return `    - ${p.active ? '' : 'inactive (target not scoped): '}${what}, execution options ${p.options}${conditions}`;
}

function targetLine(m: ModuleFacts, target: string): string {
  const probe = m.targets[target];
  const type = probe === undefined ? 'not probed' : probe.typeAndVersion === null ? 'no typeAndVersion()' : `CCIP ${probe.typeAndVersion}`;
  return `  - ${target}: ${type}; owner ${probe?.owner ?? 'none answered'}`;
}

function roleLines(m: ModuleFacts, review: ModuleReview): string[] {
  return [...review.state.roles].flatMap(([key, role]) => {
    const permissions = review.permissions.filter((p) => p.role === key);
    const targets = [...new Set(permissions.map((p) => p.target))];
    const members = [...role.members].map((a) => `${a}${review.state.modules.has(a) ? '' : ' (not enabled on the module)'}`);
    return [
      `### Role ${key}`,
      '',
      `- Members: ${members.join(', ') || 'none'}`,
      ...targets.flatMap((t) => [targetLine(m, t), ...permissions.filter((p) => p.target === t).map(permissionLine)]),
      '',
    ];
  });
}

function simulationLine(simulation: Simulation): string {
  if ('error' in simulation) return `- Role-use simulation: did not run (${simulation.error})`;
  const written = Object.keys(simulation.post);
  return `- Role-use simulation: ${simulation.tx} replayed at block ${simulation.block} on ${simulation.chain} against ${simulation.module}${simulation.reverted ? ', reverts' : ''}; wrote ${written.join(', ') || 'nothing'}`;
}

function moduleSection(facts: ModuleReviewFacts, m: ModuleFacts, review: ModuleReview): string[] {
  const s = review.state;
  return [
    `## Module ${m.module}`,
    '',
    `- Code: ${review.mastercopy === null ? 'not an EIP-1167 clone' : `EIP-1167 clone of ${review.mastercopy}`}`,
    `- Owner ${s.owner ?? 'unknown'}, avatar ${s.avatar ?? 'unknown'}, target ${s.target ?? 'unknown'}`,
    `- Modules enabled on it: ${[...s.modules].join(', ') || 'none'}`,
    `- Default roles: ${[...s.defaultRoles].map(([module, role]) => `${module} -> ${role}`).join(', ') || 'none'}`,
    `- Unwrap adapters: ${[...s.adapters.values()].map((a) => `${a.adapter} for ${a.selector} on ${a.to}`).join(', ') || 'none'}`,
    `- Allowances set: ${s.allowances.length}`,
    `- Replayed ${s.replayed} of ${m.logs.length} logs up to block ${facts.block}`,
    simulationLine(m.simulation),
    `- Storage root at block ${facts.block}: ${m.storageRoot ?? 'not read'}`,
    '',
    ...roleLines(m, review),
    `Disqualifiers: ${review.disqualifiers.length === 0 ? 'none' : ''}`,
    ...review.disqualifiers.map((d) => `- ${d}`),
    '',
    ...(review.pin === null ? ['No pin entry.'] : ['Pin entry:', '', '```json', JSON.stringify(review.pin, null, 2), '```']),
    '',
  ];
}

export function formatReviews(facts: ModuleReviewFacts, reviews: readonly ModuleReview[]): string {
  return [
    `# Module review: Safe ${facts.safe} on ${facts.chain} (chain id ${facts.chainId}), block ${facts.block}, ${facts.reviewed}`,
    '',
    'Read every target below before pinning; the script checks only what a person might miss (KTD4, KTD7).',
    '',
    ...(reviews.length === 0 ? ['The Safe enables no module.'] : facts.modules.flatMap((m, i) => moduleSection(facts, m, reviews[i]!))),
  ].join('\n');
}

export function etherscanKey(env: Record<string, string | undefined>): string {
  const key = env.ETHERSCAN_API_KEY;
  if (key === undefined || key === '') throw new Error('ETHERSCAN_API_KEY is not set; add the free Etherscan key to .env');
  return key;
}

interface Chain {
  name: string;
  chainId: number;
  rpcUrl: string;
  proofRpcUrl: string | undefined;
}

interface Network {
  deps: HttpDeps;
  key: string;
}

const NO_RECORDS = /^No (records|transactions) found$/;

/** One Etherscan v2 call. Its URL carries the key, so no message here includes it. */
async function etherscan<T>(net: Network, chain: Chain, params: Record<string, string>): Promise<T> {
  const url = new URL(ETHERSCAN);
  url.search = new URLSearchParams({ chainid: String(chain.chainId), ...params, apikey: net.key }).toString();
  const what = `Etherscan ${params.module}/${params.action} on ${chain.name}`;
  const res = await net.deps.fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`${what} failed with HTTP ${res.status}`);
  const body = (await res.json()) as { status: string; message: string; result: unknown };
  if (body.status === '1') return body.result as T;
  if (NO_RECORDS.test(body.message)) return [] as T;
  const detail = typeof body.result === 'string' ? body.result : body.message;
  if (/not supported for this chain|upgrade your api plan/i.test(detail)) {
    throw new Error(`Etherscan's free API does not cover ${chain.name} (chain id ${chain.chainId}), so its modules cannot be reviewed: ${detail}`);
  }
  throw new Error(`${what} refused: ${body.message}: ${detail}`);
}

async function etherscanLogs(net: Network, chain: Chain, address: string, block: number): Promise<EtherscanLog[]> {
  const logs: EtherscanLog[] = [];
  for (let page = 1; ; page++) {
    if (page > LOG_PAGES_MAX) throw new Error(`${address} has more than ${LOG_PAGE * LOG_PAGES_MAX} logs, more than Etherscan pages through`);
    const batch = await etherscan<EtherscanLog[]>(net, chain, {
      module: 'logs', action: 'getLogs', address, fromBlock: '0', toBlock: String(block), page: String(page), offset: String(LOG_PAGE),
    });
    logs.push(...batch.map((l) => ({ address: l.address, topics: l.topics, data: l.data, blockNumber: l.blockNumber, logIndex: l.logIndex, transactionHash: l.transactionHash })));
    if (batch.length < LOG_PAGE) return logs;
  }
}

const rpc = (net: Network, url: string, method: string, params: unknown[]) => rpcRequest(net.deps, url, method, params);

/** An eth_call's answer, or null when it reverts or answers nothing. */
async function tryCall(net: Network, chain: Chain, to: string, data: string, block: number): Promise<string | null> {
  try {
    const answer = await rpc(net, chain.rpcUrl, 'eth_call', [{ to, data }, toHex(block)]);
    return typeof answer === 'string' && answer !== '0x' ? answer : null;
  } catch (err) {
    if (err instanceof Error && /revert/i.test(err.message)) return null;
    throw err;
  }
}

/** KTD8: the last block at least REVIEW_LAG_S old that Etherscan has indexed, which the RPC must also hold. */
async function reviewBlock(net: Network, chain: Chain): Promise<number> {
  const answeredId = BigInt(String(await rpc(net, chain.rpcUrl, 'eth_chainId', [])));
  if (answeredId !== BigInt(chain.chainId)) throw new Error(`${chain.rpcUrl} serves chain ${answeredId}, expected ${chain.chainId}`);
  const timestamp = Math.floor(net.deps.clock() / 1000) - REVIEW_LAG_S;
  const block = Number(await etherscan<string>(net, chain, { module: 'block', action: 'getblocknobytime', timestamp: String(timestamp), closest: 'before' }));
  const head = Number(BigInt(String(await rpc(net, chain.rpcUrl, 'eth_blockNumber', []))));
  if (!Number.isSafeInteger(block) || block <= 0) throw new Error(`Etherscan answered no block before ${timestamp} on ${chain.name}`);
  if (head < block) throw new Error(`${chain.rpcUrl} is at block ${head}, behind the review block ${block}`);
  return block;
}

async function enabledModules(net: Network, chain: Chain, safe: string, block: number): Promise<string[]> {
  const answer = await tryCall(net, chain, safe, encodeCall(SELECTORS.getModulesPaginated, addressWord(SAFE_SENTINEL), uintWord(BigInt(MODULE_PAGE))), block);
  const modules = decodeArray(answer, 'address');
  const next = decodeTuple(answer, ['uint256', 'address'])?.[1];
  if (modules === null || next === undefined) throw new Error(`${safe} does not answer getModulesPaginated on ${chain.name}; is it a Safe?`);
  if (next !== SAFE_SENTINEL && next !== ZERO_ADDRESS) throw new Error(`${safe} enables more than ${MODULE_PAGE} modules`);
  return modules.map((m) => m.toLowerCase());
}

async function probeTargets(net: Network, chain: Chain, targets: readonly string[], block: number): Promise<ModuleFacts['targets']> {
  const out: ModuleFacts['targets'] = {};
  for (const target of targets) {
    const typeAndVersion = decodeString(await tryCall(net, chain, target, SELECTORS.typeAndVersion, block));
    const owner = decodeValue(await tryCall(net, chain, target, SELECTORS.owner, block), 'address');
    out[target] = { typeAndVersion, owner };
  }
  return out;
}

async function readContracts(net: Network, chain: Chain, state: ModuleState, block: number): Promise<ModuleFacts['contracts']> {
  const out: ModuleFacts['contracts'] = {};
  for (const address of new Set([...state.adapters.values()].flatMap((a) => [a.adapter, a.to]))) {
    const code = String(await rpc(net, chain.rpcUrl, 'eth_getCode', [address, toHex(block)])).toLowerCase();
    const implementationSlot = String(await rpc(net, chain.rpcUrl, 'eth_getStorageAt', [address, EIP1967_IMPLEMENTATION_SLOT, toHex(block)]));
    out[address] = { code, implementationSlot };
  }
  return out;
}

interface Tx {
  hash: string;
  from: string;
  to: string;
  input: string;
  isError: string;
  blockNumber: string;
  transactionIndex: string;
}

/** KTD7: replays the module's latest execTransactionWithRole at the review block and keeps the accounts it would write. */
async function simulate(net: Network, chain: Chain, module: string, block: number): Promise<Simulation> {
  const rpcs = TRACE_RPCS[chain.name] ?? [];
  if (rpcs.length === 0) return { error: `no free debug_traceCall endpoint is known for ${chain.name}; pass --simulate-on <chain> <module of the same mastercopy>` };
  const txs = await etherscan<Tx[]>(net, chain, { module: 'account', action: 'txlist', address: module, startblock: '0', endblock: String(block), page: '1', offset: String(TX_PAGE), sort: 'desc' });
  const uses = txs.filter((t) => t.isError === '0' && t.to.toLowerCase() === module
    && (t.input.startsWith(SELECTORS.execTransactionWithRole) || t.input.startsWith(SELECTORS.execTransactionWithRoleReturnData)));
  const latest = uses.sort((a, b) => Number(b.blockNumber) - Number(a.blockNumber) || Number(b.transactionIndex) - Number(a.transactionIndex))[0];
  if (latest === undefined) return { error: `no successful execTransactionWithRole sent straight to ${module} among its last ${TX_PAGE} transactions` };
  const mastercopy = mastercopyOf(String(await rpc(net, chain.rpcUrl, 'eth_getCode', [module, toHex(block)])));
  const call = { from: latest.from, to: module, data: latest.input };
  const failures: string[] = [];
  for (const url of rpcs) {
    try {
      const reverted = await rpc(net, url, 'eth_call', [call, toHex(block)]).then(() => false, (err: unknown) => {
        if (err instanceof Error && /revert/i.test(err.message)) return true;
        throw err;
      });
      const trace = (await rpc(net, url, 'debug_traceCall', [call, toHex(block), { tracer: 'prestateTracer', tracerConfig: { diffMode: true } }])) as { post?: Record<string, unknown> };
      if (trace?.post === undefined) throw new Error('the trace has no post state');
      const post = Object.fromEntries(Object.entries(trace.post).map(([a, v]) => [a.toLowerCase(), v]));
      return { chain: chain.name, module, mastercopy, tx: latest.hash, block, reverted, post };
    } catch (err) {
      failures.push(`${url}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { error: `debug_traceCall failed on every endpoint: ${failures.join('; ')}` };
}

const pinnedAt = (rpcUrl: string, chainId: number, block: number): PinnedChain => ({ rpcUrl, chainId, block, blockHash: '', timestamp: 0, multicall3: false });

/** The configured endpoint, then the proof endpoint, then the trace endpoints: Ethereum's configured one serves eth_getProof only at its head. None answering leaves the root unread, which refuses the pin. */
async function storageRoot(net: Network, chain: Chain, address: string, block: number): Promise<string | null> {
  const urls = new Set([chain.rpcUrl, ...(chain.proofRpcUrl === undefined ? [] : [chain.proofRpcUrl]), ...(TRACE_RPCS[chain.name] ?? [])]);
  for (const url of urls) {
    const root = await readStorageRoot(net.deps, pinnedAt(url, chain.chainId, block), address);
    if (root.status === 'answered') return root.data;
  }
  return null;
}

async function gatherModule(net: Network, chain: Chain, module: string, block: number, simulateOn: (() => Promise<Simulation>) | null): Promise<ModuleFacts> {
  const code = String(await rpc(net, chain.rpcUrl, 'eth_getCode', [module, toHex(block)])).toLowerCase();
  const logs = await etherscanLogs(net, chain, module, block);
  const state = replayRoles(logs, block);
  const targets = await probeTargets(net, chain, [...new Set(permissionsOf(state).map((p) => p.target))], block);
  const contracts = await readContracts(net, chain, state, block);
  const simulation = simulateOn !== null && (TRACE_RPCS[chain.name] ?? []).length === 0 ? await simulateOn() : await simulate(net, chain, module, block);
  return { module, code, logs, targets, contracts, simulation, storageRoot: await storageRoot(net, chain, module, block) };
}

interface Args {
  chain: string;
  safe: string;
  simulateOn: { chain: string; module: string } | null;
  record: string | null;
}

function parseArgs(argv: readonly string[]): Args {
  const [chain, safe, ...rest] = argv;
  if (chain === undefined || safe === undefined || !/^0x[0-9a-fA-F]{40}$/.test(safe)) throw new Error(USAGE);
  const at = (flag: string) => rest.indexOf(flag);
  const simulateAt = at('--simulate-on');
  const recordAt = at('--record');
  const simulateOn = simulateAt < 0 ? null : { chain: rest[simulateAt + 1] ?? '', module: (rest[simulateAt + 2] ?? '').toLowerCase() };
  if (simulateOn !== null && (simulateOn.chain === '' || !/^0x[0-9a-f]{40}$/.test(simulateOn.module))) throw new Error(USAGE);
  const record = recordAt < 0 ? null : (rest[recordAt + 1] ?? null);
  if (recordAt >= 0 && record === null) throw new Error(USAGE);
  return { chain, safe: safe.toLowerCase(), simulateOn, record };
}

async function chainNamed(name: string): Promise<Chain> {
  const read = async <T>(file: string) => JSON.parse(await readFile(path.join(ROOT, file), 'utf8')) as T;
  const directory = await read<{ chains: Record<string, { chainId: number; name: string }> }>('config/ccip-directory.json');
  const endpoints = await read<{ rpc: Record<string, string>; proofs?: Record<string, string> }>('config/endpoints.json');
  const chainId = Object.values(directory.chains).find((c) => c.name === name)?.chainId;
  const rpcUrl = endpoints.rpc[name];
  if (chainId === undefined || rpcUrl === undefined) throw new Error(`${name} needs an entry in config/ccip-directory.json and config/endpoints.json`);
  return { name, chainId, rpcUrl, proofRpcUrl: endpoints.proofs?.[name] };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const net: Network = { deps: { fetch, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)), clock: () => Date.now() }, key: etherscanKey(process.env) };
  const chain = await chainNamed(args.chain);
  const block = await reviewBlock(net, chain);
  const simulateOn = args.simulateOn === null ? null : async (): Promise<Simulation> => {
    const other = await chainNamed(args.simulateOn!.chain);
    return simulate(net, other, args.simulateOn!.module, await reviewBlock(net, other));
  };
  const modules: ModuleFacts[] = [];
  for (const module of await enabledModules(net, chain, args.safe, block)) modules.push(await gatherModule(net, chain, module, block, simulateOn));
  const facts: ModuleReviewFacts = { chain: chain.name, chainId: chain.chainId, safe: args.safe, block, reviewed: new Date(net.deps.clock()).toISOString().slice(0, 10), modules };
  if (args.record !== null) {
    const recorded = `Etherscan v2 logs and transactions, ${chain.rpcUrl} reads and the trace endpoints' simulation and eth_getProof, at block ${block} on ${facts.reviewed}; the simulation keeps only the trace's post state`;
    await writeFile(args.record, `${JSON.stringify({ recorded, ...facts }, null, 2)}\n`);
  }
  console.log(formatReviews(facts, reviewSafe(facts)));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
