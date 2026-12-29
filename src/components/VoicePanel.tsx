import { useCallback, useEffect, useRef, useState } from "react";
import { Headphones, Mic, MicOff, PhoneOff, ShieldCheck, Volume2 } from "lucide-react";
import { UserAvatar } from "../cloud/avatars";
import {
  VoiceSession,
  listMicrophones,
  micSupported,
  type VoiceSnapshot,
} from "../cloud/voiceChat";
import type { AkariUserProfile, RoomMember, WatchRoom } from "../cloud/types";
import { SelectMenu } from "./SelectMenu";

interface VoicePanelProps {
  room: WatchRoom;
  profile: AkariUserProfile;
  members: RoomMember[];
  mutedByHost: boolean;
  canAdmin: boolean;
  onToggleVoice: (enabled: boolean) => void;
  onActiveChange?: (active: boolean, muted: boolean) => void;
}

const IDLE: VoiceSnapshot = {
  status: "off",
  error: null,
  muted: false,
  peers: [],
  selfSpeaking: false,
};

export function VoicePanel({
  room,
  profile,
  members,
  mutedByHost,
  canAdmin,
  onToggleVoice,
  onActiveChange,
}: VoicePanelProps) {
  const [snap, setSnap] = useState<VoiceSnapshot>(IDLE);
  const [consentOpen, setConsentOpen] = useState(false);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState("");
  const [ptt, setPtt] = useState(false);
  const sessionRef = useRef<VoiceSession | null>(null);

  const stop = useCallback(async () => {
    const s = sessionRef.current;
    sessionRef.current = null;
    if (s) await s.stop();
    setSnap(IDLE);
  }, []);

  // Leaving the room / unmount / room id change always releases the microphone.
  useEffect(() => {
    return () => {
      const s = sessionRef.current;
      sessionRef.current = null;
      void s?.stop();
    };
  }, [room.id]);

  // Host switched voice off, or I was muted by host -> hang up immediately.
  useEffect(() => {
    if ((!room.voiceEnabled || mutedByHost) && sessionRef.current) {
      void stop();
    }
  }, [room.voiceEnabled, mutedByHost, stop]);

  // Push-to-talk on key "V" (not while typing).
  useEffect(() => {
    if (!ptt) return;
    const isTyping = (t: EventTarget | null) =>
      t instanceof HTMLElement && (t.tagName === "INPUT" || t.tagName === "TEXTAREA");
    const down = (e: KeyboardEvent) => {
      if (e.code === "KeyV" && !e.repeat && !isTyping(e.target)) sessionRef.current?.pttHold(true);
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === "KeyV") sessionRef.current?.pttHold(false);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, [ptt]);

  async function join(overrideDeviceId?: string) {
    setConsentOpen(false);
    const chosenId = overrideDeviceId ?? deviceId;
    const s = new VoiceSession(room.id, profile.uid, profile.displayName, setSnap);
    sessionRef.current = s;
    await s.start(chosenId || undefined);
    if (s.snapshot().status === "on") {
      setDevices(await listMicrophones()); // labels become available after permission
      if (ptt) s.setPushToTalk(true);
    } else {
      sessionRef.current = null;
    }
  }

  const supported = micSupported();
  const active = snap.status === "on";
  const nameOf = (uid: string) => members.find((m) => m.uid === uid);

  useEffect(() => {
    onActiveChange?.(active, snap.muted);
  }, [active, snap.muted, onActiveChange]);

  return (
    <div className="flex-1 space-y-3 overflow-y-auto p-3 text-xs">
      <div className="flex items-center gap-1.5 font-semibold text-accent">
        <Headphones size={14} />
        <span>Голосовой чат</span>
      </div>

      {!room.voiceEnabled && (
        <p className="rounded-md border border-line bg-canvas p-2.5 text-muted">
          Хост отключил голос в этой комнате.
        </p>
      )}
      {mutedByHost && (
        <p className="rounded-md border border-rosewarn/40 bg-rosewarn/10 p-2.5 text-rosewarn">
          Хост ограничил вам голос и чат.
        </p>
      )}
      {!supported && (
        <p className="rounded-md border border-line bg-canvas p-2.5 text-muted">
          В этом окне приложения микрофон недоступен.
        </p>
      )}
      {snap.error && (
        <p className="rounded-md border border-rosewarn/40 bg-rosewarn/10 p-2.5 text-rosewarn">
          {snap.error}
        </p>
      )}

      {!active && room.voiceEnabled && !mutedByHost && supported && (
        <button
          type="button"
          disabled={snap.status === "requesting"}
          onClick={() => setConsentOpen(true)}
          className="flex w-full items-center justify-center gap-2 rounded-lg bg-accent py-2.5 font-semibold text-accent-ink hover:bg-accent-strong disabled:opacity-60"
        >
          <Mic size={15} />
          <span>{snap.status === "requesting" ? "Ждём разрешение…" : "Войти в голосовой чат"}</span>
        </button>
      )}

      {active && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => sessionRef.current?.setMuted(!snap.muted)}
              className={`flex items-center justify-center gap-1.5 rounded-md border py-2 font-medium ${
                snap.muted
                  ? "border-rosewarn bg-rosewarn/15 text-rosewarn"
                  : snap.selfSpeaking
                    ? "border-emerald-400 bg-emerald-400/15 text-emerald-300"
                    : "border-accent bg-accent/15 text-accent"
              }`}
            >
              {snap.muted ? <MicOff size={14} /> : <Mic size={14} />}
              <span>{snap.muted ? "Включить звук" : "Микрофон вкл."}</span>
            </button>
            <button
              type="button"
              onClick={() => void stop()}
              className="flex items-center justify-center gap-1.5 rounded-md border border-rosewarn/50 bg-rosewarn/10 py-2 font-medium text-rosewarn"
            >
              <PhoneOff size={14} />
              <span>Выйти из голоса</span>
            </button>
          </div>

          <label className="flex items-center justify-between gap-2 rounded-md border border-line bg-canvas px-2.5 py-2">
            <span className="text-ink">Нажми и говори (клавиша V)</span>
            <input
              type="checkbox"
              checked={ptt}
              onChange={(e) => {
                setPtt(e.target.checked);
                sessionRef.current?.setPushToTalk(e.target.checked);
              }}
              className="accent-accent"
            />
          </label>
          {ptt && (
            <button
              type="button"
              onPointerDown={() => sessionRef.current?.pttHold(true)}
              onPointerUp={() => sessionRef.current?.pttHold(false)}
              onPointerLeave={() => sessionRef.current?.pttHold(false)}
              className="w-full select-none rounded-md border border-accent bg-accent/10 py-3 font-semibold text-accent active:bg-accent active:text-accent-ink"
            >
              Удерживай, чтобы говорить
            </button>
          )}

          {(() => {
            const micOptions = [
              { value: "", label: "Микрофон по умолчанию" },
              ...devices
                .filter((d) => d.deviceId !== "")
                .map((d, i) => ({
                  value: d.deviceId,
                  label: d.label || `Микрофон ${i + 1}`,
                })),
            ];
            return micOptions.length > 1 ? (
              <SelectMenu
                value={deviceId}
                options={micOptions}
                onChange={(nextId) => {
                  setDeviceId(nextId);
                  void stop().then(() => join(nextId));
                }}
                placeholder="Микрофон по умолчанию"
              />
            ) : null;
          })()}

          <div className="space-y-1.5">
            <p className="text-[11px] text-muted">В голосе: {snap.peers.length + 1}</p>
            <div className="flex items-center gap-2 rounded-md border border-line bg-canvas/60 px-2.5 py-2">
              <UserAvatar
                avatarId={profile.avatarId}
                avatarDataUrl={profile.avatarDataUrl}
                displayName={profile.displayName}
                size="xs"
              />
              <span className="flex-1 truncate text-ink">{profile.displayName} (вы)</span>
              <span
                className={`h-2 w-2 rounded-full ${snap.selfSpeaking ? "bg-emerald-400" : "bg-white/20"}`}
              />
            </div>
            {snap.peers.map((p) => {
              const m = nameOf(p.uid);
              return (
                <div
                  key={p.uid}
                  className="space-y-1.5 rounded-md border border-line bg-canvas/60 px-2.5 py-2"
                >
                  <div className="flex items-center gap-2">
                    <UserAvatar
                      avatarId={m?.avatarId ?? ""}
                      avatarDataUrl={m?.avatarDataUrl ?? null}
                      displayName={p.displayName}
                      size="xs"
                    />
                    <span className="flex-1 truncate text-ink">{p.displayName}</span>
                    {p.muted && <MicOff size={12} className="text-rosewarn" />}
                    <span
                      className={`h-2 w-2 rounded-full ${
                        p.speaking ? "bg-emerald-400" : p.state === "connected" ? "bg-white/30" : "bg-amber-400/70"
                      }`}
                      title={p.state}
                    />
                  </div>
                  <div className="flex items-center gap-2 text-muted">
                    <Volume2 size={12} />
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={Math.round(p.volume * 100)}
                      onChange={(e) =>
                        sessionRef.current?.setPeerVolume(p.uid, Number(e.target.value) / 100)
                      }
                      className="flex-1 accent-accent"
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      {canAdmin && (
        <button
          type="button"
          onClick={() => onToggleVoice(!room.voiceEnabled)}
          className="w-full rounded-md border border-line bg-canvas py-2 font-medium text-ink hover:border-accent"
        >
          {room.voiceEnabled ? "Выключить голос для всех" : "Включить голос в комнате"}
        </button>
      )}

      <p className="flex items-start gap-1.5 text-[11px] leading-snug text-muted">
        <ShieldCheck size={13} className="mt-0.5 shrink-0" />
        <span>
          Микрофон выключен по умолчанию и включается только после вашего согласия. Звук идёт напрямую
          между участниками и нигде не записывается. В наушниках звук чище и без эха.
        </span>
      </p>

      {consentOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-canvas/85 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-sm space-y-3 rounded-xl border border-line bg-surface p-4 text-sm shadow-2xl">
            <div className="flex items-center gap-2 font-bold text-ink">
              <Mic size={16} className="text-accent" />
              <span>Разрешить микрофон?</span>
            </div>
            <p className="text-xs text-muted">
              Akari запросит доступ к микрофону, только чтобы вы говорили с участниками этой комнаты.
              Вас услышат другие зрители. Запись не ведётся, выключить можно в любой момент.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConsentOpen(false)}
                className="rounded-lg px-3 py-2 text-xs text-muted hover:text-ink"
              >
                Не сейчас
              </button>
              <button
                type="button"
                onClick={() => void join()}
                className="rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-accent-ink hover:bg-accent-strong"
              >
                Продолжить
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
