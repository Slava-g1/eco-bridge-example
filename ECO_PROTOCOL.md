# Eco Protocol — Agent & Developer Reference

> Cross-chain intent protocol for stablecoin bridging across EVM and Solana.
> This document is optimized for AI agents and developers integrating Eco Routes.

---

## Protocol Overview

Eco Routes is an intent-based bridge. Users publish an **intent** (what tokens to move, where, and what reward to pay), solvers **fulfill** it on the destination chain, then **prove** fulfillment back to the source chain to claim the reward.

```
Source Chain                           Destination Chain
┌──────────────┐                      ┌──────────────┐
│ 1. Quote API │                      │              │
│ 2. Fund      │──── intent ────────▶ │ 3. Fulfill   │
│    (escrow)  │                      │    (solver)  │
│ 5. Withdraw  │◀── proof ───────────│ 4. Prove     │
│    (solver)  │                      │              │
└──────────────┘                      └──────────────┘
```

---

## Contract Addresses

### EVM — Portal (IntentSource)

All EVM chains use `0x2020ae689ED3e017450280CEA110d0ef6E640Da4` except:
- **World Chain:** `0xeA5a5D21c9A4C7AEa216f63e0A6f9550092675aB`

Portal address is also returned in every quote response at `data.contracts.sourcePortal`.

### Solana (SVM)

| Contract       | Address                                        |
|----------------|------------------------------------------------|
| Portal Program | `Ecoo5HDM2XCBy7QzkhDGrAmnRcWw7emU6xGr7CcCmooo` |
| HyperProver    | `EcooFDTfKVVo5qZcpNoDngMmVXqrG6FQT1D5LDjZEGeR` |

---

## Supported Chains & IDs

| Chain      | Chain ID       | USDC Address                                        |
|------------|----------------|-----------------------------------------------------|
| Ethereum   | `1`            | `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48`       |
| Optimism   | `10`           | `0x0b2c639c533813f4aa9d7837caf62653d097ff85`       |
| Base       | `8453`         | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`       |
| Arbitrum   | `42161`        | `0xaf88d065e77c8cc2239327c5edb3a432268e5831`       |
| Polygon    | `137`          | `0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359`       |
| Solana     | `1399811149`   | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`    |
| HyperEVM   | `999`          | —                                                   |
| Unichain   | `130`          | —                                                   |
| World Chain| `480`          | —                                                   |
| Sonic      | `146`          | —                                                   |
| Ink        | `57073`        | —                                                   |
| Celo       | `42220`        | —                                                   |

