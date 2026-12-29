import {
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  query,
  setDoc,
  where,
  type Unsubscribe,
} from "firebase/firestore";
import { getCloudHandle } from "./firebase";
import type { VoicePeer } from "./types";

/**
 * Opt-in WebRTC voice chat (P2P audio mesh, signaling through Firestore).
 * - The microphone is NEVER touched until `start()` is called from an explicit user click.
 * - No media server: audio goes peer-to-peer (public STUN only), so it costs nothing.
 * - Everything is torn down by `stop()` (tracks stopped, peers closed, Firestore docs removed).
 */

const ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];
const PEER_TTL_MS = 45_000;
const HEARTBEAT_MS = 15_000;
const MAX_PEERS = 8; // mesh stays healthy up to ~8 speakers

export type VoiceStatus = "off" | "requesting" | "on" | "error";

export interface VoiceSnapshot {
  status: VoiceStatus;
  error: string | null;
  muted: boolean;
  peers: { uid: string; displayName: string; muted: boolean; speaking: boolean; volume: number; state: string }[];
  selfSpeaking: boolean;
}

interface PeerEntry {
  pc: RTCPeerConnection;
  audio: HTMLAudioElement;
  analyser: AnalyserNode | null;
  speaking: boolean;
  volume: number;
  pendingIce: RTCIceCandidateInit[];
  state: string;
}

export function micSupported(): boolean {
  return Boolean(
    typeof navigator !== "undefined" &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.getUserMedia === "function" &&
      typeof RTCPeerConnection !== "undefined"
  );
}

export function describeMicError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Доступ к микрофону не разрешён. Разрешите его в настройках системы или приложения и попробуйте снова.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return "Микрофон не найден. Подключите устройство и повторите.";
  }
  if (name === "NotReadableError") {
    return "Микрофон занят другим приложением.";
  }
  return "Не удалось включить микрофон. Голосовой чат недоступен на этом устройстве.";
}

export async function listMicrophones(): Promise<MediaDeviceInfo[]> {
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter((d) => d.kind === "audioinput");
  } catch {
    return [];
  }
}

export class VoiceSession {
  private status: VoiceStatus = "off";
  private error: string | null = null;
  private muted = false;
  private pttMode = false;
  private stream: MediaStream | null = null;
  private peers = new Map<string, PeerEntry>();
  private peerMeta = new Map<string, VoicePeer>();
  private unsubs: Unsubscribe[] = [];
  private heartbeat: number | null = null;
  private meter: number | null = null;
  private ctx: AudioContext | null = null;
  private selfAnalyser: AnalyserNode | null = null;
  private selfSpeaking = false;
  private joinedAt = 0;
  private handled = new Set<string>();
  private box: HTMLDivElement | null = null;

  constructor(
    private readonly roomId: string,
    private readonly uid: string,
    private readonly displayName: string,
    private readonly onChange: (s: VoiceSnapshot) => void
  ) {}

  snapshot(): VoiceSnapshot {
    return {
      status: this.status,
      error: this.error,
      muted: this.muted,
      selfSpeaking: this.selfSpeaking,
      peers: Array.from(this.peerMeta.values())
        .filter((p) => p.uid !== this.uid)
        .map((p) => {
          const e = this.peers.get(p.uid);
          return {
            uid: p.uid,
            displayName: p.displayName,
            muted: p.muted,
            speaking: e?.speaking ?? false,
            volume: e?.volume ?? 1,
            state: e?.state ?? "new",
          };
        }),
    };
  }

  private emit(): void {
    this.onChange(this.snapshot());
  }

