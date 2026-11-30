# CCIP token pools on Solana mainnet: a read-only reader (research notes)

Researched 2026-11-29. Live reads at slots ~475,574,300–475,576,300 via `https://api.mainnet-beta.solana.com`.

Sources (local clones, shallow):
- `[ccs]` = smartcontractkit/chainlink-ccip-solana @ `e9329c33` (2026-11-27). This is the **CCIP v2.0 Solana code now deployed on mainnet**. Its programs serve both v1.6 and v2 lanes (docs/contracts.md:1-30).
- `[cc]` = smartcontractkit/chainlink-ccip @ `fafa17ca` (2026-11-27), `chains/solana/contracts/programs/*`. This is the v1.6 code. Its TokenAdminRegistry layout is **older than mainnet** (v2 vs v4, see §2).
- Scratch decoders: scratch Python decoders (not kept in the repo). The scripts are pure Python with no SDK: base58, sha256 PDA derivation with an ed25519 on-curve check, and Borsh readers. Their decoded outputs were scratch files too.

All paths below are relative to `contracts/programs/` in `[ccs]` or `chains/solana/contracts/programs/` in `[cc]`.

---

## 1. Program IDs (mainnet, verified live)

| Program | ID | Evidence |
|---|---|---|
| CCIP Router (also OnRamp; owns TokenAdminRegistry PDAs) | `Ccip842gzYHhvdDkSyi2YVCoAWPbYJoApMFzSxQroE9C` | `[ccs] ccip-common/src/lib.rs` `declare_id!` (~line 133: "Duplicates the router ID"). docs.chain.link/ccip/directory/mainnet/chain/solana-mainnet ("Router Ccip84...oE9C"). Live: executable, BPF upgradeable. |
| Shared BurnMint pool program | `41FGToCmdaWa1dgZLKFAjvmx6e6AjVTX7SVRibvsMGVB` | CCIP directory lists it as "Self-service pool programs, BurnMint: 41FGTo...MGVB". `[ccs] Anchor.toml` also lists it. Live: 25 of 57 tokens use it. |
| Shared LockRelease pool program | `8eqh8wppT9c5rw4ERqNCffvU6cNFJWff9WmkcYtmGiqC` | Same directory entry ("LockRelease: 8eqh8w...GiqC"). Live: 8 of 57 tokens. |
| CCTP pool (USDC) | `CCiTPESGEevd7TBU8EGBKrcxuRq7jx3YtW6tPidnscaZ` | `[ccs] Anchor.toml`. Live: the USDC registry entry points here. |
| Lombard pool (LBTC) | `Lomb8TTCwJKEhZrJ1J8UbsCRjNSf7NNQUEr4qo3dkSk` | `[ccs] Anchor.toml`. Live: LBTC. |
| RMN Remote | `RmnXLft1mSEwDgMKu2okYuHkiazxntFFcZFrrcXxYg7` | Live: `rmn_remote` field of every pool State. |
| MCM (ManyChainMultiSig) | `5vNJx78mz7KVMjhuipyr9jKBKcMrKYGdjGkgE4LUmjKk` | `[cc] Anchor.toml`. Live: executable, 9 `MultisigConfig` accounts. |
| Timelock | `DoajfR5tK24xVw51fWcawUZWhAXD8yrBJVacc13neVQA` | `[cc] Anchor.toml`. Live: 3 `Config` accounts. Recent transactions touching `GoFoFfED…` invoke it. |
| Access controller (timelock roles) | `6KsN58MTnRQ8FfPaXHiFPPFGDRioikj9CdPvPxZJdCjb` | `[cc] Anchor.toml`. Live: owner of the role access-list accounts. |
| Squads v4 | `SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf` | Squads-Protocol/v4 `programs/squads_multisig_program/src/lib.rs` `declare_id!`. Live: invoked by issuer vaults. |

**Shared vs self-deployed pool programs.** Solana uses one pool *program* for many per-mint pools ("a single token pool program manages many token-specific pools", `[ccs] ../docs/contracts.md`, "The Programs and How They Fit Together"). An issuer can either:
- use a shared program, initialized "self-serve": the PoolConfig has `self_served_allowed=true` (live on both 41FG and 8eqh), and the mint authority initializes its pool (`[ccs] burnmint-token-pool/src/instructions/token_pool_management/initialize.rs:42-50`); or
- deploy its own copy of the program.

