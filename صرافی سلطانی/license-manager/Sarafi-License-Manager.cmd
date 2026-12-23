@echo off
rem Sarafi License Manager - native Windows GUI, no installation needed
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0Sarafi-License-Manager.ps1"
if errorlevel 1 pause
