import { certifyMaxModels } from "@t3tools/shared/autoLaunch";
import { canLaunchAutoPick, proposeAutoModel } from "./autoModel";
import { deriveEffectiveComposerModelState } from "./composerDraftStore";
import { getComposerProviderState } from "./components/chat/composerProviderState";
import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_UNIFIED_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
  getDefaultProviderInstanceModel,
  isProviderInstancePickerReady,
  resolveDefaultProviderModelSelection,
  resolveSelectableProviderInstance,
} from "./providerInstances";

function provider(input: {
  provider: ProviderDriverKind;
  instanceId: string;
  enabled?: boolean;
  availability?: ServerProvider["availability"];
  displayName?: string;
  accentColor?: string;
  status?: ServerProvider["status"];
  models?: ServerProvider["models"];
  supportsTextGeneration?: boolean;
}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(input.instanceId),
    driver: input.provider,
    ...(input.supportsTextGeneration === undefined
      ? {}
      : { supportsTextGeneration: input.supportsTextGeneration }),
    ...(input.displayName ? { displayName: input.displayName } : {}),
    ...(input.accentColor ? { accentColor: input.accentColor } : {}),
    enabled: input.enabled ?? true,
    installed: true,
    version: null,
    status: input.status ?? "ready",
    ...(input.availability ? { availability: input.availability } : {}),
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: input.models ?? [],
    slashCommands: [],
    skills: [],
  };
}

const model = (slug: string, isCustom = false, isDefault = false) => ({
  slug,
  name: slug,
  isCustom,
  ...(isDefault ? { isDefault: true } : {}),
  capabilities: {},
});