Live census, 57 Solana tokens from `api.ccip.chain.link/v2/tokens?chainSelector=124615329519749607`:
- 25 use 41FG, 8 use 8eqh, 1 uses CCTP, 1 uses Lombard.
- 22 use their own program IDs (e.g. OHM `EKyBTY…`, MEW `6tYmkm…`, PEPE `Br4t49…`, Solv tokens `ECvqYd…` shared by 3 mints).
- 20 of those 22 custom programs still have the Chainlink timelock signer `GoFoFfED…` as upgrade authority. Only MNT (`3bcdEi…`, Squads vault `BjD6iT…`) and Lombard (Squads vault `HzCyQq…`) are issuer-upgradeable.
- All decode with the same `State` and `ChainConfig` layout as the shared programs, so they are forks of burnmint/lockrelease.

## 2. TokenAdminRegistry (TAR)

- **PDA:** `["token_admin_registry", mint]` under the Router (`[ccs] ccip-common/src/seed.rs:43,49`; `[cc] ccip-router/src/token_context.rs:24`). It exists for all 57 tokens.
- **Anchor discriminator:** `sha256("account:TokenAdminRegistry")[:8]` = `465ccfc84c113972`.
- **Layout:** `[ccs] ccip-common/src/lib.rs:278-311`, with `LATEST_VERSION = 4` at `:314`. Offsets include the 8-byte discriminator.

| off | field | type |
|---|---|---|
| 8 | version | u8 (live: 2 or 4) |
| 9 | administrator | Pubkey |
| 41 | pending_administrator | Pubkey (zero = none) |
| 73 | lookup_table | Pubkey (ALT) |
| 105 | writable_indexes | [u128;2] LE bitmap. Bit order: index 0 is the MSB of word 0 (`[cc] ccip-common/src/v1.rs:317-332`) |
| 137 | mint | Pubkey |
| 169 | account_resolution_enabled (`supports_auto_derivation` in 1.6) | bool |
| 170 | bump | u8 (v3+ only) |
| 171 | interface_version | u8: 1 = v1.6 pool, 2 = v2.0 pool (v3+ only) |
| 172 | skip_lookup_table_additional_entries | bool (v4+ only) |

Account size is 170 bytes for v2 and 173 bytes for v4. **Decode by length.** `[cc]`'s struct stops at offset 169 and is stale for mainnet. There is also a 137-byte V1 layout without the bool (`[cc] ccip-common/src/v1.rs:276-289`). Live examples:
- USDC: v4, interface 2, resolution true.
- LBTC: v4, interface 2.
- PRIME, wYLDS, syrupUSDC: v4, interface 1.
- The other 52 tokens: v2 (170 bytes).

**Finding the pool program and pool config.** The TAR does not store the pool program. Read the ALT named by `lookup_table`. The ALT is owned by `AddressLookupTab1e1111111111111111111111111`. Its layout is a 56-byte header (u32 type, u64 deactivation_slot, u64 last_extended_slot, u8 start_index, Option<Pubkey> authority as 1+32 bytes, 2 pad), then 32-byte addresses. The mandatory entries are, in order (`[ccs] ccip-common/src/v1.rs:250-262`; `[cc] v1.rs:172-183`):

`[0] ALT itself, [1] TAR, [2] pool_program, [3] pool_config (State PDA), [4] pool_token_account, [5] pool_signer, [6] token_program, [7] mint, [8] fee_token_config, [9] router pool signer (["external_token_pools_signer", pool_program] under the Router)`, then optional extras.

`lookup_table == 0` means no pool is set. Every one of the 57 had an ALT. For every token, the `[3]` entry equalled the derived `["ccip_tokenpool_config", mint]` PDA under `[2]` (`states.json`: `state_matches_lut3=true`).

**ALT authority.** If set, the ALT authority can extend the table. 3 of the ALTs were frozen (authority None). Most were authored by `Hhg2VPSC…`, an on-curve wallet that is also rate-limit admin on many pools.

## 3. Pool State (per mint)

