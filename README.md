# Guitar AR

A mobile augmented-reality app that hangs a guitar on a person in front of the camera, or puts it
on a real surface around you, and lets you play it by strumming in the air in front of the camera.
Built with Unity 6 (6000.6), Universal Render Pipeline and AR Foundation (ARKit on iOS; the project
also has ARCore for Android, but body tracking and hand tracking are iOS only).

## Web version

`web/` is a browser version of the same guitar (camera, selfie and a no-camera demo), built with
three.js and MediaPipe, deployed on Vercel. It can be opened on any phone or computer and tested
headless. See [web/README.md](web/README.md).

## What's here

| Path | What it is |
| --- | --- |
| `Packages/manifest.json` | Unity packages: AR Foundation, ARCore, ARKit, URP, Input System, uGUI |
| `ProjectSettings/ProjectVersion.txt` | Editor version (Unity 6000.0 LTS) |
| `Assets/Scripts/ProceduralGuitar.cs` | Builds a simple guitar from primitives (placeholder until a real model is imported) |
| `Assets/Scripts/GuitarPlacer.cs` | Tap a detected plane to place the guitar; tap again to move it |
| `Assets/Scripts/GuitarWearer.cs` | Shared logic for wearing the guitar on a torso: pose, smoothing, pop-in animation |
| `Assets/Scripts/GuitarBodyAttacher.cs` | Back camera: hangs the guitar on a person found by ARKit body tracking |
| `Assets/Scripts/GuitarSelfieAttacher.cs` | Front camera: hangs the guitar on you, estimated from your face |
| `Assets/Scripts/GuitarStrings.cs` | A guitar's playable strings: screen position, two voices per string, wobble when plucked |
| `Assets/Scripts/GuitarVoiceFade.cs` | Fades a string's ringing note out when the string is played again, instead of a click |
| `Assets/Scripts/GuitarStrummer.cs` | The chords and how a stroke is played on the strings; also touch: swipe to strum, tap to pluck |
| `Assets/Scripts/GuitarHandPlayer.cs` | Hands in front of the camera become strikes and chords (`Plugins/iOS/GuitarHandTracking.mm`: Apple Vision) |
| `Assets/Scripts/GuitarMusic.cs` | Turns strikes into music on the audio clock: Easy, Assisted and Free modes, metronome |
| `Assets/Scripts/GuitarChordReader.cs` | The chord hand picks the chord: finger gestures, or fingers on the neck |
| `Assets/Scripts/Logic/` | Plain C# logic, checked without Unity by `Tools/logic-tests/run.sh`: strike detector, rhythm engine and patterns, gestures, hand roles, calibration |
| `Assets/Scripts/GuitarDiagnosticsRecorder.cs` | For developers: records hand joints and events to a CSV file (Settings → Диагностика) |
| `Assets/Scripts/GuitarSamples.cs` | Plays recordings of a real guitar, one per string and fret, from `Assets/Resources/GuitarSamples` |
| `Assets/Scripts/GuitarSynth.cs` | Synthesizes plucked-string notes (Karplus-Strong) for notes without a recording |
| `Tools/make-guitar-samples.py` | Downloads the guitar recordings and cuts them into the notes in `Assets/Resources/GuitarSamples` |
| `Assets/Plugins/iOS/GuitarAudioSession.mm` | Lets the guitar sound even when the iPhone is in silent mode |
| `Assets/Scripts/GuitarModeSwitcher.cs` | Switches between *on a person*, *selfie* and *on a surface* |
| `Assets/Scripts/GuitarHud.cs` | The on-screen interface: chord, hand status, strumming pattern, settings, chord and mode buttons |
| `Assets/Scripts/GuitarUI.cs` | The interface's look: rounded see-through panels, accent colour, sizes in points, safe area |
| `Assets/Editor/GuitarARProjectSetup.cs` | **Guitar AR → Set Up Project** menu: URP + AR background, player settings, AR scene |
| `.claude/skills/` | Unity's agent skills (`npx skills add Unity-Technologies/skills`) |

The project was hand-authored, so Unity generates the rest of `ProjectSettings/`, the `.meta`
files and `Library/` the first time it opens.

## First-time setup

1. Install **Unity Hub** and the editor in `ProjectSettings/ProjectVersion.txt` (6000.6.7f1) with the
   **Android Build Support** (incl. OpenJDK + SDK/NDK) and/or **iOS Build Support** modules.
