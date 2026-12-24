// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, act } from "@testing-library/react";
import { useEffect, useState } from "react";
import useSWR, { SWRConfig } from "swr";
import { fakeIndexedDb } from "./helpers/fakeIndexedDb";
import { SWRProvider } from "@/components/SWRProvider";
import {
  PERSISTED_CACHE_SCHEMA,
  catalogueCacheReady,
  flushPersistentWritesForTests,
  readAccountCache,
  resetPersistentCacheForTests,
  writeEntries,
} from "@/lib/persistentCache";
import { MOVIES_CATALOGUE_KEY } from "@/lib/catalogueKeys";

/**
 * Le chemin complet, avec le vrai SWR : l'écran s'affiche sur le cache, la donnée est aussitôt
 * redemandée, la réponse fraîche remplace l'ancienne et part sur le disque pour la fois suivante.
 */

function Screen({ fetcher }: { fetcher: (key: string) => Promise<{ title: string }> }) {
  const { data } = useSWR<{ title: string }>(MOVIES_CATALOGUE_KEY, fetcher);
  return <p data-testid="titre">{data?.title ?? "chargement"}</p>;
}

/** Comme la page du cinéma : ne se monte qu'une fois le cache relu. */
function Gate({ fetcher }: { fetcher: (key: string) => Promise<{ title: string }> }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    void catalogueCacheReady(2000).then(() => setReady(true));
  }, []);
  return ready ? <Screen fetcher={fetcher} /> : null;
}

function app(account: string | null, fetcher: (key: string) => Promise<{ title: string }>) {
  return render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <SWRProvider account={account}>
        <Gate fetcher={fetcher} />
      </SWRProvider>
    </SWRConfig>
  );
}

beforeEach(() => {
  resetPersistentCacheForTests();
  vi.stubGlobal("indexedDB", fakeIndexedDb());
});
afterEach(() => vi.unstubAllGlobals());

describe("le catalogue à l'ouverture", () => {
  it("s'affiche depuis le cache, puis se rafraîchit aussitôt, en une seule requête", async () => {
    await writeEntries([{ account: "victor", key: MOVIES_CATALOGUE_KEY, savedAt: Date.now(), schema: PERSISTED_CACHE_SCHEMA, data: { title: "hier" } }]);
    let answer: (value: { title: string }) => void = () => {};
    const fetcher = vi.fn(() => new Promise<{ title: string }>((resolve) => (answer = resolve)));
    app("victor", fetcher);

    await waitFor(() => expect(screen.getByTestId("titre").textContent).toBe("hier"));
    // Une donnée présente est revalidée à l'image suivante (SWR passe par `requestAnimationFrame`).
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));

    await act(async () => answer({ title: "aujourd'hui" }));
    await waitFor(() => expect(screen.getByTestId("titre").textContent).toBe("aujourd'hui"));

    // Réécrite pour la prochaine ouverture.
    flushPersistentWritesForTests();
    await waitFor(async () => {
      const [saved] = await readAccountCache("victor");
      expect(saved.data).toEqual({ title: "aujourd'hui" });
    });
  });

  it("sans cache, se comporte comme avant", async () => {
    const fetcher = vi.fn(async () => ({ title: "réseau" }));
    app("victor", fetcher);
    await waitFor(() => expect(screen.getByTestId("titre").textContent).toBe("réseau"));
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("ne montre jamais le cache d'un autre compte", async () => {
    await writeEntries([{ account: "cyril", key: MOVIES_CATALOGUE_KEY, savedAt: Date.now(), schema: PERSISTED_CACHE_SCHEMA, data: { title: "chez cyril" } }]);
    let answer: (value: { title: string }) => void = () => {};
    const fetcher = vi.fn(() => new Promise<{ title: string }>((resolve) => (answer = resolve)));
    app("victor", fetcher);
    await waitFor(() => expect(fetcher).toHaveBeenCalled());
    expect(screen.getByTestId("titre").textContent).toBe("chargement");
    await act(async () => answer({ title: "chez victor" }));
    await waitFor(() => expect(screen.getByTestId("titre").textContent).toBe("chez victor"));
  });
});

// 24/12/2026 : retirer une carte faisait passer toute la rangée du cache pour fraîche (DECISIONS.md §86).
describe("une correction de l'écran n'est pas une réponse", () => {
  it("« Reprendre » attend toujours la relecture d'après le geste, et la réponse d'avant ne compte pas", async () => {
    const { isAwaitingFresh, noteOptimisticWrite } = await import("@/lib/persistentCache");
    const { RESUME_KEY } = await import("@/lib/swr");
    await writeEntries([{ account: "victor", key: RESUME_KEY, savedAt: Date.now(), schema: PERSISTED_CACHE_SCHEMA, data: { items: ["a", "b"] } }]);
    type Feed = { items: string[] };
    const answers: ((value: Feed) => void)[] = [];
    const fetcher = vi.fn(() => new Promise<Feed>((resolve) => answers.push(resolve)));
    let mutateFeed!: ReturnType<typeof useSWR<Feed>>["mutate"];
    function Row() {
      const { data, mutate } = useSWR<Feed>(RESUME_KEY, fetcher, { dedupingInterval: 0 });
      useEffect(() => {
        mutateFeed = mutate;
      }, [mutate]);
      return <p data-testid="rangée">{data?.items.join(",") ?? "chargement"}</p>;
    }
    // La promesse de `catalogueCacheReady` est celle de la page : déjà tenue par les tests d'avant.
    const provider = new Map();
    const page = (ready: boolean) => (
      <SWRConfig value={{ provider: () => provider }}>
        <SWRProvider account="victor">{ready ? <Row /> : null}</SWRProvider>
      </SWRConfig>
    );
    const { rerender } = render(page(false));
    await waitFor(() => expect(isAwaitingFresh(RESUME_KEY)).toBe(true));
    rerender(page(true));
    await waitFor(() => expect(screen.getByTestId("rangée").textContent).toBe("a,b"));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));

    await act(async () => {
      await mutateFeed(
        (current) => {
          const without = { items: current!.items.filter((i) => i !== "a") };
          noteOptimisticWrite(RESUME_KEY, without);
          return without;
        },
        { revalidate: false }
      );
    });
    expect(screen.getByTestId("rangée").textContent).toBe("b");
    expect(isAwaitingFresh(RESUME_KEY)).toBe(true);
    // La requête de lancement répond après le geste : SWR la jette, elle ne tranche rien.
    await act(async () => answers[0]({ items: ["a", "b"] }));
    expect(isAwaitingFresh(RESUME_KEY)).toBe(true);

    await act(async () => void mutateFeed());
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    await act(async () => answers[1]({ items: ["b"] }));
    expect(isAwaitingFresh(RESUME_KEY)).toBe(false);
  });
});
