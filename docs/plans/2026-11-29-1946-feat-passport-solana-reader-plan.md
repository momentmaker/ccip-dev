---
title: Token Passport Solana Reader - Plan
type: feat
date: 2026-11-29
topic: passport-solana-reader
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-brainstorm
execution: code
---

# Token Passport Solana Reader - Plan

## Goal Capsule

- **Objective:** A holder of a CCIP token bridged to Solana sees the same three Passport checks for its Solana side as for its EVM sides: single key, rate limit and pool pointers, read from chain daily and dated, with flag changes on the wire.
- **Product authority:** the owner of ccip.dev. This plan covers Solana only; Aptos (6 rows) and the one other non-EVM row stay "not readable (non-evm-chain)".
- **Means:** a Solana reader that produces the same per-row reading the EVM reader produces, so the existing checks, wire and publish path consume it unchanged (KTD1).
- **Product Contract preservation:** restructured, no scope change: AE1's Given corrected to the stored state research found (no announced state, rather than a "not readable" baseline); its outcome is unchanged. R16 reworded to match the switch combination the plan uses: the Solana switch is separate from `PASSPORT` and takes effect only while `PASSPORT` is on. R15 also covers the site's `non-evm-chain` note, which carries the same "EVM chains only" text.
- **Open blockers:** none. Whether free Solana RPCs accept Cloudflare Worker traffic is proven in the Solana dry run (R17), not before planning.

---

## Product Contract

### Summary

A Solana reader feeds the existing three checks, change log, wire and method versioning. Each day it reads every Solana CCIP token's registry entry, pool settings and per-lane settings from chain, in one snapshot per batch, over a free RPC. Solana's first readings are baselines, and a separate Solana dry run and hand check come before its readings go public.

### Problem Frame

Solana carries 57 of the 64 non-EVM Passport rows, and all 57 show "not readable (non-evm-chain)" for every check (`worker/src/jobs/passport.ts` `chainAccess`). The gap reaches EVM rows too: a pool-pointer result whose other side is a Solana row resolves to "not readable" (`packages/core/src/passport-checks.ts` `laneSide`). The methodology says so plainly: "ccip.dev reads EVM chains only so far" (`docs/methodology.md`, Token Passport). Research on 2026-11-29 decoded all 57 tokens live and found every setting the checks need in plain accounts (`docs/research/2026-11-29-solana-ccip-pool-read-surface.md`).

### Key Decisions

