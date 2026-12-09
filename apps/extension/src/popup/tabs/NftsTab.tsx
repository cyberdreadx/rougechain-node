import { useState, useEffect, useCallback } from "react";
import { Image, Plus, RefreshCw, Send, Loader2, Flame, Lock, Unlock } from "lucide-react";
import type { UnifiedWallet } from "../../lib/unified-wallet";
import { getCoreApiBaseUrl, getCoreApiHeaders, ensureNodeChainId, bindToSelectedNetwork } from "../../lib/network";
import {
    getNftOwned,
    getNftCollections,
    invalidateNfts,
    type NftCollection,
    type NftToken,
} from "../../lib/pqc-wallet";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { Sheet, toast } from "../wallet/ui";

interface Props {
    wallet: UnifiedWallet;
}

type View = "gallery" | "create-collection" | "mint" | "transfer" | "detail";

// --- Signing utilities (mirror WalletTab: canonical sorted JSON + ML-DSA-65) ---
const sortKeysDeep = (obj: any): any => {
    if (Array.isArray(obj)) return obj.map(sortKeysDeep);
    if (obj && typeof obj === "object") {
        const sorted: any = {};
        for (const k of Object.keys(obj).sort()) sorted[k] = sortKeysDeep(obj[k]);
        return sorted;
    }
    return obj;
};

const hexToBytes = (hex: string): Uint8Array => {
    const bytes = new Uint8Array(hex.length / 2);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    return bytes;
};

const bytesToHex = (bytes: Uint8Array): string =>
    Array.from(bytes).map(b => b.toString(16).padStart(2, "0")).join("");

