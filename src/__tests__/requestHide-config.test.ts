import { afterEach, describe, expect, it } from "vitest";
import { config } from "@/lib/config";

// `REQUEST_HIDE_ACCOUNT` est une liste depuis le 01/12/2026 (plusieurs comptes visés). Un seul nom se lit comme
// avant ; l'écran affiche les noms joints.
describe("masquage des demandes — comptes visés", () => {
  const before = process.env.REQUEST_HIDE_ACCOUNT;
  afterEach(() => {
    if (before === undefined) delete process.env.REQUEST_HIDE_ACCOUNT;
    else process.env.REQUEST_HIDE_ACCOUNT = before;
  });

  it("lit une liste, espaces et virgule finale compris", () => {
    process.env.REQUEST_HIDE_ACCOUNT = " salon , invite ,";
    expect(config.requestHide.accounts).toEqual(["salon", "invite"]);
    expect(config.requestHide.account).toBe("salon, invite");
    expect(config.requestHide.enabled).toBe(true);
  });

  it("un seul compte, comme avant", () => {
    process.env.REQUEST_HIDE_ACCOUNT = "salon";
    expect(config.requestHide.accounts).toEqual(["salon"]);
    expect(config.requestHide.account).toBe("salon");
  });

  it("vide ou fait de virgules : coupé", () => {
    for (const v of ["", " ", ",,"]) {
      process.env.REQUEST_HIDE_ACCOUNT = v;
      expect(config.requestHide.enabled).toBe(false);
    }
  });
});
