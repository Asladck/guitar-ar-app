using System;
using System.Collections.Generic;

namespace GuitarAR
{
    /// <summary>How strikes become music.</summary>
    public enum PlayMode
    {
        /// <summary>Automatic strumming: a swing starts a ready pattern that keeps its own tempo.</summary>
        Easy,
        /// <summary>
        /// Your own strumming, guided by the pattern, at your own pace: a swing plays the
        /// pattern's next stroke (a muted one too) at once when it goes that way; a wrong-way
        /// swing, or the hand coming back over a rest, plays nothing.
        /// </summary>
        Assisted,
        /// <summary>Your own strumming, played at once, as it is.</summary>
        Free,
    }

    public enum StrumKind { Down, Up, Mute }

    /// <summary>One stroke of a pattern: its slot in the bar, which way, how hard (0..1).</summary>
    public struct PatternHit
    {
        public int Position;
        public StrumKind Kind;
        public float Strength;

        public PatternHit(int position, StrumKind kind, float strength)
        {
            Position = position;
            Kind = kind;
            Strength = strength;
        }
    }

    /// <summary>A strumming pattern as data: one bar of slots, and the strokes on them.</summary>
    public class StrumPattern
    {
        public string Name;
        public int SlotsPerBeat;
        public int Length;
        public PatternHit[] Hits;

        public StrumPattern(string name, int slotsPerBeat, int length, params PatternHit[] hits)
        {
            Name = name;
            SlotsPerBeat = slotsPerBeat;
            Length = length;
            Hits = hits;
        }

        /// <summary>
        /// The patterns, all in 4/4. Простой and Поп are the beginner ones (eighths, counted
        /// 1 и 2 и 3 и 4 и); Шестёрка and Восьмёрка are the ones the app had before. Восьмёрка
        /// runs 12 eighths (1 и … 6 и), so its metronome accent falls only on its start.
        /// </summary>
        public static readonly StrumPattern[] All =
        {
            // Down on every beat.
            new StrumPattern("Простой", 2, 8,
                new PatternHit(0, StrumKind.Down, 1f), new PatternHit(2, StrumKind.Down, 0.8f),
                new PatternHit(4, StrumKind.Down, 0.9f), new PatternHit(6, StrumKind.Down, 0.8f)),
            // ↓ _ ↓ ↑ _ ↑ ↓ ↑ on 1 и 2 и 3 и 4 и.
            new StrumPattern("Поп", 2, 8,
                new PatternHit(0, StrumKind.Down, 1f), new PatternHit(2, StrumKind.Down, 0.85f),
                new PatternHit(3, StrumKind.Up, 0.65f), new PatternHit(5, StrumKind.Up, 0.65f),
                new PatternHit(6, StrumKind.Down, 0.85f), new PatternHit(7, StrumKind.Up, 0.65f)),
            // ↓ _ ✕ ↑ _ ↑ ✕ ↑ (✕ = palm-muted down).
            new StrumPattern("Шестёрка", 2, 8,
                new PatternHit(0, StrumKind.Down, 1f), new PatternHit(2, StrumKind.Mute, 0.85f),
                new PatternHit(3, StrumKind.Up, 0.65f), new PatternHit(5, StrumKind.Up, 0.65f),
                new PatternHit(6, StrumKind.Mute, 0.85f), new PatternHit(7, StrumKind.Up, 0.65f)),
            // From the scheme Aibar sent (2026-12-23), one equal step each, read as eighths:
            // вниз-пауза-вниз-пауза-вверх-вверх-пауза-вверх-вниз-пауза-вниз-вверх,
            // ↓ _ ↓ _ ↑ ↑ | _ ↑ ↓ _ ↓ ↑ counted 1 и 2 и 3 и | 4 и 5 и 6 и (12 eighths, two rows on screen).
            new StrumPattern("Восьмёрка", 2, 12,
                new PatternHit(0, StrumKind.Down, 1f), new PatternHit(2, StrumKind.Down, 0.85f),
                new PatternHit(4, StrumKind.Up, 0.7f), new PatternHit(5, StrumKind.Up, 0.65f),
                new PatternHit(7, StrumKind.Up, 0.65f), new PatternHit(8, StrumKind.Down, 0.85f),
                new PatternHit(10, StrumKind.Down, 0.85f), new PatternHit(11, StrumKind.Up, 0.65f)),
        };
    }

