import { useState, useEffect, useRef } from "react";
import { isNoteToSelf, parseTip } from "../../lib/messenger-envelope";
import {
    ArrowLeft, Send, Lock, Plus, Loader2,
    MessageCircle, CheckCircle2, XCircle, Timer,
    Paperclip, EyeOff, Image as ImageIcon, Video, X, Trash2, Ban
} from "lucide-react";
import { Sheet, toast } from "../wallet/ui";
import type { UnifiedWallet } from "../../lib/unified-wallet";
import { toMessengerWallet } from "../../lib/unified-wallet";
import {
    getConversations,
    getMessages,
    getWallets,
    sendMessage,
    createConversation,
    deleteConversation,
    registerWalletOnNode,
    fileToMediaPayload,
    MAX_MEDIA_SIZE,
    isWalletBlocked,
    blockWallet,
    unblockWallet,
    getBlockedWalletIds,
    buildSignedRequest,
    type Conversation,
    type Message,
    type MessageType,
    type Wallet,
    type WalletWithPrivateKeys,
} from "../../lib/pqc-messenger";
import { invalidate } from "../../lib/api-cache";
import { subscribeNewMessage, isMessengerWsConnected, setMessengerAuthSigner } from "../../lib/messenger-ws";

interface Props {
    wallet: UnifiedWallet;
}

function formatTime(dateInput: string | number | Date): string {
    try {
        const date = new Date(dateInput);
        if (isNaN(date.getTime())) return "";
        return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    } catch { return ""; }
}

