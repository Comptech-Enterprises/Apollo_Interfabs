import React, { useEffect, useState } from "react";
import { toast } from "sonner";
import { useAuth } from "@/context/AuthContext";
import { apiAuth } from "@/lib/api";
import { Field, PageHeader, SubmitButton } from "@/components/ui";
import { PasswordInput } from "@/components/PasswordInput";

function TwoFactorSection() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [step, setStep] = useState<"idle" | "setup" | "verify" | "disable">("idle");
  const [qr, setQr] = useState("");
  const [secret, setSecret] = useState("");
  const [code, setCode] = useState("");
  const [disablePassword, setDisablePassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    apiAuth.get2FAStatus().then((r) => setEnabled(r.enabled)).catch(() => {});
  }, []);

  const handleSetup = async () => {
    setLoading(true);
    setError("");
    try {
      const res = await apiAuth.setup2FA();
      setQr(res.qr);
      setSecret(res.secret);
      setStep("setup");
    } catch (err: any) {
      toast.error(err.message || "Failed to start 2FA setup.");
    } finally {
      setLoading(false);
    }
  };

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (code.length !== 6) { setError("Enter the 6-digit code."); return; }
    setLoading(true);
    setError("");
    try {
      const res = await apiAuth.verify2FA(code);
      toast.success(res.message);
      setEnabled(true);
      setStep("idle");
      setQr("");
      setSecret("");
      setCode("");
    } catch (err: any) {
      setError(err.message || "Invalid code.");
    } finally {
      setLoading(false);
    }
  };

  const handleDisable = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!disablePassword) { setError("Enter your password."); return; }
    setLoading(true);
    setError("");
    try {
      const res = await apiAuth.disable2FA(disablePassword);
      toast.success(res.message);
      setEnabled(false);
      setStep("idle");
      setDisablePassword("");
    } catch (err: any) {
      setError(err.message || "Failed to disable 2FA.");
    } finally {
      setLoading(false);
    }
  };

  if (enabled === null) return null;

  return (
    <div className="card space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-bold text-slate-900">Two-Factor Authentication</h2>
        {enabled && (
          <span className="rounded-full bg-green-100 px-2.5 py-0.5 text-xs font-semibold text-green-700">
            Active
          </span>
        )}
      </div>

      {step === "idle" && !enabled && (
        <>
          <p className="text-sm text-slate-600">
            Add an extra layer of security. You'll need the Google Authenticator app on your phone.
          </p>
          <button onClick={handleSetup} disabled={loading} className="btn-primary px-4 py-2 text-sm cursor-pointer">
            {loading ? "Setting up..." : "Enable 2FA"}
          </button>
        </>
      )}

      {step === "idle" && enabled && (
        <>
          <p className="text-sm text-slate-600">
            Two-factor authentication is active on your account.
          </p>
          <button
            onClick={() => { setStep("disable"); setError(""); }}
            className="btn-secondary px-4 py-2 text-sm text-red-600 cursor-pointer"
          >
            Disable 2FA
          </button>
        </>
      )}

      {step === "setup" && (
        <div className="space-y-4">
          <p className="text-sm text-slate-600">
            Scan this QR code with Google Authenticator, then enter the 6-digit code to verify.
          </p>
          <div className="flex justify-center">
            <img src={qr} alt="QR Code" className="h-48 w-48 rounded-lg border border-slate-200" />
          </div>
          <div className="text-center">
            <p className="text-xs text-slate-400 mb-1">Or enter this code manually:</p>
            <code className="select-all rounded bg-slate-100 px-3 py-1.5 text-xs font-mono text-slate-700 break-all">
              {secret}
            </code>
          </div>
          <form onSubmit={handleVerify} className="space-y-3">
            <Field label="Verification Code" name="verifyCode">
              <input
                id="verifyCode"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                maxLength={6}
                className="input text-center text-xl tracking-[0.3em] font-mono"
                placeholder="000000"
                autoFocus
              />
            </Field>
            {error && <p className="text-sm text-red-600">{error}</p>}
            <div className="flex gap-2">
              <SubmitButton loading={loading} className="btn-primary flex-1 cursor-pointer">
                Verify & Enable
              </SubmitButton>
              <button
                type="button"
                onClick={() => { setStep("idle"); setQr(""); setSecret(""); setCode(""); setError(""); }}
                className="btn-secondary px-4 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      {step === "disable" && (
        <form onSubmit={handleDisable} className="space-y-3">
          <p className="text-sm text-slate-600">Enter your password to disable two-factor authentication.</p>
          <Field label="Password" name="disablePassword">
            <PasswordInput
              id="disablePassword"
              name="disablePassword"
              autoComplete="current-password"
              value={disablePassword}
              onChange={(e) => setDisablePassword(e.target.value)}
              required
            />
          </Field>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex gap-2">
            <SubmitButton loading={loading} className="btn-primary flex-1 bg-red-600 hover:bg-red-700 cursor-pointer">
              Disable 2FA
            </SubmitButton>
            <button
              type="button"
              onClick={() => { setStep("idle"); setDisablePassword(""); setError(""); }}
              className="btn-secondary px-4 cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

export function AccountPage() {
  const { user, updateUser, can } = useAuth();
  const canChangePw = can("account.changePassword");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentPassword) {
      setErrors({ currentPassword: "Enter your current password" });
      return;
    }
    if (newPassword.length < 8) {
      setErrors({ newPassword: "New password must be at least 8 characters" });
      return;
    }
    if (currentPassword === newPassword) {
      setErrors({ newPassword: "New password must be different from current password" });
      return;
    }

    setLoading(true);
    setErrors({});
    try {
      const res = await apiAuth.changePassword({ currentPassword, newPassword });
      toast.success(res.message);
      updateUser({ mustChangePassword: false });
      setCurrentPassword("");
      setNewPassword("");
    } catch (err: any) {
      if (err.fields) setErrors(err.fields);
      toast.error(err.message || "Failed to update password");
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <PageHeader title="Account" />
      {user?.mustChangePassword && (
        <p
          role="status"
          className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
        >
          Please choose a new password to replace your temporary one.
        </p>
      )}

      {user && (
        <div className="card mb-4">
          <div className="flex items-center gap-4">
            <div className="flex h-14 w-14 items-center justify-center rounded-full bg-gradient-to-br from-red-600 to-red-700 text-white text-xl font-bold shrink-0">
              {user.name.charAt(0).toUpperCase()}
            </div>
            <div>
              <p className="text-lg font-bold text-slate-900">{user.name}</p>
              <p className="text-xs font-semibold text-red-600">{user.role}</p>
            </div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {canChangePw ? (
          <form onSubmit={handleSubmit} className="card space-y-4" noValidate>
            <h2 className="text-lg font-bold text-slate-900">Change password</h2>
            <Field label="Current password" name="currentPassword" error={errors.currentPassword}>
              <PasswordInput
                id="currentPassword"
                name="currentPassword"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                required
              />
            </Field>
            <Field
              label="New password"
              name="newPassword"
              error={errors.newPassword}
              hint="At least 8 characters"
            >
              <PasswordInput
                id="newPassword"
                name="newPassword"
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                required
                minLength={8}
              />
            </Field>
            <SubmitButton loading={loading} className="btn-primary w-full cursor-pointer">
              Update password
            </SubmitButton>
          </form>
        ) : (
          <div className="card text-sm text-slate-600">
            Password changes are disabled for your role. Contact the Owner if you need a password reset.
          </div>
        )}
        <TwoFactorSection />
      </div>
    </>
  );
}
