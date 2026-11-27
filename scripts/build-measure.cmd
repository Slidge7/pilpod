@echo off
rem Release build of PilPod with Space's dev tools on (test cards, frame meter, "?" panel
rem switches) and React's profiling build, to measure the P3 targets without React's
rem development build. Not for shipping. Double-click from Explorer.
rem Output: src-tauri\target\release\pilpod.exe (no installer). Log: scripts\.measure\build-measure.log
rem Run the result with the dev build and the installed PilPod closed: they share the app id,
rem so only one of them runs at a time.
cd /d "%~dp0.."
if not exist "scripts\.measure" mkdir "scripts\.measure"
set VITE_SPACE_DEV_TOOLS=1
echo Building the measurement build (a few minutes). Log: scripts\.measure\build-measure.log
call npm run tauri build -- --no-bundle > "scripts\.measure\build-measure.log" 2>&1
if errorlevel 1 (echo Build failed: see scripts\.measure\build-measure.log) else (echo Done: src-tauri\target\release\pilpod.exe)
pause
