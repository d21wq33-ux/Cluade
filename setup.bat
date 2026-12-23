@echo off
cd /d "%~dp0"
set PYVER=
for %%v in (3.11 3.12 3.13 3.14) do (
  py -%%v -c "import sys" >nul 2>&1 && set PYVER=%%v
)
if not defined PYVER (
  echo Python 3.14 is required. Python 3.15 is not supported yet.
  goto fail
)
echo Using Python %PYVER%
py -%PYVER% -m venv --clear .venv || goto fail
.venv\Scripts\python -m pip install -r requirements.txt || goto fail
echo Setup complete.
pause
exit /b 0
:fail
echo Setup FAILED. See the message above.
pause
exit /b 1
