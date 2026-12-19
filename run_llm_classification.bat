@echo off
title MEMO LLM classification
cd /d "%~dp0"
echo Labels the meme images with three local models. Keep the laptop plugged in and the lid open.
echo Close this window to stop. Double-click again to continue where it stopped.
echo.
py -I classify_llm.py run-all
echo.
pause
