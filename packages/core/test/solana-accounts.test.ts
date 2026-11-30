import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import { base58Decode } from '../src/base58';
import {
  chainConfigAddress,
  chainConfigV2Address,
  decodeChainConfig,
  decodeChainConfigOverride,
  decodeChainConfigV2,
  decodeLookupTable,
  decodePoolState,
  decodeProgram,
  decodeProgramData,
  decodeTokenAdminRegistry,
  programDataAddress,
  SolanaDecodeError,
} from '../src/solana-accounts';
import lbtc from './fixtures/passport/solana/lbtc.json';
import link from './fixtures/passport/solana/link.json';
import mew from './fixtures/passport/solana/mew.json';
import prime from './fixtures/passport/solana/prime.json';
import reusd from './fixtures/passport/solana/reusd.json';
import usdc from './fixtures/passport/solana/usdc.json';

interface RecordedAccount {
  address: string;
  owner: string;
  data: string;
}
interface Fixture {
  mint: string;
  poolProgram: string;
  registry: RecordedAccount | null;
  lookupTable: RecordedAccount | null;
  state: RecordedAccount | null;
  program: RecordedAccount | null;
  programData: RecordedAccount | null;
  lanes: Record<string, { chainConfig: RecordedAccount | null; chainConfigV2: RecordedAccount | null; override: RecordedAccount | null }>;
}

const FIXTURES: Record<string, Fixture> = { link, prime, reusd, usdc, lbtc, mew };
const ETHEREUM = '5009297550715157269';
const POLYGON = '4051577828743386545';
const REUSD_LANES = ['11344663589394136015', '15971525489660198786', '2459028469735686113', '3461204551265785888', '4949039107694359620', '5009297550715157269', '6433500567565415381', '8481857512324358265', '9335212494177455608'];
const TIMELOCK_SIGNER = 'GoFoFfEDgALWRTw5dSY3VZQSwbFpvBEhDv1sFAWzYpbf';
const SHARED_BURN_MINT = '41FGToCmdaWa1dgZLKFAjvmx6e6AjVTX7SVRibvsMGVB';
const CCTP_POOL = 'CCiTPESGEevd7TBU8EGBKrcxuRq7jx3YtW6tPidnscaZ';
const LINK_STATE = 'Gu68eAsbqHG8Jx6yLPWu3JDZEdCUzTFnrTCeRQKEy1br';
const LINK_ETHEREUM_POOL = '1b7492c3bd23a4adb448710e4275ff14a5288932';
const LINK_ETHEREUM_TOKEN = `${'00'.repeat(12)}514910771af9ca656af840dff83e8264ecf986ca`;

const bytes = (account: RecordedAccount | null) => {
  if (account === null) throw new Error('the fixture holds no such account');
  return Uint8Array.from(atob(account.data), (c) => c.charCodeAt(0));
};
const discriminator = (name: string) => Array.from(sha256(utf8ToBytes(`account:${name}`)).slice(0, 8));
const u64 = (n: bigint) => Array.from({ length: 8 }, (_, i) => Number((n >> BigInt(8 * i)) & 0xffn));
const bucket = (enabled: boolean, capacity: bigint, rate: bigint) => [...u64(capacity), ...u64(1_800_000_000n), enabled ? 1 : 0, ...u64(capacity), ...u64(rate)];

describe('decodeTokenAdminRegistry', () => {
  it('reads administrator, pending administrator and lookup table from a 170-byte v2 entry', () => {
    // #given LINK's registry entry, a v2 account
    const data = bytes(link.registry);
    // #when it is decoded
    const registry = decodeTokenAdminRegistry(data);
    // #then the timelock signer administers it, nothing is pending and it names its lookup table
    expect([data.length, registry.version, registry.administrator, registry.pendingAdministrator, registry.lookupTable]).toEqual([
      170,
      2,
      TIMELOCK_SIGNER,
      null,
      '4gwSFoTvyVZdXtGUm7ktyJDzpgo49nNtZ3vojR6vEe53',
    ]);
  });

  it('reads the same fields from a 173-byte v4 entry', () => {
    // #given PRIME's registry entry, a v4 account
    const data = bytes(prime.registry);
    // #when it is decoded
    const registry = decodeTokenAdminRegistry(data);
    // #then it yields an administrator, no pending administrator and the recorded lookup table
    expect([data.length, registry.version, registry.administrator, registry.pendingAdministrator, registry.lookupTable]).toEqual([173, 4, expect.any(String), null, prime.lookupTable.address]);
  });
});

