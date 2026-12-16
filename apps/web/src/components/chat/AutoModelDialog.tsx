import type {
  EnvironmentId,
  RuntimeMode,
  UnifiedSettings,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";
import {
  evidence,
  methodology,
  proposeAutoModel,
  research,
  canLaunchAutoPick,
  type AutoCategory,
} from "../../autoModel";
import { useComposerDraftStore, type DraftId } from "../../composerDraftStore";
import {
  getClientSettings,
  updateClientSettings,
  useClientSettings,
} from "../../hooks/useSettings";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { ensureLocalApi } from "../../localApi";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

export function AutoModelDialog(props: {
  draftId: DraftId;
  environmentId: EnvironmentId;
  entries: readonly ProviderInstanceEntry[];
  preferences: UnifiedSettings["providerModelPreferences"];
  runtimeMode: RuntimeMode;
  unsupportedInput: boolean;
  getModelDisabledReason: (id: ProviderInstanceId, model: string) => string | null;
  onClose: (manual: boolean) => void;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const number = new Intl.NumberFormat(locale).format;
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format;
  const rules = useClientSettings((settings) => settings.autoModelRules);
  const [category, choose] = useState<AutoCategory | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [failed, setFailed] = useState(false);
  const labels = {
    coding: gt`Coding`,
    design: gt`Visual design`,
    web: gt`Web-app UI`,
    research: gt`Research`,
  };
  const context = { ...props, rules, now };
  const proposal = category && proposeAutoModel(category, context);
  const result = category && category !== "research" ? evidence[category] : null;
  const source = result ?? research;
  const sourceLabel =
    category === "design"
      ? gt`${{ source: source.source }} · Visual Arts & Design`
      : category === "web"
        ? gt`${{ source: source.source }} · pairwise`
        : source.source;
  const manual = gt`Choose manually`;
  const reasons = {
    research: gt`No comparable Claude and GPT research result. No winner, effort or cost is available.`,
    stale: gt`This result is outside the allowed date range.`,
    manual: gt`Auto is off for this task.`,
    unavailable: gt`No eligible account currently offers the exact model and effort.`,
    ambiguous: gt`Multiple accounts qualify.`,
  };
  const reason = failed
    ? reasons.unavailable
    : proposal?.reason
      ? reasons[proposal.reason]
      : props.unsupportedInput
        ? gt`Auto supports plain text only.`
        : proposal?.selection
          ? props.getModelDisabledReason(proposal.selection.instanceId, proposal.selection.model)
          : null;
  const accept = () => {
    if (reason || !proposal?.selection) return;
    const store = useComposerDraftStore.getState();
    const draft = store.getDraftSession(props.draftId);
    const current = Date.now();
    if (
      !draft ||
      draft.promotedTo ||
      draft.environmentId !== props.environmentId ||
      !canLaunchAutoPick(proposal.pick, proposal.selection, {
        ...context,
        rules: getClientSettings().autoModelRules,
        now: current,
      })
    ) {
      setNow(current);
      setFailed(true);
      return;
    }
    store.setModelSelection(props.draftId, proposal.selection, {
      replaceOptions: true,
      explicit: true,
      autoPick: proposal.pick,
    });
    props.onClose(false);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose(false);
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Auto by task</T>
          </DialogTitle>
          <DialogDescription>
            <T>Choose a task for this new thread. Auto never reads your prompt to classify it.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3 text-sm">
            <div className="flex flex-wrap gap-1.5">
              {(["coding", "design", "web", "research"] as const).map((key) => (
                <Button
                  key={key}
                  size="sm"
                  variant={category === key ? "default" : "outline"}
                  aria-pressed={category === key}
                  onClick={() => {
                    choose(key);
                    setNow(Date.now());
                    setFailed(false);
                  }}
                >
                  {labels[key]}
                </Button>
              ))}
            </div>
            {category && category !== "research" ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <T>Maximum result age for this task</T>
                </span>
                <Select
                  value={rules[category]}
                  onValueChange={(days) => {
                    if (days === null) return;
                    setFailed(false);
                    void updateClientSettings({ autoModelRules: { ...rules, [category]: days } });
                  }}
                >
                  <SelectTrigger aria-label={gt`Maximum result age for this task`}>
                    <SelectValue>
                      {rules[category] === 0
                        ? manual
                        : gt`${{ days: number(rules[category]) }} days`}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {([0, 7, 14, 30] as const).map((days) => (
                      <SelectItem key={days} value={days}>
                        {days === 0 ? manual : gt`${{ days: number(days) }} days`}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            ) : null}
            {category ? (
              <div aria-live="polite" className="space-y-2 rounded-lg border p-3">
                <Button
                  variant="link"
                  size="sm"
                  onClick={() => void ensureLocalApi().shell.openExternal(source.url)}
                >
                  {sourceLabel}
                </Button>
                {result ? (
                  <>
                    <p className="font-medium">
                      {result.name} · {gt({ context: "maximum reasoning effort" })`Max`} ·{" "}
                      {number(result.score)} · {date(Date.parse(result.date))}
                    </p>
                    <p>
                      {"medianUsd" in result
                        ? gt`Benchmark medians · USD ${{ cost: number(result.medianUsd) }} · ${{ minutes: number(result.medianMinutes) }} min`
                        : gt`Cost not available in this snapshot.`}
                    </p>
                    <p className="text-muted-foreground">
                      <T>
                        Arena uses a different harness. Scores only compare entries in this task and
                        do not predict T3 performance or cost.
                      </T>
                    </p>
                    <Button
                      variant="link"
                      size="sm"
                      onClick={() => void ensureLocalApi().shell.openExternal(methodology)}
                    >
                      <T>Arena methodology</T>
                    </Button>
                  </>
                ) : null}
                {reason ? (
                  <p role="alert">
                    {reason} {manual}
                  </p>
                ) : proposal?.selection ? (
                  <p className="break-all">
                    {proposal.displayName} · {proposal.selection.model}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => props.onClose(true)}>
            {manual}
          </Button>
          <Button size="sm" onClick={accept} disabled={!!reason || !proposal?.selection}>
            <T>Use for this thread</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
