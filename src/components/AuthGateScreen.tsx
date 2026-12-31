import { useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Cloud,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  LogIn,
  Mail,
  Settings2,
  ShieldCheck,
  UserPlus,
  X,
} from "lucide-react";
import {
  cancelGoogleBrowserSignIn,
  startGoogleBrowserSignIn,
} from "../api/tauri";
import {
  loginWithEmailOrUsername,
  loginWithGoogleIdToken,
  loginWithGooglePopup,
  registerWithEmail,
  requestPasswordReset,
} from "../cloud/cloudService";
import { PRESET_AVATARS, UserAvatar, type AvatarCategory } from "../cloud/avatars";
import {
  isCloudConfigured,
} from "../cloud/firebase";
import {
  GOOGLE_WEB_CLIENT_ID,
  saveFirebaseConfigOverride,
  type AkariFirebaseConfig,
} from "../cloud/firebaseConfig";
import { isTauriRuntime as detectTauriRuntime } from "../utils/runtime";
import type { AkariUserProfile } from "../cloud/types";

interface AuthGateScreenProps {
  appVersion: string;
  onAuthenticated: (profile: AkariUserProfile) => void;
  onContinueAsGuest?: () => void;
  onClose?: () => void;
}

export function AuthGateScreen({
  appVersion,
  onAuthenticated,
  onContinueAsGuest,
  onClose,
}: AuthGateScreenProps) {
  const [mode, setMode] = useState<"login" | "register" | "reset">("login");
  const [identifier, setIdentifier] = useState("");
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [avatarId, setAvatarId] = useState("anime-gojo");
  const [avatarTab, setAvatarTab] = useState<AvatarCategory>("anime");
  const [busySource, setBusySource] = useState<null | "form" | "google">(null);
  const busy = busySource !== null;
  const [browserAuthWaiting, setBrowserAuthWaiting] = useState(false);
  const authCancelledRef = useRef(false);
  const authAttemptIdRef = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const isTauriApp = detectTauriRuntime();
  const [cloudReady, setCloudReady] = useState(() => isCloudConfigured());
  const [configOpen, setConfigOpen] = useState(() => !isCloudConfigured());
  const [cfgText, setCfgText] = useState("");

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusySource("form");
    try {
      const profile = await loginWithEmailOrUsername(identifier, password, appVersion);
      onAuthenticated(profile);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusySource(null);
    }
  }

  async function handleRegister(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusySource("form");
    try {
      const profile = await registerWithEmail({
        email,
        password,
        username,
        displayName: displayName || username,
        avatarId,
        appVersion,
      });
      onAuthenticated(profile);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusySource(null);
    }
  }

  async function handleReset(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusySource("form");
    try {
      const sentTo = await requestPasswordReset(identifier);
      setNotice(`Письмо для сброса пароля отправлено на ${sentTo}.`);
      setMode("login");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusySource(null);
    }
  }

  function handleCancelBrowserAuth() {
    authCancelledRef.current = true;
    authAttemptIdRef.current += 1;
    setBrowserAuthWaiting(false);
    setNotice(null);
    setError(null);
    setBusySource(null);
    void cancelGoogleBrowserSignIn().catch(() => {});
  }

  async function handleGoogleLogin(intent: "login" | "register" = "login") {
    const attemptId = ++authAttemptIdRef.current;
    authCancelledRef.current = false;
    setError(null);
    setNotice(null);
    setBusySource("google");

    const googleOpts = {
      intent,
      username: intent === "register" && username.trim() ? username.trim() : undefined,
      displayName: intent === "register" && displayName.trim() ? displayName.trim() : undefined,
      avatarId: intent === "register" ? avatarId : undefined,
    };

    const handleGoogleError = (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith("ALREADY_REGISTERED_GOOGLE:")) {
        const mail = msg.slice("ALREADY_REGISTERED_GOOGLE:".length).trim();
        setMode("login");
        if (mail) setIdentifier(mail);
        setError(
          mail
            ? `Почта ${mail} уже зарегистрирована — повторная регистрация запрещена. Войдите во вкладке «Вход».`
            : "Эта почта уже зарегистрирована — повторная регистрация запрещена. Войдите во вкладке «Вход»."
        );
        return;
      }
      setError(
        msg.includes("popup") || msg.includes("disallowed")
          ? "Если встроенное окно Google заблокировано системой, используйте вход через браузер или почту/пароль."
          : msg
      );
    };

    const androidBridge =
      typeof window !== "undefined"
        ? (
            window as unknown as {
              AkariAndroid?: {
                signInWithGoogle?: (webClientId: string) => void;
              };
            }
          ).AkariAndroid
        : undefined;

    // 1) Android: native Credential Manager bottom sheet listing all Google accounts on the phone
    if (androidBridge?.signInWithGoogle) {
      try {
        const idToken = await new Promise<string>((resolve, reject) => {
          const w = window as unknown as {
            __akariGoogleSignIn?: (token: string | null, err: string | null) => void;
          };
          const timer = window.setTimeout(() => {
            delete w.__akariGoogleSignIn;
            reject(new Error("Время ожидания выбора аккаунта истекло."));
          }, 90_000);
          w.__akariGoogleSignIn = (token, errMsg) => {
            window.clearTimeout(timer);
            delete w.__akariGoogleSignIn;
            if (token) resolve(token);
            else reject(new Error(errMsg || "Вход через Google отменён."));
          };
          androidBridge.signInWithGoogle?.(GOOGLE_WEB_CLIENT_ID);
        });
        setNotice("Завершаем вход через Google...");
        const profile = await loginWithGoogleIdToken(idToken, appVersion, googleOpts);
        if (authAttemptIdRef.current !== attemptId || authCancelledRef.current) return;
        onAuthenticated(profile);
      } catch (err) {
        if (authAttemptIdRef.current === attemptId && !authCancelledRef.current) {
          handleGoogleError(err);
        }
      } finally {
        if (authAttemptIdRef.current === attemptId) {
          setNotice(null);
          setBusySource(null);
        }
      }
      return;
    }

    // 2) Desktop (Linux / Windows / macOS Tauri): open user's REAL system browser
    //    so all already-signed-in Google accounts appear in Google's account picker!
    const isTauriRuntime =
      typeof window !== "undefined" &&
      Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);

    if (isTauriRuntime) {
      setBrowserAuthWaiting(true);
      setNotice("Открыт ваш браузер — выберите нужную почту Google для входа в Akari.");
      try {
        const authRes = await startGoogleBrowserSignIn(intent);
        if (authAttemptIdRef.current !== attemptId || authCancelledRef.current) return;
        setNotice("Завершаем вход через Google...");
        const profile = await loginWithGoogleIdToken(authRes.idToken, appVersion, googleOpts);
        if (authAttemptIdRef.current !== attemptId || authCancelledRef.current) return;
        onAuthenticated(profile);
      } catch (err) {
        if (authAttemptIdRef.current === attemptId && !authCancelledRef.current) {
          handleGoogleError(err);
        }
      } finally {
        if (authAttemptIdRef.current === attemptId) {
          setBrowserAuthWaiting(false);
          setNotice(null);
          setBusySource(null);
        }
      }
      return;
    }

    // 3) Plain web fallback
    try {
      const profile = await loginWithGooglePopup(appVersion, googleOpts);
      if (authAttemptIdRef.current !== attemptId || authCancelledRef.current) return;
      onAuthenticated(profile);
    } catch (err) {
      if (authAttemptIdRef.current === attemptId && !authCancelledRef.current) {
        handleGoogleError(err);
      }
    } finally {
      if (authAttemptIdRef.current === attemptId) {
        setBusySource(null);
      }
    }
  }

  function handleSaveFirebaseJson() {
    setError(null);
    try {
      const parsed = JSON.parse(cfgText) as Partial<AkariFirebaseConfig>;
      if (!parsed.apiKey || !parsed.projectId || !parsed.appId) {
        throw new Error("В JSON должны быть поля apiKey, projectId и appId.");
      }
      saveFirebaseConfigOverride({
        apiKey: parsed.apiKey,
        authDomain: parsed.authDomain || `${parsed.projectId}.firebaseapp.com`,
        projectId: parsed.projectId,
        storageBucket: parsed.storageBucket || `${parsed.projectId}.firebasestorage.app`,
        messagingSenderId: parsed.messagingSenderId || "",
        appId: parsed.appId,
      });
      setCloudReady(true);
      setConfigOpen(false);
      setNotice("Облако Firebase подключено — перезапустите Akari или войдите в аккаунт.");
      window.setTimeout(() => window.location.reload(), 600);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Неверный формат JSON");
    }
  }

  return (
    <div className="safe-top safe-bottom flex min-h-screen w-screen items-center justify-center overflow-y-auto bg-canvas px-4 pb-16 pt-6 text-ink">
      <div className="relative w-full max-w-md space-y-5">
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть окно входа"
            className="absolute right-0 top-0 rounded-lg border border-line bg-surface p-2 text-muted hover:border-accent hover:text-ink"
          >
            <X size={16} />
          </button>
        )}
        {/* Brand Header */}
        <div className="flex flex-col items-center text-center">
          <img src="./akari-icon.svg" alt="Akari" className="mb-3 h-14 w-14" />
          <h1 className="text-2xl font-bold tracking-tight text-ink">Akari</h1>
          <p className="mt-1 text-xs text-muted">
            Аниме, манга, кино и совместный просмотр с друзьями — без рекламы
          </p>
        </div>

        {/* Auth Card */}
        <div className="rounded-xl border border-line bg-surface p-5 shadow-lg sm:p-6">
          {/* Tabs */}
          {mode !== "reset" && (
            <div className="mb-5 grid grid-cols-2 gap-1 rounded-lg border border-line bg-canvas p-1">
              <button
                type="button"
                onClick={() => {
                  setMode("login");
                  setError(null);
                  setNotice(null);
                }}
                className={`inline-flex items-center justify-center gap-1.5 rounded-md py-2 text-xs font-semibold transition-colors ${
                  mode === "login"
                    ? "bg-accent text-accent-ink"
                    : "text-muted hover:text-ink"
                }`}
              >
                <LogIn size={14} />
                <span>Вход</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode("register");
                  setError(null);
                  setNotice(null);
                }}
                className={`inline-flex items-center justify-center gap-1.5 rounded-md py-2 text-xs font-semibold transition-colors ${
                  mode === "register"
                    ? "bg-accent text-accent-ink"
                    : "text-muted hover:text-ink"
                }`}
              >
                <UserPlus size={14} />
                <span>Регистрация</span>
              </button>
            </div>
          )}

          {!cloudReady && (
            <div className="mb-4 flex items-start gap-2 rounded-lg border border-accent/40 bg-accent/10 p-3 text-xs text-ink">
              <Cloud size={15} className="mt-0.5 shrink-0 text-accent" />
              <span>
                Облачный сервер Firebase ещё не привязан к этой сборке. Подключите
                конфиг ниже, чтобы включить аккаунты, синхронизацию и комнаты.
              </span>
            </div>
          )}

          {error && (
            <div className="mb-4 flex items-start gap-2 rounded-lg border border-rosewarn/50 bg-rosewarn/10 p-3 text-xs text-rosewarn">
              <AlertCircle size={15} className="mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {notice && (
            <div className="mb-4 flex items-center justify-between gap-2 rounded-lg border border-accent/50 bg-accent/10 p-3 text-xs text-ink">
              <div className="flex items-start gap-2">
                {browserAuthWaiting ? (
                  <Loader2 size={15} className="mt-0.5 shrink-0 animate-spin text-accent" />
                ) : (
                  <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-accent" />
                )}
                <span>{notice}</span>
              </div>
              {browserAuthWaiting && (
                <button
                  type="button"
                  onClick={handleCancelBrowserAuth}
                  className="shrink-0 rounded border border-line bg-canvas px-2 py-1 text-[11px] font-medium text-muted hover:border-rosewarn/60 hover:text-rosewarn"
                >
                  Отмена
                </button>
              )}
            </div>
          )}

          {mode === "login" && (
            <form onSubmit={(e) => void handleLogin(e)} className="space-y-3.5">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-muted">
                  Почта или никнейм
                </label>
                <input
                  type="text"
                  required
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="name@gmail.com или ваш ник"
                  className="w-full rounded-lg border border-line bg-canvas px-3 py-2.5 text-sm text-ink placeholder:text-muted/60 focus:border-accent focus:outline-none"
                />
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-[11px] font-medium text-muted">
                    Пароль
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setMode("reset");
                      setError(null);
                    }}
                    className="text-[11px] text-accent hover:underline"
                  >
                    Забыл пароль?
                  </button>
                </div>
                <div className="relative">
                  <input
                    type={showPassword ? "text" : "password"}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••"
                    className="w-full rounded-lg border border-line bg-canvas px-3 py-2.5 pr-10 text-sm text-ink placeholder:text-muted/60 focus:border-accent focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? "Скрыть пароль" : "Показать пароль"}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted hover:text-ink"
                  >
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={busy || !cloudReady}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-accent py-2.5 text-sm font-semibold text-accent-ink transition-colors hover:bg-accent-strong disabled:opacity-50"
              >
                {busySource === "form" ? <Loader2 size={16} className="animate-spin" /> : <LogIn size={16} />}
                <span>Войти в Akari</span>
              </button>

              <div className="relative py-1 text-center">
                <div className="absolute inset-x-0 top-1/2 h-px bg-line" />
                <span className="relative bg-surface px-2.5 text-[11px] text-muted">
                  или
                </span>
              </div>

              <button
                type="button"
                disabled={busy || !cloudReady}
                onClick={() => void handleGoogleLogin("login")}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-line bg-elevated px-3 py-2.5 text-xs font-semibold text-ink transition-colors hover:border-accent disabled:opacity-50"
              >
                {busySource === "google" ? (
                  <Loader2 size={15} className="shrink-0 animate-spin text-accent" />
                ) : (
                  <Mail size={15} className="shrink-0 text-accent" />
                )}
                <span>
                  {isTauriApp
                    ? "Войти через Google (выбор почты в браузере)"
                    : "Войти через Google"}
                </span>
              </button>
            </form>
          )}

          {mode === "register" && (
            <form onSubmit={(e) => void handleRegister(e)} className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-muted">
                    Ник (латиница)
                  </label>
                  <input
                    type="text"
                    required
                    minLength={3}
                    maxLength={24}
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="tanjiro_ua"
                    className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-muted/60 focus:border-accent focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-muted">
                    Имя в профиле
                  </label>
                  <input
                    type="text"
                    maxLength={40}
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Ваше имя"
                    className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-muted/60 focus:border-accent focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-muted">
                  Электронная почта
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@gmail.com"
                  className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-muted/60 focus:border-accent focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-muted">
                  Пароль (от 6 символов)
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? "text" : "password"}
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Минимум 6 символов"
                    className="w-full rounded-lg border border-line bg-canvas px-3 py-2 pr-10 text-sm text-ink placeholder:text-muted/60 focus:border-accent focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? "Скрыть пароль" : "Показать пароль"}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted hover:text-ink"
                  >
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label className="text-[11px] font-medium text-muted">
                    Аватарка профиля
                  </label>
                  <div className="flex gap-1">
                    {(
                      [
                        { id: "anime", label: "Аниме" },
                        { id: "tv", label: "Сериалы" },
                        { id: "symbol", label: "Символы" },
                      ] as const
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setAvatarTab(tab.id)}
                        className={`rounded px-2 py-0.5 text-[10px] font-semibold transition-colors ${
                          avatarTab === tab.id
                            ? "bg-accent text-accent-ink"
                            : "bg-canvas text-muted hover:text-ink"
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="grid max-h-32 grid-cols-6 gap-2 overflow-y-auto pr-0.5">
                  {PRESET_AVATARS.filter((av) => av.category === avatarTab).map((av) => (
                    <button
                      key={av.id}
                      type="button"
                      title={av.label}
                      onClick={() => setAvatarId(av.id)}
                      className={`flex justify-center rounded-full p-0.5 transition-transform ${
                        avatarId === av.id
                          ? "scale-105 ring-2 ring-accent"
                          : "opacity-80 hover:opacity-100"
                      }`}
                    >
                      <UserAvatar avatarId={av.id} size="sm" />
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="submit"
                disabled={busy || !cloudReady}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-accent py-2.5 text-sm font-semibold text-accent-ink transition-colors hover:bg-accent-strong disabled:opacity-50"
              >
                {busySource === "form" ? <Loader2 size={16} className="animate-spin" /> : <UserPlus size={16} />}
                <span>Создать аккаунт</span>
              </button>

              <div className="relative py-0.5 text-center">
                <div className="absolute inset-x-0 top-1/2 h-px bg-line" />
                <span className="relative bg-surface px-2.5 text-[11px] text-muted">
                  или
                </span>
              </div>

              <button
                type="button"
                disabled={busy || !cloudReady}
                onClick={() => void handleGoogleLogin("register")}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-line bg-elevated px-3 py-2.5 text-xs font-semibold text-ink transition-colors hover:border-accent disabled:opacity-50"
              >
                {busySource === "google" ? (
                  <Loader2 size={15} className="shrink-0 animate-spin text-accent" />
                ) : (
                  <Mail size={15} className="shrink-0 text-accent" />
                )}
                <span>
                  {isTauriApp
                    ? "Регистрация через Google (выбор почты в браузере)"
                    : "Регистрация через Google"}
                </span>
              </button>
            </form>
          )}

          {mode === "reset" && (
            <form onSubmit={(e) => void handleReset(e)} className="space-y-3.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-ink">
                <KeyRound size={16} className="text-accent" />
                <span>Восстановление пароля</span>
              </div>
              <input
                type="text"
                required
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder="Введите почту или ник"
                className="w-full rounded-lg border border-line bg-canvas px-3 py-2.5 text-sm text-ink placeholder:text-muted/60 focus:border-accent focus:outline-none"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setMode("login")}
                  className="flex-1 rounded-lg border border-line bg-elevated py-2 text-xs font-medium text-ink"
                >
                  Назад
                </button>
                <button
                  type="submit"
                  disabled={busy || !cloudReady}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-accent py-2 text-xs font-semibold text-accent-ink disabled:opacity-50"
                >
                  {busySource === "form" && <Loader2 size={14} className="animate-spin" />}
                  <span>Отправить письмо</span>
                </button>
              </div>
            </form>
          )}

          {onContinueAsGuest && (
            <div className="mt-4 border-t border-line pt-3.5">
              <button
                type="button"
                onClick={onContinueAsGuest}
                className="flex w-full items-center justify-center rounded-lg border border-line bg-canvas py-2 text-xs font-medium text-muted transition-colors hover:border-accent/60 hover:text-ink"
              >
                Продолжить без аккаунта (Гость)
              </button>
              <p className="mt-1.5 text-center text-[10px] text-muted">
                Аниме, манга, кино и закладки работают сразу. Войти можно позже для
                облачной синхронизации и комнат с друзьями.
              </p>
            </div>
          )}
        </div>

        {/* Security Note + Optional Firebase Config Override */}
        <div className="space-y-2 text-center text-[11px] text-muted">
          <p className="flex items-start justify-center gap-1.5 leading-snug">
            <ShieldCheck size={14} className="mt-0.5 shrink-0 text-accent" />
            <span>
              Защита Firebase Auth + Firestore Rules. Синхронизация сайта, ПК и Android
            </span>
          </p>
          {typeof window !== "undefined" && !("__TAURI_INTERNALS__" in window) && (
            <p>
              <a
                href="/download.html"
                className="text-[11px] font-medium text-accent hover:underline"
              >
                Скачать лаунчер (Android, Windows, Linux, iOS)
              </a>
            </p>
          )}

          {!cloudReady && (
            <div>
              <button
                type="button"
                onClick={() => setConfigOpen((v) => !v)}
                className="inline-flex items-center gap-1 text-[11px] text-muted hover:text-ink"
              >
                <Settings2 size={12} />
                <span>Настроить Firebase вручную</span>
              </button>
            </div>
          )}

          {configOpen && (
            <div className="rounded-lg border border-line bg-surface p-3 text-left">
              <p className="mb-2 text-[11px] text-muted">
                Вставьте JSON-конфиг веб-приложения Firebase (apiKey, authDomain,
                projectId, appId).
              </p>
              <textarea
                rows={4}
                value={cfgText}
                onChange={(e) => setCfgText(e.target.value)}
                placeholder='{"apiKey":"...","authDomain":"...","projectId":"...","appId":"..."}'
                className="w-full rounded border border-line bg-canvas p-2 font-mono text-[11px] text-ink focus:border-accent focus:outline-none"
              />
              <button
                type="button"
                onClick={handleSaveFirebaseJson}
                className="mt-2 w-full rounded-md bg-accent py-1.5 text-xs font-semibold text-accent-ink"
              >
                Подключить облако
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
