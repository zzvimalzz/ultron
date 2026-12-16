@echo off
cd /d "%~dp0"
if not exist node_modules call npm install
rem The installed app and this copy share one instance lock, so close whichever is open. Hub servers that agents run are left alone.
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='Ultron.exe' or Name='electron.exe'\" | Where-Object { ($_.Name -eq 'Ultron.exe' -or $_.ExecutablePath -like ((Get-Location).Path + '\node_modules\*')) -and $_.CommandLine -notmatch '--type=|\.js' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -PassThru } | Wait-Process"
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
