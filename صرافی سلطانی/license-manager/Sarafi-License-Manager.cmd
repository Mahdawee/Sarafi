@echo off
rem مدیر لایسنس صرافی سلطانی — نسخهٔ گرافیکی بومی ویندوز (بدون نصب هیچ چیز)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0Sarafi-License-Manager.ps1"
if errorlevel 1 pause
