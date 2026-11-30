import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import { base58Decode } from '../src/base58';
import { accountCursor, BorshCursor } from '../src/borsh';

const ROUTER = 'Ccip842gzYHhvdDkSyi2YVCoAWPbYJoApMFzSxQroE9C';
const LINK_MINT = 'LinkhB3afbBKb2EQQu7s7umdZceV3wcvAUJhQAfQ23L';

const discriminator = (name: string) => Array.from(sha256(utf8ToBytes(`account:${name}`)).slice(0, 8));
const u32 = (n: number) => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff];
const key = (address: string) => Array.from(base58Decode(address));

describe('BorshCursor', () => {
  it('reads little-endian integers, a bool and a pubkey in order', () => {
    // #given a buffer of u8 7, u16 0x0201, u32 0x06050403, u64 2^40 + 1, true and the router key
    const bytes = Uint8Array.from([7, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 1, 0, 0, 0, 0, 1, 0, 0, 1, ...key(ROUTER)]);
    const cursor = new BorshCursor(bytes);
    // #when each field is read
    const fields = [cursor.u8(), cursor.u16(), cursor.u32(), cursor.u64(), cursor.bool(), cursor.pubkey()];
    // #then each comes back with its value
    expect(fields).toEqual([7, 0x0201, 0x06050403, 2n ** 40n + 1n, true, ROUTER]);
  });

  it('reads a u32-length-prefixed Vec<u8> and Vec<Pubkey>', () => {
    // #given a two-byte vector followed by a two-key vector
    const cursor = new BorshCursor(Uint8Array.from([...u32(2), 0xab, 0xcd, ...u32(2), ...key(ROUTER), ...key(LINK_MINT)]));
    // #when both are read
    const fields = [Array.from(cursor.bytes()), cursor.pubkeys()];
    // #then the bytes and keys come back in order
    expect(fields).toEqual([[0xab, 0xcd], [ROUTER, LINK_MINT]]);
  });

  it('reads Option as null for tag 0 and the value for tag 1', () => {
    // #given a None then a Some(u16 300)
    const cursor = new BorshCursor(Uint8Array.from([0, 1, 0x2c, 0x01]));
    // #when both options are read
    const fields = [cursor.option(() => cursor.u16()), cursor.option(() => cursor.u16())];
    // #then None is null and Some is its value
    expect(fields).toEqual([null, 300]);
  });

  it('reads fixed-length raw bytes with no length prefix, then reads on after them', () => {
    // #given three raw bytes, then a u8 7
    const cursor = new BorshCursor(Uint8Array.from([0xab, 0xcd, 0xef, 7]));
    // #when three fixed bytes are read, then a u8
    const fields = [Array.from(cursor.fixed(3)), cursor.u8()];
    // #then the bytes come back as they are and the u8 follows
    expect(fields).toEqual([[0xab, 0xcd, 0xef], 7]);
  });

  it('fails a fixed-length read that runs past the end of the data', () => {
    expect(() => new BorshCursor(Uint8Array.from([1, 2, 3])).fixed(4)).toThrow('past the end');
  });

  it('skips bytes it does not need and reads on after them', () => {
    // #given two bytes to pass over, then a u8 7
    const cursor = new BorshCursor(Uint8Array.from([0xff, 0xff, 7]));
    // #when the two bytes are skipped
    cursor.skip(2);
    // #then the next read is the u8
    expect(cursor.u8()).toBe(7);
  });

  it('rejects a bool byte other than 0 or 1, as a misread layout gives', () => {
    expect(() => new BorshCursor(Uint8Array.from([2])).bool()).toThrow('not 0 or 1');
  });

  it('fails instead of reading past the end of the data', () => {
    expect(() => new BorshCursor(Uint8Array.from([1, 2, 3])).u32()).toThrow('past the end');
  });
});

describe('accountCursor', () => {
  it('starts reading after a matching 8-byte Anchor discriminator', () => {
    // #given a TokenAdminRegistry discriminator followed by version 4
    const data = Uint8Array.from([...discriminator('TokenAdminRegistry'), 4]);
    // #when the account is opened as a TokenAdminRegistry
    // #then the first field read is the version
    expect(accountCursor(data, 'TokenAdminRegistry').u8()).toBe(4);
  });

  it('rejects an account whose discriminator names another account type', () => {
    // #given a State account's data
    const data = Uint8Array.from([...discriminator('State'), 4]);
    // #when it is opened as a TokenAdminRegistry
    // #then it is refused
    expect(() => accountCursor(data, 'TokenAdminRegistry')).toThrow('not a TokenAdminRegistry account');
  });
});