2. In Unity Hub: **Add → Add project from disk** and pick this folder. If Hub asks about the
   editor version, pick your installed 6000.0.x.
3. Wait for packages to import. If the Package Manager offers newer AR Foundation / ARCore /
   ARKit 6.0.x patch versions, accept them.
4. Run **Guitar AR → Set Up Project** from the top menu. This creates and assigns the URP asset
   with the AR Background renderer feature, sets Android/iOS player settings and creates
   `Assets/Scenes/GuitarAR.unity`.
5. **Edit → Project Settings → XR Plug-in Management**: tick **ARCore** on the Android tab and
   **ARKit** on the iOS tab.
6. Commit the generated files (`Assets/**/*.meta`, `ProjectSettings/*`, `Assets/Settings`,
   `Assets/Scenes`, ...). `Library/` and `Temp/` are git-ignored.

## Run on a phone

- **Android:** File → Build Profiles → Android → Switch Platform, plug in a phone with
  developer mode on and ARCore support, then **Build And Run**.
- **iOS from the command line:** close Unity, connect the iPhone and run
  `Tools/build-ios.sh <device-udid> <apple-team-id>`. It exports the Xcode project, builds it and installs the app.
  `Tools/run-ios.sh` starts the installed app on the connected iPhone and shows its log in the terminal.
- **iOS:** switch to iOS, **Build**, open the generated Xcode project on a Mac, set your signing
  team and run on an ARKit-capable iPhone.

The app starts in **on a person** mode: point the camera at someone so their whole body is in
frame, and the guitar appears on their torso. Body tracking needs an iPhone with an A12 chip or
newer; it isn't available on Android.

**Selfie** mode uses the front camera: look into it and the guitar appears below your face. ARKit
can't track bodies with the front camera, so the torso is estimated from the face (needs Face
Tracking ticked under XR Plug-in Management → Apple ARKit).

In **on a surface** mode, move the phone slowly over a
floor or table until the translucent plane appears, then tap it.

ARKit can't track bodies, track faces and detect planes in the same session, so only one mode runs at a time.

**Playing:** raise your hands in front of the camera next to the guitar. The **right hand strums**
(the left one for left-handed players, Settings → Левша): swing the palm across the strings, down or
up. The **left hand picks the chord** with fingers held up: 1 = Am, 2 = C, 3 = G, 4 = F (the thumb
doesn't count; hold it for a moment). Em, D and E, and every chord in *Кнопки* mode, are on the
buttons at the bottom; in *Гриф* mode you put your fingertips on the neck where the chord's fingering
goes. The card under the top row picks how strikes become music:

- **Лёгкий (авто)**, the default: one swing starts the pattern, which then plays by itself at the
  tempo set in the settings; change chords with the left hand as it plays. Stop with ■, a fist held
  for a moment, or by taking the hand away.
- **С помощью**: you strum yourself, at your own pace, through the pattern's strokes in order: a swing the right way plays the next one at once; a wrong-way swing, or the hand coming back over a rest, is ignored. Touching the strings on the screen plays nothing in this mode.
- **Свободный**: every swing is one stroke, at once.

The settings (top right) hold the tempo, the pattern (Простой, Поп, Шестёрка, Восьмёрка), the
metronome, what strikes (palm or index fingertip), how the chord is picked, left-handed mode,
swapping the hands, a short calibration of the swing, and the diagnostics. You can also swipe across
the strings on screen to strum, or tap one to pluck it.

The notes are recordings of a real classical guitar, one for each string and fret, played gently and
hard, each starting right at the pluck and made equally loud; `python3 Tools/make-guitar-samples.py`
makes them again. A guitar model you import is playable if its strings are children named `String1`
(low E) to `String6` and it has a `GuitarStrings` component.

**Diagnostics recordings** (Settings → Диагностика → Запись жестов в файл) are saved in the app's
Documents/GuitarDiagnostics, which the Files app shows under *On My iPhone → Guitar AR*.

## Credits

Guitar recordings: the Musical Instrument Samples of the University of Iowa Electronic Music
Studios (Raimundo 118 classical guitar, played by Brian Penkrot),
<https://theremin.music.uiowa.edu/MISguitar.html>, which "may be downloaded and used for any
projects, without restrictions".

## Next steps

- Replace the procedural guitar with a real 3D model (assign it to *Guitar Prefab* on
  `XR Origin → GuitarPlacer`).
- Pinch to scale / twist to rotate.
