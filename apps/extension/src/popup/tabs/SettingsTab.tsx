import { useEffect, useMemo, useState } from "react";
import { Check, Download, ExternalLink, Eye, EyeOff, Lock, Trash2, X } from "lucide-react";
import type { UnifiedWallet } from "../../lib/unified-wallet";
import { deriveEvmAccount } from "../../lib/evm-wallet";
import { clearUnifiedWallet, exportWalletBackup, getVaultSettings, hasEncryptedWallet, listVaultWallets, lockUnifiedWallet, saveVaultSettings, setActiveWallet } from "../../lib/unified-wallet";
import { invalidateAll } from "../../lib/api-cache";
import { getActiveNetwork, getCustomNodeUrl, setActiveNetwork, setCustomNodeUrl, type NetworkType } from "../../lib/network";
import { useRougeAddress } from "../wallet/data";
import { CopyText, toast } from "../wallet/ui";

interface Props {
    wallet: UnifiedWallet;
    onLock: () => void;
    onDisconnect: () => void;
    onSwitch?: (wallet: UnifiedWallet) => void;
}

const SITE_KEYS = ["rougechain-connected-sites", "rougechain-evm-origins"] as const;
const parseList = (v: unknown): unknown[] => {
    try {
        return typeof v === "string" ? JSON.parse(v) : [];
    } catch {
        return [];
    }
};

