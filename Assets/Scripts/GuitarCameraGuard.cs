using System.Runtime.InteropServices;
using UnityEngine;
using UnityEngine.XR.ARFoundation;

namespace GuitarAR
{
    /// <summary>
    /// Keeps the camera healthy. After long sessions the camera sometimes went black and stayed
    /// black in every app until the phone was restarted: the iOS camera service had locked up.
    /// What tends to push it there is the phone running hot for a long time (body or face tracking
    /// plus hand detection on every frame) and the camera being switched front to back quickly
    /// while ARKit is still starting the previous one. So this:
    /// - watches the phone's temperature (iOS thermal state); when hot, hand detection runs on fewer
    ///   frames, and when critical it stops and the player is told to let the phone cool down;
    /// - makes camera switches (selfie to the back camera and back) wait for the last one to settle;
    /// - notices when the camera stops sending frames, restarts the AR session once, and if that
    ///   doesn't help tells the player to close the app fully (swipe it away) before it gets stuck;
    /// - writes all of this to the diagnostics recording, to see what came before a black screen.
    /// </summary>
    public class GuitarCameraGuard : MonoBehaviour
    {
        public enum Thermal { Nominal = 0, Fair = 1, Serious = 2, Critical = 3 }

        // A camera switch needs this long before the next one is allowed.
        const float k_SwitchCooldown = 1.5f;
        // No camera frame for this long while running counts as the camera having stopped.
        const float k_StallSeconds = 3f;
        // After restarting the session, how long to wait for frames before asking for an app restart.
        const float k_AfterResetSeconds = 6f;
        const float k_ThermalPollSeconds = 2f;

        static GuitarCameraGuard s_Instance;

        ARSession m_Session;
        ARCameraManager m_CameraManager;
        float m_LastFrameTime;
        float m_ResetTime = -1f;
        bool m_Stalled;
        bool m_Paused;
        bool m_Unfocused;
        bool m_HadFrame;  // Only a camera that has worked can stall (not one still asking for permission).
        float m_NextThermalPoll;
        float m_LastSwitchTime = -100f;
        ARSessionState m_LastState;

        /// <summary>How hot the phone is now.</summary>
        public static Thermal ThermalState { get; private set; }

        /// <summary>True when hand detection should stop to let the phone cool down.</summary>
        public static bool TooHot => ThermalState >= Thermal.Critical;

        /// <summary>Hand detection should skip every other camera frame.</summary>
        public static bool Hot => ThermalState >= Thermal.Serious;

        /// <summary>What to tell the player about the camera or the phone, or null.</summary>
        public static string Hint
        {
            get
            {
                if (s_Instance == null)
                    return null;
                if (s_Instance.m_Stalled)
                    return "Камера не отвечает. Закрой приложение полностью (смахни вверх в списке приложений) и открой снова";
                if (s_Instance.m_ResetTime >= 0f)
                    return "Камера перезапускается…";
                if (Time.unscaledTime - s_Instance.m_LastSwitchTime < k_SwitchCooldown)
                    return "Камера переключается…";
                if (TooHot)
                    return "Телефон перегрелся: распознавание рук на паузе. Дай ему остыть пару минут";
                return null;
            }
        }

        /// <summary>
        /// Whether the camera may be switched now (front to back or back to front). Records the
        /// switch when it's allowed.
        /// </summary>
        public static bool TryBeginCameraSwitch()
        {
            if (s_Instance == null)
                return true;
            float now = Time.unscaledTime;
            if (now - s_Instance.m_LastSwitchTime < k_SwitchCooldown)
                return false;
            s_Instance.m_LastSwitchTime = now;
            s_Instance.m_LastFrameTime = now;  // The new camera needs time to start.
            GuitarDiagnosticsRecorder.Event(0, "camera switch");
            return true;
        }