export default function NftsTab({ wallet }: Props) {
    const [myNfts, setMyNfts] = useState<NftToken[]>([]);
    const [collections, setCollections] = useState<NftCollection[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [view, setView] = useState<View>("gallery");
    const [confirmBurn, setConfirmBurn] = useState(false);

    // Create collection state
    const [colSymbol, setColSymbol] = useState("");
    const [colName, setColName] = useState("");
    const [colMaxSupply, setColMaxSupply] = useState("");
    const [colRoyalty, setColRoyalty] = useState("");
    const [colRoyaltyRecipient, setColRoyaltyRecipient] = useState("");
    const [colImage, setColImage] = useState("");
    const [colDescription, setColDescription] = useState("");

    // Mint state
    const [mintColId, setMintColId] = useState("");
    const [mintName, setMintName] = useState("");
    const [mintUri, setMintUri] = useState("");

    // Transfer state
    const [transferNft, setTransferNft] = useState<NftToken | null>(null);
    const [transferTo, setTransferTo] = useState("");
    const [transferPrice, setTransferPrice] = useState("");

    const [isSubmitting, setIsSubmitting] = useState(false);

    const baseUrl = getCoreApiBaseUrl();

    const refresh = useCallback(async (showSpinner = true) => {
        if (showSpinner) setIsLoading(true);
        try {
            const [nfts, cols] = await Promise.all([
                getNftOwned(wallet.signingPublicKey),
                getNftCollections(),
            ]);
            setMyNfts(nfts);
            setCollections(cols);
        } catch (err) {
            console.error("NftsTab refresh:", err);
        }
        setIsLoading(false);
    }, [wallet.signingPublicKey]);

    useEffect(() => {
        refresh();
        const interval = setInterval(() => refresh(false), 15_000);
        return () => clearInterval(interval);
    }, [refresh]);

    const showResult = (msg: string, isError = false) => {
        if (isError) toast.error("That did not go through", msg);
        else toast.success(msg, "It shows here with the next block.");
    };

    // Canonicalize + ML-DSA-65 sign the payload, then submit the v2 signed tx.
    // The node re-serializes the received payload and verifies the signature over
    // the same sorted-key bytes, so signing sortKeysDeep(payload) is required.
    const signAndPost = async (endpoint: string, payload: Record<string, unknown>) => {
        if (!baseUrl) throw new Error("No node configured");
        // Network binding: check the node's chain id once, then sign the selected network's.
        await ensureNodeChainId(baseUrl);
        const sorted = sortKeysDeep(bindToSelectedNetwork(payload));
        const payloadBytes = new TextEncoder().encode(JSON.stringify(sorted));
        const signature = bytesToHex(ml_dsa65.sign(payloadBytes, hexToBytes(wallet.signingPrivateKey)));
        const res = await fetch(`${baseUrl}${endpoint}`, {
            method: "POST",
            headers: { ...getCoreApiHeaders(), "Content-Type": "application/json" },
            body: JSON.stringify({ payload: sorted, signature, public_key: wallet.signingPublicKey }),
        });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || "Failed");
        invalidateNfts();
        return data;
    };

    const handleCreateCollection = async () => {
        if (!colSymbol || !colName || isSubmitting) return;
        setIsSubmitting(true);
        try {
            await signAndPost("/v2/nft/collection/create", {
                type: "nft_create_collection",
                from: wallet.signingPublicKey,
                symbol: colSymbol.toUpperCase(),
                name: colName,
                maxSupply: colMaxSupply ? parseInt(colMaxSupply) : undefined,
                royaltyBps: colRoyalty ? parseInt(colRoyalty) : undefined,
                royaltyRecipient: colRoyaltyRecipient.trim() || undefined,
                image: colImage || undefined,
                description: colDescription || undefined,
                fee: 50,
                timestamp: Date.now(),
                nonce: crypto.randomUUID(),
            });
            showResult(`Collection ${colSymbol.toUpperCase()} created`);
            setView("gallery");
            setColSymbol(""); setColName(""); setColMaxSupply(""); setColRoyalty(""); setColRoyaltyRecipient(""); setColImage(""); setColDescription("");
            refresh();
        } catch (err: any) {
            showResult(err.message, true);
        }
        setIsSubmitting(false);
    };

    const handleMint = async () => {
        if (!mintColId || !mintName || isSubmitting) return;
        setIsSubmitting(true);
        try {
            await signAndPost("/v2/nft/mint", {
                type: "nft_mint",
                from: wallet.signingPublicKey,
                collectionId: mintColId,
                name: mintName,
                metadataUri: mintUri || undefined,
                fee: 5,
                timestamp: Date.now(),
                nonce: crypto.randomUUID(),
            });
            showResult(`Minted "${mintName}"`);
            setView("gallery");
            setMintName(""); setMintUri("");
            refresh();
        } catch (err: any) {
            showResult(err.message, true);
        }
        setIsSubmitting(false);
    };

    const handleTransfer = async () => {
        if (!transferNft || !transferTo || isSubmitting) return;
        setIsSubmitting(true);
        try {
            await signAndPost("/v2/nft/transfer", {
                type: "nft_transfer",
                from: wallet.signingPublicKey,
                collectionId: transferNft.collection_id,
                tokenId: transferNft.token_id,
                to: transferTo,
                salePrice: transferPrice ? parseFloat(transferPrice) : undefined,
                fee: 1,
                timestamp: Date.now(),
                nonce: crypto.randomUUID(),
            });
            showResult(`Transferred "${transferNft.name}"`);
            setView("gallery");
            setTransferNft(null); setTransferTo(""); setTransferPrice("");
            refresh();
        } catch (err: any) {
            showResult(err.message, true);
        }
        setIsSubmitting(false);
    };

    const handleBurn = async (nft: NftToken) => {
        if (isSubmitting) return;
        setIsSubmitting(true);
        try {
            await signAndPost("/v2/nft/burn", {
                type: "nft_burn",
                from: wallet.signingPublicKey,
                collectionId: nft.collection_id,
                tokenId: nft.token_id,
                fee: 0.1,
                timestamp: Date.now(),
                nonce: crypto.randomUUID(),
            });
            showResult(`Burned "${nft.name}"`);
            setView("gallery");
            setTransferNft(null);
            setConfirmBurn(false);
            refresh();
        } catch (err: any) {
            showResult(err.message, true);
        }
        setIsSubmitting(false);
    };

    const handleToggleLock = async (nft: NftToken) => {
        if (isSubmitting) return;
        setIsSubmitting(true);
        try {
            await signAndPost("/v2/nft/lock", {
                type: "nft_lock",
                from: wallet.signingPublicKey,
                collectionId: nft.collection_id,
                tokenId: nft.token_id,
                locked: !nft.locked,
                fee: 0.1,
                timestamp: Date.now(),
                nonce: crypto.randomUUID(),
            });
            showResult(nft.locked ? "Unlocked" : "Locked");
            setTransferNft({ ...nft, locked: !nft.locked });
            refresh();
        } catch (err: any) {
            showResult(err.message, true);
        }
        setIsSubmitting(false);
    };

    const collectionOf = (id: string) => collections.find((c) => c.collection_id === id);
    const closeSheet = () => {
        setView("gallery");
        setTransferNft(null);
        setConfirmBurn(false);
    };
    const busyLabel = (label: string) => (isSubmitting ? <><Loader2 size={15} className="spin" /> Signing…</> : label);
    const myCollections = collections.filter((c) => c.creator === wallet.signingPublicKey && !c.frozen);

    return (
        <>
            <div className="view">
                <section className="panel">
                    <div className="panel-head">
                        <h2>Your NFTs</h2>
                        <button type="button" className="icon-btn" aria-label="Refresh" onClick={() => refresh()} disabled={isLoading}>
                            <RefreshCw size={14} className={isLoading ? "spin" : ""} />
                        </button>
                    </div>
                    {myNfts.length === 0 ? (
                        <div className="empty-state">
                            <h3>{isLoading ? "Loading…" : "No NFTs yet"}</h3>
                            {!isLoading && <p>NFTs sent to this wallet, or minted by it, appear here.</p>}
                        </div>
                    ) : (
                        <ul className="nft-grid">
                            {myNfts.map((nft) => (
                                <li key={`${nft.collection_id}-${nft.token_id}`}>
                                    <button type="button" onClick={() => { setTransferNft(nft); setConfirmBurn(false); setView("detail"); }}>
                                        <NftArt nft={nft} />
                                        <strong>{nft.name}</strong>
                                        <small>
                                            {collectionOf(nft.collection_id)?.symbol ?? "NFT"} #{nft.token_id}
                                            {nft.locked && " · locked"}
                                        </small>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                </section>
                <div className="actions">
                    <button type="button" className="btn line" onClick={() => setView("mint")}>
                        <Plus size={15} aria-hidden="true" /> Mint
                    </button>
                    <button type="button" className="btn line" onClick={() => setView("create-collection")}>
                        <Plus size={15} aria-hidden="true" /> New collection
                    </button>
                </div>
            </div>

            {view === "detail" && transferNft && (
                <Sheet title={transferNft.name} onClose={closeSheet}>
                    <div className="nft-detail-art">
                        <NftArt nft={transferNft} />
                    </div>
                    <dl className="review-list">
                        <div>
                            <dt>Collection</dt>
                            <dd>{collectionOf(transferNft.collection_id)?.name ?? `${transferNft.collection_id.slice(0, 14)}…`}</dd>
                        </div>
                        <div>
                            <dt>Token</dt>
                            <dd className="mono">#{transferNft.token_id}</dd>
                        </div>
                        <div>
                            <dt>State</dt>
                            <dd>{transferNft.locked ? "Locked: it cannot be sent" : "Can be sent"}</dd>
                        </div>
                    </dl>
                    {!confirmBurn ? (
                        <div className="form">
                            <button type="button" className="btn block" disabled={transferNft.locked || isSubmitting} onClick={() => setView("transfer")}>
                                <Send size={15} aria-hidden="true" /> Send
                            </button>
                            <div className="actions">
                                <button type="button" className="btn secondary" disabled={isSubmitting} onClick={() => void handleToggleLock(transferNft)}>
                                    {transferNft.locked ? <Unlock size={15} aria-hidden="true" /> : <Lock size={15} aria-hidden="true" />}
                                    {isSubmitting ? "Signing…" : transferNft.locked ? "Unlock" : "Lock"}
                                </button>
                                <button type="button" className="btn line" disabled={isSubmitting} onClick={() => setConfirmBurn(true)}>
                                    <Flame size={15} aria-hidden="true" /> Burn
                                </button>
                            </div>
                            <p className="form-hint">Locking or unlocking costs 0.1 XRGE.</p>
                        </div>
                    ) : (
                        <div className="form">
                            <p className="notice warning">Burning destroys this NFT for good. Nobody can bring it back. It costs 0.1 XRGE.</p>
                            <div className="actions">
                                <button type="button" className="btn secondary" onClick={() => setConfirmBurn(false)} disabled={isSubmitting}>
                                    Keep it
                                </button>
                                <button type="button" className="btn line" onClick={() => void handleBurn(transferNft)} disabled={isSubmitting}>
                                    {isSubmitting ? "Signing…" : "Burn it"}
                                </button>
                            </div>
                        </div>
                    )}
                </Sheet>
            )}

            {view === "transfer" && transferNft && (
                <Sheet title={`Send ${transferNft.name}`} onClose={() => setView("detail")}>
                    <form
                        className="form"
                        onSubmit={(e) => {
                            e.preventDefault();
                            void handleTransfer();
                        }}
                    >
                        <label className="field">
                            Recipient's public key
                            <textarea className="input mono" rows={3} value={transferTo} onChange={(e) => setTransferTo(e.target.value.trim())} autoComplete="off" spellCheck={false} />
                        </label>
                        <label className="field">
                            Sale price in XRGE (optional)
                            <input className="input" inputMode="decimal" placeholder="0" value={transferPrice} onChange={(e) => setTransferPrice(e.target.value)} />
                        </label>
                        <p className="notice">Costs 1 XRGE. With a sale price, the collection's royalty is paid from it. A transfer cannot be undone.</p>
                        <button type="submit" className="btn block" disabled={!transferTo || isSubmitting}>
                            {busyLabel("Send NFT")}
                        </button>
                    </form>
                </Sheet>
            )}

            {view === "mint" && (
                <Sheet title="Mint an NFT" onClose={closeSheet}>
                    {myCollections.length === 0 ? (
                        <div className="empty-state">
                            <h3>No collection to mint into</h3>
                            <p>You can mint into collections this wallet created. Create one first.</p>
                        </div>
                    ) : (
                        <form
                            className="form"
                            onSubmit={(e) => {
                                e.preventDefault();
                                void handleMint();
                            }}
                        >
                            <label className="field">
                                Collection
                                <select className="input" value={mintColId} onChange={(e) => setMintColId(e.target.value)}>
                                    <option value="">Choose a collection</option>
                                    {myCollections.map((c) => (
                                        <option key={c.collection_id} value={c.collection_id}>
                                            {c.symbol} · {c.name} ({c.minted} minted)
                                        </option>
                                    ))}
                                </select>
                            </label>
                            <label className="field">
                                Name
                                <input className="input" placeholder="Piece #1" value={mintName} onChange={(e) => setMintName(e.target.value)} />
                            </label>
                            <label className="field">
                                Image or metadata address (optional)
                                <input className="input" placeholder="https://…" value={mintUri} onChange={(e) => setMintUri(e.target.value)} autoComplete="off" />
                            </label>
                            <p className="notice">Costs 5 XRGE. The NFT goes to this wallet.</p>
                            <button type="submit" className="btn block" disabled={!mintColId || !mintName || isSubmitting}>
                                {busyLabel("Mint NFT")}
                            </button>
                        </form>
                    )}
                </Sheet>
            )}

            {view === "create-collection" && (
                <Sheet title="New collection" onClose={closeSheet}>
                    <form
                        className="form"
                        onSubmit={(e) => {
                            e.preventDefault();
                            void handleCreateCollection();
                        }}
                    >
                        <label className="field">
                            Name
                            <input className="input" placeholder="My Collection" value={colName} onChange={(e) => setColName(e.target.value)} />
                        </label>
                        <label className="field">
                            Symbol
                            <input className="input" placeholder="ART" maxLength={10} value={colSymbol} onChange={(e) => setColSymbol(e.target.value.toUpperCase())} />
                        </label>
                        <label className="field">
                            Description (optional)
                            <input className="input" value={colDescription} onChange={(e) => setColDescription(e.target.value)} />
                        </label>
                        <label className="field">
                            Image address (optional)
                            <input className="input" placeholder="https://…" value={colImage} onChange={(e) => setColImage(e.target.value)} autoComplete="off" />
                        </label>
                        <div className="field-pair">
                            <label className="field">
                                Max supply (optional)
                                <input className="input" inputMode="numeric" value={colMaxSupply} onChange={(e) => setColMaxSupply(e.target.value)} />
                            </label>
                            <label className="field">
                                Royalty, in 0.01 %
                                <input className="input" inputMode="numeric" placeholder="250 = 2.5 %" value={colRoyalty} onChange={(e) => setColRoyalty(e.target.value)} />
                            </label>
                        </div>
                        <label className="field">
                            Royalty goes to (optional)
                            <input className="input mono" placeholder="This wallet" value={colRoyaltyRecipient} onChange={(e) => setColRoyaltyRecipient(e.target.value)} autoComplete="off" spellCheck={false} />
                        </label>
                        <p className="notice">Costs 50 XRGE. The royalty and who receives it are fixed at creation. Use an ordinary wallet address for the royalty, or leave it empty to receive it yourself.</p>
                        <button type="submit" className="btn block" disabled={!colSymbol || !colName || isSubmitting}>
                            {busyLabel("Create collection")}
                        </button>
                    </form>
                </Sheet>
            )}
        </>
    );
}

/** The NFT's picture when its address loads as an image; a plain mark otherwise. */
function NftArt({ nft }: { nft: NftToken }) {
    const [broken, setBroken] = useState(false);
    return (
        <span className="nft-art">
            {nft.metadata_uri && !broken ? <img src={nft.metadata_uri} alt="" loading="lazy" onError={() => setBroken(true)} /> : <Image size={22} aria-hidden="true" />}
        </span>
    );
}
