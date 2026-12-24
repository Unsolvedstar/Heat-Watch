@echo off
title Install Heat Watch
pushd "%~dp0"
if exist program\server.js cd program
if not exist scripts\install.js (
  echo.
  echo   This file needs the others that came with it.
  echo   Did you open it inside a zip file? Then close this window, right-click the zip file,
  echo   choose "Extract All", and open it again in the new folder.
  echo.
  pause
  exit /b 2
)
rem Node.js may also lie next to the program, where nothing can be installed.
if exist node.exe set "PATH=%CD%;%PATH%"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Heat Watch needs Node.js, a free program that is not on this computer yet.
  echo   Install the version marked LTS from https://nodejs.org and open this file again.
  echo.
  pause
  exit /b 2
)
node scripts\install.js %*
exit /b %errorlevel%