export default function SettingsTab({ wallet, onLock, onDisconnect, onSwitch }: Props) {
    const [nodeUrl, setNodeUrl] = useState(getCustomNodeUrl());
    const network = getActiveNetwork();
    const [autoLock, setAutoLock] = useState(getVaultSettings().autoLockMinutes);
    const [showExport, setShowExport] = useState(false);
    const [backupPassword, setBackupPassword] = useState("");
    const [backupBusy, setBackupBusy] = useState(false);
    const [backupError, setBackupError] = useState("");
    const [showPhrase, setShowPhrase] = useState(false);
    const [confirmRemove, setConfirmRemove] = useState(false);
    const evmAccount = useMemo(() => deriveEvmAccount(wallet.mnemonic), [wallet.mnemonic]);
    const { full: address } = useRougeAddress(wallet.signingPublicKey);
    const wallets = listVaultWallets();

    // Sites allowed to talk to the wallet (the RougeChain provider and the EVM provider). Any
    // https site can ASK to connect; only the ones approved here can request signatures.
    const [connectedSites, setConnectedSites] = useState<string[]>([]);
    const loadConnectedSites = () => {
        chrome.storage.local.get([...SITE_KEYS], (data) => {
            const rc = (parseList(data[SITE_KEYS[0]]) as { origin: string }[]).map((s) => s.origin);
            const evm = parseList(data[SITE_KEYS[1]]) as string[];
            setConnectedSites([...new Set([...rc, ...evm])].sort());
        });
    };
    useEffect(loadConnectedSites, []);
    const disconnectSite = (origin: string) => {
        chrome.storage.local.get([...SITE_KEYS], (data) => {
            const rc = (parseList(data[SITE_KEYS[0]]) as { origin: string }[]).filter((s) => s.origin !== origin);
            const evm = (parseList(data[SITE_KEYS[1]]) as string[]).filter((o) => o !== origin);
            chrome.storage.local.set({ [SITE_KEYS[0]]: JSON.stringify(rc), [SITE_KEYS[1]]: JSON.stringify(evm) }, loadConnectedSites);
        });
    };

    // Every screen reads the network when it is drawn and caches what the node told it, so a
    // change of network (or node) drops the cache and opens the popup afresh.
    const reopen = () => {
        invalidateAll();
        window.setTimeout(() => window.location.reload(), 150); // let the setting reach storage
    };
    const chooseNetwork = (next: NetworkType) => {
        if (next === network) return;
        setActiveNetwork(next);
        reopen();
    };
    const saveNode = () => {
        const url = nodeUrl.trim();
        if (url && !/^https?:\/\//i.test(url)) return toast.error("That is not a web address", "It should start with https://");
        setCustomNodeUrl(url);
        reopen();
    };

    const handleAutoLock = (minutes: number) => {
        setAutoLock(minutes);
        saveVaultSettings({ autoLockMinutes: minutes });
    };

    // An ENCRYPTED, portable `.pqcbackup` (PBKDF2-600k + AES-256-GCM, the same envelope the
    // website and Qwalla use), never the plaintext wallet.
    const handleExportBackup = async () => {
        if (backupPassword.length < 8) return setBackupError("Use at least 8 characters.");
        setBackupBusy(true);
        setBackupError("");
        try {
            const encrypted = await exportWalletBackup(wallet, backupPassword);
            const url = URL.createObjectURL(new Blob([encrypted], { type: "application/octet-stream" }));
            const a = document.createElement("a");
            a.href = url;
            a.download = `rougechain-wallet-${wallet.displayName}.pqcbackup`;
            a.click();
            URL.revokeObjectURL(url);
            setBackupPassword("");
            setShowExport(false);
            toast.success("Backup saved", "Keep the file and its password in different places.");
        } catch (err) {
            console.error("Backup export failed:", err);
            setBackupError("The backup could not be written. Try again.");
        } finally {
            setBackupBusy(false);
        }
    };

    return (
        <div className="view">
            <section className="panel">
                <div className="panel-head">
                    <h2>{wallets.length > 1 ? "Wallets" : "Wallet"}</h2>
                    {hasEncryptedWallet() && (
                        <button
                            type="button"
                            className="btn ghost small"
                            onClick={async () => {
                                await lockUnifiedWallet();
                                onLock();
                            }}
                        >
                            <Lock size={13} aria-hidden="true" /> Lock
                        </button>
                    )}
                </div>
                {wallets.length > 1 ? (
                    <ul className="asset-rows">
                        {wallets.map((w) => (
                            <li key={w.id}>
                                <button
                                    type="button"
                                    className="row"
                                    aria-pressed={w.active}
                                    onClick={() => {
                                        if (w.active) return;
                                        const next = setActiveWallet(w.id);
                                        if (next) {
                                            invalidateAll();
                                            onSwitch?.(next);
                                            toast.info(`Now using ${next.displayName}`);
                                        }
                                    }}
                                >
                                    <span className="asset-name">
                                        <strong>{w.displayName}</strong>
                                        <small className="mono">
                                            {w.signingPublicKey.slice(0, 10)}…{w.signingPublicKey.slice(-6)}
                                        </small>
                                    </span>
                                    {w.active && <Check size={15} style={{ color: "var(--live)" }} aria-label="In use" />}
                                </button>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <p style={{ margin: "0 0 8px", fontWeight: 500 }}>{wallet.displayName}</p>
                )}
                {address && (
                    <div style={{ marginTop: wallets.length > 1 ? 10 : 0 }}>
                        <CopyText value={address} label="address" />
                    </div>
                )}
            </section>

            <section className="panel">
                <div className="panel-head">
                    <h2>Network</h2>
                </div>
                <div className="chip-row">
                    {(["mainnet", "testnet"] as const).map((n) => (
                        <button key={n} type="button" className={`chip${network === n ? " active" : ""}`} aria-pressed={network === n} onClick={() => chooseNetwork(n)}>
                            {n === "mainnet" ? "Mainnet" : "Testnet"}
                        </button>
                    ))}
                </div>
                <label className="field" style={{ marginTop: 12 }}>
                    Your own node (optional)
                    <span className="field-row">
                        <input className="input" placeholder="https://…" spellCheck={false} value={nodeUrl} onChange={(e) => setNodeUrl(e.target.value)} />
                        <button type="button" className="btn secondary" disabled={nodeUrl.trim() === getCustomNodeUrl()} onClick={saveNode}>
                            Save
                        </button>
                    </span>
                </label>
                <p className="form-hint" style={{ marginTop: 6 }}>
                    Leave empty to use RougeChain's public node for the chosen network.
                </p>
            </section>

            <section className="panel">
                <div className="panel-head">
                    <h2>Lock automatically</h2>
                </div>
                <div className="chip-row">
                    {[1, 5, 15, 30].map((mins) => (
                        <button key={mins} type="button" className={`chip${autoLock === mins ? " active" : ""}`} aria-pressed={autoLock === mins} onClick={() => handleAutoLock(mins)}>
                            {mins} min
                        </button>
                    ))}
                </div>
            </section>

            <section className="panel">
                <div className="panel-head">
                    <h2>Connected sites</h2>
                </div>
                {connectedSites.length === 0 ? (
                    <p className="form-hint">None. A site must ask, and you must approve, before it can see your address or request a signature.</p>
                ) : (
                    <ul className="asset-rows">
                        {connectedSites.map((origin) => (
                            <li key={origin}>
                                <span className="asset-name">
                                    <strong className="mono">{origin.replace(/^https:\/\//, "")}</strong>
                                </span>
                                <button type="button" className="btn ghost small" onClick={() => disconnectSite(origin)} title={`Disconnect ${origin}`}>
                                    <X size={12} aria-hidden="true" /> Disconnect
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            <section className="panel">
                <div className="panel-head">
                    <h2>Backup</h2>
                </div>
                <div className="form">
                    {wallet.mnemonic ? (
                        <>
                            <button type="button" className="btn secondary block" onClick={() => setShowPhrase(!showPhrase)}>
                                {showPhrase ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
                                {showPhrase ? "Hide recovery phrase" : "Show recovery phrase"}
                            </button>
                            {showPhrase && (
                                <>
                                    <p className="notice warning">Anyone who sees these words can take everything in this wallet. Never type them into a website.</p>
                                    <ol className="phrase-grid">
                                        {wallet.mnemonic.split(" ").map((word, i) => (
                                            <li key={i}>
                                                <span>{i + 1}</span>
                                                <code>{word}</code>
                                            </li>
                                        ))}
                                    </ol>
                                    <CopyText value={wallet.mnemonic} label="recovery phrase" display="Copy all words" />
                                </>
                            )}
                        </>
                    ) : (
                        <p className="notice">This wallet has no recovery phrase (it was made before phrases existed). Keep an encrypted backup file instead.</p>
                    )}
                    {!showExport ? (
                        <button
                            type="button"
                            className="btn line block"
                            onClick={() => {
                                setShowExport(true);
                                setBackupError("");
                            }}
                        >
                            <Download size={14} aria-hidden="true" /> Save an encrypted backup file
                        </button>
                    ) : (
                        <>
                            <label className="field">
                                Password for the backup file (8 characters or more)
                                <input
                                    className="input"
                                    type="password"
                                    autoComplete="new-password"
                                    value={backupPassword}
                                    onChange={(e) => {
                                        setBackupPassword(e.target.value);
                                        setBackupError("");
                                    }}
                                />
                            </label>
                            <p className="form-hint">The file opens only with this password, here, on rougechain.io and in Qwalla. It cannot be recovered if you lose it.</p>
                            {backupError && (
                                <p className="form-error" role="alert">
                                    {backupError}
                                </p>
                            )}
                            <div className="actions">
                                <button
                                    type="button"
                                    className="btn line"
                                    onClick={() => {
                                        setShowExport(false);
                                        setBackupPassword("");
                                        setBackupError("");
                                    }}
                                >
                                    Cancel
                                </button>
                                <button type="button" className="btn" disabled={backupBusy || backupPassword.length < 8} onClick={handleExportBackup}>
                                    {backupBusy ? "Encrypting…" : "Save file"}
                                </button>
                            </div>
                        </>
                    )}
                </div>
            </section>

            <section className="panel">
                <div className="panel-head">
                    <h2>Base account</h2>
                    {evmAccount && (
                        <a className="icon-btn" href={`https://basescan.org/address/${evmAccount.address}`} target="_blank" rel="noreferrer" aria-label="View on BaseScan">
                            <ExternalLink size={14} />
                        </a>
                    )}
                </div>
                {evmAccount ? (
                    <>
                        <p className="form-hint" style={{ marginBottom: 8 }}>
                            The same recovery phrase, as an Ethereum account. Assets you bridge out of RougeChain arrive here; it needs a little ETH on Base for fees.
                        </p>
                        <CopyText value={evmAccount.address} label="Base address" />
                    </>
                ) : (
                    <p className="form-hint">This wallet has no recovery phrase, so it has no Base account. A wallet made from a phrase can use the bridge without another wallet.</p>
                )}
            </section>

            <a className="btn secondary block" href={network === "mainnet" ? "https://rougechain.io" : "https://testnet.rougechain.io"} target="_blank" rel="noopener noreferrer">
                <ExternalLink size={14} aria-hidden="true" /> Open rougechain.io
            </a>

            <section className="panel">
                <div className="panel-head">
                    <h2>{wallets.length > 1 ? "Remove all wallets" : "Remove this wallet"}</h2>
                </div>
                <p className="form-hint" style={{ marginBottom: 10 }}>
                    {wallets.length > 1 ? `Deletes all ${wallets.length} wallets from this browser.` : "Deletes the wallet from this browser."} Without a recovery phrase or a backup file a wallet
                    cannot be brought back.
                </p>
                {!confirmRemove ? (
                    <button type="button" className="btn destructive block" onClick={() => setConfirmRemove(true)}>
                        <Trash2 size={14} aria-hidden="true" /> {wallets.length > 1 ? "Remove all wallets" : "Remove wallet"}
                    </button>
                ) : (
                    <div className="actions">
                        <button type="button" className="btn line" onClick={() => setConfirmRemove(false)}>
                            Keep it
                        </button>
                        <button
                            type="button"
                            className="btn destructive"
                            onClick={() => {
                                clearUnifiedWallet();
                                onDisconnect();
                            }}
                        >
                            Yes, remove
                        </button>
                    </div>
                )}
            </section>
        </div>
    );
}
