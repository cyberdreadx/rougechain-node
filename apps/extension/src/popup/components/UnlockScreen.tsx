import { useState } from "react";
import { Lock, Loader2, Eye, EyeOff } from "lucide-react";
import { unlockUnifiedWallet, getLockedWalletMetadata, type UnifiedWallet } from "../../lib/unified-wallet";

interface Props {
    onUnlocked: (wallet: UnifiedWallet) => void;
}

export default function UnlockScreen({ onUnlocked }: Props) {
    const [password, setPassword] = useState("");
    const [showPassword, setShowPassword] = useState(false);
    const [isUnlocking, setIsUnlocking] = useState(false);
    const [error, setError] = useState("");

    const metadata = getLockedWalletMetadata();

    const handleUnlock = async () => {
        if (!password) return;
        setIsUnlocking(true);
        setError("");

        try {
            const wallet = await unlockUnifiedWallet(password);
            onUnlocked(wallet);
        } catch {
            setError("That password did not open the wallet.");
        }
        setIsUnlocking(false);
    };

    return (
        <div className="splash" style={{ padding: 24 }}>
            <img src="/xrge-logo.webp" alt="" />
            <div style={{ textAlign: "center" }}>
                <h1 style={{ margin: 0, fontSize: 22, fontWeight: 500, letterSpacing: "-0.045em", color: "var(--ink)" }}>
                    {metadata?.displayName ? `${metadata.displayName} is locked` : "Wallet locked"}
                </h1>
                <p style={{ margin: "6px 0 0" }}>Enter your password to open it.</p>
            </div>
            <form
                className="form"
                style={{ width: "100%", maxWidth: 300 }}
                onSubmit={(e) => {
                    e.preventDefault();
                    void handleUnlock();
                }}
            >
                <label className="field">
                    Password
                    <span style={{ position: "relative", display: "block" }}>
                        <input
                            className="input"
                            style={{ paddingRight: 40 }}
                            type={showPassword ? "text" : "password"}
                            autoComplete="current-password"
                            autoFocus
                            value={password}
                            onChange={(e) => { setPassword(e.target.value); setError(""); }}
                        />
                        <button
                            type="button"
                            className="icon-btn"
                            style={{ position: "absolute", right: 3, top: 3 }}
                            aria-label={showPassword ? "Hide password" : "Show password"}
                            onClick={() => setShowPassword(!showPassword)}
                        >
                            {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                        </button>
                    </span>
                </label>
                {error && (
                    <p className="form-error" role="alert">
                        {error}
                    </p>
                )}
                <button type="submit" className="btn block" disabled={!password || isUnlocking}>
                    {isUnlocking ? <><Loader2 size={15} className="spin" /> Unlocking…</> : <><Lock size={15} /> Unlock</>}
                </button>
            </form>
        </div>
    );
}
