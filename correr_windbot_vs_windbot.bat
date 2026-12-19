@echo off
title Yugi Duel Arena - WindBot vs WindBot (Analisis IA)
cd /d "%~dp0"

echo ==================================================
echo   Iniciando WindBot vs WindBot (GOAT)
echo   Logs para analisis IA en: data\logs\windbot-matches\
echo ==================================================
echo.

node "packages\server\dist\scripts\runBotArena.js" --format=goat --duels=5 --engine=windbot --llm-log

echo.
pause
