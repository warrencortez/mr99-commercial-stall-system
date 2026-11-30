# MR99 Windows desktop application

MR99 Commercial Stall Management System 1.0.0 is a Windows x64 Electron application. The installer is `dist/MR99-Commercial-Stall-Setup-1.0.0.exe`. It installs for the current user, offers a destination folder, creates Desktop and Start Menu shortcuts, and appears in Windows Installed Apps for removal. The installer is unsigned, so SmartScreen or your organization’s Windows policy may block it.

The application compiles the shared `webapp` at build time and serves it from the packaged `mr99://app` origin. Administrator requests use the same Render API at `https://stall-leasing-server.onrender.com/api/v1`. The Electron main process accepts only API and upload paths and forwards them over HTTPS. The production database remains behind Render. This setup requires internet access during use. It requires no local backend, Node.js runtime, browser, or Cloudflare tunnel after installation.

## Install and use

1. Open the installer on your Windows 10 or 11 x64 computer and follow the wizard. Close any running MR99 window before upgrading or uninstalling.
2. Open **MR99 Commercial Stall Management System** from the Desktop or Start Menu. If the connection screen reports that Render is unavailable, select **Retry connection**.
3. Sign in with an existing MR99 administrator account. For reports, select **File → Print current page** or **File → Save current page as PDF**. The app also supports the existing document links and download prompts. **Help → About MR99** shows the installed version.
4. Use **Settings → Apps → Installed apps** in Windows to uninstall.

## Administrator sign-in

Use your administrator email and password. Google sign-in is available in the React Native tenant app.

The shared administrator frontend provides authenticated password changes in **Account Settings**. Email OTP password recovery in the tenant app applies to tenant accounts.

## Develop and rebuild

From the repository root on Windows with Node.js 22.12 or newer:

```powershell
Set-Location .\webapp
npm.cmd ci
Set-Location ..\desktopapp
npm.cmd ci
$env:ELECTRON_MIRROR='https://registry.npmmirror.com/-/binary/electron/'
npm.cmd exec -- install-electron
$env:ELECTRON_RUN_AS_NODE=$null
npm.cmd run dev
```

The build accepts `VITE_SUPABASE_URL` for trusted document links and falls back to `SUPABASE_URL` from `server/.env`. The frontend build disables Vite environment files. The production Render URL is defined in `settings.js`.

After changing the shared web frontend, close the running desktop app and rebuild from `desktopapp`:

```powershell
$env:ELECTRON_BUILDER_BINARIES_MIRROR='https://registry.npmmirror.com/-/binary/electron-builder-binaries/'
$env:CSC_IDENTITY_AUTO_DISCOVERY='false'
npm.cmd run build:win
```

`npm.cmd run package:win` builds an unpacked copy in `dist/win-unpacked`. `npm.cmd run build:frontend` compiles the renderer alone, and `node --test --test-isolation=none test/*.test.js` runs the desktop security tests.
