import { autoFingerprint, supportsAutoLaunch, verifyAutoLaunch } from "@t3tools/shared/autoLaunch";
import type {
  EnvironmentId,
  ModelSelection,
  ProviderInstanceId,
  RuntimeMode,
} from "@t3tools/contracts";
import type { ClientSettings } from "@t3tools/contracts/settings";
import type { ProviderInstanceEntry } from "./providerInstances";

type Rules = ClientSettings["autoModelRules"];
export type AutoCategory = keyof Rules | "research";
export const methodology = "https://arena.ai/leaderboard/methodology";
export const research = {
  source: "DeepResearch Bench",
  url: "https://huggingface.co/spaces/muset-ai/DeepResearch-Bench-Leaderboard",
};

const fable = {
  driver: "claudeAgent",
  model: "claude-fable-5-2",
  name: "Claude Fable 5.2",
  effortId: "effort",
  date: "2026-12-15",
} as const;

// Independent snapshots. Scores have meaning only within their own task and harness.
export const evidence = {
  coding: {
    ...fable,
    source: "Arena Coding Index",
    url: "https://arena.ai/leaderboard/agent/code",
    score: 1472,
    medianUsd: 22.64,
    medianMinutes: 46.5,
  },
  design: {
    ...fable,
    source: "Arena Work Index",
    url: "https://arena.ai/leaderboard/agent/work/visual-arts-design",
    score: 1575,
  },
  web: {
    driver: "codex",
    model: "gpt-6.3-astra",
    name: "GPT-6.3 Astra",
    effortId: "reasoningEffort",
    date: "2026-12-13",
    source: "Arena WebDev",
    url: "https://arena.ai/leaderboard/code/webdev",
    score: 1951,
  },
} as const;

export interface AutoPick {
  readonly category: keyof Rules;
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly evidenceDate: string;
  readonly fingerprint?: string;
}

interface Context {
  readonly entries: readonly ProviderInstanceEntry[];
  readonly environmentId: EnvironmentId;
  readonly preferences: ClientSettings["providerModelPreferences"];
  readonly runtimeMode: RuntimeMode;
  readonly rules: Rules;
  readonly now: number;
}

const day = 86_400_000;

function fresh(category: keyof Rules, ctx: Context) {
  const age = ctx.now - Date.parse(evidence[category].date);
  return age >= 0 && age < ctx.rules[category] * day;
}

function supports(entry: ProviderInstanceEntry, category: keyof Rules, ctx: Context) {
  const target = evidence[category];
  const p = entry.snapshot;
  return (
    entry.driverKind === target.driver &&
    p.driver === target.driver &&
    entry.enabled &&
    entry.instanceId === p.instanceId &&
    entry.installed &&
    entry.status === "ready" &&
    entry.isAvailable &&
    !ctx.preferences[p.instanceId]?.hiddenModels.includes(target.model) &&
    supportsAutoLaunch(p, target.model, ctx.runtimeMode, ctx.now)
  );
}

export function autoExpiry(category: keyof Rules, rules: Rules) {
  return Date.parse(evidence[category].date) + rules[category] * day;
}

type Proposal =
  | {
      readonly reason: "research" | "manual" | "stale" | "unavailable" | "ambiguous";
      readonly selection?: never;
    }
  | {
      readonly reason?: never;
      readonly selection: ModelSelection;
      readonly pick: AutoPick;
      readonly displayName: string;
    };

export function proposeAutoModel(category: AutoCategory, ctx: Context): Proposal {
  if (category === "research") return { reason: "research" } as const;
  if (!ctx.rules[category]) return { reason: "manual" } as const;
  if (!fresh(category, ctx)) return { reason: "stale" } as const;
  const matches = ctx.entries.filter((entry) => supports(entry, category, ctx));
  const entry = matches[0];
  if (!entry) return { reason: "unavailable" } as const;
  if (matches.length !== 1) return { reason: "ambiguous" } as const;
  const target = evidence[category];
  const selection: ModelSelection = {
    instanceId: entry.instanceId,
    model: target.model,
    options: [{ id: target.effortId, value: "max" }],
  };
  const pick: AutoPick = {
    category,
    instanceId: entry.instanceId,
    environmentId: ctx.environmentId,
    evidenceDate: target.date,
    fingerprint: autoFingerprint(entry.snapshot, target.model)!,
  };
  return {
    selection,
    pick,
    displayName: [
      entry.displayName,
      entry.snapshot.auth.email,
      entry.snapshot.auth.workspaceId,
    ].join(" · "),
  } as const;
}

// Validate the accepted instance only. A later catalog refresh must never select another account.
export function canLaunchAutoPick(pick: AutoPick, selection: ModelSelection, ctx: Context) {
  const target = evidence[pick.category];
  const entries = ctx.entries.filter((entry) => entry.instanceId === pick.instanceId);
  const entry = entries[0];
  return Boolean(
    entry &&
    entries.length === 1 &&
    pick.fingerprint &&
    ctx.environmentId === pick.environmentId &&
    target.date === pick.evidenceDate &&
    fresh(pick.category, ctx) &&
    selection.instanceId === pick.instanceId &&
    selection.model === target.model &&
    supports(entry, pick.category, ctx) &&
    verifyAutoLaunch(
      [entry.snapshot],
      selection,
      { fingerprint: pick.fingerprint, expiresAt: autoExpiry(pick.category, ctx.rules) },
      ctx.runtimeMode,
      ctx.now,
    ),
  );
}