        void Awake()
        {
            s_Instance = this;
            m_Session = Object.FindAnyObjectByType<ARSession>();
            var cam = Camera.main;
            if (cam != null)
                m_CameraManager = cam.GetComponent<ARCameraManager>();
        }

        void OnEnable()
        {
            m_LastFrameTime = Time.unscaledTime;
            if (m_CameraManager != null)
                m_CameraManager.frameReceived += OnFrame;
            ARSession.stateChanged += OnStateChanged;
        }

        void OnDisable()
        {
            if (m_CameraManager != null)
                m_CameraManager.frameReceived -= OnFrame;
            ARSession.stateChanged -= OnStateChanged;
        }

        void OnDestroy()
        {
            if (s_Instance == this)
                s_Instance = null;
        }

        void OnFrame(ARCameraFrameEventArgs args)
        {
            m_HadFrame = true;
            m_LastFrameTime = Time.unscaledTime;
            if (m_ResetTime >= 0f || m_Stalled)
            {
                GuitarDiagnosticsRecorder.Event(0, "camera frames back");
                m_ResetTime = -1f;
                m_Stalled = false;
            }
        }

        void OnStateChanged(ARSessionStateChangedEventArgs args)
        {
            if (args.state == m_LastState)
                return;
            m_LastState = args.state;
            GuitarDiagnosticsRecorder.Event(0, "ar session " + args.state + " (" + ARSession.notTrackingReason + ")");
        }

        void OnApplicationPause(bool paused)
        {
            m_Paused = paused;
            GuitarDiagnosticsRecorder.Event(0, paused ? "app paused" : "app resumed");
            // Coming back, the camera needs a moment before frames arrive again.
            m_LastFrameTime = Time.unscaledTime;
            if (!paused)
                PollThermal();
        }

        // A system alert (camera permission, Control Centre) covers the app without pausing it.
        void OnApplicationFocus(bool focused)
        {
            m_Unfocused = !focused;
            m_LastFrameTime = Time.unscaledTime;
        }

        void Update()
        {
            float now = Time.unscaledTime;
            if (now >= m_NextThermalPoll)
                PollThermal();

            if (m_Paused || m_Unfocused || !m_HadFrame || m_Session == null || !m_Session.enabled || m_CameraManager == null || !m_CameraManager.enabled)
            {
                m_LastFrameTime = now;
                return;
            }
            if (ARSession.state < ARSessionState.SessionInitializing)
            {
                m_LastFrameTime = now;
                return;
            }

            if (m_ResetTime >= 0f)
            {
                if (!m_Stalled && now - m_ResetTime > k_AfterResetSeconds)
                {
                    m_Stalled = true;
                    GuitarDiagnosticsRecorder.Event(0, "camera still stalled after reset");
                    GuitarDiagnosticsRecorder.Flush();
                }
                return;
            }

            if (now - m_LastFrameTime > k_StallSeconds)
            {
                // The camera stopped. Restart the session once rather than keep asking a stuck
                // camera for frames.
                GuitarDiagnosticsRecorder.Event(0, $"camera stalled {now - m_LastFrameTime:0.0}s, thermal {ThermalState}; resetting session");
                GuitarDiagnosticsRecorder.Flush();
                m_ResetTime = now;
                m_Session.Reset();
            }
        }

        void PollThermal()
        {
            m_NextThermalPoll = Time.unscaledTime + k_ThermalPollSeconds;
            var state = ReadThermal();
            if (state == ThermalState)
                return;
            GuitarDiagnosticsRecorder.Event(0, "thermal " + state);
            ThermalState = state;
        }

        static Thermal ReadThermal()
        {
#if UNITY_IOS && !UNITY_EDITOR
            return (Thermal)Mathf.Clamp(GuitarAR_ThermalState(), 0, 3);
#else
            return Thermal.Nominal;
#endif
        }

#if UNITY_IOS && !UNITY_EDITOR
        [DllImport("__Internal")]
        static extern int GuitarAR_ThermalState();
#endif
    }
}