describe("Auto for a new draft", () => {
  const environmentId = EnvironmentId.make("desktop");
  const now = Date.parse("2026-12-15T13:30:00Z");
  const claude = "claude-fable-5-2";
  const gpt = "gpt-6.3-astra";
  const snapshot = (
    driver: "codex" | "claudeAgent",
    slug: string,
    effort: string,
  ): ServerProvider => {
    const auth = {
      status: "authenticated",
      type: driver === "codex" ? "chatgpt" : "max",
      email: "a@example.invalid",
      workspaceId: "workspace-a",
      profileId: "profile-a",
    } as const;
    return {
      ...provider({ provider: ProviderDriverKind.make(driver), instanceId: driver }),
      checkedAt: new Date(now).toISOString(),
      auth,
      ...certifyMaxModels(auth, [slug]),
      models: [
        {
          ...model(slug),
          capabilities: {
            optionDescriptors: [
              {
                id: driver === "codex" ? "reasoningEffort" : "effort",
                type: "select",
                label: "Reasoning",
                options: [{ id: effort, label: "Max" }],
              },
            ],
          },
        },
      ],
    };
  };
  const fable = snapshot("claudeAgent", claude, "max");
  const astra = snapshot("codex", gpt, "max");
  const ctx = {
    environmentId,
    now,
    runtimeMode: "full-access",
    preferences: {},
    entries: deriveProviderInstanceEntries([astra, fable]),
    rules: DEFAULT_CLIENT_SETTINGS.autoModelRules,
  } as const;

  it("keeps Max through composer normalization and uses the saved selection on follow-ups", () => {
    for (const [category, account, other] of [
      ["coding", fable, astra],
      ["web", astra, fable],
    ] as const) {
      const accepted = proposeAutoModel(category, ctx);
      if (!accepted.selection) throw new Error("Expected an eligible model");
      const { selection, pick } = accepted;
      for (const started of [false, true]) {
        const model = deriveEffectiveComposerModelState({
          draft: started
            ? null
            : {
                modelSelectionExplicit: true,
                activeProvider: account.instanceId,
                modelSelectionByProvider: { [account.instanceId]: selection },
              },
          threadStarted: started,
          providers: [other, account],
          selectedProvider: account.driver,
          selectedInstanceId: account.instanceId,
          projectModelSelection: { instanceId: other.instanceId, model: other.models[0]!.slug },
          threadModelSelection: started ? selection : null,
          settings: DEFAULT_UNIFIED_SETTINGS,
        });
        const dispatched = getComposerProviderState({
          provider: account.driver,
          models: account.models,
          model: model.selectedModel,
          modelOptions: model.modelOptions?.[account.instanceId],
        });
        expect(model.selectedModel).toBe(selection.model);
        expect(dispatched.modelOptionsForDispatch).toEqual(selection.options);
        expect(canLaunchAutoPick(pick, selection, ctx)).toBe(true);
      }
    }
  });

  it("keeps the three snapshots separate and never ranks research", () => {
    expect(proposeAutoModel("coding", ctx).selection).toEqual({
      instanceId: fable.instanceId,
      model: claude,
      options: [{ id: "effort", value: "max" }],
    });
    expect(proposeAutoModel("design", ctx).selection?.model).toBe(claude);
    expect(proposeAutoModel("web", ctx).selection).toEqual({
      instanceId: astra.instanceId,
      model: gpt,
      options: [{ id: "reasoningEffort", value: "max" }],
    });
    expect(proposeAutoModel("research", ctx)).toEqual({ reason: "research" });
  });

  it("honors manual-only and exact UTC expiry, including future evidence", () => {
    const rules = { ...ctx.rules, coding: 0, web: 7 } as const;
    expect(proposeAutoModel("coding", { ...ctx, rules }).reason).toBe("manual");
    expect(proposeAutoModel("web", { ...ctx, rules, now: Date.parse("2026-12-20") }).reason).toBe(
      "stale",
    );
    expect(proposeAutoModel("design", { ...ctx, now: Date.parse("2026-12-14") }).reason).toBe(
      "stale",
    );
    expect(proposeAutoModel("coding", { ...ctx, now: Date.parse("2027-01-14") }).reason).toBe(
      "stale",
    );
  });

  it("rejects partial, stale, custom, hidden and incompatible catalogs without fallback", () => {
    for (const change of [
      { status: "warning" },
      { enabled: false },
      { installed: false },
      { modelsRetained: true },
      { verifiedMaxModels: [] },
      { auth: { status: "authenticated", type: "chatgpt", email: "a@example.invalid" } },
      { modelsIncomplete: true },
      { availability: "unavailable" },
      { auth: { status: "unknown" } },
      { auth: { status: "authenticated", endpoint: "https://example.com" } },
      { checkedAt: "2026-12-14T13:30:00Z" },
      { checkedAt: "invalid" },
      { supportedRuntimeModes: ["approval-required"] },
      { models: [] },
      { models: [{ ...astra.models[0]!, isCustom: true }] },
      { models: [{ ...astra.models[0]!, slug: "gpt-6-astra", aliases: [gpt] }] },
      { models: [...astra.models, ...astra.models] },
      { models: [{ ...astra.models[0]!, capabilities: null }] },
      { models: snapshot("codex", gpt, "xhigh").models },
      { models: snapshot("claudeAgent", gpt, "max").models },
      { usageLimits: { checkedAt: astra.checkedAt, windows: [], zeroSpendCap: true } },
      { usageLimits: { checkedAt: astra.checkedAt, windows: [], needsUsageAccess: true } },
      {
        usageLimits: {
          checkedAt: astra.checkedAt,
          windows: [],
          unavailable: { reason: "unsupported" },
        },
      },
      {
        usageLimits: {
          checkedAt: astra.checkedAt,
          windows: [{ id: "w", label: "Week", kind: "weekly", usedPercent: 100 }],
        },
      },
    ] satisfies Partial<ServerProvider>[]) {
      const entries = deriveProviderInstanceEntries([{ ...astra, ...change }, fable]);
      expect(proposeAutoModel("web", { ...ctx, entries })).toEqual({ reason: "unavailable" });
    }
    const preferences = { [astra.instanceId]: { hiddenModels: [gpt], modelOrder: [] } };
    expect(proposeAutoModel("web", { ...ctx, preferences }).reason).toBe("unavailable");
  });

  it("requires one exact account at acceptance and never reselects on retry", () => {
    const second = { ...astra, instanceId: ProviderInstanceId.make("second") };
    const two = { ...ctx, entries: deriveProviderInstanceEntries([second, astra]) };
    expect(proposeAutoModel("web", two).reason).toBe("ambiguous");
    const proposal = proposeAutoModel("web", ctx);
    if (!proposal.selection) throw new Error("Expected an eligible model");
    const { pick, selection } = proposal;
    expect(canLaunchAutoPick(pick, selection, two)).toBe(true);
    expect(JSON.stringify(pick)).not.toMatch(/example|workspace-a|profile-a/);
    const { fingerprint: _missing, ...legacy } = pick;
    expect(canLaunchAutoPick(legacy, selection, ctx)).toBe(false);
    for (const change of [
      { email: "b@example.invalid" },
      { workspaceId: "workspace-b" },
      { profileId: "profile-b" },
      { type: "apiKey" },
    ]) {
      const entries = deriveProviderInstanceEntries([
        { ...astra, auth: { ...astra.auth, ...change } },
      ]);
      expect(proposeAutoModel("web", { ...ctx, entries }).reason).toBe("unavailable");
      expect(canLaunchAutoPick(pick, selection, { ...ctx, entries })).toBe(false);
    }
    const limit = { label: "Plan", id: "primary", kind: "weekly" as const, usedPercent: 100 };
    for (const [windows, allowed] of [
      [[{ ...limit, resetsAt: new Date(now).toISOString() }], true],
      [
        [
          { ...limit, id: "individual" },
          { ...limit, usedPercent: 0 },
        ],
        true,
      ],
      [[{ ...limit, id: "individual" }], false],
      [[{ ...limit, modelIds: ["other"] }], true],
      [[{ ...limit, resetsAt: new Date(now + 1).toISOString() }], false],
    ] as const) {
      const entries = deriveProviderInstanceEntries([
        { ...astra, usageLimits: { checkedAt: astra.checkedAt, windows } },
      ]);
      expect(canLaunchAutoPick(pick, selection, { ...ctx, entries })).toBe(allowed);
    }
    expect(
      canLaunchAutoPick(pick, selection, {
        ...ctx,
        entries: deriveProviderInstanceEntries([second]),
      }),
    ).toBe(false);
    expect(
      canLaunchAutoPick(pick, selection, { ...ctx, environmentId: EnvironmentId.make("remote") }),
    ).toBe(false);
    expect(canLaunchAutoPick(pick, { ...selection, instanceId: second.instanceId }, two)).toBe(
      false,
    );
    expect(canLaunchAutoPick(pick, { ...selection, options: [] }, ctx)).toBe(false);
    expect(canLaunchAutoPick({ ...pick, evidenceDate: "2026-12-01" }, selection, ctx)).toBe(false);
  });
});