  /** Must be called from a user gesture (button click). */
  async start(deviceId?: string): Promise<void> {
    if (this.status === "on" || this.status === "requesting") return;
    const handle = getCloudHandle();
    if (!handle) {
      this.fail("Облако не подключено.");
      return;
    }
    if (!micSupported()) {
      this.fail("Голосовой чат не поддерживается этим окном приложения.");
      return;
    }
    this.status = "requesting";
    this.error = null;
    this.emit();
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
        },
        video: false,
      });
    } catch (err) {
      this.fail(describeMicError(err));
      return;
    }

    try {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (Ctx) {
        this.ctx = new Ctx();
        void this.ctx.resume().catch(() => {});
        const src = this.ctx.createMediaStreamSource(this.stream);
        this.selfAnalyser = this.ctx.createAnalyser();
        this.selfAnalyser.fftSize = 512;
        src.connect(this.selfAnalyser);
      }
    } catch {
      this.ctx = null;
    }

    this.box = document.createElement("div");
    this.box.style.display = "none";
    document.body.appendChild(this.box);

    this.joinedAt = Date.now();
    try {
      await this.writePeer();
    } catch {
      this.fail("Голосовой чат выключен хостом или вам недоступен.");
      this.releaseLocal();
      return;
    }

    this.status = "on";
    this.applyTrackEnabled();

    const db = handle.db;
    this.unsubs.push(
      onSnapshot(
        collection(db, "rooms", this.roomId, "voice_peers"),
        (snap) => {
          const now = Date.now();
          this.peerMeta.clear();
          for (const d of snap.docs) {
            const p = d.data() as VoicePeer;
            if (p.uid === this.uid || now - Number(p.updatedAt || 0) < PEER_TTL_MS) {
              this.peerMeta.set(p.uid, p);
            }
          }
          this.reconcile();
          this.emit();
        },
        () => {}
      ),
      onSnapshot(
        query(collection(db, "rooms", this.roomId, "voice_signals"), where("to", "==", this.uid)),
        (snap) => {
          for (const ch of snap.docChanges()) {
            if (ch.type !== "added") continue;
            if (this.handled.has(ch.doc.id)) continue;
            this.handled.add(ch.doc.id);
            const s = ch.doc.data() as { from: string; kind: string; payload: string };
            void this.handleSignal(s.from, s.kind, s.payload).finally(() => {
              void deleteDoc(ch.doc.ref).catch(() => {});
            });
          }
        },
        () => {}
      )
    );

    this.heartbeat = window.setInterval(() => {
      void this.writePeer().catch(() => {});
      this.reconcile();
    }, HEARTBEAT_MS);
    this.meter = window.setInterval(() => this.measure(), 160);
    this.emit();
  }

  private fail(msg: string): void {
    this.status = "error";
    this.error = msg;
    this.emit();
  }

  private async writePeer(): Promise<void> {
    const handle = getCloudHandle();
    if (!handle) return;
    await setDoc(doc(handle.db, "rooms", this.roomId, "voice_peers", this.uid), {
      uid: this.uid,
      displayName: this.displayName.slice(0, 40) || "Гость",
      muted: this.muted,
      joinedAt: this.joinedAt,
      updatedAt: Date.now(),
    });
  }

  private applyTrackEnabled(live = !this.muted): void {
    this.stream?.getAudioTracks().forEach((t) => (t.enabled = live));
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (!this.pttMode) this.applyTrackEnabled(!m);
    void this.writePeer().catch(() => {});
    this.emit();
  }

  /** Push-to-talk: while enabled the mic only transmits while `pttHold(true)`. */
  setPushToTalk(on: boolean): void {
    this.pttMode = on;
    this.applyTrackEnabled(on ? false : !this.muted);
    this.emit();
  }

  pttHold(down: boolean): void {
    if (!this.pttMode || this.muted) return;
    this.applyTrackEnabled(down);
  }

  setPeerVolume(uid: string, v: number): void {
    const e = this.peers.get(uid);
    if (!e) return;
    e.volume = Math.max(0, Math.min(1, v));
    e.audio.volume = e.volume;
    this.emit();
  }

  private reconcile(): void {
    if (this.status !== "on") return;
    for (const [uid, entry] of this.peers) {
      const gone = !this.peerMeta.has(uid);
      const dead = entry.pc.connectionState === "failed" || entry.pc.connectionState === "closed";
      if (gone || dead) this.dropPeer(uid);
    }
    let count = this.peers.size;
    for (const uid of this.peerMeta.keys()) {
      if (uid === this.uid || this.peers.has(uid)) continue;
      if (count >= MAX_PEERS) break;
      const entry = this.createPeer(uid);
      count++;
      // Deterministic initiator avoids offer collisions.
      if (this.uid < uid) void this.makeOffer(uid, entry);
    }
  }

  private createPeer(uid: string): PeerEntry {
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const audio = document.createElement("audio");
    audio.autoplay = true;
    (audio as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
    this.box?.appendChild(audio);
    const entry: PeerEntry = {
      pc,
      audio,
      analyser: null,
      speaking: false,
      volume: 1,
      pendingIce: [],
      state: "connecting",
    };
    this.peers.set(uid, entry);
    this.stream?.getTracks().forEach((t) => pc.addTrack(t, this.stream as MediaStream));
    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        void this.sendSignal(uid, "ice", JSON.stringify(ev.candidate.toJSON()));
      }
    };
    pc.ontrack = (ev) => {
      const remote = ev.streams[0] ?? new MediaStream([ev.track]);
      audio.srcObject = remote;
      void audio.play().catch(() => {});
      if (this.ctx) {
        try {
          const node = this.ctx.createMediaStreamSource(remote);
          entry.analyser = this.ctx.createAnalyser();
          entry.analyser.fftSize = 512;
          node.connect(entry.analyser);
        } catch {
          entry.analyser = null;
        }
      }
    };
    pc.onconnectionstatechange = () => {
      entry.state = pc.connectionState;
      this.emit();
    };
    return entry;
  }

  private dropPeer(uid: string): void {
    const e = this.peers.get(uid);
    if (!e) return;
    try {
      e.pc.close();
    } catch {
      /* noop */
    }
    e.audio.srcObject = null;
    e.audio.remove();
    this.peers.delete(uid);
  }

  private async makeOffer(uid: string, entry: PeerEntry): Promise<void> {
    try {
      const offer = await entry.pc.createOffer();
      await entry.pc.setLocalDescription(offer);
      await this.sendSignal(uid, "offer", JSON.stringify(entry.pc.localDescription));
    } catch {
      this.dropPeer(uid);
    }
  }

  private async handleSignal(from: string, kind: string, payload: string): Promise<void> {
    if (this.status !== "on" || from === this.uid) return;
    let entry = this.peers.get(from);
    if (!entry) {
      if (!this.peerMeta.has(from) || this.peers.size >= MAX_PEERS) return;
      entry = this.createPeer(from);
    }
    const pc = entry.pc;
    try {
      if (kind === "offer") {
        await pc.setRemoteDescription(JSON.parse(payload) as RTCSessionDescriptionInit);
        await this.flushIce(entry);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await this.sendSignal(from, "answer", JSON.stringify(pc.localDescription));
      } else if (kind === "answer") {
        if (pc.signalingState === "have-local-offer") {
          await pc.setRemoteDescription(JSON.parse(payload) as RTCSessionDescriptionInit);
          await this.flushIce(entry);
        }
      } else if (kind === "ice") {
        const cand = JSON.parse(payload) as RTCIceCandidateInit;
        if (pc.remoteDescription) await pc.addIceCandidate(cand).catch(() => {});
        else entry.pendingIce.push(cand);
      }
    } catch {
      /* malformed or stale signal: ignore */
    }
  }

  private async flushIce(entry: PeerEntry): Promise<void> {
    const list = entry.pendingIce.splice(0);
    for (const c of list) await entry.pc.addIceCandidate(c).catch(() => {});
  }

  private async sendSignal(to: string, kind: "offer" | "answer" | "ice", payload: string): Promise<void> {
    const handle = getCloudHandle();
    if (!handle || payload.length > 6000) return;
    const ref = doc(collection(handle.db, "rooms", this.roomId, "voice_signals"));
    await setDoc(ref, { from: this.uid, to, kind, payload, createdAt: Date.now() }).catch(() => {});
  }

  private level(a: AnalyserNode | null): number {
    if (!a) return 0;
    const buf = new Uint8Array(a.fftSize);
    a.getByteTimeDomainData(buf);
    let max = 0;
    for (let i = 0; i < buf.length; i++) max = Math.max(max, Math.abs(buf[i] - 128));
    return max;
  }

  private measure(): void {
    let changed = false;
    const selfNow =
      !this.muted &&
      Boolean(this.stream?.getAudioTracks()[0]?.enabled) &&
      this.level(this.selfAnalyser) > 9;
    if (selfNow !== this.selfSpeaking) {
      this.selfSpeaking = selfNow;
      changed = true;
    }
    for (const e of this.peers.values()) {
      const now = this.level(e.analyser) > 9;
      if (now !== e.speaking) {
        e.speaking = now;
        changed = true;
      }
    }
    if (changed) this.emit();
  }

  private releaseLocal(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.selfAnalyser = null;
    this.box?.remove();
    this.box = null;
  }

  async stop(): Promise<void> {
    if (this.heartbeat) window.clearInterval(this.heartbeat);
    if (this.meter) window.clearInterval(this.meter);
    this.heartbeat = null;
    this.meter = null;
    this.unsubs.forEach((u) => u());
    this.unsubs = [];
    for (const uid of Array.from(this.peers.keys())) this.dropPeer(uid);
    this.releaseLocal();
    const wasOn = this.status === "on";
    this.status = "off";
    this.peerMeta.clear();
    this.selfSpeaking = false;
    const handle = getCloudHandle();
    if (handle && wasOn) {
      await deleteDoc(doc(handle.db, "rooms", this.roomId, "voice_peers", this.uid)).catch(() => {});
    }
    this.emit();
  }
}