- **PDA:** `["ccip_tokenpool_config", mint]` under the pool program (`[ccs] base-token-pool/src/constants.rs:7`). Account `State { version: u8, config: BaseConfig }` (`[ccs] burnmint-token-pool/src/state.rs:42-45`; lockrelease identical at `lockrelease-token-pool/src/state.rs:42`).
- **Discriminator:** `sha256("account:State")[:8]` = `d8926b5e684bb6b1`.
- **BaseConfig:** `[ccs] base-token-pool/src/state.rs:16-48`, unchanged from `[cc] base-token-pool/src/common.rs:36-62`.

| off | field | type |
|---|---|---|
| 8 | version | u8 (live: 1) |
| 9 | token_program | Pubkey |
| 41 | mint | Pubkey |
| 73 | decimals | u8 |
| 74 | pool_signer | Pubkey (PDA `["ccip_tokenpool_signer", mint]`) |
| 106 | pool_token_account | Pubkey (ATA of pool_signer) |
| 138 | owner | Pubkey |
| 170 | proposed_owner | Pubkey |
| 202 | rate_limit_admin | Pubkey |
| 234 | router_onramp_authority | Pubkey |
| 266 | router | Pubkey |
| 298 | rebalancer | Pubkey (lock/release only) |
| 330 | can_accept_liquidity | bool |
| 331 | list_enabled | bool |
| 332 | allow_list | Vec<Pubkey>: u32 LE length, then 32·n bytes |
| 336+32n | rmn_remote | Pubkey |

Size is 368 bytes when the allow_list is empty. CCTP and Lombard append pool-specific fields after BaseConfig: CCTP adds `funding` (440 bytes total), Lombard adds `bridge` and `Option<alt>` (433 bytes) (`[ccs] cctp-token-pool/src/pool/state.rs:17-21`, `lombard-token-pool/src/state.rs:16-21`). The BaseConfig prefix decodes the same way for both.

**Global per-program PoolConfig.** PDA `["config"]`, discriminator `1a6c0e7b74e6812b`, layout `{version u8, self_served_allowed bool, router, rmn_remote}` (`[ccs] burnmint-token-pool/src/state.rs:26-35`). Live on both 41FG and 8eqh: `self_served_allowed=true`, router `Ccip842…`.

## 4. Per-remote-chain config

- **PDA:** `["ccip_tokenpool_chainconfig", u64_le(remote_selector), mint]` under the pool program (`[ccs] base-token-pool/src/constants.rs:4`; `burnmint-token-pool/src/instructions/observe.rs:83`).
- **Account:** `ChainConfig { base: BaseChain }` (`[ccs] burnmint-token-pool/src/state.rs:53-55`). Discriminator `sha256("account:ChainConfig")[:8]` = `0db1e98dd41d9438`.

Borsh, sequential (`[ccs] base-token-pool/src/state.rs:184-290`; rate limiter at `rate_limiter.rs:8-20`):

```
disc[8]
RemoteConfig:
  pool_addresses: u32 n, then n × RemoteAddress     // RemoteAddress = { address: u32 len + len bytes }
  token_address:  RemoteAddress                      // EVM: 32-byte left-padded; pools: 20 raw bytes
  decimals: u8                                       // remote token decimals
inbound_rate_limit:  { tokens u64, last_updated u64 (unix s), enabled bool, capacity u64, rate u64 }  // 33 B
outbound_rate_limit: { same }
```

- Field order in the bucket is `tokens, last_updated, cfg{enabled, capacity, rate}`. This differs from EVM's struct order.
- Amounts are in **local** (Solana mint) decimals.
- The account is over-allocated: `RemoteAddress` is `max_len(64)`, so for example 139 bytes are used out of 171 allocated. **Ignore trailing bytes.**
- **CCTP and Lombard ChainConfig** prepend a `version: u8` before `base` and append pool-specific data (`[ccs] cctp-token-pool/src/pool/state.rs:45-49`, `lombard-token-pool/src/state.rs:58-62`). A reader must branch on the pool program.

