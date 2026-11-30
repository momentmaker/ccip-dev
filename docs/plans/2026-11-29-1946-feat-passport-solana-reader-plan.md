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
- R15. The methodology and runbook describe the Solana reading, its parties and its "not readable" reasons, and drop "EVM chains only".
- R16. A Solana switch (off, dry, on) independent of `PASSPORT` controls whether Solana is read, and whether its readings reach the public files and the wire.
- R17. In Solana's dry run, its readings go to the archive bucket for at least two daily runs and a hand check of a Solana sample against an explorer (Solscan or Solana Explorer) passes before the switch goes to on.

### Acceptance Examples

- AE1. **Covers R12.** **Given** the EVM side of a token's Ethereum↔Solana lane has a "not readable" baseline and the Solana pool does not list the Ethereum pool, **when** Solana's first readable day evaluates, **then** the pool-pointer result becomes "flagged" as a baseline and nothing posts.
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

### Dependencies / Assumptions

- The chains table marks Solana's family, and the CCIP lanes API lists Solana lanes; the reader needs Solana's router address, which `config/ccip-directory.json` does not hold today (it mentions Solana's selector only to name a verifier).
- Mainnet runs the CCIP 2.0 Solana code from smartcontractkit/chainlink-ccip-solana, whose registry layout is newer than smartcontractkit/chainlink-ccip's (research §2).
- Free RPCs (`api.mainnet-beta.solana.com`, `solana-rpc.publicnode.com`) worked from a home connection; Worker access is unproven (assumption tested by R17).

### Outstanding Questions

**Deferred to Planning**

- How the reader finds a Squads vault's multisig without getProgramAccounts, and how long a found mapping is trusted.
- How the Solana switch and the existing `PASSPORT` switch combine in config, and whether `passport:since` needs a Solana counterpart for arrivals.
- How address forms are compared across families for R3 (EVM pools store Solana addresses as 32 bytes; Solana pools store EVM addresses as length-prefixed bytes).
- Which RPC is primary and whether a second is a fallback.

### Sources / Research

- `docs/research/2026-11-29-solana-ccip-pool-read-surface.md` — program IDs, account layouts, party powers, multisig layouts, RPC limits, live decodes of all 57 tokens.
- `docs/research/2026-11-22-ccip-pool-read-surface.md` §10 — the earlier note that Solana needs its own decoder.
- `docs/plans/2026-11-22-2139-feat-token-passport-plan.md` — KTD8 and "Deferred to Follow-Up Work" defer Solana.
- `worker/src/jobs/passport.ts` (`chainAccess`, `neverSucceeded`) and `packages/core/src/passport-checks.ts` (`DESIGN_REASONS`, `PARTY_ROLES`, `laneSide`).
