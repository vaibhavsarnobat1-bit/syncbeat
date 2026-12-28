import React, { useEffect, useRef, useState } from 'react';

declare global {
  interface Window {
    YT: any;
    onYouTubeIframeAPIReady: () => void;
  }
}

export interface PlayerControls {
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number) => void;
  getCurrentTime: () => number;
}

interface YouTubePlayerProps {
  videoId: string;
  isPlaying: boolean;
  onPlay: (currentTime: number) => void;
  onPause: (currentTime: number) => void;
  onSeek: (currentTime: number) => void;
  onReady: () => void;
  onEnded?: () => void;
  onSkipNext?: () => void;
  onFallback?: (failedTitle: string, failedVideoId: string) => void;
  isRecovering?: boolean;
  remoteState: { action: 'play' | 'pause' | 'seek' | 'sync_tick'; currentTime: number; timestamp: number } | null;
  isHost: boolean;
  getTimeRef?: React.MutableRefObject<(() => number) | null>;
  playerControlRef?: React.MutableRefObject<PlayerControls | null>;
  trackTitle?: string;
  trackThumbnail?: string;
  onAutoplayBlocked?: () => void;
  /** Freshest known room playback position, used to join mid-song at the right spot */
  roomTimeRef?: React.MutableRefObject<{ time: number; at: number } | null>;
}

