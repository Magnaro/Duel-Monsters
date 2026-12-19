@echo off
title Abrir Puerto 3001 en Firewall de Windows
echo ======================================================
echo   Abriendo puerto TCP 3001 en Firewall de Windows...
echo   (Si te pide permisos de Administrador, acepta)
echo ======================================================
echo.

netsh advfirewall firewall delete rule name="Yugi Duel Arena (TCP 3001)" >nul 2>&1
netsh advfirewall firewall add rule name="Yugi Duel Arena (TCP 3001)" dir=in action=allow protocol=TCP localport=3001

if errorlevel 1 (
  echo [ERROR] Ejecuta este archivo haciendo clic derecho -> "Ejecutar como administrador".
) else (
  echo [OK] Puerto 3001 abierto correctamente en el Firewall de Windows.
  echo.
  echo Tu IP local para configurar Port Forwarding en el router es:
  powershell -NoProfile -Command "Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.InterfaceAlias -notmatch 'Loopback' -and $_.IPAddress -notlike '169.254.*' } | Select-Object InterfaceAlias, IPAddress | Format-Table -AutoSize"
)
pause