- **All three checks ship together.** Solana rows match EVM rows from day one; an owner the reader cannot recognise reads "not readable", as on EVM. Governs R1. (session-settled: user-approved — chosen over shipping rate limit and pool pointers first: the hard part is single key, and a half-covered Solana page for weeks is worse than a later complete one.)
- **The pool program's upgrade authority is a party, like the EVM proxy admin.** It can replace the pool's code. Governs R6. (session-settled: user-approved — chosen over counting it only on issuer-deployed programs, or leaving it out: consistent with proxy admin, and Chainlink's timelock is a multisig so it does not flag by itself.)
- **The SPL mint authority is not a party.** On EVM the token's own minting rights are not a party either; single key is about the bridge settings. Governs R7.
- **A chain family's first readings are baselines.** Existing "not readable" baselines would otherwise post long-standing flags as "Flag raised". Governs R12.
- **Solana gets its own dry run.** Passport is already public, so unchecked Solana readings must never reach the pages or the wire. Governs R16, R17.

### Requirements

**Coverage**

- R1. Every Solana CCIP token the registry lists gets single key, rate limit and pool pointer results under the rules in `docs/methodology.md`, with the same result values and reason codes as EVM where they apply.
- R2. A Solana row's lanes are the remote chains for which its pool holds lane settings; a lane the pool does not hold is "no lane", as on EVM.
- R3. Pool pointers work across chain families: an EVM row's lane to Solana and a Solana row's lane to EVM each compare the remote token and remote pools in the other chain's address form.
- R4. Rate limits use the Solana pool's per-lane outbound and inbound limits, in the token's Solana decimals, and the per-hour figure follows the methodology's rule.
- R5. A Solana pool whose lane holds CCIP 2.0 settings (verifier lists, fast-finality limits) shows them as EVM 2.0 pools do; a lane without them reads as a 1.6 lane.

**Parties (single key)**

- R6. The parties are the pool owner, the registry administrator, the rate-limit admin and the pool program's upgrade authority. A frozen program (no upgrade authority) has that party absent.
- R7. The SPL mint and freeze authorities are not parties.
- R8. The reader recognises a wallet, Chainlink's Solana timelock and its multisig, Squads v4 multisigs and SPL multisigs, each with its signer count, so single key reads clear, flagged or not readable by the existing rule.
- R9. A Squads vault whose multisig the reader cannot find, and any owner of a kind not in R8, reads "not readable (party-unidentified)", never a guess.

**Reading**

- R10. One day's Solana reading is one consistent snapshot per batch of accounts, at a slot no older than the methodology's staleness limit, and the stored reading records the slot.
- R11. Solana uses free keyless RPCs only and fits the hourly run's budget beside the EVM chains.

**Wire and rollout**

- R12. When Solana's results first become readable, each result's first successful reading is its baseline and posts nothing. This covers EVM pool-pointer and rate-limit results whose other side is a Solana row.
- R13. After the baseline, Solana results follow the existing wire rules: two agreeing readings confirm a change, and only a flag raised or cleared posts.
- R14. Adding Solana is a method change: the method version rises, the golden files gain Solana cases, and the methodology's method log gets a dated line.
- R15. The methodology, runbook and the site's reason notes describe the Solana reading, its parties and its "not readable" reasons, and drop "EVM chains only".
- R16. A separate Solana switch (off, dry, on), effective while `PASSPORT` is on, controls whether Solana is read, and whether its readings reach the public files and the wire.
- R17. In Solana's dry run, its readings go to the archive bucket for at least two daily runs and a hand check of a Solana sample against an explorer (Solscan or Solana Explorer) passes before the switch goes to on.

### Acceptance Examples

- AE1. **Covers R12.** **Given** the pool-pointer result of a token's Ethereum↔Solana lane has never been readable (no announced state) and the Solana pool does not list the Ethereum pool, **when** Solana's first readable day evaluates, **then** the pool-pointer result becomes "flagged" as a baseline and nothing posts.
- AE2. **Covers R13.** **Given** that baseline, **when** the issuer later fixes the remote pool and two readings agree, **then** "Flag cleared" posts.
- AE3. **Covers R6, R8.** **Given** a token on the shared burn-mint program owned by a Squads 3-of-5, with Chainlink's timelock as upgrade authority, **when** it is read, **then** single key is clear (multi-signer).
- AE4. **Covers R6, R8.** **Given** a token whose own pool program has a single wallet as upgrade authority, **when** it is read, **then** single key is flagged, decided by the upgrade authority.
- AE5. **Covers R9.** **Given** a pool owned by a Squads vault whose multisig the reader cannot find, **when** it is read, **then** single key is "not readable (party-unidentified)".
- AE6. **Covers R16.** **Given** the Solana switch is dry, **when** the daily run finishes, **then** the public files and pages still show Solana rows as "not readable (non-evm-chain)" and nothing about Solana posts.

### Success Criteria

- The Solana hand check finds no wrong reading.
- Solana reads on each dry-run day, and any Solana row left unread or "not readable" is explained, as the EVM dry-run gate requires.
- Switching Solana on posts nothing on its first day.

### Scope Boundaries

- Aptos, Canton and other non-EVM chains stay "not readable (non-evm-chain)".
- No getProgramAccounts sweeps or paid RPCs.
- Mint and freeze authority, token-level powers and compliance features stay out (R7).
- Squads v3 owners: none live today; such an owner reads "not readable" under R9.
- Considered and not built: cross-batch slot pinning (`minContextSlot`). R10 asks for per-batch consistency, and a skew between batches is caught by the two-agreeing-readings rule before anything posts. Revisit if the dry run shows batches more than a few minutes apart.

### Dependencies / Assumptions

- The chains table marks Solana's family, and the CCIP lanes API lists Solana lanes; the reader needs Solana's router address, which `config/ccip-directory.json` does not hold today (it mentions Solana's selector only to name a verifier).
- Mainnet runs the CCIP 2.0 Solana code from smartcontractkit/chainlink-ccip-solana, whose registry layout is newer than smartcontractkit/chainlink-ccip's (research §2).
- Free RPCs (`api.mainnet-beta.solana.com`, `solana-rpc.publicnode.com`) worked from a home connection; Worker access is unproven (assumption tested by R17).

### Sources / Research

- `docs/research/2026-11-29-solana-ccip-pool-read-surface.md` — program IDs, account layouts, party powers, multisig layouts, RPC limits, live decodes of all 57 tokens.
- `docs/research/2026-11-22-ccip-pool-read-surface.md` §10 — the earlier note that Solana needs its own decoder.
- `docs/plans/2026-11-22-2139-feat-token-passport-plan.md` — KTD8 and "Deferred to Follow-Up Work" defer Solana.
- `worker/src/jobs/passport.ts` (`chainAccess`, `neverSucceeded`) and `packages/core/src/passport-checks.ts` (`DESIGN_REASONS`, `PARTY_ROLES`, `laneSide`).

---

## Planning Contract

### Key Technical Decisions

- KTD1. **The Solana reader emits the same per-row reading as the EVM reader.** `readPassportChain`'s output shape (`RowReading` with `RawSettings`, parties, lanes) is the seam; `evaluateChecks`, the wire, the store and the publish path stay family-agnostic. This keeps R13 free: the existing rules apply as written.
- KTD2. **The upgrade authority is stored in the existing `proxyAdmin` party slot.** A new role would break every stored EVM reading, which lacks the key (`packages/core/src/passport-checks.ts`, `settings.parties[role].state`). The site labels the slot "upgrade authority" on Solana rows. Implements R6 (see its Key Decision).
- KTD3. **Addresses carry their family's form; cross-family comparison uses the 32-byte value.** Solana addresses stay base58 and case-preserved everywhere: store, published files, verifier-name lookup. An EVM pool stores a Solana address as a 32-byte word, and a Solana pool stores an EVM address as length-prefixed bytes. Pointer comparison decodes both to bytes before comparing (R3). Nothing on a Solana path is lowercased.
- KTD4. **A Solana row's `pool` is the pool's State account, not the program.** EVM pools name that account as the remote pool. Research confirmed it on Ethereum's LINK pool (`Gu68eAsb…`), and the hand check (R17) is to confirm it on an issuer-deployed program. The program ID is kept beside it for the upgrade authority and pool type.
- KTD5. **The Solana dry run keeps its state in the archive bucket and evaluates without writing.** Readings span several hourly runs, so dry mode stores the day's Solana readings and Solana's chain state (tried day, attempts, failures, last slot) in the archive bucket under `passport-solana-dry/state/<day>.json`. The evaluating run loads that file and runs a write-free evaluation: `evaluateChecks` per group over the stored rows plus the Solana rows, published to `passport-solana-dry/v1/`. It steps no wire state, records no arrivals or logs, and plans no posts. Nothing goes to the passport tables, the public files, the change log or the wire. Stored dry readings would leak to the public pages and spend `first_read_day` (`worker/src/passport-store.ts`), breaking AE6 and R12. At go-live no Solana row is stored, so the existing baseline expression (`first_read_day === today`) covers R12 and AE1 with no new wire rule.
- KTD6. **The Solana switch is `PASSPORT_SOLANA` (off, dry, on).** It is effective only while `PASSPORT` is on: off otherwise, and a no-op while `PASSPORT` is dry. While it is off or dry, Solana rows keep `non-evm-chain` in the public data (R16, AE6).
- KTD7. **A Solana pool counts as a standard pool when its State and chain-config accounts decode with the standard layout.** The pool type is "BurnMint", "LockRelease" (shared programs), or the CCTP or Lombard variant by program ID. An issuer program with a standard layout is typed as an own-program token pool; burn-mint versus lock-release changes no check. An undecodable layout reads "not readable (pool-type-not-recognised)". This decides whether the 22 issuer-program rows read clear or flagged on day one; the hand check verifies it.
- KTD8. **The opening check for Solana is the genesis hash, not a chain ID.** The chains table's chain ID for Solana is not numeric (`Number(ref.chainId)` would be NaN in `worker/src/jobs/passport.ts`). Each `getMultipleAccounts` batch is one snapshot. The reading records the lowest batch slot, and that slot's block time (`getBlockTime`) sets the reading's day and the 3-hour age check, matching `openChain`'s `maxAgeS` rule. A slot older than that fails the chain as stale (R10). Cross-batch slot pinning is not built (see Scope Boundaries).
- KTD9. **Squads vaults are matched to their multisig through transaction history, proven by re-derivation, and cached.** The reader takes a recent transaction of the vault (`getSignaturesForAddress`, `getTransaction`). It tries each Squads-owned account in it, and accepts a multisig only when deriving its vault PDA gives the vault. Matches are cached in `meta` keys, so no migration is needed. A cached match is re-proven by derivation on every read (cheap) and re-discovered only when that fails. No match reads `party-unidentified` (R9).
- KTD10. **Two Solana endpoints:** `config/endpoints.json` keeps `solana-rpc.publicnode.com` for account reads, and gains `api.mainnet-beta.solana.com` under its own `solanaHistory` key for the history calls of KTD9, which publicnode may refuse. `scripts/refresh-endpoints.ts` carries that key through unchanged, so the scheduled refresh does not drop it. Both are keyless and free (R11). Requests use the existing throttle and 429/503 backoff.
- KTD11. **Remote chains are found by deriving every CCIP selector's chain-config PDA** and fetching them in batches of up to 100. The selectors are the chains table's CCIP selectors; the accounts that exist are the row's lanes (R2). CCIP 2.0 per-lane accounts (`ChainConfigV2`, fast-finality overrides) are fetched only for existing lanes (R5).
- KTD12. **Chainlink's Solana timelock and MCMS are recognised from their own accounts.** The timelock signer PDA maps to a timelock config. Its proposer, bypasser and admin roles come from the access-controller lists, and each member MCMS's root quorum gives its signer count. The weakest member decides, as for an EVM timelock. Unknown program owners read `party-unidentified` (R8, R9).
- KTD13. **New dependency: `@noble/curves` for the ed25519 on-curve test** used in PDA derivation and in the wallet-or-PDA test. It's from the same audited author as `@noble/hashes`, already in core. Base58 moves out of `packages/core/src/ccip/cursor.ts` into a shared helper.
- KTD14. **Adding Solana bumps `METHOD_VERSION` to 3.** EVM results do not change, so no EVM unit re-classifies (the re-classification rule needs a changed result). The golden files gain Solana cases (R14).

### High-Level Technical Design

The daily Solana reading, per KTD1, KTD8 and KTD11:

```mermaid
flowchart LR
  A[Solana rows from registry] --> B[Registry entry PDA per mint]
  B --> C[Lookup table: pool program + State account]
  C --> D[State account: owner, rate-limit admin, mint]
  C --> E[Program + ProgramData: upgrade authority]
  D --> F[Chain-config PDA for every CCIP selector]
  F --> G[Existing lanes: limits, remote token, remote pools, 2.0 extras]
  D & E & B --> H[Party classifier: wallet, SPL multisig, Squads v4, Chainlink timelock/MCMS]
  G & H --> I[RowReading, same shape as EVM]
  I --> J[evaluateChecks, wire, publish]
```

How the two switches combine, per KTD5 and KTD6:

| `PASSPORT` | `PASSPORT_SOLANA` | Solana read | Solana in public files, wire | Solana archive |
|---|---|---|---|---|
| off or dry | any | no | no | no |
| on | off | no | no (`non-evm-chain`) | no |
| on | dry | yes | no (`non-evm-chain`) | yes: state under `passport-solana-dry/state/`, write-free evaluation under `passport-solana-dry/v1/` |
| on | on | yes | yes; the first day is a baseline (R12) | no |

### Assumptions

- Issuer-deployed pool programs keep the shared programs' account layout. The research decoded all 22 with it, and KTD7 handles an exception.
- `getSignaturesForAddress` and `getTransaction` are served keyless by `api.mainnet-beta.solana.com` to Worker traffic. If they're refused, KTD9 degrades to `party-unidentified` for Squads owners, and the dry run shows the count.

### Risks

| Risk | Consequence | Handling |
|---|---|---|
| Free Solana RPCs refuse Cloudflare Worker traffic or rate-limit it | Solana reads fail daily | Found in the dry run (R17) before anything is public; KTD10's second endpoint; the `passport-chain` alert already fires after three failed days |
| An issuer program's layout differs from the shared one | Wrong rate limit or pointer for that token | KTD7 reads an undecodable layout as "not readable"; the hand check samples an issuer program |
| Chainlink's Solana timelock or MCMS changes shape | 55 rows read "not readable" for single key | Visible as a jump in `party-unidentified` on the page and in the dry-run counts; it posts nothing, because "not readable" never raises a flag |
| Cross-family comparison bug flags many Ethereum↔Solana pairs | False flags at go-live | Go-live is a baseline (R12), so nothing posts; the hand check covers the one-sided pairs as on EVM; U5's tests pin both byte forms |
| Solana's reading time pushes EVM chains past the run budget | EVM chains read in a later hour | Solana shares the existing budget and per-chain limit; about 60 batched calls a day, measured in the dry run |

### Sequencing

U1 → U2 → U3, and U4 builds on U1 and U2. U5 is independent of U3 and U4 once U1 exists. U6 needs U3, U4 and U5. U7 and U8 follow U6. Dry run and hand check (R17) come after all units are deployed with `PASSPORT_SOLANA = "dry"`.

### Deferred to Implementation

- Exact helper names and module split inside `packages/core/src/` for the Solana reader.
- The `meta` key shape of the Squads match cache.

---

## Implementation Units

### U1. Solana primitives in core

**Goal:** the low-level pieces every Solana read needs.
**Requirements:** R10, R11.
**Dependencies:** none.
**Files:** `packages/core/src/base58.ts` (new, moved from `packages/core/src/ccip/cursor.ts`), `packages/core/src/solana-rpc.ts` (new), `packages/core/src/solana-pda.ts` (new), `packages/core/src/borsh.ts` (new), `packages/core/src/ccip/cursor.ts`, `packages/core/package.json`, `packages/core/test/solana-rpc.test.ts`, `packages/core/test/solana-pda.test.ts`, `packages/core/test/borsh.test.ts`.
**Approach:**
1. Move base58 encode/decode into a shared module, and have `cursor.ts` import it.
2. Write PDA derivation with SHA-256 and the ed25519 on-curve test (KTD13), plus `isOnCurve` for the wallet-or-PDA test.
3. Write a Borsh cursor: u8/u16/u32/u64 little-endian, bool, pubkey, `Vec<u8>`, `Vec<Pubkey>`, `Option`, and the 8-byte discriminator check.
4. Write a Solana JSON-RPC client: `getGenesisHash`, `getMultipleAccounts` (base64, returns the slot), `getBlockTime`, `getSignaturesForAddress`, `getTransaction`. It reuses `http.ts` retries and the 429/503 backoff from `packages/core/src/evm-read.ts`, and raises a chain-level `ChainReadError` on endpoint failure.
**Patterns to follow:** `packages/core/src/evm-read.ts` (`request`, `ChainReadError`, retry classification), `packages/core/src/eth-rpc.ts`.
**Test scenarios:**
- Base58 round-trips known keys (router `Ccip842g…`, a leading-zero key).
- The PDA for `["token_admin_registry", LINK mint]` under the router matches the address the research decoded.
- An on-curve wallet key reports on-curve, and a PDA reports off-curve.
- Borsh reads a recorded pool State account's owner and decimals, and rejects a wrong discriminator.
- `getMultipleAccounts` returns null for a missing account and the context slot; a 429 then 200 succeeds after backoff; three 5xx raise `ChainReadError('endpoint')`.
- `getBlockTime` of the pinned slot sets the reading's day; a block time older than 3 hours fails the chain as stale.
**Verification:** core tests pass, and cursor tests are unchanged and green.

### U2. Solana account decoders with recorded fixtures

**Goal:** typed decoding of every account the checks need, proven on live data.
**Requirements:** R2, R4, R5, R6.
**Dependencies:** U1.
**Files:** `packages/core/src/solana-accounts.ts` (new), `packages/core/test/solana-accounts.test.ts`, `packages/core/test/fixtures/passport/solana/*.json` (new, recorded), `scripts/passport-record.ts`.
**Approach:**
1. Decode the registry entry by length: 170 bytes (v2) and 173 bytes (v4).
2. Decode the address lookup table header and entries; [2] is the pool program and [3] is the State account.
3. Decode the pool State, `ChainConfig` (rate limits in Solana field order, length-prefixed remote token and pools, over-allocated tail ignored), the CCTP/Lombard version byte, `ChainConfigV2`, and fast-finality overrides.
4. Decode the BPF upgradeable-loader `Program` and `ProgramData` (upgrade authority as `Option<Pubkey>`).
5. Extend `scripts/passport-record.ts` to record a Solana token's accounts at one slot into a fixture.
**Execution note:** record fixtures first, for LINK (shared burn-mint), PRIME (lock-release), reUSD (Squads owner, 9 lanes), USDC (CCTP with `ChainConfigV2`), LBTC (Lombard) and one issuer-program token, then write the decoders test-first against them.
**Patterns to follow:** `packages/core/test/fixtures/passport/principals/record.ts`, the research's layout tables (`docs/research/2026-11-29-solana-ccip-pool-read-surface.md` §2–§4).
**Test scenarios:**
- A v2 and a v4 registry entry both yield administrator, pending administrator and lookup table.
- The LINK State gives owner `GoFoFfED…`; the Ethereum lane gives capacity 50,000 LINK and rate 13.88 LINK/s, enabled both ways.
- reUSD has 9 lanes.
- USDC's Polygon `ChainConfigV2` lists the CCTP verifier both ways.
- LBTC's chain config with a version byte decodes.
- A program whose upgrade authority is `None` decodes as frozen.
- A truncated account raises a decode error naming the account.
**Verification:** every recorded fixture decodes to the values the research shows.

### U3. The Solana chain reader

**Goal:** `readSolanaChain` produces the same row readings as `readPassportChain` (KTD1).
**Requirements:** R1, R2, R3, R4, R5, R10, R11.
**Dependencies:** U1, U2.
**Files:** `packages/core/src/passport-read-solana.ts` (new), `packages/core/src/passport-read.ts` (shared types only, if needed), `packages/core/src/index.ts`, `packages/core/test/passport-read-solana.test.ts`.
**Approach:**
1. Open the chain by checking the genesis hash and pinning the slot (KTD8).
2. For each mint, fetch the registry entry, lookup table, State, Program and ProgramData in batched calls.
3. Derive chain-config PDAs for every CCIP selector and fetch them in 100-key batches (KTD11), then fetch the 2.0 extras for existing lanes.
4. Map the results to `RowReading`: `pool` is the State account (KTD4); remote token and remote pools are raw bytes rendered in the remote family's form (KTD3); the upgrade authority goes in `proxyAdmin` (KTD2); `hooksOwner` is always absent; the pool type follows KTD7.
5. A row whose registry entry or State is missing reads as the EVM reader's equivalent unreadable state.
**Patterns to follow:** `packages/core/src/passport-read.ts` `readPassportChain` (inputs, `StoredReading` fallback, per-row failure).
**Test scenarios:**
- A fake Solana RPC serving the U2 fixtures yields LINK's row with its pool, parties, lanes and limits.
- A mint with no registry entry yields the no-pool state.
- A selector with no chain config is not a lane.
- A remote EVM token stored as a 32-byte left-padded value and a remote EVM pool stored as 20 bytes both render as the 20-byte lowercase 0x address; a Solana remote renders as base58.
- A slot older than 3 hours fails the chain as stale.
- A wrong genesis hash fails as wrong-chain.
- The endpoint failing mid-read fails the chain, and rows keep their stored reading.
**Verification:** the reader output for the fixtures matches a hand-written expected reading.

### U4. Solana party classification

**Goal:** single key on Solana by the existing rule (R6–R9).
**Requirements:** R6, R7, R8, R9, R14.
**Dependencies:** U1, U2.
**Files:** `packages/core/src/passport-principals-solana.ts` (new), `packages/core/src/passport-principals.ts` (`METHOD_VERSION` to 3), `packages/core/test/passport-principals-solana.test.ts`, `packages/core/test/fixtures/passport/principals/solana.json` (new), `packages/core/test/fixtures/passport/principals/golden.json`, `packages/core/src/public-passport.ts` (`PARTY_KINDS`).
**Approach:**
1. Classify a system-owned on-curve key as a wallet, an SPL multisig by its m and n, and Squads v4 by its threshold and member count. Squads and SPL multisigs get new party kinds, `squads` and `spl-multisig`, with `{ threshold, members }` facts, and `partyFacts` fills `keys` from `members`. Both join `PARTY_KINDS` in the public schema. A Squads vault is resolved by KTD9's discovery and cache.
2. Recognise Chainlink's timelock and MCMS by KTD12.
3. Anything else is `unidentified`, with a reason.
4. The mint and freeze authorities are never classified (R7).
5. Bump `METHOD_VERSION` (KTD14).
**Execution note:** test-first against recorded accounts: reUSD (Squads 3-of-5), PRIME (Squads 4-of-8), LINK (Chainlink timelock), an SPL 1-of-2 multisig.
**Patterns to follow:** `packages/core/src/passport-principals.ts` (`classifyParties`, timelock weakest-member rule, `ROLE_MEMBER_CAP`, golden file regeneration per `docs/runbook.md` "Change the reading method").
**Test scenarios:**
- Covers AE3. A Squads 3-of-5 owner with the Chainlink timelock as upgrade authority gives single key clear (multi-signer).
- Covers AE4. A wallet upgrade authority on an issuer program gives single key flagged, decided by `proxyAdmin`.
- Covers AE5. A vault whose discovery finds no matching multisig gives `party-unidentified`.
- A cached Squads match that no longer derives the vault triggers re-discovery.
- A frozen program gives `proxyAdmin` absent.
- An off-curve key owned by an unknown program is unidentified.
- The EVM golden results are unchanged apart from the method number.
**Verification:** the principals golden file shows Solana cases, and the EVM cases are untouched.

### U5. Cross-family checks and address handling

**Goal:** the checks compare and label Solana correctly (R3, KTD3).
**Requirements:** R1, R3, R5.
**Dependencies:** U1.
**Files:** `packages/core/src/passport-checks.ts`, `packages/core/src/passport-read.ts` (`StoredReading` parties comment), `worker/src/jobs/passport.ts` (`partyAddresses`, `settingChanges`, `partiesOf`), `packages/core/src/addresses.ts` (new or existing helper), `packages/core/test/passport-checks.test.ts`, `packages/core/test/fixtures/passport/checks/golden.json`.
**Approach:**
1. Replace lowercase-string equality in `sameAddress` and pointer comparison with family-aware equality: 32-byte values when the families differ, base58 exact match on Solana, and lowercase hex on EVM.
2. Key party classifications by the same family-aware form: lowercase hex on EVM, exact base58 on Solana. That covers `partyFacts` in `passport-checks.ts` and the worker's `partyAddresses`, `settingChanges` and `partiesOf`; today `partyFacts` lowercases and throws on a miss.
3. Make the verifier-name lookup preserve case for base58 keys.
4. Add Solana pool types to the recognised standard set per KTD7.
**Patterns to follow:** `laneSide`, `pointer`, `pairResult` in `packages/core/src/passport-checks.ts`.
**Test scenarios:**
- An EVM pool whose remote pool word equals a Solana row's State account bytes gives "points".
- A Solana pool whose remote pools contain the EVM pool's 20 bytes gives "points".
- The same addresses with one byte different give "pool-not-listed".
- Two Solana addresses differing only in letter case are different.
- `CCiTPE…` resolves to "CCTP Verifier", not a custom verifier.
- A Solana row with a mixed-case base58 party address evaluates single key without throwing.
- The EVM checks golden file is unchanged.
**Verification:** checks golden file gains cross-family cases; EVM cases unchanged.

### U6. Job integration and the Solana switch

**Goal:** the hourly job reads Solana under `PASSPORT_SOLANA` with the dry path of KTD5.
**Requirements:** R10, R11, R12, R13, R16, R17.
**Dependencies:** U3, U4, U5.
**Files:** `worker/src/passport-config.ts`, `worker/src/env.ts`, `worker/wrangler.toml` (`PASSPORT_SOLANA = "off"`), `worker/src/jobs/passport.ts`, `worker/src/passport-publish.ts`, `worker/src/passport-store.ts`, `config/endpoints.json` and `scripts/refresh-endpoints.ts` (KTD10), `config/ccip-directory.json` and `scripts/refresh-directory.ts` (Solana router), `worker/test/passport-job.test.ts`, `worker/test/passport-publish.test.ts`, `worker/test/passport-config.test.ts` (new).
**Approach:**
1. In `chainAccess`, Solana is readable when the effective Solana mode is dry or on; other non-EVM families keep `non-evm-chain`.
2. Solana takes its own path in the chain-read loop, inside the same run budget and per-chain time limit.
3. In dry mode, Solana's readings and chain state go to the archive state file each run it reads. The evaluating run loads them for the write-free dry evaluation, and publishes to `passport-solana-dry/v1/`. The normal `evaluateDay` and public publish keep Solana as `non-evm-chain` (KTD5).
4. In on mode, Solana readings are stored like EVM ones, so the existing baseline expression covers go-live (R12).
**Patterns to follow:** `recordDay`, `readChains`, `chainsToRead`, `publishPassport` dry/on split, and the job test harness (`run`, `chainRoute`, `lanesRoute`, `seed`).
**Test scenarios:**
- Covers AE6. With `PASSPORT_SOLANA = "dry"`, the public `passport.json` shows Solana rows `non-evm-chain`, no Solana row is stored, nothing posts, and the archive holds Solana results.
- Covers AE1. With `PASSPORT_SOLANA = "on"` for the first time, a flagged Ethereum↔Solana pointer is a baseline and creates no post record.
- Covers AE2. After that baseline, a fixed remote pool read on two later days creates a "cleared" post record.
- `PASSPORT = "dry"` with `PASSPORT_SOLANA = "on"` reads no Solana.
- Solana read in the 01:00 invocation and the day evaluated in a later one: the dry archive still holds Solana results.
- The dry pass changes no D1 row.
- The `solanaHistory` endpoint key survives an endpoints refresh.
- Solana failing to open leaves EVM chains read and evaluated, and Solana is retried in the next hour as EVM chains are.
- Solana's reading time counts against the run budget.
**Verification:** job tests pass, and a local run with dry Solana writes the archive files only.

### U7. Published data and site

**Goal:** Solana rows render correctly on the pages.
**Requirements:** R1, R6.
**Dependencies:** U6.
**Files:** `packages/core/src/public-passport.ts`, `site/src/lib/passport.ts`, `site/src/components/PassportLanes.astro`, `site/src/components/PassportResult.astro`, `site/src/pages/passport/[id].astro`, `config/endpoints.json` (Solscan in `explorer`), `site/test/passport.test.ts`.
**Approach:**
1. Explorer links use Solscan for Solana.
2. The `proxyAdmin` party label reads "upgrade authority" on Solana rows (KTD2), and the Solana chain-facts line shows the pool program ID beside the pool, so a holder can check what that authority governs.
3. The new party kinds get labels in `site/src/lib/passport.ts`, in the style of the existing ones: "Squads, 3 of 5 members", "SPL multisig, 1 of 2 signers". Chainlink's Solana timelock and MCMS use the existing timelock and MCMS labels.
4. The `non-evm-chain` note in `site/src/lib/passport.ts` drops "EVM chains only" and says this chain is not read yet (R15).
5. Keep the site JS budget (`scripts/check-budgets.ts`).
**Patterns to follow:** existing passport components and the `public-passport.ts` zod schemas.
**Test scenarios:**
- The schema accepts a Solana row with base58 token, pool and parties.
- A `squads` party renders as "Squads, 3 of 5 members" and an `spl-multisig` party as "SPL multisig, 1 of 2 signers".
- An Aptos row's `non-evm-chain` note no longer says "EVM chains only".
- A Solana party in the `proxyAdmin` slot renders as "upgrade authority".
- A Solana address links to `solscan.io/account/<address>`.
- The site build and budget checks pass with a Solana fixture in the passport data.
**Verification:** a rendered Solana token page shows parties, lanes and results with working links.

### U8. Hand-check tooling and documentation

**Goal:** the Solana dry run can be checked by hand, and the docs describe Solana.
**Requirements:** R14, R15, R17.
**Dependencies:** U6, U7.
**Files:** `scripts/passport-sample.ts`, `scripts/test/passport-sample.test.ts`, `docs/methodology.md` (Token Passport, method log), `docs/runbook.md` (Token Passport: switch, Solana dry run, hand check, alerts).
**Approach:**
1. `passport:sample` reads the Solana archive prefix, links Solana addresses to Solscan, and lists the accounts to check for each Solana row: registry entry, State, chain configs, ProgramData.
2. The methodology drops "EVM chains only" and states the Solana parties, the upgrade authority as a party, the mint authority as not a party, and the Solana "not readable" reasons, with a method-log line for method 3.
3. The runbook gains the `PASSPORT_SOLANA` rollout: dry for two days, hand check, on, and the Solana-specific alert notes.
**Test scenarios:**
- A sample drawn from a Solana dry archive covers every Solana party kind and pool type present, and gives Solscan links.
- The same seed gives the same sample.
**Verification:** the runbook steps run end to end against a local dry archive.

---

## Verification Contract

- `pnpm typecheck` and `pnpm test` from the repo root (core, worker and site suites) pass.
- `pnpm --filter site build` passes, including `check-build` and `check-budgets`.
- Golden files change only where a Solana case was added and in the method number; the diff of the EVM entries is empty apart from that.
- After deploy with `PASSPORT_SOLANA = "dry"`: for two daily runs, Solana opens and reads from the Worker (logs and archive files), and public `passport.json` still shows Solana rows as `non-evm-chain`.
- The Solana hand check (`pnpm passport:sample` on the Solana archive) finds no wrong reading, recorded in a GitHub issue that the commit setting `PASSPORT_SOLANA = "on"` names.

## Definition of Done

- Every unit's verification holds, and every AE (AE1–AE6) is covered by a passing test.
- `PASSPORT_SOLANA = "on"` is set only after the hand check passes, and its first day creates no post record.
- The methodology and runbook describe Solana, and the method log has the method-3 line.
- No abandoned-attempt code, debugging scripts or unused fixtures remain in the diff.