export default function MessengerTab({ wallet }: Props) {
    const [conversations, setConversations] = useState<Conversation[]>([]);
    const [selected, setSelected] = useState<Conversation | null>(null);
    const [contacts, setContacts] = useState<Wallet[]>([]);
    const [showContacts, setShowContacts] = useState(false);
    const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [regStatus, setRegStatus] = useState<"pending" | "ok" | "error">("pending");
    const [regError, setRegError] = useState<string | null>(null);

    const messengerWallet = toMessengerWallet(wallet) as WalletWithPrivateKeys;

    const loadConversations = async () => {
        const convos = await getConversations(wallet.id, messengerWallet);
        setConversations(convos);
        setIsLoading(false);
    };

    const loadContacts = async () => {
        const wallets = await getWallets();
        const blocked = new Set(getBlockedWalletIds());
        setContacts(wallets.filter(w =>
            w.id !== wallet.id &&
            !blocked.has(w.id) && !blocked.has(w.signingPublicKey) && !blocked.has(w.encryptionPublicKey)
        ));
    };

    const doRegister = async () => {
        setRegStatus("pending");
        setRegError(null);
        try {
            await registerWalletOnNode(messengerWallet);
            setRegStatus("ok");
        } catch (err: any) {
            setRegStatus("error");
            setRegError(err.message || "Registration failed");
        }
    };

    useEffect(() => {
        doRegister();
        loadConversations();
        loadContacts();
        // Real-time: authenticate the socket as this wallet, then refetch the list on
        // each private new_message event (routing metadata only, never content).
        setMessengerAuthSigner(() =>
            buildSignedRequest({ action: "messenger_ws_subscribe" }, messengerWallet.signingPrivateKey, messengerWallet.signingPublicKey));
        const unsubscribe = subscribeNewMessage(() => {
            invalidate("messengerConversations");
            loadConversations();
        });
        // Safety-net poll: slow while the socket is up, fast if it isn't.
        const interval = setInterval(() => {
            if (!isMessengerWsConnected()) loadConversations();
        }, 3000);
        const slow = setInterval(loadConversations, 20000);
        return () => { unsubscribe(); setMessengerAuthSigner(null); clearInterval(interval); clearInterval(slow); };
    }, []);

    if (selected) {
        return (
            <ChatView
                conversation={selected}
                wallet={messengerWallet}
                onBack={() => setSelected(null)}
                onBlocked={() => {
                    setSelected(null);
                    loadConversations();
                }}
            />
        );
    }

    const startChat = async (ids: string[], name?: string) => {
        try {
            const convo = name ? await createConversation(messengerWallet, ids, name) : await createConversation(messengerWallet, ids);
            if (name) convo.name = name;
            setConversations(prev => [convo, ...prev]);
            setSelected(convo);
            setShowContacts(false);
        } catch (err) {
            console.error(err);
            toast.error("The chat could not be started", err instanceof Error ? err.message : undefined);
        }
    };

    return (
        <>
            <div className="chat-list">
                <div className="chat-bar">
                    <h2>Chats</h2>
                    <button type="button" className="icon-btn" aria-label="New chat" onClick={() => { setShowContacts(true); loadContacts(); }}>
                        <Plus size={16} />
                    </button>
                </div>
                {regStatus === "error" && (
                    <p className="chat-strip" role="alert">
                        <span>{regError || "This wallet could not be registered for chat."}</span>
                        <button type="button" className="link-btn" onClick={doRegister}>Try again</button>
                    </p>
                )}
                <div className="chat-scroll">
                    {isLoading ? (
                        <p className="form-hint chat-center"><Loader2 size={16} className="spin" /> Loading chats…</p>
                    ) : conversations.length === 0 ? (
                        <div className="empty-state">
                            <h3>No chats yet</h3>
                            <p>Messages are encrypted on this device before they leave it.</p>
                            <button type="button" className="btn small" style={{ marginTop: 12 }} onClick={() => { setShowContacts(true); loadContacts(); }}>
                                <Plus size={14} aria-hidden="true" /> New chat
                            </button>
                        </div>
                    ) : (
                        <ul className="chat-rows">
                            {conversations.map(convo => {
                                const myIds = new Set([wallet.id, wallet.signingPublicKey, wallet.encryptionPublicKey].filter(Boolean));
                                const isSelf = (p: any) => myIds.has(p.id) || myIds.has(p.signingPublicKey || "") || myIds.has(p.encryptionPublicKey || "");
                                const hasBot = convo.name === "Quantum Bot" || convo.participants?.some((p: any) => p.id?.startsWith("bot-"));
                                const isNoteToSelfConvo = !hasBot && isNoteToSelf(convo, myIds as Set<string>);
                                let other = convo.participants?.find((p: any) => !isSelf(p));
                                if (!other && wallet.displayName && convo.participants?.length === 2) {
                                    other = convo.participants.find((p: any) => p.displayName !== wallet.displayName);
                                }
                                const displayName = isNoteToSelfConvo
                                    ? "Note to Self"
                                    : (other?.displayName || (convo.name && convo.name !== wallet.displayName ? convo.name : null) || "Unknown");
                                const unread = convo.unreadCount ?? 0;
                                return (
                                    <li key={convo.id}>
                                        <button type="button" className="chat-row" onClick={() => setSelected(convo)}>
                                            <Avatar name={displayName} self={isNoteToSelfConvo} />
                                            <span className="chat-row-text">
                                                <strong>{displayName}</strong>
                                                <small>{convo.lastMessagePreview || "Encrypted message"}</small>
                                            </span>
                                            {unread > 0 && <span className="chat-unread">{unread > 9 ? "9+" : unread}</span>}
                                        </button>
                                        {confirmDelete === convo.id ? (
                                            <button
                                                type="button"
                                                className="btn small destructive"
                                                autoFocus
                                                onBlur={() => setConfirmDelete(null)}
                                                onClick={async () => {
                                                    try {
                                                        await deleteConversation(messengerWallet, convo.id);
                                                        setConversations(prev => prev.filter(c => c.id !== convo.id));
                                                    } catch (err) {
                                                        console.error("Delete failed:", err);
                                                        toast.error("The chat could not be deleted");
                                                    }
                                                    setConfirmDelete(null);
                                                }}
                                            >
                                                Delete
                                            </button>
                                        ) : (
                                            <button type="button" className="icon-btn" aria-label={`Delete chat with ${displayName}`} onClick={() => setConfirmDelete(convo.id)}>
                                                <Trash2 size={14} />
                                            </button>
                                        )}
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                </div>
            </div>
            {showContacts && (
                <Sheet title="New chat" onClose={() => setShowContacts(false)}>
                    <ul className="chat-rows">
                        <li>
                            <button type="button" className="chat-row" onClick={() => void startChat([wallet.id, wallet.id], "Note to Self")}>
                                <Avatar name="Note to Self" self />
                                <span className="chat-row-text">
                                    <strong>Note to Self</strong>
                                    <small>Private notes only you can read</small>
                                </span>
                            </button>
                        </li>
                        {contacts.map(c => (
                            <li key={c.id}>
                                <button type="button" className="chat-row" onClick={() => void startChat([wallet.id, c.id])}>
                                    <Avatar name={c.displayName} />
                                    <span className="chat-row-text">
                                        <strong>{c.displayName}</strong>
                                        <small className="mono">{c.signingPublicKey.substring(0, 16)}…</small>
                                    </span>
                                </button>
                            </li>
                        ))}
                    </ul>
                    {contacts.length === 0 && <p className="form-hint">Nobody else has registered for chat on this network yet.</p>}
                </Sheet>
            )}
        </>
    );
}

function Avatar({ name, self }: { name: string; self?: boolean }) {
    return (
        <span className={`chat-avatar${self ? " self" : ""}`} aria-hidden="true">
            {self ? <MessageCircle size={15} /> : (name.trim().charAt(0) || "?").toUpperCase()}
        </span>
    );
}

// Compact chat view for extension popup
function ChatView({
    conversation,
    wallet,
    onBack,
    onBlocked,
}: {
    conversation: Conversation;
    wallet: WalletWithPrivateKeys;
    onBack: () => void;
    onBlocked?: () => void;
}) {
    const [messages, setMessages] = useState<Message[]>([]);
    const [newMessage, setNewMessage] = useState("");
    const [isSending, setIsSending] = useState(false);
    const [isLoading, setIsLoading] = useState(true);
    const [stagedMedia, setStagedMedia] = useState<{ file: File; previewUrl: string } | null>(null);
    const [spoiler, setSpoiler] = useState(false);
    const [resolvedRecipient, setResolvedRecipient] = useState<Wallet | null>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const messagesEndRef = useRef<HTMLDivElement>(null);
    const prevCountRef = useRef(0);

    const chatMyIds = new Set([wallet.id, wallet.signingPublicKey, wallet.encryptionPublicKey].filter(Boolean));
    const chatIsSelf = (p: any) => chatMyIds.has(p.id) || chatMyIds.has(p.signingPublicKey || "") || chatMyIds.has(p.encryptionPublicKey || "");

    const chatHasBot = conversation.name === "Quantum Bot" || conversation.participants?.some((p: any) => p.id?.startsWith("bot-"));
    const isSelfConversation = !chatHasBot && isNoteToSelf(conversation, chatMyIds as Set<string>);

    let participantRecipient = isSelfConversation
        ? { id: wallet.id, displayName: wallet.displayName, signingPublicKey: wallet.signingPublicKey, encryptionPublicKey: wallet.encryptionPublicKey }
        : conversation.participants?.find((p: any) => !chatIsSelf(p));
    if (!participantRecipient && wallet.displayName && conversation.participants?.length === 2) {
        participantRecipient = conversation.participants.find((p: any) => p.displayName !== wallet.displayName);
    }
    const recipient = participantRecipient || resolvedRecipient;
    const recipientMainId = recipient?.id || recipient?.signingPublicKey || "";
    const [blocked, setBlocked] = useState(() => recipientMainId ? isWalletBlocked(recipientMainId) : false);

    const handleToggleBlock = () => {
        if (!recipientMainId) return;
        if (blocked) {
            unblockWallet(recipientMainId);
            setBlocked(false);
        } else {
            if (!confirm(`Block ${recipient?.displayName || "this user"}?`)) return;
            blockWallet(recipientMainId);
            setBlocked(true);
            onBlocked?.();
        }
    };

    useEffect(() => {
        if (!participantRecipient && conversation.participantIds) {
            const otherId = conversation.participantIds.find(id => !chatMyIds.has(id));
            if (otherId) {
                getWallets().then(wallets => {
                    const match = wallets.find(w => w.id === otherId || w.signingPublicKey === otherId);
                    if (match) setResolvedRecipient(match);
                }).catch(() => {});
            }
        }
    }, [participantRecipient, conversation.participantIds, wallet.id]);

    const loadMessages = async () => {
        try {
            const msgs = await getMessages(
                conversation.id,
                wallet,
                conversation.participants || []
            );
            setMessages(prev => {
                if (prev.length === 0) return msgs;
                const existing = new Map(prev.map(m => [m.id, m]));
                return msgs.map(m => {
                    const old = existing.get(m.id);
                    if (!old) return m;
                    const oldGood = old.plaintext && !old.plaintext.startsWith("[Unable");
                    const newBad = !m.plaintext || m.plaintext.startsWith("[Unable");
                    if (oldGood && newBad) {
                        return { ...m, plaintext: old.plaintext, signatureValid: old.signatureValid, mediaUrl: old.mediaUrl, mediaFileName: old.mediaFileName, messageType: old.messageType };
                    }
                    if (old.mediaUrl && !m.mediaUrl) {
                        return { ...m, mediaUrl: old.mediaUrl, mediaFileName: old.mediaFileName, messageType: old.messageType, plaintext: old.plaintext };
                    }
                    return m;
                });
            });
        } catch (err) { console.error(err); }
        setIsLoading(false);
    };

    useEffect(() => {
        loadMessages();
        // Instant refresh when the node says THIS conversation got a message.
        const unsubscribe = subscribeNewMessage((hint) => {
            if (hint.conversation_id !== conversation.id) return;
            invalidate("messengerMessages", conversation.id);
            loadMessages();
        });
        const fast = setInterval(() => {
            if (!isMessengerWsConnected()) loadMessages();
        }, 3000);
        const slow = setInterval(loadMessages, 10000);
        return () => { unsubscribe(); clearInterval(fast); clearInterval(slow); };
    }, [conversation.id]);

    useEffect(() => {
        if (messages.length > prevCountRef.current) {
            messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
        }
        prevCountRef.current = messages.length;
    }, [messages.length]);

    const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        if (file.size > MAX_MEDIA_SIZE) {
            alert(`File too large. Max ${MAX_MEDIA_SIZE / (1024 * 1024)} MB.`);
            return;
        }
        if (!file.type.startsWith("image/") && !file.type.startsWith("video/")) {
            alert("Only images and videos are supported.");
            return;
        }
        setStagedMedia({ file, previewUrl: URL.createObjectURL(file) });
        if (fileInputRef.current) fileInputRef.current.value = "";
    };

    const clearStagedMedia = () => {
        if (stagedMedia) {
            URL.revokeObjectURL(stagedMedia.previewUrl);
            setStagedMedia(null);
        }
    };

    const [sendError, setSendError] = useState<string | null>(null);

    const handleSend = async () => {
        if ((!newMessage.trim() && !stagedMedia) || isSending) return;
        setSendError(null);

        if (!recipient) {
            setSendError("Recipient not found. They may not be registered.");
            return;
        }

        setIsSending(true);

        let textToSend = newMessage.trim();
        let msgType: MessageType = "text";

        if (stagedMedia) {
            try {
                const { payload, messageType } = await fileToMediaPayload(stagedMedia.file);
                textToSend = payload;
                msgType = messageType;
                clearStagedMedia();
            } catch (err) {
                setSendError(err instanceof Error ? err.message : "Failed to process media.");
                setIsSending(false);
                return;
            }
        }

        setNewMessage("");

        try {
            let recipientKey = recipient.encryptionPublicKey;
            if (!recipientKey) {
                const wallets = await getWallets();
                const match = wallets.find(w => w.id === recipient.id);
                if (!match?.encryptionPublicKey) {
                    setSendError("Recipient's encryption key not found");
                    setIsSending(false);
                    return;
                }
                recipientKey = match.encryptionPublicKey;
            }
            const msg = await sendMessage(
                conversation.id, textToSend, wallet, recipientKey,
                false, undefined, msgType, spoiler
            );
            setMessages(prev => [...prev, msg]);
        } catch (err: any) {
            console.error("Send failed:", err);
            setSendError(err.message || "Send failed");
        }
        setIsSending(false);
        setSpoiler(false);
    };

    const title = isSelfConversation ? "Note to Self" : (conversation.name || recipient?.displayName || "Unknown");
    return (
        <div className="chat-thread">
            <div className="chat-bar">
                <button type="button" className="icon-btn" aria-label="Back to chats" onClick={onBack}>
                    <ArrowLeft size={16} />
                </button>
                <Avatar name={title} self={isSelfConversation} />
                <span className="chat-row-text">
                    <strong>{title}</strong>
                    <small><Lock size={9} aria-hidden="true" /> ML-KEM-768 + ML-DSA-65</small>
                </span>
                {recipient && !isSelfConversation && (
                    <button
                        type="button"
                        onClick={handleToggleBlock}
                        className={`icon-btn${blocked ? " active danger" : ""}`}
                        aria-label={blocked ? "Unblock this person" : "Block this person"}
                        title={blocked ? "Unblock" : "Block"}
                    >
                        <Ban size={15} />
                    </button>
                )}
            </div>

            <div className="chat-scroll chat-messages">
                {isLoading ? (
                    <p className="form-hint chat-center"><Loader2 size={16} className="spin" /> Loading messages…</p>
                ) : messages.length === 0 ? (
                    <div className="empty-state chat-center">
                        <h3>No messages yet</h3>
                        <p>Say hello. Only the two of you can read it.</p>
                    </div>
                ) : (
                    messages.map(msg => {
                        const isOwn = msg.senderWalletId === wallet.id ||
                            msg.senderWalletId === wallet.signingPublicKey;
                        return (
                            <MessageBubble key={msg.id} msg={msg} isOwn={isOwn} />
                        );
                    })
                )}
                <div ref={messagesEndRef} />
            </div>

            <div className="chat-compose">
                {sendError && <p className="form-error" role="alert">{sendError}</p>}
                {stagedMedia && (
                    <div className="chat-staged">
                        {stagedMedia.file.type.startsWith("video/") ? (
                            <span className="chat-staged-file"><Video size={14} aria-hidden="true" /> {stagedMedia.file.name}</span>
                        ) : (
                            <img src={stagedMedia.previewUrl} alt="Attachment preview" />
                        )}
                        <small>{(stagedMedia.file.size / 1024).toFixed(0)} KB</small>
                        <button type="button" className="icon-btn" aria-label="Remove attachment" onClick={clearStagedMedia}>
                            <X size={14} />
                        </button>
                    </div>
                )}
                <div className="chat-input-row">
                    <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/*,video/*"
                        onChange={handleFileSelect}
                        hidden
                    />
                    <button
                        type="button"
                        className="icon-btn"
                        onClick={() => fileInputRef.current?.click()}
                        disabled={isSending}
                        aria-label="Attach an image or video"
                        title="Attach an image or video"
                    >
                        <Paperclip size={15} />
                    </button>
                    <button
                        type="button"
                        className={`icon-btn${spoiler ? " active" : ""}`}
                        onClick={() => setSpoiler(!spoiler)}
                        aria-pressed={spoiler}
                        aria-label="Send as a spoiler"
                        title={spoiler ? "Spoiler: on" : "Send as a spoiler (hidden until tapped)"}
                    >
                        <EyeOff size={15} />
                    </button>
                    <input
                        type="text"
                        className="input"
                        placeholder={stagedMedia ? "Caption (optional)" : spoiler ? "Spoiler message" : "Message"}
                        value={newMessage}
                        onChange={e => setNewMessage(e.target.value)}
                        onKeyDown={e => e.key === "Enter" && handleSend()}
                    />
                    <button
                        type="button"
                        className="btn chat-send"
                        onClick={handleSend}
                        disabled={(!newMessage.trim() && !stagedMedia) || isSending}
                        aria-label="Send"
                    >
                        {isSending ? <Loader2 size={15} className="spin" /> : <Send size={15} />}
                    </button>
                </div>
            </div>
        </div>
    );
}

// Compact message bubble with media + spoiler support
function MessageBubble({ msg, isOwn }: { msg: Message; isOwn: boolean }) {
    const [revealed, setRevealed] = useState(false);
    const isSpoiler = msg.spoiler && !revealed;

    return (
        <div className={`bubble-row${isOwn ? " own" : ""}`}>
            <div className="bubble">
                {!isOwn && <p className="bubble-from">{msg.senderDisplayName}</p>}

                <div className="bubble-content">
                    {isSpoiler && (
                        <button type="button" className="bubble-spoiler" onClick={() => setRevealed(true)}>
                            <EyeOff size={12} aria-hidden="true" />
                            {msg.messageType !== "text" ? "Spoiler" : "Tap to reveal"}
                        </button>
                    )}
                    <div className={isSpoiler ? "bubble-hidden" : ""}>
                        {msg.mediaUrl && msg.messageType === "image" ? (
                            <>
                                <img src={msg.mediaUrl} alt={msg.mediaFileName || "Image"} className="bubble-media" />
                                {msg.mediaFileName && !isSpoiler && <p className="bubble-file">{msg.mediaFileName}</p>}
                            </>
                        ) : msg.mediaUrl && msg.messageType === "video" ? (
                            <>
                                <video src={isSpoiler ? undefined : msg.mediaUrl} controls={!isSpoiler} className="bubble-media" />
                                {msg.mediaFileName && !isSpoiler && <p className="bubble-file">{msg.mediaFileName}</p>}
                            </>
                        ) : (
                            <p className="bubble-text">
                                {msg.plaintext?.startsWith("[Unable") ? (
                                    <em>{msg.plaintext}</em>
                                ) : (() => {
                                    // Qwalla tip: [tip:AMOUNT:SYMBOL]
                                    const tip = parseTip(msg.plaintext);
                                    return tip ? <strong>Tip: {tip.amount} {tip.symbol}</strong> : msg.plaintext;
                                })()}
                            </p>
                        )}
                    </div>
                </div>

                {msg.reactions && msg.reactions.length > 0 && (
                    <div className="bubble-reactions">
                        {msg.reactions.map((e, i) => <span key={i}>{e}</span>)}
                    </div>
                )}
                <div className="bubble-meta">
                    <span>{formatTime(msg.createdAt)}</span>
                    {msg.spoiler && <EyeOff size={10} aria-label="Spoiler" />}
                    {msg.selfDestruct && <Timer size={10} aria-label="Disappearing message" />}
                    {msg.signatureValid ? (
                        <CheckCircle2 size={10} className="ok" aria-label="Signature verified" />
                    ) : (
                        <XCircle size={10} className="bad" aria-label="Signature not verified" />
                    )}
                </div>
            </div>
        </div>
    );
}
