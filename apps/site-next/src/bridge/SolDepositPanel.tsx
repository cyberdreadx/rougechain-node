/** SOL → qSOL: the user's own Solana deposit address (send from any wallet), plus a manual check by signature. */
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown } from "lucide-react";
import { Button } from "@rougechain/ui";
import { getSolDepositAddress, type BridgeConfig } from "@rougechain/core/bridge";
import { CopyText } from "../wallet/parts";
import { useQr } from "../wallet/ReceiveDialog";
import { toast } from "../wallet/toast";
import { claimSolDeposit, errorMessage } from "./flows";
import { sol, solLimits } from "./sol";
import { normalizeSolSignature } from "./validate";

export function SolDepositPanel({
  config,
  rougeAddress,
  qsolBalance,
  onDone,
}: {
  config: BridgeConfig;
  rougeAddress: string | null;
  /** Raw lamports; null until loaded. */
  qsolBalance: number | null;
  onDone: () => void;
}) {
  const { t } = useTranslation("bridge");
  const [addr, setAddr] = useState<{ for: string; address: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [addrError, setAddrError] = useState<string | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [signature, setSignature] = useState("");
  const [claimBusy, setClaimBusy] = useState(false);
  const [claimError, setClaimError] = useState("");
  const baseline = useRef<number | null>(null);
  const depositAddress = addr && addr.for === rougeAddress ? addr.address : null;
  const qr = useQr(depositAddress ? `solana:${depositAddress}` : null);
  const limits = solLimits(config);
  const testCluster = config.solNetwork && config.solNetwork !== "mainnet" ? config.solNetwork : null;

  // POST /bridge/sol/deposit-address { recipient: rouge1… } — same address every call for a recipient.
  const load = async (recipient: string) => {
    setLoading(true);
    setAddrError(null);
    try {
      const res = await getSolDepositAddress(recipient);
      if (res.success && res.address) setAddr({ for: recipient, address: res.address });
      else {
        setAddr(null);
        const err = res.error || "";
        setAddrError(/pool/i.test(err) ? t("sol.addressWarmingUp") : err || t("sol.addressFetchFailed"));
      }
    } catch (e) {
      setAddrError(e instanceof Error ? e.message : t("sol.addressFetchFailed"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (rougeAddress) void load(rougeAddress);
  }, [rougeAddress]);

  // Baseline qSOL when the panel opens; any increase afterwards is the deposit landing.
  if (baseline.current === null && qsolBalance !== null) baseline.current = qsolBalance;
  const received = baseline.current !== null && qsolBalance !== null && qsolBalance > baseline.current ? qsolBalance - baseline.current : null;

  const claim = async () => {
    setClaimError("");
    const sig = normalizeSolSignature(signature);
    if (!sig) return setClaimError(t("errors.invalidSolSignature"));
    setClaimBusy(true);
    try {
      const outcome = await claimSolDeposit({ signature: sig });
      if (outcome.kind === "success") {
        toast.success(outcome.message);
        setSignature("");
        onDone();
      } else toast.info(outcome.message);
    } catch (e) {
      setClaimError(errorMessage(e, t("errors.solClaimFailed")));
    } finally {
      setClaimBusy(false);
    }
  };

  return (
    <div className="wallet-form">
      {!rougeAddress ? (
        <p className="bridge-callout">{t("sol.connectForAddress")}</p>
      ) : received !== null ? (
        <div className="bridge-received" role="status">
          <Check size={22} aria-hidden="true" />
          <strong>{t("sol.received", { amount: sol(received) })}</strong>
          <span className="form-hint">{t("sol.nowInWallet")}</span>
        </div>
      ) : (
        <div className="bridge-deposit-address">
          <h3 className="bridge-step-title">{t("sol.yourDepositAddress")}</h3>
          {loading && (
            <p className="form-hint" role="status">
              {t("sol.fetchingAddress")}
            </p>
          )}
          {!loading && addrError && (
            <div className="wallet-form">
              <p className="form-hint error">{addrError}</p>
              <Button variant="outline small" type="button" onClick={() => void load(rougeAddress)}>
                {t("sol.tryAgain")}
              </Button>
            </div>
          )}
          {!loading && depositAddress && (
            <>
              {qr && <img className="bridge-qr" src={qr} alt={t("sol.depositQrAlt")} width={176} height={176} />}
              <CopyText value={depositAddress} label={t("sol.depositAddressLabel")} />
              <p className="form-hint">{t("sol.sendFromAnyWallet")}</p>
              <dl className="review-list bridge-btc-fee" aria-label={t("sol.limitsAria")}>
                <div>
                  <dt>{t("sol.minimumDeposit")}</dt>
                  <dd className="mono">{sol(limits.minDepositLamports)} SOL</dd>
                </div>
                <div>
                  <dt>{t("sol.depositFee")}</dt>
                  <dd className="mono">{sol(limits.depositFeeLamports)} SOL</dd>
                </div>
              </dl>
              <p className="form-hint warning-text">{t("sol.onlySol", { min: sol(limits.minDepositLamports) })}</p>
              {testCluster && <p className="form-hint warning-text">{t("sol.testClusterOnly", { cluster: testCluster })}</p>}
              <p className="form-hint bridge-watching">
                <span className="spin-dot" aria-hidden="true" /> {t("sol.watching")}
              </p>
            </>
          )}
        </div>
      )}

      <div className="bridge-advanced">
        <button type="button" className="bridge-advanced-toggle" aria-expanded={advanced} onClick={() => setAdvanced((v) => !v)}>
          <span>{t("sol.check.title")}</span>
          <ChevronDown size={16} aria-hidden="true" className={advanced ? "open" : ""} />
        </button>
        {advanced && (
          <div className="wallet-form">
            <p className="form-hint">{t("sol.check.intro")}</p>
            <label className="field">
              {t("sol.check.signatureLabel")}
              <input
                className="input mono"
                value={signature}
                placeholder={t("sol.check.signaturePlaceholder")}
                onChange={(e) => {
                  setSignature(e.target.value);
                  setClaimError("");
                }}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            {claimError && (
              <p className="form-error" role="alert">
                {claimError}
              </p>
            )}
            <Button type="button" disabled={claimBusy || !signature.trim()} onClick={() => void claim()}>
              {claimBusy ? t("sol.check.checking") : t("sol.check.button")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
