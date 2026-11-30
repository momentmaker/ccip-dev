---
title: Token Passport Reviewed Safe Modules - Plan
type: feat
date: 2026-11-30
topic: passport-reviewed-safe-modules
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Token Passport Reviewed Safe Modules - Plan

## Goal Capsule

- **Objective:** A Passport reader sees a real single-key result (clear or flagged) for rows whose owner is a Safe with a module that was reviewed and grants no power over the token's bridge settings. Today those rows read "not readable". The result is never a guess: a module that changes after its review reads "not readable" again the next day.
- **Means:** pin each reviewed module with a fingerprint of its storage, and check that fingerprint at every daily reading (KTD1, KTD2).
- **First target:** Magpie's Safe `0xf433c2a2d6facecdd9edd7b8ce9ceaab96f41866` (3 of 7). It governs 16 rows on Ethereum, Arbitrum and Sonic through one Zodiac Roles v2 module per chain.
- **Product authority:** the owner of ccip.dev.
- **Stop conditions:**
  - Stop and ask if the review script's role-use simulation shows a write to a module's storage, because the fingerprint would then be useless (KTD7).
  - Stop and ask if the simulation cannot run on a chain whose module's code differs from the Roles v2 mastercopy already checked.
  - Stop and ask if the review finds a permission that reaches a CCIP contract.
- **Open blockers:** none.

---

## Product Contract

### Summary

Passport gains a reviewed list of Safe modules. A Safe whose every enabled module is on that list, still unchanged since its review, counts by its own threshold instead of reading unidentified. Each daily reading proves "unchanged" with one `eth_getProof` call per module. A review script rebuilds a module's permissions from its history so a person can check them before pinning. Pinning Magpie's three modules is method 4.

### Problem Frame

On 2026-11-30, 82 single-key results read "not readable (party-unidentified)". Twenty of them sit behind one Safe, Magpie's `0xf433…1866`, which has a Zodiac Roles v2 module enabled on each chain. The reader marks any Safe with a module as unidentified, because a module can act without the owners (`packages/core/src/passport-principals.ts` `identifySafe`; `docs/methodology.md`, "How a party is read"). That rule is right without a review, but for this Safe it hides a real answer.

On Ethereum, Arbitrum and Sonic the module's roles can call `pause()` on Magpie contracts, `registerPool(address,uint256,string,string)` on one contract and one unnamed function (`0x1173f410`) on another. `registerPool` here is Magpie's reward-pool registration on a Magpie contract, not CCIP's registry (whose call is `setPool`). No permission targets a CCIP pool, the token admin registry, the Safe or the module itself. The module's owner, avatar and target are the Safe, so changing a permission takes 3 of 7. BSC's module could not be reviewed with free sources: Etherscan's free tier does not cover BSC, and its configured RPC refuses `eth_getLogs` and `eth_getProof`.

Passport promises "one reading a day, with no event scan" (`docs/methodology.md`; KTD3 of `docs/plans/2026-11-22-2139-feat-token-passport-plan.md`). The daily reading must keep that promise. Event history may be read only in the offline review, the same way Safe singletons are reviewed before pinning.

### Key Decisions

- **A reviewed module needs a fingerprint, not trust.** A pin is valid only while the module's storage root equals the reviewed one. A changed root reads unidentified until someone reviews the module again. Governs R2, R3. (session-settled: user-approved — chosen over recovering role holders from event history: free RPCs cannot serve the history, and Passport promises no event scan.)
- **Review history comes from Etherscan's free API.** The free key in `.env` covers Ethereum, Arbitrum and Sonic but not BSC. BSC rows stay unidentified. Governs R7. (session-settled: user-directed — the user added `ETHERSCAN_API_KEY`; BSC was found paid-only.)

### Requirements

**Classification**

- R1. A Safe whose every enabled module is on the reviewed list counts by its threshold, as a Safe with no modules does.
- R2. A listed module counts only while all three hold at the reading's block:
  - its code is the minimal proxy of the reviewed mastercopy;
  - its storage root equals the reviewed root;
  - the Safe has it enabled.
  Otherwise the Safe reads unidentified, with a reason naming the module.
