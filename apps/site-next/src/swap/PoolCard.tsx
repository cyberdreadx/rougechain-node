import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { BarChart3, Coins, Minus, Plus } from "lucide-react";
import { Button, Metric } from "@rougechain/ui";
import { formatUsd } from "@rougechain/core/price-service";
import { canCollect, type LpEarnings, type Pool } from "./api";
import { poolShare } from "./amm";
import { fmtAmount, fmtLp } from "./amounts";
import { PairIcons } from "./parts";
import { fmtNum } from "../i18n/format";
import { DOLLAR_PEGGED_USD } from "../wallet/hooks";

export function feePct(pool: Pick<Pool, "fee_rate">): string {
  return `${fmtNum((pool.fee_rate || 0.003) * 100, 1, { minimumFractionDigits: 1 })}%`;
}

/**
 * Dollar value of what the pool holds. A pool's two sides are always worth the same AT THE POOL'S
 * OWN PRICE, so when one side is a dollar token the pool is worth twice that side. Valuing the
 * other side at an outside market price instead would overstate a pool whose price has drifted.
 */
export function tvlText(pool: Pool, usd: Record<string, number>): string {
  const pegA = DOLLAR_PEGGED_USD[pool.token_a];
  const pegB = DOLLAR_PEGGED_USD[pool.token_b];
  if (pegA && pegB) return formatUsd(pool.reserve_a * pegA + pool.reserve_b * pegB);
  if (pegB) return formatUsd(pool.reserve_b * pegB * 2);
  if (pegA) return formatUsd(pool.reserve_a * pegA * 2);
  const pa = usd[pool.token_a];
  const pb = usd[pool.token_b];
  if (pa && pb) return formatUsd(pool.reserve_a * pa + pool.reserve_b * pb);
  if (pa) return formatUsd(pool.reserve_a * pa * 2);
  if (pb) return formatUsd(pool.reserve_b * pb * 2);
  return `${fmtAmount(pool.reserve_a, pool.token_a)} ${pool.token_a} + ${fmtAmount(pool.reserve_b, pool.token_b)} ${pool.token_b}`;
}

/** Uncollected fees line + Collect button for a held position (apps/web Pools card). */
export function EarningsRow({
  pool,
  earned,
  canSign,
  onCollect,
}: {
  pool: Pool;
  earned: LpEarnings | null | undefined;
  canSign: boolean;
  onCollect: () => void;
}) {
  const { t } = useTranslation("swap");
  return (
    <div className="dex-earnings">
      <div>
        <small>{t("pools.uncollected")}</small>
        {earned === undefined ? (
          <span className="muted">{t("pools.calculating")}</span>
        ) : earned === null ? (
          <span className="muted">{t("pools.unavailable")}</span>
        ) : (
          <strong className="mono">
            {fmtAmount(earned.earnedA, pool.token_a)} {pool.token_a} + {fmtAmount(earned.earnedB, pool.token_b)} {pool.token_b}
          </strong>
        )}
      </div>
      <Button variant="small" disabled={!canSign || !canCollect(earned ?? null)} onClick={onCollect}>
        <Coins size={14} aria-hidden="true" /> {t("pools.collect")}
      </Button>
    </div>
  );
}

export function PoolCard({
  pool,
  lp,
  earned,
  usd,
  image,
  canSign,
  onAdd,
  onRemove,
  onCollect,
}: {
  pool: Pool;
  lp: number;
  earned: LpEarnings | null | undefined;
  usd: Record<string, number>;
  image: (s: string) => string | null;
  canSign: boolean;
  onAdd: () => void;
  onRemove: () => void;
  onCollect: () => void;
}) {
  const { t } = useTranslation("swap");
  const pair = `${pool.token_a}/${pool.token_b}`;
  return (
    <article className="surface dex-pool" aria-label={pair}>
      <header className="dex-pool-head">
        <PairIcons a={pool.token_a} b={pool.token_b} image={image} />
        <div>
          <h2>
            <Link to={`/pool/${encodeURIComponent(pool.pool_id)}`}>{pair}</Link>
          </h2>
          <span className="pill">{t("pools.fee", { pct: feePct(pool) })}</span>
        </div>
        <div className="dex-pool-tvl">
          <small>{t("pools.tvl")}</small>
          <strong className="mono">{tvlText(pool, usd)}</strong>
        </div>
      </header>
      <div className="dex-metrics">
        <Metric label={t("pools.reserve", { symbol: pool.token_a })} value={<span className="mono">{fmtAmount(pool.reserve_a, pool.token_a)}</span>} />
        <Metric label={t("pools.reserve", { symbol: pool.token_b })} value={<span className="mono">{fmtAmount(pool.reserve_b, pool.token_b)}</span>} />
        <Metric label={t("pools.lpSupply")} value={<span className="mono">{fmtLp(pool.total_lp_supply)}</span>} />
        <Metric
          label={t("pools.yourLp")}
          value={
            <span className="mono">
              {fmtLp(lp)}
              {lp > 0 && <small> · {fmtNum(poolShare(lp, pool) * 100, 2, { minimumFractionDigits: 2 })}%</small>}
            </span>
          }
        />
      </div>
      {lp > 0 && <EarningsRow pool={pool} earned={earned} canSign={canSign} onCollect={onCollect} />}
      <div className="dex-pool-actions">
        <Link className="button secondary small" to={`/pool/${encodeURIComponent(pool.pool_id)}`}>
          <BarChart3 size={14} aria-hidden="true" /> {t("pools.details")}
        </Link>
        <Button variant="outline small" disabled={!canSign} onClick={onAdd} aria-label={`${t("pools.add")} · ${pair}`}>
          <Plus size={14} aria-hidden="true" /> {t("pools.add")}
        </Button>
        <Button variant="outline small" disabled={!canSign || lp <= 0} onClick={onRemove} aria-label={`${t("pools.remove")} · ${pair}`}>
          <Minus size={14} aria-hidden="true" /> {t("pools.remove")}
        </Button>
      </div>
    </article>
  );
}
