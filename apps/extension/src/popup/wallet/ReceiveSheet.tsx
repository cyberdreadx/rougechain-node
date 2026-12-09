import { useEffect, useState } from "react";
import { toDataURL } from "qrcode";
import { CopyText, Sheet } from "./ui";

/** QR image of `value`, drawn locally. */
function useQr(value: string | null): string | null {
    const [qr, setQr] = useState<{ value: string; url: string } | null>(null);
    useEffect(() => {
        if (!value) return;
        let cancelled = false;
        toDataURL(value, { width: 200, margin: 2, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#ffffff" } })
            .then((url) => {
                if (!cancelled) setQr({ value, url });
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, [value]);
    return value && qr?.value === value ? qr.url : null;
}

export function ReceiveSheet({ address, publicKey, networkLabel, onClose }: { address: string | null; publicKey: string; networkLabel: string; onClose: () => void }) {
    const qr = useQr(address);
    return (
        <Sheet title="Receive" onClose={onClose} bodyClass="receive-body">
                <div className="qr-frame">{qr ? <img src={qr} alt="QR code of your address" width={200} height={200} /> : "Drawing the code…"}</div>
                <p className="form-hint" style={{ textAlign: "center" }}>
                    Your RougeChain address on {networkLabel}. Send only RougeChain assets to it.
                </p>
                {address && <CopyText value={address} label="address" wrap />}
                <details className="pubkey-details">
                    <summary>Public key (for a sender who cannot use the address)</summary>
                    <CopyText value={publicKey} label="public key" display={`${publicKey.slice(0, 20)}…${publicKey.slice(-10)}`} />
                </details>
        </Sheet>
    );
}
