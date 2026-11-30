import { bytesToHex } from '@noble/hashes/utils.js';
import { base58Decode } from './base58';

const PADDED_EVM = /^0x0{24}[0-9a-f]{40}$/;

const isHex = (address: string) => /^0x/i.test(address);

/** EVM hex lowercase; a left-padded 32-byte EVM address cut to its 20 bytes. */
export function canonicalHex(address: string): string {
  const hex = address.toLowerCase();
  return PADDED_EVM.test(hex) ? `0x${hex.slice(26)}` : hex;
}

function base58AsHex(address: string): string | null {
  try {
    return `0x${bytesToHex(base58Decode(address))}`;
  } catch {
    return null;
  }
}

/** Chain selectors in numeric order. */
export const bySelector = (a: string, b: string): number => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0);

/** The form a party classification or verifier name is keyed by (KTD3): lowercase hex on EVM, exact base58 on Solana. */
export const addressKey = (address: string): string => (isHex(address) ? address.toLowerCase() : address);

/**
 * KTD3: hex addresses compare by their bytes without regard to case, base58 addresses by exact text, and a hex address
 * against a base58 one by the base58 address's bytes. An EVM pool stores a Solana address as its 32-byte word; a Solana
 * pool stores an EVM address as 20 bytes or as a left-padded 32-byte word.
 */
export function sameAddress(a: string, b: string): boolean {
  if (isHex(a) && isHex(b)) return canonicalHex(a) === canonicalHex(b);
  if (!isHex(a) && !isHex(b)) return a === b;
  const [hex, base58] = isHex(a) ? [a, b] : [b, a];
  const bytes = base58AsHex(base58);
  return bytes !== null && canonicalHex(bytes) === canonicalHex(hex);
}
