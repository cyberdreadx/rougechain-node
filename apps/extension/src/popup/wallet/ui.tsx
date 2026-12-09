/** Small shared pieces of the popup's redesigned screens (classes in src/index.css). */
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowLeft, Check, CircleAlert, CircleCheck, Copy, Info, X } from "lucide-react";
import { monogramFor } from "@rougechain/core/token-visual";

// ---------- token logo ----------

/** Logos shipped with the extension: XRGE and the bridged majors (no on-chain image). */
const BUILTIN_TOKEN_LOGOS: Record<string, string> = {
    XRGE: "/xrge-logo.webp",
    QETH: "/tokens/qeth.webp",
    ETH: "/tokens/qeth.webp",
    QUSDC: "/tokens/qusdc.webp",
    USDC: "/tokens/qusdc.webp",
    QSOL: "/tokens/qsol.svg",
};

/** Only images the page may load without reaching a third party's tracker: https or inline data. */
function safeImage(src: unknown): string | null {
    if (typeof src !== "string") return null;
    return /^https:\/\//i.test(src) || /^data:image\/(png|jpe?g|webp|gif);/i.test(src) ? src : null;
}

export function TokenIcon({ symbol, image, large }: { symbol: string; image?: unknown; large?: boolean }) {
    const cls = `token-mark${large ? " large" : ""}`;
    const upper = (symbol ?? "").toUpperCase();
    const [failed, setFailed] = useState(false);
    const builtin = BUILTIN_TOKEN_LOGOS[upper];
    if (builtin) return <img className={cls} src={builtin} alt="" />;
    if (upper === "QBTC" || upper === "BTC") {
        return (
            <span className={cls} style={{ background: "#F7931A" }} aria-hidden="true">
                ₿
            </span>
        );
    }
    const src = safeImage(image);
    if (src && !failed) return <img className={cls} src={src} alt="" onError={() => setFailed(true)} />;
    const m = monogramFor(symbol);
    return (
        <span className={cls} style={{ background: `linear-gradient(${m.angle}deg, ${m.from}, ${m.to})` }} aria-hidden="true">
            {m.letters}
        </span>
    );
}

// ---------- copy ----------

export function CopyText({ value, label, display, wrap }: { value: string; label: string; display?: ReactNode; wrap?: boolean }) {
    const [copied, setCopied] = useState(false);
    return (
        <div className={`copy-text${wrap ? " wrap" : ""}`}>
            <code className="mono" title={value}>
                {display ?? value}
            </code>
            <button
                type="button"
                className={`icon-btn${copied ? " done" : ""}`}
                aria-label={`Copy ${label}`}
                onClick={async () => {
                    try {
                        await navigator.clipboard.writeText(value);
                        setCopied(true);
                        window.setTimeout(() => setCopied(false), 1800);
                    } catch {
                        toast.error("Could not copy", `Select the ${label} and copy it by hand.`);
                    }
                }}
            >
                {copied ? <Check size={14} /> : <Copy size={14} />}
            </button>
            <span className="sr-only" role="status">
                {copied ? `${label} copied` : ""}
            </span>
        </div>
    );
}

// ---------- sheet (a screen that covers the popup) ----------

export function Sheet({ title, onClose, children, bodyClass }: { title: string; onClose: () => void; children: ReactNode; bodyClass?: string }) {
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                e.preventDefault(); // Escape would otherwise close the whole popup
                onClose();
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose]);
    return (
        <section className="sheet" role="dialog" aria-modal="true" aria-label={title}>
            <header className="sheet-top">
                <button type="button" className="icon-btn" aria-label="Back" onClick={onClose}>
                    <ArrowLeft size={18} />
                </button>
                <h2>{title}</h2>
            </header>
            <div className={`sheet-body${bodyClass ? ` ${bodyClass}` : ""}`}>{children}</div>
        </section>
    );
}

// ---------- toasts ----------

type ToastKind = "success" | "error" | "info";
interface ToastItem {
    id: number;
    kind: ToastKind;
    title: string;
    detail?: string;
}
let toasts: ToastItem[] = [];
let nextToastId = 1;
const toastListeners = new Set<() => void>();
function emit() {
    toastListeners.forEach((l) => l());
}
function push(kind: ToastKind, title: string, detail?: string) {
    const id = nextToastId++;
    toasts = [...toasts.slice(-2), { id, kind, title, detail }];
    emit();
    window.setTimeout(() => dismiss(id), kind === "error" ? 7000 : 4000);
}
function dismiss(id: number) {
    toasts = toasts.filter((t) => t.id !== id);
    emit();
}
export const toast = {
    success: (title: string, detail?: string) => push("success", title, detail),
    error: (title: string, detail?: string) => push("error", title, detail),
    info: (title: string, detail?: string) => push("info", title, detail),
};

export function Toaster() {
    const items = useSyncExternalStore(
        (l) => {
            toastListeners.add(l);
            return () => toastListeners.delete(l);
        },
        () => toasts,
    );
    return (
        <div className="toaster" aria-live="polite">
            {items.map((t) => (
                <div key={t.id} className={`toast ${t.kind}`} role={t.kind === "error" ? "alert" : "status"}>
                    {t.kind === "success" ? <CircleCheck size={15} /> : t.kind === "error" ? <CircleAlert size={15} /> : <Info size={15} />}
                    <div className="toast-body">
                        <strong>{t.title}</strong>
                        {t.detail && <span>{t.detail}</span>}
                    </div>
                    <button type="button" aria-label="Dismiss" onClick={() => dismiss(t.id)}>
                        <X size={13} />
                    </button>
                </div>
            ))}
        </div>
    );
}