- R3. A Safe whose enabled modules fill the reader's page of 10 reads unidentified, because a full page cannot show that no further module is enabled.
- R4. A Safe that counts through a reviewed module still reads unidentified for a row when any address the module may call is a contract that row depends on: its pool, its registry, its proxy admin, its hooks contract, or any of its parties. The parties are the owners and administrators of those contracts.
- R9. A Safe that counts through a reviewed module and is reached as a member of a timelock reads unidentified for that timelock, because the row check in R4 cannot see through the timelock.

**Operation**

- R5. When a reviewed module's storage root no longer matches, the operator is alerted once a day with the chain, the module and both roots.
- R6. Every pin, and every removal of one, is a method change and posts nothing (`docs/runbook.md`, "Change the reading method").

**Review**

- R7. A review script rebuilds a module's current members and permissions from its log history up to one chosen block. It reports each target with its CCIP type where the target answers `typeAndVersion()`. It prints a pin entry with the storage root at that same block, but only when no disqualifier is found (KTD4) and the role-use simulation leaves the module's storage unwritten (KTD7).
- R8. The methodology states the reviewed-module rule and the method-4 log line. The runbook gives the review procedure and the alert's meaning.

### Acceptance Examples

- AE1. **Covers R1, R2.** Given Magpie's Safe on Ethereum with its pinned Roles module unchanged, when the mBTC row is read, the Safe counts 3 signers and the row's single-key result is clear.
- AE2. **Covers R2, R5.** Given the same Safe after a permission change that moved the module's storage root, when the row is read, the Safe reads unidentified ("reviewed module … has changed since its review") and one `passport-module-changed` alert names both roots.
- AE3. **Covers R4.** Given a reviewed module whose target list contains a row's pool address, when that row is read, the row's single-key result is "not readable (party-unidentified)". Other rows the same Safe governs still count.
- AE4. **Covers R2.** Given Magpie's Safe on BSC, whose module is not pinned, the Safe still reads unidentified with today's reason.
- AE5. **Covers R6.** On the method-4 day, the 16 Magpie rows that move from "not readable" to clear are logged "re-classified", and no post is created.

### Success Criteria

- On the first method-4 day, Magpie's 16 rows on Ethereum, Arbitrum and Sonic read clear (or flagged, if another party says so) instead of party-unidentified, and BSC's 4 rows are unchanged.
- No public page or post claims anything a free daily reading cannot recheck.

### Scope Boundaries

- Daily event scans stay out; history is read only by the review script, offline.
- BSC's Magpie module is not pinned until a free source of its history exists.
- Other module types (Delay, Guard-like modules, custom modules) are not reviewed here. The list and fingerprint rule accept any module type, but this plan pins only Magpie's three.
- Safe guards are not read, as today.
- Considered and not built: re-deriving the module's permissions daily from its storage. Roles v2 keeps permissions under hashed keys that have no getter, so that would need the event history the daily reading must not scan. The storage-root fingerprint covers the same risk. This would change only if Roles gains enumerable permission views.
- Considered and not built: treating `pause()` power over the token as a party. The check is about who can change bridge settings (`docs/methodology.md`, "The parties"), and pausing the token is not one of them.

#### Deferred to Follow-Up Work

- Pin Magpie's BSC module if a free BSC log source appears.
- The 30 OpenZeppelin-timelock rows and 32 one-off-contract rows (separate decisions; the timelock route was dropped on 2026-11-30).

### Sources / Research

