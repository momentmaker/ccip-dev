import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  etherscanKey, formatReviews, replayRoles, reviewSafe, ROLES_TOPICS,
  type EtherscanLog, type ModuleFacts, type RolesEventName, type ModuleReviewFacts,
} from '../passport-review-module';

const FIXTURE = path.join(import.meta.dirname, 'fixtures/passport-review-module/magpie-ethereum.json');
const magpie = (): ModuleReviewFacts => JSON.parse(readFileSync(FIXTURE, 'utf8')) as ModuleReviewFacts;

const SAFE = '0xf433c2a2d6facecdd9edd7b8ce9ceaab96f41866';
const MODULE = '0xed5bd8416d59b05dd643f334dc9c858abe67b973';
const MASTERCOPY = '0x9646fdad06d3e24444381f44362a3b0eb343d337';
const PAUSE = '0x8456cb59';
const REGISTER_POOL = '0x1fed6955';
const ROLE = `0x${'ab'.repeat(32)}`;
const TARGET = '0x00000000000000000000000000000000000000aa';
const SELECTOR = '0x12345678';
const MULTISEND_UNWRAPPER = '0x93b7fcbc63ed8a3a24b59e1c3e6649d50b7427c0';
const MULTISEND_141 = '0x38869bf66a61cf6bdb996a6ae40d5853fd43b526';
const MULTISEND_SELECTOR = '0x8d80ff0a';
const ZERO_WORD = `0x${'0'.repeat(64)}`;

const word = (hex: string) => hex.slice(2).padStart(64, '0');
const selectorWord = (selector: string) => selector.slice(2).padEnd(64, '0');
const uint = (n: number) => n.toString(16).padStart(64, '0');

function log(name: RolesEventName, words: string[], block: number, logIndex = 0): EtherscanLog {
  return {
    address: MODULE,
    topics: [ROLES_TOPICS[name]],
    data: `0x${words.join('')}`,
    blockNumber: `0x${block.toString(16)}`,
    logIndex: `0x${logIndex.toString(16)}`,
    transactionHash: `0x${'11'.repeat(32)}`,
  };
}

/** ScopeFunction's data: roleKey, target, selector, conditions as (uint8 parent, uint8 paramType, uint8 operator, bytes compValue)[], options. */
function scopeFunction(operators: number[], block: number): EtherscanLog {
  const tuples = operators.map((operator, i) => [uint(0), uint(i === 0 ? 5 : 1), uint(operator), uint(0x80), uint(0)].join(''));
  const offsets = tuples.reduce<number[]>((acc, _, i) => [...acc, i === 0 ? 32 * tuples.length : acc[i - 1]! + 160], []);
  const conditions = [uint(tuples.length), ...offsets.map(uint), ...tuples].join('');
  return log('ScopeFunction', [word(ROLE), word(TARGET), selectorWord(SELECTOR), uint(0xa0), uint(0), conditions], block);
}

function withModule(facts: ModuleReviewFacts, change: (m: ModuleFacts) => ModuleFacts): ModuleReviewFacts {
  return { ...facts, modules: facts.modules.map(change) };
}

const addLogs = (...logs: EtherscanLog[]) => (m: ModuleFacts): ModuleFacts => ({ ...m, logs: [...m.logs, ...logs] });

function reasons(facts: ModuleReviewFacts): string[] {
  return reviewSafe(facts).flatMap((r) => r.disqualifiers);
}

