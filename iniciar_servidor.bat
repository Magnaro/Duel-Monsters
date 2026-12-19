@echo off
title Yugi Duel Arena - Servidor
cd /d "%~dp0"

echo ==========================================
echo   Iniciando Yugi Duel Arena (Servidor)
echo   Local:    http://localhost:3001
echo   Red/Web:  http://TU_IP:3001 (Puerto 3001)
echo ==========================================
echo.

:run_server
call npm.cmd start

if "%ERRORLEVEL%"=="75" (
  echo.
  echo [HotRestart] Aplicando cambios pendientes, reiniciando servidor...
  timeout /t 1 /nobreak >nul
  goto run_server
)

if errorlevel 1 (
  echo.
  echo [ERROR] El servidor se detuvo con errores.
  pause
)
