@echo off
rem Local backend for working on server code. NOT for just looking at screens:
rem use web\run-dev-remote.cmd for that (it points /api at the mini PC).
rem No Kiwoom realtime socket here - the access token is shared, so a local
rem socket does not split the quota, it TAKES it from the mini PC.
set "PATH=C:\Program Files\nodejs;%PATH%"
set "VNTG_NO_REALTIME=1"
cd /d "%~dp0"
call npm run dev