- Live probes on 2026-11-30:
  - Magpie's modules are EIP-1167 clones of Roles v2 mastercopy `0x9646fdad06d3e24444381f44362a3b0eb343d337`, one per chain:
    - Ethereum `0xed5bd841…b973`
    - Arbitrum `0x727c08fa…1860`
    - BSC `0xbf26c2b1…8903`
    - Sonic `0x3cff3c3b…8218`
  - The configured RPCs for Ethereum, Arbitrum and Sonic answer `eth_getProof` at the latest block. BSC's configured RPC answers "limit exceeded".
  - Etherscan v2 with the free key returns each module's full logs: 82 on Ethereum, 81 on Arbitrum, 42 on Sonic. It refuses BSC ("Free API access is not supported for this chain").
  - None of the three histories has a `SetAllowance` or `ScopeFunction` event, so no allowances and no conditions.
  - On all three, every permission's execution options are 0, which means no delegatecall.
  - Arbitrum's history registers one unwrap adapter, `0x93b7fcbc63ed8a3a24b59e1c3e6649d50b7427c0`, for `multiSend` on `0x38869bf66a61cf6bdb996a6ae40d5853fd43b526` and `0x9641d764fc13c8b624c04430c7356c1c7c8102e2`. These are expected to be Zodiac's MultiSendUnwrapper and safe-global's MultiSend contracts; the review script verifies both (KTD4).
  - The Ethereum module has been used 25 times since its last permission change at block 23,897,127.
  - Replaying each module's latest `execTransactionWithRole` at the latest block with `debug_traceCall` and the `prestateTracer` in diff mode (free on `eth.drpc.org`, `eth.api.pocket.network` and `arbitrum.drpc.org`) wrote storage only on the paused contract and the caller's account. The module's storage was not written on Ethereum or Arbitrum. Sonic's RPCs do not offer `debug_traceCall`; its module runs the same mastercopy code.
  - Baseline roots on 2026-11-30:
    - Ethereum: `0x91767949deb4a9bfca72ef2ec0cebfdefb8c10c4a2e818e1500b878e662deed2` at block 26,528,484.
    - Arbitrum: `0xd96e7f5a86be2bddcc5c324d648ceb272cdce2f356a3018061cd3de5938427f5` at block 528,860,012.
    - Sonic: `0xbaf1122754e96bd2b7bdc9e3289555f1791223caec4b40494bde8672f010b626` at block 83,329,364.
- `packages/core/src/evm-read.ts` `readStorage` is the precedent for a single call that fails alone rather than failing the chain.
- `docs/runbook.md`, "Change the reading method", and the method-2 log line in `docs/methodology.md` set the rule that a pin is a method change.

---

## Planning Contract

### Key Technical Decisions

- KTD1. **The fingerprint is the module's storage root from `eth_getProof`.** The daily check reads it at the reading's pinned block and compares it with the root the review recorded at the review block. Any write to the module's storage changes the root, including members, targets, scopes, allowances and owner. One call per module per chain is cheap, and all three target chains' configured RPCs answer it. It needs no event scan.
- KTD2. **Pins live in code next to the Safe singletons, in `packages/core/src/passport-principals.ts` or a small sibling module.** Each entry carries:
  - the chain, the module address and the mastercopy;
  - the reviewed storage root and the block it was read at;
  - the review date;
  - the list of targets the module may call.

  This matches how singletons are reviewed and pinned, and keeps the target list beside the root it was reviewed against.
- KTD3. **The row-level target check (R4) runs in `packages/core/src/passport-checks.ts`, not in classification.** Classification is per address and shared by every row on the chain, while the row's pool and registry are known only in the check. The Safe's classification therefore names its reviewed modules, and the single-key check looks up their targets.
- KTD4. **The review script refuses to print a pin when it finds a disqualifier:**
  - a `SetAllowance` event (allowance use writes storage, so the root would churn);
  - an `AllowTarget` with full clearance on any contract that answers `typeAndVersion()`;
  - any execution option above 0;
  - an unwrap adapter that is not Zodiac's published MultiSendUnwrapper deployment, or whose MultiSend target is not a safe-global MultiSend or MultiSendCallOnly deployment, or either of which is a proxy;
  - any scoped condition that uses the `Custom` operator, which consults an outside contract the fingerprint cannot see;
  - a target that is the Safe or the module itself;
  - an owner or avatar other than the Safe;
  - any event the script does not decode.

  Code outside the module that its decisions depend on (adapters, custom checkers) is invisible to the storage root, so the script admits only immutable, published code there. The person reviewing still reads every target. The script enforces only the checks a person might miss.
- KTD5. **Read every module the Safe enables in one page of 10.** Today the reader asks for one page of size 1. A full page reads unidentified (R3).
- KTD7. **The review script proves that role use leaves the module's storage alone, at each review.** It replays the module's most recent `execTransactionWithRole` at the review block with `debug_traceCall` (`prestateTracer`, diff mode) on a free RPC that offers it. It refuses to pin when the module's storage is written. When no such RPC exists for the chain, it accepts the result from another chain only for the same mastercopy. This turns the plan's one-time assumption into a check every future review repeats.
- KTD8. **One review block anchors both the history and the root.** The script picks a block a few minutes behind the head that Etherscan has indexed. It fetches logs with `toBlock` at that block, reads the root there and prints it as the pin's block. A permission change after that block is then outside both, so a matching root can never cover permissions nobody reviewed.
- KTD6. **The stale-root alert is raised by the job from the classification, not by core.** Core marks an unidentified Safe whose reviewed module changed. `worker/src/jobs/passport.ts` alerts once per (chain, module) a day under `passport-module-changed`, using the existing `c.alert` path.

