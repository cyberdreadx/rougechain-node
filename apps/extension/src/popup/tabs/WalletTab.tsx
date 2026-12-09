import { useMemo, useState } from "react";
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, Coins, Droplets, Eye, EyeOff, Plus, RefreshCw, Send, Shield } from "lucide-react";
import BaseBalances from "../components/BaseBalances";
import type { UnifiedWallet } from "../../lib/unified-wallet";
import { formatIdentity } from "../../lib/address";
import { getActiveNetwork } from "../../lib/network";
import { claimFaucet, formatTimestamp, getActiveNotes, type WalletTransaction } from "../../lib/pqc-wallet";
import { MASKED_AMOUNT, useHideBalances, usePrices, useRougeAddress, useTokenMetadata, useWalletData } from "../wallet/data";
import { describeAsset, formatUsd } from "../wallet/format";
import { displayAmount } from "../wallet/send";
import { openShieldTab } from "../../shield/open";
import { ReceiveSheet } from "../wallet/ReceiveSheet";
import { SendSheet } from "../wallet/SendSheet";
import { CopyText, toast, TokenIcon } from "../wallet/ui";

interface Props {
    wallet: UnifiedWallet;
    onUpdate: (w: UnifiedWallet) => void;
}

// Prices come from the node only (XRGE, its pools, qUSDC at $1). ETH and BTC spot prices would
// need a third-party service, so qETH and qBTC show their amount without a dollar value.

const TX_LABELS: Record<string, string> = {
    send: "Sent",
    receive: "Received",
    swap: "Swap",
    create_token: "Token created",
    fee: "Fee earned",
};

function TxIcon({ type }: { type: WalletTransaction["type"] }) {
    if (type === "send") return <ArrowUpRight size={15} aria-hidden="true" />;
    if (type === "receive") return <ArrowDownLeft size={15} aria-hidden="true" />;
    if (type === "swap") return <ArrowLeftRight size={15} aria-hidden="true" />;
    if (type === "create_token") return <Plus size={15} aria-hidden="true" />;
    return <Coins size={15} aria-hidden="true" />;
}

function txAmount(tx: WalletTransaction): string {
    const n = Number(tx.amount);
    return Number.isFinite(n) ? displayAmount(n, tx.symbol) : tx.amount;
}

