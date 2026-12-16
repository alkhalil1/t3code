import type { OrchestrationV2Command, ProjectId, ThreadOrganizationRule } from "@t3tools/contracts";
import {
  isAttachmentOnlyBootstrapPrompt,
  replaceComposerContextReferences,
} from "@t3tools/shared/composerContextReferences";

const normalize = (value: string) => value.normalize().trim().replace(/\s+/gu, " ");
const WORD = "[\\p{L}\\p{M}\\p{N}_]";

/** Generated links and effort markers are not part of the user's grouping decision. */
export function organizationPrompt(text: string): string {
  const prose = replaceComposerContextReferences(text, () => " ")
    .trim()
    .replace(/^Ultrathink:\s*/i, "");
  return isAttachmentOnlyBootstrapPrompt(prose) ? "" : prose;
}

export function canOrganizeNewThread(
  command: Extract<OrchestrationV2Command, { readonly type: "thread.create" }>,
) {
  return (
    command.group === undefined &&
    command.createdBy === "user" &&
    (command.creationSource === "web" || command.creationSource === "mobile") &&
    command.importedNativeThread === undefined &&
    command.linkOrigin === undefined &&
    command.delegatedFrom === undefined &&
    command.workflowRun === undefined &&
    command.initialMessage?.scheduledTaskId === undefined &&
    command.initialMessage?.senderThreadId === undefined &&
    command.initialMessage?.linkedSender === undefined
  );
}

export function isDirectUserPrompt(
  command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
) {
  return (
    command.createdBy === "user" &&
    (command.creationSource === "web" || command.creationSource === "mobile") &&
    command.guestMessageId === undefined &&
    command.scheduledTaskId === undefined &&
    command.senderThreadId === undefined &&
    command.linkedSender === undefined &&
    command.notification === undefined &&
    command.idleCompaction === undefined &&
    command.delegatedCompletion === undefined &&
    command.manualContinuationOfRunId === undefined &&
    command.restartContinuationOfRunId === undefined &&
    command.usageLimitContinuationOfRunId === undefined &&
    command.usageLimitRecoveryRequestId === undefined &&
    command.steerFollowUpOfRunId === undefined &&
    command.text.trim() !== ""
  );
}

export function matchThreadGroupId(
  rules: readonly ThreadOrganizationRule[],
  projectId: ProjectId,
  text: string,
): string | undefined {
  const prompt = normalize(text);
  let target: string | undefined;
  for (const rule of rules) {
    if (rule.projectId !== undefined && rule.projectId !== projectId) continue;
    if (rule.groupId === target) continue;
    const alternatives = rule.phrases
      .map((phrase) => normalize(phrase).replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
      .join("|");
    if (!new RegExp(`(?<!${WORD})(?:${alternatives})(?!${WORD})`, "iu").test(prompt)) continue;
    if (target !== undefined) return undefined;
    target = rule.groupId;
  }
  return target;
}
