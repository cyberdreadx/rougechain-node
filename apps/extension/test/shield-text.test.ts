import { describe, expect, it } from "vitest";
import { t } from "../src/shield/t";

describe("shield screen text", () => {
    it("reads the site's reviewed wording", () => {
        expect(t("statement.noAuditYet")).toBe("The cryptography of the pool has not had an external audit yet. Use small amounts.");
        expect(t("restore.sentence")).toBe(
            "No other device, old backup or lost device holds this wallet with a payment that has not been confirmed or expired. If that is wrong, a payment can be made twice.",
        );
    });
    it("fills placeholders and chooses the plural by count", () => {
        expect(t("balances.confirmedAt", { height: 364, quorum: 2, nodes: 3 })).toBe("As of block 364, reported by at least 2 of your 3 nodes.");
        expect(t("blocks.only", { count: 1 })).toMatch(/^1 block \(/);
        expect(t("blocks.only", { count: 64 })).toMatch(/^64 blocks \(/);
        expect(t("blocks.days", { count: 11 })).toBe("about 11 days");
    });
    it("replaces the lines that name the site", () => {
        expect(t("form.noSigner")).not.toMatch(/this site/);
        expect(t("otherTab")).toMatch(/this extension/);
    });
    it("returns the key for a string that does not exist", () => {
        expect(t("no.such.key")).toBe("no.such.key");
    });
});