export default function WalletTab({ wallet }: Props) {
    const network = getActiveNetwork();
    const isMainnet = network === "mainnet";
    const networkLabel = isMainnet ? "Mainnet" : "Testnet";
    const site = isMainnet ? "https://rougechain.io" : "https://testnet.rougechain.io";
    const { full: address } = useRougeAddress(wallet.signingPublicKey);
    const data = useWalletData(wallet.signingPublicKey, address, network);
    const metadata = useTokenMetadata(network);
    const prices = usePrices(network);
    const { hidden, toggle } = useHideBalances();
    const [sheet, setSheet] = useState<null | "send" | "receive">(null);
    const [sendSymbol, setSendSymbol] = useState<string | undefined>();
    const [faucetBusy, setFaucetBusy] = useState(false);
    const [txLimit, setTxLimit] = useState(8);

    // `metadata` is a dependency: loading it fills the decimals cache that describeAsset reads.
    const assets = useMemo(
        () =>
            data.balances.map((b) => ({
                b,
                d: describeAsset(b.symbol, b.balance, prices.perRaw[b.symbol]),
                image: metadata[b.symbol]?.image ?? null,
            })),
        [data.balances, prices.perRaw, metadata],
    );
    const total = assets.some((a) => a.d.usd !== null) ? assets.reduce((s, a) => s + (a.d.usd ?? 0), 0) : null;
    const xrge = data.balances.find((b) => b.symbol === "XRGE")?.balance ?? 0;
    const notes = useMemo(() => getActiveNotes(wallet.signingPublicKey), [wallet.signingPublicKey]);
    const images = useMemo(() => Object.fromEntries(Object.entries(metadata).map(([k, v]) => [k, v.image])), [metadata]);

    const faucet = async () => {
        setFaucetBusy(true);
        try {
            await claimFaucet(wallet.signingPublicKey);
            toast.success("Test XRGE is on its way", "It arrives with the next block.");
            for (const ms of [1500, 4000]) window.setTimeout(data.refresh, ms);
        } catch (e) {
            toast.error("The faucet did not pay out", e instanceof Error ? e.message : undefined);
        } finally {
            setFaucetBusy(false);
        }
    };

    return (
        <>
            <div className="view">
                <section className="panel balance-card" aria-labelledby="balance-title">
                    <div className="panel-head">
                        <p id="balance-title" className="eyebrow">
                            <span>
                                {wallet.displayName || "My wallet"} · {networkLabel}
                            </span>
                        </p>
                        <button type="button" className="icon-btn" aria-label={hidden ? "Show balances" : "Hide balances"} aria-pressed={hidden} onClick={toggle}>
                            {hidden ? <EyeOff size={15} /> : <Eye size={15} />}
                        </button>
                    </div>
                    <div className="balance-total">
                        {!data.loaded ? <span className="muted">Loading…</span> : hidden ? `$${MASKED_AMOUNT}` : total !== null ? formatUsd(total) : `${xrge.toLocaleString()} XRGE`}
                    </div>
                    <p className="balance-sub mono">
                        {hidden ? MASKED_AMOUNT : xrge.toLocaleString()} XRGE
                        {prices.change24h !== null && !hidden && (
                            <span className={prices.change24h >= 0 ? "up" : "down"}>
                                {" "}
                                {prices.change24h >= 0 ? "+" : ""}
                                {prices.change24h.toFixed(2)}% 24h
                            </span>
                        )}
                    </p>
                    {address ? <CopyText value={address} label="address" /> : <small className="muted">Working out your address…</small>}
                    {data.error && (
                        <p className="form-error" style={{ marginTop: 8 }}>
                            The {networkLabel} node did not answer: {data.error}
                        </p>
                    )}
                </section>

                <nav className="quick-actions" aria-label="Wallet actions">
                    <button type="button" onClick={() => setSheet("send")} disabled={!data.loaded}>
                        <Send size={17} aria-hidden="true" />
                        Send
                    </button>
                    <button type="button" onClick={() => setSheet("receive")}>
                        <ArrowDownLeft size={17} aria-hidden="true" />
                        Receive
                    </button>
                    <button type="button" onClick={() => void openShieldTab()} title="Shielded payments open in a browser tab">
                        <Shield size={17} aria-hidden="true" />
                        Shield
                    </button>
                    <a href={`${site}/swap`} target="_blank" rel="noreferrer">
                        <ArrowLeftRight size={17} aria-hidden="true" />
                        Swap
                    </a>
                    {isMainnet ? (
                        <a href={`${site}/bridge`} target="_blank" rel="noreferrer">
                            <Coins size={17} aria-hidden="true" />
                            Bridge
                        </a>
                    ) : (
                        <button type="button" onClick={faucet} disabled={faucetBusy} title="Free test XRGE">
                            <Droplets size={17} aria-hidden="true" className={faucetBusy ? "spin" : ""} />
                            Faucet
                        </button>
                    )}
                </nav>

                <section className="panel" aria-labelledby="assets-title">
                    <div className="panel-head">
                        <h2 id="assets-title">Assets</h2>
                        <button type="button" className="icon-btn" aria-label="Refresh" onClick={data.refresh} disabled={data.refreshing}>
                            <RefreshCw size={14} className={data.refreshing ? "spin" : ""} />
                        </button>
                    </div>
                    {!data.loaded ? (
                        <p className="form-hint">Loading your assets…</p>
                    ) : (
                        <ul className="asset-rows">
                            {assets.map(({ b, d, image }) => (
                                <li key={b.symbol}>
                                    <button
                                        type="button"
                                        className="row"
                                        title={`Send ${b.symbol}`}
                                        onClick={() => {
                                            setSendSymbol(b.symbol);
                                            setSheet("send");
                                        }}
                                    >
                                        <TokenIcon symbol={b.symbol} image={image} />
                                        <span className="asset-name">
                                            <strong>{b.symbol}</strong>
                                            <small>{b.symbol === "XRGE" ? "RougeCoin" : (metadata[b.symbol]?.name ?? b.name)}</small>
                                        </span>
                                        <span className="asset-amount">
                                            <strong className="mono">{hidden ? MASKED_AMOUNT : d.balance}</strong>
                                            {d.usdValue && <small className="mono">{hidden ? `$${MASKED_AMOUNT}` : d.usdValue}</small>}
                                        </span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                </section>

                {notes.length > 0 && (
                    <section className="panel" aria-labelledby="notes-title">
                        <div className="panel-head">
                            <h2 id="notes-title">Shielded notes</h2>
                            <Shield size={15} className="muted" aria-hidden="true" />
                        </div>
                        <p className="form-hint" style={{ marginBottom: 8 }}>
                            {hidden ? MASKED_AMOUNT : notes.reduce((s, n) => s + n.value, 0).toLocaleString()} XRGE is held in {notes.length} private note{notes.length === 1 ? "" : "s"}. Moving
                            private funds is paused on the network; the notes stay in this wallet. Keep a copy of each.
                        </p>
                        {notes.map((n) => (
                            <CopyText key={n.nullifier} value={JSON.stringify(n)} label="note" display={`${n.value.toLocaleString()} XRGE · ${n.commitment.slice(0, 14)}…`} />
                        ))}
                    </section>
                )}

                <BaseBalances mnemonic={wallet.mnemonic} hidden={hidden} />

                <section className="panel" aria-labelledby="activity-title">
                    <div className="panel-head">
                        <h2 id="activity-title">Activity</h2>
                    </div>
                    {!data.loaded ? (
                        <p className="form-hint">Loading…</p>
                    ) : data.transactions.length === 0 ? (
                        <div className="empty-state">
                            <h3>Nothing yet</h3>
                            <p>{isMainnet ? "Transfers to and from this wallet appear here." : "Use the faucet for test XRGE; transfers appear here."}</p>
                        </div>
                    ) : (
                        <>
                            <ul className="tx-rows">
                                {data.transactions.slice(0, txLimit).map((tx, i) => (
                                    <li key={`${tx.txHash}-${i}`} className={tx.type}>
                                        <span className="tx-icon">
                                            <TxIcon type={tx.type} />
                                        </span>
                                        <div className="tx-main">
                                            <strong>{TX_LABELS[tx.type] ?? tx.type}</strong>
                                            <small title={tx.memo || undefined}>
                                                {tx.type === "send" ? "to " : tx.type === "receive" ? "from " : ""}
                                                {tx.address === "FAUCET" ? "the faucet" : formatIdentity(tx.address || "")} · {formatTimestamp(tx.timestamp)}
                                            </small>
                                        </div>
                                        <div className="tx-amount">
                                            <strong className="mono">
                                                {tx.type === "send" ? "−" : tx.type === "receive" ? "+" : ""}
                                                {hidden ? MASKED_AMOUNT : txAmount(tx)} {tx.symbol}
                                            </strong>
                                            <a className="mono" href={`${site}/block/${tx.blockIndex}`} target="_blank" rel="noreferrer">
                                                #{tx.blockIndex}
                                            </a>
                                        </div>
                                    </li>
                                ))}
                            </ul>
                            {data.transactions.length > txLimit && (
                                <button type="button" className="btn ghost small block" style={{ marginTop: 8 }} onClick={() => setTxLimit((l) => l + 20)}>
                                    Show more
                                </button>
                            )}
                        </>
                    )}
                </section>
            </div>

            {sheet === "send" && (
                <SendSheet
                    key={`send-${sendSymbol ?? "XRGE"}`}
                    wallet={wallet}
                    balances={data.balances}
                    images={images}
                    initialSymbol={sendSymbol}
                    networkLabel={networkLabel}
                    onClose={() => {
                        setSheet(null);
                        setSendSymbol(undefined);
                    }}
                    onSent={data.refresh}
                />
            )}
            {sheet === "receive" && <ReceiveSheet address={address} publicKey={wallet.signingPublicKey} networkLabel={networkLabel} onClose={() => setSheet(null)} />}
        </>
    );
}
