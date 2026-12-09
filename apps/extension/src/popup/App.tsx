import { useState, useEffect } from "react";
import { Wallet, Coins, Image, MessageCircle, Mail, Settings, Lock } from "lucide-react";
import { lockUnifiedWallet, hasEncryptedWallet } from "../lib/unified-wallet";
import { getActiveNetwork } from "../lib/network";
import { Toaster } from "./wallet/ui";
import { initStorage } from "../lib/storage";
import {
    loadUnifiedWallet,
    isWalletLocked,
    hasWallet,
    unlockUnifiedWallet,
    needsEncryptionMigration,
    migrateToEncrypted,
    type UnifiedWallet,
} from "../lib/unified-wallet";
import WalletTab from "./tabs/WalletTab";
import TokensTab from "./tabs/TokensTab";
import NftsTab from "./tabs/NftsTab";
import MessengerTab from "./tabs/MessengerTab";
import MailTab from "./tabs/MailTab";
import SettingsTab from "./tabs/SettingsTab";
import UnlockScreen from "./components/UnlockScreen";
import CreateWalletScreen from "./components/CreateWalletScreen";
import SetPasswordScreen from "./components/SetPasswordScreen";
import { getCoreApiBaseUrl } from "../lib/network";

type Tab = "wallet" | "tokens" | "nfts" | "messenger" | "mail" | "settings";

export default function App() {
    const [ready, setReady] = useState(false);
    const [activeTab, setActiveTab] = useState<Tab>("wallet");
    const [wallet, setWallet] = useState<UnifiedWallet | null>(null);
    const [locked, setLocked] = useState(false);
    const [needsMigration, setNeedsMigration] = useState(false);

    useEffect(() => {
        (async () => {
            await initStorage();
            // Network binding: check the selected network's chain id against its node once per
            // session; a mismatch makes every signer refuse (see lib/chain-binding.ts).
            import("../lib/network").then((n) => n.ensureNodeChainId()).catch((e) => console.warn("[chain-id]", e?.message || e));
            const w = loadUnifiedWallet();
            const isLocked = isWalletLocked();
            setWallet(w);
            setLocked(isLocked);
            setNeedsMigration(needsEncryptionMigration());
            setReady(true);
        })();
    }, []);

    if (!ready) {
        return (
            <div className="splash">
                <img src="/xrge-logo.webp" alt="" />
                <span>Opening your wallet…</span>
            </div>
        );
    }

    // No wallet exists — show create screen
    if (!wallet && !locked && !hasWallet()) {
        return (
            <CreateWalletScreen
                onCreated={(w) => {
                    setWallet(w);
                    setLocked(false);
                }}
            />
        );
    }

    // Wallet locked — show unlock screen
    if (locked || (!wallet && hasWallet())) {
        return (
            <UnlockScreen
                onUnlocked={(w) => {
                    setWallet(w);
                    setLocked(false);
                }}
            />
        );
    }

    // Legacy plaintext wallet — force encryption before use.
    if (needsMigration && wallet) {
        return (
            <SetPasswordScreen
                title="Secure your wallet"
                subtitle="Your keys are currently stored unencrypted on this device. Set a password now to encrypt them at rest."
                submitLabel="Encrypt Wallet"
                onSubmit={async (password) => {
                    const w = await migrateToEncrypted(password);
                    setWallet(w);
                    setNeedsMigration(false);
                    setLocked(false);
                }}
            />
        );
    }

    const tabs: { id: Exclude<Tab, "settings">; label: string; icon: typeof Wallet }[] = [
        { id: "wallet", label: "Wallet", icon: Wallet },
        { id: "tokens", label: "Tokens", icon: Coins },
        { id: "nfts", label: "NFTs", icon: Image },
        { id: "messenger", label: "Chat", icon: MessageCircle },
        { id: "mail", label: "Mail", icon: Mail },
    ];
    const isMainnet = getActiveNetwork() === "mainnet";
    const customNode = getCoreApiBaseUrl().includes("localhost");
    const lock = async () => {
        await lockUnifiedWallet();
        setLocked(true);
        setWallet(null);
    };

    return (
        <div className="shell">
            <header className="topbar">
                <div className="wordmark">
                    <img src="/xrge-logo.webp" alt="" />
                    RougeChain
                </div>
                <div className="topbar-actions">
                    <span className={`status ${isMainnet && !customNode ? "live" : "warning"}`}>{customNode ? "Devnet" : isMainnet ? "Mainnet" : "Testnet"}</span>
                    <button type="button" className={`icon-btn${activeTab === "settings" ? " active" : ""}`} aria-label="Settings" aria-pressed={activeTab === "settings"} onClick={() => setActiveTab(activeTab === "settings" ? "wallet" : "settings")}>
                        <Settings size={17} />
                    </button>
                    {hasEncryptedWallet() && (
                        <button type="button" className="icon-btn" aria-label="Lock wallet" title="Lock wallet" onClick={lock}>
                            <Lock size={17} />
                        </button>
                    )}
                </div>
            </header>

            <main className="shell-body">
                {activeTab === "wallet" && wallet && <WalletTab wallet={wallet} onUpdate={setWallet} />}
                {activeTab === "tokens" && wallet && <TokensTab wallet={wallet} />}
                {activeTab === "nfts" && wallet && <NftsTab wallet={wallet} />}
                {activeTab === "messenger" && wallet && <MessengerTab wallet={wallet} />}
                {activeTab === "mail" && wallet && <MailTab wallet={wallet} />}
                {activeTab === "settings" && wallet && (
                    <SettingsTab
                        wallet={wallet}
                        onLock={() => { setLocked(true); setWallet(null); }}
                        onDisconnect={() => { setWallet(null); setLocked(false); }}
                        onSwitch={setWallet}
                    />
                )}
            </main>

            <nav className="nav" aria-label="Sections">
                {tabs.map(({ id, label, icon: Icon }) => (
                    <button key={id} type="button" className={activeTab === id ? "active" : ""} aria-current={activeTab === id ? "page" : undefined} onClick={() => setActiveTab(id)}>
                        <Icon size={17} aria-hidden="true" />
                        {label}
                    </button>
                ))}
            </nav>
            <Toaster />
        </div>
    );
}
