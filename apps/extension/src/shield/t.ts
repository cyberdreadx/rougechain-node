/**
 * The shield screen's text. It is the site's reviewed English wording (the /shield page's
 * `shield.json`, written against core/shield-v2-wallet/UI_CONTRACT.md), so the two clients say
 * the same thing; only the lines that name "this site" are replaced here.
 *
 * A minimal reader of that file's format: dotted keys, `{{name}}` placeholders, and the
 * `_one` / `_other` plural pair chosen by `count`.
 */
import en from "@shield-locale/en/shield.json";

const OVERRIDES: Record<string, string> = {
    "gate.none": "Create or import a wallet in the extension first. Shielded payments use the wallet's recovery phrase.",
    "form.noSigner": "Shielding needs this wallet's own signing key.",
    otherTab: "The shielded wallet is already open in another tab of this extension. Close that tab (or use it): only one tab at a time keeps the shielded wallet in step with the nodes.",
    "pending.walletOnly": "This history is kept only in this extension, encrypted with your wallet. The chain does not record it.",
    "form.provingHint": "Building a proof takes several seconds (up to about 20 on a slow device). Keep this tab open.",
};

function lookup(key: string): string | undefined {
    let node: unknown = en;
    for (const part of key.split(".")) {
        if (!node || typeof node !== "object") return undefined;
        node = (node as Record<string, unknown>)[part];
    }
    return typeof node === "string" ? node : undefined;
}

export function t(key: string, vars: Record<string, unknown> = {}): string {
    let text: string | undefined = OVERRIDES[key];
    if (text === undefined && typeof vars.count === "number") text = lookup(`${key}_${vars.count === 1 ? "one" : "other"}`);
    if (text === undefined) text = lookup(key);
    if (text === undefined) return key;
    return text.replace(/\{\{(\w+)\}\}/g, (_, name: string) => (name in vars ? String(vars[name]) : `{{${name}}}`));
}