    /// <summary>A stroke or metronome click to play at a time on the audio clock.</summary>
    public struct ScheduledSound
    {
        public double Time;
        public bool IsClick;
        public bool Accent;      // A click on a bar's first beat.
        public StrumKind Kind;
        public float Strength;
    }

    /// <summary>
    /// The musical side, on the audio clock (AudioSettings.dspTime), never on camera frames:
    /// strikes and chords come in as events and sounds go out with the time they must play.
    /// Easy keeps its own tempo from a grid of slots, so a slow camera or a hitch can't change
    /// it: a slot that has already gone by is skipped, never played late. Assisted and Free
    /// play the player's own strikes. Sounds are handed out a short look-ahead before they're
    /// due, so a chord picked meanwhile is heard on the next stroke.
    /// </summary>
    public class GuitarRhythmEngine
    {
        public const int BeatsPerBar = 4;
        public const float MinBpm = 60f;
        public const float MaxBpm = 160f;

        public float Lookahead = 0.1f;      // Seconds ahead sounds are handed out...
        public float MaxLookahead = 0.3f;   // ...or 1.5 frames, up to this, when frames come slowly.
        public float StartLead = 0.02f;     // Easy's first stroke comes this soon after the swing that starts it.
        public float AssistRestart = 2f;    // Assisted: after this long without a stroke, the next one starts the bar over.
        public float AssistEarly = 1f;      // Assisted: a swing this many slots (at the player's pace) before the next stroke's is a return swing.

        float m_Bpm = 90f;
        PlayMode m_Mode = PlayMode.Easy;
        StrumPattern m_Pattern = StrumPattern.All[0];
        bool m_ClockRunning;
        long m_NextSlot;
        double m_NextTime;
        double m_LastUpdate = double.NaN;
        double m_LastAssistTime = double.NegativeInfinity;
        long m_LastAssistSlot = long.MinValue;
        int m_AssistNext;                   // Assisted: the pattern's stroke (index in Hits) to play next.
        double m_AssistSlotSeconds;         // Assisted: the player's own pace, seconds per slot.

        public bool Metronome;

        public float Bpm
        {
            get => m_Bpm;
            set => m_Bpm = Math.Max(MinBpm, Math.Min(MaxBpm, value));
        }

        public PlayMode Mode
        {
            get => m_Mode;
            set
            {
                if (value == m_Mode)
                    return;
                m_Mode = value;
                IsPlaying = false;
                m_ClockRunning = false;
                m_LastAssistTime = double.NegativeInfinity;
            }
        }

        public StrumPattern Pattern
        {
            get => m_Pattern;
            set
            {
                if (value == null || value == m_Pattern)
                    return;
                m_Pattern = value;
                m_LastAssistTime = double.NegativeInfinity;  // Assisted starts the new pattern's bar with the next swing.
                // Easy, while playing: the new pattern starts from its own first slot on the next
                // slot, instead of somewhere in its bar (its slots can even be triplets now).
                if (m_ClockRunning)
                    m_NextSlot = 0;
            }
        }

        /// <summary>Easy only: whether the pattern is playing.</summary>
        public bool IsPlaying { get; private set; }

        /// <summary>Slots between accented clicks: a 4/4 bar, or the whole pattern when it isn't whole bars.</summary>
        int BarSlots => m_Pattern.Length % (SlotsPerBeat * BeatsPerBar) == 0 ? SlotsPerBeat * BeatsPerBar : m_Pattern.Length;

        /// <summary>The grid's slots are the pattern's (eighths).</summary>
        int SlotsPerBeat => m_Pattern.SlotsPerBeat;

        /// <summary>Assisted: why the last swing played nothing, or null if it played.</summary>
        public string LastRejection { get; private set; }

        public double SlotSeconds => 60.0 / m_Bpm / SlotsPerBeat;

        /// <summary>Easy: starts the pattern from its first slot, now.</summary>
        public void Start(double now)
        {
            if (m_Mode != PlayMode.Easy)
                return;
            IsPlaying = true;
            StartClock(now + StartLead);
        }

