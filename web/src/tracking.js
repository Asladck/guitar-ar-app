// Body and hand tracking with Google MediaPipe in the browser (WASM + WebGL), the web stand-in
// for the iOS app's ARKit body tracking and Apple Vision hand pose. Files are served from
// /mediapipe (copied and downloaded by scripts/prepare.mjs).

import { FilesetResolver, HandLandmarker, PoseLandmarker } from '@mediapipe/tasks-vision';

const BASE = import.meta.env.BASE_URL + 'mediapipe/';

export class Tracker {
  constructor() {
    this.pose = null;
    this.hands = null;
    this.delegate = null;
    this.lastVideoTime = -1;
  }

  async init(cpuOnly = false) {
    const fileset = await FilesetResolver.forVisionTasks(BASE + 'wasm');
    const make = async (delegate) => {
      const [pose, hands] = await Promise.all([
        PoseLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: BASE + 'models/pose_landmarker_lite.task', delegate },
          runningMode: 'VIDEO',
          numPoses: 1,
          minPoseDetectionConfidence: 0.5,
          minTrackingConfidence: 0.5,
        }),
        HandLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: BASE + 'models/hand_landmarker.task', delegate },
          runningMode: 'VIDEO',
          numHands: 2,
          minHandDetectionConfidence: 0.5,
          minHandPresenceConfidence: 0.5,
          minTrackingConfidence: 0.5,
        }),
      ]);
      return { pose, hands };
    };
    try {
      if (cpuOnly) throw new Error('CPU asked for');
      Object.assign(this, await make('GPU'));
      this.delegate = 'GPU';
    } catch (e) {
      console.warn('GPU delegate failed, using CPU', e);
      Object.assign(this, await make('CPU'));
      this.delegate = 'CPU';
    }
  }

  /** Hands only, on any picture. nowMs must keep growing. */
  detectHands(source, nowMs) {
    return this.hands.detectForVideo(source, nowMs).landmarks || [];
  }

  /** Runs both models on the current video frame. Returns null if the frame hasn't changed. */
  detect(video, nowMs) {
    if (!this.pose || video.readyState < 2) return null;
    if (video.currentTime === this.lastVideoTime) return null;
    this.lastVideoTime = video.currentTime;
    const pose = this.pose.detectForVideo(video, nowMs);
    const hands = this.hands.detectForVideo(video, nowMs);
    return {
      pose: pose.landmarks?.[0] || null,
      hands: hands.landmarks || [],
    };
  }
}
