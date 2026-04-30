#!/usr/bin/env node

/**
 * Eco any-to-any swap quote example.
 *
 * Endpoint: POST https://api.eco.com/quotes/v3/quotes/exactIn/swap
 * Auth:     x-api-key header (read from ECO_API_KEY env var; never hardcode).
 *           Only requests to api.eco.com need the key — other Eco hosts do not.
 *
 * Usage:
 *   ECO_API_KEY=<your_key> node eco-swap-example.mjs
 *
 * 
 */

const ECO_API_KEY = process.env.ECO_API_KEY;
if (!ECO_API_KEY) {
  console.error("ECO_API_KEY env var is required.");
  process.exit(1);
}

// Example route: cbBTC on Arbitrum → native ETH on Base, ~$10 of cbBTC.
// Replace the addresses below with the user's real on-chain addresses for production.
// For Solana-side roles, use a base58 Solana address instead of a 0x... EVM address.
const request = {
  dAppID: "your-dapp-id",
  quoteRequest: {
    sourceChainID: 42161,                                                  // Arbitrum
    destinationChainID: 8453,                                              // Base
    sourceToken: "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf",              // cbBTC on Arbitrum (8 decimals)
    destinationToken: "0x0000000000000000000000000000000000000000",         // native ETH on Base
    sourceAmount: "13081",                                                  // smallest units of source token
    funder: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",                   // source-chain address that pays
    recipient: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",                // destination-chain address that receives
    refundRecipient: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",          // where funds return if the intent is refunded
  },
};

const res = await fetch("https://api.eco.com/quotes/v3/quotes/exactIn/swap", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "x-api-key": ECO_API_KEY,
  },
  body: JSON.stringify(request),
});

if (!res.ok) {
  console.error(`Quote failed: HTTP ${res.status}\n${await res.text()}`);
  process.exit(1);
}

// Response shape: { data: [ { quoteID, solverID, receiveSignedIntentUrl, quoteData: { contracts, quoteResponse } }, ... ] }
// The array may contain multiple solver quotes — pick the one with the largest destinationAmount.
const { data } = await res.json();
if (!Array.isArray(data) || data.length === 0) {
  console.error("Empty data array — no solver returned a quote for this route.");
  process.exit(1);
}
const best = data.reduce((a, b) =>
  BigInt(b.quoteData.quoteResponse.destinationAmount) >
  BigInt(a.quoteData.quoteResponse.destinationAmount) ? b : a
);

const q = best.quoteData.quoteResponse;
const c = best.quoteData.contracts;

console.log(JSON.stringify({
  quoteID: best.quoteID,
  solverID: best.solverID,
  receiveSignedIntentUrl: best.receiveSignedIntentUrl,
  destinationAmount: q.destinationAmount,                 // expected output, smallest units
  minimumDestinationAmount: q.minimumDestinationAmount,   // worst-case guaranteed amount
  slippageBps: q.slippageBps,
  estimatedFulfillTimeSec: q.estimatedFulfillTimeSec,
  fees: q.fees,
  contracts: {
    sourcePortal: c.sourcePortal,                         // contract to fund from on the source chain
    prover: c.prover,
    destinationPortal: c.destinationPortal,
  },
  encodedRoute: q.encodedRoute,                           // pass verbatim to publishAndFund() on the source portal
}, null, 2));