Supported tokens also include USDT, WETH, and chain-specific stablecoins. See [chain support docs](https://docs.eco.com/getting-started/routes/chain-support).

---

## API Reference

### Quote

```
POST https://quotes.eco.com/api/v3/quotes/single
Content-Type: application/json
```

**Request:**
```json
{
  "dAppID": "your-app-id",
  "quoteRequest": {
    "sourceChainID": 1399811149,
    "destinationChainID": 8453,
    "sourceToken": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    "destinationToken": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    "sourceAmount": "5000000",
    "funder": "<source_wallet_address>",
    "recipient": "<destination_wallet_address>"
  }
}
```

- `sourceAmount`: smallest units (USDC = 6 decimals, so `"5000000"` = $5)
- `funder`: Solana base58 address or EVM 0x address (matches source chain)
- `recipient`: address on destination chain

**Response:**
```json
{
  "data": {
    "contracts": {
      "sourcePortal": "Ecoo5HDM2XCBy7QzkhDGrAmnRcWw7emU6xGr7CcCmooo",
      "prover": "EcooFDTfKVVo5qZcpNoDngMmVXqrG6FQT1D5LDjZEGeR",
      "destinationPortal": "0x399Dbd5DF04f83103F77A58cBa2B7c4d3cdede97"
    },
    "quoteResponse": {
      "intentExecutionType": "SELF_PUBLISH",
      "sourceAmount": "5000000",
      "destinationAmount": "4987000",
      "deadline": 1775758690,
      "estimatedFulfillTimeSec": 15,
      "encodedRoute": "0x...",
      "fees": [{"name": "Eco Protocol Fee", "amount": "13000"}]
    }
  }
}
```

**Key fields:**
- `intentExecutionType`: `SELF_PUBLISH` (client publishes on-chain) or `GASLESS` (solver handles)
- `encodedRoute`: pass verbatim to `publishAndFund` (EVM) or use for hash computation (Solana)
- `contracts.sourcePortal`: always use this address, never hardcode

### Intent Status

```
POST https://quotes.eco.com/api/v3/intents/intentStatus
Content-Type: application/json

{ "intentCreatedHash": "<source_chain_tx_hash>" }
```

**`subStatus` values:** `WaitingToFulfill` → `Fulfilled` | `Refunded` | `WaitingForRefund`

### Error Codes

| Code   | Name                       | Action                              |
|--------|----------------------------|-------------------------------------|
| `1024` | FetchQuotesFailed          | No liquidity — try smaller amount   |
| `1017` | NoMatchingSolversForRoute  | Route not supported                 |
| `429`  | Rate limited               | Back off and retry                  |
| `5xx`  | Server error               | Retry after short delay             |

---

## Integration: EVM Source Chain

**Flow:** Quote → Approve → `publishAndFund` → Poll status

```typescript
import { ethers } from "ethers";

// 1. Get quote (see API Reference above)
const quote = await getQuote(/* ... */);
const { sourcePortal } = quote.data.contracts;
const { encodedRoute } = quote.data.quoteResponse;

// 2. Approve USDC to Portal
const usdc = new ethers.Contract(USDC_ADDRESS, ERC20_ABI, signer);
await usdc.approve(sourcePortal, ethers.MaxUint256);

// 3. Publish and fund
const portal = new ethers.Contract(sourcePortal, PORTAL_ABI, signer);
const tx = await portal.publishAndFund(intent, false);

// 4. Poll status with tx.hash
```

The Portal ABI and SDK are available via:
```bash
npm install @eco-foundation/routes-sdk @eco-foundation/routes-ts
```

---

## Integration: Solana Source Chain

**Flow:** Quote → Compute hashes → `fund` instruction → Poll status

Solana uses the Anchor framework. The `fund` instruction escrows tokens into a vault PDA and emits `IntentFunded`.

### Hash Computation

When source is Solana, hashing uses mixed encoding:

```
routeHash  = keccak256(encodedRoute)           // ABI-encoded (destination is EVM)
rewardHash = keccak256(borshEncode(reward))     // Borsh-encoded (source is Solana)
intentHash = keccak256(encodePacked(uint64(destinationChainId), routeHash, rewardHash))
```

### Vault PDA

```typescript
const [vaultPda] = PublicKey.findProgramAddressSync(
  [Buffer.from("vault"), hexToBuffer(intentHash)],
  PORTAL_PROGRAM_ID  // Ecoo5HDM2XCBy7QzkhDGrAmnRcWw7emU6xGr7CcCmooo
);
```

### Fund Instruction

```typescript
const tx = await program.methods
  .fund({
    destination: new BN(8453),                    // Base chain ID
    routeHash: { 0: hexToArray(routeHash) },      // Bytes32 wrapper
    reward: {
      deadline: new BN(quote.deadline),
      creator: walletPublicKey,
      prover: new PublicKey(quote.contracts.prover),
      nativeAmount: new BN(0),
      tokens: [{ token: USDC_MINT, amount: new BN(sourceAmount) }],
    },
    allowPartial: false,
  })
  .accounts({
    vault: vaultPda,
    payer: walletPublicKey,
    funder: walletPublicKey,
  })
  .remainingAccounts([
    { pubkey: funderATA,  isWritable: true,  isSigner: false },  // funder token account
    { pubkey: vaultATA,   isWritable: true,  isSigner: false },  // vault token account (allowOwnerOffCurve)
    { pubkey: USDC_MINT,  isWritable: false, isSigner: false },  // token mint
  ])
  .rpc();
```

### Complete Example

See [github.com/Slava-g1/eco-bridge-example](https://github.com/Slava-g1/eco-bridge-example) — standalone TypeScript script with full Anchor IDL, quote integration, fund transaction, and status polling.

---

## Anchor IDL

The Portal program IDL is not published on-chain. Obtain it by:

1. **From source:** `cd eco-routes-svm && anchor build` → `target/idl/portal.json`
2. **From the example repo:** embedded in `solana-to-base-bridge.ts`

### Portal Instructions

| Instruction | Discriminator                          | Purpose                                    |
|-------------|----------------------------------------|--------------------------------------------|
| `publish`   | `[129, 177, 182, 160, 184, 224, 219, 5]` | Emit intent event (no state change)     |
| `fund`      | `[218, 188, 111, 221, 152, 113, 174, 7]` | Escrow reward tokens into vault PDA     |
| `fulfill`   | `[143, 2, 52, 206, 174, 164, 247, 72]`   | Execute route on destination chain      |
| `prove`     | `[52, 246, 26, 161, 211, 170, 86, 215]`  | Submit fulfillment proof                |
| `withdraw`  | `[183, 18, 70, 156, 148, 109, 161, 34]`  | Claimant withdraws rewards after proof  |
| `refund`    | `[2, 96, 183, 251, 63, 208, 46, 46]`     | Creator reclaims if intent expires      |

### Events

| Event             | Discriminator                               |
|-------------------|---------------------------------------------|
| `IntentPublished` | `[194, 169, 103, 197, 21, 235, 236, 166]`  |
| `IntentFunded`    | `[14, 106, 10, 45, 124, 28, 211, 173]`     |
| `IntentFulfilled` | `[168, 116, 104, 206, 0, 206, 46, 195]`    |
| `IntentProven`    | `[149, 170, 177, 57, 59, 144, 49, 23]`     |
| `IntentWithdrawn` | `[28, 22, 16, 41, 101, 254, 123, 228]`     |
| `IntentRefunded`  | `[192, 129, 4, 158, 184, 25, 83, 113]`     |

### Key Types

```
Reward { deadline: u64, creator: Pubkey, prover: Pubkey, native_amount: u64, tokens: Vec<TokenAmount> }
TokenAmount { token: Pubkey, amount: u64 }
Route { salt: Bytes32, deadline: u64, portal: Bytes32, native_amount: u64, tokens: Vec<TokenAmount>, calls: Vec<Call> }
Call { target: Bytes32, data: Vec<u8> }
Bytes32 { 0: [u8; 32] }
FundArgs { destination: u64, route_hash: Bytes32, reward: Reward, allow_partial: bool }
FulfillArgs { intent_hash: Bytes32, route: Route, reward_hash: Bytes32, claimant: Bytes32 }
```

### Program Errors

| Code | Name                          |
|------|-------------------------------|
| 6000 | InvalidCreator                |
| 6001 | InvalidVault                  |
| 6002 | InvalidAta                    |
| 6003 | InvalidMint                   |
| 6004 | InvalidTokenProgram           |
| 6005 | InsufficientFunds             |
| 6006 | InvalidTokenTransferAccounts  |
| 6007 | TokenAmountOverflow           |
| 6008 | RewardNotExpired              |
| 6009 | RouteExpired                  |
| 6010 | InvalidProof                  |
| 6011 | IntentFulfilledAndNotWithdrawn|
| 6012 | IntentAlreadyWithdrawn        |
| 6013 | IntentAlreadyFulfilled        |
| 6014 | IntentNotFulfilled            |
| 6015 | InvalidCreatorToken           |
| 6016 | InvalidClaimantToken          |
| 6017 | InvalidWithdrawnMarker        |
| 6018 | InvalidExecutor               |
| 6019 | InvalidCalldata               |
| 6020 | InvalidFulfillMarker          |
| 6021 | InvalidPortal                 |
| 6022 | InvalidProver                 |
| 6023 | InvalidDispatcher             |
| 6024 | InvalidProofCloser            |
| 6025 | InvalidIntentHash             |
| 6026 | EmptyIntentHashes             |

---

## Dependencies

```bash
# Solana integration
npm install @coral-xyz/anchor @solana/web3.js @solana/spl-token bs58 viem

# EVM integration
npm install @eco-foundation/routes-sdk @eco-foundation/routes-ts viem
# or: npm install ethers
```

---

## Links

- **Docs:** [docs.eco.com](https://docs.eco.com)
- **Solana example:** [github.com/Slava-g1/eco-bridge-example](https://github.com/Slava-g1/eco-bridge-example)
- **Portal source (SVM):** eco-routes-svm repo (Anchor workspace)
- **SDK:** `@eco-foundation/routes-sdk`
