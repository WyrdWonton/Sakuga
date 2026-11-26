# Other devices

A phone, tablet or another computer uses this computer's Sakuga through its browser: same
library, settings, sources and downloads. Browsing, search and playback run on the computer
running Sakuga, which must be on. Nothing is installed on the other device.

On a phone, the page can be added to the home screen as an installable web app; episodes and
chapters saved there then play without the computer. Another computer simply opens the
address in its browser (or another copy of Sakuga can be used on its own instead).

## Connection modes

**Settings → Remote access → Allow other devices to use Sakuga**, then choose
**Where devices can connect from**:

| Mode | Reachable from | Use |
| --- | --- | --- |
| This computer only | Loopback | Behind `tailscale serve` (HTTPS) |
| Tailscale only | Your tailnet | Away from home, plain HTTP on port 47800 |
| Home network and Tailscale | LAN and tailnet | At home on Wi-Fi |

The server listens on port 47800 (configurable). On a LAN, allow the port in the computer's
firewall for your local network only (see [Linux](install-linux.md#firewall); Windows prompts
on first start).

## Pairing

1. **Settings → Remote access → Pair a new device.**
2. On the other device, open the address listed under **Addresses** in a browser (use the IP
   address, not a `.local` name) and enter the six-digit code. A phone can scan the QR code
   instead.
3. Name the device.

Codes expire after five minutes. Five wrong codes block that address for five minutes.
Paired devices are listed in the same section and can be revoked individually.

## Tailscale

Tailscale connects the phone and the computer over an encrypted tunnel without opening a
port to the internet.

1. Install Tailscale on the computer and sign in:

   ```bash
   sudo systemctl enable --now tailscaled
   sudo tailscale up
   ```

   Other platforms: <https://tailscale.com/download>.
2. Install the Tailscale app on the phone and sign in to the same tailnet.
3. In Sakuga choose **Tailscale only**. **Addresses** shows `http://100.x.y.z:47800`.

### HTTPS (required for offline use)

Offline downloads and the installable app need a secure origin. Enable **HTTPS
Certificates** in the Tailscale admin console, then:

```bash
sudo tailscale serve --bg 47800
```

Set Sakuga to **This computer only** and open `https://<computer>.<tailnet>.ts.net` on the
phone, without a port. **Check connection** in Remote access verifies each step from the
computer.

Do not enable Tailscale Funnel for Sakuga; it exposes the computer to the internet.

## Installing the web app

- **iOS (Safari):** Share → Add to Home Screen.
- **Android (Chrome):** menu → Install app.

Open Sakuga from the home screen icon afterwards. The installed app has its own storage,
separate from the browser tab.

## Offline downloads

Over HTTPS, the phone's **Downloads** page shows **On this phone**:

- **Save to phone** copies an episode or chapter the computer has downloaded into the
  phone's private storage. **Download to this phone** in the download menu downloads on
  the computer and copies it to the phone when it is ready.
- Saving runs only while the app is open; mobile browsers suspend it in the background.
- **Keep on this phone** in the download menu keeps the next 1-5 unwatched episodes of a
  title on the phone and removes watched copies after a set time (soon after watching, 1 day or
  7 days). Episodes the computer does not have yet are downloaded there first.
- **Keep my downloads** asks the browser to make the storage persistent. iOS may still clear
  website storage under severe storage pressure.

When the computer cannot be reached, Library, Downloads, the player and the reader work from
what is stored on the phone. Playback progress made offline is sent to the computer when it
is reachable again; a newer record on the computer takes precedence and watched episodes
stay watched.

## Remote control

While an episode plays on the computer, the phone shows **Playing on computer** above the
tab bar, with play/pause. Tapping it opens the remote: position, ±10 seconds, previous and
next episode, Skip opening, volume, fullscreen and Stop.

With **Play on computer** switched on in a title's **Where to watch** section (or above a
source's episode list), choosing an episode on the phone opens it on the computer.

The computer setting **Allow devices to control playback** (Settings → Remote access) turns
both off.

## Limits

- Installing extensions, changing download folders, updating the app and writing to AniList
  are only available on the computer.
- Website players (embeds) run on the phone and show the site's ads. A content blocker
  helps (wBlock on iOS, Firefox with uBlock Origin on Android). If an embed stays black,
  **Try without sandbox** appears after about eight seconds.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| The address does not open | Same network; guest Wi-Fi and AP isolation block devices; firewall rule; connection mode includes the network |
| Asked to pair again | The device was revoked or the browser's site data was cleared |
| Offline features missing | The page is not on the HTTPS address, or not opened from the home screen icon |
| Tailscale page does not load | **Check connection** in Remote access names the failing step |
