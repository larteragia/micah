# Install Micah

Linux x86_64 (deb, rpm or AppImage, picked automatically):

```sh
curl -fsSL https://raw.githubusercontent.com/larteragia/micah/main/scripts/install.sh | sh -s --
```

Windows x64 (per user, no admin):

```powershell
curl.exe -fsSL https://raw.githubusercontent.com/larteragia/micah/main/scripts/install.ps1 -o "$env:TEMP\micah-install.ps1"; powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\micah-install.ps1"
```

Add `--dry-run` (Linux) or `-DryRun` (Windows) to see what would be installed without changing anything.
Installers are not code-signed: Windows SmartScreen may ask for "More info" > "Run anyway".
The in-app updater verifies every update with the project's minisign key.
