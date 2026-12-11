import { afterEach, describe, expect, it } from "vitest";
import { accountLoadErrorPage } from "../src/main/accountLoadError";
import { setLocale } from "../src/shared/i18n";
import { makeHarness, seedAccounts, settle, type Harness } from "./helpers";

describe("AC-HP-01/02 — account navigation failure page", () => {
  afterEach(() => setLocale("en"));

  it("shows a Vietnamese explanation and a same-site retry instead of a blank page", () => {
    setLocale("vi");
    const url = accountLoadErrorPage("muse", "net::ERR_PROXY_CONNECTION_FAILED <script>alert(1)</script>");
    expect(url.startsWith("data:text/html;charset=utf-8,")).toBe(true);
    const html = decodeURIComponent(url.slice(url.indexOf(",") + 1));
    expect(html).toContain("Không mở được Muse");
    expect(html).toContain("App không tự bỏ proxy để đi mạng trực tiếp.");
    expect(html).toContain("Thử mở lại Muse");
    expect(html).toContain("https://muse.ai");
    expect(html).not.toContain("<script>alert(1)</script>");
  });

  it("uses the current English UI language", () => {
    setLocale("en");
    const url = accountLoadErrorPage("muse", "net::ERR_TIMED_OUT");
    const html = decodeURIComponent(url.slice(url.indexOf(",") + 1));
    expect(html).toContain('lang="en"');
    expect(html).toContain("Could not open Muse");
    expect(html).toContain("Try opening Muse again");
  });
});

describe("AC-HP-03 — login navigation outcomes", () => {
  let h: Harness;
  afterEach(() => h?.close());

  it("restores a new account after its sign-in window is cancelled", async () => {
    h = makeHarness({ autoLogin: false, museOnly: true });
    const [id] = await seedAccounts(h, ["Mây"]);
    h.repo.updateAccount(id, { state: "new" });
    h.coord.openLogin(id, "muse");
    expect(h.repo.getAccount(id)?.state).toBe("logging_in");
    h.coord.cancelLogin(id);
    await settle(h, 3);
    expect(h.repo.getAccount(id)?.state).toBe("new");
  });

  it("marks the new account and its proxy when Muse cannot load through that proxy", async () => {
    h = makeHarness({ loginResult: "proxy_failed", museOnly: true });
    const [id] = await seedAccounts(h, ["Mây"]);
    h.repo.updateAccount(id, { state: "new" });
    const proxyId = h.repo.getAccount(id)!.proxyId!;
    h.coord.openLogin(id);
    await settle(h, 3);
    expect(h.repo.getAccount(id)).toMatchObject({ state: "proxy_error", stateNote: "Không kết nối được qua proxy. Kiểm tra hoặc chọn proxy khác rồi thử lại." });
    expect(h.repo.getProxy(proxyId)).toMatchObject({ health: "failed", lastError: "Không kết nối được proxy" });
    expect(h.coord.loginState(id)).toBeNull();
    expect(h.events.filter((e) => e.type === "login").at(-1)?.payload).toMatchObject({ done: true, steps: [{ site: "muse", state: "failed" }] });
  });

  it("keeps a non-proxy navigation failure separate and explains it on the account", async () => {
    h = makeHarness({ loginResult: "load_failed", museOnly: true });
    const [id] = await seedAccounts(h, ["Mây"]);
    h.repo.updateAccount(id, { state: "new" });
    const proxyId = h.repo.getAccount(id)!.proxyId!;
    h.coord.openLogin(id);
    await settle(h, 3);
    expect(h.repo.getAccount(id)).toMatchObject({ state: "new", stateNote: "Không mở được trang đăng nhập Muse. Kiểm tra mạng rồi thử lại." });
    expect(h.repo.getProxy(proxyId)!.health).toBe("healthy");
  });
});

describe("AC-HP-04/05 — bulk proxy operations", () => {
  let h: Harness;
  afterEach(() => h?.close());

  it("checks only the chosen proxies and reports counts for that selection", async () => {
    h = makeHarness();
    h.coord.importProxies("10.0.1.1:8080\n10.0.1.2:8080\n10.0.1.3:8080");
    const [a, b, c] = h.repo.listProxies();
    h.proxyTest.set(b!.id, { ok: false, error: "Không kết nối được proxy" });
    await expect(h.coord.testProxies([a!.id, b!.id, a!.id])).resolves.toEqual({ healthy: 1, failed: 1 });
    expect(h.repo.getProxy(a!.id)!.health).toBe("healthy");
    expect(h.repo.getProxy(b!.id)!.health).toBe("failed");
    expect(h.repo.getProxy(c!.id)!.health).toBe("untested");
  });

  it("deletes the whole idle selection, unassigns accounts and removes saved passwords", async () => {
    h = makeHarness();
    const [id] = await seedAccounts(h, ["Mây"]);
    const assigned = h.repo.getAccount(id)!.proxyId!;
    h.coord.importProxies("10.0.9.1:8080:user:pass");
    const extra = h.repo.listProxies().find((p) => p.id !== assigned)!;
    expect(h.vault.size).toBe(2);
    expect(h.coord.removeProxies([assigned, extra.id, extra.id])).toEqual({ removed: 2, unassigned: 1 });
    expect(h.repo.listProxies()).toEqual([]);
    expect(h.repo.getAccount(id)!.proxyId).toBeNull();
    expect(h.vault.size).toBe(0);
  });

  it("rejects the entire deletion before any write when one selected proxy serves a busy account", async () => {
    h = makeHarness();
    const [id] = await seedAccounts(h, ["Mây"]);
    const assigned = h.repo.getAccount(id)!.proxyId!;
    h.coord.importProxies("10.0.9.1:8080");
    const extra = h.repo.listProxies().find((p) => p.id !== assigned)!;
    h.repo.updateAccount(id, { state: "logging_in" });
    expect(() => h.coord.removeProxies([extra.id, assigned])).toThrow("Proxy đang dùng cho Mây khi tài khoản đang chạy");
    expect(h.repo.listProxies()).toHaveLength(2);
    expect(h.repo.getAccount(id)!.proxyId).toBe(assigned);
    expect(h.vault.size).toBe(1);
  });
});