**v2.0 additions** (optional PDAs; missing means v1.6 behaviour):
- `ChainConfigV2`. PDA `["ccip_tokenpool_chainconfig_2_0", u64_le(sel), mint]`, discriminator `sha256("account:ChainConfigV2")`. Layout: `{bump u8, version u8, remote_chain_selector u64, mint, FinalityConfig{flags u16, block_depth u16}, TokenTransferFeeConfig{dest_gas u32, dest_bytes u32, finality_fee_cents u32, fast_finality_fee_cents u32, bps u16, fast_bps u16, is_enabled bool}, CCVConfig{threshold_amount u64, outbound_ccvs Vec<Pubkey>, threshold_outbound_ccvs, inbound_ccvs, threshold_inbound_ccvs}}` (`[ccs] burnmint-token-pool/src/state.rs:74-87`, `base-token-pool/src/state.rs:345-383`).
  - Lombard swaps the first two fields to `{version, bump}` (`lombard-token-pool/src/state.rs:115-123`).
  - Live examples: USDC→polygon has `outbound_ccvs=inbound_ccvs=[CCiTPE…]`; LBTC→ethereum exists with empty CCV lists. None of the shared-program tokens checked had one.
- `ChainConfigOverride` (FTF rate limits). PDA `["chainconfig_override", u64_le(sel), mint, "ftf"]` (`[ccs] burnmint-token-pool/src/state.rs:57-68`; `ccip-common/src/state.rs:60-70`). Layout: `{bump, version, remote_chain_selector u64, mint, inbound bucket, outbound bucket, override_type u8}`. None found live.

## 5. Enumerating a mint's remote chains

There is no list of remote chains on State. The v1 ChainConfig also stores neither the selector nor the mint (they exist only in the seeds), so a `getProgramAccounts` scan cannot map accounts back to chains. Method:
1. Take every CCIP selector (`api.ccip.chain.link/v2/chains?environment=mainnet` returns 91 non-Solana selectors).
2. Derive 91 PDAs.
3. Make one `getMultipleAccounts` call (≤100 keys). Non-null results are the configured remotes.

This was verified for LINK, reUSD, PRIME, USDC, LBTC and syrupUSDC: the on-chain set exactly equals the API's `remoteChains`. A deleted chain closes its account (`delete_chain_config`). ChainConfigV2 does store selector and mint, so it could be filtered with `getProgramAccounts`, but it is optional.

## 6. Who can change what

From `[ccs] burnmint-token-pool/src/instructions/**`; lockrelease mirrors it.

| Action | Signer required |
|---|---|
| transfer_ownership, set rate-limit admin, allow-list, init/edit/append/delete chain config, CCV config, FTF override init, fee withdrawal | `state.config.owner` (`ownership.rs:18`, `admin_update.rs:63`, `allowlist.rs:22,41`, `ccv_config.rs:29,80`, `init_chain_config_override.rs:25`, `fee_withdrawal.rs:54`) |
| accept_ownership | `proposed_owner` |
| set_chain_rate_limit, FTF override rate limit | `owner` **or** `rate_limit_admin` (`edit_chain_remote_config.rs:70`, `set_chain_config_override_rate_limit.rs:26`) |
| set_router, set_rmn (AdminUpdateTokenPool) | program upgrade authority **and** `state.owner == upgrade authority` (`admin_update.rs:31-38`) |
| initialize a pool | upgrade authority, or the mint authority (or a mint-multisig signer) when `self_served_allowed` (`initialize.rs:42-50,89`) |
| transfer_mint_authority_to_multisig | upgrade authority (`[cc] burnmint-token-pool/src/context.rs:142-145`) |
| upgrade the program code itself | `ProgramData.upgrade_authority`. On shared programs this is total power over every pool on that program. |
| TAR admin | Router: `ccip_admin_propose_administrator` (Router `Config.owner`), `owner_propose_administrator` (mint authority), `multisig_owner_propose_administrator`, `transfer_admin_role…` / `accept_admin_role…`, `set_pool` (TAR administrator) (`[ccs] ccip-router/src/lib.rs:457-640`) |

**Reading the upgrade authority.**
1. Program account data: `u32=2 | programdata Pubkey`. ProgramData is `PDA([program_id], BPFLoaderUpgradeab1e11111111111111111111111)`.
2. ProgramData: `u32=3 | u64 slot | u8 has_authority | Pubkey`.

