@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (echo Node.js 22.16 or later is required. & pause & exit /b 1)
echo Open http://127.0.0.1:3107 in Edge. This is a browser sandbox, not the native companion.
node tools\preview.mjs
