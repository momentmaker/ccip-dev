import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { base58Decode, base58Encode } from './base58';

const MAX_SEED_BYTES = 32;
const PDA_MARKER = utf8ToBytes('ProgramDerivedAddress');

export interface ProgramAddress {
  address: string;
  bump: number;
}

export function pubkeyBytes(address: string): Uint8Array {
  const bytes = base58Decode(address);
  if (bytes.length !== 32) throw new Error(`${address} is not a 32-byte public key (${bytes.length} bytes)`);
  return bytes;
}

/**
 * Whether 32 bytes decompress to an ed25519 point: a keypair address does, a PDA does not. Decoding is as lenient as
 * Solana's own check (ZIP-215), which accepts a non-canonical y.
 */
export function isOnCurve(bytes: Uint8Array): boolean {
  try {
    ed25519.Point.fromBytes(bytes, true);
    return true;
  } catch {
    return false;
  }
}

/** Solana's find_program_address: the first bump from 255 down whose hash lands off the curve. */
export function findProgramAddress(seeds: readonly Uint8Array[], programId: string): ProgramAddress {
  for (const seed of seeds) {
    if (seed.length > MAX_SEED_BYTES) throw new Error(`a PDA seed is ${seed.length} bytes, longer than ${MAX_SEED_BYTES} bytes`);
  }
  const program = pubkeyBytes(programId);
  for (let bump = 255; bump >= 0; bump--) {
    const hash = sha256(concatBytes(...seeds, Uint8Array.of(bump), program, PDA_MARKER));
    if (!isOnCurve(hash)) return { address: base58Encode(hash), bump };
  }
  throw new Error(`no off-curve program address for these seeds under ${programId}`);
}
