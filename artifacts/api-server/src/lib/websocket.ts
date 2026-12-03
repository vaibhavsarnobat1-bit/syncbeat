
import { WebSocketServer, WebSocket } from "ws";
import { IncomingMessage } from "http";
import { Server } from "http";
import { nanoid } from "nanoid";
import { resolveToken } from "./auth.js";
import {
  getRoomByInviteCode,
  resolveRoom,
  recordMembership,
  addMessageToRoom,
  updateRoomPlayback,
  deleteRoom,
  type ChatMessage,
  type RoomMember,
  type Track,
} from "./rooms.js";

interface WsClient extends WebSocket {
  userId: string;
  displayName: string;
  avatarColor: string;
  roomInviteCode: string;
  isAlive: boolean;
}

export function setupWebSocket(server: Server) {
  const wss = new WebSocketServer({ server, path: "/api/ws" });

  function broadcast(roomInviteCode: string, data: unknown, excludeUserId?: string) {
    const room = getRoomByInviteCode(roomInviteCode);
    if (!room) return;
    const msg = JSON.stringify(data);
    wss.clients.forEach((client) => {
      const ws = client as WsClient;
      if (
        ws.readyState === WebSocket.OPEN &&
        ws.roomInviteCode === roomInviteCode &&
        ws.userId !== excludeUserId
      ) {
        ws.send(msg);
      }
    });
  }

  function broadcastAll(roomInviteCode: string, data: unknown) {
    broadcast(roomInviteCode, data, undefined);
  }

  async function addSystemMessage(roomInviteCode: string, text: string): Promise<ChatMessage> {
    const msg: ChatMessage = {
      id: nanoid(8),
      userId: "system",
      displayName: "SyncBeat",
      avatarColor: "#7c3aed",
      text,
      timestamp: Date.now(),
      isSystem: true,
    };
    await addMessageToRoom(roomInviteCode, msg);
    return msg;
  }

  wss.on("connection", (ws: WebSocket, req: IncomingMessage) => {
    void handleConnection(ws, req);
  });

  async function handleConnection(ws: WebSocket, req: IncomingMessage): Promise<void> {
    const client = ws as WsClient;
    const url = new URL(req.url!, `http://${req.headers.host}`);
    const roomId = url.searchParams.get("roomId") || "";
    const user = await resolveToken(
      url.searchParams.get("token") || url.searchParams.get("t") || undefined
    );

    if (!user) {
      client.send(JSON.stringify({ type: "error", message: "Sign in required" }));
      client.close();
      return;
    }

    const userId = user.id;
    const displayName = user.displayName;
    const avatarColor = user.avatarColor;

    const room = await resolveRoom(roomId);
    if (!room) {
      client.send(JSON.stringify({ type: "error", message: "Room not found" }));
      client.close();
      return;
    }

    client.userId = userId;
    client.displayName = displayName;
    client.avatarColor = avatarColor;
    client.roomInviteCode = roomId;
    client.isAlive = true;

    const isHost = userId === room.hostUserId;
    // Everyone who joins gets play/stop/change control by default; the host can
    // revoke it per member from Room Settings. Control only works while the host
    // is in the room.
    const member: RoomMember = { userId, displayName, avatarColor, joinedAt: Date.now(), canChangeSong: true, canPause: true };
    room.members.set(userId, member);
    void recordMembership(roomId, { userId, displayName, avatarColor });

    const serializeMembers = () => Array.from(room.members.values()).map((m) => ({
      userId: m.userId,
      displayName: m.displayName,
      avatarColor: m.avatarColor,
      canChangeSong: !!m.canChangeSong,
      canPause: !!m.canPause,
      canControl: !!(m.canChangeSong || m.canPause),
    }));

    const members = serializeMembers();

    const currentComputedTime = room.isPlaying && room.lastSyncAt
      ? room.currentTime + (Date.now() - room.lastSyncAt) / 1000
      : room.currentTime;

    // Send full room state + complete chat history
    client.send(
      JSON.stringify({
        type: "room_state",
        room: {
          id: room.id,
          name: room.name,
          inviteCode: room.inviteCode,
          hostUserId: room.hostUserId,
          memberCount: room.members.size,
          currentTrack: room.currentTrack,
          queue: room.queue,
          history: room.history,
          isPlaying: room.isPlaying,
          currentTime: Math.max(0, currentComputedTime),
        },
        members,
        messages: room.messages,
      })
    );

    broadcast(
      roomId,
      {
        type: "user_joined",
        user: { userId, displayName, avatarColor },
        memberCount: room.members.size,
      },
      userId
    );

    client.on("pong", () => { client.isAlive = true; });

    client.on("message", (rawData) => {
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(rawData.toString());
      } catch {
        return;
      }

      const msgType = data.type as string;

      // ── Chat ──
      // Host always has control; members only if the host granted them permission.
      const isHost = userId === room.hostUserId;
      // Control is only honoured while the room host is present.
      const hostPresent = room.members.has(room.hostUserId);
      const canPause = isHost || (hostPresent && !!room.members.get(userId)?.canPause);
      const canChangeSong = isHost || (hostPresent && !!room.members.get(userId)?.canChangeSong);
      const serializeMembers = () => Array.from(room.members.values()).map((m) => ({
        userId: m.userId,
        displayName: m.displayName,
        avatarColor: m.avatarColor,
        canChangeSong: !!m.canChangeSong,
        canPause: !!m.canPause,
        canControl: !!(m.canChangeSong || m.canPause),
      }));

      if (msgType === "chat") {
        const chatMsg: ChatMessage = {
          id: nanoid(8),
          userId,
          displayName,
          avatarColor,
          text: String(data.text || "").slice(0, 500),
          timestamp: Date.now(),
          isSystem: false,
        };
        addMessageToRoom(roomId, chatMsg);
        broadcastAll(roomId, { type: "chat", message: chatMsg });

      } else if (msgType === "member_role") {
        // Host: grant/revoke a member's permission to change songs / play-pause.
        if (!isHost) return;
        const targetUserId = String(data.targetUserId || "");
        const target = room.members.get(targetUserId);
        if (!target || targetUserId === room.hostUserId) return;
        const grants: string[] = [];
        if (typeof data.canChangeSong === "boolean") {
          target.canChangeSong = data.canChangeSong;
          grants.push(`change songs ${data.canChangeSong ? "on" : "off"}`);
        }
        if (typeof data.canPause === "boolean") {
          target.canPause = data.canPause;
          grants.push(`play/pause ${data.canPause ? "on" : "off"}`);
        }
        broadcastAll(roomId, { type: "members_update", members: serializeMembers() });
        if (grants.length > 0) {
          addSystemMessage(roomId, `🎛️ ${target.displayName}: ${grants.join(", ")}`).then((m) => broadcastAll(roomId, { type: "chat", message: m }));
        }

      } else if (msgType === "member_transfer_host") {
        // Host only: transfer host powers to another member.
        if (!isHost) return;
        const targetUserId = String(data.targetUserId || "");
        const target = room.members.get(targetUserId);
        if (!target || targetUserId === room.hostUserId) return;
        const oldHost = room.members.get(room.hostUserId);
        if (oldHost) { oldHost.canChangeSong = false; oldHost.canPause = false; }
        room.hostUserId = targetUserId;
        target.canChangeSong = true;
        target.canPause = true;
        void updateRoomPlayback(room);
        broadcastAll(roomId, { type: "host_changed", hostUserId: targetUserId, members: serializeMembers() });
        addSystemMessage(roomId, `👑 ${target.displayName} is now the room host`).then((m) => broadcastAll(roomId, { type: "chat", message: m }));

      } else if (msgType === "member_remove") {
        // Host: kick a member out of the room.
        if (userId !== room.hostUserId) return;
        const targetUserId = String(data.targetUserId || "");
        const target = room.members.get(targetUserId);
        if (!target) return;
        if (targetUserId === room.hostUserId) return;
        room.members.delete(targetUserId);
        broadcastAll(roomId, { type: "member_removed", userId: targetUserId, memberCount: room.members.size });
        addSystemMessage(roomId, `👋 ${target.displayName} was removed by the host`).then((m) => broadcastAll(roomId, { type: "chat", message: m }));
        // Close that member's own socket if they are connected.
        wss.clients.forEach((c) => {
          const wsc = c as WsClient;
          if (wsc.roomInviteCode === roomId && wsc.userId === targetUserId && wsc.readyState === 1) {
            wsc.send(JSON.stringify({ type: "error", message: "You were removed from this room by the host" }));
            wsc.close();
          }
        });

      // ── Playback ──
      } else if (msgType === "play" && canPause) {
        room.isPlaying = true;
        room.currentTime = Math.max(0, Number(data.currentTime) || 0);
        room.lastSyncAt = Date.now();
        updateRoomPlayback(room);
        broadcastAll(roomId, { type: "play", currentTime: room.currentTime, timestamp: room.lastSyncAt });

      } else if (msgType === "pause" && canPause) {
        const ct = Math.max(0, Number(data.currentTime) || 0);
        // Drop only the truly spurious mobile-preload PAUSED at ~0:00 (a freshly
        // swapped stream reports PAUSED while its clock is still ~0:00). A real
        // user pause always carries a position >= 0.1s, so never block those —
        // the previous 20s/3s window froze playback ("can't stop/play").
        if (ct < 0.1) {
          return;
        }
        room.isPlaying = false;
        room.currentTime = ct;
        room.lastSyncAt = Date.now();
        updateRoomPlayback(room);
        broadcastAll(roomId, { type: "pause", currentTime: room.currentTime, timestamp: room.lastSyncAt });

      } else if (msgType === "seek" && canPause) {
        room.currentTime = Math.max(0, Number(data.currentTime) || 0);
        room.lastSyncAt = Date.now();
        updateRoomPlayback(room);
        broadcastAll(roomId, { type: "seek", currentTime: room.currentTime, isPlaying: room.isPlaying, timestamp: room.lastSyncAt });

      // ── Track change ──
      } else if (msgType === "track_change" && canChangeSong) {
        if (room.currentTrack) {
          room.history.unshift(room.currentTrack);
          if (room.history.length > 20) room.history.pop();
        }
        const newTrack: Track = {
          videoId: String(data.videoId || ""),
          title: String(data.title || ""),
          thumbnail: String(data.thumbnail || ""),
          duration: Number(data.duration) || 0,
          source: data.source === "device" ? "device" : "youtube",
          mediaId: data.mediaId ? String(data.mediaId) : undefined,
          uploadedBy: data.source === "device" ? displayName : undefined,
        };
        room.currentTrack = newTrack;
        room.isPlaying = true;
        room.currentTime = 0;
        room.lastSyncAt = Date.now();
        updateRoomPlayback(room);

        // Instant broadcast to all clients immediately with zero delay
        broadcastAll(roomId, {
          type: "track_change",
          track: room.currentTrack,
          queue: room.queue,
          history: room.history,
        });

        // Background system message in chat — "now playing"
        addSystemMessage(roomId, `🎵 Now Playing: ${newTrack.title}`).then((sysMsg) => {
          broadcastAll(roomId, { type: "chat", message: sysMsg });
        });

      // ── Queue: add ──
      } else if (msgType === "queue_add") {
        const track: Track = {
          videoId: String(data.videoId || ""),
          title: String(data.title || ""),
          thumbnail: String(data.thumbnail || ""),
          duration: Number(data.duration) || 0,
        };
        if (!room.queue.find(t => t.videoId === track.videoId)) {
          room.queue.push(track);
        }
        updateRoomPlayback(room);
        broadcastAll(roomId, { type: "queue_update", queue: room.queue, addedBy: displayName, addedTrack: track });

        // System message in chat — "added to queue"
        addSystemMessage(roomId, `📋 ${displayName} added "${track.title}" to queue`).then((sysMsg) => {
          broadcastAll(roomId, { type: "chat", message: sysMsg });
        });

      // ── Queue: remove ──
      } else if (msgType === "queue_remove" && canChangeSong) {
        const videoId = String(data.videoId || "");
        room.queue = room.queue.filter(t => t.videoId !== videoId);
        updateRoomPlayback(room);
        broadcastAll(roomId, { type: "queue_update", queue: room.queue });

      // ── Queue: skip to next (or clear if queue empty) ──
      } else if (msgType === "queue_skip" && canChangeSong) {
        if (room.currentTrack) {
          room.history.unshift(room.currentTrack);
          if (room.history.length > 20) room.history.pop();
        }
        if (room.queue.length > 0) {
          room.currentTrack = room.queue.shift()!;
          room.isPlaying = true;
          room.currentTime = 0;
        } else {
          room.currentTrack = null;
          room.isPlaying = false;
          room.currentTime = 0;
        }
        room.lastSyncAt = Date.now();
        updateRoomPlayback(room);

        // Instant broadcast to all clients immediately
        broadcastAll(roomId, {
          type: "track_change",
          track: room.currentTrack,
          queue: room.queue,
          history: room.history,
        });

        if (room.currentTrack) {
          addSystemMessage(roomId, `⏭️ Skipped to: ${room.currentTrack.title}`).then((sysMsg) => {
            broadcastAll(roomId, { type: "chat", message: sysMsg });
          });
        }

      // ── Periodic Sync Heartbeat (Continuous Drift Correction) ──
      } else if (msgType === "sync_tick") {
        const curTime = Number(data.currentTime);
        if (!Number.isNaN(curTime) && curTime >= 0) {
          room.currentTime = curTime;
          room.lastSyncAt = Date.now();
          broadcast(roomId, {
            type: "sync_tick",
            currentTime: room.currentTime,
            timestamp: room.lastSyncAt,
            isPlaying: room.isPlaying,
          }, userId);
        }

      // ── Live emoji reaction ──
      } else if (msgType === "reaction") {
        const emoji = String(data.emoji || "🔥").slice(0, 2);
        broadcastAll(roomId, {
          type: "reaction",
          emoji,
          userId,
          displayName,
          avatarColor,
          id: nanoid(6),
        });

      // ── Voice & Video call state broadcast ──
      } else if (msgType === "voice_state") {
        broadcastAll(roomId, {
          type: "voice_state",
          userId,
          displayName,
          avatarColor,
          inVoice: !!data.inVoice,
          micMuted: !!data.micMuted,
          videoEnabled: !!data.videoEnabled,
        });

      // ── WebRTC Peer Video Signaling ──
      } else if (msgType === "webrtc_offer" || msgType === "webrtc_answer" || msgType === "webrtc_candidate") {
        const targetUserId = data.targetUserId;
        if (targetUserId) {
          wss.clients.forEach((c) => {
            const wsc = c as any;
            if (wsc.roomInviteCode === roomId && wsc.userId === targetUserId && wsc.readyState === 1) {
              wsc.send(JSON.stringify({ ...data, senderUserId: userId }));
            }
          });
        }

      // ── Delete room (host only) ──
      } else if (msgType === "delete_room") {
        if (userId !== room.hostUserId) return;
        broadcastAll(roomId, { type: "room_closed", inviteCode: roomId });
        void deleteRoom(roomId);
        wss.clients.forEach((c) => {
          const wsc = c as WsClient;
          if (wsc.roomInviteCode === roomId) wsc.close();
        });
      }
    });

    client.on("close", () => {
      room.members.delete(userId);
      broadcast(roomId, {
        type: "user_left",
        userId,
        memberCount: room.members.size,
      });
    });
  }

  const pingInterval = setInterval(() => {
    wss.clients.forEach((ws) => {
      const client = ws as WsClient;
      if (!client.isAlive) { client.terminate(); return; }
      client.isAlive = false;
      client.ping();
    });
  }, 30000);

  wss.on("close", () => clearInterval(pingInterval));
  return wss;
}
