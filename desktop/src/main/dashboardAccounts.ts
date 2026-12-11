import { createHmac, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { DASHBOARD_SMB, dashboardSmbMounted } from "./paths";
import { join } from "node:path";
import { z } from "zod";
import type { AccountManager } from "./accounts";
import type { Coordinator, LoginProgress } from "./coordinator";
import { CommandError } from "./commandError";

const id = z.string().regex(/^[\w-]{1,100}$/);
const requests = z.discriminatedUnion("action", [
  z.object({ action: z.literal("storage"), smb: z.boolean() }),
  z.object({ action: z.literal("defaultProxy"), proxyId: id.nullable() }),
  z.object({ action: z.literal("add"), alias: z.string().trim().min(1).max(100), proxyId: id }),
  z.object({ action: z.literal("import"), text: z.string().trim().min(1).max(4096) }),
  z.object({ action: z.literal("test"), id }),
  z.object({ action: z.literal("removeProxy"), id }),
  z.object({ action: z.literal("assign"), id, proxyId: id }),
  z.object({ action: z.literal("execution"), id, mode: z.enum(["auto", "http", "ui"]) }),
  z.object({ action: z.literal("start"), id }),
  z.object({ action: z.literal("cancel"), id, attempt: id }),
  z.object({ action: z.literal("check"), id, attempt: id }),
  z.object({ action: z.literal("click"), id, window: z.number().int(), token: id, x: z.number().min(0).lt(1), y: z.number().min(0).lt(1) }),
  z.object({ action: z.literal("key"), id, window: z.number().int(), token: id, key: z.string().min(1).max(24), shift: z.boolean() }),
]);
const keys = ["Tab", "Enter", "Backspace", "Delete", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];
const loginHosts = ["muse.ai", "www.muse.ai", "auth.meta.com", "auth.meta.ai", "accountscenter.meta.com", "www.meta.com", "www.facebook.com", "m.facebook.com", "www.instagram.com"];

// The dashboard owns HTTP authentication. Only the same Unix user can reach this socket.
export function startDashboardAccounts(runtime: string, coord: Coordinator, accounts: AccountManager) {
  const smb = DASHBOARD_SMB;
  const local = join(process.env.HOME!, "Pictures", "Muse4AI");
  const dir = join(runtime, "muse4ai-dashboard");
  mkdirSync(dir, { mode: 0o700, recursive: true });
  chmodSync(dir, 0o700);
  const socket = join(dir, "accounts.sock");
  rmSync(socket, { force: true });
  let active: { id: string; attempt: string; touched: number; progress: LoginProgress } | undefined;
  let sessionKey = randomBytes(32);
  const generations = new WeakMap<object, { value: number }>();
  const expiry = setInterval(() => {
    if (!active || Date.now() - active.touched < 60_000) return;
    if (!active.progress.done) coord.cancelLogin(active.id);
    active = undefined;
  }, 5000);
  expiry.unref();
  const target = (accountId: string) => {
    if (active?.id !== accountId || active.progress.done || active.progress.active !== "muse") return;
    const window = accounts.dashboardLoginPage(accountId);
    if (!window) return;
    try {
      const url = new URL(window.contents.getURL());
      if (url.protocol === "https:" && loginHosts.includes(url.host)) {
        let generation = generations.get(window.contents);
        if (!generation) {
          const state = { value: 0 };
          generations.set(window.contents, state);
          window.contents.on("did-start-navigation", (_event, _url, _inPlace, isMainFrame) => { if (isMainFrame) state.value++; });
          generation = state;
        }
        const token = createHmac("sha256", sessionKey).update(JSON.stringify([window.contents.id, url.href, generation.value, window.width, window.height])).digest("hex");
        return { ...window, origin: url.origin, token };
      }
    } catch { /* initial navigation */ }
    return undefined;
  };
  const server = createServer(async (req, res) => {
    const reply = (status: number, data: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(data));
    };
    try {
      if (req.method === "GET" && req.url === "/accounts") {
        return reply(200, {
          accounts: coord.accounts().map(({ id, alias, proxyId, state, execMode }) => ({ id, alias, proxyId, state, execMode })),
          smb: coord.settings().libraryDir === smb,
          defaultProxy: coord.repo.getMeta("dashboardDefaultProxy") || null,
          proxies: coord.repo.listProxies().map(({ id, label, health, country }) => ({ id, label, health, country })),
        });
      }
      const frame = /^\/login\/([\w-]{1,100})\/([a-f0-9]{32})$/.exec(req.url ?? "");
      if (req.method === "GET" && frame) {
        const accountId = frame[1];
        if (active?.id !== accountId || active.attempt !== frame[2]) return reply(404, { error: "No active sign-in" });
        active.touched = Date.now();
        const { progress } = active, view = target(accountId);
        if (!view) return reply(200, { progress });
        const image = await view.contents.capturePage();
        const current = target(accountId);
        if (current?.token !== view.token || image.isEmpty()) return reply(200, { progress });
        return reply(200, { progress, window: view.contents.id, origin: view.origin, token: view.token, frame: image.resize({ width: Math.min(960, image.getSize().width) }).toJPEG(75).toString("base64") });
      }
      if (req.method !== "POST" || req.url !== "/accounts") return reply(404, { error: "Unknown account operation" });
      let raw = "";
      for await (const chunk of req) {
        raw += chunk.toString("utf8");
        if (raw.length > 8192) return reply(413, { error: "Request too large" });
      }
      const parsed = requests.safeParse(JSON.parse(raw));
      if (!parsed.success) return reply(400, { error: "Invalid account operation" });
      const op = parsed.data;
      switch (op.action) {
        case "add": return reply(201, { id: coord.addAccount({ ...op, avatar: 0 }).id });
        case "import": {
          const { added, skipped, errors } = coord.importProxies(op.text);
          return reply(200, { added, skipped, invalid: errors.map(({ line }) => line) });
        }
        case "test": await coord.testProxy(op.id); break;
        case "removeProxy":
          coord.removeProxy(op.id);
          if (coord.repo.getMeta("dashboardDefaultProxy") === op.id) coord.repo.setMeta("dashboardDefaultProxy", "");
          break;
        case "defaultProxy":
          if (op.proxyId && coord.repo.getProxy(op.proxyId)?.health !== "healthy") return reply(409, { error: "Choose a healthy proxy" });
          coord.repo.setMeta("dashboardDefaultProxy", op.proxyId ?? "");
          break;
        case "storage": {
          if (coord.inFlightCount()) return reply(409, { error: "Wait for running jobs before changing storage" });
          if (op.smb && !dashboardSmbMounted()) return reply(503, { error: "SMB share is not mounted" });
          coord.setSetting("libraryDir", op.smb ? smb : local);
          break;
        }
        case "assign": {
          if (coord.repo.getProxy(op.proxyId)?.health !== "healthy") return reply(409, { error: "Choose a healthy proxy" });
          const result = await coord.setAccountProxy(op.id, op.proxyId);
          if (!result.changed && result.needsForce) {
            coord.cancelProxyChange(op.id);
            return reply(409, { error: "Account is busy; wait before changing its proxy" });
          }
          break;
        }
        case "execution": {
          const account = coord.repo.getAccount(op.id);
          if (!account) return reply(404, { error: "Account not found" });
          coord.setExecution(op.id, { mode: op.mode, maxConcurrent: account.maxConcurrent, uiMaxConcurrent: account.uiMaxConcurrent });
          break;
        }
        case "start":
          if (active && !active.progress.done) return reply(409, { error: "Finish or cancel the active sign-in first" });
          coord.openLogin(op.id, "muse");
          sessionKey = randomBytes(32);
          active = { id: op.id, attempt: randomBytes(16).toString("hex"), touched: Date.now(), progress: coord.loginState(op.id)! };
          return reply(200, { attempt: active.attempt });
        case "cancel":
          if (active?.id !== op.id || active.attempt !== op.attempt) return reply(404, { error: "No active sign-in" });
          if (!active.progress.done) coord.cancelLogin(op.id);
          active = undefined;
          break;
        case "check":
          if (active?.id !== op.id || active.attempt !== op.attempt || active.progress.done) return reply(409, { error: "Sign-in has ended" });
          coord.loginCheckNow(op.id);
          break;
        case "click": case "key": {
          const view = target(op.id);
          if (!view || view.contents.id !== op.window || view.token !== op.token) return reply(409, { error: "Sign-in page changed; wait for the next frame" });
          const wc = view.contents;
          if (op.action === "click") {
            const x = Math.floor(op.x * view.width), y = Math.floor(op.y * view.height);
            wc.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
            wc.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
          } else if (keys.includes(op.key)) {
            const keyCode = op.key.replace(/^Arrow/, ""), modifiers: "shift"[] = op.shift ? ["shift"] : [];
            wc.sendInputEvent({ type: "keyDown", keyCode, modifiers });
            wc.sendInputEvent({ type: "keyUp", keyCode, modifiers });
          } else if ([...op.key].length === 1 && !/\p{C}/u.test(op.key)) {
            await wc.insertText(op.key);
          } else return reply(400, { error: "Unsupported key" });
          break;
        }
      }
      reply(200, { ok: true });
    } catch (error) {
      if (error instanceof CommandError) return reply(409, { error: error.message });
      return reply(error instanceof SyntaxError ? 400 : 500, { error: "Account operation could not be completed" });
    }
  });
  server.on("error", () => console.error("Muse4AI account dashboard could not open its local socket"));
  server.listen(socket, () => chmodSync(socket, 0o600));
  return () => { clearInterval(expiry); server.close(); };
}
