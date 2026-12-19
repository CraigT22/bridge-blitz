import { Capacitor } from '@capacitor/core';
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';
import { StatusBar, Style } from '@capacitor/status-bar';

export type HapticStyleKind =
  | 'light'
  | 'medium'
  | 'heavy'
  | 'success'
  | 'warning'
  | 'error'
  | 'selection';

interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: 'release', listener: () => void) => void;
}

let activeWakeLock: WakeLockSentinelLike | null = null;

export async function initMobilePlatform(): Promise<void> {
  const isStandalone =
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia?.('(display-mode: standalone)').matches);
  if (Capacitor.isNativePlatform() || isStandalone) {
    document.documentElement.classList.add('is-native-webview');
  }

  // 1. Native Capacitor Android setup (Pixel 10 XL edge-to-edge immersive status bar)
  if (Capacitor.isNativePlatform()) {
    try {
      await StatusBar.setOverlaysWebView({ overlay: true });
      await StatusBar.setStyle({ style: Style.Dark });
    } catch {
      // Ignore if status bar plugin unavailable
    }
  } else if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
    // 2. Register Offline PWA / Pixel WebAPK Service Worker on web deployments
    window.addEventListener('load', () => {
      void navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {
        // Ignore registration errors in restricted preview sandboxes
      });
    });
  }

  // 3. Keep Pixel OLED awake during active sessions
  const requestWakeLock = async (): Promise<void> => {
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
    };
    if (!nav.wakeLock || document.visibilityState !== 'visible') {
      return;
    }
    try {
      const sentinel = await nav.wakeLock.request('screen');
      activeWakeLock = sentinel;
      sentinel.addEventListener?.('release', () => {
        if (activeWakeLock === sentinel) {
          activeWakeLock = null;
        }
      });
    } catch {
      // WakeLock may require gesture or battery saver allowance
    }
  };

  void requestWakeLock();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && (!activeWakeLock || activeWakeLock.released)) {
      activeWakeLock = null;
      void requestWakeLock();
    }
  });
}

/**
 * Triggers crisp native linear-actuator haptics on Android APK via @capacitor/haptics,
 * falling back to Web Vibration API on Chrome WebAPK.
 */
export function triggerPlatformHaptic(styleOrMs: HapticStyleKind | number = 12): void {
  const kind: HapticStyleKind =
    typeof styleOrMs === 'string'
      ? styleOrMs
      : styleOrMs >= 24
        ? 'heavy'
        : styleOrMs >= 16
          ? 'medium'
          : 'light';

  if (Capacitor.isNativePlatform()) {
    if (kind === 'success') {
      void Haptics.notification({ type: NotificationType.Success }).catch(() => {});
      return;
    }
    if (kind === 'warning') {
      void Haptics.notification({ type: NotificationType.Warning }).catch(() => {});
      return;
    }
    if (kind === 'error') {
      void Haptics.notification({ type: NotificationType.Error }).catch(() => {});
      return;
    }
    if (kind === 'selection') {
      void Haptics.selectionChanged().catch(() => {});
      return;
    }
    const impactStyle =
      kind === 'heavy'
        ? ImpactStyle.Heavy
        : kind === 'medium'
          ? ImpactStyle.Medium
          : ImpactStyle.Light;
    void Haptics.impact({ style: impactStyle }).catch(() => {});
    return;
  }

  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    const pattern: number | number[] =
      typeof styleOrMs === 'number'
        ? styleOrMs
        : kind === 'success'
          ? [14, 28, 20]
          : kind === 'warning'
            ? [20, 32, 22]
            : kind === 'error'
              ? [28, 30, 28]
              : kind === 'selection'
                ? 8
                : kind === 'heavy'
                  ? 26
                  : kind === 'medium'
                    ? 16
                    : 10;
    try {
      navigator.vibrate(pattern);
    } catch {
      // Ignore unsupported sandbox vibration errors
    }
  }
}
