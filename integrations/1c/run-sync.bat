@echo off
chcp 65001 >nul
cd /d "%~dp0"
set MODE=%1
if "%MODE%"=="" set MODE=--once
echo [Zaurbek 1C Sync] Starting with mode: %MODE%
node 1c-sync-agent.mjs %MODE%
if "%MODE%"=="--check" pause
if "%MODE%"=="--dry-run" pause