        /// <summary>Easy: stops; nothing more is handed out (cancelling what was is the audio side's job).</summary>
        public void Stop() => IsPlaying = false;

        void StartClock(double now)
        {
            m_ClockRunning = true;
            m_NextSlot = 0;
            m_NextTime = now;
        }

        /// <summary>
        /// A strike from the player. In Easy, the first one starts the pattern and the others do
        /// nothing (false). Otherwise it's one stroke, its time set by the mode.
        /// </summary>
        public bool OnStrike(StrikeDirection direction, float strength, double now, out ScheduledSound sound)
        {
            sound = new ScheduledSound();
            switch (m_Mode)
            {
                case PlayMode.Easy:
                    if (IsPlaying)
                        return false;
                    Start(now);
                    return false;

                case PlayMode.Assisted:
                    return AssistedStrike(direction, strength, now, out sound);

                default:
                    sound.Time = now;
                    sound.Kind = direction == StrikeDirection.Down ? StrumKind.Down : StrumKind.Up;
                    sound.Strength = strength;
                    return true;
            }
        }

        static bool Matches(StrumKind kind, StrikeDirection direction) => (kind == StrumKind.Up) == (direction == StrikeDirection.Up);

        /// <summary>
        /// Assisted: the player goes through the pattern's strokes in order, at their own pace.
        /// A swing plays the next stroke when it goes the same way; any other swing is ignored:
        /// the wrong way, or the return swing over a rest (a swing the same way that comes much
        /// too soon for the next stroke, at the pace the player has kept so far). A swing that
        /// goes the way of the stroke after the next, and comes late enough for it, plays that one
        /// (the player left one out). After a pause the bar starts over with the pattern's first
        /// stroke. A stroke that plays, plays at once.
        /// </summary>
        bool AssistedStrike(StrikeDirection direction, float strength, double now, out ScheduledSound sound)
        {
            sound = new ScheduledSound();
            var hits = m_Pattern.Hits;
            int index;
            long slotIndex;
            if (!AssistRunning(now))
            {
                index = 0;
                if (!Matches(hits[0].Kind, direction))
                {
                    LastRejection = hits[0].Kind == StrumKind.Up ? "начни с ↑" : "начни с ↓";
                    return false;
                }
                // The bar starts with this swing; the metronome on screen starts from it too.
                slotIndex = hits[0].Position;
                m_ClockRunning = true;
                m_NextSlot = slotIndex;
                m_NextTime = now;
                m_AssistSlotSeconds = SlotSeconds;
            }
            else
            {
                double elapsed = now - m_LastAssistTime;
                index = m_AssistNext;
                long gap = SlotsTo(index);
                if (!Matches(hits[index].Kind, direction))
                {
                    // Left one out? Then the swing may be the stroke after it.
                    int after = (index + 1) % hits.Length;
                    long gapAfter = gap + SlotsBetween(index, after);
                    if (hits.Length > 1 && Matches(hits[after].Kind, direction) && elapsed >= (gapAfter - 0.5) * m_AssistSlotSeconds)
                    {
                        index = after;
                        gap = gapAfter;
                    }
                    else
                    {
                        LastRejection = hits[index].Kind == StrumKind.Up ? "сейчас ↑" : "сейчас ↓";
                        return false;
                    }
                }
                else if (elapsed < (gap > 2 ? gap - AssistEarly : 0.4 * gap) * m_AssistSlotSeconds)
                {
                    // The same way as the next stroke but far too soon: the hand coming back over
                    // a rest (or the same swing seen twice).
                    LastRejection = "рано, тут пауза";
                    return false;
                }
                slotIndex = m_LastAssistSlot + gap;
                // Follow the player's pace, within half to twice the set tempo.
                double pace = elapsed / gap;
                double set = SlotSeconds;
                m_AssistSlotSeconds = Math.Max(0.5 * set, Math.Min(2 * set, 0.7 * m_AssistSlotSeconds + 0.3 * pace));
            }

            var hit = hits[index];
            LastRejection = null;
            m_AssistNext = (index + 1) % hits.Length;
            m_LastAssistSlot = slotIndex;
            m_LastAssistTime = now;
            sound.Time = now;
            sound.Kind = hit.Kind;
            sound.Strength = Math.Max(0f, Math.Min(1f, 0.5f * hit.Strength + 0.5f * strength));
            return true;
        }

