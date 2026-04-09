/**
 * Eco Bridge: Solana -> Base USDC Example
 *
 * Flow:
 *   1. Get a quote from the Eco Quote API
 *   2. Build the reward locally, compute hashes (reward is Borsh-encoded for Solana source)
 *   3. Call `fund` on the Portal program to escrow USDC + emit IntentFunded
 *   4. Solver auto-fulfills on Base; poll status until done
 */

import { AnchorProvider, BN, BorshCoder, Program, Wallet } from "@coral-xyz/anchor";
import { getAssociatedTokenAddress } from "@solana/spl-token";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import { encodePacked, keccak256, type Hex } from "viem";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const PORTAL_PROGRAM_ID = new PublicKey("Ecoo5HDM2XCBy7QzkhDGrAmnRcWw7emU6xGr7CcCmooo");
const SOLANA_CHAIN_ID = 1399811149;
const BASE_CHAIN_ID = 8453;
const USDC_SOLANA = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const ECO_QUOTE_API = "https://quotes.eco.com/api/v3/quotes/single";
const ECO_STATUS_API = "https://quotes.eco.com/api/v3/intents/intentStatus";

// ---------------------------------------------------------------------------
// Full Portal IDL (needed for BorshCoder + Program)
// ---------------------------------------------------------------------------