Live results:
- Router, 41FG, 8eqh and CCTP all have upgrade authority `GoFoFfED…` (the Chainlink timelock signer, §7).
- The Router `Config` (PDA `["config"]`; layout `[ccs] ccip-router/src/state.rs:12-24`: version, code_version, svm selector, owner…) has owner `GoFoFfED…`.

**Mint and freeze authority (SPL Mint).** Layout: `COption<Pubkey>` as u32 tag + 32 bytes, `supply u64`, `decimals u8`, `init u8`, then freeze `COption<Pubkey>`. These are relevant:
- Burn-mint pools need mint authority to be either `pool_signer` (LINK: mint authority = pool_signer `BCk1Gx…`) or an SPL Token multisig containing the pool signer.
- SPL multisig is a 355-byte account: `m u8, n u8, is_initialized u8, signers [Pubkey;11]`. The program enforces m ≤ pool-signer count ≤ n−m (`[ccs] …/transfer_mint_authority.rs:89-120`; `[cc] burnmint-token-pool/src/lib.rs:660-690`). So the *other* signers can always reach m on their own. **The issuer keeps independent mint power.**
- Live: reUSD, VIRTUAL, W0G and TRUF have mint authority = SPL multisig 1-of-2 [pool_signer, issuer key].
- The freeze authority is usually the issuer's admin (e.g. reUSD `8trS7J…`; LINK `GoFoFfED…`).

**CCIP 2.0 differences.**
- TAR v4 fields.
- Pools opt in per lane via ChainConfigV2 (CCVs, fees, finality) and FTF overrides.
- A new OffRamp program ID `off43sBHBsmWTU6VbfwKYCNwyJ4rSDhunYvz3QL7bF9`; the v1.6 offramp stays live.
- A new Committee Verifier `CV2s8jsYhx9th8pyZ4pN7apLELAB42e5j4XqWhqTdWCm` per `[ccs] Anchor.toml`; its mainnet ID was not verified.
- Sources: `[ccs] ../docs/contracts.md` tables "v1.6 vs v2" and "Program / Upgrade strategy".
- State and ChainConfig layouts are unchanged.

## 7. Multisig and owner classification

**Wallet vs PDA.** Decompress the 32 bytes as an ed25519 point:
- on-curve: a keypair wallet;
- off-curve: a PDA (`on_curve()` in `scripts/sol.py`).

`getAccountInfo` alone does not settle it. Squads vaults and timelock signers are off-curve **and** system-owned with 0 data (often funded with SOL). A Squads `Multisig` account is owned by SQDS4. An owner key that does not exist on chain (e.g. `76QpxA…`, `297u7U…`) is a valid on-curve wallet that holds no SOL.

**Chainlink MCMS / timelock.**
- `GoFoFfEDgALWRTw5dSY3VZQSwbFpvBEhDv1sFAWzYpbf` = `PDA(["timelock_signer", timelock_id], Doajf…)`, with timelock_id `BG7wilBWT4mc6p9yFnmfcu3yX7r9dazl`. This derivation was verified.
- Timelock `Config` (zero-copy; PDA `["timelock_config", id]`; `[cc] timelock/src/state/config.rs:19-35`). Layout: `disc, timelock_id[32], owner, proposed_owner, proposer_ac, executor_ac, canceller_ac, bypasser_ac, min_delay u64`.
  - Live: `9PAyyn…`, `min_delay=10800 s (3 h)`, owner = itself.
- Each role is an access-controller account (`[cc] access-controller/src/lib.rs:22-39`). Layout: `disc, owner, proposed_owner, xs[64] Pubkey, len u64`.
  - Proposer = `[BYvKjv…]`. Bypasser = `[4znqm4…]`. The bypasser skips the delay.
- MCM `MultisigConfig` (Borsh; PDA `["multisig_config", multisig_id]`; signer PDA `["multisig_signer", id]`; `[cc] mcm/src/state/config.rs:26-40`, `mcm/src/constant.rs:3-17`). Layout: `disc, chain_id u64, multisig_id[32], owner, proposed_owner, group_quorums[32]u8, group_parents[32]u8, signers Vec<{evm_addr[20], index u8, group u8}>`.
  - The quorum is hierarchical: root = group 0, and a group passes when ≥ `group_quorums[g]` of its children (signers and subgroups) pass. Report "root quorum + group tree" rather than a single m-of-n.
  - Live: proposer MCM `BYvKjv…` has root quorum 2 over 3 groups of {17, 17, 7} signers, each 2-of-n (41 signers). Bypasser MCM `4znqm4…` has root quorum 3 (68 signers).
