import { useState } from "react";
import type { AgentAuthStatus, AgentProfile } from "../../shared/agents";

export type ProfileCheck =
  | { failed: true }
  | {
      failed: false;
      version: string;
      authStatus?: AgentAuthStatus;
      executable: string;
    };

// Keep checks local to this settings/onboarding session. Never use a previous
// command or Claude project approval as evidence for a new configuration.
export function useProfileChecks() {
  const [results, setResults] = useState(
    () => new Map<string, { profile: AgentProfile; check: ProfileCheck }>(),
  );
  const get = (profile?: AgentProfile) => {
    if (!profile?.trusted) return;
    const saved = results.get(profile.id);
    if (!saved) return;
    const old = saved.profile;
    if (
      profile.provider === old.provider &&
      profile.command === old.command &&
      profile.claudeProjectRevision === old.claudeProjectRevision &&
      profile.allowClaudeHooks === old.allowClaudeHooks &&
      JSON.stringify(profile.mcpSettings) === JSON.stringify(old.mcpSettings)
    )
      return saved.check;
  };
  const update = (profile?: AgentProfile, check?: ProfileCheck) => {
    if (!profile) return;
    setResults((previous) => {
      const next = new Map(previous);
      if (check) next.set(profile.id, { profile, check });
      else next.delete(profile.id);
      return next;
    });
  };
  return { get, update };
}

export function profileCheckLabel(check?: ProfileCheck) {
  if (!check) return "Не проверено";
  if (check.failed) return "Ошибка проверки";
  if (check.authStatus === "signed-out") return "Требуется вход";
  if (check.authStatus === "signed-in") return "Вход выполнен";
  return "Вход не проверен";
}
