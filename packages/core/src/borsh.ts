import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { base58Encode } from './base58';

const DISCRIMINATOR_BYTES = 8;

/** Reads Borsh fields in order from account data; reading past the end throws rather than yielding garbage. */
export class BorshCursor {
  private offset: number;
  private readonly view: DataView;

  constructor(private readonly data: Uint8Array, offset = 0) {
    this.offset = offset;
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }

  private take(length: number): number {
    const start = this.offset;
    if (start + length > this.data.length) throw new Error(`Borsh read of ${length} bytes at offset ${start} runs past the end of ${this.data.length} bytes`);
    this.offset += length;
    return start;
  }

  skip(length: number): void {
    this.take(length);
  }

  u8(): number {
    return this.view.getUint8(this.take(1));
  }

  u16(): number {
    return this.view.getUint16(this.take(2), true);
  }

  u32(): number {
    return this.view.getUint32(this.take(4), true);
  }

  u64(): bigint {
    return this.view.getBigUint64(this.take(8), true);
  }

  bool(): boolean {
    const value = this.u8();
    if (value > 1) throw new Error(`Borsh bool at offset ${this.offset - 1} is ${value}, not 0 or 1`);
    return value === 1;
  }

  /** `length` raw bytes, as a copy. */
  fixed(length: number): Uint8Array {
    const start = this.take(length);
    return this.data.slice(start, start + length);
  }

  pubkey(): string {
    const start = this.take(32);
    return base58Encode(this.data.subarray(start, start + 32));
  }

  bytes(): Uint8Array {
    const length = this.u32();
    const start = this.take(length);
    return this.data.slice(start, start + length);
  }

  pubkeys(): string[] {
    return Array.from({ length: this.u32() }, () => this.pubkey());
  }

  option<T>(read: () => T): T | null {
    const tag = this.u8();
    if (tag > 1) throw new Error(`Borsh Option tag at offset ${this.offset - 1} is ${tag}, not 0 or 1`);
    return tag === 1 ? read() : null;
  }
}

export function accountDiscriminator(accountName: string): Uint8Array {
  return sha256(utf8ToBytes(`account:${accountName}`)).slice(0, DISCRIMINATOR_BYTES);
}

/** A cursor past the 8-byte Anchor discriminator, once it matches `accountName`. */
export function accountCursor(data: Uint8Array, accountName: string): BorshCursor {
  const expected = bytesToHex(accountDiscriminator(accountName));
  const found = bytesToHex(data.subarray(0, DISCRIMINATOR_BYTES));
  if (found !== expected) throw new Error(`data is not a ${accountName} account: discriminator ${found}, expected ${expected}`);
  return new BorshCursor(data, DISCRIMINATOR_BYTES);
}
