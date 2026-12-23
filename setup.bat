@echo off
cd /d "%~dp0"
py -3 -m venv .venv || goto fail
.venv\Scripts\python -m pip install -r requirements.txt || goto fail
echo Setup complete.
pause
exit /b 0
:fail
echo Setup FAILED. See the message above.
pause
exit /b 1
