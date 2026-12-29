# Using the dashboard from your phone or iPad

Your phone reaches the Mac through Tailscale, a private network between your own devices.
Tailscale Serve passes requests to port 7724 on the Mac. That port answers only devices you
have paired. The dashboard's own port, 7723, trusts whoever reaches it, so Serve must never
point there.

A paired device can see the workout, change the rest, and save effort, bodyweight and
check-ins. It cannot load a unit. `VMCP_DASHBOARD_CONTROL`, which is off by default, lets it do
more: `release` lets it release the load, and `workout` also lets it start and end the workout
and move to the next exercise. To stop a set, use the unit's own controls.

## Set up the Mac

1. Install Tailscale on the Mac, phone and iPad. Sign in to your own account on each.

2. Choose a Mac name you do not mind being public. You can change it on the **Machines** page
   of the Tailscale admin console. Then open the **DNS** page and turn on **MagicDNS** and
   **HTTPS Certificates**.

   Getting a certificate publishes the Mac's full name in a public log that anyone can read
   and that is never erased. Tailscale says not to turn on HTTPS "if any of your machine names
   contain sensitive information". The log holds only the name. It gives nobody access.
   ([Tailscale: machine names in the public ledger][ct], checked 2026-12-28.)

3. Set `VMCP_REMOTE_HOST` to the Mac's full Tailscale name in the settings that start
   voltras-mcp, then restart it. Use the bare name, with no `https://` and no port:

   ```
   VMCP_REMOTE_HOST=mac.example.ts.net
   ```

   Ask Claude to run `server.health`. `remoteAccess.listening` should be `true`. If it is
   `false`, look up `reason` in [the table below](#if-remote-access-is-off).

4. On the Mac, run:

   ```
   tailscale serve --bg --https=443 http://127.0.0.1:7724
   ```

   If the Mac says the command is not found, use
   `/Applications/Tailscale.app/Contents/MacOS/Tailscale` in place of `tailscale`. The first
   run may open a web page asking you to allow HTTPS.

5. In the voltras-mcp folder, run:

   ```
   node scripts/check-serve.mjs
   ```

   Go on only if it prints `OK`. Run it again whenever you change anything in Tailscale Serve.

## Pair a phone or iPad

6. On the Mac dashboard, open **Phones** in the menu. Choose **Phone** or **iPad**. If the page
   says remote access is off, it also says why.
7. Scan the QR code with the device's camera. It holds only the address, not the pairing code.
8. The page that opens shows how to add it to the Home Screen. In Safari, tap **Share**, then
   **Add to Home Screen**.
9. Close Safari and open Voltras from the Home Screen. It asks for the code. The Home Screen app
   and Safari are paired separately, so a code typed in Safari does not pair the app. If the app
   still shows the Home Screen steps, tap **Enter the code** under them.
10. Type the 8-character code shown on the Mac. It works once and lasts 5 minutes. The Mac page
    then shows a new one. Five wrong tries also end a code; press **New code** on the Mac.
11. Check that the new device appears under **Paired**. Revoke any you do not recognise.

A pairing lasts 90 days. After that, the device shows the pairing page. Pair it again.

## If you lose a device

1. On the Mac dashboard, open **Phones** and revoke the device. An open page stops updating
   within 5 seconds.
2. Remove the device on the **Machines** page of the Tailscale admin console.

## Turn it off

1. Run `tailscale serve --https=443 off`.
2. Remove `VMCP_REMOTE_HOST` from the settings and restart voltras-mcp.

Do both when you will not be using it for a while. If Serve stays on while voltras-mcp is off,
another program on the Mac could take port 7724 and receive what your phone sends.

## Never do these

- **Never run `tailscale funnel`.** It puts an address on the public internet.
- **Never point Serve at port 7723.**
- **Never use `--tcp` or `--tls-terminated-tcp` for the dashboard.** The server cannot tell
  such a connection from the Mac's own browser. Only the check in step 5 finds it.

## If the check does not print OK

It never changes your setup. Other Serve entries on the Mac are fine and are left alone.

| It says                           | What to do                                                                                                                          |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| goes to the dashboard's own port  | Run `tailscale serve status` to find the entry. Turn it off by repeating its options with `off`: `tailscale serve --tcp=<port> off` |
| goes to port 7724 without saying… | A TCP forward to the right port, which is still wrong. Turn it off the same way                                                     |
| has a target this script cannot…  | Turn off that TCP forward, or check by hand that it does not reach port 7723                                                        |
| Funnel is on                      | Run `tailscale funnel status` to find the port, then `tailscale funnel --https=<port> off`                                          |
| No HTTPS handler on port 443      | Do step 4 again                                                                                                                     |
| NOT CHECKED                       | The setup could not be read. Make sure Tailscale is running, then try again                                                         |

If you set `VMCP_DASHBOARD_PORT` or `VMCP_REMOTE_PORT` for voltras-mcp, set the same values
when you run the check, and use your remote port in step 4.

## If remote access is off

The **Phones** page says why in words. `server.health` gives the same reason as
`remoteAccess.reason`:

| Reason           | What to do                                                                         |
| ---------------- | ---------------------------------------------------------------------------------- |
| `not_configured` | Set `VMCP_REMOTE_HOST` and restart                                                 |
| `dashboard_off`  | The dashboard is not running. Remove `VMCP_DASHBOARD_PORT=off` if you set it       |
| `invalid_host`   | Use the bare name only, such as `mac.example.ts.net`                               |
| `invalid_port`   | Remove `VMCP_REMOTE_PORT`, or set it to a number from 1 to 65535                   |
| `port_in_use`    | Another program, often a second voltras-mcp, has the port. Close it and restart    |
| `bind_failed`    | The port could not be opened. Restart, and read the server log if it happens again |

[ct]: https://tailscale.com/docs/how-to/set-up-https-certificates#machine-names-in-the-public-ledger
