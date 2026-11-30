import { utf8ToBytes } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import { base58Decode, base58Encode } from '../src/base58';
import { findProgramAddress, isOnCurve, pubkeyBytes } from '../src/solana-pda';

const ROUTER = 'Ccip842gzYHhvdDkSyi2YVCoAWPbYJoApMFzSxQroE9C';
const LINK_MINT = 'LinkhB3afbBKb2EQQu7s7umdZceV3wcvAUJhQAfQ23L';
const LINK_TOKEN_ADMIN_REGISTRY = 'Gm3EKBKnMy3B66haWpx9NfiKxUo9eb2vhTJ23XeMQV1V';
const SYSTEM_PROGRAM = '11111111111111111111111111111111';

describe('base58', () => {
  it('round-trips the router key through its 32 bytes', () => {
    // #given the router address
    // #when it is decoded and re-encoded
    const bytes = base58Decode(ROUTER);
    // #then it is 32 bytes and encodes back to itself
    expect([bytes.length, base58Encode(bytes)]).toEqual([32, ROUTER]);
  });

  it('decodes the system program key to 32 zero bytes and back', () => {
    // #given a key that is all leading zeros
    // #when it is decoded
    const bytes = base58Decode(SYSTEM_PROGRAM);
    // #then every byte is zero and it encodes back to itself
    expect([Array.from(bytes), base58Encode(bytes)]).toEqual([new Array<number>(32).fill(0), SYSTEM_PROGRAM]);
  });

  it('keeps one leading zero byte of a key as a leading 1', () => {
    // #given a 32-byte key whose first byte is zero
    const bytes = Uint8Array.from({ length: 32 }, (_, i) => i);
    // #when it is encoded
    const text = base58Encode(bytes);
    // #then it starts with exactly one 1 and decodes back to the same bytes
    expect([text.startsWith('1') && !text.startsWith('11'), Array.from(base58Decode(text))]).toEqual([true, Array.from(bytes)]);
  });

  it('rejects a character outside the alphabet', () => {
    expect(() => base58Decode('Ccip0')).toThrow('not base58');
  });
});

describe('pubkeyBytes', () => {
  it('rejects a base58 string that is not 32 bytes', () => {
    expect(() => pubkeyBytes('2g')).toThrow('not a 32-byte public key');
  });
});

describe('findProgramAddress', () => {
  it('derives LINK token admin registry PDA under the router as the address read on chain', () => {
    // #given the registry seeds for the LINK mint
    const seeds = [utf8ToBytes('token_admin_registry'), pubkeyBytes(LINK_MINT)];
    // #when the PDA is derived under the router
    const { address } = findProgramAddress(seeds, ROUTER);
    // #then it is the registry account the research decoded
    expect(address).toBe(LINK_TOKEN_ADMIN_REGISTRY);
  });

  it('rejects a seed longer than 32 bytes', () => {
    expect(() => findProgramAddress([new Uint8Array(33)], ROUTER)).toThrow('longer than 32 bytes');
  });
});

describe('isOnCurve', () => {
  it('reports a keypair address as on the curve', () => {
    expect(isOnCurve(pubkeyBytes(ROUTER))).toBe(true);
  });

  it('reports a PDA as off the curve', () => {
    expect(isOnCurve(pubkeyBytes(LINK_TOKEN_ADMIN_REGISTRY))).toBe(false);
  });
});
