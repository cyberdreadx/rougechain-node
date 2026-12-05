/**
 * "Buy with card" panel and its session client. The session service and Coinbase are mocked:
 * no test makes a real request.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_USD, MIN_USD, depositFactory, onrampApi, onrampEnabled, parseUsdInput, requestDepositSession, requestOnrampUrl } from "./session";
import { depositAddress, factoryRef, isEvmAddress, isRecipient } from "./deposit-address";

const BASE = "0xc0dca68efdcc63ad109b301585b4b8e38cae344e";
// Same reference vectors as services/onramp and scripts/deposit-sweeper-core (computed with ethers v6).
const REF = { factory: "0x1111111111111111111111111111111111111111", implementation: "0x2222222222222222222222222222222222222222" } as const;
const PUBKEY = "ab".repeat(1952);
const DEPOSIT = "0x6379f5876004d17c3c3d583c8baf45a01f16b44d";
// A factory with its real derived implementation, for the panel (which derives it from the factory).
const LIVE = { factory: "0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0", implementation: "0x75537828f2ce51be7289709686a69cbfdbb714f1" } as const;
const LIVE_DEPOSIT = depositAddress(LIVE, PUBKEY, "0xc0dca68efdcc63ad109b301585b4b8e38cae344e");
const PAY = "https://pay.coinbase.com/buy/select-asset?sessionToken=abc";

const walletState = vi.hoisted(() => ({ value: { status: "unlocked", network: "mainnet", publicKey: "ab".repeat(1952), wallet: { mnemonic: "test words" } } as Record<string, unknown> }));
const baseState = vi.hoisted(() => ({ value: { address: null as string | null, ready: true, hasAccount: true } }));
vi.mock("../wallet/WalletProvider", () => ({ useWallet: () => walletState.value }));
vi.mock("../wallet/BaseWallet", () => ({ useBaseAddress: () => baseState.value }));

import { OnrampPanel } from "./OnrampPanel";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("session client", () => {
  it("is off unless the flag is set, and never on testnet", () => {
    expect(onrampEnabled("mainnet")).toBe(false);
    vi.stubEnv("VITE_ONRAMP_ENABLED", "true");
    expect(onrampEnabled("mainnet")).toBe(true);
    expect(onrampEnabled("testnet")).toBe(false);
  });

  it("uses the default endpoint, or the override without a trailing slash", () => {
    expect(onrampApi()).toBe("https://api.rougechain.io/api/onramp");
    vi.stubEnv("VITE_ONRAMP_API", "https://example.test/onramp/");
    expect(onrampApi()).toBe("https://example.test/onramp");
  });

  it("parses dollar amounts within the limits", () => {
    expect(parseUsdInput(" 50 ")).toEqual({ ok: true, value: 50 });
    expect(parseUsdInput("49.99")).toEqual({ ok: true, value: 49.99 });
    expect(parseUsdInput(String(MIN_USD))).toEqual({ ok: true, value: MIN_USD });
    expect(parseUsdInput(String(MAX_USD))).toEqual({ ok: true, value: MAX_USD });
    expect(parseUsdInput("")).toEqual({ ok: false, reason: "empty" });
    expect(parseUsdInput("4.99")).toEqual({ ok: false, reason: "min" });
    expect(parseUsdInput(String(MAX_USD + 1))).toEqual({ ok: false, reason: "max" });
    for (const bad of ["abc", "1e3", "-5", "10.999", "5,00", "$50"]) expect(parseUsdInput(bad)).toEqual({ ok: false, reason: "format" });
  });

  it("posts the address and amount, and returns the Coinbase URL", async () => {
    const f = vi.fn(async () => json(200, { url: PAY }));
    expect(await requestOnrampUrl(BASE, 50, f as unknown as typeof fetch)).toEqual({ ok: true, url: PAY });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.rougechain.io/api/onramp/session");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ address: BASE, amountUsd: "50.00" });
  });

  it("refuses a URL that is not Coinbase's pay page", async () => {
    for (const url of ["https://pay.coinbase.com.evil.io/x", "http://pay.coinbase.com/x", "javascript:alert(1)", "not a url", 42, undefined]) {
      const f = vi.fn(async () => json(200, { url }));
      expect(await requestOnrampUrl(BASE, 50, f as unknown as typeof fetch)).toEqual({ ok: false, error: "provider" });
    }
  });

  it("maps failures to a small set of errors", async () => {
    const run = (r: () => Promise<Response>) => requestOnrampUrl(BASE, 50, vi.fn(r) as unknown as typeof fetch);
    expect(await run(async () => json(429, {}))).toEqual({ ok: false, error: "rate_limited" });
    expect(await run(async () => json(502, {}))).toEqual({ ok: false, error: "provider" });
    expect(await run(async () => json(400, {}))).toEqual({ ok: false, error: "rejected" });
    expect(await run(async () => new Response("<html>", { status: 200 }))).toEqual({ ok: false, error: "provider" });
    expect(
      await run(async () => {
        throw new TypeError("offline");
      }),
    ).toEqual({ ok: false, error: "network" });
  });
});

describe("deposit-address mode", () => {
  it("derives the same address as the contract, the service and the sweeper", () => {
    expect(depositAddress(REF, PUBKEY, BASE)).toBe(DEPOSIT);
    expect(depositAddress(REF, "00".repeat(1951) + "01", BASE)).toBe("0xd61c2c130992bcfd243f81dbb77d78103ea5ac18");
  });

  it("recognises a recipient key and an address", () => {
    expect(isRecipient(PUBKEY)).toBe(true);
    for (const bad of ["ab".repeat(1951), PUBKEY.toUpperCase(), `0x${PUBKEY.slice(2)}`, 5, null]) expect(isRecipient(bad)).toBe(false);
    expect(isEvmAddress(BASE)).toBe(true);
    for (const bad of [`0x${"0".repeat(40)}`, "0x12", "nope", undefined]) expect(isEvmAddress(bad)).toBe(false);
  });

  it("derives the implementation from the factory (same vectors as the service and sweeper)", () => {
    expect(factoryRef("0x1111111111111111111111111111111111111111").implementation.toLowerCase()).toBe("0x15452ec016c4dc8c549e7fe6ff4b26324ea8b7a4");
    expect(factoryRef("0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0").implementation.toLowerCase()).toBe("0x75537828f2ce51be7289709686a69cbfdbb714f1");
  });

  it("is on only when the factory is configured", () => {
    expect(depositFactory()).toBeNull();
    vi.stubEnv("VITE_ONRAMP_FACTORY", LIVE.factory);
    expect(depositFactory()?.implementation.toLowerCase()).toBe(LIVE.implementation);
    vi.stubEnv("VITE_ONRAMP_FACTORY", "not-an-address");
    expect(depositFactory()).toBeNull();
  });

  const answer = (over: Record<string, unknown> = {}) => json(200, { url: PAY, depositAddress: DEPOSIT, factory: REF.factory, implementation: REF.implementation, ...over });

  it("sends the recipient and refund address and accepts a matching answer", async () => {
    const f = vi.fn(async () => answer());
    expect(await requestDepositSession(REF, PUBKEY, BASE, 50, f as unknown as typeof fetch)).toEqual({ ok: true, url: PAY, depositAddress: DEPOSIT });
    const [, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ recipient: PUBKEY, refundTo: BASE, amountUsd: "50.00" });
  });

  it("refuses an answer whose deposit address, factory or implementation differ from its own", async () => {
    for (const over of [{ depositAddress: "0xd61c2c130992bcfd243f81dbb77d78103ea5ac18" }, { depositAddress: undefined }, { factory: "0x3333333333333333333333333333333333333333" }, { implementation: "0x3333333333333333333333333333333333333333" }]) {
      const f = vi.fn(async () => answer(over));
      expect(await requestDepositSession(REF, PUBKEY, BASE, 50, f as unknown as typeof fetch)).toEqual({ ok: false, error: "mismatch" });
    }
  });

  it("never calls the service with a malformed recipient or refund address", async () => {
    const f = vi.fn();
    expect(await requestDepositSession(REF, "abcd", BASE, 50, f as unknown as typeof fetch)).toEqual({ ok: false, error: "rejected" });
    expect(await requestDepositSession(REF, PUBKEY, "0x12", 50, f as unknown as typeof fetch)).toEqual({ ok: false, error: "rejected" });
    expect(f).not.toHaveBeenCalled();
  });
});

describe("OnrampPanel", () => {
  const show = () =>
    render(
      <MemoryRouter>
        <OnrampPanel />
      </MemoryRouter>,
    );

  beforeEach(() => {
    walletState.value = { status: "unlocked", network: "mainnet", publicKey: PUBKEY, wallet: { mnemonic: "test words" } };
    baseState.value = { address: BASE, ready: true, hasAccount: true };
    vi.stubEnv("VITE_ONRAMP_ENABLED", "true");
  });

  it("renders nothing with the flag off", () => {
    vi.stubEnv("VITE_ONRAMP_ENABLED", "");
    const { container } = show();
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing on testnet", () => {
    walletState.value = { ...walletState.value, network: "testnet" };
    const { container } = show();
    expect(container).toBeEmptyDOMElement();
  });

  it("asks for a wallet when there is no Base address", () => {
    walletState.value = { status: "none", network: "mainnet", wallet: null };
    baseState.value = { address: null, ready: true, hasAccount: false };
    show();
    expect(screen.getByRole("heading", { name: /Buy with card/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Open wallet/ })).toHaveAttribute("href", "/wallet");
    expect(screen.queryByRole("button", { name: /Pay with Coinbase/ })).not.toBeInTheDocument();
  });

  it("shows the destination address and rejects a bad amount without calling the service", async () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    const open = vi.fn();
    vi.stubGlobal("open", open);
    show();
    expect(screen.getByText(BASE)).toBeInTheDocument();
    const input = screen.getByLabelText("Amount in US dollars");
    await userEvent.clear(input);
    await userEvent.type(input, "2");
    await userEvent.click(screen.getByRole("button", { name: /Pay with Coinbase/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The minimum is $5.");
    expect(f).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it("opens Coinbase in the new tab and shows the next steps", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(200, { url: PAY })));
    const tab = { opener: {} as unknown, location: { href: "" }, close: vi.fn() };
    vi.stubGlobal("open", vi.fn(() => tab));
    show();
    await userEvent.click(screen.getByRole("button", { name: "$100" }));
    await userEvent.click(screen.getByRole("button", { name: /Pay with Coinbase/ }));
    expect(await screen.findByText(/Coinbase opened in a new tab/)).toBeInTheDocument();
    expect(tab.location.href).toBe(PAY);
    expect(tab.opener).toBeNull();
    expect(screen.getByRole("link", { name: /Open the bridge/ })).toHaveAttribute("href", "/bridge");
    expect(screen.getByRole("link", { name: /Open the swap/ })).toHaveAttribute("href", "/swap?tokenIn=qUSDC&tokenOut=XRGE");
    expect(screen.getByText(/small amount of ETH on Base/)).toBeInTheDocument();
  });

  it("deposit-address mode: sends the wallet's key, shows the automatic steps and no bridge step", async () => {
    vi.stubEnv("VITE_ONRAMP_FACTORY", LIVE.factory);
    const f = vi.fn(async () => json(200, { url: PAY, depositAddress: LIVE_DEPOSIT, factory: LIVE.factory, implementation: LIVE.implementation }));
    vi.stubGlobal("fetch", f);
    const tab = { opener: {} as unknown, location: { href: "" }, close: vi.fn() };
    vi.stubGlobal("open", vi.fn(() => tab));
    show();
    expect(screen.getByText(/deposit address made for your wallet/)).toBeInTheDocument();
    expect(screen.queryByText(BASE)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Pay with Coinbase/ }));
    expect(await screen.findByText(/bridged automatically/)).toBeInTheDocument();
    expect(JSON.parse((f.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toEqual({ recipient: PUBKEY, refundTo: BASE, amountUsd: "50.00" });
    expect(tab.location.href).toBe(PAY);
    expect(screen.queryByRole("link", { name: /Open the bridge/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/small amount of ETH on Base/)).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Open the swap/ })).toHaveAttribute("href", "/swap?tokenIn=qUSDC&tokenOut=XRGE");
    expect(screen.getByText(/only your own Base address can take the USDC back/)).toBeInTheDocument();
    // The buyer is shown the address to compare with the one Coinbase displays.
    expect(screen.getByText(LIVE_DEPOSIT)).toBeInTheDocument();
    expect(screen.getByText(/It must be exactly this one/)).toBeInTheDocument();
  });

  it("deposit-address mode: a wrong address from the service opens nothing", async () => {
    vi.stubEnv("VITE_ONRAMP_FACTORY", LIVE.factory);
    vi.stubGlobal("fetch", vi.fn(async () => json(200, { url: PAY, depositAddress: DEPOSIT, factory: LIVE.factory, implementation: LIVE.implementation })));
    const tab = { opener: {} as unknown, location: { href: "" }, close: vi.fn() };
    vi.stubGlobal("open", vi.fn(() => tab));
    show();
    await userEvent.click(screen.getByRole("button", { name: /Pay with Coinbase/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("could not be verified");
    expect(tab.close).toHaveBeenCalled();
    expect(tab.location.href).toBe("");
  });

  it("deposit-address mode: asks for the wallet when its key is not available", () => {
    vi.stubEnv("VITE_ONRAMP_FACTORY", LIVE.factory);
    walletState.value = { ...walletState.value, publicKey: null };
    show();
    expect(screen.getByRole("link", { name: /Open wallet/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Pay with Coinbase/ })).not.toBeInTheDocument();
  });

  it("offers a link when the browser blocks the new tab", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(200, { url: PAY })));
    vi.stubGlobal("open", vi.fn(() => null));
    show();
    await userEvent.click(screen.getByRole("button", { name: /Pay with Coinbase/ }));
    expect(await screen.findByText(/blocked the new tab/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Open Coinbase/ })).toHaveAttribute("href", PAY);
  });

  it("closes the blank tab and reports the error when the service fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(429, {})));
    const tab = { opener: {} as unknown, location: { href: "" }, close: vi.fn() };
    vi.stubGlobal("open", vi.fn(() => tab));
    show();
    await userEvent.click(screen.getByRole("button", { name: /Pay with Coinbase/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Too many attempts");
    expect(tab.close).toHaveBeenCalled();
    expect(tab.location.href).toBe("");
    expect(screen.getByRole("button", { name: /Pay with Coinbase/ })).toBeEnabled();
  });
});
