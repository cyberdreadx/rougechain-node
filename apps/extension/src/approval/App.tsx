import { useState, useEffect, type ReactNode } from "react";
import { Shield, Link2, FileSignature, Send, AlertTriangle, Code2, Upload } from "lucide-react";
import type { ContractTxDetails } from "../lib/contract-tx";
import { MISSING_CHAIN_ID_WARNING, type NetworkReview } from "../lib/chain-binding";
import type { SignMessageReview } from "@rougechain/core/message-signing";
import SignMessageView, { signMessageHasDanger } from "./SignMessageView";

/**
 * Approval popup — opened by the service worker when a dApp
 * requests connect / signTransaction / signMessage / sendTransaction.
 *
 * URL params:
 *   id     — unique request ID stored in chrome.storage.session
 *   type   — "connect" | "sign" | "sign-message" | "send"
 *   origin — requesting site origin
 */

type ApprovalType = "connect" | "sign" | "sign-message" | "send" | "evm-connect" | "evm-personal-sign" | "evm-send";

interface PendingRequest {
    id: string;
    type: ApprovalType;
    origin: string;
    favicon?: string;
    payload?: Record<string, unknown>;
    details?: ContractTxDetails;
    /** RougeChain network the payload is signed for (sign / send), from the service worker. */
    network?: NetworkReview;
}

const isEvm = (t: ApprovalType) => t.startsWith("evm-");

function shortAddr(a: string): string {
    return a.length > 16 ? `${a.slice(0, 8)}…${a.slice(-6)}` : a;
}

function formatXrge(n: number): string {
    return n.toLocaleString(undefined, { maximumFractionDigits: 6 });
}

function Row({ label, children, title }: { label: string; children: ReactNode; title?: string }) {
    return (
        <div className="ap-row" title={title}>
            <span className="ap-label">{label}</span>
            <span className="ap-value">{children}</span>
        </div>
    );
}

/** Contract call / deployment summary (details are derived by the service worker). */
function ContractTxView({ details, sending }: { details: ContractTxDetails; sending: boolean }) {
    if (details.kind === "contract_call") {
        return (
            <div className="ap-stack">
                <div className="ap-line ap-center ap-warn-text">
                    <Code2 className="ap-ico" />
                    <span>{sending ? "Call a smart contract" : "Sign a smart contract call"}</span>
                </div>
                {details.attach && (
                    <div className="ap-alert warn ap-center">
                        <p className="ap-pay">
                            Pays {details.attach.display} {details.attach.symbol} to the contract
                        </p>
                        <p className="ap-alert-body">(only if the call succeeds)</p>
                        {details.attach.symbol !== "XRGE" && (
                            <p className="form-hint">Raw token units, as signed.</p>
                        )}
                    </div>
                )}
                <div className="ap-box">
                    <Row label="Contract" title={details.contractAddr}>
                        <span className="mono ap-small">{shortAddr(details.contractAddr)}</span>
                    </Row>
                    <Row label="Method"><span className="mono ap-small ap-strong">{details.method}</span></Row>
                    <Row label="Gas limit">
                        <span className="mono ap-small">{details.gasLimit.toLocaleString()}</span>
                        {details.gasLimitDefaulted && <span className="ap-sub ap-warn-text">not set: node default</span>}
                    </Row>
                    <Row label="Max fee"><span className="ap-strong">{formatXrge(details.maxFeeXrge)} XRGE</span></Row>
                    {details.attach && (
                        <Row label="Payment">
                            <span className="ap-strong">{details.attach.display} {details.attach.symbol}</span>
                        </Row>
                    )}
                    {details.attach?.symbol === "XRGE" && (
                        <Row label="Max total cost">
                            <span className="ap-strong">{details.maxTotalXrge} XRGE</span>
                            <span className="ap-sub">gas fee + payment</span>
                        </Row>
                    )}
                </div>
                <div className="ap-stack tight">
                    <p className="form-hint">
                        Arguments ({details.argsBytes.toLocaleString()} bytes)
                    </p>
                    <div className="ap-box ap-scroll ap-h160">
                        <pre className="ap-pre">{details.argsPretty}</pre>
                        {details.argsTruncated && (
                            <p className="form-hint ap-warn-text">Truncated for display. The full arguments are signed.</p>
                        )}
                    </div>
                </div>
                <p className="form-hint ap-center">
                    The fee is gas limit × 0.000001 XRGE, charged up front. The contract sees this wallet as the caller.
                    {details.attach && " If the call fails, the payment stays with you but the fee is still charged."}
                </p>
            </div>
        );
    }
    return (
        <div className="ap-stack">
            <div className="ap-line ap-center ap-danger-text">
                <Upload className="ap-ico" />
                <span>{sending ? "Deploy a smart contract" : "Sign a smart contract deployment"}</span>
            </div>
            <div className="ap-box">
                <Row label="WASM size"><span className="mono ap-small">{details.wasmSize.toLocaleString()} bytes</span></Row>
                <Row label="Address" title={details.predictedAddress}>
                    <span className="mono ap-small">{details.predictedAddress}</span>
                </Row>
                <Row label="Code hash" title={details.codeHash}>
                    <span className="mono ap-small">{shortAddr(details.codeHash)}</span>
                </Row>
                <Row label="Fee"><span className="ap-strong">{formatXrge(details.feeXrge)} XRGE</span></Row>
            </div>
            <p className="form-hint ap-center">
                The contract is installed at this address once the transaction is mined. You are its deployer.
            </p>
        </div>
    );
}

