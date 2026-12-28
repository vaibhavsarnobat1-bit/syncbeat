import React, { useState, useEffect, useRef, useCallback, useMemo, memo } from 'react';
import { useRoute, useLocation } from 'wouter';
import { useGetRoom, type Track } from '@workspace/api-client-react';
import { useAuthStore, useRecentRoomsStore } from '@/lib/store';
import { authFetch, mediaStreamUrl } from '@/lib/authApi';
import { useWebSocket, fireOfflineTrackNotification, type RoomState, type RoomTrack } from '@/hooks/use-websocket';
import { YouTubePlayer, type PlayerControls } from '@/components/player/YouTubePlayer';
import { backgroundAudioManager } from '@/lib/backgroundAudioManager';
import {
  saveOfflineSongs,
  getAllOfflineSongs,
  deleteOfflineSong,
} from '@/lib/offlineAudioStorage';
import {
  Users, Send, Search, ArrowLeft, Loader2, Play, X,
  Music2, MessageCircle, SkipForward, Trash2,
  FolderOpen, Pause, Volume2, TrendingUp, LogOut, Plus,
  Sparkles, PhoneCall, Mic, MicOff, PhoneOff, ListMusic,
  Library, Globe, Flame, RefreshCw, Smartphone, Check,
  Video, VideoOff, Crown, Settings, Settings2
} from 'lucide-react';
import { shareOrCopy, copyToClipboard } from '@/lib/utils';
import { format } from 'date-fns';
import { motion, AnimatePresence } from 'framer-motion';
import { Music3DCanvas } from '@/components/3d/Music3DCanvas';
import { Reaction3DEmitter, Reaction3DItem } from '@/components/3d/Reaction3DEmitter';
import { Card3DTilt } from '@/components/3d/Card3DTilt';
import { TrackDeck } from '@/components/room/TrackDeck';
import { FlapText } from '@/components/room/FlapText';
import { ShareRoomTile } from '@/components/room/ShareRoomTile';

/** Nebula's home hue — everything else is expressed as a shift away from it. */
const BASE_HUE = 189;

const MOOD_RULES: { hue: number; words: string[] }[] = [
  { hue: 38, words: ['hindi', 'bollywood', 'punjabi', 't-series', 'arijit', 'diljit', 'aujla', 'desi', 'apna'] },
  { hue: 322, words: ['romantic', 'love', 'sad', 'heartbreak', 'acoustic', 'mood'] },
  { hue: 268, words: ['lofi', 'lo-fi', 'chill', 'slowed', 'reverb', 'study', 'sleep'] },
  { hue: 6, words: ['rock', 'metal', 'edm', 'remix', 'hardstyle', 'trap', 'anthem', 'party'] },
  { hue: 152, words: ['devotional', 'bhajan', 'mantra', 'aarti', 'krishna', 'shiva'] },
];

const MOOD_FALLBACK_HUES = [189, 205, 232, 268, 300, 332, 24, 46];

/** Picks a palette hue for the room from the track title — keywords first, then a stable hash. */
function moodHueFromTitle(title?: string): number {
  if (!title) return BASE_HUE;
  const t = title.toLowerCase();
  const rule = MOOD_RULES.find((r) => r.words.some((w) => t.includes(w)));
  if (rule) return rule.hue;
  let hash = 0;
  for (let i = 0; i < t.length; i++) hash = (hash * 31 + t.charCodeAt(i)) | 0;
  return MOOD_FALLBACK_HUES[Math.abs(hash) % MOOD_FALLBACK_HUES.length];
}

const FloatingNotes = memo(({ isPlaying }: { isPlaying: boolean }) => {
  if (!isPlaying) return null;
  const notes = ['🎵', '🎶', '🎼', '🎸', '🎹'];
  return (
    <div className="absolute inset-0 pointer-events-none overflow-hidden z-0">
      {[...Array(12)].map((_, i) => (
        <motion.div
          key={i}
          initial={{ opacity: 0, y: '100%', x: `${Math.random() * 100}%`, scale: 0.5 }}
          animate={{
            opacity: [0, 0.8, 0],
            y: '-10%',
            x: `${Math.random() * 100}%`,
            scale: Math.random() * 1.5 + 0.5,
            rotate: Math.random() * 360,
          }}
          transition={{
            duration: Math.random() * 4 + 4,
            repeat: Infinity,
            delay: Math.random() * 5,
            ease: 'linear',
          }}
          className="absolute bottom-0 text-2xl opacity-20 filter blur-[1px] text-cyan-400 mix-blend-screen"
        >
          {notes[Math.floor(Math.random() * notes.length)]}
        </motion.div>
      ))}
    </div>
  );
});

const REACTION_EMOJIS = ['🔥', '❤️', '😂', '🎵', '💜', '🎉', '👏', '😍'];

function VinylDisc({
  size = 110,
  className = '',
  labelColor = '#00d4d4',
  spinning = false,
}: {
  size?: number;
  className?: string;
  labelColor?: string;
  spinning?: boolean;
}) {
  return (
    <div className={`relative shrink-0 ${className}`} style={{ width: size, height: size }} aria-hidden="true">
      <div className={`absolute inset-0 rounded-full vinyl-grooves ${spinning ? 'animate-spin-slow' : ''}`}>
        <div className="absolute inset-0 rounded-full vinyl-reflection" />
      </div>
      <div
        className="absolute inset-0 m-auto rounded-full"
        style={{
          width: size * 0.34,
          height: size * 0.34,
          background: `linear-gradient(135deg, ${labelColor}, #16203a)`,
          border: '1px solid rgba(255,255,255,0.18)',
          boxShadow: `0 0 16px ${labelColor}55`,
        }}
      />
      <div
        className="absolute inset-0 m-auto rounded-full bg-[#030712]"
        style={{ width: Math.max(4, size * 0.06), height: Math.max(4, size * 0.06) }}
      />
    </div>
  );
}

type SearchResult = {
  videoId: string;
  title: string;
  thumbnail: string;
  duration: number;
  channel: string;
};

/** A song chosen from this device. `mediaId` is set once it has been uploaded for the room. */
type DeviceFile = {
  id?: string;
  name: string;
  url: string;
  duration?: number;
  mediaId?: string;
  size?: number;
  blob?: Blob;
  mime?: string;
};

const MAX_DEVICE_SONG_BYTES = 10 * 1024 * 1024;