describe('Magpie on Ethereum, from the recorded review', () => {
  const facts = magpie();
  const [review] = reviewSafe(facts);

  it('reviews the one Roles v2 module the Safe enables', () => {
    // #when #then
    expect(reviewSafe(facts).map((r) => [r.module, r.mastercopy])).toEqual([[MODULE, MASTERCOPY]]);
  });

  it('replays two roles', () => {
    // #when #then
    expect([...review!.state.roles.keys()].map((k) => k.slice(0, 10)).sort()).toEqual(['0x65d7a28e', '0xa391a5ba']);
  });

  it('finds fifteen pause() targets, one registerPool target and one 0x1173f410 target', () => {
    // #given
    const active = review!.permissions.filter((p) => p.active);
    const targetsOf = (selector: string) => active.filter((p) => p.selector === selector).map((p) => p.target);
    // #when #then
    expect([targetsOf(PAUSE).length, targetsOf(REGISTER_POOL), targetsOf('0x1173f410')]).toEqual([
      15, ['0x6e799758cee75dae3d84e09d40dc416ecf713652'], ['0x3a51cc8fc92cd5ba1d6920a9ee4cf07a77032bdf'],
    ]);
  });

  it('finds no disqualifier', () => {
    // #when #then
    expect(review!.disqualifiers).toEqual([]);
  });

  it('prints a pin entry with the storage root at the review block', () => {
    // #given
    const text = formatReviews(facts, reviewSafe(facts));
    const pin = JSON.parse(text.slice(text.indexOf('{', text.indexOf('Pin entry'))).split('\n```')[0]!) as Record<string, unknown>;
    // #when #then
    expect(pin).toMatchObject({ chainId: 1, module: MODULE, mastercopy: MASTERCOPY, block: facts.block, storageRoot: facts.modules[0]!.storageRoot });
  });
});

describe('replaying Roles v2 events', () => {
  const allow = log('AllowFunction', [word(ROLE), word(TARGET), selectorWord(SELECTOR), uint(0)], 100, 1);
  const scope = log('ScopeTarget', [word(ROLE), word(TARGET)], 100, 0);

  it('drops a function a later RevokeFunction removes', () => {
    // #given
    const revoke = log('RevokeFunction', [word(ROLE), word(TARGET), selectorWord(SELECTOR)], 101);
    // #when #then
    expect(replayRoles([scope, allow, revoke], 200).roles.get(ROLE)!.functions.size).toBe(0);
  });

  it('leaves out a log after the review block', () => {
    // #when #then
    expect(replayRoles([scope, allow], 100 - 1).roles.size).toBe(0);
  });
});