/** Which network this signature is valid on (the payload's `chainId`), or a warning if none. */
function NetworkBanner({ network }: { network?: NetworkReview }) {
    if (!network) {
        return <p className="form-error ap-center">Network information is missing. Deny this request.</p>;
    }
    if (network.missing) {
        return (
            <div className="ap-alert warn">
                <div className="ap-alert-title ap-line">
                    <AlertTriangle className="ap-ico" />
                    <span>No network specified</span>
                </div>
                <p className="ap-alert-body">{MISSING_CHAIN_ID_WARNING}</p>
                <p className="form-hint">Wallet network: {network.selectedName}</p>
            </div>
        );
    }
    return (
        <div className="ap-box">
            <Row label="Network" title={network.chainId ?? undefined}>
                <span className="ap-strong">{network.name}</span>
                <span className="ap-sub mono">{network.chainId}</span>
            </Row>
        </div>
    );
}

export default function ApprovalApp() {
    const [request, setRequest] = useState<PendingRequest | null>(null);
    const [closing, setClosing] = useState(false);

    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const id = params.get("id") || "";
        const type = (params.get("type") || "connect") as ApprovalType;
        const origin = params.get("origin") || "Unknown";
        const favicon = params.get("favicon") || "";

        // Load full request data from storage
        chrome.storage.session.get(`approval-${id}`, (data) => {
            const stored = data[`approval-${id}`];
            setRequest({
                id,
                type,
                origin,
                favicon,
                payload: stored?.payload,
                details: stored?.details,
                network: stored?.network,
            });
        });
    }, []);

    const respond = async (approved: boolean) => {
        if (!request || closing) return;
        setClosing(true);

        // Write response to session storage — service worker is listening
        await chrome.storage.session.set({
            [`approval-response-${request.id}`]: {
                approved,
                timestamp: Date.now(),
            },
        });

        // Small delay so the service worker picks it up before window closes
        setTimeout(() => window.close(), 150);
    };

    if (!request) {
        return (
            <div className="splash ap-loading">
                <div className="ap-spinner" />
            </div>
        );
    }

    const domain = (() => {
        try { return new URL(request.origin).hostname; }
        catch { return request.origin; }
    })();

    const kind = request.type;
    const isConnect = kind === "connect" || kind === "evm-connect";
    const isSign = kind === "sign" || kind === "sign-message" || kind === "evm-personal-sign";
    // signMessage: the service worker stores its review of the message as the payload.
    const messageReview = kind === "sign-message" && request.payload && typeof request.payload.display === "string"
        ? (request.payload as unknown as SignMessageReview)
        : null;
    const messageDanger = !!messageReview && signMessageHasDanger(messageReview);
    const isSend = kind === "send" || kind === "evm-send";
    const evm = isEvm(kind);
    const p = request.payload || {};

    return (
        <div className="ap-shell">
            {/* Header */}
            <header className="topbar">
                <div className="wordmark">
                    <img src="/xrge-logo.webp" alt="" />
                    <span>RougeChain</span>
                </div>
            </header>

            {/* Content */}
            <div className="ap-body">
                {/* Icon + Type */}
                <div className="ap-hero">
                    <div className={`ap-icon ${isConnect ? "connect" : isSign ? "sign" : "send"}`}>
                        {isConnect && <Link2 className="ap-ico-lg" />}
                        {isSign && <FileSignature className="ap-ico-lg" />}
                        {isSend && <Send className="ap-ico-lg" />}
                    </div>
                    <h2 className="ap-title">
                        {isConnect && "Connection Request"}
                        {isSign && (kind === "sign-message"
                            ? (messageReview?.signIn ? "Sign-In Request" : "Message Signature")
                            : request.details ? "Contract Signature" : "Signature Request")}
                        {isSend && (request.details ? "Contract Transaction" : "Transaction Request")}
                    </h2>
                    {evm && (
                        <span className="ap-pill">
                            {String(p.chain || "Base")} · EVM
                        </span>
                    )}
                </div>

                {/* Origin */}
                <div className="ap-origin">
                    {request.favicon ? (
                        <img src={request.favicon} alt="" className="ap-favicon" />
                    ) : (
                        <div className="ap-favicon">
                            {domain.charAt(0).toUpperCase()}
                        </div>
                    )}
                    <div>
                        <p className="ap-strong">{domain}</p>
                        <p className="form-hint ap-trunc">{request.origin}</p>
                    </div>
                </div>

                {/* RougeChain network the signature is bound to */}
                {(request.type === "sign" || request.type === "send") && (
                    <NetworkBanner network={request.network} />
                )}

                {/* Type-specific content */}
                {request.type === "connect" && (
                    <div className="ap-stack">
                        <p className="ap-lead">
                            This site wants to connect to your RougeChain wallet.
                        </p>
                        <div className="ap-box">
                            <p className="ap-caps">This will allow the site to:</p>
                            <div className="ap-line">
                                <Shield className="ap-ico ap-ok" />
                                <span>View your public key</span>
                            </div>
                            <div className="ap-line">
                                <Shield className="ap-ico ap-ok" />
                                <span>Check your balance</span>
                            </div>
                        </div>
                    </div>
                )}

                {(request.type === "sign" || request.type === "send") && request.details && (
                    <ContractTxView details={request.details} sending={request.type === "send"} />
                )}

                {kind === "sign-message" && (
                    messageReview
                        ? <SignMessageView review={messageReview} />
                        : <p className="form-error ap-center">The message could not be loaded. Deny this request.</p>
                )}

                {request.type === "sign" && !request.details && (
                    <div className="ap-stack">
                        <p className="ap-lead">
                            This site is requesting your signature on the following data:
                        </p>
                        <div className="ap-box ap-scroll ap-h180">
                            <pre className="ap-pre muted">
                                {request.payload ? JSON.stringify(request.payload, null, 2) : "No data"}
                            </pre>
                        </div>
                    </div>
                )}

                {request.type === "send" && !request.details && (
                    <div className="ap-stack">
                        <div className="ap-line ap-center ap-warn-text">
                            <AlertTriangle className="ap-ico" />
                            <span>This will submit a transaction to RougeChain</span>
                        </div>
                        {request.payload && (
                            <div className="ap-box">
                                {!!request.payload.to && (
                                    <div className="ap-row">
                                        <span className="muted">To</span>
                                        <span className="mono ap-small ap-trunc">{String(request.payload.to).slice(0, 20)}…</span>
                                    </div>
                                )}
                                {request.payload.amount !== undefined && (
                                    <div className="ap-row">
                                        <span className="muted">Amount</span>
                                        <span className="ap-strong">{String(request.payload.amount)} {String(request.payload.token || "XRGE")}</span>
                                    </div>
                                )}
                                {!!request.payload.type && (
                                    <div className="ap-row">
                                        <span className="muted">Type</span>
                                        <span className="ap-cap">{String(request.payload.type)}</span>
                                    </div>
                                )}
                            </div>
                        )}
                        {request.payload && (
                            <details className="ap-details">
                                <summary className="ap-summary">View raw data</summary>
                                <pre className="ap-box ap-pre muted ap-scroll ap-h120">
                                    {JSON.stringify(request.payload, null, 2)}
                                </pre>
                            </details>
                        )}
                    </div>
                )}
                {/* EVM: connect */}
                {kind === "evm-connect" && (
                    <div className="ap-stack">
                        <p className="ap-lead">
                            This site wants to connect to your <span className="ap-strong">Base</span> account.
                        </p>
                        <div className="ap-box">
                            <p className="ap-caps">Base address</p>
                            <p className="mono ap-small ap-break">{String(p.address || "")}</p>
                        </div>
                        <p className="form-hint ap-center">
                            It will be able to request transactions and signatures, which you approve here each time.
                        </p>
                    </div>
                )}

                {/* EVM: personal_sign */}
                {kind === "evm-personal-sign" && (
                    <div className="ap-stack">
                        <p className="ap-lead">This site is requesting a signature from your Base account:</p>
                        <div className="ap-box ap-scroll ap-h180">
                            <pre className="ap-pre">{String(p.message ?? "")}</pre>
                        </div>
                        <p className="form-hint mono ap-break">Signer: {String(p.address || "")}</p>
                    </div>
                )}

                {/* EVM: send transaction */}
                {kind === "evm-send" && (
                    <div className="ap-stack">
                        <div className="ap-line ap-center ap-danger-text">
                            <AlertTriangle className="ap-ico" />
                            <span>This submits a transaction on {String(p.chain || "Base")}</span>
                        </div>
                        <div className="ap-box">
                            <div className="ap-row">
                                <span className="muted">To</span>
                                <span className="mono ap-small ap-trunc">{String(p.to || "")}</span>
                            </div>
                            <div className="ap-row">
                                <span className="muted">Value</span>
                                <span className="ap-strong">{String(p.valueEth ?? "0")} ETH</span>
                            </div>
                            {!!p.hasData && (
                                <div className="ap-row">
                                    <span className="muted">Contract call</span>
                                    <span className="ap-warn-text">Yes (has data)</span>
                                </div>
                            )}
                            <div className="ap-row">
                                <span className="muted">From</span>
                                <span className="mono ap-small ap-trunc">{String(p.address || "")}</span>
                            </div>
                        </div>
                        <p className="form-hint ap-center">Gas &amp; fees are filled automatically from the Base network.</p>
                    </div>
                )}
            </div>

            {/* Action Buttons */}
            <div className="ap-foot">
                <button
                    type="button"
                    onClick={() => respond(false)}
                    disabled={closing}
                    className="btn secondary"
                >
                    Deny
                </button>
                <button
                    type="button"
                    onClick={() => respond(true)}
                    disabled={closing || (kind === "sign-message" && !messageReview) || ((kind === "sign" || kind === "send") && !request.network)}
                    className={`btn${isSend || messageDanger ? " destructive" : ""}`}
                >
                    {isConnect && "Connect"}
                    {isSign && (messageDanger ? "Sign anyway" : "Sign")}
                    {isSend && "Approve & Send"}
                </button>
            </div>
        </div>
    );
}
