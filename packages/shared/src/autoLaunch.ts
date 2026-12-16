import { sha256 } from "@noble/hashes/sha2";
import type {
  AutoLaunchGuard,
  ModelSelection,
  RuntimeMode,
  ServerProvider,
} from "@t3tools/contracts";
import * as Hex from "effect/encoding/Hex";
import { exhaustedUsageWindow } from "./usageLimits.ts";

function digest(identity: readonly unknown[]) {
  return Hex.encode(sha256(new TextEncoder().encode(JSON.stringify(identity))));
}

// The probe runs before the driver stamps its instance id. Bind its proof to the probed identity.
export function certifyMaxModels(auth: ServerProvider["auth"], models: readonly string[]) {
  if (!models.length || !auth.email?.trim() || !auth.workspaceId?.trim()) return {};
  return {
    verifiedMaxModels: models,
    verifiedMaxAccount: digest([
      auth.type,
      auth.email,
      auth.workspaceId,
      auth.profileId,
      auth.subscriptionSharing,
    ]),
  };
}

// Bind the approved account and native request without copying account details into drafts or RPCs.
export function autoFingerprint(provider: ServerProvider, model: string) {
  const { auth, driver, instanceId } = provider;
  if (
    auth.status !== "authenticated" ||
    !auth.email?.trim() ||
    !auth.workspaceId?.trim() ||
    auth.endpoint ||
    !auth.type ||
    auth.type === "apiKey" ||
    (driver === "codex" ? auth.type !== "chatgpt" : driver !== "claudeAgent")
  )
    return undefined;
  const identity = [
    driver,
    instanceId,
    auth.type,
    auth.email,
    auth.workspaceId,
    auth.profileId,
    auth.subscriptionSharing,
    model,
    "max",
  ];
  return digest(identity);
}

export function supportsAutoLaunch(
  p: ServerProvider,
  model: string,
  runtimeMode: RuntimeMode,
  now: number,
) {
  const age = now - Date.parse(p.checkedAt);
  if (
    !p.enabled ||
    !p.installed ||
    p.availability === "unavailable" ||
    p.status !== "ready" ||
    p.modelsRetained ||
    p.modelsIncomplete ||
    !p.verifiedMaxModels?.includes(model) ||
    !p.verifiedMaxAccount ||
    p.verifiedMaxAccount !== certifyMaxModels(p.auth, p.verifiedMaxModels).verifiedMaxAccount ||
    !(age >= 0 && age < 86_400_000) ||
    p.compatibilityAdvisory?.status === "broken" ||
    p.compatibilityAdvisory?.status === "unsupported" ||
    (p.supportedRuntimeModes?.length && !p.supportedRuntimeModes.includes(runtimeMode)) ||
    p.updateRequiredModels?.some((item) => item.slug === model) ||
    p.usageLimits?.unavailable ||
    p.usageLimits?.needsUsageAccess ||
    p.usageLimits?.zeroSpendCap ||
    exhaustedUsageWindow(p, now, model) ||
    !autoFingerprint(p, model)
  )
    return false;
  const matches = p.models.filter((item) => item.slug === model);
  const entry = matches[0];
  if (matches.length !== 1 || !entry || entry.isCustom || entry.isLegacy || entry.subProvider)
    return false;
  const efforts = entry.capabilities?.optionDescriptors?.filter(
    (d) => d.id === (p.driver === "codex" ? "reasoningEffort" : "effort"),
  );
  const effort = efforts?.[0];
  return (
    efforts?.length === 1 &&
    effort?.type === "select" &&
    !effort.promptInjectedValues?.includes("max") &&
    effort.options.filter((choice) => choice.id === "max").length === 1
  );
}

export function verifyAutoLaunch(
  providers: readonly ServerProvider[],
  selection: ModelSelection,
  guard: AutoLaunchGuard,
  runtimeMode: RuntimeMode,
  now: number,
) {
  const matches = providers.filter((p) => p.instanceId === selection.instanceId);
  const p = matches[0];
  if (
    matches.length !== 1 ||
    !p ||
    !(now < guard.expiresAt) ||
    guard.fingerprint !== autoFingerprint(p, selection.model) ||
    !supportsAutoLaunch(p, selection.model, runtimeMode, now)
  )
    return false;
  const effortId = p.driver === "codex" ? "reasoningEffort" : "effort";
  const effort = selection.options?.filter((option) => option.id === effortId);
  return (
    effort?.length === 1 &&
    effort[0]?.value === "max" &&
    !selection.options?.some((option) => option.id === "ultracode" && option.value === true)
  );
}