- `getProgramAccounts` with a discriminator memcmp worked on the public RPC for both Doajf and 5vNJx.

**Squads v4.** Program `SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf`.
- Vault = `PDA(["multisig", multisig_pda, "vault", u8 index], SQDS4)`.
- `Multisig` layout (Squads-Protocol/v4 `programs/squads_multisig_program/src/state/multisig.rs:12-41`): `disc, create_key, config_authority, threshold u16, time_lock u32, transaction_index u64, stale_transaction_index u64, rent_collector Option<Pubkey> (1 or 33 B), bump u8, members Vec<{key, permissions mask u8}>`. Permission bits: 1 = initiate, 2 = vote, 4 = execute. Count voters for the n in m-of-n.
- **A vault does not point back to its multisig.** Find the multisig once from a transaction (`getSignaturesForAddress(vault)`, then `getTransaction`, then find an SQDS4-owned `Multisig` account and confirm the vault derivation), then cache it (`scripts/squads.py`). Live results:
  - `HYPHo7…` (PRIME/wYLDS admin) is multisig `G5DMew…`, 4-of-8 (7 voters), time_lock 0.
  - `8trS7J…` (reUSD) is `5CSq8v…`, 3-of-5.
  - `HzCyQq…` (Lombard upgrade authority) is `Gr4vUG…`, 3-of-5.
- Squads v3 (`SMPLecH534NA9acpos4G6x7uf3LWbCAwZQE9e8ZekMu`) was not seen among these owners. Its layout was not researched.

**SPL Token multisig.** See §6. `m` and `n` are bytes 0 and 1 of a 355-byte account owned by the Token or Token-2022 program.

## 8. Pinned-slot reads and snapshots

- `getAccountInfo` and `getMultipleAccounts` accept `commitment`, `minContextSlot` and `dataSlice`, and return `result.context.slot` (solana-com `apps/docs/content/docs/en/rpc/http/getmultipleaccounts.mdx:152,171`).
  - Live: `minContextSlot: 999999999` returns error `-32016 "Minimum context slot has not been reached"` with `data.contextSlot`.
  - A valid one returns `context:{apiVersion:"4.4.2", slot:…}`.
- **There is no historical state.** `minContextSlot` is a lower bound only, and RPC serves only the current bank at the chosen commitment. To pin, record the `context.slot` you got.
- A **consistent snapshot** comes from one `getMultipleAccounts` call (≤100 keys), which is served from a single bank and slot. The doc says "max 100".
- Reads needed per token:
  1. Call 1: TARs for ≤100 mints.
  2. Call 2: their ALTs.
  3. Call 3: States, mints and program/ProgramData accounts.
  4. Call 4: chain-config PDAs.

  These calls happen at different slots. Either accept cross-call skew and re-check `context.slot`, or batch the per-token accounts into one call once the ALT is known. The ALT and program IDs are effectively static.

## 9. Free keyless mainnet RPCs (tested 2026-11-29 from a residential IP, **not** from a Worker)

| Endpoint | getMultipleAccounts | getProgramAccounts | Notes |
|---|---|---|---|
| `https://api.mainnet-beta.solana.com` and `https://api.mainnet.solana.com` | OK | OK with filters (Doajf, 5vNJx) | Documented limits: 100 req/10 s per IP, 40 req/10 s per method, 40 concurrent connections, 40 connections/10 s, 100 MB/30 s. "Not intended for production… high-traffic websites may be blocked", 403 = IP blocked, 429 = use Retry-After (solana-com `apps/docs/content/docs/en/references/clusters.mdx`, Mainnet section). Live response headers: `x-ratelimit-tier: free`, `x-ratelimit-method-limit: 150`, `x-ratelimit-rps-limit: 250`, `conn-limit 40`. |
| `https://solana-rpc.publicnode.com` | OK | **refused**: "Indexed requests require a personal token" | Usable for account reads. |
| `https://solana-mainnet.gateway.tatum.io` | OK | refused ("available for paid plans") | Keyless worked. |
| `https://solana.drpc.org` | refused: "chain is not available on free plan" | | |
| `https://rpc.ankr.com/solana` | 403 (now needs a key) | | |
| `solana.api.onfinality.io/public` | 429 | | |
| `mainnet.helius-rpc.com` | 401 without a key | | |

