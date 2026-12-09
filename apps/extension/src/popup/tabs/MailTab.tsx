import { useState, useEffect } from "react";
import {
    ArrowLeft, Send, Inbox, Trash2, Loader2, Lock,
    Plus, RefreshCw, CheckCircle2, XCircle, Reply,
    Settings, Paperclip,
} from "lucide-react";
import { Sheet, toast } from "../wallet/ui";
import type { UnifiedWallet } from "../../lib/unified-wallet";
import { toMessengerWallet } from "../../lib/unified-wallet";
import type { WalletWithPrivateKeys } from "../../lib/pqc-messenger";
import {
    getInbox, getSent, getTrash,
    sendMail, moveMail, deleteMail, markMailRead,
    registerName, reverseLookup, resolveRecipient,
    MAIL_DOMAIN, safeAttachmentTarget,
    type MailItem,
} from "../../lib/pqc-mail";

interface Props {
    wallet: UnifiedWallet;
}

type Folder = "inbox" | "sent" | "trash";
type View = "list" | "compose" | "read" | "settings";

const MAIL_SETTINGS_KEY = "pqc_mail_settings";

interface MailSettings {
    signature: string;
    signatureEnabled: boolean;
}

function loadMailSettings(): MailSettings {
    try {
        const raw = localStorage.getItem(MAIL_SETTINGS_KEY);
        if (raw) return JSON.parse(raw);
    } catch { /* */ }
    return { signature: "", signatureEnabled: false };
}

function saveMailSettings(settings: MailSettings): void {
    localStorage.setItem(MAIL_SETTINGS_KEY, JSON.stringify(settings));
}

function formatDate(dateInput: string): string {
    try {
        const date = new Date(dateInput);
        if (isNaN(date.getTime())) return "";
        const now = new Date();
        if (date.toDateString() === now.toDateString()) {
            return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        }
        return date.toLocaleDateString([], { month: "short", day: "numeric" });
    } catch { return ""; }
}

function buildThread(allItems: MailItem[], selected: MailItem): MailItem[] {
    const byId = new Map<string, MailItem>();
    for (const item of allItems) byId.set(item.message.id, item);

    let rootId = selected.message.id;
    let cur = selected.message;
    while (cur.replyToId && byId.has(cur.replyToId)) {
        rootId = cur.replyToId;
        cur = byId.get(cur.replyToId)!.message;
    }

    const threadIds = new Set<string>();
    const collect = (parentId: string) => {
        threadIds.add(parentId);
        for (const item of allItems) {
            if (item.message.replyToId === parentId && !threadIds.has(item.message.id)) {
                collect(item.message.id);
            }
        }
    };
    collect(rootId);

    return allItems
        .filter(item => threadIds.has(item.message.id))
        .sort((a, b) => new Date(a.message.createdAt).getTime() - new Date(b.message.createdAt).getTime());
}

