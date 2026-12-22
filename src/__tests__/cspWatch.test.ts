// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cspFacts, cspWatchScript, resetCspWatchForTests, watchCsp } from "@/lib/cspWatch";

const refuse = (over: Record<string, unknown> = {}) =>
  window.dispatchEvent(Object.assign(new Event("securitypolicyviolation"), { effectiveDirective: "script-src-elem", blockedURI: "inline", sample: "alert(1)", sourceFile: "https://cine.example/?a=1", lineNumber: 3, ...over }));
let stop = () => {};
afterEach(() => {
  stop();
  resetCspWatchForTests();
  document.head.innerHTML = "";
});

describe("cspWatch", () => {
  it("rend les refus d'avant l'hydratation, puis ceux d'après, une seule fois chacun", () => {
    new Function(cspWatchScript())();
    refuse({ sample: "avant" });
    const report = vi.fn();
    stop = watchCsp(report);
    refuse({ sample: "après" });
    expect(report.mock.calls.map(([m]) => m)).toEqual([
      "script-src-elem refuserait inline « avant » (https://cine.example/:3)",
      "script-src-elem refuserait inline « après » (https://cine.example/:3)",
    ]);
  });

  it("compte les extensions sans les envoyer, garde toute directive, s'arrête à vingt refus distincts", () => {
    const report = vi.fn();
    stop = watchCsp(report);
    refuse({ sourceFile: "chrome-extension://abc/x.js" });
    refuse({ blockedURI: "moz-extension" });
    expect(report).not.toHaveBeenCalled();
    refuse({ effectiveDirective: "img-src", blockedURI: "https://ailleurs.example/a.png?x=1", sample: "", sourceFile: "" });
    expect(report).toHaveBeenLastCalledWith("img-src refuserait https://ailleurs.example/a.png");
    for (let i = 0; i < 30; i++) refuse({ sample: String(i % 25) });
    expect(report).toHaveBeenCalledTimes(20);
    expect(cspFacts()).toEqual({ cspWatched: false, cspRefused: 20, cspExtensions: 2 });
  });

  it("dit si la page est vraiment observée : jeton présent et écoute en place", () => {
    const script = document.createElement("script");
    script.nonce = "abc";
    document.head.append(script);
    new Function(cspWatchScript())();
    expect(cspFacts().cspWatched).toBe(false);
    stop = watchCsp(vi.fn());
    expect(cspFacts().cspWatched).toBe(true);
  });
});
