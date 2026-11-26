# DSH Remote Web Gateway

English · [简体中文](README.zh.md)

Access your running DeepSeek Harness (DSH) Desktop instance from another device through an HTTPS tunnel you already operate. Sign in with the gateway account to open the same DSH workspaces and conversations. The gateway follows the desktop instance’s internal port and renews its upstream authentication automatically.

> The gateway account grants DSH owner access, including available file and terminal operations. Use it for devices and people you trust with that level of access.

## Requirements

- DSH Desktop with local plugin installation. The plugin was developed against `0.2.2-rc.5` on Windows. Other versions and platforms have not been verified.
- An HTTPS tunnel or reverse proxy on the DSH machine that can route plain HTTP to a loopback port and relay WebSocket upgrades.
- A dedicated public HTTPS origin with a valid certificate. Include the public port if it is nonstandard and use the root path `/`.

## Install and configure

1. Clone this repository on the machine running DSH Desktop.

   ```sh
   git clone https://github.com/half-lang/dsh-remote-web-gateway.git
   ```

2. In local DSH Desktop, select **Plugins → Add plugin** and enter the absolute path to the cloned directory. Enable the bundle, refresh the UI, and open **Plugins → Remote web gateway**.
3. Enter the **Public HTTPS URL** (for example, `https://dsh.example.com:4443`) and choose a free **Local tunnel target port**. The default is `18081`.
4. Set a username and a unique password of at least 14 characters and at most 256 UTF-8 bytes. Select **Enable remote access** and **Save settings**. The panel should show **Running**. When editing settings later, leaving the password blank retains it.
5. Configure the tunnel as shown below. Then open the public HTTPS URL from your phone or another computer and sign in with the gateway account.

### Tunnel settings

| Setting | Value |
| --- | --- |
| Public address | The exact HTTPS origin entered in the plugin, including any nonstandard public port |
| Local destination | `http://127.0.0.1:18081` or the port selected in the plugin |
| HTTP `Host` | Preserve the public hostname and port as sent by the browser |
| `X-Forwarded-Proto` | Set to `https` at the trusted HTTPS termination hop and overwrite any client-supplied value |
| WebSocket | Relay upgrade requests and keep the upgraded connection open |

Keep both DSH Desktop and the tunnel running. The gateway binds to IPv4 loopback. For an existing deployment, you can test on a spare local port before switching the tunnel target. TLS passthrough directly into the gateway’s HTTP listener is unsupported. A TCP tunnel is suitable only if the complete setup terminates HTTPS and meets the header and WebSocket requirements above.

## Authentication and session lifetime

The gateway stores a salted scrypt password verifier in DSH’s credential store. A successful login issues a separate `Secure`, `HttpOnly`, `SameSite=Strict` browser session that expires after 12 hours. Use `/remote-web-gateway/logout` on the public origin to sign out. Saving settings, disabling the gateway, or restarting DSH ends existing remote sessions. Sign in again after a restart using the same account.

The gateway establishes upstream authentication through DSH’s launch-token exchange over loopback, keeps the resulting credential in process memory, and refreshes it automatically. Setup and renewal require no manual DSH cookie export. The tunnel target stays fixed across DSH restarts. Keep the public endpoint on HTTPS and limit its audience to trusted users. Configure the gateway from the local DSH Desktop window.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| **Enabled, but not running** | Read the panel error. If the port is occupied, pick a free port and update the tunnel target. |
| `403` at the public URL | Check the browser’s HTTPS origin, the forwarded `Host`, and the exact `X-Forwarded-Proto: https` value. |
| `502` or connection refused | Check that DSH is running, the panel shows **Running**, and the tunnel reaches the selected loopback port. |
| Page opens but chat cannot connect | Check that the tunnel relays the WebSocket upgrade for `/api/remote.mux`. |
| Login required again | Sign in with the gateway account. The session may have expired, or the gateway may have restarted. |

## Development and license

Run `npm test` from the project directory. The integration tests use ephemeral loopback listeners and a simulated DSH upstream. They cover configuration, login, upstream authentication refresh, WebSocket forwarding, and logout. Test your chosen tunnel with a remote browser before relying on it.

[MIT license](LICENSE)
