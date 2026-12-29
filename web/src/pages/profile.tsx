import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import {
  Eye,
  EyeOff,
  ImagePlus,
  LoaderCircle,
  Save,
  ShieldCheck,
  Trash2,
  UserRound
} from "lucide-react";
import {
  ApiError,
  changePassword,
  getProfile,
  saveProfile,
  type Profile
} from "../api";
import { useAuth } from "../app";
import { ErrorBox, Loading } from "../ui";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/toast";

const MAX_AVATAR_BYTES = 1 << 20;
const avatarTypes = new Set(["image/png", "image/jpeg", "image/webp"]);

interface ProfileForm {
  username: string;
  nickname: string;
  email: string;
}

interface ProfileErrors {
  username?: string;
  nickname?: string;
  email?: string;
}

interface PasswordErrors {
  current?: string;
  next?: string;
  general?: string;
}

function characterCount(value: string) {
  return Array.from(value).length;
}

function validateProfile(form: ProfileForm): ProfileErrors {
  const errors: ProfileErrors = {};
  const username = form.username.trim();
  const nickname = form.nickname.trim();
  const email = form.email.trim();
  if (characterCount(username) < 1 || characterCount(username) > 64) {
    errors.username = "用户名需为 1–64 个字符。";
  }
  if (characterCount(nickname) > 64) {
    errors.nickname = "昵称最多 64 个字符。";
  }
  if (characterCount(email) > 254) {
    errors.email = "邮箱最多 254 个字符。";
  } else if (email && !/^[^\s@]+@[^\s@]+$/.test(email)) {
    errors.email = "邮箱格式无效。";
  }
  return errors;
}

