/**
 * The per-request context every page renderer receives.
 */
import type { Identity, Mount, Services, Settings } from "../contract";
import type { Env } from "../env";
import type { Lang, Translate } from "./i18n";

export interface UiCtx {
  env: Env;
  identity: Identity;
  services: Services;
  lang: Lang;
  t: Translate;
  now: Date;
  tz: string;
  nonce: string;
  mounts: readonly Mount[];
  settings: Settings;
  /** Path (+query, without any `lang` parameter) the language switch returns to. */
  backPath: string;
}