### High-Level Technical Design

How a Safe party with modules is classified each day:

```mermaid
flowchart TB
  A[Safe recognised by pinned singleton] --> B{Enabled modules}
  B -->|none| S[Safe: threshold counts]
  B -->|10, a full page| U1[Unidentified: too many modules]
  B -->|1 to 9| C{Each module pinned for this chain?}
  C -->|no| U2[Unidentified: module not reviewed]
  C -->|yes| D{Code is clone of pinned mastercopy?}
  D -->|no| U3[Unidentified: module code differs]
  D -->|yes| E{eth_getProof storage root = pinned root?}
  E -->|read failed| U4[Unidentified: storage root did not read]
  E -->|differs| U5[Unidentified: module changed since review + alert]
  E -->|equal| R[Safe: threshold counts, reviewed modules named]
  R --> F{Row check: any row contract or party in module targets?}
  F -->|yes| U6[Row reads party-unidentified]
  F -->|no| G[Single key judged on the Safe's threshold]
```

### Assumptions

- The pinned block of a daily reading is recent enough for `eth_getProof` on the configured RPCs, as it is for `eth_getStorageAt` today. U1 verifies this at a block as old as a real daily pin, which matters most on Arbitrum's fast blocks.

### Risks

| Risk | Mitigation |
|---|---|
| Using a role changes the storage root, so the pin goes stale at once | Simulated on 2026-11-30 on Ethereum and Arbitrum: role use does not write the module. KTD7 repeats the check at every review. |
| A target list hides indirect power (a target that itself owns a pool) | R4 rejects any target that is a row contract or a row party, and the parties are those contracts' owners and administrators. The person reviewing reads each target's role, and the script shows each target's CCIP type and owner. |
| Delegatecalled or consulted code changes without touching the module | KTD4 refuses any delegatecall option, non-canonical or proxied unwrap adapters, and `Custom` conditions. |
| An RPC throttles or drops `eth_getProof` | The read fails alone (U1), the Safe reads unidentified (R2) and the rest of the chain is still read. |
| A pin is added without a method bump | The golden tests fail, and the runbook procedure requires the bump (R6). |

### Sequencing

U1 (storage-root read) and U2 (review script) are independent. U3 (classification) needs U1. U4 (row check and alert) builds on U3. U5 pins Magpie's modules with the script's output and ships method 4 with the docs.

### Deferred to Implementation

- Whether pins sit in `passport-principals.ts` or a sibling file, and their exact field names.
- The exact wording of each unidentified reason.

---

## Implementation Units

### U1. Storage-root read

**Goal:** Read a contract's storage root at the reading's pinned block, failing only that read when the RPC will not answer.

**Requirements:** R2; KTD1.

**Dependencies:** none.

**Files:**
- `packages/core/src/evm-read.ts`
- `packages/core/src/testing.ts`
- `packages/core/test/evm-read.test.ts`

**Approach:**
1. Add a storage-root read beside `readStorage` that calls `eth_getProof` with no keys at the pinned chain's block. A `ChainReadError` from its own request (retries exhausted on "limit exceeded", or refused state) becomes a failed result for that call. It is never rethrown, so one throttled method cannot fail the chain.
2. Teach `fakeEvmChain` to answer it from recorded roots.

**Patterns to follow:** `readStorage` and `readCode` in `packages/core/src/evm-read.ts`, with the difference above in error handling.

**Test scenarios:**
- A recorded `eth_getProof` answer returns the storage hash as an answered result.
- An `eth_getProof` that answers "limit exceeded" on every attempt returns a failed result, and the chain reading continues.
- An `eth_getProof` that answers method-not-found returns a failed result.
- A malformed answer (missing `storageHash`) is a failed result, not a thrown error.

**Verification:** The read works against the fake, and against the configured Ethereum, Arbitrum and Sonic RPCs at a block as old as a real daily pin.

