@echo off
title Yugi Duel Arena - Bots Stress Test (Sin Frontend)
cd /d "%~dp0"

echo ==================================================
echo   Iniciando Arena de Bots (Bot vs Bot - GOAT)
echo   Coloca tus .ydk en: decks\goat\ (u otro formato)
echo   Los errores se guardan en: data\logs\errors.log
echo ==================================================
echo.

node "packages\server\dist\scripts\runBotArena.js" --format=goat --duels=30

echo.
pause
