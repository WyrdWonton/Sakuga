# Windows installation

Windows 10 or 11, x64.

## Install

1. Download `Sakuga-Setup-<version>.exe` from the
   [latest release](https://github.com/WyrdWonton/Sakuga/releases/latest).
2. Run it. The installer is per-user: it installs to
   `%LOCALAPPDATA%\Programs\Sakuga` without administrator rights and adds Start menu and
   desktop shortcuts.

The installer is not code-signed. SmartScreen shows "Windows protected your PC" on first
run; choose **More info → Run anyway**.

If Windows Defender Firewall prompts when Sakuga starts, allow **Private networks**. This is
only required for [other devices](devices.md).

## First launch

Sakuga ships without sources. On first launch it lists the official extensions (sites to
watch and read from); select them and choose **Install selected**. They can be added,
updated or removed later under **Sources**. See [Extensions](extensions.md).

## Updates

Sakuga checks GitHub Releases shortly after it starts and every six hours. When a new
version is available it shows a notice; **Settings → General → Updates** downloads it and
restarts into the new version. Library, settings and downloads are kept.

## Data

| Path | Contents |
| --- | --- |
| `%APPDATA%\Sakuga` | Library database, settings, logs, caches |
| Download folders | Chosen on the Downloads page; nothing is written there otherwise |

Uninstalling (Settings → Apps) removes the program and keeps `%APPDATA%\Sakuga`. Delete
that folder as well for a full removal.

## Start-up problems

If Sakuga fails to start it shows a message and writes
`%APPDATA%\Sakuga\logs\startup-error.log`. Include that file when reporting the problem.

Building the Windows packages from source is covered in [Building](building.md).