        bool AssistRunning(double now) => m_Mode == PlayMode.Assisted && m_ClockRunning && now - m_LastAssistTime <= AssistRestart;

        /// <summary>Assisted: slots from the last stroke played to the pattern's stroke at index.</summary>
        long SlotsTo(int index) => SlotsBetween((m_AssistNext + m_Pattern.Hits.Length - 1) % m_Pattern.Hits.Length, index);

        /// <summary>Slots from the pattern's stroke a forward to its stroke b (a whole bar when they're the same).</summary>
        long SlotsBetween(int a, int b)
        {
            int length = m_Pattern.Length;
            int gap = ((m_Pattern.Hits[b].Position - m_Pattern.Hits[a].Position) % length + length) % length;
            return gap == 0 ? length : gap;
        }

        /// <summary>
        /// Assisted: the pattern's next stroke to play (its slot in the bar); the first one while
        /// the bar hasn't started.
        /// </summary>
        public int NextAssistedSlot(double now)
        {
            if (!AssistRunning(now))
                return m_Pattern.Hits[0].Position;
            return m_Pattern.Hits[m_AssistNext].Position;
        }

        /// <summary>
        /// Called every frame: adds the sounds due before now + look-ahead to the list. Easy hands
        /// out its pattern while playing; both Easy and Assisted hand out metronome clicks when the
        /// metronome is on. Returns how many slots were skipped because they had already gone by.
        /// </summary>
        public int Update(double now, List<ScheduledSound> sounds)
        {
            bool easy = m_Mode == PlayMode.Easy;
            if (easy && !IsPlaying)
                return 0;
            if (m_Mode == PlayMode.Free)
            {
                m_ClockRunning = false;
                return 0;
            }
            if (!m_ClockRunning)
                StartClock(now);

            // Sounds must be handed out before the frame after next could, or they'd be late.
            double frame = double.IsNaN(m_LastUpdate) ? 0 : now - m_LastUpdate;
            m_LastUpdate = now;
            double lookahead = Math.Max(Lookahead, Math.Min(MaxLookahead, 1.5 * frame));

            int skipped = 0;
            int perBeat = SlotsPerBeat;
            while (m_NextTime < now + lookahead)
            {
                if (m_NextTime >= now - 0.002)
                {
                    long inBar = m_NextSlot % m_Pattern.Length;
                    if (easy)
                    {
                        foreach (var hit in m_Pattern.Hits)
                        {
                            if (hit.Position == inBar)
                                sounds.Add(new ScheduledSound { Time = m_NextTime, Kind = hit.Kind, Strength = hit.Strength });
                        }
                    }
                    if (Metronome && inBar % perBeat == 0)
                        sounds.Add(new ScheduledSound { Time = m_NextTime, IsClick = true, Accent = inBar % BarSlots == 0 });
                }
                else
                {
                    skipped++;
                }
                m_NextSlot++;
                m_NextTime += SlotSeconds;
            }
            return skipped;
        }

        /// <summary>
        /// Where the music is now, for the metronome on screen: the beat in the bar (0..3), how far
        /// into it (0..1), and the slot in the pattern. False while nothing keeps time.
        /// </summary>
        public bool TryGetPosition(double now, out int beat, out float beatPhase, out int slotInBar)
        {
            beat = slotInBar = 0;
            beatPhase = 0f;
            if (!m_ClockRunning || m_Mode == PlayMode.Free || (m_Mode == PlayMode.Easy && !IsPlaying))
                return false;
            double slots = m_NextSlot - (m_NextTime - now) / SlotSeconds;
            if (slots < 0)
                return false;
            int perBeat = SlotsPerBeat;
            double beats = slots / perBeat;
            beat = (int)(Math.Floor(beats) % BeatsPerBar);
            beatPhase = (float)(beats - Math.Floor(beats));
            slotInBar = (int)(Math.Floor(slots) % m_Pattern.Length);
            return true;
        }
    }
}
