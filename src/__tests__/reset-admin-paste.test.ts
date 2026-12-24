import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * 24/12/2026 : `reset-admin-password.mjs` comparait chaque bloc reçu à un seul caractère. Un collage arrive en
 * un bloc : la fin de ligne était enregistrée dans le mot de passe, que le formulaire ne pouvait plus produire.
 */
const saved = vi.hoisted(() => [] as string[]);
vi.mock("../../server-boot/adminAccount.mjs", () => ({
  resetLocalAdmin: async (_dir: string, password: string) => (saved.push(password), { name: "gerant", closedSessions: 0 }),
}));

const stdin = Object.getOwnPropertyDescriptor(process, "stdin")!;
afterEach(() => {
  Object.defineProperty(process, "stdin", stdin);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
  saved.length = 0;
});

async function type(...answers: string[][]) {
  vi.stubEnv("APP_ADMIN_PASSWORD", "");
  vi.spyOn(process.stdout, "write").mockReturnValue(true);
  vi.spyOn(console, "log").mockImplementation(() => {});
  const tty = Object.assign(new EventEmitter(), { isTTY: true, setRawMode: () => {}, resume: () => {}, pause: () => {}, setEncoding: () => {} });
  Object.defineProperty(process, "stdin", { value: tty, configurable: true });
  const run = import("../../server-boot/reset-admin-password.mjs" as string);
  for (const chunks of answers) {
    await vi.waitFor(() => expect(tty.listenerCount("data")).toBe(1));
    for (const chunk of chunks) tty.emit("data", chunk);
  }
  await run;
}

describe("reset-admin-password — la saisie", () => {
  it("un collage avec sa fin de ligne vaut le mot de passe suivi d'Entrée", async () => {
    await type(["motdepasse1\r\n"], ["motdepasse1\r"]);
    expect(saved).toEqual(["motdepasse1"]);
  });
  it("touche par touche comme avant, et plusieurs effacements dans un même bloc effacent", async () => {
    await type([..."motdepasse1x", "\u007f", "\r"], ["motdepasse1é9", "\u007f\u007f", "\n"]);
    expect(saved).toEqual(["motdepasse1"]);
  });
});
