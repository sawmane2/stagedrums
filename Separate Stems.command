#!/bin/bash
# StageDrums: re-separate the songs listed in local/separate-queue.txt with the stronger models, on this Mac's GPU.
# Double-click to run. The first run sets up its own Python (a few minutes, about 2 GB); later runs start at once.
cd "$(dirname "$0")" || exit 1
mkdir -p local
LOG=local/separate.log
echo "--- $(date) starting" >> "$LOG"
export PATH="$HOME/.local/bin:$PATH"
if ! command -v uv >/dev/null 2>&1; then
  echo "Setting up (one time): installing uv, a small Python manager..." | tee -a "$LOG"
  curl -LsSf https://astral.sh/uv/install.sh | sh >> "$LOG" 2>&1 || { echo "Could not install uv — see $LOG"; read -n1; exit 1; }
  export PATH="$HOME/.local/bin:$PATH"
fi
export ENV="$HOME/.stagedrums-sep"
if [ ! -x "$ENV/bin/python" ]; then
  echo "Setting up (one time): Python 3.11 and the separation models' libraries..." | tee -a "$LOG"
  uv venv --python 3.11 "$ENV" >> "$LOG" 2>&1 || { echo "Setup failed — see $LOG"; read -n1; exit 1; }
fi
if ! "$ENV/bin/python" -c "import audio_separator, torch" >/dev/null 2>&1; then
  uv pip install --python "$ENV/bin/python" torch "audio-separator[cpu]" soundfile numpy >> "$LOG" 2>&1 \
    || { echo "Installing the libraries failed — see $LOG"; read -n1; exit 1; }
fi
# ffmpeg: use the Mac's own if it has one, otherwise a private static copy inside the environment
if ! command -v ffmpeg >/dev/null 2>&1 && [ ! -x "$ENV/bin/ffmpeg" ]; then
  echo "Setting up (one time): ffmpeg..." | tee -a "$LOG"
  uv pip install --python "$ENV/bin/python" static-ffmpeg >> "$LOG" 2>&1
  "$ENV/bin/python" - >> "$LOG" 2>&1 <<'PY'
import os
from static_ffmpeg import run
ff, fp = run.get_or_fetch_platform_executables_else_raise()
b = os.path.join(os.environ['ENV'], 'bin')
for src, name in ((ff, 'ffmpeg'), (fp, 'ffprobe')):
    dst = os.path.join(b, name)
    if not os.path.exists(dst): os.symlink(src, dst)
print('ffmpeg ready:', ff)
PY
fi
export PATH="$ENV/bin:$PATH"
caffeinate -i "$ENV/bin/python" tools/mac/separate_v2.py
echo "Finished. You can close this window."