export default function MailTab({ wallet }: Props) {
    const [folder, setFolder] = useState<Folder>("inbox");
    const [view, setView] = useState<View>("list");
    const [items, setItems] = useState<MailItem[]>([]);
    const [selectedItem, setSelectedItem] = useState<MailItem | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [myName, setMyName] = useState<string | null>(null);
    const [showNameReg, setShowNameReg] = useState(false);
    const [nameInput, setNameInput] = useState("");
    const [nameError, setNameError] = useState<string | null>(null);
    const [nameRegistering, setNameRegistering] = useState(false);
    const [threadItems, setThreadItems] = useState<MailItem[]>([]);
    const [mailSettings, setMailSettings] = useState<MailSettings>(loadMailSettings);
    const [replyTo, setReplyTo] = useState<MailItem | null>(null);

    const messengerWallet = toMessengerWallet(wallet) as WalletWithPrivateKeys;

    useEffect(() => {
        reverseLookup(wallet.id).then(name => {
            setMyName(name);
        }).catch(() => {});
    }, [wallet.id]);

    const loadFolder = async () => {
        setIsLoading(true);
        try {
            let data: MailItem[];
            if (folder === "inbox") data = await getInbox(messengerWallet);
            else if (folder === "sent") data = await getSent(messengerWallet);
            else data = await getTrash(messengerWallet);
            setItems(data);
        } catch (err) {
            console.error("Failed to load mail:", err);
        }
        setIsLoading(false);
    };

    useEffect(() => {
        loadFolder();
        const interval = setInterval(loadFolder, 10000);
        return () => clearInterval(interval);
    }, [folder]);

    const handleRegisterName = async () => {
        if (!nameInput.trim()) return;
        setNameRegistering(true);
        setNameError(null);
        try {
            const result = await registerName(messengerWallet, nameInput.trim(), wallet.id);
            if (result.success) {
                setMyName(nameInput.trim().toLowerCase());
                setShowNameReg(false);
                setNameInput("");
            } else {
                setNameError(result.error || "Registration failed");
            }
        } catch (err: any) {
            setNameError(err.message || "Registration failed");
        }
        setNameRegistering(false);
    };

    const openMail = async (item: MailItem) => {
        setSelectedItem(item);
        setView("read");
        if (!item.label.isRead) {
            markMailRead(messengerWallet, item.message.id).catch(() => {});
        }
        try {
            const [inbox, sent] = await Promise.all([
                getInbox(messengerWallet),
                getSent(messengerWallet),
            ]);
            const deduped = new Map<string, MailItem>();
            for (const m of [...inbox, ...sent]) deduped.set(m.message.id, m);
            const thread = buildThread([...deduped.values()], item);
            setThreadItems(thread);
        } catch {
            setThreadItems([item]);
        }
    };

    if (view === "settings") {
        return (
            <SettingsViewExt
                onBack={() => setView("list")}
                settings={mailSettings}
                onSave={setMailSettings}
            />
        );
    }

    if (view === "compose") {
        return (
            <ComposeView
                wallet={messengerWallet}
                myName={myName}
                replyTo={replyTo}
                onBack={() => { setReplyTo(null); setView("list"); loadFolder(); }}
                mailSettings={mailSettings}
            />
        );
    }

    if (view === "read" && selectedItem) {
        return (
            <ReadView
                item={selectedItem}
                wallet={messengerWallet}
                myName={myName}
                folder={folder}
                thread={threadItems}
                onBack={() => { setView("list"); setThreadItems([]); loadFolder(); }}
                onReply={(target) => { setReplyTo(target); setView("compose"); }}
            />
        );
    }

    const unreadCount = items.filter(i => !i.label.isRead).length;
    const folders: { id: Folder; label: string; badge?: number }[] = [
        { id: "inbox", label: "Inbox", badge: unreadCount },
        { id: "sent", label: "Sent" },
        { id: "trash", label: "Trash" },
    ];
    const emptyText: Record<Folder, string> = {
        inbox: "Nothing in your inbox",
        sent: "You have not sent any mail",
        trash: "The trash is empty",
    };

    return (
        <>
            <div className="chat-list">
                <div className="chat-bar">
                    <h2>
                        Mail
                        {myName && <small className="mono">{myName}@{MAIL_DOMAIN}</small>}
                    </h2>
                    <button type="button" className="icon-btn" aria-label="Write a mail" title="Write a mail" onClick={() => { setReplyTo(null); setView("compose"); }}>
                        <Plus size={16} />
                    </button>
                    <button type="button" className="icon-btn" aria-label="Mail settings" title="Mail settings" onClick={() => setView("settings")}>
                        <Settings size={15} />
                    </button>
                    <button type="button" className="icon-btn" aria-label="Refresh" title="Refresh" onClick={loadFolder} disabled={isLoading}>
                        <RefreshCw size={14} className={isLoading ? "spin" : ""} />
                    </button>
                </div>
                {!myName && (
                    <p className="chat-strip info">
                        <span>Claim a name so people can write to you at name@{MAIL_DOMAIN}.</span>
                        <button type="button" className="link-btn" onClick={() => setShowNameReg(true)}>Claim</button>
                    </p>
                )}
                <div className="chip-row mail-folders" role="tablist" aria-label="Folders">
                    {folders.map(f => (
                        <button key={f.id} type="button" role="tab" aria-selected={folder === f.id} className={`chip${folder === f.id ? " active" : ""}`} onClick={() => setFolder(f.id)}>
                            {f.label}
                            {f.badge ? <span className="chat-unread">{f.badge}</span> : null}
                        </button>
                    ))}
                </div>
                <div className="chat-scroll">
                    {isLoading && items.length === 0 ? (
                        <p className="form-hint chat-center"><Loader2 size={16} className="spin" /> Loading mail…</p>
                    ) : items.length === 0 ? (
                        <div className="empty-state">
                            <h3>{emptyText[folder]}</h3>
                            {folder === "inbox" && <p>Mail is encrypted on the sender's device and opened on yours.</p>}
                        </div>
                    ) : (
                        <ul className="chat-rows">
                            {items.map(item => (
                                <li key={item.message.id}>
                                    <button type="button" className={`chat-row mail-row${item.label.isRead ? "" : " unread"}`} onClick={() => openMail(item)}>
                                        <span className="mail-dot" aria-label={item.label.isRead ? undefined : "Unread"} />
                                        <span className="chat-row-text">
                                            <span className="mail-row-top">
                                                <strong>{item.message.senderName || "Unknown"}</strong>
                                                <time>{formatDate(item.message.createdAt)}</time>
                                            </span>
                                            <span className="mail-subject">{item.message.subject || "(No subject)"}</span>
                                            <small>{item.message.body?.substring(0, 80) || ""}</small>
                                        </span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            </div>
            {showNameReg && (
                <Sheet title="Claim a mail name" onClose={() => setShowNameReg(false)}>
                    <form
                        className="form"
                        onSubmit={(e) => {
                            e.preventDefault();
                            void handleRegisterName();
                        }}
                    >
                        <label className="field">
                            Name
                            <input
                                className="input"
                                placeholder="yourname"
                                value={nameInput}
                                onChange={e => setNameInput(e.target.value.replace(/[^a-zA-Z0-9_]/g, ""))}
                                maxLength={20}
                                autoComplete="off"
                                autoFocus
                            />
                        </label>
                        <p className="form-hint">
                            Your address will be <span className="mono">{(nameInput || "yourname").toLowerCase()}@{MAIL_DOMAIN}</span>. 3 to 20 letters, digits or underscores.
                        </p>
                        {nameError && <p className="form-error" role="alert">{nameError}</p>}
                        <button type="submit" className="btn block" disabled={nameRegistering || nameInput.length < 3}>
                            {nameRegistering ? "Signing…" : "Claim name"}
                        </button>
                    </form>
                </Sheet>
            )}
        </>
    );
}

function ComposeView({
    wallet,
    myName,
    replyTo,
    onBack,
    mailSettings,
}: {
    wallet: WalletWithPrivateKeys;
    myName: string | null;
    replyTo: MailItem | null;
    onBack: () => void;
    mailSettings: MailSettings;
}) {
    const sigBlock = mailSettings.signatureEnabled && mailSettings.signature.trim()
        ? `\n\n--\n${mailSettings.signature.trim()}`
        : "";
    // A reply goes to the wallet that sent the mail; its label (mail name, or a display name /
    // shortened id) is looked up as an address only if the user edits the field.
    const replyLabel = replyTo?.message.senderName || replyTo?.message.fromWalletId || "";
    const replyWalletId = replyTo?.message.fromWalletId || null;
    const resolveTo = (input: string): Promise<string | null> =>
        replyWalletId && input.trim() === replyLabel.trim() ? Promise.resolve(replyWalletId) : resolveRecipient(input);
    const replySubject = replyTo ? (/^re:/i.test(replyTo.message.subject || "") ? replyTo.message.subject || "" : `Re: ${replyTo.message.subject || ""}`) : "";
    const [to, setTo] = useState(replyLabel);
    const [subject, setSubject] = useState(replySubject);
    const [body, setBody] = useState(sigBlock);
    const [isSending, setIsSending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [resolvedTo, setResolvedTo] = useState<string | null>(null);

    useEffect(() => {
        if (!to.trim()) {
            setResolvedTo(null);
            return;
        }
        const timeout = setTimeout(async () => {
            const id = await resolveTo(to);
            setResolvedTo(id);
        }, 500);
        return () => clearTimeout(timeout);
    }, [to]);

    const handleSend = async () => {
        if (!to.trim() || !subject.trim() || isSending) return;
        setError(null);
        setIsSending(true);

        try {
            const recipientId = await resolveTo(to);
            if (!recipientId) {
                setError(`Could not resolve "${to}". Use a @${MAIL_DOMAIN} address or wallet ID.`);
                setIsSending(false);
                return;
            }

            await sendMail(wallet, [recipientId], subject, body || "(empty)", replyTo?.message.id);
            onBack();
        } catch (err: any) {
            setError(err.message || "Failed to send");
        }
        setIsSending(false);
    };

    return (
        <div className="chat-thread">
            <div className="chat-bar">
                <button type="button" className="icon-btn" aria-label="Back to mail" onClick={onBack}>
                    <ArrowLeft size={16} />
                </button>
                <h2>
                    {replyTo ? "Reply" : "New mail"}
                    {myName && <small className="mono">from {myName}@{MAIL_DOMAIN}</small>}
                </h2>
            </div>
            <form
                className="form mail-compose"
                onSubmit={(e) => {
                    e.preventDefault();
                    void handleSend();
                }}
            >
                <label className="field">
                    To
                    <input className="input" placeholder={`alice@${MAIL_DOMAIN} or a wallet ID`} value={to} onChange={e => setTo(e.target.value)} autoComplete="off" spellCheck={false} />
                </label>
                {to.trim() && (
                    <p className={`form-hint${resolvedTo ? " ok" : ""}`}>
                        {resolvedTo ? <>Found: <span className="mono">{resolvedTo.substring(0, 16)}…</span></> : "Looking up this address…"}
                    </p>
                )}
                <label className="field">
                    Subject
                    <input className="input" value={subject} onChange={e => setSubject(e.target.value)} />
                </label>
                <label className="field mail-body-field">
                    Message
                    <textarea className="input" value={body} onChange={e => setBody(e.target.value)} rows={7} />
                </label>
                {error && <p className="form-error" role="alert">{error}</p>}
                <button type="submit" className="btn block" disabled={!to.trim() || !subject.trim() || isSending}>
                    {isSending ? <><Loader2 size={15} className="spin" /> Encrypting and sending…</> : <><Send size={15} aria-hidden="true" /> Send</>}
                </button>
            </form>
        </div>
    );
}

function SettingsViewExt({
    onBack,
    settings,
    onSave,
}: {
    onBack: () => void;
    settings: MailSettings;
    onSave: (s: MailSettings) => void;
}) {
    const [sig, setSig] = useState(settings.signature);
    const [sigEnabled, setSigEnabled] = useState(settings.signatureEnabled);

    const handleSave = () => {
        const updated: MailSettings = { signature: sig, signatureEnabled: sigEnabled };
        saveMailSettings(updated);
        onSave(updated);
        onBack();
    };

    return (
        <div className="chat-thread">
            <div className="chat-bar">
                <button type="button" className="icon-btn" aria-label="Back to mail" onClick={onBack}>
                    <ArrowLeft size={16} />
                </button>
                <h2>Mail settings</h2>
            </div>
            <div className="form mail-compose">
                <label className="check-row">
                    <input type="checkbox" checked={sigEnabled} onChange={e => setSigEnabled(e.target.checked)} />
                    <span>Add a signature to new mail and replies</span>
                </label>
                <label className="field">
                    Signature
                    <textarea
                        className="input"
                        placeholder={"Best regards,\nYour Name"}
                        value={sig}
                        onChange={e => setSig(e.target.value)}
                        rows={4}
                        disabled={!sigEnabled}
                    />
                </label>
                {sigEnabled && sig.trim() && (
                    <div className="notice">
                        <p className="form-hint">Each mail will end with:</p>
                        <pre className="mail-sig">--{"\n"}{sig.trim()}</pre>
                    </div>
                )}
                <button type="button" className="btn block" onClick={handleSave}>
                    Save
                </button>
            </div>
        </div>
    );
}

function ThreadMessageExt({
    item,
    isLatest,
    collapsible,
    defaultExpanded,
}: {
    item: MailItem;
    isLatest: boolean;
    /** Earlier messages of a thread can be folded away; the opened one cannot. */
    collapsible: boolean;
    defaultExpanded: boolean;
}) {
    const [expanded, setExpanded] = useState(defaultExpanded);
    const { message } = item;

    const sigMark = message.signatureValid ? (
        <CheckCircle2 size={12} className="ok" aria-label="Signature verified" />
    ) : (
        <XCircle size={12} className="bad" aria-label="Signature not verified" />
    );

    if (!expanded) {
        return (
            <button type="button" className="mail-msg collapsed" onClick={() => setExpanded(true)} aria-expanded={false}>
                <span className="mail-row-top">
                    <strong>{message.senderName || "Unknown"}</strong>
                    <time>{formatDate(message.createdAt)}</time>
                </span>
                <small>{message.body?.substring(0, 60)}</small>
            </button>
        );
    }

    const attachment = message.attachmentData ? safeAttachmentTarget(message.attachmentData) : null;
    return (
        <article className={`mail-msg${isLatest ? " latest" : ""}`}>
            <header className="mail-row-top">
                <strong>{message.senderName || "Unknown"} {sigMark}</strong>
                <time>{formatDate(message.createdAt)}</time>
                {collapsible && (
                    <button type="button" className="link-btn" onClick={() => setExpanded(false)}>
                        Hide
                    </button>
                )}
            </header>
            <div className={`mail-body${message.body?.startsWith("[Unable") ? " failed" : ""}`}>{message.body}</div>
            {message.hasAttachment && (
                attachment && message.attachmentData ? (
                    <a className="mail-attachment" href={`data:${attachment.type};base64,${message.attachmentData.data}`} download={attachment.name}>
                        <Paperclip size={13} aria-hidden="true" />
                        <span>{attachment.name}</span>
                        <small>{Math.max(1, Math.round((message.attachmentData.size || 0) / 1024))} KB</small>
                    </a>
                ) : (
                    <p className="form-hint">The attachment could not be opened.</p>
                )
            )}
        </article>
    );
}

function ReadView({
    item,
    wallet,
    myName,
    folder,
    thread,
    onBack,
    onReply,
}: {
    item: MailItem;
    wallet: WalletWithPrivateKeys;
    myName: string | null;
    folder: Folder;
    thread: MailItem[];
    onBack: () => void;
    onReply: (target: MailItem) => void;
}) {
    const { message } = item;
    const [confirmDelete, setConfirmDelete] = useState(false);

    const handleTrash = async () => {
        try {
            if (folder === "trash") {
                await deleteMail(wallet, message.id);
            } else {
                await moveMail(wallet, message.id, "trash");
            }
            onBack();
        } catch (err) {
            console.error("Failed to move/delete:", err);
            toast.error(folder === "trash" ? "The mail could not be deleted" : "The mail could not be moved to the trash");
        }
    };

    const handleRestore = async () => {
        try {
            await moveMail(wallet, message.id, "inbox");
            onBack();
        } catch (err) {
            console.error("Failed to restore:", err);
            toast.error("The mail could not be restored");
        }
    };

    const hasThread = thread.length > 1;
    const shown = hasThread ? thread : [item];

    return (
        <div className="chat-thread">
            <div className="chat-bar">
                <button type="button" className="icon-btn" aria-label="Back to mail" onClick={onBack}>
                    <ArrowLeft size={16} />
                </button>
                <h2>
                    <span className="mail-title">{message.subject || "(No subject)"}</span>
                    {hasThread && <small>{thread.length} messages</small>}
                </h2>
                {folder === "trash" && (
                    <button type="button" className="icon-btn" aria-label="Restore to inbox" title="Restore to inbox" onClick={handleRestore}>
                        <Inbox size={15} />
                    </button>
                )}
                {folder === "trash" && confirmDelete ? (
                    <button type="button" className="btn small destructive" autoFocus onBlur={() => setConfirmDelete(false)} onClick={handleTrash}>
                        Delete for good
                    </button>
                ) : (
                    <button
                        type="button"
                        className="icon-btn"
                        aria-label={folder === "trash" ? "Delete permanently" : "Move to trash"}
                        title={folder === "trash" ? "Delete permanently" : "Move to trash"}
                        onClick={folder === "trash" ? () => setConfirmDelete(true) : handleTrash}
                    >
                        <Trash2 size={15} />
                    </button>
                )}
            </div>

            <div className="chat-scroll">
                {shown.map((threadItem, idx) => (
                    <ThreadMessageExt
                        key={threadItem.message.id}
                        item={threadItem}
                        isLatest={threadItem.message.id === item.message.id}
                        collapsible={hasThread && threadItem.message.id !== item.message.id}
                        defaultExpanded={idx >= shown.length - 2}
                    />
                ))}
                <p className="form-hint mail-foot">
                    <Lock size={10} aria-hidden="true" /> Encrypted with ML-KEM-768, signed with ML-DSA-65
                </p>
            </div>

            {folder !== "trash" && (
                <div className="chat-compose">
                    <button type="button" className="btn secondary block" onClick={() => onReply(item)}>
                        <Reply size={15} aria-hidden="true" /> Reply
                    </button>
                </div>
            )}
        </div>
    );
}