describe("isProviderInstancePickerReady", () => {
  it("rejects a disabled instance even while its last probe status is ready", () => {
    const [entry] = deriveProviderInstanceEntries([
      provider({
        provider: ProviderDriverKind.make("codex"),
        instanceId: "codex",
        enabled: false,
      }),
    ]);

    expect(entry?.status).toBe("ready");
    expect(entry && isProviderInstancePickerReady(entry)).toBe(false);
  });

  it("offers a warning provider's models on its usable sub-providers only", () => {
    const backendModel = (slug: string, subProvider: string) => ({ ...model(slug), subProvider });
    const fx = (models: ServerProvider["models"]) => ({
      ...provider({
        provider: ProviderDriverKind.make("fx"),
        instanceId: "fx",
        status: "warning",
        models,
      }),
      subProviders: [
        { name: "Gateway" },
        { name: "Codex", unavailableReason: "Signed out. Run `fx login codex` on this machine." },
      ],
    });
    const ready = (snapshot: ServerProvider) =>
      deriveProviderInstanceEntries([snapshot]).map(isProviderInstancePickerReady)[0];

    expect(
      ready(fx([model("default", false, true), backendModel("openai/gpt-5.5", "Gateway")])),
    ).toBe(true);
    expect(ready(fx([model("default", false, true), backendModel("gpt-5.5", "Codex")]))).toBe(
      false,
    );
  });

  it("keeps offering the models a refresh retained when the catalog did not arrive in time", () => {
    const [entry] = deriveProviderInstanceEntries([
      {
        ...provider({
          provider: ProviderDriverKind.make("codex"),
          instanceId: "codex",
          status: "warning",
          models: [model("gpt-5.5", false, true), model("gpt-5.4")],
        }),
        message: "Codex did not return its model catalog in time.",
      },
    ]);

    expect(entry && isProviderInstancePickerReady(entry)).toBe(true);
    expect(
      entry && isProviderInstancePickerReady({ ...entry, models: [model("bailian", true)] }),
    ).toBe(true);
    expect(entry && isProviderInstancePickerReady({ ...entry, models: [] })).toBe(false);
  });

  it("offers a failed provider's models only while the server marks them retained", () => {
    const failed = provider({
      provider: ProviderDriverKind.make("codex"),
      instanceId: "codex",
      status: "error",
      models: [model("gpt-5.5", false, true)],
    });
    const ready = (snapshot: ServerProvider) =>
      deriveProviderInstanceEntries([snapshot]).map(isProviderInstancePickerReady)[0];

    expect(ready({ ...failed, modelsRetained: true })).toBe(true);
    expect(ready(failed)).toBe(false);
    expect(ready({ ...failed, status: "warning", auth: { status: "unknown" } })).toBe(false);
  });
});

