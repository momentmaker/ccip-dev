import { describe, expect, it } from 'vitest';
import { passportConfig } from '../src/passport-config';

describe('passportConfig: the Solana switch', () => {
  it.each([
    ['on', 'off', 'off'],
    ['on', 'dry', 'dry'],
    ['on', 'on', 'on'],
    ['on', undefined, 'off'],
    ['on', 'yes', 'off'],
    ['dry', 'on', 'off'],
    ['dry', 'dry', 'off'],
    ['off', 'on', 'off'],
    [undefined, 'on', 'off'],
  ])('with PASSPORT %s and PASSPORT_SOLANA %s, Solana is %s', (passport, solana, expected) => {
    // #given
    const env = { PASSPORT: passport, PASSPORT_PUBLIC: 'on', PASSPORT_SOLANA: solana };
    // #when
    const config = passportConfig(env);
    // #then
    expect(config.solana).toBe(expected);
  });

  it('leaves the Passport mode and post switch as they were', () => {
    // #given
    const env = { PASSPORT: 'on', PASSPORT_PUBLIC: 'drafts', PASSPORT_SOLANA: 'dry' };
    // #when
    const config = passportConfig(env);
    // #then
    expect(config).toEqual({ mode: 'on', publicPosts: 'drafts', solana: 'dry' });
  });
});
