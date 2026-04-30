/**
 * Measure Solana transaction size for a fund instruction with a given quote.
 */

import { AnchorProvider, BN, BorshCoder, Program, Wallet } from "@coral-xyz/anchor";
import { getAssociatedTokenAddress } from "@solana/spl-token";
import { Connection, Keypair, PublicKey, Transaction } from "@solana/web3.js";
import bs58 from "bs58";
import { encodePacked, keccak256, type Hex } from "viem";

const PORTAL_PROGRAM_ID = new PublicKey("Ecoo5HDM2XCBy7QzkhDGrAmnRcWw7emU6xGr7CcCmooo");
const USDC_SOLANA = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");

// Full IDL (same as in solana-to-base-bridge.ts)
function getPortalIdl(programAddress: string) {
  return {
    address: programAddress,
    metadata: { name: "portal", version: "0.1.0", spec: "0.1.0", description: "Created with Anchor" },
    instructions: [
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
    ],
    events: [],
    errors: [],
    types: [
      { name: "Bytes32", type: { kind: "struct", fields: [{ array: ["u8", 32] }] } },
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
        name: "TokenAmount",
        type: {
          kind: "struct",
          fields: [
            { name: "token", type: "pubkey" },
            { name: "amount", type: "u64" },
          ],
        },
      },
    ],
  } as const;
}

function hexToBuffer(hex: string): Buffer {
  return Buffer.from(hex.replace(/^0x/, ""), "hex");
}
function hexToArray(hex: string): number[] {
  return Array.from(hexToBuffer(hex));
}
function bufferToHex(buf: Buffer): Hex {
  return `0x${buf.toString("hex")}` as Hex;
}

