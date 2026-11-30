import {
  createCcipClient, createCoingeckoClient, createPricesClient, REVIEWED_MODULES, type CcipClient, type CoingeckoClient, type CreKeySet, type Handles, type LabelIndex, type PassportNotes, type PricesClient, type ProjectRegistry, type ReviewedModules, type TokenLabels,
} from '@ccip-dev/core';
import { createAlerter, type Alert } from './alerts';
import type { Deps } from './deps';
import type { Env } from './env';
import { bundledHandles } from './handles';
import { bundledCreKeys, bundledLabels, bundledLabelTokens, bundledPassportNotes, bundledProjects } from './labels';

export interface RunContext {
  env: Env;
  deps: Deps;
  ccip: CcipClient;
  prices: PricesClient;
  coingecko: CoingeckoClient;
  alert: Alert;
  labels: LabelIndex;
  handles: Handles;
  projects: ProjectRegistry;
  labelTokens: TokenLabels;
  creKeys: CreKeySet;
  /** labels/passport.toml: statements and corrections (KTD21). */
  passportNotes: PassportNotes;
  /** Safe modules pinned after review (KTD2); REVIEWED_MODULES unless a test injects its own. */
  reviewedModules: ReviewedModules;
  /** When the cron invocation began; the jobs of one cron run one after another inside its wall-clock limit. */
  invokedAt: Date;
}

export function createRunContext(
  env: Env,
  deps: Deps,
  overrides: Partial<Pick<RunContext, 'ccip' | 'prices' | 'coingecko' | 'alert' | 'labels' | 'handles' | 'projects' | 'labelTokens' | 'creKeys' | 'passportNotes' | 'reviewedModules'>> = {},
): RunContext {
  return {
    env,
    deps,
    ccip: overrides.ccip ?? createCcipClient(deps, { baseUrl: env.CCIP_API_BASE }),
    prices: overrides.prices ?? createPricesClient(deps),
    coingecko: overrides.coingecko ?? createCoingeckoClient(deps),
    alert: overrides.alert ?? createAlerter(env.DB, { token: env.TELEGRAM_BOT_TOKEN, chatId: env.TELEGRAM_ALERT_CHAT_ID }, deps),
    labels: overrides.labels ?? bundledLabels,
    handles: overrides.handles ?? bundledHandles,
    projects: overrides.projects ?? bundledProjects,
    labelTokens: overrides.labelTokens ?? bundledLabelTokens,
    creKeys: overrides.creKeys ?? bundledCreKeys,
    passportNotes: overrides.passportNotes ?? bundledPassportNotes,
    reviewedModules: overrides.reviewedModules ?? REVIEWED_MODULES,
    invokedAt: deps.now(),
  };
}
