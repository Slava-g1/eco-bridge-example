#!/usr/bin/env node

/**
 * Eco any-to-any swap quote example — gateway endpoint.
 *
 * Endpoint: POST https://api.eco.com/quotes/v3/quotes/exactIn/swap
 * Auth:     x-api-key header. Read from API_GATEWAY_KEY env var; never hardcode.
 *
 * Usage:
 *   API_GATEWAY_KEY=<your_key> node eco-swap-example.mjs
 *
 *   # or override the URL too (matches routes-cli env naming):
 *   API_GATEWAY_URL=<url> API_GATEWAY_KEY=<your_key> node eco-swap-example.mjs
 */

const API_GATEWAY_URL = process.env.API_GATEWAY_URL ?? "https://api.eco.com/quotes/v3/quotes/exactIn/swap";
const API_GATEWAY_KEY = process.env.API_GATEWAY_KEY ?? process.env.ECO_API_KEY;
if (!API_GATEWAY_KEY) {
  console.error("API_GATEWAY_KEY env var is required.");
  process.exit(1);
}

// Example route: cbBTC on Arbitrum → native ETH on Base, ~$10 of cbBTC.
// Replace addresses with the user's real on-chain addresses for production.
// For Solana-side roles, pass a base58 Solana address instead of 0x... EVM.
const request = {
  dAppID: "your-dapp-id",
  quoteRequest: {
    sourceChainID: 42161,                                                  // Arbitrum
    sourceToken: "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf",              // cbBTC on Arbitrum (8 decimals)
    destinationChainID: 8453,                                              // Base
    destinationToken: "0x0000000000000000000000000000000000000000",         // native ETH on Base
    sourceAmount: "13081",                                                  // smallest units of source token
    funder: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",                   // source-chain address that pays
    recipient: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",                // destination-chain address that receives
  },
};

const res = await fetch(API_GATEWAY_URL, {
  method: "POST",
  headers: { "Content-Type": "application/json", "x-api-key": API_GATEWAY_KEY },
  body: JSON.stringify(request),
});

if (!res.ok) {
  console.error(`Quote failed: HTTP ${res.status}\n${await res.text()}`);
  process.exit(1);
}

// Gateway response: { data: [ { quoteID, solverID, receiveSignedIntentUrl, quoteData: { contracts, quoteResponse } }, ... ] }
// Per routes-cli, take the first entry (data[0]).
const { data } = await res.json();
if (!Array.isArray(data) || data.length === 0) {
  console.error("Empty data array — no solver returned a quote for this route.");
  process.exit(1);
}
const entry = data[0];
const q = entry.quoteData.quoteResponse;
const c = entry.quoteData.contracts;
if (!c?.sourcePortal || !c?.prover) {
  console.error("Quote response missing sourcePortal or prover.");
  process.exit(1);
}

console.log(JSON.stringify({
  quoteID: entry.quoteID,
  solverID: entry.solverID,
  receiveSignedIntentUrl: entry.receiveSignedIntentUrl,
  destinationAmount: q.destinationAmount,                 // expected output, smallest units
  minimumDestinationAmount: q.minimumDestinationAmount,   // worst-case guaranteed amount
  slippageBps: q.slippageBps,
  estimatedFulfillTimeSec: q.estimatedFulfillTimeSec,
  fees: q.fees,
  contracts: {
    sourcePortal: c.sourcePortal,                         // pass to publishAndFund() on the source chain
    prover: c.prover,
    destinationPortal: c.destinationPortal,
  },
  encodedRoute: q.encodedRoute,                           // pass verbatim to publishAndFund()
}, null, 2));