describe('disqualifiers', () => {
  const block = (facts: ModuleReviewFacts) => facts.block - 1;

  it('refuses a history with a SetAllowance event', () => {
    // #given
    const facts = magpie();
    const allowance = log('SetAllowance', [word(ROLE), uint(1), uint(1), uint(1), uint(60), uint(0)], block(facts));
    // #when #then
    expect(reasons(withModule(facts, addLogs(allowance)))).toEqual([expect.stringContaining('SetAllowance')]);
  });

  it('refuses a permission whose execution options allow delegatecall', () => {
    // #given
    const facts = magpie();
    const scope = log('ScopeTarget', [word(ROLE), word(TARGET)], block(facts), 0);
    const delegate = log('AllowFunction', [word(ROLE), word(TARGET), selectorWord(SELECTOR), uint(2)], block(facts), 1);
    // #when #then
    expect(reasons(withModule(facts, addLogs(scope, delegate)))).toEqual([expect.stringContaining('execution options 2')]);
  });

  it('refuses an unwrap adapter that is not the published MultiSendUnwrapper', () => {
    // #given
    const facts = magpie();
    const adapter = log('SetUnwrapAdapter', [word(MULTISEND_141), selectorWord(MULTISEND_SELECTOR), word(TARGET)], block(facts));
    const contracts = { [TARGET]: { code: '0x6080', implementationSlot: ZERO_WORD }, [MULTISEND_141]: { code: '0x6080', implementationSlot: ZERO_WORD } };
    const changed = withModule(facts, (m) => ({ ...addLogs(adapter)(m), contracts }));
    // #when #then
    expect(reasons(changed)).toEqual([expect.stringContaining(`unwrap adapter ${TARGET} is not`)]);
  });

  it('refuses the published MultiSendUnwrapper when its address holds a proxy', () => {
    // #given
    const facts = magpie();
    const adapter = log('SetUnwrapAdapter', [word(MULTISEND_141), selectorWord(MULTISEND_SELECTOR), word(MULTISEND_UNWRAPPER)], block(facts));
    const contracts = {
      [MULTISEND_UNWRAPPER]: { code: '0x6080', implementationSlot: `0x${word(TARGET)}` },
      [MULTISEND_141]: { code: '0x6080', implementationSlot: ZERO_WORD },
    };
    const changed = withModule(facts, (m) => ({ ...addLogs(adapter)(m), contracts }));
    // #when #then
    expect(reasons(changed)).toEqual([expect.stringContaining(`${MULTISEND_UNWRAPPER} is a proxy`)]);
  });

  it('refuses a scoped condition that uses the Custom operator', () => {
    // #given
    const facts = magpie();
    const scope = log('ScopeTarget', [word(ROLE), word(TARGET)], block(facts));
    const custom = scopeFunction([5, 22], block(facts));
    // #when #then
    expect(reasons(withModule(facts, addLogs(scope, custom)))).toEqual([expect.stringContaining('Custom')]);
  });

  it('refuses a simulation trace that writes the module storage', () => {
    // #given
    const facts = withModule(magpie(), (m) => ({
      ...m,
      simulation: { ...(m.simulation as Extract<ModuleFacts['simulation'], { post: unknown }>), post: { [MODULE]: { storage: { '0x01': '0x02' } } } },
    }));
    // #when #then
    expect(reasons(facts)).toEqual([expect.stringContaining('wrote the module')]);
  });

  it('refuses a target equal to the Safe', () => {
    // #given
    const facts = magpie();
    const scope = log('ScopeTarget', [word(ROLE), word(SAFE)], block(facts), 0);
    const allow = log('AllowFunction', [word(ROLE), word(SAFE), selectorWord(SELECTOR), uint(0)], block(facts), 1);
    // #when #then
    expect(reasons(withModule(facts, addLogs(scope, allow)))).toEqual([expect.stringContaining(`target ${SAFE} is the Safe`)]);
  });

  it.each([
    ['OwnershipTransferred', 'owner'],
    ['AvatarSet', 'avatar'],
    ['TargetSet', 'target'],
  ] as const)('refuses a module whose %s names another address as its %s', (event, field) => {
    // #given
    const facts = magpie();
    const moved = { ...log(event, [], block(facts)), topics: [ROLES_TOPICS[event], `0x${word(SAFE)}`, `0x${word(TARGET)}`] };
    // #when #then
    expect(reasons(withModule(facts, addLogs(moved)))).toEqual([`the module's ${field} ${TARGET} is not the Safe`]);
  });

  it('refuses a whole-target clearance on a contract that answers typeAndVersion()', () => {
    // #given
    const facts = magpie();
    const allow = log('AllowTarget', [word(ROLE), word(TARGET), uint(0)], block(facts));
    const probed = (m: ModuleFacts): ModuleFacts => ({ ...addLogs(allow)(m), targets: { ...m.targets, [TARGET]: { typeAndVersion: 'BurnMintTokenPool 1.5.1', owner: SAFE } } });
    // #when #then
    expect(reasons(withModule(facts, probed))).toEqual([expect.stringContaining('clears a whole CCIP contract (BurnMintTokenPool 1.5.1)')]);
  });

  it('refuses a module whose storage root was not read', () => {
    // #given
    const facts = withModule(magpie(), (m) => ({ ...m, storageRoot: null }));
    // #when #then
    expect(reasons(facts)).toEqual(['the storage root was not read at the review block']);
  });

  it('refuses a simulation that reverts', () => {
    // #given
    const facts = withModule(magpie(), (m) => ({ ...m, simulation: { ...(m.simulation as Extract<ModuleFacts['simulation'], { post: unknown }>), reverted: true } }));
    // #when #then
    expect(reasons(facts)).toEqual([expect.stringContaining('reverts at block')]);
  });

  it('leaves out of the pin a function permission on a target that was never scoped', () => {
    // #given
    const facts = magpie();
    const dormant = log('AllowFunction', [word(ROLE), word(TARGET), selectorWord(SELECTOR), uint(0)], block(facts));
    // #when
    const [review] = reviewSafe(withModule(facts, addLogs(dormant)));
    // #then
    expect(review!.pin!.targets).not.toContain(TARGET);
  });

  it('refuses an event it does not decode, and names it', () => {
    // #given
    const facts = magpie();
    const unknown = { ...log('ScopeTarget', [], block(facts)), topics: [`0x${'fe'.repeat(32)}`] };
    // #when #then
    expect(reasons(withModule(facts, addLogs(unknown)))).toEqual([expect.stringContaining(`0x${'fe'.repeat(32)}`)]);
  });
});

describe('etherscanKey', () => {
  it('stops with a message naming ETHERSCAN_API_KEY when it is missing', () => {
    // #when #then
    expect(() => etherscanKey({})).toThrow(/ETHERSCAN_API_KEY/);
  });
});
