# Linux installation

x64. Tested on Arch-based distributions under Wayland (KDE Plasma) and X11.

## AppImage

1. Download `Sakuga-<version>-x86_64.AppImage` from the
   [latest release](https://github.com/WyrdWonton/Sakuga/releases/latest).
2. Make it executable and run it:

   ```bash
   chmod +x Sakuga-*-x86_64.AppImage
   ./Sakuga-*-x86_64.AppImage
   ```

AppImages need FUSE. If the AppImage does not start, install your distribution's FUSE 2
package (`fuse2` on Arch, `libfuse2` on Debian/Ubuntu), or run it with
`--appimage-extract-and-run`.

Keep the AppImage in a directory you can write to (for example `~/Applications`): updates
replace the file in place.

## First launch

Sakuga ships without sources. On first launch it lists the official extensions (sites to
watch and read from); select them and choose **Install selected**. They can be added,
updated or removed later under **Sources**. See [Extensions](extensions.md).

## Updates

Sakuga checks GitHub Releases shortly after it starts and every six hours.
**Settings → General → Updates** downloads the new AppImage, replaces the current one and
restarts. Updating is only available in the AppImage; a copy run from source reports that
in the same place.

## From source

See [Building](building.md). A source checkout runs with `npm start`.

## Data

| Path | Contents |
| --- | --- |
| `~/.config/Sakuga` | Library database, settings, logs, caches |
| Download folders | Chosen on the Downloads page |

Delete `~/.config/Sakuga` to reset Sakuga.

## Firewall

Remote access (other devices) listens on TCP 47800 by default. Allow it from your local network only, for
example:

```bash
sudo ufw allow from 192.168.0.0/16 to any port 47800 proto tcp
```

```bash
sudo firewall-cmd --permanent --add-rich-rule='family=ipv4 source address=192.168.0.0/16 port=47800 protocol=tcp accept'
sudo firewall-cmd --reload
```

Adjust the address range to your network. See [Other devices](devices.md).