function getPortalIdl(programAddress: string) {
  return {
    address: programAddress,
    metadata: {
      name: "portal",
      version: "0.1.0",
      spec: "0.1.0",
      description: "Created with Anchor",
    },
    instructions: [
      {
        name: "fulfill",
        discriminator: [143, 2, 52, 206, 174, 164, 247, 72],
        accounts: [
          { name: "payer", writable: true, signer: true },
          { name: "solver", writable: true, signer: true },
          { name: "executor" },
          { name: "fulfill_marker", writable: true },
          { name: "token_program", address: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" },
          { name: "token_2022_program", address: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" },
          { name: "associated_token_program", address: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL" },
          { name: "system_program", address: "11111111111111111111111111111111" },
        ],
        args: [{ name: "args", type: { defined: { name: "FulfillArgs" } } }],
      },
      {
        name: "fund",
        discriminator: [218, 188, 111, 221, 152, 113, 174, 7],
        accounts: [
          { name: "payer", signer: true },
          { name: "funder", writable: true, signer: true },
          { name: "vault", writable: true },
          { name: "token_program", address: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" },
          { name: "token_2022_program", address: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" },
          { name: "associated_token_program", address: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL" },
          { name: "system_program", address: "11111111111111111111111111111111" },
        ],
        args: [{ name: "args", type: { defined: { name: "FundArgs" } } }],
      },
      {
        name: "prove",
        discriminator: [52, 246, 26, 161, 211, 170, 86, 215],
        accounts: [
          { name: "prover" },
          { name: "dispatcher" },
        ],
        args: [{ name: "args", type: { defined: { name: "ProveArgs" } } }],
      },
      {
        name: "publish",
        discriminator: [129, 177, 182, 160, 184, 224, 219, 5],
        accounts: [],
        args: [{ name: "args", type: { defined: { name: "PublishArgs" } } }],
      },
      {
        name: "refund",
        discriminator: [2, 96, 183, 251, 63, 208, 46, 46],
        accounts: [
          { name: "payer", writable: true, signer: true },
          { name: "creator", writable: true },
          { name: "vault", writable: true },
          { name: "proof" },
          { name: "withdrawn_marker", writable: true },
          { name: "token_program", address: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" },
          { name: "token_2022_program", address: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" },
          { name: "system_program", address: "11111111111111111111111111111111" },
        ],
        args: [{ name: "args", type: { defined: { name: "RefundArgs" } } }],
      },
      {
        name: "withdraw",
        discriminator: [183, 18, 70, 156, 148, 109, 161, 34],
        accounts: [
          { name: "payer", writable: true, signer: true },
          { name: "claimant", writable: true },
          { name: "vault", writable: true },
          { name: "proof", writable: true },
          { name: "proof_closer" },
          { name: "prover" },
          { name: "withdrawn_marker", writable: true },
          { name: "token_program", address: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" },
          { name: "token_2022_program", address: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" },
          { name: "system_program", address: "11111111111111111111111111111111" },
        ],
        args: [{ name: "args", type: { defined: { name: "WithdrawArgs" } } }],
      },
    ],
    events: [
      { name: "IntentFulfilled", discriminator: [168, 116, 104, 206, 0, 206, 46, 195] },
      { name: "IntentFunded", discriminator: [14, 106, 10, 45, 124, 28, 211, 173] },
      { name: "IntentProven", discriminator: [149, 170, 177, 57, 59, 144, 49, 23] },
      { name: "IntentPublished", discriminator: [194, 169, 103, 197, 21, 235, 236, 166] },
      { name: "IntentRefunded", discriminator: [192, 129, 4, 158, 184, 25, 83, 113] },
      { name: "IntentWithdrawn", discriminator: [28, 22, 16, 41, 101, 254, 123, 228] },
    ],
    errors: [
      { code: 6000, name: "InvalidCreator" },
      { code: 6001, name: "InvalidVault" },
      { code: 6002, name: "InvalidAta" },
      { code: 6003, name: "InvalidMint" },
      { code: 6004, name: "InvalidTokenProgram" },
      { code: 6005, name: "InsufficientFunds" },
      { code: 6006, name: "InvalidTokenTransferAccounts" },
      { code: 6007, name: "TokenAmountOverflow" },
      { code: 6008, name: "RewardNotExpired" },
      { code: 6009, name: "RouteExpired" },
      { code: 6010, name: "InvalidProof" },
      { code: 6011, name: "IntentFulfilledAndNotWithdrawn" },
      { code: 6012, name: "IntentAlreadyWithdrawn" },
      { code: 6013, name: "IntentAlreadyFulfilled" },
      { code: 6014, name: "IntentNotFulfilled" },
      { code: 6015, name: "InvalidCreatorToken" },
      { code: 6016, name: "InvalidClaimantToken" },
      { code: 6017, name: "InvalidWithdrawnMarker" },
      { code: 6018, name: "InvalidExecutor" },
      { code: 6019, name: "InvalidCalldata" },
      { code: 6020, name: "InvalidFulfillMarker" },
      { code: 6021, name: "InvalidPortal" },
      { code: 6022, name: "InvalidProver" },
      { code: 6023, name: "InvalidDispatcher" },
      { code: 6024, name: "InvalidProofCloser" },
      { code: 6025, name: "InvalidIntentHash" },
      { code: 6026, name: "EmptyIntentHashes" },
    ],
    types: [
      {
        name: "Bytes32",
        type: { kind: "struct", fields: [{ array: ["u8", 32] }] },
      },
      {
        name: "Call",
        type: {
          kind: "struct",
          fields: [
            { name: "target", type: { defined: { name: "Bytes32" } } },
            { name: "data", type: "bytes" },
          ],
        },
      },
      {
        name: "FulfillArgs",
        type: {
          kind: "struct",
          fields: [
            { name: "intent_hash", type: { defined: { name: "Bytes32" } } },
            { name: "route", type: { defined: { name: "Route" } } },
            { name: "reward_hash", type: { defined: { name: "Bytes32" } } },
            { name: "claimant", type: { defined: { name: "Bytes32" } } },
          ],
        },
      },
      {
        name: "FundArgs",
        type: {
          kind: "struct",
          fields: [
            { name: "destination", type: "u64" },
            { name: "route_hash", type: { defined: { name: "Bytes32" } } },
            { name: "reward", type: { defined: { name: "Reward" } } },
            { name: "allow_partial", type: "bool" },
          ],
        },
      },
      {
        name: "IntentFulfilled",
        type: {
          kind: "struct",
          fields: [
            { name: "intent_hash", type: { defined: { name: "Bytes32" } } },
            { name: "claimant", type: { defined: { name: "Bytes32" } } },
          ],
        },
      },
      {
        name: "IntentFunded",
        type: {
          kind: "struct",
          fields: [
            { name: "intent_hash", type: { defined: { name: "Bytes32" } } },
            { name: "funder", type: "pubkey" },
            { name: "complete", type: "bool" },
          ],
        },
      },
      {
        name: "IntentProven",
        type: {
          kind: "struct",
          fields: [
            { name: "intent_hash", type: { defined: { name: "Bytes32" } } },
            { name: "claimant", type: { defined: { name: "Bytes32" } } },
          ],
        },
      },
      {
        name: "IntentPublished",
        type: {
          kind: "struct",
          fields: [
            { name: "intent_hash", type: { defined: { name: "Bytes32" } } },
            { name: "destination", type: "u64" },
            { name: "route", type: "bytes" },
            { name: "reward", type: { defined: { name: "Reward" } } },
          ],
        },
      },
      {
        name: "IntentRefunded",
        type: {
          kind: "struct",
          fields: [
            { name: "intent_hash", type: { defined: { name: "Bytes32" } } },
            { name: "refundee", type: "pubkey" },
          ],
        },
      },
      {
        name: "IntentWithdrawn",
        type: {
          kind: "struct",
          fields: [
            { name: "intent_hash", type: { defined: { name: "Bytes32" } } },
            { name: "claimant", type: "pubkey" },
          ],
        },
      },
      {
        name: "ProveArgs",
        type: {
          kind: "struct",
          fields: [
            { name: "prover", type: "pubkey" },
            { name: "source_chain_domain_id", type: "u64" },
            { name: "intent_hashes", type: { vec: { defined: { name: "Bytes32" } } } },
            { name: "data", type: "bytes" },
          ],
        },
      },
      {
        name: "PublishArgs",
        type: {
          kind: "struct",
          fields: [
            { name: "destination", type: "u64" },
            { name: "route", type: "bytes" },
            { name: "reward", type: { defined: { name: "Reward" } } },
          ],
        },
      },
      {
        name: "RefundArgs",
        type: {
          kind: "struct",
          fields: [
            { name: "destination", type: "u64" },
            { name: "route_hash", type: { defined: { name: "Bytes32" } } },
            { name: "reward", type: { defined: { name: "Reward" } } },
          ],
        },
      },
      {
        name: "Reward",
        type: {
          kind: "struct",
          fields: [
            { name: "deadline", type: "u64" },
            { name: "creator", type: "pubkey" },
            { name: "prover", type: "pubkey" },
            { name: "native_amount", type: "u64" },
            { name: "tokens", type: { vec: { defined: { name: "TokenAmount" } } } },
          ],
        },
      },
      {
        name: "Route",
        type: {
          kind: "struct",
          fields: [
            { name: "salt", type: { defined: { name: "Bytes32" } } },
            { name: "deadline", type: "u64" },
            { name: "portal", type: { defined: { name: "Bytes32" } } },
            { name: "native_amount", type: "u64" },
            { name: "tokens", type: { vec: { defined: { name: "TokenAmount" } } } },
            { name: "calls", type: { vec: { defined: { name: "Call" } } } },
          ],
        },
      },
      {
        name: "TokenAmount",
        type: {
          kind: "struct",
          fields: [
            { name: "token", type: "pubkey" },
            { name: "amount", type: "u64" },
          ],
        },
      },
      {
        name: "WithdrawArgs",
        type: {
          kind: "struct",
          fields: [
            { name: "destination", type: "u64" },
            { name: "route_hash", type: { defined: { name: "Bytes32" } } },
            { name: "reward", type: { defined: { name: "Reward" } } },
          ],
        },
      },
      {
        name: "Calldata",
        type: {
          kind: "struct",
          fields: [
            { name: "data", type: "bytes" },
            { name: "account_count", type: "u8" },
          ],
        },
      },
      {
        name: "SerializableAccountMeta",
        type: {
          kind: "struct",
          fields: [
            { name: "pubkey", type: "pubkey" },
            { name: "is_signer", type: "bool" },
            { name: "is_writable", type: "bool" },
          ],
        },
      },
      {
        name: "CalldataWithAccounts",
        type: {
          kind: "struct",
          fields: [
            { name: "calldata", type: { defined: { name: "Calldata" } } },
            { name: "accounts", type: { vec: { defined: { name: "SerializableAccountMeta" } } } },
          ],
        },
      },
    ],
  } as const;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function hexToBuffer(hex: string): Buffer {
  return Buffer.from(hex.replace(/^0x/, ""), "hex");
}

function hexToArray(hex: string): number[] {
  return Array.from(hexToBuffer(hex));
}

function bufferToHex(buf: Buffer): Hex {
  return `0x${buf.toString("hex")}` as Hex;
}

function getVaultPDA(intentHash: string): PublicKey {
  const [vaultPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("vault"), hexToBuffer(intentHash)],
    PORTAL_PROGRAM_ID
  );
  return vaultPda;
}

// ---------------------------------------------------------------------------
// Hash computation (mirrors PortalHashUtils from routes-cli)
//
// For Solana source: reward is Borsh-encoded using the Anchor IDL types
// For EVM destination: route comes ABI-encoded from the quote API
// intentHash = keccak256(abi.encodePacked(uint64(destination), routeHash, rewardHash))
// ---------------------------------------------------------------------------

function computeRewardHash(
  borshCoder: BorshCoder,
  reward: { deadline: number; creator: PublicKey; prover: PublicKey; nativeAmount: string; tokens: { token: PublicKey; amount: BN }[] }
): Hex {
  const encoded = borshCoder.types.encode("Reward", {
    deadline: new BN(reward.deadline),
    creator: reward.creator,
    prover: reward.prover,
    native_amount: new BN(reward.nativeAmount),
    tokens: reward.tokens.map((t) => ({ token: t.token, amount: t.amount })),
  });
  return keccak256(bufferToHex(Buffer.from(encoded)));
}

function computeIntentHash(destination: bigint, routeHash: Hex, rewardHash: Hex): Hex {
  return keccak256(
    encodePacked(["uint64", "bytes32", "bytes32"], [destination, routeHash, rewardHash])
  );
}

// ---------------------------------------------------------------------------
// Step 1: Quote
// ---------------------------------------------------------------------------

interface QuoteResponse {
  data: {
    contracts: { sourcePortal: string; prover: string; destinationPortal: string };
    quoteResponse: {
      intentExecutionType: string;
      sourceAmount: string;
      destinationAmount: string;
      deadline: number;
      estimatedFulfillTimeSec: number;
      encodedRoute: string;
      funder: string;
      recipient: string;
    };
  };
}

async function getQuote(
  sourceAmount: string,
  funder: string,
  recipient: string
): Promise<QuoteResponse> {
  const res = await fetch(ECO_QUOTE_API, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      dAppID: "partner-example",
      quoteRequest: {
        sourceChainID: SOLANA_CHAIN_ID,
        destinationChainID: BASE_CHAIN_ID,
        sourceToken: USDC_SOLANA.toBase58(),
        destinationToken: USDC_BASE,
        sourceAmount,
        funder,
        recipient,
      },
    }),
  });
  if (!res.ok) throw new Error(`Quote API ${res.status}: ${await res.text()}`);
  return res.json();
}

// ---------------------------------------------------------------------------
// Step 2: Fund intent
// ---------------------------------------------------------------------------

async function fundIntent(
  connection: Connection,
  keypair: Keypair,
  quote: QuoteResponse
): Promise<{ txSignature: string; intentHash: string }> {
  const { contracts, quoteResponse } = quote.data;

  const idl = getPortalIdl(PORTAL_PROGRAM_ID.toBase58());
  const wallet = new Wallet(keypair);
  const provider = new AnchorProvider(connection, wallet, { commitment: "confirmed" });
  const program = new Program(idl as any, provider);
  const borshCoder = new BorshCoder(idl as any);

  // Build reward struct
  const prover = new PublicKey(contracts.prover);
  const rewardTokenMint = USDC_SOLANA;
  const rewardAmount = new BN(quoteResponse.sourceAmount);

  const reward = {
    deadline: quoteResponse.deadline,
    creator: keypair.publicKey,
    prover,
    nativeAmount: "0",
    tokens: [{ token: rewardTokenMint, amount: rewardAmount }],
  };

  // Compute hashes
  const encodedRoute = quoteResponse.encodedRoute as Hex;
  const routeHash = keccak256(encodedRoute);
  const rewardHash = computeRewardHash(borshCoder, reward);
  const intentHash = computeIntentHash(BigInt(BASE_CHAIN_ID), routeHash, rewardHash);

  console.log(`  routeHash:  ${routeHash}`);
  console.log(`  rewardHash: ${rewardHash}`);
  console.log(`  intentHash: ${intentHash}`);

  // Derive PDAs and ATAs
  const vaultPda = getVaultPDA(intentHash);
  const funderATA = await getAssociatedTokenAddress(rewardTokenMint, keypair.publicKey);
  const vaultATA = await getAssociatedTokenAddress(rewardTokenMint, vaultPda, true);

  console.log(`  vault PDA:  ${vaultPda.toBase58()}`);
  console.log(`  funder ATA: ${funderATA.toBase58()}`);
  console.log(`  vault ATA:  ${vaultATA.toBase58()}`);

  // Build and send
  const tx = await program.methods
    .fund({
      destination: new BN(BASE_CHAIN_ID),
      routeHash: { 0: hexToArray(routeHash) },
      reward: {
        deadline: new BN(reward.deadline),
        creator: keypair.publicKey,
        prover,
        nativeAmount: new BN(0),
        tokens: [{ token: rewardTokenMint, amount: rewardAmount }],
      },
      allowPartial: false,
    })
    .accounts({
      vault: vaultPda,
      payer: keypair.publicKey,
      funder: keypair.publicKey,
    })
    .remainingAccounts([
      { pubkey: funderATA, isWritable: true, isSigner: false },
      { pubkey: vaultATA, isWritable: true, isSigner: false },
      { pubkey: rewardTokenMint, isWritable: false, isSigner: false },
    ])
    .rpc({ commitment: "confirmed" });

  return { txSignature: tx, intentHash };
}

// ---------------------------------------------------------------------------
// Step 3: Poll status
// ---------------------------------------------------------------------------

async function pollStatus(txHash: string, maxRetries = 60, intervalMs = 5000): Promise<string> {
  for (let i = 0; i < maxRetries; i++) {
    try {
      const res = await fetch(ECO_STATUS_API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ intentCreatedHash: txHash }),
      });
      if (res.ok) {
        const data = await res.json();
        const status = data?.data?.subStatus;
        console.log(`  [${i + 1}/${maxRetries}] ${status ?? "pending..."}`);
        if (status === "Fulfilled") return "Fulfilled";
        if (status === "Refunded" || status === "WaitingForRefund") return status;
      }
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error("Timed out waiting for fulfillment");
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const RPC_URL = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
  const PRIVATE_KEY = process.env.SOLANA_PRIVATE_KEY;
  const RECIPIENT = process.env.BASE_RECIPIENT;
  const AMOUNT_USDC = process.env.AMOUNT_USDC || "5";

  if (!PRIVATE_KEY || !RECIPIENT) {
    console.error("Set SOLANA_PRIVATE_KEY (base58) and BASE_RECIPIENT (0x...) env vars");
    process.exit(1);
  }

  const keypair = Keypair.fromSecretKey(bs58.decode(PRIVATE_KEY));
  const connection = new Connection(RPC_URL, "confirmed");
  const sourceAmount = (parseFloat(AMOUNT_USDC) * 1e6).toString();

  console.log("=== Eco Bridge: Solana -> Base USDC ===");
  console.log(`Sender:    ${keypair.publicKey.toBase58()}`);
  console.log(`Recipient: ${RECIPIENT}`);
  console.log(`Amount:    ${AMOUNT_USDC} USDC\n`);

  // 1. Quote
  console.log("--- Step 1: Getting quote ---");
  const quote = await getQuote(sourceAmount, keypair.publicKey.toBase58(), RECIPIENT);
  const qr = quote.data.quoteResponse;
  console.log(`  Destination amount: ${(Number(qr.destinationAmount) / 1e6).toFixed(2)} USDC`);
  console.log(`  Est. fill time:     ${qr.estimatedFulfillTimeSec}s`);
  console.log(`  Deadline:           ${new Date(qr.deadline * 1000).toISOString()}`);
  console.log(`  Portal:             ${quote.data.contracts.sourcePortal}`);
  console.log(`  Prover:             ${quote.data.contracts.prover}\n`);

  // 2. Fund
  console.log("--- Step 2: Funding intent on Solana ---");
  const { txSignature, intentHash } = await fundIntent(connection, keypair, quote);
  console.log(`\n  Tx:          ${txSignature}`);
  console.log(`  Intent hash: ${intentHash}`);
  console.log(`  Explorer:    https://solscan.io/tx/${txSignature}\n`);

  // 3. Wait
  console.log("--- Step 3: Waiting for fulfillment on Base ---");
  const finalStatus = await pollStatus(txSignature);
  console.log(`\nDone! Final status: ${finalStatus}`);
}

main().catch(console.error);
