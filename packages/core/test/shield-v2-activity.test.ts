import { describe, it, expect } from "vitest";
import { parseNodeBlocks, shieldV2PublicSide, SHIELDED_POOL_LABEL } from "../src/pqc-wallet";

// Bytes 202..258 of a real testnet unshield (block 1732): v_in 0, v_out 120 XRGE, fee 1 XRGE and
// the receiving account. The rest of the 2,546-byte body does not matter here.
const PUBLIC_SIDE = "000000000000000000b08ef01b00000000ca9a3b00000000183b010d32180a324be2aeee6d91f6ef5f4086464e9c011c578c033115cc53a7";
const RECEIVER = "rouge1rqaszrfjrq9ryjlz4mhxmy0kaa05ppjxf6wqz8zh3spnz9wv2wns5x9mv0";
const body = (publicSide: string) => "01" + "03" + "00".repeat(200) + publicSide + "00".repeat(2546 - 258);
const block = (txs: unknown[]) => ({ version: 1, header: { height: 7, time: 1000, prev_hash: "p", proposer_pub_key: "v" }, txs, hash: "h", proposer_sig: "s" }) as never;

describe("shielded-pool transactions in the wallet's activity", () => {
  it("reads the public amounts and the account of a body", () => {
    expect(shieldV2PublicSide(body(PUBLIC_SIDE))).toEqual({ vIn: 0, vOut: 120, account: RECEIVER });
    expect(shieldV2PublicSide("zz")).toBeNull();
    expect(shieldV2PublicSide(undefined)).toBeNull();
    expect(shieldV2PublicSide(body(PUBLIC_SIDE).slice(0, 400))).toBeNull();
  });
  it("an unshield is a receipt from the pool to its rouge1 address", () => {
    const [{ tx }] = parseNodeBlocks([block([{ version: 1, tx_type: "unshield_v2", nonce: 0, fee: 0, payload: { shield_v2_body: body(PUBLIC_SIDE) } }])]);
    expect(tx).toMatchObject({ type: "transfer", from: SHIELDED_POOL_LABEL, to: RECEIVER, amount: 120, symbol: "XRGE", memo: "Unshield" });
  });
  it("a shield is a payment from its account to the pool; a private transfer is not listed", () => {
    const vIn500 = "0088526a74000000" + "0000000000000000" + "00ca9a3b00000000" + "11".repeat(32);
    const out = parseNodeBlocks([block([
      { version: 1, tx_type: "shield_v2", from_pub_key: "abcd", nonce: 1, fee: 0, payload: { shield_v2_body: body(vIn500) } },
      { version: 1, tx_type: "shielded_transfer_v2", nonce: 0, fee: 0, payload: { shield_v2_body: body(PUBLIC_SIDE) } },
    ])]);
    expect(out.length).toBe(1);
    expect(out[0].tx).toMatchObject({ from: "abcd", to: SHIELDED_POOL_LABEL, amount: 500, memo: "Shield" });
  });
});