function formatDuration(ms: number): string {
  if (!ms) return '';
  const secs = Math.floor(ms / 1000);
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

const SUGGESTED_SINGERS = [
  'Arijit Singh',
  'Diljit Dosanjh',
  'Ed Sheeran',
  'Shreya Ghoshal',
  'Atif Aslam',
  'Lata Mangeshkar',
];

const SUGGESTED_LANGUAGES = [
  { label: 'Hindi Hits', query: 'Hindi' },
  { label: 'Marathi Hits', query: 'Marathi' },
  { label: 'English Pop', query: 'English' },
  { label: 'Punjabi Beats', query: 'Punjabi' },
];

// Type for an Instagram trending song batch item
type InstaSong = { videoId: string; title: string; channel: string; thumbnail: string; badge: string };

// Fallback shown only if the API call fails (known-good IDs)
const INSTA_FALLBACK: InstaSong[][] = [
  [
    { videoId: 'W1S9AbHpWFY', title: 'Kesariya (Lyrics)', channel: 'Arijit Singh', thumbnail: 'https://img.youtube.com/vi/W1S9AbHpWFY/hqdefault.jpg', badge: '🔥 #1 Reels' },
    { videoId: 'cNI9akBV0TE', title: 'Channa Mereya', channel: 'Arijit Singh', thumbnail: 'https://img.youtube.com/vi/cNI9akBV0TE/hqdefault.jpg', badge: '❤️ Trending' },
    { videoId: 'JGwWNGJdvx8', title: 'Shape of You', channel: 'Ed Sheeran', thumbnail: 'https://img.youtube.com/vi/JGwWNGJdvx8/hqdefault.jpg', badge: '🌍 Global' },
    { videoId: 'OPf0YbXqDm0', title: 'Uptown Funk', channel: 'Bruno Mars', thumbnail: 'https://img.youtube.com/vi/OPf0YbXqDm0/hqdefault.jpg', badge: '🕺 Dance' },
    { videoId: 'YQHsXMglC9A', title: 'Hello', channel: 'Adele', thumbnail: 'https://img.youtube.com/vi/YQHsXMglC9A/hqdefault.jpg', badge: '🥺 Popular' },
    { videoId: 'IJq0yyWug1k', title: 'Tum Hi Ho', channel: 'Arijit Singh', thumbnail: 'https://img.youtube.com/vi/IJq0yyWug1k/hqdefault.jpg', badge: '❤️ Most Played' },
    { videoId: 'H5v3kku4y6Q', title: 'Galliyan', channel: 'Ankit Tiwari', thumbnail: 'https://img.youtube.com/vi/H5v3kku4y6Q/hqdefault.jpg', badge: '🎧 Chill' },
    { videoId: 'kJQP7kiw5Fk', title: 'Despacito', channel: 'Luis Fonsi', thumbnail: 'https://img.youtube.com/vi/kJQP7kiw5Fk/hqdefault.jpg', badge: '🌎 Global' },
    { videoId: 'RgKAFK5djSk', title: 'See You Again', channel: 'Wiz Khalifa', thumbnail: 'https://img.youtube.com/vi/RgKAFK5djSk/hqdefault.jpg', badge: '❤️ Popular' },
    { videoId: '2gcsgfzqN8k', title: 'Zingaat', channel: 'Ajay-Atul', thumbnail: 'https://img.youtube.com/vi/2gcsgfzqN8k/hqdefault.jpg', badge: '🎉 Hot' },
  ],
];

/** Always show at least 10 Reels songs: API results first, deduped, padded from the fallback. */
const INSTA_MIN_COUNT = 10;
function ensureInstaCount(batches: InstaSong[][]): InstaSong[][] {
  const flat: InstaSong[] = [];
  const seen = new Set<string>();
  const push = (s: InstaSong) => {
    if (!s?.videoId || seen.has(s.videoId)) return;
    seen.add(s.videoId);
    flat.push(s);
  };
  for (const b of batches) for (const s of b) push(s);
  for (const b of INSTA_FALLBACK) {
    if (flat.length >= INSTA_MIN_COUNT) break;
    for (const s of b) push(s);
  }
  return [flat];
}

const MUSIC_APPS = [
  {
    id: 'device',
    name: 'Device Song',
    emoji: '📱',
    color: '#00d4d4',
    desc: 'Select audio and MP3 songs from your phone storage — the whole room hears them',
    songs: [] as Array<{ title: string; artist: string; videoId: string; thumbnail: string; duration: number }>,
  },
];

// YouTube Trending fallback (shown when API data not loaded)
const YOUTUBE_TRENDING_SONGS: Array<{ videoId: string; title: string; channel: string; thumbnail: string; badge: string }> = [
  { videoId: 'OPf0YbXqDm0', title: 'Uptown Funk', channel: 'Bruno Mars', thumbnail: 'https://img.youtube.com/vi/OPf0YbXqDm0/hqdefault.jpg', badge: '▶ #1 Today' },
  { videoId: 'BddP6PYo2gs', title: 'Kesariya', channel: 'Arijit Singh', thumbnail: 'https://img.youtube.com/vi/BddP6PYo2gs/hqdefault.jpg', badge: '🔥 Trending' },
  { videoId: 'JGwWNGJdvx8', title: 'Shape of You', channel: 'Ed Sheeran', thumbnail: 'https://img.youtube.com/vi/JGwWNGJdvx8/hqdefault.jpg', badge: '📈 Rising' },
  { videoId: '2gcsgfzqN8k', title: 'Zingaat', channel: 'Ajay-Atul', thumbnail: 'https://img.youtube.com/vi/2gcsgfzqN8k/hqdefault.jpg', badge: '🎉 Hot' },
  { videoId: 'QtXby3twMmI', title: 'Adventure of a Lifetime', channel: 'Coldplay', thumbnail: 'https://img.youtube.com/vi/QtXby3twMmI/hqdefault.jpg', badge: '🌍 Global' },
  { videoId: 'YQHsXMglC9A', title: 'Hello', channel: 'Adele', thumbnail: 'https://img.youtube.com/vi/YQHsXMglC9A/hqdefault.jpg', badge: '🥺 Popular' },
  { videoId: 'IJq0yyWug1k', title: 'Tum Hi Ho', channel: 'Arijit Singh', thumbnail: 'https://img.youtube.com/vi/IJq0yyWug1k/hqdefault.jpg', badge: '❤️ Most Played' },
  { videoId: 'H5v3kku4y6Q', title: 'Galliyan', channel: 'Ankit Tiwari', thumbnail: 'https://img.youtube.com/vi/H5v3kku4y6Q/hqdefault.jpg', badge: '🎧 Chill' },
  { videoId: 'kJQP7kiw5Fk', title: 'Despacito', channel: 'Luis Fonsi', thumbnail: 'https://img.youtube.com/vi/kJQP7kiw5Fk/hqdefault.jpg', badge: '🌎 Global' },
  { videoId: 'RgKAFK5djSk', title: 'See You Again', channel: 'Wiz Khalifa', thumbnail: 'https://img.youtube.com/vi/RgKAFK5djSk/hqdefault.jpg', badge: '❤️ Popular' },
];

// Always show 10 suggestions: API results first, padded with the known-good fallback list
const TRENDING_SUGGESTION_COUNT = 10;
function buildTrendingList(apiSongs: SearchResult[]): Array<{ videoId: string; title: string; channel: string; thumbnail: string; badge: string }> {
  const list: Array<{ videoId: string; title: string; channel: string; thumbnail: string; badge: string }> = [];
  const seen = new Set<string>();
  for (const s of apiSongs) {
    if (!s.videoId || seen.has(s.videoId)) continue;
    seen.add(s.videoId);
    list.push({ videoId: s.videoId, title: s.title, channel: s.channel, thumbnail: s.thumbnail, badge: '▶ Trending' });
    if (list.length >= TRENDING_SUGGESTION_COUNT) return list;
  }
  for (const s of YOUTUBE_TRENDING_SONGS) {
    if (list.length >= TRENDING_SUGGESTION_COUNT) break;
    if (seen.has(s.videoId)) continue;
    seen.add(s.videoId);
    list.push(s);
  }
  return list;
}

export default function RoomPage() {
  const [, params] = useRoute('/room/:inviteCode');
  const inviteCode = params?.inviteCode;
  const [, setLocation] = useLocation();
  const { user } = useAuthStore();
  const { addRoom } = useRecentRoomsStore();

  const [query, setQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searchDeviceHits, setSearchDeviceHits] = useState<DeviceFile[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [showResults, setShowResults] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const [copied, setCopied] = useState(false);
  const [showChat, setShowChat] = useState(true); // Mobile overlay toggle
  const [showMembers, setShowMembers] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [sidebarTab, setSidebarTab] = useState<'chat' | 'spotify'>('chat');
  const [trendingSongs, setTrendingSongs] = useState<SearchResult[]>([]);
  const [syncNote, setSyncNote] = useState<string | null>(null);
  // 3D Reaction state
  const [active3DReactions, setActive3DReactions] = useState<Reaction3DItem[]>([]);

  const handleSend3DReaction = (emoji: string) => {
    const newReaction: Reaction3DItem = {
      id: Math.random().toString(36).substring(2, 9),
      emoji,
      xPct: Math.random() * 70 + 15,
      scale: Math.random() * 0.8 + 0.8,
      rotation: (Math.random() - 0.5) * 40,
      duration: Math.random() * 2 + 3,
    };
    setActive3DReactions((prev) => [...prev.slice(-15), newReaction]);
    send({ type: 'reaction', emoji });
  };

  // Instagram Trending — fetched dynamically from API
  const [instaBatches, setInstaBatches] = useState<InstaSong[][]>(INSTA_FALLBACK);
  const [instaBatch, setInstaBatch] = useState(0);
  const [instaRefreshing, setInstaRefreshing] = useState(false);
  const [instaLoading, setInstaLoading] = useState(true);

  // Trending tab switcher: youtube | instagram
  const [trendingTab, setTrendingTab] = useState<'youtube' | 'instagram'>('youtube');

  // Music App Picker
  const [showAppPicker, setShowAppPicker] = useState(false);
  const [selectedApp, setSelectedApp] = useState<string | null>(null);
  const [appSongs, setAppSongs] = useState<typeof MUSIC_APPS[0]['songs']>([]);
  const [addedSongs, setAddedSongs] = useState<Set<string>>(new Set());
  
  // Voice & Video Call State
  const [inVoice, setInVoice] = useState(false);
  const [micMuted, setMicMuted] = useState(false);
  const [videoEnabled, setVideoEnabled] = useState(false);
  const [activeSpeakers, setActiveSpeakers] = useState<string[]>([]);
  const [micVolume, setMicVolume] = useState<number>(0);
  const [voiceError, setVoiceError] = useState<string | null>(null);

  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const animFrameRef = useRef<number | null>(null);

  // Spotify Playlist Import Simulation State
  const [spotifyUrl, setSpotifyUrl] = useState('');
  const [importStatus, setImportStatus] = useState<'idle' | 'analyzing' | 'matching' | 'queueing' | 'success'>('idle');
  const [importProgress, setImportProgress] = useState(0);

  // Device Songs: kept in IndexedDB so they play with no internet, and uploaded to the
  // room so every member hears the same file.
  const [localFiles, setLocalFiles] = useState<DeviceFile[]>([]);
  const [localAudioEl] = useState(() => (typeof Audio !== 'undefined' ? new Audio() : null));
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [deviceBusy, setDeviceBusy] = useState<string | null>(null);
  const [deviceNote, setDeviceNote] = useState<string | null>(null);
  const [showMobileFileGuide, setShowMobileFileGuide] = useState(false);
  const localFileInputRef = useRef<HTMLInputElement>(null);
  const playerControlRef = useRef<PlayerControls | null>(null);

  const chatScrollRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLDivElement>(null);
  const membersRef = useRef<HTMLDivElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const playerGetTimeRef = useRef<(() => number) | null>(null);
  // Freshest known shared position — lets a listener who joins mid-song start at the right spot
  const roomTimeRef = useRef<{ time: number; at: number } | null>(null);

  // Automatically load all offline saved songs from IndexedDB on startup
  useEffect(() => {
    getAllOfflineSongs()
      .then((saved) => {
        if (saved && saved.length > 0) {
          setLocalFiles(
            saved.map((s) => ({
              id: s.id,
              name: s.name,
              url: s.url || '',
              size: s.size,
              blob: s.blob,
              mime: s.type,
            }))
          );
        }
      })
      .catch((err) => console.warn('[OfflineStorage] Error loading offline songs:', err));
  }, []);

  const { data: initialRoom, isLoading, error } = useGetRoom(inviteCode || '', {
    // @ts-ignore
    query: { enabled: !!inviteCode },
  });

  const {
    isConnected,
    wsError,
    roomClosed,
    room,
    members,
    messages,
    queue,
    history,
    reactions,
    remotePlayerState,
    voiceStates,
    send,
  } = useWebSocket(inviteCode);

  const fallbackRoom = useMemo<RoomState>(() => ({
    id: inviteCode || 'room',
    name: 'Listening Room',
    inviteCode: inviteCode || '',
    hostUserId: user?.userId || '',
    memberCount: members.length || 1,
    currentTrack: null,
    queue: [],
    history: [],
    isPlaying: false,
    currentTime: 0,
  }), [inviteCode, user?.userId, members.length]);

  const activeRoom = (room || (initialRoom as unknown as RoomState) || fallbackRoom) as RoomState;
  const isHost = activeRoom?.hostUserId === user?.userId;

  // Keep the join anchor current so a late-joining player can seek to the live position
  useEffect(() => {
    roomTimeRef.current = { time: activeRoom.currentTime || 0, at: Date.now() };
  }, [activeRoom.currentTime, activeRoom.currentTrack?.videoId, activeRoom.isPlaying]);
   const hostOnline = members.some((m) => m.userId === activeRoom.hostUserId);
   const myControl = isHost || (hostOnline && members.some((m) => m.userId === user?.userId && (m.canChangeSong || m.canPause)));
  const myCanPause = isHost || (hostOnline && members.some((m) => m.userId === user?.userId && m.canPause));
  const myCanChangeSong = isHost || (hostOnline && members.some((m) => m.userId === user?.userId && m.canChangeSong));
  // Server closes the socket with this message when the room id no longer resolves,
  // which is the one case where retrying sync is pointless instead of just slow.
  const roomGone = !!wsError && /room not found/i.test(wsError);

  // A Device Song is any track whose bytes came from a member's phone instead of YouTube
  const deviceTrack = activeRoom.currentTrack?.source === 'device' ? activeRoom.currentTrack : null;
  const deviceMediaId = deviceTrack?.mediaId || '';
  const deviceSrcRef = useRef<string>('');

  // Room palette drifts to match whatever is playing
  const moodHue = useMemo(() => moodHueFromTitle(activeRoom.currentTrack?.title), [activeRoom.currentTrack?.title]);
  // Chat shows only what humans typed — track events live in the On Deck stack.
  // Deduped because a reconnect can deliver the same message via room_state and chat.
  const humanMessages = useMemo(() => {
    const seen = new Set<string>();
    return messages.filter((m) => {
      if (m.isSystem || seen.has(m.id)) return false;
      seen.add(m.id);
      return true;
    });
  }, [messages]);

  // Badge counts only what arrived while the chat was out of sight
  const [unreadMsgs, setUnreadMsgs] = useState(0);
  const seenMsgCountRef = useRef(humanMessages.length);
  useEffect(() => {
    const arrived = humanMessages.length - seenMsgCountRef.current;
    seenMsgCountRef.current = humanMessages.length;
    if (arrived > 0 && !showChat) {
      const fromOthers = humanMessages.slice(-arrived).filter((m) => m.userId !== user?.userId).length;
      if (fromOthers > 0) setUnreadMsgs((u) => u + fromOthers);
    }
  }, [humanMessages, showChat, user?.userId]);
  useEffect(() => {
    if (showChat) setUnreadMsgs(0);
  }, [showChat]);

  // Broadcast local Voice & Video state (Mic ON/OFF, Cam ON/OFF) to all group members
  useEffect(() => {
    if (!isConnected) return;
    send({
      type: 'voice_state',
      inVoice,
      micMuted,
      videoEnabled,
    });
  }, [inVoice, micMuted, videoEnabled, isConnected, send]);

  const addedRoomRef = useRef<string | null>(null);
  useEffect(() => {
    if (!user || !inviteCode) return;
    if (addedRoomRef.current !== inviteCode) {
      addedRoomRef.current = inviteCode;
      addRoom(inviteCode, activeRoom.name || 'Listening Room');
    }
  }, [user, inviteCode, addRoom, activeRoom.name]);

  // Online / Offline tracking & automatic friend YouTube alert
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
    };

    const handleOffline = () => {
      setIsOnline(false);
      // If a song is in the room and it's a YouTube track, send notification
      if (activeRoom?.currentTrack) {
        fireOfflineTrackNotification(
          'Your friend',
          activeRoom.currentTrack.title,
          activeRoom.name
        );
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [activeRoom?.currentTrack, activeRoom?.name]);

  useEffect(() => {
    if (chatScrollRef.current) chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
  }, [humanMessages, sidebarTab]);

  // Close search on outside click
  useEffect(() => {
    function onClickOutside(e: MouseEvent) {
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) setShowResults(false);
      if (membersRef.current && !membersRef.current.contains(e.target as Node)) setShowMembers(false);
    }
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, []);

  // Redirect if room was closed by host
  useEffect(() => {
    if (roomClosed) {
      alert('This room was closed by the host.');
      setLocation('/lobby');
    }
  }, [roomClosed]);

  useEffect(() => {
    if (isConnected) setSyncNote(null);
  }, [isConnected]);

  // Fetch trending songs on mount
  useEffect(() => {
    fetch('/api/search/trending')
      .then((r) => r.json())
      .then((d) => setTrendingSongs(d.results || []))
      .catch(() => {});
  }, []);

  // Function to fetch fresh Instagram trending data
  // `showLoader: false` = background auto-refresh, so the list never blinks on mobile.
  const fetchInsta = (showLoader = true) => {
    if (showLoader) setInstaLoading(true);
    fetch('/api/search/insta-trending')
      .then((r) => r.json())
      .then((d) => {
        if (d.batches && d.batches.length > 0) {
          setInstaBatches(ensureInstaCount(d.batches));
          setInstaBatch(0);
        }
      })
      .catch(() => {})
      .finally(() => setInstaLoading(false));
  };

  // Fetch Instagram trending dynamically so videos are always available
  useEffect(() => {
    fetchInsta();
  }, []);

  // Auto-refresh Instagram trending every 1 minute (60,000 ms), without a page reload
  useEffect(() => {
    const interval = setInterval(() => {
      fetchInsta(false);
    }, 60000);
    return () => clearInterval(interval);
  }, []);

  const manualRefreshInsta = () => {
    setInstaRefreshing(true);
    fetchInsta();
    setTimeout(() => setInstaRefreshing(false), 800);
  };

  const openAppPicker = () => {
    setSelectedApp(null);
    setAppSongs([]);
    setAddedSongs(new Set());
    setShowAppPicker(true);
  };

  const selectMusicApp = (appId: string) => {
    const app = MUSIC_APPS.find((a) => a.id === appId);
    if (!app) return;
    if (appId === 'device') {
      localFileInputRef.current?.click();
      setShowAppPicker(false);
      return;
    }
    setSelectedApp(appId);
    setAppSongs(app.songs);
  };

  const addAppSongToQueue = (song: typeof MUSIC_APPS[0]['songs'][0]) => {
    send({
      type: 'queue_add',
      videoId: song.videoId,
      title: song.title,
      thumbnail: song.thumbnail,
      duration: song.duration,
    });
    setAddedSongs((prev) => new Set(prev).add(song.videoId));
  };

  // Real Microphone & Webcam Video Capture Engine
  useEffect(() => {
    if (!inVoice) {
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((track) => track.stop());
        mediaStreamRef.current = null;
      }
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
      setMicVolume(0);
      setVoiceError(null);
      setActiveSpeakers([]);
      return;
    }

    let isSubscribed = true;

    async function initMediaStream() {
      try {
        setVoiceError(null);
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('Microphone and Camera access are not supported in this browser environment.');
        }

        // Clean up previous stream tracks if toggling video
        if (mediaStreamRef.current) {
          mediaStreamRef.current.getTracks().forEach((t) => t.stop());
          mediaStreamRef.current = null;
        }

        const constraints: MediaStreamConstraints = {
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          video: videoEnabled ? { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' } : false,
        };

        const stream = await navigator.mediaDevices.getUserMedia(constraints);

        if (!isSubscribed) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        mediaStreamRef.current = stream;

        // Apply current mic mute state to tracks
        stream.getAudioTracks().forEach((t) => {
          t.enabled = !micMuted;
        });

        // Setup WebAudio Analyser for Real Mic Level Metering
        const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
        if (AudioContextClass) {
          const audioCtx = new AudioContextClass();
          audioCtxRef.current = audioCtx;

          const source = audioCtx.createMediaStreamSource(stream);
          const analyser = audioCtx.createAnalyser();
          analyser.fftSize = 256;
          source.connect(analyser);

          const dataArray = new Uint8Array(analyser.frequencyBinCount);
          let lastVolUpdate = 0;

          const checkVolume = () => {
            if (!isSubscribed || !audioCtxRef.current) return;
            analyser.getByteFrequencyData(dataArray);

            let sum = 0;
            for (let i = 0; i < dataArray.length; i++) {
              sum += dataArray[i];
            }
            const average = sum / dataArray.length;
            const normalizedVol = Math.min(100, Math.round((average / 128) * 100));

            const now = Date.now();
            if (now - lastVolUpdate > 100) {
              lastVolUpdate = now;
              setMicVolume(normalizedVol);
            }

            // Active speaker detection based on actual microphone audio input
            const isSpeakingNow = normalizedVol > 10 && !micMuted;
            if (user?.userId) {
              setActiveSpeakers((prev) => {
                if (isSpeakingNow && !prev.includes(user.userId)) {
                  return [...prev, user.userId];
                } else if (!isSpeakingNow && prev.includes(user.userId)) {
                  return prev.filter((id) => id !== user.userId);
                }
                return prev;
              });
            }

            animFrameRef.current = requestAnimationFrame(checkVolume);
          };

          checkVolume();
        }
      } catch (err: any) {
        console.error('[Voice/Video] Media access error:', err);
        if (isSubscribed) {
          setVoiceError(err.message || 'Microphone/Camera permission was denied or device was not found.');
        }
      }
    }

    initMediaStream();

    return () => {
      isSubscribed = false;
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((track) => track.stop());
        mediaStreamRef.current = null;
      }
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    };
  }, [inVoice, videoEnabled, user?.userId]);

  // Sync mute state with mediaStream tracks
  useEffect(() => {
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getAudioTracks().forEach((t) => {
        t.enabled = !micMuted;
      });
    }
  }, [micMuted]);

  // Device Song playback: one <audio> element driven entirely by room state, so the
  // uploader and everyone else follow the same play/pause/seek signals.
  useEffect(() => {
    if (!localAudioEl) return;
    if (!deviceMediaId) {
      localAudioEl.pause();
      setAudioBlocked(false);
      return;
    }
    // Always stream the shared copy from the server. Switching between a local
    // blob URL and the stream URL mid-playback was stopping the audio after ~1s.
    const src = mediaStreamUrl(inviteCode || '', deviceMediaId);
    if (deviceSrcRef.current !== src) {
      deviceSrcRef.current = src;
      localAudioEl.src = src;
    }
    if (activeRoom.isPlaying) {
      localAudioEl.play().then(() => setAudioBlocked(false)).catch(() => {
        setAudioBlocked(true);
      });
    } else {
      localAudioEl.pause();
      setAudioBlocked(false);
    }
  }, [localAudioEl, deviceMediaId, inviteCode, localFiles, activeRoom.isPlaying]);

  // Global user interaction listener to unblock mobile autoplay for Device songs
  useEffect(() => {
    const handleUserInteraction = () => {
      if (localAudioEl && activeRoom?.isPlaying && deviceMediaId && localAudioEl.paused) {
        localAudioEl.play().then(() => setAudioBlocked(false)).catch(() => {});
      }
    };
    window.addEventListener('click', handleUserInteraction);
    window.addEventListener('touchstart', handleUserInteraction);
    return () => {
      window.removeEventListener('click', handleUserInteraction);
      window.removeEventListener('touchstart', handleUserInteraction);
    };
  }, [localAudioEl, activeRoom?.isPlaying, deviceMediaId]);

  // Bounded auto-retry instead of the old "Tap to Start Sound" button: mobile autoplay
  // is unblocked by any gesture (handled above), and this keeps trying silently otherwise.
  useEffect(() => {
    if (!audioBlocked || !localAudioEl) return;
    let tries = 0;
    const id = setInterval(() => {
      tries += 1;
      localAudioEl.play().then(() => setAudioBlocked(false)).catch(() => {
        if (tries >= 6) clearInterval(id);
      });
    }, 700);
    return () => clearInterval(id);
  }, [audioBlocked, localAudioEl]);

  useEffect(() => {
    if (!localAudioEl || !deviceMediaId || !remotePlayerState) return;
    const stamp = remotePlayerState.timestamp || Date.now();
    const latency = Math.max(0, (Date.now() - stamp) / 1000);
    const sent = remotePlayerState.currentTime || 0;
    const target = sent + (latency < 2 ? latency : 0);
    const seekTo = (sec: number) => {
      try {
        localAudioEl.currentTime = sec;
      } catch {}
    };
    try {
      if (remotePlayerState.action === 'pause') {
        localAudioEl.pause();
        setAudioBlocked(false);
        if (Math.abs(localAudioEl.currentTime - sent) > 0.5) seekTo(sent);
      } else if (remotePlayerState.action === 'play') {
        if (Math.abs(localAudioEl.currentTime - target) > 1.2) seekTo(target);
        localAudioEl.play().then(() => setAudioBlocked(false)).catch(() => setAudioBlocked(true));
      } else if (remotePlayerState.action === 'seek') {
        seekTo(sent);
      } else if (remotePlayerState.action === 'sync_tick' && !isHost) {
        if (!localAudioEl.paused && Math.abs(localAudioEl.currentTime - target) > 4.0) seekTo(target);
      }
    } catch {}
  }, [localAudioEl, deviceMediaId, remotePlayerState, isHost]);

  const runSearch = useCallback(async (q: string) => {
    const needle = q.trim().toLowerCase();
    if (!needle) {
      setSearchResults([]);
      setSearchDeviceHits([]);
      setShowResults(false);
      return;
    }
    // Room ke Device Songs bhi search me aayein — case-insensitive, partial word match
    const tokens = needle.split(/\s+/).filter(Boolean);
    setSearchDeviceHits(
      localFiles.filter((f) => {
        const haystack = f.name.toLowerCase().replace(/[_\-]+/g, ' ');
        return tokens.every((t) => haystack.includes(t));
      })
    );
    setIsSearching(true);
    setShowResults(true);
    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
      const data = await res.json();
      setSearchResults(data.results || []);
    } catch {
      setSearchResults([]);
    } finally {
      setIsSearching(false);
    }
  }, [localFiles]);

  const handleQueryChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setQuery(val);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (val.trim().length >= 2) debounceRef.current = setTimeout(() => runSearch(val), 500);
    else {
      setSearchResults([]);
      setShowResults(false);
    }
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (debounceRef.current) clearTimeout(debounceRef.current);
    runSearch(query);
  };

  const handleSelectResult = (result: SearchResult, action: 'play' | 'queue' = 'play') => {
    if (action === 'queue') {
      send({
        type: 'queue_add',
        videoId: result.videoId,
        title: result.title,
        thumbnail: result.thumbnail,
        duration: result.duration,
      });
    } else {
      if (!myCanChangeSong) return;
      // ⚡ INSTANT LOCAL TRIGGER: don't wait for server roundtrip
      try {
        playerControlRef.current?.playVideo();
        backgroundAudioManager.startKeepAlive();
      } catch {}
      const delivered = send({
        type: 'track_change',
        videoId: result.videoId,
        title: result.title,
        thumbnail: result.thumbnail,
        duration: result.duration,
      });
      setSyncNote(delivered ? null : 'Song held until sync returns');
      setQuery('');
      setSearchResults([]);
      setSearchDeviceHits([]);
      setShowResults(false);
    }
  };

  const handleQueueSkip = () => { if (!myCanChangeSong) return; send({ type: 'queue_skip' }); };
  const handleQueueRemove = (videoId: string) => { if (!myCanChangeSong) return; send({ type: 'queue_remove', videoId }); };
  const handleReaction = (emoji: string) => send({ type: 'reaction', emoji });

  // 🔄 Automatic Error 150/101 Recovery Engine:
  // If YouTube blocks embedding of an official video (e.g. Sony Music / VEVO),
  // this automatically finds and hot-swaps to the playable lyrical/audio version!
  const [isFindingFallback, setIsFindingFallback] = useState(false);
  const fallbackAttemptsRef = useRef<Set<string>>(new Set());

  const handleAutoFallback = useCallback(async (failedTitle: string, failedVideoId: string) => {
    if (!failedTitle) return;
    if (fallbackAttemptsRef.current.has(failedVideoId)) return;
    fallbackAttemptsRef.current.add(failedVideoId);

    setIsFindingFallback(true);
    try {
      const res = await fetch(`/api/search/fallback?title=${encodeURIComponent(failedTitle)}&exclude=${encodeURIComponent(failedVideoId)}`);
      const data = await res.json();
      if (data.results && data.results.length > 0) {
        const replacement = data.results[0];
        console.log('[Fallback] Auto-recovering with playable version:', replacement.title);
        send({
          type: 'track_change',
          videoId: replacement.videoId,
          title: replacement.title,
          thumbnail: replacement.thumbnail,
          duration: replacement.duration,
        });
      } else {
        console.warn('[Fallback] No alternative versions found for:', failedTitle);
      }
    } catch (err) {
      console.error('[Fallback] Auto-recovery request failed:', err);
    } finally {
      setIsFindingFallback(false);
    }
  }, [send]);

  const handleTogglePlayback = () => {
    if (!activeRoom?.currentTrack) return;
    if (!myCanPause) return;
    const usingDevice = activeRoom.currentTrack.source === 'device';
    const roomPos = activeRoom.currentTime || 0;
    const localPos = usingDevice
      ? (localAudioEl?.currentTime ?? roomPos)
      : playerGetTimeRef.current
        ? playerGetTimeRef.current()
        : roomPos;
    // A player that never loaded (blocked/aborted start) reports 0:00. Resuming from
    // there would drag the whole room back to the start, so hop to the real position.
    const staleAtZero = !usingDevice && localPos < 1 && roomPos > 3;
    const curTime = staleAtZero ? roomPos : localPos;
    // Device songs: trust the local <audio> element. Room state lags a broadcast,
    // so it made the first pause tap a no-op.
    const shouldPause = usingDevice && localAudioEl ? !localAudioEl.paused : activeRoom.isPlaying;
    if (shouldPause) {
      // ⚡ INSTANT 0ms PAUSE ON LOCAL DEVICE
      if (usingDevice) localAudioEl?.pause();
      else playerControlRef.current?.pauseVideo();
      backgroundAudioManager.stopKeepAlive();
      send({ type: 'pause', currentTime: curTime });
    } else {
      // ⚡ INSTANT 0ms PLAY ON LOCAL DEVICE
      if (usingDevice) {
        void localAudioEl?.play().catch(() => {});
      } else {
        if (staleAtZero) playerControlRef.current?.seekTo(roomPos);
        playerControlRef.current?.playVideo();
      }
      backgroundAudioManager.startKeepAlive();
      send({ type: 'play', currentTime: curTime });
    }
  };

  // Sync background audio keep-alive and lock screen controls with room playback
  useEffect(() => {
    if (!activeRoom?.currentTrack) {
      backgroundAudioManager.stopKeepAlive();
      return;
    }
    if (activeRoom.isPlaying) {
      backgroundAudioManager.startKeepAlive();
      backgroundAudioManager.updateMediaSession({
        title: activeRoom.currentTrack.title,
        artist: deviceTrack ? 'Device Song · Shared with the room' : 'SyncBeat Live Sync',
        artworkUrl: activeRoom.currentTrack.thumbnail,
        isPlaying: true,
        onPlay: handleTogglePlayback,
        onPause: handleTogglePlayback,
        onNext: handleQueueSkip,
      });
    } else {
      backgroundAudioManager.stopKeepAlive();
      backgroundAudioManager.updateMediaSession({
        title: activeRoom.currentTrack.title,
        artist: deviceTrack ? 'Device Song · Shared with the room' : 'SyncBeat Live Sync (Paused)',
        artworkUrl: activeRoom.currentTrack.thumbnail,
        isPlaying: false,
        onPlay: handleTogglePlayback,
        onPause: handleTogglePlayback,
      });
    }
  }, [activeRoom?.isPlaying, activeRoom?.currentTrack?.title, activeRoom?.currentTrack?.videoId]);

  // Continuous Zero-Drift Heartbeat: Host broadcasts real-time timestamp every 6s for alignment without stutter
  useEffect(() => {
    if (!isHost || !activeRoom?.isPlaying || !activeRoom?.currentTrack || !isConnected) return;

    const interval = setInterval(() => {
      const cur = deviceTrack && localAudioEl ? localAudioEl.currentTime : playerGetTimeRef.current?.();
      if (typeof cur === 'number' && cur > 0) {
        send({ type: 'sync_tick', currentTime: cur, timestamp: Date.now() });
      }
    }, 6000);

    return () => clearInterval(interval);
  }, [isHost, activeRoom?.isPlaying, activeRoom?.currentTrack, isConnected, send, deviceTrack, localAudioEl]);

  const uploadDeviceSong = async (file: DeviceFile): Promise<string | null> => {
    if (file.mediaId) return file.mediaId;
    if (!inviteCode) return null;
    if (!file.blob) {
      setDeviceNote('This song is no longer on this device — add it again');
      return null;
    }
    if ((file.size ?? file.blob.size) > MAX_DEVICE_SONG_BYTES) {
      setDeviceNote('Songs over 10 MB are too big to share — pick a smaller file');
      return null;
    }
    setDeviceBusy(file.name);
    setDeviceNote(null);
    try {
      const res = await authFetch(
        `/api/rooms/${encodeURIComponent(inviteCode)}/media?title=${encodeURIComponent(file.name)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': file.mime || 'audio/mpeg' },
          body: file.blob,
        }
      );
      if (!res.ok) {
        // Surface the real reason instead of one generic line.
        let detail = '';
        try {
          const body = await res.json();
          detail = String((body as { error?: string })?.error || '');
        } catch {}
        setDeviceNote(
          res.status === 413
            ? 'That song is above the 10 MB share limit'
            : `Upload failed (${res.status})${detail ? ` — ${detail}` : ' — please try again'}`
        );
        return null;
      }
      const meta = (await res.json()) as { id?: string };
      const newId = meta.id;
      if (!newId) {
        setDeviceNote('Upload failed — the server did not confirm the song. Please try again.');
        return null;
      }
      setLocalFiles((prev) => prev.map((f) => (f.id === file.id ? { ...f, mediaId: newId } : f)));
      return newId;
    } catch {
      setDeviceNote('Sharing a Device Song needs internet — reconnect and try again');
      return null;
    } finally {
      setDeviceBusy(null);
    }
  };

  /** Plays a device song for the whole room: instantly here, then broadcast as the room track. */
  const playDeviceSong = async (file: DeviceFile) => {
    if (!myCanChangeSong) return;
    if (!localAudioEl) return;
    const mediaId = await uploadDeviceSong(file);
    if (!mediaId) return;
    const src = mediaStreamUrl(inviteCode || '', mediaId);
    deviceSrcRef.current = src;
    localAudioEl.src = src;
    try {
      localAudioEl.currentTime = 0;
    } catch {}
    void localAudioEl.play().catch(() => {});
    backgroundAudioManager.startKeepAlive();
    const delivered = send({
      type: 'track_change',
      videoId: mediaId,
      title: file.name,
      source: 'device',
      mediaId,
      duration: file.duration || 0,
    });
    setSyncNote(delivered ? null : 'Song held until sync returns');
  };

  const handleLocalFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    try {
      // Keep a local copy in IndexedDB, then share a copy with the room
      const saved = await saveOfflineSongs(files);
      const newItems: DeviceFile[] = saved.map((s) => ({
        id: s.id,
        name: s.name,
        url: s.url || '',
        size: s.size,
        blob: s.blob,
        mime: s.type,
      }));
      setLocalFiles((prev) => [...prev, ...newItems]);
      for (const item of newItems) await uploadDeviceSong(item);
    } catch (err) {
      console.warn('[OfflineStorage] Error saving offline files:', err);
    }
    e.target.value = '';
  };

  // 🎵 Web Share Target: receive audio file shared from Music app via Service Worker
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const handleSWMessage = async (event: MessageEvent) => {
      if (event.data?.type !== 'SHARED_AUDIO_FILE') return;
      const { name, mimeType, buffer } = event.data as { type: string; name: string; mimeType: string; buffer: ArrayBuffer };
      if (!buffer) return;
      try {
        const blob = new Blob([buffer], { type: mimeType || 'audio/mpeg' });
        const file = new File([blob], name, { type: mimeType || 'audio/mpeg' });
        const saved = await saveOfflineSongs([file]);
        const newItems: DeviceFile[] = saved.map((s) => ({
          id: s.id,
          name: s.name,
          url: s.url || '',
          size: s.size,
          blob: s.blob,
          mime: s.type,
        }));
        setLocalFiles((prev) => [...prev, ...newItems]);
        for (const item of newItems) await uploadDeviceSong(item);
      } catch (err) {
        console.warn('[ShareTarget] Error processing shared audio:', err);
      }
    };
    navigator.serviceWorker.addEventListener('message', handleSWMessage);
    return () => navigator.serviceWorker.removeEventListener('message', handleSWMessage);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const playLocalFile = (idx: number) => {
    const file = localFiles[idx];
    if (!file) return;
    if (file.mediaId && file.mediaId === deviceMediaId) {
      handleTogglePlayback();
      return;
    }
    void playDeviceSong(file);
  };

  // Auto-advance the device playlist — only the host decides, everyone else follows
  useEffect(() => {
    if (!localAudioEl) return;
    const onEnded = () => {
      if (!isHost || !deviceMediaId) return;
      const idx = localFiles.findIndex((f) => f.mediaId === deviceMediaId);
      const next = localFiles.slice(idx + 1).find((f) => f.mediaId);
      if (next) void playDeviceSong(next);
      else if (queue.length > 0) send({ type: 'queue_skip' });
    };
    localAudioEl.addEventListener('ended', onEnded);
    return () => localAudioEl.removeEventListener('ended', onEnded);
  }, [localAudioEl, isHost, deviceMediaId, localFiles, queue.length, send]);

  useEffect(() => {
    return () => {
      localAudioEl?.pause();
    };
  }, [localAudioEl]);

  const removeLocalFile = async (idx: number) => {
    const file = localFiles[idx];
    if (!file) return;
    if (file.mediaId && file.mediaId === deviceMediaId) {
      localAudioEl?.pause();
      backgroundAudioManager.stopKeepAlive();
    }
    if (file.id) {
      await deleteOfflineSong(file.id);
    }
    if (file.url) {
      try {
        URL.revokeObjectURL(file.url);
      } catch {}
    }
    setLocalFiles((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleCloseRoom = () => {
    if (!confirm('Close this room? All members will be disconnected.')) return;
    send({ type: 'delete_room' });
    setLocation('/lobby');
  };

  const isSendingRef = useRef(false);

  const handleSendChat = (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatInput.trim() || isSendingRef.current) return;
    isSendingRef.current = true;
    send({ type: 'chat', text: chatInput.trim() });
    setChatInput('');
    setTimeout(() => {
      isSendingRef.current = false;
    }, 300);
  };

  const copyInvite = async () => {
    const base = window.location.origin + window.location.pathname.replace(/\/room\/.*$/, '');
    const inviteUrl = `${base}/room/${activeRoom?.inviteCode}`;
    const result = await shareOrCopy({
      title: `SyncBeat — ${activeRoom?.name || 'Music Room'}`,
      text: `Join my music room "${activeRoom?.name || 'SyncBeat'}" on SyncBeat and listen together!`,
      url: inviteUrl,
    });
    if (result !== 'failed') {
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    }
  };

  const handleSpotifyImport = (e: React.FormEvent) => {
    e.preventDefault();
    if (!spotifyUrl.trim()) return;

    setImportStatus('analyzing');
    setImportProgress(20);

    setTimeout(() => {
      setImportStatus('matching');
      setImportProgress(55);
    }, 1500);

    setTimeout(() => {
      setImportStatus('queueing');
      setImportProgress(85);

      // Predefined popular songs that match user preferences (Arijit, Zingaat, Coldplay)
      const matchedTracks = [
        {
          videoId: 'IJq0yyWug1k',
          title: 'Arijit Singh - Tum Hi Ho (Aashiqui 2)',
          thumbnail: 'https://img.youtube.com/vi/IJq0yyWug1k/hqdefault.jpg',
          duration: 260000,
        },
        {
          videoId: 'cNI9akBV0TE',
          title: 'Arijit Singh - Channa Mereya (Ae Dil Hai Mushkil)',
          thumbnail: 'https://img.youtube.com/vi/cNI9akBV0TE/hqdefault.jpg',
          duration: 290000,
        },
        {
          videoId: '2gcsgfzqN8k',
          title: 'Ajay-Atul - Zingaat (Sairat Marathi)',
          thumbnail: 'https://img.youtube.com/vi/2gcsgfzqN8k/hqdefault.jpg',
          duration: 220000,
        },
        {
          videoId: 'JGwWNGJdvx8',
          title: 'Ed Sheeran - Shape of You',
          thumbnail: 'https://img.youtube.com/vi/JGwWNGJdvx8/hqdefault.jpg',
          duration: 240000,
        },
        {
          videoId: 'QtXby3twMmI',
          title: 'Coldplay - Adventure of a Lifetime',
          thumbnail: 'https://img.youtube.com/vi/QtXby3twMmI/hqdefault.jpg',
          duration: 260000,
        },
      ];

      // Dispatch WebSockets events to add actual YouTube matched videos to room queue
      matchedTracks.forEach((track, idx) => {
        setTimeout(() => {
          send({
            type: 'queue_add',
            videoId: track.videoId,
            title: track.title,
            thumbnail: track.thumbnail,
            duration: track.duration,
          });
        }, idx * 300);
      });
    }, 3200);

    setTimeout(() => {
      setImportStatus('success');
      setImportProgress(100);
      setSpotifyUrl('');
    }, 5000);

    setTimeout(() => {
      setImportStatus('idle');
      setImportProgress(0);
    }, 7500);
  };

  // ---- Room view ----

  return (
    <div
      className="w-full h-screen flex flex-col overflow-hidden bg-background text-foreground relative"
      style={{ '--sb-hue': moodHue } as React.CSSProperties}
    >
      {/* 3D Reaction Burst Particle Emitter */}
      <Reaction3DEmitter
        reactions={active3DReactions}
        onRemove={(id) => setActive3DReactions((prev) => prev.filter((r) => r.id !== id))}
      />

      {/* Nebula aurora background canvas */}
      <Music3DCanvas mode="nebula" isPlaying={activeRoom.isPlaying} speed={1.15} hueShift={moodHue - BASE_HUE} />

      {/* Glow mesh background */}
      <div className="absolute inset-0 bg-[#040814]/75 -z-10 pointer-events-none" />
      <div
        className="absolute inset-0 bg-[radial-gradient(ellipse_60%_60%_at_50%_-10%,rgba(0,212,212,0.1),transparent_60%)] pointer-events-none"
        aria-hidden="true"
      />

      {/* Header */}
      <header className="surface-header mobile-hdr min-h-14 border-b flex flex-wrap sm:flex-nowrap items-center justify-between gap-y-2 gap-x-2 px-2.5 sm:px-4 py-2 sm:py-0 shrink-0 z-30">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1 order-1">
          <button
            onClick={() => setLocation('/lobby')}
            className="chip-pop p-2 rounded-xl hover:bg-white/5 border border-white/8 shrink-0"
            title="Back to Lobby"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <h1
              className="font-extrabold text-sm leading-tight truncate flex items-center gap-2 tracking-tight"
              style={{ fontFamily: 'var(--app-font-display)' }}
            >
              {activeRoom.name}
              {isHost && (
                <span
                  className="text-[9px] uppercase tracking-[0.18em] px-2 py-0.5 rounded-full shrink-0 font-bold"
                  style={{
                    background: 'linear-gradient(135deg, rgba(0,212,212,0.18), rgba(59,130,246,0.12))',
                    color: '#67e8f9',
                    border: '1px solid rgba(0,212,212,0.35)',
                    boxShadow: '0 0 12px rgba(0,212,212,0.15)',
                  }}
                >
                  Host
                </span>
              )}
            </h1>
            <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${isConnected ? 'bg-green-400' : roomGone ? 'bg-red-500' : 'bg-yellow-500 animate-pulse'}`}
                style={isConnected ? { boxShadow: '0 0 8px rgba(74,222,128,0.8)' } : undefined}
              />
              <span>{roomGone ? 'Room Ended' : isConnected ? 'Sync Active' : syncNote || 'Reconnecting...'}</span>
            </div>
          </div>
        </div>

        <div className="mobile-hdr-right flex items-center justify-center sm:justify-end gap-1.5 sm:gap-2 w-full sm:w-auto shrink-0 order-3 sm:order-2">
          {/* Invite tile: code + share + QR in one unit */}
          <ShareRoomTile
            roomName={activeRoom.name || 'Music Room'}
            inviteCode={activeRoom.inviteCode}
            inviteUrl={`${window.location.origin + window.location.pathname.replace(/\/room\/.*$/, '')}/room/${activeRoom.inviteCode}`}
            copied={copied}
            onShare={copyInvite}
            accentHue={moodHue}
          />
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 order-2 sm:order-3">
          {/* Who's in — click the count to see every member by name */}
          <div ref={membersRef} className="relative">
            <button
              type="button"
              onClick={() => setShowMembers((v) => !v)}
              className="flex items-center gap-1.5 sm:gap-2 pl-1.5 pr-2 sm:pr-2.5 py-1 rounded-2xl border border-white/10 chip-pop text-left"
              style={{
                background: 'linear-gradient(150deg, rgba(0,212,212,0.14), rgba(255,255,255,0.03) 55%, rgba(59,130,246,0.12))',
                boxShadow: '0 8px 22px rgba(0,0,0,0.5), inset 0 1px 0 rgba(255,255,255,0.1)',
              }}
              title={`${members.length} listening — tap to see who`}
            >
              <div className="flex items-center -space-x-2">
                {members.slice(0, 3).map((m) => (
                  <span
                    key={m.userId}
                    className="w-[21px] h-[21px] rounded-full ring-2 ring-[#060a16] flex items-center justify-center text-[9px] font-black text-white shrink-0"
                    style={{ backgroundColor: m.avatarColor, boxShadow: '0 0 10px rgba(0,212,212,0.3)' }}
                  >
                    {m.displayName.charAt(0).toUpperCase()}
                  </span>
                ))}
                {members.length > 3 && (
                  <span className="w-[21px] h-[21px] rounded-full ring-2 ring-[#060a16] bg-white/10 flex items-center justify-center text-[8px] font-black text-white/70 shrink-0">
                    +{members.length - 3}
                  </span>
                )}
                {members.length === 0 && <Users className="w-3.5 h-3.5 text-cyan-400" />}
              </div>
              <span className="text-[11px] font-black tabular-nums text-white/85">{members.length}</span>
              <span
                className="absolute -right-0.5 -top-0.5 w-1.5 h-1.5 rounded-full bg-green-400"
                style={{ boxShadow: '0 0 8px rgba(74,222,128,0.9)' }}
              />
            </button>

            <AnimatePresence>
              {showMembers && (
                <motion.div
                  initial={{ opacity: 0, y: -6, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -6, scale: 0.97 }}
                  transition={{ duration: 0.16 }}
                  className="absolute right-0 top-full mt-2 z-40 w-60 rounded-2xl border border-white/10 bg-[#080c18]/95 backdrop-blur-xl overflow-hidden"
                  style={{ boxShadow: '0 18px 45px rgba(0,0,0,0.65), inset 0 1px 0 rgba(255,255,255,0.08)' }}
                >
                  <div className="flex items-center justify-between px-3 py-2.5 border-b border-white/6">
                    <p className="text-[10px] font-black uppercase tracking-[0.18em] text-white/45">In this room</p>
                    <span className="text-[10px] font-bold text-cyan-400">{members.length}</span>
                  </div>
                  <div className="max-h-56 overflow-y-auto scrollbar-hide divide-y divide-white/5">
                    {members.map((m) => {
                      const isYou = m.userId === user?.userId;
                      const voice = voiceStates[m.userId];
                      const isOtherHost = m.userId === activeRoom.hostUserId;
                      const otherMember = m.userId !== user?.userId;
                      return (
                        <div key={m.userId} className="flex items-center gap-2 px-3 py-2">
                          <span
                            className="w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-black text-white shrink-0"
                            style={{ backgroundColor: m.avatarColor }}
                          >
                            {m.displayName.charAt(0).toUpperCase()}
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="text-[11px] font-bold text-white/85 truncate">{m.displayName}</p>
                            <p className="text-[9px] text-muted-foreground font-medium truncate">
                              {isOtherHost ? '👑 Room host'
                                : m.canChangeSong && m.canPause ? '🎛️ Songs + play/pause'
                                : m.canChangeSong ? '🎵 Can change songs'
                                : m.canPause ? '⏯️ Can play/pause'
                                : isYou ? 'You' : 'Listening'}
                            </p>
                          </div>
                          {voice?.inVoice && (voice?.micMuted ? (
                            <MicOff className="w-3 h-3 text-red-400/80 shrink-0" />
                          ) : (
                            <Mic className="w-3 h-3 text-cyan-400/80 shrink-0" />
                          ))}
                          {isHost && otherMember && !isOtherHost && (
                            <div className="flex items-center gap-1 shrink-0">
                              {/* Song-change permission */}
                              <button
                                onClick={() => send({ type: 'member_role', targetUserId: m.userId, canChangeSong: !m.canChangeSong })}
                                title={m.canChangeSong ? 'Revoke change-songs permission' : 'Allow this member to change songs'}
                                className={`p-1 rounded-md border transition-colors ${
                                  m.canChangeSong
                                    ? 'bg-cyan-500/20 border-cyan-400/40 text-cyan-300'
                                    : 'bg-white/5 border-white/10 text-white/40 hover:text-cyan-300'
                                }`}
                              >
                                {m.canChangeSong ? <Check className="w-3 h-3" /> : <Music2 className="w-3 h-3" />}
                              </button>
                              {/* Play/pause permission */}
                              <button
                                onClick={() => send({ type: 'member_role', targetUserId: m.userId, canPause: !m.canPause })}
                                title={m.canPause ? 'Revoke play/pause permission' : 'Allow this member to play/pause'}
                                className={`p-1 rounded-md border transition-colors ${
                                  m.canPause
                                    ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-300'
                                    : 'bg-white/5 border-white/10 text-white/40 hover:text-emerald-300'
                                }`}
                              >
                                {m.canPause ? <Check className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
                              </button>
                              {/* Transfer host */}
                              <button
                                onClick={() => { if (confirm(`Make ${m.displayName} the new host?`)) send({ type: 'member_transfer_host', targetUserId: m.userId }); }}
                                title="Make host"
                                className="p-1 rounded-md border border-white/10 bg-white/5 text-yellow-300/70 hover:text-yellow-300 hover:bg-yellow-500/10 transition-colors"
                              >
                                <Crown className="w-3 h-3" />
                              </button>
                              <button
                                onClick={() => { if (confirm(`Remove ${m.displayName} from this room?`)) send({ type: 'member_remove', targetUserId: m.userId }); }}
                                title="Remove member"
                                className="p-1 rounded-md border border-white/10 bg-white/5 text-white/40 hover:text-red-400 hover:bg-red-500/10 transition-colors"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                    {members.length === 0 && (
                      <p className="px-3 py-3 text-[11px] text-muted-foreground">Nobody else has joined yet.</p>
                    )}
                  </div>
                  <div className="px-3 py-2 border-t border-white/6 bg-white/[0.02]">
                    <button
                      onClick={() => copyInvite()}
                      className="w-full flex items-center justify-center gap-1.5 py-1.5 rounded-lg bg-cyan-500/10 hover:bg-cyan-500/20 text-cyan-400 border border-cyan-400/25 text-[10px] font-bold"
                    >
                      <Plus className="w-3 h-3" /> Invite more people
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Room Settings — host only */}
          {isHost && (
            <button
              type="button"
              onClick={() => setShowSettings((v) => !v)}
              className="flex items-center gap-1.5 p-2 sm:px-3 sm:py-1.5 rounded-xl text-xs font-bold text-white/80 transition-all duration-300 hover:-translate-y-0.5 hover:text-white"
              style={{
                background: 'linear-gradient(160deg, rgba(59,130,246,0.22), rgba(30,58,138,0.14))',
                border: '1px solid rgba(96,165,250,0.32)',
              }}
              title="Room settings — manage members, permissions and room"
              aria-label="Room settings"
            >
              <Settings className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Settings</span>
            </button>
          )}

          {/* Close Room — host only */}
          {isHost && (
            <button
              onClick={handleCloseRoom}
              className="flex items-center gap-1.5 p-2 sm:px-3 sm:py-1.5 rounded-xl text-xs font-bold text-red-300 transition-all duration-300 hover:-translate-y-0.5 hover:text-red-200"
              style={{
                background: 'linear-gradient(160deg, rgba(239,68,68,0.22), rgba(127,29,29,0.14))',
                border: '1px solid rgba(248,113,113,0.32)',
                boxShadow: '0 4px 0 rgba(127,29,29,0.55), 0 8px 20px rgba(239,68,68,0.22), inset 0 1px 0 rgba(255,255,255,0.14)',
              }}
              title="End session for all users"
              aria-label="End Session"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">End Session</span>
            </button>
          )}

          {/* Mobile drawer toggle */}
          <button
            onClick={() => setShowChat((v) => !v)}
            aria-label={showChat ? 'Close room chat' : 'Open room chat'}
            aria-expanded={showChat}
            className="lg:hidden relative p-2 rounded-xl bg-white/[0.04] hover:bg-white/5 transition-colors border border-white/8"
          >
            <MessageCircle className="w-4 h-4" />
            {unreadMsgs > 0 && (
              <span className="absolute -top-1 -right-1 min-w-4 h-4 px-1 bg-cyan-400 text-black font-bold rounded-full text-[9px] flex items-center justify-center animate-pulse-ring">
                {unreadMsgs > 9 ? '9+' : unreadMsgs}
              </span>
            )}
          </button>
        </div>
      </header>

      {/* ⚙️ Room Settings Drawer (host only) — right side panel */}
      <AnimatePresence>
        {showSettings && isHost && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowSettings(false)}
              className="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm"
            />
            <motion.div
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ type: 'spring', damping: 28, stiffness: 260 }}
              className="fixed right-0 top-0 bottom-0 z-50 w-full max-w-md flex flex-col border-l border-white/10 bg-[#080c18]/98 backdrop-blur-2xl"
              style={{ boxShadow: '-20px 0 50px rgba(0,0,0,0.6)' }}
            >
              {/* Drawer header */}
              <div className="flex items-center justify-between px-5 py-4 border-b border-white/8">
                <div className="flex items-center gap-2.5">
                  <div
                    className="w-9 h-9 rounded-xl flex items-center justify-center"
                    style={{
                      background: 'linear-gradient(140deg, rgba(59,130,246,0.3), rgba(0,212,212,0.2))',
                      border: '1px solid rgba(96,165,250,0.35)',
                    }}
                  >
                    <Settings2 className="w-4.5 h-4.5 text-cyan-300" />
                  </div>
                  <div>
                    <p className="text-sm font-black text-white">Room Settings</p>
                    <p className="text-[10px] text-muted-foreground font-medium">Manage members, permissions & room</p>
                  </div>
                </div>
                <button
                  onClick={() => setShowSettings(false)}
                  className="p-2 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-white/60 hover:text-white transition-colors"
                  aria-label="Close settings"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto scrollbar-hide divide-y divide-white/5">
                {/* ── Members section ── */}
                <section className="p-5">
                  <div className="flex items-center justify-between mb-3">
                    <h3 className="text-[11px] font-black uppercase tracking-[0.18em] text-white/50 flex items-center gap-2">
                      <Users className="w-3.5 h-3.5 text-cyan-400" /> Members
                    </h3>
                    <span className="text-[10px] font-bold text-cyan-400 bg-cyan-500/10 border border-cyan-400/25 px-2 py-0.5 rounded-full">
                      {members.length}
                    </span>
                  </div>

                  <div className="space-y-2">
                    {members.map((m) => {
                      const isYou = m.userId === user?.userId;
                      const isOtherHost = m.userId === activeRoom.hostUserId;
                      const otherMember = m.userId !== user?.userId;
                      const voice = voiceStates[m.userId];
                      return (
                        <div
                          key={m.userId}
                          className="rounded-xl border border-white/8 bg-white/[0.02] p-2.5"
                        >
                          <div className="flex items-center gap-2.5">
                            <span
                              className="w-8 h-8 rounded-full flex items-center justify-center text-[11px] font-black text-white shrink-0"
                              style={{ backgroundColor: m.avatarColor }}
                            >
                              {m.displayName.charAt(0).toUpperCase()}
                            </span>
                            <div className="min-w-0 flex-1">
                              <p className="text-xs font-bold text-white/85 truncate">
                                {m.displayName} {isYou && <span className="text-cyan-400">(you)</span>}
                              </p>
                              <p className="text-[10px] text-muted-foreground font-medium truncate">
                                {isOtherHost ? '👑 Room host'
                                  : m.canChangeSong && m.canPause ? '🎛️ Songs + play/pause'
                                  : m.canChangeSong ? '🎵 Can change songs'
                                  : m.canPause ? '⏯️ Can play/pause'
                                  : 'Listening'}
                              </p>
                            </div>
                            {voice?.inVoice && (voice?.micMuted ? (
                              <MicOff className="w-3.5 h-3.5 text-red-400/80 shrink-0" />
                            ) : (
                              <Mic className="w-3.5 h-3.5 text-cyan-400/80 shrink-0" />
                            ))}
                          </div>

                          {isHost && otherMember && !isOtherHost && (
                            <div className="mt-2.5 pt-2.5 border-t border-white/6 flex items-center gap-1.5">
                              {/* Song-change permission */}
                              <button
                                onClick={() => send({ type: 'member_role', targetUserId: m.userId, canChangeSong: !m.canChangeSong })}
                                title={m.canChangeSong ? 'Revoke change-songs permission' : 'Allow this member to change songs'}
                                className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg border text-[10px] font-bold transition-colors ${
                                  m.canChangeSong
                                    ? 'bg-cyan-500/20 border-cyan-400/40 text-cyan-300'
                                    : 'bg-white/5 border-white/10 text-white/40 hover:text-cyan-300'
                                }`}
                              >
                                {m.canChangeSong ? <Check className="w-3 h-3" /> : <Music2 className="w-3 h-3" />}
                                {m.canChangeSong ? 'Songs On' : 'Songs'}
                              </button>
                              {/* Play/pause permission */}
                              <button
                                onClick={() => send({ type: 'member_role', targetUserId: m.userId, canPause: !m.canPause })}
                                title={m.canPause ? 'Revoke play/pause permission' : 'Allow this member to play/pause'}
                                className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg border text-[10px] font-bold transition-colors ${
                                  m.canPause
                                    ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-300'
                                    : 'bg-white/5 border-white/10 text-white/40 hover:text-emerald-300'
                                }`}
                              >
                                {m.canPause ? <Check className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
                                {m.canPause ? 'Pause On' : 'Pause'}
                              </button>
                              {/* Transfer host */}
                              <button
                                onClick={() => { if (confirm(`Make ${m.displayName} the new host?`)) send({ type: 'member_transfer_host', targetUserId: m.userId }); }}
                                title="Make host"
                                className="flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg border border-white/10 bg-white/5 text-yellow-300/70 hover:text-yellow-300 hover:bg-yellow-500/10 transition-colors"
                              >
                                <Crown className="w-3 h-3" />
                              </button>
                              {/* Remove member */}
                              <button
                                onClick={() => { if (confirm(`Remove ${m.displayName} from this room?`)) send({ type: 'member_remove', targetUserId: m.userId }); }}
                                title="Remove member"
                                className="flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg border border-white/10 bg-white/5 text-white/40 hover:text-red-400 hover:bg-red-500/10 transition-colors"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                    {members.length === 0 && (
                      <p className="text-[11px] text-muted-foreground">Nobody else has joined yet.</p>
                    )}
                  </div>

                  <button
                    onClick={() => copyInvite()}
                    className="mt-3 w-full flex items-center justify-center gap-1.5 py-2 rounded-lg bg-cyan-500/10 hover:bg-cyan-500/20 text-cyan-400 border border-cyan-400/25 text-xs font-bold transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" /> Invite more people
                  </button>
                </section>

                {/* ── Room permissions section ── */}
                <section className="p-5">
                  <h3 className="text-[11px] font-black uppercase tracking-[0.18em] text-white/50 mb-3">Room permissions</h3>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between rounded-xl border border-white/8 bg-white/[0.02] p-3">
                      <div className="flex items-center gap-2.5">
                        <Music2 className="w-4 h-4 text-cyan-400" />
                        <div>
                          <p className="text-xs font-bold text-white/85">Allow song changes</p>
                          <p className="text-[10px] text-muted-foreground">Members with this permission can change/skip songs</p>
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center justify-between rounded-xl border border-white/8 bg-white/[0.02] p-3">
                      <div className="flex items-center gap-2.5">
                        <Pause className="w-4 h-4 text-emerald-400" />
                        <div>
                          <p className="text-xs font-bold text-white/85">Allow play/pause</p>
                          <p className="text-[10px] text-muted-foreground">Members with this permission can play & pause</p>
                        </div>
                      </div>
                    </div>
                    <div className="rounded-xl border border-white/8 bg-white/[0.02] p-3 flex items-start gap-2.5">
                      <span className="text-base">👑</span>
                      <p className="text-[11px] text-muted-foreground">
Everyone can play/stop/change songs by default. The host can revoke access per member above.
                      </p>
                    </div>
                  </div>
                </section>

                {/* ── Room actions section ── */}
                <section className="p-5">
                  <h3 className="text-[11px] font-black uppercase tracking-[0.18em] text-white/50 mb-3">Room actions</h3>
                  <button
                    onClick={() => { if (confirm('Close this room? All members will be disconnected.')) handleCloseRoom(); }}
                    className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl text-xs font-bold text-red-300 border border-red-400/30 bg-red-500/10 hover:bg-red-500/20 transition-colors"
                  >
                    <LogOut className="w-3.5 h-3.5" /> End session for all users
                  </button>
                </section>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* Offline Alert Banner */}
      {!isOnline && (
        <div className="bg-amber-500/15 border-b border-amber-500/30 px-4 py-2.5 flex items-center justify-between text-xs text-amber-200 z-30 backdrop-blur-md">
          <div className="flex items-center gap-2.5">
            <span className="w-2.5 h-2.5 rounded-full bg-amber-400 animate-ping shrink-0" />
            <div>
              <p className="font-bold text-amber-300">
                ⚠️ You are currently offline!
              </p>
              <p className="text-[11px] text-amber-200/80">
                A friend played a YouTube song in this room. Please turn on your internet connection to sync and listen together!
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className="hidden sm:inline-block text-[10px] font-mono bg-amber-500/20 px-2.5 py-1 rounded text-amber-300 border border-amber-500/30">
              Local device songs still work offline
            </span>
            <button
              onClick={() => window.location.reload()}
              className="px-2.5 py-1 rounded bg-amber-500/30 hover:bg-amber-500/40 text-amber-100 font-bold text-[11px] transition-colors"
            >
              Retry
            </button>
          </div>
        </div>
      )}

      {/* Main Body */}
      <main className="flex-1 flex overflow-hidden relative">
        {/* Left Sidebar - Player, Search & Suggestions */}
        <div className="flex-1 flex flex-col overflow-y-auto overflow-x-hidden min-h-0 bg-black/10">
          <div className="p-4 sm:p-6 flex flex-col gap-4 max-w-5xl xl:max-w-6xl 2xl:max-w-7xl mx-auto w-full">
            {/* Search Input and suggestions chips */}
            <div ref={searchRef} className="relative z-20">
              <form onSubmit={handleSearchSubmit} className="flex gap-2">
                <div className="relative flex-1">
                  <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
                  <input
                    type="text"
                    placeholder="Search songs, artists (e.g. Arijit, Ed Sheeran, Hindi songs)..."
                    value={query}
                    onChange={handleQueryChange}
                    onFocus={() => searchResults.length > 0 && setShowResults(true)}
                    aria-label="Search songs or artists"
                    className="field-surface w-full pl-10 pr-9 py-3 rounded-xl text-sm"
                    autoComplete="off"
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => {
                        setQuery('');
                        setSearchResults([]);
                        setShowResults(false);
                      }}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-white"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
                <button
                  type="submit"
                  disabled={!query.trim() || isSearching}
                  className="action-primary px-5 py-3 rounded-xl font-bold text-xs sm:text-sm disabled:opacity-40 flex items-center gap-1.5"
                >
                  {isSearching ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
                  <span>Search</span>
                </button>
              </form>

              {/* Suggestions chips */}
              <div className="flex flex-col gap-2.5 mt-3 px-1">
                {/* Language Chips */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px] text-muted-foreground font-bold uppercase tracking-[0.14em] shrink-0 mr-1">
                    Languages:
                  </span>
                  {SUGGESTED_LANGUAGES.map((lang) => (
                    <button
                      key={lang.label}
                      type="button"
                      onClick={() => {
                        setQuery(lang.query);
                        runSearch(lang.query);
                      }}
                      className="chip-pop text-[11px] px-3 py-1 rounded-full border border-white/8 hover:border-cyan-400/50 hover:bg-cyan-500/15 text-white/50 hover:text-cyan-300 font-medium"
                    >
                      {lang.label}
                    </button>
                  ))}
                </div>

                {/* Artist Pills */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px] text-muted-foreground font-bold uppercase tracking-[0.14em] shrink-0 mr-1">
                    Popular Singers:
                  </span>
                  {SUGGESTED_SINGERS.map((singer) => (
                    <button
                      key={singer}
                      type="button"
                      onClick={() => {
                        setQuery(singer);
                        runSearch(singer);
                      }}
                      className="chip-pop text-[11px] px-3 py-1 rounded-full border border-white/8 hover:border-cyan-400/50 hover:bg-cyan-500/15 text-white/50 hover:text-cyan-300 font-medium"
                    >
                      {singer}
                    </button>
                  ))}
                </div>
              </div>

              {/* Search Dropdown list */}
              <AnimatePresence>
                {showResults && (
                  <motion.div
                    initial={{ opacity: 0, y: -6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -6 }}
                    className="absolute top-full mt-2 left-0 right-0 bg-[#0b0f1c]/95 backdrop-blur-2xl border border-white/12 rounded-2xl shadow-2xl overflow-hidden max-h-[350px] overflow-y-auto z-40"
                  >
                    {isSearching && searchDeviceHits.length === 0 ? (
                      <div className="flex items-center justify-center gap-2 py-8 text-muted-foreground">
                        <Loader2 className="w-5 h-5 animate-spin text-cyan-400" />
                        <span className="text-sm">Fetching matched streams...</span>
                      </div>
                    ) : searchResults.length === 0 && searchDeviceHits.length === 0 ? (
                      <div className="flex items-center justify-center gap-2 py-8 text-muted-foreground">
                        <Music2 className="w-5 h-5" />
                        <span className="text-sm">No match. Try singer name!</span>
                      </div>
                    ) : (
                      <>
                      {searchDeviceHits.length > 0 && (
                        <ul className="border-b border-white/10">
                          {searchDeviceHits.map((file) => (
                            <li key={file.id || file.mediaId || file.name} className="border-b border-white/5 last:border-0">
                              <button
                                type="button"
                                onClick={() => {
                                  void playDeviceSong(file);
                                  setQuery('');
                                  setSearchResults([]);
                                  setSearchDeviceHits([]);
                                  setShowResults(false);
                                }}
                                className="row-slide w-full flex items-center gap-3 px-4 py-3 hover:bg-white/5 transition-all text-left"
                              >
                                <div className="w-14 h-10 rounded-lg border border-white/10 bg-cyan-500/10 flex items-center justify-center shrink-0">
                                  <Music2 className="w-4 h-4 text-cyan-300" />
                                </div>
                                <div className="flex-1 min-w-0">
                                  <p className="text-sm font-semibold truncate text-white/95">{file.name}</p>
                                  <p className="text-xs text-muted-foreground mt-0.5">Device Song</p>
                                </div>
                                <Play className="w-4 h-4 text-cyan-300 fill-cyan-300 shrink-0" />
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                      {searchResults.length > 0 && (
                      <ul>
                        {searchResults.map((result) => (
                          <li key={result.videoId} className="border-b border-white/5 last:border-0">
                            <div className="row-slide flex items-center gap-3 px-4 py-3 hover:bg-white/5 transition-all group">
                              <button
                                type="button"
                                onClick={() => handleSelectResult(result, 'play')}
                                className="relative shrink-0"
                              >
                                <img
                                  src={result.thumbnail}
                                  alt={result.title}
                                  className="w-14 h-10 object-cover rounded-lg border border-white/10"
                                />
                                <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity rounded-lg flex items-center justify-center">
                                  <Play className="w-4 h-4 text-white fill-white" />
                                </div>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleSelectResult(result, 'play')}
                                className="flex-1 min-w-0 text-left"
                              >
                                <p className="text-sm font-semibold truncate text-white/95">{result.title}</p>
                                <p className="text-xs text-muted-foreground mt-0.5 truncate">{result.channel}</p>
                              </button>
                              {result.duration > 0 && (
                                <span className="text-[11px] text-muted-foreground font-mono shrink-0 mr-1">
                                  {formatDuration(result.duration)}
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={() => handleSelectResult(result, 'queue')}
                                title="Add to room queue"
                                className="chip-pop w-7 h-7 flex items-center justify-center rounded-lg bg-white/5 hover:bg-cyan-500/25 hover:text-cyan-400 text-muted-foreground transition-all shrink-0 opacity-0 group-hover:opacity-100 border border-white/8"
                              >
                                <Plus className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </li>
                        ))}
                      </ul>
                      )}
                      </>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* Split-flap board — the title physically flips on every track change */}
            {activeRoom.currentTrack && (
              <div
                className="relative rounded-2xl border border-white/8 bg-black/40 backdrop-blur-xl px-3 py-2.5 overflow-hidden"
                style={{ boxShadow: `inset 0 1px 0 rgba(255,255,255,0.06), 0 12px 30px hsl(${moodHue} 90% 40% / 0.16)` }}
              >
                <div
                  className="absolute inset-0 pointer-events-none"
                  style={{ background: `radial-gradient(120% 100% at 0% 0%, hsl(${moodHue} 90% 55% / 0.16), transparent 62%)` }}
                  aria-hidden="true"
                />
                <div className="relative flex items-center gap-3 text-[13px]">
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span
                      className="w-1.5 h-1.5 rounded-full animate-pulse"
                      style={{ background: `hsl(${moodHue} 95% 62%)`, boxShadow: `0 0 8px hsl(${moodHue} 95% 60%)` }}
                    />
                    <span
                      className="text-[9px] font-black uppercase tracking-[0.2em]"
                      style={{ color: `hsl(${moodHue} 90% 68%)` }}
                    >
                      {activeRoom.isPlaying ? 'On Air' : 'Paused'}
                    </span>
                  </div>
                  <FlapText text={activeRoom.currentTrack.title} cells={26} className="flex-1 min-w-0" />
                </div>
              </div>
            )}

            {/* Video player wrapper */}
            <div className="relative">
              {activeRoom.isPlaying && (
                <div
                  className="absolute -inset-3 bg-gradient-to-r from-blue-600 via-cyan-400 to-blue-500 rounded-2xl blur-2xl opacity-45 animate-pulse-glow"
                  style={{ animationDuration: '3s' }}
                />
              )}
              <div
                className="w-full bg-black rounded-2xl border border-white/10 overflow-hidden relative shadow-2xl z-10"
                style={{
                  aspectRatio: '16/9',
                  boxShadow: activeRoom.isPlaying
                    ? `0 0 40px hsl(${moodHue} 90% 52% / 0.35), 0 0 80px hsl(${moodHue} 90% 45% / 0.16)`
                    : '0 10px 30px rgba(0,0,0,0.6)',
                }}
              >
                {activeRoom.currentTrack && deviceTrack ? (
                  <div className="absolute inset-0 flex flex-col items-center justify-center text-center p-4 bg-gradient-to-br from-cyan-950/40 via-[#07101f] to-[#04070f]">
                    <div
                      className="animate-float-3d mb-4 cursor-pointer select-none active:scale-95 transition-transform"
                      style={{ perspective: '800px' }}
                      onClick={() => {
                        if (localAudioEl && localAudioEl.paused && activeRoom.isPlaying) {
                          localAudioEl.play().catch(() => {});
                        }
                        handleTogglePlayback();
                      }}
                      title="Tap to Play / Pause"
                    >
                      <div className="relative">
                        <div className="absolute -inset-3 rounded-full border border-cyan-400/25 animate-pulse-ring" />
                        <VinylDisc size={120} labelColor={`hsl(${moodHue} 85% 55%)`} spinning={activeRoom.isPlaying} />
                      </div>
                    </div>
                    <span className="text-[9px] font-black uppercase tracking-[0.22em] text-cyan-400/80 mb-2">
                      Device Song · Shared With Everyone
                    </span>
                    <p
                      className="text-sm font-bold tracking-wide text-white/90 max-w-[85%] truncate"
                      style={{ fontFamily: 'var(--app-font-display)' }}
                    >
                      {deviceTrack.title}
                    </p>
                    <p className="text-[11px] text-muted-foreground mt-1.5">
                      {deviceTrack.uploadedBy ? `From ${deviceTrack.uploadedBy}'s device` : "From a member's device"} · {members.length} {members.length === 1 ? 'person' : 'people'} listening
                    </p>
                    {deviceTrack.uploadedBy && deviceTrack.uploadedBy !== user?.displayName ? (
                      <p className="text-[10px] text-emerald-400/80 mt-3 font-semibold">
                        Streaming the copy they shared — no file needed on your phone
                      </p>
                    ) : null}
                  </div>
                ) : activeRoom.currentTrack ? (
                  <>
                    <YouTubePlayer
                      videoId={activeRoom.currentTrack.videoId}
                      isPlaying={activeRoom.isPlaying}
                      isHost={isHost}
                      remoteState={remotePlayerState}
                      roomTimeRef={roomTimeRef}
                      onPlay={(time) => send({ type: 'play', currentTime: time })}
                      onPause={(time) => send({ type: 'pause', currentTime: time })}
                      onSeek={(time) => send({ type: 'seek', currentTime: time })}
                      onEnded={() => {
                        if (isHost) {
                          handleQueueSkip();
                        }
                      }}
                      onSkipNext={() => handleQueueSkip()}
                      onFallback={handleAutoFallback}
                      isRecovering={isFindingFallback}
                      onReady={() => {}}
                      getTimeRef={playerGetTimeRef}
                      playerControlRef={playerControlRef}
                      trackTitle={activeRoom.currentTrack.title}
                      trackThumbnail={activeRoom.currentTrack.thumbnail}
                    />
                    <div className="absolute inset-0 pointer-events-none z-10 mix-blend-screen opacity-50">
                      <FloatingNotes isPlaying={activeRoom.isPlaying} />
                    </div>
                  </>
                ) : roomGone ? (
                  <div className="absolute inset-0 flex flex-col items-center justify-center text-center p-4 bg-gradient-to-br from-red-950/35 to-transparent">
                    <div className="animate-float-3d mb-4" style={{ perspective: '800px' }}>
                      <div className="relative">
                        <div className="absolute -inset-2.5 rounded-full border border-red-400/30 animate-pulse-ring" />
                        <VinylDisc size={80} labelColor="#f87171" />
                      </div>
                    </div>
                    <p
                      className="text-sm font-bold tracking-wide text-white/80"
                      style={{ fontFamily: 'var(--app-font-display)' }}
                    >
                      This Room Has Ended
                    </p>
                    <p className="text-xs text-muted-foreground mt-1 mb-4">
                      The server no longer knows invite {inviteCode}. Songs can&apos;t sync here anymore.
                    </p>
                    <button
                      onClick={() => setLocation('/lobby')}
                      className="flex items-center gap-2 px-5 py-2.5 rounded-full bg-white/8 hover:bg-cyan-500/25 hover:border-cyan-400/50 border border-white/12 text-white/85 text-xs font-bold uppercase tracking-[0.14em] transition-all active:scale-95"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      Start a New Room
                    </button>
                  </div>
                ) : (
                  <div className="absolute inset-0 flex flex-col items-center justify-center text-center p-4 bg-gradient-to-br from-white/[0.02] to-transparent">
                    <div className="animate-float-3d mb-4" style={{ perspective: '800px' }}>
                      <div className="relative">
                        <div className="absolute -inset-2.5 rounded-full border border-cyan-400/25 animate-pulse-ring" />
                        <div className="absolute -inset-5 rounded-full border border-cyan-400/10 animate-pulse-ring" style={{ animationDelay: '1.2s' }} />
                        <VinylDisc size={80} labelColor="#00d4d4" spinning />
                      </div>
                    </div>
                    <p
                      className="text-sm font-bold tracking-wide text-white/80"
                      style={{ fontFamily: 'var(--app-font-display)' }}
                    >
                      Choose a Song to Start Listening
                    </p>
                    <p className="text-xs text-muted-foreground mt-1">Select from suggestions or search above</p>
                  </div>
                )}

                {/* Floating Reactions Overlay */}
                <div className="absolute inset-0 pointer-events-none overflow-hidden z-20">
                  <AnimatePresence>
                    {reactions.map((r) => (
                      <motion.div
                        key={r.id}
                        initial={{ opacity: 1, y: 0, x: Math.random() * 60 + 20, scale: 0.5 }}
                        animate={{ opacity: 0, y: -200, scale: 1.5 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 2.8, ease: 'easeOut' }}
                        className="absolute bottom-6 text-4xl select-none filter drop-shadow-md"
                      >
                        {r.emoji}
                      </motion.div>
                    ))}
                  </AnimatePresence>
                </div>
              </div>
            </div>


            {/* Reaction Bar with 3D Emitter Trigger */}
            <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-hide pb-0.5">
              <span className="text-[10px] text-muted-foreground font-bold uppercase tracking-[0.14em] shrink-0 mr-1">
                3D Burst React:
              </span>
              {REACTION_EMOJIS.map((e) => (
                <button
                  key={e}
                  onClick={() => handleSend3DReaction(e)}
                  className="chip-pop w-9 h-9 shrink-0 flex items-center justify-center rounded-xl bg-white/5 hover:bg-cyan-500/20 hover:border-cyan-400/50 hover:shadow-[0_0_18px_rgba(0,212,212,0.25)] border border-white/8 text-lg active:scale-90"
                >
                  {e}
                </button>
              ))}
            </div>

            {/* Now playing details */}
            {activeRoom.currentTrack && (
              <div className="card-gradient-border rounded-2xl flex items-center gap-3 p-3 shadow-lg">
                <button
                  type="button"
                  onClick={handleTogglePlayback}
                  className={`btn-shine w-11 h-11 rounded-xl flex items-center justify-center transition-all shrink-0 ${
                    activeRoom.isPlaying
                      ? 'bg-gradient-to-tr from-cyan-400 to-blue-600 text-white shadow-[0_0_24px_rgba(0,212,212,0.45)]'
                      : 'bg-white/10 text-white hover:bg-cyan-500 hover:text-black border border-white/10'
                  }`}
                  title={activeRoom.isPlaying ? 'Pause for all members' : 'Play for all members'}
                >
                  {activeRoom.isPlaying ? (
                    <Pause className="w-4.5 h-4.5 fill-current" />
                  ) : (
                    <Play className="w-4.5 h-4.5 ml-0.5 fill-current" />
                  )}
                </button>
                {activeRoom.currentTrack.thumbnail ? (
                  <img src={activeRoom.currentTrack.thumbnail} alt="" className="w-12 h-9 rounded-lg object-cover shrink-0 border border-white/10" />
                ) : (
                  <div className="w-12 h-9 rounded-lg shrink-0 border border-cyan-400/25 bg-cyan-500/10 flex items-center justify-center">
                    <Music2 className="w-4 h-4 text-cyan-400" />
                  </div>
                )}
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-xs truncate text-white/90">{activeRoom.currentTrack.title}</p>
                  <div className="flex items-center gap-1.5 mt-0.5">
                    <div className="flex items-end gap-[1.5px] h-2.5">
                      {[1, 2, 3, 4].map((i) => (
                        <div
                          key={i}
                          className="w-[2px] bg-cyan-400 rounded-full"
                          style={{
                            animation: activeRoom.isPlaying
                              ? `wave ${0.6 + i * 0.15}s ease-in-out infinite alternate`
                              : 'none',
                            minHeight: '2px',
                            height: activeRoom.isPlaying ? '100%' : '2px',
                            boxShadow: activeRoom.isPlaying ? '0 0 6px rgba(0,212,212,0.6)' : 'none',
                          }}
                        />
                      ))}
                    </div>
                    <p className={`text-[10px] font-bold tracking-wider ${activeRoom.isPlaying ? 'text-cyan-400' : 'text-yellow-400'}`}>
                      {activeRoom.isPlaying ? 'NOW PLAYING' : 'PAUSED'}
                    </p>
                    {queue.length > 0 && (
                      <span className="text-[10px] text-muted-foreground font-semibold">
                        · {queue.length} {queue.length === 1 ? 'track' : 'tracks'} queued
                      </span>
                    )}
                  </div>
                </div>
                {queue.length > 0 && (
                  <button
                    onClick={handleQueueSkip}
                    className="chip-pop flex items-center gap-1 px-3 py-1.5 rounded-xl bg-cyan-500/10 hover:bg-cyan-500/20 text-cyan-400 border border-cyan-400/25 text-[10px] font-bold shrink-0"
                    title={`Skip to: ${queue[0]?.title}`}
                  >
                    <SkipForward className="w-3 h-3" />
                    <span>Skip Next</span>
                  </button>
                )}
              </div>
            )}

            {/* On Deck stack — mobile shows it inline, desktop keeps it in the sidebar */}
            <TrackDeck
              className="lg:hidden"
              current={activeRoom.currentTrack}
              history={history}
              isPlaying={activeRoom.isPlaying}
              accentHue={moodHue}
            />

            {/* Song Queue list */}
            {queue.length > 0 && (
              <div className="border border-white/8 rounded-2xl overflow-hidden bg-white/[0.01]">
                <div className="flex items-center gap-2 px-3 py-2 border-b border-white/6 bg-white/[0.02]">
                  <div
                    className="w-6 h-6 rounded-lg flex items-center justify-center shrink-0"
                    style={{ background: 'rgba(0,212,212,0.1)', border: '1px solid rgba(0,212,212,0.2)' }}
                  >
                    <Library className="w-3 h-3 text-cyan-400" />
                  </div>
                  <h3 className="text-[10px] font-bold text-white/70 uppercase tracking-[0.16em]">
                    Play Queue
                  </h3>
                  <span className="text-[9px] bg-cyan-400/15 text-cyan-400 px-2 py-0.5 rounded-full font-bold">{queue.length}</span>
                </div>
                <div className="divide-y divide-white/5 max-h-[220px] overflow-y-auto scrollbar-hide">
                  {queue.map((qTrack, idx) => (
                    <div key={qTrack.videoId + '-' + idx} className="row-slide flex items-center gap-3 px-3 py-2.5 hover:bg-white/[0.03] group">
                      <span className="text-[10px] text-muted-foreground font-mono w-4 text-center shrink-0">{idx + 1}</span>
                      <img src={qTrack.thumbnail || '/brand-icon-192.png'} alt="" className="w-10 h-7 rounded object-cover shrink-0 border border-white/8" />
                      <div className="flex-grow min-w-0">
                        <p className="text-xs font-medium truncate text-white/80 group-hover:text-white transition-colors">{qTrack.title}</p>
                      </div>
                      {qTrack.duration > 0 && (
                        <span className="text-[10px] text-muted-foreground font-mono shrink-0 mr-1">
                          {formatDuration(qTrack.duration)}
                        </span>
                      )}
                      <button
                        onClick={() => handleQueueRemove(qTrack.videoId)}
                        className="chip-pop p-1 rounded-lg text-white/20 hover:text-red-400 hover:bg-red-500/10 opacity-0 group-hover:opacity-100"
                        title="Remove track"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* ── Trending: YouTube / Instagram tabs ── */}
            <div className="card-gradient-border rounded-2xl overflow-hidden">
              {/* Header with tab icons */}
              <div className="flex items-center justify-between px-3 py-2.5 border-b border-white/6"
                style={{
                  background: trendingTab === 'youtube'
                    ? 'linear-gradient(90deg,rgba(255,0,0,0.06) 0%,transparent 100%)'
                    : 'linear-gradient(90deg,rgba(193,53,132,0.08) 0%,rgba(131,58,180,0.06) 60%,transparent 100%)'
                }}
              >
                {/* Platform icon-tab buttons */}
                <div className="flex items-center gap-1">
                  {/* YouTube tab */}
                  <button
                    onClick={() => setTrendingTab('youtube')}
                    title="YouTube Trending"
                    className={`relative flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[11px] font-extrabold transition-colors ${
                      trendingTab === 'youtube' ? 'text-red-400' : 'text-muted-foreground hover:text-red-400'
                    }`}
                  >
                    {trendingTab === 'youtube' && (
                      <motion.div
                        layoutId="trending-tab-pill"
                        className="absolute inset-0 rounded-xl"
                        style={{
                          background: 'rgba(255,0,0,0.14)',
                          border: '1px solid rgba(255,0,0,0.32)',
                          boxShadow: '0 2px 12px rgba(255,0,0,0.18), inset 0 1px 0 rgba(255,255,255,0.06)',
                        }}
                        transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                      />
                    )}
                    {/* YouTube SVG icon */}
                    <svg viewBox="0 0 24 24" className="relative z-10 w-3.5 h-3.5 fill-current" xmlns="http://www.w3.org/2000/svg">
                      <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/>
                    </svg>
                    <span className="relative z-10">YouTube</span>
                  </button>

                  {/* Instagram tab */}
                  <button
                    onClick={() => setTrendingTab('instagram')}
                    title="Instagram Trending"
                    className={`relative flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[11px] font-extrabold transition-colors ${
                      trendingTab === 'instagram' ? 'text-pink-400' : 'text-muted-foreground hover:text-pink-400'
                    }`}
                  >
                    {trendingTab === 'instagram' && (
                      <motion.div
                        layoutId="trending-tab-pill"
                        className="absolute inset-0 rounded-xl"
                        style={{
                          background: 'linear-gradient(135deg, rgba(236,72,153,0.15) 0%, rgba(168,85,247,0.1) 100%)',
                          border: '1px solid rgba(236,72,153,0.32)',
                          boxShadow: '0 2px 12px rgba(236,72,153,0.18), inset 0 1px 0 rgba(255,255,255,0.06)',
                        }}
                        transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                      />
                    )}
                    {/* Instagram SVG icon */}
                    <svg viewBox="0 0 24 24" className="relative z-10 w-3.5 h-3.5 fill-current" xmlns="http://www.w3.org/2000/svg">
                      <path d="M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zm0-2.163c-3.259 0-3.667.014-4.947.072-4.358.2-6.78 2.618-6.98 6.98-.059 1.281-.073 1.689-.073 4.948 0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98 1.281.058 1.689.072 4.948.072 3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98-1.281-.059-1.69-.073-4.949-.073zm0 5.838c-3.403 0-6.162 2.759-6.162 6.162s2.759 6.163 6.162 6.163 6.162-2.759 6.162-6.163c0-3.403-2.759-6.162-6.162-6.162zm0 10.162c-2.209 0-4-1.79-4-4 0-2.209 1.791-4 4-4s4 1.791 4 4c0 2.21-1.791 4-4 4zm6.406-11.845c-.796 0-1.441.645-1.441 1.44s.645 1.44 1.441 1.44c.795 0 1.439-.645 1.439-1.44s-.644-1.44-1.439-1.44z"/>
                    </svg>
                    <span className="relative z-10">Instagram</span>
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <span className={`flex items-center gap-0.5 text-[9px] px-1.5 py-0.5 rounded-full font-bold border animate-pulse ${
                    trendingTab === 'youtube'
                      ? 'bg-red-500/20 text-red-400 border-red-500/20'
                      : 'bg-pink-500/20 text-pink-400 border-pink-500/20'
                  }`}>
                    <Flame className="w-2.5 h-2.5" /> LIVE
                  </span>
                  {trendingTab === 'instagram' && (
                    <button
                      onClick={manualRefreshInsta}
                      className="p-1.5 rounded-lg bg-white/5 hover:bg-pink-500/10 text-muted-foreground hover:text-pink-400 transition-all border border-white/5"
                      title="Next batch"
                    >
                      <RefreshCw className={`w-3 h-3 ${instaRefreshing ? 'animate-spin' : ''}`} />
                    </button>
                  )}
                </div>
              </div>

              {/* Content */}
              <AnimatePresence mode="wait">
                {trendingTab === 'youtube' ? (
                  /* YouTube Trending list */
                  <motion.div
                    key="yt-tab"
                    initial={{ opacity: 0, x: -10 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -10 }}
                    transition={{ duration: 0.25 }}
                    className="divide-y divide-white/5 max-h-[320px] overflow-y-auto scrollbar-hide"
                  >
                    {buildTrendingList(trendingSongs).map((s, idx) => (
                      <div
                        key={s.videoId}
                        className="row-slide flex items-center gap-3 px-3 py-2.5 hover:bg-white/[0.04] group cursor-pointer"
                        onClick={() => handleSelectResult({ videoId: s.videoId, title: s.title, thumbnail: s.thumbnail, duration: 0, channel: s.channel }, 'play')}
                      >
                        <span className={`text-[10px] font-mono w-4 text-center shrink-0 ${idx < 3 ? 'text-red-400 font-bold' : 'text-white/20'}`}>{idx + 1}</span>
                        <div className="relative shrink-0">
                          <img src={s.thumbnail} alt={s.title} className="w-12 h-9 object-cover rounded-lg border border-white/8" />
                          <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity rounded-lg flex items-center justify-center">
                            <Play className="w-3.5 h-3.5 text-white fill-white" />
                          </div>
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-xs font-bold truncate text-white/85 group-hover:text-white transition-colors">{s.title}</p>
                          <p className="text-[10px] text-muted-foreground truncate mt-0.5">{s.channel}</p>
                        </div>
                        <span className="text-[9px] bg-red-500/10 text-red-400 px-1.5 py-0.5 rounded font-bold border border-red-500/15 shrink-0">{s.badge}</span>
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); handleSelectResult({ videoId: s.videoId, title: s.title, thumbnail: s.thumbnail, duration: 0, channel: s.channel }, 'queue'); }}
                          className="chip-pop w-6 h-6 flex items-center justify-center rounded-lg bg-white/5 hover:bg-red-500/20 text-white/20 hover:text-red-400 border border-white/8 opacity-0 group-hover:opacity-100 shrink-0"
                          title="Queue"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </motion.div>
                ) : (
                  /* Instagram Trending Horizontal Scroll */
                  <div className="min-h-[220px]">
                    {instaLoading ? (
                      <div className="flex flex-col items-center justify-center h-full text-muted-foreground space-y-3 py-10">
                        <Loader2 className="w-6 h-6 animate-spin text-pink-400" />
                        <p className="text-[10px] font-bold tracking-widest uppercase">Fetching Trending Reels...</p>
                      </div>
                    ) : (
                      <motion.div
                        key="insta-scroll"
                        initial={{ opacity: 0, x: 10 }}
                        animate={{ opacity: 1, x: 0 }}
                        exit={{ opacity: 0, x: 10 }}
                        transition={{ duration: 0.25 }}
                      >
                        <div className="flex overflow-x-auto gap-3 p-3 pb-4 snap-x snap-mandatory" style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}>
                          <style>{`
                            .flex.overflow-x-auto::-webkit-scrollbar {
                              display: none;
                            }
                          `}</style>
                          {instaBatches.flat().map((s, index) => (
                            <div
                              key={`${s.videoId}-${index}`}
                              className="chip-pop flex flex-col gap-1.5 p-2 bg-white/[0.02] hover:bg-white/[0.06] hover:border-pink-500/30 border border-white/5 rounded-xl group cursor-pointer min-w-[150px] w-[150px] xl:min-w-[175px] xl:w-[175px] shrink-0 snap-start"
                              onClick={() => handleSelectResult({ videoId: s.videoId, title: s.title, thumbnail: s.thumbnail, duration: 0, channel: s.channel }, 'play')}
                            >
                              <div className="relative w-full rounded-lg overflow-hidden border border-white/8" style={{ aspectRatio: '16/9' }}>
                                <img src={s.thumbnail} alt={s.title} className="w-full h-full object-cover" />
                                <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                                  <Play className="w-6 h-6 text-white fill-white drop-shadow-md" />
                                </div>
                                <span className="absolute top-1 left-1 text-[8px] bg-black/70 text-pink-300 px-1.5 py-0.5 rounded font-bold border border-pink-500/20 backdrop-blur-sm">{s.badge}</span>
                              </div>
                              <div className="min-w-0 mt-1">
                                <p className="text-[11px] font-bold truncate text-white/90 leading-tight">{s.title}</p>
                                <p className="text-[9px] text-white/40 truncate mt-0.5 font-medium">{s.channel}</p>
                              </div>
                              <button
                                type="button"
                                onClick={(e) => { e.stopPropagation(); handleSelectResult({ videoId: s.videoId, title: s.title, thumbnail: s.thumbnail, duration: 0, channel: s.channel }, 'queue'); }}
                                className="mt-auto flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-lg bg-white/5 hover:bg-pink-500/20 text-white/50 hover:text-pink-400 text-[10px] font-bold border border-white/5 opacity-0 group-hover:opacity-100 transition-all"
                              >
                                <Plus className="w-3 h-3" /> Add to Queue
                              </button>
                            </div>
                          ))}
                        </div>
                      </motion.div>
                    )}
                  </div>
                )}
              </AnimatePresence>
            </div>

            {/* ── Music App Song Picker ── */}
            <div className="card-gradient-border rounded-2xl overflow-hidden">
              <div className="flex items-center justify-between px-3 py-2.5 border-b border-white/6 bg-gradient-to-r from-cyan-500/8 to-transparent">
                <div className="flex flex-wrap items-center gap-2">
                  <div
                    className="w-6 h-6 rounded-lg flex items-center justify-center shrink-0"
                    style={{ background: 'rgba(0,212,212,0.1)', border: '1px solid rgba(0,212,212,0.2)' }}
                  >
                    <Smartphone className="w-3.5 h-3.5 text-cyan-400" />
                  </div>
                  <h3 className="text-xs font-extrabold text-white/80">🎧 Device Song</h3>
                  <span className="text-[9px] bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 px-2 py-0.5 rounded-full font-bold flex items-center gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                    Shared With The Room
                  </span>
                  {localFiles.length > 0 && (
                    <span className="text-[9px] bg-cyan-400/20 text-cyan-400 px-1.5 py-0.5 rounded-full font-bold">{localFiles.length} songs</span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => localFileInputRef.current?.click()}
                  className="chip-pop flex items-center gap-1 px-2.5 py-1 rounded-lg bg-cyan-500/10 hover:bg-cyan-500/20 text-cyan-400 border border-cyan-400/25 text-[10px] font-bold shrink-0"
                >
                  🎵 Add Song
                </button>
                <input
                  ref={localFileInputRef}
                  type="file"
                  accept="audio/*,audio/mpeg,audio/mp3,audio/mp4,audio/wav,audio/ogg,audio/aac,audio/flac,audio/x-m4a,.mp3,.wav,.ogg,.aac,.flac,.m4a,.opus"
                  multiple
                  className="hidden"
                  onChange={handleLocalFileSelect}
                />

                {/* 📱 Mobile File Guide Bottom Sheet */}
                <AnimatePresence>
                  {showMobileFileGuide && (
                    <motion.div
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                      className="fixed inset-0 z-[999] bg-black/70 backdrop-blur-sm flex items-end"
                      onClick={() => setShowMobileFileGuide(false)}
                    >
                      <motion.div
                        initial={{ y: 300 }}
                        animate={{ y: 0 }}
                        exit={{ y: 300 }}
                        transition={{ type: 'spring', damping: 25 }}
                        onClick={(e) => e.stopPropagation()}
                        className="w-full bg-[#0d1525] rounded-t-3xl border-t border-cyan-500/20 p-5 pb-8"
                      >
                        <div className="w-10 h-1 bg-white/20 rounded-full mx-auto mb-5" />
                        <p className="text-white font-extrabold text-base mb-1">📱 Mobile Pe Song Kaise Add Karo?</p>
                        <p className="text-white/50 text-xs mb-5">Files app mein "No items" aata hai? Yeh guide follow karo:</p>

                        {/* Step 1 */}
                        <div className="flex items-start gap-3 mb-4">
                          <div className="w-7 h-7 rounded-full bg-cyan-500 text-black font-extrabold text-xs flex items-center justify-center shrink-0">1</div>
                          <div>
                            <p className="text-white font-bold text-sm">"Files" tap karo</p>
                            <p className="text-white/50 text-xs">Neeche wala button tap karne ke baad Files select karo</p>
                          </div>
                        </div>

                        {/* Step 2 */}
                        <div className="flex items-start gap-3 mb-4">
                          <div className="w-7 h-7 rounded-full bg-cyan-500 text-black font-extrabold text-xs flex items-center justify-center shrink-0">2</div>
                          <div>
                            <p className="text-white font-bold text-sm">☰ (3 lines) tap karo — top left</p>
                            <p className="text-white/50 text-xs">Files app ka menu khulega</p>
                          </div>
                        </div>

                        {/* Step 3 */}
                        <div className="flex items-start gap-3 mb-5">
                          <div className="w-7 h-7 rounded-full bg-cyan-500 text-black font-extrabold text-xs flex items-center justify-center shrink-0">3</div>
                          <div>
                            <p className="text-white font-bold text-sm">"Audio" category select karo</p>
                            <p className="text-white/50 text-xs">Saare downloaded songs wahan milenge! 🎵</p>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => {
                            setShowMobileFileGuide(false);
                            setTimeout(() => localFileInputRef.current?.click(), 100);
                          }}
                          className="w-full py-3.5 rounded-2xl bg-gradient-to-r from-cyan-500 to-blue-600 text-black font-extrabold text-sm shadow-lg shadow-cyan-500/30 active:scale-95 transition-all"
                        >
                          ✅ Samajh Gaya — Files Kholo
                        </button>
                      </motion.div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>

              {localFiles.length === 0 ? (
                <div
                  onClick={() => localFileInputRef.current?.click()}
                  className="py-6 flex flex-col items-center justify-center gap-2 text-white/20 hover:text-white/40 transition-colors cursor-pointer group"
                  style={{ perspective: '700px' }}
                >
                  <div className="animate-float-3d mb-1">
                    <div className="w-12 h-12 rounded-2xl bg-white/5 group-hover:bg-cyan-500/10 group-hover:border-cyan-500/40 border border-white/10 flex items-center justify-center transition-all shadow-[0_0_24px_rgba(0,212,212,0.0)] group-hover:shadow-[0_0_24px_rgba(0,212,212,0.2)]">
                      <Smartphone className="w-6 h-6 text-cyan-400" />
                    </div>
                  </div>
                  <p className="text-xs font-semibold text-center px-4 text-white/80 group-hover:text-cyan-300 transition-colors">
                    Select audio files from your device
                  </p>
                  <span className="text-[10px] text-cyan-400/70 font-medium text-center px-4">Plays for every member in the room • Click to select</span>
                  <span className="text-[9px] text-white/30 text-center px-4 mt-0.5">📱 Mobile: Files app → ☰ Menu → Audio/Music folder</span>
                </div>
              ) : (
                <div className="divide-y divide-white/5 max-h-[180px] overflow-y-auto scrollbar-hide">
                  {localFiles.map((file, idx) => {
                    const isCurrent = !!file.mediaId && file.mediaId === deviceMediaId;
                    const isPlaying = isCurrent && activeRoom.isPlaying;
                    const isUploading = deviceBusy === file.name;
                    return (
                      <div key={file.id || idx} className={`row-slide flex items-center gap-3 px-3 py-2 group ${isCurrent ? 'bg-cyan-400/[0.04]' : 'hover:bg-white/[0.02]'}`}>
                        <button
                          onClick={() => playLocalFile(idx)}
                          disabled={isUploading}
                          className={`chip-pop w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${isCurrent ? 'bg-cyan-500 text-black shadow-[0_0_14px_rgba(0,212,212,0.4)]' : 'bg-white/5 text-white/50 hover:bg-cyan-500/25 hover:text-cyan-400 border border-white/8'} ${isUploading ? 'opacity-50' : ''}`}
                        >
                          {isUploading ? <Loader2 className="w-3 h-3 animate-spin" /> : isPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3 ml-0.5 fill-current" />}
                        </button>
                        <div className="flex-grow min-w-0">
                          <p className={`text-xs font-semibold truncate ${isCurrent ? 'text-cyan-400' : 'text-white/80'}`}>{file.name}</p>
                          <p className={`text-[9px] font-medium ${isUploading ? 'text-amber-400/80' : 'text-emerald-400/80'}`}>
                            {isUploading
                              ? 'Sharing with the room…'
                              : isPlaying
                                ? 'Playing for everyone'
                                : isCurrent
                                  ? 'Paused for everyone'
                                  : file.mediaId
                                    ? 'Saved • Shared with the room'
                                    : 'Saved on device • Tap plays it for everyone'}
                          </p>
                        </div>
                        <button onClick={() => removeLocalFile(idx)} className="chip-pop p-1 rounded-lg text-white/20 hover:text-red-400 hover:bg-red-500/10 opacity-0 group-hover:opacity-100">
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
              {deviceNote && (
                <p className="px-3 py-2 text-[10px] font-semibold text-amber-400/90 bg-amber-500/[0.06] border-t border-white/5">
                  {deviceNote}
                </p>
              )}
            </div>

            {/* ── Music App Picker Modal ── */}
            <AnimatePresence>
              {showAppPicker && (
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-4"
                  style={{ background: 'rgba(0,0,0,0.75)', backdropFilter: 'blur(6px)' }}
                  onClick={(e) => { if (e.target === e.currentTarget) setShowAppPicker(false); }}
                >
                  <motion.div
                    initial={{ y: 60, opacity: 0, scale: 0.95 }}
                    animate={{ y: 0, opacity: 1, scale: 1 }}
                    exit={{ y: 60, opacity: 0, scale: 0.95 }}
                    transition={{ type: 'spring', damping: 26, stiffness: 320 }}
                    className="w-full max-w-sm rounded-2xl border border-white/10 overflow-hidden"
                    style={{ background: 'linear-gradient(160deg, #0e1020 0%, #090b14 100%)' }}
                  >
                    {/* Header */}
                    <div className="flex items-center justify-between px-4 py-3.5 border-b border-white/8">
                      <div>
                        <h3 className="font-extrabold text-sm text-white">🎧 Device Songs</h3>
                        <p className="text-[10px] text-muted-foreground mt-0.5">Pick songs stored on your device</p>
                      </div>
                      <button onClick={() => { setShowAppPicker(false); setSelectedApp(null); }} className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-white/40">
                        <X className="w-4 h-4" />
                      </button>
                    </div>

                    {!selectedApp ? (
                      /* App Grid / Single Device Option */
                      <div className="p-3 flex flex-col gap-2">
                        {MUSIC_APPS.map((app) => (
                          <button
                            key={app.id}
                            onClick={() => selectMusicApp(app.id)}
                            className="flex items-center gap-3.5 p-3.5 rounded-xl border border-cyan-500/30 hover:border-cyan-400/60 bg-gradient-to-r from-cyan-500/10 via-white/[0.03] to-transparent hover:from-cyan-500/20 transition-all text-left group"
                          >
                            <div className="w-11 h-11 rounded-xl bg-cyan-500/20 border border-cyan-400/30 flex items-center justify-center text-2xl shrink-0 group-hover:scale-110 transition-transform">
                              {app.emoji}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between">
                                <p className="text-xs font-bold text-white group-hover:text-cyan-300 transition-colors">
                                  {app.name}
                                </p>
                                <span className="text-[9px] px-1.5 py-0.5 rounded bg-cyan-400/20 text-cyan-300 font-semibold">
                                  Files / Storage
                                </span>
                              </div>
                              <p className="text-[10px] text-white/40 mt-0.5">
                                {app.desc}
                              </p>
                              <p className="text-[10px] text-cyan-400 font-semibold mt-1.5 flex items-center gap-1">
                                <span>📁 Open your Files app and pick a song</span>
                                <span>→</span>
                              </p>
                            </div>
                          </button>
                        ))}
                      </div>
                    ) : (
                      /* Song List from selected app */
                      <div className="flex flex-col">
                        <div className="flex items-center gap-2 px-3 py-2 border-b border-white/6 bg-white/[0.02]">
                          <button onClick={() => setSelectedApp(null)} className="p-1 rounded text-white/40 hover:text-white">
                            <ArrowLeft className="w-3.5 h-3.5" />
                          </button>
                          <span className="text-[11px] font-bold text-white/70">{MUSIC_APPS.find(a => a.id === selectedApp)?.emoji} {MUSIC_APPS.find(a => a.id === selectedApp)?.name}</span>
                          <span className="ml-auto text-[9px] text-muted-foreground">{addedSongs.size} added</span>
                        </div>
                        <div className="divide-y divide-white/5 max-h-64 overflow-y-auto scrollbar-hide">
                          {appSongs.map((song) => (
                            <div key={song.videoId} className="flex items-center gap-3 px-3 py-2.5 hover:bg-white/[0.03] group">
                              <img src={song.thumbnail} alt={song.title} className="w-10 h-7 rounded object-cover shrink-0" />
                              <div className="flex-1 min-w-0">
                                <p className="text-xs font-semibold truncate text-white/90">{song.title}</p>
                                <p className="text-[9px] text-muted-foreground truncate">{song.artist}</p>
                              </div>
                              <button
                                onClick={() => addAppSongToQueue(song)}
                                disabled={addedSongs.has(song.videoId)}
                                className={`shrink-0 flex items-center gap-1 px-2.5 py-1 rounded-full text-[9px] font-bold transition-all border ${
                                  addedSongs.has(song.videoId)
                                    ? 'bg-green-500/10 text-green-400 border-green-500/20'
                                    : 'bg-cyan-500/10 hover:bg-cyan-500/25 text-cyan-400 border-cyan-400/20'
                                }`}
                              >
                                {addedSongs.has(song.videoId) ? <><Check className="w-2.5 h-2.5" /> Added</> : <><Plus className="w-2.5 h-2.5" /> Add</>}
                              </button>
                            </div>
                          ))}
                        </div>
                        <div className="p-3 border-t border-white/6">
                          <button
                            onClick={() => setShowAppPicker(false)}
                            className="w-full py-2.5 rounded-xl bg-cyan-500 hover:opacity-95 text-black font-extrabold text-xs transition-all"
                          >
                            Done ✓
                          </button>
                        </div>
                      </div>
                    )}
                  </motion.div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>

        {/* Right Sidebar - Tabbed Chat, Voice call, Spotify Import */}
        <>
          {/* Desktop Right Sidebar */}
          <div className="hidden lg:flex w-80 xl:w-96 2xl:w-[420px] flex-col border-l border-white/8 bg-[#070a16]/60 backdrop-blur-2xl shrink-0 h-full">
            <TrackDeck
              current={activeRoom.currentTrack}
              history={history}
              isPlaying={activeRoom.isPlaying}
              accentHue={moodHue}
            />
            {(activeRoom.currentTrack || history.length > 0) && (
              <div className="w-full h-px bg-white/6 shrink-0" />
            )}
            <div className="flex-1 min-h-0 flex flex-col">
              <SocialPanel
                activeTab={sidebarTab}
                setActiveTab={setSidebarTab}
                messages={humanMessages}
                chatInput={chatInput}
                setChatInput={setChatInput}
                onSend={handleSendChat}
                userId={user?.userId || ''}
                members={members}
                chatScrollRef={chatScrollRef}

                // Voice & Video Call
                inVoice={inVoice}
                setInVoice={setInVoice}
                micMuted={micMuted}
                setMicMuted={setMicMuted}
                videoEnabled={videoEnabled}
                setVideoEnabled={setVideoEnabled}
                activeSpeakers={activeSpeakers}
                micVolume={micVolume}
                voiceError={voiceError}
                mediaStream={mediaStreamRef.current}
                voiceStates={voiceStates}

                // Spotify
                spotifyUrl={spotifyUrl}
                setSpotifyUrl={setSpotifyUrl}
                importStatus={importStatus}
                importProgress={importProgress}
                onSpotifyImport={handleSpotifyImport}
              />
            </div>
          </div>

          {/* Mobile drawer overlay */}
          <AnimatePresence>
            {showChat && (
              <motion.div
                initial={{ y: '100%' }}
                animate={{ y: 0 }}
                exit={{ y: '100%' }}
                transition={{ type: 'spring', damping: 28, stiffness: 300 }}
                className="lg:hidden fixed inset-0 z-50 flex flex-col"
                style={{ top: '56px' }}
              >
                <div className="flex-1 min-h-0 bg-[#090b14] flex flex-col overflow-hidden">
                  <div className="flex items-center justify-between px-4 py-2.5 border-b border-white/8 bg-black/30">
                    <h3 className="font-extrabold text-[11px] tracking-[0.18em] uppercase text-cyan-400 flex items-center gap-2">
                      <span className="w-4 h-px bg-gradient-to-r from-cyan-400/70 to-transparent inline-block" />
                      Social Console
                    </h3>
                    <button
                      onClick={() => setShowChat(false)}
                      className="chip-pop p-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/8 text-white/50"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                  <SocialPanel
                    activeTab={sidebarTab}
                    setActiveTab={setSidebarTab}
                    messages={humanMessages}
                    chatInput={chatInput}
                    setChatInput={setChatInput}
                    onSend={handleSendChat}
                    userId={user?.userId || ''}
                    members={members}
                    chatScrollRef={chatScrollRef}
                    
                    // Voice & Video Call
                    inVoice={inVoice}
                    setInVoice={setInVoice}
                    micMuted={micMuted}
                    setMicMuted={setMicMuted}
                    videoEnabled={videoEnabled}
                    setVideoEnabled={setVideoEnabled}
                    activeSpeakers={activeSpeakers}
                    micVolume={micVolume}
                    voiceError={voiceError}
                    mediaStream={mediaStreamRef.current}
                    voiceStates={voiceStates}
                    
                    // Spotify
                    spotifyUrl={spotifyUrl}
                    setSpotifyUrl={setSpotifyUrl}
                    importStatus={importStatus}
                    importProgress={importProgress}
                    onSpotifyImport={handleSpotifyImport}
                  />
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </>
      </main>
    </div>
  );
}

// Local Video Stream Renderer Component
function LocalVideoTile({ stream }: { stream: MediaStream | null }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    if (videoRef.current && stream) {
      videoRef.current.srcObject = stream;
    }
  }, [stream]);

  if (!stream || stream.getVideoTracks().length === 0) return null;

  return (
    <div className="relative w-full h-36 rounded-xl overflow-hidden border border-cyan-400/40 shadow-[0_0_24px_rgba(0,212,212,0.15)] bg-black">
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        className="w-full h-full object-cover transform -scale-x-100"
      />
      <div className="absolute top-2 left-2 px-2 py-0.5 rounded bg-black/60 backdrop-blur-md text-[9px] font-bold text-cyan-400 border border-cyan-400/30 flex items-center gap-1">
        <Video className="w-3 h-3 text-cyan-400 animate-pulse" /> Live Camera
      </div>
    </div>
  );
}

// Redesigned Tabbed Social Panel
const SocialPanel = memo(function SocialPanel({
  activeTab,
  setActiveTab,
  messages,
  chatInput,
  setChatInput,
  onSend,
  userId,
  members,
  chatScrollRef,

  // Voice & Video Chat
  inVoice,
  setInVoice,
  micMuted,
  setMicMuted,
  videoEnabled,
  setVideoEnabled,
  activeSpeakers,
  micVolume,
  voiceError,
  mediaStream,
  voiceStates,

  // Spotify
  spotifyUrl,
  setSpotifyUrl,
  importStatus,
  importProgress,
  onSpotifyImport,
}: {
  activeTab: 'chat' | 'spotify';
  setActiveTab: (t: 'chat' | 'spotify') => void;
  messages: any[];
  chatInput: string;
  setChatInput: (v: string) => void;
  onSend: (e: React.FormEvent) => void;
  userId: string;
  members: any[];
  chatScrollRef: React.RefObject<HTMLDivElement | null>;

  // Voice & Video Call
  inVoice: boolean;
  setInVoice: (v: boolean) => void;
  micMuted: boolean;
  setMicMuted: (v: boolean) => void;
  videoEnabled: boolean;
  setVideoEnabled: (v: boolean) => void;
  activeSpeakers: string[];
  micVolume: number;
  voiceError: string | null;
  mediaStream: MediaStream | null;
  voiceStates?: Record<string, any>;

  // Spotify
  spotifyUrl: string;
  setSpotifyUrl: (u: string) => void;
  importStatus: 'idle' | 'analyzing' | 'matching' | 'queueing' | 'success';
  importProgress: number;
  onSpotifyImport: (e: React.FormEvent) => void;
}) {
  return (
    <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
      {/* Sidebar Tabs Head */}
      <div className="flex border-b border-white/6 bg-black/25 shrink-0 p-1.5 gap-1">
        <button
          onClick={() => setActiveTab('chat')}
          className={`relative flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-xs font-bold transition-colors ${
            activeTab === 'chat' ? 'text-cyan-300' : 'text-white/40 hover:text-white/60'
          }`}
        >
          {activeTab === 'chat' && (
            <motion.div
              layoutId="social-tab-pill"
              className="absolute inset-0 rounded-xl"
              style={{
                background: 'rgba(0,212,212,0.12)',
                border: '1px solid rgba(0,212,212,0.3)',
                boxShadow: '0 0 16px rgba(0,212,212,0.15), inset 0 1px 0 rgba(255,255,255,0.06)',
              }}
              transition={{ type: 'spring', stiffness: 420, damping: 34 }}
            />
          )}
          <MessageCircle className="relative z-10 w-3.5 h-3.5" />
          <span className="relative z-10">Chat</span>
        </button>
        <button
          onClick={() => setActiveTab('spotify')}
          className={`relative flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-xs font-bold transition-colors ${
            activeTab === 'spotify' ? 'text-purple-300' : 'text-white/40 hover:text-white/60'
          }`}
        >
          {activeTab === 'spotify' && (
            <motion.div
              layoutId="social-tab-pill"
              className="absolute inset-0 rounded-xl"
              style={{
                background: 'linear-gradient(135deg, rgba(168,85,247,0.14) 0%, rgba(124,58,237,0.1) 100%)',
                border: '1px solid rgba(168,85,247,0.3)',
                boxShadow: '0 0 16px rgba(168,85,247,0.15), inset 0 1px 0 rgba(255,255,255,0.06)',
              }}
              transition={{ type: 'spring', stiffness: 420, damping: 34 }}
            />
          )}
          <Sparkles className="relative z-10 w-3.5 h-3.5" />
          <span className="relative z-10">Spotify Import</span>
        </button>
      </div>

      {/* Sidebar Tab Panels */}
      <div className="flex-1 flex flex-col overflow-hidden min-h-0 relative">
        <AnimatePresence mode="wait">
          {/* TAB 1: Chat Panel */}
          {activeTab === 'chat' && (
            <motion.div
              key="chat-tab"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="flex flex-col h-full overflow-hidden"
            >
              {/* Members listening header */}
              <div className="px-4 py-3 border-b border-white/6 shrink-0 bg-black/10">
                <p className="text-[10px] text-muted-foreground uppercase tracking-[0.2em] font-extrabold mb-2 flex items-center gap-2">
                  <span className="w-4 h-px bg-gradient-to-r from-cyan-400/60 to-transparent inline-block" />
                  {members.length} {members.length === 1 ? 'Person' : 'People'} Vibe-Listening
                </p>
                <div className="flex flex-wrap gap-1.5 max-h-[75px] overflow-y-auto scrollbar-hide">
                  {members.map((m) => {
                    const isSpeaking = activeSpeakers?.includes(m.userId);
                    return (
                      <div
                        key={m.userId}
                        className={`flex items-center gap-1.5 border rounded-full px-2.5 py-1 transition-all duration-200 ${
                          isSpeaking
                            ? 'border-cyan-400/60 bg-cyan-400/10 shadow-[0_0_12px_rgba(0,212,212,0.25)]'
                            : 'bg-white/[0.04] border-white/8'
                        }`}
                      >
                        <div
                          className={`w-4 h-4 rounded-full flex items-center justify-center text-[8px] font-bold text-white shrink-0 transition-shadow ${isSpeaking ? 'ring-2 ring-cyan-400/60' : ''}`}
                          style={{ backgroundColor: m.avatarColor }}
                        >
                          {m.displayName.charAt(0).toUpperCase()}
                        </div>
                        <span className={`text-[10px] font-semibold max-w-[65px] truncate ${isSpeaking ? 'text-cyan-300' : 'text-white/70'}`}>
                          {m.displayName}
                        </span>
                        {isSpeaking && <Volume2 className="w-2.5 h-2.5 text-cyan-400 animate-pulse shrink-0" />}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Chat Messages list */}
              <div
                ref={chatScrollRef}
                className="flex-1 overflow-y-auto px-4 py-4 space-y-3 min-h-0 scrollbar-hide"
              >
                {messages.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-center gap-3 text-white/20 py-12">
                    <div className="w-12 h-12 rounded-xl bg-white/3 border border-white/6 flex items-center justify-center">
                      <MessageCircle className="w-6 h-6 text-cyan-400/40" />
                    </div>
                    <div>
                      <p className="text-xs font-bold text-muted-foreground">Quiet in here</p>
                      <p className="text-[11px] text-white/20 mt-0.5">Send a message to start vibing! 👋</p>
                    </div>
                  </div>
                ) : (
                  <AnimatePresence initial={false}>
                    {messages.map((msg, idx) => {
                      const isMe = msg.userId === userId;
                      const prevMsg = messages[idx - 1];
                      const showAvatar = !isMe && prevMsg?.userId !== msg.userId;
                      const showName = !isMe && showAvatar;

                      return (
                        <motion.div
                          key={msg.id}
                          initial={{ opacity: 0, y: 6, scale: 0.98 }}
                          animate={{ opacity: 1, y: 0, scale: 1 }}
                          className={`flex gap-2.5 ${isMe ? 'flex-row-reverse' : 'flex-row'} items-end`}
                        >
                          {!isMe && (
                            <div className={`w-6.5 h-6.5 shrink-0 ${showAvatar ? 'opacity-100' : 'opacity-0'}`}>
                              <div
                                className="w-6.5 h-6.5 rounded-full flex items-center justify-center text-[10px] font-extrabold text-white"
                                style={{ backgroundColor: msg.avatarColor }}
                              >
                                {msg.displayName.charAt(0).toUpperCase()}
                              </div>
                            </div>
                          )}

                          <div className={`flex flex-col max-w-[75%] ${isMe ? 'items-end' : 'items-start'}`}>
                            {showName && (
                              <span className="text-[9px] text-muted-foreground mb-0.5 pl-1 font-semibold">
                                {msg.displayName}
                              </span>
                            )}
                            <div
                              className={`rounded-2xl px-3.5 py-2 text-xs leading-relaxed break-words ${
                                isMe
                                  ? 'bg-gradient-to-br from-cyan-400 to-blue-500 text-black font-semibold rounded-br-md shadow-[0_4px_16px_rgba(0,212,212,0.25)]'
                                  : 'bg-white/[0.06] text-white/90 rounded-bl-md border border-white/8 shadow-[0_2px_10px_rgba(0,0,0,0.25)]'
                              }`}
                            >
                              {msg.text}
                            </div>
                            <span className="text-[8px] text-white/20 mt-1 px-1">
                              {format(new Date(msg.timestamp), 'h:mm a')}
                            </span>
                          </div>
                        </motion.div>
                      );
                    })}
                  </AnimatePresence>
                )}
              </div>

              {/* Chat Input form */}
              <form onSubmit={onSend} className="p-3 border-t border-white/6 bg-black/10 shrink-0">
                <div className="input-glow flex items-center gap-2 bg-white/[0.03] border border-white/8 rounded-xl px-3 py-1.5 focus-within:border-cyan-400/40 transition-all">
                  <input
                    type="text"
                    placeholder="Chat with the room..."
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                    className="flex-1 bg-transparent text-xs outline-none placeholder:text-white/20 py-1"
                  />
                  <button
                    type="submit"
                    disabled={!chatInput.trim()}
                    className="chip-pop w-7 h-7 flex items-center justify-center rounded-lg bg-gradient-to-br from-cyan-400 to-blue-500 text-black disabled:opacity-30 disabled:from-white/20 disabled:to-white/20 shrink-0"
                  >
                    <Send className="w-3.5 h-3.5" />
                  </button>
                </div>
              </form>
            </motion.div>
          )}

          {/* TAB 2: Spotify Import Panel */}
          {activeTab === 'spotify' && (
            <motion.div
              key="spotify-tab"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="flex flex-col h-full p-4 overflow-y-auto scrollbar-hide justify-between"
            >
              <div className="space-y-4">
                <div className="flex items-center gap-3">
                  <div
                    className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
                    style={{
                      background: 'linear-gradient(145deg, rgba(168,85,247,0.22), rgba(124,58,237,0.08))',
                      border: '1px solid rgba(168,85,247,0.35)',
                      boxShadow: '0 0 20px rgba(168,85,247,0.18), inset 0 1px 0 rgba(255,255,255,0.08)',
                    }}
                  >
                    <Sparkles className="w-5 h-5 text-purple-400" />
                  </div>
                  <div>
                    <h4 className="text-sm font-bold text-white" style={{ fontFamily: 'var(--app-font-display)' }}>Spotify Playlist Importer</h4>
                    <p className="text-[11px] text-white/40 leading-normal">
                      Paste playlist URL to add tracks directly to the room's listening queue.
                    </p>
                  </div>
                </div>

                {importStatus === 'idle' ? (
                  <form onSubmit={onSpotifyImport} className="space-y-3 pt-2">
                    <div>
                      <input
                        type="url"
                        placeholder="https://open.spotify.com/playlist/..."
                        value={spotifyUrl}
                        onChange={(e) => setSpotifyUrl(e.target.value)}
                        className="input-glow w-full px-3.5 py-3 rounded-xl bg-white/[0.03] border border-white/8 outline-none text-xs focus:border-purple-400/50 transition-all"
                        required
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={!spotifyUrl.trim()}
                      className="btn-shine w-full py-3.5 rounded-xl font-bold transition-all flex items-center justify-center gap-2 text-xs text-white disabled:opacity-40 cursor-pointer"
                      style={{
                        background: spotifyUrl.trim()
                          ? 'linear-gradient(135deg, #a855f7 0%, #7c3aed 100%)'
                          : 'rgba(255,255,255,0.05)',
                        border: spotifyUrl.trim()
                          ? '1px solid rgba(168,85,247,0.3)'
                          : '1px solid rgba(255,255,255,0.08)',
                        boxShadow: spotifyUrl.trim() ? '0 6px 20px rgba(124,58,237,0.25)' : 'none',
                      }}
                    >
                      <Library className="w-4 h-4" />
                      <span>Parse &amp; Import Songs</span>
                    </button>
                  </form>
                ) : (
                  <div className="space-y-5 pt-4">
                    {/* Status Step Card */}
                    <div className="rounded-xl border border-white/6 p-4 bg-white/[0.01]">
                      {/* Loading Ring */}
                      <div className="flex items-center gap-3.5 mb-4">
                        {importStatus !== 'success' ? (
                          <Loader2 className="w-5 h-5 animate-spin text-purple-400 shrink-0" />
                        ) : (
                          <div className="w-5 h-5 rounded-full bg-green-500/20 flex items-center justify-center text-xs text-green-400 font-bold shrink-0">
                            ✓
                          </div>
                        )}
                        <span className="text-xs font-bold text-white/90">
                          {importStatus === 'analyzing' && 'Analyzing Spotify URL...'}
                          {importStatus === 'matching' && 'Fetching & matching tracks to YouTube databases...'}
                          {importStatus === 'queueing' && 'Queueing matches to SyncBeat player...'}
                          {importStatus === 'success' && 'Playlist matched successfully!'}
                        </span>
                      </div>

                      {/* Progress bar */}
                      <div className="w-full bg-white/5 h-1.5 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-purple-500 to-indigo-500 transition-all duration-500 rounded-full"
                          style={{ width: `${importProgress}%`, boxShadow: '0 0 12px rgba(168,85,247,0.6)' }}
                        />
                      </div>
                    </div>

                    {/* Showing tracks list matching during matching stages */}
                    <div className="space-y-2">
                      <p className="text-[10px] text-muted-foreground uppercase tracking-[0.2em] font-bold">Matched Playlist Items</p>
                      <div className="space-y-1.5">
                        {[
                          { title: 'Arijit Singh - Tum Hi Ho', status: importProgress >= 40 ? 'matched' : 'pending' },
                          { title: 'Arijit Singh - Channa Mereya', status: importProgress >= 55 ? 'matched' : 'pending' },
                          { title: 'Ajay-Atul - Zingaat', status: importProgress >= 70 ? 'matched' : 'pending' },
                          { title: 'Ed Sheeran - Shape of You', status: importProgress >= 85 ? 'matched' : 'pending' },
                          { title: 'Coldplay - Hymn For The Weekend', status: importProgress >= 95 ? 'matched' : 'pending' },
                        ].map((track, i) => (
                          <div
                            key={i}
                            className="row-slide flex items-center justify-between text-xs px-3 py-2 rounded-lg bg-white/[0.01] border border-white/5 hover:border-purple-500/25"
                          >
                            <span className={`truncate ${track.status === 'matched' ? 'text-white/80' : 'text-white/20'}`}>
                              {track.title}
                            </span>
                            <span
                              className={`text-[9px] font-bold uppercase tracking-wider shrink-0 ml-2 ${
                                track.status === 'matched' ? 'text-green-400' : 'text-white/10'
                              }`}
                            >
                              {track.status === 'matched' ? 'Matched' : 'Pending'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Showcase Spotify compatibility */}
              {importStatus === 'idle' && (
                <div className="rounded-xl border border-purple-500/10 p-3 bg-purple-500/[0.02] mt-4 flex items-start gap-2.5 text-left text-[11px] text-purple-300/60 leading-normal">
                  <span className="text-base shrink-0">💡</span>
                  <p>
                    All Spotify playlist imports are automatically matched against high-quality YouTube streams to
                    maintain synchronization for all room listeners.
                  </p>
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
});
