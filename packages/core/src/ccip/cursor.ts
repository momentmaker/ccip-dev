import { base58Decode, base58Encode } from '../base58';

// A CCIP API cursor is the base58 (Bitcoin alphabet) encoding of a UTF-8 query string such as
// `environment=mainnet&oldestSeenTimestamp=<ms>&oldestSeenMessageId=0x…&totalCount=1000&isCountCapped=true`.
// For the backfill only: the Worker never decodes or crafts cursors.

export function decodeCursor(cursor: string): URLSearchParams {
  return new URLSearchParams(new TextDecoder().decode(base58Decode(cursor)));
}

export function encodeCursor(params: URLSearchParams): string {
  return base58Encode(new TextEncoder().encode(params.toString()));
}

export function cursorAt(cursor: string, sendTimestampMs: number, messageId: string): string {
  const params = decodeCursor(cursor);
  params.set('oldestSeenTimestamp', String(sendTimestampMs));
  params.set('oldestSeenMessageId', messageId);
  return encodeCursor(params);
}
