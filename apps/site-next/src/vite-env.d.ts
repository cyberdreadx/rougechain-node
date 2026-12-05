/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "mainnet" | "testnet": pin this deploy to one network (same semantics as apps/web). */
  readonly VITE_NETWORK_LOCK?: string;
  /** "explorer" builds explorer.rougechain.io (the standalone Explorer); unset = the main site. */
  readonly VITE_APP_MODE?: string;
  /** "true" turns on the shielded pool V2 page (/shield). Off by default; not set in netlify.toml. */
  readonly VITE_SHIELD_V2_ENABLED?: string;
  /** "true" shows the "Buy with card" panel on /buy (mainnet builds only). Off by default. */
  readonly VITE_ONRAMP_ENABLED?: string;
  /** Base URL of the on-ramp session service. Default: https://api.rougechain.io/api/onramp. */
  readonly VITE_ONRAMP_API?: string;
  /** Deployed DepositForwarderFactory on Base. Setting it turns on deposit-address mode in the panel. */
  readonly VITE_ONRAMP_FACTORY?: string;
}