describe("applyProviderInstanceSettings", () => {
  it("uses settings when a streamed snapshot still reports a disabled default as enabled", () => {
    const entries = deriveProviderInstanceEntries([
      provider({ provider: ProviderDriverKind.make("codex"), instanceId: "codex" }),
    ]);
    const [entry] = applyProviderInstanceSettings(
      entries,
      {
        providerInstances: {
          [ProviderInstanceId.make("codex")]: {
            driver: ProviderDriverKind.make("codex"),
            enabled: false,
          },
        },
        projectSettingsOverrides: {},
      },
      null,
    );

    expect(entry?.enabled).toBe(false);
  });
});

describe("resolveSelectableProviderInstance", () => {
  it("falls back to the first enabled and available instance", () => {
    const disabled = ProviderInstanceId.make("codex");
    const fallback = ProviderInstanceId.make("claudeAgent");
    const providers = [
      provider({
        provider: ProviderDriverKind.make("codex"),
        instanceId: disabled,
        enabled: false,
      }),
      provider({ provider: ProviderDriverKind.make("claudeAgent"), instanceId: fallback }),
    ];

    expect(resolveSelectableProviderInstance(providers, disabled)).toBe(fallback);
  });

  it("prefers a ready instance over an enabled one whose driver cannot start", () => {
    const notInstalled = ProviderInstanceId.make("codex");
    const ready = ProviderInstanceId.make("claudeAgent");
    const providers = [
      provider({
        provider: ProviderDriverKind.make("codex"),
        instanceId: notInstalled,
        status: "error",
      }),
      provider({ provider: ProviderDriverKind.make("claudeAgent"), instanceId: ready }),
    ];

    expect(resolveSelectableProviderInstance(providers, undefined)).toBe(ready);
  });

  it("keeps a requested instance even when its probe errored", () => {
    const requested = ProviderInstanceId.make("codex");
    const providers = [
      provider({
        provider: ProviderDriverKind.make("codex"),
        instanceId: requested,
        status: "error",
      }),
      provider({ provider: ProviderDriverKind.make("claudeAgent"), instanceId: "claudeAgent" }),
    ];

    expect(resolveSelectableProviderInstance(providers, requested)).toBe(requested);
  });

  // regression: #4117 users without Codex got a broken default provider
  it("does not invent an errored instance as a new-user default", () => {
    const notInstalled = ProviderInstanceId.make("codex");
    const providers = [
      provider({
        provider: ProviderDriverKind.make("codex"),
        instanceId: notInstalled,
        status: "error",
      }),
    ];

    expect(resolveSelectableProviderInstance(providers, undefined)).toBeUndefined();
  });
});

