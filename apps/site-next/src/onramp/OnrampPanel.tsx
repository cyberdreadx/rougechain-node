/**
 * "Buy with card" on /buy. Coinbase takes the payment and delivers USDC on Base. RougeChain never
 * receives the money and never sells XRGE here.
 *
 *  - Deposit-address mode (the build names the forwarder factory): the USDC goes to the buyer's
 *    personal deposit address and is bridged for them; qUSDC appears in their RougeChain wallet
 *    and they swap it for XRGE. Their own Base address is the only one that can take it back.
 *  - Direct mode: the USDC goes to the buyer's own Base address and they bridge it themselves.
 */
import { useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, CreditCard, Info } from "lucide-react";
import { Button } from "@rougechain/ui";
import { useWallet } from "../wallet/WalletProvider";
import { useBaseAddress } from "../wallet/BaseWallet";
import { CopyText } from "../wallet/parts";
import { MAX_USD, MIN_USD, PRESETS_USD, depositFactory, onrampEnabled, parseUsdInput, requestDepositSession, requestOnrampUrl } from "./session";
import { isRecipient } from "./deposit-address";

type Phase = { kind: "form" } | { kind: "starting" } | { kind: "opened"; url: string; blocked: boolean; depositAddress?: string };

export function OnrampPanel() {
  const { t } = useTranslation("swap");
  const w = useWallet();
  const mnemonic = w.status === "unlocked" ? (w.wallet?.mnemonic ?? null) : null;
  const base = useBaseAddress(mnemonic);
  const [amount, setAmount] = useState("50");
  const [phase, setPhase] = useState<Phase>({ kind: "form" });
  const [error, setError] = useState("");

  if (!onrampEnabled(w.network)) return null;

  const factory = depositFactory();
  const recipient = w.status === "unlocked" && isRecipient(w.publicKey) ? w.publicKey : null;
  // Deposit-address mode needs the wallet's public key; without one the panel asks for the wallet.
  const ready = !!base.address && (!factory || !!recipient);
  const parsed = parseUsdInput(amount);

  const start = async () => {
    setError("");
    if (!base.address || !ready) return;
    if (!parsed.ok) return setError(t(`onramp.errors.${parsed.reason}`, { min: MIN_USD, max: MAX_USD }));
    // Open the tab inside the click, before any await, or the browser blocks it as a popup.
    const tab = window.open("", "_blank");
    setPhase({ kind: "starting" });
    const res = factory && recipient ? await requestDepositSession(factory, recipient, base.address, parsed.value) : await requestOnrampUrl(base.address, parsed.value);
    if (!res.ok) {
      tab?.close();
      setPhase({ kind: "form" });
      return setError(t(`onramp.errors.${res.error}`));
    }
    if (tab) {
      tab.opener = null;
      tab.location.href = res.url;
    }
    setPhase({ kind: "opened", url: res.url, blocked: !tab, depositAddress: res.depositAddress });
  };

  return (
    <section className="surface dex-panel dex-onramp" aria-labelledby="onramp-title">
      <h2 id="onramp-title" className="dex-with-icon">
        <CreditCard size={18} aria-hidden="true" /> {t("onramp.title")}
      </h2>
      <p>{t(factory ? "onramp.introDeposit" : "onramp.intro")}</p>

      {!ready || !base.address ? (
        <p className="form-hint">
          {t("onramp.needWallet")}{" "}
          <Link className="text-link" to="/wallet">
            {t("onramp.openWallet")} <ArrowUpRight size={13} />
          </Link>
        </p>
      ) : phase.kind === "opened" ? (
        <div aria-live="polite">
          <p role="status">{phase.blocked ? t("onramp.blocked") : t("onramp.opened")}</p>
          {phase.blocked && (
            <a className="button review-button dex-buy-cta" href={phase.url} target="_blank" rel="noopener noreferrer">
              {t("onramp.openCoinbase")} <ArrowUpRight size={15} />
            </a>
          )}
          {phase.depositAddress && (
            <>
              <CopyText value={phase.depositAddress} label={t("onramp.depositAddress")} />
              <p className="form-hint">{t("onramp.depositCheck")}</p>
              <p className="form-hint">{t("onramp.baseOnly")}</p>
            </>
          )}
          <h3>{t("onramp.nextTitle")}</h3>
          {factory ? (
            <>
              <ol className="dex-steps">
                <li>{t("onramp.auto1")}</li>
                <li>
                  {t("onramp.auto2")}{" "}
                  <Link className="text-link" to="/wallet">
                    {t("onramp.openWallet")} <ArrowUpRight size={13} />
                  </Link>
                </li>
                <li>
                  {t("onramp.next3")}{" "}
                  <Link className="text-link" to="/swap?tokenIn=qUSDC&tokenOut=XRGE">
                    {t("onramp.swapLink")} <ArrowUpRight size={13} />
                  </Link>
                </li>
              </ol>
              <p className="form-hint dex-with-icon">
                <Info size={14} aria-hidden="true" /> {t("onramp.refundNote")}
              </p>
            </>
          ) : (
            <>
              <ol className="dex-steps">
                <li>{t("onramp.next1")}</li>
                <li>
                  {t("onramp.next2")}{" "}
                  <Link className="text-link" to="/bridge">
                    {t("onramp.bridgeLink")} <ArrowUpRight size={13} />
                  </Link>
                </li>
                <li>
                  {t("onramp.next3")}{" "}
                  <Link className="text-link" to="/swap?tokenIn=qUSDC&tokenOut=XRGE">
                    {t("onramp.swapLink")} <ArrowUpRight size={13} />
                  </Link>
                </li>
              </ol>
              <p className="form-hint dex-with-icon">
                <Info size={14} aria-hidden="true" /> {t("onramp.gasNote")}
              </p>
            </>
          )}
          <button type="button" className="inline-link" onClick={() => setPhase({ kind: "form" })}>
            {t("onramp.again")}
          </button>
        </div>
      ) : (
        <form
          className="wallet-form"
          onSubmit={(e) => {
            e.preventDefault();
            void start();
          }}
        >
          {factory ? (
            <p className="form-hint">{t("onramp.destinationAuto")}</p>
          ) : (
            <>
              <CopyText value={base.address} label={t("onramp.destination")} />
              <p className="form-hint">{t("onramp.destinationNote")}</p>
            </>
          )}
          <label className="field">
            <span>{t("onramp.amount")}</span>
            <input inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} aria-describedby="onramp-limits" />
          </label>
          <div className="chip-row" role="group" aria-label={t("onramp.presets")}>
            {PRESETS_USD.map((p) => (
              <button key={p} type="button" className={`chip ${amount === String(p) ? "active" : ""}`} aria-pressed={amount === String(p)} onClick={() => setAmount(String(p))}>
                ${p}
              </button>
            ))}
          </div>
          <p id="onramp-limits" className="form-hint">
            {t("onramp.limits", { min: MIN_USD, max: MAX_USD })}
          </p>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <Button type="submit" disabled={phase.kind === "starting"}>
            <CreditCard size={16} aria-hidden="true" /> {phase.kind === "starting" ? t("onramp.starting") : t("onramp.pay")}
          </Button>
          <p className="form-hint dex-with-icon">
            <Info size={14} aria-hidden="true" /> {t("onramp.disclaimer")}
          </p>
        </form>
      )}
    </section>
  );
}