async function main() {
  const PRIVATE_KEY = process.env.SOLANA_PRIVATE_KEY!;
  const keypair = Keypair.fromSecretKey(bs58.decode(PRIVATE_KEY));
  const connection = new Connection("https://api.mainnet-beta.solana.com", "confirmed");

  // Quote data from preprod
  const encodedRoute = "0x00000000000000000000000000000000000000000000000000000000000000208067dd80c97ffc5cbcb94fbe79f7de58867a4bc49da79c728d8b23153f9bac180000000000000000000000000000000000000000000000000000000069d7fa3b000000000000000000000000399dbd5df04f83103f77a58cba2b7c4d3cdede97000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000c000000000000000000000000000000000000000000000000000000000000001200000000000000000000000000000000000000000000000000000000000000001000000000000000000000000833589fcd6edb6e08f4c7c32d4f71b54bda0291300000000000000000000000000000000000000000000000000000000008b2ae4000000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000400000000000000000000000000000000000000000000000000000000000000120000000000000000000000000833589fcd6edb6e08f4c7c32d4f71b54bda02913000000000000000000000000000000000000000000000000000000000000006000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000044095ea7b30000000000000000000000001231deb6f5749ef6ce6943a275a1d3e7486f4eae00000000000000000000000000000000000000000000000000000000008b2ae4000000000000000000000000000000000000000000000000000000000000000000000000000000001231deb6f5749ef6ce6943a275a1d3e7486f4eae0000000000000000000000000000000000000000000000000000000000000060000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000003e44666fc80e220f3143711c6817513dba62f54935bf03ee9682cd43d33cba41e808deaa7cd00000000000000000000000000000000000000000000000000000000000000c00000000000000000000000000000000000000000000000000000000000000100000000000000000000000000219f3c7ada484cce4f0abb7566f0c00d639b868a0000000000000000000000000000000000000000000000000161d533d7fdbacf0000000000000000000000000000000000000000000000000000000000000160000000000000000000000000000000000000000000000000000000000000000f6a756d7065722e65786368616e67650000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000002a30783030303030303030303030303030303030303030303030303030303030303030303030303030303000000000000000000000000000000000000000000000000000000000000000000000c87de04e2ec1f4282dff2933a2d58199f688fc3d000000000000000000000000c87de04e2ec1f4282dff2933a2d58199f688fc3d000000000000000000000000833589fcd6edb6e08f4c7c32d4f71b54bda0291300000000000000000000000063706e401c06ac8513145b7687a14804d17f814b00000000000000000000000000000000000000000000000000000000008b2ae400000000000000000000000000000000000000000000000000000000000000e0000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000001713f0bde258c44055cf32594783050dfaf1e092cfd0051f52f315e000000000000000000000000008b2ae400000000000000000161d533d7fdbace0e055cf32594783050dfaf1e092cfd0051f52f315e1231deb6f5749ef6ce6943a275a1d3e7486f4eae833589fcd6edb6e08f4c7c32d4f71b54bda0291363706e401c06ac8513145b7687a14804d17f814ba6c7fbd1b4c71673dfdadfaa9d17f14833d3245e7f1d9e5a75fb96033152f9e519c838149916b793ac534fc720fec7cd6b008765cd255074e0742152d4554bea546efa83c1e6b389ecac40ea999b3e784674f73545f1db4036250ff8c33a39ad1678d86466660fbcd3829932586a5af62093ee75faa91f9f0b3e328455c4059eeb9e3f84b5543f74e24e7e1b2e86514cfd61fb19c5cf2b879d536d273d6e693d42000000000000000000000000000000000000062bfd1fc5e25a8f55c2e849492ad7966ea8a0dd9e7102040e05020a0607080846090a460b0c8d0329b16f0df7ad67710301ff00000000000000000000000000000000000000000000000000000000000000000000000000000000000000" as Hex;
  const deadline = 1775761979;
  const prover = new PublicKey("EcooFDTfKVVo5qZcpNoDngMmVXqrG6FQT1D5LDjZEGeR");
  const sourceAmount = "10000000";

  // Setup Anchor
  const idl = getPortalIdl(PORTAL_PROGRAM_ID.toBase58());
  const wallet = new Wallet(keypair);
  const provider = new AnchorProvider(connection, wallet, { commitment: "confirmed" });
  const program = new Program(idl as any, provider);
  const borshCoder = new BorshCoder(idl as any);

  // Compute hashes
  const routeHash = keccak256(encodedRoute);
  const rewardEncoded = borshCoder.types.encode("Reward", {
    deadline: new BN(deadline),
    creator: keypair.publicKey,
    prover: prover,
    native_amount: new BN(0),
    tokens: [{ token: USDC_SOLANA, amount: new BN(sourceAmount) }],
  });
  const rewardHash = keccak256(bufferToHex(Buffer.from(rewardEncoded)));
  const intentHash = keccak256(
    encodePacked(["uint64", "bytes32", "bytes32"], [BigInt(8453), routeHash, rewardHash])
  );

  // Derive PDAs and ATAs
  const [vaultPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("vault"), hexToBuffer(intentHash)],
    PORTAL_PROGRAM_ID
  );
  const funderATA = await getAssociatedTokenAddress(USDC_SOLANA, keypair.publicKey);
  const vaultATA = await getAssociatedTokenAddress(USDC_SOLANA, vaultPda, true);

  // Build transaction (don't send)
  const tx: Transaction = await program.methods
    .fund({
      destination: new BN(8453),
      routeHash: { 0: hexToArray(routeHash) },
      reward: {
        deadline: new BN(deadline),
        creator: keypair.publicKey,
        prover: prover,
        nativeAmount: new BN(0),
        tokens: [{ token: USDC_SOLANA, amount: new BN(sourceAmount) }],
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
      { pubkey: USDC_SOLANA, isWritable: false, isSigner: false },
    ])
    .transaction();

  // Set a recent blockhash for serialization
  tx.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
  tx.feePayer = keypair.publicKey;

  // Serialize WITHOUT signatures to get the message size
  const message = tx.compileMessage();
  const messageBytes = message.serialize();

  // Serialize WITH a signature (what actually goes on chain)
  tx.sign(keypair);
  const signedBytes = tx.serialize();

  console.log("=== Solana Fund Transaction Size ===");
  console.log(`Message (unsigned):  ${messageBytes.length} bytes`);
  console.log(`Transaction (signed): ${signedBytes.length} bytes`);
  console.log(`Solana TX limit:      1232 bytes`);
  console.log(`Headroom:             ${1232 - signedBytes.length} bytes`);
  console.log("");
  console.log(`Accounts:             ${message.accountKeys.length}`);
  console.log(`Instructions:         ${message.instructions.length}`);

  // Also show instruction data size
  for (let i = 0; i < message.instructions.length; i++) {
    const ix = message.instructions[i];
    console.log(`  ix[${i}] data: ${ix.data.length} bytes, accounts: ${ix.accounts.length}`);
  }

  // Show encodedRoute size for reference
  const routeBytes = hexToBuffer(encodedRoute);
  console.log(`\nencodedRoute size:    ${routeBytes.length} bytes`);
  console.log("(not in tx — only routeHash goes on chain)");
}

main().catch(console.error);