describe("getDefaultProviderInstanceModel", () => {
  it("uses the instance's own models, not the default instance of the kind", () => {
    const providers = [
      provider({
        provider: ProviderDriverKind.make("claudeAgent"),
        instanceId: "claude_openrouter",
        models: [model("openai/gpt-5.5", true), model("claude-opus-4-8")],
      }),
      provider({
        provider: ProviderDriverKind.make("claudeAgent"),
        instanceId: "claudeAgent",
        models: [model("claude-sonnet-5")],
      }),
    ];

    expect(
      getDefaultProviderInstanceModel(providers, ProviderInstanceId.make("claude_openrouter")),
    ).toBe("claude-opus-4-8");
  });

  it("honors the instance's declared default before model-list order", () => {
    const providers = [
      provider({
        provider: ProviderDriverKind.make("claudeAgent"),
        instanceId: "claudeAgent",
        models: [model("claude-sonnet-5"), model("claude-opus-4-8", false, true)],
      }),
    ];

    expect(getDefaultProviderInstanceModel(providers, ProviderInstanceId.make("claudeAgent"))).toBe(
      "claude-opus-4-8",
    );
  });
});

describe("resolveDefaultProviderModelSelection", () => {
  // regression: #4117 users without Codex got a broken default provider
  it.each([["codex", "codex", "gpt-5.6"]])(
    "uses the only available %s instance",
    (driver, instanceId, modelSlug) => {
      const providers = [
        provider({
          provider: ProviderDriverKind.make(driver),
          instanceId,
          models: [model(modelSlug, false, true)],
        }),
      ];

      expect(resolveDefaultProviderModelSelection(providers, null)).toEqual({
        instanceId,
        model: modelSlug,
      });
    },
  );

  it("preserves a valid stored selection including its options", () => {
    const providers = [
      provider({
        provider: ProviderDriverKind.make("claudeAgent"),
        instanceId: "claudeAgent",
        models: [model("claude-opus-4-8")],
      }),
    ];
    const stored = {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "custom-model",
      options: [{ id: "effort", value: "high" }],
    };

    expect(resolveDefaultProviderModelSelection(providers, stored)).toBe(stored);
  });

  it("replaces a stale stored instance with the first ready instance and its model", () => {
    const providers = [
      provider({
        provider: ProviderDriverKind.make("codex"),
        instanceId: "codex",
        status: "warning",
        models: [model("gpt-5.6")],
      }),
      provider({
        provider: ProviderDriverKind.make("claudeAgent"),
        instanceId: "claudeAgent",
        models: [model("claude-opus-4-8", false, true)],
      }),
    ];

    expect(
      resolveDefaultProviderModelSelection(providers, {
        instanceId: ProviderInstanceId.make("removed-provider"),
        model: "stale-model",
      }),
    ).toEqual({ instanceId: "claudeAgent", model: "claude-opus-4-8" });
  });

  it("returns no selection for empty, disabled, unavailable, or error-only profiles", () => {
    expect(resolveDefaultProviderModelSelection([], null)).toBeNull();
    expect(
      resolveDefaultProviderModelSelection(
        [
          provider({
            provider: ProviderDriverKind.make("codex"),
            instanceId: "codex",
            enabled: false,
          }),
        ],
        null,
      ),
    ).toBeNull();
    expect(
      resolveDefaultProviderModelSelection(
        [
          provider({
            provider: ProviderDriverKind.make("codex"),
            instanceId: "codex",
            availability: "unavailable",
          }),
        ],
        null,
      ),
    ).toBeNull();
    expect(
      resolveDefaultProviderModelSelection(
        [
          provider({
            provider: ProviderDriverKind.make("codex"),
            instanceId: "codex",
            status: "error",
          }),
        ],
        null,
      ),
    ).toBeNull();
  });
});
