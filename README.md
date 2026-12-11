# Muse4AI Web Dashboard

Run [Andrew Babo’s Muse4AI](https://github.com/andrew-babo/muse4ai) in one Docker container and manage it from your browser over Tailscale. No VNC or desktop client is needed for the dashboard workflows.

**Muse4AI is the foundation and engine.** It manages account sessions, proxies, jobs, and media. Meta Muse generates the media remotely. This fork adds the dashboard and bundles it with a patched Muse4AI engine and Xvfb, a virtual display Electron still needs. The build uses the checksum-verified Muse4AI `v2.1.0-beta.3` Linux x64 release and builds the patched Electron main process from source. You don’t need a preinstalled copy of Muse4AI.

## What this fork adds

| Area | What you can do in the browser |
| --- | --- |
| Accounts | Add connections, sign in on Muse’s own page, check sessions, and choose Automatic, HTTP only, or UI only execution. |
| Settings | Import and test proxies, assign them to accounts, set a default for new accounts, and choose local or SMB output storage. |
| Create | Submit one image or video job per prompt, with line breaks preserved. Attach reference images or a video. |
| Jobs and Library | Track jobs, preview or download outputs, copy files to SMB, and extend finished dashboard videos. |
| Chat and team | Chat with Muse, manage employees, and assign tasks. Employee profile files and skills are read-only in the dashboard. |

A proxy is required for each connection. Multiple accounts can share one proxy but keep separate sessions and quotas. The default proxy only preselects a route for new connections; it doesn’t change existing assignments.

## Quick start

**Requirements:** x86-64 Linux, Docker with BuildKit, Docker Compose v2, Chromium-compatible user namespaces, and Tailscale Serve on the host. Run Compose as a regular user with Docker access.

```bash
git clone --branch docker-dashboard https://github.com/piresc/muse4ai.git
cd muse4ai/web-dashboard
install -d -m 700 state/{data,keys,library,run,smb-disabled}
cp example.env .env
```

Edit `.env`:

| Setting | Value |
| --- | --- |
| `MUSE_DASH_OWNER` | Your Tailscale login, typically your email address. |
| `MUSE_DASH_ORIGIN` | The exact HTTPS origin, e.g. `https://your-host.your-tailnet.ts.net:6092`, without a trailing slash. |
| `MUSE_UID`, `MUSE_GID` | Defaults to `1000:1000`. Set these to the output of `id -u` and `id -g` if different. Keep the state directories owned by that user. |

From `web-dashboard/`, start the container and publish its private socket through Tailscale:

```bash
docker compose up -d --build --wait
sudo tailscale serve --bg --https=6092 "unix:$(pwd)/state/run/muse4ai-dashboard/ingress.sock"
```

Open the HTTPS URL printed by Tailscale. The engine creates dashboard API keys in `state/keys/` on first boot. The container publishes no ports. **Do not expose the socket through a public HTTP proxy or Tailscale Funnel.** The dashboard relies on Tailscale Serve to authenticate your identity.

## Create your first video

1. In **Settings → Proxy pool**, import a proxy you’re authorized to use and click **Test**.
2. In **Accounts → Add connection**, select the tested proxy and complete Muse’s sign-in in the dashboard. Use accounts you control and follow Muse’s terms.
3. In **Create → Video**, enter your prompt. A multiline script is sent as one job. Watch **Jobs** for progress and find finished files in **Library**.

To **revise** a clip, attach its MP4 as a reference in **Create → Video** and describe what to change and what to keep. Muse generates a new clip rather than overwriting the original. To **continue** a clip’s story, choose **Extend** on its finished job and describe what happens next.

## Storage and maintenance

- **Local storage:** `state/library/` holds outputs by default. Back up `state/data/`, `state/keys/`, and `state/library/` with the container stopped. They contain sessions, jobs, API keys, and media. Never commit or share them.
- **Optional SMB:** Mount the CIFS share on the host, set `MUSE_SMB_DIR` to an existing directory on the mount, and rerun `docker compose up -d --wait`. Select **SMB** in the dashboard to save new outputs there. Existing files stay in place; Library shows both locations.
- **Existing installs:** Host paths can be overridden with `MUSE_DATA_DIR`, `MUSE_KEYS_DIR`, `MUSE_LIBRARY_DIR`, and `MUSE_RUNTIME_DIR`. Preserve existing absolute media paths with `MUSE_HOME`, and point Tailscale Serve at the new socket if you move the runtime directory. Do not run the original app and the container against the same data directory at the same time.
- **Updates:** Wait for active jobs to finish, then run `git pull --ff-only` and `docker compose up -d --build --wait`. Use `docker compose logs -f` for logs. To check the deployment, run `bash smoke.sh https://your-host.your-tailnet.ts.net:6092` with `curl` and `jq` installed.

## Credits and license

Based on [Muse4AI by Andrew Babo](https://github.com/andrew-babo/muse4ai). The upstream [MIT license](LICENSE) is retained. This fork is not affiliated with Meta or the upstream project. The Chromium seccomp profile is based on [Playwright v1.57.0](https://github.com/microsoft/playwright/blob/v1.57.0/utils/docker/seccomp_profile.json), with `chroot` allowed for Chromium’s namespace sandbox. The container runs as a non-root user and drops all Linux capabilities.
