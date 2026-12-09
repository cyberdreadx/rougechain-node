import type { ReactNode } from "react";
import type { SignMessageReview } from "@rougechain/core/message-signing";

/**
 * What the user sees before signing a message for a dApp (`window.rougechain.signMessage`).
 *
 * `review` is prepared by the service worker (`reviewSignMessageRequest`): `review.display` is the
 * WHOLE message with control / invisible characters replaced by visible stand-ins. It is shown in
 * full in a scrollable box — never truncated — with its line and byte counts, so nothing can sit
 * below a cut. A sign-in message also gets a structured summary, and a red warning when the domain
 * it names is not the site asking.
 */

function Field({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="ap-row">
            <span className="ap-label">{label}</span>
            <span className="ap-value mono ap-small">{children}</span>
        </div>
    );
}

function Danger({ testId, title, children }: { testId: string; title: string; children: ReactNode }) {
    return (
        <div role="alert" data-testid={testId} className="ap-alert danger">
            <p className="ap-alert-title">{title}</p>
            <p className="ap-alert-body">{children}</p>
        </div>
    );
}

function Caution({ testId, children }: { testId: string; children: ReactNode }) {
    return (
        <div role="alert" data-testid={testId} className="ap-alert warn">
            <p className="ap-alert-body">{children}</p>
        </div>
    );
}

export function signMessageHasDanger(review: SignMessageReview): boolean {
    return review.domainMismatch || review.addressMismatch;
}

export default function SignMessageView({ review }: { review: SignMessageReview }) {
    const s = review.signIn;
    return (
        <div className="ap-stack">
            <p className="ap-lead">
                {s
                    ? "This site asks you to sign in by signing the message below."
                    : "This site asks you to sign the message below."}
            </p>

            {review.domainMismatch && (
                <Danger testId="domain-mismatch" title="This message is for a different site">
                    The message says it is for <b className="mono">{review.claimedDomain}</b>, but the request
                    comes from <b className="mono">{review.originHost || "an unknown site"}</b>. Signing it could
                    let this site sign in as you on {review.claimedDomain}. Deny unless you are certain.
                </Danger>
            )}
            {review.addressMismatch && s && (
                <Danger testId="address-mismatch" title="This message names a different wallet">
                    It names <b className="mono">{s.address}</b>, which is not the wallet that would sign.
                </Danger>
            )}
            {review.signInMalformed && (
                <Caution testId="sign-in-malformed">
                    This looks like a sign-in message but is not in the standard format, so its fields are not
                    shown separately. Read the full text before signing.
                </Caution>
            )}
            {review.expired && (
                <Caution testId="sign-in-expired">This sign-in message has already expired.</Caution>
            )}

            {s && (
                <div data-testid="sign-in-fields" className="ap-box">
                    <Field label="Domain">
                        <span className={review.domainMismatch ? "ap-danger-text ap-strong" : ""}>{s.domain}</span>
                    </Field>
                    <Field label="Address">
                        <span className={review.addressMismatch ? "ap-danger-text ap-strong" : ""}>{s.address}</span>
                    </Field>
                    <Field label="Nonce">{s.nonce}</Field>
                    <Field label="Expires">{s.expirationTime ?? "never (no expiry in the message)"}</Field>
                    <Field label="Issued">{s.issuedAt}</Field>
                    <Field label="Chain">{s.chainId}</Field>
                    <Field label="URI">{s.uri}</Field>
                </div>
            )}

            <div className="ap-stack tight">
                <p className="form-hint" data-testid="message-meta">
                    Full message · {review.lineCount.toLocaleString("en-US")} {review.lineCount === 1 ? "line" : "lines"} ·{" "}
                    {review.byteLength.toLocaleString("en-US")} bytes · scroll to read all of it
                </p>
                <div className="ap-box ap-scroll ap-h220" tabIndex={0}>
                    <pre data-testid="message-text" className="ap-pre">{review.display}</pre>
                </div>
                <p className="form-hint">
                    Shown exactly as signed. Characters that are normally invisible appear as symbols such as ␍ or ⟨U+202E⟩.
                </p>
            </div>

            <p className="form-hint ap-center">
                Signing a message proves you control this wallet. It cannot send a transaction or move funds.
            </p>
        </div>
    );
}
