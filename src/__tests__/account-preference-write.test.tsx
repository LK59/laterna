// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import useSWR, { mutate } from "swr";
import { setGuidedScroll } from "@/lib/guidedScroll";
import { setShowRecap } from "@/lib/useShowRecap";
import { setHomeLayoutChoice } from "@/lib/useHomeLayout";

/**
 * Deux réglages du compte changés coup sur coup (24/12/2026) : le premier revenait à son ancienne valeur à l'écran, et
 * y restait, alors que le serveur avait les deux.
 */

const KEY = "/api/user/preferences";
const answers: { body: Record<string, unknown>; done: (ok: boolean) => void }[] = [];
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

function Probe() {
  const { data } = useSWR<Record<string, unknown>>(KEY, null);
  return <p data-testid="prefs">{JSON.stringify(data)}</p>;
}
const shown = () => JSON.parse(screen.getByTestId("prefs").textContent!);

beforeEach(async () => {
  answers.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: string, init: RequestInit) => new Promise((resolve) => answers.push({ body: JSON.parse(String(init.body)), done: (ok) => resolve(new Response("{}", { status: ok ? 200 : 500 })) })))
  );
  await mutate(KEY, { guidedScroll: false, showRecap: true, homeOwn: { continueHero: null } }, { revalidate: false });
  render(<Probe />);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("writeAccountPreference", () => {
  it("deux réglages coup sur coup : les deux restent, dans un ordre comme dans l'autre", async () => {
    let writes: Promise<unknown>[] = [];
    act(() => void (writes = [setGuidedScroll(true), setShowRecap(false)]));
    await flush();
    expect(shown()).toMatchObject({ guidedScroll: true, showRecap: false });
    expect(answers.map((a) => a.body)).toEqual([{ guidedScroll: true }, { showRecap: false }]);
    answers[1].done(true);
    await flush();
    expect(shown()).toMatchObject({ guidedScroll: true, showRecap: false });
    answers[0].done(true);
    await act(async () => void (await Promise.all(writes)));
    expect(shown()).toEqual({ guidedScroll: true, showRecap: false, homeOwn: { continueHero: null } });
  });

  it("un échec ne rend que le réglage en échec", async () => {
    let failing: Promise<unknown> = Promise.resolve();
    let other: Promise<unknown> = Promise.resolve();
    act(() => {
      failing = setGuidedScroll(true).then(() => "réussi", () => "échoué");
      other = setHomeLayoutChoice("continueHero", true);
    });
    await flush();
    answers[0].done(false);
    answers[1].done(true);
    await act(async () => {
      expect(await failing).toBe("échoué");
      await other;
    });
    expect(shown()).toEqual({ guidedScroll: false, showRecap: true, homeOwn: { continueHero: true } });
  });

  it("le même réglage deux fois : la réponse du premier ne défait pas le second", async () => {
    let writes: Promise<unknown>[] = [];
    act(() => void (writes = [setGuidedScroll(true).catch(() => null), setGuidedScroll(false)]));
    await flush();
    answers[1].done(true);
    answers[0].done(false);
    await act(async () => void (await Promise.all(writes)));
    expect(shown().guidedScroll).toBe(false);
  });

  // Hors ligne, l'interrupteur touché deux fois restait sur le premier geste, que le serveur n'a jamais reçu.
  it("le même réglage deux fois, deux échecs : la valeur du serveur revient, dans un ordre comme dans l'autre", async () => {
    for (const order of [[0, 1], [1, 0]]) {
      answers.length = 0;
      let writes: Promise<unknown>[] = [];
      act(() => void (writes = [setShowRecap(false).catch(() => null), setShowRecap(true).catch(() => null)]));
      await flush();
      for (const i of order) {
        answers[i].done(false);
        await flush();
      }
      await act(async () => void (await Promise.all(writes)));
      expect(shown().showRecap).toBe(true);
    }
  });

  it("le même réglage deux fois, le second en échec : le premier, reçu par le serveur, s'affiche", async () => {
    for (const order of [[0, 1], [1, 0]]) {
      await act(async () => void (await mutate(KEY, { showRecap: true }, { revalidate: false })));
      answers.length = 0;
      let writes: Promise<unknown>[] = [];
      act(() => void (writes = [setShowRecap(false), setShowRecap(true).catch(() => null)]));
      await flush();
      for (const i of order) {
        answers[i].done(i === 0);
        await flush();
      }
      await act(async () => void (await Promise.all(writes)));
      expect(shown().showRecap).toBe(false);
    }
  });
});
