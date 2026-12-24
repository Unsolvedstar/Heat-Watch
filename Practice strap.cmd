@echo off
title Practice strap
pushd "%~dp0"
if exist program\server.js cd program
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\strap.ps1 %*
if errorlevel 1 pause
