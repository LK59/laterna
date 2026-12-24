"use client";

import { useState } from "react";
import useSWR from "swr";
import { fetcher } from "@/lib/swr";
import { Modal } from "@/components/Modal";
import { LoadingState, ErrorState, EmptyState } from "@/components/StateViews";
import { Download, Captions } from "lucide-react";
import type { BazarrSubtitleCandidate } from "@/lib/clients/bazarr";
import { useToast } from "@/components/Toast";
import { useT } from "@/components/TranslationProvider";

/**
 * Un nom stable pour chaque résultat, dans l'ordre de la liste. La recherche rend d'abord sa réponse gardée, puis
 * la nouvelle : « Téléchargé » suivait la position, et passait sur un autre sous-titre quand la liste changeait
 * (24/12/2026). Bazarr ne donne pas d'identifiant ; deux résultats en tout point pareils se départagent par leur rang.
 */
export function candidateKeys(list: readonly BazarrSubtitleCandidate[]): string[] {
  const seen = new Map<string, number>();
  return list.map((c) => {
    const name = JSON.stringify([c.provider, c.language, c.forced, c.hearing_impaired, c.url ?? null, c.uploader ?? null, c.release_info ?? []]);
    const n = seen.get(name) ?? 0;
    seen.set(name, n + 1);
    return n ? `${name}#${n}` : name;
  });
}

export function SubtitleSearchModal({
  title,
  searchEndpoint,
  downloadEndpoint,
  downloadExtra,
  onClose,
  onDownloaded,
}: {
  title: string;
  searchEndpoint: string;
  downloadEndpoint: string;
  downloadExtra?: Record<string, unknown>;
  onClose: () => void;
  onDownloaded?: () => void;
}) {
  const { data, error, isLoading } = useSWR<{ data: BazarrSubtitleCandidate[] }>(
    searchEndpoint,
    fetcher,
    { revalidateOnFocus: false }
  );
  const toast = useToast();
  const t = useT();
  const [downloading, setDownloading] = useState<string | null>(null);
  const [downloaded, setDownloaded] = useState<Set<string>>(new Set());
  const [downloadError, setDownloadError] = useState<string | null>(null);

  async function download(candidate: BazarrSubtitleCandidate, key: string) {
    setDownloading(key);
    setDownloadError(null);
    try {
      const res = await fetch(downloadEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...downloadExtra, candidate }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || t('modals.subtitles.downloadError'));
      }
      setDownloaded((prev) => new Set(prev).add(key));
      toast.success(t('modals.subtitles.downloadSuccess', { lang: candidate.language }));
      onDownloaded?.();
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : t('modals.subtitles.unknown'));
      toast.error(t('modals.subtitles.downloadError'));
    } finally {
      setDownloading(null);
    }
  }

  const candidates = data?.data ?? [];
  const sorted = [...candidates].sort((a, b) => b.score - a.score);
  const keys = candidateKeys(sorted);

  return (
    <Modal title={title} onClose={onClose} wide>
      {isLoading && <LoadingState label={t('modals.subtitles.searching')} />}
      {error && <ErrorState message={error.message || t('modals.releases.error')} />}
      {downloadError && <ErrorState message={downloadError} />}
      {data && sorted.length === 0 && <EmptyState label={t('modals.subtitles.noResults')} />}

      {sorted.length > 0 && (
        <div className="scrollbar-thin max-h-[60vh] space-y-2 overflow-y-auto">
          {sorted.map((c, index) => (
            <div key={keys[index]} className="rounded-lg border border-white/5 bg-white/5 p-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-sm text-white">
                    <Captions size={14} className="text-accent-400" />
                    {c.language}
                    {c.forced === "True" && <span className="badge bg-warning/15 text-warning">{t('modals.subtitles.forced')}</span>}
                    {c.hearing_impaired === "True" && (
                      <span className="badge bg-sky-500/15 text-sky-400">HI</span>
                    )}
                    <span className="badge bg-accent-600/15 text-accent-400">Score {c.score}</span>
                  </div>
                  <p className="mt-1 truncate text-xs text-subtle" title={c.release_info?.join(", ")}>
                    {c.provider} · {c.release_info?.join(", ") || t('modals.subtitles.unknownRelease')}
                  </p>
                </div>
                <button
                  className="btn-primary shrink-0"
                  disabled={downloading === keys[index] || downloaded.has(keys[index])}
                  onClick={() => download(c, keys[index])}
                >
                  <Download size={14} />
                  {downloaded.has(keys[index]) ? t('modals.subtitles.downloaded') : downloading === keys[index] ? t('modals.subtitles.sending') : t('modals.subtitles.download')}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
