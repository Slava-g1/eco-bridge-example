/**
 * Eco Bridge: Native SOL -> USDC
 *
 * Flow:
 *   1. Get a quote from the Eco Quote API
 *   2. Build the reward locally, compute hashes (reward is Borsh-encoded for Solana source)
 *   3. Call `fund` on the Portal program to escrow native SOL
 *   4. Solver auto-fulfills on the destination chain; poll status until done
 *
 * Usage:
 *   ECO_API_KEY=<key> \
 *   SOLANA_PRIVATE_KEY=<base58> \
 *   EVM_RECIPIENT=0x<addr> \
 *   AMOUNT=<lamports> \
 *   pnpm tsx sol-native-to-usdc.ts
 *
 * Optional:
 *   DEST_CHAIN=<chain id>   default: 8453 (Base)
 *   DEST_TOKEN=0x<addr>     default: USDC on DEST_CHAIN
 *   SOLANA_RPC_URL=<url>    default: public mainnet
 */

import { AnchorProvider, BN, BorshCoder, Program, Wallet } from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import { encodePacked, keccak256, type Hex } from "viem";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const SOLANA_CHAIN_ID = 1399811149;
const NATIVE_SOL = "11111111111111111111111111111111";

const USDC: Record<number, string> = {
  1:     "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
  10:    "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85",
  8453:  "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  42161: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
};

const ECO_QUOTE_API  = "https://api.eco.com/quotes/v3/quotes/exactIn/swap";
const ECO_STATUS_API = "https://quotes.eco.com/api/v3/intents/intentStatus";

// ---------------------------------------------------------------------------
// Portal IDL (Borsh encoding for the Solana Portal program)
// ---------------------------------------------------------------------------