describe('decodeLookupTable', () => {
  it('finds the pool program at entry 2 and the pool State at entry 3', () => {
    // #given LINK's address lookup table
    // #when it is decoded
    const table = decodeLookupTable(bytes(link.lookupTable));
    // #then the shared burn-mint program and LINK's State account are named
    expect([table.poolProgram, table.poolState]).toEqual([SHARED_BURN_MINT, LINK_STATE]);
  });
});

describe('decodePoolState', () => {
  it('reads LINK pool State with the timelock signer as owner and rate-limit admin', () => {
    // #given LINK's pool State
    // #when it is decoded
    const state = decodePoolState(bytes(link.state));
    // #then the timelock signer owns it, no owner is proposed and the allow list is off
    expect([state.mint, state.decimals, state.owner, state.proposedOwner, state.rateLimitAdmin, state.listEnabled, state.allowList]).toEqual([
      link.mint,
      9,
      TIMELOCK_SIGNER,
      null,
      TIMELOCK_SIGNER,
      false,
      [],
    ]);
  });
});

describe('decodeChainConfig', () => {
  it('reads the LINK Ethereum lane: 50,000 LINK capacity at 13.88 LINK/s, enabled both ways', () => {
    // #given LINK's Ethereum chain config
    // #when it is decoded with the shared program's layout
    const config = decodeChainConfig(bytes(link.lanes[ETHEREUM]!.chainConfig), link.poolProgram);
    // #then both rate limits carry the research's raw values in 9 decimals
    const limit = { isEnabled: true, capacity: 50_000_000_000_000n, rate: 13_880_000_000n };
    expect([config.version, config.inbound, config.outbound]).toEqual([null, expect.objectContaining(limit), expect.objectContaining(limit)]);
  });

  it('reads the LINK Ethereum lane remote pool and remote token as raw bytes', () => {
    // #given LINK's Ethereum chain config
    // #when it is decoded
    const config = decodeChainConfig(bytes(link.lanes[ETHEREUM]!.chainConfig), link.poolProgram);
    // #then the pool is 20 raw bytes and the token is left-padded to 32 bytes
    expect([config.remotePools.map((p) => bytesToHex(p)), bytesToHex(config.remoteToken), config.remoteDecimals]).toEqual([[LINK_ETHEREUM_POOL], LINK_ETHEREUM_TOKEN, 18]);
  });

  it('finds the 9 reUSD lanes, each decoding with the standard layout', () => {
    // #given reUSD's recorded lanes, the chain configs that exist among every CCIP selector
    const lanes = Object.entries(reusd.lanes);
    // #when each chain config is decoded
    const decoded = lanes.filter(([, lane]) => decodeChainConfig(bytes(lane.chainConfig), reusd.poolProgram).remoteToken.length > 0);
    // #then they are the 9 chains the CCIP API lists for reUSD
    expect(decoded.map(([selector]) => selector).sort()).toEqual(REUSD_LANES);
  });

  it('reads the leading version byte of a Lombard chain config', () => {
    // #given LBTC's Ethereum chain config on the Lombard program
    // #when it is decoded
    const config = decodeChainConfig(bytes(lbtc.lanes[ETHEREUM]!.chainConfig), lbtc.poolProgram);
    // #then the version byte is read and the rest decodes as the standard lane
    expect([config.version, config.remoteToken.length, config.inbound.isEnabled]).toEqual([1, 32, expect.any(Boolean)]);
  });
});

describe('decodeChainConfigV2', () => {
  it('lists the CCTP verifier both ways on the USDC Polygon lane', () => {
    // #given USDC's Polygon ChainConfigV2
    // #when it is decoded
    const config = decodeChainConfigV2(bytes(usdc.lanes[POLYGON]!.chainConfigV2), usdc.poolProgram);
    // #then the lane is Polygon's for USDC and the CCTP program verifies in and out
    expect([config.remoteChainSelector, config.mint, config.ccv.outboundCcvs, config.ccv.inboundCcvs]).toEqual([POLYGON, usdc.mint, [CCTP_POOL], [CCTP_POOL]]);
  });

  it('reads the Lombard order of version before bump on the LBTC Ethereum lane', () => {
    // #given LBTC's Ethereum ChainConfigV2
    // #when it is decoded
    const config = decodeChainConfigV2(bytes(lbtc.lanes[ETHEREUM]!.chainConfigV2), lbtc.poolProgram);
    // #then the selector and mint line up, which they only do with the fields in Lombard's order
    expect([config.version, config.remoteChainSelector, config.mint]).toEqual([1, ETHEREUM, lbtc.mint]);
  });
});