Not verified: whether api.mainnet-beta or publicnode block Cloudflare egress IPs. Test from a deployed Worker before relying on either. The design needs no `getProgramAccounts` (§5), so publicnode works as a fallback.

## 10. Live decodes (proof of layouts)

**LINK** `LinkhB3afbBKb2EQQu7s7umdZceV3wcvAUJhQAfQ23L` (shared BurnMint), slot ≈475,574,816–864:
- TAR `Gm3EKBKnMy3B66haWpx9NfiKxUo9eb2vhTJ23XeMQV1V` (170 bytes): version 2, administrator `GoFoFfED…` (timelock), pending none, lookup_table `4gwSFoTvyVZdXtGUm7ktyJDzpgo49nNtZ3vojR6vEe53`, writable_indexes `[0x19000000…, 0]` (indexes 3, 4, 7 = State, pool ATA, mint), account_resolution false.
- ALT[2..3]: pool program `41FGTo…`, State `Gu68eAsbqHG8Jx6yLPWu3JDZEdCUzTFnrTCeRQKEy1br`.
- State (368 bytes): version 1, decimals 9, pool_signer `BCk1GxBKRdoPX3hGXfKxbe6cLENAikuMts9eLxsM7A9S`, owner `GoFoFfED…`, proposed none, rate_limit_admin `GoFoFfED…`, router `Ccip842…`, list_enabled false, allow_list [], rmn `RmnXLf…`.
- Mint: mint authority = pool_signer, freeze = `GoFoFfED…`.
- ChainConfig ethereum-mainnet (`5009297550715157269`), PDA `AyQv5M6bLzThx4oCM2tTahGJGzcACAKj2ZDN8ZBXMHsR`:
  - pools `[0x1b7492c3bd23a4adb448710e4275ff14a5288932]`, token `0x514910771af9ca656af840dff83e8264ecf986ca` (32-byte padded), remote decimals 18;
  - inbound: enabled, capacity 50,000,000,000,000 (50,000 LINK @ 9 dp), rate 13,880,000,000/s (13.88 LINK/s), tokens 49,520,000,000,000, last_updated 1795955990;
  - outbound: same cfg, tokens 49,502,000,000,000.
- Remotes: ethereum, base and sonic (matches the API).

**reUSD** `2uxaYT1fVrp6Fg2BrxQcyKSW91hefM6dG9krpbeDiirT` (shared BurnMint, issuer-owned):
- TAR `FwynJi2mPBvaSyhYw7jMCVGTjnyHRFRx2kQXXpW6Mwns`: administrator `8trS7JTX…` (Squads v4 vault of multisig `5CSq8v…`, 3-of-5), ALT `3hP5XP…`.
- State `GGinmYvCagQUfXdYAvBD2G3G24jecgeyWYpiK7oBwrM2`: owner = rate_limit_admin = `8trS7J…`, pool_signer `HgkgFR…`.
- Mint: mint authority = SPL multisig `ALGjEE…` m=1 n=2 [pool_signer, `EsX25T…`]; freeze `8trS7J…`.
- ChainConfig ethereum-mainnet `3yW7fc…`: pool `0xf00b3b06690bc7e2bc6a9ccae55d17b7cd818465`, token `0x5086bf358635b81d8c47c66d1c8b9e567db70c72`, decimals 18; inbound enabled cap 1.1e15 rate 305,555,555,555; outbound enabled cap 1.0e15 rate 277,777,777,777.
- Remotes: 9 chains, matching the API.

PRIME (shared LockRelease, Squads 4-of-8 owner) and USDC / LBTC (CCTP and Lombard, versioned ChainConfig, plus ChainConfigV2 with CCVs) also decoded. See `chaincfgs_*.json`.