export function YouTubePlayer({
  videoId,
  isPlaying,
  isHost,
  onPlay,
  onPause,
  onReady,
  onEnded,
  onSkipNext,
  onFallback,
  isRecovering = false,
  remoteState,
  getTimeRef,
  playerControlRef,
  trackTitle,
  trackThumbnail,
  onAutoplayBlocked,
  roomTimeRef,
}: YouTubePlayerProps) {
  const playerRef = useRef<any>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [isApiReady, setIsApiReady] = useState(!!window.YT?.Player);
  const remoteLockUntilRef = useRef<number>(0);
  // Dedicated lock ONLY for remote/imperative pause echoes so play/seek/sync_tick/track_change
  // can never swallow a user's real Pause tap.
  const remotePauseLockUntilRef = useRef<number>(0);
  const lastSyncTickSeekRef = useRef<number>(0);
  const lastAnySeekAtRef = useRef<number>(0);
  const lastReportedStateRef = useRef<'play' | 'pause' | null>(null);
  const currentVideoIdRef = useRef<string>(videoId);
  const [embedError, setEmbedError] = useState<number | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  // Mobile autoplay block detection
  const [ytBlocked, setYtBlocked] = useState(false);
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const blockWatchTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  // Late-join bookkeeping per track: which song we aligned, and whether the iframe
  // really landed on the shared position (a seek fired before the stream loads is
  // silently dropped by YouTube, which is what left listeners stuck at 0:00).
  const joinStateRef = useRef<{ videoId: string | null; settled: boolean; attempts: number }>({
    videoId: null,
    settled: false,
    attempts: 0,
  });
  const [isPlayerReady, setIsPlayerReady] = useState(false);
  const remoteStateRef = useRef(remoteState);
  remoteStateRef.current = remoteState;
  // Guards against the mobile pre-load PAUSED handshake being treated as a real pause.
  const lastPlayCommandAtRef = useRef<number>(0);
  const lastTrackChangeAtRef = useRef<number>(Date.now());

  const clearBlockWatch = () => {
    blockWatchTimersRef.current.forEach((t) => clearTimeout(t));
    blockWatchTimersRef.current = [];
  };

  // The freshest shared position the room knows right now.
  const liveRoomTime = (): number | null => {
    const anchor = roomTimeRef?.current;
    if (anchor && anchor.time > 0) {
      return anchor.time + Math.max(0, (Date.now() - anchor.at) / 1000);
    }
    const remote = remoteStateRef.current;
    if (remote && typeof remote.currentTime === 'number' && remote.currentTime > 0) {
      return remote.currentTime + Math.max(0, (Date.now() - (remote.timestamp || Date.now())) / 1000);
    }
    return null;
  };

  // Hop to the room's live position unless we are already there or already fetching it.
  const reconcileJoin = (p: any, want: number): boolean => {
    let state = -1;
    let cur = 0;
    try {
      state = p?.getPlayerState?.() ?? -1;
      cur = p?.getCurrentTime?.() ?? 0;
    } catch {
      return false;
    }
    const drift = Math.abs(cur - want);
    if (drift <= 2) return true;
    if (state === 1 && drift <= 6) return true;
    if (state === 3) return false;
    remoteLockUntilRef.current = Date.now() + 2500;
    lastReportedStateRef.current = 'play';
    lastAnySeekAtRef.current = Date.now();
    try {
      p?.seekTo?.(want, true);
    } catch {}
    return false;
  };

  // A blocked autoplay looks like UNSTARTED / PAUSED / CUED. BUFFERING is normal on
  // 4G and must never raise the tap overlay — that made playing songs look stuck.
  // A clock that moved is proof audio is running, whatever the YT state says.
  const watchForAutoplayBlock = (target: any) => {
    clearBlockWatch();
    const startedAt = (() => {
      try {
        return target?.getCurrentTime?.() ?? 0;
      } catch {
        return 0;
      }
    })();
    [4000, 6500, 9000].forEach((delay) => {
      const timer = setTimeout(() => {
        if (!isPlayingRef.current) return;
        let st = -1;
        let cur = startedAt;
        try {
          st = target?.getPlayerState?.() ?? -1;
          cur = target?.getCurrentTime?.() ?? startedAt;
        } catch {
          return;
        }
        if (st === 1 || st === 3) return;
        if (Math.abs(cur - startedAt) > 0.3) return;
        if (st === -1 || st === 2 || st === 5) {
          setYtBlocked(true);
          onAutoplayBlocked?.();
          clearBlockWatch();
        }
      }, delay);
      blockWatchTimersRef.current.push(timer);
    });
  };

  const toggleFullscreen = () => {
    const el = containerRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      el.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  };

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(!!document.fullscreenElement);
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Expose imperative control functions (Play/Pause/Seek) for instant 0ms response
  useEffect(() => {
    if (playerControlRef) {
      playerControlRef.current = {
        playVideo: () => {
          remoteLockUntilRef.current = Date.now() + 1200;
          lastReportedStateRef.current = 'play';
          lastPlayCommandAtRef.current = Date.now();
          try {
            playerRef.current?.playVideo?.();
          } catch {}
        },
        pauseVideo: () => {
          remoteLockUntilRef.current = Date.now() + 1200;
          remotePauseLockUntilRef.current = Date.now() + 1200;
          lastReportedStateRef.current = 'pause';
          try {
            playerRef.current?.pauseVideo?.();
          } catch {}
        },
        seekTo: (sec: number) => {
          remoteLockUntilRef.current = Date.now() + 1200;
          lastAnySeekAtRef.current = Date.now();
          try {
            playerRef.current?.seekTo?.(sec, true);
          } catch {}
        },
        getCurrentTime: () => {
          try {
            return playerRef.current?.getCurrentTime?.() ?? 0;
          } catch {
            return 0;
          }
        },
      };
    }
    return () => {
      if (playerControlRef) playerControlRef.current = null;
    };
  }, [playerControlRef]);

  // Expose real-time player timestamp getter to parent component
  useEffect(() => {
    if (getTimeRef) {
      getTimeRef.current = () => {
        try {
          return playerRef.current?.getCurrentTime?.() ?? 0;
        } catch {
          return 0;
        }
      };
    }
    return () => {
      if (getTimeRef) getTimeRef.current = null;
    };
  }, [getTimeRef]);

  // Load YouTube IFrame API script once
  useEffect(() => {
    if (window.YT?.Player) {
      setIsApiReady(true);
      return;
    }
    const existing = document.querySelector('script[src*="youtube.com/iframe_api"]');
    if (!existing) {
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      document.body.appendChild(script);
    }
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (prev) prev();
      setIsApiReady(true);
    };
    const poll = setInterval(() => {
      if (window.YT?.Player) {
        setIsApiReady(true);
        clearInterval(poll);
      }
    }, 150);
    return () => clearInterval(poll);
  }, []);

  // Initialize or Fast-Swap Player on videoId change
  useEffect(() => {
    if (!isApiReady || !videoId) return;

    // ⚡ ULTRA-FAST TRACK SWITCH (< 300ms):
    // If player already exists, reuse the iframe and call loadVideoById!
    // This eliminates 3-4 seconds of DOM destruction & iframe reconstruction!
    if (playerRef.current && typeof playerRef.current.loadVideoById === 'function') {
      if (currentVideoIdRef.current !== videoId) {
        currentVideoIdRef.current = videoId;
        lastTrackChangeAtRef.current = Date.now();
        // A fresh track must start from the top, never inherit the late-join seek.
        joinStateRef.current = { videoId, settled: true, attempts: 0 };
        // Make sure the previous song actually stops before the new one loads.
        try { playerRef.current?.pauseVideo?.(); } catch {}
        // Cover a slow 4G load: until the new stream starts, state events are noise.
        remoteLockUntilRef.current = Date.now() + 4000;
        lastReportedStateRef.current = isPlaying ? 'play' : 'pause';
        // Reset any previous embed error for the new video
        setEmbedError(null);
        setYtBlocked(false);
        if (isPlaying) {
          playerRef.current.loadVideoById({
            videoId,
            startSeconds: 0,
          });
        } else {
          playerRef.current.cueVideoById({
            videoId,
            startSeconds: 0,
          });
        }
      }
      return;
    }

    if (!wrapperRef.current) return;

    setEmbedError(null);
    currentVideoIdRef.current = videoId;
    lastTrackChangeAtRef.current = Date.now();
    wrapperRef.current.innerHTML = '';
    const playerDiv = document.createElement('div');
    wrapperRef.current.appendChild(playerDiv);

    playerRef.current = new window.YT.Player(playerDiv, {
      videoId,
      width: '100%',
      height: '100%',
      playerVars: {
        autoplay: 1,
        controls: 1,
        disablekb: 0,
        rel: 0,
        modestbranding: 1,
        playsinline: 1,
        fs: 1,
        iv_load_policy: 3,
        cc_load_policy: 1,
        enablejsapi: 1,
        origin: typeof window !== 'undefined' ? window.location.origin : undefined,
      },
      events: {
        onError: (event: any) => {
          console.warn('[YouTubePlayer] Error code:', event.data);
          setEmbedError(event.data);
          // If embedding is restricted (150/101) or video unavailable (100/2), automatically recover to a playable version!
          if ((event.data === 150 || event.data === 101 || event.data === 100 || event.data === 2) && onFallback && trackTitle) {
            console.log('[YouTubePlayer] Error caught, triggering auto-recovery for:', trackTitle);
            onFallback(trackTitle, videoId);
          } else {
            // When YouTube restricts a video and no fallback exists, stop playing state
            try {
              onPause(0);
            } catch {}
          }
        },
        onReady: (e: any) => {
          const iframe = e.target.getIframe();
          if (iframe) {
            iframe.style.width = '100%';
            iframe.style.height = '100%';
            iframe.style.position = 'absolute';
            iframe.style.inset = '0';
            iframe.setAttribute('allow', 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share');
            iframe.setAttribute('allowfullscreen', 'true');
          }
          setIsPlayerReady(true);
          joinStateRef.current = { videoId: currentVideoIdRef.current, settled: false, attempts: 0 };
                    if (isPlayingRef.current) {
            // 🎯 Joining mid-song: hop to the room's live position instead of starting at 0:00
            remoteLockUntilRef.current = Date.now() + 2500;
            lastReportedStateRef.current = 'play';
            lastPlayCommandAtRef.current = Date.now();
            try {
              const want = liveRoomTime();
              if (want !== null && want >= 3) reconcileJoin(e.target, want);
              e.target.playVideo();
              watchForAutoplayBlock(e.target);
            } catch {
              setYtBlocked(true);
              onAutoplayBlocked?.();
            }
          }
          onReady();
        },
        onStateChange: (event: any) => {
          // Track auto-ended: notify room
          if (event.data === window.YT.PlayerState.ENDED) {
            onEnded?.();
            return;
          }

          const currentTime = playerRef.current?.getCurrentTime?.() ?? 0;

          if (event.data === window.YT.PlayerState.PLAYING) {
            // Clear mobile autoplay block — song is now actually playing!
            setYtBlocked(false);
            // If inside lock window, only update local state, don't broadcast
            if (Date.now() < remoteLockUntilRef.current) {
              lastReportedStateRef.current = 'play';
              return;
            }
            if (lastReportedStateRef.current !== 'play') {
              lastReportedStateRef.current = 'play';
              onPlay(currentTime);
            }
          } else if (event.data === window.YT.PlayerState.PAUSED) {
            // When user switches apps or minimizes browser, ignore
            if (typeof document !== 'undefined' && document.hidden) {
              return;
            }
            // 🚫 The mobile freeze bug: while a freshly swapped stream is still
            // loading, YouTube fires PAUSED (clock still at 0:00). Broadcasting that
            // paused the whole room at 0:00 for host AND listeners. A pause with zero
            // playback behind it can never be a real pause tap, so never share it.
            // Only the truly spurious near-zero preload pause is dropped; real
            // pause taps (even right after track change, play, seek, or sync_tick)
            // must ALWAYS propagate to every member in the room.
            if (isPlayingRef.current && currentTime < 0.5) {
              return;
            }
            // Only suppress echoes of a pause WE just received/issued remotely.
            if (Date.now() < remotePauseLockUntilRef.current) {
              return;
            }
            if (isPlayingRef.current || lastReportedStateRef.current !== 'pause') {
              lastReportedStateRef.current = 'pause';
              remoteLockUntilRef.current = 0;
              onPause(currentTime);
            }
          }
          // Buffering is NOT an autoplay block — the buffer watchdog kickstarts it silently.
          // Showing the "Tap to Start Music" overlay here made smoothly playing songs look stuck.
        },
      },
    });

    return () => {
      // Cleanup on unmount only
    };
  }, [isApiReady, videoId]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      clearBlockWatch();
      try {
        playerRef.current?.destroy?.();
        playerRef.current = null;
      } catch {}
    };
  }, []);

  // 🎯 Late-join alignment: room_state can arrive before the player is ready, so keep
  // re-aligning until the iframe actually sits at the shared spot. A YouTube seek fired
  // before the stream loads is silently dropped — that is the "stuck at 0:00" bug.
  useEffect(() => {
    if (!isPlaying || !videoId || !isPlayerReady) return;
    const p = playerRef.current;
    if (!p || typeof p.seekTo !== 'function') return;
    if (joinStateRef.current.videoId !== videoId) {
      joinStateRef.current = { videoId, settled: false, attempts: 0 };
    }
    if (joinStateRef.current.settled) return;

    const attempt = () => {
      if (!isPlayingRef.current || playerRef.current !== p) return;
      const st = joinStateRef.current;
      if (st.videoId !== videoId || st.settled) return;
      st.attempts += 1;
      // Never fight a genuine BUFFERING state (3): calling playVideo there
      // restarts the fetch and spins forever on slow mobile links. Likewise
      // stop hopping once the stream is already playing and roughly aligned.
      let code = -1;
      try {
        code = p.getPlayerState?.() ?? -1;
      } catch {
        return;
      }
      if (code === 3) return;
      const want = liveRoomTime();
      if (want === null) {
        // Room position not known yet — keep trying, but do not spin forever.
        if (st.attempts >= 10) st.settled = true;
      } else if (want < 3) {
        // Song just started, both sides are at the top: nothing to hop to.
        st.settled = true;
      } else {
        if (code === 1) {
          let cur = 0;
          try {
            cur = p.getCurrentTime?.() ?? 0;
          } catch {}
          if (Math.abs(cur - want) <= 6) {
            st.settled = true;
            return;
          }
        }
        st.settled = reconcileJoin(p, want);
        if (!st.settled && st.attempts >= 4) st.settled = true;
        try {
          if (p.getPlayerState?.() !== 1 && p.getPlayerState?.() !== 3) p.playVideo?.();
        } catch {}
      }
    };

    attempt();
    const timer = setInterval(attempt, 2000);
    return () => clearInterval(timer);
  }, [isPlaying, videoId, isPlayerReady]);

  // Reactively sync isPlaying boolean with YouTube player
  useEffect(() => {
    if (!playerRef.current || typeof playerRef.current.getPlayerState !== 'function') return;
    try {
      const state = playerRef.current.getPlayerState();
      if (isPlaying) {
        if (state !== window.YT.PlayerState.PLAYING && state !== window.YT.PlayerState.BUFFERING) {
          lastPlayCommandAtRef.current = Date.now();
          playerRef.current.playVideo();
        }
      } else {
        // ALWAYS pause player when room is not playing
        playerRef.current.pauseVideo();
      }
    } catch {}
  }, [isPlaying]);

  // 🎯 ZERO-DRIFT REMOTE STATE & HEARTBEAT SYNC
  useEffect(() => {
    if (!playerRef.current || !remoteState || typeof playerRef.current.getPlayerState !== 'function') return;

    const state = playerRef.current.getPlayerState();

    if (remoteState.action === 'pause') {
      // 1. Immediately cut audio & pause with 0ms delay on all devices
      remoteLockUntilRef.current = Date.now() + 1000;
      remotePauseLockUntilRef.current = Date.now() + 1000;
      lastReportedStateRef.current = 'pause';
      try {
        playerRef.current.pauseVideo();
      } catch {}
      // 2. Snap only if drift is significant (> 3.0s) to avoid black screen flickers or unwanted rebuffering
      if (typeof remoteState.currentTime === 'number') {
        const current = playerRef.current.getCurrentTime?.() ?? 0;
        if (Math.abs(current - remoteState.currentTime) > 3.0) {
          lastAnySeekAtRef.current = Date.now();
          try {
            playerRef.current.seekTo(remoteState.currentTime, true);
          } catch {}
        }
      }
    } else if (remoteState.action === 'play') {
      // ⚡ Mobile-Safe Play: never re-seek once the join hop is settled — seeking on
      // play destroys the mobile buffer. Only the one-time join hop may seek here.
            remoteLockUntilRef.current = Date.now() + 800;
      lastReportedStateRef.current = 'play';
      lastPlayCommandAtRef.current = Date.now();
      const p = playerRef.current;
      try {
        const join = joinStateRef.current;
        if (join.videoId === currentVideoIdRef.current && !join.settled) {
          const want = liveRoomTime();
          if (want !== null && want >= 3) join.settled = reconcileJoin(p, want);
        }
      } catch {}
      try {
        p.playVideo();
      } catch {}
    } else if (remoteState.action === 'seek') {
      remoteLockUntilRef.current = Date.now() + 800;
      lastAnySeekAtRef.current = Date.now();
      try {
        playerRef.current.seekTo(remoteState.currentTime || 0, true);
      } catch {}
    } else if (remoteState.action === 'sync_tick') {
      // 🔄 CONTINUOUS HEARTBEAT AUTO-ALIGNMENT
      // Both sides must hear the same moment: correct a few seconds of drift, but not so
      // often that a mobile connection rebuffers on every tick.
      const isMobile = typeof navigator !== 'undefined' && /android|iphone|ipad|ipod/i.test(navigator.userAgent);
      const minDriftThreshold = isMobile ? 4.5 : 2.0;
      const minThrottleTime = isMobile ? 15000 : 8000;

      // NEVER seek while player is currently BUFFERING (state 3) — that causes permanent hang!
      // Also pause drift correction for ~12s after any recent seek so a guest isn't
      // immediately re-seeked into another buffer cycle.
      if (
        isPlaying &&
        state === window.YT.PlayerState.PLAYING &&
        Date.now() - lastAnySeekAtRef.current > 12000
      ) {
        const latency = Math.max(0, (Date.now() - (remoteState.timestamp || Date.now())) / 1000);
        const expected = remoteState.currentTime + (latency < 2 ? latency : 0);
        const current = playerRef.current.getCurrentTime?.() ?? 0;
        const drift = Math.abs(current - expected);

        if (drift > minDriftThreshold && Date.now() - lastSyncTickSeekRef.current > minThrottleTime) {
          lastSyncTickSeekRef.current = Date.now();
          remoteLockUntilRef.current = Date.now() + 1500;
          lastAnySeekAtRef.current = Date.now();
          try {
            playerRef.current.seekTo(expected, true);
          } catch {}
        }
      }
    }
  }, [remoteState, isPlaying]);

  // 🛡️ Buffer Watchdog (guests only): never fight a genuine BUFFERING state — kicking
  // playVideo() there restarts the fetch and loops forever on mobile. Only recover when
  // the stream is truly stuck (not PLAYING / BUFFERING), at most once per track, and not
  // right after an intentional seek.
  useEffect(() => {
    if (isHost) return;
    let kicked = false;
    let buffTimer: ReturnType<typeof setTimeout> | null = null;
    const interval = setInterval(() => {
      try {
        if (!playerRef.current || typeof playerRef.current.getPlayerState !== 'function') return;
        const st = playerRef.current.getPlayerState();
        if (
          !kicked &&
          isPlaying &&
          st !== window.YT.PlayerState.PLAYING &&
          st !== window.YT.PlayerState.BUFFERING &&
          Date.now() - lastAnySeekAtRef.current > 10000 &&
          Date.now() - lastTrackChangeAtRef.current > 10000
        ) {
          if (!buffTimer) {
            buffTimer = setTimeout(() => {
              try {
                if (!kicked && isPlaying && playerRef.current?.getPlayerState?.() !== window.YT.PlayerState.BUFFERING) {
                  kicked = true;
                  console.log('[YouTubePlayer] Recovering stuck stream...');
                  lastPlayCommandAtRef.current = Date.now();
                  playerRef.current.playVideo();
                }
              } catch {}
              buffTimer = null;
            }, 3500);
          }
        } else {
          if (buffTimer) {
            clearTimeout(buffTimer);
            buffTimer = null;
          }
        }
      } catch {}
    }, 1000);

    return () => {
      clearInterval(interval);
      if (buffTimer) clearTimeout(buffTimer);
    };
  }, [isPlaying, isHost]);

  // 🚑 Stuck-at-zero watchdog: the room says "playing" but the stream never produced
  // a single second (blocked start, dropped seek, dead buffer). Kick it instead of
  // leaving the song frozen on the first frame until the user reloads.
  useEffect(() => {
    if (!isPlaying || !videoId) return;
    let attempts = 0;
    const id = setInterval(() => {
      if (!isPlayingRef.current) return;
      const p = playerRef.current;
      if (!p || typeof p.getPlayerState !== 'function') return;
      let st = -1;
      let cur = 0;
      try {
        st = p.getPlayerState();
        cur = p.getCurrentTime?.() ?? 0;
      } catch {
        return;
      }
      // Playing or buffering is healthy — reset the budget.
      if (st === 1 || st === 3) {
        attempts = 0;
        return;
      }
      if (attempts >= 15) return;
      // Don't hammer playVideo right after a seek or a track change.
      if (Date.now() - lastAnySeekAtRef.current < 10000 || Date.now() - lastTrackChangeAtRef.current < 10000) return;
      attempts += 1;
      const want = liveRoomTime();
      remoteLockUntilRef.current = Date.now() + 1500;
      lastReportedStateRef.current = 'play';
      lastPlayCommandAtRef.current = Date.now();
      lastAnySeekAtRef.current = Date.now();
      try {
        if (want !== null && want >= 3 && Math.abs(cur - want) > 2) p.seekTo?.(want, true);
        p.playVideo?.();
      } catch {}
    }, 3000);
    return () => clearInterval(id);
  }, [isPlaying, videoId]);

  // 🔔 Overlay safety net: if audio is actually running, never keep asking for a tap.
  useEffect(() => {
    if (!ytBlocked || !isPlaying) return;
    let last = -1;
    const id = setInterval(() => {
      let cur = -1;
      let st = -1;
      try {
        cur = playerRef.current?.getCurrentTime?.() ?? -1;
        st = playerRef.current?.getPlayerState?.() ?? -1;
      } catch {
        return;
      }
      if (st === 1 || st === 3 || (last >= 0 && cur > last + 0.3)) {
        setYtBlocked(false);
        clearBlockWatch();
        clearInterval(id);
        return;
      }
      last = cur;
    }, 1000);
    return () => clearInterval(id);
  }, [ytBlocked, isPlaying]);

  return (
    <div ref={containerRef} className="relative w-full h-full overflow-hidden bg-black group">
      {/* YouTube iframe wrapper */}
      <div
        ref={wrapperRef}
        className="absolute inset-0 bg-black"
        style={{ width: '100%', height: '100%' }}
      />

      {/* 📱 Mobile Autoplay Blocked Overlay: shown when browser blocks autoplay */}
      {ytBlocked && isPlaying && !embedError && (
        <div className="absolute inset-0 z-40 bg-black/80 backdrop-blur-sm flex flex-col items-center justify-center text-center p-4">
          <div className="text-5xl mb-4 animate-bounce">🔊</div>
          <h3 className="text-white font-extrabold text-base mb-2">Tap to Start Music</h3>
          <p className="text-slate-400 text-xs mb-5 max-w-[220px] leading-relaxed">
            Your browser needs a tap to play audio. Everyone is already listening!
          </p>
          <button
            type="button"
            className="px-6 py-3 rounded-full bg-gradient-to-r from-cyan-500 to-blue-600 text-black font-extrabold text-sm shadow-lg shadow-cyan-500/40 active:scale-95 animate-pulse cursor-pointer"
            onClick={() => {
              setYtBlocked(false);
              clearBlockWatch();
              remoteLockUntilRef.current = Date.now() + 3000;
              lastReportedStateRef.current = 'play';
              const p = playerRef.current;
              try {
                // Align first, then start audio inside this tap: on mobile the tap is
                // the only moment the browser lets us play, so never lose it to a seek.
                const want = liveRoomTime();
                if (want !== null && want >= 3) {
                  joinStateRef.current = { videoId: currentVideoIdRef.current, settled: false, attempts: 0 };
                  joinStateRef.current.settled = reconcileJoin(p, want);
                }
                p?.playVideo?.();
              } catch {}
            }}
          >
            ▶ Play &amp; Sync Now
          </button>
        </div>
      )}

      {/* 🔄 Auto-Recovery Indicator: Shown when searching for playable audio version */}
      {isRecovering && (
        <div className="absolute inset-0 z-40 bg-[#060708]/90 backdrop-blur-md flex flex-col items-center justify-center text-center p-4">
          <div className="text-4xl mb-3 animate-spin">🔄</div>
          <h3 className="text-white font-bold text-sm sm:text-base mb-1">
            Switching to Playable Version...
          </h3>
          <p className="text-cyan-400 text-xs max-w-xs leading-relaxed">
            {trackTitle ? `Matching playable version for "${trackTitle}"` : 'Restricted track detected, swapping audio...'}
          </p>
        </div>
      )}

      {/* ⚠️ Embed Error Overlay: shown only if recovery failed and video can't be embedded */}
      {embedError !== null && !isRecovering && (
        <div className="absolute inset-0 z-30 bg-[#060708] flex flex-col items-center justify-center text-center p-4 sm:p-6">
          <div className="text-4xl mb-3 animate-bounce">🎧</div>
          <h3 className="text-white font-bold text-sm sm:text-base mb-1.5">
            Song Restricted by Owner
          </h3>
          <p className="text-slate-400 text-xs mb-4 max-w-xs leading-relaxed">
            Yeh song owner ne website par embed karna restrict kiya hai. Dusra song search karein ya skip karein!
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            {onSkipNext && (
              <button
                type="button"
                onClick={onSkipNext}
                className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-black font-extrabold text-xs transition-all shadow-lg shadow-cyan-500/25 active:scale-95 cursor-pointer"
              >
                ⏭️ Skip / Dismiss
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                const searchEl = document.querySelector('input[placeholder*="Search"]') as HTMLInputElement;
                if (searchEl) {
                  searchEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  searchEl.focus();
                }
              }}
              className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-cyan-300 font-bold text-xs transition-all border border-cyan-500/30 active:scale-95 cursor-pointer"
            >
              🔍 Search Another Song
            </button>
            <a
              href={`https://www.youtube.com/watch?v=${videoId}`}
              target="_blank"
              rel="noopener noreferrer"
              className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-white/70 font-medium text-xs transition-all border border-white/10"
            >
              Open on YouTube
            </a>
          </div>
        </div>
      )}

      {/* Top Bar Click Shield: Blocks YouTube title & channel link redirects (Desktop only) */}
      {!embedError && (
        <div
          className="hidden sm:block absolute top-0 left-0 right-16 h-14 z-20 pointer-events-auto bg-transparent"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          title="SyncBeat Player"
        />
      )}

      {/* Bottom-Right YouTube Logo & 'More Videos' Click Shield (Desktop only) */}
      {!embedError && (
        <div
          className="hidden sm:block absolute bottom-0 right-0 w-80 h-16 z-20 pointer-events-auto bg-transparent cursor-default"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        />
      )}

      {/* Full Screen Toggle Button */}
      {!embedError && (
        <button
          type="button"
          onClick={toggleFullscreen}
          title={isFullscreen ? 'Exit Full Screen' : 'Full Screen'}
          className="absolute top-2.5 right-2.5 z-30 p-2 rounded-xl bg-black/60 hover:bg-cyan-500/30 text-white/80 hover:text-cyan-300 border border-white/15 backdrop-blur-md transition-all active:scale-95 shadow-lg cursor-pointer"
        >
          {isFullscreen ? (
            <svg className="w-4 h-4 fill-none stroke-current stroke-2" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 9L4 4m0 0v5m0-5h5m6 6l5-5m0 0v5m0-5h-5m-6 6l-5 5m0 0v-5m0 5h5m6-6l5 5m0 0v-5m0 5h-5" />
            </svg>
          ) : (
            <svg className="w-4 h-4 fill-none stroke-current stroke-2" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 8V4m0 0h4M4 4l5 5m11-5h-4m4 0v4m0-4l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5l-5-5m5 5v-4m0 4h-4" />
            </svg>
          )}
        </button>
      )}

      {/* Paused Screen Overlay: Shields YouTube 'More Videos' grid & allows instant 1-click animated resume */}
      {!isPlaying && !embedError && (
        <div
          className="absolute inset-0 z-20 cursor-pointer flex flex-col items-center justify-center bg-black/60 backdrop-blur-[4px] transition-all duration-300 hover:bg-black/50 select-none group/pause"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            lastReportedStateRef.current = 'play';
            lastPlayCommandAtRef.current = Date.now();
            const p = playerRef.current;
            const cur = p?.getCurrentTime?.() ?? 0;
            // A player that never loaded sits at 0:00; resuming there would move the
            // whole room back to the start, so hop to where the room really paused.
            const roomPos = roomTimeRef?.current?.time ?? 0;
            const pos = cur < 1 && roomPos > 3 ? roomPos : cur;
            if (pos !== cur) {
              lastAnySeekAtRef.current = Date.now();
              try {
                p?.seekTo?.(pos, true);
              } catch {}
            }
            onPlay(pos);
            if (p?.playVideo) {
              p.playVideo();
            }
          }}
        >
          {/* Animated Ambient Pulse Rings */}
          <div className="relative flex items-center justify-center">
            <span className="absolute w-28 h-28 rounded-full bg-cyan-500/20 animate-ping opacity-75 pointer-events-none" />
            <span className="absolute w-24 h-24 rounded-full bg-gradient-to-tr from-cyan-500/30 to-blue-500/30 blur-md animate-pulse pointer-events-none" />

            {/* Glowing Play Icon Core */}
            <div className="relative w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-gradient-to-tr from-cyan-500 via-blue-500 to-indigo-600 text-white flex items-center justify-center shadow-[0_0_35px_rgba(6,182,212,0.6)] border-2 border-white/40 transform transition-all duration-300 group-hover/pause:scale-115 group-hover/pause:shadow-[0_0_50px_rgba(6,182,212,0.9)] active:scale-95">
              <svg className="w-8 h-8 sm:w-10 sm:h-10 ml-1 fill-current text-white drop-shadow-md" viewBox="0 0 24 24">
                <path d="M8 5v14l11-7z" />
              </svg>
            </div>
          </div>

          {/* Pause Status Indicator Badge */}
          <div className="mt-4 px-3.5 py-1 rounded-full bg-white/10 backdrop-blur-md border border-white/15 flex items-center gap-2 transform transition-transform group-hover/pause:scale-105">
            <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
            <span className="text-[11px] sm:text-xs font-bold text-white/90 tracking-wide uppercase">
              Paused • Tap to Play Together
            </span>
          </div>

          {trackTitle && (
            <p className="mt-1.5 text-xs text-white/50 max-w-[80%] truncate text-center font-medium">
              {trackTitle}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
