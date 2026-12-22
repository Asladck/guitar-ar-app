#!/usr/bin/env bash
# Turns the Unity guitar recordings (Assets/Resources/GuitarSamples/*.wav, Iowa MIS nylon guitar)
# into small mono MP3s for the web version: web/public/samples/<name>.mp3, cut to 3 s with a fade.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
src="$here/../Assets/Resources/GuitarSamples"
out="$here/public/samples"
mkdir -p "$out"
names=()
for f in "$src"/*.wav; do
  n="$(basename "$f" .wav)"
  names+=("\"$n\"")
  ffmpeg -loglevel error -y -i "$f" -t 3 -af "afade=t=out:st=2.4:d=0.6" -ac 1 -ar 44100 -b:a 96k "$out/$n.mp3"
done
(IFS=,; echo "[${names[*]}]") > "$out/index.json"
echo "encoded ${#names[@]} samples into $out"
