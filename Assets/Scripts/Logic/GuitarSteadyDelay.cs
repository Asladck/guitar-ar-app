using System;
using System.Collections.Generic;

namespace GuitarAR
{
    /// <summary>
    /// Keeps a played swing's sound a steady time after the swing itself. A strike is only known a
    /// frame or two after the hand passed the strike line, and that wait changes from swing to swing
    /// (the swing's speed, where the camera frames fell, a slow frame): sounding each strike the
    /// moment it's known turns an even strum uneven. Instead each sound is held back to the same
    /// delay after its swing: the second longest of the recent waits (one stray late frame doesn't
    /// set it, it is let through late instead), never more than Max.
    /// </summary>
    public class GuitarSteadyDelay
    {
        public double Max = 0.1;
        public int Keep = 12;

        readonly List<double> m_Waits = new List<double>();
        readonly List<double> m_Sorted = new List<double>();

        /// <summary>The delay sounds are held to now, seconds after the swing.</summary>
        public double Delay { get; private set; }

        /// <summary>
        /// waited = seconds from the swing (the hand on the line) to now, when it is known.
        /// Returns how many more seconds to wait before its sound.
        /// </summary>
        public double Hold(double waited)
        {
            waited = Math.Max(0, waited);
            if (waited < 0.5)
            {
                m_Waits.Add(waited);
                if (m_Waits.Count > Keep)
                    m_Waits.RemoveAt(0);
                m_Sorted.Clear();
                m_Sorted.AddRange(m_Waits);
                m_Sorted.Sort();
                Delay = Math.Min(Max, m_Sorted[Math.Max(0, m_Sorted.Count - 2)]);
            }
            return Math.Max(0, Delay - waited);
        }

        public void Reset()
        {
            m_Waits.Clear();
            Delay = 0;
        }
    }
}