describe('decodeChainConfigOverride', () => {
  it('reads a fast-finality override with its lane and both rate limits', () => {
    // #given a hand-built override of LINK's Ethereum lane, since none exists on mainnet
    const data = Uint8Array.from([
      ...discriminator('ChainConfigOverride'),
      254,
      1,
      ...u64(BigInt(ETHEREUM)),
      ...base58Decode(link.mint),
      ...bucket(true, 1_000n, 10n),
      ...bucket(false, 2_000n, 20n),
      0,
    ]);
    // #when it is decoded
    const override = decodeChainConfigOverride(data);
    // #then it names the lane and both limits in Solana field order
    expect([override.remoteChainSelector, override.mint, override.inbound, override.outbound]).toEqual([
      ETHEREUM,
      link.mint,
      { tokens: 1_000n, lastUpdated: 1_800_000_000n, isEnabled: true, capacity: 1_000n, rate: 10n },
      { tokens: 2_000n, lastUpdated: 1_800_000_000n, isEnabled: false, capacity: 2_000n, rate: 20n },
    ]);
  });
});

describe('decodeProgram and decodeProgramData', () => {
  it('follows the shared burn-mint program to its ProgramData and the timelock signer as upgrade authority', () => {
    // #given LINK's pool program and its ProgramData
    // #when both are decoded
    const program = decodeProgram(bytes(link.program));
    const programData = decodeProgramData(bytes(link.programData));
    // #then the program points at its derived ProgramData, upgradeable by the timelock signer
    expect([program.programData, programData.upgradeAuthority]).toEqual([programDataAddress(SHARED_BURN_MINT), TIMELOCK_SIGNER]);
  });

  it('reads a ProgramData with no upgrade authority as frozen', () => {
    // #given a hand-built ProgramData header whose authority Option is None
    const data = Uint8Array.from([3, 0, 0, 0, ...u64(475_000_000n), 0, ...new Array<number>(32).fill(0)]);
    // #when it is decoded
    // #then the upgrade authority is null
    expect(decodeProgramData(data)).toEqual({ slot: 475_000_000n, upgradeAuthority: null });
  });
});

describe('every recorded token', () => {
  it.each(Object.entries(FIXTURES))('%s decodes from registry to lanes, the lookup table naming the recorded program and State', (_, fixture) => {
    // #given one token's recorded accounts
    // #when the registry, lookup table, State, Program and every lane are decoded
    const registry = decodeTokenAdminRegistry(bytes(fixture.registry));
    const table = decodeLookupTable(bytes(fixture.lookupTable));
    const state = decodePoolState(bytes(fixture.state));
    const program = decodeProgram(bytes(fixture.program));
    decodeProgramData(bytes(fixture.programData));
    const lanes = Object.entries(fixture.lanes).map(([selector, lane]) => {
      decodeChainConfig(bytes(lane.chainConfig), fixture.poolProgram);
      if (lane.override !== null) decodeChainConfigOverride(bytes(lane.override));
      return lane.chainConfigV2 === null ? null : decodeChainConfigV2(bytes(lane.chainConfigV2), fixture.poolProgram).remoteChainSelector === selector;
    });
    // #then every pointer agrees with the recorded addresses and every V2 config names its own lane
    expect([registry.lookupTable, table.poolProgram, table.poolState, state.mint, program.programData, lanes.every((l) => l !== false)]).toEqual([
      fixture.lookupTable!.address,
      fixture.poolProgram,
      fixture.state!.address,
      fixture.mint,
      fixture.programData!.address,
      true,
    ]);
  });

  it('records chain configs at their derived addresses', () => {
    // #given USDC's Polygon lane
    const lane = usdc.lanes[POLYGON]!;
    // #when its addresses are derived from the program, mint and selector
    // #then they are the recorded ones
    expect([lane.chainConfig.address, lane.chainConfigV2.address]).toEqual([chainConfigAddress(usdc.poolProgram, usdc.mint, POLYGON), chainConfigV2Address(usdc.poolProgram, usdc.mint, POLYGON)]);
  });
});

describe('a truncated account', () => {
  it('raises a decode error naming the account', () => {
    // #given LINK's pool State cut to 100 bytes
    const data = bytes(link.state).subarray(0, 100);
    // #when it is decoded
    // #then the error is a decode error naming the State account
    expect(() => decodePoolState(data)).toThrow(new SolanaDecodeError('pool State', 'Borsh read of 32 bytes at offset 74 runs past the end of 100 bytes'));
  });
});
