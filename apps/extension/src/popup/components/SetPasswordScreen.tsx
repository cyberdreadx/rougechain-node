import { useState } from "react";
import { ArrowLeft, Loader2, Eye, EyeOff, ShieldCheck } from "lucide-react";

interface Props {
    /** Heading, e.g. "Secure your wallet". */
    title: string;
    /** Short explanation shown under the heading. */
    subtitle: string;
    /** Button label, e.g. "Create Password". */
    submitLabel: string;
    onSubmit: (password: string) => Promise<void> | void;
    onBack?: () => void;
}

const MIN_LEN = 8;

/**
 * Collects and confirms a wallet password. Used at wallet creation/import (mandatory
 * encryption) and when migrating a legacy plaintext wallet to encrypted-at-rest.
 * The password never leaves the device; it derives the AES-256-GCM key (PBKDF2-600k)
 * that encrypts the vault. There is NO recovery — losing it means restoring from the
 * 24-word phrase — so the copy makes that explicit.
 */
export default function SetPasswordScreen({ title, subtitle, submitLabel, onSubmit, onBack }: Props) {
    const [password, setPassword] = useState("");
    const [confirm, setConfirm] = useState("");
    const [show, setShow] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    const tooShort = password.length > 0 && password.length < MIN_LEN;
    const mismatch = confirm.length > 0 && confirm !== password;
    const canSubmit = password.length >= MIN_LEN && confirm === password && !busy;

    const handleSubmit = async () => {
        if (!canSubmit) return;
        setBusy(true);
        setError("");
        try {
            await onSubmit(password);
        } catch (e) {
            setError(e instanceof Error ? e.message : "Failed to set password");
            setBusy(false);
        }
    };

    return (
        <div className="onboard onboard-home">
            <div className="onboard-hero">
                <img src="/xrge-logo.webp" alt="" />
                <h1>{title}</h1>
                <p>{subtitle}</p>
            </div>
            <form
                className="form"
                onSubmit={(e) => {
                    e.preventDefault();
                    void handleSubmit();
                }}
            >
                <label className="field">
                    Password (at least {MIN_LEN} characters)
                    <span style={{ position: "relative", display: "block" }}>
                        <input
                            className="input"
                            style={{ paddingRight: 40 }}
                            type={show ? "text" : "password"}
                            autoComplete="new-password"
                            autoFocus
                            value={password}
                            onChange={(e) => { setPassword(e.target.value); setError(""); }}
                        />
                        <button type="button" className="icon-btn" style={{ position: "absolute", right: 3, top: 3 }} aria-label={show ? "Hide password" : "Show password"} onClick={() => setShow(!show)}>
                            {show ? <EyeOff size={15} /> : <Eye size={15} />}
                        </button>
                    </span>
                </label>
                <label className="field">
                    Confirm password
                    <input
                        className="input"
                        type={show ? "text" : "password"}
                        autoComplete="new-password"
                        value={confirm}
                        onChange={(e) => { setConfirm(e.target.value); setError(""); }}
                    />
                </label>
                {tooShort && <p className="form-error">Use at least {MIN_LEN} characters.</p>}
                {mismatch && <p className="form-error">The two passwords are different.</p>}
                {error && <p className="form-error" role="alert">{error}</p>}
                <p className="notice warning">There is no password reset. If you forget it, you restore the wallet from its recovery phrase.</p>
                <button type="submit" className="btn block" disabled={!canSubmit}>
                    {busy ? <><Loader2 size={15} className="spin" /> Encrypting…</> : <><ShieldCheck size={15} /> {submitLabel}</>}
                </button>
                {onBack && (
                    <button type="button" className="btn ghost block" onClick={onBack} disabled={busy}>
                        <ArrowLeft size={15} /> Back
                    </button>
                )}
            </form>
        </div>
    );
}