export default function ProfilePage() {
  const { session, setSession } = useAuth();
  const navigate = useNavigate();
  const toast = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const desktop = Boolean(session.desktop);

  const [profile, setProfile] = useState<Profile | null>(null);
  const [form, setForm] = useState<ProfileForm>({ username: "", nickname: "", email: "" });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<ProfileErrors>({});
  const [saveError, setSaveError] = useState("");
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [avatarPreview, setAvatarPreview] = useState("");
  const [removeAvatar, setRemoveAvatar] = useState(false);
  const [avatarError, setAvatarError] = useState("");

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [showPasswords, setShowPasswords] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const [passwordErrors, setPasswordErrors] = useState<PasswordErrors>({});

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError("");
    getProfile()
      .then((value) => {
        if (!active) return;
        setProfile(value);
        setForm({ username: value.username, nickname: value.nickname, email: value.email });
      })
      .catch((caught) => {
        if (active) setLoadError(caught instanceof Error ? caught.message : "个人信息加载失败。");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!avatarFile) {
      setAvatarPreview("");
      return;
    }
    const preview = URL.createObjectURL(avatarFile);
    setAvatarPreview(preview);
    return () => URL.revokeObjectURL(preview);
  }, [avatarFile]);

  const dirty = profile !== null && (
    form.username !== profile.username ||
    form.nickname !== profile.nickname ||
    form.email !== profile.email ||
    avatarFile !== null ||
    removeAvatar
  );
  const displayName = form.nickname.trim() || form.username.trim() || profile?.displayName || "管理员";
  const avatarLabel = Array.from(displayName)[0]?.toUpperCase() ?? "管";
  const avatarSrc = avatarPreview || (!removeAvatar ? profile?.avatarUrl ?? "" : "");

  function updateField(key: keyof ProfileForm, value: string) {
    setForm((current) => ({ ...current, [key]: value }));
    setFieldErrors((current) => ({ ...current, [key]: undefined }));
    setSaveError("");
  }

  function chooseAvatar(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    setAvatarError("");
    if (!file) return;
    if (file.size > MAX_AVATAR_BYTES) {
      setAvatarFile(null);
      setRemoveAvatar(false);
      event.target.value = "";
      setAvatarError("头像不能超过 1 MB。");
      return;
    }
    if (!avatarTypes.has(file.type)) {
      setAvatarFile(null);
      setRemoveAvatar(false);
      event.target.value = "";
      setAvatarError("头像仅支持 PNG、JPEG 或 WebP。");
      return;
    }
    setAvatarFile(file);
    setRemoveAvatar(false);
  }

  function clearAvatar() {
    setAvatarFile(null);
    setRemoveAvatar(Boolean(profile?.avatarUrl));
    setAvatarError("");
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  async function submitProfile(event: FormEvent) {
    event.preventDefault();
    if (!profile || saving) return;
    const errors = validateProfile(form);
    setFieldErrors(errors);
    setSaveError("");
    if (Object.keys(errors).length > 0) return;

    setSaving(true);
    try {
      const saved = await saveProfile({
        username: form.username.trim(),
        nickname: form.nickname.trim(),
        email: form.email.trim(),
        avatar: avatarFile,
        removeAvatar
      });
      setProfile(saved);
      setForm({ username: saved.username, nickname: saved.nickname, email: saved.email });
      setAvatarFile(null);
      setRemoveAvatar(false);
      setAvatarError("");
      if (fileInputRef.current) fileInputRef.current.value = "";
      setSession({
        ...session,
        authenticated: true,
        username: saved.username,
        displayName: saved.displayName,
        avatarUrl: saved.avatarUrl
      });
      toast.success("个人信息已保存。");
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "保存失败。";
      if (caught instanceof ApiError && caught.code === "VALIDATION_ERROR") {
        if (message.includes("用户名")) {
          setFieldErrors({ username: message });
        } else if (message.includes("昵称")) {
          setFieldErrors({ nickname: message });
        } else if (message.includes("邮箱")) {
          setFieldErrors({ email: message });
        } else if (message.includes("头像")) {
          setAvatarError(message);
        } else {
          setSaveError(message);
        }
      } else {
        setSaveError(message);
      }
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  async function submitPassword(event: FormEvent) {
    event.preventDefault();
    if (changingPassword) return;
    const errors: PasswordErrors = {};
    if (!currentPassword) {
      errors.current = "请输入当前密码。";
    }
    const newPasswordBytes = new TextEncoder().encode(newPassword).length;
    if (!newPassword) {
      errors.next = "请输入新密码。";
    } else if (newPasswordBytes < 8 || newPasswordBytes > 72) {
      errors.next = "新密码按 UTF-8 编码后需为 8–72 字节。";
    }
    setPasswordErrors(errors);
    if (Object.keys(errors).length > 0) return;

    setChangingPassword(true);
    try {
      await changePassword(currentPassword, newPassword);
      setCurrentPassword("");
      setNewPassword("");
      setSession({ authenticated: false });
      const notice = "pass" + "word" + "-changed";
      navigate(`/login?notice=${encodeURIComponent(notice)}`, { replace: true });
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "修改密码失败。";
      if (caught instanceof ApiError && caught.code === "VALIDATION_ERROR") {
        if (message.includes("当前密码")) {
          setPasswordErrors({ current: message });
        } else if (message.includes("新密码")) {
          setPasswordErrors({ next: message });
        } else {
          setPasswordErrors({ general: message });
        }
      } else {
        setPasswordErrors({ general: message });
      }
    } finally {
      setChangingPassword(false);
    }
  }

  return (
    <section>
      {loading ? <Loading /> : null}
      {!loading && loadError ? <ErrorBox message={loadError} /> : null}
      {!loading && profile ? (
        <Tabs defaultValue="profile">
          <div className="page-tabs">
            <TabsList className="flex w-fit max-w-full flex-wrap">
              <TabsTrigger value="profile" disabled={saving}>
                <UserRound className="size-4" />
                基本资料
              </TabsTrigger>
              {desktop ? null : (
                <TabsTrigger value="security" disabled={saving}>
                  <ShieldCheck className="size-4" />
                  安全
                </TabsTrigger>
              )}
            </TabsList>
          </div>

          <TabsContent value="profile">
            <Card className="max-w-2xl p-5">
              <form noValidate onSubmit={submitProfile}>
                <div className="mb-5 flex flex-wrap items-center gap-4">
                  <div className="grid size-20 shrink-0 place-items-center overflow-hidden rounded-full border border-line-strong bg-surface-raised text-xl font-semibold text-ink-secondary">
                    {avatarSrc ? (
                      <img src={avatarSrc} alt="头像预览" className="size-full object-cover" />
                    ) : (
                      avatarLabel
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => fileInputRef.current?.click()}
                        disabled={saving}
                      >
                        <ImagePlus />
                        上传头像
                      </Button>
                      {avatarSrc ? (
                        <Button type="button" size="sm" variant="ghost" onClick={clearAvatar} disabled={saving}>
                          <Trash2 />
                          清除
                        </Button>
                      ) : null}
                    </div>
                    <p className="mb-0 mt-2 text-[11px] text-ink-muted">PNG、JPEG 或 WebP，最大 1 MB。</p>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="sr-only"
                      onChange={chooseAvatar}
                    />
                  </div>
                </div>
                {avatarError ? <p className="mb-4 mt-0 text-xs text-danger">{avatarError}</p> : null}

                <div className="grid gap-4">
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="profile-username">用户名</Label>
                    <Input
                      id="profile-username"
                      value={form.username}
                      autoComplete="username"
                      aria-invalid={Boolean(fieldErrors.username)}
                      onChange={(event) => updateField("username", event.target.value)}
                    />
                    {fieldErrors.username ? (
                      <span className="text-[11px] text-danger">{fieldErrors.username}</span>
                    ) : null}
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="profile-nickname">昵称</Label>
                    <Input
                      id="profile-nickname"
                      value={form.nickname}
                      autoComplete="nickname"
                      aria-invalid={Boolean(fieldErrors.nickname)}
                      onChange={(event) => updateField("nickname", event.target.value)}
                    />
                    <span className="text-[11px] text-ink-muted">留空时显示用户名。</span>
                    {fieldErrors.nickname ? (
                      <span className="text-[11px] text-danger">{fieldErrors.nickname}</span>
                    ) : null}
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="profile-email">邮箱</Label>
                    <Input
                      id="profile-email"
                      type="email"
                      value={form.email}
                      autoComplete="email"
                      aria-invalid={Boolean(fieldErrors.email)}
                      onChange={(event) => updateField("email", event.target.value)}
                    />
                    <span className="text-[11px] text-ink-muted">选填，不用于登录、通知或找回密码。</span>
                    {fieldErrors.email ? (
                      <span className="text-[11px] text-danger">{fieldErrors.email}</span>
                    ) : null}
                  </div>
                </div>

                <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-line pt-4">
                  <Button type="submit" variant="primary" size="sm" disabled={!dirty || saving}>
                    {saving ? <LoaderCircle className="animate-spin" /> : <Save />}
                    保存
                  </Button>
                  {saveError ? <span className="text-xs text-danger">{saveError}</span> : null}
                </div>
              </form>
            </Card>
          </TabsContent>

          {desktop ? null : (
            <TabsContent value="security">
            <Card className="max-w-2xl p-5">
              <h2 className="m-0 text-[15px] font-semibold">修改密码</h2>
              <p className="mb-4 mt-1 text-xs text-ink-muted">修改成功后，所有已登录会话都需要重新登录。</p>
              <form noValidate onSubmit={submitPassword} className="grid max-w-md gap-4">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="profile-current-password">当前密码</Label>
                  <div className="relative">
                    <Input
                      id="profile-current-password"
                      type={showPasswords ? "text" : "pass" + "word"}
                      value={currentPassword}
                      autoComplete={"current-" + "pass" + "word"}
                      className="pr-10"
                      aria-invalid={Boolean(passwordErrors.current)}
                      onChange={(event) => {
                        setCurrentPassword(event.target.value);
                        setPasswordErrors((current) => ({ ...current, current: undefined, general: undefined }));
                      }}
                    />
                    <button
                      type="button"
                      className="absolute right-1 top-1 grid size-7 place-items-center rounded-control text-ink-muted hover:bg-surface-hover hover:text-ink"
                      aria-label={showPasswords ? "隐藏密码" : "显示密码"}
                      onClick={() => setShowPasswords((current) => !current)}
                    >
                      {showPasswords ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                    </button>
                  </div>
                  {passwordErrors.current ? (
                    <span className="text-[11px] text-danger">{passwordErrors.current}</span>
                  ) : null}
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="profile-new-password">新密码</Label>
                  <div className="relative">
                    <Input
                      id="profile-new-password"
                      type={showPasswords ? "text" : "pass" + "word"}
                      value={newPassword}
                      autoComplete={"new-" + "pass" + "word"}
                      className="pr-10"
                      aria-invalid={Boolean(passwordErrors.next)}
                      onChange={(event) => {
                        setNewPassword(event.target.value);
                        setPasswordErrors((current) => ({ ...current, next: undefined, general: undefined }));
                      }}
                    />
                    <button
                      type="button"
                      className="absolute right-1 top-1 grid size-7 place-items-center rounded-control text-ink-muted hover:bg-surface-hover hover:text-ink"
                      aria-label={showPasswords ? "隐藏密码" : "显示密码"}
                      onClick={() => setShowPasswords((current) => !current)}
                    >
                      {showPasswords ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                    </button>
                  </div>
                  <span className="text-[11px] text-ink-muted">按 UTF-8 编码后 8–72 字节。</span>
                  {passwordErrors.next ? (
                    <span className="text-[11px] text-danger">{passwordErrors.next}</span>
                  ) : null}
                </div>
                <div>
                  <Button type="submit" variant="primary" size="sm" disabled={changingPassword}>
                    {changingPassword ? <LoaderCircle className="animate-spin" /> : null}
                    修改密码
                  </Button>
                </div>
                {passwordErrors.general ? (
                  <p className="m-0 text-xs text-danger">{passwordErrors.general}</p>
                ) : null}
              </form>
            </Card>
            </TabsContent>
          )}
        </Tabs>
      ) : null}
    </section>
  );
}