### U2. Module review script

**Goal:** Give the person reviewing a module its current permissions and a pin entry, or the reason none can be pinned.

**Requirements:** R7; KTD4, KTD7, KTD8.

**Dependencies:** none.

**Files:**
- `scripts/passport-review-module.ts`
- `scripts/test/passport-review-module.test.ts`
- `scripts/test/fixtures/passport-review-module/magpie-ethereum.json`
- `package.json` (a `passport:review-module` script)

**Approach:**
1. Take a chain and a Safe, choose the review block (KTD8), and read the Safe's enabled modules at it.
2. Fetch each module's logs up to the review block from Etherscan v2 using `ETHERSCAN_API_KEY` from `.env`. Fail with a clear message when the key is missing or the chain is not free.
3. Replay the Roles v2 events (AssignRoles, AllowTarget, ScopeTarget, AllowFunction, ScopeFunction, RevokeFunction, RevokeTarget, SetAllowance, SetUnwrapAdapter) into current members, permissions, conditions and adapters.
4. Probe each target for `typeAndVersion()` and owner over RPC, and each adapter for its code and proxy status.
5. Run the role-use simulation (KTD7).
6. Apply the KTD4 disqualifiers. Print a report, plus a pin entry with the storage root and review block when none apply.

**Patterns to follow:** `scripts/passport-record.ts` and `scripts/passport-sample.ts` for script structure, endpoints and testability (pure functions over fetched data).

**Test scenarios:**
- Replaying Magpie's recorded Ethereum logs yields two roles, about 15 `pause()` targets, one `registerPool` target and one `0x1173f410` target. No disqualifier is found and a pin entry is printed.
- A `RevokeFunction` after an `AllowFunction` removes that permission from the result.
- A history with a `SetAllowance` event is refused with that reason.
- A permission whose execution options allow delegatecall is refused.
- An unwrap adapter that is not the published MultiSendUnwrapper, or is a proxy, is refused.
- A scoped condition using the `Custom` operator is refused.
- A log after the review block is left out of the replay.
- A simulation trace that writes the module's storage is refused.
- A target equal to the Safe address is refused.
- An undecodable event is refused and named.
- A missing `ETHERSCAN_API_KEY` stops with a message naming the variable.

**Verification:** Running it for Magpie on Ethereum, Arbitrum and Sonic prints pin entries. Running it on BSC stops with the "not covered" message.

### U3. Classify Safes with reviewed modules

**Goal:** A Safe whose enabled modules are all reviewed and unchanged counts by its threshold.

**Requirements:** R1, R2, R3, R9; KTD1, KTD2, KTD5.

**Dependencies:** U1.

**Files:**
- `packages/core/src/passport-principals.ts`
- `packages/core/test/passport-principals.test.ts`
- `packages/core/test/fixtures/passport/principals/ethereum.json`
- `packages/core/test/fixtures/passport/principals/zksync.json`
- `packages/core/test/fixtures/passport/principals/record.ts`

**Approach:**
1. Add the reviewed-module list (empty until U5) per KTD2.
2. Read one page of 10 modules instead of 1 (KTD5). Rewrite the `getModulesPaginated` probe key in the existing fixtures to the new calldata and keep their recorded answers. Do not re-record them live, so the goldens stay stable.
3. For a Safe with modules, read each module's code and storage root at the reading's pinned block, then apply R2 in the order the design flowchart shows.
4. A passing Safe's facts name its reviewed modules. A Safe that fails because a root changed carries a marker the job can alert on (KTD6).
5. In the timelock walk, a member Safe that counts through reviewed modules makes that member unidentified (R9).

**Patterns to follow:** `identifySafe` and the singleton pinning in the same file. Use the existing batched-probe style for the code reads.

**Test scenarios:**
- Covers AE1. A Safe with one pinned module whose code and root match counts its threshold, and its facts name the module.
- Covers AE2. The same Safe with a different recorded root reads unidentified with the changed-module reason and marker.
- A Safe with a pinned module whose code is not the clone of the pinned mastercopy reads unidentified.
- Covers AE4. A Safe with an unpinned module reads unidentified, as today.
- A Safe with two modules, one pinned and one not, reads unidentified.
- A Safe whose module page comes back full (10) reads unidentified; one with 9 is judged.
- A timelock whose proposer is a Safe counting through a reviewed module reads unidentified, with a reason naming the module.
- A failed storage-root read reads unidentified with a "did not read" reason, and the chain reading continues.
- A Safe with no modules is unchanged.

