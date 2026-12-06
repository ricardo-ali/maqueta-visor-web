@echo off
powershell.exe -NoLogo -NoProfile -File "%~dp0Abrir-PlantaMinima.ps1"
if errorlevel 1 pause
