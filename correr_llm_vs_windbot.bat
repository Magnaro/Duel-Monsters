@echo off
title Yugi Duel Arena - LLM (LM Studio) vs WindBot
cd /d "%~dp0"

echo ==================================================
echo   Iniciando LLM (LM Studio) vs WindBot (GOAT)
echo   Asegurate de tener LM Studio abierto en localhost:1234
echo   con el modelo google/gemma-4-e2b cargado.
echo   Logs en: data\logs\windbot-matches\ y data\logs\windbot.log
echo ==================================================
echo.

node "packages\server\dist\scripts\runBotArena.js" --format=goat --duels=3 --engine=llm-vs-windbot --llm-log

echo.
pause
