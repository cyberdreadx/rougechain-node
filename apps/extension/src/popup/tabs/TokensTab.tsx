import { useMemo, useState } from "react";
import { Plus, RefreshCw, Search } from "lucide-react";
import type { UnifiedWallet } from "../../lib/unified-wallet";
import { invalidate } from "../../lib/api-cache";
import { getActiveNetwork } from "../../lib/network";
import { signAndPostV2 } from "../../lib/tx-signer";
import { MASKED_AMOUNT, useHideBalances, usePrices, useRougeAddress, useTokenMetadata, useWalletData } from "../wallet/data";
import { describeAsset, formatUnitPrice } from "../wallet/format";
import { Sheet, toast, TokenIcon } from "../wallet/ui";

interface Props {
    wallet: UnifiedWallet;
}

/** The node charges a fixed fee for creating a token, whatever the request says. */
const TOKEN_CREATION_FEE = 100;

function CreateTokenSheet({ wallet, xrge, taken, onClose, onCreated }: { wallet: UnifiedWallet; xrge: number; taken: Set<string>; onClose: () => void; onCreated: () => void }) {
    const [name, setName] = useState("");
    const [symbol, setSymbol] = useState("");
    const [supply, setSupply] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);

    const create = async () => {
        setError("");
        const sym = symbol.trim().toUpperCase();
        if (!name.trim()) return setError("Give the token a name.");
        if (!/^[A-Z0-9]{2,10}$/.test(sym)) return setError("The symbol is 2 to 10 letters or digits.");
        if (taken.has(sym)) return setError(`${sym} already exists on this network.`);
        if (!/^\d+$/.test(supply.trim())) return setError("The supply is a whole number.");
        const total = Number(supply.trim());
        if (!Number.isSafeInteger(total) || total <= 0) return setError("That supply is out of range.");
        if (xrge < TOKEN_CREATION_FEE) return setError(`Creating a token costs ${TOKEN_CREATION_FEE} XRGE; this wallet has ${xrge.toLocaleString()}.`);
        setBusy(true);
        try {
            // Signed in the popup with the account's next nonce (the node requires it here).
            await signAndPostV2(wallet, "/v2/token/create", { type: "create_token", token_name: name.trim(), token_symbol: sym, initial_supply: total }, { withNonce: true });
            invalidate("tokens");
            invalidate("balance");
            toast.success(`${sym} created`, "The whole supply arrives in this wallet with the next block.");
            onCreated();
        } catch (e) {
            setError(e instanceof Error ? e.message : "The token was not created.");
        } finally {
            setBusy(false);
        }
    };

    return (
        <Sheet title="Create a token" onClose={onClose}>
            <form
                className="form"
                onSubmit={(e) => {
                    e.preventDefault();
                    void create();
                }}
            >
                <label className="field">
                    Name
                    <input className="input" placeholder="My Token" maxLength={40} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
                </label>
                <label className="field">
                    Symbol
                    <input className="input" placeholder="MTK" maxLength={10} autoComplete="off" value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase())} />
                </label>
                <label className="field">
                    Total supply
                    <input className="input" inputMode="numeric" placeholder="1000000" autoComplete="off" value={supply} onChange={(e) => setSupply(e.target.value)} />
                </label>
                <p className="notice">
                    Costs {TOKEN_CREATION_FEE} XRGE. The whole supply goes to this wallet. The name and symbol cannot be changed afterwards.
                </p>
                {error && (
                    <p className="form-error" role="alert">
                        {error}
                    </p>
                )}
                <button type="submit" className="btn block" disabled={busy || !name.trim() || !symbol.trim() || !supply.trim()}>
                    {busy ? "Signing…" : "Create token"}
                </button>
            </form>
        </Sheet>
    );
}

export default function TokensTab({ wallet }: Props) {
    const network = getActiveNetwork();
    const { full: address } = useRougeAddress(wallet.signingPublicKey);
    const data = useWalletData(wallet.signingPublicKey, address, network);
    const metadata = useTokenMetadata(network);
    const prices = usePrices(network);
    const { hidden } = useHideBalances();
    const [query, setQuery] = useState("");
    const [creating, setCreating] = useState(false);

    const held = useMemo(() => new Map(data.balances.map((b) => [b.symbol, b.balance])), [data.balances]);
    const xrge = held.get("XRGE") ?? 0;
    const tokens = useMemo(() => {
        const q = query.trim().toLowerCase();
        return Object.values(metadata)
            .filter((t) => !q || t.symbol.toLowerCase().includes(q) || (t.name ?? "").toLowerCase().includes(q))
            .sort((a, b) => Number(b.symbol === "XRGE") - Number(a.symbol === "XRGE") || Number((held.get(b.symbol) ?? 0) > 0) - Number((held.get(a.symbol) ?? 0) > 0) || a.symbol.localeCompare(b.symbol));
    }, [metadata, query, held]);
    const loaded = Object.keys(metadata).length > 0;

    return (
        <>
            <div className="view">
                <section className="panel">
                    <div className="panel-head">
                        <h2>Tokens on RougeChain</h2>
                        <button type="button" className="icon-btn" aria-label="Refresh" onClick={data.refresh} disabled={data.refreshing}>
                            <RefreshCw size={14} className={data.refreshing ? "spin" : ""} />
                        </button>
                    </div>
                    <label className="field" style={{ position: "relative", marginBottom: 4 }}>
                        <span className="sr-only">Search tokens</span>
                        <Search size={14} style={{ position: "absolute", left: 11, top: 13, color: "var(--muted)" }} aria-hidden="true" />
                        <input className="input" style={{ paddingLeft: 32 }} placeholder="Search by name or symbol" value={query} onChange={(e) => setQuery(e.target.value)} />
                    </label>
                    {!loaded ? (
                        <p className="form-hint" style={{ marginTop: 10 }}>
                            Loading tokens…
                        </p>
                    ) : tokens.length === 0 ? (
                        <div className="empty-state">
                            <h3>No token matches</h3>
                            <p>Check the spelling, or create it.</p>
                        </div>
                    ) : (
                        <ul className="asset-rows">
                            {tokens.map((t) => {
                                const balance = held.get(t.symbol) ?? 0;
                                const d = describeAsset(t.symbol, balance, prices.perRaw[t.symbol]);
                                const unit = prices.perRaw[t.symbol] ? prices.perRaw[t.symbol] * 10 ** (t.decimals ?? 0) : null;
                                return (
                                    <li key={t.symbol}>
                                        <TokenIcon symbol={t.symbol} image={t.image} />
                                        <span className="asset-name">
                                            <strong>{t.symbol}</strong>
                                            <small>{t.symbol === "XRGE" ? "RougeCoin" : t.name}</small>
                                        </span>
                                        <span className="asset-amount">
                                            {balance > 0 ? <strong className="mono">{hidden ? MASKED_AMOUNT : d.balance}</strong> : <small>not held</small>}
                                            {unit !== null && <small className="mono">{formatUnitPrice(unit)} each</small>}
                                        </span>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                </section>
                <button type="button" className="btn line block" onClick={() => setCreating(true)}>
                    <Plus size={15} aria-hidden="true" /> Create a token
                </button>
            </div>
            {creating && (
                <CreateTokenSheet
                    wallet={wallet}
                    xrge={xrge}
                    taken={new Set(Object.keys(metadata).map((s) => s.toUpperCase()))}
                    onClose={() => setCreating(false)}
                    onCreated={() => {
                        setCreating(false);
                        data.refresh();
                    }}
                />
            )}
        </>
    );
}
