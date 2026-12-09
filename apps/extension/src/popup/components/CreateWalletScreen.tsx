import { useState } from "react";
import { Loader2, Plus, Upload, KeyRound, Copy, Check, ArrowLeft } from "lucide-react";
import { registerWalletOnNode } from "../../lib/pqc-messenger";
import { noteGeneratedPhrase, noteImportedPhrase } from "../../shield/phrase-origin";
import { persistNewWallet, decryptWallet, type UnifiedWallet } from "../../lib/unified-wallet";
import { generateMnemonic, validateMnemonic } from "../../lib/mnemonic";
import { normalizeRecoveryPhrase, prepareImportedWallet, walletFromMnemonic } from "../../lib/messaging-keys";
import SetPasswordScreen from "./SetPasswordScreen";

interface Props {
    onCreated: (wallet: UnifiedWallet) => void;
}

type Screen = "home" | "show-seed" | "import-seed" | "set-password" | "import-password";

export default function CreateWalletScreen({ onCreated }: Props) {
    const [name, setName] = useState("");
    const [isCreating, setIsCreating] = useState(false);
    const [screen, setScreen] = useState<Screen>("home");
    const [mnemonic, setMnemonic] = useState("");
    const [pendingWallet, setPendingWallet] = useState<UnifiedWallet | null>(null);
    const [seedCopied, setSeedCopied] = useState(false);
    const [seedConfirmed, setSeedConfirmed] = useState(false);

    // Seed phrase import state
    const [importPhrase, setImportPhrase] = useState("");
    const [importName, setImportName] = useState("");
    const [importError, setImportError] = useState("");
    const [isRecovering, setIsRecovering] = useState(false);

    // Encrypted-backup-file import state (a .pqcbackup needs a password to decrypt)
    const [encryptedImport, setEncryptedImport] = useState("");
    const [importPassword, setImportPassword] = useState("");

    const handleCreate = async () => {
        if (!name.trim() || isCreating) return;
        setIsCreating(true);

        try {
            const phrase = generateMnemonic();
            // Shielded pool V2: this phrase was generated here, now, so its shielded state may be
            // made without the restore wait (UI_CONTRACT obligation 1 (a)); only this action does
            // that. If it fails or the popup closes first, no state is made and the shield screen
            // later makes one under the wait, the safe default.
            noteGeneratedPhrase(phrase);
            // Signing AND messaging keys both come from the phrase (website/Qwalla derivation).
            const wallet = walletFromMnemonic(phrase, name.trim());

            setMnemonic(wallet.mnemonic!);
            setPendingWallet(wallet);
            setScreen("show-seed");
        } catch (err) {
            console.error("Wallet creation failed:", err);
        }
        setIsCreating(false);
    };

    // After the user has saved their seed, require a password before the wallet is stored.
    const handleConfirmSeed = async () => {
        if (!pendingWallet) return;
        setScreen("set-password");
    };

    // Encrypt + persist the pending wallet under the chosen password, then register + finish.
    const finalizeWallet = async (password: string) => {
        if (!pendingWallet) return;
        await persistNewWallet(pendingWallet, password);
        try {
            await registerWalletOnNode({
                id: pendingWallet.id,
                displayName: pendingWallet.displayName,
                signingPublicKey: pendingWallet.signingPublicKey,
                encryptionPublicKey: pendingWallet.encryptionPublicKey,
            });
        } catch { /* Node may be unavailable */ }
        onCreated(pendingWallet);
    };

    const handleCopySeed = async () => {
        await navigator.clipboard.writeText(mnemonic);
        setSeedCopied(true);
        setTimeout(() => setSeedCopied(false), 2000);
    };

    const handleImportSeed = async () => {
        const trimmed = normalizeRecoveryPhrase(importPhrase);
        if (!importName.trim()) {
            setImportError("Enter a wallet name");
            return;
        }
        if (!validateMnemonic(trimmed)) {
            setImportError("Invalid seed phrase — check for typos");
            return;
        }

        setIsRecovering(true);
        setImportError("");

        try {
            // Same phrase → same signing key AND same messaging key as the website / Qwalla.
            const wallet = walletFromMnemonic(trimmed, importName.trim());
            noteImportedPhrase(wallet.mnemonic);

            // Require a password before storing — go to the set-password step.
            setPendingWallet(wallet);
            setIsRecovering(false);
            setScreen("set-password");
            return;
        } catch (err) {
            console.error("Recovery failed:", err);
            setImportError("Recovery failed — try again");
        }
        setIsRecovering(false);
    };

    const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (!file) return;
        const text = (await file.text()).trim();
        // A plaintext wallet export is JSON with the private key present.
        try {
            const maybe = JSON.parse(text);
            if (maybe && maybe.signingPublicKey && maybe.signingPrivateKey) {
                // Keeps the backup's messaging keys; derives them only if it has none.
                const imported = prepareImportedWallet(maybe as UnifiedWallet);
                noteImportedPhrase(imported.mnemonic);
                setPendingWallet(imported);
                setScreen("set-password");
                return;
            }
        } catch { /* not plaintext JSON — treat as an encrypted backup below */ }
        // Otherwise it's an encrypted backup (.pqcbackup blob, or {salt,iv,data}
        // from either the site or the extension). Ask for its password to decrypt.
        setEncryptedImport(text);
        setImportPassword("");
        setImportError("");
        setScreen("import-password");
    };

    const handleDecryptImport = async () => {
        if (!importPassword) { setImportError("Enter the backup password"); return; }
        setIsRecovering(true);
        setImportError("");
        try {
            const wallet = await decryptWallet(encryptedImport, importPassword);
            if (!wallet.signingPublicKey || !wallet.signingPrivateKey) throw new Error("no keys");
            // Keeps the backup's messaging keys exactly; derives them only if it has none.
            const imported = prepareImportedWallet(wallet);
            noteImportedPhrase(imported.mnemonic);
            setPendingWallet(imported);
            setImportPassword("");
            setEncryptedImport("");
            setScreen("set-password");
        } catch {
            setImportError("Wrong password or unsupported backup file");
        }
        setIsRecovering(false);
    };

    // Set-password screen (mandatory encryption before the wallet is stored)
    if (screen === "set-password" && pendingWallet) {
        return (
            <SetPasswordScreen
                title="Set a password"
                subtitle="It encrypts your keys on this device. You enter it each time you open the wallet."
                submitLabel="Create password"
                onSubmit={finalizeWallet}
                onBack={() => setScreen("home")}
            />
        );
    }

    const back = (onBack: () => void, title: string) => (
        <header className="onboard-top">
            <button type="button" className="icon-btn" aria-label="Back" onClick={onBack}>
                <ArrowLeft size={18} />
            </button>
            <h2>{title}</h2>
        </header>
    );

    // Enter password to decrypt an imported backup file (.pqcbackup / {salt,iv,data})
    if (screen === "import-password") {
        return (
            <div className="onboard">
                {back(() => { setScreen("home"); setEncryptedImport(""); setImportError(""); }, "Open backup file")}
                <form
                    className="form"
                    onSubmit={(e) => {
                        e.preventDefault();
                        void handleDecryptImport();
                    }}
                >
                    <label className="field">
                        Backup password
                        <input
                            className="input"
                            type="password"
                            autoFocus
                            value={importPassword}
                            onChange={(e) => setImportPassword(e.target.value)}
                        />
                    </label>
                    <p className="form-hint">The password you chose when you made this backup.</p>
                    {importError && <p className="form-error" role="alert">{importError}</p>}
                    <button type="submit" className="btn block" disabled={isRecovering || !importPassword}>
                        {isRecovering ? <><Loader2 size={15} className="spin" /> Opening…</> : "Import wallet"}
                    </button>
                </form>
            </div>
        );
    }

    // Show seed phrase screen
    if (screen === "show-seed" && pendingWallet) {
        const words = mnemonic.split(" ");
        return (
            <div className="onboard">
                {back(() => setScreen("home"), "Recovery phrase")}
                <p className="notice warning">
                    Write these {words.length} words down and keep them somewhere safe. Anyone who has them can take everything in this wallet. Never type them into a website.
                </p>
                <ol className="phrase-grid">
                    {words.map((word, i) => (
                        <li key={i}>
                            <span>{i + 1}</span>
                            <code>{word}</code>
                        </li>
                    ))}
                </ol>
                <button type="button" className="btn secondary block" onClick={handleCopySeed}>
                    {seedCopied ? <><Check size={15} /> Copied</> : <><Copy size={15} /> Copy all words</>}
                </button>
                <label className="check-row">
                    <input type="checkbox" checked={seedConfirmed} onChange={(e) => setSeedConfirmed(e.target.checked)} />
                    <span>I've saved my recovery phrase</span>
                </label>
                <button type="button" className="btn block" onClick={handleConfirmSeed} disabled={!seedConfirmed}>
                    Continue
                </button>
                <p className="form-hint">This phrase is the only way to restore the wallet. There is no other recovery.</p>
            </div>
        );
    }

    // Seed phrase import screen
    if (screen === "import-seed") {
        return (
            <div className="onboard">
                {back(() => { setScreen("home"); setImportError(""); }, "Import recovery phrase")}
                <form
                    className="form"
                    onSubmit={(e) => {
                        e.preventDefault();
                        void handleImportSeed();
                    }}
                >
                    <label className="field">
                        Wallet name
                        <input className="input" type="text" value={importName} onChange={(e) => setImportName(e.target.value)} placeholder="My Wallet" />
                    </label>
                    <label className="field">
                        Recovery phrase
                        <textarea
                            className="input mono"
                            rows={4}
                            value={importPhrase}
                            onChange={(e) => { setImportPhrase(e.target.value); setImportError(""); }}
                            placeholder="24 words, separated by spaces"
                            autoComplete="off"
                            spellCheck={false}
                        />
                    </label>
                    {importError && <p className="form-error" role="alert">{importError}</p>}
                    <button type="submit" className="btn block" disabled={!importPhrase.trim() || !importName.trim() || isRecovering}>
                        {isRecovering ? <><Loader2 size={15} className="spin" /> Restoring…</> : <><KeyRound size={15} /> Restore wallet</>}
                    </button>
                    <p className="form-hint">The same phrase gives the same wallet here, on rougechain.io and in Qwalla.</p>
                </form>
            </div>
        );
    }

    // Home screen
    return (
        <div className="onboard onboard-home">
            <div className="onboard-hero">
                <img src="/xrge-logo.webp" alt="" />
                <h1>RougeChain Wallet</h1>
                <p>A wallet with post-quantum keys. They are made and kept on this device.</p>
            </div>
            <form
                className="form"
                onSubmit={(e) => {
                    e.preventDefault();
                    void handleCreate();
                }}
            >
                <label className="field">
                    Wallet name
                    <input className="input" type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="My Wallet" />
                </label>
                <button type="submit" className="btn block" disabled={!name.trim() || isCreating}>
                    {isCreating ? <><Loader2 size={15} className="spin" /> Making keys…</> : <><Plus size={15} /> Create wallet</>}
                </button>
            </form>
            <div className="onboard-or">or</div>
            <div className="form">
                <button type="button" className="btn secondary block" onClick={() => setScreen("import-seed")}>
                    <KeyRound size={15} /> Import recovery phrase
                </button>
                <label className="btn line block">
                    <Upload size={15} /> Import backup file
                    <input type="file" accept=".json,.pqcbackup" onChange={handleImportFile} hidden />
                </label>
            </div>
            <p className="form-hint onboard-foot">Signatures: ML-DSA-65 (FIPS 204). Encryption: ML-KEM-768 (FIPS 203).</p>
        </div>
    );
}