function getPortalIdl(programAddress: string) {
  return {
    address: programAddress,
    metadata: { name: "portal", version: "0.1.0", spec: "0.1.0", description: "Created with Anchor" },
    instructions: [
      {
        name: "fund",
        discriminator: [218, 188, 111, 221, 152, 113, 174, 7],
        accounts: [
          { name: "payer",                    signer: true },
          { name: "funder",                   writable: true, signer: true },
          { name: "vault",                    writable: true },
          { name: "token_program",            address: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" },
          { name: "token_2022_program",       address: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" },
          { name: "associated_token_program", address: "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL" },
          { name: "system_program",           address: "11111111111111111111111111111111" },
        ],
        args: [{ name: "args", type: { defined: { name: "FundArgs" } } }],
      },
    ],
    types: [
      { name: "Bytes32", type: { kind: "struct", fields: [{ array: ["u8", 32] }] } },
      {
        name: "FundArgs",
        type: {
          kind: "struct",
          fields: [
            { name: "destination",   type: "u64" },
            { name: "route_hash",    type: { defined: { name: "Bytes32" } } },
            { name: "reward",        type: { defined: { name: "Reward" } } },
            { name: "allow_partial", type: "bool" },
          ],
        },
      },
      {
        name: "Reward",
        type: {
          kind: "struct",
          fields: [
            { name: "deadline",       type: "u64" },
            { name: "creator",        type: "pubkey" },
            { name: "prover",         type: "pubkey" },
            { name: "native_amount",  type: "u64" },
            { name: "tokens",         type: { vec: { defined: { name: "TokenAmount" } } } },
          ],
        },
      },
      {
        name: "TokenAmount",
        type: {
          kind: "struct",
          fields: [
            { name: "token",  type: "pubkey" },
            { name: "amount", type: "u64" },
          ],
        },
      },
    ],
  } as const;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const hexToBuffer = (hex: string) => Buffer.from(hex.replace(/^0x/, ""), "hex");
const hexToArray  = (hex: string) => Array.from(hexToBuffer(hex));
const bufferToHex = (buf: Buffer): Hex => `0x${buf.toString("hex")}` as Hex;

function getVaultPDA(intentHash: string, portalProgramId: PublicKey): PublicKey {
  const [pda] = PublicKey.findProgramAddressSync(
    [Buffer.from("vault"), hexToBuffer(intentHash)],
    portalProgramId
  );
  return pda;
}

// Reward is Borsh-encoded; route is ABI-encoded (supplied by the quote API).
// intentHash = keccak256(abi.encodePacked(uint64(destination), routeHash, rewardHash))
function computeRewardHash(
  borsh: BorshCoder,
  reward: { deadline: number; creator: PublicKey; prover: PublicKey; nativeAmount: bigint }
): Hex {
  const encoded = borsh.types.encode("Reward", {
    deadline:      new BN(reward.deadline),
    creator:       reward.creator,
    prover:        reward.prover,
    native_amount: new BN(reward.nativeAmount.toString()),
    tokens:        [],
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

interface QuoteData {
  contracts: { sourcePortal: string; prover: string };
  quoteResponse: {
    encodedRoute:          Hex;
    deadline:              number;
    destinationAmount:     string;
    destinationChainID:    number;
    estimatedFulfillTimeSec?: number;
    fees?: { amount: string; token?: { symbol?: string } }[];
  };
}

async function getQuote(
  apiKey:     string,
  destChain:  number,
  destToken:  string,
  amount:     string,
  funder:     string,
  recipient:  string
): Promise<QuoteData> {
  const res = await fetch(ECO_QUOTE_API, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": apiKey },
    body: JSON.stringify({
      dAppID: "partner-example",
      quoteRequest: {
        sourceChainID:      SOLANA_CHAIN_ID,
        sourceToken:        NATIVE_SOL,
        destinationChainID: destChain,
        destinationToken:   destToken,
        sourceAmount:       amount,
        funder,
        recipient,
      },
    }),
  });
  const json = await res.json();
  const q = json?.data?.[0]?.quoteData as QuoteData | undefined;
  if (!res.ok || !q) throw new Error(`Quote failed (${res.status}): ${JSON.stringify(json)}`);
  return q;
}

// ---------------------------------------------------------------------------
// Step 2: Fund the intent with native SOL
// ---------------------------------------------------------------------------

async function fundIntent(
  connection: Connection,
  keypair:    Keypair,
  amount:     bigint,
  quote:      QuoteData
): Promise<{ sig: string; intentHash: string }> {
  const { contracts, quoteResponse } = quote;
  const portalProgramId = new PublicKey(contracts.sourcePortal);
  const prover          = new PublicKey(contracts.prover);
  const destination     = BigInt(quoteResponse.destinationChainID);

  const idl      = getPortalIdl(portalProgramId.toBase58());
  const provider  = new AnchorProvider(connection, new Wallet(keypair), { commitment: "confirmed" });
  const program   = new Program(idl as any, provider);
  const borsh     = new BorshCoder(idl as any);

  const reward = {
    deadline:     quoteResponse.deadline,
    creator:      keypair.publicKey,
    prover,
    nativeAmount: amount,
  };

  const routeHash  = keccak256(quoteResponse.encodedRoute);
  const rewardHash = computeRewardHash(borsh, reward);
  const intentHash = computeIntentHash(destination, routeHash, rewardHash);
  const vaultPda   = getVaultPDA(intentHash, portalProgramId);

  console.log(`  intentHash: ${intentHash}`);
  console.log(`  vault PDA:  ${vaultPda.toBase58()}`);

  // Native SOL reward: lamports move funder -> vault via the system program.
  // No SPL token accounts needed.
  const sig = await program.methods
    .fund({
      destination: new BN(destination.toString()),
      routeHash:   { 0: hexToArray(routeHash) },
      reward: {
        deadline:      new BN(reward.deadline),
        creator:       keypair.publicKey,
        prover,
        nativeAmount:  new BN(amount.toString()),
        tokens:        [],
      },
      allowPartial: false,
    })
    .accounts({ vault: vaultPda, payer: keypair.publicKey, funder: keypair.publicKey })
    .remainingAccounts([])
    .rpc({ commitment: "confirmed" });

  return { sig, intentHash };
}

// ---------------------------------------------------------------------------
// Step 3: Poll status
// ---------------------------------------------------------------------------

async function pollStatus(intentHash: string, maxRetries = 120, intervalMs = 5000): Promise<void> {
  let last = "";
  for (let i = 0; i < maxRetries; i++) {
    const res  = await fetch(ECO_STATUS_API, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ intentHash }),
    });
    const json = await res.json();

    if (res.ok && json?.data) {
      const s   = json.data.status ?? {};
      const tag = `${s.status ?? "?"}${s.subStatus ? " / " + s.subStatus : ""}`;
      if (tag !== last) { console.log(`  [${i + 1}] ${tag}`); last = tag; }

      if (json.data.fulfillment) {
        console.log(`  fulfillment tx: ${json.data.fulfillment.transactionHash}`);
        return;
      }
    } else {
      if (last !== "pending") { console.log(`  [${i + 1}] pending...`); last = "pending"; }
    }

    await new Promise((r) => setTimeout(r, intervalMs));
  }
  console.log(`Timed out after ${maxRetries * intervalMs / 1000}s. Check intent hash manually.`);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const apiKey    = need("ECO_API_KEY");
  const privKey   = need("SOLANA_PRIVATE_KEY");
  const recipient = need("EVM_RECIPIENT");
  const amount    = BigInt(need("AMOUNT"));
  const destChain = Number(process.env.DEST_CHAIN ?? "8453");
  const destToken = process.env.DEST_TOKEN ?? USDC[destChain];
  const rpcUrl    = process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com";

  if (!destToken) throw new Error(`No USDC address known for chain ${destChain}. Set DEST_TOKEN.`);

  const keypair    = Keypair.fromSecretKey(bs58.decode(privKey));
  const connection = new Connection(rpcUrl, "confirmed");

  console.log("=== Eco Bridge: Native SOL -> USDC ===");
  console.log(`Sender:    ${keypair.publicKey.toBase58()}`);
  console.log(`Recipient: ${recipient} (chain ${destChain})`);
  console.log(`Amount:    ${amount} lamports (${Number(amount) / 1e9} SOL)\n`);

  console.log("--- Step 1: Quote ---");
  const quote = await getQuote(apiKey, destChain, destToken, amount.toString(), keypair.publicKey.toBase58(), recipient);
  const qr    = quote.quoteResponse;
  console.log(`  You receive:  ${(Number(qr.destinationAmount) / 1e6).toFixed(4)} USDC`);
  for (const f of qr.fees ?? []) {
    console.log(`  Fee:          ${(Number(f.amount) / 1e6).toFixed(4)} ${f.token?.symbol ?? "USDC"}`);
  }
  if (qr.estimatedFulfillTimeSec) console.log(`  ETA:          ~${qr.estimatedFulfillTimeSec}s`);
  console.log(`  Portal:       ${quote.contracts.sourcePortal}\n`);

  console.log("--- Step 2: Fund ---");
  const { sig, intentHash } = await fundIntent(connection, keypair, amount, quote);
  console.log(`  Tx:           ${sig}`);
  console.log(`  Explorer:     https://solscan.io/tx/${sig}\n`);

  console.log("--- Step 3: Status ---");
  await pollStatus(intentHash);
}

function need(name: string): string {
  const v = process.env[name];
  if (!v) { console.error(`Missing required env var: ${name}`); process.exit(1); }
  return v;
}

main().catch((e) => { console.error(e); process.exit(1); });
