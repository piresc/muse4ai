# Muse4AI Web Dashboard

A private web dashboard and single-container deployment built on [Andrew Babo’s Muse4AI](https://github.com/andrew-babo/muse4ai). Muse4AI is the foundation and the engine: it owns account sessions, proxies, the job queue, and the media library. Meta Muse performs generation remotely. This fork adds a browser interface and packages it with the patched Muse4AI engine and Xvfb; no VNC service is required. This is not affiliated with Meta or the upstream project.

The Docker build downloads and verifies the pinned Muse4AI `v2.1.0-beta.3` Linux x64 release, then builds its patched Electron main process from this checkout. No installed copy of Muse4AI is needed.

## Setup

Requirements: an x86-64 Linux host with Docker BuildKit, Docker Compose v2, Chromium-compatible user namespaces, and Tailscale Serve on the host. The container runs as a non-root user with Chromium’s sandbox enabled. Do not expose the Unix socket through a public HTTP proxy or Tailscale Funnel; the dashboard trusts the owner identity supplied by Tailscale Serve.

From the repository root:

```bash
cd web-dashboard
install -d -m 700 state/{data,keys,library,run,smb-disabled}
cp example.env .env
```

Edit `.env`: set `MUSE_DASH_OWNER` to your Tailscale login and `MUSE_DASH_ORIGIN` to the HTTPS URL for this host and port. If your Linux user is not UID/GID `1000`, set `MUSE_UID` and `MUSE_GID` to the output of `id -u` and `id -g` respectively. Keep the state directories private and owned by that user.

```bash
docker compose up -d --build --wait
sudo tailscale serve --bg --https=6092 "unix:$(pwd)/state/run/muse4ai-dashboard/ingress.sock"
```

Open the HTTPS URL printed by Tailscale. The engine creates dashboard API keys in `state/keys/` automatically. Both the engine API and the dashboard backend are private; the container publishes no ports.

1. In **Settings → Proxy pool**, import and test a proxy you’re authorized to use. Optionally select it as the default for new connections.
2. In **Accounts → Add connection**, choose a tested proxy and complete sign-in on Muse’s own page inside the dashboard. Use accounts you control and follow Muse’s terms.
3. In **Create**, enter one prompt (including line breaks) per job. Track results in **Jobs** and **Library**. To revise a clip, add the original MP4 as a reference and describe the edit. To continue an existing clip, use **Extend** on its job.

### Storage and updates

- Back up `state/data`, `state/keys`, and `state/library` with the container stopped. These hold sessions, job history, keys, and outputs. Never commit or share them.
- To use SMB, mount the CIFS share on the host, set `MUSE_SMB_DIR` to an existing directory on that mount, and recreate the container. Select **SMB** in Settings to save new outputs there. Without SMB, use the default local library.
- Host paths can be replaced through `MUSE_DATA_DIR`, `MUSE_KEYS_DIR`, `MUSE_LIBRARY_DIR`, and `MUSE_RUNTIME_DIR`. If you change the runtime directory, point Tailscale Serve at the new socket path. For an existing install, preserve its internal absolute media paths with `MUSE_HOME` and never run the original app and container against the same data at once.
- Use `docker compose logs -f` for logs and `docker compose up -d --build --wait` after pulling updates. Wait for active jobs to finish before restarting.
- Smoke check (requires `curl` and `jq`): `bash smoke.sh https://your-tailnet-host:6092`.

The upstream [MIT license](../LICENSE) and credit to Andrew Babo are retained. The Chromium seccomp profile is based on [Playwright v1.57.0](https://github.com/microsoft/playwright/blob/v1.57.0/utils/docker/seccomp_profile.json), with `chroot` allowed for the Chromium namespace sandbox; the container drops all Linux capabilities.
