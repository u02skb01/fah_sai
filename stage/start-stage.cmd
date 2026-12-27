@echo off
rem Fah Sai stage starter for Windows: page server and browser only, no station bridge. NOT YET RUN ON WINDOWS.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 echo Node.js was not found. Install Node 20 and run this again. & pause & exit /b 1
start "Fah Sai stage server" /min node serve.mjs --port 4173
timeout /t 2 /nobreak >nul
start "" "http://127.0.0.1:4173/"