**Verification:** Every existing principals golden entry is unchanged while the pin list is empty.

### U4. Row-level target check and the stale-module alert

**Goal:** A reviewed module never clears a row whose own contracts it can call, and the operator learns when a pin goes stale.

**Requirements:** R4, R5; KTD3, KTD6.

**Dependencies:** U3.

**Files:**
- `packages/core/src/passport-checks.ts`
- `packages/core/test/passport-checks.test.ts`
- `worker/src/jobs/passport.ts`
- `worker/test/passport-job.test.ts`

**Approach:**
1. In the single-key check, when a party is a Safe that names reviewed modules, look up their targets. If any target is the row's pool, registry, proxy admin, hooks contract or any party address, treat that party as unidentified for this row.
2. In the job, after classification, alert `passport-module-changed` once per (chain, module) per day when a Safe carries the changed-module marker. Include the pinned root and the root read.

**Patterns to follow:** `partyFacts` and `singleKey` in `packages/core/src/passport-checks.ts`. The existing `c.alert` calls and per-day alert keys in `worker/src/jobs/passport.ts`.

**Test scenarios:**
- Covers AE3. A row whose pool is in its Safe's module targets reads "not readable (party-unidentified)".
- A second row governed by the same Safe, whose contracts are not targets, reads clear.
- A row where a party other than the Safe is in the targets reads unidentified.
- Covers AE2. A run with a changed module root sends one `passport-module-changed` alert naming chain, module and both roots.
- A second run the same day does not repeat that alert.

**Verification:** Check and job tests pass, and the golden files are unchanged while the pin list is empty.

### U5. Pin Magpie's modules, method 4 and docs

**Goal:** Magpie's 16 rows on Ethereum, Arbitrum and Sonic read real single-key results.

**Requirements:** R6, R8.

**Dependencies:** U2, U3, U4.

**Files:**
- `packages/core/src/passport-principals.ts`
- `packages/core/test/fixtures/passport/principals/golden.json`
- `packages/core/test/fixtures/passport/checks/golden.json`
- `docs/methodology.md`
- `docs/runbook.md`

**Approach:**
1. Run the review script for the three chains, read every target, and pin the three modules with the roots and target lists it prints.
2. Bump `METHOD_VERSION` to 4, update the goldens and review the diff per the runbook.
3. Methodology: extend "How a party is read" with the reviewed-module rule, and add the method-4 log line naming the three modules, their review date and BSC's exclusion.
4. Runbook: add a "Review a Safe module" procedure, and the `passport-module-changed` alert under Alerts with what to do (re-run the review; re-pin or remove; either is a method change).

**Patterns to follow:** The method-2 singleton pin and its log line. The runbook's "Change the reading method".

**Test scenarios:**
- Covers AE1. A recorded Magpie Ethereum fixture classifies the Safe as 3 of 7 with the module named.
- Covers AE5. A job test with stored method-3 "not readable" results and method-4 clear results logs "re-classified" and creates no post.

**Verification:** The golden diff changes only Magpie rows and the method number. The methodology and runbook describe the rule, the procedure and the alert.

---

## Verification Contract

- `pnpm typecheck` and `pnpm test` from the repo root pass.
- The golden diff for method 4 touches only Magpie's Ethereum, Arbitrum and Sonic rows and the method number.
- The review script's output for Ethereum, Arbitrum and Sonic, including each role-use simulation, is recorded in the PR before U5 lands.
- After deploy, the first daily reading shows the 16 Magpie rows no longer `party-unidentified` (`passport_units` single-key reasons), BSC's 4 unchanged, no `passport-module-changed` alert, and no post record for those rows.

## Definition of Done

- Every unit's verification holds, and AE1–AE5 and R9 are covered by passing tests.
- Method 4 is logged in `docs/methodology.md`, and the runbook has the review procedure and the alert.
- The Solana dry run is undisturbed: no change to Solana code paths or `PASSPORT_SOLANA`.
- No abandoned-attempt code, one-off probe scripts or unused fixtures remain in the diff.
