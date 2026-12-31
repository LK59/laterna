"use client";

import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { Loader2 } from "lucide-react";
import { apiAction } from "@/lib/apiAction";
import { fmtSize, relativeTimeAbs } from "@/lib/format";
import { fetcher } from "@/lib/swr";
import type { downloadStatus } from "@/lib/trailers/download";
import type { ToolStatus } from "@/lib/trailers/tool";
import { useLocale, useT } from "@/components/TranslationProvider";
import { useToast } from "@/components/Toast";
import { ConfigCardFrame } from "@/components/settings/AdminTools";

interface Payload {
  tool: ToolStatus;
  storage: { count: number; bytes: number; free: number };
  downloads: ReturnType<typeof downloadStatus>;
}
type Action = "check" | "update" | "clear";
const URL = "/api/admin/trailers";
const T = "config.trailers.status";

/**
 * L'état des bandes-annonces (DECISIONS.md §218) : la version d'yt-dlp face à la dernière publiée, ce que le
 * serveur garde, et le dernier échec — le premier endroit où regarder quand elles repassent par YouTube.
 */
export function TrailersCard() {
  const t = useT();
  const { locale } = useLocale();
  const toast = useToast();
  const { data, error, mutate } = useSWR<Payload>(URL, fetcher);
  const [busy, setBusy] = useState<Action | null>(null);
  const [confirming, setConfirming] = useState(false);

  async function act(action: Action) {
    setBusy(action);
    setConfirming(false);
    try {
      const next = (await apiAction(URL, { method: "POST", body: JSON.stringify({ action }) })) as Payload;
      await mutate(next, { revalidate: false });
      if (action !== "clear" && next.tool.error) toast.error(t(`${T}.checkFailed`));
      else if (action === "clear") toast.success(t(`${T}.cleared`));
      else if (next.tool.upToDate) toast.success(t(`${T}.updated`));
    } catch {
      toast.error(t(`${T}.failed`));
    } finally {
      setBusy(null);
    }
  }

  if (error && !data) return <ConfigCardFrame title={t(`${T}.title`)}><p className="text-sm text-danger">{t("common.error")}</p></ConfigCardFrame>;
  if (!data) return <ConfigCardFrame title={t(`${T}.title`)}><Loader2 className="animate-spin text-subtle" /></ConfigCardFrame>;
  const { tool, storage, downloads } = data;
  const outdated = tool.upToDate === false || (tool.version === null && tool.latest !== null);
  const button = (action: Action, label: string, onClick: () => void = () => void act(action), tone = "btn-ghost") => (
    <button type="button" disabled={busy !== null} onClick={onClick} className={`btn ${tone}`}>
      {busy === action && <Loader2 size={15} className="animate-spin" />}
      {label}
    </button>
  );

  return (
    <ConfigCardFrame title={t(`${T}.title`)}>
      <div className="divide-y divide-white/10">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4">
          <div className="min-w-0">
            <p className="text-sm font-medium text-white">
              {t(`${T}.version`)} {tool.version ?? t(`${T}.missing`)}
              {tool.upToDate && <span className="ml-2 text-xs text-success">{t(`${T}.upToDate`)}</span>}
              {outdated && tool.latest && <span className="ml-2 text-xs text-warning">{t(`${T}.available`, { version: tool.latest })}</span>}
            </p>
            <p className="mt-1 text-xs text-subtle">
              {tool.error ? t(`${T}.checkFailed`) : tool.checkedAt ? t(`${T}.checked`, { when: relativeTimeAbs(tool.checkedAt, t) }) : t(`${T}.never`)}
            </p>
          </div>
          {outdated ? button("update", t(`${T}.update`), undefined, "btn-primary rounded-full") : button("check", t(`${T}.check`))}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 pt-4">
          <div className="min-w-0">
            <p className="text-sm font-medium text-white">
              {confirming ? t(`${T}.clearConfirm`, { n: storage.count }) : t(`${T}.kept`)}
              {!confirming && <span className="ml-2 font-normal text-muted">{storage.count > 0 ? t(`${T}.keptValue`, { n: storage.count, size: fmtSize(storage.bytes, locale) }) : 0}</span>}
            </p>
            <p className="mt-1 text-xs text-subtle">{confirming ? t(`${T}.clearHint`) : t(`${T}.free`, { size: fmtSize(storage.free, locale) })}</p>
          </div>
          {confirming ? (
            <div className="flex gap-2">
              <button type="button" onClick={() => setConfirming(false)} className="btn btn-ghost">{t("common.cancel")}</button>
              {button("clear", t(`${T}.clear`), undefined, "btn-ghost text-danger")}
            </div>
          ) : (
            storage.count > 0 && button("clear", t(`${T}.clear`), () => setConfirming(true))
          )}
        </div>
        {downloads.last && (
          <p className="mt-4 pt-4 text-xs text-warning">
            {t(`${T}.lastFailure`, { when: relativeTimeAbs(downloads.last.at, t) })} — {t(`${T}.reason.${downloads.last.reason}`)}
          </p>
        )}
      </div>
    </ConfigCardFrame>
  );
}

/** Les sous-titres sont une fonction d'IA : ils se règlent avec elles, et cette carte y mène. */
export function TrailerSubtitlesCard() {
  const t = useT();
  return (
    <ConfigCardFrame title={t("config.trailers.subtitlesTitle")} hint={t("config.trailers.subtitlesWhy")}>
      <Link prefetch={false} href="/parametres/ia#trailers" className="text-sm font-medium text-accent-400 hover:underline">
        {t("config.trailers.subtitlesLink")}
      </Link>
    </ConfigCardFrame>
  );
}
