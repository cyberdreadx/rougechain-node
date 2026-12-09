import { useMemo, useState } from "react";
import { Check } from "lucide-react";
import type { UnifiedWallet } from "../../lib/unified-wallet";
import { formatAddress } from "../../lib/address";
import { invalidate } from "../../lib/api-cache";
import type { WalletBalance } from "../../lib/pqc-wallet";
import { signAndPostV2 } from "../../lib/tx-signer";
import { displayAmount, maxFractionDigits, maxSendable, parseAmount, parseRecipient, resolveRecipient, WALLET_TRANSFER_FEE } from "./send";
import { Sheet, TokenIcon } from "./ui";

interface Props {
    wallet: UnifiedWallet;
    balances: WalletBalance[];
    images: Record<string, unknown>;
    initialSymbol?: string;
    networkLabel: string;
    onClose: () => void;
    onSent: () => void;
}

type Step =
    | { name: "form" }
    | { name: "review"; recipientKey: string; shown: string; raw: number }
    | { name: "sent"; shown: string; raw: number };

export function SendSheet({ wallet, balances, images, initialSymbol, networkLabel, onClose, onSent }: Props) {
    const [symbol, setSymbol] = useState(initialSymbol && balances.some((b) => b.symbol === initialSymbol) ? initialSymbol : (balances[0]?.symbol ?? "XRGE"));
    const [to, setTo] = useState("");
    const [amount, setAmount] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const [step, setStep] = useState<Step>({ name: "form" });
    const balance = useMemo(() => balances.find((b) => b.symbol === symbol)?.balance ?? 0, [balances, symbol]);
    const decimals = maxFractionDigits(symbol);

    const review = async () => {
        setError("");
        const r = parseRecipient(to);
        if (!r.valid) return setError(r.error);
        const a = parseAmount(amount, symbol, balances);
        if (!a.valid) return setError(a.error);
        setBusy(true);
        try {
            const recipientKey = r.isRouge ? await resolveRecipient(r.address) : r.address;
            if (recipientKey === wallet.signingPublicKey) throw new Error("That is this wallet's own address.");
            setStep({ name: "review", recipientKey, shown: r.isRouge ? r.address : `${r.address.slice(0, 16)}…${r.address.slice(-8)}`, raw: a.raw });
        } catch (e) {
            setError(e instanceof Error ? e.message : "Could not check the recipient.");
        } finally {
            setBusy(false);
        }
    };

    const confirm = async () => {
        if (step.name !== "review" || busy) return;
        setError("");
        setBusy(true);
        try {
            // Signed in the popup with the account's next nonce and the network's chain id
            // (lib/tx-signer), so the transfer cannot be replayed or moved to the other network.
            await signAndPostV2(wallet, "/v2/transfer", { type: "transfer", to: step.recipientKey, amount: step.raw, fee: WALLET_TRANSFER_FEE, token: symbol }, { withNonce: true });
            invalidate("balance");
            invalidate("blocks");
            invalidate("tokens");
            setStep({ name: "sent", shown: step.shown, raw: step.raw });
            onSent();
        } catch (e) {
            setError(e instanceof Error ? e.message : "The transfer was not accepted.");
        } finally {
            setBusy(false);
        }
    };

    if (step.name === "sent") {
        return (
            <Sheet title="Sent" onClose={onClose}>
                <div className="sent-mark">
                    <Check size={26} />
                </div>
                <div className="empty-state">
                    <h3>
                        {displayAmount(step.raw, symbol)} {symbol} sent
                    </h3>
                    <p className="mono">to {step.shown.startsWith("rouge1") ? formatAddress(step.shown) : step.shown}</p>
                    <p style={{ marginTop: 8 }}>It appears in your activity once the next block includes it.</p>
                </div>
                <button type="button" className="btn block" onClick={onClose}>
                    Done
                </button>
            </Sheet>
        );
    }

    if (step.name === "review") {
        return (
            <Sheet title="Review" onClose={() => setStep({ name: "form" })}>
                <dl className="review-list">
                    <div>
                        <dt>Send</dt>
                        <dd>
                            <strong>
                                {displayAmount(step.raw, symbol)} {symbol}
                            </strong>
                        </dd>
                    </div>
                    <div>
                        <dt>To</dt>
                        <dd className="mono">{step.shown}</dd>
                    </div>
                    <div>
                        <dt>Network</dt>
                        <dd>RougeChain {networkLabel}</dd>
                    </div>
                    <div>
                        <dt>Network fee</dt>
                        <dd>{WALLET_TRANSFER_FEE} XRGE</dd>
                    </div>
                </dl>
                <p className="notice warning">A transfer cannot be undone. Check the address before you send.</p>
                {error && (
                    <p className="form-error" role="alert">
                        {error}
                    </p>
                )}
                <div className="actions">
                    <button type="button" className="btn line" disabled={busy} onClick={() => setStep({ name: "form" })}>
                        Back
                    </button>
                    <button type="button" className="btn" disabled={busy} onClick={confirm}>
                        {busy ? "Signing…" : "Send"}
                    </button>
                </div>
            </Sheet>
        );
    }

    return (
        <Sheet title="Send" onClose={onClose}>
            <form
                className="form"
                onSubmit={(e) => {
                    e.preventDefault();
                    void review();
                }}
            >
                <label className="field">
                    Asset
                    <span className="asset-picker">
                        <TokenIcon symbol={symbol} image={images[symbol]} />
                        <select className="input" value={symbol} onChange={(e) => { setSymbol(e.target.value); setAmount(""); setError(""); }}>
                            {balances.map((b) => (
                                <option key={b.symbol} value={b.symbol}>
                                    {b.symbol} — {displayAmount(b.balance, b.symbol)} available
                                </option>
                            ))}
                        </select>
                    </span>
                </label>
                <label className="field">
                    To
                    <textarea className="input" rows={3} placeholder="rouge1…" spellCheck={false} autoComplete="off" value={to} onChange={(e) => setTo(e.target.value)} />
                </label>
                <label className="field">
                    <span className="field-row">
                        Amount
                        <button type="button" className="inline-link" onClick={() => setAmount(maxSendable(symbol, balances))}>
                            Max {displayAmount(Math.max(0, symbol === "XRGE" ? balance - WALLET_TRANSFER_FEE : balance), symbol)}
                        </button>
                    </span>
                    <input className="input" inputMode={decimals > 0 ? "decimal" : "numeric"} placeholder={decimals > 0 ? "0.00" : "0"} autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} />
                </label>
                <p className="form-hint">
                    Network fee: {WALLET_TRANSFER_FEE} XRGE.{decimals === 0 ? ` ${symbol} is sent in whole numbers.` : ""}
                </p>
                {error && (
                    <p className="form-error" role="alert">
                        {error}
                    </p>
                )}
                <button type="submit" className="btn block" disabled={busy || !to.trim() || !amount.trim()}>
                    {busy ? "Checking…" : "Review"}
                </button>
            </form>
        </Sheet>
    );
}
